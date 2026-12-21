# 01 取り込み: ページ送り・GSC の日別・Bing の日別

前提: README.md の「方針」を全部守る。

変えてよいファイル:
- `scripts/fetch-search-console.js`
- `scripts/fetch-bing-webmaster.js`
- `scripts/lib/daily-store.js`（新規。日別ファイルの共通部品）
- `.github/workflows/fetch-search-console.yml`（R6 の 1 行だけ）
- `scripts/lib/__tests__/test-search-console-ingest.js`
- `scripts/lib/__tests__/test-bing-webmaster.js`

## R1 ページ送り（GSC のすべての問い合わせ）

- `ROW_LIMIT = 25000`（API の 1 回の上限）、`MAX_PAGES = 20`（1 つの問い合わせで取る上限は 25,000 × 20 = 500,000 行）。どちらも export する。
- `queryAll({ fetchImpl, token, property, body, label, log, rowLimit, maxPages })` を作る。`rowLimit`・`maxPages` は試験のために差し替えられる（既定は上の定数）。
  - `startRow = 0` から、`{ ...body, rowLimit, startRow }` で `query()` を呼ぶ。
  - 返った行が `rowLimit` 未満（0 行を含む）なら終わる。
  - 返った行がちょうど `rowLimit` なら `startRow += 返った行数` で次を取る。
  - 呼んだ回数が `maxPages` に達し、最後も満杯だったら、そこで止めて `::warning::[gsc] <label>: <行数> 行で上限に達したため、残りは取っていません` をログに出し、`capped: true` を返す。
  - 戻り値は `{ rows, capped, requests }`。
- 28 日の 3 つ（`queries`・`pages`・`query-page`）を `queryAll` で取る。プロパティの選び方（最初の問い合わせが通った候補を使う）は今のまま。
- 上限に達した問い合わせの名前を `latest.json` の `capped`（配列。無ければ空配列）に書く。
- 28 日のファイルの形（`{ property, range, dimensions, rows }`）・行の項目名・`latest.json` の既存の項目は変えない。

## R2 GSC の日別の蓄積（`data/search-console/daily/`）

### 置き場所と形

- `data/search-console/daily/site.json`（サイト全体、日ごと）:
  ```json
  {
    "version": 1,
    "property": "https://mori-zeirishi.net/",
    "timezone": "America/Los_Angeles",
    "note": "GSC の日別の数（サイト全体）。日付は米国太平洋時間。値は [クリック, 表示, 平均順位]。",
    "fields": ["clicks", "impressions", "position"],
    "updated_at": "2026-12-21T04:00:00.000Z",
    "first_date": "2025-08-21",
    "last_date": "2026-12-17",
    "last_fetch": { "mode": "backfill", "start": "2025-08-21", "end": "2026-12-20", "site_rows": 480, "page_rows": 30000, "fragment_rows_skipped": 1200, "invalid_rows": 0, "capped_months": [] },
    "days": {
      "2025-08-21": [0, 3, 45.67],
      "2025-08-22": [1, 10, 30.1]
    }
  }
  ```
- `data/search-console/daily/pages-YYYY-MM.json`（ページ別、月ごとに 1 ファイル）:
  ```json
  {
    "version": 1,
    "month": "2026-12",
    "fields": ["clicks", "impressions", "position"],
    "pages": {
      "/": {"2026-12-01": [3, 20, 2.5], "2026-12-02": [1, 18, 2.9]},
      "/blog/some-post/": {"2026-12-01": [0, 5, 12.4]}
    }
  }
  ```
- 書き方: 正しい JSON のまま、`days` は 1 日 1 行、`pages` は 1 ページ 1 行（そのページの日付の対応を 1 行の JSON にする）。上の例の形。キーは日付順・ページの文字順に並べる。末尾に改行。容量を小さく保つため。
- 値: クリックと表示は 0 以上の整数、平均順位は小数第 2 位で丸めた数。CTR は保存しない（クリック ÷ 表示で出せる）。

### ページのキー

- URL が `https://mori-zeirishi.net/` で始まるときは、先頭の `https://mori-zeirishi.net` を除いたパス（`/` で始まる。`?` 以降があれば残す）をキーにする。それ以外の URL はそのままキーにする。
- `#` を含む URL（ページ内の見出しへのリンク）の行は保存しない（同じ検索結果の本体の URL と重なって数えられるため）。捨てた行数を `fragment_rows_skipped` に数える。
- 同じ日付・同じキーの行が 2 つ以上あれば、クリックと表示を足し、順位は表示回数で重みを付けた平均にする。

### 期間

- `end` = 実行日（UTC の暦日）の 1 日前。確定データだけが返るので、実際に返る最後の日は 2〜3 日前になる。
- 初回（`site.json` が無い）: `mode: "backfill"`、`start` = `end` の 16 か月前の翌日（例: `end` が 2026-12-20 なら `start` は 2025-08-21。`Date.UTC(年, 月 - 16, 日 + 1)` で求める）。
- 2 回目以降（`site.json` がある）: `mode: "recent"`、`start` = 「`end` の 9 日前」と「`site.json` の `last_date` の翌日」の早いほう（直近 10 日を取り直す。何週か取れなかった場合も、その間を埋める）。ただし初回の `start` より前にはしない。
- `start > end` なら何もせず `status: "up-to-date"` を返す。

### 取り方

- サイト全体: `dimensions: ["date"]`、`[start, end]` を `queryAll` で 1 回。
- ページ別: `dimensions: ["date", "page"]` を、`[start, end]` の中の暦月ごとに分けて `queryAll` で取る（各月の範囲は `max(start, 月初)`〜`min(end, 月末)`）。
- `dataState` は送らない。`type` も送らない（既定の web）。
- 行の確かめ: `keys[0]` が `^\d{4}-\d{2}-\d{2}$` で、かつ `start`〜`end` の中であること。クリック・表示が 0 以上の数であること。満たさない行は捨てて `invalid_rows` に数える。

### 上書きのしかた（upsert）

- サイト全体: 今回返った日付ごとに `days[日付]` を新しい値にする。返らなかった日付は前の値を残す。日付を消すことはない。
- ページ別: 月ごとに、今回のページ別の結果に現れた日付 D について、その月のファイルのすべてのページから D を消してから、新しい値を入れる（D について今回の結果が正しい全体なので、今回出なかったページの D の値は消す）。今回の結果に現れなかった日付は前の値を残す。日付が空になったページはキーごと消す。
- ある月の問い合わせが上限に達した（`capped`）ときは、その月のページ別は上書きしない（`capped_months` に書き、`::warning::` を出す）。
- `first_date`・`last_date` は `days` の最小・最大の日付。

### 安全の守り

- 書く前に、読む必要のある既存のファイル（`site.json` と、上書きする月のファイル）を全部読んで確かめる。読めない・JSON でない・形が違う（`days`／`pages` がオブジェクトでない、値が 3 つの数の配列でない）ときは、例外にして日別の更新を丸ごとやめる（何も書かない）。
- 書く前に、サイト全体と各月のファイルについて「前にあった日付が全部、新しい内容にも残っている」ことを確かめる。残っていなければ例外にして何も書かない。
- API の失敗・上の例外は `run()` の中で受け止め、`::warning::[gsc] 日別の取り込みをしませんでした（理由）。28 日の取り込みは続けます` を出して続ける。理由に鍵・トークンを入れない（今の `query()` の誤りの文と同じ形でよい）。
- 書くのは全部の問い合わせが成功し、確かめが通ってから。新しい内容を全部作ってから、まとめて書く。
- 書く順は、月のファイルが先で `site.json` が最後（`site.json` の有無で初回のさかのぼりか 2 回目以降かを決めるため。途中で書けなくなっても、次の回にさかのぼりをやり直せる）。（2026-12-20 確認で追加）
- 有効な行が 1 行も無ければ（サイト全体もページ別も 0 行）、何も書かず `status: "empty"` を返す。

### run() とのつなぎ

- 28 日の 3 ファイルを書いた後、`latest.json` を書く前に、日別の更新を行う。
- `latest.json` に `daily` を足す: `{ status: "updated"|"up-to-date"|"empty"|"failed", mode, start, end, site_rows, page_rows, fragment_rows_skipped, invalid_rows, capped_months, first_date, last_date, files }`（`files` は書いたファイルの `data/search-console/` からの相対パスの配列。失敗のときは `status` と `reason` だけでよい）。
- `run()` の戻り値にも `daily` を入れる。`prune()` は `daily/` を消さない（`^\d{8}$` の名前だけを消す今の作りのまま）ことを試験で確かめる。
- ログ: `[gsc] 日別: <mode> <start>〜<end>（サイト <n> 日 ／ ページ別 <n> 行 ／ # 付きを除外 <n> 行）`。

### 共通部品 `scripts/lib/daily-store.js`

GSC・Bing・レポートで使う、ファイルや網に触れない関数を置く（ファイルの読み書きは呼び側でもよい）。少なくとも:
- `addDays(ymd, n)`・`daysBetween(a, b)`・`monthsBack(ymd, months)`（UTC だけで計算）
- `isYmd(text)`
- `upsertDays(existingDays, newDays)` → 新しいオブジェクト（前の日付は残る）
- `assertKeepsDates(beforeDates, afterDates, label)`（残っていなければ例外）
- `stringifyDaily(object, lineMapKeys)`（`lineMapKeys` に挙げたキーの中身を 1 項目 1 行にした JSON 文字列）
- `readDailyGsc(dailyRoot)`（`site.json` と `pages-*.json` を読み、`{ site, pages }` を返す。無ければ null。読めないファイルは例外）。02 のレポートで使う。

コメントを含め、このファイルに `bing-webmaster` の文字を書かない。

## R3 Bing の日別の蓄積（`data/bing-webmaster/daily.json`）

- 形:
  ```json
  {
    "version": 1,
    "site_url": "https://mori-zeirishi.net/",
    "note": "Bing の日別の数。日付は UTC の暦日。traffic は [表示, クリック]、crawl は巡回の数。",
    "traffic_fields": ["impressions", "clicks"],
    "updated_at": "2026-12-21T04:00:00.000Z",
    "first_date": "2026-10-18",
    "last_date": "2026-12-19",
    "traffic": {
      "2026-10-18": [1000, 30]
    },
    "crawl": {
      "2026-10-18": {"CrawledPages": 10, "InIndex": 300}
    }
  }
  ```
  `traffic`・`crawl` は 1 日 1 行（`stringifyDaily`）。`first_date`・`last_date` は `traffic` の日付の最小・最大。
- 今回の値: `traffic` は `trafficDedupe.rows`（28 日の窓だけでなく、返った全部の日）、`crawl` は `crawlDedupe.rows`。食い違った日（`conflicts`）は rows に入っていないので、前の値が残る。
- 初回（`daily.json` が無い）: まず既存の日付フォルダ（`^\d{8}$`、古い順）の `traffic.json` と `crawl.json` の `rows` を読み、日付で上書きしながら集める（新しいフォルダが勝つ）。読めないファイル・形の違う行は飛ばす。その後に今回の値で上書きする。
- `daily.json` があるのに読めない・形が違う: その回は `daily.json` を書かない。`::warning::[bing] daily.json を読めないため、日別の蓄積を更新しません` を出し、他のファイルは今どおり書く。
- 「前にあった日付が全部残っている」ことを確かめ、残っていなければ `daily.json` を書かない（警告）。
- `daily.json` も `guardJson` を通し、他のファイルと一緒に `writeJsonFiles` で「全部確かめてから書く」。整形が違うので、`writeJsonFiles` が「文字列を作る関数」か「作った文字列」を受け取れるようにしてよい（既存のファイルの書き方は変えない）。
- `latest.json` に `daily: { status: "updated"|"skipped", first_date, last_date, days }` を足す（`days` は `traffic` の日数）。既存の項目は変えない。
- 日付フォルダの中身・保持の数（12 回分）・`prune` は変えない。`prune` は `daily.json` を消さない。

## R4 時間帯

- GSC の日付は API の文字列のまま。`end` などの計算は UTC だけ。試験で、`process.env.TZ` を `Asia/Tokyo` と `America/Los_Angeles` に変えても同じ `start`・`end` になることを確かめる。

## R5 試験（ネットワークにつながない。偽の fetch を使う）

`scripts/lib/__tests__/test-search-console-ingest.js` に足す（既存の節の期待は README の方針 10 (a) 以外変えない。既存の偽の fetch は `date` の次元にも URL を返すので、日別の行は「形の違う行」として捨てられ、何も書かれないはず。その動きも確かめる）:
1. ページ送り: `rowLimit: 2` で 2・2・1 行を返す偽の fetch → 3 回呼び、`startRow` が 0・2・4、5 行を返す。
2. 終わり方: 2・2・0 行 → 3 回で止まる。最初から 0 行 → 1 回で止まる。
3. 上限: いつも満杯を返す偽の fetch・`maxPages: 3` → 3 回で止まり、`capped: true`、`::warning::` のログが出る。
4. 既定値: 28 日の問い合わせの `rowLimit` が 25,000 で `startRow` が 0。
5. 初回のさかのぼり: `now` = 2026-12-21T04:00:00Z、`daily/` 無し → サイト全体の問い合わせが `startDate: "2025-08-21"`・`endDate: "2026-12-20"`、ページ別が月ごと（2025-08 から 2026-12 までの 17 回）。`site.json` と月のファイルが正しい JSON で、`days`・`pages` の値が [クリック, 表示, 順位]。`#` 付きの URL が入らず、数が `fragment_rows_skipped` に出る。パスのキーが `/blog/x/` の形。
6. 2 回目: `site.json` の `last_date` が `end` の 3 日前 → `start` は `end` の 9 日前。返った日付は新しい値になり、300 日前の日付は残る。ページ別で、日付 D に前はあったが今回出なかったページの D は消え、他の日付は残る。
7. 間が空いた場合: `last_date` が `end` の 30 日前 → `start` は `last_date` の翌日。
8. 壊れたファイル: `site.json` が壊れている → 日別のファイルは 1 バイトも変わらない、`::warning::` が出る、28 日のファイルと `latest.json` は書かれ、`latest.daily.status === "failed"`。
9. 日別の問い合わせが HTTP 500 で失敗 → 同じく週次は成功し、日別は何も書かない。
10. 形の違う行（日付でない、期間の外、数でない）は捨てて数える。何も残らなければ何も書かず `status: "empty"`。
11. 日付を消さない守り: `assertKeepsDates` が、日付が減る内容で例外を出す。
12. `prune()` が `daily/` を消さない。
13. 時間帯（R4）。

`scripts/lib/__tests__/test-bing-webmaster.js` に足す:
14. 初回: 既存の日付フォルダ 2 つ（重なる日付あり）から集め、今回の値で上書きする。新しいフォルダの値が勝つ。
15. 2 回目: 今回の応答に無い古い日付が残る。同じ日付は新しい値になる。食い違った日は前の値が残る。
16. 壊れた `daily.json` は上書きしない（中身が変わらない）。他のファイルは書かれる。警告が出る。
17. `daily.json` に偽の鍵の文字が入らない（今の鍵の確かめの試験と同じやり方）。
18. ワークフローの試験（既存の「12. ワークフロー」）に、`Upload dry-run result` の `path` に `data/search-console/daily/` があることを足す。

## R6 ワークフロー（この 1 行だけ）

`.github/workflows/fetch-search-console.yml` の `Upload dry-run result` の `path` に `data/search-console/daily/` を足す。他は 1 文字も変えない（成果物の名前 `bing-dry-run` も変えない）。
