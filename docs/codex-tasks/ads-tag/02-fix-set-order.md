# 02 パーソナライズ無効の set を js / config より前に置き、試験で確かめる（PR #838 修正 1 回目）

作業ブランチ: `JourneysPartner/ads-tag-privacy`（チェックアウト済み。切り替えない）

## 背景

Google 広告ヘルプ（https://support.google.com/google-ads/answer/9606827）の手順では、次の順に書く。

```js
gtag('set', 'allow_ad_personalization_signals', false);
gtag('js', new Date());
gtag('config', 'TAG_ID');
```

今の `scripts/lib/google-ads-tag.js` の `renderGoogleAdsTag` は、`gtag('js', ...)` の後に `set` を呼んでいる。また、試験はこの `set` の呼び出しを一度も確かめていない。

## 要件

### F1 `scripts/lib/google-ads-tag.js`

`renderGoogleAdsTag` の出力で、`gtag('set', 'allow_ad_personalization_signals', false);` を `gtag('js', new Date());` の直前に移す。本番ホスト名の判定（`if (location.hostname !== ...) return;`）の内側で、判定の直後に置く。ほかの行・順序・動きは変えない。

### F2 `scripts/lib/__tests__/test-google-ads-tag.js`

試験 3（実行）に、次の試験を 1 つ足す。

- 本番ホストで、次の 4 パターンそれぞれについて確かめる。
  - 送信完了以外（`/`）× `line_click` 空
  - 送信完了（`/contact-thanks.html`）× `line_click` 空
  - 送信完了以外 × `line_click` あり
  - 送信完了 × `line_click` あり
- 確かめる内容: `dataLayer` の最初の呼び出しが `['set', 'allow_ad_personalization_signals', false]` とちょうど一致する（`deepEqual`）。その `set` が、`js`・`config`・`event` のどの呼び出しよりも前にある。`set` の呼び出しは 1 回だけ。
- `line_click` ありのパターンでは、`lin.ee` のクリックを起こした後も、最初の呼び出しが `set` のまま。

この試験は、`set` の行を消したり `js` や `config` の後ろに動かしたりすると落ちること。既存の試験は消さない・弱めない。

### F3 指示書の例をそろえる

`docs/codex-tasks/ads-tag/01-google-ads-tag.md` の R2-2 のコード例で、`gtag('set', ...)` の行を `gtag('js', new Date());` の前に移す（この 1 行の移動だけ）。

## 変更してよいファイル

- `scripts/lib/google-ads-tag.js`
- `scripts/lib/__tests__/test-google-ads-tag.js`
- `docs/codex-tasks/ads-tag/01-google-ads-tag.md`

上に無いファイルはすべて変えない（`templates/`、`scripts/build.js`、`package.json`、`data/`、`netlify.toml` など）。依存パッケージは足さない。
