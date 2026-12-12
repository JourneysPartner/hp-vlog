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
const INTAKE = '新規の受付は 2/10 まで。件数に限りがあります。';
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
  const hits = listFiles(path.join(ROOT, 'templates'))
    .map(full => ({
      rel: path.relative(ROOT, full).replace(/\\/g, '/'),
      text: normalizeLf(fs.readFileSync(full, 'utf8')),
    }))
    .map(file => ({ rel: file.rel, count: file.text.split(INTAKE).length - 1 }))
    .filter(file => file.count > 0);
  const total = hits.reduce((sum, file) => sum + file.count, 0);
  assert(
    total === 1 && hits.length === 1 && hits[0].rel === PAGES['online-seller-tax-return'].template,
    `templates/ 全体で受付案内は1か所（${hits.map(file => `${file.rel} ×${file.count}`).join(', ') || 'なし'}）`
  );
}
{
  const seller = read(PAGES['online-seller-tax-return'].output);
  assert(seller.split(INTAKE).length - 1 === 1, 'online-seller: 生成物に受付案内が1回');
}
{
  const ebay = read(PAGES['ebay-export-refund'].output);
  assert(ebay.split(INTAKE).length - 1 === 0 && !ebay.includes('2/10'), 'ebay: 受付案内も 2/10 も無い');
}
{
  const template = read(PAGES['online-seller-tax-return'].template);
  const markerCount = template.split('lp-intake-notice').length - 1;
  const element = template.match(/<([a-z][a-z0-9]*)\b[^>]*class="[^"]*\blp-intake-notice\b[^"]*"[^>]*>([\s\S]*?)<\/\1>/i);
  const text = element ? element[2].replace(/<[^>]+>/g, '') : '';
  assert(
    markerCount === 1 && !!element && !/\d+\s*(件|名|人|社|枠)/.test(text),
    'online-seller: lp-intake-notice は1要素で、件数を書いていない'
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
  const template = read(PAGES[slug].template);
  const found = FORBIDDEN.filter(word => template.includes(word));
  assert(found.length === 0, `${slug}: 禁止表現が無い${found.length ? '（' + found.join(', ') + '）' : ''}`);
}
for (const slug of SLUGS) {
  const html = read(PAGES[slug].output);
  assert(!SECRET_RE.test(html), `${slug}: 生成物に鍵らしき文字列が無い`);
}

console.log('');
console.log('=== 結果 ===');
console.log(`PASS: ${passed} / FAIL: ${failed}`);
process.exit(failed > 0 ? 1 : 0);
