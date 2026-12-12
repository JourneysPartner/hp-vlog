# 01 Google 広告タグと問い合わせ完了のコンバージョン計測

作業ブランチ: `JourneysPartner/ads-tag-privacy`（チェックアウト済み。切り替えない）

## 背景

12 月から小規模な Google 検索広告を始める（2026-12-12 オーナー決定）。その前に、サイトの全ページへ Google 広告のタグ（gtag.js、ID `AW-11052229990`）を入れ、
問い合わせフォームの送信完了（`/contact-thanks.html`）だけをコンバージョンとして送る。LINE ボタンのクリックは別のコンバージョンだが、ラベルがまだ無いので、空の間は何も送らない。

同時に別の作業で広告用の着地ページ（新しいテンプレート）が作られる。新しいテンプレートは、タグのコードに触らなくても自動でタグが付く必要がある。

プライバシーポリシーの文面は司令役（Claude）が書く。この指示書の範囲外（`templates/pages/privacy.html` は変えない）。

## 要件

### R1 設定ファイル `data/google-ads.json`（新規）

コンバージョンの送信先ラベルは、ここ 1 か所だけに置く。中身は次のとおり（このまま書く）。

```json
{
  "tag_id": "AW-11052229990",
  "conversions": {
    "contact_complete": "AW-11052229990/4RiCFlfymp4cEObKjpYp",
    "line_click": ""
  }
}
```

### R2 部品 `scripts/lib/google-ads-tag.js`（新規）

次を export する。依存パッケージは増やさない。

1. `loadGoogleAdsConfig(filePath)` と `validateGoogleAdsConfig(obj)`
   - `tag_id` は `/^AW-\d{6,}$/` に合う文字列。
   - `conversions` はオブジェクトで、キーは `contact_complete` と `line_click` の 2 つだけ（足りない・余分なキーはエラー）。
   - 各値は文字列で、空文字 `""` か、`` `${tag_id}/` `` で始まり残りが `/^[A-Za-z0-9_-]+$/` に合うもの。それ以外（別アカウントの ID、空白・引用符・`<` を含むもの、数値など）はエラー。
   - 不正ならエラーを投げる（build を止める。黙って既定値にしない）。返す値は凍結したオブジェクト。
2. `renderGoogleAdsTag(config, { pathname } = {})`: `<head>` に入れる HTML を返す。形は次のとおり（インデントは自由）。
   ```html
   <!-- Google tag (gtag.js) -->
   <script async src="https://www.googletagmanager.com/gtag/js?id=AW-11052229990"></script>
   <script>
   window.dataLayer = window.dataLayer || [];
   function gtag(){dataLayer.push(arguments);}
   (() => {
     if (location.hostname !== 'mori-zeirishi.net') return;
     gtag('set', 'allow_ad_personalization_signals', false);
     gtag('js', new Date());
     gtag('config', 'AW-11052229990');
   })();
   </script>
   ```
   - 本番のホスト名（`mori-zeirishi.net`。既存の `ANALYTICS_BEACON` と同じ判定）以外（デプロイプレビュー・ローカル）では、`gtag(...)` を 1 回も呼ばない。
   - `pathname` が送信完了ページ（`/contact-thanks.html`。`CONTACT_THANKS_PATHNAMES` などの定数で持つ）のときだけ、次の 2 点を加える。
     - `gtag('config', ...)` の第 3 引数に `{ page_location: location.origin + location.pathname }` を渡す（URL の `?` 以降を Google に渡さない）。
     - `config` の直後に、`contact_complete` が空でなければ `gtag('event', 'conversion', { send_to: '<contact_complete の値>' });` を 1 回だけ呼ぶ。空なら呼ばない（その行自体を出さない）。
   - `line_click` が空でないときだけ、全ページで次のクリック処理を出す。空のときは処理そのもの（`addEventListener`、`lin.ee` の文字列）を出力しない。
     ```js
     document.addEventListener('click', event => {
       const target = event.target;
       if (!target || typeof target.closest !== 'function' || !target.closest('a[href^="https://lin.ee/"]')) return;
       gtag('event', 'conversion', { send_to: '<line_click の値>' });
     }, true);
     ```
     この処理も本番ホスト名の判定の内側に置く。
   - `gtag` に渡す引数のオブジェクトのキーは `send_to` と `page_location` だけ。`user_data`・`allow_enhanced_conversions`・拡張コンバージョン・フォームの値・メールアドレス・電話番号・`location.search`・`location.href` は一切使わない。フォーム要素を読む処理（`querySelector`・`FormData`・`.value`・`document.forms` など）も書かない。
   - 設定値を埋め込むときは `JSON.stringify` で文字列にし、`<` を `<` に置き換える（設定は検証済みだが念のため）。
   - 出力に `{{` を含めない。
3. `injectGoogleAdsTag(html, config, { pathname } = {})`: 生成した HTML にタグを入れて返す。
   - `html` に既に `googletagmanager.com/gtag/js` があればエラー（テンプレートへの直書きや二重注入を止める）。
   - `<head ...>` と `</head>` が無ければエラー。
   - 入れる場所: `<head>` の中の最初の `<meta charset=...>` の行の直後。無ければ `<head ...>` の開始タグの直後。
4. `countGoogleAdsTag(html)`: `{ total, inHead }` を返す。`total` は HTML 全体での `googletagmanager.com/gtag/js` の出現数、`inHead` は `<head>`〜`</head>` の間での出現数。

### R3 `scripts/build.js`

1. 先頭付近で `data/google-ads.json` を `loadGoogleAdsConfig` で 1 回読む。
2. HTML を書き出す関数 `writeGeneratedHtml(outPath, html, { pathname = null } = {})` を作る。中身は次の順。
   - `injectGoogleAdsTag(html, 設定, { pathname })` → `inlineIcons(...)`
   - `countGoogleAdsTag` で `total === 1 && inHead === 1` を確かめ、違えばエラーを投げる（build を止める）
   - `fs.mkdirSync(path.dirname(outPath), { recursive: true })` → `fs.writeFileSync(outPath, ..., 'utf8')`
   - 書いたページ数を数える（`buildStats` に足す）
3. 今ある HTML の書き出し 4 か所（静的ページ、記事、`/blog/macro/` の入口、`writePaginatedListing`）を、すべて `writeGeneratedHtml` に置き換える。静的ページだけ `pathname: entry.pathname` を渡し、ほかは渡さない。それぞれの周りのログ出力・処理は変えない。
4. `main()` の最後のログに `[build] Google 広告タグ: <件数> ページ` を 1 行足す。
5. `module.exports` に `writeGeneratedHtml` を足してよい（テストで使うなら）。
6. 次は変えない: `ANALYTICS_BEACON`、`injectAnalyticsBeacon`、`mz_vid` Cookie、`/track` の計測、問い合わせ遷移の計測、`templates/pages/tools/` とシミュレーター公開（`publish-prep`。`/tools/*` は厳しい CSP のため対象外のまま）、サイトマップ・robots。

新しいテンプレートを `templates/pages/` に置けば、`buildStaticPages` → `writeGeneratedHtml` を通るので自動でタグが付く。build.js に新しい書き出しの処理を足すときも `writeGeneratedHtml` を使う（R4 の試験 7 が、直接 `fs.writeFileSync` で HTML を書く処理を見つけて落とす）。

### R4 試験 `scripts/lib/__tests__/test-google-ads-tag.js`（新規）

書き方は既存の試験（例 `test-contact-transition.js`・`test-pickup-links.js`）に合わせる（`passed`/`failed` を数え、失敗があれば `process.exit(1)`）。`package.json` の `masters:test` の並びの最後に、このファイルを 1 つ足す（ほかの並びは変えない）。

1. 設定: 実際の `data/google-ads.json` が読め、`tag_id`・`contact_complete` が上の値、`line_click` が `""`。不正な設定（tag_id の形違い、別 ID で始まるラベル、空白・引用符・`<` を含むラベル、余分なキー、キー不足、文字列でない値、`conversions` が無い）がそれぞれエラーになる。
2. 描画: 送信完了以外（`/`、`/contact.html`、`pathname` なし）では、タグの読み込みが 1 回、`'conversion'` を含まない、`page_location` を含まない、`line_click` が空なら `addEventListener` と `lin.ee` を含まない。送信完了（`/contact-thanks.html`）では `contact_complete` のラベルでの `'conversion'` が 1 回だけ。
3. 実行（`vm` で、描画したインラインの `<script>` を偽の `window`/`location`/`document` の上で動かし、`dataLayer` に積まれた呼び出しを配列にして調べる）:
   - 本番ホスト・`/contact-thanks.html`（`location.search` に `?name=a&email=b%40example.com` を入れておく）: conversion の呼び出しがちょうど 1 回で、引数のキーは `send_to` だけ、値は contact_complete のラベル。`config` の `page_location` に `?` が無く、`name`・`email` を含まない。
   - 本番ホスト・送信完了以外のページ: conversion が 0 回。
   - 本番でないホスト（`deploy-preview-1--example.netlify.app`、`localhost`）: `dataLayer` に何も積まれない（送信完了ページでも）。
   - `line_click` が空: クリックの受け手が 1 つも登録されず、`lin.ee` へのリンクをクリックした扱いにしても conversion は 0 回。
   - `line_click` にラベルを入れた設定（例 `AW-11052229990/TestLabel_123`）: `lin.ee` へのリンクのクリックで conversion がちょうど 1 回、キーは `send_to` だけで値はそのラベル。`lin.ee` 以外のリンクでは 0 回。本番でないホストでは受け手が登録されない。送信完了ページで LINE をクリックしたときは、送信完了の 1 回と LINE の 1 回が別々のラベルで積まれる。
   - すべての実行で、`gtag` に渡ったオブジェクトのキーが `send_to`・`page_location` 以外を含まない。
4. 個人情報を渡さないこと: どの描画結果（LINE ラベルあり・なし、送信完了・それ以外）にも、`user_data`・`enhanced`・`allow_enhanced_conversions`・`email`・`phone`・`FormData`・`querySelector`・`.value`・`document.forms`・`location.search`・`location.href` が無い。
5. 注入: `<meta charset>` の直後に 1 回入る。`<meta charset>` が無ければ `<head>` の直後に入る。既にタグがある HTML・`<head>` の無い HTML はエラー。`countGoogleAdsTag` が `<head>` の外のタグを `inHead` に数えない。
6. 実際の静的ページ: `test-pickup-links.js` と同じやり方で `buildStaticPages` を実行し、`templates/pages/` から生成される全ページ（`listStaticPages` 相当。tools は除く）について、タグが `<head>` の中にちょうど 1 回。contact_complete のラベルを含むのは `contact-thanks.html` だけ。`contact.html` の LINE リンク（`https://lin.ee/`）があっても、`line_click` が空なので conversion の処理は出ない。
7. 書き出しの一本化: `scripts/build.js` の本文で `fs.writeFileSync(` を呼ぶ場所は、`writeGeneratedHtml` の中と、`analytics-page-map.json`・`sitemap.xml`・`robots.txt` の書き出しだけ（それ以外が増えたら失敗し、「HTML は writeGeneratedHtml で書く」と表示する）。

## 変更してよいファイル

- `data/google-ads.json`（新規）
- `scripts/lib/google-ads-tag.js`（新規）
- `scripts/build.js`
- `scripts/lib/__tests__/test-google-ads-tag.js`（新規）
- `package.json`（`masters:test` に 1 ファイル足すだけ）

## 変更してはいけないもの

- 上に無いファイルすべて。特に `templates/`（プライバシーポリシーを含む）、`netlify.toml`、`netlify/`、`.github/`、既存の試験、税のシミュレーター関係、`content/`、`assets/`。
- `npm run masters:test` が書き換える `assets/js/tax-simulator.*.js` などの差分は、残っていても司令役が戻すので気にしなくてよい（自分では消さない・コミットしない）。
- 依存パッケージを足さない。`package-lock.json` を変えない。
