あなたはこのリポジトリ（hp-vlog、税理士事務所サイトの生成元）の実装担当です。指示書は `docs/codex-tasks/revision-scope/README.md` です。
R1〜R11 は実装済みです（最新コミット）。今回は README の末尾「追補 2（2027-01-02 夕）」の R12〜R18 だけを実装してください。まず README を全部読んでください（特に追補 2 の冒頭の原則）。

## 進め方

- 作業ツリーは現在のブランチのままにしてください。ブランチを切り替えないでください。
- **コミットはしないでください。** 変更は作業ツリーに残してください。push と PR 作成もしないでください。
- 先に読むコード: `scripts/lib/revision-classifier.js`（全部）、`scripts/lib/partial-revise.js` の `planRevisionSteps`・`buildSectionPrompt`・`buildTargetedPrompt`・`buildTargetedPromptRetry`、
  `scripts/generate-draft.js` の require の行（26 行目付近）・`regenerateSection`・`regenerateTargeted`・`maybeUpdateTitleForTargeted`・`rebuildWithBodyAndWarning`・`main` の「差し戻しコメントを分類し、再生成範囲を決める」の部分（3300 行目付近）、
  `scripts/lib/__tests__/test-revision-scope.js`（全部。テストの流儀と `withFakeModel` の差し替えをそのまま使う）、`test-revision-classifier.js`、`test-partial-revise.js`、`test-revise-multi-point.js`。
- 正規表現の部品は README の追補 2 のとおりに作ってください（名前・中身・順番）。表の期待どおりにならない例があれば、README の「実装で迷ったら」に従ってください
  （全文書き直しにならない方へだけ直してよい。全文書き直しにする方へ広げない。直したら部品ごとに報告する）。
- R18 のテスト 16〜22 を `test-revision-scope.js` の 15 の後ろ（結果の表示の前）に足してください。既存の 1〜15 は、README の「既存テストの期待値を変えるもの」の 3 点だけを変え、ほかは消さない・弱めないでください。
  テストの中で本物の AI・ネットワーク・API キーを使わないでください（既存の `withFakeModel` を使う）。
- 変えてよいファイルは `scripts/lib/revision-classifier.js`・`scripts/lib/partial-revise.js`・`scripts/generate-draft.js`・`scripts/lib/__tests__/test-revision-scope.js` の 4 つだけです。
  ほかの既存テストが落ちたら、テストを直さずに実装を直してください。仕様の変更でどうしても落ちる場合は、テストを変えずに最終報告に【要判断】として書いてください。
- 既存ファイルの改行コードを保ってください: `revision-classifier.js`・`partial-revise.js`・`generate-draft.js` は CRLF、`test-revision-scope.js` は LF です。
- テストは `sbx` を通して動かしてください（例: `sbx node scripts/lib/__tests__/test-revision-scope.js`）。
- ネットワークは使えません。`npm ci` は済んでいます。依存関係を追加・更新しないでください。

## 最後に流すテスト（結果を PASS/FAIL の件数で報告）

- `sbx node scripts/lib/__tests__/test-revision-scope.js`
- `sbx node scripts/lib/__tests__/test-revision-classifier.js`
- `sbx node scripts/lib/__tests__/test-partial-revise.js`
- `sbx node scripts/lib/__tests__/test-revise-multi-point.js`
- `sbx node scripts/lib/__tests__/test-openai-models.js`
- `sbx node scripts/lib/__tests__/test-fact-plan-02.js`
- `sbx node scripts/lib/__tests__/test-generation-review-fixes.js`
- `sbx node scripts/lib/__tests__/test-generation-review-fixes-2.js`
- `sbx node scripts/lib/__tests__/test-plain-wording-rules.js`
- `sbx node scripts/lib/__tests__/test-readability-rules.js`
- `sbx node scripts/lib/__tests__/test-freshness-refresh.js`
- `sbx node scripts/lib/__tests__/test-aux-model-routing.js`

`test-fact-plan-01.js` は作業ツリーで別の理由により変更中なので、触らず、流さなくてよいです。

## 厳守

- `content/`・`data/`・`blog/`・ルートの `*.html`・`assets/`・`.github/`・`package.json`・`package-lock.json`・`docs/` を変えない。
- `scripts/lib/__tests__/test-fact-plan-01.js` と `assets/js/` の作業ツリーの変更はそのまま残す（触らない）。
- 事実照合（fact-check）・`CONTENT_MODEL`・承認の流れ・`freshness-refresh.js`・`regenerateMultiPoint` の挙動を変えない。
- `.env*` と、名前に `keys`・`credentials`・`secret` を含むファイルを読まない。キーの形をした文字列を（偽物でも）書かない。
- 最終報告は日本語で: 変えたファイルと R 番号ごとの要約、部品を直した点（あれば）、テストの結果、変えた既存テストの期待値、【要判断】（あれば）。
