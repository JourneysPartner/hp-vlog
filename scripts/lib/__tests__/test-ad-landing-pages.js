'use strict';
/**
 * 広告用ランディングページ（eBay輸出の還付 / ネット販売・副業の確定申告）
 *
 * 生成物とテンプレートを対象に、noindex・canonical・サイトマップ、
 * 料金表記・連絡手段・表現の安全ルールを確認する（冒頭でビルドを実行する）。
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { hasRobotsNoindex } = require('../../build');

const ROOT = path.join(__dirname, '..', '..', '..');
const normalizeLf = (value) => String(value || '').replace(/\r\n?/g, '\n');
const read = (rel) => normalizeLf(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

let passed = 0;
let failed = 0;
function assert(cond, label) {
  if (cond) { passed++; console.log(`  ✓ ${label}`); }
  else { failed++; console.log(`  ✗ ${label}`); }
}

const PAGES = {
  'ebay-export-refund': {
    template: 'templates/pages/lp/ebay-export-refund.html',
    output: 'lp/ebay-export-refund/index.html',
  },
  'online-seller-tax-return': {
    template: 'templates/pages/lp/online-seller-tax-return.html',
    output: 'lp/online-seller-tax-return/index.html',
  },
};
const SLUGS = Object.keys(PAGES);
const INTAKE_DEC = '年内受付締め切りは12月25日まで';
const INTAKE_JAN = '令和8年分の確定申告：新規の受付は 2/10 まで。件数に限りがあります。';
const INTAKE_TEXTS = [INTAKE_DEC, INTAKE_JAN];
const BAND_HTML = '<p class="lp-intake-notice" id="lp-intake" hidden></p>';
const ACCOUNTANT_HEADING = '<h2 class="lp-heading">担当する税理士</h2>';
const ACCOUNTANT_TEXT = '担当する税理士 毛利 順活（もうり よしいく） 税理士 ／ 毛利順活税理士事務所 代表 国税局で法人税・所得税・消費税・相続税など主要な税目を 20 年余り担当し、税理士として独立。ネット販売・個人事業主・相続の税務を全国オンラインで支援しています。';
const ACCOUNTANT = '近畿税理士会所属 税理士 毛利順活';
const LINE_URL = 'https://lin.ee/u1IDDuS';
const FLOW = ['お問い合わせ（フォーム・LINE・電話）', '30 分の無料オンライン面談', 'お見積り', 'ご契約', '資料の受け渡し'];
const PRICE_NOTE = '表示はすべて税込です。事業の規模や取引の件数で変わるため、目安としてご覧ください。正式な金額は無料相談のあとにお見積りでご提示します。';
const PRICING_HEADERS = {
  'ebay-export-refund': ['eBay輸出の消費税還付', '確定申告（個人・単発）', '記帳代行のみ'],
  'online-seller-tax-return': ['確定申告（個人・単発）', '記帳代行のみ'],
};
const ABOUT_HEADERS = ['決算・確定申告', '記帳代行'];
const FORBIDDEN = [
  '必ず', '確実', '最大', '最安', 'No.1', 'ナンバーワン', '日本一', '専門', '特化', '最適',
  '豊富', '得意', '強い', '他の税理士', '他社', '還付金を受け取れます', '戻ります', '届出',
  '年内', '12月31日', '12/31',
];
const SECRET_RE = /AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{30,}/;

// 実行環境が時間帯（TZ）の切り替えに対応していないときは、子のプロセスで同じ確認を行う
// （この分岐はビルドより前に置く。子はビルドをせず、生成物を読んで結果だけを JSON で返す）
if (process.argv.indexOf('--band-cases') >= 0) {
  const flagAt = process.argv.indexOf('--band-cases');
  const zone = process.argv[flagAt + 1] || '';
  const source = bandScript(read(PAGES['online-seller-tax-return'].output)) || '';
  process.stdout.write(JSON.stringify(collectBandResults(zone, source)) + '\n');
  return;
}

function normaliseWs(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function jsonLd(html) {
  const values = [];
  const re = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g;
  let match;
  while ((match = re.exec(html)) !== null) {
    try { values.push(JSON.parse(match[1])); } catch (_) { values.push({ __invalid: true }); }
  }
  return values;
}

function listFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? listFiles(full) : [full];
  });
}

function openingTag(tableHtml) {
  const match = String(tableHtml || '').match(/^<table\b[^>]*>/i);
  return match ? match[0] : '';
}

function tablesWithClass(html, className) {
  const classRe = new RegExp(`class="[^"]*\\b${className}\\b[^"]*"`, 'i');
  return (html.match(/<table\b[^>]*>[\s\S]*?<\/table>/gi) || [])
    .filter(table => classRe.test(openingTag(table)));
}

function tbodyRows(tableHtml) {
  const tbody = String(tableHtml || '').match(/<tbody\b[^>]*>([\s\S]*?)<\/tbody>/i);
  return tbody ? (tbody[1].match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) || []).map(normaliseWs) : [];
}

function rowHeader(row) {
  const th = String(row || '').match(/<th\b[^>]*>([\s\S]*?)<\/th>/i);
  return th ? normaliseWs(th[1].replace(/<[^>]+>/g, '')) : '';
}

function priceFactors(template) {
  const index = template.indexOf('料金が決まる要素');
  if (index < 0) return [];
  const list = template.slice(index).match(/<ul\b[^>]*>([\s\S]*?)<\/ul>/i);
  return list ? [...list[1].matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map(m => normaliseWs(m[1])) : [];
}

function listItemTexts(html) {
  return [...String(html || '').matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map(match => normaliseWs(match[1]));
}

// 最初の画面などの節の中身（広告用ページの節には入れ子の <section> が無い）
function sectionById(html, id) {
  const re = new RegExp(`<section\\b[^>]*\\bid="${id}"[^>]*>([\\s\\S]*?)<\\/section>`, 'i');
  const match = String(html || '').match(re);
  return match ? match[1] : '';
}

function anchors(html) {
  return [...String(html || '').matchAll(/<a\b[^>]*>[\s\S]*?<\/a>/gi)].map(match => match[0]);
}

function textOf(html) {
  return normaliseWs(String(html || '').replace(/<[^>]+>/g, ''));
}

console.log('=== 0. ビルド ===');
{
  let ok = true;
  try {
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build.js')], { cwd: ROOT, stdio: ['ignore', 'ignore', 'pipe'] });
  } catch (e) {
    ok = false;
    console.log(String(e.stderr || e.message).slice(0, 600));
  }
  assert(ok, 'ビルドが成功する');
}

console.log('');
console.log('=== 1. 生成 ===');
for (const slug of SLUGS) {
  const { output } = PAGES[slug];
  assert(fs.existsSync(path.join(ROOT, output)), `${slug}: 生成物 ${output} がある`);
}
for (const slug of SLUGS) {
  const html = read(PAGES[slug].output);
  assert(!html.includes('{{'), `${slug}: 未置換の {{ が残っていない`);
}

console.log('');
console.log('=== 2. noindex / canonical / サイトマップ / 構造化データ ===');
for (const slug of SLUGS) {
  const html = read(PAGES[slug].output);
  const count = html.split('<meta name="robots" content="noindex">').length - 1;
  assert(count === 1, `${slug}: noindex の meta がちょうど1つ`);
}
for (const slug of SLUGS) {
  const html = read(PAGES[slug].output);
  assert(!html.includes('rel="canonical"'), `${slug}: canonical が無い`);
}
{
  const sitemap = read('sitemap.xml');
  assert(!sitemap.includes('/lp/'), 'sitemap.xml に /lp/ が無い');
}
{
  const sitemap = read('sitemap.xml');
  assert(
    sitemap.includes('https://mori-zeirishi.net/services/ebay-export/') &&
      sitemap.includes('https://mori-zeirishi.net/pricing/') &&
      !sitemap.includes('contact-thanks'),
    'sitemap.xml は既存の URL を保ち、contact-thanks を含まない'
  );
}
{
  const thanks = read('contact-thanks.html');
  const ebayService = read('services/ebay-export/index.html');
  const pricing = read('pricing/index.html');
  assert(
    !thanks.includes('rel="canonical"') &&
      (ebayService.match(/rel="canonical"/g) || []).length === 1 &&
      (pricing.match(/rel="canonical"/g) || []).length === 1,
    'canonical の有無は contact-thanks（なし）・services/ebay-export・pricing（各1つ）のまま'
  );
}
for (const slug of SLUGS) {
  const html = read(PAGES[slug].output);
  const service = jsonLd(html).find(item => item && item['@type'] === 'Service');
  assert(!service, `${slug}: Service の構造化データが無い`);
}
{
  const map = JSON.parse(read('analytics-page-map.json'));
  assert(SLUGS.every(slug => typeof map[`/lp/${slug}/`] === 'string'), 'analytics-page-map.json に /lp/ の2ページがある');
}
{
  assert(hasRobotsNoindex('<meta name="robots" content="noindex">') === true, 'hasRobotsNoindex: contact-thanks 型の noindex は true');
  assert(hasRobotsNoindex('<meta name="robots" content="noindex, nofollow">') === true, 'hasRobotsNoindex: noindex, nofollow は true');
  assert(hasRobotsNoindex('<meta name="robots" content="index, follow">') === false, 'hasRobotsNoindex: index, follow は false');
  assert(hasRobotsNoindex('<html><head><title>no robots</title></head></html>') === false, 'hasRobotsNoindex: robots meta が無ければ false');
  assert(hasRobotsNoindex(read('templates/pages/contact-thanks.html')) === true, 'hasRobotsNoindex: contact-thanks.html は true');
  assert(hasRobotsNoindex(read('templates/pages/pricing.html')) === false, 'hasRobotsNoindex: pricing.html は false');
}

console.log('');
console.log('=== 3. 受付案内（online-seller のみ） ===');
{
  const files = listFiles(path.join(ROOT, 'templates')).map(full => ({
    rel: path.relative(ROOT, full).replace(/\\/g, '/'),
    text: normalizeLf(fs.readFileSync(full, 'utf8')),
  }));
  const failures = [];
  for (const intake of INTAKE_TEXTS) {
    const hits = files
      .map(file => ({ rel: file.rel, count: file.text.split(intake).length - 1 }))
      .filter(file => file.count > 0);
    const total = hits.reduce((sum, file) => sum + file.count, 0);
    if (!(total === 1 && hits.length === 1 && hits[0].rel === PAGES['online-seller-tax-return'].template)) {
      failures.push(`${intake}（${hits.map(file => `${file.rel} ×${file.count}`).join(', ') || 'なし'}）`);
    }
  }
  assert(
    failures.length === 0,
    `templates/ 全体で受付の 2 つの文はそれぞれ online-seller のテンプレートの 1 か所だけ（${failures.join('; ') || '2 つとも一致'}）`
  );
}
{
  const seller = read(PAGES['online-seller-tax-return'].output);
  const failures = INTAKE_TEXTS.filter(intake => seller.split(intake).length - 1 !== 1);
  assert(failures.length === 0, `online-seller: 生成物に受付の 2 つの文が1回ずつ${failures.length ? '（' + failures.join(', ') + '）' : ''}`);
}
{
  const ebay = read(PAGES['ebay-export-refund'].output);
  const found = INTAKE_TEXTS.filter(intake => ebay.includes(intake));
  assert(
    found.length === 0 && !ebay.includes('2/10') && !ebay.includes('12月25日') && !ebay.includes('lp-intake') && !ebay.includes('data-lp-intake'),
    `ebay: 受付の帯も文も 2/10 も無い${found.length ? '（' + found.join(', ') + '）' : ''}`
  );
}
{
  const template = read(PAGES['online-seller-tax-return'].template);
  const markerCount = template.split('lp-intake-notice').length - 1;
  const elementCount = template.split(BAND_HTML).length - 1;
  const withCount = INTAKE_TEXTS.filter(intake => /\d+\s*(件|名|人|社|枠)/.test(intake) || intake.includes('残り'));
  assert(
    markerCount === 1 && elementCount === 1 && withCount.length === 0,
    `online-seller: lp-intake-notice は空で隠れた1要素で、文に件数を書いていない${withCount.length ? '（' + withCount.join(', ') + '）' : ''}`
  );
}

console.log('');
console.log('=== 4. 税理士の表示 ===');
for (const slug of SLUGS) {
  const html = read(PAGES[slug].output);
  assert(html.split(ACCOUNTANT).length - 1 === 1, `${slug}: 税理士の表示が1回`);
}

console.log('');
console.log('=== 5. 連絡手段と進め方 ===');
for (const slug of SLUGS) {
  const html = read(PAGES[slug].output);
  const lineLinks = (html.match(/<a\b[^>]*>/gi) || []).filter(tag => /href="[^"]*lin\.ee[^"]*"/i.test(tag));
  assert(
    lineLinks.length >= 2 && lineLinks.every(tag => tag.includes(`href="${LINE_URL}"`) && /\sdata-track="line"/.test(tag)),
    `${slug}: lin.ee のリンクは2つ以上あり、すべて ${LINE_URL} と data-track="line"`
  );
}
for (const slug of SLUGS) {
  const html = read(PAGES[slug].output);
  assert((html.match(/<a\b[^>]*href="\/contact\.html"[^>]*>/gi) || []).length >= 1, `${slug}: /contact.html へのリンクがある`);
}
for (const slug of SLUGS) {
  const html = read(PAGES[slug].output);
  const positions = FLOW.map(label => html.indexOf(`<h4>${label}</h4>`));
  assert(
    positions.every(pos => pos >= 0) && positions.every((pos, i) => i === 0 || positions[i - 1] < pos),
    `${slug}: 進め方の5段階が指定の順序で入る`
  );
}

console.log('');
console.log('=== 6. 料金（pricing.html と一致） ===');
const pricingSrc = read('templates/pages/pricing.html');
const pricingRows = tbodyRows(tablesWithClass(pricingSrc, 'pricing-table')[0] || '');
const pricingAboutRows = tbodyRows(tablesWithClass(pricingSrc, 'about-table')[0] || '');
const pricingListItems = new Set(
  [...pricingSrc.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map(match => normaliseWs(match[1]))
);
for (const slug of SLUGS) {
  const template = read(PAGES[slug].template);
  const rows = tbodyRows(tablesWithClass(template, 'pricing-table')[0] || '');
  const headers = rows.map(rowHeader);
  const expected = PRICING_HEADERS[slug];
  assert(
    rows.length > 0 && expected.every(header => headers.includes(header)) && rows.every(row => pricingRows.includes(row)),
    `${slug}: 料金表の行（${expected.join('・')}）が pricing.html と一致`
  );
}
{
  const template = read(PAGES['online-seller-tax-return'].template);
  const table = tablesWithClass(template, 'about-table').find(block => !/\bpricing-table\b/.test(openingTag(block)));
  const rows = tbodyRows(table || '');
  const headers = rows.map(rowHeader);
  assert(
    rows.length > 0 && ABOUT_HEADERS.every(header => headers.includes(header)) && rows.every(row => pricingAboutRows.includes(row)),
    'online-seller: 料金に含まれるものの行が pricing.html と一致'
  );
}
for (const slug of SLUGS) {
  const template = read(PAGES[slug].template);
  assert(template.includes(PRICE_NOTE) && pricingSrc.includes(PRICE_NOTE), `${slug}: 税込の注記が pricing.html と同じ`);
}
for (const slug of SLUGS) {
  const template = read(PAGES[slug].template);
  const factors = priceFactors(template);
  assert(
    factors.length > 0 && factors.every(item => pricingListItems.has(item)),
    `${slug}: 料金が決まる要素が pricing.html と一致`
  );
}
const pricingQuoteItems = listItemTexts(pricingSrc).filter(item => item.startsWith('表にないご依頼'));
const pricingQuote = pricingQuoteItems.length === 1 ? pricingQuoteItems[0] : '';
for (const slug of SLUGS) {
  const template = read(PAGES[slug].template);
  const quoteItems = listItemTexts(template).filter(item => item.startsWith('表にないご依頼'));
  assert(
    pricingQuoteItems.length === 1 && quoteItems.length === 1 && quoteItems[0] === pricingQuote,
    `${slug}: 表にないご依頼の見積りの文が pricing.html と同じ`
  );
}
for (const slug of SLUGS) {
  const template = read(PAGES[slug].template);
  assert(!template.includes('顧問'), `${slug}: 顧問の語を含まない`);
}

console.log('');
console.log('=== 7. 表現の安全 ===');
for (const slug of SLUGS) {
  let template = read(PAGES[slug].template);
  const bad = [];
  if (slug === 'online-seller-tax-return') {
    // 受付の帯の 1 つ目の文だけは「年内」を許す（脚本の予定表の 1 か所）
    const allowed = `'${INTAKE_DEC}'`;
    const allowedCount = template.split(allowed).length - 1;
    const rest = allowedCount === 1 ? template.replace(allowed, '') : template;
    const removed = allowedCount === 1 && rest !== template;
    if (!(allowedCount === 1 && removed)) bad.push('受付の帯の 1 つ目の文の形');
    template = removed ? rest : template;
  }
  const found = FORBIDDEN.filter(word => template.includes(word));
  assert(
    found.length === 0 && bad.length === 0,
    slug === 'online-seller-tax-return'
      ? `online-seller-tax-return: 禁止表現が無い（受付の帯の 1 つ目の文だけ「年内」を許す）${found.length ? '（' + found.join(', ') + '）' : ''}${bad.length ? '（' + bad.join(', ') + '）' : ''}`
      : `${slug}: 禁止表現が無い${found.length ? '（' + found.join(', ') + '）' : ''}`
  );
}
{
  const seller = read(PAGES['online-seller-tax-return'].output);
  const ebay = read(PAGES['ebay-export-refund'].output);
  const blocks = [...seller.matchAll(/<script data-lp-intake>([\s\S]*?)<\/script>/g)].map(match => match[1]);
  const total = seller.split('年内').length - 1;
  const inside = blocks.reduce((sum, block) => sum + block.split('年内').length - 1, 0);
  assert(
    total === 1 && blocks.length === 1 && inside === 1 && ebay.split('年内').length - 1 === 0,
    `「年内」は online-seller の受付の帯の脚本の 1 回だけ（online-seller ${total} 回 / 脚本の中 ${inside} 回 / ebay ${ebay.split('年内').length - 1} 回）`
  );
}
for (const slug of SLUGS) {
  const html = read(PAGES[slug].output);
  assert(!SECRET_RE.test(html), `${slug}: 生成物に鍵らしき文字列が無い`);
}

console.log('');
console.log('=== 8. 広告用ページの作り（最初の画面・固定バー・ボタン） ===');
const FV_PRICE_ROWS = {
  'ebay-export-refund': ['eBay輸出の消費税還付'],
  'online-seller-tax-return': ['確定申告（個人・単発）', '記帳代行のみ'],
};
const CROSSLINKS = {
  'ebay-export-refund': '/lp/online-seller-tax-return/',
  'online-seller-tax-return': '/lp/ebay-export-refund/',
};

// 担当する税理士の section を、見出しの前の最後の <section から見出しの後の最初の </section> までとして取り出す
function accountantSection(html) {
  const source = String(html || '');
  const headingAt = source.indexOf(ACCOUNTANT_HEADING);
  if (headingAt < 0) return null;
  const openAt = source.lastIndexOf('<section', headingAt);
  const closeAt = source.indexOf('</section>', headingAt + ACCOUNTANT_HEADING.length);
  if (openAt < 0 || closeAt < 0) return null;
  const end = closeAt + '</section>'.length;
  return { start: openAt, end, html: source.slice(openAt, end) };
}

// 担当する税理士の欄が、もう 1 枚へのリンクの下・フッターの直前にあることを確かめる（壊れた並びも見逃さない）
function checkAccountantOrder(html, crossTarget) {
  const failures = [];
  const source = String(html || '');
  const headingCount = source.split(ACCOUNTANT_HEADING).length - 1;
  if (headingCount !== 1) failures.push(`担当する税理士の見出しが 1 か所ではない（${headingCount} か所）`);
  const section = accountantSection(source);
  if (!section) {
    failures.push('担当する税理士の section が見つからない');
    return { ok: false, failures };
  }
  const opening = (section.html.match(/^<section\b[^>]*>/i) || [''])[0];
  if (opening !== '<section class="lp-section bg-gray">') {
    failures.push(`担当する税理士の section の開始タグが <section class="lp-section bg-gray"> ではない（${opening}）`);
  }
  const crossMatches = [...source.matchAll(/<div class="lp-crosslink">\s*<div class="container">\s*<p>[\s\S]*?<\/p>\s*<\/div>\s*<\/div>/g)];
  if (crossMatches.length !== 1) {
    failures.push(`もう 1 枚へのリンクのまとまりが 1 つではない（${crossMatches.length} 個）`);
  }
  const cross = crossMatches.length === 1 ? crossMatches[0] : null;
  const crossStart = cross ? cross.index : -1;
  const crossEnd = cross ? cross.index + cross[0].length : -1;
  if (cross) {
    const paragraph = (cross[0].match(/<p>([\s\S]*?)<\/p>/) || ['', ''])[1];
    if (!crossTarget || paragraph.indexOf(`href="${crossTarget}"`) < 0) {
      failures.push(`もう 1 枚へのリンクに href="${crossTarget}" が無い`);
    }
  }
  const contactAt = source.search(/<section\b[^>]*\bid="lp-contact"/i);
  if (contactAt < 0) {
    failures.push('最後の案内（section#lp-contact）が無い');
  } else if (cross && !(contactAt < crossStart)) {
    failures.push('もう 1 枚へのリンクが最後の案内より前にある');
  }
  if (cross) {
    const gap = source.slice(crossEnd, section.start);
    if (!/^(?:\s|<!--[\s\S]*?-->)*$/.test(gap)) {
      failures.push('もう 1 枚へのリンクと担当する税理士の間に、空白とコメント以外のものがある');
    }
  }
  const footerCount = source.split('<footer class="footer">').length - 1;
  if (footerCount !== 1) failures.push(`フッターの開始タグが 1 つではない（${footerCount} 個）`);
  const footerAt = source.indexOf('<footer class="footer">');
  if (footerAt < 0) {
    failures.push('フッターが無い');
  } else if (!(section.end <= footerAt)) {
    failures.push('担当する税理士がフッターより後ろにある');
  } else {
    const tail = source.slice(section.end, footerAt);
    if (!/^(?:\s|<!--[\s\S]*?-->)*$/.test(tail)) {
      failures.push('担当する税理士とフッターの間に、空白とコメント以外のものがある');
    }
  }
  return { ok: failures.length === 0, failures };
}
for (const slug of SLUGS) {
  const html = read(PAGES[slug].output);
  const markerCount = (html.match(/id="lp-sticky-cta"/g) || []).length;
  const barMatch = html.match(/<div\b[^>]*\bid="lp-sticky-cta"[^>]*>([\s\S]*?)<\/div>/i);
  const inner = barMatch ? barMatch[1] : '';
  const links = anchors(inner);
  const rest = inner.replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, '');
  const contact = links.filter(tag => /href="\/contact\.html"/.test(tag));
  const line = links.filter(tag => tag.includes(`href="${LINE_URL}"`));
  assert(
    markerCount === 1 &&
      !!barMatch &&
      links.length === 2 &&
      !/href=/.test(rest) &&
      !/<form\b/i.test(inner) &&
      !/<div\b/i.test(inner) &&
      contact.length === 1 &&
      textOf(contact[0]) === '無料相談を申し込む' &&
      line.length === 1 &&
      /\sdata-track="line"/.test(line[0]) &&
      textOf(line[0]) === 'LINE',
    `${slug}: 固定バーのリンクは問い合わせページと LINE の2つだけ（文言「無料相談を申し込む」「LINE」）`
  );
}
for (const slug of SLUGS) {
  const html = read(PAGES[slug].output);
  const footerAt = html.indexOf('<footer class="footer">');
  const barAt = html.indexOf('id="lp-sticky-cta"');
  const firstView = sectionById(html, 'lp-fv');
  assert(
    footerAt >= 0 && barAt > footerAt && firstView.length > 0 && !firstView.includes('lp-sticky-cta'),
    `${slug}: 固定バーはフッターの後ろにあり、最初の画面の中に無い`
  );
}
{
  const css = read('assets/css/style.css');
  const footer = read('templates/partials/footer.html');
  assert(
    /body:has\(#lp-sticky-cta\)\s+\.mobile-cta-bar\s*\{[^}]*display:\s*none/.test(css) &&
      footer.includes('class="mobile-cta-bar"') &&
      footer.includes('href="/services.html" class="mobile-cta-sub"'),
    'サイト共通の固定バーは /lp/ の 2 枚だけで隠し、共通フッターの部品はそのまま'
  );
}
for (const slug of SLUGS) {
  const html = read(PAGES[slug].output);
  const count = html.split('<script src="/assets/js/lp.js" defer></script>').length - 1;
  assert(count === 1, `${slug}: lp.js を読み込む script がちょうど1つ`);
}
{
  const scriptPath = path.join(ROOT, 'assets/js/lp.js');
  const script = fs.existsSync(scriptPath) ? normalizeLf(fs.readFileSync(scriptPath, 'utf8')) : '';
  assert(
    script.includes('lp-sticky-cta') && script.includes('lp-fv') && script.includes('IntersectionObserver'),
    'assets/js/lp.js は固定バーと最初の画面を IntersectionObserver で見る'
  );
}
for (const slug of SLUGS) {
  const html = read(PAGES[slug].output);
  const fvCount = (html.match(/id="lp-fv"/g) || []).length;
  const firstSectionAt = html.search(/<section\b/i);
  const fvAt = html.search(/<section\b[^>]*\bid="lp-fv"/i);
  const firstView = sectionById(html, 'lp-fv');
  const links = anchors(firstView);
  assert(
    fvCount === 1 &&
      fvAt >= 0 &&
      fvAt === firstSectionAt &&
      (firstView.split(ACCOUNTANT).length - 1) === 1 &&
      links.some(tag => /href="\/contact\.html"/.test(tag)) &&
      links.some(tag => tag.includes(`href="${LINE_URL}"`)),
    `${slug}: 最初の画面が先頭の section で、税理士・問い合わせ・LINE がある`
  );
}
{
  const html = read(PAGES['online-seller-tax-return'].output);
  const firstView = sectionById(html, 'lp-fv');
  const failures = [];
  if (firstView.split(BAND_HTML).length - 1 !== 1) failures.push('最初の画面の帯が 1 つではない');
  if ((firstView.match(/<script data-lp-intake>/g) || []).length !== 1) failures.push('最初の画面の脚本が 1 つではない');
  for (const intake of INTAKE_TEXTS) {
    if (firstView.split(intake).length - 1 !== 1) failures.push(`最初の画面の「${intake}」が 1 回ではない`);
  }
  if (html.split(BAND_HTML).length - 1 !== 1) failures.push('生成物全体の帯が 1 つではない');
  if ((html.match(/<script data-lp-intake>/g) || []).length !== 1) failures.push('生成物全体の脚本が 1 つではない');
  for (const intake of INTAKE_TEXTS) {
    if (html.split(intake).length - 1 !== 1) failures.push(`生成物全体の「${intake}」が 1 回ではない`);
  }
  assert(failures.length === 0, 'online-seller: 受付の帯と脚本は最初の画面にだけ1回');
  if (failures.length > 0) console.log('    ' + failures.join('; '));
}
{
  const firstView = sectionById(read(PAGES['ebay-export-refund'].output), 'lp-fv');
  const failures = [];
  for (const intake of INTAKE_TEXTS) {
    if (firstView.includes(intake)) failures.push(`「${intake}」がある`);
  }
  if (firstView.includes('2/10')) failures.push('2/10 がある');
  if (firstView.includes('lp-intake')) failures.push('lp-intake がある');
  assert(failures.length === 0, 'ebay: 最初の画面に受付案内も 2/10 も無い');
  if (failures.length > 0) console.log('    ' + failures.join('; '));
}
{
  const html = read(PAGES['online-seller-tax-return'].output);
  const firstView = sectionById(html, 'lp-fv');
  const failures = [];
  const h1End = firstView.indexOf('</h1>');
  const bandAt = firstView.indexOf(BAND_HTML);
  if (h1End < 0 || bandAt < 0 || bandAt < h1End) {
    failures.push('帯が最初の見出しの直後に無い');
  } else if (!/^(?:\s|<!--[\s\S]*?-->)*$/.test(firstView.slice(h1End + '</h1>'.length, bandAt))) {
    failures.push('最初の見出しと帯の間に、空白とコメント以外のものがある');
  }
  const scriptAt = firstView.indexOf('<script data-lp-intake>');
  if (bandAt < 0 || scriptAt < 0 || scriptAt < bandAt + BAND_HTML.length) {
    failures.push('脚本が帯の直後に無い');
  } else if (!/^\s*$/.test(firstView.slice(bandAt + BAND_HTML.length, scriptAt))) {
    failures.push('帯と脚本の間に空白以外のものがある');
  }
  const scriptEnd = firstView.indexOf('</script>', scriptAt);
  const subAt = firstView.indexOf('<p class="page-hero-sub">', scriptEnd);
  if (scriptEnd < 0 || subAt < 0) {
    failures.push('脚本の後ろの説明文が見つからない');
  } else if (!/^\s*$/.test(firstView.slice(scriptEnd + '</script>'.length, subAt))) {
    failures.push('脚本と説明文の間に空白以外のものがある');
  }
  assert(failures.length === 0, 'online-seller: 受付の帯は最初の画面の見出しの直後、脚本の後ろに説明文');
  if (failures.length > 0) console.log('    ' + failures.join('; '));
}
for (const slug of SLUGS) {
  assertCheck(
    checkAccountantOrder(read(PAGES[slug].output), CROSSLINKS[slug]),
    `${slug}: 担当する税理士の欄は、もう 1 枚へのリンクの下・フッターの直前にある`
  );
}
for (const slug of SLUGS) {
  const html = read(PAGES[slug].output);
  const section = accountantSection(html);
  const failures = [];
  if (!section) failures.push('担当する税理士の section が見つからない');
  else {
    const opening = (section.html.match(/^<section\b[^>]*>/i) || [''])[0];
    const inner = section.html.slice(opening.length, section.html.length - '</section>'.length);
    if (textOf(inner) !== ACCOUNTANT_TEXT) failures.push(`文が変わっている（${textOf(inner)}）`);
    const images = section.html.match(/<img\b[^>]*>/gi) || [];
    if (images.length !== 1) {
      failures.push(`写真が 1 枚ではない（${images.length} 枚）`);
    } else if (!/\bsrc="\/assets\/images\/author-mori\.png"/.test(images[0]) || !/\balt="税理士 毛利 順活"/.test(images[0])) {
      failures.push(`写真の src / alt が違う（${images[0]}）`);
    }
  }
  assert(failures.length === 0, `${slug}: 担当する税理士の欄の文は変わっていない`);
  if (failures.length > 0) console.log('    ' + failures.join('; '));
}
{
  const html = read(PAGES['online-seller-tax-return'].output);
  const crossTarget = CROSSLINKS['online-seller-tax-return'];
  const details = [];
  const section = accountantSection(html);
  if (!section) {
    details.push('担当する税理士の section が見つからない');
  } else {
    const crossMatch = html.match(/<div class="lp-crosslink">\s*<div class="container">\s*<p>[\s\S]*?<\/p>\s*<\/div>\s*<\/div>/);
    const crossEnd = crossMatch ? html.indexOf(crossMatch[0]) + crossMatch[0].length : -1;

    const cut = html.slice(0, section.start) + html.slice(section.end);
    const flowAt = cut.indexOf('<section class="section-py bg-gray">');
    const oldOrder = flowAt < 0 ? '' : cut.slice(0, flowAt) + section.html + cut.slice(flowAt);

    const beforeFooter = html.replace('<footer class="footer">', '<div class="x">x</div>\n<footer class="footer">');
    const afterCross = crossEnd < 0 ? '' : html.slice(0, crossEnd) + '<p>x</p>' + html.slice(crossEnd);

    const variants = [
      ['元の並び（税理士がもう 1 枚へのリンクより前）', oldOrder],
      ['フッターの直前への割り込み', beforeFooter],
      ['もう 1 枚へのリンクの直後への割り込み', afterCross],
    ];
    for (const [name, variant] of variants) {
      if (!variant || variant === html) {
        details.push(`${name}: 変えられなかった`);
        continue;
      }
      if (checkAccountantOrder(variant, crossTarget).ok) details.push(`${name}: 壊れた並びを OK と判定した`);
    }
  }
  assert(details.length === 0, '順序の確認は元の並び・割り込みを見逃さない');
  if (details.length > 0) console.log('    ' + details.join('; '));
}
for (const slug of SLUGS) {
  const html = read(PAGES[slug].output);
  const template = read(PAGES[slug].template);
  const firstView = sectionById(html, 'lp-fv');
  const spans = [...firstView.matchAll(/<span\b[^>]*\bdata-price-row="([^"]+)"[^>]*>([\s\S]*?)<\/span>/g)];
  const names = spans.map(match => match[1]);
  const expected = FV_PRICE_ROWS[slug];
  const lpHeaders = tbodyRows(tablesWithClass(template, 'pricing-table')[0] || '').map(rowHeader);
  let ok = names.length === expected.length && expected.every((name, i) => names[i] === name);
  const referenced = [];
  for (const span of spans) {
    const name = span[1];
    const matches = pricingRows.filter(row => rowHeader(row) === name);
    const spanStrong = (span[2].match(/<strong\b[^>]*>([\s\S]*?)<\/strong>/i) || [])[1];
    const rowStrong = matches.length === 1 ? (matches[0].match(/<strong\b[^>]*>([\s\S]*?)<\/strong>/i) || [])[1] : null;
    ok =
      ok &&
      matches.length === 1 &&
      !!spanStrong &&
      !!rowStrong &&
      textOf(spanStrong) === textOf(rowStrong) &&
      lpHeaders.includes(name);
    if (matches.length === 1) referenced.push(matches[0]);
  }
  const tokens = textOf(firstView).match(/\d[\d,]*\s*(?:円|%)/g) || [];
  const referencedText = textOf(referenced.join(' '));
  ok =
    ok &&
    tokens.length > 0 &&
    tokens.every(token => referencedText.includes(token)) &&
    !firstView.includes('<details');
  assert(ok, `${slug}: 最初の画面の料金の目安が pricing.html の同じ行と同じ金額`);
}
for (const slug of SLUGS) {
  const template = read(PAGES[slug].template);
  const contactLinks = anchors(template).filter(tag => /href="\/contact\.html"/.test(tag));
  assert(
    contactLinks.length >= 4 &&
      contactLinks.every(tag => textOf(tag) === '無料相談を申し込む') &&
      !template.includes('予約'),
    `${slug}: 相談のボタンは4つ以上あり、文言は「無料相談を申し込む」（予約の語なし）`
  );
}
for (const slug of SLUGS) {
  const template = read(PAGES[slug].template);
  const lineLinks = anchors(template).filter(tag => tag.includes(`href="${LINE_URL}"`));
  assert(
    lineLinks.length >= 4 && lineLinks.every(tag => /\sdata-track="line"/.test(tag)),
    `${slug}: LINEのボタンは4つ以上あり、すべて data-track="line"`
  );
}
for (const slug of SLUGS) {
  const template = read(PAGES[slug].template);
  const priceCount = (template.match(/id="lp-price"/g) || []).length;
  const priceSection = sectionById(template, 'lp-price');
  const priceTable = tablesWithClass(priceSection, 'pricing-table')[0] || '';
  const tableEnd = priceTable ? priceSection.indexOf(priceTable) + priceTable.length : -1;
  const ctaAt = priceSection.indexOf('data-lp-cta');
  const faqAt = template.indexOf('よくある質問');
  const details = [...template.matchAll(/<details\b[^>]*>/gi)].map(match => match[0]);
  assert(
    priceCount === 1 &&
      priceSection.length > 0 &&
      !priceSection.includes('<details') &&
      tableEnd > 0 &&
      ctaAt > tableEnd &&
      details.every(tag => /class="[^"]*\bfaq-item\b[^"]*"/.test(tag)) &&
      faqAt >= 0 &&
      !template.slice(0, faqAt).includes('<details'),
    `${slug}: 料金の欄は畳まず、相談のボタンが料金表の後ろにある`
  );
}
for (const slug of SLUGS) {
  const html = read(PAGES[slug].output);
  const target = CROSSLINKS[slug];
  const targetLinks = anchors(html).filter(tag => tag.includes(`href="${target}"`));
  const contactAt = html.search(/<section\b[^>]*\bid="lp-contact"/i);
  const footerAt = html.indexOf('<footer class="footer">');
  const linkAt = html.indexOf(`href="${target}"`);
  const lpLinkCount = (html.match(/href="\/lp\//g) || []).length;
  assert(
    targetLinks.length === 1 &&
      contactAt >= 0 &&
      linkAt > contactAt &&
      linkAt < footerAt &&
      lpLinkCount === 1,
    `${slug}: もう 1 枚へのリンクは最後の案内とフッターの間に 1 つだけ`
  );
}
for (const slug of SLUGS) {
  const html = read(PAGES[slug].output);
  const firstView = sectionById(html, 'lp-fv');
  const images = [...html.matchAll(/<img\b[^>]*>/gi)].map(match => match[0]);
  const mori = images.filter(tag => /\bsrc="\/assets\/images\/author-mori\.png"/.test(tag));
  const localSrcs = images
    .map(tag => (tag.match(/\bsrc="([^"]*)"/i) || [])[1])
    .filter(src => src && src.startsWith('/'));
  const missing = localSrcs.filter(src => !fs.existsSync(path.join(ROOT, src)));
  assert(
    mori.length === 1 &&
      /\bwidth="96"/.test(mori[0]) &&
      /\bheight="96"/.test(mori[0]) &&
      /\bloading="lazy"/.test(mori[0]) &&
      firstView.length > 0 &&
      !firstView.includes('author-mori.png') &&
      missing.length === 0,
    `${slug}: 税理士の写真は 1 枚で、最初の画面の外にあり、指定のファイルがある`
  );
}

console.log('');
console.log('=== 9. 固定バーの動き（偽の IntersectionObserver）と LP の CSS ===');
const vm = require('vm');

// classList の呼び出しを覚える偽の要素（触っていないことを証明できるようにする）
function fakeLpElement(name) {
  const classes = new Set();
  const element = {
    name,
    calls: [],
    classList: {
      add(cls) {
        element.calls.push(['add', cls]);
        classes.add(cls);
      },
      remove(cls) {
        element.calls.push(['remove', cls]);
        classes.delete(cls);
      },
      contains(cls) {
        element.calls.push(['contains', cls]);
        return classes.has(cls);
      },
      toggle(cls, force) {
        element.calls.push(['toggle', cls, force]);
        const next = typeof force === 'boolean' ? force : !classes.has(cls);
        if (next) classes.add(cls);
        else classes.delete(cls);
        return next;
      },
    },
  };
  return element;
}

// 生成物の HTML から、lp.js が必要とする要素だけを持つ偽の document を作る
function fakeLpDocument(html) {
  const source = String(html || '');
  const el = {};
  if (source.includes('id="lp-sticky-cta"')) el.bar = fakeLpElement('bar');
  if (source.includes('id="lp-fv"')) el.firstView = fakeLpElement('firstView');
  if (source.includes('<footer class="footer">')) el.footer = fakeLpElement('footer');

  const priceSection = (source.match(/<section\b[^>]*\bid="lp-price"[^>]*>[\s\S]*?<\/section>/i) || [''])[0];
  const priceStart = priceSection ? source.indexOf(priceSection) : -1;
  const priceEnd = priceSection ? priceStart + priceSection.length : -1;
  const contactTag = (source.match(/<section\b[^>]*\bid="lp-contact"[^>]*>/i) || [''])[0];
  const contactStart = contactTag ? source.indexOf(contactTag) : -1;
  const contactEnd = contactTag ? contactStart + contactTag.length : -1;

  const ctaElements = [];
  const re = /data-lp-cta/g;
  let match;
  let otherCount = 0;
  while ((match = re.exec(source)) !== null) {
    const at = match.index;
    let name = '';
    if (priceStart >= 0 && at >= priceStart && at < priceEnd && !el.priceCta) name = 'priceCta';
    else if (contactStart >= 0 && at >= contactStart && at < contactEnd && !el.finalCta) name = 'finalCta';
    else name = 'other' + (++otherCount);
    const element = fakeLpElement(name);
    if (name === 'priceCta') el.priceCta = element;
    else if (name === 'finalCta') el.finalCta = element;
    else el[name] = element;
    ctaElements.push(element);
  }

  const document = {
    getElementById(id) {
      if (id === 'lp-sticky-cta') return el.bar || null;
      if (id === 'lp-fv') return el.firstView || null;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === '[data-lp-cta]') return ctaElements.slice();
      throw new Error('unexpected selector: ' + selector);
    },
    querySelector(selector) {
      if (selector === 'footer.footer') return el.footer || null;
      throw new Error('unexpected selector: ' + selector);
    },
  };
  return { document, el };
}

// observe された要素を覚えておくだけの偽の IntersectionObserver
function makeFakeIO() {
  const instances = [];
  function IntersectionObserver(callback, options) {
    this.callback = callback;
    this.options = options;
    this.targets = [];
    instances.push(this);
  }
  IntersectionObserver.prototype.observe = function (target) {
    this.targets.push(target);
  };
  IntersectionObserver.prototype.unobserve = function () {};
  IntersectionObserver.prototype.disconnect = function () {};
  return { IntersectionObserver, instances };
}

// lp.js を偽の DOM で動かし、固定バーの出し入れを場面ごとに確かめる
function checkStickyBehaviour(scriptSource, html) {
  const failures = [];
  const { document, el } = fakeLpDocument(html);
  const label = (target) => {
    if (el.bar && target === el.bar) return '固定バー';
    if (el.firstView && target === el.firstView) return '最初の画面';
    if (el.priceCta && target === el.priceCta) return '料金のボタン';
    if (el.finalCta && target === el.finalCta) return '最後の案内';
    if (el.footer && target === el.footer) return 'フッター';
    return target && target.name ? target.name : '不明な要素';
  };

  const required = [
    ['bar', '固定バー（#lp-sticky-cta）'],
    ['firstView', '最初の画面（#lp-fv）'],
    ['priceCta', '料金の欄の data-lp-cta'],
    ['finalCta', '最後の案内の data-lp-cta'],
    ['footer', '共通フッター（footer.footer）'],
  ];
  for (const [key, name] of required) {
    if (!el[key]) failures.push(`${name} が生成物に無い`);
  }

  const io = makeFakeIO();
  try {
    vm.runInNewContext(scriptSource, { document, IntersectionObserver: io.IntersectionObserver }, { filename: 'lp.js' });
  } catch (e) {
    failures.push('lp.js の実行で例外: ' + (e && e.message ? e.message : String(e)));
    return { ok: false, failures };
  }

  if (io.instances.length !== 2) failures.push(`IntersectionObserver は 2 つのはずが ${io.instances.length} 個`);

  const owners = (target) => io.instances.filter(instance => instance.targets.indexOf(target) >= 0);
  const single = (name, target) => {
    if (!target) return null;
    const list = owners(target);
    if (list.length !== 1) {
      failures.push(`${name} を見る IntersectionObserver が 1 つではない（${list.length} 個）`);
      return null;
    }
    return list[0];
  };

  const firstViewObserver = single('最初の画面', el.firstView);
  const priceObserver = single('料金のボタン', el.priceCta);
  const finalObserver = single('最後の案内', el.finalCta);
  const footerObserver = single('フッター', el.footer);
  if (el.bar && owners(el.bar).length !== 0) failures.push('固定バー自体を IntersectionObserver が見ている');
  const blockerObservers = [priceObserver, finalObserver, footerObserver].filter(Boolean);
  if (blockerObservers.length === 3 && blockerObservers.some(observer => observer !== blockerObservers[0])) {
    failures.push('料金のボタン・最後の案内・フッターが同じ IntersectionObserver で見られていない');
  }
  if (firstViewObserver && blockerObservers.indexOf(firstViewObserver) >= 0) {
    failures.push('最初の画面と相談ブロックが同じ IntersectionObserver で見られている');
  }

  const fire = (pairs) => {
    const found = [];
    for (const pair of pairs) {
      const list = owners(pair[0]);
      if (list.length !== 1) {
        failures.push(`${label(pair[0])} を見る IntersectionObserver が 1 つではない（${list.length} 個）`);
        return false;
      }
      found.push(list[0]);
    }
    if (found.some(instance => instance !== found[0])) {
      failures.push('1 回の通知に別々の IntersectionObserver の要素が混ざっている');
      return false;
    }
    const instance = found[0];
    const entries = pairs.map(pair => ({ target: pair[0], isIntersecting: pair[1] }));
    try {
      instance.callback(entries, instance);
    } catch (e) {
      failures.push('IntersectionObserver の callback で例外: ' + (e && e.message ? e.message : String(e)));
      return false;
    }
    return true;
  };

  const steps = [
    { label: '0 初期（実行直後）', fires: [], shown: false },
    { label: '1 最初の通知', fires: [[[el.firstView, true]], [[el.priceCta, false], [el.finalCta, false], [el.footer, false]]], shown: false },
    { label: '2 最初の画面を過ぎた', fires: [[[el.firstView, false]]], shown: true },
    { label: '3 料金のボタンが見える', fires: [[[el.priceCta, true]]], shown: false },
    { label: '4 料金のボタンが隠れた', fires: [[[el.priceCta, false]]], shown: true },
    { label: '5 最後の案内が見える', fires: [[[el.finalCta, true]]], shown: false },
    { label: '6 フッターが見える', fires: [[[el.footer, true]]], shown: false },
    { label: '7 最後の案内が隠れた（フッターは見えている）', fires: [[[el.finalCta, false]]], shown: false },
    { label: '8 最後の案内が見えてフッターが隠れた', fires: [[[el.finalCta, true], [el.footer, false]]], shown: false },
    { label: '9 最後の案内が隠れた', fires: [[[el.finalCta, false]]], shown: true },
    { label: '10 最初の画面に戻った', fires: [[[el.firstView, true]]], shown: false },
  ];

  let firstViewVisible = true;
  for (const step of steps) {
    for (const pairs of step.fires) {
      fire(pairs);
      for (const pair of pairs) {
        if (el.firstView && pair[0] === el.firstView) firstViewVisible = pair[1];
      }
    }
    if (!el.bar) continue;
    const shown = el.bar.classList.contains('is-visible');
    if (shown !== step.shown) {
      failures.push(`step ${step.label}: 期待は${step.shown ? '表示' : '非表示'}、実際は${shown ? '表示' : '非表示'}`);
    }
    if (shown && firstViewVisible) failures.push(`step ${step.label}: 最初の画面が見えているのにバーが出ている`);
  }

  return { ok: failures.length === 0, failures };
}

// 何もしないはずの場面で、classList も IntersectionObserver も触らないことを確かめる
function checkNoop(scriptSource, html, withObserver) {
  const failures = [];
  const { document, el } = fakeLpDocument(html);
  const io = makeFakeIO();
  const context = { document };
  if (withObserver) context.IntersectionObserver = io.IntersectionObserver;
  try {
    vm.runInNewContext(scriptSource, context, { filename: 'lp.js' });
  } catch (e) {
    failures.push('lp.js の実行で例外: ' + (e && e.message ? e.message : String(e)));
  }
  if (io.instances.length !== 0) {
    failures.push(`IntersectionObserver を作ってはいけないのに ${io.instances.length} 個作った`);
  }
  if (el.bar) {
    if (el.bar.calls.length !== 0) {
      failures.push('固定バーの classList を触った（' + el.bar.calls.map(call => call.join(':')).join(', ') + '）');
    }
    if (el.bar.classList.contains('is-visible')) failures.push('固定バーに is-visible が付いた');
  }
  return { ok: failures.length === 0, failures };
}

// 素朴な CSS の解析（コメントを外し、波かっこの対応を数えて規則を取り出す）
function cssRules(cssText) {
  const text = String(cssText || '').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];
  (function parseBlock(source, media) {
    let pos = 0;
    while (pos < source.length) {
      const open = source.indexOf('{', pos);
      if (open < 0) break;
      let depth = 1;
      let cursor = open + 1;
      while (cursor < source.length && depth > 0) {
        const ch = source.charAt(cursor);
        if (ch === '{') depth += 1;
        else if (ch === '}') depth -= 1;
        cursor += 1;
      }
      const prelude = source.slice(pos, open).replace(/\s+/g, ' ').trim();
      const body = source.slice(open + 1, depth === 0 ? cursor - 1 : source.length);
      if (prelude.charAt(0) === '@') {
        if (/^@(media|supports)\b/i.test(prelude)) parseBlock(body, prelude);
      } else if (prelude) {
        rules.push({ media, selector: prelude, body });
      }
      pos = cursor;
    }
  })(text, '');
  return rules;
}

function selectorParts(rule) {
  return String((rule && rule.selector) || '')
    .split(',')
    .map(part => part.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function hasSelector(rule, selector) {
  return selectorParts(rule).indexOf(selector) >= 0;
}

function cssDeclarations(body) {
  return String(body || '')
    .split(';')
    .map(part => part.trim())
    .filter(Boolean)
    .map(part => {
      const at = part.indexOf(':');
      if (at < 0) return null;
      return {
        prop: part.slice(0, at).trim().toLowerCase(),
        value: part.slice(at + 1).replace(/!important/i, '').trim(),
      };
    })
    .filter(Boolean);
}

function cssValues(body, prop) {
  return cssDeclarations(body).filter(decl => decl.prop === prop).map(decl => decl.value);
}

function hasDecl(body, prop, value) {
  return cssValues(body, prop).some(found => found === value);
}

function checkStickyCss(cssText) {
  const failures = [];
  const rules = cssRules(cssText);
  const mobile = '@media (max-width: 767.98px)';

  const topSticky = rules.filter(rule => rule.media === '' && hasSelector(rule, '.lp-sticky-cta'));
  if (!topSticky.some(rule => hasDecl(rule.body, 'display', 'none'))) {
    failures.push('トップレベルの .lp-sticky-cta に display: none が無い');
  }

  const mobileSticky = rules.filter(rule => rule.media === mobile && hasSelector(rule, '.lp-sticky-cta'));
  const required = [
    ['display', 'flex'],
    ['position', 'fixed'],
    ['visibility', 'hidden'],
    ['transform', 'translateY(110%)'],
  ];
  for (const [prop, value] of required) {
    if (!mobileSticky.some(rule => hasDecl(rule.body, prop, value))) {
      failures.push(`スマホの .lp-sticky-cta に ${prop}: ${value} が無い`);
    }
  }

  const visibleSticky = rules.filter(rule => rule.media === mobile && hasSelector(rule, '.lp-sticky-cta.is-visible'));
  for (const [prop, value] of [['visibility', 'visible'], ['transform', 'translateY(0)']]) {
    if (!visibleSticky.some(rule => hasDecl(rule.body, prop, value))) {
      failures.push(`スマホの .lp-sticky-cta.is-visible に ${prop}: ${value} が無い`);
    }
  }

  for (const rule of rules) {
    if (!/\.lp-sticky-cta(?![\w-])/.test(rule.selector)) continue;
    if (!/\.is-visible(?![\w-])/.test(rule.selector) && hasDecl(rule.body, 'visibility', 'visible')) {
      failures.push(`is-visible でない .lp-sticky-cta の規則が visibility: visible を指定している（${rule.media || 'トップレベル'} ${rule.selector}）`);
    }
    if (rule.media === '') {
      const shown = cssValues(rule.body, 'display').filter(value => value !== 'none');
      if (shown.length > 0) failures.push(`トップレベルの .lp-sticky-cta が display: ${shown.join(', ')} を指定している`);
    }
  }

  return { ok: failures.length === 0, failures };
}

function assertCheck(result, label) {
  assert(result.ok, label);
  if (!result.ok) console.log('    ' + result.failures.join('; '));
}

{
  const script = read('assets/js/lp.js');
  for (const slug of SLUGS) {
    const result = checkStickyBehaviour(script, read(PAGES[slug].output));
    assertCheck(
      result,
      `${slug}: 固定バーは最初の画面を過ぎてから出て、料金のボタン・最後の案内・フッターが見えている間は隠れる`
    );
  }
}
{
  const script = read('assets/js/lp.js');
  const ebay = read(PAGES['ebay-export-refund'].output);
  assertCheck(checkNoop(script, ebay.replace('id="lp-sticky-cta"', 'id="x-sticky"'), true), '固定バーが無いページでは何もしない');
  assertCheck(checkNoop(script, ebay.replace('id="lp-fv"', 'id="x-fv"'), true), '最初の画面が無いページでは何もしない');
  assertCheck(checkNoop(script, ebay, false), 'IntersectionObserver が無いブラウザーでは何もしない');
}
assertCheck(checkStickyCss(read('assets/css/style.css')), '固定バーは CSS で最初は隠れていて、is-visible のときだけ見える');
{
  const script = read('assets/js/lp.js');
  const ebay = read(PAGES['ebay-export-refund'].output);
  const variants = [
    ['最初の画面の条件を反転', '!firstViewVisible &&', 'firstViewVisible &&'],
    ['フッターをブロックから外す', 'if (footer) blockers.push(footer);', ''],
    ['ブロックを見ない', 'visibleBlockers.size === 0', 'true'],
    ['読み込み時にバーを出す', 'var visibleBlockers = new Set();', 'var visibleBlockers = new Set(); firstViewVisible = false; update();'],
  ];
  const details = [];
  for (const [name, from, to] of variants) {
    const mutated = script.replace(from, to);
    if (mutated === script) {
      details.push(`${name}: 置換できなかった`);
      continue;
    }
    if (checkStickyBehaviour(mutated, ebay).ok) details.push(`${name}: 壊れた lp.js を OK と判定した`);
  }
  assert(details.length === 0, '動きの確認は壊れた lp.js を見逃さない');
  if (details.length > 0) console.log('    ' + details.join('; '));
}
{
  const css = read('assets/css/style.css');
  const marker = '/* ── 28. 広告用ランディングページ（/lp/ の 2 枚だけ）── */';
  const at = css.indexOf(marker);
  const mutateSection = (from, to) => {
    if (at < 0) return null;
    const tail = css.slice(at);
    const replaced = tail.replace(from, to);
    if (replaced === tail) return null;
    return css.slice(0, at) + replaced;
  };
  const noVisibility = mutateSection('visibility: hidden;', '');
  const noTransform = mutateSection('transform: translateY(110%);', '');
  const details = [];
  if (noVisibility === null) details.push('visibility: hidden; を置換できなかった');
  else if (checkStickyCss(noVisibility).ok) details.push('visibility: hidden; を消した CSS を OK と判定した');
  if (noTransform === null) details.push('transform: translateY(110%); を置換できなかった');
  else if (checkStickyCss(noTransform).ok) details.push('transform: translateY(110%); を消した CSS を OK と判定した');
  assert(details.length === 0, 'CSS の確認は最初から見えるバーを見逃さない');
  if (details.length > 0) console.log('    ' + details.join('; '));
}
{
  const rules = cssRules(read('assets/css/style.css'));
  const failures = [];
  const scoped = rules.filter(rule => hasSelector(rule, '.lp-final .lp-cta-after'));
  if (!scoped.some(rule => hasDecl(rule.body, 'font-size', '.88rem'))) {
    failures.push('.lp-final .lp-cta-after に font-size: .88rem が無い');
  }
  if (!scoped.some(rule => hasDecl(rule.body, 'line-height', '1.7'))) {
    failures.push('.lp-final .lp-cta-after に line-height: 1.7 が無い');
  }
  if (rules.some(rule => hasSelector(rule, '.lp-cta-after'))) failures.push('素の .lp-cta-after の規則が残っている');
  for (const slug of SLUGS) {
    const html = read(PAGES[slug].output);
    const contact = sectionById(html, 'lp-contact');
    const opening = (html.match(/<section\b[^>]*\bid="lp-contact"[^>]*>/i) || [''])[0];
    const classes = ((opening.match(/\bclass="([^"]*)"/i) || ['', ''])[1] || '').split(/\s+/).filter(Boolean);
    if (!/<p\b[^>]*\bclass="lp-cta-after"[^>]*>/i.test(contact)) {
      failures.push(`${slug}: section#lp-contact の中に p.lp-cta-after が無い`);
    }
    if (classes.indexOf('lp-final') < 0) failures.push(`${slug}: section#lp-contact の class に lp-final が無い`);
  }
  assertCheck({ ok: failures.length === 0, failures }, '最後の案内の下の小さい文は .lp-final .lp-cta-after で指定する');
}
{
  const rules = cssRules(read('assets/css/style.css'));
  const failures = [];
  const scroll = rules.filter(
    rule =>
      rule.media === '' &&
      hasDecl(rule.body, 'scroll-margin-top', 'var(--header-height)') &&
      hasSelector(rule, '.lp-section') &&
      hasSelector(rule, '.lp-final')
  );
  if (scroll.length === 0) {
    failures.push('トップレベルに scroll-margin-top: var(--header-height) を持つ .lp-section と .lp-final の規則が無い');
  }
  for (const slug of SLUGS) {
    const html = read(PAGES[slug].output);
    const ids = [...html.matchAll(/href="#(lp-[\w-]+)"/g)].map(match => match[1]);
    if (ids.length === 0) failures.push(`${slug}: href="#lp-..." のリンクが無い`);
    for (const id of ids) {
      const opening = (html.match(new RegExp(`<section\\b[^>]*\\bid="${id}"[^>]*>`, 'i')) || [''])[0];
      const classes = ((opening.match(/\bclass="([^"]*)"/i) || ['', ''])[1] || '').split(/\s+/).filter(Boolean);
      if (!opening || (classes.indexOf('lp-section') < 0 && classes.indexOf('lp-final') < 0)) {
        failures.push(`${slug}: href="#${id}" の飛び先が section.lp-section / .lp-final ではない`);
      }
    }
  }
  assertCheck({ ok: failures.length === 0, failures }, 'ページ内の飛び先は固定ヘッダーの下に隠れない');
}
{
  const rules = cssRules(read('assets/css/style.css'));
  const mobile = '@media (max-width: 767.98px)';
  const stickyZ = rules
    .filter(rule => rule.media === mobile && hasSelector(rule, '.lp-sticky-cta'))
    .reduce((values, rule) => values.concat(cssValues(rule.body, 'z-index')), []);
  const headerZ = rules
    .filter(rule => rule.media === '' && hasSelector(rule, '#header'))
    .reduce((values, rule) => values.concat(cssValues(rule.body, 'z-index')), []);
  const toInt = values => values.map(value => (/^-?\d+$/.test(value) ? parseInt(value, 10) : NaN));
  const sticky = toInt(stickyZ);
  const header = toInt(headerZ);
  const failures = [];
  if (sticky.length !== 1 || !Number.isInteger(sticky[0])) {
    failures.push(`スマホの .lp-sticky-cta の z-index が 1 つの整数ではない（${stickyZ.join(', ') || 'なし'}）`);
  }
  if (header.length !== 1 || !Number.isInteger(header[0])) {
    failures.push(`#header の z-index が 1 つの整数ではない（${headerZ.join(', ') || 'なし'}）`);
  }
  if (failures.length === 0 && !(sticky[0] < header[0])) {
    failures.push(`固定バーの z-index（${sticky[0]}）が #header（${header[0]}）より小さくない`);
  }
  assertCheck({ ok: failures.length === 0, failures }, '固定バーはヘッダーより下に重なる');
}

console.log('');
console.log('=== 10. 受付の帯の切り替え（日本の日付） ===');
const BAND_ZONES = ['Asia/Tokyo', 'UTC', 'America/Los_Angeles'];
const BAND_OFFSETS = { 'Asia/Tokyo': -540, 'UTC': 0, 'America/Los_Angeles': 480 };

// 受付の帯の脚本（<script data-lp-intake> の中身）を取り出す。1 つでなければ null
function bandScript(html) {
  const matches = [...String(html || '').matchAll(/<script data-lp-intake>([\s\S]*?)<\/script>/g)];
  if (matches.length !== 1) return null;
  return matches[0][1];
}

function bandText(name) {
  if (name === 'dec') return INTAKE_DEC;
  if (name === 'jan') return INTAKE_JAN;
  return '';
}

function bandCasePass(result, expected) {
  if (!result || result.error) return false;
  if (expected === null) return result.hidden === true && result.text === '' && result.sets.length === 0;
  return result.hidden === false && result.text === bandText(expected);
}

function bandDateCases() {
  return [
    { key: '2026-11-30 12:00:00', ms: Date.UTC(2026, 10, 30, 3, 0, 0, 0), expected: 'dec' },
    { key: '2026-12-14 12:00:00', ms: Date.UTC(2026, 11, 14, 3, 0, 0, 0), expected: 'dec' },
    { key: '2026-12-25 23:59:00', ms: Date.UTC(2026, 11, 25, 14, 59, 0, 0), expected: 'dec' },
    { key: '2026-12-25 23:59:59.999', ms: Date.UTC(2026, 11, 25, 14, 59, 59, 999), expected: 'dec' },
    { key: '2026-12-26 00:00:00', ms: Date.UTC(2026, 11, 25, 15, 0, 0, 0), expected: 'jan' },
    { key: '2027-01-15 12:00:00', ms: Date.UTC(2027, 0, 15, 3, 0, 0, 0), expected: 'jan' },
    { key: '2027-02-10 23:59:00', ms: Date.UTC(2027, 1, 10, 14, 59, 0, 0), expected: 'jan' },
    { key: '2027-02-10 23:59:59.999', ms: Date.UTC(2027, 1, 10, 14, 59, 59, 999), expected: 'jan' },
    { key: '2027-02-11 00:00:00', ms: Date.UTC(2027, 1, 10, 15, 0, 0, 0), expected: null },
    { key: '2027-12-20 12:00:00', ms: Date.UTC(2027, 11, 20, 3, 0, 0, 0), expected: null },
    { key: '2028-01-20 12:00:00', ms: Date.UTC(2028, 0, 20, 3, 0, 0, 0), expected: null },
  ];
}

function bandOverrideCases() {
  return [
    { search: '?lp-date=2026-12-26', expected: 'jan' },
    { search: '?utm_source=x&lp-date=2027-02-10', expected: 'jan' },
    { search: '?lp-date=2027-02-11', expected: null },
    { search: '?lp-date=2026-12-25', expected: 'dec' },
    { search: '', expected: 'dec' },
    { search: '?lp-date=2026-1-1', expected: 'dec' },
    { search: '?lp-date=20261226', expected: 'dec' },
    { search: '?lp-date=2026-12-26x', expected: 'dec' },
  ];
}

function bandPreviewHost() {
  return 'deploy-preview-839--luminous-malasada-5506ed.netlify.app';
}

function bandProdHosts() {
  return [
    'mori-zeirishi.net',
    'www.mori-zeirishi.net',
    'luminous-malasada-5506ed.netlify.app',
    'main--luminous-malasada-5506ed.netlify.app',
    'ad-landing-pages--luminous-malasada-5506ed.netlify.app',
    'deploy-preview-839--luminous-malasada-5506ed.netlify.app.example.com',
    'xdeploy-preview-839--a.netlify.app',
    'localhost',
    '127.0.0.1',
  ];
}

function bandProdSearches() {
  return ['?lp-date=2027-02-11', '?lp-date=2026-12-26'];
}

function bandOverrideClock() {
  // 2026-12-14 12:00 JST（上書きの確認だけ、この時計に固定する）
  return Date.UTC(2026, 11, 14, 3, 0, 0, 0);
}

function bandMutations() {
  return [
    {
      id: 'local-getters',
      name: '端末の時間帯の日付（getFullYear など）',
      replace: [['getUTCFullYear', 'getFullYear'], ['getUTCMonth', 'getMonth'], ['getUTCDate', 'getDate']],
    },
    {
      id: 'utc-date',
      name: 'UTC の日付（9 時間を足さない）',
      replace: [['9 * 60 * 60 * 1000', '0']],
    },
    {
      id: 'no-host-guard',
      name: 'プレビュー以外でも上書きを効かせる',
      replace: [['/^deploy-preview-\\d+--[a-z0-9-]+\\.netlify\\.app$/.test(location.hostname)', 'true']],
    },
    {
      id: 'fixed-year',
      name: '年を見ない（2026 に固定）',
      replace: [['jst.getUTCFullYear()', '2026']],
    },
  ];
}

function applyBandMutations(source, replacements) {
  return replacements.reduce((text, pair) => text.split(pair[0]).join(pair[1]), String(source || ''));
}

// 偽の帯。触られたプロパティーを sets に記録する（何も触らなかったことを証明できるようにする）
function makeFakeBand() {
  const sets = [];
  const state = { hidden: true, text: '' };
  const band = {};
  Object.defineProperty(band, 'hidden', {
    enumerable: true,
    get() { return state.hidden; },
    set(value) { sets.push('hidden'); state.hidden = value; },
  });
  Object.defineProperty(band, 'textContent', {
    enumerable: true,
    get() { return state.text; },
    set(value) { sets.push('textContent'); state.text = value; },
  });
  return { band, sets, state };
}

// 本物の Date の派生。now() は決めた時刻、引数なしの new Date() も同じ時刻、引数ありは本物と同じ
function makeFakeDate(epochMs) {
  const RealDate = Date;
  return class extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(epochMs);
      else super(...args);
    }
    static now() { return epochMs; }
  };
}

// 脚本を偽の DOM で動かす（document・location・Date だけを渡す）
function runBand(source, options) {
  const { band, sets, state } = makeFakeBand();
  const context = {
    document: { getElementById: id => (id === 'lp-intake' ? band : null) },
    location: { hostname: options.hostname, search: options.search },
    Date: makeFakeDate(options.epochMs),
  };
  let error = null;
  try {
    require('vm').runInNewContext(source, context, { filename: 'lp-intake.js' });
  } catch (e) {
    error = e && e.message ? e.message : String(e);
  }
  return { hidden: state.hidden, text: state.text, sets, error };
}

// 1 つの時間帯で、日付の場面・上書きの場面・壊れた脚本の場面をまとめて確かめる
function collectBandResults(zone, source) {
  const proof = new Date(Date.UTC(2026, 11, 25, 15)).getTimezoneOffset();
  const host = 'mori-zeirishi.net';
  const previewHost = bandPreviewHost();
  const clock = bandOverrideClock();
  const prodHosts = bandProdHosts();
  const prodSearches = bandProdSearches();

  const dateResults = bandDateCases().map(c =>
    Object.assign({ key: c.key, expected: c.expected }, runBand(source, { epochMs: c.ms, hostname: host, search: '' }))
  );
  const overrides = bandOverrideCases().map(c => ({
    host: previewHost,
    search: c.search,
    expected: c.expected,
    result: runBand(source, { epochMs: clock, hostname: previewHost, search: c.search }),
  }));
  const prodResults = [];
  for (const prodHost of prodHosts) {
    for (const search of prodSearches) {
      prodResults.push({ host: prodHost, search, expected: 'dec', result: runBand(source, { epochMs: clock, hostname: prodHost, search }) });
    }
  }

  const mutationFails = {};
  for (const mutation of bandMutations()) {
    const mutated = applyBandMutations(source, mutation.replace);
    let caught = false;
    for (const c of bandDateCases()) {
      if (!bandCasePass(runBand(mutated, { epochMs: c.ms, hostname: host, search: '' }), c.expected)) {
        caught = true;
        break;
      }
    }
    if (!caught) {
      for (const c of bandOverrideCases()) {
        if (!bandCasePass(runBand(mutated, { epochMs: clock, hostname: previewHost, search: c.search }), c.expected)) {
          caught = true;
          break;
        }
      }
    }
    if (!caught) {
      for (const prodHost of prodHosts) {
        for (const search of prodSearches) {
          if (!bandCasePass(runBand(mutated, { epochMs: clock, hostname: prodHost, search }), 'dec')) caught = true;
        }
      }
    }
    mutationFails[mutation.id] = caught;
  }

  return { zone, proof, dateResults, overrides, prodResults, mutationFails };
}

// 時間帯の切り替えが効くかを試す（効かなければ子のプロセスで確かめる）
function bandZoneSwitchWorks(tz) {
  const offsets = { 'Asia/Tokyo': -540, 'UTC': 0, 'America/Los_Angeles': 480 };
  const had = Object.prototype.hasOwnProperty.call(process.env, 'TZ');
  const previous = process.env.TZ;
  process.env.TZ = tz;
  let offset = NaN;
  try {
    offset = new Date(Date.UTC(2026, 11, 25, 15)).getTimezoneOffset();
  } finally {
    if (had) process.env.TZ = previous;
    else delete process.env.TZ;
  }
  return offset === offsets[tz];
}

function withTimeZone(tz, fn) {
  const offsets = { 'Asia/Tokyo': -540, 'UTC': 0, 'America/Los_Angeles': 480 };
  const had = Object.prototype.hasOwnProperty.call(process.env, 'TZ');
  const previous = process.env.TZ;
  process.env.TZ = tz;
  try {
    const offset = new Date(Date.UTC(2026, 11, 25, 15)).getTimezoneOffset();
    if (offset !== offsets[tz]) throw new Error(`TZ ${tz} の切り替えが効かない（${offset}）`);
    return fn();
  } finally {
    if (had) process.env.TZ = previous;
    else delete process.env.TZ;
  }
}

function collectBandResultsInChild(tz) {
  let raw = '';
  try {
    raw = execFileSync(process.execPath, [__filename, '--band-cases', tz], {
      cwd: ROOT,
      env: Object.assign({}, process.env, { TZ: tz }),
      encoding: 'utf8',
    });
  } catch (e) {
    return { zone: tz, proof: NaN, dateResults: [], overrides: [], prodResults: [], mutationFails: {} };
  }
  try {
    return JSON.parse(raw);
  } catch (e) {
    return { zone: tz, proof: NaN, dateResults: [], overrides: [], prodResults: [], mutationFails: {} };
  }
}

const sellerOutput = read(PAGES['online-seller-tax-return'].output);
const sellerTemplate = read(PAGES['online-seller-tax-return'].template);
const bandSource = bandScript(sellerOutput);
assert(typeof bandSource === 'string' && bandSource.trim().length > 0, '受付の帯の脚本が生成物に 1 つだけある');

const zoneResults = {};
for (const tz of BAND_ZONES) {
  if (bandZoneSwitchWorks(tz)) zoneResults[tz] = withTimeZone(tz, () => collectBandResults(tz, bandSource));
  else zoneResults[tz] = collectBandResultsInChild(tz);
}
{
  const proofs = BAND_ZONES.map(tz => `${tz}: ${zoneResults[tz] ? zoneResults[tz].proof : 'なし'}`);
  assert(
    BAND_ZONES.every(tz => zoneResults[tz] && zoneResults[tz].proof === BAND_OFFSETS[tz]),
    `帯: 3 つの時間帯の切り替えが効いている（${proofs.join(' / ')}）`
  );
}

for (const c of bandDateCases()) {
  const label = c.expected === null
    ? `帯: ${c.key} JST は帯を出さない（3 つの時間帯）`
    : `帯: ${c.key} JST は ${c.expected === 'dec' ? '1 つ目' : '2 つ目'}の文（3 つの時間帯）`;
  const details = [];
  for (const tz of BAND_ZONES) {
    const zone = zoneResults[tz];
    if (!zone || zone.proof !== BAND_OFFSETS[tz]) {
      details.push(`${tz}: 時間帯の切り替えが効いていない`);
      continue;
    }
    const result = zone.dateResults.find(item => item.key === c.key);
    if (!bandCasePass(result, c.expected)) {
      details.push(
        `${tz}: ${result ? JSON.stringify({ hidden: result.hidden, text: result.text, sets: result.sets, error: result.error }) : '結果なし'}`
      );
    }
  }
  assert(details.length === 0, label);
  if (details.length > 0) console.log('    ' + details.join('; '));
}
{
  const pairs = [
    ['2026-12-25 23:59:59.999', '2026-12-26 00:00:00'],
    ['2027-02-10 23:59:59.999', '2027-02-11 00:00:00'],
  ];
  const failures = [];
  for (const tz of BAND_ZONES) {
    const zone = zoneResults[tz];
    for (const [before, after] of pairs) {
      const a = zone && zone.dateResults.find(item => item.key === before);
      const b = zone && zone.dateResults.find(item => item.key === after);
      if (!a || !b || (a.hidden === b.hidden && a.text === b.text)) failures.push(`${tz}: ${before} と ${after}`);
    }
  }
  assert(failures.length === 0, '帯: 期限の前後の組は、3 つの時間帯すべてで結果が変わる');
  if (failures.length > 0) console.log('    ' + failures.join('; '));
}
{
  const host = bandPreviewHost();
  const failures = [];
  for (const tz of ['Asia/Tokyo', 'America/Los_Angeles']) {
    const zone = zoneResults[tz];
    if (!zone || zone.proof !== BAND_OFFSETS[tz]) {
      failures.push(`${tz}: 時間帯の切り替えが効いていない`);
      continue;
    }
    for (const c of bandOverrideCases()) {
      const entry = zone.overrides.find(item => item.host === host && item.search === c.search);
      if (!entry || !bandCasePass(entry.result, c.expected)) {
        failures.push(
          `${tz} ${c.search || '（上書きなし）'}: 期待 ${c.expected || '帯を出さない'}、実際 ${entry ? JSON.stringify({ hidden: entry.result.hidden, text: entry.result.text }) : '結果なし'}`
        );
      }
    }
  }
  assert(failures.length === 0, '帯の日付の上書きはデプロイプレビューでだけ効く');
  if (failures.length > 0) console.log('    ' + failures.join('; '));
}
{
  const failures = [];
  for (const tz of ['Asia/Tokyo', 'America/Los_Angeles']) {
    const zone = zoneResults[tz];
    if (!zone || zone.proof !== BAND_OFFSETS[tz]) {
      failures.push(`${tz}: 時間帯の切り替えが効いていない`);
      continue;
    }
    for (const prodHost of bandProdHosts()) {
      for (const search of bandProdSearches()) {
        const entry = zone.prodResults.find(item => item.host === prodHost && item.search === search);
        if (!entry || !bandCasePass(entry.result, 'dec')) failures.push(`${tz} ${prodHost}${search}`);
      }
    }
  }
  assert(failures.length === 0, '帯の日付の上書きは本番などでは効かない');
  if (failures.length > 0) console.log('    ' + failures.join('; '));
}
{
  const failures = [];
  const templateCount = sellerTemplate.split(BAND_HTML).length - 1;
  const outputCount = sellerOutput.split(BAND_HTML).length - 1;
  if (templateCount !== 1) failures.push(`テンプレートの空で隠れた帯が 1 つではない（${templateCount} 個）`);
  if (outputCount !== 1) failures.push(`生成物の空で隠れた帯が 1 つではない（${outputCount} 個）`);
  const hiddenRule = cssRules(read('assets/css/style.css')).some(
    rule => rule.media === '' && hasSelector(rule, '.lp-intake-notice[hidden]') && hasDecl(rule.body, 'display', 'none')
  );
  if (!hiddenRule) failures.push('.lp-intake-notice[hidden] に display: none が無い');
  const banned = [
    'innerHTML', 'insertAdjacentHTML', 'document.write', 'fetch', 'XMLHttpRequest', 'localStorage', 'sessionStorage',
    'cookie', 'eval', 'Function(', 'setTimeout', 'setInterval', 'addEventListener', 'window', '=>', 'let ', 'const ', '`',
  ];
  const found = banned.filter(token => bandSource.includes(token));
  if (found.length > 0) failures.push(`脚本に使ってはいけないものがある（${found.join(', ')}）`);
  const result = runBand(bandSource, { epochMs: Date.UTC(2026, 11, 14, 3, 0, 0, 0), hostname: 'mori-zeirishi.net', search: '' });
  if (result.error) failures.push('脚本の実行で例外: ' + result.error);
  if (result.sets.length === 0 || result.sets.some(name => name !== 'textContent' && name !== 'hidden')) {
    failures.push(`脚本が触ったもの（${result.sets.join(', ') || 'なし'}）`);
  }
  assert(failures.length === 0, 'JavaScript が動かないときと脚本の前は帯を出さない');
  if (failures.length > 0) console.log('    ' + failures.join('; '));
}
{
  const failures = [];
  for (const mutation of bandMutations()) {
    const mutated = applyBandMutations(bandSource, mutation.replace);
    if (mutated === bandSource) {
      failures.push(`${mutation.name}: 置換できなかった`);
      continue;
    }
    const caught = BAND_ZONES.some(tz => zoneResults[tz] && zoneResults[tz].mutationFails[mutation.id]);
    if (!caught) failures.push(`${mutation.name}: 壊れた脚本を OK と判定した`);
  }
  assert(failures.length === 0, '切り替えの確認は壊れた脚本を見逃さない');
  if (failures.length > 0) console.log('    ' + failures.join('; '));
}

console.log('');
console.log('=== 結果 ===');
console.log(`PASS: ${passed} / FAIL: ${failed}`);
process.exit(failed > 0 ? 1 : 0);
