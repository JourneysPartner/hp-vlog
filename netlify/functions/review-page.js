'use strict';

const fs   = require('fs');
const path = require('path');
const crypto = require('crypto');
const reviewAuth = require('./lib/review-auth');
const { sanitizeReviewHtml, scriptJson, httpsLink } = require('./lib/review-html');

// GitHub App 認証つき共通 helper（getInstallationToken → 必ず authenticated request）
const githubApi = require('./lib/github-api');
const manualEdit = require('./lib/manual-edit');
const freshnessRefresh = require('../../scripts/lib/freshness-refresh');
const { normalizeBold } = require('../../scripts/lib/cjk-bold');
const { bodyHash, evidenceRefs, outsideCandidateClaims, normalizedQuote, quoteParts } = require('../../scripts/lib/fact-check');

/**
 * review-page — レビュー画面を動的生成する Netlify Function
 *
 * GET /.netlify/functions/review-page?file=2026-04-04-slug.md
 *   → content/posts/{file} を GitHub App 認証つき API で取得し、レビューUIを返す
 *
 * 認証:
 *   netlify/functions/lib/github-api.js の getFile() を使用。
 *   GH_APP_ID / GH_APP_PRIVATE_KEY / GH_APP_INSTALLATION_ID から
 *   installation access token を生成して必ず authenticated に呼ぶ。
 *   （以前は GITHUB_TOKEN が未設定だと無認証 fetch にフォールバックしており、
 *     GitHub API の rate limit (60 req/h) に到達して 403 → 500 になっていた）
 */

// ── ローカルファイル読み取り（netlify dev 用）──────────────────────────
function fetchPostLocal(filename) {
  const filepath = path.join(process.cwd(), 'content', 'posts', filename);
  return fs.readFileSync(filepath, 'utf8');
}

// ── gray-matter 相当の簡易パーサ ────────────────────────────────────
function parseFrontmatter(raw) {
  const match = raw.match(/^---\r?\n([\s\S]+?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) return { meta: {}, body: raw };
  const meta = {};
  for (const line of match[1].split('\n')) {
    const m = line.match(/^(\w[\w_]*):\s*"?([^"]*)"?\s*$/);
    if (m) meta[m[1]] = m[2];
  }
  return { meta, body: match[2] };
}

// ── GitHub App 認証つきで content/posts/{file} を取得 ─────────────────
// ref: 省略時は GITHUB_BRANCH (デフォルト main)
// 見た版だけを承認できるように、記事とファイルの sha を一緒に返す。
async function fetchPostFromGitHub(filename, ref) {
  const filepath = `content/posts/${filename}`;
  return githubApi.getFile(filepath, ref || undefined);
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// 要点と詳細で、古い記録や読めない記録の判定を揃える。
function factCheckState(meta, record, body) {
  const labels = { ok: '照合済み', revise: '要修正', not_run: '未実施' };
  const stale = record?.stale || (body !== undefined && record && !record.read_error && record.body_sha256 !== bodyHash(body));
  const unreadable = record?.read_error;
  const status = stale || unreadable ? 'not_run' : meta.fact_check_status || record?.status || '';
  return { stale, unreadable, status, label: labels[status] || '照合の記録なし', usable: record && !stale && !unreadable };
}

// 保存した文は変えず、表示時だけ指定された書式を除いてからエスケープする。
function factSentence(value) {
  const original = String(value == null ? '' : value);
  const cleaned = original
    .replace(/<\/?(?:strong|em|b|i|u|mark|span|br|a|sup|sub)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi, '')
    .replace(/\*\*|__/g, '')
    .split(/\r?\n/).map(line => {
      const text = line.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, '');
      return /^\|.*\|$/.test(text) ? text.slice(1, -1).split('|').map(cell => cell.trim()).join(' ／ ') : text;
    }).join('\n').trim();
  return escapeHtml(cleaned || original);
}

function renderFactEvidence(record, item, inline = false) {
  const refs = evidenceRefs(record || {}, item).map(e => {
    const url = /^https:\/\//.test(e.url || '') ? e.url : '';
    const excerpts = !item.evidence_id || item.evidence_id === e.id ? quoteParts(item.quote).map(quote => factEvidenceExcerpt(e.text || '', quote)).filter(Boolean) : [];
    return {
      link: `${url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener">${escapeHtml(e.title || e.no || '根拠')}</a>` : escapeHtml(e.title || e.no || '根拠')}${e.law_version ? `（${escapeHtml(e.law_version)}）` : ''}`,
      excerpt: excerpts.map(excerpt => `<blockquote>${escapeHtml(excerpt)}</blockquote>`).join(''),
    };
  });
  if (inline) return refs.length ? `<div class="small mt-2">見た資料: ${refs.map(e => e.link).join('・')}</div>${refs.map(e => e.excerpt).join('')}` : '';
  return refs.map(e => `<div class="small mt-2">${e.link}${e.excerpt}</div>`).join('');
}

function renderFactRemaining(record) {
  const remaining = record?.remaining || [];
  const contradictions = remaining.filter(c => c.status === '食い違い' || c.status === '期限の書き漏れ');
  return `<h3 class="h6 text-danger">残った食い違い</h3>${contradictions.length ? contradictions.map(c => `<div class="alert alert-danger">${factSentence(c.sentence)}<div>${factSentence(c.correct || c.status)}</div>${renderFactEvidence(record, c)}</div>`).join('') : '<p class="text-muted">該当なし</p>'}
    ${remaining.some(c => c.status === '資料なし') ? `<div class="alert alert-warning">資料なしの記述が未解決です。${remaining.filter(c => c.status === '資料なし').map(c => `<p>${factSentence(c.sentence)}</p>${typeof c.rejected_answer?.correct === 'string' && c.rejected_answer.correct ? `<div class="small">AI の指摘: ${escapeHtml(c.rejected_answer.correct)}</div>` : ''}`).join('')}</div>` : ''}`;
}

function renderFactConsistency(record, detail = false) {
  const consistency = record?.consistency;
  if (!consistency || typeof consistency !== 'object') return '';
  const findings = Array.isArray(consistency.findings) ? consistency.findings.filter(f => f && typeof f === 'object') : [];
  const dropped = detail && Number.isInteger(consistency.dropped) && consistency.dropped >= 1
    ? `<p class="small">AI が挙げたが採らなかった ${escapeHtml(consistency.dropped)} 件</p>` : '';
  // 見出しそのものが指摘のときは「本文の見出し」と出す（R21）。引き継いだ行には前回の旨を添える（R17）。
  const place = f => f.where === 'title' ? '題名' : f.where === 'summary' ? '要約'
    : `本文${f.heading_unit ? 'の見出し' : f.heading ? `（${f.heading}）` : ''}`;
  const list = findings.length
    ? `<div class="alert alert-danger"><h3 class="h6">直した内容と食い違う箇所 ${findings.length} 件</h3>${dropped}${findings.map(f =>
      `<div class="border rounded p-3 mb-2"><div class="small">${escapeHtml(place(f))}${f.carried ? '（前回の照合から引き継ぎ）' : ''}</div><div>${escapeHtml(f.text || '')}</div>${f.reason ? `<div class="small">${escapeHtml(f.reason)}</div>` : ''}${f.suggestion ? `<div class="small">書き方の例: ${escapeHtml(f.suggestion)}</div>` : ''}</div>`).join('')}</div>`
    : '';
  if (consistency.failed) {
    // 失敗の文だけでなく、引き継いだ指摘や今回の指摘も続けて出す（R24）。
    const carried = consistency.carried_failure ? '（前回の照合から引き継ぎ）' : '';
    return `<div class="alert alert-danger">直した内容と食い違う所を確かめられませんでした（自動の確認が失敗しました）。差し戻すか、内容を確かめてから確認欄に印を付けてください${carried}</div>${list}`;
  }
  if (!findings.length) return dropped ? `<div>${dropped}</div>` : '';
  return list;
}

const AI_SUPPORTED_NUMBERS_REVIEW = 'AI は裏付けあり（数字は機械で確かめられなかった）';
const AI_CONTRADICTION_REVIEW = 'AI は食い違いと答えた（確かめで採らなかった）';
const REVERTED_FIX_REVIEW = '自動修正を元の文に戻した（修正案を確かめる）';
// fact-check.js の QUOTE_NOT_IN_SOURCE_REASON と同じ文字。引用が原文に無い理由の行に断りを出す。
const QUOTE_NOT_IN_SOURCE_REASON = '引用が資料に無い';
// 200 字ちょうどの引用は、記録の時点で切れている可能性があるため、その旨を添える。
const QUOTE_TRUNCATED_NOTE = '<div class="small text-muted">この引用は 200 字ちょうどのため、記録の時点で切れている可能性があります（2026-11-13 より前の記録は先頭 200 字だけを残していました）。続きは資料のリンク先で確かめてください。</div>';
function quoteTruncatedNote(answer) {
  return String(answer?.quote || '').length === 200 ? QUOTE_TRUNCATED_NOTE : '';
}

function renderAiSupportedNumberEvidence(record, item) {
  const answer = item.rejected_answer || {};
  const evidence = evidenceRefs(record || {}, item).filter(e => e.id === answer.evidence);
  return `${renderFactEvidence(record, { ...item, evidence, quote: '', evidence_id: '' }, true)}<blockquote>${escapeHtml(String(answer.quote || ''))}</blockquote>${quoteTruncatedNote(answer)}`;
}

function renderAiContradictions(record, items) {
  const rows = (Array.isArray(items) ? items : []).filter(item => item && item.status === AI_CONTRADICTION_REVIEW);
  if (!rows.length) return '';
  const ordered = rows.map((item, index) => ({ item, index })).sort((a, b) =>
    (Number.isFinite(a.item.s) ? a.item.s : a.index) - (Number.isFinite(b.item.s) ? b.item.s : b.index)).map(row => row.item);
  const residentTax = item => /住民税/.test(`${item.sentence || ''} ${item.subject || ''} ${item.claim || ''}`);
  const renderRow = item => {
    const answer = item.rejected_answer || {};
    const ref = evidenceRefs(record || {}, item).find(e => e.id === answer.evidence) || record?.evidence?.[answer.evidence];
    const url = answer.url || ref?.url || '';
    const title = answer.title || ref?.title || '';
    const source = /^https:\/\//.test(String(url))
      ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener">${escapeHtml(title || url)}</a>`
      : escapeHtml(title || String(answer.evidence || ''));
    const label = answer.status === '期限の書き漏れ' ? '期限の書き漏れ' : '食い違い';
    const accusation = typeof answer.correct === 'string' && answer.correct
      ? `AI の指摘（${label}）: ${escapeHtml(answer.correct)}` : `AI の指摘（${label}）: 記録なし`;
    const quoteNote = item.reject_reason === QUOTE_NOT_IN_SOURCE_REASON
      ? '<div class="small">資料の原文と一致しなかった引用です（AI が指した番号の文を機械が切り出したもの）</div>' : '';
    return `<div class="border rounded p-3 mb-2 bg-white">${item.heading ? `<div class="small">${escapeHtml(item.heading)}</div>` : ''}<div>${factSentence(item.sentence)}</div>
      <div class="small">${accusation}</div>
      <div class="small">機械が採らなかった理由: ${escapeHtml(item.reject_reason || '')}</div>
      <div class="small">AI が見た資料: ${source}</div>
      ${answer.quote ? `${quoteNote}<blockquote>${escapeHtml(String(answer.quote))}</blockquote>${quoteTruncatedNote(answer)}` : ''}</div>`;
  };
  const main = ordered.filter(item => !residentTax(item));
  const resident = ordered.filter(residentTax);
  return `<div class="alert alert-warning" data-ai-contradictions><h3 class="h6">AI は食い違いと答えたが、機械の確かめで採らなかった文 ${rows.length} 件（承認は止めていません。公開前に内容を確かめてください）</h3>${main.map(renderRow).join('')}${resident.length ? `<div class="small mt-2">住民税に関する指摘（国税の資料では確かめられないことがあります）</div>${resident.map(renderRow).join('')}` : ''}</div>`;
}

function factReviewGroups(items) {
  const groups = new Map();
  for (const item of items) {
    const status = String(item.status || '');
    if (!groups.has(status)) groups.set(status, []);
    groups.get(status).push(item);
  }
  const priority = [REVERTED_FIX_REVIEW, AI_CONTRADICTION_REVIEW, AI_SUPPORTED_NUMBERS_REVIEW, '資料なし', '上限で未照合', '照合で文を特定できなかった'];
  const order = [...priority, ...[...groups.keys()].filter(status => !priority.includes(status))];
  return order.filter(status => groups.has(status)).map(status => ({ status, items: groups.get(status) }));
}

function factReviewCounts(items) {
  const labels = { '資料なし': '資料が見つからなかった', '上限で未照合': '件数の上限で照合しなかった' };
  return factReviewGroups(items).map(group => `${escapeHtml(Object.hasOwn(labels, group.status) ? labels[group.status] : group.status)} ${group.items.length} 件`).join('・');
}

function renderRevertedFixReview(record, item) {
  const rows = Array.isArray(item.recheck) ? item.recheck : [];
  return `<div class="small">採らなかった修正案: ${factSentence(item.proposal)}</div>${rows.map(row =>
    `<div class="small">再照合の指摘（${escapeHtml(String(row.status || ''))}）: ${escapeHtml(String(row.correct || ''))}</div>${row.quote ? `<blockquote>${escapeHtml(String(row.quote))}</blockquote>` : ''}${renderFactEvidence(record, { ...item, evidence_id: row.evidence_id, quote: row.quote })}`).join('')}`;
}

function renderFactReviewItems(items, record) {
  if (!items.length) return '';
  // AI の食い違いは畳まずに別の警告枠へ出す。残りの行だけで件数と内訳を数える。
  const rest = items.filter(item => item.status !== AI_CONTRADICTION_REVIEW);
  if (!rest.length) return '';
  const labels = { '資料なし': '資料が見つからなかった記述', '上限で未照合': '件数の上限で照合しなかった記述' };
  const groups = factReviewGroups(rest).map(group => {
    const headings = new Map();
    // 位置が無い記録は元の順番を使い、同じ見出しを一度だけ表示する。
    const ordered = group.items.map((item, index) => ({ item, position: Number.isFinite(item.s) ? item.s : index }));
    ordered.sort((a, b) => a.position - b.position);
    for (const { item } of ordered) {
      const heading = String(item.heading || '');
      if (!headings.has(heading)) headings.set(heading, []);
      headings.get(heading).push(item);
    }
    return `<h4 class="h6">${escapeHtml(Object.hasOwn(labels, group.status) ? labels[group.status] : group.status)}</h4>${[...headings].map(([heading, rows]) => `<h5 class="h6">${escapeHtml(heading)}</h5>${rows.map(c => `<div class="border rounded p-3 mb-2"><div>${factSentence(c.sentence)}</div>${c.status === REVERTED_FIX_REVIEW ? renderRevertedFixReview(record, c) : ''}${c.status === '照合で文を特定できなかった' && c.pointed_sentence ? `<div class="small">AI が指した文: ${factSentence(c.pointed_sentence)}</div>` : ''}<div class="small">種類: ${escapeHtml(c.type)} / 制度名: ${escapeHtml(c.subject)}</div>${typeof c.stage_a_answer?.correct === 'string' && c.stage_a_answer.correct ? `<div class="small">段Aの修正案（要約）: ${escapeHtml(c.stage_a_answer.correct.slice(0, 200))}</div>` : ''}${renderConditionDifferences(c)}${c.status === AI_SUPPORTED_NUMBERS_REVIEW ? renderAiSupportedNumberEvidence(record, c) : renderFactEvidence(record, c, true)}</div>`).join('')}`).join('')}`;
  }).join('');
  return `<details><summary>人が確かめる箇所 ${rest.length} 件（${factReviewCounts(rest)}）。承認を止める理由ではありません</summary>
    <h3 class="h6 mt-3">人が確かめる箇所（資料が見つからなかった記述・照合しなかった記述）</h3>
    <p>この一覧は承認を止める理由ではなく、他に承認を止める理由がなければ承認できます。</p>${groups}</details>`;
}

function renderConditionDifferences(claim) {
  if (claim.condition_check?.verdict !== '不一致' || !Array.isArray(claim.condition_check.conditions)) return '';
  return claim.condition_check.conditions.filter(c => c.match !== '一致').map(c =>
    `<div class="small">条件の違い: 記事「${escapeHtml(String(c.article || '').slice(0, 160))}」 / 根拠「${escapeHtml(String(c.source || '').slice(0, 160))}」</div>`).join('');
}

function renderFactDiscarded(record, status) {
  const items = Array.isArray(record.discarded_claims) ? record.discarded_claims.filter(c => c && typeof c === 'object') : null;
  if (!items) return record.discarded > 0 ? `<p>捨てた主張 ${escapeHtml(record.discarded)} 件（この記録には主張の一覧がありません）</p>` : '';
  if (!items.length) return '';
  const blocking = status === 'revise' ? items.filter(c => c.blocks_approval).length : 0;
  const completed = status === 'revise' || status === 'ok';
  const explanation = blocking ? '数字の主張は照合できていないため、承認を止めています。'
    : completed ? '' : '照合が最後まで動かなかったため、この一覧は承認の判断に使っていません。';
  const reasons = new Map([
    ['本文に見つからない', 'AI が指した文に、要約の数字や言葉が見つかりませんでした'],
    ['主張の形式が不正', 'AI の答えの形が正しくありませんでした（種類・制度名など）'],
  ]);
  return `<details${blocking ? ' open' : ''}><summary>捨てた主張 ${items.length} 件${blocking ? `（うち承認を止めている ${blocking} 件）` : ''}</summary>
    <p>照合の AI が抜き出した主張のうち、本文の文と結び付けられなかったものです。${explanation}</p>
    ${items.map(c => `<div class="border rounded p-3 mb-2"><div>${factSentence(c.pointed_sentence ?? c.sentence)}</div>
      <div>要約: ${escapeHtml(c.claim)}</div>
      <div class="small">種類: ${escapeHtml(c.type)} / 制度名: ${escapeHtml(c.subject)}</div>
      <div class="small">理由: ${escapeHtml(reasons.get(c.status) ?? c.status)}</div>
      <div class="small">段階: ${escapeHtml(c.stage === '抜き出し' ? '最初の照合' : c.stage === '再照合' ? '修正の後の再照合' : c.stage)}</div>
      ${status === 'revise' && c.blocks_approval ? '<div class="text-danger">数字を照合できていないため、承認を止めています</div>' : completed && !c.blocks_approval ? '<div class="small">人が確かめる箇所にも載せています（承認は止めません）</div>' : ''}</div>`).join('')}</details>`;
}

function originalFactClaim(record, correction) {
  return (record.claims || record.rechecked || []).find(c => c.id === correction.id);
}

function renderGeneralizedAnswer(record, correction) {
  const original = originalFactClaim(record, correction);
  if (!original) return '';
  const answer = original?.rejected_answer;
  if (!answer) return `<div class="small mt-2">${escapeHtml(original.reject_reason ? `AI の答え: 記録なし（${original.reject_reason}）` : 'AI の答え: 資料なし')}</div>`;
  const ref = evidenceRefs(record, original).find(e => e.id === answer.evidence) || record.evidence?.[answer.evidence];
  const source = ref?.title || ref?.url || '';
  const message = `AI の答え: ${answer.status}${source ? `（${source}）` : ''}／機械が採らなかった理由: ${original.reject_reason || ''}`;
  const accusation = typeof answer.correct === 'string' && answer.correct ? `<div class="small">AI の指摘: ${escapeHtml(answer.correct)}</div>` : '';
  return `<div class="small mt-2">${escapeHtml(message)}</div>${accusation}<blockquote>${escapeHtml(String(answer.quote || ''))}</blockquote>${quoteTruncatedNote(answer)}`;
}

function renderFactCheckSummary(meta, record, body) {
  const { stale, unreadable, status, label, usable } = factCheckState(meta, record, body);
  const blocking = status === 'revise' || meta.fact_check_blocking === true || meta.fact_check_blocking === 'true';
  if (!record && !blocking && status !== 'not_run') return '<p id="factCheckSummary">照合の記録なし</p>';
  const corrections = usable ? record.corrections || [] : [];
  const items = usable ? record.review_items || [] : [];
  const aiSupportedNumbers = items.filter(c => c.status === AI_SUPPORTED_NUMBERS_REVIEW);
  const outsideCount = usable ? outsideCandidateClaims(record).length : 0;
  const discardedClaims = usable && Array.isArray(record.discarded_claims) ? record.discarded_claims.filter(c => c && typeof c === 'object') : null;
  const discardedBlocking = status === 'revise' && discardedClaims ? discardedClaims.filter(c => c.blocks_approval) : [];
  const rejectedSupported = corrections.filter(c => c.resolved && c.generalized && originalFactClaim(record, c)?.rejected_answer?.status === '裏付けあり').length;
  const unresolvedCorrections = corrections.filter(c => !c.resolved).length;
  return `<div class="card mb-4" id="factCheckSummary"><div class="card-header bg-white fw-bold">照合の要点</div><div class="card-body">
    <p><strong>状態:</strong> ${escapeHtml(label)}</p>
    ${blocking ? '<div class="alert alert-danger">照合で承認が止まっています（下の確認欄に印を付ければ公開できます）</div>' : ''}
    ${stale || unreadable || status === 'not_run' ? `<div class="alert alert-warning">${stale ? 'この記録は今の本文と一致しません（古い記録）' : unreadable ? '照合の記録を読めませんでした' : '未実施'}</div>` : ''}
    ${usable ? `<p>本文の変更: 直した ${corrections.filter(c => c.resolved && !c.generalized).length} 件・資料が無く案内に変えた ${corrections.filter(c => c.resolved && c.generalized).length} 件${rejectedSupported ? `（うち AI は裏付けありと答えた ${rejectedSupported} 件）` : ''}${unresolvedCorrections ? `・採れなかった直し ${unresolvedCorrections} 件` : ''}</p>
    ${items.length ? `<p>人が確かめる箇所 ${items.length} 件（${factReviewCounts(items)}）</p>` : ''}
    ${aiSupportedNumbers.length ? `<div class="alert alert-warning"><h3 class="h6">AI は裏付けありと答えたが、数字を機械で確かめられなかった文 ${aiSupportedNumbers.length} 件（公開前に数字を確かめてください）</h3>${aiSupportedNumbers.map(c => `<div class="border rounded p-3 mb-2"><div>${factSentence(c.sentence)}</div>${renderAiSupportedNumberEvidence(record, c)}</div>`).join('')}</div>` : ''}
    ${renderAiContradictions(record, items)}
    ${discardedBlocking.length ? `<div class="alert alert-danger">数字を照合できなかった主張 ${discardedBlocking.length} 件で承認が止まっています。${discardedBlocking.map(c => `<p>${factSentence(c.pointed_sentence ?? c.sentence)}／要約: ${escapeHtml(c.claim)}</p>`).join('')}<a href="#factCheck">詳しくは本文の後ろの「捨てた主張」</a></div>` : ''}
    ${!discardedClaims && record.discarded > 0 ? `<p>捨てた主張 ${escapeHtml(record.discarded)} 件（この記録には主張の一覧がありません）</p>` : ''}
    ${outsideCount ? `<p>候補の外の資料で裏付け ${outsideCount} 件</p>` : ''}
    ${(record.remaining || []).some(c => ['食い違い', '期限の書き漏れ', '資料なし'].includes(c.status)) ? renderFactRemaining(record) : ''}
    ${renderFactConsistency(record)}` : ''}
    <a href="#factCheck">詳細は本文の後ろ</a>
    </div></div>`;
}

function renderFactOutsideCandidates(record) {
  const items = outsideCandidateClaims(record);
  if (!items.length) return '';
  return `<details><summary>候補の外の資料で裏付け ${items.length} 件</summary>
    <h3 class="h6 mt-3">候補の外の資料で裏付けた主張</h3>${items.map(c => {
      const evidence = evidenceRefs(record, c).filter(e => e.id === c.evidence_id);
      return `<div class="border rounded p-3 mb-2"><div>${factSentence(c.sentence)}</div>${renderFactEvidence(record, { ...c, evidence }, true)}</div>`;
    }).join('')}</details>`;
}

function renderFactCheck(meta, record, body) {
  const { stale, unreadable, status, label, usable } = factCheckState(meta, record, body);
  const pairs = items => items.length ? items.map(c => `<div class="border rounded p-3 mb-2"><div><strong>前:</strong> ${factSentence(c.before || c.sentence)}</div><div><strong>後:</strong> ${c.reverted ? '元の文に戻しました（採らなかった修正案は人が確かめる箇所に載せています）' : factSentence(c.after || '（修正なし）')}</div>${!c.resolved ? '<div class="text-danger">再照合後も未解決です</div>' : ''}${c.generalized ? renderGeneralizedAnswer(record, c) : ''}${renderFactEvidence(record, c)}</div>`).join('') : '<p class="text-muted">該当なし</p>';
  return `<div class="card mb-4" id="factCheck"><div class="card-header bg-white fw-bold">事実の照合</div><div class="card-body">
    <p class="${status === 'revise' ? 'text-danger' : ''}"><strong>状態:</strong> ${escapeHtml(label)}${status ? `（${escapeHtml(status)}）` : ''}</p>
    <p>${escapeHtml(stale ? 'この記録は今の本文と一致しません（古い記録）' : unreadable ? '照合の記録を読めませんでした' : meta.fact_check_summary || record?.summary || '')}</p>
    ${usable ? `<h3 class="h6">直した箇所</h3>${pairs((record.corrections || []).filter(c => !c.generalized))}
    <h3 class="h6">資料が無く案内に変えた箇所</h3>${pairs((record.corrections || []).filter(c => c.generalized))}
    ${renderFactRemaining(record)}
    ${renderFactConsistency(record, true)}
    ${renderAiContradictions(record, record.review_items || [])}
    ${renderFactReviewItems(record.review_items || [], record)}
    ${renderFactDiscarded(record, status)}
    ${renderFactOutsideCandidates(record)}` : stale || unreadable ? '' : '<p>照合の記録なし</p>'}
    </div></div>`;
}

/** 承認画面では原文全体を繰り返さず、引用の前後だけを表示する。 */
function factEvidenceExcerpt(text, quote) {
  const needle = normalizedQuote(quote);
  if (!needle) return '';
  let normalized = '';
  const positions = [];
  for (const match of text.matchAll(/[｡-ﾟ][ﾞﾟ]?|[\s\S]/gu)) {
    const part = normalizedQuote(match[0]);
    normalized += part;
    for (let i = 0; i < part.length; i++) positions.push([match.index, match.index + match[0].length]);
  }
  const at = normalized.indexOf(needle);
  if (at < 0) return '';
  const start = Math.max(0, positions[at][0] - 300);
  const end = Math.min(text.length, positions[at + needle.length - 1][1] + 300, start + 2000);
  return text.slice(start, end);
}

async function fetchFactCheck(slug, ref, body) {
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(slug || '')) return null;
  try {
    const { content } = await githubApi.getFile(`data/fact-check/${slug}.json`, ref || undefined);
    const record = JSON.parse(content);
    if (!record || record.version !== 1 || record.slug !== slug) return { read_error: true };
    if (body !== undefined && record.body_sha256 !== bodyHash(body)) return { ...record, stale: true };
    return record;
  } catch (error) {
    return /\b404\b|not found/i.test(String(error?.message || '')) ? null : { read_error: true };
  }
}

function renderRefreshDiff(refreshContext, marked) {
  if (!refreshContext || !refreshContext.available) {
    return `<div class="alert alert-warning" role="alert">${escapeHtml(refreshContext && refreshContext.message || '公開中の記事を取得できませんでした。更新案を承認できません。')}</div>`;
  }
  if (!refreshContext.diff.length) {
    return '<div class="alert alert-info" role="status">変更箇所を検出できませんでした。</div>';
  }
  const renderSide = (paragraphs) => paragraphs.map(row => {
    const style = row.changed ? 'background:#fff0d4;border-left:4px solid #e6851a;padding:.55rem .75rem;margin:.45rem 0' : 'padding:.55rem .75rem;margin:.45rem 0';
    const html = sanitizeReviewHtml(marked(normalizeBold(row.text)));
    return `<div style="${style}">${html}</div>`;
  }).join('') || '<p class="text-muted">（段落なし）</p>';
  return `<div class="refresh-diff-list">${refreshContext.diff.map(section => `
    <section class="card mb-3"><div class="card-header fw-bold">${escapeHtml(section.heading)}</div>
      <div class="card-body"><div class="row g-3">
        <div class="col-md-6"><h4 class="h6">変更前</h4>${renderSide(section.changedParagraphs.before)}</div>
        <div class="col-md-6"><h4 class="h6">変更後</h4>${renderSide(section.changedParagraphs.after)}</div>
      </div></div>
    </section>`).join('')}</div>`;
}

// ── GitHub App 認証情報が揃っているか事前チェック ────────────────────
// 不足している場合は無認証 fallback で呼び続けず、明確なエラーを投げる。
function assertGitHubCredentials() {
  const hasApp = process.env.GH_APP_ID &&
                 process.env.GH_APP_PRIVATE_KEY &&
                 process.env.GH_APP_INSTALLATION_ID;
  const hasPat = process.env.GITHUB_TOKEN;
  if (!hasApp && !hasPat) {
    throw new Error(
      'GitHub App credentials are missing: GH_APP_ID / GH_APP_PRIVATE_KEY / GH_APP_INSTALLATION_ID'
    );
  }
}

// ── HTML テンプレート ─────────────────────────────────────────────────
function renderReviewPage(filename, meta, bodyMd, ref, refreshContext = null, factRecord = null, security = {}, editContext = null) {
  const nonce = security.nonce || crypto.randomBytes(18).toString('base64url');
  const title      = escapeHtml(meta.title || '（タイトル未設定）');
  const summary    = escapeHtml(meta.summary || '');
  const sourceUrl  = meta.source_url || '';
  const sourceTitle = meta.source_title || sourceUrl;
  const previewUrl = meta.preview_url || '';
  const publishAt  = meta.publish_at || '';
  const status     = meta.review_status || 'needs_review';
  const category   = escapeHtml(meta.category || '');
  const isRefresh = meta.refresh_of === 'published' || String(ref || '').startsWith('draft/refresh-');
  // 形が正しくない edit/ の枝も手直しの画面として扱い、理由を出して承認を止める。
  const isManualEdit = manualEdit.isEditRefShape(ref);
  const edit = editContext && typeof editContext === 'object'
    ? editContext
    : { ok: false, reasons: ['手直し PR の情報を確認できませんでした。'], files: [], headSha: '', pr: null, mainFile: null, branchFile: null };
  const approvalDisabled = (isRefresh && !(refreshContext && refreshContext.available))
    || (isManualEdit && !(editContext && edit.ok));
  const draftOnly = !isRefresh && !isManualEdit;
  const factBlocking = meta.fact_check_blocking === true || String(meta.fact_check_blocking) === 'true' || meta.fact_check_status === 'revise';
  const expiredTheme = isRefresh && freshnessRefresh.isExpiredRefreshTheme(meta);
  const refreshBanner = isRefresh ? `
  <div class="alert alert-primary" role="status">
    公開中の記事の更新案です。承認すると、すぐに公開中の記事へ反映されます（公開日は変わらず、更新日が付きます）。
    <div>反映されるのは本文だけです。題名・要約・公開日・出典欄は公開中の記事のまま変わりません。</div>
    ${meta.refresh_note ? `<div class="mt-2"><strong>更新理由:</strong> ${escapeHtml(meta.refresh_note)}</div>` : ''}
  </div>
  ${expiredTheme ? '<div class="alert alert-warning" role="alert">期限切れのテーマです。更新ではなく公開停止も検討してください</div>' : ''}
  ${!meta.source_guard_version ? `<div class="alert alert-warning" role="alert">出典確認の仕組みができる前の記事です（出典: ${escapeHtml(meta.source_url || '未設定')}）。出典との食い違いが無いかを特に見てください。</div>` : ''}
  <div class="card mb-4"><div class="card-header bg-white fw-bold">変更箇所</div><div class="card-body">${renderRefreshDiff(refreshContext, require('marked').marked)}</div></div>` : '';

  // ── 公開中の記事の手直し（枝 edit/<slug>）──────────────────────────
  const editDiffContext = isManualEdit
    ? (edit.mainFile && edit.branchFile
      ? {
        available: true,
        diff: freshnessRefresh.diffSections(
          parseFrontmatter(edit.mainFile.content).body,
          parseFrontmatter(edit.branchFile.content).body),
      }
      : { available: false, message: '公開中の記事と手直しの枝を比べられませんでした。' })
    : null;
  const editReasons = isManualEdit && !edit.ok
    ? `<div class="alert alert-danger" role="alert"><strong>この手直し PR は承認できません。</strong><ul class="mb-0 mt-2">${(edit.reasons || []).map(reason => `<li>${escapeHtml(reason)}</li>`).join('')}</ul></div>`
    : '';
  const editItems = isManualEdit && edit.mainFile && edit.branchFile
    ? manualEdit.diffFrontmatter(edit.mainFile.content, edit.branchFile.content)
    : [];
  const editBanner = isManualEdit ? `
  <div class="alert alert-primary" role="status">
    公開中の記事の手直しです。承認すると、この PR をマージして公開中の記事に反映します（題名・説明文も変わります。公開日は変わりません）。
    ${edit.pr && edit.pr.html_url ? `<div class="mt-2"><a href="${escapeHtml(edit.pr.html_url)}" target="_blank" rel="noopener">▶ Pull Request #${escapeHtml(edit.pr.number)}</a></div>` : ''}
  </div>
  ${editReasons}
  <div class="card mb-4"><div class="card-header bg-white fw-bold">変わる項目</div><div class="card-body">
    ${editItems.length
      ? `<table class="table table-sm mb-0"><thead><tr><th>項目</th><th>前</th><th>後</th></tr></thead><tbody>${editItems.map(item => `<tr><td><code>${escapeHtml(item.key)}</code></td><td>${escapeHtml(item.before)}</td><td>${escapeHtml(item.after)}</td></tr>`).join('')}</tbody></table>`
      : '<p class="text-muted">変わる項目はありません。</p>'}
  </div></div>
  <div class="card mb-4"><div class="card-header bg-white fw-bold">本文の変更箇所</div><div class="card-body">${renderRefreshDiff(editDiffContext, require('marked').marked)}</div></div>
  <div class="card mb-4"><div class="card-header bg-white fw-bold">この PR で変わるファイル</div><div class="card-body">
    ${edit.files && edit.files.length
      ? `<ul class="mb-0">${edit.files.map(file => {
        const additions = Number.isFinite(file.additions) ? file.additions : 0;
        const deletions = Number.isFinite(file.deletions) ? file.deletions : 0;
        return `<li><code>${escapeHtml(file.filename)}</code>${file.status ? `（${escapeHtml(file.status)}、追加 ${additions} 行・削除 ${deletions} 行）` : ''}</li>`;
      }).join('')}</ul>`
      : '<p class="text-muted">変更ファイルを確認できませんでした。</p>'}
  </div></div>` : '';

  // ── 顧客カテゴリ・適合スコア（Phase 3b）─────────────────────────
  const customerSegment = meta.customer_segment || '';
  const recommendation  = meta.recommendation || '';
  const reviewWarning   = meta.review_warning || '';
  const targetQuery     = meta.target_query || '';
  const secondaryQueries = meta.secondary_queries || '';
  const intentLabel = { answer: '一問一答', decide: '判断・比較', guide: '手順・全体像' }[meta.intent_type] || meta.intent_type || '';
  const SEGMENT_LABELS = {
    ec_seller: 'EC物販', beauty_salon: '美容・サロン', creator: 'インフルエンサー',
    general_business: '一般事業者', inheritance_gift: '相続・贈与',
  };
  const scoreDefs = [
    ['顧客適合', meta.customer_fit_score], ['検索意図', meta.search_intent_score],
    ['出典一致', meta.source_alignment_score], ['実務有用', meta.practical_usefulness_score],
    ['集客価値', meta.lead_value_score], ['税リスク', meta.tax_risk_score],
  ];
  const scoreChip = (label, v) => {
    const n = parseInt(v, 10);
    const color = isNaN(n) ? '#888' : (n >= 4 ? '#198754' : (n >= 3 ? '#fd7e14' : '#dc3545'));
    return `<span style="display:inline-block;margin:2px 6px 2px 0;padding:2px 8px;border-radius:10px;background:${color};color:#fff;font-size:12px">${label} ${isNaN(n) ? '-' : n}</span>`;
  };
  const scoresHtml = scoreDefs.map(([l, v]) => scoreChip(l, v)).join('');
  const recLabel = { publish: '✅ 公開推奨', revise: '⚠ 要修正（内容確認）', reject: '⛔ 非推奨（作り直し検討）' }[recommendation] || '';
  const warnBanner = (recommendation && recommendation !== 'publish')
    ? `<div style="margin-bottom:12px;padding:10px 14px;border-radius:6px;background:#fff3cd;border:1px solid #ffe69c;color:#664d03">
        <strong>${recLabel}</strong>${reviewWarning ? `<div style="margin-top:4px;font-size:13px">理由: ${escapeHtml(reviewWarning)}</div>` : ''}
      </div>`
    : '';

  const statusLabel = {
    needs_review:   '🔍 レビュー待ち',
    approved:       '✅ 承認済み',
    needs_revision: '📝 差し戻し中',
    skipped:        '⏭️ 見送り',
    published:      '📢 公開済み',
  }[status] || status;

  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>レビュー: ${title}｜毛利順活税理士事務所</title>
<link href="https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@400;500;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.2/dist/css/bootstrap.min.css">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/bootstrap-icons@1.11.0/font/bootstrap-icons.css">
<style>
  :root { --primary: #1a5632; --primary-light: #e8f5e9; --danger: #c62828; --warning: #f57f17; }
  body { font-family: 'Noto Sans JP', sans-serif; background: #f5f5f5; }
  .review-header { background: var(--primary); color: #fff; padding: 1rem 0; }
  .review-header h1 { font-size: 1rem; margin: 0; }
  .status-badge { display: inline-block; padding: .25rem .75rem; border-radius: 1rem;
    font-size: .85rem; font-weight: 500; background: var(--primary-light); color: var(--primary); }
  .card { border: none; border-radius: .75rem; box-shadow: 0 1px 4px rgba(0,0,0,.08); }
  .meta-table th { width: 140px; font-weight: 500; white-space: nowrap; vertical-align: top; }
  .meta-table td { word-break: break-all; }
  .article-body { line-height: 1.85; }
  .article-body h2 { font-size: 1.25rem; font-weight: 700; margin: 1.5rem 0 .75rem;
    padding-left: .75rem; border-left: 4px solid var(--primary); }
  .article-body h3 { font-size: 1.1rem; font-weight: 600; margin: 1.25rem 0 .5rem; }
  .article-body blockquote { background: #fafafa; border-left: 3px solid #ccc; padding: .75rem 1rem; margin: 1rem 0; }
  .article-body ul, .article-body ol { padding-left: 1.5rem; }
  .article-body hr { margin: 1.5rem 0; }
  .article-body .table-wrapper, .refresh-diff-list .table-wrapper {
    overflow-x: auto; margin: 1.5rem 0; -webkit-overflow-scrolling: touch; }
  .article-body table, .refresh-diff-list table {
    width: 100%; min-width: 480px; border-collapse: collapse; font-size: 0.92rem; }
  .article-body thead th { background: var(--primary-light); color: var(--primary); font-weight: 600;
    padding: .6rem .75rem; border: 1px solid #c8e6c9; text-align: left; white-space: nowrap; }
  .article-body tbody td { padding: .6rem .75rem; border: 1px solid #e0e0e0; line-height: 1.7; }
  .article-body tbody tr:nth-child(even) { background: #fafafa; }
  .article-body tbody tr:hover { background: #f0f7f1; }

  .action-section { position: sticky; bottom: 0; background: #fff;
    border-top: 1px solid #dee2e6; padding: 1rem 0; z-index: 10; }
  .btn-approve { background: var(--primary); color: #fff; }
  .btn-approve:hover { background: #124225; color: #fff; }
  .btn-revise  { background: var(--warning); color: #fff; }
  .btn-revise:hover  { background: #c66a00; color: #fff; }
  .btn-skip    { background: #757575; color: #fff; }
  .btn-skip:hover    { background: #555; color: #fff; }

  .comment-area { display: none; margin-top: .75rem; }
  .comment-area.show { display: block; }

  .result-msg { display: none; padding: 1rem; border-radius: .5rem; margin-top: 1rem; }
  .result-msg.show { display: block; }
  .result-msg.success { background: var(--primary-light); color: var(--primary); }
  .result-msg.error   { background: #ffebee; color: var(--danger); }
</style>
</head>
<body>

<!-- ヘッダー -->
<div class="review-header">
  <div class="container d-flex align-items-center justify-content-between">
    <h1><i class="bi bi-pencil-square me-2"></i>ブログ記事レビュー</h1>
    <div><span class="status-badge">${escapeHtml(statusLabel)}</span> <button type="button" class="btn btn-sm btn-outline-light ms-2" id="btnLogout">ログアウト</button></div>
  </div>
</div>

<div class="container py-4">

  ${refreshBanner}
  ${editBanner}
  ${renderFactCheckSummary(meta, factRecord)}

  <!-- メタ情報カード -->
  <div class="card mb-4">
    <div class="card-body">
      <h2 class="h5 mb-3">${title}</h2>
      ${warnBanner}
      <table class="table table-sm meta-table mb-0">
        <tbody>
          <tr><th>カテゴリ</th><td>${category}</td></tr>
          <tr><th>顧客カテゴリ</th><td>${escapeHtml(SEGMENT_LABELS[customerSegment] || customerSegment || '（判定なし）')}${recLabel ? ` <span class="text-muted" style="font-size:12px">／ 判定: ${escapeHtml(recLabel)}</span>` : ''}</td></tr>
          <tr><th>適合スコア</th><td>${scoresHtml}<div class="text-muted" style="font-size:11px;margin-top:2px">5=良 / 3=注意 / 1-2=要改善</div></td></tr>
          ${targetQuery ? `<tr><th>狙う検索語</th><td><strong>${escapeHtml(targetQuery)}</strong>${intentLabel ? `（型: ${escapeHtml(intentLabel)}）` : ''}${secondaryQueries ? `<div class="text-muted" style="font-size:12px;margin-top:3px">副: ${escapeHtml(secondaryQueries)}</div>` : ''}</td></tr>` : ''}
          ${meta.article_role === 'main' ? '<tr><th>本命記事の確認</th><td>実務で実際によくある場面（出典に無い一次情報）が 1 つ以上あるか</td></tr>' : ''}
          <tr><th>要約</th><td>${summary}</td></tr>
          <tr>
            <th>出典URL</th>
            <td>${sourceUrl ? httpsLink(sourceUrl, sourceTitle) : escapeHtml(sourceTitle || '（未設定）')}</td>
          </tr>
          <tr>
            <th>プレビューURL</th>
            <td>${previewUrl ? httpsLink(previewUrl) : '（未設定）'}</td>
          </tr>
          ${draftOnly ? `<tr>
            <th>公開日時（任意）</th>
            <td>
              <input type="datetime-local" id="publishAt" class="form-control form-control-sm" style="max-width:280px"
                value="${escapeHtml(publishAt ? publishAt.replace(/\+.*$/, '').replace('T', 'T') : '')}">
              <small class="text-muted">未入力の場合は翌日 11:30 に自動設定されます</small>
            </td>
          </tr>` : ''}
          <tr><th>ファイル</th><td><code>${escapeHtml(filename)}</code></td></tr>
        </tbody>
      </table>
    </div>
  </div>

  <!-- 記事本文カード -->
  <div class="card mb-4">
    <div class="card-header bg-white fw-bold">記事本文</div>
    <div class="card-body article-body" id="articleBody">
      ${sanitizeReviewHtml(bodyMd)}
    </div>
  </div>

  ${renderFactCheck(meta, factRecord)}

  <!-- 修正コメント入力欄 -->
  <div class="card mb-4 comment-area" id="commentCard">
    <div class="card-body">
      <label for="reviewComment" class="form-label fw-bold">修正コメント</label>
      <textarea id="reviewComment" class="form-control" rows="4"
        placeholder="修正してほしい内容を具体的に記入してください…"></textarea>
      ${draftOnly ? `<div class="form-check mt-3">
        <input class="form-check-input" type="checkbox" id="suppressTopic">
        <label class="form-check-label" for="suppressTopic">
          このテーマを<strong>今後生成しない</strong>（denylist に追加 / 再生成もスキップ）
        </label>
      </div>
      <div class="form-text">
        コメントに「今後…書かないでください」「もう生成しないでください」等の文言があれば、自動で禁止登録されます。
      </div>` : ''}
    </div>
  </div>

  <!-- 結果メッセージ -->
  <div class="result-msg" id="resultMsg"></div>
</div>

<!-- 操作ボタン (sticky bottom) -->
<div class="action-section">
  ${factBlocking ? `<div class="container mb-2"><label><input type="checkbox" id="factCheckOverride"> ${meta.fact_check_status === 'not_run' ? '照合が最後まで動いていません。' : ''}照合の指摘を確認しました。指摘が残ったまま、自分の判断で公開します</label></div>` : ''}
  <div class="container d-flex flex-wrap gap-2 justify-content-center">
    <button class="btn btn-approve btn-lg px-4" id="btnApprove"${approvalDisabled || factBlocking ? ' disabled' : ''}>
      <i class="bi bi-check-circle me-1"></i>${isManualEdit ? '手直しを反映する' : isRefresh ? '更新を反映する' : 'このまま公開'}
    </button>
    <button class="btn btn-revise btn-lg px-4" id="btnRevise">
      <i class="bi bi-pencil me-1"></i>差し戻し
    </button>
    <button class="btn btn-skip btn-lg px-4" id="btnSkip">
      <i class="bi bi-skip-forward me-1"></i>今回は見送り
    </button>
    ${draftOnly ? `<button class="btn btn-outline-danger btn-lg px-4" id="btnSkipForever" title="このテーマを今後生成しない設定にしたうえで見送る">
      <i class="bi bi-slash-circle me-1"></i>見送り＋今後このテーマを生成しない
    </button>` : ''}
  </div>
</div>

<script nonce="${escapeHtml(nonce)}">
const FILENAME = ${scriptJson(filename)};
const REF = ${scriptJson(ref || '')};
const FILE_SHA = ${scriptJson(security.fileSha || '')};
const REVIEW_TOKEN = ${scriptJson(security.csrfToken || '')};
const IS_REFRESH = ${JSON.stringify(isRefresh)};
const IS_MANUAL_EDIT = ${JSON.stringify(isManualEdit)};
const EDIT_HEAD_SHA = ${scriptJson(isManualEdit && edit.headSha ? edit.headSha : '')};
const EDIT_PR_NUMBER = ${JSON.stringify(isManualEdit && edit.pr && Number.isInteger(edit.pr.number) ? edit.pr.number : null)};
const FUNC_BASE = '/.netlify/functions';
let reviseReady = false;
let actionPending = false;
const factOverrideCheck = document.getElementById('factCheckOverride');
function syncApprovalButton() {
  document.getElementById('btnApprove').disabled = actionPending || ${JSON.stringify(approvalDisabled)} || Boolean(factOverrideCheck && !factOverrideCheck.checked);
}
factOverrideCheck?.addEventListener('change', syncApprovalButton);
document.getElementById('btnApprove').addEventListener('click', () => handleAction('approve'));
document.getElementById('btnRevise').addEventListener('click', () => reviseReady ? handleAction('revise') : toggleRevise());
document.getElementById('btnSkip').addEventListener('click', () => handleAction('skip'));
document.getElementById('btnSkipForever')?.addEventListener('click', () => handleAction('skip', true));
document.getElementById('btnLogout').addEventListener('click', async () => {
  try {
    const res = await fetch('/review-logout', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Review-Token': REVIEW_TOKEN }, body: '{}' });
    if (res.status === 401) { requireLogin(); return; }
    if (!res.ok) throw new Error('ログアウトできませんでした。');
    location.assign('/review' + location.search);
  } catch (err) {
    const result = document.getElementById('resultMsg');
    result.className = 'result-msg show error';
    result.textContent = err.message;
  }
});

function requireLogin() {
  const result = document.getElementById('resultMsg');
  result.className = 'result-msg show error';
  result.textContent = 'ログインし直してください';
  setTimeout(() => location.assign('/review' + location.search), 1200);
}

function toggleRevise() {
  const card = document.getElementById('commentCard');
  card.classList.toggle('show');
  if (card.classList.contains('show')) {
    document.getElementById('reviewComment').focus();
    // ボタンテキストを「送信」に変更
    const btn = document.getElementById('btnRevise');
    if (btn.textContent.includes('差し戻し')) {
      btn.innerHTML = '<i class="bi bi-send me-1"></i>コメントを送信';
      reviseReady = true;
    }
  }
}

async function handleAction(action, forceSuppress) {
  const publishInput = document.getElementById('publishAt');
  const publishAt = publishInput ? publishInput.value : '';
  const comment   = document.getElementById('reviewComment').value;
  const resultEl  = document.getElementById('resultMsg');
  const suppressCheckbox = document.getElementById('suppressTopic');
  const suppress_topic = (suppressCheckbox && suppressCheckbox.checked) || forceSuppress === true;

  // 差し戻し時はコメント必須
  if (action === 'revise' && !comment.trim()) {
    resultEl.className = 'result-msg show error';
    resultEl.textContent = '修正コメントを入力してください。';
    return;
  }

  // 「今後生成しない」が選ばれている時は確認ダイアログ
  if (suppress_topic) {
    if (!confirm('このテーマを今後生成しない設定にします（denylist に追加されます）。よろしいですか？')) {
      return;
    }
  }

  // ボタン無効化
  actionPending = true;
  document.querySelectorAll('.action-section button').forEach(b => b.disabled = true);

  try {
    if (action === 'approve') {
      // 即時202の承認要求より先に、認証の拒否を同期の応答で確かめる。
      const check = await fetch(FUNC_BASE + '/review-auth-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Review-Token': REVIEW_TOKEN },
        body: '{}',
      });
      if (check.status === 401) { requireLogin(); return; }
      if (check.status !== 204) throw new Error('承認の認証を確認できませんでした。しばらくしてからお試しください。');
    }
    // approve のみバックグラウンド関数（最大15分）にルーティングし、
    // mergeable 待機 + マージリトライが Netlify の 10秒制限に阻まれないようにする。
    // バックグラウンド関数は 202 Accepted を即返すため、結果は Chatwork 通知で受け取る。
    const endpoint = action === 'approve' ? '/review-approve-background' : '/review-' + action;
    const res = await fetch(FUNC_BASE + endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Review-Token': REVIEW_TOKEN },
      body: JSON.stringify({
        filename: FILENAME, publish_at: publishAt, comment,
        ref: REF || undefined,
        ...(EDIT_HEAD_SHA ? { head_sha: EDIT_HEAD_SHA } : {}),
        ...(EDIT_PR_NUMBER !== null ? { pr_number: EDIT_PR_NUMBER } : {}),
        ...(action === 'approve' ? { file_sha: FILE_SHA, ...(factOverrideCheck?.checked ? { fact_check_override: true } : {}) } : {}),
        suppress_topic: suppress_topic,
      }),
    });

    if (res.status === 401) { requireLogin(); return; }
    // 202 Accepted (background function) はボディが空なので JSON 解析を試みない
    const data = res.status === 202 ? {} : await res.json().catch(() => ({}));
    if (res.ok) {
      resultEl.className = 'result-msg show success';
      const suppressNote = (data.denylistAdded && data.denylistAdded.length > 0)
        ? '\\n※このテーマは今後生成しない設定に登録しました（' + data.denylistAdded.length + ' 件）。再生成も自動でスキップされます。'
        : '';
      if (action === 'approve') {
        resultEl.textContent = IS_MANUAL_EDIT
          ? '手直しを反映しています。数分後にサイトに出ます。'
          : IS_REFRESH
            ? '公開中の記事へ反映しています。数分後にサイトに出ます。'
            : '公開処理を受け付けました。PRの自動マージ（最大1分程度かかります）と公開完了通知をChatworkでお知らせします。';
      } else if (action === 'revise') {
        resultEl.textContent = IS_MANUAL_EDIT
          ? '差し戻しを伝えました。Claude が直します。' + suppressNote
          : '差し戻しを受け付けました。AIが記事を再生成中です。完了後にChatworkで通知します。' + suppressNote;
      } else if (action === 'skip') {
        resultEl.textContent = '見送りにしました。PRは自動でクローズされます。' + suppressNote;
      } else {
        resultEl.textContent = (data.message || '処理が完了しました。') + suppressNote;
      }
    } else {
      throw new Error(data.error || 'エラーが発生しました。');
    }
  } catch (err) {
    resultEl.className = 'result-msg show error';
    resultEl.textContent = err.message;
    document.querySelectorAll('.action-section button').forEach(b => b.disabled = false);
    actionPending = false;
    syncApprovalButton();
  }
}
</script>

</body>
</html>`;
}

// ── Netlify Function Handler ─────────────────────────────────────────
exports.handler = async (event) => {
  // GET のみ
  if (event.httpMethod !== 'GET') {
    return { statusCode: 405, body: JSON.stringify({ error: 'Method Not Allowed' }) };
  }

  const nonce = crypto.randomBytes(18).toString('base64url');
  const headers = reviewAuth.pageHeaders(nonce);
  const auth = reviewAuth.requireSession(event);
  if (auth.response) {
    if (auth.response.statusCode === 401) return reviewAuth.loginPage(reviewAuth.pageNext(event));
    return { ...auth.response, headers: { ...headers, ...auth.response.headers } };
  }

  const params = event.queryStringParameters || {};
  const filename = params.file;
  const ref = params.ref || '';   // draft ブランチ名（省略時は main）

  if (!filename || !/^[\w-]+\.md$/.test(filename)) {
    return {
      statusCode: 400,
      headers,
      body: '<h1>400 Bad Request</h1><p>クエリパラメータ <code>?file=ファイル名.md</code> を指定してください。</p>',
    };
  }

  try {
    // 公開中の記事の手直し PR（枝 edit/<slug>、および形が正しくない edit/ の枝）は、
    // サーバー側で毎回条件を確かめる。
    const editShape = manualEdit.isEditRefShape(ref);
    let editContext = null;
    if (editShape) {
      assertGitHubCredentials();
      editContext = await manualEdit.checkManualEditPR({
        filename,
        ref,
        findPR: githubApi.findPR,
        listPRFiles: githubApi.listPRFiles,
        getFile: githubApi.getFile,
        compareCommits: githubApi.compareCommits,
      });
    }

    // 手直し PR は、checkManualEditPR が読んだのと同じ先頭のコミット（head sha）から
    // 本文を描く。表示した版と承認する版を食い違わせない。
    // 形が正しくない edit/ の枝は、読める main を描いて理由を出す。
    let articleRef = ref;
    if (editShape) {
      if (!manualEdit.isManualEditRef(ref)) articleRef = 'main';
      else if (editContext && editContext.headSha) articleRef = editContext.headSha;
    }

    let raw;
    let fileSha = '';
    if (articleRef) {
      // ref が明示されていれば必ずその ref から取得する。
      //
      // 以前はローカル読み込みを無条件に優先していたため、記事が main にも
      // 存在する場合（公開済み・マージ済みの記事を差し戻して直しているとき）に
      // ローカル読み込みが成功してしまい、ref が黙って無視されていた。
      // その結果、下書きブランチの修正版を見に行ったつもりで main の
      // 修正前の本文が表示された（2026-08-17 に発生）。
      // 「ローカル優先」は netlify dev のためのものなので、ref 指定時は使わない。
      if (!editShape) assertGitHubCredentials();
      ({ content: raw, sha: fileSha } = await fetchPostFromGitHub(filename, articleRef));
    } else {
      try {
        // ローカルファイルがあればそちらを優先（netlify dev 用）
        raw = fetchPostLocal(filename);
      } catch {
        // ローカルになければ GitHub App 認証つき API で取得
        // 認証情報が無い場合は無認証 fallback せず明確なエラーにする
        assertGitHubCredentials();
        ({ content: raw, sha: fileSha } = await fetchPostFromGitHub(filename, undefined));
      }
    }
    const { meta, body } = parseFrontmatter(raw);

    // Markdown → HTML 変換（marked + GFM テーブル対応）
    const { marked } = require('marked');
    const bodyHtml = marked(normalizeBold(body));

    let refreshContext = null;
    if (meta.refresh_of === 'published' || ref.startsWith('draft/refresh-')) {
      try {
        const { content: mainRaw } = await fetchPostFromGitHub(filename, 'main');
        const mainArticle = parseFrontmatter(mainRaw);
        if (mainArticle.meta.review_status !== 'published') {
          refreshContext = { available: false, message: '公開中ではなくなった記事です。更新案を承認できません。' };
        } else {
          refreshContext = {
            available: true,
            diff: freshnessRefresh.diffSections(mainArticle.body, body),
          };
        }
      } catch (_) {
        refreshContext = { available: false, message: '公開中の記事を取得できませんでした。更新案を承認できません。' };
      }
    }

    return {
      statusCode: 200,
      headers,
      body: renderReviewPage(filename, meta, bodyHtml, ref, refreshContext, await fetchFactCheck(meta.slug, articleRef, body), { nonce, csrfToken: reviewAuth.csrfToken(auth.session, auth.key), fileSha }, editContext),
    };
  } catch (err) {
    const msg = String(err && err.message || err);
    // 秘密情報をログに出さないため、token / 秘密鍵は含めない（err.message は GitHub の応答のみ）
    console.error('[review-page] レビュー画面の取得に失敗しました');

    // rate limit (403) の場合は分かりやすいメッセージにする
    const isRateLimit = /rate limit|API rate limit exceeded|\b403\b/.test(msg);
    const isAuthMissing = /credentials are missing/.test(msg);

    let statusCode = 500;
    let heading = '500 Error';
    let detail = 'レビュー画面を取得できませんでした。しばらくしてから再度お試しください。';

    if (isRateLimit) {
      statusCode = 503;
      heading = '一時的にレビュー画面を表示できません';
      detail = 'GitHub API の制限に達しました。しばらく待ってから再度お試しください。' +
        '（本来は認証付きで呼び出すため通常は発生しません。継続する場合は GitHub App の認証設定をご確認ください）';
    } else if (isAuthMissing) {
      statusCode = 500;
      heading = 'GitHub 認証が未設定です';
      detail = 'GitHub App の認証情報（GH_APP_ID / GH_APP_PRIVATE_KEY / GH_APP_INSTALLATION_ID）が' +
        'Netlify 環境変数に設定されていません。設定後に再度お試しください。';
    }

    return {
      statusCode,
      headers,
      body: `<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8">` +
            `<meta name="viewport" content="width=device-width, initial-scale=1.0">` +
            `<title>${escapeHtml(heading)}</title>` +
            `<style>body{font-family:'Noto Sans JP',sans-serif;background:#f5f5f5;padding:2rem;color:#2c2c2c;}` +
            `.box{max-width:640px;margin:2rem auto;background:#fff;border-radius:12px;padding:2rem;` +
            `box-shadow:0 2px 12px rgba(0,0,0,0.08);border-left:4px solid #c62828;}` +
            `h1{font-size:1.2rem;color:#0B2045;}p{line-height:1.8;font-size:.95rem;color:#5a6572;}</style></head>` +
            `<body><div class="box"><h1>${escapeHtml(heading)}</h1><p>${escapeHtml(detail)}</p></div></body></html>`,
    };
  }
};

exports.renderReviewPage = renderReviewPage;
exports.parseFrontmatter = parseFrontmatter;
exports.renderFactCheck = renderFactCheck;
exports.REVERTED_FIX_REVIEW = REVERTED_FIX_REVIEW;
// fact-check.js の同じ名前の定数と同じ文字（試験で一致を確かめる）。
exports.QUOTE_NOT_IN_SOURCE_REASON = QUOTE_NOT_IN_SOURCE_REASON;
exports.renderFactCheckSummary = renderFactCheckSummary;
exports.fetchFactCheck = fetchFactCheck;
