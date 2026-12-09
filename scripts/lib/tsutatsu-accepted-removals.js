'use strict';

/**
 * 国税庁の通達改正で消えたことを一次資料で確認済みの条番号の一覧を読み、形を検査する。
 *
 * 安全側の判定（fail closed）のための約束:
 *   - 一覧は通達のキーごとに分ける。照合は「その通達の一覧」との文字列の完全一致だけ。
 *     前方一致・部分一致・ワイルドカード・正規表現・正規化はしない。
 *   - 形が1つでも崩れていたら、受け入れずに例外を投げる。呼び出し側は取得を始めない。
 *   - 一覧の場所はこのファイルの隣に固定する。環境変数や引数では差し替えない。
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_PATH = path.join(__dirname, 'tsutatsu-accepted-removals.json');

// 項目が持つキーはこの6つちょうど。不足も余分も認めない。
const ITEM_KEYS = ['no', 'page_url', 'amended_by', 'amendment_url', 'note', 'confirmed_on'];
// 番号に使えない文字（ワイルドカード・正規表現・グループ化の記号）。
const FORBIDDEN_NO_CHARS = /[*?[\]{}()|^$\\+]/;
// 半角・全角の空白（\s は U+3000 も含む）。
const WHITESPACE = /\s/;

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** https かつホスト名が www.nta.go.jp の URL か。 */
function isNtaUrl(value) {
  if (typeof value !== 'string') return false;
  let url;
  try {
    url = new URL(value);
  } catch (_error) {
    return false;
  }
  return url.protocol === 'https:' && url.hostname === 'www.nta.go.jp';
}

function fail(message) {
  throw new Error(message);
}

/** 中身を後から書き換えられない Map にする（凍結）。 */
function frozenMap(map) {
  const refuse = () => { throw new Error('受け入れ一覧は変更できません'); };
  for (const method of ['set', 'delete', 'clear']) {
    Object.defineProperty(map, method, { value: refuse });
  }
  return Object.freeze(map);
}

/**
 * 受け入れ一覧を検査し、Map<通達のキー, Map<番号, 項目>> にして返す。
 * どこか1つでも形が崩れていれば Error を投げる（受け入れない）。
 *
 * @param {unknown} raw  JSON.parse した後の値
 * @param {string[]} knownCatalogs  既知の通達のキー（CIRCULARS のキー）
 * @returns {Map<string, Map<string, object>>}
 */
function parseAcceptedRemovals(raw, knownCatalogs) {
  if (!Array.isArray(knownCatalogs) || knownCatalogs.length === 0
    || knownCatalogs.some(key => typeof key !== 'string' || key.length === 0)) {
    fail('knownCatalogs は空でない文字列の配列でなければなりません');
  }
  const known = new Set(knownCatalogs);

  if (!isPlainObject(raw)) fail('受け入れ一覧が普通のオブジェクトではありません');
  for (const key of Object.keys(raw)) {
    if (key !== 'description' && key !== 'removals') {
      fail(`受け入れ一覧に知らないキーがあります: ${key}`);
    }
  }
  if (Object.hasOwn(raw, 'description') && typeof raw.description !== 'string') {
    fail('description は文字列でなければなりません');
  }
  if (!Object.hasOwn(raw, 'removals')) fail('受け入れ一覧に removals がありません');

  const removals = raw.removals;
  if (!isPlainObject(removals)) fail('removals が普通のオブジェクトではありません');

  const result = new Map();
  for (const circular of Object.keys(removals)) {
    if (!known.has(circular)) {
      fail(`removals に知らない通達のキーがあります: ${circular}`);
    }
    const list = removals[circular];
    if (!Array.isArray(list)) fail(`removals.${circular} は配列でなければなりません`);

    const byNo = new Map();
    list.forEach((item, index) => {
      const where = `removals.${circular}[${index}]`;
      if (!isPlainObject(item)) fail(`${where} が普通のオブジェクトではありません`);

      const keys = Object.keys(item);
      if (keys.length !== ITEM_KEYS.length || ITEM_KEYS.some(key => !Object.hasOwn(item, key))) {
        fail(`${where} のキーは ${ITEM_KEYS.join('・')} の6つちょうどでなければなりません`);
      }

      const no = item.no;
      if (typeof no !== 'string') fail(`${where}.no が文字列ではありません`);
      if (no.length === 0) fail(`${where}.no が空です`);
      if (WHITESPACE.test(no)) fail(`${where}.no に空白を含めません`);
      const forbidden = no.match(FORBIDDEN_NO_CHARS);
      if (forbidden) fail(`${where}.no に使えない文字（${forbidden[0]}）が含まれています`);

      for (const field of ['page_url', 'amendment_url']) {
        if (!isNtaUrl(item[field])) {
          fail(`${where}.${field} は https://www.nta.go.jp/ の URL でなければなりません`);
        }
      }
      for (const field of ['amended_by', 'note']) {
        if (typeof item[field] !== 'string' || item[field].trim() === '') {
          fail(`${where}.${field} は空白でない文字列でなければなりません`);
        }
      }
      if (typeof item.confirmed_on !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(item.confirmed_on)) {
        fail(`${where}.confirmed_on は YYYY-MM-DD の形でなければなりません`);
      }

      if (byNo.has(no)) fail(`removals.${circular} で no が重複しています: ${no}`);
      byNo.set(no, Object.freeze({ ...item }));
    });
    result.set(circular, frozenMap(byNo));
  }
  return frozenMap(result);
}

/**
 * 一覧のファイル（既定はこのファイルの隣）を UTF-8 で読んで検査する。
 * 読めない・JSON として壊れている場合も Error を投げる。
 *
 * @param {{file?: string, knownCatalogs: string[]}} [options]
 * @returns {Map<string, Map<string, object>>}
 */
function loadAcceptedRemovals({ file = DEFAULT_PATH, knownCatalogs } = {}) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw new Error(`受け入れ一覧を読めません（${file}）: ${error.message}`);
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`受け入れ一覧の JSON を読めません（${file}）: ${error.message}`);
  }
  return parseAcceptedRemovals(raw, knownCatalogs);
}

module.exports = { DEFAULT_PATH, parseAcceptedRemovals, loadAcceptedRemovals };
