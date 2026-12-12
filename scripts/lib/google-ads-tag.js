'use strict';

/**
 * Google 広告（gtag.js）のタグ生成。
 *
 * - 設定は data/google-ads.json の 1 か所だけに置く（コンバージョンの送信先ラベル）。
 * - 本番ホスト（mori-zeirishi.net）以外では gtag を 1 回も呼ばない。
 * - 送信完了ページだけ contact_complete のコンバージョンを送る。
 * - 個人情報（メール・電話・フォームの値・クエリ文字列）は一切扱わない。
 */

const fs = require('fs');

const TAG_ID_RE = /^AW-\d{6,}$/;
const LABEL_RE = /^[A-Za-z0-9_-]+$/;
const CONVERSION_KEYS = ['contact_complete', 'line_click'];

// 本番のホスト名（build.js の ANALYTICS_BEACON と同じ判定）。
const PRODUCTION_HOSTNAME = 'mori-zeirishi.net';
// 送信完了ページ（ANALYTICS_BEACON の isThanks と同じ扱い）。
const CONTACT_THANKS_PATHNAMES = new Set([
  '/contact-thanks',
  '/contact-thanks.html',
  '/contact-thanks/',
]);

const TAG_SRC_PREFIX = 'https://www.googletagmanager.com/gtag/js?id=';
const TAG_NEEDLE = 'googletagmanager.com/gtag/js';

// 設定値をスクリプトに埋め込む。JSON.stringify の後、念のため < を退避する。
function scriptValue(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

// 検証済みの設定を凍結して返す。不正ならエラーを投げて build を止める。
function validateGoogleAdsConfig(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error('Google 広告の設定がオブジェクトではありません');
  }
  const tagId = obj.tag_id;
  if (typeof tagId !== 'string' || !TAG_ID_RE.test(tagId)) {
    throw new Error(`Google 広告の tag_id が不正です: ${JSON.stringify(tagId)}`);
  }
  const conversions = obj.conversions;
  if (!conversions || typeof conversions !== 'object' || Array.isArray(conversions)) {
    throw new Error('Google 広告の設定に conversions がありません');
  }
  const keys = Object.keys(conversions);
  const expected = [...CONVERSION_KEYS].sort();
  if (keys.length !== expected.length || !expected.every(key => Object.prototype.hasOwnProperty.call(conversions, key))) {
    throw new Error(`Google 広告の conversions のキーが不正です: ${JSON.stringify(keys)}（必要なキー: ${CONVERSION_KEYS.join(', ')}）`);
  }
  const validated = {};
  for (const key of CONVERSION_KEYS) {
    const value = conversions[key];
    if (typeof value !== 'string') {
      throw new Error(`Google 広告の conversions.${key} が文字列ではありません: ${JSON.stringify(value)}`);
    }
    if (value !== '') {
      const prefix = `${tagId}/`;
      const label = value.slice(prefix.length);
      if (!value.startsWith(prefix) || !LABEL_RE.test(label)) {
        throw new Error(`Google 広告の conversions.${key} のラベルが不正です: ${JSON.stringify(value)}`);
      }
    }
    validated[key] = value;
  }
  return Object.freeze({
    tag_id: tagId,
    conversions: Object.freeze(validated),
  });
}

function loadGoogleAdsConfig(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Google 広告の設定を JSON として読めません: ${filePath}: ${error.message}`);
  }
  return validateGoogleAdsConfig(parsed);
}

// <head> に入れる HTML を組み立てる。
function renderGoogleAdsTag(config, { pathname } = {}) {
  const tagId = config.tag_id;
  const conversions = config.conversions;
  const isThanks = CONTACT_THANKS_PATHNAMES.has(pathname);

  const lines = [];
  lines.push('<!-- Google tag (gtag.js) -->');
  lines.push(`<script async src="${TAG_SRC_PREFIX}${tagId}"></script>`);
  lines.push('<script>');
  lines.push('window.dataLayer = window.dataLayer || [];');
  lines.push('function gtag(){dataLayer.push(arguments);}');
  lines.push('(() => {');
  lines.push(`  if (location.hostname !== ${scriptValue(PRODUCTION_HOSTNAME)}) return;`);
  lines.push("  gtag('js', new Date());");
  lines.push("  gtag('set', 'allow_ad_personalization_signals', false);");
  if (isThanks) {
    // URL の ? 以降（検索語・フォーム由来の値）を Google に渡さない。
    lines.push(`  gtag('config', ${scriptValue(tagId)}, { page_location: location.origin + location.pathname });`);
  } else {
    lines.push(`  gtag('config', ${scriptValue(tagId)});`);
  }
  if (isThanks && conversions.contact_complete) {
    lines.push(`  gtag('event', 'conversion', ${scriptValue({ send_to: conversions.contact_complete })});`);
  }
  if (conversions.line_click) {
    lines.push("  document.addEventListener('click', event => {");
    lines.push('    const target = event.target;');
    lines.push("    if (!target || typeof target.closest !== 'function' || !target.closest('a[href^=\"https://lin.ee/\"]')) return;");
    lines.push(`    gtag('event', 'conversion', ${scriptValue({ send_to: conversions.line_click })});`);
    lines.push('  }, true);');
  }
  lines.push('})();');
  lines.push('</script>');
  return lines.join('\n');
}

// 生成した HTML の <head> にタグを入れる。
function injectGoogleAdsTag(html, config, { pathname } = {}) {
  const source = String(html);
  if (source.includes(TAG_NEEDLE)) {
    throw new Error('Google 広告タグが既に入っています（テンプレートへの直書き、または二重注入）');
  }
  const headOpen = source.match(/<head\b[^>]*>/i);
  const headClose = source.search(/<\/head>/i);
  if (!headOpen || headClose < 0) {
    throw new Error('Google 広告タグを入れられません: <head ...> または </head> がありません');
  }

  const tag = renderGoogleAdsTag(config, { pathname });
  // <head> の中の最初の <meta charset=...> の行の直後。無ければ <head> の開始タグの直後。
  const charsetLine = /^[^\r\n]*<meta\b[^>]*charset=[^>]*>[^\r\n]*$/im;
  const charset = charsetLine.exec(source);
  if (charset && charset.index < headClose) {
    const insertAt = charset.index + charset[0].length;
    return `${source.slice(0, insertAt)}\n${tag}${source.slice(insertAt)}`;
  }
  const insertAt = headOpen.index + headOpen[0].length;
  return `${source.slice(0, insertAt)}\n${tag}${source.slice(insertAt)}`;
}

// タグの出現数（全体 / <head> の中）。
function countGoogleAdsTag(html) {
  const source = String(html);
  const count = text => text.split(TAG_NEEDLE).length - 1;
  const head = source.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i);
  return {
    total: count(source),
    inHead: head ? count(head[1]) : 0,
  };
}

module.exports = {
  loadGoogleAdsConfig,
  validateGoogleAdsConfig,
  renderGoogleAdsTag,
  injectGoogleAdsTag,
  countGoogleAdsTag,
  PRODUCTION_HOSTNAME,
  CONTACT_THANKS_PATHNAMES,
};
