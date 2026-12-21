'use strict';

/**
 * GSC のページ別の数は同じ検索結果の URL ごとに数えるため、見出しへのリンク（# 付き）は
 * 元の URL と重複する。足さずに除く。
 */

/** URL に # が付くか（ページ内の見出しへのリンク）。文字列でなければ false。 */
function isFragmentUrl(url) {
  return typeof url === 'string' && url.includes('#');
}

function nonNegativeNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

/**
 * page が # 付きの行を除く。rows が配列でなければ { rows: rows（そのまま）, dropped: { rows: 0, impressions: 0, clicks: 0 } }。
 * 返す rows は新しい配列（元の配列と行は変えない）。dropped は除いた行の数と、その表示・クリックの合計
 * （0 以上の有限の数だけ足す。それ以外は 0 とみる）。page が文字列でない行は除かない（今までどおり後の処理に任せる）。
 */
function dropFragmentRows(rows) {
  if (!Array.isArray(rows)) {
    return { rows, dropped: { rows: 0, impressions: 0, clicks: 0 } };
  }
  const kept = [];
  const dropped = { rows: 0, impressions: 0, clicks: 0 };
  for (const row of rows) {
    if (row && typeof row === 'object' && isFragmentUrl(row.page)) {
      dropped.rows += 1;
      dropped.impressions += nonNegativeNumber(row.impressions);
      dropped.clicks += nonNegativeNumber(row.clicks);
    } else {
      kept.push(row);
    }
  }
  return { rows: kept, dropped };
}

module.exports = { isFragmentUrl, dropFragmentRows };
