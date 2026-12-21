# サーチコンソール・Bing の週次取り込みに日別の推移を足す（seo-fetch-fix、案 A）

2026-12-20 HP・LP部長（持ち主の承認済みの範囲）:「週次の取り込みで日別の推移が取れるようにし、週次レポートを使える形にする。ワークフローの起動の仕方は変えない」。

## 背景と数字（2026-12-20 の読み取り調査）

- `.github/workflows/fetch-search-console.yml` は毎週月曜 JST 04:00（cron `0 19 * * 0`）と手動（入力 `skip_inspection`・`dry_run`）で動く。順に `scripts/fetch-search-console.js`・`scripts/inspect-index-status.js`・`scripts/fetch-bing-webmaster.js`・`scripts/build-freshness-candidates.js`・`scripts/report-search-console.js`、dry run でなければ `scripts/update-gsc-topics.js`（OpenAI を呼ぶ）と取り込み PR `search-console/<日付>` を作る。
- 今の GSC の取り込みは「28 日の合計」を週 1 回取るだけで、日別の推移が無い。
- 検索語×ページの取得は 1,000 行で打ち切り、続きを取らない（12/14 は 784 行。近く黙って欠ける）。検索語・ページも同じ 1,000 行の上限。
- Bing は日ごとの数字を返すが、古い日は残していない（`data/bing-webmaster/YYYYMMDD/traffic.json` は 28 日の窓だけ、保持は 12 回分）。
- GSC のプロパティは URL プレフィックス（`https://mori-zeirishi.net/`）。そのまま使う。
- 12/14 の実データ: ページ 237 行のうち `#` 付き（ページ内の見出しへのリンク）が 18 行。検索語 718 行。

## 確かめた事実（GSC の Search Analytics API）

| 事項 | 内容 |
|---|---|
| 1 回の上限 | `rowLimit` は 1〜25,000（既定 1,000）。続きは `startRow`（0 始まり）で取る |
| 期間 | 約 16 か月分まで取れる |
| 日付 | `dimensions` に `date` を入れると `keys` に `YYYY-MM-DD`（米国太平洋時間の暦日）が入る |
| 確定データ | `dataState` を送らないと確定したデータだけが返る（直近 2〜3 日は返らない）。この仕事では `dataState` を送らない |
| 集計の単位 | `page` を含む問い合わせはページ単位、含まないものはサイト単位で数える。ページ別の合計はサイト全体の数と一致しない（同じ検索結果に 2 つの URL が出ると両方に数える） |

## 方針（全段階共通の厳守事項）

1. **ワークフローの起動の仕方は変えない。** 予定（cron）・入力・権限・secret・変数・AI の手順（`Update GSC topics`）・PR の作り方は変えない。ワークフローで変えてよいのは、`Upload dry-run result` の `path` に `data/search-console/daily/` を 1 行足すことだけ（日別ファイルは `data/search-console/` と `data/bing-webmaster/` の下に置くので、今の `git status --porcelain` と `git add` の行で取り込み PR に入る）。
2. **古い日を消さない。** 日別のファイルは「日付で上書き・追加」だけ。今回の取得に無い日付は前の値を残す。書く前に「前にあった日付が全部残っている」ことを確かめ、残っていなければ書かない（安全側で止める）。
3. **日別の取り込みが失敗しても、週次の取り込みは今と同じに進む。** 失敗は `::warning::` を出して続ける。28 日の取り込み・latest.json・レポート・PR は今と同じに作る。
4. **壊れたファイルを上書きしない。** 既存の日別ファイルが読めない・形が違うときは、その回の日別の更新をしない（警告だけ）。
5. **鍵を外に出さない。** GSC の鍵 JSON・アクセストークン・Bing の鍵を、ログ・ファイル・レポート・試験の出力に書かない。Bing の書き込みは今の `guardJson`／`writeJsonFiles` を通す。試験の偽の値は鍵らしい形にしない（`dummy-token`・`fake-bing-key-for-tests` のような短い文字。英数字 32 文字以上などは Netlify の秘密情報の検出で公開が止まる）。
6. **新しい依存を足さない。** `package.json`・`package-lock.json` は変えない。試験はネットワークにつながない（fetch は差し替える）。新しい試験は、`masters:test` に既に入っている試験ファイルに足す（`package.json` を変えないため、新しい試験ファイルは作らない）。
7. **変えないファイル:** `scripts/update-gsc-topics.js`・記事生成（`scripts/generate-draft.js`・`scripts/topic-pool.js` ほか）・ファクトチェック・税額シミュレーター・`content/posts/*.md`・`netlify.toml`・`package.json`。
8. **`bing-webmaster` の文字は今の 2 ファイルだけ。** 試験「13. 記事生成の側は Bing を読まない」は、`scripts/`（`__tests__` を除く）の中で `bing-webmaster` の文字を含む .js が `scripts/fetch-bing-webmaster.js` と `scripts/report-search-console.js` だけであることを確かめる。新しい共通部品（`scripts/lib/` の下）には、コメントを含めてこの文字を書かない。Bing のフォルダの場所は呼び側から引数で渡す。
9. **日付は文字列のまま扱う。** GSC の `YYYY-MM-DD` は API が返した文字列をそのまま保存する（`new Date()` で直さない）。日付の足し引きは UTC（`Date.UTC`／`toISOString().slice(0, 10)`）だけで行い、実行する PC の時間帯に左右されないこと。
10. **既存の試験の期待は変えない。** 例外は 2 つだけ: (a) `test-search-console-ingest.js` の「上位1,000行まで」（`rowLimit === 1000`）を 25,000 と `startRow` の確認に直す、(b) `test-gsc-link-report.js` の「4節は狙った語の直後に既存の順を維持して置く」の見出しの一覧の先頭に、新しい節の見出し 1 つを足す。

## 段階

| 段 | 内容 | ファイル |
|---|---|---|
| 01 | GSC の続きの取得（ページ送り）・GSC の日別の蓄積・Bing の日別の蓄積・ワークフローの成果物の 1 行・試験 | 01-fetch.md |
| 02 | 週次レポートの冒頭の要約と新しい節（28 日の比較・上位なのにクリックが少ないページ・同じ語で複数 URL・変更の前後）・Bing の節に日別の比較・試験 | 02-report.md |

変更の記録 `data/search-console/changes.json` は Claude が作成済み（リポジトリの履歴から #655・#714・#746・#748・#750・#751・#756）。

## 元に戻す方法

- この枝のマージコミットを revert する。`data/search-console/daily/`・`data/bing-webmaster/daily.json`・`data/search-console/changes.json` は残っても害はない（消すなら別の PR）。

## 受け入れ確認（Claude）

1. 差分を 1 行ずつ読む（ページ送りの終わり方・日付での上書き・空や欠けたデータ・初回のさかのぼりと 2 回目以降・API の行数の上限・日付の時間帯）。
2. 関係する試験・`npm run masters:test`・`npm run masters:gate`・`npm run validate`・`npm run build` が通る。
3. ワークフローの差分が `Upload dry-run result` の 1 行だけであること。
4. 12/14 の実データ（`data/search-console/20261214/`）で report.md を作り、冒頭 12 行と新しい節を読む。
