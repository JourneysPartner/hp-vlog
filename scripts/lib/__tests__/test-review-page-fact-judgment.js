'use strict';

// 採らなかった AI の食い違いを承認画面に出す試験。通信は行わない。
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const page = require('../../../netlify/functions/review-page');
const F = require('../../../scripts/lib/fact-check');
const cases = require('../../../docs/codex-tasks/fact-judgment/fixtures/cases.json');
const c25 = cases.pr796_evening.c25, c43 = cases.pr809.c43;
const REVIEW = 'AI は食い違いと答えた（確かめで採らなかった）';
const URL2020 = 'https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/2020.htm';
const URL60 = 'https://laws.e-gov.go.jp/law/337AC0000000066#Mp-At_60';
const QUOTE2020 = '対象者または対象物確定申告をする必要がある方その年分の所得金額の合計額が所得控除の合計額を超える場合で、確定申告をする必要があります。';
const QUOTE60 = '２　延滞税の額は、前項各号に規定する国税の法定納期限の翌日からその国税を完納する日までの期間の日数に応じて計算した額とする。';
const tests = [];
const test = (group, name, run) => tests.push({ group, name, run });

function escape(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function record(extra = {}) {
  return { version: 1, slug: 'test', status: 'ok', claims: [], rechecked: [], corrections: [],
    remaining: [], review_items: [], evidence: {}, summary: '', ...extra };
}
function item(extra = {}) {
  return { id: 'c1', sentence: '確認する文です。', heading: '見出し', type: '判定', subject: '制度', claim: '要約',
    s: 10, status: REVIEW, reject_reason: '資料の番号がこの主張の候補でない', ...extra };
}
function aiItem(extra = {}) {
  return item({ id: 'c3', sentence: c25.claim.sentence, heading: c25.claim.heading, type: '判定',
    subject: '20万円ルール', claim: c25.claim.claim, s: 45,
    rejected_answer: { status: '食い違い', correct: '申告の義務は、所得金額にかかわらず残ります。',
      title: '確定申告', url: URL2020, quote: QUOTE2020, evidence: URL2020 }, ...extra });
}
const missing = { id: 'c1', sentence: '資料が見つからなかった文です。', heading: '別の見出し', type: '判定',
  subject: '制度', claim: '要約', s: 5, status: '資料なし' };
function summary(rec) { return page.renderFactCheckSummary({}, rec); }
function detail(rec) { return page.renderFactCheck({}, rec); }
function between(html, start, end) {
  const at = html.indexOf(start);
  assert.ok(at >= 0, start);
  return html.slice(at, html.indexOf(end, at));
}

test('画面', 'T15: 要点と詳細の両方に警告の枠を出し、文・AI の指摘・理由・資料・引用を出す', () => {
  const rec = record({ review_items: [missing, aiItem()] });
  for (const html of [summary(rec), detail(rec)]) {
    assert.ok(html.includes('data-ai-contradictions'));
    assert.ok(html.includes('AI は食い違いと答えたが、機械の確かめで採らなかった文 1 件（承認は止めていません。公開前に内容を確かめてください）'));
    assert.ok(html.includes(c25.claim.sentence));
    assert.ok(html.includes('AI の指摘（食い違い）: 申告の義務は、所得金額にかかわらず残ります。'));
    assert.ok(html.includes('機械が採らなかった理由: 資料の番号がこの主張の候補でない'));
    assert.ok(html.includes(`href="${URL2020}" target="_blank" rel="noopener"`));
    assert.ok(html.includes('確定申告'));
    assert.ok(html.includes(`<blockquote>${QUOTE2020}</blockquote>`));
  }
  // 畳んだ一覧には同じ文を出さず、件数と内訳は残りの行で数える。
  const top = summary(rec);
  assert.ok(top.includes('人が確かめる箇所 2 件'));
  const folded = between(detail(rec), '<details><summary>人が確かめる箇所', '</details>');
  assert.equal(folded.includes(c25.claim.sentence), false);
  assert.ok(folded.includes('人が確かめる箇所 1 件'));
  assert.ok(!detail(record({ review_items: [aiItem()] })).includes('<details><summary>人が確かめる箇所'));
});

test('画面', 'T15: 期限の書き漏れの見出しと、住民税の行を後ろにまとめる', () => {
  const deadline = aiItem({ id: 'c4', sentence: c43.claim.sentence, heading: c43.claim.heading, type: '期限',
    subject: '延滞税', claim: c43.claim.claim, s: 81,
    rejected_answer: { status: '期限の書き漏れ', correct: '延滞税は年14.6%です。', title: '国税通則法 延滞税',
      url: URL60, quote: QUOTE60, evidence: 'law:tsusoku_hou:60' } });
  const resident = aiItem({ id: 'c5', sentence: '住民税の申告も必要です。', subject: '住民税', s: 1,
    rejected_answer: { status: '食い違い', correct: '住民税は市町村に申告します。', title: '住民税',
      url: 'https://example.invalid/resident', quote: '', evidence: 'e5' } });
  const html = summary(record({ review_items: [deadline, resident, missing] }));
  assert.ok(html.includes('AI の指摘（期限の書き漏れ）:'));
  assert.ok(html.includes('AI の指摘（食い違い）: 住民税は市町村に申告します。'));
  const heading = '住民税に関する指摘（国税の資料では確かめられないことがあります）';
  assert.ok(html.includes(heading));
  assert.ok(html.indexOf('住民税の申告も必要です。') > html.indexOf(heading));
  assert.ok(html.indexOf(heading) > html.indexOf('期限後申告の税金は'));
});

test('画面', 'T15: AI の文・題名・理由をエスケープし、https 以外はリンクにしない', () => {
  const hostile = aiItem({
    reject_reason: '<script>alert("reason")</script>',
    rejected_answer: { status: '食い違い', correct: '<script>alert("correct")</script>',
      title: '<script>alert("title")</script>', url: 'javascript:alert(1)', quote: '<script>alert("quote")</script>', evidence: 'e1' },
  });
  for (const html of [summary(record({ review_items: [hostile] })), detail(record({ review_items: [hostile] }))]) {
    assert.equal(html.includes('<script>'), false);
    assert.ok(html.includes('&lt;script&gt;alert(&quot;correct&quot;)&lt;/script&gt;'));
    assert.ok(html.includes('&lt;script&gt;alert(&quot;title&quot;)&lt;/script&gt;'));
    assert.ok(html.includes('&lt;script&gt;alert(&quot;reason&quot;)&lt;/script&gt;'));
    assert.ok(html.includes('&lt;script&gt;alert(&quot;quote&quot;)&lt;/script&gt;'));
    assert.equal(html.includes('href="javascript:'), false);
  }
});

test('画面', 'T16: 古い記録・新しい欄の無い記録・plan2-s11 の実物でも例外なく出る', () => {
  const oldNamed = record({ review_items: [aiItem({
    rejected_answer: { status: '食い違い', evidence: 'old-evidence' } })] });
  for (const html of [summary(oldNamed), detail(oldNamed)]) {
    assert.ok(html.includes('data-ai-contradictions'));
    assert.ok(html.includes('AI の指摘（食い違い）: 記録なし'));
    assert.ok(html.includes('AI が見た資料: old-evidence'));
    assert.equal(html.includes('undefined'), false);
  }
  for (const rec of [record(), record({ review_items: undefined })]) {
    assert.equal(summary(rec).includes('data-ai-contradictions'), false);
    assert.equal(detail(rec).includes('data-ai-contradictions'), false);
  }
  const real = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../data/fact-check/influencer-unfiled-income-tax-return.json'), 'utf8'));
  for (const html of [summary(real), detail(real)]) {
    assert.equal(html.includes('data-ai-contradictions'), false);
    assert.ok(html.includes('事実の照合') || html.includes('照合の要点'));
  }
});

test('画面', 'T17: 案内に変えた箇所と未解決の資料なしに AI の指摘を 1 行足す', () => {
  const corrected = record({
    corrections: [{ id: 'c1', before: '元の文です。', after: '案内の文です。', generalized: true, resolved: true }],
    claims: [{ id: 'c1', sentence: '元の文です。', rejected_answer: { status: '食い違い', correct: '申告の義務は残ります。' } }],
  });
  assert.ok(detail(corrected).includes('AI の指摘: 申告の義務は残ります。'));
  const noCorrect = record({
    corrections: [{ id: 'c1', before: '元の文です。', after: '案内の文です。', generalized: true, resolved: true }],
    claims: [{ id: 'c1', sentence: '元の文です。', rejected_answer: { status: '食い違い' } }],
  });
  assert.equal(detail(noCorrect).includes('AI の指摘:'), false);

  const remaining = record({ remaining: [{ sentence: '資料なしの文です。', status: '資料なし',
    rejected_answer: { status: '食い違い', correct: '申告の義務は残ります。' } }] });
  const html = summary(remaining);
  assert.ok(html.includes('資料なしの記述が未解決です。'));
  assert.ok(html.includes('AI の指摘: 申告の義務は残ります。'));
  const plain = summary(record({ remaining: [{ sentence: '資料なしの文です。', status: '資料なし' }] }));
  assert.ok(plain.includes('資料なしの記述が未解決です。'));
  assert.equal(plain.includes('AI の指摘:'), false);
});

test('画面', 'T26: correct が無い期限の書き漏れは見出しも期限にする', () => {
  const deadline = aiItem({ id: 'c4', sentence: c43.claim.sentence, type: '期限', subject: '延滞税',
    claim: c43.claim.claim, s: 81, rejected_answer: { status: '期限の書き漏れ', evidence: 'law:tsusoku_hou:60' } });
  const contradiction = aiItem({ id: 'c5', rejected_answer: { status: '食い違い', evidence: URL2020 } });
  const html = summary(record({ review_items: [deadline, contradiction] }));
  assert.ok(html.includes('AI の指摘（期限の書き漏れ）: 記録なし'));
  assert.ok(html.includes('AI の指摘（食い違い）: 記録なし'));
});

test('画面', 'T27: 原文と一致しなかった引用にだけ断りを付け、引用はエスケープする', () => {
  const quote = '<script>alert("quote")</script>';
  const mismatched = aiItem({ reject_reason: '引用が資料に無い',
    rejected_answer: { status: '食い違い', correct: '申告の義務は残ります。', title: '確定申告',
      url: URL2020, quote, evidence: URL2020 } });
  const other = aiItem({ id: 'c6', sentence: '別の確認する文です。', reject_reason: '引用が短い・数字が引用の近くに無い',
    rejected_answer: { status: '食い違い', correct: '別の内容です。', title: '確定申告', url: URL2020,
      quote: '資料にある引用です。', evidence: URL2020 } });
  for (const html of [summary(record({ review_items: [mismatched, other] })), detail(record({ review_items: [mismatched, other] }))]) {
    const note = '資料の原文と一致しなかった引用です（AI が指した番号の文を機械が切り出したもの）';
    assert.equal(html.split(note).length - 1, 1);
    assert.ok(html.includes(`${note}</div><blockquote>&lt;script&gt;alert(&quot;quote&quot;)&lt;/script&gt;</blockquote>`));
    assert.ok(html.includes('<blockquote>資料にある引用です。</blockquote>'));
    assert.equal(html.includes('<script>'), false);
  }
});

test('画面', 'T32: 引用が資料に無い理由の文字が fact-check.js と同じ', () => {
  assert.equal(page.QUOTE_NOT_IN_SOURCE_REASON, F.QUOTE_NOT_IN_SOURCE_REASON);
  assert.equal(page.QUOTE_NOT_IN_SOURCE_REASON, '引用が資料に無い');
  const item = aiItem({ reject_reason: page.QUOTE_NOT_IN_SOURCE_REASON,
    rejected_answer: { status: '食い違い', correct: '申告の義務は残ります。', title: '確定申告',
      url: URL2020, quote: '資料に無い引用です。', evidence: URL2020 } });
  const html = summary(record({ review_items: [item] }));
  assert.ok(html.includes('資料の原文と一致しなかった引用です（AI が指した番号の文を機械が切り出したもの）</div><blockquote>資料に無い引用です。</blockquote>'));
});

let passed = 0;
for (const t of tests) {
  try { t.run(); passed++; console.log(`PASS 試験${t.group}: ${t.name}`); }
  catch (error) { console.error(`FAIL 試験${t.group}: ${t.name}\n${error.stack}`); }
}
console.log(`画面: PASS ${passed} / FAIL ${tests.length - passed}`);
if (passed !== tests.length) process.exitCode = 1;
