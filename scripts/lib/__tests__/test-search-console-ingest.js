'use strict';
/**
 * サーチコンソールの週次取り込み（2026-09-03 並行A）
 *
 * 実際の API は呼ばない（鍵が無い）。取得部分は差し替えて、
 * ファイルの形・保持期間・レポートの節・鍵が無いときの挙動を確認する。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = path.join(__dirname, '..', '..', '..');
const fetcher = require(path.join(ROOT, 'scripts/fetch-search-console'));
const reporter = require(path.join(ROOT, 'scripts/report-search-console'));

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { passed++; console.log(`  ✓ ${label}`); }
  else { failed++; console.log(`  ✗ ${label}`); }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gsc-test-'));
const quiet = () => {};

// API 応答のモック。dimensions に応じて keys を返す
function fakeFetch({ failDomainProperty = false } = {}) {
  const calls = [];
  return {
    calls,
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, body });
      if (failDomainProperty && url.includes('sc-domain')) {
        return { ok: false, status: 403, text: async () => 'forbidden' };
      }
      const dims = body.dimensions;
      const rows = [];
      for (let i = 0; i < 5; i++) {
        const keys = dims.map(d => d === 'query' ? `検索語${i}` : `https://mori-zeirishi.net/${i === 0 ? '' : i === 1 ? 'services/bookkeeping/' : i === 2 ? 'blog/macro/salon/' : `blog/post-${i}/`}`);
        rows.push({ keys, clicks: 10 - i, impressions: 100 * (i + 1), ctr: 0.1, position: i === 1 ? 15.2 : 3 + i });
      }
      return { ok: true, status: 200, json: async () => ({ rows }), text: async () => '' };
    },
  };
}

(async () => {
  console.log('=== 1. 鍵が無ければ正常終了（例外を出さない）===');
  {
    let r = null, threw = false;
    try { r = await fetcher.run({ env: {}, outRoot: tmp, log: quiet }); } catch (_) { threw = true; }
    assert(!threw && r && r.status === 'skipped', '未設定は skipped');
    assert(!fs.existsSync(path.join(tmp, 'latest.json')), '何も書かない');
  }

  console.log('');
  console.log('=== 2. 期間は直近28日・終了日は3日前 ===');
  {
    const r = fetcher.dateRange(new Date('2026-09-07T04:00:00Z'));
    assert(r.end === '2026-09-04' && r.start === '2026-08-08', `期間 ${r.start}〜${r.end}`);
  }

  console.log('');
  console.log('=== 3. 3種のファイルと latest.json ===');
  {
    const f = fakeFetch();
    const r = await fetcher.run({
      env: { GSC_SERVICE_ACCOUNT_JSON: '{"client_email":"x@y","private_key":"k"}' },
      now: new Date('2026-09-07T04:00:00Z'), fetchImpl: f.fetchImpl, outRoot: tmp, log: quiet,
      getToken: async () => 'dummy-token',
    });
    assert(r.status === 'fetched' && r.dir === '20260907', '取り込みに成功する');
    assert(r.property === 'sc-domain:mori-zeirishi.net', 'ドメインプロパティを第一候補にする');
    for (const name of ['queries', 'pages', 'query-page']) {
      const p = path.join(tmp, '20260907', `${name}.json`);
      const ok = fs.existsSync(p) && Array.isArray(JSON.parse(fs.readFileSync(p, 'utf8')).rows);
      assert(ok, `${name}.json が正しい形で出る`);
    }
    const latest = JSON.parse(fs.readFileSync(path.join(tmp, 'latest.json'), 'utf8'));
    assert(latest.files.queries === '20260907/queries.json' && latest.range.end === '2026-09-04' && latest.property, 'latest.json に所在・期間・プロパティ');
    const q = JSON.parse(fs.readFileSync(path.join(tmp, '20260907', 'queries.json'), 'utf8')).rows[0];
    assert(q.query === '検索語0' && q.clicks === 10 && q.impressions === 100, '行の項目名が query / clicks / impressions');
    const qp = JSON.parse(fs.readFileSync(path.join(tmp, '20260907', 'query-page.json'), 'utf8')).rows[0];
    assert(qp.query && qp.page, 'query×page は両方の項目を持つ');
    assert(f.calls.every(c => c.body.rowLimit === 25000), '上位25,000行まで');
    assert(f.calls.every(c => c.body.startRow === 0), 'startRow は 0 から');
    assert(f.calls.every(c => c.url.includes('/searchAnalytics/query')), '検索アナリティクスの API を呼ぶ');
  }

  console.log('');
  console.log('=== 4. ドメインプロパティが使えなければ URL プレフィックスにする ===');
  {
    const f = fakeFetch({ failDomainProperty: true });
    const r = await fetcher.run({
      env: { GSC_SERVICE_ACCOUNT_JSON: '{}' }, now: new Date('2026-09-14T04:00:00Z'),
      fetchImpl: f.fetchImpl, outRoot: tmp, log: quiet, getToken: async () => 't',
    });
    assert(r.property === 'https://mori-zeirishi.net/', '2番目の候補で取れる');
  }

  console.log('');
  console.log('=== 5. 12週より古いディレクトリを消す ===');
  {
    for (let i = 0; i < 14; i++) fs.mkdirSync(path.join(tmp, `202601${String(i + 1).padStart(2, '0')}`), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'not-a-date'), { recursive: true });
    const removed = fetcher.prune(tmp, 12);
    const remain = fs.readdirSync(tmp).filter(d => /^\d{8}$/.test(d));
    assert(remain.length === 12, `12件だけ残る（残り ${remain.length}、削除 ${removed.length}）`);
    assert(remain.includes('20260914') && remain.includes('20260907'), '新しい2件は残る');
    assert(fs.existsSync(path.join(tmp, 'not-a-date')), '日付でないディレクトリは触らない');
  }

  console.log('');
  console.log('=== 6. レポート ===');
  {
    const r = reporter.run({ outRoot: tmp, log: quiet });
    assert(r.status === 'written', 'report.md を書く');
    const md = fs.readFileSync(path.join(tmp, 'report.md'), 'utf8');
    assert(md.includes('## 伸ばしやすい語'), '「伸ばしやすい語」の節がある');
    const growable = md.split('## 伸ばしやすい語')[1].split('## ページ別')[0];
    assert(growable.includes('検索語1') && !growable.includes('検索語0') && !growable.includes('検索語2'), '順位11〜30位の語だけが入る');
    assert(md.includes('## ページ種別ごとの合計') && md.includes('業種ハブ') && md.includes('サービス'), 'ページ種別の集計がある');
    assert(md.includes('## 前回との差分'), '前回との差分の節がある');
    assert(r.prevDir === '20260907', '前回（1つ前の日付）と比べる');
    assert(reporter.pageKind('https://mori-zeirishi.net/blog/macro/salon/') === '業種ハブ'
      && reporter.pageKind('https://mori-zeirishi.net/services/bookkeeping/') === 'サービス'
      && reporter.pageKind('https://mori-zeirishi.net/blog/some-post/') === '記事'
      && reporter.pageKind('https://mori-zeirishi.net/') === 'トップ', 'URL の種別分け');
  }

  console.log('');
  console.log('=== 7. 伸ばしやすい語の所在・推奨と狙った語の順位 ===');
  {
    const latest = { fetched_at: '2026-09-27', range: { start: '2026-08-28', end: '2026-09-24' }, property: 'x' };
    const queries = [
      { query: '題名語', impressions: 50, clicks: 1, ctr: 0.02, position: 12 },
      { query: '見出し語', impressions: 40, clicks: 0, ctr: 0, position: 13 },
      { query: '本文語', impressions: 30, clicks: 0, ctr: 0, position: 14 },
      { query: '未配置上位', impressions: 20, clicks: 0, ctr: 0, position: 19 },
      { query: '未配置下位', impressions: 15, clicks: 0, ctr: 0, position: 25 },
      { query: 'サービス語', impressions: 10, clicks: 0, ctr: 0, position: 18 },
      { query: '塗料 勘定科目', impressions: 9, clicks: 2, ctr: 0.2, position: 8.5 },
    ];
    const queryPages = queries.slice(0, 6).map((query, index) => ({
      query: query.query,
      page: index === 5
        ? 'https://mori-zeirishi.net/services/bookkeeping/'
        : `https://mori-zeirishi.net/blog/grow-${index + 1}/`,
      impressions: query.impressions,
      clicks: query.clicks,
      ctr: query.ctr,
      position: query.position,
    }));
    const postContents = new Map([
      ['grow-1', { title: '題名語の解説', headings: [], body: '' }],
      ['grow-2', { title: '別の題名', headings: ['見出し語の解説'], body: '' }],
      ['grow-3', { title: '別の題名', headings: [], body: '本文語の解説です。' }],
      ['grow-4', { title: '別の題名', headings: [], body: '該当語はありません。' }],
      ['grow-5', { title: '別の題名', headings: [], body: '該当語はありません。' }],
    ]);
    const posts = [
      { slug: 'target-hit', title: '塗料の記事', target_query: '勘定科目 塗料', review_status: 'published' },
      { slug: 'target-miss', title: '未表示の記事', target_query: '人工代 仕訳', review_status: 'published' },
      { slug: 'target-draft', title: '下書き', target_query: '題名語', review_status: 'draft' },
    ];
    const md = reporter.buildReport({ latest, queries, pages: [], queryPages, posts, postContents });
    const growable = md.split('## 伸ばしやすい語')[1].split('## 狙った語の順位')[0];
    assert(growable.includes('該当ページ') && growable.includes('語の所在') && growable.includes('推奨'), '伸ばしやすい語に3列を追加する');
    assert(growable.includes('grow-1') && growable.includes('title') && growable.includes('見出しと本文の充実'), 'title なら見出しと本文の充実');
    assert(growable.includes('grow-2') && growable.includes('h2') && growable.includes('題名の見直し'), 'h2 なら題名の見直し');
    assert(growable.includes('grow-3') && growable.includes('本文'), '本文の所在を表示する');
    assert(growable.includes('grow-4') && growable.includes('h2 の追加'), '無し・20位以内なら h2 の追加');
    assert(growable.includes('grow-5') && growable.includes('新記事の候補'), '無し・20位超なら新記事の候補');
    assert(growable.includes('サービス') && growable.includes('該当ページの文面'), '記事以外なら該当ページの文面');

    const target = md.split('## 狙った語の順位')[1].split('## ページ別')[0];
    assert(target.includes('target-hit') && target.includes('8.5') && target.includes('9') && target.includes('2'),
      'normalizeQuery 一致で順位・表示・クリックを出す');
    assert(target.includes('target-miss') && target.includes('表示なし'), '一致が無い狙った語は表示なし');

    const unknown = reporter.buildReport({ latest, queries: queries.slice(0, 1), pages: [], queryPages: null, posts: [], postContents: new Map() });
    const unknownGrowable = unknown.split('## 伸ばしやすい語')[1].split('## 狙った語の順位')[0];
    assert((unknownGrowable.match(/（不明）/g) || []).length === 3, 'query-page が無い週は追加3列を（不明）にする');
    assert(unknown.includes('## 狙った語の順位\n\n（対象の記事はまだありません）'), '対象記事0本の文言');
  }

  console.log('');
  console.log('=== 8. 管理画面の表示 ===');
  {
    const page = require(path.join(ROOT, 'netlify/functions/admin-analytics-page'));
    const html = page.renderSearchConsoleSection();
    assert(/検索語（サーチコンソール）/.test(html), '節の見出しがある');
    assert(/まだ取り込まれていません|<pre class="gsc">/.test(html), 'レポートか未取り込みの案内を出す');
    const toml = fs.readFileSync(path.join(ROOT, 'netlify.toml'), 'utf8');
    assert(/\[functions\][\s\S]*included_files = \["data\/search-console\/\*\*"\]/.test(toml), 'netlify.toml で関数に同梱する設定がある');
  }

  console.log('');
  console.log('=== 9. GSC 候補は検収用データを介して接続する ===');
  {
    // 生の GSC 行を日次選定へ直結せず、週次 PR で検収する
    // data/gsc-topics.json を介してプールに合流させる。
    const files = ['scripts/topic-pool.js', 'scripts/lib/topic-selector.js']
      .filter(f => fs.existsSync(path.join(ROOT, f)));
    const linked = files.filter(f => /search-console/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
    assert(linked.length === 0, '候補選定側から生の search-console データを直接参照しない');
    const poolSrc = fs.readFileSync(path.join(ROOT, 'scripts/topic-pool.js'), 'utf8');
    assert(poolSrc.includes('expandGscTopics') && poolSrc.includes('...GSC_TOPICS'), '検収後の GSC 候補をプールに合流する');
    const genSrc = fs.readFileSync(path.join(ROOT, 'scripts/generate-draft.js'), 'utf8');
    const gscReads = genSrc.match(/search-console/g) || [];
    const guarded = genSrc.includes('function loadTargetQueryInputs()')
      && genSrc.includes("path.join(ROOT, 'data', 'search-console', 'latest.json')")
      && genSrc.includes('readJsonOr(latestPath, {})');
    assert(gscReads.length === 0 || guarded, '生成側の search-console 参照は loadTargetQueryInputs の readJsonOr（無ければ空）経由だけ');
    assert(fs.existsSync(path.join(ROOT, '.github/workflows/fetch-search-console.yml')), 'ワークフローがある');
    assert(fs.existsSync(path.join(ROOT, 'docs/search-console-setup.md')), '設定手順がある');
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('');
  console.log('=== 鍵 JSON の貼り付け崩れに耐える／読めないときは原因が分かる ===');
  {
    const parse = fetcher.parseServiceAccountJson;
    const key = { type: 'service_account', client_email: 'sa@example.iam.gserviceaccount.com', private_key: '-----BEGIN PRIVATE KEY-----\nMIIBSECRETLINE\n-----END PRIVATE KEY-----\n' };
    const good = JSON.stringify(key, null, 2);
    assert(parse(good).client_email === key.client_email, 'そのままの JSON を読める');
    assert(parse('﻿  \n' + good + '\n\n').private_key === key.private_key, 'BOM と前後の空白があっても読める');
    assert(parse('search-console-reader.json\n' + good + '\n}').client_email === key.client_email, '前後に余計な文字が混ざっても読める');
    assert(parse(Buffer.from(good).toString('base64')).client_email === key.client_email, 'base64 で登録されていても読める');
    const literal = good.replace(/\\n/g, '\n');
    assert(parse(literal).private_key === key.private_key, '秘密鍵の改行が実際の改行になっていても元に戻して読める');

    const fails = (raw) => { try { parse(raw); return null; } catch (e) { return e.message; } };
    const msg = fails(good.slice(0, -1) + ']');
    assert(msg && msg.includes('読み取れません') && msg.includes('文字数') && msg.includes('直し方'), '読めないときは長さと直し方を案内する');
    assert(msg && !msg.includes('MIIBSECRETLINE') && !msg.includes('sa@example'), '案内文に鍵の中身を出さない');
    assert(/OAuth/.test(fails('{"installed":{"client_id":"x"}}') || ''), 'OAuth クライアントの JSON を貼った場合はそれと分かる');
    assert(/client_email/.test(fails('{"type":"service_account"}') || ''), '必須項目が無ければ項目名を出す');

    let runError = null;
    try {
      await fetcher.run({ env: { GSC_SERVICE_ACCOUNT_JSON: '{"client_email": "x@y" ' }, fetchImpl: fakeFetch().fetchImpl, outRoot: tmp, log: quiet });
    } catch (e) { runError = e; }
    assert(runError && runError.message.includes('読み取れません'), 'run() でも API を呼ぶ前に同じ案内で止まる');
  }

  // ---------------------------------------------------------------- 01 R1〜R5（日別・ページ送り）
  function makeTemp(prefix) {
    return fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  }
  function gscRow(keys, clicks, impressions, position) {
    return { keys, clicks, impressions, ctr: impressions > 0 ? clicks / impressions : 0, position };
  }
  function fakeGsc(handler) {
    const calls = [];
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, body });
      const result = handler ? handler(body, calls) : [];
      if (result && result.error) {
        return { ok: false, status: result.error, text: async () => result.text || 'error' };
      }
      const rows = Array.isArray(result) ? result : (result && Array.isArray(result.rows) ? result.rows : []);
      return { ok: true, status: 200, json: async () => ({ rows }), text: async () => '' };
    };
    return { calls, fetchImpl };
  }
  function weeklyFor(body) {
    const dims = (body.dimensions || []).join(',');
    if (dims === 'query') return [gscRow(['検索語0'], 10, 100, 3)];
    if (dims === 'page') return [gscRow(['https://mori-zeirishi.net/blog/x/'], 5, 50, 5)];
    if (dims === 'query,page') return [gscRow(['検索語0', 'https://mori-zeirishi.net/blog/x/'], 5, 50, 5)];
    return [];
  }
  async function runGsc(fetchImpl, { outRoot, now, logs }) {
    return fetcher.run({
      env: { GSC_SERVICE_ACCOUNT_JSON: '{}' },
      now: now || new Date('2026-12-21T04:00:00.000Z'),
      fetchImpl,
      outRoot,
      log: message => { if (logs) logs.push(String(message)); },
      getToken: async () => 'dummy-token',
    });
  }
  function snapshotDir(dir) {
    const out = {};
    const walk = (current, prefix) => {
      if (!fs.existsSync(current)) return;
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        const full = path.join(current, entry.name);
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walk(full, rel);
        else out[rel] = fs.readFileSync(full, 'utf8');
      }
    };
    walk(dir, '');
    return out;
  }

  console.log('');
  console.log('=== 10-1. 日別: ページ送り ===');
  {
    const batches = [
      [gscRow(['a'], 1, 1, 1), gscRow(['b'], 1, 1, 1)],
      [gscRow(['c'], 1, 1, 1), gscRow(['d'], 1, 1, 1)],
      [gscRow(['e'], 1, 1, 1)],
    ];
    const starts = [];
    let index = 0;
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body);
      starts.push(body.startRow);
      const rows = batches[index++] || [];
      return { ok: true, status: 200, json: async () => ({ rows }), text: async () => '' };
    };
    const res = await fetcher.queryAll({
      fetchImpl, token: 'dummy-token', property: 'https://mori-zeirishi.net/',
      body: { startDate: '2026-09-01', endDate: '2026-09-28', dimensions: ['query'] },
      label: 'test', log: () => {}, rowLimit: 2, maxPages: 20,
    });
    assert(res.requests === 3 && res.rows.length === 5 && !res.capped, '2・2・1 行なら 3 回で 5 行');
    assert(starts.join(',') === '0,2,4', 'startRow は 0・2・4');

    const stops = [];
    const stopBatches = [[gscRow(['a'], 1, 1, 1), gscRow(['b'], 1, 1, 1)], [gscRow(['c'], 1, 1, 1), gscRow(['d'], 1, 1, 1)], []];
    const stopFetch = async (url, init) => {
      const body = JSON.parse(init.body);
      stops.push(body.startRow);
      const rows = stopBatches[stops.length - 1] || [];
      return { ok: true, status: 200, json: async () => ({ rows }), text: async () => '' };
    };
    const stopRes = await fetcher.queryAll({
      fetchImpl: stopFetch, token: 'dummy-token', property: 'p',
      body: { dimensions: ['query'] }, label: 'stop', log: () => {}, rowLimit: 2, maxPages: 20,
    });
    assert(stopRes.requests === 3 && stopRes.rows.length === 4, '2・2・0 行なら 3 回で止まる');

    let zeroCalls = 0;
    const zeroFetch = async () => {
      zeroCalls++;
      return { ok: true, status: 200, json: async () => ({ rows: [] }), text: async () => '' };
    };
    const zeroRes = await fetcher.queryAll({
      fetchImpl: zeroFetch, token: 'dummy-token', property: 'p',
      body: { dimensions: ['query'] }, label: 'zero', log: () => {}, rowLimit: 2, maxPages: 20,
    });
    assert(zeroCalls === 1 && zeroRes.rows.length === 0, '最初から 0 行なら 1 回で止まる');

    let capCalls = 0;
    const capLogs = [];
    const capFetch = async (url, init) => {
      capCalls++;
      const body = JSON.parse(init.body);
      const rows = [gscRow(['a'], 1, 1, 1), gscRow(['b'], 1, 1, 1)].map(r => ({ ...r, keys: [`q${body.startRow}`] }));
      return { ok: true, status: 200, json: async () => ({ rows }), text: async () => '' };
    };
    const capRes = await fetcher.queryAll({
      fetchImpl: capFetch, token: 'dummy-token', property: 'p',
      body: { dimensions: ['query'] }, label: '上限の試験', log: line => capLogs.push(String(line)),
      rowLimit: 2, maxPages: 3,
    });
    assert(capCalls === 3 && capRes.capped === true && capRes.rows.length === 6, '上限で 3 回のまま止まり capped: true');
    assert(capLogs.some(line => line === '::warning::[gsc] 上限の試験: 6 行で上限に達したため、残りは取っていません'),
      '上限に達したら ::warning:: を出す');

    assert(fetcher.ROW_LIMIT === 25000 && fetcher.MAX_PAGES === 20, 'ROW_LIMIT は 25000、MAX_PAGES は 20');
    const tmp = makeTemp('gsc-default');
    const fake = fakeGsc(weeklyFor);
    await runGsc(fake.fetchImpl, { outRoot: tmp });
    const queryCall = fake.calls.find(call => (call.body.dimensions || []).join(',') === 'query');
    assert(queryCall && queryCall.body.rowLimit === 25000 && queryCall.body.startRow === 0,
      '28 日の問い合わせは rowLimit 25000・startRow 0');
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  console.log('');
  console.log('=== 10-2. 日別: 初回のさかのぼり ===');
  {
    const tmp = makeTemp('gsc-backfill');
    const fake = fakeGsc(body => {
      const dims = (body.dimensions || []).join(',');
      if (dims === 'query,page') return weeklyFor(body);
      if (dims === 'query' || dims === 'page') return weeklyFor(body);
      if (dims === 'date') {
        return [gscRow(['2025-08-21'], 0, 3, 45.67), gscRow(['2026-12-19'], 1, 10, 30.1)];
      }
      if (dims === 'date,page') {
        const rows = [gscRow([body.startDate, 'https://mori-zeirishi.net/blog/x/'], 2, 20, 2.5)];
        if (body.startDate.startsWith('2025-08')) {
          rows.push(gscRow([body.startDate, 'https://mori-zeirishi.net/blog/x/#heading'], 0, 5, 8));
        }
        return rows;
      }
      return [];
    });
    const r = await runGsc(fake.fetchImpl, { outRoot: tmp });
    const siteCall = fake.calls.find(call => (call.body.dimensions || []).join(',') === 'date');
    assert(siteCall && siteCall.body.startDate === '2025-08-21' && siteCall.body.endDate === '2026-12-20',
      'サイト全体は 2025-08-21〜2026-12-20');
    const pageCalls = fake.calls.filter(call => (call.body.dimensions || []).join(',') === 'date,page');
    assert(pageCalls.length === 17, `ページ別は月ごとに 17 回（${pageCalls.length}）`);
    assert(pageCalls[0].body.startDate === '2025-08-21' && pageCalls[0].body.endDate === '2025-08-31'
      && pageCalls[16].body.startDate === '2026-12-01' && pageCalls[16].body.endDate === '2026-12-20',
    '各月の範囲は start〜月末・月初〜end');
    assert(!siteCall.body.dataState && !siteCall.body.type, 'dataState と type は送らない');

    const sitePath = path.join(tmp, 'daily', 'site.json');
    const siteText = fs.readFileSync(sitePath, 'utf8');
    const site = JSON.parse(siteText);
    assert(site.version === 1 && site.timezone === 'America/Los_Angeles' && site.fields.join(',') === 'clicks,impressions,position',
      'site.json の基本項目');
    assert(site.last_fetch.mode === 'backfill' && site.last_fetch.start === '2025-08-21' && site.last_fetch.end === '2026-12-20',
      'last_fetch は backfill の期間');
    assert(site.last_fetch.fragment_rows_skipped === 1 && site.last_fetch.invalid_rows === 0
      && site.last_fetch.site_rows === 2 && site.last_fetch.page_rows === 17,
    '行数の記録（# 付きを 1 行除外）');
    assert(JSON.stringify(site.days['2025-08-21']) === JSON.stringify([0, 3, 45.67])
      && JSON.stringify(site.days['2026-12-19']) === JSON.stringify([1, 10, 30.1]), 'days の値は [クリック, 表示, 順位]');
    assert(site.first_date === '2025-08-21' && site.last_date === '2026-12-19', 'first_date・last_date');
    assert(siteText.includes('    "2025-08-21": [0,3,45.67]'), 'days は 1 日 1 行');
    assert(Object.keys(site.days).join(',') === [...Object.keys(site.days)].sort().join(','), 'days は日付順');

    const augText = fs.readFileSync(path.join(tmp, 'daily', 'pages-2025-08.json'), 'utf8');
    const aug = JSON.parse(augText);
    assert(aug.pages['/blog/x/'] && JSON.stringify(aug.pages['/blog/x/']['2025-08-21']) === JSON.stringify([2, 20, 2.5]),
      'パスのキーが /blog/x/ の形で値が入る');
    assert(!augText.includes('#'), '# 付きの URL は入らない');
    assert(augText.includes('    "/blog/x/": {"2025-08-21":[2,20,2.5]}'), 'pages は 1 ページ 1 行');
    assert(aug.month === '2025-08' && fs.existsSync(path.join(tmp, 'daily', 'pages-2026-12.json')),
      '月ごとのファイルができる');
    const latest = JSON.parse(fs.readFileSync(path.join(tmp, 'latest.json'), 'utf8'));
    assert(latest.daily.status === 'updated' && latest.daily.mode === 'backfill'
      && latest.daily.files.includes('daily/site.json') && latest.daily.files.includes('daily/pages-2025-08.json'),
    'latest.json に daily が入る');
    assert(latest.daily.files.length === 18, '書いたファイルは site.json と 17 か月分');
    assert(r.daily && r.daily.status === 'updated', 'run() の戻り値にも daily が入る');
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  console.log('');
  console.log('=== 10-3. 日別: 2 回目（直近 10 日を取り直す） ===');
  {
    const tmp = makeTemp('gsc-recent');
    const dailyRoot = path.join(tmp, 'daily');
    fs.mkdirSync(dailyRoot, { recursive: true });
    const end = '2026-12-20';
    const lastDate = '2026-12-17';
    const oldDate = '2026-02-23';
    fs.writeFileSync(path.join(dailyRoot, 'site.json'), JSON.stringify({
      version: 1, property: 'https://mori-zeirishi.net/', timezone: 'America/Los_Angeles', note: 'x',
      fields: ['clicks', 'impressions', 'position'], updated_at: '2026-12-01T00:00:00.000Z',
      first_date: oldDate, last_date: lastDate,
      last_fetch: { mode: 'backfill', start: oldDate, end: lastDate },
      days: { [oldDate]: [5, 50, 10], [lastDate]: [7, 70, 7] },
    }), 'utf8');
    fs.writeFileSync(path.join(dailyRoot, 'pages-2026-12.json'), JSON.stringify({
      version: 1, month: '2026-12', fields: ['clicks', 'impressions', 'position'],
      pages: {
        '/a/': { '2026-12-17': [1, 10, 1], '2026-12-01': [2, 20, 2] },
        '/b/': { '2026-12-17': [3, 30, 3], '2026-12-15': [4, 40, 4] },
        '/gone/': { '2026-12-17': [5, 50, 5] },
      },
    }), 'utf8');
    const fake = fakeGsc(body => {
      const dims = (body.dimensions || []).join(',');
      if (dims === 'query' || dims === 'page' || dims === 'query,page') return weeklyFor(body);
      if (dims === 'date') return [gscRow(['2026-12-17'], 8, 80, 6)];
      if (dims === 'date,page') {
        return [
          gscRow(['2026-12-17', 'https://mori-zeirishi.net/b/'], 9, 90, 4),
          gscRow(['2026-12-17', 'https://mori-zeirishi.net/new/'], 1, 5, 12),
        ];
      }
      return [];
    });
    const r = await runGsc(fake.fetchImpl, { outRoot: tmp });
    const siteCall = fake.calls.find(call => (call.body.dimensions || []).join(',') === 'date');
    assert(siteCall.body.startDate === '2026-12-11' && siteCall.body.endDate === end,
      'last_date が 3 日前なら start は end の 9 日前（2026-12-11）');
    const site = JSON.parse(fs.readFileSync(path.join(dailyRoot, 'site.json'), 'utf8'));
    assert(JSON.stringify(site.days[oldDate]) === JSON.stringify([5, 50, 10]), '今回返らない 300 日前の日付は残る');
    assert(JSON.stringify(site.days[lastDate]) === JSON.stringify([8, 80, 6]), '返った日付は新しい値になる');
    assert(site.last_fetch.mode === 'recent', 'mode は recent');
    const pages = JSON.parse(fs.readFileSync(path.join(dailyRoot, 'pages-2026-12.json'), 'utf8')).pages;
    assert(!pages['/a/']['2026-12-17'] && JSON.stringify(pages['/a/']['2026-12-01']) === JSON.stringify([2, 20, 2]),
      '今回出なかったページの日付 D は消え、他の日付は残る');
    assert(JSON.stringify(pages['/b/']['2026-12-17']) === JSON.stringify([9, 90, 4])
      && JSON.stringify(pages['/b/']['2026-12-15']) === JSON.stringify([4, 40, 4]), '同じページの D は新しい値になる');
    assert(pages['/gone/'] === undefined, '日付が空になったページはキーごと消す');
    assert(JSON.stringify(pages['/new/']['2026-12-17']) === JSON.stringify([1, 5, 12]), '新しいページが入る');
    assert(r.daily.status === 'updated' && r.daily.mode === 'recent', 'run() の daily も recent');
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  console.log('');
  console.log('=== 10-4. 日別: 間が空いた場合は last_date の翌日から ===');
  {
    const tmp = makeTemp('gsc-gap');
    const dailyRoot = path.join(tmp, 'daily');
    fs.mkdirSync(dailyRoot, { recursive: true });
    const lastDate = '2026-11-20';
    fs.writeFileSync(path.join(dailyRoot, 'site.json'), JSON.stringify({
      version: 1, property: 'https://mori-zeirishi.net/', timezone: 'America/Los_Angeles', note: 'x',
      fields: ['clicks', 'impressions', 'position'], updated_at: '2026-11-21T00:00:00.000Z',
      first_date: '2025-08-21', last_date: lastDate,
      last_fetch: { mode: 'backfill', start: '2025-08-21', end: lastDate },
      days: { [lastDate]: [1, 10, 5] },
    }), 'utf8');
    const fake = fakeGsc(weeklyFor);
    await runGsc(fake.fetchImpl, { outRoot: tmp });
    const siteCall = fake.calls.find(call => (call.body.dimensions || []).join(',') === 'date');
    assert(siteCall.body.startDate === '2026-11-21' && siteCall.body.endDate === '2026-12-20',
      '30 日前なら start は last_date の翌日');
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  console.log('');
  console.log('=== 10-5. 日別: 壊れたファイルと HTTP 500 でも 28 日は続ける ===');
  {
    const tmp = makeTemp('gsc-broken');
    const dailyRoot = path.join(tmp, 'daily');
    fs.mkdirSync(dailyRoot, { recursive: true });
    fs.writeFileSync(path.join(dailyRoot, 'site.json'), '{broken', 'utf8');
    const before = snapshotDir(dailyRoot);
    const logs = [];
    const fake = fakeGsc(body => {
      const dims = (body.dimensions || []).join(',');
      if (dims === 'date') return [gscRow(['2025-08-21'], 1, 10, 5)];
      if (dims === 'date,page') return [];
      return weeklyFor(body);
    });
    const r = await runGsc(fake.fetchImpl, { outRoot: tmp, logs });
    assert(JSON.stringify(snapshotDir(dailyRoot)) === JSON.stringify(before), '壊れた site.json は 1 バイトも変わらない');
    assert(fs.existsSync(path.join(tmp, '20261221', 'queries.json')), '28 日のファイルは書かれる');
    const latest = JSON.parse(fs.readFileSync(path.join(tmp, 'latest.json'), 'utf8'));
    assert(latest.daily.status === 'failed' && r.daily.status === 'failed', 'latest と戻り値の daily は failed');
    assert(logs.some(line => line.startsWith('::warning::[gsc] 日別の取り込みをしませんでした')),
      '日別の失敗は ::warning:: で出す');
    assert(!logs.join('\n').includes('dummy-token') && !JSON.stringify(latest.daily).includes('dummy-token'),
      '理由にトークンを入れない');
    fs.rmSync(tmp, { recursive: true, force: true });

    const tmp2 = makeTemp('gsc-500');
    const logs2 = [];
    const fake2 = fakeGsc(body => {
      const dims = (body.dimensions || []).join(',');
      if (dims === 'date') return { error: 500, text: 'server error' };
      return weeklyFor(body);
    });
    const r2 = await runGsc(fake2.fetchImpl, { outRoot: tmp2, logs: logs2 });
    assert(r2.daily.status === 'failed' && !fs.existsSync(path.join(tmp2, 'daily')),
      '日別の問い合わせが HTTP 500 なら何も書かない');
    assert(fs.existsSync(path.join(tmp2, '20261221', 'queries.json'))
      && fs.existsSync(path.join(tmp2, 'latest.json')), '28 日のファイルと latest.json は書かれる');
    assert(logs2.some(line => line.includes('HTTP 500')), '失敗の理由に HTTP 500 が入る');
    fs.rmSync(tmp2, { recursive: true, force: true });
  }

  console.log('');
  console.log('=== 10-6. 日別: 形の違う行は捨てて数える ===');
  {
    const tmp = makeTemp('gsc-invalid');
    const fake = fakeGsc(body => {
      const dims = (body.dimensions || []).join(',');
      if (dims === 'date') {
        return [
          gscRow(['きのう'], 1, 1, 1),
          gscRow(['2025-08-20'], 1, 1, 1),
          { keys: ['2025-08-21'], clicks: 'x', impressions: 1, position: 1 },
          gscRow(['2025-08-21'], 1, 1, -1),
        ];
      }
      if (dims === 'date,page') return [];
      return weeklyFor(body);
    });
    const r = await runGsc(fake.fetchImpl, { outRoot: tmp });
    assert(r.daily.status === 'empty' && r.daily.invalid_rows === 4, '全部捨てたら empty・invalid_rows は 4');
    assert(!fs.existsSync(path.join(tmp, 'daily')), '何も残らなければ日別のファイルを書かない');
    const latest = JSON.parse(fs.readFileSync(path.join(tmp, 'latest.json'), 'utf8'));
    assert(latest.daily.status === 'empty', 'latest.json も empty');
    fs.rmSync(tmp, { recursive: true, force: true });

    const tmp2 = makeTemp('gsc-mixed');
    const fake2 = fakeGsc(body => {
      const dims = (body.dimensions || []).join(',');
      if (dims === 'date') return [gscRow(['2025-08-21'], 2, 20, 5), gscRow(['bad'], 1, 1, 1)];
      if (dims === 'date,page') return [];
      return weeklyFor(body);
    });
    const r2 = await runGsc(fake2.fetchImpl, { outRoot: tmp2 });
    assert(r2.daily.status === 'updated' && r2.daily.invalid_rows === 1, '有効な行があれば updated で不正な行は数える');
    const site = JSON.parse(fs.readFileSync(path.join(tmp2, 'daily', 'site.json'), 'utf8'));
    assert(Object.keys(site.days).join(',') === '2025-08-21', '有効な行だけが入る');
    fs.rmSync(tmp2, { recursive: true, force: true });
  }

  console.log('');
  console.log('=== 10-7. 日付を消さない守りと prune ===');
  {
    const store = require(path.join(ROOT, 'scripts/lib/daily-store'));
    let threw = false;
    try {
      store.assertKeepsDates(['2026-01-01', '2026-01-02'], ['2026-01-01'], 'test');
    } catch (error) {
      threw = /残って/.test(error.message);
    }
    assert(threw, 'assertKeepsDates は日付が減ると例外');
    let ok = true;
    try {
      store.assertKeepsDates(['2026-01-01'], ['2026-01-01', '2026-01-02'], 'test');
    } catch (_) {
      ok = false;
    }
    assert(ok, 'assertKeepsDates は残っていれば通る');
    assert(store.addDays('2026-12-20', -9) === '2026-12-11' && store.daysBetween('2026-12-11', '2026-12-20') === 9,
      'addDays・daysBetween は UTC で計算する');
    assert(store.monthsBack('2026-12-20', 16) === '2025-08-21' && store.isYmd('2026-12-20') && !store.isYmd('2026-2-1'),
      'monthsBack・isYmd');

    const tmp = makeTemp('gsc-prune-daily');
    fs.mkdirSync(path.join(tmp, 'daily'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'daily', 'site.json'), '{"keep":true}', 'utf8');
    for (let i = 1; i <= 14; i++) fs.mkdirSync(path.join(tmp, `202601${String(i).padStart(2, '0')}`), { recursive: true });
    fetcher.prune(tmp, 12);
    assert(fs.existsSync(path.join(tmp, 'daily', 'site.json')), 'prune() は daily/ を消さない');
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  console.log('');
  console.log('=== 10-8. 日別: 時間帯を変えても同じ start・end ===');
  {
    const prevTz = process.env.TZ;
    const results = {};
    const temps = [];
    try {
      for (const tz of ['Asia/Tokyo', 'America/Los_Angeles']) {
        process.env.TZ = tz;
        const range = fetcher.dateRange(new Date('2026-12-21T04:00:00.000Z'));
        const tmp = makeTemp('gsc-tz');
        temps.push(tmp);
        const fake = fakeGsc(weeklyFor);
        await runGsc(fake.fetchImpl, { outRoot: tmp });
        const siteCall = fake.calls.find(call => (call.body.dimensions || []).join(',') === 'date');
        results[tz] = {
          range,
          dailyStart: siteCall && siteCall.body.startDate,
          dailyEnd: siteCall && siteCall.body.endDate,
        };
      }
    } finally {
      if (prevTz === undefined) delete process.env.TZ;
      else process.env.TZ = prevTz;
      for (const tmp of temps) fs.rmSync(tmp, { recursive: true, force: true });
    }
    const tokyo = results['Asia/Tokyo'];
    const la = results['America/Los_Angeles'];
    assert(tokyo.range.start === la.range.start && tokyo.range.end === la.range.end,
      'dateRange は時間帯に左右されない');
    assert(tokyo.dailyStart === '2025-08-21' && tokyo.dailyEnd === '2026-12-20'
      && la.dailyStart === tokyo.dailyStart && la.dailyEnd === tokyo.dailyEnd,
    '日別の start・end も時間帯に左右されない');
  }

  console.log('');
  console.log('=== 11. 週次レポート: 冒頭の要約と「直近の変化と点検」（02 R1〜R7） ===');
  {
    const store = require(path.join(ROOT, 'scripts/lib/daily-store'));
    const trends = require(path.join(ROOT, 'scripts/lib/search-trends'));
    const { addDays } = store;
    const L = '2026-12-17';
    const FIRST = addDays(L, -55);
    function fillDays(firstDate, lastDate, fn) {
      const out = {};
      const total = store.daysBetween(firstDate, lastDate);
      for (let i = 0; i <= total; i++) {
        const date = addDays(firstDate, i);
        out[date] = fn(date, i);
      }
      return out;
    }
    function dailyWithPages(siteDays, pageDateValues) {
      const dates = Object.keys(siteDays).sort();
      const pages = {};
      for (const [page, dateMap] of Object.entries(pageDateValues || {})) {
        for (const [date, value] of Object.entries(dateMap || {})) {
          const month = date.slice(0, 7);
          if (!pages[month]) pages[month] = { version: 1, month, fields: ['clicks', 'impressions', 'position'], pages: {} };
          if (!pages[month].pages[page]) pages[month].pages[page] = {};
          pages[month].pages[page][date] = value;
        }
      }
      return {
        site: { version: 1, first_date: dates[0], last_date: dates[dates.length - 1], days: siteDays },
        pages,
      };
    }
    function sectionOf(markdown, heading) {
      const start = markdown.indexOf(`### ${heading}`);
      if (start < 0) return '';
      const rest = markdown.slice(start + heading.length + 4);
      const next = rest.search(/\n### /);
      return next < 0 ? rest : rest.slice(0, next);
    }
    const minimalLatest = {
      fetched_at: '2026-12-21T04:00:00.000Z',
      range: { start: '2026-11-20', end: '2026-12-17' },
      property: 'https://mori-zeirishi.net/',
    };
    const zeroDaily = dailyWithPages(fillDays(FIRST, L, () => [0, 0, 0]), {});

    assert(typeof trends.buildTrendSummaryLines === 'function' && typeof trends.buildTrendSections === 'function'
      && typeof trends.aggregateWindow === 'function' && typeof trends.comparePages === 'function'
      && typeof trends.selectLowCtrPages === 'function' && typeof trends.selectMultiUrlQueries === 'function'
      && typeof trends.compareChanges === 'function', 'search-trends の関数を export する');
    assert(trends.DROP_MIN_PREV_IMPRESSIONS === 20 && trends.LOW_CTR_MAX_POSITION === 8
      && trends.LOW_CTR_MIN_IMPRESSIONS === 50 && trends.LOW_CTR_MAX_CTR === 0.02
      && trends.MULTI_URL_MIN_IMPRESSIONS === 3 && trends.SITELINK_MAX_POSITION === 1.5
      && trends.TREND_WINDOW_DAYS === 28 && trends.BING_DAILY_COMPARE_MIN_DAYS === 56,
    'しきい値の定数を export する');

    // R7-1 (a) 56 日分のサイト全体
    {
      const siteDays = fillDays(FIRST, L, date => (date <= addDays(L, -28)
        ? [2, 10, 10]
        : (date <= addDays(L, -14) ? [4, 20, 4] : [2, 5, 10])));
      const daily = dailyWithPages(siteDays, {});
      const md = reporter.buildReport({ latest: minimalLatest, queries: [], pages: [], daily });
      const section = sectionOf(md, 'サイト全体（直近 28 日と前の 28 日）');
      assert(section.includes('日別データ（米国太平洋時間の暦日）で、最後の確定日 2026-12-17 までの 28 日と、その前の 28 日を比べます。'),
        '(a) 説明の行');
      assert(section.includes('| 指標 | 直近 28 日 | 前の 28 日 | 差 | 増減率 |'), '(a) 表の見出し');
      assert(section.includes('| クリック | 84 | 56 | +28 | +50.0% |'), '(a) クリックの合計・差・増減率');
      assert(section.includes('| 表示 | 350 | 280 | +70 | +25.0% |'), '(a) 表示の合計・差・増減率');
      assert(section.includes('| CTR | 24.0% | 20.0% | +4.0pt | — |'), '(a) CTR の差はポイント');
      assert(section.includes('| 平均順位 | 5.2 | 10.0 | 4.8 位改善 | — |'), '(a) 表示で重み付けした平均順位と改善');
      const lines = md.split('\n');
      assert(lines[6] === '- 直近 28 日（2026-11-20〜2026-12-17、日別）: クリック 84（前の 28 日比 +50.0%）／表示 350（+25.0%）／平均順位 5.2（前 10.0）',
        '要約 7 行目に直近 28 日の数と比');

      const downDays = fillDays(FIRST, L, date => (date <= addDays(L, -28) ? [4, 20, 4] : [2, 10, 10]));
      const down = reporter.buildReport({ latest: minimalLatest, queries: [], pages: [], daily: dailyWithPages(downDays, {}) });
      const downSection = sectionOf(down, 'サイト全体（直近 28 日と前の 28 日）');
      assert(downSection.includes('| クリック | 56 | 112 | −56 | −50.0% |'), '(a) 減った差は − で書く');
      assert(downSection.includes('| 平均順位 | 10.0 | 4.0 | 6.0 位悪化 | — |'), '(a) 順位が大きくなったら悪化');

      const shortStart = addDays(L, -27);
      const shortDays = fillDays(shortStart, L, () => [1, 10, 5]);
      const shortDaily = dailyWithPages(shortDays, {});
      const shortMd = reporter.buildReport({ latest: minimalLatest, queries: [], pages: [], daily: shortDaily });
      const shortSection = sectionOf(shortMd, 'サイト全体（直近 28 日と前の 28 日）');
      assert(shortSection.includes(`前の 28 日はデータが足りません（日別データは ${shortStart} から）`),
        '(a) 前の 28 日が足りないときの文');
      assert(shortSection.includes('直近 28 日: クリック 28 ／ 表示 280 ／ CTR 10.0% ／ 平均順位 5.0'),
        '(a) 足りないときは直近 28 日の数だけ');
      const shortLines = shortMd.split('\n');
      assert(shortLines[6].includes('（前の 28 日はデータ不足）') && shortLines[6].includes('（前 —）'),
        '要約の比は「前の 28 日はデータ不足」');

      const noDaily = reporter.buildReport({ latest: minimalLatest, queries: [], pages: [] });
      assert(sectionOf(noDaily, 'サイト全体（直近 28 日と前の 28 日）')
        .includes('（日別データはまだありません。次の取り込みで最大 16 か月分をさかのぼって取ります）'),
      '(a) 日別データが無いときの文');

      const weird = trends.aggregateWindow({
        '2026-12-17': ['x', -5, -2],
        '2026-12-16': [3, 10, 4],
      }, '2026-12-16', '2026-12-17');
      assert(weird.clicks === 3 && weird.impressions === 10 && weird.position === 4 && weird.days === 2,
        '数でない値・負の数は 0 として扱う');
    }

    // R7-2 (b) 落ちたページ
    {
      const prev = addDays(L, -28);
      const pageData = {
        '/blog/drop-big/': { [prev]: [10, 100, 5], [L]: [2, 90, 6] },
        '/blog/at-threshold/': { [prev]: [4, 20, 5], [L]: [1, 10, 6] },
        '/blog/drop-mid/': { [prev]: [5, 50, 5], [L]: [3, 30, 6] },
        '/blog/tie-a/': { [prev]: [5, 40, 5], [L]: [3, 30, 6] },
        '/blog/tie-b/': { [prev]: [5, 40, 5], [L]: [3, 30, 6] },
        '/blog/drop-small/': { [prev]: [4, 40, 5], [L]: [2, 35, 6] },
        '/blog/below/': { [prev]: [5, 19, 5], [L]: [0, 0, 6] },
        '/blog/no-change/': { [prev]: [5, 50, 5], [L]: [6, 60, 5] },
      };
      for (let i = 1; i <= 5; i++) {
        pageData[`/blog/extra-0${i}/`] = { [prev]: [5, 30, 5], [L]: [4, 25, 6] };
      }
      const daily = dailyWithPages(fillDays(FIRST, L, () => [0, 0, 0]), pageData);
      const md = reporter.buildReport({ latest: minimalLatest, queries: [], pages: [], daily });
      const section = sectionOf(md, '落ちたページ（前の 28 日より減った順、上位 10）');
      assert(section.includes('前の 28 日の表示が 20 回以上で、クリックか表示が減ったページです。'), '(b) 条件の説明');
      assert(section.includes('| ページ | 種別 | クリック 前→今 | 表示 前→今 | 平均順位 前→今 |'), '(b) 表の見出し');
      assert(section.includes('| /blog/drop-big/ | 記事 | 10→2 | 100→90 | 5.0→6.0 |'), '(b) 行の形');
      assert(!section.includes('/blog/below/'), '前の表示 19 回は出ない');
      assert(section.includes('/blog/at-threshold/'), '前の表示 20 回は出る');
      assert(!section.includes('/blog/no-change/'), '減っていないページは出ない');
      const order = ['/blog/drop-big/', '/blog/at-threshold/', '/blog/drop-mid/', '/blog/tie-a/', '/blog/tie-b/', '/blog/drop-small/', '/blog/extra-01/'];
      const positions = order.map(name => section.indexOf(name));
      assert(positions.every((value, index) => value >= 0 && (index === 0 || value > positions[index - 1])),
        '並び: クリックの減少 → 表示の減少 → パスの文字順');
      const rows = section.split('\n').filter(line => line.startsWith('| /blog/'));
      assert(rows.length === 10, `上位 10 で切る（${rows.length} 行）`);
      assert(section.includes('/blog/extra-04/') && !section.includes('/blog/extra-05/'), '11 件目以降は出ない');
      const summaryLine = md.split('\n')[7];
      assert(summaryLine.startsWith('- 落ちたページ: 11 件（最も減ったのは /blog/drop-big/ クリック 10→2、表示 100→90）'),
        '要約 8 行目に落ちたページの数と最も減ったページ');

      const noDropped = reporter.buildReport({ latest: minimalLatest, queries: [], pages: [], daily: zeroDaily });
      assert(sectionOf(noDropped, '落ちたページ（前の 28 日より減った順、上位 10）').includes('（該当なし）'),
        '(b) 該当なし');
      assert(noDropped.split('\n')[7] === '- 落ちたページ: なし', '0 件なら要約は「なし」');
    }

    // R7-3 (c) 上位なのにクリックが少ないページ
    {
      const url = slug => `https://mori-zeirishi.net${slug}`;
      const pages = [
        { page: url('/blog/pos-8/'), impressions: 100, clicks: 1, position: 8.0 },
        { page: url('/blog/pos-81/'), impressions: 100, clicks: 1, position: 8.1 },
        { page: url('/blog/imp-50/'), impressions: 50, clicks: 0, position: 5.0 },
        { page: url('/blog/imp-49/'), impressions: 49, clicks: 0, position: 5.0 },
        { page: url('/blog/ctr-20/'), impressions: 100, clicks: 2, position: 5.0 },
        { page: url('/blog/ctr-199/'), impressions: 10000, clicks: 199, position: 5.0 },
        { page: url('/blog/hash/#x/'), impressions: 100, clicks: 1, position: 5.0 },
        { page: url('/blog/no-query/'), impressions: 60, clicks: 0, position: 7.0 },
      ];
      const queryPages = [
        { query: '語A', page: url('/blog/pos-8/'), impressions: 50, clicks: 1, position: 3 },
        { query: '語B', page: url('/blog/pos-8/'), impressions: 40, clicks: 1, position: 4 },
        { query: '語C', page: url('/blog/pos-8/'), impressions: 30, clicks: 1, position: 5 },
        { query: '語D', page: url('/blog/pos-8/'), impressions: 20, clicks: 0, position: 6 },
        { query: '断片語', page: url('/blog/pos-8/#frag/'), impressions: 999, clicks: 9, position: 2 },
      ];
      const md = reporter.buildReport({ latest: minimalLatest, queries: [], pages, queryPages });
      const section = sectionOf(md, '上位なのにクリックが少ないページ');
      assert(section.includes('平均順位 8.0 位以内・表示 50 回以上で、CTR が 2.0% 未満のページです。題名と説明文（検索結果に出る文）の見直し候補です。'),
        '(c) 条件の説明');
      assert(section.includes('| ページ | 種別 | 表示 | クリック | CTR | 平均順位 | 主な検索語 |'), '(c) 表の見出し');
      assert(section.includes('/blog/pos-8/'), '順位 8.0 は出る');
      assert(!section.includes('/blog/pos-81/'), '順位 8.1 は出ない');
      assert(section.includes('/blog/imp-50/'), '表示 50 回は出る');
      assert(!section.includes('/blog/imp-49/'), '表示 49 回は出ない');
      assert(!section.includes('/blog/ctr-20/'), 'CTR 2.0% ちょうどは出ない');
      assert(section.includes('/blog/ctr-199/'), 'CTR 1.99% は出る');
      assert(!section.includes('/blog/hash/#x/'), '# 付きは出ない');
      const posRow = section.split('\n').find(line => line.startsWith('| https://mori-zeirishi.net/blog/pos-8/ |'));
      assert(posRow && posRow.endsWith('| 記事 | 100 | 1 | 1.0% | 8.0 | 語A、語B、語C |'), '主な検索語は表示の多い順に 3 つ');
      assert(posRow && !posRow.includes('語D') && !posRow.includes('断片語'), '4 つ目と # 付きの語は出さない');
      const noQueryRow = section.split('\n').find(line => line.startsWith('| https://mori-zeirishi.net/blog/no-query/ |'));
      assert(noQueryRow && noQueryRow.endsWith('| （伏せられています） |'), '検索語が無ければ伏せられています');
      assert(!section.includes('NaN'), 'NaN を出さない');
    }

    // R7-4 (d) 同じ検索語で複数の URL
    {
      const qrow = (query, slug, impressions, position) => ({
        query, page: `https://mori-zeirishi.net/blog/${slug}/`, impressions, clicks: 0, position,
      });
      const queryPages = [
        qrow('複数語', 'multi-a', 10, 12), qrow('複数語', 'multi-b', 5, 40),
        qrow('片方2回', 'two-a', 2, 12), qrow('片方2回', 'two-b', 10, 20),
        { query: '断片', page: 'https://mori-zeirishi.net/blog/frag-a/', impressions: 10, clicks: 0, position: 12 },
        { query: '断片', page: 'https://mori-zeirishi.net/blog/frag-a/#x/', impressions: 100, clicks: 0, position: 30 },
        qrow('サイトリンク', 'site-a', 10, 1.0), qrow('サイトリンク', 'site-b', 5, 1.5),
        qrow('サイトリンク外れ', 'out-a', 10, 1.5), qrow('サイトリンク外れ', 'out-b', 5, 1.6),
        qrow('断片混じり', 'mix-a', 10, 10), qrow('断片混じり', 'mix-b', 5, 20),
        { query: '断片混じり', page: 'https://mori-zeirishi.net/blog/mix-c/#x/', impressions: 100, clicks: 0, position: 30 },
      ];
      const md = reporter.buildReport({ latest: minimalLatest, queries: [], pages: [], queryPages });
      const section = sectionOf(md, '同じ検索語で複数の URL が出ている語');
      assert(section.includes('表示 3 回以上の URL が 2 つ以上ある検索語です（全部 1.5 位以内の語はサイトリンクとみて除きます）。どちらを主にするか、統合や内部リンクで寄せるかの候補です。'),
        '(d) 説明の行');
      assert(section.includes('| 検索語 | 表示の合計 | URL の数 | URL（表示・平均順位） |'), '(d) 表の見出し');
      assert(section.includes('| 複数語 | 15 | 2 | /blog/multi-a/（表示 10・12.0 位）、/blog/multi-b/（表示 5・40.0 位） |'),
        '2 つの URL の語と URL 列の形');
      assert(!section.includes('片方2回'), '表示 3 回未満の URL は数えない');
      assert(!/^\| 断片 \|/m.test(section), '# 付きの URL は数えない');
      assert(!/^\| サイトリンク \|/m.test(section), '全部 1.5 位以内の語は出ない');
      assert(/^\| サイトリンク外れ \|/m.test(section), '1.5 位より後ろがあれば出す');
      const mixRow = section.split('\n').find(line => line.startsWith('| 断片混じり |'));
      assert(mixRow && mixRow.includes('| 2 |') && !mixRow.includes('#'), '混じっていても # 付きは数えない');

      const noQueryPages = reporter.buildReport({ latest: minimalLatest, queries: [], pages: [], queryPages: null });
      assert(sectionOf(noQueryPages, '同じ検索語で複数の URL が出ている語').includes('（検索語×ページのデータがありません）'),
        'queryPages が無いときの文');
      const noMatch = reporter.buildReport({ latest: minimalLatest, queries: [], pages: [], queryPages: [qrow('単独', 'only-a', 10, 20)] });
      assert(sectionOf(noMatch, '同じ検索語で複数の URL が出ている語').includes('（該当なし）'), '(d) 該当なし');
    }

    // R7-5 (e) 変更の前後
    {
      const pageData = {
        '/blog/changed/': {
          '2026-11-03': [40, 200, 6],
          '2026-12-01': [999, 9999, 1],
          '2026-12-02': [16, 40, 4],
        },
        '/blog/old/': {
          '2026-11-10': [16, 80, 6],
          '2026-12-02': [8, 24, 6],
        },
      };
      const daily = dailyWithPages(fillDays('2026-09-01', L, () => [0, 0, 0]), pageData);
      const changes = [
        { date: '2026-12-01', page: '/blog/changed/', pr: [746, 750], change: '見直し', merged_from: ['/blog/old/'] },
        { date: '2026-12-07', page: '/blog/ten-days/', pr: [751], change: '10 日だけ' },
        { date: '2026-12-17', page: '/blog/after-zero/', pr: 752, change: '変更日の直後' },
        { date: '2026-09-10', page: '/blog/start-edge/', pr: [755], change: '始まりにかかる' },
        { date: '2026-08-20', page: '/blog/before-zero/', pr: [756], change: '前がゼロ' },
      ];
      const md = reporter.buildReport({ latest: minimalLatest, queries: [], pages: [], daily, changes });
      const section = sectionOf(md, '変更の前後（data/search-console/changes.json）');
      assert(section.includes('変更日（本番に出した日、日本時間）の前 28 日と、翌日から最大 28 日を、ページ別の日別データで比べます。変更日そのものは入れません。日数が違うので 1 日あたりで比べます。季節や他の変更の影響も入るため、目安です。'),
        '(e) 説明 1 行目');
      assert(section.includes('統合した変更は、転送した旧 URL の数も前後とも合算しています。'), '(e) 説明 2 行目');
      assert(section.includes('| 変更日 | PR | ページ | 内容 | 前（日数） | 後（日数） | クリック/日 前→後 | 表示/日 前→後 | 平均順位 前→後 |'), '(e) 表の見出し');
      const row = line => section.split('\n').find(item => item.startsWith(`| ${line} |`));
      const changed = row('2026-12-01');
      assert(changed && changed.includes('| #746・#750 | /blog/changed/ | 見直し | 28 日 | 16 日 | 2.0→1.5 | 10.0→4.0 | 6.0→4.8 |'),
        `前後の窓・merged_from の合算・1 日あたり・PR の書き方（${changed}）`);
      assert(!section.includes('999') && !section.includes('9,999'), '変更日そのものは前後に入れない');
      const tenDays = row('2026-12-07');
      assert(tenDays && tenDays.includes('| 28 日 | 10 日 |'), '後が 10 日しか無いときの日数');
      const afterZero = row('2026-12-17');
      assert(afterZero && afterZero.includes('| 28 日 | まだありません |'), '後が 0 日なら「まだありません」');
      const startEdge = row('2026-09-10');
      assert(startEdge && startEdge.includes('| 9 日 | 28 日 |'), '前の窓が日別データの始まりにかかると 28 未満');
      const beforeZero = row('2026-08-20');
      assert(beforeZero && beforeZero.includes('| データなし | 17 日 |'), '前の日数も 0 なら「データなし」');
      const dates = ['2026-12-17', '2026-12-07', '2026-12-01', '2026-09-10', '2026-08-20'].map(date => section.indexOf(`| ${date} |`));
      assert(dates.every((value, index) => value >= 0 && (index === 0 || value > dates[index - 1])), '変更日の新しい順');

      const weirdMd = reporter.buildReport({
        latest: minimalLatest, queries: [], pages: [], daily,
        changes: [
          { date: '2026-12-01', page: '/blog/ok/', pr: 746, change: '正しい行' },
          { date: '2026-13-40', page: '/blog/bad-date/', pr: [1], change: '日付が悪い' },
          { date: '2026-12-01', page: 'blog/no-slash/', pr: [2], change: 'ページが悪い' },
        ],
      });
      const weirdSection = sectionOf(weirdMd, '変更の前後（data/search-console/changes.json）');
      assert(weirdSection.includes('（形の合わない行を 2 行飛ばしました）'), '形の悪い行を飛ばして数を書く');
      assert(!weirdSection.includes('/blog/bad-date/') && !weirdSection.includes('blog/no-slash'), '飛ばした行は表に出ない');
      assert(weirdMd.split('\n')[8].includes('変更の記録 1 件'), '要約の変更の記録は有効な行の数');

      const emptyMd = reporter.buildReport({ latest: minimalLatest, queries: [], pages: [], daily });
      assert(sectionOf(emptyMd, '変更の前後（data/search-console/changes.json）')
        .includes('（変更の記録はまだありません。data/search-console/changes.json に足します）'), '変更の記録が無いときの文');
      const noDailyMd = reporter.buildReport({ latest: minimalLatest, queries: [], pages: [], daily: null, changes });
      assert(sectionOf(noDailyMd, '変更の前後（data/search-console/changes.json）').includes('（日別データはまだありません）'),
        '日別データが無いときの文');

      const sameDay = trends.compareChanges([
        { date: '2026-12-01', page: '/blog/b/', pr: 1, change: 'b' },
        { date: '2026-12-01', page: '/blog/a/', pr: 1, change: 'a' },
      ], daily);
      assert(sameDay.rows[0].page === '/blog/a/' && sameDay.rows[1].page === '/blog/b/', '同じ変更日ならページの文字順');
    }

    // R7-6 冒頭 12 行
    {
      const latest = { ...minimalLatest, fetched_at: '2026-12-21T04:00:00.000Z' };
      const queries = [{ query: '検索語', impressions: 10, clicks: 1, position: 5 }];
      const pages = [{ page: 'https://mori-zeirishi.net/blog/x/', clicks: 1, impressions: 10, position: 5 }];
      const withDaily = reporter.buildReport({ latest, queries, pages, daily: zeroDaily });
      const lines = withDaily.split('\n');
      assert(lines.slice(0, 6).join('\n') === [
        '# サーチコンソール 週次レポート',
        '',
        '- 取得日時: 2026-12-21T04:00:00.000Z',
        '- 期間: 2026-11-20 〜 2026-12-17（28日）',
        '- プロパティ: https://mori-zeirishi.net/',
        '- 検索語 1 行 ／ ページ 1 行',
      ].join('\n'), '1〜6 行目は今と同じ');
      assert(lines[6].startsWith('- 直近 28 日（') && lines[7].startsWith('- 落ちたページ:') && lines[8].startsWith('- 上位なのにクリックが少ないページ'),
        '7〜9 行目は要約');
      assert(lines[9] === '' && lines[10] === '## 直近の変化と点検' && lines[11] === '', `11 行目が見出し（${lines[10]}）`);
      assert((withDaily.match(/^## 直近の変化と点検$/gm) || []).length === 1, '見出しは 1 つだけ');

      const withoutDaily = reporter.buildReport({ latest, queries, pages });
      const noLines = withoutDaily.split('\n');
      assert(noLines[6] === '- 日別の推移: 日別データはまだありません（次の取り込みで最大 16 か月分をさかのぼって取ります）'
        && noLines[7] === '- 落ちたページ: 日別データ待ち'
        && noLines[8].startsWith('- 上位なのにクリックが少ないページ')
        && noLines[9] === '' && noLines[10] === '## 直近の変化と点検' && noLines[11] === '',
      '日別データが無いときも 12 行の形が崩れない');
    }

    // R7-7 run() が日別・変更を読んで report.md に出す／壊れていても書く
    {
      const tmp = makeTemp('trend-report-run');
      const dir = path.join(tmp, '20261214');
      fs.mkdirSync(path.join(tmp, 'daily'), { recursive: true });
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(tmp, 'latest.json'), JSON.stringify({
        fetched_at: '2026-12-21T04:00:00.000Z',
        range: { start: '2026-11-20', end: '2026-12-17' },
        property: 'https://mori-zeirishi.net/',
        files: { queries: '20261214/queries.json', pages: '20261214/pages.json', 'query-page': '20261214/query-page.json' },
      }), 'utf8');
      fs.writeFileSync(path.join(dir, 'queries.json'), JSON.stringify({ rows: [{ query: '検索語', impressions: 10, clicks: 1, position: 5 }] }), 'utf8');
      fs.writeFileSync(path.join(dir, 'pages.json'), JSON.stringify({ rows: [
        { page: 'https://mori-zeirishi.net/blog/changed/', clicks: 1, impressions: 100, position: 8 },
      ] }), 'utf8');
      fs.writeFileSync(path.join(dir, 'query-page.json'), JSON.stringify({ rows: [
        { query: '検索語', page: 'https://mori-zeirishi.net/blog/changed/', impressions: 100, clicks: 1, position: 8 },
      ] }), 'utf8');
      const siteDays = fillDays(FIRST, L, date => (date <= addDays(L, -28) ? [2, 10, 10] : [4, 20, 4]));
      const daily = dailyWithPages(siteDays, {
        '/blog/changed/': { [addDays(L, -28)]: [10, 100, 5], [L]: [2, 90, 6] },
      });
      fs.writeFileSync(path.join(tmp, 'daily', 'site.json'), JSON.stringify(daily.site), 'utf8');
      for (const [month, file] of Object.entries(daily.pages)) {
        fs.writeFileSync(path.join(tmp, 'daily', `pages-${month}.json`), JSON.stringify(file), 'utf8');
      }
      fs.writeFileSync(path.join(tmp, 'changes.json'), JSON.stringify({ changes: [
        { date: '2026-12-01', page: '/blog/changed/', pr: [746], change: '見直し' },
      ] }), 'utf8');
      const res = reporter.run({ outRoot: tmp, bingRoot: path.join(tmp, 'no-bing'), log: () => {} });
      const report = fs.readFileSync(path.join(tmp, 'report.md'), 'utf8');
      assert(res.status === 'written' && report.includes('## 直近の変化と点検')
        && report.includes('### サイト全体（直近 28 日と前の 28 日）')
        && report.includes('| 変更日 | PR | ページ | 内容 |'), 'run() が daily と changes を読んで新しい節を出す');
      assert(report.includes('| /blog/changed/ | 記事 | 10→2 | 100→90 | 5.0→6.0 |'), 'run() のレポートに落ちたページが出る');

      fs.writeFileSync(path.join(tmp, 'daily', 'site.json'), '{broken', 'utf8');
      const broken = reporter.run({ outRoot: tmp, bingRoot: path.join(tmp, 'no-bing'), log: () => {} });
      const brokenReport = fs.readFileSync(path.join(tmp, 'report.md'), 'utf8');
      assert(broken.status === 'written', 'site.json が壊れていても report.md を書く');
      assert(brokenReport.includes('## 直近の変化と点検') && brokenReport.includes('読めませんでした')
        && brokenReport.includes('site.json'), '読めないファイル名を新しい節に書く');
      assert(brokenReport.includes('## 更新候補（上位 10）'), '壊れていても最後の節まで出る');
      fs.rmSync(tmp, { recursive: true, force: true });
    }

    // R7-8 新しい節の計算が例外を出してもレポートは最後まで出る
    {
      const evil = {};
      Object.defineProperty(evil, 'site', { enumerable: true, get() { throw new Error('trend boom'); } });
      Object.defineProperty(evil, 'pages', { enumerable: true, get() { throw new Error('trend boom'); } });
      const md = reporter.buildReport({
        latest: minimalLatest, queries: [], pages: [], daily: evil,
        changes: [{ date: '2026-12-01', page: '/blog/x/', pr: [1], change: 'x' }],
      });
      assert(md.includes('## 直近の変化と点検'), '例外でも見出しは出る');
      assert(md.includes('（この節を作れませんでした。data/search-console/daily/ と changes.json の中身を確かめてください）'),
        '例外のときは決まった 1 行');
      assert(!md.includes('trend boom') && !md.includes('Error:'), '例外の文は出さない');
      assert(md.includes('## 更新候補（上位 10）'), '後ろの節まで続く');
    }
  }

  // ---------------------------------------------------------------- 01 R1〜R7 試験（R8）
  const r8Store = require(path.join(ROOT, 'scripts/lib/daily-store'));
  const r8Trends = require(path.join(ROOT, 'scripts/lib/search-trends'));
  const r8Latest = {
    fetched_at: '2026-12-21T04:00:00.000Z',
    range: { start: '2026-11-20', end: '2026-12-17' },
    property: 'https://mori-zeirishi.net/',
  };
  const r8L = '2026-12-17';
  const r8First = r8Store.addDays(r8L, -55);
  const r8Prev = r8Store.addDays(r8L, -28);
  const r8SiteDays = {};
  for (let i = 0; i <= r8Store.daysBetween(r8First, r8L); i++) {
    r8SiteDays[r8Store.addDays(r8First, i)] = [0, 0, 0];
  }
  function r8MakeDaily(pageData) {
    const pagesByMonth = {};
    for (const [page, dateMap] of Object.entries(pageData || {})) {
      for (const [date, value] of Object.entries(dateMap || {})) {
        const month = date.slice(0, 7);
        if (!pagesByMonth[month]) pagesByMonth[month] = { version: 1, month, fields: ['clicks', 'impressions', 'position'], pages: {} };
        if (!pagesByMonth[month].pages[page]) pagesByMonth[month].pages[page] = {};
        pagesByMonth[month].pages[page][date] = value;
      }
    }
    const dates = Object.keys(r8SiteDays).sort();
    return {
      site: { version: 1, first_date: dates[0], last_date: dates[dates.length - 1], days: r8SiteDays },
      pages: pagesByMonth,
    };
  }

  console.log('');
  console.log('=== 12-1. # 付きの行の共通部品（R8-1） ===');
  {
    const { isFragmentUrl, dropFragmentRows } = require(path.join(ROOT, 'scripts/lib/gsc-page-rows'));
    const url = 'https://mori-zeirishi.net/blog/sample-painting-guide/';
    const frag = `${url}#%E3%81%BE%E3%81%9A%E7%B5%90%E8%AB%96`;
    assert(isFragmentUrl(frag) === true && isFragmentUrl(url) === false, '文字列に # があれば true・無ければ false');
    assert(isFragmentUrl(null) === false && isFragmentUrl(42) === false && isFragmentUrl(undefined) === false,
      '文字列でなければ false');
    const input = [
      { page: url, clicks: 20, impressions: 922, position: 4.18 },
      { page: frag, clicks: 0, impressions: 24, position: 2.8 },
      { page: `${url}#%E3%81%BE%E3%81%A8%E3%82%81`, clicks: 'x', impressions: '25', position: 3.0 },
      { page: `${url}#%E6%B3%A8%E6%84%8F%E7%82%B9`, clicks: -2, impressions: 10, position: 3.2 },
      { page: null, clicks: 1, impressions: 5, position: 5 },
      { clicks: 1, impressions: 5, position: 5 },
    ];
    const snapshot = JSON.stringify(input);
    const res = dropFragmentRows(input);
    assert(res.rows !== input && res.rows.length === 3, '除いた後の rows は新しい配列（3 行残る）');
    assert(res.dropped.rows === 3 && res.dropped.impressions === 34 && res.dropped.clicks === 0,
      '除いた行数と、0 以上の有限の数だけの表示・クリックの合計');
    assert(JSON.stringify(input) === snapshot, '元の配列と行は変えない');
    assert(res.rows.some(row => row && row.page === null) && res.rows.some(row => row && row.page === undefined),
      'page が文字列でない行は除かない');
    const notArray = { a: 1 };
    const passthrough = dropFragmentRows(notArray);
    assert(passthrough.rows === notArray && passthrough.dropped.rows === 0
      && passthrough.dropped.impressions === 0 && passthrough.dropped.clicks === 0,
      '配列でない入力はそのまま返し、dropped は 0');
    assert(dropFragmentRows(null).rows === null && dropFragmentRows(null).dropped.rows === 0,
      'null でも例外にせずそのまま返す');
  }

  console.log('');
  console.log('=== 12-2. レポートで # 付きの行を除く（R8-2） ===');
  {
    const blog = slug => `https://mori-zeirishi.net/blog/${slug}/`;
    const headings = ['まず結論', '勘定科目の一覧', '仕訳の例', '注意点', 'まとめ'];
    const headingUrl = (slug, i) => `${blog(slug)}#${encodeURIComponent(headings[i % headings.length])}`;
    const painting = 'sample-painting-guide';
    const other = 'sample-second-article';
    const plain = 'sample-plain-article';
    const pages = [
      { page: blog(painting), clicks: 20, impressions: 922, position: 4.18 },
      ...[24, 25, 26, 27, 25].map((impressions, i) => ({
        page: headingUrl(painting, i), clicks: 0, impressions, position: 2.8 + i * 0.2,
      })),
      { page: blog(other), clicks: 5, impressions: 200, position: 7.2 },
      ...[11, 13].map((impressions, i) => ({
        page: headingUrl(other, i), clicks: 0, impressions, position: 3.1 + i * 0.2,
      })),
      { page: blog(plain), clicks: 3, impressions: 100, position: 9.5 },
      { page: 'https://mori-zeirishi.net/services/bookkeeping/', clicks: 10, impressions: 500, position: 3.0 },
    ];
    const queries = [{ query: '塗料 勘定科目', impressions: 50, clicks: 2, ctr: 0.04, position: 4.2 }];
    const queryPages = [
      { query: '塗料 勘定科目', page: blog(painting), impressions: 50, clicks: 2, position: 4.2 },
      { query: '塗料 勘定科目', page: headingUrl(painting, 0), impressions: 6, clicks: 0, position: 3.0 },
      { query: 'ペンキ 勘定科目', page: headingUrl(other, 0), impressions: 4, clicks: 0, position: 3.5 },
    ];
    const bing = {
      latest: {
        fetched_at: '2026-12-21T04:00:00.000Z',
        window: null,
        totals: { impressions: 0, clicks: 0 },
        sections: {},
        files: {},
      },
    };
    const md = reporter.buildReport({ latest: r8Latest, queries, pages, queryPages, bing });
    const kindSection = md.split('## ページ種別ごとの合計')[1].split('## 前回との差分')[0];
    assert(kindSection.includes('| 記事 | 3 | 28 | 1,222 |'),
      'ページ種別ごとの合計の記事は 3 ページ・元の行だけの合計');
    assert(kindSection.includes('| サービス | 1 | 10 | 500 |'), '記事以外の種別も変わらない');
    assert(kindSection.includes('見出しへのリンク（URL に # が付く行）は、同じページの URL と同じ検索結果に並んで出た分の重複なので、このレポートの集計から除いています（今回 ページ別 7 行・表示 151・クリック 0、検索語×ページ 2 行）。'),
      '除いた行の数と表示・クリックの 1 行');
    const pageTop = md.split('## ページ別の上位30（クリック順）')[1].split('## ページ種別ごとの合計')[0];
    assert(!pageTop.includes('#') && !pageTop.includes('%E3') && pageTop.includes(plain),
      'ページ別の上位 30 に # 付きの URL が出ない');
    const lines = md.split('\n');
    assert(lines[5] === '- 検索語 1 行 ／ ページ 11 行', '冒頭 6 行目のページ数は除く前の 11 行');
    assert(md.includes('- 参考: Google（ページ別の合計、2026-11-20〜2026-12-17）表示 1,722 ／ クリック 38'),
      'Bing の節の参考: Google は # 付きを除いた合計');

    const noFragment = reporter.buildReport({
      latest: r8Latest,
      queries,
      pages: [{ page: blog(plain), clicks: 3, impressions: 100, position: 9.5 }],
      queryPages: [{ query: '塗料 勘定科目', page: blog(plain), impressions: 10, clicks: 1, position: 9 }],
    });
    assert(!noFragment.includes('見出しへのリンク（URL に # が付く行）'), '# 付きの行が無いデータではこの行を出さない');
    const zeroPageNote = reporter.buildReport({
      latest: r8Latest,
      queries: [],
      pages: [],
      queryPages: [{ query: '塗料 勘定科目', page: headingUrl(painting, 0), impressions: 6, clicks: 0, position: 3 }],
    });
    assert(zeroPageNote.includes('（今回 ページ別 0 行・表示 0・クリック 0、検索語×ページ 1 行）。'),
      'ページ別 0 行で検索語×ページだけ除いても 0 行と書く');
    const nullQueryNote = reporter.buildReport({
      latest: r8Latest,
      queries: [],
      pages: [{ page: headingUrl(painting, 0), clicks: 0, impressions: 6, position: 3 }],
      queryPages: null,
    });
    assert(nullQueryNote.includes('（今回 ページ別 1 行・表示 6・クリック 0）。')
      && !nullQueryNote.includes('、検索語×ページ'), '検索語×ページが配列でないときはその部分を書かない');
  }

  console.log('');
  console.log('=== 12-3. ページ送り: run() の rowLimit で境目を確かめる（R8-3） ===');
  {
    const tmp = makeTemp('gsc-rowlimit');
    const calls = [];
    const totalsByDims = { query: 1000, page: 999, 'query,page': 1001 };
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body);
      const dims = (body.dimensions || []).join(',');
      const total = totalsByDims[dims];
      const rows = [];
      if (total !== undefined) {
        const start = body.startRow || 0;
        const end = Math.min(total, start + body.rowLimit);
        for (let i = start; i < end; i++) {
          if (dims === 'query') rows.push(gscRow([`検索語${i}`], 1, 10, 5));
          else if (dims === 'page') rows.push(gscRow([`https://mori-zeirishi.net/blog/p-${i}/`], 0, 1, 5));
          else rows.push(gscRow([`検索語${i}`, `https://mori-zeirishi.net/blog/p-${i}/`], 0, 1, 5));
        }
      }
      return { ok: true, status: 200, json: async () => ({ rows }), text: async () => '' };
    };
    const r = await fetcher.run({
      env: { GSC_SERVICE_ACCOUNT_JSON: '{}' },
      now: new Date('2026-12-21T04:00:00.000Z'),
      fetchImpl, outRoot: tmp, log: () => {}, getToken: async () => 'dummy-token', rowLimit: 1000,
    });
    assert(r.status === 'fetched', 'rowLimit 1000 で取り込める');
    const readRows = name => JSON.parse(fs.readFileSync(path.join(tmp, '20261221', `${name}.json`), 'utf8')).rows;
    assert(readRows('queries').length === 1000 && readRows('pages').length === 999
      && readRows('query-page').length === 1001, '保存は検索語 1,000 行・ページ 999 行・検索語×ページ 1,001 行');
    const startsFor = dims => calls.filter(body => (body.dimensions || []).join(',') === dims)
      .map(body => body.startRow).join(',');
    assert(startsFor('query') === '0,1000', `検索語の startRow は 0,1000（${startsFor('query')}）`);
    assert(startsFor('page') === '0', `ページの startRow は 0（${startsFor('page')}）`);
    assert(startsFor('query,page') === '0,1000', `検索語×ページの startRow は 0,1000（${startsFor('query,page')}）`);
    const latest = JSON.parse(fs.readFileSync(path.join(tmp, 'latest.json'), 'utf8'));
    assert(Array.isArray(latest.capped) && latest.capped.length === 0, 'latest.json の capped は空');
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  console.log('');
  console.log('=== 12-4. ページ送り: rowLimit を渡さなければ 1 回 25,000 行（R8-4） ===');
  {
    const tmp = makeTemp('gsc-default-limit');
    const calls = [];
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body);
      const dims = (body.dimensions || []).join(',');
      const rows = [];
      if (dims === 'query' || dims === 'query,page') {
        for (let i = 0; i < 1001; i++) {
          rows.push(dims === 'query'
            ? gscRow([`検索語${i}`], 1, 10, 5)
            : gscRow([`検索語${i}`, `https://mori-zeirishi.net/blog/p-${i}/`], 0, 1, 5));
        }
      }
      return { ok: true, status: 200, json: async () => ({ rows }), text: async () => '' };
    };
    await fetcher.run({
      env: { GSC_SERVICE_ACCOUNT_JSON: '{}' },
      now: new Date('2026-12-21T04:00:00.000Z'),
      fetchImpl, outRoot: tmp, log: () => {}, getToken: async () => 'dummy-token',
    });
    const queryCalls = calls.filter(body => (body.dimensions || []).join(',') === 'query');
    const qpCalls = calls.filter(body => (body.dimensions || []).join(',') === 'query,page');
    assert(queryCalls.length === 1 && qpCalls.length === 1 && queryCalls[0].rowLimit === 25000
      && qpCalls[0].rowLimit === 25000, 'rowLimit を渡さなければ 1 回 25,000 行で各 1 回');
    const readRows = name => JSON.parse(fs.readFileSync(path.join(tmp, '20261221', `${name}.json`), 'utf8')).rows;
    assert(readRows('queries').length === 1001 && readRows('query-page').length === 1001,
      '1,001 行をそのまま保存する');
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  console.log('');
  console.log('=== 12-5. parseRedirectSources（R8-5） ===');
  {
    const toml = [
      '[[redirects]]',
      '  from = "/blog/old-a/"',
      '  to = "/blog/new-a/"',
      '  status = 301',
      '',
      '[[redirects]]',
      '  from = "/blog/default-status/"',
      '  to = "/blog/new-b/"',
      '',
      '[[redirects]]',
      '  from = "/blog/temporary/"',
      '  to = "/blog/new-c/"',
      '  status = 302',
      '',
      '[[redirects]]',
      '  from = "/blog/ok-status/"',
      '  to = "/blog/new-d/"',
      '  status = 200',
      '',
      '[[redirects]]',
      '  from = "/blog/wild/*"',
      '  to = "/blog/:splat"',
      '  status = 301',
      '',
      '[[redirects]]',
      '  from = "/blog/colon/:id"',
      '  to = "/blog/x"',
      '  status = 301',
      '',
      '[[redirects]]',
      '  from = "blog/no-slash/"',
      '  to = "/blog/y"',
      '  status = 301',
      '',
      '[[redirects]]',
      '  from = "/blog/old-a/"',
      '  to = "/blog/new-a/"',
      '  status = 301',
    ].join('\n');
    const parsed = r8Trends.parseRedirectSources(toml);
    assert(Array.isArray(parsed) && parsed.join(',') === '/blog/default-status/,/blog/old-a/',
      `301 と status なしだけを重複なし・文字順で返す（${parsed.join(',')}）`);
    assert(!parsed.includes('/blog/temporary/') && !parsed.includes('/blog/ok-status/')
      && !parsed.includes('/blog/wild/*') && !parsed.includes('/blog/colon/:id')
      && !parsed.includes('blog/no-slash/'), '302・200・*・:・/ で始まらないものは入らない');
    assert(r8Trends.parseRedirectSources(null).length === 0 && r8Trends.parseRedirectSources(42).length === 0
      && r8Trends.parseRedirectSources(undefined).length === 0, '文字列でない入力は []');
  }

  console.log('');
  console.log('=== 12-6. 落ちたページから転送元を除く（R8-6） ===');
  {
    const pageData = {
      '/blog/old-redirected/': { [r8Prev]: [20, 200, 5], [r8L]: [5, 180, 6] },
      '/blog/merged-old/': { [r8Prev]: [10, 100, 5], [r8L]: [2, 90, 6] },
      '/blog/real-drop/': { [r8Prev]: [4, 40, 5], [r8L]: [2, 35, 6] },
    };
    const changes = [{ date: '2026-12-01', page: '/blog/real-drop/', pr: [900], change: '見直し', merged_from: ['/blog/merged-old/'] }];
    const daily = r8MakeDaily(pageData);
    const excludedMd = reporter.buildReport({
      latest: r8Latest, queries: [], pages: [], daily, changes, redirectSources: ['/blog/old-redirected/'],
    });
    const excludedSection = excludedMd.split('### 落ちたページ')[1].split('### 上位なのに')[0];
    assert(!excludedSection.includes('/blog/old-redirected/') && !excludedSection.includes('/blog/merged-old/')
      && excludedSection.includes('/blog/real-drop/'), '節 (b) から転送元 2 つを除き、残りは出す');
    assert(excludedSection.includes('ページです。\n301 で転送した旧 URL は除いています（今回 2 件）。'),
      '条件の説明のすぐ次の行に除いた件数を書く（空行を挟まない）');
    assert(excludedMd.split('\n')[7].startsWith('- 落ちたページ: 1 件（最も減ったのは /blog/real-drop/ クリック 4→2、表示 40→35）'),
      '要約 8 行目も除いた後の数');

    const plainMd = reporter.buildReport({ latest: r8Latest, queries: [], pages: [], daily });
    assert(plainMd.split('\n')[7].startsWith('- 落ちたページ: 3 件（最も減ったのは /blog/old-redirected/')
      && !plainMd.includes('301 で転送した旧 URL は除いています'), 'redirectSources が無ければ今と同じく 3 件');

    const tmp = makeTemp('gsc-redirect-run');
    const dir = path.join(tmp, '20261214');
    fs.mkdirSync(path.join(tmp, 'daily'), { recursive: true });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(tmp, 'latest.json'), JSON.stringify({
      fetched_at: '2026-12-21T04:00:00.000Z',
      range: { start: '2026-11-20', end: '2026-12-17' },
      property: 'https://mori-zeirishi.net/',
      files: { queries: '20261214/queries.json', pages: '20261214/pages.json', 'query-page': '20261214/query-page.json' },
    }), 'utf8');
    fs.writeFileSync(path.join(dir, 'queries.json'), JSON.stringify({ rows: [] }), 'utf8');
    fs.writeFileSync(path.join(dir, 'pages.json'), JSON.stringify({ rows: [] }), 'utf8');
    fs.writeFileSync(path.join(dir, 'query-page.json'), JSON.stringify({ rows: [] }), 'utf8');
    fs.writeFileSync(path.join(tmp, 'daily', 'site.json'), JSON.stringify(daily.site), 'utf8');
    for (const [month, file] of Object.entries(daily.pages)) {
      fs.writeFileSync(path.join(tmp, 'daily', `pages-${month}.json`), JSON.stringify(file), 'utf8');
    }
    fs.writeFileSync(path.join(tmp, 'changes.json'), JSON.stringify({ changes }), 'utf8');
    const tomlPath = path.join(tmp, 'netlify.toml');
    fs.writeFileSync(tomlPath, [
      '[[redirects]]',
      '  from = "/blog/old-redirected/"',
      '  to = "/blog/real-drop/"',
      '  status = 301',
      '',
      '[[redirects]]',
      '  from = "/admin"',
      '  to = "/.netlify/functions/admin-home"',
      '  status = 200',
    ].join('\n'), 'utf8');
    const res = reporter.run({
      outRoot: tmp, bingRoot: path.join(tmp, 'no-bing'), netlifyTomlPath: tomlPath, log: () => {},
    });
    const report = fs.readFileSync(path.join(tmp, 'report.md'), 'utf8');
    assert(res.status === 'written'
      && report.split('\n')[7].startsWith('- 落ちたページ: 1 件（最も減ったのは /blog/real-drop/')
      && report.includes('301 で転送した旧 URL は除いています（今回 2 件）。'),
    'run() が一時の netlifyTomlPath を読んで除く');
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  console.log('');
  console.log('=== 12-7. 要約の件数と表の上限（R8-7） ===');
  {
    const url = slug => `https://mori-zeirishi.net/blog/${slug}/`;
    const lowPages = Array.from({ length: 25 }, (_, i) => ({
      page: url(`low-ctr-${String(i + 1).padStart(2, '0')}`),
      impressions: 100 - i, clicks: 0, position: 5.0,
    }));
    const md = reporter.buildReport({ latest: r8Latest, queries: [], pages: lowPages });
    assert(md.split('\n')[8].includes('上位なのにクリックが少ないページ 25 件'),
      '要約 9 行目は切る前の全 25 件');
    const cSection = md.split('### 上位なのにクリックが少ないページ')[1]
      .split('### 同じ検索語で複数の URL が出ている語')[0];
    const cRows = cSection.split('\n').filter(line => line.startsWith('| https://mori-zeirishi.net/blog/low-ctr-'));
    assert(cRows.length === 20, `(c) の表は 20 行（${cRows.length}）`);
    assert(cSection.includes('（全 25 件のうち、表示の多い順に上位 20 件を出しています）'), '(c) の上限の 1 行');
    const under = reporter.buildReport({ latest: r8Latest, queries: [], pages: lowPages.slice(0, 20) });
    assert(!under.includes('（全 20 件のうち、表示の多い順に上位 20 件を出しています）'),
      '上限以下なら (c) の行を出さない');

    const multiQueryPages = [];
    for (let i = 1; i <= 22; i++) {
      const query = `複数語${String(i).padStart(2, '0')}`;
      multiQueryPages.push({ query, page: url(`multi-${i}-a`), impressions: 100 - i, clicks: 0, position: 10 });
      multiQueryPages.push({ query, page: url(`multi-${i}-b`), impressions: 20, clicks: 0, position: 20 });
    }
    const mdm = reporter.buildReport({ latest: r8Latest, queries: [], pages: [], queryPages: multiQueryPages });
    assert(mdm.split('\n')[8].includes('同じ検索語で複数の URL 22 語'), '要約 9 行目は切る前の全 22 語');
    const dSection = mdm.split('### 同じ検索語で複数の URL が出ている語')[1];
    const dRows = dSection.split('\n').filter(line => /^\| 複数語\d\d \|/.test(line));
    assert(dRows.length === 20, `(d) の表は 20 行（${dRows.length}）`);
    assert(dSection.includes('（全 22 語のうち、表示の合計の多い順に上位 20 語を出しています）'), '(d) の上限の 1 行');
    const underMulti = reporter.buildReport({
      latest: r8Latest, queries: [], pages: [], queryPages: multiQueryPages.slice(0, 40),
    });
    assert(!underMulti.includes('（全 20 語のうち、表示の合計の多い順に上位 20 語を出しています）'),
      '上限以下なら (d) の行を出さない');

    const dropPages = {};
    for (let i = 1; i <= 11; i++) {
      dropPages[`/blog/drop-${String(i).padStart(2, '0')}/`] = { [r8Prev]: [10, 100, 5], [r8L]: [2, 80, 6] };
    }
    const bMd = reporter.buildReport({ latest: r8Latest, queries: [], pages: [], daily: r8MakeDaily(dropPages) });
    const bSection = bMd.split('### 落ちたページ')[1].split('### 上位なのに')[0];
    assert(bSection.includes('（全 11 件のうち、減った順に上位 10 件を出しています）'), '(b) の上限の 1 行');
    const tenDropPages = {};
    for (let i = 1; i <= 10; i++) {
      tenDropPages[`/blog/only-${String(i).padStart(2, '0')}/`] = { [r8Prev]: [10, 100, 5], [r8L]: [2, 80, 6] };
    }
    const underB = reporter.buildReport({
      latest: r8Latest, queries: [], pages: [], daily: r8MakeDaily(tenDropPages),
    });
    assert(!underB.includes('（全 10 件のうち'), '上限以下なら (b) の行を出さない');
  }

  console.log('');
  console.log('=== 結果 ===');
  console.log(`PASS: ${passed} / FAIL: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
})();
