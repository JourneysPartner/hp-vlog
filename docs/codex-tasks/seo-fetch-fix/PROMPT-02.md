あなたは hp-vlog（税理士事務所のサイト、Node.js の静的ビルド）の実装担当です。作業場所はこの作業フォルダ（枝 JourneysPartner/seo-fetch-fix。01 の実装はコミット済み）です。

## やること

docs/codex-tasks/seo-fetch-fix/02-report.md を読み、R1〜R6 を実装し、R7 の試験を足してください。README.md と 01-fetch.md（日別ファイルの形と `scripts/lib/daily-store.js`）は前提として読んでください。

- README の「方針（全段階共通の厳守事項）」を守る。特に: 既存の節の中身と順番を変えない（新しい `##` 見出しは `## 直近の変化と点検` の 1 つだけ）／冒頭 1〜6 行目を変えない／新しい節が壊れてもレポート全体は止めない／`bing-webmaster` の文字を新しいファイルに書かない。
- 変えるのは 02-report.md の「変えてよいファイル」と、下の「01 の手直し」の `scripts/fetch-search-console.js` の 1 か所だけ。`package.json`・`netlify.toml`・`scripts/update-gsc-topics.js`・`data/` の下・ワークフローは変えない。
- 既存の試験の期待は、README の方針 10 (b)（見出しの一覧の先頭に 1 つ足す）以外は変えない。
- 試験のデータは全部手で作った数にする（`data/` の実データを試験に使わない）。
- しきい値（20 回・8.0 位・50 回・2.0%・3 回・1.5 位・28 日・56 日）は 02-report.md のとおりにし、定数にして export する。
- 指示書に無い判断が要る場合は最小限で決め、最後の報告に「決めたこと」として書く。

## 01 の手直し（先にやる。1 か所だけ）

`scripts/fetch-search-console.js` の `updateDaily()` の最後の書き込みで、今は `site.json` を先に書いてから月のファイルを書いている。順を入れ替え、月のファイル（`monthOutputs`）を全部書いてから、最後に `site.json` を書くようにする（01-fetch.md の「安全の守り」の最後の項目）。それ以外の 01 の動きは変えない。既存の試験はそのまま通ること。

## 試験

実装後に次を sbx で実行し、全部通るまで直してください。

- `sbx node scripts/lib/__tests__/test-search-console-ingest.js`
- `sbx node scripts/lib/__tests__/test-bing-webmaster.js`
- `sbx node scripts/lib/__tests__/test-gsc-link-report.js`
- `sbx node scripts/lib/__tests__/test-freshness-candidates.js`
- `sbx node scripts/lib/__tests__/test-index-status.js`
- `sbx node scripts/lib/__tests__/test-gsc-topics.js`

## してはいけないこと

- git の commit・push・枝の切り替え
- ネットワークへの接続、npm install
- `data/search-console/` と `data/bing-webmaster/` の実データのファイル（report.md を含む）を書き換えること（試験は OS の一時フォルダで行う）

## 最後の報告（日本語）

1. 変えたファイルと変更の要点
2. R1〜R6 のそれぞれをどう実装したか（1〜2 行ずつ）
3. 「決めたこと」
4. 試験の期待を変えた箇所とその理由
5. 試験の結果（ファイルごとの通過数・失敗の名前と内容）
6. `git status --short` の結果
