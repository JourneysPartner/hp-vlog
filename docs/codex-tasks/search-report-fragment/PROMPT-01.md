あなたは hp-vlog（税理士事務所のサイト、Node.js の静的ビルド）の実装担当です。作業場所はこの作業フォルダ（main から切った枝。まだ何も変えていません）です。

## やること

docs/codex-tasks/search-report-fragment/01-impl.md を読み、R1〜R7 を実装し、R8 の試験を足してください。先に同じフォルダの README.md（背景・決めたこと・方針）を読んでください。

- README の「方針（厳守）」を守る。特に: 冒頭 12 行の形を変えない／新しい `##` 見出しを足さない／`bing-webmaster` の文字を新しいファイルに書かない／新しい試験ファイルを作らない。
- 変えるのは 01-impl.md の「変えてよいファイル」だけ。`package.json`・`netlify.toml`・ワークフロー・`data/` の下・ドキュメントは変えない。
- 既存の試験の期待（assert の条件と文）は変えない。既存の試験が通らなくなったら、実装のほうを直す。どうしても両立しないときは、変えずにその試験の名前と理由を最後の報告に書く。
- 試験のデータは全部手で作った数にする（`data/` の実データを読まない）。
- 指示書に無い判断が要る場合は最小限で決め、最後の報告に「決めたこと」として書く。

## 試験

実装後に次を sbx で実行し、全部通るまで直してください。

- `sbx node scripts/lib/__tests__/test-search-console-ingest.js`
- `sbx node scripts/lib/__tests__/test-gsc-link-report.js`
- `sbx node scripts/lib/__tests__/test-bing-webmaster.js`
- `sbx node scripts/lib/__tests__/test-freshness-candidates.js`
- `sbx node scripts/lib/__tests__/test-index-status.js`
- `sbx node scripts/lib/__tests__/test-gsc-topics.js`

## してはいけないこと

- git の commit・push・枝の切り替え・stash
- ネットワークへの接続、npm install、`npm run masters:test`
- `data/search-console/` と `data/bing-webmaster/` の実データのファイル（report.md を含む）を書き換えること（試験は OS の一時フォルダで行う）
- 鍵らしい形の文字列（英数字 32 文字以上など）を書くこと

## 最後の報告（日本語）

1. 変えたファイルと変更の要点
2. R1〜R7 のそれぞれをどう実装したか（1〜2 行ずつ）
3. 「決めたこと」
4. 足した試験（R8 の番号ごとに、どの試験ファイルのどこか）
5. 試験の結果（ファイルごとの通過数・失敗の名前と内容）
6. `git status --short` の結果
