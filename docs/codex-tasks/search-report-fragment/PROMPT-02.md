You are the implementer for hp-vlog (a tax office website, Node.js static build). The working folder is this worktree, branch `search-report-fragment` (PR #855). Read `docs/codex-tasks/search-report-fragment/README.md` first for the background: GSC page-level rows whose URL contains `#` (links to a heading inside an article) duplicate the base URL's impressions in the same search result, so this PR DROPS them (never sums them). `scripts/lib/gsc-page-rows.js` already provides `isFragmentUrl(url)` and `dropFragmentRows(rows)`.

## The bug to fix

`scripts/lib/freshness-candidates.js` (the weekly "update candidates" list) still uses `#` rows:

1. `rowsByUrl(snapshot)` builds `Map(normalizeUrl(row.page) -> impressions)`. `normalizeUrl` strips the `#hash`, so every `#` row OVERWRITES the base URL's impressions (last row wins). GSC lists `#` rows after the base row, so on the real 2026-12-20 data the painting article reads 24 instead of 922. This value feeds `searchData()` (`latest` and the `search_decline` judgement over 4 snapshots), `rankMultipliers()` (score multiplier) and `impressions28d`.
2. `seoGrowableReasons(posts, latestSnapshot)` picks, per query, the row with the most impressions (ties: better position) from `queryPageRows`, then maps `normalizeUrl(row.page)` to a post. A `#` row can win that choice (same impressions, better position) or be the only row for a query, so it can hide or create `seo_growable` reasons.

## What to change (only these two files)

- `scripts/lib/freshness-candidates.js`:
  - `const { isFragmentUrl } = require('./gsc-page-rows');`
  - `rowsByUrl`: skip rows where `isFragmentUrl(row.page)` (in addition to the existing `!row || !row.page` skip).
  - `seoGrowableReasons`: skip rows where `isFragmentUrl(row.page)` before choosing the top row per query.
  - One short comment (English or Japanese, 1-2 lines) at `rowsByUrl` saying `#` rows duplicate the base URL in the same result, so they are dropped, not summed.
  - Do NOT change `normalizeUrl` (it is also used to match NTA source URLs, where stripping `#`/`?` is wanted), `readSearchSnapshots`, the weights, limits, sorting, or anything else. Behaviour without `#` rows must stay exactly the same.
- `scripts/lib/__tests__/test-freshness-candidates.js`: add ONE new section at the end, just before the final `=== 結果 ===` line, titled `console.log('\n=== 10. 見出しへのリンク（# 付きの URL）を数えない ===');`. Do not change any existing assertion or its label. Hand-made numbers only (do not read `data/`). URLs: base `https://mori-zeirishi.net/blog/<slug>/` and heading links `https://mori-zeirishi.net/blog/<slug>/#%E3%81%BE%E3%81%9A%E7%B5%90%E8%AB%96` (percent-encoded Japanese heading; vary the part after `#`). Use the existing `post()`, `inputs()`, `kinds()`, `assert()`, `NOW`. Write snapshot objects by hand where you need `#` rows (`{ range: { start: '2026-08-29', end: '2026-09-25' }, rows: [...] }`).

## Tests to add (each must FAIL on the current code and PASS after the fix; check this by reasoning, and say so in the report)

T1 impressions are not overwritten: one snapshot with rows in this order: painting base 922, then five `#` rows of the painting article (24, 25, 26, 27, 25), then another article base 100. Both posts have a body with `令和7年分` so both are candidates (fiscal_year, weight 2).
  - `freshness.searchData([snap]).latest.get(normalizeUrl(painting base))` is 922.
  - the painting candidate has `impressions28d === 922` and `score === 4` (rank 1, multiplier 2.0); the other article has `score === 2` (multiplier 1.0).

T2 no false `search_decline`: 4 snapshots where an article's base row is 100, 100, 100, 100, and in the last two snapshots a `#` row of it (impressions 10) comes after the base row. The article must NOT get `search_decline` (before the fix it reads 100, 100, 10, 10 and gets it).

T3 a real decline is still found: 4 snapshots with base 100, 100, 40, 30 and, in the last two, a `#` row with impressions 60 after the base row. The article MUST get `search_decline`, and its detail is `表示回数が 100 → 100 → 40 → 30 と低下` (before the fix it reads 60, 60 and misses it).

T4 `seo_growable` uses the base row: latest snapshot `queryPageRows`:
  - `{ query: '見出し勝ち語', page: base, impressions: 20, position: 15 }` and `{ query: '見出し勝ち語', page: base + '#...', impressions: 20, position: 3 }` -> the article gets the reason `「見出し勝ち語」（表示20・15位）が題名に無い（所在: 本文）` (put the word in the body, not the title).
  - `{ query: '見出しだけ語', page: another article's base + '#...', impressions: 30, position: 15 }` with no base row for that query -> that other article gets NO `seo_growable` reason (and is not a candidate if it has no other reason).

## Run (with sbx, until all pass)

- `sbx node scripts/lib/__tests__/test-freshness-candidates.js`
- `sbx node scripts/lib/__tests__/test-search-console-ingest.js`
- `sbx node scripts/lib/__tests__/test-gsc-link-report.js`
- `sbx node scripts/lib/__tests__/test-bing-webmaster.js`
- `sbx node scripts/lib/__tests__/test-index-status.js`
- `sbx node scripts/lib/__tests__/test-gsc-topics.js`

## Do not

- commit, push, switch branches, stash, or change any other file (no `package.json`, workflows, `netlify.toml`, `data/`, docs, other scripts).
- use the network, `npm install`, `npm run masters:test`, or `node -e`.
- write key-shaped strings (32+ alphanumerics).
- create files other than the two above; if you make throwaway files, name them `.tmp-*` and delete them before you finish.

## Final report (Japanese)

1. Changed files and the gist of each change.
2. For T1-T4: where they are, and why each fails on the old code and passes now.
3. Test results per file (pass/fail counts; name and message of any failure).
4. `git status --short`.
