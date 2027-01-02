あなたはこのリポジトリ（hp-vlog、税理士事務所サイトの生成元）の実装担当です。指示書は `docs/codex-tasks/revision-scope/README.md` です。
R1〜R7 は実装済みです（最新コミット）。今回は README の末尾「追補（2027-01-02）」の R8・R9・R10 だけを実装してください。まず README を全部読んでください。

## 進め方

- 作業ツリーは現在のブランチのままにしてください。ブランチを切り替えないでください。
- **コミットはしないでください。** 変更は作業ツリーに残してください。push と PR 作成もしないでください。
- 先に読むコード: `scripts/lib/revision-classifier.js`（全部）、`scripts/generate-draft.js` の require の行（26 行目付近）と `maybeUpdateTitleForTargeted`（2613 行目付近）、
  `scripts/lib/__tests__/test-revision-scope.js`（全部。テストの流儀と差し替えのやり方をそのまま使う）、
  `scripts/lib/__tests__/test-revision-classifier.js`、`test-partial-revise.js`、`test-revise-multi-point.js`。
- R8 の正規表現は README に書いたとおりに実装してください（部品の名前・中身・順番とも）。README の例で期待どおりに動くことは確認済みです。
- R10 のテスト 12〜15 を `test-revision-scope.js` の 11 の後ろ（結果の表示の前）に足してください。既存の 1〜11 は消さない・弱めないでください。
  テストの中で本物の AI・ネットワーク・API キーを使わないでください（既存の `withFakeModel` を使う）。
- 変えてよいファイルは `scripts/lib/revision-classifier.js`・`scripts/generate-draft.js`・`scripts/lib/__tests__/test-revision-scope.js` の 3 つだけです。
  既存テストが仕様の変更で落ちる場合は、直さずに最終報告に【要判断】として書いてください。
- 既存ファイルの改行コードを保ってください: `revision-classifier.js` と `generate-draft.js` は CRLF、`test-revision-scope.js` は LF です。
- テストは `sbx` を通して動かしてください（例: `sbx node scripts/lib/__tests__/test-revision-scope.js`）。
- ネットワークは使えません。`npm ci` は済んでいます。依存関係を追加・更新しないでください。

## 最後に流すテスト（結果を PASS/FAIL の件数で報告）

- `sbx node scripts/lib/__tests__/test-revision-scope.js`
- `sbx node scripts/lib/__tests__/test-revision-classifier.js`
- `sbx node scripts/lib/__tests__/test-partial-revise.js`
- `sbx node scripts/lib/__tests__/test-revise-multi-point.js`
- `sbx node scripts/lib/__tests__/test-fact-plan-02.js`
- `sbx node scripts/lib/__tests__/test-generation-review-fixes.js`
- `sbx node scripts/lib/__tests__/test-generation-review-fixes-2.js`
- `sbx node scripts/lib/__tests__/test-aux-model-routing.js`
- `sbx node scripts/lib/__tests__/test-freshness-refresh.js`

`test-fact-plan-01.js` は作業ツリーで別の理由により変更中なので、触らず、流さなくてよいです。

## 厳守

- `content/`・`data/`・`blog/`・ルートの `*.html`・`.github/`・`package.json`・`package-lock.json` を変えない。
- `scripts/lib/__tests__/test-fact-plan-01.js` を変えない（作業ツリーの変更はそのまま残す）。
- `.env*` と、名前に `keys`・`credentials`・`secret` を含むファイルを読まない。キーの形をした文字列を（偽物でも）書かない。
- 最終報告は日本語で: 変えたファイルと R 番号ごとの要約、テストの結果、【要判断】（あれば）。
