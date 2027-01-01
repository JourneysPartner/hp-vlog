あなたはこのリポジトリ（hp-vlog、税理士事務所サイト mori-zeirishi.net の生成元）の実装担当です。指示書は `docs/codex-tasks/revision-scope/README.md` です。まずそれを全部読み、R1 から R7 の順に実装してください。

## 進め方

- 作業ツリーは現在のブランチのままにしてください。ブランチを切り替えないでください。
- **コミットはしないでください。** 変更は作業ツリーに残してください（コミットは別の担当が行います）。
- 先に関係するコードを読んでください: `scripts/lib/revision-classifier.js`、`scripts/lib/partial-revise.js`、`scripts/generate-draft.js` の `regenerateWithContentModel`・`regenerateTargeted`・`maybeUpdateTitleForTargeted`・`getMultiPointRevisionPlan`・`main` の「差し戻しコメントを分類し、再生成範囲を決める」の部分、既存テスト `scripts/lib/__tests__/test-revision-classifier.js`・`test-partial-revise.js`・`test-revise-multi-point.js`・`test-fact-plan-01.js`・`test-fact-plan-02.js`。
- 指示書の「守る条件」1〜11 を、新しいテスト `scripts/lib/__tests__/test-revision-scope.js` で 1 つずつ確かめてください。テストの中で本物の AI・ネットワーク・API キーを使わないでください（`content-model` の関数を差し替える）。
- 最後に指示書の「最終報告の形」2 のテストをすべて流し、結果を報告してください。テストは `sbx` を通して動かしてください（例: `sbx node scripts/lib/__tests__/test-revision-scope.js`）。
- 迷ったら指示書の「変えてはいけないもの」を優先し、判断が必要な点は実装せずに最終報告に【要判断】として書いてください。
- ネットワークは使えません。`npm ci` は済んでいます。依存関係を追加・更新しないでください。
- 既存ファイルの改行コード（LF／CRLF）は元のまま保ってください。
- push と PR 作成はしないでください。

## 厳守

- `content/`・`data/`・`blog/`・ルートの `*.html`・`.github/` を変えない。
- `package.json` は `masters:test` の一覧の末尾に `scripts/lib/__tests__/test-revision-scope.js` を足すことだけ。
- `.env*` と、名前に `keys`・`credentials`・`secret` を含むファイルを読まない。キーの形をした文字列を書かない。
- 最終報告は日本語で、指示書の「最終報告の形」に沿って書いてください。
