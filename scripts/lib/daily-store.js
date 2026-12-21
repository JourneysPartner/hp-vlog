'use strict';

/**
 * 日別の蓄積ファイルの共通部品（ファイルや網には触れない関数だけ）。
 * 日付はすべて YYYY-MM-DD の文字列のまま、UTC だけで計算する。
 */

const fs = require('fs');
const path = require('path');

const YMD_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isYmd(text) {
  if (typeof text !== 'string' || !YMD_PATTERN.test(text)) return false;
  const [y, m, d] = text.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function addDays(ymd, n) {
  const [y, m, d] = String(ymd).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + Number(n || 0)));
  return dt.toISOString().slice(0, 10);
}

/** b - a の日数（UTC の暦日、負もありうる）。 */
function daysBetween(a, b) {
  const [ay, am, ad] = String(a).split('-').map(Number);
  const [by, bm, bd] = String(b).split('-').map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000);
}

/**
 * 最初のさかのぼりの開始日。end の months か月前の翌日（Date.UTC(年, 月 - months, 日 + 1)）。
 * 例: monthsBack('2026-12-20', 16) === '2025-08-21'
 */
function monthsBack(ymd, months) {
  const [y, m, d] = String(ymd).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 - Number(months), d + 1));
  return dt.toISOString().slice(0, 10);
}

function sortKeys(object) {
  const out = {};
  for (const key of Object.keys(object || {}).sort()) out[key] = object[key];
  return out;
}

/** 前の日付を残したまま、新しい日付の値を上書きした新しいオブジェクトを返す。 */
function upsertDays(existingDays, newDays) {
  const out = {};
  for (const [date, value] of Object.entries(existingDays || {})) out[date] = value;
  for (const [date, value] of Object.entries(newDays || {})) out[date] = value;
  return sortKeys(out);
}

function toDateList(dates) {
  if (Array.isArray(dates)) return dates.map(String);
  if (dates && typeof dates === 'object') return Object.keys(dates);
  return [];
}

/** 前あった日付が新しい内容に全部残っていることを確かめる。残っていなければ例外。 */
function assertKeepsDates(beforeDates, afterDates, label) {
  const before = toDateList(beforeDates);
  const after = new Set(toDateList(afterDates));
  const missing = before.filter(date => !after.has(date));
  if (missing.length) {
    const shown = missing.slice(0, 5).join(', ');
    throw new Error(`${label || '日別'}: 前の日付が残っていません（${shown}${missing.length > 5 ? ' ほか' : ''}）`);
  }
}

/**
 * 中身を 1 項目 1 行にした JSON 文字列を作る（末尾に改行）。
 * lineMapKeys に挙げたトップレベルのキーは、オブジェクトの各項目を 1 行ずつ並べる。
 */
function stringifyDaily(object, lineMapKeys = []) {
  const lineKeys = new Set(Array.isArray(lineMapKeys) ? lineMapKeys : []);
  const keys = Object.keys(object || {});
  const lines = ['{'];
  keys.forEach((key, index) => {
    const value = object[key];
    const comma = index < keys.length - 1 ? ',' : '';
    if (lineKeys.has(key) && value && typeof value === 'object' && !Array.isArray(value)) {
      const innerKeys = Object.keys(value).sort();
      if (!innerKeys.length) {
        lines.push(`  ${JSON.stringify(key)}: {}${comma}`);
      } else {
        lines.push(`  ${JSON.stringify(key)}: {`);
        innerKeys.forEach((innerKey, innerIndex) => {
          lines.push(`    ${JSON.stringify(innerKey)}: ${JSON.stringify(value[innerKey])}${innerIndex < innerKeys.length - 1 ? ',' : ''}`);
        });
        lines.push(`  }${comma}`);
      }
    } else {
      const serialized = JSON.stringify(value, null, 2);
      const indented = serialized.split('\n').map((line, i) => (i === 0 ? line : `  ${line}`)).join('\n');
      lines.push(`  ${JSON.stringify(key)}: ${indented}${comma}`);
    }
  });
  lines.push('}');
  return `${lines.join('\n')}\n`;
}

/**
 * data/search-console/daily/ を読む。
 * site.json と pages-*.json を読み、{ site, pages } を返す（pages は月ごとのオブジェクト）。
 * ファイルが 1 つも無ければ null。読めない・JSON でないファイルは例外。
 */
function readDailyFile(filePath, name) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (_) {
    throw new Error(`読めませんでした（${name}）`);
  }
}

function readDailyGsc(dailyRoot) {
  if (!dailyRoot || !fs.existsSync(dailyRoot)) return null;
  const sitePath = path.join(dailyRoot, 'site.json');
  let site = null;
  let found = false;
  if (fs.existsSync(sitePath)) {
    found = true;
    site = readDailyFile(sitePath, 'site.json');
  }
  const pages = {};
  const names = fs.readdirSync(dailyRoot)
    .filter(name => /^pages-\d{4}-\d{2}\.json$/.test(name))
    .sort();
  for (const name of names) {
    found = true;
    const month = name.slice('pages-'.length, -'.json'.length);
    pages[month] = readDailyFile(path.join(dailyRoot, name), name);
  }
  if (!found) return null;
  return { site, pages };
}

module.exports = {
  addDays,
  daysBetween,
  monthsBack,
  isYmd,
  upsertDays,
  assertKeepsDates,
  stringifyDaily,
  readDailyGsc,
};
