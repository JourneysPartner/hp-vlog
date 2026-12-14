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
console.log('=== 8. 広告用ページの作り（最初の画面・固定バー・ボタン） ===');
const FV_PRICE_ROWS = {
  'ebay-export-refund': ['eBay輸出の消費税還付'],
  'online-seller-tax-return': ['確定申告（個人・単発）', '記帳代行のみ'],
};
const CROSSLINKS = {
  'ebay-export-refund': '/lp/online-seller-tax-return/',
  'online-seller-tax-return': '/lp/ebay-export-refund/',
};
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
  assert(
    (firstView.split(INTAKE).length - 1) === 1 &&
      /class="[^"]*\blp-intake-notice\b[^"]*"/.test(firstView) &&
      (html.split(INTAKE).length - 1) === 1,
    'online-seller: 受付案内は最初の画面にだけ1回（lp-intake-notice）'
  );
}
{
  const firstView = sectionById(read(PAGES['ebay-export-refund'].output), 'lp-fv');
  assert(
    !firstView.includes(INTAKE) && !firstView.includes('2/10'),
    'ebay: 最初の画面に受付案内も 2/10 も無い'
  );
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
console.log('=== 結果 ===');
console.log(`PASS: ${passed} / FAIL: ${failed}`);
process.exit(failed > 0 ? 1 : 0);
