あなたは hp-vlog（税理士事務所のサイト、Node.js の静的ビルド）の実装担当です。作業場所はこの作業フォルダ（枝 JourneysPartner/seo-fetch-fix）です。

## やること

docs/codex-tasks/seo-fetch-fix/01-fetch.md を読み、R1〜R6 を実装し、R5 の試験を足してください。README.md は前提として読んでください（02-report.md は次の段なので、今回は実装しない）。

- README の「方針（全段階共通の厳守事項）」を守る。特に: 古い日を消さない／壊れたファイルを上書きしない／日別が失敗しても週次は続ける／鍵やトークンをログ・ファイルに出さない／`bing-webmaster` の文字を新しいファイルに書かない／日付は UTC だけで計算する。
- 変えるのは 01-fetch.md の「変えてよいファイル」だけ。`package.json`・`package-lock.json`・`netlify.toml`・`scripts/update-gsc-topics.js`・`data/` の下は変えない。
- 既存の試験の期待は、README の方針 10 (a)（`rowLimit === 1000` の確認）以外は変えない。
- 試験のデータは全部手で作った数にする。偽の鍵・トークンは `dummy-token` のような短い文字にする（英数字が長く続く鍵らしい文字は書かない）。
- 指示書に無い判断が要る場合は最小限で決め、最後の報告に「決めたこと」として書く。

## 試験

実装後に次を sbx で実行し、全部通るまで直してください。

- `sbx node scripts/lib/__tests__/test-search-console-ingest.js`
- `sbx node scripts/lib/__tests__/test-bing-webmaster.js`
- `sbx node scripts/lib/__tests__/test-gsc-link-report.js`
- `sbx node scripts/lib/__tests__/test-freshness-candidates.js`
- `sbx node scripts/lib/__tests__/test-index-status.js`

## してはいけないこと

- git の commit・push・枝の切り替え
- ネットワークへの接続、npm install、本物の Google・Bing の API を呼ぶこと
- `data/search-console/` と `data/bing-webmaster/` の実データのファイルを書き換えること（試験は OS の一時フォルダで行う）

## 最後の報告（日本語）

1. 変えたファイルと変更の要点
2. R1〜R6 のそれぞれをどう実装したか（1〜2 行ずつ）
3. 「決めたこと」
4. 試験の期待を変えた箇所とその理由
5. 試験の結果（ファイルごとの通過数・失敗の名前と内容）
6. `git status --short` の結果
