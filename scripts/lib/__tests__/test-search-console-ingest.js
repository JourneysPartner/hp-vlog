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
  console.log('=== 結果 ===');
  console.log(`PASS: ${passed} / FAIL: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
})();
