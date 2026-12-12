'use strict';
/**
 * Google 広告タグ（gtag.js）と問い合わせ完了のコンバージョン計測のテスト
 *
 * 検証:
 *   1. 設定ファイルの読み込みと検証（不正は build を止める）
 *   2. 送信完了ページだけを conversion にする描画
 *   3. 描画したスクリプトの実行（本番ホスト・送信完了・LINE クリック）
 *   4. 個人情報を一切渡さないこと
 *   5. <head> への注入位置と二重注入の禁止
 *   6. 実際の静的ページすべてにタグが 1 回だけ入ること
 *   7. build.js の HTML 書き出しが writeGeneratedHtml に一本化されていること
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const matter = require('gray-matter');
const strict = require('assert/strict');
const ROOT = path.join(__dirname, '..', '..', '..');
const {
  loadGoogleAdsConfig,
  validateGoogleAdsConfig,
  renderGoogleAdsTag,
  injectGoogleAdsTag,
  countGoogleAdsTag,
} = require('../google-ads-tag');
const { buildStaticPages, resolvePickupContext } = require('../../build');
const { assignHubMacro } = require('../hub-membership');

const CONFIG_PATH = path.join(ROOT, 'data', 'google-ads.json');
const TAG_ID = 'AW-11052229990';
const CONTACT_LABEL = 'AW-11052229990/4RiCFlfymp4cEObKjpYp';
const LINE_LABEL = 'AW-11052229990/TestLabel_123';
const PROD = 'mori-zeirishi.net';

let passed = 0;
let failed = 0;

function assert(condition, label) {
  if (condition) { passed++; console.log(`  ✓ ${label}`); }
  else { failed++; console.log(`  ✗ ${label}`); }
}

// 例外はその試験の失敗として数え、次の試験へ進む。
function test(label, fn) {
  try {
    fn();
    assert(true, label);
  } catch (error) {
    failed++;
    console.log(`  ✗ ${label}`);
    console.log(`      ${error && error.message ? String(error.message).replace(/\n/g, '\n      ') : error}`);
  }
}

const config = loadGoogleAdsConfig(CONFIG_PATH);
const withLine = validateGoogleAdsConfig({
  tag_id: TAG_ID,
  conversions: { contact_complete: CONTACT_LABEL, line_click: LINE_LABEL },
});
const baseConfig = () => ({
  tag_id: TAG_ID,
  conversions: { contact_complete: CONTACT_LABEL, line_click: '' },
});

// ── 3. 実行用の偽ブラウザ ───────────────────────────────────────
function inlineScript(html) {
  const match = String(html).match(/<script>([\s\S]*?)<\/script>/);
  strict.ok(match, 'インラインのタグスクリプトがある');
  return match[1];
}

function runTag(html, { hostname = PROD, pathname = '/', search = '' } = {}) {
  const listeners = [];
  const sandbox = {
    location: { hostname, pathname, search, origin: `https://${hostname}` },
    document: {
      addEventListener: (type, fn, options) => { listeners.push({ type, fn, options }); },
    },
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(inlineScript(html), sandbox);
  const calls = () => Array.from(sandbox.dataLayer || [], args => Array.from(args));
  const click = target => {
    listeners.filter(item => item.type === 'click').forEach(item => item.fn({ target }));
  };
  return {
    listeners,
    click,
    get calls() { return calls(); },
  };
}

const conversionCalls = calls => calls.filter(args => args[0] === 'event' && args[1] === 'conversion');
const configCall = calls => calls.find(args => args[0] === 'config');
const lineTarget = {
  closest: selector => (selector === 'a[href^="https://lin.ee/"]' ? { href: 'https://lin.ee/u1IDDuS' } : null),
};
const otherLinkTarget = { closest: () => null };

function objectArgsOf(calls) {
  const out = [];
  for (const args of calls) {
    for (const value of args) {
      if (Object.prototype.toString.call(value) === '[object Object]') out.push(value);
    }
  }
  return out;
}

// ── 1. 設定 ────────────────────────────────────────────────────
console.log('=== 1. 設定 ===');
test('実際の data/google-ads.json を読める', () => {
  strict.equal(config.tag_id, TAG_ID);
  strict.equal(config.conversions.contact_complete, CONTACT_LABEL);
  strict.equal(config.conversions.line_click, '');
  strict.ok(Object.isFrozen(config));
  strict.ok(Object.isFrozen(config.conversions));
});

test('tag_id の形が違えばエラー', () => {
  for (const tagId of ['AW-123', 'XW-11052229990', 'AW-1105222999x', 11052229990, undefined]) {
    const bad = baseConfig();
    bad.tag_id = tagId;
    strict.throws(() => validateGoogleAdsConfig(bad), `${String(tagId)} は通さない`);
  }
});

test('別アカウントの ID で始まるラベルはエラー', () => {
  const bad = baseConfig();
  bad.conversions.contact_complete = 'AW-99999999999/abc';
  strict.throws(() => validateGoogleAdsConfig(bad));
});

test('空白・引用符・< を含むラベルはエラー', () => {
  for (const label of [
    ` ${CONTACT_LABEL}`,
    `${CONTACT_LABEL} `,
    'AW-11052229990/a b',
    'AW-11052229990/a"b',
    "AW-11052229990/a'b",
    'AW-11052229990/a<b',
  ]) {
    const bad = baseConfig();
    bad.conversions.contact_complete = label;
    strict.throws(() => validateGoogleAdsConfig(bad), label);
  }
});

test('文字列でない値はエラー', () => {
  for (const value of [123, null, true, { send_to: CONTACT_LABEL }, []]) {
    const bad = baseConfig();
    bad.conversions.line_click = value;
    strict.throws(() => validateGoogleAdsConfig(bad), String(value));
  }
});

test('余分なキー・キー不足・conversions なしはエラー', () => {
  strict.throws(() => validateGoogleAdsConfig({
    tag_id: TAG_ID,
    conversions: { contact_complete: CONTACT_LABEL, line_click: '', extra: '' },
  }));
  strict.throws(() => validateGoogleAdsConfig({
    tag_id: TAG_ID,
    conversions: { contact_complete: CONTACT_LABEL },
  }));
  strict.throws(() => validateGoogleAdsConfig({ tag_id: TAG_ID }));
  strict.throws(() => validateGoogleAdsConfig(null));
});

// ── 2. 描画 ────────────────────────────────────────────────────
console.log('\n=== 2. 描画 ===');
for (const [label, options] of [['/', { pathname: '/' }], ['/contact.html', { pathname: '/contact.html' }], ['pathname なし', {}]]) {
  test(`送信完了以外（${label}）は conversion も page_location も出さない`, () => {
    const html = renderGoogleAdsTag(config, options);
    strict.equal((html.match(/googletagmanager\.com\/gtag\/js\?id=AW-11052229990/g) || []).length, 1);
    strict.ok(!html.includes("'conversion'"));
    strict.ok(!html.includes('page_location'));
    strict.ok(!html.includes('addEventListener'));
    strict.ok(!html.includes('lin.ee'));
  });
}

test('送信完了は contact_complete の conversion を 1 回だけ出す', () => {
  const html = renderGoogleAdsTag(config, { pathname: '/contact-thanks.html' });
  strict.equal((html.match(/'conversion'/g) || []).length, 1);
  strict.ok(html.includes(CONTACT_LABEL));
  strict.ok(html.includes('page_location'));
  strict.ok(!html.includes('addEventListener'));
});

// ── 3. 実行 ────────────────────────────────────────────────────
console.log('\n=== 3. 実行 ===');
const thanksHtml = renderGoogleAdsTag(config, { pathname: '/contact-thanks.html' });
const topHtml = renderGoogleAdsTag(config, { pathname: '/' });

test('本番・送信完了: conversion は 1 回で send_to だけ、page_location に ? と name/email を含まない', () => {
  const result = runTag(thanksHtml, {
    hostname: PROD,
    pathname: '/contact-thanks.html',
    search: '?name=a&email=b%40example.com',
  });
  const conversions = conversionCalls(result.calls);
  strict.equal(conversions.length, 1);
  strict.deepEqual(Object.keys(conversions[0][2]), ['send_to']);
  strict.equal(conversions[0][2].send_to, CONTACT_LABEL);
  const configured = configCall(result.calls);
  strict.ok(configured, 'config が呼ばれる');
  const pageLocation = configured[2].page_location;
  strict.ok(typeof pageLocation === 'string');
  strict.ok(!pageLocation.includes('?'));
  strict.ok(!pageLocation.includes('name'));
  strict.ok(!pageLocation.includes('email'));
});

test('本番・送信完了以外のページ: conversion は 0 回', () => {
  const result = runTag(topHtml, { hostname: PROD, pathname: '/' });
  strict.equal(conversionCalls(result.calls).length, 0);
});

test('本番でないホストでは dataLayer に何も積まない（送信完了ページでも）', () => {
  for (const hostname of ['deploy-preview-1--example.netlify.app', 'localhost']) {
    for (const html of [topHtml, thanksHtml]) {
      const result = runTag(html, { hostname, pathname: '/contact-thanks.html' });
      strict.equal(result.calls.length, 0, hostname);
    }
  }
});

test('本番: 最初の呼び出しはパーソナライズ無効の set で、js・config・event より前、1 回だけ（4 パターン）', () => {
  const expectedSet = ['set', 'allow_ad_personalization_signals', false];
  const variants = [
    { label: '送信完了以外 × line_click 空', html: topHtml, pathname: '/', hasLine: false },
    { label: '送信完了 × line_click 空', html: thanksHtml, pathname: '/contact-thanks.html', hasLine: false },
    { label: '送信完了以外 × line_click あり', html: renderGoogleAdsTag(withLine, { pathname: '/' }), pathname: '/', hasLine: true },
    { label: '送信完了 × line_click あり', html: renderGoogleAdsTag(withLine, { pathname: '/contact-thanks.html' }), pathname: '/contact-thanks.html', hasLine: true },
  ];
  const checkSetFirst = (calls, label) => {
    strict.equal(calls.filter(args => args[0] === 'set').length, 1, `${label}: set は 1 回だけ`);
    strict.deepEqual(calls[0], expectedSet, `${label}: 最初の呼び出しが set`);
    const setIndex = calls.findIndex(args => args[0] === 'set');
    ['js', 'config', 'event'].forEach(kind => {
      const index = calls.findIndex(args => args[0] === kind);
      if (index >= 0) strict.ok(setIndex < index, `${label}: set は ${kind} より前`);
    });
  };
  for (const variant of variants) {
    const result = runTag(variant.html, { hostname: PROD, pathname: variant.pathname });
    checkSetFirst(result.calls, variant.label);
    if (variant.hasLine) {
      result.click(lineTarget);
      const expectedConversions = variant.pathname === '/contact-thanks.html' ? 2 : 1;
      strict.equal(conversionCalls(result.calls).length, expectedConversions, `${variant.label}: クリックで conversion が積まれる`);
      checkSetFirst(result.calls, `${variant.label}（クリック後）`);
    }
  }
});

test('line_click が空: クリックの受け手が 0 で、lin.ee をクリックしても conversion は 0 回', () => {
  const result = runTag(topHtml, { hostname: PROD, pathname: '/' });
  strict.equal(result.listeners.length, 0);
  result.click(lineTarget);
  strict.equal(conversionCalls(result.calls).length, 0);
});

console.log('\n=== 3b. line_click あり ===');
const lineTopHtml = renderGoogleAdsTag(withLine, { pathname: '/' });
const lineThanksHtml = renderGoogleAdsTag(withLine, { pathname: '/contact-thanks.html' });

test('lin.ee へのリンクのクリックで conversion が 1 回だけ、send_to だけを渡す', () => {
  const result = runTag(lineTopHtml, { hostname: PROD, pathname: '/' });
  const clickListeners = result.listeners.filter(item => item.type === 'click');
  strict.equal(clickListeners.length, 1);
  strict.equal(clickListeners[0].options, true);
  result.click(lineTarget);
  const conversions = conversionCalls(result.calls);
  strict.equal(conversions.length, 1);
  strict.deepEqual(Object.keys(conversions[0][2]), ['send_to']);
  strict.equal(conversions[0][2].send_to, LINE_LABEL);
});

test('lin.ee 以外のリンクのクリックでは conversion は 0 回', () => {
  const result = runTag(lineTopHtml, { hostname: PROD, pathname: '/' });
  result.click(otherLinkTarget);
  result.click(null);
  strict.equal(conversionCalls(result.calls).length, 0);
});

test('本番でないホストでは LINE の受け手を登録しない', () => {
  const result = runTag(lineTopHtml, { hostname: 'deploy-preview-1--example.netlify.app', pathname: '/' });
  strict.equal(result.listeners.length, 0);
  result.click(lineTarget);
  strict.equal(conversionCalls(result.calls).length, 0);
});

test('送信完了で LINE をクリックすると、送信完了と LINE の conversion が別々のラベルで積まれる', () => {
  const result = runTag(lineThanksHtml, { hostname: PROD, pathname: '/contact-thanks.html' });
  result.click(lineTarget);
  const conversions = conversionCalls(result.calls);
  strict.equal(conversions.length, 2);
  const sends = conversions.map(args => args[2].send_to).sort();
  strict.deepEqual(sends, [CONTACT_LABEL, LINE_LABEL].sort());
  for (const args of conversions) strict.deepEqual(Object.keys(args[2]), ['send_to']);
});

test('すべての実行で、gtag に渡るオブジェクトのキーは send_to と page_location だけ', () => {
  const allowed = new Set(['send_to', 'page_location']);
  const runs = [
    runTag(topHtml, { hostname: PROD, pathname: '/' }),
    runTag(thanksHtml, { hostname: PROD, pathname: '/contact-thanks.html', search: '?a=b' }),
    runTag(lineTopHtml, { hostname: PROD, pathname: '/' }),
    runTag(lineThanksHtml, { hostname: PROD, pathname: '/contact-thanks.html' }),
    runTag(thanksHtml, { hostname: 'localhost', pathname: '/contact-thanks.html' }),
  ];
  for (const result of runs) {
    result.click(lineTarget);
    for (const object of objectArgsOf(result.calls)) {
      for (const key of Object.keys(object)) strict.ok(allowed.has(key), `想定外のキー: ${key}`);
    }
  }
});

// ── 4. 個人情報を渡さないこと ──────────────────────────────────
console.log('\n=== 4. 個人情報を渡さない ===');
test('どの描画結果にも個人情報・フォーム参照・URL 検索語の文字列が無い', () => {
  const forbidden = [
    'user_data', 'enhanced', 'allow_enhanced_conversions', 'email', 'phone',
    'FormData', 'querySelector', '.value', 'document.forms', 'location.search', 'location.href',
  ];
  const variants = [
    renderGoogleAdsTag(config, { pathname: '/contact-thanks.html' }),
    renderGoogleAdsTag(config, { pathname: '/' }),
    renderGoogleAdsTag(withLine, { pathname: '/contact-thanks.html' }),
    renderGoogleAdsTag(withLine, { pathname: '/' }),
  ];
  for (const html of variants) {
    for (const word of forbidden) strict.ok(!html.includes(word), `含まれてはいけない: ${word}`);
    strict.ok(!html.includes('{{'), 'テンプレート記法 {{ を残さない');
  }
});

// ── 5. 注入 ────────────────────────────────────────────────────
console.log('\n=== 5. 注入 ===');
test('<meta charset> の直後に 1 回だけ入る', () => {
  const html = '<!DOCTYPE html>\n<html lang="ja">\n<head>\n  <meta charset="UTF-8">\n  <title>t</title>\n</head>\n<body>x</body>\n</html>';
  const out = injectGoogleAdsTag(html, config, { pathname: '/' });
  const charsetAt = out.indexOf('<meta charset="UTF-8">');
  const tagAt = out.indexOf('googletagmanager.com/gtag/js');
  strict.ok(charsetAt >= 0 && tagAt > charsetAt);
  strict.ok(tagAt < out.indexOf('<title>'));
  strict.ok(tagAt < out.indexOf('</head>'));
  strict.equal((out.match(/googletagmanager\.com\/gtag\/js/g) || []).length, 1);
  strict.deepEqual(countGoogleAdsTag(out), { total: 1, inHead: 1 });
});

test('<meta charset> が無ければ <head> の開始タグの直後に入る', () => {
  const html = '<html><head><title>x</title></head><body></body></html>';
  const out = injectGoogleAdsTag(html, config);
  const headAt = out.indexOf('<head>');
  const tagAt = out.indexOf('googletagmanager.com/gtag/js');
  strict.ok(headAt >= 0 && tagAt > headAt);
  strict.ok(tagAt < out.indexOf('<title>'));
  strict.deepEqual(countGoogleAdsTag(out), { total: 1, inHead: 1 });
});

test('既にタグがある HTML はエラー', () => {
  const html = '<html><head><meta charset="UTF-8"></head><body>'
    + '<script async src="https://www.googletagmanager.com/gtag/js?id=AW-11052229990"></script>'
    + '</body></html>';
  strict.throws(() => injectGoogleAdsTag(html, config));
});

test('<head> の無い HTML はエラー', () => {
  strict.throws(() => injectGoogleAdsTag('<html><body>x</body></html>', config));
});

test('countGoogleAdsTag は <head> の外のタグを inHead に数えない', () => {
  const html = '<html><head><title>x</title></head><body>'
    + '<script async src="https://www.googletagmanager.com/gtag/js?id=AW-1"></script>'
    + '</body></html>';
  strict.deepEqual(countGoogleAdsTag(html), { total: 1, inHead: 0 });
});

// ── 6. 実際の静的ページ ────────────────────────────────────────
console.log('\n=== 6. 実際の静的ページ ===');
const POSTS_DIR = path.join(ROOT, 'content', 'posts');
const PAGES_DIR = path.join(ROOT, 'templates', 'pages');
const DIR_OUTPUT_PAGES = new Set(['pricing.html', 'area.html']);

function quietly(fn) {
  const originalLog = console.log;
  const originalWarn = console.warn;
  console.log = () => {};
  console.warn = () => {};
  try { return fn(); } finally { console.log = originalLog; console.warn = originalWarn; }
}

function loadPublishedPosts() {
  const now = new Date();
  const posts = fs.readdirSync(POSTS_DIR)
    .filter(file => file.endsWith('.md'))
    .sort()
    .map(file => {
      const { data, content } = matter(fs.readFileSync(path.join(POSTS_DIR, file), 'utf8'));
      return { ...data, _body: content, _file: file };
    })
    .filter(post => post.review_status === 'published' && post.publish_at && new Date(post.publish_at) <= now)
    .sort((a, b) => new Date(b.publish_at) - new Date(a.publish_at));
  assignHubMacro(posts);
  return posts;
}

// build.js の listStaticPages と同じ規則（tools は対象外、services/ の直下だけ拾う）。
function expectedStaticPages() {
  const entries = [];
  for (const name of fs.readdirSync(PAGES_DIR).sort()) {
    const full = path.join(PAGES_DIR, name);
    const stat = fs.statSync(full);
    if (stat.isFile() && name.endsWith('.html')) {
      const base = name.replace(/\.html$/, '');
      if (DIR_OUTPUT_PAGES.has(name)) entries.push({ out: path.join(base, 'index.html') });
      else entries.push({ out: name });
    } else if (stat.isDirectory() && name !== 'tools') {
      for (const sub of fs.readdirSync(full).filter(file => file.endsWith('.html')).sort()) {
        const base = sub.replace(/\.html$/, '');
        entries.push({ out: path.join(name, base, 'index.html') });
      }
    }
  }
  return entries;
}

let staticBuildOk = true;
try {
  const posts = loadPublishedPosts();
  quietly(() => buildStaticPages(posts, resolvePickupContext(posts)));
} catch (error) {
  staticBuildOk = false;
  console.log(String(error.message).slice(0, 800));
}
assert(staticBuildOk, '静的ページをビルドできる');

test('生成した全ページでタグが <head> の中にちょうど 1 回、contact_complete は送信完了だけ', () => {
  const pages = expectedStaticPages();
  strict.ok(pages.length >= 10, `静的ページ数: ${pages.length}`);
  const withContactLabel = [];
  for (const entry of pages) {
    const file = path.join(ROOT, entry.out);
    strict.ok(fs.existsSync(file), `${entry.out} が生成される`);
    const html = fs.readFileSync(file, 'utf8');
    const counts = countGoogleAdsTag(html);
    strict.equal(counts.total, 1, `${entry.out}: タグは 1 回`);
    strict.equal(counts.inHead, 1, `${entry.out}: タグは <head> の中`);
    if (html.includes(CONTACT_LABEL)) withContactLabel.push(entry.out.replace(/\\/g, '/'));
  }
  strict.deepEqual(withContactLabel, ['contact-thanks.html']);
});

test('contact.html に LINE リンクはあるが、line_click が空なので conversion の処理は出ない', () => {
  const html = fs.readFileSync(path.join(ROOT, 'contact.html'), 'utf8');
  strict.ok(html.includes('https://lin.ee/'));
  strict.ok(!html.includes('a[href^="https://lin.ee/"]'));
  strict.ok(!html.includes("'conversion'"));
});

// ── 7. 書き出しの一本化 ────────────────────────────────────────
console.log('\n=== 7. 書き出しの一本化 ===');
test('build.js の fs.writeFileSync は writeGeneratedHtml と解析用ファイルだけ', () => {
  const source = fs.readFileSync(path.join(ROOT, 'scripts', 'build.js'), 'utf8');
  const lines = source.split(/\r?\n/);
  const start = lines.findIndex(line => /function writeGeneratedHtml\s*\(/.test(line));
  strict.ok(start >= 0, 'writeGeneratedHtml がある');
  let end = -1;
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i] === '}') { end = i; break; }
  }
  strict.ok(end > start, 'writeGeneratedHtml の終わりが見つかる');
  const offenders = [];
  let inHelper = 0;
  lines.forEach((line, index) => {
    if (!line.includes('fs.writeFileSync(')) return;
    const inside = index > start && index < end;
    const allowed = inside
      || /analytics-page-map\.json/.test(line)
      || /sitemap\.xml/.test(line)
      || /robots\.txt/.test(line);
    if (inside) inHelper++;
    if (!allowed) offenders.push(index + 1);
  });
  strict.ok(inHelper === 1, 'writeGeneratedHtml の中で 1 回だけ書く');
  strict.deepEqual(offenders, [], `HTML は writeGeneratedHtml で書く（該当行: ${offenders.join(', ')}）`);
});

console.log('\n=== 結果 ===');
console.log(`PASS: ${passed} / FAIL: ${failed}`);
process.exit(failed > 0 ? 1 : 0);
