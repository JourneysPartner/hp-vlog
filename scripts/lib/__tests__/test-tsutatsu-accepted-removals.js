'use strict';

// 受け入れ一覧の検査と、通達の取り込みでの消失の判定を、偽の取得関数だけで確認する。
// ネットワークは使わず、出力先はすべて OS の一時領域にする。
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const yaml = require('js-yaml');
const P = require('../tsutatsu-parser');
const A = require('../tsutatsu-accepted-removals');
const C = require('../../crawl-nta-tsutatsu');

const ROOT = path.resolve(__dirname, '../../..');
const KNOWN = Object.keys(C.CIRCULARS);
let passed = 0, failed = 0;

async function test(label, fn) {
  try { await fn(); passed++; console.log(`成功: ${label}`); }
  catch (error) { failed++; console.error(`失敗: ${label}\n${error.stack}`); }
}

// --- 偽のページ ---------------------------------------------------------

const sectionUrl = key => `https://www.nta.go.jp/law/tsutatsu/kihon/${key}/08/02.htm`;
// 評価・措置法の目次は /kihon/<税目>/<通達>/ の下に節ページが並ぶ。
const extendedSectionUrl = key => new URL('section.htm', C.CIRCULARS[key].index).href;
const fetchUrlFor = key => (key === 'hyoka' || key.startsWith('sochi_') ? extendedSectionUrl(key) : sectionUrl(key));
const indexHtml = key => '<html><body><a href="' + fetchUrlFor(key) + '">第8章</a></body></html>';
const markup = items => items
  .map(p => `<h2>（試験の見出し）</h2><p><strong>${p.no}</strong>試験の本文です。</p>`).join('');
const pageHtml = items => '<html><head><title>試験の通達｜国税庁</title></head><body>'
  + `<main class="imp-cnt-tsutatsu"><h1>試験の通達</h1>${markup(items)}</main></body></html>`;

// 評価通達は同じ番号の別項目を配列で持つ。本文を項目ごとに変えて2件にする。
const hyokaPageHtml = items => '<html><head><title>試験の通達｜国税庁</title></head><body>'
  + `<main class="imp-cnt-tsutatsu"><h1>試験の通達</h1>${items
    .map(p => `<h2>（試験の見出し）</h2><p><strong>${p.no}</strong>${p.body}</p>`).join('')}</main></body></html>`;

// 前回のカタログの1項目。
const item = (no, body = '試験の本文です。') =>
  ({ no, title: '（試験の見出し）', body, url: `https://www.nta.go.jp/test-${no}.htm`, section: '試験' });

// 受け入れ一覧の1項目（形は指定の6キーちょうど）。
const acceptedItem = (no, overrides = {}) => ({
  no,
  page_url: 'https://www.nta.go.jp/law/tsutatsu/kihon/shohi/08/02.htm',
  amended_by: '試験の改正通達',
  amendment_url: 'https://www.nta.go.jp/law/tsutatsu/kihon/shohi/kaisei/test/index.htm',
  note: '試験の注記',
  confirmed_on: '2026-12-09',
  ...overrides,
});

// #829 の実物の一覧と同じ番号（#830 で実物からは外した）。一覧の番号が効くことを確かめる試験で使う。
const FORMER_ACCEPTED = {
  removals: {
    shohi: [acceptedItem('8-2-9'), acceptedItem('8-3-5')],
    hojin: [acceptedItem('18-2-5の7'), acceptedItem('20-10-1')],
  },
};

// --- main() を通す試験の共通処理 ----------------------------------------

async function runCase({
  key, previous, next, nextHtml, acceptedRemovals, success, lost = [], acceptedLogs = [], commentRemoved,
}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tsutatsu-accepted-'));
  const saved = { argv: process.argv, code: process.exitCode, output: process.env.GITHUB_OUTPUT,
    log: console.log, warn: console.warn, error: console.error };
  const initial = {
    [`${key}.json`]: JSON.stringify({ provisions: previous }) + '\n',
    [`${key}.index.json`]: '{"entries":[{"id":"既存"}]}\n',
    'index.json': JSON.stringify([
      { circular: key, provision_count: Object.keys(previous).length },
      { circular: 'shotoku', provision_count: 123 },
    ], null, 2) + '\n',
  };
  const outFile = path.join(dir, 'github-output');
  const logs = [];
  const requests = [];
  try {
    for (const [file, text] of Object.entries(initial)) fs.writeFileSync(path.join(dir, file), text);
    process.argv = [process.execPath, 'crawl-nta-tsutatsu.js', '--only', key];
    process.exitCode = 0;
    process.env.GITHUB_OUTPUT = outFile;
    console.log = console.warn = console.error = (...args) => logs.push(args.join(' '));

    const section = fetchUrlFor(key);
    const fetchPage = async url => {
      requests.push(url);
      if (url === C.CIRCULARS[key].index) return indexHtml(key);
      assert.equal(url, section, `予期しない取得: ${url}`);
      return nextHtml === undefined ? pageHtml(next) : nextHtml;
    };
    await C.main({
      outDir: dir, fetchPage, pause: async () => {},
      ...(acceptedRemovals === undefined ? {} : { acceptedRemovals }),
    });

    assert.equal(process.exitCode, success ? 0 : 1, '取り込み可否が終了コードに反映される');
    const output = fs.readFileSync(outFile, 'utf8');
    assert.match(output, success ? /(?:^|\n)errors=0\n/ : /(?:^|\n)errors=[1-9]\d*\n/);
    if (commentRemoved !== undefined) {
      assert.match(output, new RegExp(`(?:^|\\n)comment_removed=${commentRemoved}\\n`));
    }

    if (success) {
      const catalog = JSON.parse(fs.readFileSync(path.join(dir, `${key}.json`), 'utf8'));
      assert.deepEqual(Object.keys(catalog.provisions).sort(), [...new Set(next.map(p => p.no))].sort());
      for (const no of lost) assert.ok(!Object.hasOwn(catalog.provisions, no), `${no} を残さない`);
      for (const text of acceptedLogs) {
        assert.ok(logs.some(log => log.includes(text)), `ログに ${text} がある`);
      }
    } else {
      for (const [file, text] of Object.entries(initial)) {
        assert.equal(fs.readFileSync(path.join(dir, file), 'utf8'), text, `${file} をバイト単位で保持する`);
      }
      for (const no of lost) {
        assert.ok(logs.some(log => log.includes(`消えた番号: ${no}`)), `消えた番号: ${no}`);
      }
    }
    return { logs, requests, output };
  } finally {
    process.argv = saved.argv; process.exitCode = saved.code;
    if (saved.output === undefined) delete process.env.GITHUB_OUTPUT; else process.env.GITHUB_OUTPUT = saved.output;
    console.log = saved.log; console.warn = saved.warn; console.error = saved.error;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// 形の崩れた一覧を渡すと、取得も書き込みもしないで main() が失敗することを確かめる。
async function rejectsBeforeFetch(raw) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tsutatsu-accepted-reject-'));
  const saved = { argv: process.argv, code: process.exitCode, output: process.env.GITHUB_OUTPUT,
    log: console.log, warn: console.warn, error: console.error };
  const outFile = path.join(dir, 'github-output');
  const sentinel = path.join(dir, 'sentinel.txt');
  const requests = [];
  try {
    fs.writeFileSync(sentinel, '既存のファイル\n');
    process.argv = [process.execPath, 'crawl-nta-tsutatsu.js', '--only', 'shohi'];
    process.exitCode = 0;
    process.env.GITHUB_OUTPUT = outFile;
    console.log = console.warn = console.error = () => {};
    const fetchPage = async url => { requests.push(url); return indexHtml('shohi'); };

    await assert.rejects(() => C.main({ outDir: dir, fetchPage, pause: async () => {}, acceptedRemovals: raw }));

    assert.deepEqual(requests, [], '偽の取得関数を1回も呼ばない');
    assert.equal(fs.readFileSync(sentinel, 'utf8'), '既存のファイル\n', '一時フォルダーの既存ファイルを変えない');
    assert.ok(!fs.existsSync(outFile) || !fs.readFileSync(outFile, 'utf8').includes('errors=0'),
      'GITHUB_OUTPUT に errors=0 を書かない');
  } finally {
    process.argv = saved.argv; process.exitCode = saved.code;
    if (saved.output === undefined) delete process.env.GITHUB_OUTPUT; else process.env.GITHUB_OUTPUT = saved.output;
    console.log = saved.log; console.warn = saved.warn; console.error = saved.error;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  // --- T1 実物の一覧 ---------------------------------------------------
  await test('T1 実物の一覧を読み、受け入れる番号はどの通達も 0 件', () => {
    const map = A.loadAcceptedRemovals({ knownCatalogs: KNOWN });
    assert.ok(map instanceof Map);

    // 返った Map のキーは既知の通達だけ。
    for (const key of map.keys()) {
      assert.ok(KNOWN.includes(key), `知らない通達のキー: ${key}`);
    }

    // どの通達にも番号が 1 件も入っていない。失敗時は残っている通達:番号を並べる。
    const remaining = [...map].flatMap(([key, byNo]) => [...byNo.keys()].map(no => `${key}:${no}`));
    let total = 0;
    for (const byNo of map.values()) total += byNo.size;
    assert.equal(total, 0, `受け入れ一覧に残っている番号: ${remaining.join(', ')}`);

    for (const key of KNOWN) {
      assert.equal(map.get(key)?.size ?? 0, 0, `${key} の受け入れ番号は 0 件`);
    }

    // 旧 4 番号（#830 でカタログから消えた）は、それぞれの通達の一覧に無い。
    for (const [key, no] of [
      ['shohi', '8-2-9'], ['shohi', '8-3-5'], ['hojin', '18-2-5の7'], ['hojin', '20-10-1'],
    ]) {
      assert.ok(!map.get(key)?.has(no), `${key} の一覧に ${no} が無い`);
    }
  });

  // --- T2 形の検査 -----------------------------------------------------
  const base = () => ({ removals: { shohi: [acceptedItem('8-2-9')] } });
  const withItem = entry => ({ removals: { shohi: [entry] } });
  const itemWithout = key => {
    const entry = acceptedItem('8-2-9');
    delete entry[key];
    return withItem(entry);
  };
  const malformed = [
    ['null', () => null],
    ['配列', () => []],
    ['文字列', () => 'removals'],
    ['数値', () => 1],
    ['removals 無し', () => ({ description: '説明' })],
    ['余分な最上位キー', () => ({ ...base(), extra: true })],
    ['description が文字列でない', () => ({ description: 1, ...base() })],
    ['removals が配列', () => ({ removals: [] })],
    ['知らない通達のキー unknown', () => ({ removals: { ...base().removals, unknown: [] } })],
    ['知らない通達のキー __proto__', () => JSON.parse('{"removals":{"__proto__":[]}}')],
    ['知らない通達のキー constructor', () => ({ removals: { ...base().removals, constructor: [] } })],
    ['値が配列でない', () => ({ removals: { shohi: { no: '8-2-9' } } })],
    ['項目が文字列', () => ({ removals: { shohi: ['8-2-9'] } })],
    ['項目が配列', () => ({ removals: { shohi: [[]] } })],
    ['no 無し', () => itemWithout('no')],
    ['page_url 無し（キー不足）', () => itemWithout('page_url')],
    ['no が空', () => withItem(acceptedItem(''))],
    ['no の前に空白', () => withItem(acceptedItem(' 8-2-9'))],
    ['no の後に全角空白', () => withItem(acceptedItem('8-2-9　'))],
    ['no に *', () => withItem(acceptedItem('8-2-*'))],
    ['no に ?', () => withItem(acceptedItem('8-2-?'))],
    ['no に ^', () => withItem(acceptedItem('8-2-9^'))],
    ['no に [', () => withItem(acceptedItem('8-2-9['))],
    ['no に +', () => withItem(acceptedItem('8-2-9+'))],
    ['no が数値', () => withItem(acceptedItem(829))],
    ['余分な項目キー', () => withItem({ ...acceptedItem('8-2-9'), extra: 'x' })],
    ['page_url が http', () => withItem(acceptedItem('8-2-9', { page_url: 'http://www.nta.go.jp/a.htm' }))],
    ['page_url が別ホスト', () => withItem(acceptedItem('8-2-9', { page_url: 'https://example.com/a.htm' }))],
    ['page_url が URL でない', () => withItem(acceptedItem('8-2-9', { page_url: 'not a url' }))],
    ['amendment_url が http', () => withItem(acceptedItem('8-2-9', { amendment_url: 'http://www.nta.go.jp/a.htm' }))],
    ['amended_by が空白だけ', () => withItem(acceptedItem('8-2-9', { amended_by: '   ' }))],
    ['note が全角空白だけ', () => withItem(acceptedItem('8-2-9', { note: '　' }))],
    ['confirmed_on の形が違う', () => withItem(acceptedItem('8-2-9', { confirmed_on: '2026/12/09' }))],
    ['同じ通達で no が重複', () => ({ removals: { shohi: [acceptedItem('8-2-9'), acceptedItem('8-2-9')] } })],
  ];
  for (const [label, build] of malformed) await test(`T2 形の崩れた一覧は投げる: ${label}`, () => {
    assert.throws(() => A.parseAcceptedRemovals(build(), KNOWN), Error);
  });
  await test('T2 知らない通達のキーは場所を含めて投げる', () => {
    assert.throws(() => A.parseAcceptedRemovals({ removals: { unknown: [] } }, KNOWN), /removals に知らない通達のキー/);
    assert.throws(() => A.parseAcceptedRemovals({ removals: { unknown: [] } }, KNOWN), /unknown/);
  });
  await test('T2 項目の誤りは場所を含めて投げる', () => {
    assert.throws(() => A.parseAcceptedRemovals(withItem(acceptedItem('8-2-*')), KNOWN), /removals\.shohi\[0\]\.no/);
    assert.throws(() => A.parseAcceptedRemovals(withItem(acceptedItem('8-2-9', { page_url: 'x' })), KNOWN),
      /removals\.shohi\[0\]\.page_url/);
  });
  for (const knownCatalogs of [undefined, null, [], ['shohi', 1], 'shohi']) {
    await test(`T2 knownCatalogs が不正なら投げる: ${JSON.stringify(knownCatalogs)}`, () => {
      assert.throws(() => A.parseAcceptedRemovals(base(), knownCatalogs), /knownCatalogs/);
    });
  }
  await test('T2 description と空の配列は認める', () => {
    const map = A.parseAcceptedRemovals({ description: '説明', removals: { shohi: [], hojin: [] } }, KNOWN);
    assert.equal(map.get('shohi').size, 0);
    assert.equal(map.get('hojin').size, 0);
  });

  // --- T3 ファイルの読み込み --------------------------------------------
  await test('T3 存在しないファイルは投げる', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tsutatsu-accepted-file-'));
    try {
      assert.throws(() => A.loadAcceptedRemovals({ file: path.join(dir, 'none.json'), knownCatalogs: KNOWN }),
        /受け入れ一覧を読めません/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  await test('T3 壊れた JSON のファイルは投げる', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tsutatsu-accepted-file-'));
    try {
      const file = path.join(dir, 'broken.json');
      fs.writeFileSync(file, '{ "removals": ', 'utf8');
      assert.throws(() => A.loadAcceptedRemovals({ file, knownCatalogs: KNOWN }), /JSON を読めません/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  await test('T3 既定の場所はこのファイルの隣に固定されている', () => {
    assert.equal(A.DEFAULT_PATH, path.join(__dirname, '..', 'tsutatsu-accepted-removals.json'));
  });

  // --- T4 一覧の番号だけが消えたら取り込む ------------------------------
  await test('T4 shohi: 一覧の2番号だけが消えたら取り込み、受け入れを記録する', () => {
    const previous = {
      '8-2-8': item('8-2-8'), '8-2-9': item('8-2-9'), '8-3-4': item('8-3-4'), '8-3-5': item('8-3-5'),
    };
    const next = [item('8-2-8'), item('8-3-4'), item('8-3-6')];
    assert.equal(P.classifyTsutatsuPage(pageHtml(next), { circular: 'shohi' }).type, 'provisions');
    return runCase({ key: 'shohi', previous, next, acceptedRemovals: FORMER_ACCEPTED, success: true,
      lost: ['8-2-9', '8-3-5'],
      acceptedLogs: ['受け入れ一覧で認めた番号の消失: 8-2-9', '受け入れ一覧で認めた番号の消失: 8-3-5'] });
  });

  // --- T5 一覧の番号が消えて件数が増えても取り込む ----------------------
  await test('T5 hojin: 一覧の2番号が消えて件数が増えたら取り込む', () => {
    const previous = {
      '18-2-5の7': item('18-2-5の7'), '20-10-1': item('20-10-1'),
      '18-1-1': item('18-1-1'), '20-1-1': item('20-1-1'),
    };
    const next = [item('18-1-1'), item('20-1-1'), item('18-2-7の2'), item('20-11-1'), item('18-1-2')];
    return runCase({ key: 'hojin', previous, next, acceptedRemovals: FORMER_ACCEPTED, success: true,
      lost: ['18-2-5の7', '20-10-1'],
      acceptedLogs: ['受け入れ一覧で認めた番号の消失: 18-2-5の7', '受け入れ一覧で認めた番号の消失: 20-10-1'] });
  });

  // --- T6 一覧に無い番号の消失は今までどおり保持 ------------------------
  await test('T6 shohi: 一覧に無い 8-2-7 が消えたら保持する', () => {
    const previous = { '8-2-7': item('8-2-7'), '8-2-8': item('8-2-8') };
    return runCase({ key: 'shohi', previous, next: [item('8-2-8')], acceptedRemovals: FORMER_ACCEPTED,
      success: false, lost: ['8-2-7'] });
  });

  // --- T7 一覧の番号と一覧に無い番号が混ざったら保持 --------------------
  await test('T7 shohi: 8-2-9 と 8-2-7 が両方消えたら保持する', () => {
    const previous = {
      '8-2-7': item('8-2-7'), '8-2-8': item('8-2-8'), '8-2-9': item('8-2-9'),
    };
    return runCase({ key: 'shohi', previous, next: [item('8-2-8')], acceptedRemovals: FORMER_ACCEPTED,
      success: false, lost: ['8-2-7', '8-2-9'] });
  });

  // --- T8 別の通達の一覧の番号は効かない --------------------------------
  await test('T8 hojin: shohi の一覧にある 8-2-9 が消えても保持する', () => {
    const previous = { '8-2-9': item('8-2-9'), '18-1-1': item('18-1-1') };
    return runCase({ key: 'hojin', previous, next: [item('18-1-1')], acceptedRemovals: FORMER_ACCEPTED,
      success: false, lost: ['8-2-9'] });
  });
  await test('T8 shohi: hojin の一覧にある 20-10-1 が消えても保持する', () => {
    const previous = { '20-10-1': item('20-10-1'), '8-1-1': item('8-1-1') };
    return runCase({ key: 'shohi', previous, next: [item('8-1-1')], acceptedRemovals: FORMER_ACCEPTED,
      success: false, lost: ['20-10-1'] });
  });

  // --- T9 完全一致だけ（前方一致・部分一致・全角は効かない） ------------
  for (const no of ['8-2-90', '8-2', '8-2-9の2', '８-2-9']) {
    await test(`T9 shohi: 一覧の 8-2-9 と別の番号 ${no} が消えたら保持する`, () => {
      const previous = { [no]: item(no), '8-2-8': item('8-2-8') };
      return runCase({ key: 'shohi', previous, next: [item('8-2-8')], acceptedRemovals: FORMER_ACCEPTED,
        success: false, lost: [no] });
    });
  }

  // --- T10 形の崩れた一覧では main() が取得前に失敗する -----------------
  for (const [label, raw] of [
    ['知らない通達のキー', { removals: { unknown: [] } }],
    ['no に *', { removals: { shohi: [acceptedItem('8-2-*')] } }],
    ['null', null],
  ]) await test(`T10 main() は形の崩れた一覧（${label}）で取得前に失敗する`, () => rejectsBeforeFetch(raw));

  // --- T11 一覧は通達ごと（別の通達の一覧に入れた番号は効かない） -------
  await test('T11 hojin の一覧に入れた 8-2-9 では shohi の消失を受け入れない', () =>
    runCase({
      key: 'shohi',
      previous: { '8-2-9': item('8-2-9'), '8-2-8': item('8-2-8') },
      next: [item('8-2-8')],
      acceptedRemovals: { removals: { hojin: [acceptedItem('8-2-9')] } },
      success: false,
      lost: ['8-2-9'],
    }));

  // --- T12 空の一覧は今と同じく保持 ------------------------------------
  await test('T12 shohi の一覧が空なら 8-2-9 の消失を保持する', () =>
    runCase({
      key: 'shohi',
      previous: { '8-2-9': item('8-2-9'), '8-2-8': item('8-2-8') },
      next: [item('8-2-8')],
      acceptedRemovals: { removals: { shohi: [] } },
      success: false,
      lost: ['8-2-9'],
    }));

  // --- T13 コメントの中だった番号と同じ番号を二重に数えない ------------
  await test('T13 コメントの中だった 8-2-9 は受け入れ一覧と二重に数えず、comment_removed=1 で取り込む', async () => {
    const result = await runCase({
      key: 'shohi',
      previous: { '8-2-9': item('8-2-9', '古い条文です。<!--旧注記-->'), '8-2-8': item('8-2-8') },
      next: [item('8-2-8')],
      acceptedRemovals: FORMER_ACCEPTED,
      success: true,
      commentRemoved: 1,
      lost: ['8-2-9'],
    });
    assert.ok(result.logs.some(log => log.includes('コメントの中だった番号: 8-2-9（1 件）')));
    assert.ok(!result.logs.some(log => log.includes('受け入れ一覧で認めた番号の消失: 8-2-9')));
  });

  // --- T15 二重計上をしないこと（hyoka の件数で区別できる形） -----------
  // 前回は 11:1 + 12:2 + 13:1 = 4 件。11 は受け入れ一覧にある。
  const hyokaPrevious = ({ comment11 }) => ({
    '11': item('11', comment11 ? '古い本文です。<!--旧注記-->' : '古い本文です。'),
    '12': [item('12', '旧本文A'), item('12', '旧本文B')],
    '13': item('13', '旧本文13'),
  });
  const hyokaNext = keep12Both => (keep12Both
    ? [{ no: '12', body: '新本文A' }, { no: '12', body: '新本文B' }, { no: '13', body: '新本文13' }]
    : [{ no: '12', body: '新本文A' }, { no: '13', body: '新本文13' }]);
  const accepted11 = { removals: { hyoka: [acceptedItem('11')] } };

  await test('T15a hyoka: コメント分と一覧分を二重に数えない（12 の減少を隠さない）', async () => {
    const next = hyokaNext(false);
    const parsed = P.classifyTsutatsuPage(hyokaPageHtml(next), { circular: 'hyoka' });
    assert.equal(parsed.type, 'provisions');
    assert.equal(parsed.provisions.length, next.length);
    // 11 はコメント分（1件）だけを差し引く。二重に数えると 12 の 2→1 の減少が通ってしまう。
    const result = await runCase({
      key: 'hyoka',
      previous: hyokaPrevious({ comment11: true }),
      next,
      nextHtml: hyokaPageHtml(next),
      acceptedRemovals: accepted11,
      success: false,
      lost: ['11'],
    });
    // 件数の判定（4 → 2 で未満）で止まったことを確かめる。
    assert.ok(result.logs.some(log => log.includes('番号の消失または項目の減少（4 → 2）')));
  });

  await test('T15b hyoka: 一覧で受け入れた番号があっても、別の番号の項目の減少は隠さない', async () => {
    const next = hyokaNext(false);
    const parsed = P.classifyTsutatsuPage(hyokaPageHtml(next), { circular: 'hyoka' });
    assert.equal(parsed.type, 'provisions');
    assert.equal(parsed.provisions.length, next.length);
    // 11 を受け入れても、12 の減少で全体は 4 → 2 になり止まる。
    const result = await runCase({
      key: 'hyoka',
      previous: hyokaPrevious({ comment11: false }),
      next,
      nextHtml: hyokaPageHtml(next),
      acceptedRemovals: accepted11,
      success: false,
      lost: ['11'],
    });
    assert.ok(result.logs.some(log => log.includes('番号の消失または項目の減少（4 → 2）')));
  });

  await test('T15c hyoka: コメントの中だった番号を1回だけ数えて取り込む', async () => {
    const next = hyokaNext(true);
    const parsed = P.classifyTsutatsuPage(hyokaPageHtml(next), { circular: 'hyoka' });
    assert.equal(parsed.type, 'provisions');
    assert.equal(parsed.provisions.length, next.length);
    const result = await runCase({
      key: 'hyoka',
      previous: hyokaPrevious({ comment11: true }),
      next,
      nextHtml: hyokaPageHtml(next),
      acceptedRemovals: accepted11,
      success: true,
      commentRemoved: 1,
      lost: ['11'],
    });
    assert.ok(!result.logs.some(log => log.includes('受け入れ一覧で認めた番号の消失: 11')),
      'コメントとして1回だけ数え、受け入れ一覧の分としても数えない');
  });

  // --- T16 実物の一覧（空）では旧 4 番号の消失も止まる ------------------
  // acceptedRemovals を渡さず、main() に実物の一覧ファイル（removals は空）を読ませる。
  // 一覧の番号は #830 で外したので、旧 4 番号はほかの番号と同じく保持・終了コード 1 になる。
  async function noAcceptedRun({ key, previous, next, lost }) {
    const result = await runCase({ key, previous, next, success: false, lost });
    assert.ok(!result.logs.some(log => log.includes('受け入れ一覧にあり')), 'ログに「受け入れ一覧にあり」を出さない');
    assert.ok(!result.logs.some(log => log.includes('受け入れ一覧で認めた番号の消失')),
      'ログに「受け入れ一覧で認めた番号の消失」を出さない');
    return result;
  }

  await test('T16 shohi: 実物の一覧（空）では 8-2-9 の消失も保持する', () => noAcceptedRun({
    key: 'shohi',
    previous: { '8-2-8': item('8-2-8'), '8-2-9': item('8-2-9') },
    next: [item('8-2-8')],
    lost: ['8-2-9'],
  }));

  await test('T16 shohi: 実物の一覧（空）では 8-3-5 の消失も保持する', () => noAcceptedRun({
    key: 'shohi',
    previous: { '8-3-4': item('8-3-4'), '8-3-5': item('8-3-5') },
    next: [item('8-3-4')],
    lost: ['8-3-5'],
  }));

  await test('T16 hojin: 実物の一覧（空）では 18-2-5の7 の消失も保持する', () => noAcceptedRun({
    key: 'hojin',
    previous: { '18-1-1': item('18-1-1'), '18-2-5の7': item('18-2-5の7') },
    next: [item('18-1-1')],
    lost: ['18-2-5の7'],
  }));

  await test('T16 hojin: 実物の一覧（空）では 20-10-1 の消失も保持する', () => noAcceptedRun({
    key: 'hojin',
    previous: { '20-1-1': item('20-1-1'), '20-10-1': item('20-10-1') },
    next: [item('20-1-1')],
    lost: ['20-10-1'],
  }));

  // T4 と同じ入力でも、実物の一覧（空）では止まる。
  await test('T16 shohi: T4 と同じ入力でも実物の一覧（空）では保持する', () => noAcceptedRun({
    key: 'shohi',
    previous: {
      '8-2-8': item('8-2-8'), '8-2-9': item('8-2-9'), '8-3-4': item('8-3-4'), '8-3-5': item('8-3-5'),
    },
    next: [item('8-2-8'), item('8-3-4'), item('8-3-6')],
    lost: ['8-2-9', '8-3-5'],
  }));

  // T5 と同じ入力でも、実物の一覧（空）では止まる。
  await test('T16 hojin: T5 と同じ入力でも実物の一覧（空）では保持する', () => noAcceptedRun({
    key: 'hojin',
    previous: {
      '18-2-5の7': item('18-2-5の7'), '20-10-1': item('20-10-1'),
      '18-1-1': item('18-1-1'), '20-1-1': item('20-1-1'),
    },
    next: [item('18-1-1'), item('20-1-1'), item('18-2-7の2'), item('20-11-1'), item('18-1-2')],
    lost: ['18-2-5の7', '20-10-1'],
  }));

  // --- T14 ワークフローの通知条件 --------------------------------------
  await test('T14 通知の条件・環境変数・実行コードが指定どおり', () => {
    const source = fs.readFileSync(path.join(ROOT, '.github/workflows/crawl-nta-tsutatsu.yml'), 'utf8');
    const workflow = yaml.load(source);
    const steps = workflow.jobs.crawl.steps;
    const step = name => steps.find(entry => entry.name === name);

    assert.equal(step('Notify')?.if,
      "${{ !cancelled() && (failure() || steps.changes.outputs.changed == 'true' || steps.crawl.outputs.errors != '0') }}");
    assert.deepEqual(Object.keys(step('Notify').env).sort(),
      ['CRAWL_ERRORS', 'CRAWL_PROVISIONS', 'NETLIFY_NOTIFY_URL', 'NOTIFY_WEBHOOK_SECRET']);
    assert.equal(step('Notify').env.CRAWL_PROVISIONS, '${{ steps.crawl.outputs.provisions }}');
    assert.equal(step('Notify').env.CRAWL_ERRORS, '${{ steps.crawl.outputs.errors }}');
    assert.equal(step('Notify').env.NETLIFY_NOTIFY_URL, '${{ vars.NETLIFY_NOTIFY_URL }}');
    assert.equal(step('Notify').env.NOTIFY_WEBHOOK_SECRET, '${{ secrets.NOTIFY_WEBHOOK_SECRET }}');

    assert.ok(typeof step('Notify').run === 'string' && !step('Notify').run.includes('${{'));
    assert.ok(step('Notify').run.includes('--event "tsutatsu_catalog_updated"'));
    assert.ok(step('Notify').run.includes('--comment "収録 ${CRAWL_PROVISIONS} 条 / 取得エラー ${CRAWL_ERRORS} 件"'));

    assert.equal(step('Open PR')?.if, "steps.changes.outputs.changed == 'true'");
    for (const name of ['Crawl', 'Verify catalog', 'Detect change']) {
      assert.equal(step(name)?.if, undefined, `${name} に if を付けない`);
    }
    assert.equal(steps[steps.length - 1].name, 'Notify', 'Notify が最後のステップ');
  });

  console.log(`結果: ${passed} 成功、${failed} 失敗`);
  if (failed) process.exitCode = 1;
}

main().catch(error => { console.error(error.stack); process.exitCode = 1; });
