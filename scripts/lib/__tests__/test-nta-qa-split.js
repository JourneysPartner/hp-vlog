'use strict';

/**
 * 国税庁 Q&A の分割・目次除外・本文短縮ガードのテスト。
 *   node scripts/lib/__tests__/test-nta-qa-split.js
 *
 * 分割関数だけを直接呼び、PDF の取得やネットワークアクセスは行わない。
 */

const path = require('path');
const fs = require('fs');
const os = require('os');
const ROOT = path.join(__dirname, '..', '..', '..');
const FIXTURES = path.join(__dirname, 'fixtures', 'nta-qa-split');
const {
  looksLikeTableOfContents,
  splitByQuestion,
  findQuestionMarks,
  filterIndirectMarks,
  isIgnoredHeading,
  tidyHeading,
  questionNumberKey,
  compareQuestionNumbers,
  startsParagraph,
  splitByNumberedHeading,
  splitByParenQuestion,
  shouldSkipBodyUpdate,
  isReorderOnly,
  sameCharMultiset,
  findSplitOffs,
  titlesDiffer,
  bodySha256,
  loadKnownDrift,
  saveEntry,
  crawlSource,
  buildReport,
  writeReport,
  preservedIndexEntries,
  mergeIndexEntries,
  getStaleSplitFileNames,
  MOKUJI_MAX_LOSS_DIVISOR,
  checkMokujiLinkCount,
  previousMokujiEntries,
  countMokujiDocs,
  buildEntryId,
  resolveEntryIds,
  dedupeIndexEntries,
  fetchWithRetry,
  fetchOnce,
  isNtaSuspendedPage,
  NTA_FETCH_RETRIES,
  NTA_FETCH_RETRY_DELAY_MS,
  NTA_FETCH_RETRY_BUDGET,
  KNOWN_DRIFT_PATH,
} = require(path.join(ROOT, 'scripts/crawl-nta-qa'));

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { console.log(`  OK ${label}`); passed++; }
  else { console.error(`  NG ${label}`); failed++; }
}

function keigenBody(no, title = `確認用見出し${no}`) {
  return `（${title}）問${no} この取引には軽減税率が適用されますか。`
    + `【答】具体的な事実関係を確認した上で税率を判定します。${'回答本文です。'.repeat(30)}`;
}

function splitKeigenWith(candidate) {
  return splitByQuestion([
    candidate,
    keigenBody(901),
    keigenBody(902),
    keigenBody(903),
    keigenBody(904),
  ].join(' '));
}

const silentWarnings = { warn() {} };

console.log('=== 分割エントリの id ===');
assert(buildEntryId('jirei', '問4') === 'jirei-4',
  '半角の問4は従来どおり jirei-4');
assert(buildEntryId('jirei', '問４') === 'jirei-4w',
  '全角の問４には wide の印を付ける');
assert(buildEntryId('jirei', '問12') === 'jirei-12',
  '半角の問12は従来どおり jirei-12');
assert(buildEntryId('jirei', '問1-1') === 'jirei-1-1',
  '半角の階層番号はハイフンを残す');
assert(buildEntryId('gaiyo', '問１') !== 'gaiyo-1',
  '全角の問１は半角の id と区別する');
assert(/^[\x00-\x7F]+$/.test(buildEntryId('jirei', '問４')),
  '全角問番号から作る id も ASCII だけになる');

{
  const parts = [
    { qNo: '問３', title: '問３ 水産物の販売', body: '水産物の回答' },
    { qNo: '問3', title: '問3 通信販売', body: '通信販売の回答' },
  ];
  const forward = resolveEntryIds('jirei', parts, silentWarnings);
  const reverse = resolveEntryIds('jirei', [...parts].reverse(), silentWarnings);
  const byQNo = entries => entries.map(entry => [entry.qNo, entry.id])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  assert(new Set(forward.map(entry => entry.id)).size === 2,
    '実データ形の全角・半角の問に別々の id を付ける');
  assert(forward.find(entry => entry.qNo === '問3').id === 'jirei-3',
    'resolveEntryIds でも半角の問3は jirei-3 のまま');
  assert(JSON.stringify(byQNo(forward)) === JSON.stringify(byQNo(reverse)),
    '全角・半角の qNo → id 対応は入力順に依存しない');
}

{
  const parts = [
    { qNo: '問12', title: '問12 一つ目の問', body: '一つ目の回答' },
    { qNo: '問12', title: '問12 二つ目の問', body: '二つ目の回答' },
  ];
  const forward = resolveEntryIds('jirei', parts, silentWarnings);
  const reverse = resolveEntryIds('jirei', [...parts].reverse(), silentWarnings);
  const byTitle = entries => entries.map(entry => [entry.title, entry.id])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  assert(forward.length === 2 && new Set(forward.map(entry => entry.id)).size === 2,
    '同じ qNo の衝突でも両方を異なる id で残す');
  assert(JSON.stringify(byTitle(forward)) === JSON.stringify(byTitle(reverse)),
    '同じ qNo の衝突解消も入力順に依存しない');
}

assert(buildEntryId('faq', '１－１') === 'faq-1-1',
  '暗号資産の番号は従来の id のまま');
assert(buildEntryId('r5kaisei', '問１-１') === 'r5kaisei-1-1',
  '相続の階層問番号は従来の id のまま');

console.log('\n=== index の file_path 重複除外 ===');
{
  const first = { id: 'first', file_path: 'keigen/jirei-4.json' };
  const duplicate = { id: 'second', file_path: 'keigen/jirei-4.json' };
  const other = { id: 'other', file_path: 'keigen/jirei-4w.json' };
  const deduped = dedupeIndexEntries([first, duplicate], silentWarnings);
  assert(deduped.length === 1, '同じ file_path は index に1件だけ残す');
  assert(deduped[0] === first, '同じ file_path では先に来たエントリを残す');
  assert(dedupeIndexEntries([first, other], silentWarnings).length === 2,
    '別の file_path なら index に両方残す');
}

console.log('=== 目次の点線判定 ===');
for (const char of ['·', '・', '．', '.', '…']) {
  assert(looksLikeTableOfContents(char.repeat(6)), `${char} が6文字なら目次`);
  assert(!looksLikeTableOfContents(char.repeat(5)), `${char} が5文字なら目次ではない`);
}
assert(looksLikeTableOfContents(`本文の途中 ${'·'.repeat(6)} 22 その後の文字`),
  '点線が末尾になくても目次');
assert(!looksLikeTableOfContents('通常の回答本文には点線がありません。'),
  '点線のない通常本文は目次ではない');
assert(looksLikeTableOfContents(
  `【令和５年 10 月改訂】 ${'·'.repeat(54)} 22`),
  '実データ jirei-52 の点線を検出');
assert(looksLikeTableOfContents(`${'·'.repeat(37)} 16`),
  '実データ gaiyo-14 の点線を検出');

console.log('\n=== splitByQuestion ===');
{
  const noAnswer = `（答のない目次）問52 ${'目次にある質問文です。'.repeat(20)}`;
  assert(!splitKeigenWith(noAnswer).some(part => part.qNo === '問52'),
    '【答】を含まない塊を落とす');

  const dotLeader = `（点線のある目次）問52 質問です。【答】${'長さを満たす文字。'.repeat(20)} ${'·'.repeat(12)} 22`;
  assert(!splitKeigenWith(dotLeader).some(part => part.qNo === '問52'),
    '【答】と十分な長さがあっても点線を含む塊を落とす');

  const tooShort = '（短い本文）問52 質問です。【答】短い回答です。';
  assert(!splitKeigenWith(tooShort).some(part => part.qNo === '問52'),
    '150字未満の塊を落とす');

  const body = keigenBody(52, 'コンビニエンスストアのイートインスペースでの飲食');
  const found = splitKeigenWith(body).find(part => part.qNo === '問52');
  assert(found && found.body.includes('【答】'), '【答】を含む本文を拾う');

  const toc = `（コンビニエンスストアのイートインスペースでの飲食）問52 店内にイートインスペースを設置した場合ですか。`
    + `【令和５年 10 月改訂】 ${'·'.repeat(24)} 22`;
  const fillers = [keigenBody(901), keigenBody(902), keigenBody(903)];
  const tocFirst = splitByQuestion([toc, body, ...fillers].join(' '));
  const bodyFirst = splitByQuestion([body, toc, ...fillers].join(' '));
  const tocFirst52 = tocFirst.find(part => part.qNo === '問52');
  const bodyFirst52 = bodyFirst.find(part => part.qNo === '問52');
  assert(tocFirst52 && tocFirst52.body === body,
    '目次が先でも同じ問の本文を採る');
  assert(bodyFirst52 && bodyFirst52.body === body,
    '本文が先でも同じ問の本文を採る');
  assert(JSON.stringify(tocFirst) === JSON.stringify(bodyFirst),
    '目次と本文の出現順によらず分割結果が同じ');
}

console.log('\n=== G2: 同じ札に見出しの候補が複数あるとき ===');
{
  for (const heading of ['参考', '注', '注釈', '参考１', '注２', '注 3', '参考１０', '注釈１']) {
    assert(isIgnoredHeading(heading), `「${heading}」は問の見出しかではない`);
  }
  assert(!isIgnoredHeading('新聞の譲渡'), '通常の見出しは除外しない');
  assert(titlesDiffer('問1 古い題名', '問1 新しい題名')
    && !titlesDiffer('問1 題名', '問1  題名'),
  '題名の違いは空白の位置だけなら変わったとみなさない');

  // 問99 の答の末尾の「（注１）」を問100 の題名にしない。
  const filler = (no) => `（確認用見出し${no}） 問${no} 本文です。 【答】 ${'回答本文です。'.repeat(30)}`;
  const text = [
    '（確認用見出し99） 本文です。問99 【答】 '
      + `${'回答本文です。'.repeat(20)}…となります。 （注１） 詳しくは通達をご覧ください（基通５－９－13）`,
    '（ホテルに対して販売する新聞） 当社は、新聞販売店を経営しています。問100 新聞は軽減税率の適用対象ですか。'
      + ` 【答】 ${'新聞の回答です。'.repeat(20)}`,
    filler(901), filler(902), filler(903), filler(904),
  ].join(' ');
  const parts = splitByQuestion(text);
  const q100 = parts.find(part => part.qNo === '問100');
  assert(q100 && q100.title === '問100 ホテルに対して販売する新聞',
    '「（注１）」ではなく本当の見出しを問100 の題名にする');
  const q99 = parts.find(part => part.qNo === '問99');
  assert(q99 && q99.body.includes('（注１） 詳しくは通達をご覧ください（基通５－９－13）'),
    '問99 の末尾が問99 に残る');
  assert(!parts.some(part => part.qNo === '問１' || part.qNo === '問1'),
    '「（注１）」を問番号にしない');

  // 見出しの前が文の途中でも、段落の先頭の見出しを題名にする。
  const nested = [
    '（確認用見出し51） 回答しますが、 （近い見出し） 詳しくは次のとおりです。問52 本文です。'
      + ` 【答】 ${'回答本文です。'.repeat(20)}`,
    filler(901), filler(902), filler(903), filler(904),
  ].join(' ');
  const nestedParts = splitByQuestion(nested);
  const q52 = nestedParts.find(part => part.qNo === '問52');
  assert(q52 && q52.title === '問52 確認用見出し51', '段落の先頭の見出しを題名にする');

  // ページ番号「-8-」（空白なし）の直後も段落の先頭とみなす。
  assert(startsParagraph('前の段落です。 -8- （見出し） 本文', '前の段落です。 -8- '.length),
    '「-8-」の直後を段落の先頭とみなす');
  assert(startsParagraph('前の段落です。 - 52 - （見出し） 本文', '前の段落です。 - 52 - '.length),
    '「- 52 -」の直後を段落の先頭とみなす');
  assert(!startsParagraph('文の途中です （見出し） 本文', '文の途中です '.length),
    '文の途中は段落の先頭とみなさない');
}

console.log('\n=== G4: 札が探す範囲の端にかかっても番号を切らない ===');
{
  const near = 'あ'.repeat(97);
  const filler = (no) => `（確認用見出し${no}） 問${no} 本文です。 【答】 ${'回答本文です。'.repeat(30)}`;
  const text = [
    `（確認用見出し99） ${near} 問100 本文です。 【答】 ${'回答本文です。'.repeat(30)}`,
    filler(901), filler(902), filler(903), filler(904),
  ].join(' ');
  const flat = text.replace(/\s+/g, ' ').trim();
  const mark = findQuestionMarks(flat).find(item => item.heading === '確認用見出し99');
  assert(mark && mark.card === '問100', '範囲の端でも札を「問10」に切らない');
  assert(splitByQuestion(flat).some(part => part.qNo === '問100'),
    '範囲の端の札でも問100 として区切る');
}

console.log('\n=== 既存の分割関数 ===');
{
  const numbered = (no, leader = '') => `${no} 暗号資産を売却した場合 問 所得の計算方法を教えてください。`
    + `答 売却価額と取得価額を基に計算します。${'暗号資産の回答本文です。'.repeat(20)}${leader}`;
  const numberedText = [1, 2, 3, 4, 5].map(n => numbered(`1-${n}`)).join(' ');
  const numberedParts = splitByNumberedHeading(numberedText);
  assert(numberedParts.length === 5 && numberedParts.every(part => /問/.test(part.body) && /答/.test(part.body)),
    'splitByNumberedHeading は問・答・150字以上の本文を従来どおり拾う');
  const numberedWithLeader = [
    numbered('1-1', ` ${'．'.repeat(6)} 1`),
    ...[2, 3, 4, 5].map(n => numbered(`1-${n}`)),
  ].join(' ');
  assert(!splitByNumberedHeading(numberedWithLeader).some(part => part.qNo === '1-1'),
    'splitByNumberedHeading でも点線を含む塊を落とす');

  const paren = (no, leader = '') => `（問${no}）相続時精算課税を選択した場合の取扱い `
    + `【照会要旨】適用関係を確認します。【回答要旨】法令の要件に沿って判定します。`
    + `${'相続税の回答本文です。'.repeat(20)}${leader}`;
  const parenText = [1, 2, 3].map(n => paren(`1-${n}`)).join(' ');
  const parenParts = splitByParenQuestion(parenText);
  assert(parenParts.length === 3 && parenParts.every(part => /【回答要旨】/.test(part.body)),
    'splitByParenQuestion は回答要旨・150字以上の本文を従来どおり拾う');
  const parenWithLeader = [paren('1-1', ` ${'…'.repeat(6)} 1`), paren('1-2'), paren('1-3')].join(' ');
  assert(!splitByParenQuestion(parenWithLeader).some(part => part.qNo === '問1-1'),
    'splitByParenQuestion でも点線を含む塊を落とす');
}

console.log('\n=== 本文短縮の更新ガード ===');
const record = (length, prefix = '【答】') => ({
  body: prefix + 'あ'.repeat(Math.max(0, length - prefix.length)),
});
assert(shouldSkipBodyUpdate(record(707), record(222)), '707字 → 222字は見送る');
assert(shouldSkipBodyUpdate(record(4827), record(130)), '4,827字 → 130字は見送る');
assert(!shouldSkipBodyUpdate(record(707), record(700)), '707字 → 700字は書き込む');
assert(!shouldSkipBodyUpdate(record(707), record(360)), '707字 → 360字（50%超）は書き込む');
assert(!shouldSkipBodyUpdate(record(200), record(50)), '既存が300字未満なら書き込む');
assert(!shouldSkipBodyUpdate(null, record(130)), '新規レコードは書き込む');
assert(!shouldSkipBodyUpdate(record(700), record(350)), 'ちょうど50%なら書き込む');
assert(!shouldSkipBodyUpdate(record(707), record(707)), '本文が同じ長さなら fetched_at の更新を妨げない');

assert(!shouldSkipBodyUpdate(record(822, '目次 '), record(399)),
  '既存822字に【答】がなければ、新しい399字の本文で置き換える');
assert(!shouldSkipBodyUpdate(record(822, `【答】${'·'.repeat(6)}`), record(399)),
  '既存822字に点線があれば、新しい399字の本文で置き換える');
assert(shouldSkipBodyUpdate(record(731), record(195, '目次 ')),
  '既存731字が本文なら、【答】のない新しい195字から守る');
assert(shouldSkipBodyUpdate(record(2169), record(316, `${'…'.repeat(6)} `)),
  '既存2,169字が本文なら、点線のある新しい316字から守る');
assert(shouldSkipBodyUpdate(record(700, '答 '), record(200, '目次 ')),
  '独立した「答」を含む既存本文も守る');
assert(shouldSkipBodyUpdate(record(700, '（答）'), record(200, '目次 ')),
  '「（答）」を含む既存本文も守る');
assert(shouldSkipBodyUpdate(record(700, '【回答要旨】'), record(200, '目次 ')),
  '「【回答要旨】」を含む既存本文も守る');

console.log('\n=== 分割ファイルの孤児判定 ===');
{
  const written = new Set(['gaiyo-1.json', 'jirei-1.json']);
  const existing = new Set([
    'jirei-42.json',
    'gaiyo-15.json',
    'gaiyo-1.json',
    'notes.txt',
    'gaiyo-14.json',
    'jirei-1.json',
  ]);
  const expected = ['gaiyo-14.json', 'gaiyo-15.json', 'jirei-42.json'];
  assert(JSON.stringify(getStaleSplitFileNames({ split: true }, written, existing))
    === JSON.stringify(expected),
  '書き出した名前と既存名の集合差から孤児JSONを求める');
  assert(getStaleSplitFileNames({ split: true }, written, existing, { limitSpecified: true }).length === 0,
    '--limit 指定時は削除対象を返さない');
  assert(getStaleSplitFileNames({}, written, existing).length === 0,
    '分割しない資料では削除対象を返さない');
  assert(getStaleSplitFileNames({ splitBy: 'numbered' }, written, existing).length === 3,
    'splitBy を持つ資料も孤児判定の対象にする');
}

console.log('\n=== R1: poppler の並び（札が1行目の後ろに来る形）===');
{
  const text = fs.readFileSync(path.join(FIXTURES, 'keigen-poppler-excerpt.txt'), 'utf8');
  const parts = splitByQuestion(text);
  const byNo = new Map(parts.map(part => [part.qNo, part]));
  const wanted = ['問99', '問100', '問101', '問119', '問120', '問121'];
  assert(parts.length === wanted.length,
    `抜粋から ${wanted.length} 問に区切る（実際 ${parts.length} 問）`);
  for (const qNo of wanted) {
    const part = byNo.get(qNo);
    assert(!!part, `${qNo} を別の問として拾う`);
    if (!part) continue;
    const heading = part.title.slice(qNo.length + 1);
    assert(part.body.replace(/\s+/g, '').startsWith(
      `（${tidyHeading(heading)}）${qNo}`.replace(/\s+/g, ''),
    ), `${qNo} の本文が「（見出し） ${qNo} …」で始まる`);
  }

  const q99 = byNo.get('問99');
  const q100 = byNo.get('問100');
  assert(q99 && !q99.body.includes('問100'),
    '問99 の本文に問100 の札が入らない');
  assert(q99 && !q99.body.includes('ホテルが従業員の購読用'),
    '問99 の本文に問100 の本文が入らない');

  // 札を動かしても、札以外の文字は増減しない。
  const flat = text.replace(/\s+/g, ' ').trim();
  const marks = findQuestionMarks(flat).sort((a, b) => a.index - b.index);
  const mark100 = marks.find(mark => mark.card.replace(/\s/g, '') === '問100');
  const next = marks.find(mark => mark.index > mark100.index);
  const rawBody = flat.slice(mark100.index, next ? next.index : flat.length).trim();
  assert(q100.body !== rawBody, '問100 は札の位置を直している');
  assert(sameCharMultiset(
    rawBody.replace(mark100.card, ''),
    q100.body.replace(mark100.card, ''),
  ), '札を動かしても札以外の文字の多重集合は同じ');
}

console.log('\n=== G1: 答の中の参照を問の始まりと取り違えない ===');
{
  const cases = [
    { file: 'keigen-poppler-excerpt.txt', targets: ['問99'] },
    { file: 'keigen-gaiyo-poppler-excerpt.txt', targets: ['問５', '問６'] },
  ];
  const replacements = [['（参考）', '（参考１）'], ['（注）', '（注１）']];
  for (const entry of cases) {
    const text = fs.readFileSync(path.join(FIXTURES, entry.file), 'utf8');
    const baseParts = splitByQuestion(text);
    const baseByNo = new Map(baseParts.map(part => [part.qNo, part]));
    for (const [from, to] of replacements) {
      const replaced = splitByQuestion(text.split(from).join(to));
      const byNo = new Map(replaced.map(part => [part.qNo, part]));
      assert(replaced.length === baseParts.length,
        `${entry.file}: 「${from}」→「${to}」で問の数が変わらない`);
      for (const qNo of entry.targets) {
        const before = baseByNo.get(qNo);
        const after = byNo.get(qNo);
        assert(before && after && after.body === before.body.split(from).join(to),
          `${entry.file}: ${qNo} の本文が置き換えた所だけ違って残る`);
      }
    }
  }

  // 問99 の答に「（定期購読契約がない場合） 問 98 の場合と同様に…」を足す。
  const text = fs.readFileSync(path.join(FIXTURES, 'keigen-poppler-excerpt.txt'), 'utf8');
  const baseParts = splitByQuestion(text);
  const baseQ99 = baseParts.find(part => part.qNo === '問99');
  const marker = 'したがって、ご質問の新聞が、定期購読契約に基づくものであれば';
  const addition = '（定期購読契約がない場合） 問 98 の場合と同様に、軽減税率の適用対象となりません。 ';
  const parts = splitByQuestion(text.replace(marker, addition + marker));
  const q99 = parts.find(part => part.qNo === '問99');
  assert(parts.length === baseParts.length, '問99 に参照を足しても問の数が変わらない');
  assert(q99 && baseQ99 && q99.body === baseQ99.body.replace(marker, addition + marker),
    '問99 の本文が足した参照だけ違って残る');
  assert(!parts.some(part => part.qNo === '問98'), '足した参照の「問 98」を問の始まりにしない');

  // 問番号は全角・空白を吸収し、「問N-M」は N の次に M で比べる。
  assert(JSON.stringify(questionNumberKey('問 １００')) === JSON.stringify([100, 0]),
    '全角・空白つきの問番号を数として読む');
  assert(compareQuestionNumbers('問9', '問10') === -1
    && compareQuestionNumbers('問1-2', '問1-10') === -1
    && compareQuestionNumbers('問3', '問3') === 0,
  '問番号の大小を N、M の順で比べる');

  // (b) の歯止め: 前後の区切りの問番号の間にある後ろ向きの区切りだけ採る。
  const gated = [
    { index: 0, card: '問99', indirect: false },
    { index: 10, card: '問98', indirect: true },
    { index: 20, card: '問100', indirect: true },
    { index: 30, card: '問101', indirect: false },
  ];
  assert(JSON.stringify(filterIndirectMarks(gated).map(mark => mark.card))
    === JSON.stringify(['問99', '問100', '問101']),
  '前の区切り以下の問番号の区切りを外す（問98）');

  // 前後が同じ問番号（半角の問3 と全角の問３）のときは、前後が順でないので外さない。
  const equalNeighbours = [
    { card: '問3' },
    { card: '問35', indirect: true },
    { card: '問３' },
  ];
  assert(filterIndirectMarks(equalNeighbours).length === 3,
    '前後の問番号が同じ（問3 と問３）なら後ろ向きの区切りを外さない');
  // 前後と同じ問番号は「2 つの間」ではないので外す（参照の取り違えを残さない）。
  const equalEdge = [
    { card: '問3' },
    { card: '問3', indirect: true },
    { card: '問4' },
  ];
  assert(JSON.stringify(filterIndirectMarks(equalEdge).map(mark => mark.card))
    === JSON.stringify(['問3', '問4']),
  '前の区切りと同じ問番号の区切りは外す');
  // 前後から外れた番号（問 125）は外す。両端が無いときは外さない。
  const outside = [
    { card: '問43' },
    { card: '問125', indirect: true },
    { card: '問45' },
  ];
  assert(JSON.stringify(filterIndirectMarks(outside).map(mark => mark.card))
    === JSON.stringify(['問43', '問45']),
  '前後の間に入らない問番号（問125）の区切りを外す');
  assert(filterIndirectMarks([
    { card: '問125', indirect: true },
    { card: '問45' },
  ]).length === 2, '前の区切りが無い後ろ向きの区切りは外さない');
}

console.log('\n=== G1: 区切った前後で文字が消えない（多重集合） ===');
{
  const excerptFiles = ['keigen-poppler-excerpt.txt', 'keigen-gaiyo-poppler-excerpt.txt'];
  for (const file of excerptFiles) {
    const text = fs.readFileSync(path.join(FIXTURES, file), 'utf8');
    const flat = text.replace(/\s+/g, ' ').trim();
    const parts = splitByQuestion(flat);
    const marks = findQuestionMarks(flat);
    const start = Math.min(...marks.map(mark => mark.index));
    assert(parts.length > 0 && sameCharMultiset(
      parts.map(part => part.body).join(''),
      flat.slice(start),
    ), `${file}: 全部の問の本文をつないだ文字が入力（区切りの始まり以降）と同じ`);
  }

  const expected = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'keigen-xpdf-excerpt.json'), 'utf8'));
  const text = expected.map(entry => entry.body).join(' ');
  const flat = text.replace(/\s+/g, ' ').trim();
  const parts = splitByQuestion(flat);
  const marks = findQuestionMarks(flat);
  const start = Math.min(...marks.map(mark => mark.index));
  assert(parts.length === expected.length && sameCharMultiset(
    parts.map(part => part.body).join(''),
    flat.slice(start),
  ), 'xpdf の並びでも文字が消えない');
}

console.log('\n=== R1: 答の中の参照では区切らない ===');
{
  const references = fs.readFileSync(path.join(FIXTURES, 'references.txt'), 'utf8');
  const filler = (no, extra = '') => `（確認用見出し${no}） 問${no} 本文です。`
    + `【答】 ${'回答本文です。'.repeat(30)}${extra}`;
  const text = [
    filler(901, ` ${references}`),
    filler(902), filler(903), filler(904), filler(905),
  ].join(' ');
  const parts = splitByQuestion(text);
  assert(parts.length === 5, '参照の「問115」「問 80」を問の始まりにしない');
  assert(!parts.some(part => part.qNo === '問115' || part.qNo === '問80'),
    '参照の問番号が分割結果に現れない');
  assert(!parts.some(part => ['問25', '問85', '問98'].includes(part.qNo)),
    '「【個別事例編】 問 25」「問 98 の場合」も問の始まりにしない');

  // G3: 問の数だけでなく、参照の文章が本文に全部残っていること。
  const referenceLines = references.split('\n').map(line => line.trim()).filter(Boolean);
  assert(referenceLines.length >= 5, '参照の試験データに今の除外に当たらない形を入れてある');
  const body901 = (parts.find(part => part.qNo === '問901') || {}).body || '';
  for (const line of referenceLines) {
    assert(body901.replace(/\s+/g, '').includes(line.replace(/\s+/g, '')),
      `参照「${line.slice(0, 16)}…」が問901 の本文に残る`);
  }
}

console.log('\n=== H1: 後ろで見つけた札を、すぐ前後の区切りで外す ===');
{
  const flat = (s) => s.replace(/\s+/g, ' ').trim();
  const text = fs.readFileSync(
    path.join(FIXTURES, 'keigen-jirei-poppler-21-43-excerpt.txt'), 'utf8',
  );
  const baseParts = splitByQuestion(flat(text));
  const baseByNo = new Map(baseParts.map(part => [part.qNo, part]));
  const baseQ43 = baseByNo.get('問43');
  const baseQ44 = baseByNo.get('問44');
  const baseQ21 = baseByNo.get('問21');
  assert(!!baseQ43 && !!baseQ44 && !!baseQ21, '事例編の抜粋に問43・問44・問21 がある');

  // 問44 の入れ子の見出しの直前に参照を足す（poppler の並びのまま）。
  const marker = '（物流センターの使用料（センターフィー） ）';
  const add125 = '（関連する事例） 個別事例編の 問 125 もご覧ください。';
  const parts125 = splitByQuestion(flat(text.replace(marker, `${add125} ${marker}`)));
  const byNo125 = new Map(parts125.map(part => [part.qNo, part]));
  assert(!byNo125.has('問125'), '参照の「問 125」を作り物の区切りとして残さない');
  const q43 = byNo125.get('問43');
  assert(!!q43 && !!baseQ43
    && q43.body === `${baseQ43.body} ${add125}`,
  '問43 の本文が足した参照の分だけ増える');
  assert(!!byNo125.get('問44') && !!baseQ44 && byNo125.get('問44').body === baseQ44.body,
    '足した参照は問43 に入り、問44 の本文は変わらない');
  const q21 = byNo125.get('問21');
  assert(!!q21 && !!baseQ21 && q21.title === baseQ21.title && q21.body === baseQ21.body,
    '問21 の題名と本文が変わらない');

  // 同じ場所に「問 21」を足すと、問21 の本物の本文が作り物に入れ替わりかける。
  const add21 = '（関連する事例） 個別事例編の 問 21 もご覧ください。';
  const parts21 = splitByQuestion(flat(text.replace(marker, `${add21} ${marker}`)));
  const byNo21 = new Map(parts21.map(part => [part.qNo, part]));
  const q21after = byNo21.get('問21');
  assert(!!q21after && !!baseQ21 && q21after.title === baseQ21.title
    && q21after.body === baseQ21.body,
  '参照の「問 21」を足しても問21 の題名と本文が変わらない');
  assert(byNo21.get('問43') && baseQ43
    && byNo21.get('問43').body === `${baseQ43.body} ${add21}`,
  '「問 21」を足しても問43 の本文は足した分だけ増える');
  assert(byNo21.get('問44') && baseQ44 && byNo21.get('問44').body === baseQ44.body,
    '「問 21」を足しても問44 の本文は変わらない');

  // 問3（半角、中身は問34）と問３（全角）に挟まれた、後ろで見つけた本物の問35 がある。
  const sorted = fs.readFileSync(
    path.join(FIXTURES, 'keigen-jirei-poppler-sorted-excerpt.txt'), 'utf8',
  );
  const sortedParts = splitByQuestion(flat(sorted));
  const sortedByNo = new Map(sortedParts.map(part => [part.qNo, part]));
  assert(sortedByNo.has('問3') && sortedByNo.has('問３'),
    '抜粋に半角の問3 と全角の問３ が両方ある');
  const q35 = sortedByNo.get('問35');
  assert(!!q35 && q35.title === '問35 カタログギフトの販売',
    '前後の問番号が同じ（問3 と問３）でも問35 を外さない');

  // 目次（直接形、【答】なし）のすぐ後ろの本物の問1 が後ろで札を見つける形。
  const toc = `（目次）問1 ${'目次にある質問です。'.repeat(8)} ${'·'.repeat(12)} 3`;
  const real = '（新聞の譲渡） 軽減税率が適用される新聞の譲渡とは 問1 どのようなものですか。'
    + ` 【答】 ${'回答本文です。'.repeat(30)}`;
  const filler = (no) => `（確認用見出し${no}） 問${no} 本文です。 【答】 ${'回答本文です。'.repeat(30)}`;
  const tocParts = splitByQuestion([toc, real, filler(901), filler(902), filler(903), filler(904)].join(' '));
  const q1 = tocParts.find(part => part.qNo === '問1');
  assert(!!q1, '目次のすぐ後ろの後ろ向きの問1 が欠けない');
  assert(!!q1 && q1.title === '問1 新聞の譲渡', '問1 の題名を目次ではなく本物の見出しから採る');
}

console.log('\n=== H2: 2行目が「の場合」でも、後ろで見つける本物の札を残す ===');
{
  const flat = (s) => s.replace(/\s+/g, ' ').trim();
  const text = fs.readFileSync(
    path.join(FIXTURES, 'keigen-gaiyo-poppler-17-excerpt.txt'), 'utf8',
  );
  const baseParts = splitByQuestion(flat(text));
  const baseQ17 = baseParts.find(part => part.qNo === '問17');
  assert(!!baseQ17, '概要編の問17 を抜粋から拾う');

  const from = ' の特例（経過措置）の概要を教えてください。';
  const to = ' の場合の特例（経過措置）の概要を教えてください。';
  const mutated = text.replace(from, to);
  assert(mutated !== text, '問17 の2行目を「の場合…」に変えた');
  const parts = splitByQuestion(flat(mutated));
  const q17 = parts.find(part => part.qNo === '問17');
  assert(!!q17, '2行目が「の場合…」でも問17 が欠けない');
  assert(parts.length === baseParts.length, '2行目を変えても問の数が変わらない');
  assert(!!q17 && !!baseQ17 && q17.body === baseQ17.body.replace(from, to),
    '問17 の本文が変えた所だけ違って残る');
}

console.log('\n=== A1: 入れ子の見出しの問７・問８ を区切る ===');
{
  const flatten = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const poppler = fs.readFileSync(path.join(FIXTURES, 'keigen-gaiyo-poppler-excerpt.txt'), 'utf8');
  const xpdf = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'keigen-gaiyo-xpdf-excerpt.json'), 'utf8'));
  const sources = [
    ['poppler', poppler],
    ['xpdf', xpdf.map(entry => entry.body).join(' ')],
  ];
  for (const [label, text] of sources) {
    const parts = splitByQuestion(flatten(text));
    const byNo = new Map(parts.map(part => [part.qNo, part]));
    assert(byNo.has('問７') && byNo.has('問８'), `${label}: 問７・問８ を別の問として区切る`);
    assert(byNo.has('問６'), `${label}: 問６ が残る`);
    const q7 = byNo.get('問７');
    const q8 = byNo.get('問８');
    assert(q7 && q7.title === '問７ 「飲食店業等を営む者が行う食事の提供」（いわゆる「外食」）の意義',
      `${label}: 問７ の題名が R2 の形になる`);
    assert(q8 && q8.title === '問８ 「飲食に用いられる設備」（飲食設備）の意義',
      `${label}: 問８ の題名が R2 の形になる`);
    const q6 = byNo.get('問６');
    assert(!!q6 && !q6.body.includes('問７') && !q6.body.includes('問８'),
      `${label}: 問６ の本文に問７・問８ の札が入らない`);
    assert(!!q6 && !q6.body.includes('飲食店業等を営む者が行う食事の提供」 （いわゆる「外食」 ）とは')
      && !q6.body.includes('「飲食に用いられる設備」 （飲食設備）とは'),
    `${label}: 問６ の本文に問７・問８ の本文が入らない`);
  }
}

console.log('\n=== A2: 入れ子の見出しの問44 を区切る ===');
{
  const flatten = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const text = fs.readFileSync(path.join(FIXTURES, 'keigen-jirei-poppler-21-43-excerpt.txt'), 'utf8');
  const parts = splitByQuestion(flatten(text));
  const byNo = new Map(parts.map(part => [part.qNo, part]));
  const q44 = byNo.get('問44');
  const q43 = byNo.get('問43');
  assert(!!q44, '問44 を別の問として区切る');
  assert(q44 && q44.title === '問44 物流センターの使用料（センターフィー）',
    '問44 の題名が「問44 物流センターの使用料（センターフィー）」になる');
  assert(!!q43 && !q43.body.includes('問44') && !q43.body.includes('（物流センターの使用料（センターフィー） ）'),
    '問43 の本文に問44 の札・見出しが入らない');
}

console.log('\n=== A3: 内側の括弧の後ろに空白がある問10 を区切る ===');
{
  const flatten = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const filler = (no) => `（確認用見出し${no}） 問${no} 本文です。`
    + ` 【答】 ${'回答本文です。'.repeat(30)}`;
  const poppler = fs.readFileSync(path.join(FIXTURES, 'keigen-gaiyo-poppler-9-11-excerpt.txt'), 'utf8');
  const xpdf = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'keigen-gaiyo-xpdf-excerpt.json'), 'utf8'));
  const xpdf9 = xpdf.find(entry => entry.q_no === '問９');
  const xpdf11 = xpdf.find(entry => entry.q_no === '問11');
  assert(!!xpdf9 && !!xpdf11, 'xpdf の抜粋に問９・問11 がある');
  const xpdfRange = [xpdf9.body, xpdf11.body].join(' ');
  const sources = [
    ['poppler', [poppler, ...[901, 902, 903, 904].map(filler)].join(' ')],
    ['xpdf', [xpdfRange, ...[901, 902, 903, 904].map(filler)].join(' ')],
  ];
  for (const [label, text] of sources) {
    const parts = splitByQuestion(flatten(text));
    const byNo = new Map(parts.map(part => [part.qNo, part]));
    const q10 = byNo.get('問10');
    const q9 = byNo.get('問９');
    assert(!!q10, `${label}: 問10 を別の問として区切る`);
    assert(q10 && q10.title
      === '問10 「相手方が指定した場所において行う役務を伴う飲食料品の提供」（いわゆる「ケータリング」）の意義',
    `${label}: 問10 の題名が R2 の形になる`);
    assert(!!q9 && !q9.body.includes('問10')
      && !q9.body.includes('ケータリング」）とは、どのようなものですか'),
    `${label}: 問９ の本文に問10 の札・本文が入らない`);
  }
}

console.log('\n=== A4: 区切った前後で文字が消えない（入れ子の見出しの抜粋） ===');
{
  const flatten = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const filler = (no) => `（確認用見出し${no}） 問${no} 本文です。`
    + ` 【答】 ${'回答本文です。'.repeat(30)}`;
  const poppler = fs.readFileSync(path.join(FIXTURES, 'keigen-gaiyo-poppler-9-11-excerpt.txt'), 'utf8');
  const xpdf = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'keigen-gaiyo-xpdf-excerpt.json'), 'utf8'));
  const xpdf9 = xpdf.find(entry => entry.q_no === '問９');
  const xpdf11 = xpdf.find(entry => entry.q_no === '問11');
  const cases = [
    ['poppler 概要編', fs.readFileSync(path.join(FIXTURES, 'keigen-gaiyo-poppler-excerpt.txt'), 'utf8')],
    ['xpdf 概要編', xpdf.map(entry => entry.body).join(' ')],
    ['poppler 問９〜問11', [poppler, ...[901, 902, 903, 904].map(filler)].join(' ')],
    ['xpdf 問９〜問11', [[xpdf9.body, xpdf11.body].join(' '), ...[901, 902, 903, 904].map(filler)].join(' ')],
  ];
  for (const [label, text] of cases) {
    const flat = flatten(text);
    const parts = splitByQuestion(flat);
    const marks = findQuestionMarks(flat);
    const start = Math.min(...marks.map(mark => mark.index));
    assert(parts.length > 0 && sameCharMultiset(
      parts.map(part => part.body).join(''), flat.slice(start),
    ), `${label}: 区切った問をつないだ文字が入力（区切りの始まり以降）と同じ`);
  }
}

console.log('\n=== A5: 入れ子の見出しで拾わない形 ===');
{
  const flatten = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const filler = (no) => `（確認用見出し${no}） 問${no} 本文です。`
    + ` 【答】 ${'回答本文です。'.repeat(30)}`;
  const fillers = [901, 902, 903, 904].map(filler);
  const notPicked = (candidate, qNo, label) => {
    const flat = flatten([candidate, ...fillers].join(' '));
    const parts = splitByQuestion(flat);
    assert(!parts.some(part => part.qNo === qNo), label);
    assert(!findQuestionMarks(flat).some(mark => mark.card.replace(/\s/g, '') === qNo),
      `${label}（区切りの一覧にも入れない）`);
  };
  notPicked('（外側（内側（さらに内側））の見出し） 問801 本文です。'
    + ` 【答】 ${'回答本文です。'.repeat(30)}`, '問801', '2 段の入れ子の見出しは直接形で拾わない');
  notPicked('（入れ子（注）の見出し） 問802《参照》 本文です。'
    + ` 【答】 ${'回答本文です。'.repeat(30)}`, '問802', '入れ子の見出しでも、札の後ろが「《」なら拾わない');
  notPicked('（入れ子（注）の見出し） 問803 参照してください。'
    + ` 【答】 ${'回答本文です。'.repeat(30)}`, '問803', '入れ子の見出しでも、札の後ろが「参照」なら拾わない');
  notPicked('（入れ子（注）の見出し） 問804 の場合の取扱いです。'
    + ` 【答】 ${'回答本文です。'.repeat(30)}`, '問804', '入れ子の見出しでも、札の後ろが「の場合」なら拾わない');
  notPicked('（消法２①（定義）の規定） 問805 本文です。'
    + ` 【答】 ${'回答本文です。'.repeat(30)}`, '問805', '入れ子の見出しでも isIgnoredHeading に当たるなら拾わない');

  // 入れ子の無い直接形は、札の後ろが「《」でも今までどおり拾う（今の動きを変えていない）。
  const normal = `（普通の見出し） 問806《注》 本文です。 【答】 ${'回答本文です。'.repeat(30)}`;
  const parts = splitByQuestion(flatten([normal, ...fillers].join(' ')));
  const q806 = parts.find(part => part.qNo === '問806');
  assert(!!q806 && q806.title === '問806 普通の見出し',
    '入れ子の無い直接形は、札の後ろが「《」でも今までどおり拾う');
}

console.log('\n=== J1(a): 入れ子の見出しでも、捨てられる切れ端を作る区切りは外す ===');
{
  const flatten = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const filler = (no, extra = '') => `（確認用見出し${no}） 問${no} 本文です。`
    + ` 【答】 ${extra}${'回答本文です。'.repeat(30)}`;
  const refs = [
    ['問３', '（「飲食料品」（食品表示法に規定する食品）の範囲）問３ で説明したとおり、酒類は含まれません。'],
    ['問７', '（「飲食料品」（食品表示法に規定する食品）の範囲）問７ と同様に判定します。'],
  ];
  for (const [qNo, ref] of refs) {
    const q902 = filler(902, ref);
    const flat = flatten([901, 902, 903, 904, 905]
      .map(no => (no === 902 ? q902 : filler(no))).join(' '));
    const marks = findQuestionMarks(flat);
    assert(marks.some(mark => mark.nested === true && mark.card.replace(/\s/g, '') === qNo),
      `${qNo}: 参照の文の見出しを入れ子の区切りとして拾う（直す前はここで本文が切れる）`);
    const parts = splitByQuestion(flat);
    const byNo = new Map(parts.map(part => [part.qNo, part]));
    const q902Part = byNo.get('問902');
    assert(!!q902Part && q902Part.body === q902,
      `${qNo}: 問902 の本文が参照の文を含んだまま切れない`);
    assert(!byNo.has(qNo), `${qNo}: 参照の文から ${qNo} を区切らない`);
    assert(parts.length === 5, `${qNo}: 5 問のまま`);
    const start = Math.min(...marks.map(mark => mark.index));
    assert(sameCharMultiset(parts.map(part => part.body).join(''), flat.slice(start)),
      `${qNo}: 区切った問をつないだ文字が入力（目次を除く）と同じ`);
  }
}

console.log('\n=== J1(b): 入れ子の見出しの区切りがすぐ前後の問番号の間に無ければ外す ===');
{
  const flatten = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const filler = (no) => `（確認用見出し${no}） 問${no} 本文です。`
    + ` 【答】 ${'回答本文です。'.repeat(30)}`;
  const stray = '（「飲食料品」（食品表示法に規定する食品）の範囲）問950 本文です。'
    + ` 【答】 ${'回答本文です。'.repeat(30)}`;
  const base = [901, 902, 903, 904].map(filler);

  // 問901 と問902 の間（前後は 901 < 902 の順）に、番号の順でない入れ子の区切りを置く。
  const middle = flatten([base[0], stray, base[1], base[2], base[3]].join(' '));
  assert(findQuestionMarks(middle).some(mark => mark.nested === true
    && mark.card.replace(/\s/g, '') === '問950'),
  '前後の番号の間に無い入れ子の区切りも、区切りの一覧では拾う');
  const parts = splitByQuestion(middle);
  const byNo = new Map(parts.map(part => [part.qNo, part]));
  assert(!byNo.has('問950'), '前後の番号の間に無い入れ子の区切りは外す');
  assert(parts.length === 4, '4 問のまま');
  const q901 = byNo.get('問901');
  assert(!!q901 && q901.body === `${base[0]} ${stray}`,
    '外した区切りの本文は前の問（問901）に残る');
  const start = Math.min(...findQuestionMarks(middle).map(mark => mark.index));
  assert(sameCharMultiset(parts.map(part => part.body).join(''), middle.slice(start)),
    '区切った問をつないだ文字が入力と同じ');

  // 前後のどちらかが無い位置では外さない。
  for (const [label, text] of [
    ['先頭', flatten([stray, ...base].join(' '))],
    ['末尾', flatten([...base, stray].join(' '))],
  ]) {
    const got = new Map(splitByQuestion(text).map(part => [part.qNo, part]));
    assert(got.has('問950'), `${label}: 前後が無い位置の入れ子の区切りは外さない`);
    assert(!!got.get('問950') && got.get('問950').body === stray,
      `${label}: 問950 の本文がそのまま残る`);
  }
}

console.log('\n=== A6: 問10 の見出しの内側の括弧から後ろ向きの区切りを立てない ===');
{
  const flatten = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const filler = (no) => `（確認用見出し${no}） 問${no} 本文です。`
    + ` 【答】 ${'回答本文です。'.repeat(30)}`;
  const text = fs.readFileSync(path.join(FIXTURES, 'keigen-gaiyo-poppler-9-11-excerpt.txt'), 'utf8');
  const flat = flatten([text, ...[901, 902, 903, 904].map(filler)].join(' '));
  const marks = findQuestionMarks(flat)
    .filter(mark => mark.card.replace(/\s/g, '') === '問10');
  assert(marks.length === 1, '問10 の区切りは 1 つだけ');
  assert(marks.length === 1 && marks[0].indirect === false,
    '問10 は直接形で拾い、内側の括弧（いわゆる「ケータリング」）から後ろ向きの区切りを立てない');
  assert(marks.length === 1 && marks[0].heading.includes('いわゆる「ケータリング」'),
    '問10 の見出しは外側の括弧まで含む');
}

console.log('\n=== A8: 題名の整え方 ===');
{
  const titles = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'keigen-main-titles.json'), 'utf8'));
  const changed = titles.filter(entry => {
    const heading = entry.title.slice(entry.q_no.length + 1);
    return `${entry.q_no} ${tidyHeading(heading)}` !== entry.title;
  });
  assert(titles.length === 138, `main の 138 問の題名を資料にしてある（実際 ${titles.length} 問）`);
  assert(changed.length === 0,
    `main の 138 問の題名は整え方で変わらない${changed.length ? `（変わった: ${changed.map(e => e.q_no).join(',')}）` : ''}`);
  assert(`問１ ${tidyHeading('  「軽減税率制度」の概要')}` === '問１ 「軽減税率制度」の概要',
    'poppler の「問１  「軽減税率制度」の概要」が「問１ 「軽減税率制度」の概要」になる');
}

console.log('\n=== A9: 分け直しの判定（findSplitOffs） ===');
{
  const flatten = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const xpdf = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'keigen-gaiyo-xpdf-excerpt.json'), 'utf8'));
  const old6 = xpdf.find(entry => entry.q_no === '問６');
  const text = fs.readFileSync(path.join(FIXTURES, 'keigen-gaiyo-poppler-excerpt.txt'), 'utf8');
  const parts = splitByQuestion(flatten(text));
  assert(!!old6 && parts.some(part => part.qNo === '問６'), '分け直しの判定に使う問６ がある');
  const records = new Map([['問６', { body: old6.body, title: old6.title }]]);

  // (a) くっついた問６ と、poppler で分けた問６・問７・問８ → 分けた先は問７・問８、合う。
  const a = findSplitOffs(parts, records);
  const a6 = a.find(item => item.qNo === '問６');
  assert(!!a6 && JSON.stringify(a6.children) === JSON.stringify(['問７', '問８']),
    '(a) 分けた先は問７・問８');
  assert(!!a6 && a6.matches === true, '(a) 文字の多重集合が合う');

  // (b) 新しい問７ の本文を 1 字変える → 分けた先は問７・問８、合わない。
  const mutated = parts.map(part => (part.qNo === '問７'
    ? { ...part, body: `${part.body}あ` }
    : part));
  const b6 = findSplitOffs(mutated, records).find(item => item.qNo === '問６');
  assert(!!b6 && JSON.stringify(b6.children) === JSON.stringify(['問７', '問８']),
    '(b) 1 字変えても分けた先は問７・問８');
  assert(!!b6 && b6.matches === false, '(b) 文字の多重集合が合わない');

  // (c) X の今の本文に Y の見出し＋札が無い → 分けた先は無い。
  const c = findSplitOffs(parts, new Map([['問６', { body: '問６ の今の本文だけです。' }]]));
  assert(c.length === 0, '(c) 見出し＋札が無ければ分けた先は無い');

  // (d) Y が既にファイルのある問でも、分けた先に入る。
  const d = findSplitOffs(parts, new Map([
    ['問６', { body: old6.body }],
    ['問７', { body: '問７ の今の本文です。' }],
  ]));
  const d6 = d.find(item => item.qNo === '問６');
  assert(!!d6 && JSON.stringify(d6.children) === JSON.stringify(['問７', '問８']),
    '(d) 既にファイルのある問７ でも分けた先に入る');

  // (e) X のすぐ後ろの問が分けた先に当たらなければ、その後ろの問は見ない（止まる）。
  const synthetic = [
    { qNo: '問６', title: '問６ 見出し6', body: '（見出し6） 問６ 本文' },
    { qNo: '問901', title: '問901 見出し901', body: '（見出し901） 問901 本文' },
    { qNo: '問７', title: '問７ 見出し7', body: '（見出し7） 問７ 本文' },
  ];
  const e = findSplitOffs(synthetic, new Map([['問６', { body: '（見出し901） 問901 の本文' }]]));
  const e6 = e.find(item => item.qNo === '問６');
  assert(!!e6 && JSON.stringify(e6.children) === JSON.stringify(['問901']),
    '(e) 次に当たらない問が来たら止まる（問７ は見ない）');
}

async function testA10() {
  console.log('\n=== A10: crawlSource の通し（分け直し・合わない・やり直し） ===');
  const flatten = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const sourceKey = 'keigen';
  const source = {
    label: '確認用軽減税率', tax_category: '消費税', tax_category_code: 'shohi',
    tax_domain: 'consumption_tax', split: true,
    docs: [{ id: 'gaiyo', url: 'https://example.test/gaiyo.pdf' }],
  };
  const xpdf = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'keigen-gaiyo-xpdf-excerpt.json'), 'utf8'));
  const old6 = xpdf.find(entry => entry.q_no === '問６');
  const poppler = fs.readFileSync(path.join(FIXTURES, 'keigen-gaiyo-poppler-excerpt.txt'), 'utf8');
  const new6 = splitByQuestion(flatten(poppler)).find(part => part.qNo === '問６');
  const snapshotFiles = (dir) => {
    const out = {};
    for (const name of fs.readdirSync(dir).sort()) {
      const record = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      delete record.fetched_at;
      out[name] = record;
    }
    return out;
  };
  const write6 = (dir) => fs.writeFileSync(path.join(dir, 'gaiyo-6w.json'), JSON.stringify({
    id: 'gaiyo-6w', type: 'qa', source_key: sourceKey, source_label: source.label,
    tax_category: source.tax_category, tax_category_code: source.tax_category_code,
    tax_domain: source.tax_domain, q_no: '問６', digest: false, title: old6.title,
    url: source.docs[0].url, body: old6.body, char_count_body: old6.body.length,
    fetched_at: '2026-09-01T00:00:00.000Z',
  }, null, 2) + '\n', 'utf8');

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-qa-a10-'));
  try {
    const dir = path.join(temp, sourceKey);
    fs.mkdirSync(dir, { recursive: true });
    const run = (text) => crawlSource(sourceKey, source, {
      outDir: temp, root: temp, delayMs: 0,
      fetchBuffer: async () => Buffer.from('dummy'),
      extractText: () => text,
    });

    // (a) くっついた問６ を分け直す。
    write6(dir);
    const result = await run(poppler);
    const written6 = JSON.parse(fs.readFileSync(path.join(dir, 'gaiyo-6w.json'), 'utf8'));
    assert(written6.body === new6.body, '(a) 問６ は短い本文（分けた後の問６）で書かれる');
    assert(!written6.body.includes('問７'), '(a) 問６ の本文に問７ の札が入らない');
    assert(fs.existsSync(path.join(dir, 'gaiyo-7w.json'))
      && fs.existsSync(path.join(dir, 'gaiyo-8w.json')), '(a) 問７・問８ のファイルができる');
    assert(result.splitRejoined.some(item => item.file === 'keigen/gaiyo-6w.json'
      && JSON.stringify(item.children) === JSON.stringify(['問７', '問８'])),
    '(a) 報告に分け直しの行を出す');
    assert(result.skippedUpdates === 0, '(a) 「本文が大幅に短くなる」の件数は 0');
    assert(result.titleChanges.length === 0, '(a) 題名の変更は報告しない');
    const report = buildReport({
      reorderedCount: 0, splitRejoined: result.splitRejoined, skippedUpdates: result.skippedUpdates,
    });
    assert(report.includes('- くっついていた問を分けた: keigen/gaiyo-6w.json（問６）→ 問７、問８'),
      '(a) 報告の分け直しの文');
    const index = mergeIndexEntries([], [{
      sourceKey, installed: result.saved, preservedFilePaths: [],
    }], silentWarnings);
    assert(index.some(entry => entry.file_path === 'keigen/gaiyo-7w.json')
      && index.some(entry => entry.file_path === 'keigen/gaiyo-8w.json'),
    '(a) 問７・問８ の索引の行ができる');

    // (d) 同じ入力でもう一度取り込むと、fetched_at 以外は変わらない。
    const beforeFiles = snapshotFiles(dir);
    await run(poppler);
    assert(JSON.stringify(snapshotFiles(dir)) === JSON.stringify(beforeFiles),
      '(d) 2 回目はどのファイルも fetched_at 以外は変わらない');

    // (b) 分けた問の文字が合わないときは、問６ の本文を前のまま残す。
    const mismatchText = poppler.replace(
      '例えば、レストランやフードコートでの食事の提供があります',
      '例えば、レストランやフードコートでの食事の提供があります。',
    );
    assert(mismatchText !== poppler, '(b) 問７ の本文を 1 字変えた入力を作れた');
    const tempB = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-qa-a10b-'));
    try {
      const dirB = path.join(tempB, sourceKey);
      fs.mkdirSync(dirB, { recursive: true });
      write6(dirB);
      const before6 = fs.readFileSync(path.join(dirB, 'gaiyo-6w.json'), 'utf8');
      const runB = (text) => crawlSource(sourceKey, source, {
        outDir: tempB, root: tempB, delayMs: 0,
        fetchBuffer: async () => Buffer.from('dummy'),
        extractText: () => text,
      });
      const b = await runB(mismatchText);
      assert(fs.readFileSync(path.join(dirB, 'gaiyo-6w.json'), 'utf8') === before6,
        '(b) 問６ のファイルが前のまま（バイト単位で同じ）');
      assert(fs.existsSync(path.join(dirB, 'gaiyo-7w.json'))
        && fs.existsSync(path.join(dirB, 'gaiyo-8w.json')), '(b) 問７・問８ は書かれる');
      assert(b.splitMismatched.length === 1
        && JSON.stringify(b.splitMismatched[0].children) === JSON.stringify(['問７', '問８']),
      '(b) 合わないことを報告する');
      assert(b.skippedUpdates === 1, '(b) 「本文が大幅に短くなる」の件数は 1');
      const reportB = buildReport({
        reorderedCount: 0, splitMismatched: b.splitMismatched, skippedUpdates: b.skippedUpdates,
      });
      assert(reportB.includes('- 分けた問の文字が前の本文と合わないため、keigen/gaiyo-6w.json（問６）の本文は'
        + '前のまま残しました（分けた問: 問７、問８）'), '(b) 報告の合わない文');

      // (e) 次の月に合う入力で取り込むと、問６ が分け直しで短い本文になる。
      const e = await runB(poppler);
      const fixed6 = JSON.parse(fs.readFileSync(path.join(dirB, 'gaiyo-6w.json'), 'utf8'));
      assert(fixed6.body === new6.body, '(e) 合う入力なら問６ が分け直しで短い本文になる');
      assert(e.splitRejoined.length === 1 && e.skippedUpdates === 0,
        '(e) 合う入力では分け直しとして報告し、更新を見送らない');
    } finally {
      fs.rmSync(tempB, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

async function testJ1Run() {
  console.log('\n=== J1: crawlSource の通し（参照の文で問902 の本文を切らない） ===');
  const sourceKey = 'keigen';
  const source = {
    label: '確認用軽減税率', tax_category: '消費税', tax_category_code: 'shohi',
    tax_domain: 'consumption_tax', split: true,
    docs: [{ id: 'gaiyo', url: 'https://example.test/gaiyo.pdf' }],
  };
  const filler = (no, extra = '') => `（確認用見出し${no}） 問${no} 本文です。`
    + ` 【答】 ${extra}${'回答本文です。'.repeat(30)}`;
  const ref = '（「飲食料品」（食品表示法に規定する食品）の範囲）問３ で説明したとおり、酒類は含まれません。';
  const body902 = filler(902, ref);
  const text = [901, 902, 903, 904, 905]
    .map(no => (no === 902 ? body902 : filler(no))).join(' ');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-qa-j1-'));
  try {
    const dir = path.join(temp, sourceKey);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'gaiyo-902.json'), JSON.stringify({
      id: 'gaiyo-902', type: 'qa', source_key: sourceKey, source_label: source.label,
      tax_category: source.tax_category, tax_category_code: source.tax_category_code,
      tax_domain: source.tax_domain, q_no: '問902', digest: false,
      title: '問902 確認用見出し902', url: source.docs[0].url,
      body: body902, char_count_body: body902.length,
      fetched_at: '2026-09-01T00:00:00.000Z',
    }, null, 2) + '\n', 'utf8');
    const before = JSON.parse(fs.readFileSync(path.join(dir, 'gaiyo-902.json'), 'utf8'));
    const result = await crawlSource(sourceKey, source, {
      outDir: temp, root: temp, delayMs: 0,
      fetchBuffer: async () => Buffer.from('dummy'),
      extractText: () => text,
    });
    const after = JSON.parse(fs.readFileSync(path.join(dir, 'gaiyo-902.json'), 'utf8'));
    assert(after.body === before.body && after.title === before.title
      && after.char_count_body === before.char_count_body,
    '問902 のファイルが同じ本文・題名で書かれる（切れない）');
    assert(after.body === body902, '問902 の本文が参照の文を含んだまま書かれる');
    assert(!fs.existsSync(path.join(dir, 'gaiyo-3.json')), '参照の文から問３ のファイルを作らない');
    assert(result.splitRejoined.length === 0 && result.skippedDocs.length === 0,
      '分け直し・区切りの見失いを報告しない');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

console.log('\n=== R1: 今の形（xpdf の並び）の結果は変えない ===');
{
  const expected = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'keigen-xpdf-excerpt.json'), 'utf8'));
  const parts = splitByQuestion(expected.map(entry => entry.body).join(' '));
  assert(parts.length === expected.length, 'xpdf の抜粋を同じ数に区切る');
  const byNo = new Map(parts.map(part => [part.qNo, part]));
  for (const entry of expected) {
    const part = byNo.get(entry.q_no);
    assert(!!part, `${entry.q_no} を拾う`);
    if (!part) continue;
    assert(part.title === entry.title, `${entry.q_no} の題名が直す前と同じ`);
    assert(part.body === entry.body, `${entry.q_no} の本文が直す前と同じ`);
  }
}

console.log('\n=== R2: 並び替えだけの変化は今の本文を残す ===');
{
  const pairs = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'reorder-pairs.json'), 'utf8'));
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-qa-r2-'));
  try {
    const source = {
      label: '確認用', tax_category: '消費税', tax_category_code: 'shohi', tax_domain: 'consumption_tax',
    };
    for (const pair of pairs) {
      const [sourceKey, file] = pair.name.split('/');
      const docId = file.replace(/\.json$/, '');
      const dir = path.join(temp, sourceKey);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, file), JSON.stringify({
        id: docId, title: pair.title, body: pair.existing, char_count_body: pair.existing.length,
      }, null, 2) + '\n', 'utf8');

      const result = saveEntry(sourceKey, source, { id: docId }, {
        qNo: pair.name.includes('113') ? '問113' : '問1',
        title: pair.title,
        body: pair.incoming,
      }, 'https://example.test/', { outDir: temp, root: temp, warn() {} });
      const written = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
      const stillReorderOnly = isReorderOnly(
        { body: pair.existing, title: pair.title },
        { body: pair.incoming, title: pair.title },
      );
      if (pair.reorderOnly) {
        assert(stillReorderOnly === true, `${pair.name} は並び替えだけと判定する`);
        assert(result.reordered === true, `${pair.name} は本文を残したと返す`);
        assert(written.body === pair.existing, `${pair.name} は今の本文を残す`);
        assert(written.title === pair.title, `${pair.name} は題名を残す`);
        assert(written.char_count_body === pair.existing.length,
          `${pair.name} は char_count_body を残す`);
      } else {
        assert(stillReorderOnly === false, `${pair.name} は本物の違いと判定する`);
        assert(!result.reordered, `${pair.name} は本文を残さない`);
        assert(written.body === pair.incoming, `${pair.name} は新しい本文を保存する`);
      }
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

console.log('\n=== F1: 空白の位置だけの違いも今の本文を残す ===');
{
  const existingBody = '（確認用見出し1） 問1 この取引には軽減税率が適用されますか。'
    + '【答】具体的な事実関係を確認した上で税率を判定します。'
    + `${'回答本文です。'.repeat(20)}`;
  const spacedBody = existingBody
    .replace('この取引には', 'この取引には ')
    .replace('【答】具体', '【答】 具体')
    .replace('税率を判定します。', '税率を判定します 。');
  assert(spacedBody !== existingBody && spacedBody.replace(/\s+/g, '') === existingBody.replace(/\s+/g, ''),
    '試験データは空白の位置だけが違う');
  assert(isReorderOnly(
    { body: existingBody, title: '問1 確認用見出し1' },
    { body: spacedBody, title: '問1 確認用見出し1' },
  ) === true, '空白の位置だけの違いを並び替えと同じ扱いにする');
  assert(isReorderOnly(
    { body: existingBody, title: '問1 確認用見出し1' },
    { body: existingBody, title: '問1 確認用見出し1' },
  ) === false, '空白まで含めて全く同じ本文は違いと数えない');

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-qa-f1-'));
  try {
    const sourceKey = 'keigen';
    const source = {
      label: '確認用', tax_category: '消費税', tax_category_code: 'shohi', tax_domain: 'consumption_tax',
    };
    const dir = path.join(temp, sourceKey);
    fs.mkdirSync(dir, { recursive: true });
    const write = (body) => fs.writeFileSync(path.join(dir, 'jirei-1.json'), JSON.stringify({
      id: 'jirei-1', title: '問1 確認用見出し1', body, char_count_body: body.length,
    }, null, 2) + '\n', 'utf8');

    write(existingBody);
    const spacedResult = saveEntry(sourceKey, source, { id: 'jirei-1' }, {
      qNo: '問1', title: '問1 確認用見出し1', body: spacedBody,
    }, 'https://example.test/', { outDir: temp, root: temp, warn() {} });
    const spacedWritten = JSON.parse(fs.readFileSync(path.join(dir, 'jirei-1.json'), 'utf8'));
    assert(spacedResult.reordered === true, '空白の位置だけの違いは本文を残したと返す');
    assert(spacedWritten.body === existingBody, '空白の位置だけの違いは今の本文を残す');
    assert(spacedWritten.char_count_body === existingBody.length,
      '空白の位置だけの違いは char_count_body を残す');

    write(existingBody);
    const sameResult = saveEntry(sourceKey, source, { id: 'jirei-1' }, {
      qNo: '問1', title: '問1 確認用見出し1', body: existingBody,
    }, 'https://example.test/', { outDir: temp, root: temp, warn() {} });
    const sameWritten = JSON.parse(fs.readFileSync(path.join(dir, 'jirei-1.json'), 'utf8'));
    assert(!sameResult.reordered, '全く同じ本文は本文を残した件数に入れない');
    assert(sameWritten.body === existingBody, '全く同じ本文はそのまま保存する');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

console.log('\n=== R4: 報告 ===');
{
  assert(typeof buildReport === 'function', '報告を作る関数がある');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-qa-report-'));
  try {
    const reportPath = path.join(temp, 'report.md');
    const summary = {
      reorderedCount: 120,
      skippedDocs: [{ sourceKey: 'keigen', docId: 'jirei', missing: ['問100', '問104'] }],
      skippedUpdates: 3,
    };
    assert(writeReport(reportPath, summary) === true, '報告ファイルを書く');
    const report = fs.readFileSync(reportPath, 'utf8');
    assert(report.includes('並び替え・空白の違いだけのため本文を残した 120 件'),
      'R2 の件数を報告に出す');
    assert(report.includes('keigen/jirei は更新していません') && report.includes('問100')
      && report.includes('問104'), 'R3 の資料 id と問番号を報告に出す');
    assert(report.includes('本文が大幅に短くなるため更新を見送った 3 件'),
      '本文短縮の見送りを報告に出す');

    assert(writeReport('', summary) === false, 'NTA_QA_REPORT が無ければ書かない');
    assert(writeReport(undefined, summary) === false, 'NTA_QA_REPORT が undefined でも書かない');
    assert(fs.readdirSync(temp).length === 1, '報告先が無ければ余計なファイルを作らない');

    // G5: 本文を残したファイルの一覧を折りたたんで出す。
    const reorderedReport = buildReport({
      reorderedCount: 2,
      reorderedFiles: ['keigen/jirei-1.json', 'keigen/jirei-2.json'],
    });
    assert(reorderedReport.includes('<details><summary>本文を残したファイル（2 件）</summary>'),
      '本文を残したファイルの件数を summary に出す');
    assert(reorderedReport.includes('\nkeigen/jirei-1.json\n')
      && reorderedReport.includes('\nkeigen/jirei-2.json\n'),
    '本文を残したファイルを1行ずつ出す');

    // G2: 題名が変わった問を前後の題名つきで出す。
    const titleReport = buildReport({
      titleChanges: [
        { file: 'keigen/jirei-100.json', before: '問100 古い題名', after: '問100 新しい題名' },
      ],
    });
    assert(titleReport.includes('- keigen/jirei-100.json: 問100 古い題名 → 問100 新しい題名'),
      '題名が変わった問を「前 → 新」で出す');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

console.log('\n=== G7: 索引のつなぎ（同じ種類を消す→保存した行→残す行→重複を除く→並べる） ===');
{
  const previous = [
    { source_key: 'keigen', id: 'jirei-99', file_path: 'keigen/jirei-99.json', title: '前の題名99' },
    { source_key: 'keigen', id: 'jirei-100', file_path: 'keigen/jirei-100.json', title: '前の題名100' },
    { source_key: 'keigen', id: 'gaiyo-1', file_path: 'keigen/gaiyo-1.json', title: '古い題名' },
    { source_key: 'invoice', id: 'faq', file_path: 'invoice/faq.json', title: '変えない' },
  ];
  const installed = [{
    relative: 'keigen/gaiyo-1.json',
    record: {
      id: 'gaiyo-1', type: 'qa', source_key: 'keigen', source_label: '確認用',
      tax_category: '消費税', tax_category_code: 'shohi', tax_domain: 'consumption_tax',
      q_no: '問1', digest: false, title: '新しい題名', url: 'https://example.test/',
      char_count_body: 10, fetched_at: '2026-11-14T00:00:00.000Z',
    },
  }];
  const merged = mergeIndexEntries(previous, [{
    sourceKey: 'keigen',
    installed,
    preservedFilePaths: ['keigen/jirei-99.json', 'keigen/jirei-100.json'],
  }], silentWarnings);
  const byPath = new Map(merged.map(entry => [entry.file_path, entry]));
  assert(merged.length === 4, '残す行と保存した行を合わせて重複を除く');
  assert(byPath.get('keigen/gaiyo-1.json').title === '新しい題名',
    '取り込んだ資料の行は新しいものにする');
  assert(byPath.get('keigen/jirei-99.json') === previous[0]
    && byPath.get('keigen/jirei-100.json') === previous[1],
  'R3・F2 で見送った資料の行は前のまま残す');
  assert(byPath.get('invoice/faq.json') === previous[3], '他の資料の行は消さない');
  assert(JSON.stringify(merged.map(entry => entry.file_path)) === JSON.stringify([
    'invoice/faq.json', 'keigen/gaiyo-1.json', 'keigen/jirei-100.json', 'keigen/jirei-99.json',
  ]), '索引の行は資料と id で並べる');
  assert(merged.filter(entry => entry.file_path === 'keigen/gaiyo-1.json').length === 1,
    '同じ file_path の行は1件だけ残す');
}

console.log('\n=== K1: 数字の間に空白が入った札を、並びに合うときだけまとめて読む ===');
{
  const flatten = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const filler = (no) => `（確認用見出し${no}） 問${no} 本文です。`
    + ` 【答】 ${'回答本文です。'.repeat(30)}`;
  const fillers = [901, 902, 903, 904].map(filler);

  // 概要編 問13〜問16。問14 は「問1 4」、問15 は「問1 5」。
  const gaiyo = fs.readFileSync(
    path.join(FIXTURES, 'keigen-gaiyo-13-16-xpdf-excerpt.txt'), 'utf8',
  );
  const gaiyoFlat = flatten([gaiyo, ...fillers].join(' '));
  const gaiyoParts = splitByQuestion(gaiyoFlat);
  const gaiyoByNo = new Map(gaiyoParts.map(part => [part.qNo, part]));
  const q14 = gaiyoByNo.get('問14');
  const q15 = gaiyoByNo.get('問15');
  assert(!!q14 && !!q15, '概要編: 問14・問15 を別の問として区切る');
  assert(gaiyoParts.length === 8, `概要編: 問13〜問16 と足した 4 問で 8 問（実際 ${gaiyoParts.length} 問）`);
  assert(q14 && q14.title.startsWith('問14 仕入先から受け取った請求書等'),
    '概要編: 問14 の題名が「問14 仕入先から…」になる');
  assert(q15 && q15.title === '問15 免税事業者からの課税仕入れの取扱い',
    '概要編: 問15 の題名が「問15 免税事業者からの課税仕入れの取扱い」になる');
  assert(!gaiyoByNo.has('問1'), '概要編: 短い方を問1 として残さない');
  assert(!!q14 && q14.body.replace(/\s+/g, '').startsWith(
    '（仕入先から受け取った請求書等に「軽減対象資産の譲渡等である旨」等の記載がなかった場合の追記）問14',
  ), '概要編: 問14 の本文が「（見出し） 問1 4 …」から始まる');
  assert(!!q15 && q15.body.replace(/\s+/g, '').startsWith(
    '（免税事業者からの課税仕入れの取扱い）問15',
  ), '概要編: 問15 の本文が「（見出し） 問1 5 …」から始まる');
  const gaiyoMarks = findQuestionMarks(gaiyoFlat);
  assert(gaiyoMarks.some(mark => mark.splitDigits === true
    && mark.card.replace(/\s/g, '') === '問14'), '概要編: 合わせて読んだ区切りに splitDigits を付ける');
  const gaiyoStart = Math.min(...gaiyoMarks.map(mark => mark.index));
  assert(sameCharMultiset(gaiyoParts.map(part => part.body).join(''), gaiyoFlat.slice(gaiyoStart)),
    '概要編: 区切った問をつないだ文字が入力と同じ');

  // 事例編 問79〜問82。問80 は「問 8 0」、問81 は「問8 1」。
  const jirei = fs.readFileSync(
    path.join(FIXTURES, 'keigen-jirei-79-82-xpdf-excerpt.txt'), 'utf8',
  );
  const jireiFlat = flatten([jirei, ...fillers].join(' '));
  const jireiParts = splitByQuestion(jireiFlat);
  const jireiByNo = new Map(jireiParts.map(part => [part.qNo, part]));
  const q80 = jireiByNo.get('問80');
  const q81 = jireiByNo.get('問81');
  assert(!!q80 && !!q81, '事例編: 問80・問81 を別の問として区切る');
  assert(jireiParts.length === 8, `事例編: 問79〜問82 と足した 4 問で 8 問（実際 ${jireiParts.length} 問）`);
  assert(q80 && q80.title === '問80 有料老人ホームの飲食料品の提供',
    '事例編: 問80 の題名が「問80 有料老人ホームの飲食料品の提供」になる');
  assert(q81 && q81.title === '問81 学生食堂', '事例編: 問81 の題名が「問81 学生食堂」になる');
  assert(!jireiByNo.has('問8'), '事例編: 短い方を問8 として残さない');
  assert(!!q80 && q80.body.replace(/\s+/g, '').startsWith(
    '（有料老人ホームの飲食料品の提供）問80',
  ), '事例編: 問80 の本文が「（見出し） 問 8 0 …」から始まる');
  assert(!!q81 && q81.body.replace(/\s+/g, '').startsWith('（学生食堂）問81'),
    '事例編: 問81 の本文が「（見出し） 問8 1 …」から始まる');
  const jireiStart = Math.min(...findQuestionMarks(jireiFlat).map(mark => mark.index));
  assert(sameCharMultiset(jireiParts.map(part => part.body).join(''), jireiFlat.slice(jireiStart)),
    '事例編: 区切った問をつないだ文字が入力と同じ');

  // 目次の「問3 7」「問 8 0」「問8 3」も合わせて読む（問にはならない）。
  const toc = fs.readFileSync(
    path.join(FIXTURES, 'keigen-jirei-toc-split-digit-excerpt.txt'), 'utf8',
  );
  const tocFlat = flatten(toc);
  const tocMarks = findQuestionMarks(tocFlat);
  for (const card of ['問3 7', '問 8 0', '問8 3']) {
    const mark = tocMarks.find(item => item.card === card);
    assert(!!mark && mark.splitDigits === true, `目次: 「${card}」を合わせて読む`);
    assert(!!mark && mark.card.replace(/\s/g, '') === `問${card.replace(/[^0-9]/g, '')}`,
      `目次: 「${card}」の問番号が ${card.replace(/[^0-9]/g, '')} になる`);
  }
  assert(splitByQuestion(tocFlat).length === 0, '目次: 合わせて読んだ目次の区切りを問にしない');

  // 合わせない形（作り物）。
  const notMerged = (text, card, label) => {
    const flat = flatten([text, ...[905, 906, 907].map(filler)].join(' '));
    const mark = findQuestionMarks(flat).find(item => item.card === card);
    const parts = splitByQuestion(flat);
    assert(!!mark && !mark.splitDigits, `${label}: 札を合わせない`);
    return { mark, parts };
  };
  {
    const { parts } = notMerged(
      `（見出し4） 問4 本文です。 【答】 ${'回答本文です。'.repeat(30)}`
        + ` （見出し5） 問5 10 月１日から実施します。 【答】 ${'回答本文です。'.repeat(30)}`,
      '問5',
      '問4 の後ろの「問5 10 月…」はそのまま読んで並びに合う',
    );
    assert(parts.some(part => part.qNo === '問5'), '問4 の後ろの「問5 10 月…」は問5 のまま');
    assert(!parts.some(part => part.qNo === '問510'), '問5 と 10 を合わせて問510 にしない');
  }
  {
    const { parts } = notMerged(
      `（見出し13） 問13 本文です。 【答】 ${'回答本文です。'.repeat(30)}`
        + ` （見出し19） 問1 9 本文です。 【答】 ${'回答本文です。'.repeat(30)}`,
      '問1',
      '問13 の後ろの「問1 9」は P＋3 を超える',
    );
    assert(!parts.some(part => part.qNo === '問19'), '問13 の後ろの「問1 9」を問19 にしない');
  }
  {
    const { mark } = notMerged(
      `（見出し2） 問１ 2 本文です。 【答】 ${'回答本文です。'.repeat(30)}`,
      '問１',
      '全角の「問１ 2」は対象外',
    );
    assert(mark && mark.card === '問１', '全角の「問１ 2」は問１ のまま');
  }
  {
    const { mark } = notMerged(
      `（見出し94） 問94－4 2 本文です。 【答】 ${'回答本文です。'.repeat(30)}`,
      '問94－4',
      '枝番の「問94－4 2」は対象外',
    );
    assert(mark && mark.card === '問94－4', '枝番の「問94－4 2」は問94－4 のまま');
  }
  {
    const flat = flatten([
      `（先頭） 問1 5 本文です。 【答】 ${'回答本文です。'.repeat(30)}`,
      ...[901, 902, 903, 904].map(filler),
    ].join(' '));
    const first = findQuestionMarks(flat)[0];
    assert(!!first && first.card === '問1' && !first.splitDigits,
      'すぐ前の区切りが無い先頭の札は合わせない');
    const parts = splitByQuestion(flat);
    assert(parts.some(part => part.qNo === '問1') && !parts.some(part => part.qNo === '問15'),
      '先頭の「問1 5」を問15 にしない');
  }

  // 後ろで札を見つける形（poppler の並び、作り物）。
  {
    const text = [
      filler(13),
      '（見出し） 1 行目です。 問1 4 2 行目です。 【答】 ' + '回答本文です。'.repeat(30),
      filler(901), filler(902), filler(903),
    ].join(' ');
    const flat = flatten(text);
    const mark = findQuestionMarks(flat).find(item => item.splitDigits === true
      && item.card.replace(/\s/g, '') === '問14');
    assert(!!mark && mark.indirect === true, 'poppler の並びでも「問1 4」を合わせて読む');
    const part = splitByQuestion(flat).find(item => item.qNo === '問14');
    assert(!!part && part.title === '問14 見出し', 'poppler の並び: 題名が「問14 見出し」になる');
    assert(!!part && part.body.startsWith('（見出し） 問1 4 1 行目です。 2 行目です。'),
      'poppler の並び: 本文が「（見出し） 問1 4 1 行目…」に整う');
  }
}

console.log('\n=== K2: 入れ子の無い直接形でも、残った問のすぐ後ろの切れ端は前の問に戻す ===');
{
  const flatten = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const filler = (no) => `（確認用見出し${no}） 問${no} 本文です。`
    + ` 【答】 ${'回答本文です。'.repeat(30)}`;

  // 問902 の答の途中の「（食品表示法に規定する食品）問３ …」（入れ子の無い直接形）。
  const ref = '（食品表示法に規定する食品）問３ で説明したとおり、酒類は含まれません。';
  const body902 = '（確認用見出し902） 問902 本文です。 【答】 '
    + `${'回答本文です。'.repeat(20)} ${ref} ${'回答本文です。'.repeat(20)}`;
  const text = [901, 902, 903, 904, 905]
    .map(no => (no === 902 ? body902 : filler(no))).join(' ');
  const flat = flatten(text);
  const refMark = findQuestionMarks(flat).find(mark => mark.card.replace(/\s/g, '') === '問３');
  assert(!!refMark && refMark.indirect === false && refMark.nested === false,
    '参照の文を入れ子の無い直接形の区切りとして拾う');
  const parts = splitByQuestion(flat);
  const byNo = new Map(parts.map(part => [part.qNo, part]));
  assert(!!byNo.get('問902') && byNo.get('問902').body === body902,
    '問902 の本文が参照の文を含んだまま切れない');
  assert(!byNo.has('問３'), '参照の文から問３ を区切らない');
  assert(parts.length === 5, '5 問のまま');
  const start = Math.min(...findQuestionMarks(flat).map(mark => mark.index));
  assert(sameCharMultiset(parts.map(part => part.body).join(''), flat.slice(start)),
    '区切った問をつないだ文字が入力（目次を除く）と同じ');

  // 同じ問番号の競り負け。負けた切れ端の文字がすぐ前の問の本文に戻る。
  const long = '（確認用見出し903a） 問903 長い本文です。 【答】 '
    + '長い回答です。'.repeat(40);
  const short = '（確認用見出し903b） 問903 短い本文です。 【答】 '
    + '短い回答です。'.repeat(20);
  const tieText = [filler(901), filler(902), long, short, filler(904), filler(905)].join(' ');
  const tieFlat = flatten(tieText);
  const tieParts = splitByQuestion(tieFlat);
  const tieByNo = new Map(tieParts.map(part => [part.qNo, part]));
  const q903 = tieByNo.get('問903');
  assert(!!q903 && q903.body === `${long} ${short}`,
    '競り負けた切れ端の文字がすぐ前の問903 の本文に戻る');
  assert(!!q903 && q903.title === '問903 確認用見出し903a',
    '競り負けた切れ端の題名は前の問の題名のまま');
  assert(tieParts.length === 5, '競り負けても 5 問のまま');
  const tieStart = Math.min(...findQuestionMarks(tieFlat).map(mark => mark.index));
  assert(sameCharMultiset(tieParts.map(part => part.body).join(''), tieFlat.slice(tieStart)),
    '競り負けても文字がどこにも消えない');

  // 目次の直後の本物の問１ は今までどおり。
  const toc = `（目次）問1 ${'目次にある質問です。'.repeat(8)} ${'·'.repeat(12)} 3`;
  const real = '（新聞の譲渡） 軽減税率が適用される新聞の譲渡とは 問1 どのようなものですか。'
    + ` 【答】 ${'回答本文です。'.repeat(30)}`;
  const tocParts = splitByQuestion(flatten([toc, real, filler(901), filler(902), filler(903)].join(' ')));
  const tocByNo = new Map(tocParts.map(part => [part.qNo, part]));
  const q1 = tocByNo.get('問1');
  assert(!!q1 && q1.title === '問1 新聞の譲渡', '目次の直後の問1 の題名が変わらない');
  assert(!!q1 && !q1.body.includes('目次にある質問です'), '目次の文字を問1 の本文に混ぜない');
  const realOnly = splitByQuestion(flatten([real, filler(901), filler(902), filler(903), filler(904)].join(' ')))
    .find(part => part.qNo === '問1');
  assert(!!q1 && !!realOnly && q1.body === realOnly.body, '目次の直後の問1 の本文が変わらない');
}

console.log('\n=== L1: K2 で戻した【答】入りの切れ端は報告に出す ===');
{
  const flatten = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const filler = (no) => `（確認用見出し${no}） 問${no} 本文です。`
    + ` 【答】 ${'回答本文です。'.repeat(30)}`;
  const reportLine = (fragment) => `- ${fragment.sourceKey}/${fragment.docId} の `
    + `${fragment.qNo}（${fragment.heading}）の切れ端を ${fragment.restoredTo} の本文に戻しました`
    + '（【答】があります。本物の問かもしれません。中身を見てください）';

  // (a) 【答】のすぐ後ろに入れ子の無い参照が来る形。短い問903 の切れ端ごと問902 に入る。
  const ref = '（食品表示法に規定する食品）問３ で説明したとおり、酒類は含まれません。';
  const shortQuestion = '（確認用見出し903） 問903 短い質問ですか。 【答】 ';
  const flatA = flatten([filler(901), filler(902), `${shortQuestion}${ref}`, filler(904), filler(905)]
    .join(' '));
  const partsA = splitByQuestion(flatA);
  const byNoA = new Map(partsA.map(part => [part.qNo, part]));
  const restoredA = partsA.restoredFragments || [];
  assert(restoredA.length === 1, `(a) 戻した切れ端を 1 件返す（実際 ${restoredA.length} 件）`);
  assert(restoredA.length === 1 && restoredA[0].qNo === '問903'
    && restoredA[0].heading === '確認用見出し903' && restoredA[0].restoredTo === '問902',
  '(a) 切れ端の札・見出し・戻した先の問番号を返す');
  assert(!byNoA.has('問903') && !!byNoA.get('問902')
    && byNoA.get('問902').body.includes('短い質問ですか'),
  '(a) 問903 の切れ端が問902 の本文に入る（今までどおりの区切り）');
  assert(!Object.keys(partsA).includes('restoredFragments'),
    '(a) 戻した切れ端の一覧は数え上げ・JSON 化に出ない');
  {
    const fragment = { sourceKey: 'keigen', docId: 'jirei', ...restoredA[0] };
    const report = buildReport({ restoredFragments: [fragment] });
    assert(report.includes(reportLine(fragment)), '(a) 報告に戻した切れ端の行を出す');
    assert(report.includes('（【答】があります。本物の問かもしれません。中身を見てください）'),
      '(a) 報告の行に【答】があることと中身を見ることを書く');
  }

  // (b) 同じ問番号がもう一度ある形（再掲）。競り負けた再掲が前の問903 に戻る。
  const reprint = '（再掲） 問903 再掲の本文です。 【答】 再掲の回答です。';
  const flatB = flatten([filler(901), filler(902), filler(903), reprint, filler(904)].join(' '));
  const partsB = splitByQuestion(flatB);
  const byNoB = new Map(partsB.map(part => [part.qNo, part]));
  const restoredB = partsB.restoredFragments || [];
  assert(restoredB.length === 1, `(b) 競り負けた再掲を 1 件返す（実際 ${restoredB.length} 件）`);
  assert(restoredB.length === 1 && restoredB[0].qNo === '問903'
    && restoredB[0].heading === '再掲' && restoredB[0].restoredTo === '問903',
  '(b) 再掲の切れ端の札・見出し・戻した先の問番号を返す');
  assert(partsB.length === 4 && !!byNoB.get('問903')
    && byNoB.get('問903').body.includes('再掲の本文です'),
  '(b) 再掲の文字が問903 の本文に入る（今までどおりの区切り）');
  {
    const fragment = { sourceKey: 'keigen', docId: 'jirei', ...restoredB[0] };
    const report = buildReport({ restoredFragments: [fragment] });
    assert(report.includes(reportLine(fragment)), '(b) 報告に再掲の切れ端の行を出す');
  }

  // (c) 【答】を含まない参照（答の中の参照）は今までどおり報告しない。
  const body902 = '（確認用見出し902） 問902 本文です。 【答】 '
    + `${'回答本文です。'.repeat(20)} ${ref} ${'回答本文です。'.repeat(20)}`;
  const flatC = flatten([901, 902, 903, 904, 905]
    .map(no => (no === 902 ? body902 : filler(no))).join(' '));
  const partsC = splitByQuestion(flatC);
  assert((partsC.restoredFragments || []).length === 0,
    '(c) 【答】の無い参照では行を出さない');
  assert(splitByQuestion(flatA, { restoreDirectFragments: false }).restoredFragments.length === 0,
    '(c) K2 を止めたときは行を出さない');

  // (d) 今の全文（.tmp-ref）では行が 0。
  for (const label of ['gaiyo', 'jirei']) {
    const full = path.join(ROOT, '.tmp-ref', `keigen-${label}-xpdf-full.txt`);
    if (!fs.existsSync(full)) {
      console.log(`  -- ${label}: .tmp-ref の全文が無いので確かめない`);
      continue;
    }
    const fullParts = splitByQuestion(fs.readFileSync(full, 'utf8'));
    assert((fullParts.restoredFragments || []).length === 0,
      `(d) 今の全文 ${label} では戻した切れ端が 0 件（実際 `
      + `${(fullParts.restoredFragments || []).length} 件）`);
  }

  // (e) 同じ問番号の競り負けで、前に出てきた切れ端のほうが負ける形。
  // 【答】のある短い問903 が先に出て、後ろのもっと長い問903 に負けて問902 に戻る。
  const first903 = '（確認用見出し903c） 問903 先に来た短い質問ですか。 【答】 '
    + '短い回答です。'.repeat(15);
  const longer903 = '（確認用見出し903d） 問903 後ろに来た長い質問ですか。 【答】 '
    + '長い回答です。'.repeat(40);
  const flatE = flatten([filler(901), filler(902), first903, longer903, filler(904), filler(905)]
    .join(' '));
  const partsE = splitByQuestion(flatE);
  const byNoE = new Map(partsE.map(part => [part.qNo, part]));
  const restoredE = partsE.restoredFragments || [];
  assert(restoredE.length === 1, `(e) 前に出て負けた切れ端を 1 件返す（実際 ${restoredE.length} 件）`);
  assert(restoredE.length === 1 && restoredE[0].qNo === '問903'
    && restoredE[0].heading === '確認用見出し903c' && restoredE[0].restoredTo === '問902',
  '(e) 負けた側の札・見出し・戻した先の問番号を返す');
  assert(partsE.length === 5 && !!byNoE.get('問903')
    && byNoE.get('問903').title === '問903 確認用見出し903d',
  '(e) 採るのは後ろの長い問903 のまま');
  assert(!!byNoE.get('問902') && byNoE.get('問902').body.includes('先に来た短い質問ですか'),
    '(e) 先に来た切れ端がすぐ前の問902 の本文に入る（今までどおりの区切り）');
  {
    const fragment = { sourceKey: 'keigen', docId: 'jirei', ...restoredE[0] };
    const report = buildReport({ restoredFragments: [fragment] });
    assert(report.includes(reportLine(fragment)), '(e) 報告に前に出て負けた切れ端の行を出す');
    assert(report.includes('- keigen/jirei の 問903（確認用見出し903c）の切れ端を 問902 の本文に戻しました'
      + '（【答】があります'), '(e) 報告の行に戻した先と【答】の注記を書く');
  }
}

console.log('\n=== K3: 既知の取り出しのずれは今の本文を残す ===');
{
  const sourceKey = 'invoice';
  const source = {
    label: '確認用インボイス', tax_category: '消費税', tax_category_code: 'shohi',
    tax_domain: 'invoice_system',
  };
  const keepBody = '（確認用見出し） 【答】 今の本文です。' + '今の本文です。'.repeat(20);
  const driftBody = '（確認用見出し） 【答】 ずれた本文です。' + 'ずれた本文 です。'.repeat(20);
  const makeDrift = (incomingBody = driftBody, existingBody = keepBody) => new Map([[
    'invoice/94-4.json',
    {
      file: 'invoice/94-4.json',
      keep_body_sha256: bodySha256(existingBody),
      drift_body_sha256: bodySha256(incomingBody),
    },
  ]]);
  const writeExisting = (dir, body) => fs.writeFileSync(path.join(dir, '94-4.json'), JSON.stringify({
    id: '94-4', title: '問1 前の題名', body, char_count_body: body.length,
    fetched_at: '2020-01-01T00:00:00.000Z',
  }, null, 2) + '\n', 'utf8');
  const read = (dir) => JSON.parse(fs.readFileSync(path.join(dir, '94-4.json'), 'utf8'));

  // (a) keep と drift に合う → 今の本文・題名・字数のまま、fetched_at だけ新しい。
  {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-qa-k3a-'));
    try {
      const dir = path.join(temp, sourceKey);
      fs.mkdirSync(dir, { recursive: true });
      writeExisting(dir, keepBody);
      const result = saveEntry(sourceKey, source, { id: '94-4' }, {
        qNo: '問1', title: '問1 前の題名', body: driftBody,
      }, 'https://example.test/', {
        outDir: temp, root: temp, warn() {}, knownDrift: makeDrift(),
      });
      const written = read(dir);
      assert(result.knownDrift === true, '(a) 既知のずれとして本文を残したと返す');
      assert(written.body === keepBody && written.title === '問1 前の題名'
        && written.char_count_body === keepBody.length,
      '(a) 今の本文・題名・字数を残す');
      assert(written.fetched_at !== '2020-01-01T00:00:00.000Z', '(a) fetched_at だけ新しくする');
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }

  // (b) 新しい本文が drift と違う → 今までどおりの道で書き、報告に出す。
  {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-qa-k3b-'));
    try {
      const dir = path.join(temp, sourceKey);
      fs.mkdirSync(dir, { recursive: true });
      writeExisting(dir, keepBody);
      const otherBody = `${driftBody}（国税庁が直した）`;
      const result = saveEntry(sourceKey, source, { id: '94-4' }, {
        qNo: '問1', title: '問1 前の題名', body: otherBody,
      }, 'https://example.test/', {
        outDir: temp, root: temp, warn() {}, knownDrift: makeDrift(),
      });
      const written = read(dir);
      assert(!result.knownDrift, '(b) 既知のずれとしては残さない');
      assert(result.knownDriftMismatch === true, '(b) 一覧と違う本文が来たと返す');
      assert(written.body === otherBody, '(b) 今までどおり新しい本文を書く');
      const report = buildReport({ knownDriftMismatch: ['invoice/94-4.json'] });
      assert(report.includes('- 既知のずれの一覧にある invoice/94-4.json に、一覧と違う本文が来ました'
        + '（国税庁の改訂か、取り出しの部品の変化。中身を見てください）'),
      '(b) 報告に「一覧と違う本文が来ました」の行を出す');
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }

  // (c) 今の本文が keep と違う → 今までどおりの道。
  {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-qa-k3c-'));
    try {
      const dir = path.join(temp, sourceKey);
      fs.mkdirSync(dir, { recursive: true });
      const otherExisting = `${keepBody}（前の本文が違う）`;
      writeExisting(dir, otherExisting);
      const result = saveEntry(sourceKey, source, { id: '94-4' }, {
        qNo: '問1', title: '問1 前の題名', body: driftBody,
      }, 'https://example.test/', {
        outDir: temp, root: temp, warn() {}, knownDrift: makeDrift(),
      });
      assert(!result.knownDrift, '(c) 今の本文が keep と違えば既知のずれにしない');
      assert(read(dir).body === driftBody, '(c) 今までどおり新しい本文を書く');
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }

  // (d) 一覧に無い資料は今と同じ。
  {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-qa-k3d-'));
    try {
      const dir = path.join(temp, sourceKey);
      fs.mkdirSync(dir, { recursive: true });
      writeExisting(dir, keepBody);
      const result = saveEntry(sourceKey, source, { id: '94-4' }, {
        qNo: '問1', title: '問1 前の題名', body: driftBody,
      }, 'https://example.test/', { outDir: temp, root: temp, warn() {} });
      assert(!result.knownDrift && !result.knownDriftMismatch, '(d) 一覧に無ければ今と同じ');
      assert(read(dir).body === driftBody, '(d) 今と同じく新しい本文を書く');
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }

  // (e) 一覧のファイルが無い・壊れている。
  {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-qa-k3e-'));
    try {
      const missing = loadKnownDrift(path.join(temp, 'missing.json'), { warn() {} });
      assert(missing.entries.size === 0 && missing.error === null,
        '(e) 一覧のファイルが無ければ空の一覧（今と同じ）');
      const brokenPath = path.join(temp, 'broken.json');
      fs.writeFileSync(brokenPath, '{ "entries": [', 'utf8');
      const warnings = [];
      const broken = loadKnownDrift(brokenPath, { warn: (message) => warnings.push(message) });
      assert(broken.entries.size === 0 && !!broken.error, '(e) 壊れた JSON は空の一覧にする');
      assert(warnings.length === 1 && warnings[0].includes('既知のずれの一覧を読めませんでした'),
        '(e) 壊れた JSON は警告を出す');
      const report = buildReport({ knownDriftError: broken.error });
      assert(report.includes('- 既知のずれの一覧を読めませんでした（'),
        '(e) 報告に「既知のずれの一覧を読めませんでした」の行を出す');
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }

  // (g) 一覧の keep が今の data/nta-qa/ の 3 ファイルの本文の sha256 と同じ。
  {
    const drift = loadKnownDrift(KNOWN_DRIFT_PATH, { warn() {} });
    assert(drift.error === null && drift.entries.size === 3,
      '(g) data/nta-qa-known-drift.json に 3 件ある');
    for (const [file, entry] of drift.entries) {
      const record = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'nta-qa', file), 'utf8'));
      assert(bodySha256(record.body) === entry.keep_body_sha256,
        `(g) ${file} の今の本文の sha256 が keep と同じ`);
      assert(typeof entry.drift_body_sha256 === 'string' && entry.drift_body_sha256.length === 64,
        `(g) ${file} の drift の sha256 が 64 字ある`);
    }
  }
}

console.log('\n=== L3: 題名が変わるときは K3 を当てない ===');
{
  const sourceKey = 'invoice';
  const source = {
    label: '確認用インボイス', tax_category: '消費税', tax_category_code: 'shohi',
    tax_domain: 'invoice_system',
  };
  const keepBody = '（確認用見出し） 【答】 今の本文です。' + '今の本文です。'.repeat(20);
  const driftBody = '（確認用見出し） 【答】 ずれた本文です。' + 'ずれた本文 です。'.repeat(20);
  const knownDrift = new Map([['invoice/94-4.json', {
    file: 'invoice/94-4.json',
    keep_body_sha256: bodySha256(keepBody),
    drift_body_sha256: bodySha256(driftBody),
  }]]);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-qa-l3-'));
  try {
    const dir = path.join(temp, sourceKey);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '94-4.json'), JSON.stringify({
      id: '94-4', title: '問1 前の題名', body: keepBody, char_count_body: keepBody.length,
      fetched_at: '2020-01-01T00:00:00.000Z',
    }, null, 2) + '\n', 'utf8');
    const result = saveEntry(sourceKey, source, { id: '94-4' }, {
      qNo: '問1', title: '問1 新しい題名', body: driftBody,
    }, 'https://example.test/', {
      outDir: temp, root: temp, warn() {}, knownDrift,
    });
    const written = JSON.parse(fs.readFileSync(path.join(dir, '94-4.json'), 'utf8'));
    assert(!result.knownDrift, '題名が変わるときは既知のずれとして残さない');
    assert(result.titleBefore === '問1 前の題名', '題名の変更として前の題名を返す');
    assert(written.title === '問1 新しい題名' && written.body === driftBody,
      '題名が変わるときは今までどおりの道で書き替える');
    const report = buildReport({ titleChanges: [{ file: result.relative, before: result.titleBefore, after: result.record.title }] });
    assert(report.includes('- invoice/94-4.json: 問1 前の題名 → 問1 新しい題名'),
      '報告に題名の変更の行を出す');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

async function testK3Run() {
  console.log('\n=== K3(f): crawlSource の通し（既知のずれの報告） ===');
  const sourceKey = 'invoice';
  const source = {
    label: '確認用インボイス', tax_category: '消費税', tax_category_code: 'shohi',
    tax_domain: 'invoice_system',
    docs: [{ id: 'faq', url: 'https://example.test/faq.pdf', title: '前の題名' }],
  };
  const keepBody = '（確認用見出し） 【答】 今の本文です。' + '今の本文です。'.repeat(20);
  const driftBody = '（確認用見出し） 【答】 ずれた本文です。' + 'ずれた本文 です。'.repeat(20);
  const knownDrift = new Map([['invoice/faq.json', {
    file: 'invoice/faq.json',
    keep_body_sha256: bodySha256(keepBody),
    drift_body_sha256: bodySha256(driftBody),
  }]]);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-qa-k3f-'));
  try {
    const dir = path.join(temp, sourceKey);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'faq.json'), JSON.stringify({
      id: 'faq', title: '前の題名', body: keepBody, char_count_body: keepBody.length,
      fetched_at: '2020-01-01T00:00:00.000Z',
    }, null, 2) + '\n', 'utf8');
    const result = await crawlSource(sourceKey, source, {
      outDir: temp, root: temp, delayMs: 0, knownDrift,
      fetchBuffer: async () => Buffer.from('dummy'),
      extractText: () => driftBody,
    });
    assert(JSON.stringify(result.knownDriftFiles) === JSON.stringify(['invoice/faq.json']),
      '(f) 既知のずれのため本文を残したファイルを返す');
    assert(result.knownDriftMismatch.length === 0, '(f) 一覧と違う本文の報告は無い');
    const report = buildReport({
      knownDriftFiles: result.knownDriftFiles, knownDriftMismatch: result.knownDriftMismatch,
    });
    assert(report.includes('- 既知の取り出しのずれ（data/nta-qa-known-drift.json）のため本文を残した'
      + ' 1 件: invoice/faq.json'), '(f) 報告に「既知の取り出しのずれのため本文を残した」の行を出す');
    const written = JSON.parse(fs.readFileSync(path.join(dir, 'faq.json'), 'utf8'));
    assert(written.body === keepBody && written.title === '前の題名', '(f) 今の本文・題名を残す');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

async function testL1Run() {
  console.log('\n=== L1(f): crawlSource の通し（戻した切れ端の報告） ===');
  const sourceKey = 'keigen';
  const source = {
    label: '確認用軽減税率', tax_category: '消費税', tax_category_code: 'shohi',
    tax_domain: 'consumption_tax', split: true,
    docs: [{ id: 'jirei', url: 'https://example.test/jirei.pdf' }],
  };
  const filler = (no) => `（確認用見出し${no}） 問${no} 本文です。`
    + ` 【答】 ${'回答本文です。'.repeat(30)}`;
  const ref = '（食品表示法に規定する食品）問３ で説明したとおり、酒類は含まれません。';
  const text = [filler(901), filler(902), `（確認用見出し903） 問903 短い質問ですか。 【答】 ${ref}`,
    filler(904), filler(905)].join(' ');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-qa-l1f-'));
  try {
    const result = await crawlSource(sourceKey, source, {
      outDir: temp, root: temp, delayMs: 0,
      fetchBuffer: async () => Buffer.from('dummy'),
      extractText: () => text,
    });
    const fragments = result.restoredFragments || [];
    assert(fragments.length === 1 && fragments[0].sourceKey === sourceKey
      && fragments[0].docId === 'jirei' && fragments[0].qNo === '問903'
      && fragments[0].restoredTo === '問902',
    '(f) 資料名・切れ端の札・戻した先を集めて返す');
    const report = buildReport({ restoredFragments: fragments });
    assert(report.includes('- keigen/jirei の 問903（確認用見出し903）の切れ端を 問902 の本文に戻しました'),
      '(f) 報告に戻した切れ端の行を出す');
    const dir = path.join(temp, sourceKey);
    const written = JSON.parse(fs.readFileSync(path.join(dir, 'jirei-902.json'), 'utf8'));
    assert(written.body.includes('短い質問ですか'), '(f) 問903 の切れ端が問902 の本文に入る');
    assert(!fs.existsSync(path.join(dir, 'jirei-903.json')), '(f) 問903 のファイルは作らない');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

(async () => {
  await testA10();
  await testK3Run();
  await testL1Run();
  await testJ1Run();
  console.log('\n=== R3: 問が見つからない資料は更新しない ===');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-qa-r3-'));
  try {
    const sourceKey = 'keigen';
    const source = {
      label: '確認用軽減税率', tax_category: '消費税', tax_category_code: 'shohi',
      tax_domain: 'consumption_tax', split: true,
      docs: [{ id: 'jirei', url: 'https://example.test/jirei.pdf' }],
    };
    const makeText = (qNos) => qNos.map(qNo => `（確認用見出し${qNo}） 問${qNo} 本文です。`
      + ` 【答】 ${'回答本文です。'.repeat(30)}`).join(' ');
    const dir = path.join(temp, sourceKey);
    fs.mkdirSync(dir, { recursive: true });
    const existing = (qNo) => ({
      id: `jirei-${qNo}`,
      type: 'qa', source_key: sourceKey, source_label: source.label,
      tax_category: source.tax_category, tax_category_code: source.tax_category_code,
      tax_domain: source.tax_domain, q_no: `問${qNo}`, digest: false,
      title: `問${qNo} 既存の題名`, url: source.docs[0].url,
      body: `既存の本文${qNo}`, char_count_body: `既存の本文${qNo}`.length,
      fetched_at: '2026-09-01T00:00:00.000Z',
    });
    const writeExisting = (qNo) => fs.writeFileSync(
      path.join(dir, `jirei-${qNo}.json`), JSON.stringify(existing(qNo), null, 2) + '\n', 'utf8');
    writeExisting(99);
    writeExisting(100);
    const before = {
      99: fs.readFileSync(path.join(dir, 'jirei-99.json'), 'utf8'),
      100: fs.readFileSync(path.join(dir, 'jirei-100.json'), 'utf8'),
    };

    const run = (text) => crawlSource(sourceKey, source, {
      outDir: temp, root: temp, delayMs: 0,
      fetchBuffer: async () => Buffer.from('dummy'),
      extractText: () => text,
    });

    // 問100 が新しい区切りに無い → その資料は書かない・消さない。
    const missingResult = await run(makeText([99, 101, 901, 902, 903]));
    assert(missingResult.skippedDocs.length === 1
      && missingResult.skippedDocs[0].docId === 'jirei',
      '区切りを見失った資料を記録する');
    assert(JSON.stringify(missingResult.skippedDocs[0].missing) === JSON.stringify(['問100']),
      '見つからない問番号を記録する');
    assert(fs.existsSync(path.join(dir, 'jirei-99.json'))
      && fs.existsSync(path.join(dir, 'jirei-100.json')), 'その資料のファイルを消さない');
    assert(fs.readFileSync(path.join(dir, 'jirei-99.json'), 'utf8') === before[99]
      && fs.readFileSync(path.join(dir, 'jirei-100.json'), 'utf8') === before[100],
    'その資料のファイルを書き換えない');
    assert(!fs.existsSync(path.join(dir, 'jirei-101.json')), 'その資料の新しい問も書かない');
    assert(missingResult.preservedFilePaths.includes('keigen/jirei-99.json')
      && missingResult.preservedFilePaths.includes('keigen/jirei-100.json'),
    '索引に残すファイルを返す');
    const keptIndex = preservedIndexEntries([
      { source_key: 'keigen', file_path: 'keigen/jirei-99.json', id: 'jirei-99' },
      { source_key: 'keigen', file_path: 'keigen/jirei-100.json', id: 'jirei-100' },
      { source_key: 'keigen', file_path: 'keigen/jirei-88.json', id: 'jirei-88' },
      { source_key: 'gaiyo', file_path: 'keigen/gaiyo-1.json', id: 'gaiyo-1' },
    ], 'keigen', missingResult.preservedFilePaths);
    assert(keptIndex.length === 2
      && keptIndex.every(entry => entry.file_path.startsWith('keigen/jirei-')),
    'R3 の資料の索引の行だけを前のまま残す');

    // 問が増えるだけなら取り込む。
    const addedResult = await run(makeText([99, 100, 101, 901, 902, 903]));
    assert(addedResult.skippedDocs.length === 0, '問が増えるだけなら見送らない');
    assert(fs.existsSync(path.join(dir, 'jirei-101.json')), '増えた問を書き出す');
    const updated100 = JSON.parse(fs.readFileSync(path.join(dir, 'jirei-100.json'), 'utf8'));
    assert(updated100.body.includes('確認用見出し100'), '既存の問を新しい本文で更新する');

    // 報告に R3 の見送りを出す。
    const report = buildReport({
      reorderedCount: 0, skippedDocs: missingResult.skippedDocs, skippedUpdates: 0,
    });
    assert(report.includes('区切りを見失った問があるため keigen/jirei は更新していません: 問100'),
      '報告に R3 の資料 id（資料の種類つき）と問番号を出す');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }

  console.log('\n=== G2/G5: 題名の変更と、本文を残したファイルを報告する ===');
  {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-qa-g2-'));
    try {
      const sourceKey = 'keigen';
      const source = {
        label: '確認用軽減税率', tax_category: '消費税', tax_category_code: 'shohi',
        tax_domain: 'consumption_tax', split: true,
        docs: [{ id: 'jirei', url: 'https://example.test/jirei.pdf' }],
      };
      const text = [
        `（新しい題名） 問1 本文です。 【答】 ${'回答本文です。'.repeat(30)}`,
        `（並び替えの問） 問2 本文です。 【答】 ${'回答本文です。'.repeat(30)}`,
        ...[3, 4, 5].map(no => `（確認用見出し${no}） 問${no} 本文です。 【答】 ${'回答本文です。'.repeat(30)}`),
      ].join(' ');
      const parts = splitByQuestion(text);
      const body2 = parts.find(part => part.qNo === '問2').body;
      const dir = path.join(temp, sourceKey);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'jirei-1.json'), JSON.stringify({
        id: 'jirei-1', title: '問1 古い題名', body: '前の本文', char_count_body: 4,
      }, null, 2) + '\n', 'utf8');
      fs.writeFileSync(path.join(dir, 'jirei-2.json'), JSON.stringify({
        id: 'jirei-2', title: '問2 並び替えの問', body: body2.replace('本文です。', '本文です。 '),
        char_count_body: body2.length,
      }, null, 2) + '\n', 'utf8');

      const result = await crawlSource(sourceKey, source, {
        outDir: temp, root: temp, delayMs: 0,
        fetchBuffer: async () => Buffer.from('dummy'),
        extractText: () => text,
      });
      assert(result.titleChanges.length === 1
        && result.titleChanges[0].file === 'keigen/jirei-1.json'
        && result.titleChanges[0].before === '問1 古い題名'
        && result.titleChanges[0].after === '問1 新しい題名',
      '題名が変わった問を前後の題名つきで返す');
      assert(result.reorderedFiles.length === 1
        && result.reorderedFiles[0] === 'keigen/jirei-2.json',
      '本文を残したファイルを返す');
      const report = buildReport({
        reorderedCount: result.reorderedCount,
        reorderedFiles: result.reorderedFiles,
        titleChanges: result.titleChanges,
      });
      assert(report.includes('<details><summary>本文を残したファイル（1 件）</summary>')
        && report.includes('\nkeigen/jirei-2.json\n'),
      '報告に本文を残したファイルを出す');
      assert(report.includes('- keigen/jirei-1.json: 問1 古い題名 → 問1 新しい題名'),
        '報告に題名の変更を出す');
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }

  console.log('\n=== F2: 取得に失敗した資料はファイルも索引の行も残す ===');
  {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-qa-f2-'));
    try {
      const sourceKey = 'keigen';
      const source = {
        label: '確認用軽減税率', tax_category: '消費税', tax_category_code: 'shohi',
        tax_domain: 'consumption_tax', split: true,
        docs: [
          { id: 'jirei', url: 'https://example.test/jirei.pdf' },
          { id: 'gaiyo', url: 'https://example.test/gaiyo.pdf' },
        ],
      };
      const makeText = (qNos) => qNos.map(qNo => `（確認用見出し${qNo}） 問${qNo} 本文です。`
        + ` 【答】 ${'回答本文です。'.repeat(30)}`).join(' ');
      const dir = path.join(temp, sourceKey);
      fs.mkdirSync(dir, { recursive: true });
      const writeExisting = (file, body) => fs.writeFileSync(path.join(dir, file),
        JSON.stringify({ id: file.replace(/\.json$/, ''), body, char_count_body: body.length },
          null, 2) + '\n', 'utf8');
      writeExisting('jirei-1.json', '既存の本文1');
      writeExisting('jirei-2.json', '既存の本文2');
      writeExisting('gaiyo-1.json', '既存の本文1');
      const jireiBefore = {
        1: fs.readFileSync(path.join(dir, 'jirei-1.json'), 'utf8'),
        2: fs.readFileSync(path.join(dir, 'jirei-2.json'), 'utf8'),
      };

      const result = await crawlSource(sourceKey, source, {
        outDir: temp, root: temp, delayMs: 0,
        fetchBuffer: async (url) => {
          if (url.includes('jirei')) throw new Error('HTTP 503: 一時的な障害\n詳細は応答本文を参照');
          return Buffer.from('dummy');
        },
        extractText: () => makeText([1, 2, 3, 4, 5]),
      });

      assert(result.failed === 1, '取得に失敗した資料を数える');
      assert(result.failedDocs.length === 1
        && result.failedDocs[0].sourceKey === 'keigen'
        && result.failedDocs[0].docId === 'jirei', '失敗した資料を記録する');
      assert(result.failedDocs[0].reason === 'HTTP 503: 一時的な障害',
        '理由は例外メッセージの1行目だけ');
      assert(fs.readFileSync(path.join(dir, 'jirei-1.json'), 'utf8') === jireiBefore[1]
        && fs.readFileSync(path.join(dir, 'jirei-2.json'), 'utf8') === jireiBefore[2],
      '失敗した資料のファイルを消さない・書き換えない');
      assert(result.preservedFilePaths.includes('keigen/jirei-1.json')
        && result.preservedFilePaths.includes('keigen/jirei-2.json'),
      '失敗した資料の索引に残すファイルを返す');
      assert(fs.existsSync(path.join(dir, 'gaiyo-5.json')),
        '他の資料は今までどおり更新する');

      const keptIndex = preservedIndexEntries([
        { source_key: 'keigen', file_path: 'keigen/jirei-1.json', id: 'jirei-1' },
        { source_key: 'keigen', file_path: 'keigen/jirei-2.json', id: 'jirei-2' },
        { source_key: 'keigen', file_path: 'keigen/gaiyo-1.json', id: 'gaiyo-1' },
      ], 'keigen', result.preservedFilePaths);
      assert(keptIndex.length === 2
        && keptIndex.every(entry => entry.file_path.startsWith('keigen/jirei-')),
      '失敗した資料の索引の行だけを前のまま残す');

      const report = buildReport({
        reorderedCount: 0, skippedDocs: [], skippedUpdates: 0, failedDocs: result.failedDocs,
      });
      assert(report.includes('- 取得できなかったため keigen/jirei は更新していません'
        + '（HTTP 503: 一時的な障害）'), '報告に取得できなかった資料と理由を出す');

      // 取り出し（pdftotext など）の失敗も同じ扱いにする。
      const extractResult = await crawlSource(sourceKey, source, {
        outDir: temp, root: temp, delayMs: 0,
        fetchBuffer: async () => Buffer.from('dummy'),
        extractText: () => { throw new Error('pdftotext が失敗しました'); },
      });
      assert(extractResult.failedDocs.length === 2
        && extractResult.failedDocs.every(doc => doc.reason === 'pdftotext が失敗しました'),
      '取り出しの失敗も資料ごとに記録する');
      assert(fs.existsSync(path.join(dir, 'jirei-1.json'))
        && fs.existsSync(path.join(dir, 'gaiyo-5.json')),
      '取り出しに失敗してもファイルを消さない');

      // 区切らない資料も、取得に失敗したら索引の行を前のまま残す。
      const plainKey = 'denshi_torihiki';
      const plainSource = {
        label: '確認用HTML', tax_category: '帳簿・経費', tax_category_code: 'chobo',
        tax_domain: 'bookkeeping_expenses', format: 'html',
        docs: [{ id: '07_1', url: 'https://example.test/07_1.htm' }],
      };
      fs.mkdirSync(path.join(temp, plainKey), { recursive: true });
      fs.writeFileSync(path.join(temp, plainKey, '07_1.json'),
        JSON.stringify({ id: '07_1', body: '既存の本文' }, null, 2) + '\n', 'utf8');
      const plainBefore = fs.readFileSync(path.join(temp, plainKey, '07_1.json'), 'utf8');
      const plainResult = await crawlSource(plainKey, plainSource, {
        outDir: temp, root: temp, delayMs: 0,
        fetchBuffer: async () => { throw new Error('x'.repeat(300)); },
        extractText: () => '',
      });
      assert(plainResult.failedDocs.length === 1
        && plainResult.failedDocs[0].reason.length === 200,
      '長い理由は200字までにする');
      assert(plainResult.preservedFilePaths.includes('denshi_torihiki/07_1.json'),
        '区切らない資料も索引の行を前のまま残す');
      assert(fs.readFileSync(path.join(temp, plainKey, '07_1.json'), 'utf8') === plainBefore,
        '区切らない資料のファイルを書き換えない');
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }

  console.log('\n=== N1: 一時的なエラー（503）は待って取り直す ===');
  const httpError = (status, url, body) => {
    const error = new Error(`HTTP ${status}: ${url}`);
    error.statusCode = status;
    error.body = body === undefined ? Buffer.from('<html>busy</html>', 'utf8') : body;
    return error;
  };
  {
    const url = 'https://example.test/qa.pdf';
    const sleeps = [];
    let calls = 0;
    const buf = await fetchWithRetry(url, {
      fetchOnce: async () => {
        calls++;
        if (calls === 1) throw httpError(503, url);
        return Buffer.from('pdf の本文');
      },
      sleep: async (ms) => { sleeps.push(ms); },
      logger: silentWarnings,
    });
    assert(buf.toString() === 'pdf の本文', '(R1) 再試行のあとの本文を返す');
    assert(calls === 2, '(R1) 1 回目が 503 なら 2 回目で取得する');
    assert(sleeps.length === 1 && sleeps[0] === NTA_FETCH_RETRY_DELAY_MS,
      '(R1) 再試行の前に既定の間隔だけ待つ');
    assert(NTA_FETCH_RETRY_DELAY_MS === 45000 && NTA_FETCH_RETRIES === 2,
      '(R1) 既定は 45 秒待ち・2 回の追加試行');
  }

  console.log('\n=== N2: 503 が続くときは既定の回数だけ試して失敗する ===');
  {
    const url = 'https://example.test/qa.pdf';
    let calls = 0;
    const sleeps = [];
    let error = null;
    try {
      await fetchWithRetry(url, {
        fetchOnce: async () => { calls++; throw httpError(503, url); },
        sleep: async (ms) => { sleeps.push(ms); },
        logger: silentWarnings,
      });
    } catch (caught) { error = caught; }
    assert(error !== null && error.message === `HTTP 503: ${url}`,
      '(R2) 最後のエラー（HTTP 503）で失敗する');
    assert(calls === NTA_FETCH_RETRIES + 1, '(R2) 合計 retries+1 回だけ試す');
    assert(sleeps.length === NTA_FETCH_RETRIES, '(R2) 試行の間にだけ待つ');
  }

  console.log('\n=== N3: 4xx は再試行しない・タイムアウトは再試行する ===');
  {
    const url = 'https://example.test/qa.pdf';
    let calls = 0;
    const sleeps = [];
    let error = null;
    try {
      await fetchWithRetry(url, {
        fetchOnce: async () => { calls++; throw httpError(404, url); },
        sleep: async (ms) => { sleeps.push(ms); },
        logger: silentWarnings,
      });
    } catch (caught) { error = caught; }
    assert(error !== null && error.message === `HTTP 404: ${url}`,
      '(R3) 404 はそのまま失敗する');
    assert(calls === 1 && sleeps.length === 0, '(R3) 404 は 1 回で止め、待たない');

    // statusCode を持たない通信エラー（ECONNRESET など）は再試行しない。
    let resetCalls = 0;
    const resetSleeps = [];
    let resetError = null;
    try {
      await fetchWithRetry(url, {
        fetchOnce: async () => {
          resetCalls++;
          const reset = new Error(`socket hang up: ${url}`);
          reset.code = 'ECONNRESET';
          throw reset;
        },
        sleep: async (ms) => { resetSleeps.push(ms); },
        logger: silentWarnings,
      });
    } catch (caught) { resetError = caught; }
    assert(resetError !== null && resetError.code === 'ECONNRESET',
      '(R3) statusCode の無い ECONNRESET はそのまま失敗する');
    assert(resetCalls === 1 && resetSleeps.length === 0,
      '(R3) statusCode の無い ECONNRESET は 1 回で止め、待たない');

    // リダイレクトが多すぎるのも再試行しない。
    let redirectCalls = 0;
    let redirectError = null;
    try {
      await fetchWithRetry(url, {
        fetchOnce: async () => { redirectCalls++; throw new Error('リダイレクトが多すぎます'); },
        sleep: async () => {},
        logger: silentWarnings,
      });
    } catch (caught) { redirectError = caught; }
    assert(redirectError !== null && redirectError.message === 'リダイレクトが多すぎます',
      '(R3) リダイレクトが多すぎるエラーはそのまま失敗する');
    assert(redirectCalls === 1, '(R3) リダイレクトが多すぎるエラーは 1 回で止める');

    // 5xx の境界（499 と 600 は再試行しない、500 と 599 は再試行する）。
    for (const status of [499, 600]) {
      let boundaryCalls = 0;
      const boundarySleeps = [];
      let boundaryError = null;
      try {
        await fetchWithRetry(url, {
          fetchOnce: async () => { boundaryCalls++; throw httpError(status, url); },
          sleep: async (ms) => { boundarySleeps.push(ms); },
          logger: silentWarnings,
        });
      } catch (caught) { boundaryError = caught; }
      assert(boundaryError !== null && boundaryError.statusCode === status,
        `(R3) HTTP ${status} はそのまま失敗する`);
      assert(boundaryCalls === 1 && boundarySleeps.length === 0,
        `(R3) HTTP ${status} は 1 回で止め、待たない`);
    }
    for (const status of [500, 599]) {
      let boundaryCalls = 0;
      const boundarySleeps = [];
      const buf = await fetchWithRetry(url, {
        fetchOnce: async () => {
          boundaryCalls++;
          if (boundaryCalls === 1) throw httpError(status, url);
          return Buffer.from('pdf の本文');
        },
        sleep: async (ms) => { boundarySleeps.push(ms); },
        logger: silentWarnings,
      });
      assert(buf.toString() === 'pdf の本文' && boundaryCalls === 2
        && boundarySleeps.length === 1, `(R3) HTTP ${status} は 1 回待って取り直す`);
    }

    const timeoutCalls = [];
    const buf = await fetchWithRetry(url, {
      fetchOnce: async () => {
        timeoutCalls.push(1);
        if (timeoutCalls.length === 1) {
          const timeout = new Error(`タイムアウト: ${url}`);
          timeout.code = 'ETIMEDOUT_NTA';
          throw timeout;
        }
        return Buffer.from('pdf の本文');
      },
      sleep: async () => {},
      logger: silentWarnings,
    });
    assert(buf.toString() === 'pdf の本文' && timeoutCalls.length === 2,
      '(R3) タイムアウトのあと 1 回取り直せば成功する');
  }

  console.log('\n=== N4: 停止中ページ（国税庁からのお知らせ）は再試行しない ===');
  {
    const url = 'https://example.test/qa.pdf';
    const suspendedPage = Buffer.from(
      '<html><head><title>国税庁からのお知らせ</title></head>'
      + '<body>ただいまメンテナンス中です</body></html>', 'utf8');
    assert(isNtaSuspendedPage(suspendedPage), '(R4) 停止中ページを見分ける');
    assert(!isNtaSuspendedPage(Buffer.from('%PDF-1.7 ...', 'utf8')),
      '(R4) PDF を停止中ページとみなさない');
    assert(!isNtaSuspendedPage(undefined) && !isNtaSuspendedPage(Buffer.alloc(0)),
      '(R4) undefined・空でも落ちない');

    // 503 で停止中ページが返る場合
    let errorCalls = 0;
    const errorSleeps = [];
    let errorStatus = null;
    try {
      await fetchWithRetry(url, {
        fetchOnce: async () => {
          errorCalls++;
          throw httpError(503, url, suspendedPage);
        },
        sleep: async (ms) => { errorSleeps.push(ms); },
        logger: silentWarnings,
      });
    } catch (caught) { errorStatus = caught; }
    assert(errorStatus !== null && errorStatus.code === 'NTA_SITE_SUSPENDED'
      && errorStatus.message.includes('国税庁サイトが停止中'),
    '(R4) 503 の停止中ページは NTA_SITE_SUSPENDED で失敗する');
    assert(errorCalls === 1 && errorSleeps.length === 0,
      '(R4) 503 の停止中ページは再試行しない');

    // 200 で停止中ページが返る場合も同じ
    let okCalls = 0;
    const okSleeps = [];
    let okStatus = null;
    try {
      await fetchWithRetry(url, {
        fetchOnce: async () => { okCalls++; return suspendedPage; },
        sleep: async (ms) => { okSleeps.push(ms); },
        logger: silentWarnings,
      });
    } catch (caught) { okStatus = caught; }
    assert(okStatus !== null && okStatus.code === 'NTA_SITE_SUSPENDED'
      && okStatus.message.includes('国税庁サイトが停止中'),
    '(R4) 200 の停止中ページも NTA_SITE_SUSPENDED で失敗する');
    assert(okCalls === 1 && okSleeps.length === 0,
      '(R4) 200 の停止中ページも再試行しない');
  }

  console.log('\n=== M1: 再試行は実行全体の上限（NTA_FETCH_RETRY_BUDGET）を分け合う ===');
  {
    assert(NTA_FETCH_RETRY_BUDGET === 4, '(M1) 実行全体の再試行の上限は 4 回');
    const budget = { remaining: 2 };
    const urls = [1, 2, 3].map(n => `https://example.test/qa-${n}.pdf`);
    const sleeps = [];
    const callsByUrl = new Map();
    const errors = [];
    for (const url of urls) {
      try {
        await fetchWithRetry(url, {
          budget,
          retries: 2,
          fetchOnce: async () => {
            callsByUrl.set(url, (callsByUrl.get(url) || 0) + 1);
            throw httpError(503, url);
          },
          sleep: async (ms) => { sleeps.push(ms); },
          logger: silentWarnings,
        });
      } catch (caught) { errors.push(caught); }
    }
    assert(sleeps.length === 2, '(M1) 合計の待ちは 2 回だけ（予算 2 を使い切る）');
    assert(errors.length === 3 && errors.every(error => error.message
      === `HTTP 503: ${urls[errors.indexOf(error)]}`), '(M1) 3 本とも HTTP 503 で失敗する');
    assert(budget.remaining === 0, '(M1) 予算は 0 になる');
    assert(callsByUrl.get(urls[2]) === 1,
      '(M1) 予算が尽きた 3 本目は 1 回だけ取得する');
  }

  console.log('\n=== M3: 200 でも接続が途中で切れたら成功にしない ===');
  {
    const { EventEmitter } = require('events');
    const url = 'https://example.test/qa.pdf';
    const fakeGet = (res, opts = {}) => (requestUrl, requestOptions, callback) => {
      const req = new EventEmitter();
      req.destroy = () => {};
      setImmediate(() => {
        callback(res);
        if (opts.emitData !== undefined) res.emit('data', opts.emitData);
        if (opts.emitEnd) res.emit('end');
        res.emit('close');
      });
      return req;
    };

    // 途中で切れる（complete=false のまま close）。
    const incomplete = new EventEmitter();
    incomplete.statusCode = 200;
    incomplete.headers = {};
    incomplete.complete = false;
    incomplete.resume = () => {};
    let cutError = null;
    try {
      await fetchOnce(url, 0, { get: fakeGet(incomplete, { emitData: Buffer.from('前半') }) });
    } catch (caught) { cutError = caught; }
    assert(cutError !== null && cutError.code === 'ECONNRESET_NTA',
      '(M3) 途中で切れた 200 は ECONNRESET_NTA で失敗する');
    assert(cutError !== null && cutError.message === `接続が途中で切れました: ${url}`,
      '(M3) 途中で切れた 200 のメッセージ');

    // 最後まで読めた（complete=true、end のあと close）。
    const complete = new EventEmitter();
    complete.statusCode = 200;
    complete.headers = {};
    complete.complete = true;
    complete.resume = () => {};
    const buf = await fetchOnce(url, 0,
      { get: fakeGet(complete, { emitData: Buffer.from('pdf の本文'), emitEnd: true }) });
    assert(buf.toString() === 'pdf の本文', '(M3) 最後まで読めた 200 は本文を返す');

    // 途中で切れた 200 は再試行する（1 回待って成功）。
    let calls = 0;
    const sleeps = [];
    const retried = await fetchWithRetry(url, {
      fetchOnce: async () => {
        calls++;
        if (calls === 1) {
          const cut = new Error(`接続が途中で切れました: ${url}`);
          cut.code = 'ECONNRESET_NTA';
          throw cut;
        }
        return Buffer.from('pdf の本文');
      },
      sleep: async (ms) => { sleeps.push(ms); },
      logger: silentWarnings,
    });
    assert(retried.toString() === 'pdf の本文' && calls === 2 && sleeps.length === 1,
      '(M3) 途中で切れた 200 は 1 回待って取り直せば成功する');
  }

  console.log('\n=== N5: 目次が取得できないときは何も書き換えずに止まる ===');
  {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-qa-n5-'));
    try {
      const sourceKey = 'invoice';
      const indexUrl = 'https://example.test/mokuji.htm';
      const source = {
        label: '確認用インボイス目次', tax_category: '消費税', tax_category_code: 'shohi',
        tax_domain: 'invoice_system', indexUrl,
        linkPattern: /pdf\/qa\/[\w-]+\.pdf$/,
      };
      const dir = path.join(temp, sourceKey);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'faq.json'),
        JSON.stringify({ id: 'faq', body: '既存の本文' }, null, 2) + '\n', 'utf8');
      fs.writeFileSync(path.join(temp, 'index.json'),
        JSON.stringify({ version: 1, entries: [{ file_path: 'invoice/faq.json' }] }, null, 2) + '\n',
        'utf8');
      const listFiles = (rootDir) => {
        const out = [];
        const walk = (current) => {
          for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
            const full = path.join(current, entry.name);
            if (entry.isDirectory()) walk(full);
            else out.push(path.relative(rootDir, full).replace(/\\/g, '/'));
          }
        };
        walk(rootDir);
        return out.sort();
      };
      const before = listFiles(temp)
        .map(name => [name, fs.readFileSync(path.join(temp, name))]);
      const suspended = new Error('国税庁サイトが停止中です'
        + '（「国税庁からのお知らせ」が表示されています）。'
        + `時間をおいて再実行してください: ${indexUrl}`);
      suspended.code = 'NTA_SITE_SUSPENDED';

      let error = null;
      try {
        await crawlSource(sourceKey, source, {
          outDir: temp, root: temp, delayMs: 0,
          fetchBuffer: async () => { throw suspended; },
        });
      } catch (caught) { error = caught; }
      assert(error !== null && error.code === 'NTA_SITE_SUSPENDED',
        '(R5) 目次の取得失敗はそのまま呼び出し元に返す');
      const after = listFiles(temp);
      assert(after.length === before.length && after.every((name, i) => name === before[i][0]),
        '(R5) ファイルを増やさない・消さない');
      assert(before.every(([name, bytes]) =>
        fs.readFileSync(path.join(temp, name)).equals(bytes)),
      '(R5) 既存のファイル（index.json を含む）を 1 バイトも変えない');
      const indexBefore = before.find(([name]) => name === 'index.json');
      assert(!!indexBefore
        && fs.readFileSync(path.join(temp, 'index.json')).equals(indexBefore[1]),
      '(R5) index.json を 1 バイトも変えない（個別の確認）');
      assert(after.includes('index.json') && after.includes('invoice/faq.json'),
        '(R5) 目次の写しと既存の問がそのまま残る');
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }

  console.log('\n=== E1: 目次が空・急減したときは索引の行を残す ===');
  {
    assert(MOKUJI_MAX_LOSS_DIVISOR === 10, '(E1) 目次が減ってよいのは前の 1 割まで');
    const boundaries = [
      [0, 0, 'empty-mokuji'], [1, 0, 'empty-mokuji'], [171, 0, 'empty-mokuji'],
      [0, 1, null], [0, 5, null],
      [2, 1, 'sharp-drop'], [2, 2, null], [2, 3, null],
      [4, 3, 'sharp-drop'], [9, 8, 'sharp-drop'], [10, 9, null], [10, 8, 'sharp-drop'],
      [20, 18, null], [20, 17, 'sharp-drop'], [171, 154, null], [171, 153, 'sharp-drop'],
      [171, 171, null], [171, 200, null],
      [10, undefined, 'empty-mokuji'], [10, NaN, 'empty-mokuji'], [10, -1, 'empty-mokuji'],
      [undefined, 3, null],
    ];
    for (const [before, after, expected] of boundaries) {
      assert(checkMokujiLinkCount(before, after) === expected,
        `(E1) 前 ${before} 件 → 今 ${after} 件 は `
        + `${expected === null ? '受け入れる' : expected}`);
    }

    const faqUrl = 'https://example.test/qa/faq.pdf';
    const indexUrl = 'https://example.test/qa/mokuji.htm';
    const linkUrl = (id) => `https://example.test/qa/pdf/qa/${id}.pdf`;
    const fixedSource = () => ({
      label: '確認用インボイス', tax_category: '消費税', tax_category_code: 'shohi',
      tax_domain: 'invoice_system', indexUrl,
      linkPattern: /pdf\/qa\/[\w-]+\.pdf$/,
      docs: [{ id: 'faq', title: '確認用FAQ', url: faqUrl }],
    });
    const mokujiHtml = (ids) => '<html><head><meta charset="utf-8"></head><body>'
      + ids.map(id => `<a href="pdf/qa/${id}.pdf">${id}</a>`).join('')
      + '<a href="other/x.pdf">x</a></body></html>';
    const previousRow = (id) => ({
      source_key: 'invoice', id, file_path: `invoice/${id}.json`,
      url: id === 'faq' ? faqUrl : linkUrl(id), title: `前の題名${id}`,
    });
    const keigenRow = {
      source_key: 'keigen', id: 'jirei-1', file_path: 'keigen/jirei-1.json',
      url: 'https://example.test/jirei.pdf',
    };
    const qaText = '問1 確認用の問です。 【答】 ' + '確認用の回答です。'.repeat(10);
    const writeInvoiceFiles = (startDir, ids) => {
      fs.mkdirSync(startDir, { recursive: true });
      const bytes = {};
      for (const id of ids) {
        const full = path.join(startDir, `${id}.json`);
        fs.writeFileSync(full,
          JSON.stringify({ id, body: `既存の本文${id}` }, null, 2) + '\n', 'utf8');
        bytes[id] = fs.readFileSync(full);
      }
      return bytes;
    };
    const runCrawl = async (sourceKey, source, html, options = {}) => {
      const fetched = [];
      const result = await crawlSource(sourceKey, source, {
        outDir: options.outDir, root: options.outDir, delayMs: 0,
        logger: { log() {}, warn() {} },
        previousEntries: options.previousEntries,
        limit: options.limit,
        fetchBuffer: async (url) => {
          fetched.push(url);
          if (options.failUrls && options.failUrls.includes(url)) {
            throw new Error('HTTP 503: 確認用');
          }
          return Buffer.from(url === source.indexUrl ? html : 'dummy');
        },
        extractText: () => qaText,
      });
      return { result, fetched };
    };

    // 目次から来た行だけを数える（決まった docs・他の資料は除く）。
    {
      const rows = [
        previousRow('01'), previousRow('02'), previousRow('faq'),
        { source_key: 'invoice', id: '01-dup', file_path: 'invoice/01-dup.json', url: linkUrl('01'), title: '重複' },
        keigenRow,
      ];
      const invoiceRows = previousMokujiEntries(rows, 'invoice', fixedSource());
      assert(invoiceRows.length === 3
        && invoiceRows.every(row => row.source_key === 'invoice')
        && !invoiceRows.some(row => row.file_path === 'invoice/faq.json'),
      '(E1) 目次から来た行だけを残す（決まった docs と他の資料は除く）');
      assert(countMokujiDocs(invoiceRows) === 2,
        '(E1) 同じ url の行は 1 件と数える');
    }

    // 200 で 0 件の目次。前の行はそのまま残す。
    {
      const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-qa-e1-'));
      try {
        const dir = path.join(temp, 'invoice');
        const bytes = writeInvoiceFiles(dir, ['01', '02', 'faq']);
        const previous = [previousRow('01'), previousRow('02'), previousRow('faq'), keigenRow];
        const { result, fetched } = await runCrawl('invoice', fixedSource(), mokujiHtml([]),
          { outDir: temp, previousEntries: previous });
        assert(JSON.stringify(result.failedDocs) === JSON.stringify([{
          sourceKey: 'invoice', docId: 'mokuji', kind: 'empty-mokuji',
          previousCount: 2, newCount: 0,
          reason: 'empty-mokuji: 目次のリンク 0 件、前回の索引 2 件',
        }]), '(E1) 空の目次を empty-mokuji として記録する（filePaths は含めない）');
        assert(result.failed === 1, '(E1) 空の目次を失敗として数える');
        assert(JSON.stringify(fetched) === JSON.stringify([indexUrl, faqUrl]),
          '(E1) 目次のリンクは取りに行かず、決まった資料だけ取りに行く');
        assert(fs.readFileSync(path.join(dir, '01.json')).equals(bytes['01'])
          && fs.readFileSync(path.join(dir, '02.json')).equals(bytes['02']),
        '(E1) 前の資料のファイルを 1 バイトも変えない');
        assert(result.preservedFilePaths.includes('invoice/01.json')
          && result.preservedFilePaths.includes('invoice/02.json')
          && !result.preservedFilePaths.includes('invoice/faq.json'),
        '(E1) 索引に残すファイルを返す（決まった資料は含めない）');
        assert(result.saved.length === 1 && result.saved[0].relative === 'invoice/faq.json',
          '(E1) 決まった資料は今までどおり保存する');
        const merged = mergeIndexEntries(previous, [{
          sourceKey: 'invoice', installed: result.saved,
          preservedFilePaths: result.preservedFilePaths,
        }], silentWarnings);
        assert(merged.length === 4, '(E1) 索引の行は前と同じ 4 件');
        assert(merged.find(row => row.file_path === 'invoice/01.json') === previous[0]
          && merged.find(row => row.file_path === 'invoice/02.json') === previous[1],
        '(E1) 前の索引の行をそのまま残す（同じオブジェクト）');
        const faqRow = merged.find(row => row.file_path === 'invoice/faq.json');
        assert(!!faqRow && faqRow.title === '確認用FAQ',
          '(E1) 決まった資料の行は新しい題名にする');
        assert(merged.find(row => row.file_path === 'keigen/jirei-1.json') === keigenRow,
          '(E1) 他の資料の行は消さない');
        assert(buildReport({ failedDocs: result.failedDocs }).includes(
          '- 取得できなかったため invoice/mokuji は更新していません'
          + '（empty-mokuji: 目次のリンク 0 件、前回の索引 2 件）'),
        '(E1) 報告に目次の失敗と理由を出す');
      } finally {
        fs.rmSync(temp, { recursive: true, force: true });
      }
    }

    // 急減した目次。見つかったリンクも取りに行かない。
    {
      const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-qa-e1-'));
      try {
        const dir = path.join(temp, 'invoice');
        const ids = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10'];
        const bytes = writeInvoiceFiles(dir, ids);
        const previous = [...ids.map(previousRow), keigenRow];
        const source = fixedSource();
        delete source.docs;
        const { result, fetched } = await runCrawl('invoice', source,
          mokujiHtml(ids.slice(0, 8)), { outDir: temp, previousEntries: previous });
        assert(JSON.stringify(result.failedDocs) === JSON.stringify([{
          sourceKey: 'invoice', docId: 'mokuji', kind: 'sharp-drop',
          previousCount: 10, newCount: 8,
          reason: 'sharp-drop: 目次のリンク 8 件、前回の索引 10 件',
        }]), '(E1) 1 割を超えて減った目次を sharp-drop として記録する');
        assert(JSON.stringify(fetched) === JSON.stringify([indexUrl]),
          '(E1) 急減した目次のリンクは 1 件も取りに行かない');
        assert(ids.every(id => fs.readFileSync(path.join(dir, `${id}.json`)).equals(bytes[id])),
          '(E1) 前の資料のファイルを 1 バイトも変えない（10 件）');
        assert(result.preservedFilePaths.length === ids.length
          && new Set(result.preservedFilePaths).size === ids.length,
        '(E1) 索引に残すファイルを 10 件、重複なく返す');
        assert(result.saved.length === 0, '(E1) 目次からは何も保存しない');
        const merged = mergeIndexEntries(previous, [{
          sourceKey: 'invoice', installed: result.saved,
          preservedFilePaths: result.preservedFilePaths,
        }], silentWarnings);
        assert(merged.length === 11, '(E1) 索引の行は前と同じ 11 件');
        assert(ids.every((id, i) => merged.find(
          row => row.file_path === `invoice/${id}.json`) === previous[i]),
        '(E1) 前の 10 件の行をそのまま残す（同じオブジェクト）');
        assert(merged.find(row => row.file_path === 'keigen/jirei-1.json') === keigenRow,
          '(E1) 他の資料の行は消さない');
      } finally {
        fs.rmSync(temp, { recursive: true, force: true });
      }
    }

    // 1 割以内の減少は受け入れる（決まった docs は数に入れない）。
    {
      const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-qa-e1-'));
      try {
        const dir = path.join(temp, 'invoice');
        const ids = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10'];
        writeInvoiceFiles(dir, [...ids, 'faq']);
        const previous = [...ids.map(previousRow), previousRow('faq'), keigenRow];
        const { result, fetched } = await runCrawl('invoice', fixedSource(),
          mokujiHtml(ids.slice(0, 9)), { outDir: temp, previousEntries: previous });
        assert(result.failedDocs.length === 0,
          '(E1) 1 件減っただけの目次は受け入れる（決まった docs は数に入れない）');
        assert(JSON.stringify(fetched) === JSON.stringify([
          indexUrl, ...ids.slice(0, 9).map(linkUrl), faqUrl,
        ]), '(E1) 目次のリンクと決まった資料を取りに行く');
        assert(result.saved.length === 10,
          '(E1) 目次の 9 件と決まった 1 件を保存する');
        assert(result.preservedFilePaths.length === 0, '(E1) 保留する行は無い');
        const merged = mergeIndexEntries(previous, [{
          sourceKey: 'invoice', installed: result.saved,
          preservedFilePaths: result.preservedFilePaths,
        }], silentWarnings);
        assert(!merged.some(row => row.file_path === 'invoice/10.json'),
          '(E1) 目次から消えた資料の行は今までどおり落とす');
        assert(ids.slice(0, 9).every(id => merged.some(
          row => row.file_path === `invoice/${id}.json`))
          && merged.some(row => row.file_path === 'invoice/faq.json'),
        '(E1) 残った 9 件と決まった資料の行がある');

        // --limit は目次の件数を数えた後に効く。
        const limited = await runCrawl('invoice', fixedSource(), mokujiHtml(ids),
          { outDir: temp, previousEntries: previous, limit: 2 });
        assert(limited.result.failedDocs.length === 0,
          '(E1) --limit があっても目次の件数は全体で数える');
        const linkFetches = limited.fetched.filter(url => url.includes('/pdf/qa/'));
        assert(JSON.stringify(linkFetches) === JSON.stringify([linkUrl('01'), linkUrl('02')]),
          '(E1) --limit 2 なら目次の最初の 2 件だけ取りに行く');
      } finally {
        fs.rmSync(temp, { recursive: true, force: true });
      }
    }

    // 前の行が無い初回でも、0 件の目次は失敗として扱う。
    {
      const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-qa-e1-'));
      try {
        const expected = [{
          sourceKey: 'invoice', docId: 'mokuji', kind: 'empty-mokuji',
          previousCount: 0, newCount: 0,
          reason: 'empty-mokuji: 目次のリンク 0 件、前回の索引 0 件',
        }];
        const first = await runCrawl('invoice', fixedSource(), mokujiHtml([]),
          { outDir: temp, previousEntries: [] });
        assert(JSON.stringify(first.result.failedDocs) === JSON.stringify(expected),
          '(E1) 前の行が無くても空の目次は empty-mokuji にする');
        assert(first.result.preservedFilePaths.length === 0,
          '(E1) 前の行が無ければ保留する行は無い');
        assert(first.result.saved.some(item => item.relative === 'invoice/faq.json'),
          '(E1) 初回でも決まった資料は保存する');

        const omitted = await runCrawl('invoice', fixedSource(), mokujiHtml([]),
          { outDir: temp });
        assert(JSON.stringify(omitted.result.failedDocs) === JSON.stringify(expected),
          '(E1) previousEntries を渡さなくても同じ');

        const accepted = await runCrawl('invoice', fixedSource(),
          mokujiHtml(['01', '02', '03']), { outDir: temp, previousEntries: [] });
        assert(accepted.result.failedDocs.length === 0,
          '(E1) 前の行が無い初回の目次は受け入れる');
        assert(accepted.fetched.filter(url => url.includes('/pdf/qa/')).length === 3,
          '(E1) 初回は目次のリンクを 3 件取りに行く');
        assert(accepted.result.saved.length === 4,
          '(E1) 初回は目次の 3 件と決まった 1 件を保存する');
      } finally {
        fs.rmSync(temp, { recursive: true, force: true });
      }
    }

    // 分ける資料でも、目次が失敗したらファイルを 1 件も消さない。
    {
      const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-qa-e1-'));
      try {
        const dir = path.join(temp, 'keigen');
        fs.mkdirSync(dir, { recursive: true });
        const names = ['aa-1.json', 'aa-2.json', 'orphan-1.json'];
        const before = {};
        for (const name of names) {
          const full = path.join(dir, name);
          fs.writeFileSync(full,
            JSON.stringify({ id: name.replace(/\.json$/, ''), body: `既存の本文${name}` }, null, 2)
            + '\n', 'utf8');
          before[name] = fs.readFileSync(full);
        }
        const aaUrl = 'https://example.test/qa/pdf/qa/aa.pdf';
        const previous = [
          { source_key: 'keigen', id: 'aa-1', file_path: 'keigen/aa-1.json', url: aaUrl, title: '前の題名aa-1' },
          { source_key: 'keigen', id: 'aa-2', file_path: 'keigen/aa-2.json', url: aaUrl, title: '前の題名aa-2' },
        ];
        const source = {
          label: '確認用軽減税率', tax_category: '消費税', tax_category_code: 'shohi',
          tax_domain: 'consumption_tax', split: true, indexUrl,
          linkPattern: /pdf\/qa\/[\w-]+\.pdf$/,
        };
        const { result } = await runCrawl('keigen', source, mokujiHtml([]),
          { outDir: temp, previousEntries: previous });
        assert(result.failedDocs.length === 1
          && result.failedDocs[0].kind === 'empty-mokuji'
          && result.failedDocs[0].previousCount === 1,
        '(E1) 分ける資料でも空の目次を empty-mokuji にする');
        assert(names.every(name => fs.readFileSync(path.join(dir, name)).equals(before[name])),
          '(E1) 目次が失敗したら分ける資料のファイルを 1 件も消さない・変えない');
        assert(result.preservedFilePaths.includes('keigen/aa-1.json')
          && result.preservedFilePaths.includes('keigen/aa-2.json'),
        '(E1) 分ける資料の行も索引に残す');
      } finally {
        fs.rmSync(temp, { recursive: true, force: true });
      }
    }

    // 目次の失敗と、決まった資料の取得失敗を二重に数えない。
    {
      const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-qa-e1-'));
      try {
        const dir = path.join(temp, 'invoice');
        writeInvoiceFiles(dir, ['01', '02', 'faq']);
        const previous = [previousRow('01'), previousRow('02'), previousRow('faq'), keigenRow];
        const { result } = await runCrawl('invoice', fixedSource(), mokujiHtml([]),
          { outDir: temp, previousEntries: previous, failUrls: [faqUrl] });
        assert(JSON.stringify(result.failedDocs.map(doc => doc.docId))
          === JSON.stringify(['mokuji', 'faq']),
        '(E1) 目次の失敗と決まった資料の失敗を別々に記録する');
        assert(result.failed === 2, '(E1) 目次と決まった資料で 2 件の失敗');
        assert(['invoice/01.json', 'invoice/02.json', 'invoice/faq.json']
          .every(filePath => result.preservedFilePaths.includes(filePath)),
        '(E1) 目次と決まった資料のファイルを索引に残す');
        assert(new Set(result.preservedFilePaths).size === result.preservedFilePaths.length,
          '(E1) 索引に残すファイルを二重に並べない');
      } finally {
        fs.rmSync(temp, { recursive: true, force: true });
      }
    }
  }

  console.log(`\n結果: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
