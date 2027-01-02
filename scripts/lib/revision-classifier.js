'use strict';

/**
 * 差し戻しコメント分類器
 *
 * 差し戻しコメントを解析し、再生成の範囲（修正タイプ）を判定する。
 * 目的: 軽微な修正で全文再生成（コスト大）を避け、部分修正に振り分ける。
 *
 * 修正タイプ:
 *   title_only            — タイトル/サマリーの言い回しだけ（本文は変えない）
 *   table_fix             — 表 / Markdown表 / 比較表の追加・修正
 *   add_section           — 新しい見出し（章）の追加
 *   section_only          — 特定の見出し/段落だけの修正
 *   intro_conclusion_fix  — 導入文・まとめだけの修正
 *   factual_correction    — 一部の事実関係・税務表現の修正
 *   full_regenerate       — 全体構成変更・テーマ変更・suppression
 *
 * scope（再生成範囲）:
 *   frontmatter — frontmatter のみ（title_only）
 *   section     — 本文の一部セクションのみ（table_fix / section_only / add_section / intro_conclusion_fix）
 *   targeted    — 本文全体を渡すが「指摘箇所のみ最小修正」（factual_correction）
 *   full        — 全文再生成（full_regenerate）
 *
 * detectDenyIntent（denylist 由来）で禁止意図があれば必ず full_regenerate にする。
 *
 * どのルールにも当たらないコメントは、長さに関係なく targeted（指摘箇所のみ最小修正）にする。
 * full_regenerate の明示ルールは、引用（「…」「『…』」）の中だけに当たった場合は数えない。
 */

const { detectDenyIntent } = require('./denylist');

// 本文の修正を求めていることを示す語。これらを含むコメントは、
// frontmatter しか触らない title_only には振り分けない。
const BODY_EDIT_PATTERNS = [
  /本文/,
  /事実(?:誤認|関係|と異な)/,
  /(?:誤り|間違[いっ]|正しくな|不正確)/,
  /(?:記述|説明|文章|段落|箇所)[\s\S]{0,20}?(?:修正|直し|訂正|削除|変更)/,
  /(?:表|一覧|リスト)[\s\S]{0,20}?(?:修正|直し|訂正|追加)/,
  /(?:章|節|見出し)[\s\S]{0,20}?(?:追加|削除|差し替)/,
  /出典/,
];

// パターン定義（上から優先度順に評価）
const RULES = [
  {
    type: 'full_regenerate',
    scope: 'full',
    // 全面的な書き直し / テーマ変更 / 構成変更
    patterns: [
      /全体的に(?:書き直|作り直|見直)/,
      /全部(?:書き直|作り直)/,
      /一から(?:書き直|作り直)/,
      /構成(?:を|から)(?:変え|見直|練り直)/,
      /記事の(?:方向性|趣旨|テーマ)(?:を|が)(?:変え|違)/,
      /別のテーマ/,
      /テーマ(?:を|が)(?:変え|違)/,
      /根本的に/,
      // ターゲット / ペルソナの変更（タイトル含め全面的な書き直しが必要）
      /ターゲット(?:を|は|が)?[\s\S]{0,15}?(?:固定|限定|絞)/,
      /(?:対象|読者|ペルソナ)(?:を|は|が)?[\s\S]{0,15}?(?:広[くげ]|変え|限定|絞)/,
      /(?:広く|幅広く|一般的に)[\s\S]{0,20}(?:個人事業|法人|事業者)/,
      /(?:個人事業|法人|事業者)[\s\S]{0,20}(?:幅広く|広く)/,
    ],
  },
  {
    type: 'title_only',
    scope: 'frontmatter',
    // title_only は本文をまったく触らない。そのため、コメントが本文の修正も
    // 求めている場合は適用してはいけない。
    // 2026-08-27: 「タイトルを付けてください」＋「本文に事実誤認があります」の
    // コメントが冒頭のタイトル指示だけで title_only と分類され、frontmatter だけ
    // 更新されて本文の誤り（2割特例の対象者）が残ったまま完了扱いになった。
    // 2026-08-16 に table_fix で起きた事故と同じ構造。
    notPatterns: BODY_EDIT_PATTERNS,
    patterns: [
      // 「タイトルだけ」「タイトルのみ」
      /タイトル(?:だけ|のみ)/,
      // 「タイトル〜硬い/不自然/変え/直し/変更/...」
      // 動詞リストに「変更」「修正」「リネーム」「付け直」を追加し、
      // 距離制限は引用文（「old」を「new」に...）を許容するため 80 字に拡大。
      /タイトル[\s\S]{0,80}?(?:硬い|不自然|自然に|変え|変更|変わ|直し|つけ直|付け直|見直|修正|リネーム|に[しさ])/,
      // 「タイトルを〜に変更/直し/...」（距離制限なし、動詞重視）
      /タイトル[\s\S]*?(?:を|に)[\s\S]*?(?:変更|変え|直し|つけ直|付け直|修正)/,
      /(?:見出し|タイトル)が(?:硬い|長い|分かりにくい|わかりにくい)/,
      /サマリー(?:だけ|のみ|を直)/,
      // 「要約」は「サマリー」と同義。日本語表記で書かれた場合のパターン:
      //   - 要約だけ / のみ / 部分 を 変更/直し/修正/...
      //   - 要約 を/の/について 変更/直し/...
      /要約(?:だけ|のみ|部分|を|の|について)[\s\S]{0,100}?(?:変更|変え|直し|つけ直|付け直|修正|調整|変わ)/,
      /(?:メタ|meta).{0,8}(?:説明|description)(?:だけ|を直)/,
    ],
  },
  // 事実誤認は table_fix より先に判定する。
  // 2026-08-16: 「本文が事実誤認。…また比較表の該当行も修正して」という
  // コメントが /表(?:に|で|を|が|の)/ に当たって table_fix(scope=section) と
  // 分類され、表のセクションだけ差し替わって本体の誤りが残った。
  // 誤りの指摘は本文全体に及びうるので targeted（全文を渡して最小修正）にする。
  {
    type: 'factual_correction',
    scope: 'targeted',
    patterns: [
      /事実誤認/,
      /(?:誤り|間違い|まちがい)(?:が|です|でした|あり)/,
      /(?:正しく|正確に)(?:は|ありません|not)/,
      /(?:税務上|制度上|法令上)(?:の)?(?:誤|間違)/,
    ],
  },
  {
    type: 'table_fix',
    scope: 'section',
    patterns: [
      /表(?:に|で|を|が|の)/,
      /テーブル/,
      /比較表/,
      /一覧(?:表|に)/,
      /表形式/,
      /マークダウン.{0,4}表/i,
      /markdown.{0,4}(?:table|表)/i,
    ],
  },
  {
    type: 'add_section',
    scope: 'section',
    patterns: [
      /(?:章|見出し|セクション|項目|パート)(?:を)?(?:追加|足し|増やし|加え)/,
      /(?:も|を)(?:追加|入れて|加えて|盛り込)/,
      /(?:よくある誤解|具体例|事例|注意点|まとめ|手順).{0,8}(?:も|を)?(?:追加|入れて|加えて)/,
    ],
  },
  {
    type: 'intro_conclusion_fix',
    scope: 'section',
    patterns: [
      /(?:導入|リード|冒頭|書き出し)(?:文)?(?:だけ|を|が)/,
      /(?:まとめ|結論|結び|おわりに)(?:だけ|を|が)/,
      /最初の(?:段落|部分)/,
      /最後の(?:段落|部分)/,
    ],
  },
  {
    type: 'factual_correction',
    scope: 'targeted',
    patterns: [
      /(?:誤り|間違い|まちがい|誤字|事実誤認)/,
      /(?:正確|訂正|修正)(?:に|して)/,
      /(?:税率|金額|数字|年度|期限|要件)(?:が|を|の).{0,10}(?:違|誤|間違|正)/,
      /(?:法令|条文|通達|タックスアンサー).{0,10}(?:違|誤|正)/,
      /(?:事実|内容)(?:が|に).{0,6}(?:誤|違|正確でない)/,
    ],
  },
  {
    type: 'section_only',
    scope: 'section',
    patterns: [
      /この(?:章|見出し|部分|段落|セクション|表現|箇所)(?:だけ|のみ|を)/,
      /ここ(?:だけ|のみ|を)/,
      /(?:○○|特定)の(?:章|見出し|部分)/,
      /(?:この|その)(?:説明|記述)(?:だけ|を|が)/,
      // ── 「○○」（引用）+ 章/区分/部分/セクション/見出し/段落 を明示指定 ──
      // 例: 「この記事でわかること」の区分の中にある〜
      //     『○○』の章だけ直して
      //     「○○」の見出しの段落を直して
      // この型は「セクション名を引用で示している」= 章レベルの修正意図が明確なので、
      // factual_correction 等よりも先に section_only に振り、対象セクションだけを
      // LLM に渡す（トークン節約 + 修正対象明確化）。
      /[「『][^」』]{2,40}[」』]\s*の?\s*(?:章|節(?!税|約|減|目|度)|区分|部分|セクション|見出し|段落)/,
    ],
  },
];

/**
 * コメントから「対象セクションのヒント（見出し語）」を抽出する。
 * 「〜の章」「〜について」「〜の表」などからキーワードを拾う。
 */
function extractSectionHint(comment) {
  if (!comment) return '';
  const c = comment.replace(/\s+/g, ' ');
  // 「『...』の章」「「...」の見出し」「...について」など
  const quoted = c.match(/[「『]([^」』]{2,30})[」』]/);
  if (quoted) return quoted[1];
  const about = c.match(/([一-鿿ぁ-んァ-ヶA-Za-z0-9・]{2,20})(?:について|の章|の節(?!税|約|減|目|度)|の見出し|の部分|のセクション|の説明|の表)/);
  if (about) return about[1];
  return '';
}

/**
 * 正規表現 re が、text の引用（「…」「『…』」）の外にも当たるか調べる。
 * 引用の中だけに収まる一致は無視する。
 * 渡された re 自体（lastIndex・フラグ）は変えない。
 */
function matchesOutsideQuotes(re, text) {
  const source = String(text || '');
  const quoteRanges = [];
  const quoteRe = /「[^」]*」|『[^』]*』/g;
  let quoteMatch;
  while ((quoteMatch = quoteRe.exec(source))) {
    quoteRanges.push([quoteMatch.index, quoteMatch.index + quoteMatch[0].length]);
  }

  const flags = re.flags.replace(/g/g, '') + 'g';
  const scan = new RegExp(re.source, flags);
  let match;
  while ((match = scan.exec(source))) {
    const start = match.index;
    const end = start + match[0].length;
    const insideQuote = quoteRanges.some(([qStart, qEnd]) => start >= qStart && end <= qEnd);
    if (!insideQuote) return true;
    // 重なる一致も調べるため、一致位置の次の文字から探し直す。
    scan.lastIndex = start + 1;
  }
  return false;
}

/**
 * 差し戻しコメントを分類する。
 * @returns {Object} { type, scope, sectionHint, reason, denySuppression }
 */
function classifyRevision(comment) {
  const text = (comment || '').replace(/\s+/g, ' ').trim();

  // 0. 禁止意図（denylist）→ 必ず full_regenerate（suppression）
  if (detectDenyIntent(text)) {
    return {
      type: 'full_regenerate',
      scope: 'full',
      sectionHint: '',
      reason: '禁止意図を検出（topic suppression のため全文再生成扱い）',
      denySuppression: true,
    };
  }

  // 1. ルール順にマッチ判定
  for (const rule of RULES) {
    // notPatterns に当たるコメントは、このルールでは扱えない（次のルールへ）
    if (rule.notPatterns && rule.notPatterns.some(re => re.test(text))) continue;
    for (const re of rule.patterns) {
      // full_regenerate は、引用した記事の文章の中だけに当たった一致を数えない。
      const matched = rule.type === 'full_regenerate'
        ? matchesOutsideQuotes(re, text)
        : re.test(text);
      if (matched) {
        return {
          type: rule.type,
          scope: rule.scope,
          sectionHint: rule.scope === 'section' || rule.scope === 'targeted'
            ? extractSectionHint(text)
            : '',
          reason: `パターン一致: ${re}`,
          denySuppression: false,
        };
      }
    }
  }

  // 2. どのルールにも当てはまらないコメント → targeted（最小修正）
  //    （全文再生成はコストが高いので、長さに関係なく「指摘箇所のみ最小修正」に倒す）
  return {
    type: 'factual_correction',
    scope: 'targeted',
    sectionHint: extractSectionHint(text),
    reason: 'デフォルト: 指摘箇所のみ最小修正（部分修正優先）',
    denySuppression: false,
  };
}

// 連番で揃った行頭番号だけを分割し、番号を含む原文を保持する。
function splitRevisionPoints(comment) {
  const text = String(comment || '');
  const lines = text.split(/\r?\n/);
  const candidates = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trimStart();
    const numeric = line.match(/^(?:([0-9０-９]+)([.．)）、])|\(([0-9０-９]+)\)|（([0-9０-９]+)）)/);
    const circled = line.match(/^[①-⑳]/);
    if (circled) {
      candidates.push({ index, no: circled[0].charCodeAt(0) - '①'.charCodeAt(0) + 1, kind: 'circled' });
    } else if (numeric) {
      candidates.push({ index, no: Number((numeric[1] || numeric[3] || numeric[4]).normalize('NFKC')),
        kind: numeric[3] || numeric[4] ? 'parentheses' : numeric[2].normalize('NFKC') });
    }
  }
  const starts = candidates.filter(s => s.kind === candidates[0].kind);
  if (starts.length < 2 || starts.some((s, i) => s.no !== i + 1)) {
    return { preface: text.trim(), points: [] };
  }
  return {
    preface: lines.slice(0, starts[0].index).join('\n').trim(),
    points: starts.map((s, i) => ({
      no: s.no,
      text: lines.slice(s.index, starts[i + 1]?.index ?? lines.length).join('\n').trim(),
    })),
  };
}

/**
 * 分類結果が「明示の全文書き直し」かどうか。
 * コメントの明示ルール（パターン一致）で full_regenerate になった場合だけ true。
 */
function isExplicitFullRewrite(classification) {
  return Boolean(classification) &&
    classification.type === 'full_regenerate' &&
    !classification.denySuppression &&
    String(classification.reason || '').startsWith('パターン一致:');
}

module.exports = {
  BODY_EDIT_PATTERNS,
  classifyRevision,
  extractSectionHint,
  matchesOutsideQuotes,
  isExplicitFullRewrite,
  splitRevisionPoints,
  RULES,
};
