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
 * full_regenerate は、引用の外にある 1 つの依頼の文が、まるごと「記事全体の書き直し」か
 * 「記事の読者の変更」をはっきり頼む形のときだけ選ぶ。引用の中は根拠にしない
 * （閉じ忘れ等は疑わしいところを引用として扱う）。依頼の形（〜して・〜してください 等）でない
 * 説明・意見・理由・否定は依頼として数えない。読者の変更は、記事の読者・ターゲットを
 * はっきり言って人や事業者の種類を変えるときだけ数える（税の用語としての「対象」だけでは数えない）。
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

// 部分を指す語・否定・読点は、文の切り出し（requestClauses）と組み合わせた
// 依頼の形の正規表現で扱う。詳細は WHOLE_ARTICLE_PATTERNS / READER_CHANGE_PATTERNS を参照。

const SEP = '[、，,]?';
// 文頭に置いてよい、つなぎの語・お願いの前置き（この一覧は改行の判定でも使う）
const LEAD_WORDS = 'そのうえで|その上で|そして|それから|あわせて|併せて|さらに|加えて|また|あと|それと|なお|次に|最後に|改めて|もう一度|一度|再度|やはり|やっぱり|ぜひ|是非|できれば|できたら|可能なら|可能であれば|今回は|お手数ですが|お手数をおかけしますが|恐れ入りますが|恐縮ですが|すみませんが|すみません|すいません|申し訳ありませんが|申し訳ありません|申し訳ないのですが';
// 文頭に置いてよい、つなぎの語・お願いの前置き（くり返し可）
const LEAD = `(?:(?:${LEAD_WORDS})[、，,]?)*`;
// 記事そのものを指す語
const ARTICLE = '(?:(?:この|本)?記事(?:全体|の全体|の本文)?|本文(?:全体)?|文章全体|文章|全文|全体)';
// 記事全体を表す副詞
const WHOLE_ADV = '(?:全体的に|全面的に|根本的に|抜本的に|最初から|ゼロから|一から|イチから|全部|すべて|全て|全文)';
const WHOLE_ADJ = '(?:全面的な|全体的な|根本的な|抜本的な)';
const AGAIN = '(?:もう一度|再度|改めて|一度)?';
const MANNER = '(?:(?:もっと|もう少し|少し)?(?:分かりやすく|わかりやすく|読みやすく|簡潔に|やさしく|易しく|丁寧に|具体的に))?';
const REWRITE_TE = '(?:書き直して|書きなおして|作り直して|作りなおして|書き換えて|書きかえて|リライトして|練り直して|考え直して|作成し直して|一新して)';
const REWRITE_NOUN = '(?:書き直し|作り直し|リライト|書き換え|練り直し)';
// て形の後ろに続く依頼の語尾（無くてもよい = 「〜して」で終わる）
const REQ = '(?:ください|下さい|くださいませ|くれ|ほしい|欲しい|ほしいです|欲しいです|ほしいと思います|欲しいと思います|もらえますか|もらえませんか|もらえる|もらえると(?:助かります|幸いです|嬉しいです|ありがたいです)|もらいたい|もらいたいです|いただけますか|いただけませんか|いただけると(?:助かります|幸いです|嬉しいです|ありがたいです)|いただきたい|いただきたいです|いただければ(?:と思います|幸いです)?|くれますか|くれませんか|もらってもいいですか|いただいてもいいですか|いただいてもよろしいですか)?';
// 名詞 ＋ お願いします
const ASK_NOUN = '(?:を|で)?お願い(?:します|いたします|できますか|できませんか|したいです)?';
// 人や事業者の種類（「の」「を」「は」「が」「も」「で」・読点を中に含まない。「〜の方」は可）
const PERSON_END = '(?:者|主|層|人|の方|様|さん|家|員|士|師|オーナー|法人|企業|会社|事業者|個人|全般|全体|以外|世代|シニア|学生|フリーランス|サラリーマン)';
const PERSON_PLAIN = `[^、，,。をはがもでの\\s]{0,16}?${PERSON_END}`;
const PERSON = `(?:\\uE001+|${PERSON_PLAIN})`;
const READER_OBJ = '(?:対象読者|想定読者|読者層|読者|ターゲット読者|ターゲット層|ターゲット|ペルソナ|記事の対象)';
const READER_VERB = '(?:広げて|広くして|変えて|変更して|限定して|絞って|絞り込んで|固定して|切り替えて)';

// 記事全体の書き直し（この順）
const WHOLE_ARTICLE_PATTERNS = [
  // W1a 副詞で記事全体を言う:「全体的に書き直して」「文章を全体的に書き直して」「全体的に、書き直して」「全体的に構成を見直して書き直して」
  new RegExp(`^${LEAD}(?:${ARTICLE}(?:を|は|も)?${SEP})?${WHOLE_ADV}${SEP}${AGAIN}${MANNER}(?:(?:構成を)?見直して)?${REWRITE_TE}${REQ}$`),
  // W1b 記事そのものを目的語にする:「記事全体を書き直して」「全文を書き直して」「本文を書き直して」
  new RegExp(`^${LEAD}${ARTICLE}(?:を|は|も)${SEP}${AGAIN}${MANNER}(?:(?:構成を)?見直して)?${REWRITE_TE}${REQ}$`),
  // W2a / W2b 名詞 ＋ お願いします:「全面的な書き直しをお願いします」「記事全体の書き直しをお願いします」
  new RegExp(`^${LEAD}(?:${ARTICLE}の)?(?:${WHOLE_ADJ}|${WHOLE_ADV})${REWRITE_NOUN}${ASK_NOUN}$`),
  new RegExp(`^${LEAD}${ARTICLE}の${REWRITE_NOUN}${ASK_NOUN}$`),
  // W3 構成:「構成を見直して」「記事の構成を見直して」「全体的に構成を見直して書き直して」
  new RegExp(`^${LEAD}(?:${ARTICLE}の?${SEP})?(?:${WHOLE_ADV}${SEP})?構成(?:を|から)${SEP}(?:変えて|見直して|練り直して|作り直して|組み直して|組み立て直して)(?:${REWRITE_TE})?${REQ}$`),
  // W4 テーマ・方向性:「テーマを変えて」「記事の方向性を変えて」
  new RegExp(`^${LEAD}(?:${ARTICLE}の)?(?:テーマ|方向性|趣旨|切り口)を${SEP}(?:変えて|変更して)${REQ}$`),
  // W5 別のテーマ:「別のテーマで書いて」「別のテーマにして」
  new RegExp(`^${LEAD}(?:${ARTICLE}を)?別のテーマ(?:で|に)${SEP}(?:書いて|書き直して|作り直して|作って|して|変えて)${REQ}$`),
  // W6 根本的に見直す:「根本的に見直して」
  new RegExp(`^${LEAD}(?:${ARTICLE}を)?(?:根本的に|抜本的に)${SEP}(?:見直して|変えて|考え直して)${REQ}$`),
];

// 記事の読者・ターゲットの変更（この順）
const READER_CHANGE_PATTERNS = [
  // R1「ターゲットを美容室オーナーに絞って」「読者を「個人事業主全般」に広げて」「ターゲットを個人事業主から法人に変えて」「読者を変えて」
  new RegExp(`^${LEAD}(?:${ARTICLE}の)?${READER_OBJ}(?:を|は)${SEP}(?:${PERSON}から${SEP})?(?:${PERSON}(?:に|へ)${SEP})?${READER_VERB}${REQ}$`),
  // R2「ターゲットが広すぎるので絞って」（「ターゲットが広すぎます」だけは依頼でないので当たらない）
  new RegExp(`^${LEAD}(?:${ARTICLE}の)?(?:ターゲット|ペルソナ|対象読者|想定読者|読者層|読者)が(?:広|狭)すぎる(?:ので|から|ため)${SEP}(?:もっと|もう少し|少し)?(?:絞って|絞り込んで|広げて|限定して)${REQ}$`),
  // R3「法人向けの記事にして」
  new RegExp(`^${LEAD}(?:${ARTICLE}を${SEP})?(?:広く|幅広く|一般的に)?${PERSON}向けの記事(?:に|へ)${SEP}(?:して|変えて|変更して|書き直して|作り直して)${REQ}$`),
  // R4「記事を初心者向けに書き直して」「個人事業主全般向けに書き直して」「広く「個人事業主」向けに書き直して」
  new RegExp(`^${LEAD}(?:${ARTICLE}(?:を|は)${SEP})?(?:${WHOLE_ADV}${SEP})?(?:広く|幅広く|一般的に)?${PERSON}向けに${SEP}(?:${REWRITE_TE}|変えて|変更して|して)${REQ}$`),
];

// パターン定義（上から優先度順に評価）
const RULES = [
  {
    type: 'full_regenerate',
    scope: 'full',
    // 全面的な書き直し / テーマ変更 / 構成変更 / 読者・ターゲットの変更
    patterns: [...WHOLE_ARTICLE_PATTERNS, ...READER_CHANGE_PATTERNS],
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

const QUOTE_OPEN_TO_CLOSE = { '「': '」', '『': '』', '“': '”', '‘': '’' };
const QUOTE_CLOSERS = new Set(['」', '』', '”', '’']);
const ANY_QUOTE_CHAR = /[「」『』“”‘’"]/;

/**
 * テキスト中の引用の範囲 [start, end)（括弧を含む、いちばん外側のもの）を返す。
 * 入れ子は外側 1 つにまとめ、閉じていない開き括弧は末尾まで、
 * 開き括弧の無い閉じ括弧は前の範囲の終わり（無ければ先頭）からとする。
 */
function scanQuoteRanges(text) {
  const source = String(text || '');
  const stack = [];
  const ranges = [];
  let lastEnd = 0;
  const closeRange = (entry, end) => {
    if (end > entry.start) ranges.push([entry.start, end]);
    if (end > lastEnd) lastEnd = end;
  };
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (QUOTE_OPEN_TO_CLOSE[ch]) {
      stack.push({ open: ch, close: QUOTE_OPEN_TO_CLOSE[ch], start: i });
      continue;
    }
    if (ch === '"') {
      let idx = -1;
      for (let k = stack.length - 1; k >= 0; k--) {
        if (stack[k].open === '"') { idx = k; break; }
      }
      if (idx >= 0) {
        const entry = stack[idx];
        stack.length = idx;
        if (stack.length === 0) closeRange(entry, i + 1);
      } else {
        stack.push({ open: '"', close: '"', start: i });
      }
      continue;
    }
    if (QUOTE_CLOSERS.has(ch)) {
      let idx = -1;
      for (let k = stack.length - 1; k >= 0; k--) {
        if (stack[k].close === ch) { idx = k; break; }
      }
      if (idx >= 0) {
        const entry = stack[idx];
        stack.length = idx;
        if (stack.length === 0) closeRange(entry, i + 1);
      } else {
        const start = lastEnd;
        if (i + 1 > start) ranges.push([start, i + 1]);
        if (i + 1 > lastEnd) lastEnd = i + 1;
      }
    }
  }
  if (stack.length > 0) {
    const start = stack[0].start;
    if (source.length > start) ranges.push([start, source.length]);
  }
  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range[0] < last[1]) {
      if (range[1] > last[1]) last[1] = range[1];
    } else {
      merged.push(range.slice());
    }
  }
  return merged;
}

/**
 * 文字列の長さを変えずに、引用の範囲（括弧を含む）を塗りつぶした文字列を返す。
 * 引用の中身が人や事業者の種類（PERSON_PLAIN）にまるごと当たるときは \uE001、
 * それ以外は \uE000。
 */
function maskQuotes(text) {
  const source = String(text || '');
  const ranges = scanQuoteRanges(source);
  if (!ranges.length) return source;
  const out = source.split('');
  for (const [start, end] of ranges) {
    let inner = source.slice(start, end);
    if (inner && ANY_QUOTE_CHAR.test(inner[0])) inner = inner.slice(1);
    if (inner && ANY_QUOTE_CHAR.test(inner[inner.length - 1])) inner = inner.slice(0, -1);
    inner = inner.replace(/[「」『』“”‘’"]/g, '').trim();
    const fill = new RegExp(`^${PERSON_PLAIN}$`).test(inner) ? '\uE001' : '\uE000';
    for (let i = Math.max(0, start); i < Math.min(out.length, end); i++) out[i] = fill;
  }
  return out.join('');
}

/**
 * 正規表現 re が、text の引用の外にも当たるか調べる。
 * 引用の中だけに収まる一致は無視する。
 * 渡された re 自体（lastIndex・フラグ）は変えない。
 */
function matchesOutsideQuotes(re, text) {
  const source = String(text || '');
  const quoteRanges = scanQuoteRanges(source);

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

const CLAUSE_DIRECTIVE_END_RE = /(?:ください|下さい|くださいませ|お願いします|お願いいたします|ます|です|ました|でした|ません)$/;
const CLAUSE_END_PUNCT_RE = /[。．！!？?]$/;
const AFTER_LEAD_WORD_RE = new RegExp(`^(?:${LEAD_WORDS})`);
const STARTS_HIRAGANA_RE = /^[\u3041-\u3096]/;
const CONTINUE_WORDS_RE = /^(?:そのうえで|その上で|そして|それから|あわせて|併せて|さらに|加えて|最後に)/;
const DIRECTIVE_SPLIT_WORDS = ['お願いいたします', 'お願いします', 'ください', '下さい'];
const DIRECTIVE_NO_SPLIT_RE = /^(?:と|って|という|とは|なんて|ませ|ね|よ|な)/;
const BULLET_PREFIX_RE = /^\s*(?:[・･\-－‐*＊•●○◦■□→]+|[0-9０-９]+[.．)）、]|\([0-9０-９]+\)|（[0-9０-９]+）|[①-⑳])\s*/;

function cleanRequestClause(clause) {
  let text = String(clause || '');
  let previous;
  do {
    previous = text;
    text = text.replace(BULLET_PREFIX_RE, '');
  } while (text !== previous);
  return text.replace(/\s+/g, '').replace(/[。．！!？?、，,]+$/, '');
}

/**
 * コメント（空白を正規化する前の元の文字列）を、引用を塗りつぶしたうえで
 * 依頼の文に切り出す。区切り: 句点・改行（句点の直後・空行・
 * 言い切りのあとに新しい文の始まりが続くときだけ）・
 * 依頼の言い切り（ください など）・読点の直後に続くつなぎの語。
 */
function requestClauses(comment) {
  const raw = String(comment || '');
  const masked = maskQuotes(raw);
  const clauses = [];
  let buf = '';
  const flush = () => {
    const cleaned = cleanRequestClause(buf);
    if (cleaned) clauses.push(cleaned);
    buf = '';
  };
  for (let i = 0; i < masked.length; i++) {
    const ch = masked[i];
    if (ch === '\r' || ch === '\n') {
      let len = 1;
      if (ch === '\r' && masked[i + 1] === '\n') len = 2;
      const before = buf.replace(/\s+$/, '');
      if (before.length === 0) {
        flush();
      } else {
        const rest = masked.slice(i + len);
        const nextLineEnd = rest.search(/[\r\n]/);
        const nextLine = nextLineEnd === -1 ? rest : rest.slice(0, nextLineEnd);
        const after = rest.replace(/^[^\S\r\n]+/, '');
        const splitHere =
          CLAUSE_END_PUNCT_RE.test(before) ||
          /^\s*$/.test(nextLine) ||
          (CLAUSE_DIRECTIVE_END_RE.test(before) &&
            (!STARTS_HIRAGANA_RE.test(after) || AFTER_LEAD_WORD_RE.test(after)));
        if (splitHere) flush();
        else buf += masked.slice(i, i + len);
      }
      i += len - 1;
      continue;
    }
    if ('。．！!？?'.includes(ch)) {
      buf += ch;
      flush();
      continue;
    }
    buf += ch;
    const directive = DIRECTIVE_SPLIT_WORDS.find(word => buf.endsWith(word));
    if (directive) {
      const next = masked[i + 1] || '';
      if (next && !/[。．！!？?、，,\s\r\n]/.test(next) &&
        !DIRECTIVE_NO_SPLIT_RE.test(masked.slice(i + 1))) {
        flush();
        continue;
      }
    }
    if (ch === '、' || ch === '，' || ch === ',') {
      let j = i + 1;
      while (j < masked.length && /\s/.test(masked[j])) j++;
      if (CONTINUE_WORDS_RE.test(masked.slice(j))) {
        buf = buf.slice(0, -1);
        flush();
        i = j - 1;
      }
    }
  }
  flush();
  return clauses;
}

const KEEP_FIELD = [
  /(?:タイトル|題名|要約|サマリー)(?:だけ|自体)?(?:は|を|も|については|には)?(?:そのまま|一切|絶対に?|全く|今のまま)?(?:変え|変更|変わ|いじ|触|直さ|修正|見直さ)[^。]{0,6}?(?:ないで|ずに|せず|ません(?!か)|ないよう|なくて|ない(?![かの？?]|でしょうか|ですか))/,
  /(?:タイトル|題名|要約|サマリー)(?:だけ|自体)?(?:は|も)(?:そのまま|今のまま|このまま|現状のまま)/,
];

const FM_CHANGE = '(?:変え|変更|直(?!接)|修正|付け直|つけ直|付けて|つけて|見直|改め|調整|短く|長く|簡潔に|自然に|分かりやすく|わかりやすく|硬い|かたい|不自然|長い|分かりにくい|わかりにくい|リネーム|差し替|入れ替|反映|入れて|加えて|含めて|外して|削って|削除|消して|に(?:して|する|しましょう))';
const FM_NOT_NEGATED = '(?![^、，,。]{0,6}?(?:ないで|ずに|せず|ません(?!か)|ないよう|なくて|なくても|なくていい|不要|必要はな|必要ない|ない(?![かの？?]|でしょうか|ですか)))';
const TITLE_CHANGE = new RegExp(`(?:タイトル|題名)[^、，,。]{0,30}?${FM_CHANGE}${FM_NOT_NEGATED}`);
const SUMMARY_CHANGE = new RegExp(`(?:要約|サマリー|summary|メタ説明|メタディスクリプション|(?:メタ|meta)\\s?description)(?!する|すると|すれば|して|した|しま)[^、，,。]{0,30}?${FM_CHANGE}${FM_NOT_NEGATED}`, 'i');

// タイトル・要約の「そのままにする句」を探すための小さい句。
const SMALL_CLAUSE_SUFFIXES = ['けれども', 'けれど', 'けど', 'ですが', 'ますが', 'のに', 'ので', 'ため'];

function scanSmallClauses(comment) {
  const raw = String(comment || '');
  const masked = maskQuotes(raw);
  const ranges = [];
  let start = 0;
  const flush = end => {
    if (end > start) ranges.push({ start, end, text: masked.slice(start, end) });
    start = end;
  };
  for (let i = 0; i < masked.length; i++) {
    const ch = masked[i];
    if (ch === '\r' || ch === '\n') {
      let len = 1;
      if (ch === '\r' && masked[i + 1] === '\n') len = 2;
      const before = masked.slice(start, i).replace(/\s+$/, '');
      if (!/(?:は|も|を|には|については|では)$/.test(before)) {
        flush(i);
        start = i + len;
      }
      i += len - 1;
      continue;
    }
    if ('、，,。．！!？?'.includes(ch)) {
      if (ch === '、' || ch === '，' || ch === ',') {
        const before = masked.slice(start, i).replace(/\s+$/, '');
        if (/(?:は|も|を|には|については|では)$/.test(before)) continue;
      }
      flush(i + 1);
      continue;
    }
    const before = masked.slice(start, i + 1);
    if (SMALL_CLAUSE_SUFFIXES.some(suffix => before.endsWith(suffix))) flush(i + 1);
  }
  flush(masked.length);
  return ranges;
}

function isKeepFieldClause(clauseText) {
  const normalized = String(clauseText || '').replace(/[\uE000\uE001\s、，,]/g, '');
  return KEEP_FIELD.some(re => re.test(normalized));
}

function maskKeepFieldClauses(comment) {
  const raw = String(comment || '');
  const ranges = scanSmallClauses(raw).filter(range => isKeepFieldClause(range.text));
  if (!ranges.length) return raw;
  let out = '';
  let last = 0;
  for (const range of ranges) {
    out += raw.slice(last, range.start);
    out += ' '.repeat(range.end - range.start);
    last = range.end;
  }
  out += raw.slice(last);
  return out;
}

/**
 * コメントがタイトル・要約・読者（ターゲット）の変更を求めているか。
 * タイトル・要約の「そのままにする句」は除き、名指しと読者の変更を別々に判定する。
 */
function frontmatterChangeRequest(comment) {
  const clauses = scanSmallClauses(comment)
    .map(range => range.text)
    .filter(text => !isKeepFieldClause(text));
  return {
    title: clauses.some(text => TITLE_CHANGE.test(text)),
    summary: clauses.some(text => SUMMARY_CHANGE.test(text)),
    readerChange: isReaderChangeRequest(comment),
  };
}

/**
 * 差し戻しコメントを分類する。
 * @returns {Object} { type, scope, sectionHint, reason, denySuppression }
 */
function classifyRevision(comment) {
  const rawComment = comment == null ? '' : String(comment);
  const text = rawComment.replace(/\s+/g, ' ').trim();
  const clauses = requestClauses(rawComment);
  const titleOnlyText = maskKeepFieldClauses(rawComment);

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
      let matched;
      if (rule.type === 'full_regenerate') {
        // 依頼の文（引用の外）がまるごと全文書き直し・読者の変更の形のときだけ数える。
        matched = clauses.some(clause => re.test(clause));
      } else if (rule.type === 'title_only') {
        // タイトル・要約をそのままにする句は、タイトル変更の依頼として数えない。
        matched = re.test(titleOnlyText);
      } else {
        matched = re.test(text);
      }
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

/**
 * コメントが記事の読者・ターゲットの変更をはっきり求めているか。
 * 禁止意図は見ない。
 */
function isReaderChangeRequest(comment) {
  const clauses = requestClauses(comment);
  return READER_CHANGE_PATTERNS.some(re => clauses.some(clause => re.test(clause)));
}

module.exports = {
  BODY_EDIT_PATTERNS,
  READER_CHANGE_PATTERNS,
  classifyRevision,
  extractSectionHint,
  matchesOutsideQuotes,
  scanQuoteRanges,
  maskQuotes,
  requestClauses,
  frontmatterChangeRequest,
  isExplicitFullRewrite,
  isReaderChangeRequest,
  splitRevisionPoints,
  RULES,
};
