# 01 `#` 付きの行を除く・ページ送りの試験・#851 の Low 2 件・Bing の小さな直し

前提: README.md の「方針（厳守）」。行番号は main（a46bb2c0）のもの。

## 変えてよいファイル

- 新規 `scripts/lib/gsc-page-rows.js`
- `scripts/report-search-console.js`
- `scripts/lib/search-trends.js`
- `scripts/fetch-search-console.js`
- `scripts/fetch-bing-webmaster.js`
- 試験: `scripts/lib/__tests__/test-search-console-ingest.js`・`test-gsc-link-report.js`・`test-bing-webmaster.js`（足すだけ。既存の期待は変えない）

これ以外（`package.json`・`netlify.toml`・ワークフロー・`data/` の下・ドキュメント）は変えない。ドキュメントは Claude が直す。

## R1 共通の部品 `scripts/lib/gsc-page-rows.js`（新規）

```js
/** URL に # が付くか（ページ内の見出しへのリンク）。文字列でなければ false。 */
function isFragmentUrl(url)
/**
 * page が # 付きの行を除く。rows が配列でなければ { rows: rows（そのまま）, dropped: { rows: 0, impressions: 0, clicks: 0 } }。
 * 返す rows は新しい配列（元の配列と行は変えない）。dropped は除いた行の数と、その表示・クリックの合計
 * （0 以上の有限の数だけ足す。それ以外は 0 とみる）。page が文字列でない行は除かない（今までどおり後の処理に任せる）。
 */
function dropFragmentRows(rows)  // -> { rows, dropped: { rows, impressions, clicks } }
module.exports = { isFragmentUrl, dropFragmentRows };
```

ファイルの冒頭に 2〜3 行で「GSC のページ別の数は同じ検索結果の URL ごとに数えるため、見出しへのリンク（# 付き）は元の URL と重複する。足さずに除く」と書く。`bing-webmaster` の文字は書かない。

## R2 週次レポートで `#` 付きの行を除く（`scripts/report-search-console.js`）

1. `buildReport()` の最初で `pages` と `queryPages`（配列のときだけ）に `dropFragmentRows` をかけ、以後はすべて除いた後の行を使う（種別ごとの合計・ページ別の上位 30・内部リンクの節・伸ばしやすい語の該当ページ・長い質問の語の該当ページ・Bing の節の「参考: Google」・要約と新しい節へ渡す `pages`/`queryPages`）。
   - 例外: 冒頭 6 行目 `- 検索語 N 行 ／ ページ M 行` の M は、今と同じく取り込んだファイルの行数（除く前）のまま。
2. `buildInternalLinkSections()` は単独でも呼ばれる（試験が直接呼ぶ）ので、最初でも `pages`・`queryPages` に `dropFragmentRows` をかける（2 回かけても結果は同じ）。
3. `buildInternalLinkSections()` の「主な検索語」（今の 590〜591 行）は、同じ検索語を 1 回だけにする（表示の多い順に並べ、先に出たものを残す。最大 3 つは今と同じ）。
4. 「## ページ種別ごとの合計」の見出しの空行のあと・表の前に、除いた行があるときだけ次の 1 行と空行を入れる（無いときは何も足さない。今の出力と同じ）:
   `見出しへのリンク（URL に # が付く行）は、同じページの URL と同じ検索結果に並んで出た分の重複なので、このレポートの集計から除いています（今回 ページ別 25 行・表示 494・クリック 0、検索語×ページ 24 行）。`
   - 数は `n()` で書く。検索語×ページが配列でない（null）ときは「、検索語×ページ …」の部分を書かない。ページ別が 0 行で検索語×ページだけ除いたときも、この形で 0 行と書く。
5. それ以外の文面・節の順番・見出しは変えない。

## R3 同じ考え方にそろえる（動きは変えない）

1. `scripts/lib/search-trends.js` の `#` の判定 3 か所（`topQueriesForPage`・`selectLowCtrPages`・`selectMultiUrlQueries`）を `isFragmentUrl` に置き換える。
2. `scripts/fetch-search-console.js` の日別の `parsed.page.includes('#')`（415 行）を `isFragmentUrl(parsed.page)` に置き換える。
3. `scripts/fetch-search-console.js` の冒頭の説明（9〜11 行の「上位1,000行まで取り」）を、今の動き（ページ送りで全部の行。1 回 25,000 行、満杯なら続きを最大 20 回）に直す。

## R4 ページ送りを `run()` の段で確かめられるようにする（`scripts/fetch-search-console.js`）

- `run(options)` に試験用の `options.rowLimit` を足す（既定は `ROW_LIMIT`）。28 日の 3 つの取得（検索語・ページ・検索語×ページ）の `queryAll` に渡す。日別（`updateDaily`）は今のまま既定の値。
- それ以外の動きは変えない。

## R5 #851 の Low 1: 落ちたページから 301 で転送した旧 URL を除く（`scripts/lib/search-trends.js`・`scripts/report-search-console.js`）

1. `search-trends.js` に `parseRedirectSources(tomlText)` を足して export する（ファイルは読まない。文字列だけ扱う）。
   - `[[redirects]]` で区切った各まとまりから `from = "…"` と `status = 数` を読む。`status` が 301 のもの、または `status` の書かれていないもの（Netlify の既定は 301）だけを集める。
   - `from` が `/` で始まり、`*` と `:` を含まないものだけ。重複を除き、文字の順に並べた配列を返す。文字列でなければ `[]`。
2. `comparePages(pageDays, { lastDate, firstDate, excludePages } = {})`: `excludePages`（配列か Set。省略可）に当たるページを結果から除く。当たりの判定は、両方を「`https://mori-zeirishi.net` を外したパス」「末尾の `/` の有無を無視」にそろえて比べる。`excludePages` が無いときは今と同じ。
3. `buildTrendSummaryLines()`・`buildTrendSections()` に `redirectSources = []` を足す。除く対象は `redirectSources` と、`changes` の有効な行の `merged_from` を合わせたもの（`changesError` があるときは `redirectSources` だけ）。
   - 要約 8 行目（落ちたページ）と節 (b) の両方で除く。
   - 節 (b): 条件の説明の行（`前の 28 日の表示が 20 回以上で、…ページです。`）の直後に、除いたページ（除かなければ (b) に入っていたもの）が 1 件以上あるときだけ `301 で転送した旧 URL は除いています（今回 N 件）。` を同じ段落に続けて書く（説明の行のすぐ次の行。空行を挟まない）。
4. `report-search-console.js` の `run()` で `options.netlifyTomlPath`（既定 `path.join(ROOT, 'netlify.toml')`）を読み、`parseRedirectSources` に渡す。読めないときは `[]` にしてレポートは止めない。`buildReport({ …, redirectSources })` を通して上の 2 つの関数に渡す。`buildReport` の `redirectSources` の既定は `[]`。

## R6 #851 の Low 2: 要約の件数と表の件数をそろえる（`scripts/lib/search-trends.js`）

方針: **要約の件数は表で切る前の全部の数**にし、表は今の上限（落ちたページ 10・上位なのにクリックが少ないページ 20・同じ語で複数 URL 20）で切ったうえで、全部の数が上限を超えるときだけ、その旨を 1 行書く。

1. `selectLowCtrPages(pages, queryPages, { limit } = {})`・`selectMultiUrlQueries(queryPages, { limit } = {})` に `limit` を足す（既定は今の `LOW_CTR_LIMIT`・`MULTI_URL_LIMIT`。`Infinity` で全部）。引数なしの動きは今と同じ。
2. 要約 9 行目の「上位なのにクリックが少ないページ N 件」「同じ検索語で複数の URL N 語」は、切る前の全部の数にする（8 行目の落ちたページは今も全部の数）。
3. 節 (b)・(c)・(d) で、全部の数が上限を超えるときだけ、説明の行のあと・表の前に次の 1 行と空行を入れる:
   - (b) `（全 11 件のうち、減った順に上位 10 件を出しています）`
   - (c) `（全 25 件のうち、表示の多い順に上位 20 件を出しています）`
   - (d) `（全 22 語のうち、表示の合計の多い順に上位 20 語を出しています）`
   - 超えないときは何も足さない。見出しの文字は変えない。

## R7 Bing の小さな直し

1. `scripts/fetch-bing-webmaster.js` の `run()`: `sections.traffic` と `sections.crawl` の `weeks`・`weeks_at_cap` をやめ、`days`（期間内の日付の数。今の `perDate.dates`）にする。`sections.queries`・`sections.pages` の `weeks`・`weeks_at_cap` は今のまま。
2. `scripts/report-search-console.js` の `buildBingSection()`「### ページの上位 20（クリック順）」: 表を出すとき、見出しの空行のあと・表の前に次の 1 行と空行を入れる（`sections.pages.weeks` が数のときだけ）:
   `Bing のページ別も週ごとの数です（期間内の週 3、最新の週の日付 2026-12-11）。`
   - `sections.queries.date_max` と `sections.pages.date_max` が両方 `YYYY-MM-DD` で、検索語のほうが新しいときは、同じ行の末尾に続けて `検索語の表（最新の週の日付 2026-12-18）より新しい週は、Bing がまだ返していません。` を書く。
   - `date_max` が無いときは「、最新の週の日付 …」を書かない。

## R8 試験（足すだけ。全部手で作った数）

URL は本物と同じ形にする: `https://mori-zeirishi.net/blog/<slug>/` と、見出しへのリンク `https://mori-zeirishi.net/blog/<slug>/#%E3%81%BE%E3%81%9A%E7%B5%90%E8%AB%96`（日本語の見出しを percent-encode した形。slug は `sample-painting-guide` などの作った名前）。

`test-search-console-ingest.js`:
1. `isFragmentUrl`・`dropFragmentRows`: # 付き・無し・文字列でない page・配列でない入力・表示やクリックが数でない行・元の配列を変えないこと。
2. `buildReport()`（実データに似た形）: 記事 A（`sample-painting-guide`）の元の URL の行（クリック 20・表示 922・順位 4.18）と、その**後ろに**見出しリンク 5 行（表示 24〜27・クリック 0・順位 2.8〜3.6）、記事 B の元の行と見出しリンク 2 行、`#` 付きの無い記事 C、サービスのページ 1 行。検索語×ページは、同じ検索語が A の元の URL と見出しリンクの両方にある行を含める。確かめること:
   - 「ページ種別ごとの合計」の記事のページ数が 3（`#` 付きを数えない）、表示とクリックが元の行だけの合計。
   - 除いた旨の 1 行が数とともに出る（R2-4 の文。ページ別 7 行・表示・クリック 0・検索語×ページの行数）。`#` 付きの行が無いデータでは、この行が出ない。
   - 「ページ別の上位 30」に `#` を含む URL が出ない。
   - 冒頭 6 行目のページの行数は除く前の数。
   - Bing の節の「参考: Google（ページ別の合計…）」の表示が `#` 付きを除いた合計（`bing` に最小の `latest` を渡す）。
3. ページ送り（`run()` の段、`rowLimit: 1000` を渡す）: 偽の fetch が `dimensions` ごとに次の行数を `startRow` から返す — 検索語 1,000 行ちょうど、ページ 999 行、検索語×ページ 1,001 行（日別の `date` を含む問い合わせは 0 行）。確かめること: 保存した `queries.json` 1,000 行・`pages.json` 999 行・`query-page.json` 1,001 行。28 日の問い合わせの `startRow` が、検索語 0,1000・ページ 0・検索語×ページ 0,1000。`latest.json` の `capped` が空。
4. ページ送り（既定）: `rowLimit` を渡さず、偽の fetch が検索語と検索語×ページに 1 回で 1,001 行を返す → どちらも 1,001 行保存され、問い合わせは各 1 回・`rowLimit` 25,000。
5. `parseRedirectSources`: status 301・status なし（既定 301）は入る。status 200・302・`*` を含む・`:` を含む・`from` が `/` で始まらないものは入らない。重複は 1 つ。文字列でない入力は `[]`。
6. 落ちたページから転送元を除く: 日別のページに、いちばん減った `/blog/old-redirected/`（`redirectSources` にある）と、次に減った `/blog/merged-old/`（`changes` の `merged_from` にある）と、普通の `/blog/real-drop/` を置く。節 (b) に前の 2 つが出ず、`301 で転送した旧 URL は除いています（今回 2 件）。` が出る。要約 8 行目は `- 落ちたページ: 1 件（最も減ったのは /blog/real-drop/ …`。`redirectSources` が無ければ今と同じく 3 件。`run()` に一時ファイルの `netlifyTomlPath` を渡したときも除かれる。
7. 件数と上限: 上位なのにクリックが少ないページ 25 件 → 要約 9 行目が「25 件」、表は 20 行、R6-3 (c) の行が出る。同じ語で複数 URL 22 語 → 「22 語」、表 20 行、(d) の行。落ちたページ 11 件 → (b) の行（既存の 11 件の試験と同じデータで足してよい）。上限以下のときは、その行が出ない。

`test-gsc-link-report.js`:
8. `buildInternalLinkSections()` に、配置（placements）の行き先が記事 A で、`pages` が「A の元の行 → A の見出しリンク 5 行」の順のデータを渡す。「足したリンクのその後」の A の行の「今の順位・表示・クリック」が `4.2 / 922 / 20`。「内部リンクの候補」に同じ記事の行が 2 回出ない。「主な検索語」に同じ語が 2 回出ない（検索語×ページで同じ語が元の URL と見出しリンクの両方にある）。

`test-bing-webmaster.js`:
9. `run()` の結果の `sections.traffic`・`sections.crawl` に `days`（日付の数）があり、`weeks`・`weeks_at_cap` が無い。`sections.queries`・`sections.pages` は今どおり `weeks`・`weeks_at_cap` がある。
10. `buildBingSection()`: ページ別の表の前に R7-2 の行が出る。検索語の `date_max` のほうが新しいときだけ「より新しい週は、Bing がまだ返していません。」が付く。`sections.pages.weeks` が無いときは行が出ない。

## 試験の実行（sbx。全部通るまで直す）

- `sbx node scripts/lib/__tests__/test-search-console-ingest.js`
- `sbx node scripts/lib/__tests__/test-gsc-link-report.js`
- `sbx node scripts/lib/__tests__/test-bing-webmaster.js`
- `sbx node scripts/lib/__tests__/test-freshness-candidates.js`
- `sbx node scripts/lib/__tests__/test-index-status.js`
- `sbx node scripts/lib/__tests__/test-gsc-topics.js`

`npm run masters:test` は実行しない（税額シミュレーターのファイルを書き換えるため）。
