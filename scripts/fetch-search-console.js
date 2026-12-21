#!/usr/bin/env node
'use strict';

/**
 * サーチコンソールの検索語を取り込む（2026-09-03 並行A R1〜R2）
 *
 *   node scripts/fetch-search-console.js
 *
 * 直近28日（終了日は3日前。データ反映の遅れを吸収）の
 *   query（検索語）／page（URL）／query×page
 * をページ送りで全部の行（1 回 25,000 行、満杯なら続きを最大 20 回）取り、
 * data/search-console/YYYYMMDD/ に保存する。
 * 保持は直近12週分。それより古い日付ディレクトリは削除する。
 *
 * 認証: サービスアカウント。鍵の JSON を環境変数 GSC_SERVICE_ACCOUNT_JSON に入れる。
 *       未設定なら「未設定」と出して正常終了する（失敗にしない）。
 * プロパティ: sc-domain:mori-zeirishi.net を第一候補、無ければ https://mori-zeirishi.net/。
 *
 * 取り込んだデータを記事生成の候補選定に自動で接続しない（貯めて見られるようにするまで）。
 */

const fs = require('fs');
const path = require('path');
const { addDays, monthsBack, isYmd, upsertDays, assertKeepsDates, stringifyDaily } = require('./lib/daily-store');
const { isFragmentUrl } = require('./lib/gsc-page-rows');

const ROOT = path.join(__dirname, '..');
const OUT_ROOT = path.join(ROOT, 'data', 'search-console');
const PROPERTIES = ['sc-domain:mori-zeirishi.net', 'https://mori-zeirishi.net/'];
const API = 'https://www.googleapis.com/webmasters/v3/sites';
const SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
const ROW_LIMIT = 25000;
const MAX_PAGES = 20;
const DAYS = 28;
const LAG_DAYS = 3;
const KEEP_WEEKS = 12;
const DAILY_FIELDS = ['clicks', 'impressions', 'position'];
const SITE_URL_PREFIX = 'https://mori-zeirishi.net';

function ymd(d) { return d.toISOString().slice(0, 10); }
function stamp(d) { return ymd(d).replace(/-/g, ''); }

function dateRange(now) {
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - LAG_DAYS));
  const start = new Date(end.getTime() - (DAYS - 1) * 86400000);
  return { start: ymd(start), end: ymd(end) };
}

/**
 * 鍵 JSON の読み取り。GitHub の Secret に貼るときに崩れやすい形（前後の空白や BOM、
 * 前後に混ざった余計な文字、base64 で登録した場合、秘密鍵の改行が実際の改行になった場合）を
 * 補正して読む。読めないときは、秘密を出さずに原因の見当がつく日本語で失敗させる。
 */
function parseServiceAccountJson(raw) {
  if (raw && typeof raw === 'object') return validateServiceAccount(raw);
  const text = String(raw == null ? '' : raw).replace(/^﻿/, '').trim();
  const candidates = [text];
  const first = text.indexOf('{');
  if (first >= 0) {
    // 前後に余計な文字が付いている場合: 「{」から、終わり側の「}」までを順に試す
    let close = text.lastIndexOf('}');
    for (let i = 0; i < 5 && close > first; i++) {
      candidates.push(text.slice(first, close + 1));
      close = text.lastIndexOf('}', close - 1);
    }
  } else if (/^[A-Za-z0-9+/=\s]+$/.test(text)) {
    // base64 で登録された場合
    try { candidates.push(Buffer.from(text, 'base64').toString('utf8').trim()); } catch (_) { /* 次へ */ }
  }
  for (const c of candidates.slice()) {
    const fixed = escapeNewlinesInPrivateKey(c);
    if (fixed) candidates.push(fixed);
  }
  let firstError = null;
  for (const c of candidates) {
    let parsed;
    try { parsed = JSON.parse(c); } catch (e) { if (!firstError) firstError = e; continue; }
    return validateServiceAccount(parsed);
  }
  throw new Error(describeUnreadableKey(text, firstError));
}

// 秘密鍵の中の改行が「\n」の2文字ではなく実際の改行になっている貼り付けを補正する
function escapeNewlinesInPrivateKey(text) {
  const begin = text.indexOf('-----BEGIN');
  if (begin < 0) return null;
  const end = text.indexOf('-----END', begin);
  const quote = end >= 0 ? text.indexOf('"', end) : -1;
  if (quote < 0) return null;
  const body = text.slice(begin, quote);
  if (!/[\r\n]/.test(body)) return null;
  return text.slice(0, begin) + body.replace(/\r?\n/g, '\\n') + text.slice(quote);
}

function validateServiceAccount(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error('鍵 JSON の中身がオブジェクトではありません。サービスアカウントの鍵ファイル（JSON）の中身をそのまま貼ってください');
  }
  if (obj.installed || obj.web) {
    throw new Error('貼られているのは OAuth クライアントの JSON です。Google Cloud の「サービスアカウント」→「キー」で作った JSON 鍵を貼ってください');
  }
  const missing = ['client_email', 'private_key'].filter(k => typeof obj[k] !== 'string' || !obj[k]);
  if (missing.length) {
    throw new Error(`鍵 JSON に ${missing.join(' と ')} がありません。サービスアカウントの鍵ファイル（type が service_account の JSON）を貼ってください`);
  }
  return obj;
}

// 秘密の中身は出さず、長さ・形だけで原因の見当がつく説明を作る
function describeUnreadableKey(text, error) {
  const kind = (ch) => {
    if (ch === undefined) return '末尾（文字が足りない）';
    if (ch === '\n' || ch === '\r') return '改行';
    if (/\s/.test(ch)) return '空白';
    if (ch === '"') return '引用符';
    if (ch === '{' || ch === '}') return '波かっこ';
    if (/[A-Za-z0-9]/.test(ch)) return '英数字';
    if (/[　-鿿＀-￯]/.test(ch)) return '全角文字';
    return '記号';
  };
  const opens = (text.match(/{/g) || []).length;
  const closes = (text.match(/}/g) || []).length;
  const lines = [
    '鍵 JSON を読み取れません。GitHub の Secret に貼った中身が壊れています。',
    `  文字数 ${text.length}、先頭は${kind(text[0])}、末尾は${kind(text[text.length - 1])}、{ が ${opens} 個、} が ${closes} 個`,
    `  "client_email" ${text.includes('"client_email"') ? 'あり' : '無し'} / "private_key" ${text.includes('"private_key"') ? 'あり' : '無し'}`,
  ];
  const m = error && /position (\d+)/.exec(error.message);
  if (m) lines.push(`  ${m[1]} 文字目付近で崩れています（その文字は${kind(text[Number(m[1])])}）。JSON の判定: ${error.message}`);
  else if (error) lines.push(`  JSON の判定: ${error.message}`);
  lines.push('  直し方: 鍵ファイルをメモ帳で開き Ctrl+A → Ctrl+C で全体をコピーし、Secret の Update で中身を全部消してから貼り直してください（docs/search-console-setup.md「うまくいかないとき」）');
  return lines.join('\n');
}

async function accessTokenFromServiceAccount(json) {
  const creds = parseServiceAccountJson(json);
  const { JWT } = require('google-auth-library');
  const client = new JWT({ email: creds.client_email, key: creds.private_key, scopes: [SCOPE] });
  const res = await client.getAccessToken();
  const token = typeof res === 'string' ? res : (res && res.token);
  if (!token) throw new Error('アクセストークンを取得できませんでした');
  return token;
}

async function query({ fetchImpl, token, property, body }) {
  const url = `${API}/${encodeURIComponent(property)}/searchAnalytics/query`;
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const err = new Error(`HTTP ${res.status} ${text.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  return Array.isArray(data.rows) ? data.rows : [];
}

/**
 * ページ送りで全部の行を取る。1 回の rowLimit と maxPages は試験で差し替えられる。
 * 満杯の行が返り続けて maxPages 回に達したときは、そこで止めて警告を出す。
 */
async function queryAll({ fetchImpl, token, property, body, label, log, rowLimit = ROW_LIMIT, maxPages = MAX_PAGES }) {
  const rows = [];
  let startRow = 0;
  let requests = 0;
  let capped = false;
  const emit = typeof log === 'function' ? log : () => {};
  for (;;) {
    const batch = await query({
      fetchImpl, token, property,
      body: { ...body, rowLimit, startRow },
    });
    requests++;
    rows.push(...batch);
    if (batch.length < rowLimit) break;
    startRow += batch.length;
    if (requests >= maxPages) {
      capped = true;
      emit(`::warning::[gsc] ${label}: ${rows.length} 行で上限に達したため、残りは取っていません`);
      break;
    }
  }
  return { rows, capped, requests };
}

function normalizeRows(rows, dims) {
  return rows.map(r => {
    const out = { clicks: r.clicks || 0, impressions: r.impressions || 0, ctr: r.ctr || 0, position: r.position || 0 };
    dims.forEach((d, i) => { out[d] = (r.keys || [])[i] || ''; });
    return out;
  });
}

/** 12週分より古い日付ディレクトリを消す */
function prune(outRoot, keep = KEEP_WEEKS) {
  if (!fs.existsSync(outRoot)) return [];
  const dirs = fs.readdirSync(outRoot).filter(d => /^\d{8}$/.test(d)).sort();
  const removed = dirs.slice(0, Math.max(0, dirs.length - keep));
  for (const d of removed) fs.rmSync(path.join(outRoot, d), { recursive: true, force: true });
  return removed;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isValidDailyValue(value) {
  return Array.isArray(value) && value.length === 3
    && value.every(item => typeof item === 'number' && Number.isFinite(item) && item >= 0);
}

function readAndValidateSiteDaily(sitePath) {
  const content = JSON.parse(fs.readFileSync(sitePath, 'utf8'));
  if (!isPlainObject(content) || !isPlainObject(content.days)) {
    throw new Error('daily/site.json の形が違います（days がオブジェクトではありません）');
  }
  for (const [date, value] of Object.entries(content.days)) {
    if (!isValidDailyValue(value)) {
      throw new Error(`daily/site.json の値の形が違います（${date}）`);
    }
  }
  return content;
}

function readAndValidatePagesDaily(monthPath, month) {
  const content = JSON.parse(fs.readFileSync(monthPath, 'utf8'));
  if (!isPlainObject(content) || !isPlainObject(content.pages)) {
    throw new Error(`daily/pages-${month}.json の形が違います（pages がオブジェクトではありません）`);
  }
  for (const [page, dates] of Object.entries(content.pages)) {
    if (!isPlainObject(dates)) {
      throw new Error(`daily/pages-${month}.json の形が違います（${page}）`);
    }
    for (const [date, value] of Object.entries(dates)) {
      if (!isValidDailyValue(value)) {
        throw new Error(`daily/pages-${month}.json の値の形が違います（${page} ${date}）`);
      }
    }
  }
  return content;
}

/** 行を確かめる。日付が YYYY-MM-DD で start〜end の中、クリック・表示・順位が 0 以上の数。 */
function parseDailyRow(row, start, end, withPage) {
  if (!isPlainObject(row) || !Array.isArray(row.keys)) return null;
  const date = row.keys[0];
  if (typeof date !== 'string' || !isYmd(date) || date < start || date > end) return null;
  const numbers = [row.clicks, row.impressions, row.position];
  if (!numbers.every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0)) return null;
  const out = { date, clicks: row.clicks, impressions: row.impressions, position: row.position };
  if (withPage) {
    const page = row.keys[1];
    if (typeof page !== 'string' || !page) return null;
    out.page = page;
  }
  return out;
}

function pageKey(url) {
  if (url.startsWith(`${SITE_URL_PREFIX}/`)) return url.slice(SITE_URL_PREFIX.length);
  return url;
}

function addEntry(map, key, row) {
  let entry = map.get(key);
  if (!entry) entry = { clicks: 0, impressions: 0, positionSum: 0, positionWeight: 0, positionSumAll: 0, count: 0 };
  entry.clicks += row.clicks;
  entry.impressions += row.impressions;
  if (row.impressions > 0) {
    entry.positionSum += row.position * row.impressions;
    entry.positionWeight += row.impressions;
  }
  entry.positionSumAll += row.position;
  entry.count += 1;
  map.set(key, entry);
}

function entryValue(entry) {
  const position = entry.positionWeight > 0
    ? entry.positionSum / entry.positionWeight
    : entry.positionSumAll / Math.max(1, entry.count);
  return [entry.clicks, entry.impressions, round2(position)];
}

function sortObject(object) {
  const out = {};
  for (const key of Object.keys(object || {}).sort()) out[key] = object[key];
  return out;
}

function monthRanges(start, end) {
  const out = [];
  let year = Number(start.slice(0, 4));
  let month = Number(start.slice(5, 7));
  const endYear = Number(end.slice(0, 4));
  const endMonth = Number(end.slice(5, 7));
  while (year < endYear || (year === endYear && month <= endMonth)) {
    const mm = String(month).padStart(2, '0');
    const name = `${year}-${mm}`;
    const monthStart = `${name}-01`;
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const monthEnd = `${name}-${String(lastDay).padStart(2, '0')}`;
    out.push({
      month: name,
      start: start > monthStart ? start : monthStart,
      end: end < monthEnd ? end : monthEnd,
    });
    month += 1;
    if (month > 12) { month = 1; year += 1; }
  }
  return out;
}

function collectPageDates(pages) {
  const dates = new Set();
  for (const dateMap of Object.values(pages || {})) {
    for (const date of Object.keys(dateMap || {})) dates.add(date);
  }
  return dates;
}

function sanitizeReason(message, token) {
  let text = String(message == null ? '' : message);
  if (token) text = text.split(String(token)).join('(token)');
  return text;
}

async function updateDaily({ fetchImpl, token, property, now, outRoot, log }) {
  const dailyRoot = path.join(outRoot, 'daily');
  const sitePath = path.join(dailyRoot, 'site.json');
  const end = addDays(ymd(now), -1);
  const floorStart = monthsBack(end, 16);
  const existingSite = fs.existsSync(sitePath) ? readAndValidateSiteDaily(sitePath) : null;

  let mode;
  let start;
  if (existingSite) {
    mode = 'recent';
    let lastDate = isYmd(existingSite.last_date) ? existingSite.last_date : null;
    if (!lastDate) {
      const keys = Object.keys(existingSite.days).sort();
      lastDate = keys.length ? keys[keys.length - 1] : null;
    }
    let candidate = addDays(end, -9);
    if (lastDate) {
      const next = addDays(lastDate, 1);
      if (next < candidate) candidate = next;
    }
    start = candidate < floorStart ? floorStart : candidate;
  } else {
    mode = 'backfill';
    start = floorStart;
  }

  if (start > end) {
    const dates = existingSite ? Object.keys(existingSite.days).sort() : [];
    const summary = {
      status: 'up-to-date', mode, start, end,
      site_rows: 0, page_rows: 0, fragment_rows_skipped: 0, invalid_rows: 0, capped_months: [],
      first_date: dates.length ? dates[0] : null,
      last_date: dates.length ? dates[dates.length - 1] : null,
      files: [],
    };
    if (typeof log === 'function') {
      log(`[gsc] 日別: ${mode} ${start}〜${end}（サイト ${dates.length} 日 ／ ページ別 0 行 ／ # 付きを除外 0 行）`);
    }
    return summary;
  }

  let invalidRows = 0;
  let fragmentSkipped = 0;
  let siteRows = 0;
  let pageRows = 0;

  // サイト全体（dimensions: ["date"]）
  const siteResult = await queryAll({
    fetchImpl, token, property,
    body: { startDate: start, endDate: end, dimensions: ['date'] },
    label: 'daily-site', log,
  });
  const siteEntries = new Map();
  for (const row of siteResult.rows) {
    const parsed = parseDailyRow(row, start, end, false);
    if (!parsed) { invalidRows++; continue; }
    siteRows++;
    addEntry(siteEntries, parsed.date, parsed);
  }

  // ページ別（dimensions: ["date", "page"]）を暦月ごとに
  const months = monthRanges(start, end);
  const monthResults = [];
  const cappedMonths = [];
  for (const range of months) {
    const result = await queryAll({
      fetchImpl, token, property,
      body: { startDate: range.start, endDate: range.end, dimensions: ['date', 'page'] },
      label: `daily-pages ${range.month}`, log,
    });
    const monthData = { month: range.month, capped: result.capped, newRows: new Map(), presentDates: new Set() };
    if (result.capped) {
      cappedMonths.push(range.month);
      if (typeof log === 'function') {
        log(`::warning::[gsc] 日別: ${range.month} のページ別が上限に達したため、この月は上書きしません`);
      }
    }
    for (const row of result.rows) {
      const parsed = parseDailyRow(row, start, end, true);
      if (!parsed) { invalidRows++; continue; }
      if (isFragmentUrl(parsed.page)) { fragmentSkipped++; continue; }
      if (result.capped) continue;
      pageRows++;
      monthData.presentDates.add(parsed.date);
      const key = pageKey(parsed.page);
      let dateMap = monthData.newRows.get(key);
      if (!dateMap) { dateMap = new Map(); monthData.newRows.set(key, dateMap); }
      addEntry(dateMap, parsed.date, parsed);
    }
    monthResults.push(monthData);
  }

  const existingDates = existingSite ? Object.keys(existingSite.days) : [];
  const existingFirst = existingSite ? existingSite.first_date || (existingDates.length ? existingDates.sort()[0] : null) : null;
  const existingLast = existingSite ? existingSite.last_date || (existingDates.length ? existingDates.sort().slice(-1)[0] : null) : null;

  if (siteRows + pageRows === 0) {
    return {
      status: 'empty', mode, start, end,
      site_rows: 0, page_rows: 0, fragment_rows_skipped: fragmentSkipped, invalid_rows: invalidRows,
      capped_months: cappedMonths, first_date: existingFirst, last_date: existingLast, files: [],
    };
  }

  // サイト全体の新しい内容（前の日付は残す）
  const newSiteDays = {};
  for (const [date, entry] of siteEntries) newSiteDays[date] = entryValue(entry);
  const mergedDays = upsertDays(existingSite ? existingSite.days : {}, newSiteDays);
  assertKeepsDates(existingDates, Object.keys(mergedDays), 'daily/site.json');
  const mergedDates = Object.keys(mergedDays).sort();
  const firstDate = mergedDates[0] || null;
  const lastDate = mergedDates[mergedDates.length - 1] || null;

  // ページ別の新しい内容（月ごと）
  const monthOutputs = [];
  for (const monthData of monthResults) {
    if (monthData.capped) continue;
    if (!monthData.newRows.size) continue;
    const monthPath = path.join(dailyRoot, `pages-${monthData.month}.json`);
    const existingMonth = fs.existsSync(monthPath)
      ? readAndValidatePagesDaily(monthPath, monthData.month)
      : { pages: {} };
    const beforeDates = collectPageDates(existingMonth.pages);
    const after = {};
    for (const [page, dates] of Object.entries(existingMonth.pages)) {
      const kept = {};
      for (const [date, value] of Object.entries(dates)) {
        if (!monthData.presentDates.has(date)) kept[date] = value;
      }
      if (Object.keys(kept).length) after[page] = kept;
    }
    for (const [page, dateMap] of monthData.newRows) {
      if (!after[page]) after[page] = {};
      for (const [date, entry] of dateMap) after[page][date] = entryValue(entry);
    }
    const sortedPages = {};
    for (const page of Object.keys(after).sort()) {
      const dates = sortObject(after[page]);
      if (Object.keys(dates).length) sortedPages[page] = dates;
    }
    assertKeepsDates(beforeDates, collectPageDates(sortedPages), `daily/pages-${monthData.month}.json`);
    const content = {
      version: 1,
      month: monthData.month,
      fields: DAILY_FIELDS,
      pages: sortedPages,
    };
    monthOutputs.push({
      rel: `daily/pages-${monthData.month}.json`,
      filePath: monthPath,
      text: stringifyDaily(content, ['pages']),
    });
  }

  const siteContent = {
    version: 1,
    property,
    timezone: 'America/Los_Angeles',
    note: 'GSC の日別の数（サイト全体）。日付は米国太平洋時間。値は [クリック, 表示, 平均順位]。',
    fields: DAILY_FIELDS,
    updated_at: now.toISOString(),
    first_date: firstDate,
    last_date: lastDate,
    last_fetch: {
      mode, start, end,
      site_rows: siteRows,
      page_rows: pageRows,
      fragment_rows_skipped: fragmentSkipped,
      invalid_rows: invalidRows,
      capped_months: cappedMonths,
    },
    days: mergedDays,
  };
  const siteText = stringifyDaily(siteContent, ['days']);

  // すべて作って確かめてからまとめて書く。
  // 月のファイルを先に書き、site.json は最後（site.json の有無で初回のさかのぼりか 2 回目以降かを決めるため）。
  fs.mkdirSync(dailyRoot, { recursive: true });
  for (const output of monthOutputs) fs.writeFileSync(output.filePath, output.text);
  fs.writeFileSync(sitePath, siteText);

  const files = ['daily/site.json', ...monthOutputs.map(output => output.rel)];
  if (typeof log === 'function') {
    log(`[gsc] 日別: ${mode} ${start}〜${end}（サイト ${mergedDates.length} 日 ／ ページ別 ${pageRows} 行 ／ # 付きを除外 ${fragmentSkipped} 行）`);
  }
  return {
    status: 'updated', mode, start, end,
    site_rows: siteRows,
    page_rows: pageRows,
    fragment_rows_skipped: fragmentSkipped,
    invalid_rows: invalidRows,
    capped_months: cappedMonths,
    first_date: firstDate,
    last_date: lastDate,
    files,
  };
}

/**
 * @param {object} options
 *   env, now, fetchImpl, outRoot, getToken（テストで差し替える）
 * @returns {{status: 'skipped'|'fetched', property?: string, dir?: string, counts?: object}}
 */
async function run(options = {}) {
  const env = options.env || process.env;
  const now = options.now || new Date();
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const outRoot = options.outRoot || OUT_ROOT;
  const log = options.log || console.log;
  const rowLimit = options.rowLimit === undefined ? ROW_LIMIT : options.rowLimit;

  const keyJson = env.GSC_SERVICE_ACCOUNT_JSON;
  if (!keyJson) {
    log('[gsc] GSC_SERVICE_ACCOUNT_JSON が未設定のためスキップします（サイト側の設定は不要。鍵を登録すると取り込みが始まります）');
    return { status: 'skipped', reason: 'no-credentials' };
  }

  const token = options.getToken ? await options.getToken(keyJson) : await accessTokenFromServiceAccount(keyJson);
  const range = dateRange(now);

  // プロパティは取れたほうを使う（ドメインプロパティ → URLプレフィックス）
  let property = null;
  let firstError = null;
  const results = {};
  const capped = [];
  const dims = { queries: ['query'], pages: ['page'], 'query-page': ['query', 'page'] };
  for (const candidate of PROPERTIES) {
    try {
      const res = await queryAll({
        fetchImpl, token, property: candidate,
        body: { startDate: range.start, endDate: range.end, dimensions: dims.queries },
        label: 'queries', log, rowLimit,
      });
      results.queries = normalizeRows(res.rows, dims.queries);
      if (res.capped) capped.push('queries');
      property = candidate;
      break;
    } catch (e) {
      firstError = firstError || e;
      log(`[gsc] ${candidate}: ${e.message}（次の候補を試します）`);
    }
  }
  if (!property) throw new Error(`どのプロパティからも取得できませんでした: ${firstError && firstError.message}`);
  log(`[gsc] プロパティ: ${property}（${range.start}〜${range.end}）`);

  for (const key of ['pages', 'query-page']) {
    const res = await queryAll({
      fetchImpl, token, property,
      body: { startDate: range.start, endDate: range.end, dimensions: dims[key] },
      label: key, log, rowLimit,
    });
    results[key] = normalizeRows(res.rows, dims[key]);
    if (res.capped) capped.push(key);
  }

  const dirName = stamp(now);
  const dir = path.join(outRoot, dirName);
  fs.mkdirSync(dir, { recursive: true });
  const files = {};
  for (const key of Object.keys(results)) {
    const rel = `${dirName}/${key}.json`;
    fs.writeFileSync(path.join(outRoot, rel), `${JSON.stringify({ property, range, dimensions: dims[key], rows: results[key] }, null, 2)}\n`);
    files[key] = rel;
  }

  let daily;
  try {
    daily = await updateDaily({ fetchImpl, token, property, now, outRoot, log });
  } catch (error) {
    const reason = sanitizeReason(error && error.message, token);
    log(`::warning::[gsc] 日別の取り込みをしませんでした（${reason}）。28 日の取り込みは続けます`);
    daily = { status: 'failed', reason };
  }

  fs.writeFileSync(path.join(outRoot, 'latest.json'), `${JSON.stringify({
    fetched_at: now.toISOString(), range, property, files, capped, daily,
  }, null, 2)}\n`);

  const removed = prune(outRoot);
  const counts = Object.fromEntries(Object.entries(results).map(([k, v]) => [k, v.length]));
  log(`[gsc] 保存: ${dirName}（検索語 ${counts.queries} 行 / ページ ${counts.pages} 行 / 組合せ ${counts['query-page']} 行）${removed.length ? ` 削除: ${removed.join(', ')}` : ''}`);
  return { status: 'fetched', property, dir: dirName, counts, removed, capped, daily };
}

if (require.main === module) {
  run().then(r => {
    if (r.status === 'skipped') console.log('::notice::サーチコンソールの鍵が未設定のため取り込みをスキップしました');
  }).catch(e => {
    console.error(`[gsc] エラー: ${e.message}`);
    process.exit(1);
  });
}

module.exports = {
  run,
  dateRange,
  prune,
  normalizeRows,
  queryAll,
  parseServiceAccountJson,
  accessTokenFromServiceAccount,
  ROW_LIMIT,
  MAX_PAGES,
  DAYS,
  OUT_ROOT,
  PROPERTIES,
};
