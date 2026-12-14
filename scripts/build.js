'use strict';

const fs   = require('fs');
const path = require('path');
const matter = require('gray-matter');
const { marked } = require('marked');
const { normalizeBold } = require('./lib/cjk-bold');
const { linkCitations, applyExternalLinkRenderer } = require('./lib/citation-linker');
const { linkInternal, readInternalLinkTerms, readInternalLinkPlacements } = require('./lib/internal-linker');
const { createHeadingState, applyHeadingIdRenderer, buildTocHtml } = require('./lib/heading-anchors');
const { similarityScore } = require('./lib/topic-similarity');
const { agencyLinksForTopic } = require('./lib/official-sources');
const { CATEGORIES, MACROS, getCategoryMeta, getCategorySlug, getMacroMeta, getMacroSlug } =
  require('./lib/blog-taxonomy');
const { generateSimulatorPublishing, validatePublishConfig } = require('./lib/publish-prep');
const { generateSimulatorCta } = require('./lib/simulator-cta');
const { generateRobotsTxt, generateSitemapXml, EXCLUDED_STATIC_PAGES } = require('./lib/sitemap');
const {
  BASE_URL, organizationSchema, personSchema, websiteSchema,
  breadcrumbSchema, faqSchema, articleSchema, serviceSchema, jsonLdScripts,
} = require('./lib/site-schema');
const { extractFaq, extractFaqFromHtml } = require('./lib/faq-extractor');
const { assignHubMacro, hubMacroOf } = require('./lib/hub-membership');
const { HUB_CONTENT } = require('./lib/hub-content');
const { serviceForPost, serviceInfo } = require('./lib/service-links');
const { loadGoogleAdsConfig, injectGoogleAdsTag, countGoogleAdsTag } = require('./lib/google-ads-tag');
const { execFileSync } = require('child_process');

// ビルドログ用（R11: FAQ を出した記事数・執筆者欄を付けた記事数・業種の振り分け）
const buildStats = { faqPosts: 0, authorBoxPosts: 0, googleAdsTagPages: 0 };

// 外部リンクに target="_blank" rel="noopener noreferrer" を付与する
// renderer 拡張を一度だけ適用する（marked は module singleton）。
applyExternalLinkRenderer(marked);
const headingState = createHeadingState();
applyHeadingIdRenderer(marked, headingState);

const POSTS_PER_PAGE = 12;

const ROOT         = path.join(__dirname, '..');
const POSTS_DIR    = path.join(ROOT, 'content', 'posts');
const TEMPLATES    = path.join(ROOT, 'templates');
const PARTIALS     = path.join(TEMPLATES, 'partials');
const PAGES_DIR    = path.join(TEMPLATES, 'pages');
const BLOG_OUT     = path.join(ROOT, 'blog');
// Google 広告のタグ設定（コンバージョンの送信先はこの 1 か所だけ）。起動時に 1 回だけ読む。
const GOOGLE_ADS_CONFIG_PATH = path.join(ROOT, 'data', 'google-ads.json');
const googleAdsConfig = loadGoogleAdsConfig(GOOGLE_ADS_CONFIG_PATH);
const PUBLISH_CONFIG_PATH = path.join(ROOT, 'data', 'tax-simulator', 'publish-config.json');
// 業種別の柱ページの「まず読む記事」（毛利が後から埋める。空なら自動選定）
const HUB_CONFIG_PATH = path.join(ROOT, 'data', 'hub-config.json');
// トップ・物販記事・物販ハブで共通利用する中核記事。slug の定義元はここだけにする。
const PICKUP_POSTS_PATH = path.join(ROOT, 'data', 'pickup-posts.json');
const INTERNAL_LINK_TERMS_PATH = path.join(ROOT, 'data', 'internal-link-terms.json');
const internalLinkTerms = readInternalLinkTerms(INTERNAL_LINK_TERMS_PATH);
const INTERNAL_LINK_PLACEMENTS_PATH = path.join(ROOT, 'data', 'internal-link-placements.json');
const internalLinkPlacements = readInternalLinkPlacements(INTERNAL_LINK_PLACEMENTS_PATH);
// サービスページに表示する「対応している業種・働き方」。文言は設定側で一元管理する。
const SERVICE_SEGMENTS_PATH = path.join(ROOT, 'data', 'service-segments.json');
const NETSHOP_PERSONAS = new Set([
  'ebay_export_seller',
  'domestic_ec_seller',
  'reseller_marketplace_seller',
]);

const ANALYTICS_BEACON = `
<script>
(() => {
  if (location.hostname !== 'mori-zeirishi.net' || navigator.doNotTrack === '1') return;
  const data = { p: location.pathname };
  let visit;
  try { visit = JSON.parse(sessionStorage.getItem('mz_visit')); } catch (e) {}
  let host = '';
  try { host = new URL(document.referrer).hostname; } catch (e) {}
  if (!visit && host !== location.hostname) {
    visit = { i: Math.random().toString(36).slice(2, 14), s: host };
    try {
      const utm = new URLSearchParams(location.search).get('utm_source');
      if (utm !== null) visit.u = utm.slice(0, 32);
    } catch (e) {}
    try { sessionStorage.setItem('mz_visit', JSON.stringify(visit)); } catch (e) {}
    data.v = visit.i;
    data.s = visit.s;
    if (visit.u !== undefined) data.u = visit.u;
  }
  const isContact = p => ['/contact', '/contact.html', '/contact/'].includes(p);
  const isThanks = p => ['/contact-thanks', '/contact-thanks.html', '/contact-thanks/'].includes(p);
  const fromKey = 'mz_contact_from';
  if (isContact(location.pathname)) {
    let from;
    try {
      from = new URL(document.referrer);
    } catch (e) {}
    if (from && from.hostname === location.hostname) {
      if (!isContact(from.pathname) && !isThanks(from.pathname)) {
        data.r = from.pathname;
        try { sessionStorage.setItem(fromKey, from.pathname); } catch (e) {}
      }
    } else {
      try { sessionStorage.removeItem(fromKey); } catch (e) {}
    }
  } else if (isThanks(location.pathname)) {
    try {
      const from = sessionStorage.getItem(fromKey);
      if (from) data.r = from;
    } catch (e) {}
  }
  function send(data) {
    const body = JSON.stringify(data);
    try { if (navigator.sendBeacon('/track', body)) return; } catch (e) {}
    try {
      fetch('/track', { method: 'POST', body, keepalive: true, credentials: 'same-origin' }).catch(() => {});
    } catch (e) {}
  }
  send(data);
  if (visit && !visit.e && !navigator.webdriver) {
    const events = ['scroll', 'pointerdown', 'keydown', 'touchstart'];
    const options = { capture: true, passive: true };
    const engage = () => {
      if (visit.e) return;
      events.forEach(type => document.removeEventListener(type, engage, options));
      visit.e = 1;
      try { sessionStorage.setItem('mz_visit', JSON.stringify(visit)); } catch (e) {}
      const body = { p: location.pathname, e: 'engaged', v: visit.i, s: visit.s };
      if (visit.u !== undefined) body.u = visit.u;
      send(body);
    };
    events.forEach(type => document.addEventListener(type, engage, options));
  }
  if (isThanks(location.pathname)) {
    try { sessionStorage.removeItem(fromKey); } catch (e) {}
  }
  document.addEventListener('click', event => {
    const target = event.target;
    if (!target || typeof target.closest !== 'function' || !target.closest('a[data-track="line"]')) return;
    const data = { p: location.pathname, e: 'line' };
    if (isContact(location.pathname)) {
      try {
        const from = sessionStorage.getItem(fromKey);
        if (from) data.r = from;
      } catch (e) {}
    }
    send(data);
  });
})();
</script>`;

// ── 共通パーシャル読み込み ──────────────────────────────────────
const HEADER_HTML = fs.readFileSync(path.join(PARTIALS, 'header.html'), 'utf8');
const FOOTER_HTML = fs.readFileSync(path.join(PARTIALS, 'footer.html'), 'utf8');
// <head> の共通部分（canonical / OG）。ページごとの値は buildStaticPages で埋める。
const HEAD_COMMON_TPL = fs.readFileSync(path.join(PARTIALS, 'head-common.html'), 'utf8');
// 記事末尾の執筆者欄。全記事に同じものを付ける（記事本文は変更しない）。
const AUTHOR_BOX_HTML = fs.readFileSync(path.join(PARTIALS, 'author-box.html'), 'utf8');
// サービス専用ページで共通利用する案内。ページ側には配置用プレースホルダーだけを置く。
const SERVICE_SHARED_DIR = path.join(PAGES_DIR, 'services', '_shared');
const SERVICE_FLOW_HTML = fs.readFileSync(path.join(SERVICE_SHARED_DIR, 'flow.html'), 'utf8');
const SERVICE_PRICING_HTML = fs.readFileSync(path.join(SERVICE_SHARED_DIR, 'pricing-estimate.html'), 'utf8');
const SERVICE_OFFICE_INTRO_HTML = fs.readFileSync(path.join(SERVICE_SHARED_DIR, 'office-intro.html'), 'utf8');
// アイコンの SVG スプライト（使っている名前だけ。scripts/tools/build-icon-sprite.js で生成）。
// Bootstrap Icons の CSS を CDN から読むのをやめ、<i class="bi bi-xxx"> の中に <svg><use> を入れる。
const ICON_SPRITE_PATH = path.join(PARTIALS, 'icons.svg');
const ICON_SPRITE_HTML = fs.existsSync(ICON_SPRITE_PATH) ? fs.readFileSync(ICON_SPRITE_PATH, 'utf8') : '';
const ICON_NAMES = new Set([...ICON_SPRITE_HTML.matchAll(/id="bi-([a-z0-9-]+)"/g)].map(m => m[1]));
const missingIcons = new Set();

// 生成した HTML の <i class="bi bi-xxx ..."></i> を、スプライト参照の <svg> 入りにする。
// <i> の外側は残す（既存 CSS の `.xxx i { font-size, color }` がそのまま効くように）。
function inlineIcons(html) {
  if (!ICON_SPRITE_HTML) return html;
  let out = String(html).replace(/(<i class="bi bi-([a-z0-9-]+)(?:[^"]*)"[^>]*>)<\/i>/g, (m, open, name) => {
    if (!ICON_NAMES.has(name)) { missingIcons.add(name); return m; }
    return `${open}<svg><use href="#bi-${name}"/></svg></i>`;
  });
  // スプライト本体を <body> の直後に1回だけ入れる
  if (!out.includes('class="icon-sprite"')) out = out.replace('<body>', `<body>\n${ICON_SPRITE_HTML}`);
  return out;
}

// HTML の書き出しは必ずここを通す（Google 広告タグの注入と、タグが 1 回だけ入ったことの確認）。
function writeGeneratedHtml(outPath, html, { pathname = null } = {}) {
  let out = injectGoogleAdsTag(html, googleAdsConfig, { pathname });
  out = inlineIcons(out);
  const tagCount = countGoogleAdsTag(out);
  if (tagCount.total !== 1 || tagCount.inHead !== 1) {
    throw new Error(`Google 広告タグが 1 回だけ <head> に入っていません: ${path.relative(ROOT, outPath)}（全体 ${tagCount.total} 件 / head 内 ${tagCount.inHead} 件）`);
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, out, 'utf8');
  buildStats.googleAdsTagPages++;
  return out;
}

// ── テンプレート読み込み ─────────────────────────────────────────
function readTemplate(name) {
  return fs.readFileSync(path.join(TEMPLATES, name), 'utf8');
}

// ── パーシャルを注入（{{HEADER}} / {{FOOTER}} を置換）─────────
function injectPartials(html) {
  return html
    .replace(/\{\{HEADER\}\}/g, HEADER_HTML)
    .replace(/\{\{FOOTER\}\}/g, FOOTER_HTML)
    .replace(/\{\{AUTHOR_BOX_HTML\}\}/g, AUTHOR_BOX_HTML)
    .replace(/\{\{SERVICE_FLOW_HTML\}\}/g, SERVICE_FLOW_HTML)
    .replace(/\{\{SERVICE_PRICING_HTML\}\}/g, SERVICE_PRICING_HTML)
    .replace(/\{\{SERVICE_OFFICE_INTRO_HTML\}\}/g, SERVICE_OFFICE_INTRO_HTML);
}

function injectAnalyticsBeacon(html) {
  if (html.includes("navigator.sendBeacon('/track'")) return html;
  if (!html.includes('</body>')) throw new Error('計測ビーコンを注入できません: </body> がありません');
  return html.replace('</body>', `${ANALYTICS_BEACON}\n</body>`);
}

// ── シンプルなテンプレート置換（{{KEY}} → value）────────────────
function render(tpl, vars) {
  return tpl.replace(/\{\{(\w+)\}\}/g, (_, key) => {
    return vars[key] != null ? String(vars[key]) : '';
  });
}

// ── 日付フォーマット（日本語表示用）────────────────────────────
function formatDate(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  if (isNaN(d)) return '';
  return d.toLocaleDateString('ja-JP', {
    year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Asia/Tokyo',
  });
}

// ── ISO 8601 文字列化（タイムゾーン保持）───────────────────────
function toISO(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  if (isNaN(d)) return '';
  return d.toISOString();
}

// ── 公開判定 ────────────────────────────────────────────────────
// 1. review_status === 'published' であること
// 2. publish_at が現在時刻以前であること（未来の予約記事はビルドしない）
// approve 時は review_status='approved' / publish_at=翌日11時台 に予約され、
// publish-scheduled ワークフローが due 記事だけを 'published' に昇格させる。
function isPublished(fm) {
  if (fm.review_status !== 'published') return false;
  if (!fm.publish_at) return false;
  return new Date(fm.publish_at) <= new Date();
}

// ── Markdown ファイルを読み込み、公開済みのものを返す ──────────
function loadPublishedPosts() {
  if (!fs.existsSync(POSTS_DIR)) return [];

  const files = fs.readdirSync(POSTS_DIR)
    .filter(f => f.endsWith('.md'))
    .sort();

  const posts = [];
  for (const file of files) {
    const raw = fs.readFileSync(path.join(POSTS_DIR, file), 'utf8');
    const { data: fm, content: body } = matter(raw);
    if (!isPublished(fm)) continue;
    posts.push({ ...fm, _body: body, _file: file });
  }

  // 公開日の降順
  posts.sort((a, b) => new Date(b.publish_at) - new Date(a.publish_at));
  return posts;
}

// ── カード HTML（白本体のみ。サマリー表示、ホバーで影） ──────
// カテゴリラベルには色トークンクラス（category--<slug>）を当て、
// チップ色だけでカテゴリ識別を保てるようにする。
function renderArticleCard(p, { headingLevel = 'h2' } = {}) {
  const date = formatDate(p.publish_at);
  const cat  = getCategoryMeta(p.category);
  const slug = cat ? cat.slug : 'misc';
  const label = p.category || '記事';
  const H = headingLevel;
  return `
    <article class="blog-card category--${slug}">
      <a href="/blog/${escAttr(p.slug)}/" class="blog-card-link">
        <div class="blog-card-body">
          <div class="blog-card-meta">
            <span class="blog-card-category">${escHtml(label)}</span>
            <time class="blog-card-date" datetime="${escAttr(toISO(p.publish_at))}">${date}</time>
          </div>
          <${H} class="blog-card-title">${escHtml(p.title)}</${H}>
          <p class="blog-card-summary">${escHtml(p.summary || '')}</p>
          <span class="blog-card-more">続きを読む <i class="bi bi-arrow-right"></i></span>
        </div>
      </a>
    </article>`;
}

// ── フィルタ pills（業種マクロ + 展開で全カテゴリ）──────────────
// 構造:
//   [すべて] [物販] [サロン] ... [一般事業者] [もっと見る ▾]
//   ── ここから展開時に表示 ──
//   ｜カテゴリーから探す｜ [所得税] [消費税] ... [海外取引]
// 展開トグルは JS（main.js）で aria-expanded を切り替え、
// hidden 属性で .blog-pills-extra の表示/非表示を制御する。
function renderMacroPills(allPosts, { activeSlug = null, allRoot = false, activeCategorySlug = null } = {}) {
  const macroCounts = new Map();
  const catCounts   = new Map();
  for (const p of allPosts) {
    // 業種の件数は「業種ページに載る記事」と一致させる（ペルソナ由来の所属を使う）
    const hub = hubMacroOf(p);
    if (hub)        macroCounts.set(hub,        (macroCounts.get(hub) || 0) + 1);
    if (p.category) catCounts.set(p.category,   (catCounts.get(p.category) || 0) + 1);
  }

  // ── マクロ（常時表示）──────────────────────────────
  const baseItems = [];
  baseItems.push(`<a href="/blog/" class="blog-pill ${allRoot ? 'is-active' : ''}">
    <span>すべて</span><span class="blog-pill-count">${allPosts.length}</span>
  </a>`);
  for (const m of MACROS) {
    const c = macroCounts.get(m.ja) || 0;
    if (c === 0) continue;
    const active = m.slug === activeSlug ? 'is-active' : '';
    baseItems.push(`<a href="/blog/macro/${m.slug}/" class="blog-pill ${active}">
      <i class="bi ${m.icon}"></i><span>${escHtml(m.ja)}</span><span class="blog-pill-count">${c}</span>
    </a>`);
  }

  // ── カテゴリ（展開時に表示）─────────────────────────
  const catItems = [];
  for (const c of CATEGORIES) {
    const cnt = catCounts.get(c.ja) || 0;
    if (cnt === 0) continue;
    const active = c.slug === activeCategorySlug ? 'is-active' : '';
    catItems.push(`<a href="/blog/category/${c.slug}/" class="blog-pill blog-pill--cat category--${c.slug} ${active}">
      <i class="bi ${c.icon}"></i><span>${escHtml(c.ja)}</span><span class="blog-pill-count">${cnt}</span>
    </a>`);
  }

  const toggle = catItems.length === 0 ? '' : `
    <button type="button" class="blog-pills-toggle"
            aria-expanded="false" aria-controls="blog-pills-extra"
            data-label-open="もっと見る" data-label-close="閉じる">
      <span class="blog-pills-toggle-label">もっと見る</span>
      <i class="bi bi-chevron-down" aria-hidden="true"></i>
    </button>`;

  const extra = catItems.length === 0 ? '' : `
    <div class="blog-pills-extra" id="blog-pills-extra" hidden>
      <span class="blog-pills-extra-label">カテゴリーから探す</span>
      ${catItems.join('\n')}
    </div>`;

  return `<nav class="blog-pills-nav" aria-label="フィルタ">
    <div class="blog-pills">
      ${baseItems.join('\n')}
      ${toggle}
    </div>
    ${extra}
  </nav>`;
}

// ── サイドバー（おすすめ + カテゴリ一覧）─────────────────────
// おすすめ = article_role='main' を優先し、公開日新しい順で4件
//          （priority/featured フィールドは未導入のため main role を採用）
function pickRecommended(allPosts, n = 4) {
  const mains = allPosts.filter(p => p.article_role === 'main');
  const pool = mains.length >= n ? mains : allPosts;
  return pool.slice(0, n);
}

function renderSidebar(allPosts, { activeCategorySlug = null, activeMacroSlug = null } = {}) {
  const counts = new Map();
  for (const p of allPosts) {
    if (!p.category) continue;
    counts.set(p.category, (counts.get(p.category) || 0) + 1);
  }
  const recs = pickRecommended(allPosts, 4);
  const recItems = recs.map(p => {
    const cat = getCategoryMeta(p.category);
    const slug = cat ? cat.slug : 'misc';
    return `
    <li class="blog-side-rec">
      <a href="/blog/${escAttr(p.slug)}/" class="blog-side-rec-link">
        <span class="blog-side-rec-mark category--${slug}" aria-hidden="true"></span>
        <span class="blog-side-rec-body">
          <span class="blog-side-rec-cat">${escHtml(p.category || '')}</span>
          <span class="blog-side-rec-title">${escHtml(p.title)}</span>
        </span>
      </a>
    </li>`;
  }).join('\n');

  const catItems = CATEGORIES.map(c => {
    const cnt = counts.get(c.ja) || 0;
    if (cnt === 0) return '';
    const active = c.slug === activeCategorySlug ? 'is-active' : '';
    return `
    <li class="blog-side-cat-item ${active}">
      <a href="/blog/category/${c.slug}/" class="blog-side-cat-link">
        <span class="blog-side-cat-dot category--${c.slug}" aria-hidden="true"></span>
        <span class="blog-side-cat-name">${escHtml(c.ja)}</span>
        <span class="blog-side-cat-count">${cnt}</span>
      </a>
    </li>`;
  }).filter(Boolean).join('\n');

  return `
  <aside class="blog-sidebar" aria-label="ブログサイドバー">
    <section class="blog-side-block">
      <h2 class="blog-side-heading"><i class="bi bi-star-fill"></i> おすすめ記事</h2>
      <ul class="blog-side-rec-list">${recItems}</ul>
    </section>

    <section class="blog-side-block">
      <h2 class="blog-side-heading"><i class="bi bi-folder"></i> カテゴリーから探す</h2>
      <ul class="blog-side-cat-list">${catItems}</ul>
    </section>

    <section class="blog-side-block">
      <h2 class="blog-side-heading"><i class="bi bi-people"></i> 業種別ガイド</h2>
      <ul class="blog-side-cat-list">${renderHubSideItems(allPosts, activeMacroSlug)}</ul>
    </section>
  </aside>`;
}

// ── 業種別ガイド（サイドバー・トップ・一覧ページ）───────────────
function hubCountsOf(allPosts) {
  const counts = new Map();
  for (const p of allPosts) {
    const hub = hubMacroOf(p);
    if (hub) counts.set(hub, (counts.get(hub) || 0) + 1);
  }
  return counts;
}

function renderHubSideItems(allPosts, activeMacroSlug = null) {
  const counts = hubCountsOf(allPosts);
  return MACROS.map(m => {
    const cnt = counts.get(m.ja) || 0;
    if (cnt === 0) return '';
    const active = m.slug === activeMacroSlug ? 'is-active' : '';
    return `
    <li class="blog-side-cat-item ${active}">
      <a href="/blog/macro/${m.slug}/" class="blog-side-cat-link">
        <span class="blog-side-cat-dot" aria-hidden="true" style="background:var(--color-secondary);"></span>
        <span class="blog-side-cat-name">${escHtml(m.ja)}</span>
        <span class="blog-side-cat-count">${cnt}</span>
      </a>
    </li>`;
  }).filter(Boolean).join('\n');
}

// トップページ・記事一覧の「業種別ガイド」（10枚のリンク）
function renderHubGuideHtml(allPosts) {
  const counts = hubCountsOf(allPosts);
  return MACROS.map(m => {
    const cnt = counts.get(m.ja) || 0;
    if (cnt === 0) return '';
    const hub = HUB_CONTENT[m.slug] || {};
    return `
      <div class="col-6 col-md-4 col-lg-3">
        <a href="/blog/macro/${m.slug}/" class="hub-guide-link">
          <i class="bi ${m.icon}"></i>
          <span class="hub-guide-name">${escHtml(m.ja)}</span>
          <span class="hub-guide-sub">${escHtml(hub.tagline || '')}</span>
          <span class="hub-guide-count">${cnt}本</span>
        </a>
      </div>`;
  }).filter(Boolean).join('\n');
}

// /blog/macro/ の一覧カード
function renderHubIndexCardsHtml(allPosts) {
  const counts = hubCountsOf(allPosts);
  return MACROS.map(m => {
    const cnt = counts.get(m.ja) || 0;
    if (cnt === 0) return '';
    const hub = HUB_CONTENT[m.slug] || {};
    return `
      <div class="col-md-6 col-lg-4">
        <a href="/blog/macro/${m.slug}/" class="service-card hub-index-card">
          <div class="service-icon"><i class="bi ${m.icon}"></i></div>
          <div class="service-title">${escHtml(hub.h1 || `${m.ja}の税務ガイド`)}</div>
          <p class="service-desc">${escHtml(hub.tagline || '')}</p>
          <span class="service-link">記事 ${cnt}本を見る <i class="bi bi-arrow-right"></i></span>
        </a>
      </div>`;
  }).filter(Boolean).join('\n');
}

// ── 業種別の柱ページ（1ページ目）の各節 ──────────────────────────
function loadHubConfig() {
  try {
    return JSON.parse(fs.readFileSync(HUB_CONFIG_PATH, 'utf8'));
  } catch (_error) {
    return {};
  }
}

function loadPickupConfig() {
  try {
    return JSON.parse(fs.readFileSync(PICKUP_POSTS_PATH, 'utf8'));
  } catch (error) {
    console.warn(`[build] pickup-posts.json を読めないため案内枠を省略: ${error.message}`);
    return { netshop_core: [], netshop_services: [] };
  }
}

// loadPublishedPosts の戻り値だけを受け取り、未公開・不存在の slug は警告して除外する。
function resolvePickupContext(posts, config = loadPickupConfig(), logger = console) {
  const postsMap = new Map((posts || []).filter(p => p && p.slug).map(p => [p.slug, p]));
  const corePosts = [];
  const seenCore = new Set();
  for (const slug of Array.isArray(config.netshop_core) ? config.netshop_core : []) {
    if (seenCore.has(slug)) continue;
    seenCore.add(slug);
    const post = postsMap.get(slug);
    if (post) corePosts.push(post);
    else logger.warn(`[build] pickup 対象が存在しないか未公開のためスキップ: ${slug}`);
  }

  const services = [];
  const seenServices = new Set();
  for (const slug of Array.isArray(config.netshop_services) ? config.netshop_services : []) {
    if (seenServices.has(slug)) continue;
    seenServices.add(slug);
    const service = serviceInfo(slug);
    if (service) services.push(service);
    else logger.warn(`[build] pickup のサービスが未定義のためスキップ: ${slug}`);
  }

  return {
    corePosts,
    coreSlugs: new Set(corePosts.map(p => p.slug)),
    services,
    allPosts: [...(posts || [])],
  };
}

function isNetshopPost(post = {}) {
  return hubMacroOf(post) === '物販' || NETSHOP_PERSONAS.has(post.primary_persona || post.persona || '');
}

function renderPickupPostsHtml(context) {
  const corePosts = context && Array.isArray(context.corePosts) ? context.corePosts : [];
  if (corePosts.length === 0) return '';

  const serviceLabels = {
    'ebay-export': 'eBay 輸出・越境 EC の税務',
    'online-seller': 'ネット販売・せどり・フリマの税務',
  };
  const serviceButtons = (context.services || []).map(service =>
    `<a href="${escAttr(service.url)}" class="btn-outline-navy">${escHtml(serviceLabels[service.slug] || service.short || service.name)} <i class="bi bi-arrow-right"></i></a>`
  ).join('\n        ');

  return `
<section class="section-py bg-white" data-pickup-posts>
  <div class="container">
    <div class="text-center mb-5">
      <span class="section-label">Start Here</span>
      <h2 class="section-heading">ネット販売・eBay 輸出の消費税、まずここから</h2>
      <div class="divider-orange"></div>
      <p class="section-lead">還付の仕組みから必要書類、インボイスの影響まで。順番に読めば全体がつかめます。</p>
    </div>
    <div class="row g-4">
${corePosts.map((p, i) => renderLatestPostCard(p, 100 + i * 50)).join('\n')}
    </div>
    ${serviceButtons ? `<div class="text-center mt-5 d-flex flex-wrap justify-content-center gap-3">\n        ${serviceButtons}\n    </div>` : ''}
  </div>
</section>`;
}

function buildPickupBoxHtml(post, context) {
  const corePosts = context && Array.isArray(context.corePosts) ? context.corePosts : [];
  if (!isNetshopPost(post) || corePosts.length === 0) return '';

  const links = corePosts
    .filter(core => core.slug !== post.slug)
    .slice(0, 4)
    .map(core => `<li><a href="/blog/${escAttr(core.slug)}/">${escHtml(core.title)}</a></li>`)
    .join('\n        ');
  const serviceSlug = (post.primary_persona || post.persona) === 'ebay_export_seller'
    ? 'ebay-export'
    : 'online-seller';
  const service = serviceInfo(serviceSlug);

  return `
    <aside class="blog-related-article blog-pickup-box" data-pickup-box>
      <h2><i class="bi bi-collection"></i> ネット販売の消費税、基本から確認する</h2>
      <ul class="blog-pickup-list">
        ${links}
      </ul>
      ${service ? `<a class="blog-hub-link blog-hub-link--service" href="${escAttr(service.url)}"><i class="bi bi-briefcase"></i> ${escHtml(service.short)}について相談する</a>` : ''}
    </aside>`;
}

// 「まず読む記事」: hub-config.json の指定 → 無ければ点数の高い順（同点は新しい順）
function pickFeaturedPosts(hubPosts, featuredSlugs = [], n = 3) {
  const bySlug = new Map(hubPosts.map(p => [p.slug, p]));
  const picked = [];
  for (const slug of featuredSlugs || []) {
    const p = bySlug.get(slug);
    if (p && !picked.includes(p)) picked.push(p);
    if (picked.length >= n) return picked;
  }
  const score = (p) => (Number(p.customer_fit_score) || 0) + (Number(p.lead_value_score) || 0);
  const rest = hubPosts
    .map((p, i) => ({ p, s: score(p), i }))
    .filter(x => !picked.includes(x.p))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map(x => x.p);
  return picked.concat(rest).slice(0, n);
}

function renderHubPointsHtml(hub) {
  return (hub.points || []).map(t => `<li><i class="bi bi-check2-circle"></i>${escHtml(t)}</li>`).join('\n        ');
}

function renderHubFeaturedHtml(posts) {
  if (posts.length === 0) return `<div class="col-12"><p style="color:var(--color-text-muted);">記事は準備中です。</p></div>`;
  return posts.map((p, i) => renderLatestPostCard(p, 100 + i * 50)).join('\n');
}

function renderHubServicesHtml(hub) {
  return (hub.services || []).map(slug => {
    const s = serviceInfo(slug);
    if (!s) return '';
    return `
      <div class="col-md-6">
        <a href="${s.url}" class="service-card hub-service-card">
          <div class="service-icon"><i class="bi ${s.icon}"></i></div>
          <div class="service-title">${escHtml(s.name)}</div>
          <p class="service-desc">${escHtml(s.description)}</p>
          <span class="service-link">このサービスを見る <i class="bi bi-arrow-right"></i></span>
        </a>
      </div>`;
  }).join('\n');
}

function renderHubFaqHtml(hub) {
  return (hub.faq || []).map(q => `
      <details class="faq-item">
        <summary><span class="faq-q">Q</span>${escHtml(q.question)}<i class="bi bi-chevron-down faq-toggle"></i></summary>
        <div class="faq-a"><span class="faq-a-mark">A</span><p>${escHtml(q.answer)}</p></div>
      </details>`).join('\n');
}

// ── 記事の末尾: 業種ハブとサービスへのリンク（本文の外に付ける）──
function buildHubLinksHtml(post) {
  const macroJa = hubMacroOf(post);
  const macro = getMacroMeta(macroJa);
  const service = serviceForPost(post);
  const hubLink = macro
    ? `<a class="blog-hub-link" href="/blog/macro/${macro.slug}/"><i class="bi bi-collection"></i> ${escHtml(macroJa)}の記事をもっと読む</a>`
    : '';
  const serviceLink = service
    ? `<a class="blog-hub-link blog-hub-link--service" href="${service.url}"><i class="bi bi-briefcase"></i> ${escHtml(service.short)}について相談する</a>`
    : '';
  if (!hubLink && !serviceLink) return '';
  return `
    <div class="blog-hub-links">
      ${hubLink}
      ${serviceLink}
    </div>`;
}

// ── ページネーション ─────────────────────────────────────────
// basePath は末尾 / で終わる前提（例: '/blog/', '/blog/category/shotoku/'）。
// page=1 は basePath そのもの、それ以降は basePath + 'page/N/'。
function paginate(posts, perPage = POSTS_PER_PAGE) {
  const pages = [];
  for (let i = 0; i < posts.length; i += perPage) {
    pages.push(posts.slice(i, i + perPage));
  }
  if (pages.length === 0) pages.push([]); // 0件でも 1ページは出す
  return pages;
}

function pageUrl(basePath, pageNum) {
  if (pageNum <= 1) return basePath;
  return `${basePath}page/${pageNum}/`;
}

function renderPagination(currentPage, totalPages, basePath) {
  if (totalPages <= 1) return '';
  const prev = currentPage > 1
    ? `<a class="blog-pg-link" href="${pageUrl(basePath, currentPage - 1)}" rel="prev"><i class="bi bi-chevron-left"></i> 前へ</a>`
    : `<span class="blog-pg-link is-disabled"><i class="bi bi-chevron-left"></i> 前へ</span>`;
  const next = currentPage < totalPages
    ? `<a class="blog-pg-link" href="${pageUrl(basePath, currentPage + 1)}" rel="next">次へ <i class="bi bi-chevron-right"></i></a>`
    : `<span class="blog-pg-link is-disabled">次へ <i class="bi bi-chevron-right"></i></span>`;

  const nums = [];
  for (let i = 1; i <= totalPages; i++) {
    if (i === currentPage) {
      nums.push(`<span class="blog-pg-num is-active" aria-current="page">${i}</span>`);
    } else {
      nums.push(`<a class="blog-pg-num" href="${pageUrl(basePath, i)}">${i}</a>`);
    }
  }
  return `
  <nav class="blog-pagination" aria-label="ページネーション">
    ${prev}
    <span class="blog-pg-nums">${nums.join('')}</span>
    ${next}
  </nav>`;
}

// ── 一覧グリッド HTML（カード + 空表示） ────────────────────────
function renderListGrid(posts) {
  if (posts.length === 0) {
    return `<div class="blog-empty"><p>該当する記事はまだありません。</p></div>`;
  }
  return `<div class="blog-list-grid">\n${posts.map(p => renderArticleCard(p)).join('\n')}\n</div>`;
}

// ── 1 ページぶんの HTML を組み立てる（共通） ────────────────────
// vars: { TITLE, PAGE_HEADING, META_DESCRIPTION, FILTER_HINT, CANONICAL, ... }
function buildListPageHtml({
  tpl, allPosts, pagePosts, currentPage, totalPages, basePath,
  vars, activeCategorySlug = null, activeMacroSlug = null,
}) {
  // 「すべて」を active 表示するのは /blog/ ルート（カテゴリ/マクロ未適用）に限る
  const allRoot = activeCategorySlug == null && activeMacroSlug == null;
  const pills    = renderMacroPills(allPosts, {
    activeSlug: activeMacroSlug, allRoot, activeCategorySlug,
  });
  const sidebar  = renderSidebar(allPosts, { activeCategorySlug, activeMacroSlug });
  const grid     = renderListGrid(pagePosts);
  const pg       = renderPagination(currentPage, totalPages, basePath);
  const canonical = vars.CANONICAL || pageUrl(basePath, currentPage);

  // パンくず: ホーム › 税務コラム › {見出し}（/blog/ 自体は2段）
  const crumbs = [{ name: 'ホーム', url: '/' }, { name: '税務コラム', url: '/blog/' }];
  if (basePath !== '/blog/') crumbs.push({ name: stripTags(vars.PAGE_HEADING), url: basePath });
  // 業種別の柱ページ（1ページ目）は FAQ の構造化データも出す
  const hubFaq = currentPage === 1 && vars.HUB ? faqSchema(vars.HUB.faq) : null;
  const structured = jsonLdScripts([
    organizationSchema(),
    personSchema(),
    breadcrumbSchema(crumbs),
    hubFaq,
  ]);

  return render(tpl, {
    PAGE_TITLE:        vars.PAGE_TITLE,
    PAGE_HEADING:      vars.PAGE_HEADING,
    PAGE_LEAD:         vars.PAGE_LEAD || '',
    META_DESCRIPTION:  vars.META_DESCRIPTION,
    SECTION_LABEL:     vars.SECTION_LABEL || 'Tax Column',
    FILTER_HINT:       vars.FILTER_HINT || '',
    CANONICAL_URL:     canonical,
    PILLS_HTML:        pills,
    SIDEBAR_HTML:      sidebar,
    POSTS_HTML:        grid,
    PAGINATION_HTML:   pg,
    BREADCRUMB_HTML:   breadcrumbHtml(crumbs),
    STRUCTURED_DATA:   structured,
    ...(vars.EXTRA || {}),
  });
}

// ── 関連記事HTML生成（公開済み・類似度 0.1 以上から最大 3 本）────
function buildRelatedArticlesHtml(post, postsMap, pickupContext) {
  const selected = [];
  const selectedSlugs = new Set();
  const isNetshop = isNetshopPost(post);
  const coreSlugs = pickupContext && pickupContext.coreSlugs instanceof Set
    ? pickupContext.coreSlugs
    : new Set();

  function add(candidate, isPair = false) {
    if (!candidate || candidate.slug === post.slug || selectedSlugs.has(candidate.slug)) return false;
    if (!isPublished(candidate)) return false;
    if (isNetshop && coreSlugs.has(candidate.slug)) return false;
    selected.push({ post: candidate, isPair });
    selectedSlugs.add(candidate.slug);
    return true;
  }

  const pair = post.related_slug && postsMap instanceof Map ? postsMap.get(post.related_slug) : null;
  if (pair && isPublished(pair)) {
    if (!(isNetshop && coreSlugs.has(pair.slug))) {
      add(pair, true);
    } else {
      // 物販の中核枠と重なるペアは、従来どおり別の物販記事に差し替える。
      const replacement = (pickupContext && Array.isArray(pickupContext.allPosts)
        ? pickupContext.allPosts
        : [...postsMap.values()]
      ).find(candidate =>
        candidate && candidate.slug !== post.slug &&
        !coreSlugs.has(candidate.slug) &&
        isNetshopPost(candidate) &&
        isPublished(candidate)
      );
      add(replacement, true);
    }
  }

  const currentHub = hubMacroOf(post);
  const candidates = [...(postsMap instanceof Map ? postsMap.values() : [])]
    .filter(candidate =>
      candidate &&
      candidate.slug !== post.slug &&
      !selectedSlugs.has(candidate.slug) &&
      isPublished(candidate) &&
      !(isNetshop && coreSlugs.has(candidate.slug))
    )
    .map(candidate => ({
      post: candidate,
      sameHub: hubMacroOf(candidate) === currentHub,
      score: similarityScore(post, candidate).score,
      publishedAt: new Date(candidate.publish_at).getTime() || 0,
    }))
    .filter(candidate => candidate.score >= 0.1)
    .sort((a, b) =>
      Number(b.sameHub) - Number(a.sameHub) ||
      b.score - a.score ||
      b.publishedAt - a.publishedAt ||
      String(a.post.slug).localeCompare(String(b.post.slug))
    );

  for (const candidate of candidates) {
    add(candidate.post);
    if (selected.length >= 3) break;
  }
  if (selected.length === 0) return '';

  const items = selected.map(({ post: related, isPair }) => {
    const label = isPair
      ? `<small>${escHtml(post.related_link_text || 'あわせて読みたい')}</small>`
      : '';
    return `
        <div class="blog-related-item">
          ${label}
          <a href="/blog/${escAttr(related.slug)}/" class="blog-related-link">
            <span class="blog-related-title">${escHtml(related.title)}</span>
            <span class="blog-related-summary">${escHtml(related.summary || '')}</span>
            <span class="blog-related-more">この記事を読む <i class="bi bi-arrow-right"></i></span>
          </a>
        </div>`;
  }).join('');

  return `
    <div class="blog-related-article">
      <h3><i class="bi bi-link-45deg"></i> 関連記事</h3>
      <div class="blog-related-list">${items}
      </div>
    </div>`;
}

// 既存の呼び出し元との互換性を保つ。
function buildRelatedArticleHtml(post, postsMap, pickupContext) {
  return buildRelatedArticlesHtml(post, postsMap, pickupContext);
}

function buildSourcesHtml(post) {
  const sources = [{ url: post.source_url || '', title: post.source_title || post.source_url || '' }];
  for (const n of [2, 3, 4]) {
    const url = post[`source_${n}_url`];
    if (!url) continue;
    sources.push({ url, title: post[`source_${n}_title`] || url });
  }
  const links = sources.map(source =>
    `<a href="${escAttr(source.url)}" target="_blank" rel="noopener noreferrer">${escHtml(source.title)}</a>`);
  return `参考：${links.join('、')}`;
}

// ── 記事ページ生成 ──────────────────────────────────────────────
function generatePost(post, tpl, postsMap, publishConfig, pickupContext) {
  headingState.reset();
  const withTerms = linkInternal(normalizeBold(post._body), {
    terms: internalLinkTerms,
    placements: internalLinkPlacements,
    post,
    postsMap,
    isPublished,
    hubMacroOf,
    coreSlugs: pickupContext && pickupContext.coreSlugs instanceof Set
      ? pickupContext.coreSlugs
      : new Set(),
  });
  console.log(`[build]   ℹ ${post.slug}: 文脈リンク ${withTerms.stats.terms.linked} 件・指定リンク ${withTerms.stats.placements.linked} 件`);

  // 本文中の「国税庁タックスアンサー No.XXXX」をクリック可能リンクに変換
  // （過去記事のソース .md は変更せず、ビルド時の HTML 生成段階で適用）
  // 税以外の論点（社会保険など）に触れる記事では、本文中の官庁名も
  // その記事に適用された非税出典（official-sources.js）へリンクする。
  // 本文側のリンクも残すことで、複数出典を持たない既存記事の導線を変えない。
  const { markdown: linkedBody, stats } = linkCitations(withTerms.markdown, {
    agencyLinks: agencyLinksForTopic(post),
    onMiss: ({ no, matched }) => {
      console.warn(`[build]   ⚠ 出典番号がカタログ未収録: ${matched} (${post.slug}) — tax-authority-refs.js への追加を検討`);
    },
  });
  if (stats.guessed > 0) {
    console.log(`[build]   ℹ ${post.slug}: 出典リンク化 ${stats.linked} 件（うち推定 ${stats.guessed} 件 → カタログ追加候補）`);
  }
  if (stats.agenciesLinked > 0) {
    console.log(`[build]   ℹ ${post.slug}: 官庁名リンク化 ${stats.agenciesLinked} 件（${stats.agencies.join(' / ')}）`);
  }
  let htmlBody = marked(linkedBody)
    .replace(/<table>/g, '<div class="table-wrapper"><table>')
    .replace(/<\/table>/g, '</table></div>');
  const tocHtml = buildTocHtml(htmlBody);
  if (tocHtml) htmlBody = htmlBody.replace(/<h2\b/, `${tocHtml}\n<h2`);
  const publishDateISO = toISO(post.publish_at);
  const updatedDateISO = toISO(post.updated_at || post.publish_at);
  const publishDate    = formatDate(post.publish_at);
  const updatedDate    = formatDate(post.updated_at);

  const updatedDateHtml = updatedDate && updatedDate !== publishDate
    ? `<span>更新日：${updatedDate}</span>`
    : '';

  const postUrl = `${BASE_URL}/blog/${post.slug}/`;

  // 記事の構造化データ。publisher / author は事務所・代表の @id を参照する。
  const structuredData = JSON.stringify(articleSchema({
    title: post.title,
    description: post.summary || '',
    url: postUrl,
    datePublished: publishDateISO,
    dateModified: updatedDateISO,
  })).replace(/</g, '\\u003c');

  // パンくず: ホーム › 税務コラム › {カテゴリ} › {記事}。
  // カテゴリが一覧の定義に無い（例: 法人税）ときはカテゴリ段を省く。
  const catMeta = getCategoryMeta(post.category);
  const crumbs = [{ name: 'ホーム', url: '/' }, { name: '税務コラム', url: '/blog/' }];
  if (catMeta) crumbs.push({ name: catMeta.ja, url: `/blog/category/${catMeta.slug}/` });
  crumbs.push({ name: post.title, url: `/blog/${post.slug}/` });

  // FAQ（「## よくある質問」節がある記事だけ）
  const faq = extractFaq(post._body);
  if (faq.length > 0) buildStats.faqPosts++;
  buildStats.authorBoxPosts++;

  const extraStructuredData = jsonLdScripts([
    organizationSchema(),
    personSchema(),
    breadcrumbSchema(crumbs),
    faqSchema(faq),
  ]);

  const relatedArticleHtml = buildRelatedArticleHtml(post, postsMap, pickupContext);
  const simulatorCtaHtml = generateSimulatorCta(post, publishConfig);

  return render(tpl, {
    TITLE:            escHtml(post.title),
    META_DESCRIPTION: escHtml(post.summary || ''),
    SLUG:             escAttr(post.slug),
    CATEGORY:         escHtml(post.category || ''),
    PUBLISH_DATE:     publishDate,
    UPDATED_DATE_HTML: updatedDateHtml,
    PUBLISH_AT_ISO:   publishDateISO,
    UPDATED_AT_ISO:   updatedDateISO,
    BODY:             htmlBody,
    SIMULATOR_CTA_HTML: simulatorCtaHtml,
    SOURCES_HTML:     buildSourcesHtml(post),
    STRUCTURED_DATA:  structuredData,
    EXTRA_STRUCTURED_DATA: extraStructuredData,
    BREADCRUMB_HTML:  breadcrumbHtml(crumbs),
    RELATED_ARTICLE_HTML: relatedArticleHtml,
    PICKUP_BOX_HTML:  buildPickupBoxHtml(post, pickupContext),
    HUB_LINKS_HTML:   buildHubLinksHtml(post),
  });
}

// ── HTML エスケープ ──────────────────────────────────────────────
function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
function escAttr(str) {
  return String(str).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function stripTags(str) {
  return String(str || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}

function loadServiceSegments(filePath = SERVICE_SEGMENTS_PATH) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

// 未知のサービスや実在しないハブは、リンク切れを作らず警告だけに留める。
function prepareServiceSegments(config, warn = console.warn) {
  const prepared = {};
  for (const [serviceSlug, entries] of Object.entries(config || {})) {
    if (serviceSlug === '_note') continue;
    if (!serviceInfo(serviceSlug)) {
      warn(`[build] サービス区分の設定をスキップ: 未知のサービス slug「${serviceSlug}」`);
      continue;
    }
    if (!Array.isArray(entries)) {
      warn(`[build] サービス区分の設定をスキップ: ${serviceSlug} は配列ではありません`);
      continue;
    }
    prepared[serviceSlug] = entries.filter((entry) => {
      if (!entry || typeof entry.label !== 'string' || typeof entry.blurb !== 'string') {
        warn(`[build] サービス区分の項目をスキップ: ${serviceSlug} の label / blurb が不正です`);
        return false;
      }
      if (!HUB_CONTENT[entry.hub]) {
        warn(`[build] サービス区分の項目をスキップ: 実在しないハブ「${entry.hub || ''}」`);
        return false;
      }
      return true;
    });
  }
  return prepared;
}

function renderServiceSegmentsHtml(serviceSlug, config) {
  const entries = Array.isArray(config && config[serviceSlug]) ? config[serviceSlug] : [];
  if (entries.length === 0) return '';

  const cards = entries.map(entry => `
      <div class="col-md-6 col-lg-4">
        <div class="service-card">
          <h3 class="service-title">${escHtml(entry.label)}</h3>
          <p class="service-desc">${escHtml(entry.blurb)}</p>
          <a href="/blog/macro/${escAttr(entry.hub)}/" class="service-link">業種別ガイドを読む <i class="bi bi-arrow-right"></i></a>
        </div>
      </div>`).join('\n');

  return `<section class="section-py" aria-labelledby="service-segments-heading">
  <div class="container">
    <div class="text-center mb-5">
      <span class="section-label">For You</span>
      <h2 class="section-heading" id="service-segments-heading">対応している業種・働き方</h2>
      <div class="divider-orange"></div>
    </div>
    <div class="row g-4 justify-content-center">${cards}
    </div>
  </div>
</section>`;
}

// ── パンくず（表示用）────────────────────────────────────────────
// style.css の .breadcrumb-custom（濃色背景向け）をそのまま使う。
// 最後の要素は現在ページなのでリンクにしない。
function breadcrumbHtml(items) {
  const list = (items || []).filter(i => i && i.name);
  if (list.length === 0) return '';
  const parts = list.map((item, i) => {
    const last = i === list.length - 1;
    return last
      ? `<span aria-current="page">${escHtml(item.name)}</span>`
      : `<a href="${escAttr(item.url)}">${escHtml(item.name)}</a>`;
  });
  return `<nav class="breadcrumb-custom" aria-label="パンくず">${parts.join('<span class="sep">›</span>')}</nav>`;
}

// ── 静的ページの最終更新日（sitemap の lastmod 用）──────────────
// git の最終コミット日を使う。取れない環境（浅いクローンなど）では空にして省略する。
function gitLastCommitDate(relPath) {
  try {
    const out = execFileSync('git', ['log', '-1', '--format=%cs', '--', relPath], {
      cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(out) ? out : '';
  } catch (_error) {
    return '';
  }
}

// ── 静的ページの <head> 共通部分 ─────────────────────────────────
// canonical / OG をページごとの値で埋める。404・送信完了・noindex のページは検索対象外なので canonical を出さない。
const NO_CANONICAL_PAGES = new Set(['404.html', 'contact-thanks.html']);
// <meta name="robots" content="...noindex..."> がテンプレートにあるページ（検索対象外）
function hasRobotsNoindex(src) {
  return /<meta\s+name="robots"\s+content="[^"]*\bnoindex\b[^"]*"\s*\/?>/i.test(String(src || ''));
}
function renderHeadCommon(entry, src) {
  const titleMatch = src.match(/<title>([\s\S]*?)<\/title>/i);
  const descMatch  = src.match(/<meta\s+name="description"\s+content="([^"]*)"/i);
  let head = render(HEAD_COMMON_TPL, {
    CANONICAL_PATH:  entry.pathname,
    OG_TYPE:         'website',
    OG_TITLE:        titleMatch ? titleMatch[1].trim() : '毛利順活税理士事務所',
    OG_DESCRIPTION:  descMatch ? descMatch[1] : '',
  });
  if (NO_CANONICAL_PAGES.has(entry.src) || hasRobotsNoindex(src)) {
    head = head.split('\n').filter(line => !/rel="canonical"/.test(line)).join('\n');
  }
  return head.trim();
}

// ── トップページ用: 最新記事カード（style.css の .post-card を使用）──
function renderLatestPostCard(p, delay) {
  const date = formatDate(p.publish_at);
  return `
      <div class="col-md-4">
        <article class="post-card">
          <a href="/blog/${escAttr(p.slug)}/" class="post-card-link">
            <div class="post-card-meta">
              <span class="post-card-category">${escHtml(p.category || '記事')}</span>
              <time class="post-card-date" datetime="${escAttr(toISO(p.publish_at))}">${date}</time>
            </div>
            <h3 class="post-card-title">${escHtml(p.title)}</h3>
            <p class="post-card-summary">${escHtml(p.summary || '')}</p>
            <span class="post-card-more">続きを読む <i class="bi bi-arrow-right"></i></span>
          </a>
        </article>
      </div>`;
}

function renderLatestPostsHtml(posts, n = 3) {
  const latest = posts.slice(0, n);
  if (latest.length === 0) {
    return `<div class="col-12 text-center"><p style="color:var(--color-text-muted);">記事は準備中です。</p></div>`;
  }
  return latest.map((p, i) => renderLatestPostCard(p, 100 + i * 50)).join('\n');
}

// ── 静的ページの一覧 ─────────────────────────────────────────────
// 出力先の規則（2026-09-03 段階2）:
//   templates/pages/<name>.html        → /<name>.html        （従来。既存URLを壊さない）
//   templates/pages/<dir>/<name>.html  → /<dir>/<name>/       （例: /services/ebay-export/）
//   DIR_OUTPUT_PAGES に載る直下のファイル → /<name>/            （例: /pricing/ /area/）
// templates/pages/tools/ はシミュレーター用で対象外（publish-prep が扱う）。
const DIR_OUTPUT_PAGES = new Set(['pricing.html', 'area.html']);
const EXCLUDED_PAGE_DIRS = new Set(['tools']);

function listStaticPages() {
  if (!fs.existsSync(PAGES_DIR)) return [];
  const entries = [];
  for (const name of fs.readdirSync(PAGES_DIR).sort()) {
    const full = path.join(PAGES_DIR, name);
    const stat = fs.statSync(full);
    if (stat.isFile() && name.endsWith('.html')) {
      const base = name.replace(/\.html$/, '');
      if (DIR_OUTPUT_PAGES.has(name)) {
        entries.push({ src: name, out: path.join(base, 'index.html'), pathname: `/${base}/` });
      } else {
        entries.push({ src: name, out: name, pathname: name === 'index.html' ? '/' : `/${name}` });
      }
    } else if (stat.isDirectory() && !EXCLUDED_PAGE_DIRS.has(name)) {
      for (const sub of fs.readdirSync(full).filter(f => f.endsWith('.html')).sort()) {
        const base = sub.replace(/\.html$/, '');
        entries.push({ src: `${name}/${sub}`, out: path.join(name, base, 'index.html'), pathname: `/${name}/${base}/` });
      }
    }
  }
  return entries;
}

// 従来の呼び出し互換（直下の *.html だけ）
function listStaticPageFiles() {
  return listStaticPages().filter(e => !e.src.includes('/')).map(e => e.src);
}

// ── 静的ページ内の記述から拾うもの ──────────────────────────────
// パンくず（<div class="breadcrumb-custom">…</div>）を読み、BreadcrumbList の材料にする。
function parseStaticBreadcrumb(src) {
  const m = String(src || '').match(/<div class="breadcrumb-custom">([\s\S]*?)<\/div>/);
  if (!m) return [];
  const inner = m[1];
  const items = [];
  const linkRe = /<a href="([^"]*)">([\s\S]*?)<\/a>/g;
  let lm;
  let lastIndex = 0;
  while ((lm = linkRe.exec(inner)) !== null) {
    items.push({ name: stripTags(lm[2]), url: lm[1] });
    lastIndex = linkRe.lastIndex;
  }
  const tail = stripTags(inner.slice(lastIndex).replace(/<span class="sep">[\s\S]*?<\/span>/g, ' '));
  if (tail) items.push({ name: tail });
  return items;
}

// 関連記事の条件（<meta name="x-related-posts" content="...">）。
//   tax_domain=a,b;persona=x;pain=p;keyword=語1,語2   … どれか1つでも当たれば対象
function parseRelatedSpec(src) {
  const m = String(src || '').match(/<meta name="x-related-posts" content="([^"]*)">/);
  if (!m) return null;
  const spec = { tax_domain: [], persona: [], pain: [], keyword: [] };
  for (const part of m[1].split(';')) {
    const [key, value] = part.split('=').map(s => (s || '').trim());
    if (!key || !value || !(key in spec)) continue;
    spec[key] = value.split(',').map(s => s.trim()).filter(Boolean);
  }
  return spec;
}

function selectRelatedPosts(posts, spec, n = 3) {
  if (!spec) return [];
  // 当たり方に強弱を付ける。題名・検索意図に語がある記事を先に、本文だけの記事は後に。
  //   3: tax_domain / persona / pain の一致、または題名・検索意図に語がある
  //   2: 要約に語がある
  //   1: 本文に語がある
  const score = (p) => {
    if (spec.tax_domain.includes(p.tax_domain)) return 3;
    if (spec.persona.includes(p.primary_persona)) return 3;
    if (spec.pain.includes(p.pain_point)) return 3;
    if (spec.keyword.length === 0) return 0;
    const strong = `${p.title || ''} ${p.search_intent || ''}`;
    if (spec.keyword.some(k => strong.includes(k))) return 3;
    if (spec.keyword.some(k => String(p.summary || '').includes(k))) return 2;
    if (spec.keyword.some(k => String(p._body || '').includes(k))) return 1;
    return 0;
  };
  // posts は公開日の降順に並んでいる（同点なら新しい順のまま）
  return posts
    .map((p, i) => ({ p, s: score(p), i }))
    .filter(x => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, n)
    .map(x => x.p);
}

function renderRelatedPostsHtml(posts, spec) {
  const picked = selectRelatedPosts(posts, spec, 3);
  if (picked.length === 0) {
    return `<div class="col-12 text-center"><p style="color:var(--color-text-muted);">記事は準備中です。</p></div>`;
  }
  return picked.map((p, i) => renderLatestPostCard(p, 100 + i * 50)).join('\n');
}

// ── 静的ページ生成 ──────────────────────────────────────────────
function buildStaticPages(posts, pickupContext = resolvePickupContext(posts || []), options = {}) {
  if (!fs.existsSync(PAGES_DIR)) return;

  const pages = listStaticPages();
  console.log(`[build] 静的ページ: ${pages.length} 件`);

  const latestPostsHtml = renderLatestPostsHtml(posts || []);
  const pickupPostsHtml = renderPickupPostsHtml(pickupContext);
  const rawServiceSegments = Object.prototype.hasOwnProperty.call(options, 'serviceSegments')
    ? options.serviceSegments
    : loadServiceSegments();
  const serviceSegments = prepareServiceSegments(rawServiceSegments, options.warn || console.warn);

  for (const entry of pages) {
    const src = fs.readFileSync(path.join(PAGES_DIR, entry.src), 'utf8');
    const titleMatch = src.match(/<title>([\s\S]*?)<\/title>/i);
    const descMatch  = src.match(/<meta\s+name="description"\s+content="([^"]*)"/i);
    const h1Match    = src.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    const pageUrlAbs = `${BASE_URL}${entry.pathname}`;

    // 事務所・代表の構造化データを全ページに。トップだけ WebSite も付ける。
    // パンくず・FAQ はページ内の記述から拾う。サービス専用ページには Service も付ける。
    // 対応地域ページだけ areaServed を47都道府県にする（住所は出さない）
    const schemas = [organizationSchema({ prefectures: entry.pathname === '/area/' }), personSchema()];
    if (entry.src === 'index.html') schemas.push(websiteSchema());
    schemas.push(breadcrumbSchema(parseStaticBreadcrumb(src)));
    schemas.push(faqSchema(extractFaqFromHtml(src)));
    if (entry.pathname.startsWith('/services/')) {
      schemas.push(serviceSchema({
        name: h1Match ? stripTags(h1Match[1]) : (titleMatch ? titleMatch[1].trim() : ''),
        description: descMatch ? descMatch[1] : '',
        url: pageUrlAbs,
      }));
    }
    const structured = `  ${jsonLdScripts(schemas)}\n</head>`;

    const relatedSpec = parseRelatedSpec(src);
    const serviceSlug = (entry.pathname.match(/^\/services\/([^/]+)\/$/) || [])[1] || '';
    const html = injectAnalyticsBeacon(injectPartials(src))
      .replace(/\s*<meta name="x-related-posts" content="[^"]*">/, '')
      .replace(/\{\{HEAD_COMMON\}\}/g, renderHeadCommon(entry, src))
      .replace(/\{\{LATEST_POSTS_HTML\}\}/g, latestPostsHtml)
      .replace(/\{\{PICKUP_POSTS_HTML\}\}/g, pickupPostsHtml)
      .replace(/\{\{HUB_GUIDE_HTML\}\}/g, () => renderHubGuideHtml(posts || []))
      .replace(/\{\{RELATED_POSTS_HTML\}\}/g, () => renderRelatedPostsHtml(posts || [], relatedSpec))
      .replace(/\{\{SERVICE_SEGMENTS_HTML\}\}/g, () => renderServiceSegmentsHtml(serviceSlug, serviceSegments))
      .replace('</head>', structured);

    const outPath = path.join(ROOT, entry.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    writeGeneratedHtml(outPath, html, { pathname: entry.pathname });
    console.log(`[build]   → ${entry.out.replace(/\\/g, '/')}`);
  }
}

function writeAnalyticsPageMap(posts) {
  const map = {};
  // 404 は計測対象にしない（検索対象外・存在しないURLへのアクセス）
  for (const entry of listStaticPages().filter(e => e.src !== '404.html')) {
    const raw = fs.readFileSync(path.join(PAGES_DIR, entry.src), 'utf8');
    const match = raw.match(/<title>([\s\S]*?)<\/title>/i);
    const title = match ? match[1].trim().replace(/｜毛利順活税理士事務所$/, '') : entry.src;
    map[entry.pathname] = title;
  }
  map['/blog/'] = '税務コラム';
  map['/blog/macro/'] = '業種別ガイド';
  for (const post of posts) if (post.slug) map[`/blog/${post.slug}/`] = post.title || post.slug;
  for (const category of CATEGORIES) {
    if (posts.some(post => post.category === category.ja)) map[`/blog/category/${category.slug}/`] = `${category.ja}の記事一覧`;
  }
  for (const macro of MACROS) {
    if (posts.some(post => hubMacroOf(post) === macro.ja)) map[`/blog/macro/${macro.slug}/`] = `${macro.ja}向けの記事`;
  }
  fs.writeFileSync(path.join(ROOT, 'analytics-page-map.json'), `${JSON.stringify(map, null, 2)}\n`, 'utf8');
  console.log(`[build]   → analytics-page-map.json (${Object.keys(map).length} 件)`);
}

// ── エントリポイント ────────────────────────────────────────────
function main() {
  const posts = loadPublishedPosts();
  const publishConfig = validatePublishConfig(JSON.parse(
    fs.readFileSync(PUBLISH_CONFIG_PATH, 'utf8')
  ));
  console.log(`[build] 公開済み記事: ${posts.length} 件`);

  // 業種ハブへの所属を決める（frontmatter は変更しない。ペルソナ→業種で全記事を振り分ける）
  const hubCounts = assignHubMacro(posts);
  const hubSummary = [...hubCounts.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}:${v}`).join(', ');
  console.log(`[build] 業種ハブへの振り分け: ${posts.length} 件（${hubSummary}）`);
  const pickupContext = resolvePickupContext(posts);

  // 1. 静的ページ生成（テンプレートにパーシャルと最新記事を注入してルートへ出力）
  console.log('[build] 静的ページを生成しています...');
  buildStaticPages(posts, pickupContext);

  // 2. ブログ記事生成
  console.log('[build] ブログ記事を生成しています...');

  fs.mkdirSync(BLOG_OUT, { recursive: true });

  // テンプレート読み込み → パーシャル注入
  const listTpl = injectAnalyticsBeacon(injectPartials(readTemplate('blog-list.html')));
  const postTpl = injectAnalyticsBeacon(injectPartials(readTemplate('blog-post.html')));
  const hubTpl  = injectAnalyticsBeacon(injectPartials(readTemplate('blog-hub.html')));
  const hubIndexTpl = injectAnalyticsBeacon(injectPartials(readTemplate('blog-hub-index.html')));

  // slug → post のマップ（関連記事リンク用）
  const postsMap = new Map();
  for (const post of posts) {
    if (post.slug) postsMap.set(post.slug, post);
  }

  // 記事ページ
  for (const post of posts) {
    if (!post.slug) {
      console.warn(`[build] slug が未設定のためスキップ: ${post._file}`);
      continue;
    }
    const dir = path.join(BLOG_OUT, post.slug);
    fs.mkdirSync(dir, { recursive: true });
    const html = generatePost(post, postTpl, postsMap, publishConfig, pickupContext);
    writeGeneratedHtml(path.join(dir, 'index.html'), html);
    console.log(`[build]   → blog/${post.slug}/index.html`);
  }

  // 一覧ページ（全件 + ページネーション）
  writePaginatedListing({
    tpl: listTpl,
    allPosts: posts,
    targetPosts: posts,
    basePath: '/blog/',
    outDir: BLOG_OUT,
    vars: {
      PAGE_TITLE:       '税務コラム｜毛利順活税理士事務所',
      PAGE_HEADING:     '税務コラム',
      PAGE_LEAD:        'eBay輸出・EC物販・クリエイター・相続など、<br class="d-none d-md-inline">実務に役立つ税務情報をお届けします。',
      META_DESCRIPTION: 'eBay輸出・EC物販・フリーランス・相続など、実務に役立つ税務情報をお届けします。毛利順活税理士事務所の税務コラム。',
    },
  });

  // カテゴリ別ページ
  for (const c of CATEGORIES) {
    const filtered = posts.filter(p => p.category === c.ja);
    if (filtered.length === 0) continue;
    writePaginatedListing({
      tpl: listTpl,
      allPosts: posts,
      targetPosts: filtered,
      basePath: `/blog/category/${c.slug}/`,
      outDir: path.join(BLOG_OUT, 'category', c.slug),
      activeCategorySlug: c.slug,
      vars: {
        PAGE_TITLE:       `${c.ja}に関する記事一覧｜税務コラム`,
        PAGE_HEADING:     `${c.ja}の記事一覧`,
        PAGE_LEAD:        `${c.ja}に関する実務情報をまとめてお届けします。`,
        META_DESCRIPTION: `${c.ja}に関する実務情報の一覧。毛利順活税理士事務所の税務コラム。`,
        SECTION_LABEL:    'Category',
      },
    });
  }

  // 業種別ガイドの入口 /blog/macro/
  {
    const crumbs = [{ name: 'ホーム', url: '/' }, { name: '税務コラム', url: '/blog/' }, { name: '業種別ガイド', url: '/blog/macro/' }];
    const html = render(hubIndexTpl, {
      HUB_CARDS_HTML:  renderHubIndexCardsHtml(posts),
      BREADCRUMB_HTML: breadcrumbHtml(crumbs),
      STRUCTURED_DATA: jsonLdScripts([organizationSchema(), personSchema(), breadcrumbSchema(crumbs)]),
    });
    fs.mkdirSync(path.join(BLOG_OUT, 'macro'), { recursive: true });
    writeGeneratedHtml(path.join(BLOG_OUT, 'macro', 'index.html'), html);
    console.log('[build]   → blog/macro/index.html');
  }

  // マクロ（業種）別ページ。1ページ目は柱ページ（論点・まず読む記事・サービス・FAQ）、
  // 2ページ目以降は従来の一覧。文章は scripts/lib/hub-content.js、指定記事は data/hub-config.json。
  const hubConfig = loadHubConfig();
  for (const m of MACROS) {
    const filtered = posts.filter(p => hubMacroOf(p) === m.ja);
    if (filtered.length === 0) continue;
    const hub = HUB_CONTENT[m.slug];
    const featured = hub ? pickFeaturedPosts(filtered, (hubConfig[m.slug] || {}).featured || [], 3) : [];
    const heading = hub ? hub.h1 : `${m.ja}向けの記事`;
    const lead    = hub ? hub.lead : `${m.ja}に関わる方への実務情報をまとめています。`;
    writePaginatedListing({
      tpl: listTpl,
      firstPageTpl: hub ? hubTpl : null,
      allPosts: posts,
      targetPosts: filtered,
      basePath: `/blog/macro/${m.slug}/`,
      outDir: path.join(BLOG_OUT, 'macro', m.slug),
      activeMacroSlug: m.slug,
      vars: {
        PAGE_TITLE:       `${heading}｜税務コラム`,
        PAGE_HEADING:     heading,
        PAGE_LEAD:        lead,
        META_DESCRIPTION: lead.length > 120 ? `${lead.slice(0, 117)}…` : lead,
        SECTION_LABEL:    'Industry Guide',
        HUB:              hub || null,
        EXTRA: hub ? {
          HUB_POINTS_HTML:   renderHubPointsHtml(hub),
          HUB_FEATURED_HTML: renderHubFeaturedHtml(featured),
          HUB_SERVICES_HTML: renderHubServicesHtml(hub),
          HUB_FAQ_HTML:      renderHubFaqHtml(hub),
        } : {},
      },
    });
  }

  writeAnalyticsPageMap(posts);

  // 全ツールOFFでも、停止判定用statusと訂正履歴は常に更新する。
  console.log('[build] シミュレーター公開ファイルを生成しています...');
  const simulatorPublishing = generateSimulatorPublishing({ config: publishConfig });
  console.log(`[build]   → tools/simulator-status.json（公開 ${simulatorPublishing.enabledTypes.length} 件）`);
  console.log('[build]   → tools/corrections/index.html');

  // サイトマップは、上で実際に生成した固定ページ・記事・公開ツールだけを収録する。
  // 静的ページの lastmod は git の最終コミット日（取れなければ省略）。
  const allStatic = listStaticPages();
  const staticPages = allStatic
    .filter(e => e.src !== '404.html' && e.src !== 'index.html')
    // noindex のテンプレートはサイトマップに載せない
    .filter(e => !hasRobotsNoindex(fs.readFileSync(path.join(PAGES_DIR, e.src), 'utf8')))
    .map(e => ({ pathname: e.pathname, lastmod: gitLastCommitDate(`templates/pages/${e.src}`) }));
  const sitemapXml = generateSitemapXml({
    posts,
    staticPages,
    indexLastmod: gitLastCommitDate('templates/pages/index.html'),
    publishConfig,
    correctionsGenerated: fs.existsSync(path.join(ROOT, 'tools', 'corrections', 'index.html')),
  });
  fs.writeFileSync(path.join(ROOT, 'sitemap.xml'), sitemapXml, 'utf8');
  fs.writeFileSync(path.join(ROOT, 'robots.txt'), generateRobotsTxt(), 'utf8');
  console.log('[build]   → sitemap.xml / robots.txt');

  console.log(`[build] FAQ の構造化データ: ${buildStats.faqPosts} 件 ／ 執筆者欄: ${buildStats.authorBoxPosts} 件`);
  console.log(`[build] Google 広告タグ: ${buildStats.googleAdsTagPages} ページ`);
  if (missingIcons.size > 0) {
    console.warn(`[build] ⚠ スプライトに無いアイコン ${missingIcons.size} 種（node scripts/tools/build-icon-sprite.js で追加）: ${[...missingIcons].join(', ')}`);
  }
  console.log('[build] 完了');
}

// ── ページネーション付き一覧書き出し ────────────────────────────
function writePaginatedListing({
  tpl, firstPageTpl = null, allPosts, targetPosts, basePath, outDir, vars,
  activeCategorySlug = null, activeMacroSlug = null,
}) {
  const pages = paginate(targetPosts, POSTS_PER_PAGE);
  for (let i = 0; i < pages.length; i++) {
    const currentPage = i + 1;
    const html = buildListPageHtml({
      tpl: currentPage === 1 && firstPageTpl ? firstPageTpl : tpl,
      allPosts, pagePosts: pages[i], currentPage, totalPages: pages.length,
      basePath, vars, activeCategorySlug, activeMacroSlug,
    });
    let writeDir;
    if (currentPage === 1) {
      writeDir = outDir;
    } else {
      writeDir = path.join(outDir, 'page', String(currentPage));
    }
    fs.mkdirSync(writeDir, { recursive: true });
    writeGeneratedHtml(path.join(writeDir, 'index.html'), html);
    const relDir = path.relative(ROOT, writeDir).replace(/\\/g, '/');
    console.log(`[build]   → ${relDir}/index.html (${pages[i].length} 件)`);
  }
}

if (require.main === module) main();

module.exports = Object.freeze({
  main,
  hasRobotsNoindex,
  buildStaticPages,
  generatePost,
  buildListPageHtml,
  pickFeaturedPosts,
  selectRelatedPosts,
  loadPickupConfig,
  resolvePickupContext,
  renderPickupPostsHtml,
  buildPickupBoxHtml,
  buildRelatedArticlesHtml,
  buildRelatedArticleHtml,
  isNetshopPost,
  isPublished,
  loadServiceSegments,
  prepareServiceSegments,
  renderServiceSegmentsHtml,
  writeGeneratedHtml,
});
