'use strict';

/**
 * 週次レポートの新しい節「直近の変化と点検」と、冒頭の要約 3 行を作る。
 * ここには計算と文面だけを置き、画面やファイルには触れない。
 */

const { addDays, daysBetween, isYmd } = require('./daily-store');
const { isFragmentUrl } = require('./gsc-page-rows');

const TREND_WINDOW_DAYS = 28;
const BING_DAILY_COMPARE_MIN_DAYS = 56;
const DROP_MIN_PREV_IMPRESSIONS = 20;
const LOW_CTR_MAX_POSITION = 8;
const LOW_CTR_MIN_IMPRESSIONS = 50;
const LOW_CTR_MAX_CTR = 0.02;
const MULTI_URL_MIN_IMPRESSIONS = 3;
const SITELINK_MAX_POSITION = 1.5;

const DROP_LIMIT = 10;
const LOW_CTR_LIMIT = 20;
const MULTI_URL_LIMIT = 20;
const SITE_PREFIX = 'https://mori-zeirishi.net';

function n(v) { return Number(v || 0).toLocaleString('ja-JP'); }
function pct(v) { return `${(Number(v || 0) * 100).toFixed(1)}%`; }

function linkCell(value) {
  return String(value == null ? '' : value).replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');
}

function table(headers, rows) {
  return [
    `| ${headers.join(' | ')} |`,
    `|${headers.map(() => '---').join('|')}|`,
    ...rows.map(row => `| ${row.join(' | ')} |`),
  ].join('\n');
}

function pageKind(url) {
  let p = '';
  try { p = new URL(url).pathname; } catch (_) { p = String(url || ''); }
  if (p === '/' || p === '/index.html') return 'トップ';
  if (p.startsWith('/services/') || p === '/services.html' || p.startsWith('/pricing')) return 'サービス';
  if (p === '/blog/macro/' || p.startsWith('/blog/macro/')) return '業種ハブ';
  if (p.startsWith('/blog/category/')) return 'カテゴリ';
  if (p === '/blog/' || p.startsWith('/blog/page/')) return '記事一覧';
  if (p.startsWith('/blog/')) return '記事';
  if (p.startsWith('/tools/')) return 'ツール';
  if (p.startsWith('/area')) return '対応地域';
  return 'その他';
}

function positionText(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(1) : '—';
}

function signed(value) {
  const number = Number(value || 0);
  return number >= 0 ? `+${number}` : `−${Math.abs(number)}`;
}

function signedPercent(current, previous) {
  const cur = Number(current || 0);
  const prev = Number(previous || 0);
  if (!(prev > 0)) return '—';
  const rounded = Math.round(((cur - prev) / prev) * 1000) / 10;
  if (rounded > 0) return `+${rounded.toFixed(1)}%`;
  if (rounded < 0) return `−${Math.abs(rounded).toFixed(1)}%`;
  return '+0.0%';
}

function numberOrZero(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function readDay(value) {
  if (!Array.isArray(value)) return { clicks: 0, impressions: 0, position: null };
  const clicks = numberOrZero(value[0]);
  const impressions = numberOrZero(value[1]);
  const position = typeof value[2] === 'number' && Number.isFinite(value[2]) && value[2] > 0 ? value[2] : null;
  return { clicks, impressions, position };
}

function newTotals() {
  return { clicks: 0, impressions: 0, positionWeight: 0, positionSum: 0 };
}

function addDay(totals, value) {
  const day = readDay(value);
  totals.clicks += day.clicks;
  totals.impressions += day.impressions;
  if (day.position !== null && day.impressions > 0) {
    totals.positionWeight += day.impressions;
    totals.positionSum += day.position * day.impressions;
  }
}

function finalizeTotals(totals, days) {
  return {
    clicks: totals.clicks,
    impressions: totals.impressions,
    ctr: totals.impressions > 0 ? totals.clicks / totals.impressions : null,
    position: totals.positionWeight > 0 ? totals.positionSum / totals.positionWeight : null,
    days,
  };
}

/** dateMap（日付 -> [クリック, 表示, 平均順位]）の start〜end を集計する。 */
function aggregateWindow(dayMap, start, end) {
  const totals = newTotals();
  if (dayMap && typeof dayMap === 'object') {
    for (const [date, value] of Object.entries(dayMap)) {
      if (typeof date !== 'string' || date < start || date > end) continue;
      addDay(totals, value);
    }
  }
  const days = typeof start === 'string' && typeof end === 'string' && start <= end ? daysBetween(start, end) + 1 : 0;
  return finalizeTotals(totals, days);
}

function collectPageDays(daily) {
  const out = {};
  const months = daily && daily.pages && typeof daily.pages === 'object' ? daily.pages : {};
  for (const monthFile of Object.values(months)) {
    if (!monthFile || typeof monthFile !== 'object') continue;
    const pages = monthFile.pages;
    if (!pages || typeof pages !== 'object') continue;
    for (const [page, dates] of Object.entries(pages)) {
      if (!dates || typeof dates !== 'object') continue;
      if (!out[page]) out[page] = {};
      for (const [date, value] of Object.entries(dates)) out[page][date] = value;
    }
  }
  return out;
}

function sumPagesWindow(pageDays, pages, start, end) {
  const totals = newTotals();
  for (const page of new Set(pages)) {
    const dayMap = pageDays[page];
    if (!dayMap || typeof dayMap !== 'object') continue;
    for (const [date, value] of Object.entries(dayMap)) {
      if (typeof date !== 'string' || date < start || date > end) continue;
      addDay(totals, value);
    }
  }
  const days = start <= end ? daysBetween(start, end) + 1 : 0;
  return finalizeTotals(totals, days);
}

function siteInfoOf(daily) {
  const site = daily && daily.site;
  if (!site || typeof site !== 'object' || !site.days || typeof site.days !== 'object') return null;
  const dates = Object.keys(site.days).filter(isYmd).sort();
  if (!dates.length) return null;
  const firstDate = isYmd(site.first_date) ? site.first_date : dates[0];
  const lastDate = isYmd(site.last_date) ? site.last_date : dates[dates.length - 1];
  return { site, firstDate, lastDate, days: site.days };
}

/** 前の 28 日の初日と最後の確定日から、比較できるかも返す。 */
function windowBounds(lastDate) {
  return {
    recentStart: addDays(lastDate, -(TREND_WINDOW_DAYS - 1)),
    recentEnd: lastDate,
    prevStart: addDays(lastDate, -(2 * TREND_WINDOW_DAYS - 1)),
    prevEnd: addDays(lastDate, -TREND_WINDOW_DAYS),
  };
}

function normalizePageForCompare(page) {
  let text = String(page == null ? '' : page);
  if (text.startsWith(SITE_PREFIX)) text = text.slice(SITE_PREFIX.length);
  text = text.replace(/\/+$/, '');
  return text || '/';
}

function buildExcludeSet(excludePages) {
  const set = new Set();
  if (!excludePages) return set;
  if (!(Array.isArray(excludePages) || excludePages instanceof Set)) return set;
  for (const value of excludePages) {
    if (typeof value === 'string') set.add(normalizePageForCompare(value));
  }
  return set;
}

/** [[redirects]] の from のうち、301（または status なし = 既定 301）の旧 URL だけを返す。 */
function parseRedirectSources(tomlText) {
  if (typeof tomlText !== 'string') return [];
  const found = new Set();
  const blocks = tomlText.split(/^\s*\[\[redirects\]\]\s*$/m).slice(1);
  for (const block of blocks) {
    const nextTable = block.search(/^\s*\[/m);
    const body = nextTable >= 0 ? block.slice(0, nextTable) : block;
    const fromMatch = /^\s*from\s*=\s*"([^"]*)"/m.exec(body);
    if (!fromMatch) continue;
    const statusMatch = /^\s*status\s*=\s*(\d+)/m.exec(body);
    if (statusMatch && Number(statusMatch[1]) !== 301) continue;
    const from = fromMatch[1];
    if (!from.startsWith('/') || from.includes('*') || from.includes(':')) continue;
    found.add(from);
  }
  return [...found].sort();
}

/** ページ別の日別データで、前の 28 日より減ったページを並べる。 */
function comparePages(pageDays, { lastDate, firstDate, excludePages } = {}) {
  if (!lastDate || !isYmd(lastDate)) return [];
  const bounds = windowBounds(lastDate);
  if (firstDate && firstDate > bounds.prevStart) return [];
  const map = pageDays && typeof pageDays === 'object' ? pageDays : {};
  const excluded = buildExcludeSet(excludePages);
  const rows = [];
  for (const [page, dayMap] of Object.entries(map)) {
    if (!dayMap || typeof dayMap !== 'object') continue;
    if (excluded.has(normalizePageForCompare(page))) continue;
    const prev = aggregateWindow(dayMap, bounds.prevStart, bounds.prevEnd);
    const cur = aggregateWindow(dayMap, bounds.recentStart, bounds.recentEnd);
    if (prev.impressions < DROP_MIN_PREV_IMPRESSIONS) continue;
    if (!(cur.clicks < prev.clicks || cur.impressions < prev.impressions)) continue;
    rows.push({
      page,
      prev,
      cur,
      clickDrop: prev.clicks - cur.clicks,
      impressionDrop: prev.impressions - cur.impressions,
    });
  }
  rows.sort((a, b) => b.clickDrop - a.clickDrop
    || b.impressionDrop - a.impressionDrop
    || a.page.localeCompare(b.page));
  return rows;
}

function topQueriesForPage(page, queryPages) {
  const rows = (Array.isArray(queryPages) ? queryPages : [])
    .filter(row => row && row.page === page && typeof row.query === 'string' && !isFragmentUrl(row.page))
    .sort((a, b) => Number(b.impressions || 0) - Number(a.impressions || 0) || String(a.query).localeCompare(String(b.query)));
  const seen = new Set();
  const out = [];
  for (const row of rows) {
    if (seen.has(row.query)) continue;
    seen.add(row.query);
    out.push(linkCell(row.query));
    if (out.length >= 3) break;
  }
  return out;
}

/** 上位なのにクリックが少ないページ（今回の 28 日のページ別データ）。 */
function selectLowCtrPages(pages, queryPages, { limit } = {}) {
  const rows = (Array.isArray(pages) ? pages : [])
    .filter(row => row && typeof row.page === 'string' && !isFragmentUrl(row.page))
    .map(row => {
      const impressions = numberOrZero(row.impressions);
      const hasClicks = typeof row.clicks === 'number' && Number.isFinite(row.clicks) && row.clicks >= 0;
      const clicks = hasClicks ? row.clicks : 0;
      let ctr = null;
      if (impressions > 0) ctr = hasClicks ? clicks / impressions : (typeof row.ctr === 'number' && Number.isFinite(row.ctr) ? row.ctr : null);
      const position = typeof row.position === 'number' && Number.isFinite(row.position) && row.position > 0 ? row.position : null;
      return { row, page: row.page, impressions, clicks, ctr, position };
    })
    .filter(item => item.position !== null && item.position <= LOW_CTR_MAX_POSITION
      && item.impressions >= LOW_CTR_MIN_IMPRESSIONS
      && item.ctr !== null && item.ctr < LOW_CTR_MAX_CTR);
  rows.sort((a, b) => b.impressions - a.impressions || a.position - b.position || a.page.localeCompare(b.page));
  const cut = limit === undefined ? LOW_CTR_LIMIT : limit;
  return rows.slice(0, cut).map(item => ({
    ...item.row,
    page: item.page,
    clicks: item.clicks,
    impressions: item.impressions,
    ctr: item.ctr,
    position: item.position,
    topQueries: topQueriesForPage(item.page, queryPages),
  }));
}

function displayUrlPath(page) {
  let text = String(page || '');
  if (text.startsWith(SITE_PREFIX)) text = text.slice(SITE_PREFIX.length);
  return text || '/';
}

/** 同じ検索語で表示 3 回以上の URL が 2 つ以上ある語。 */
function selectMultiUrlQueries(queryPages, { limit } = {}) {
  if (!Array.isArray(queryPages)) return [];
  const groups = new Map();
  for (const row of queryPages) {
    if (!row || typeof row.query !== 'string' || typeof row.page !== 'string') continue;
    if (isFragmentUrl(row.page)) continue;
    const impressions = numberOrZero(row.impressions);
    const position = typeof row.position === 'number' && Number.isFinite(row.position) && row.position > 0 ? row.position : null;
    let pagesMap = groups.get(row.query);
    if (!pagesMap) { pagesMap = new Map(); groups.set(row.query, pagesMap); }
    let entry = pagesMap.get(row.page);
    if (!entry) { entry = { impressions: 0, positionWeight: 0, positionSum: 0 }; pagesMap.set(row.page, entry); }
    entry.impressions += impressions;
    if (position !== null && impressions > 0) {
      entry.positionWeight += impressions;
      entry.positionSum += position * impressions;
    }
  }
  const out = [];
  for (const [query, pagesMap] of groups) {
    const urls = [...pagesMap.entries()]
      .filter(([, value]) => value.impressions >= MULTI_URL_MIN_IMPRESSIONS)
      .map(([page, value]) => ({
        page,
        impressions: value.impressions,
        position: value.positionWeight > 0 ? value.positionSum / value.positionWeight : null,
      }))
      .sort((a, b) => b.impressions - a.impressions || a.page.localeCompare(b.page));
    if (urls.length < 2) continue;
    if (urls.every(url => url.position !== null && url.position <= SITELINK_MAX_POSITION)) continue;
    out.push({
      query,
      totalImpressions: urls.reduce((sum, url) => sum + url.impressions, 0),
      urls,
    });
  }
  out.sort((a, b) => b.totalImpressions - a.totalImpressions || a.query.localeCompare(b.query));
  const cut = limit === undefined ? MULTI_URL_LIMIT : limit;
  return out.slice(0, cut);
}

function normalizeChanges(changes) {
  let raw = [];
  if (Array.isArray(changes)) raw = changes;
  else if (changes && typeof changes === 'object' && Array.isArray(changes.changes)) raw = changes.changes;
  const valid = [];
  let skipped = 0;
  for (const item of raw) {
    if (!item || typeof item !== 'object' || !isYmd(item.date) || typeof item.page !== 'string' || !item.page.startsWith('/')) {
      skipped++;
      continue;
    }
    const pr = Array.isArray(item.pr)
      ? item.pr.filter(value => typeof value === 'number' && Number.isFinite(value))
      : (typeof item.pr === 'number' && Number.isFinite(item.pr) ? [item.pr] : []);
    const mergedFrom = Array.isArray(item.merged_from)
      ? item.merged_from.filter(value => typeof value === 'string' && value.startsWith('/'))
      : [];
    valid.push({
      date: item.date,
      page: item.page,
      pr,
      change: String(item.change == null ? '' : item.change),
      mergedFrom,
    });
  }
  return { valid, skipped };
}

/** 301 で転送した旧 URL と、統合した変更の merged_from を除く対象にまとめる。 */
function collectExcludedPages(redirectSources, changes, changesError) {
  const out = new Set();
  if (Array.isArray(redirectSources)) {
    for (const source of redirectSources) {
      if (typeof source === 'string') out.add(source);
    }
  }
  if (!changesError) {
    for (const change of normalizeChanges(changes).valid) {
      for (const merged of change.mergedFrom) out.add(merged);
    }
  }
  return out;
}

/** 変更日の前 28 日と、翌日から最大 28 日を、ページ別の日別データで比べる。 */
function compareChanges(changes, daily) {
  const normalized = normalizeChanges(changes);
  const info = siteInfoOf(daily);
  if (!info) return { rows: [], skipped: normalized.skipped, validCount: normalized.valid.length };
  const { firstDate, lastDate } = info;
  const pageDays = collectPageDays(daily);
  const rows = [];
  for (const change of normalized.valid) {
    const targets = [change.page, ...change.mergedFrom];
    const beforeStart = addDays(change.date, -TREND_WINDOW_DAYS);
    const beforeEnd = addDays(change.date, -1);
    const afterStart = addDays(change.date, 1);
    let afterEnd = addDays(change.date, TREND_WINDOW_DAYS);
    if (afterEnd > lastDate) afterEnd = lastDate;

    const beforeStartClipped = beforeStart > firstDate ? beforeStart : firstDate;
    const beforeEndClipped = beforeEnd < lastDate ? beforeEnd : lastDate;
    const beforeDays = beforeStartClipped <= beforeEndClipped ? daysBetween(beforeStartClipped, beforeEndClipped) + 1 : 0;
    const afterStartClipped = afterStart > firstDate ? afterStart : firstDate;
    const afterEndClipped = afterEnd < lastDate ? afterEnd : lastDate;
    const afterDays = afterStartClipped <= afterEndClipped ? daysBetween(afterStartClipped, afterEndClipped) + 1 : 0;

    const before = beforeDays > 0
      ? sumPagesWindow(pageDays, targets, beforeStartClipped, beforeEndClipped) : null;
    const after = afterDays > 0
      ? sumPagesWindow(pageDays, targets, afterStartClipped, afterEndClipped) : null;
    rows.push({
      date: change.date,
      page: change.page,
      pr: change.pr,
      change: change.change,
      beforeDays,
      afterDays,
      before: before ? { ...before, clicksPerDay: before.clicks / beforeDays, impressionsPerDay: before.impressions / beforeDays } : null,
      after: after ? { ...after, clicksPerDay: after.clicks / afterDays, impressionsPerDay: after.impressions / afterDays } : null,
    });
  }
  rows.sort((a, b) => b.date.localeCompare(a.date) || a.page.localeCompare(b.page));
  return { rows, skipped: normalized.skipped, validCount: normalized.valid.length };
}

function noDailyTargetLine(dailyError) {
  if (dailyError) return `（日別データを${dailyError}）`;
  return '（日別データはまだありません）';
}

function buildTrendSummaryLines({
  daily = null, changes = null, pages = [], queryPages = null, dailyError = null, changesError = null,
  redirectSources = [],
} = {}) {
  const info = siteInfoOf(daily);
  let line7;
  let line8;
  if (!info) {
    line7 = dailyError
      ? `- 日別の推移: 日別データを${dailyError}`
      : '- 日別の推移: 日別データはまだありません（次の取り込みで最大 16 か月分をさかのぼって取ります）';
    line8 = '- 落ちたページ: 日別データ待ち';
  } else {
    const { lastDate, firstDate } = info;
    const bounds = windowBounds(lastDate);
    const recent = aggregateWindow(info.days, bounds.recentStart, bounds.recentEnd);
    const prev = aggregateWindow(info.days, bounds.prevStart, bounds.prevEnd);
    const enoughPrev = firstDate <= bounds.prevStart;
    const clickPart = enoughPrev
      ? `前の 28 日比 ${signedPercent(recent.clicks, prev.clicks)}`
      : '前の 28 日はデータ不足';
    const impressionPart = enoughPrev
      ? signedPercent(recent.impressions, prev.impressions)
      : '前の 28 日はデータ不足';
    line7 = `- 直近 28 日（${bounds.recentStart}〜${lastDate}、日別）: クリック ${n(recent.clicks)}（${clickPart}）`
      + `／表示 ${n(recent.impressions)}（${impressionPart}）`
      + `／平均順位 ${positionText(recent.position)}（前 ${positionText(prev.position)}）`;

    if (!enoughPrev) {
      line8 = '- 落ちたページ: 前の 28 日が足りません';
    } else {
      const excludePages = collectExcludedPages(redirectSources, changes, changesError);
      const dropped = comparePages(collectPageDays(daily), { lastDate, firstDate, excludePages });
      if (!dropped.length) {
        line8 = '- 落ちたページ: なし';
      } else {
        const top = dropped[0];
        line8 = `- 落ちたページ: ${n(dropped.length)} 件（最も減ったのは ${top.page}`
          + ` クリック ${n(top.prev.clicks)}→${n(top.cur.clicks)}、表示 ${n(top.prev.impressions)}→${n(top.cur.impressions)}）`;
      }
    }
  }
  const lowCtr = selectLowCtrPages(pages, queryPages, { limit: Infinity });
  const multi = selectMultiUrlQueries(queryPages, { limit: Infinity });
  let changeCount = 0;
  if (!changesError) {
    const normalized = normalizeChanges(changes);
    changeCount = normalized.valid.length;
  }
  const line9 = `- 上位なのにクリックが少ないページ ${n(lowCtr.length)} 件 ／ 同じ検索語で複数の URL ${n(multi.length)} 語 ／ 変更の記録 ${n(changeCount)} 件`;
  return [line7, line8, line9];
}

function ctrPointDiff(current, previous) {
  if (current === null || previous === null || current === undefined || previous === undefined) return '—';
  const rounded = Math.round((current - previous) * 1000) / 10;
  if (rounded >= 0) return `+${rounded.toFixed(1)}pt`;
  return `−${Math.abs(rounded).toFixed(1)}pt`;
}

function positionDifference(previous, current) {
  if (previous === null || current === null || previous === undefined || current === undefined) return '—';
  const improvement = Math.round((previous - current) * 10) / 10;
  if (improvement > 0) return `${improvement.toFixed(1)} 位改善`;
  if (improvement < 0) return `${Math.abs(improvement).toFixed(1)} 位悪化`;
  return '0.0 位（変化なし）';
}

function buildTrendSections({
  daily = null, changes = null, pages = [], queryPages = null, dailyError = null, changesError = null,
  redirectSources = [],
} = {}) {
  const info = siteInfoOf(daily);
  const lines = ['## 直近の変化と点検', ''];

  // (a) サイト全体（直近 28 日と前の 28 日）
  lines.push('### サイト全体（直近 28 日と前の 28 日）', '');
  if (!info) {
    lines.push(dailyError
      ? `（日別データを${dailyError}）`
      : '（日別データはまだありません。次の取り込みで最大 16 か月分をさかのぼって取ります）');
  } else {
    const { lastDate, firstDate } = info;
    const bounds = windowBounds(lastDate);
    const recent = aggregateWindow(info.days, bounds.recentStart, bounds.recentEnd);
    const prev = aggregateWindow(info.days, bounds.prevStart, bounds.prevEnd);
    lines.push(`日別データ（米国太平洋時間の暦日）で、最後の確定日 ${lastDate} までの 28 日と、その前の 28 日を比べます。サイト全体の数は、ページ別の合計とは一致しません。`);
    lines.push('');
    if (firstDate > bounds.prevStart) {
      lines.push(`直近 28 日: クリック ${n(recent.clicks)} ／ 表示 ${n(recent.impressions)} ／ CTR ${recent.ctr === null ? '—' : pct(recent.ctr)} ／ 平均順位 ${positionText(recent.position)}`);
      lines.push(`前の 28 日はデータが足りません（日別データは ${firstDate} から）`);
    } else {
      lines.push(table(['指標', '直近 28 日', '前の 28 日', '差', '増減率'], [
        ['クリック', n(recent.clicks), n(prev.clicks), signed(recent.clicks - prev.clicks), signedPercent(recent.clicks, prev.clicks)],
        ['表示', n(recent.impressions), n(prev.impressions), signed(recent.impressions - prev.impressions), signedPercent(recent.impressions, prev.impressions)],
        ['CTR', recent.ctr === null ? '—' : pct(recent.ctr), prev.ctr === null ? '—' : pct(prev.ctr), ctrPointDiff(recent.ctr, prev.ctr), '—'],
        ['平均順位', positionText(recent.position), positionText(prev.position), positionDifference(prev.position, recent.position), '—'],
      ]));
    }
  }

  lines.push('');
  // (b) 落ちたページ
  lines.push('### 落ちたページ（前の 28 日より減った順、上位 10）', '');
  lines.push(`前の 28 日の表示が ${DROP_MIN_PREV_IMPRESSIONS} 回以上で、クリックか表示が減ったページです。`);
  const excludePages = collectExcludedPages(redirectSources, changes, changesError);
  let dropped = null;
  let excludedDropped = 0;
  if (info && info.firstDate <= windowBounds(info.lastDate).prevStart) {
    const pageDays = collectPageDays(daily);
    const allDropped = comparePages(pageDays, { lastDate: info.lastDate, firstDate: info.firstDate });
    dropped = comparePages(pageDays, { lastDate: info.lastDate, firstDate: info.firstDate, excludePages });
    excludedDropped = allDropped.length - dropped.length;
  }
  if (excludedDropped > 0) lines.push(`301 で転送した旧 URL は除いています（今回 ${n(excludedDropped)} 件）。`);
  if (dropped && dropped.length > DROP_LIMIT) {
    lines.push(`（全 ${n(dropped.length)} 件のうち、減った順に上位 ${n(DROP_LIMIT)} 件を出しています）`);
  }
  lines.push('');
  if (!info) {
    lines.push(noDailyTargetLine(dailyError));
  } else if (info.firstDate > windowBounds(info.lastDate).prevStart) {
    lines.push(`（前の 28 日はデータが足りません（日別データは ${info.firstDate} から））`);
  } else {
    if (!dropped.length) {
      lines.push('（該当なし）');
    } else {
      lines.push(table(['ページ', '種別', 'クリック 前→今', '表示 前→今', '平均順位 前→今'],
        dropped.slice(0, DROP_LIMIT).map(row => [
          linkCell(row.page),
          pageKind(row.page),
          `${n(row.prev.clicks)}→${n(row.cur.clicks)}`,
          `${n(row.prev.impressions)}→${n(row.cur.impressions)}`,
          `${positionText(row.prev.position)}→${positionText(row.cur.position)}`,
        ])));
    }
  }

  lines.push('');
  // (c) 上位なのにクリックが少ないページ
  lines.push('### 上位なのにクリックが少ないページ', '');
  lines.push(`平均順位 ${LOW_CTR_MAX_POSITION.toFixed(1)} 位以内・表示 ${LOW_CTR_MIN_IMPRESSIONS} 回以上で、CTR が ${(LOW_CTR_MAX_CTR * 100).toFixed(1)}% 未満のページです。題名と説明文（検索結果に出る文）の見直し候補です。`);
  {
    const allLowCtr = selectLowCtrPages(pages, queryPages, { limit: Infinity });
    if (allLowCtr.length > LOW_CTR_LIMIT) {
      lines.push(`（全 ${n(allLowCtr.length)} 件のうち、表示の多い順に上位 ${n(LOW_CTR_LIMIT)} 件を出しています）`);
    }
  }
  lines.push('');
  {
    const lowCtr = selectLowCtrPages(pages, queryPages);
    if (!lowCtr.length) {
      lines.push('（該当なし）');
    } else {
      lines.push(table(['ページ', '種別', '表示', 'クリック', 'CTR', '平均順位', '主な検索語'],
        lowCtr.map(row => [
          linkCell(row.page),
          pageKind(row.page),
          n(row.impressions),
          n(row.clicks),
          pct(row.ctr),
          positionText(row.position),
          row.topQueries.length ? row.topQueries.join('、') : '（伏せられています）',
        ])));
    }
  }

  lines.push('');
  // (d) 同じ検索語で複数の URL が出ている語
  lines.push('### 同じ検索語で複数の URL が出ている語', '');
  if (!Array.isArray(queryPages)) {
    lines.push('（検索語×ページのデータがありません）');
  } else {
    lines.push(`表示 ${MULTI_URL_MIN_IMPRESSIONS} 回以上の URL が 2 つ以上ある検索語です（全部 ${SITELINK_MAX_POSITION.toFixed(1)} 位以内の語はサイトリンクとみて除きます）。どちらを主にするか、統合や内部リンクで寄せるかの候補です。`);
    {
      const allMulti = selectMultiUrlQueries(queryPages, { limit: Infinity });
      if (allMulti.length > MULTI_URL_LIMIT) {
        lines.push(`（全 ${n(allMulti.length)} 語のうち、表示の合計の多い順に上位 ${n(MULTI_URL_LIMIT)} 語を出しています）`);
      }
    }
    lines.push('');
    const multi = selectMultiUrlQueries(queryPages);
    if (!multi.length) {
      lines.push('（該当なし）');
    } else {
      lines.push(table(['検索語', '表示の合計', 'URL の数', 'URL（表示・平均順位）'],
        multi.map(row => [
          linkCell(row.query),
          n(row.totalImpressions),
          n(row.urls.length),
          row.urls.map(url => `${linkCell(displayUrlPath(url.page))}（表示 ${n(url.impressions)}・${positionText(url.position)} 位）`).join('、'),
        ])));
    }
  }

  lines.push('');
  // (e) 変更の前後
  lines.push('### 変更の前後（data/search-console/changes.json）', '');
  if (changesError) {
    lines.push(`（変更の記録を${changesError}）`);
  } else {
    const normalized = normalizeChanges(changes);
    if (!normalized.valid.length) {
      if (normalized.skipped) lines.push(`（形の合わない行を ${normalized.skipped} 行飛ばしました）`);
      lines.push('（変更の記録はまだありません。data/search-console/changes.json に足します）');
    } else if (!info) {
      lines.push(noDailyTargetLine(dailyError));
    } else {
      lines.push('変更日（本番に出した日、日本時間）の前 28 日と、翌日から最大 28 日を、ページ別の日別データで比べます。変更日そのものは入れません。日数が違うので 1 日あたりで比べます。季節や他の変更の影響も入るため、目安です。');
      lines.push('統合した変更は、転送した旧 URL の数も前後とも合算しています。');
      const compared = compareChanges(changes, daily);
      if (compared.skipped) {
        lines.push('');
        lines.push(`（形の合わない行を ${compared.skipped} 行飛ばしました）`);
      }
      lines.push('');
      if (!compared.rows.length) {
        lines.push('（該当なし）');
      } else {
        lines.push(table(['変更日', 'PR', 'ページ', '内容', '前（日数）', '後（日数）', 'クリック/日 前→後', '表示/日 前→後', '平均順位 前→後'],
          compared.rows.map(row => {
            const pr = row.pr.length ? row.pr.map(value => `#${value}`).join('・') : '—';
            const beforeDays = row.beforeDays > 0 ? `${row.beforeDays} 日` : 'データなし';
            const afterDays = row.afterDays > 0 ? `${row.afterDays} 日` : 'まだありません';
            const clicks = `${row.before ? row.before.clicksPerDay.toFixed(1) : '—'}→${row.after ? row.after.clicksPerDay.toFixed(1) : '—'}`;
            const impressions = `${row.before ? row.before.impressionsPerDay.toFixed(1) : '—'}→${row.after ? row.after.impressionsPerDay.toFixed(1) : '—'}`;
            const positions = `${row.before ? positionText(row.before.position) : '—'}→${row.after ? positionText(row.after.position) : '—'}`;
            return [row.date, pr, linkCell(row.page), linkCell(row.change), beforeDays, afterDays, clicks, impressions, positions];
          })));
      }
    }
  }

  return lines;
}

module.exports = {
  buildTrendSummaryLines,
  buildTrendSections,
  aggregateWindow,
  comparePages,
  selectLowCtrPages,
  selectMultiUrlQueries,
  compareChanges,
  parseRedirectSources,
  TREND_WINDOW_DAYS,
  BING_DAILY_COMPARE_MIN_DAYS,
  DROP_MIN_PREV_IMPRESSIONS,
  LOW_CTR_MAX_POSITION,
  LOW_CTR_MIN_IMPRESSIONS,
  LOW_CTR_MAX_CTR,
  MULTI_URL_MIN_IMPRESSIONS,
  SITELINK_MAX_POSITION,
  DROP_LIMIT,
  LOW_CTR_LIMIT,
  MULTI_URL_LIMIT,
};
