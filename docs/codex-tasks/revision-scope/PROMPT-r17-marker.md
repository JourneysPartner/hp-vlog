あなたはこのリポジトリ（hp-vlog）の実装担当です。指示書は `docs/codex-tasks/revision-scope/README.md` の「追補 2」です。
R12〜R18 は作業ツリーに実装済みです（コミットされていません）。今回は R17 の文言の小さな直しだけをしてください。ほかは変えないでください。

## 背景

`scripts/lib/__tests__/test-revise-multi-point.js` の `inputBody` は、targeted のプロンプトの本文の終わりを `'\n\n穏当な'` で見つけています。
R17 で末尾の行を `書き換える箇所は穏当な「です・ます」調にする。誇大表現禁止。` にしたため、行の頭が `穏当な` でなくなり、F6 と G4 が落ちています。
このテストは変えません。行の頭を `穏当な` に戻します（README の R17・R18 の 21 は更新済み）。

## やること（この 2 ファイルだけ）

1. `scripts/lib/partial-revise.js`（CRLF を保つ）
   - `buildSectionPrompt` の差し替えの方（`isAdd` でない方）の最後の行:
     `見出しの階層は h2/h3 のみ。書き換える箇所は穏当な「です・ます」調にする。誇大表現禁止。`
     → `見出しの階層は h2/h3 のみ。穏当な「です・ます」調（書き換える箇所だけ）。誇大表現禁止。`
   - `buildTargetedPrompt` と `buildTargetedPromptRetry` の最後の行:
     `書き換える箇所は穏当な「です・ます」調にする。誇大表現禁止。`
     → `穏当な「です・ます」調（書き換える箇所だけ）。誇大表現禁止。`
     （本文 `${body}` の後ろの空行 1 つを挟んだ形はそのまま。つまり本文の後ろは `\n\n穏当な「です・ます」調（書き換える箇所だけ）。誇大表現禁止。`）
   - 新セクション追加（`isAdd`）の `表が有効なら GFM テーブルで。穏当な「です・ます」調。誇大表現禁止。` は変えない。ほかの文言も変えない。
2. `scripts/lib/__tests__/test-revision-scope.js`（LF を保つ）のテスト 21 だけ:
   - 期待する文字列 `'書き換える箇所は穏当な「です・ます」調にする。'` を `'穏当な「です・ます」調（書き換える箇所だけ）。'` に変える（テスト名・メッセージの言い回しは合わせて直してよい）。
   - targeted の 2 つ（`buildTargetedPrompt`・`buildTargetedPromptRetry`）について、`user` に `${body}\n\n穏当な「です・ます」調（書き換える箇所だけ）。` が含まれることも確かめる assert を足す。
   - ほかのテストは変えない・消さない・弱めない。

## 進め方・厳守

- ブランチを切り替えない。コミット・push・インストールをしない。依存関係を変えない。ネットワークは使えない。
- 変えてよいのは上の 2 ファイルだけ。`revision-classifier.js`・`generate-draft.js`・`docs/`・`assets/`・`package.json`・ほかのテストは触らない。
  作業ツリーにある `scripts/lib/__tests__/test-fact-plan-01.js` と `assets/js/` の変更はそのまま残す。
- `.env*` と、名前に `keys`・`credentials`・`secret` を含むファイルを読まない。キーの形をした文字列を（偽物でも）書かない。
- テストは `sbx` を通して動かす。最後に次を流し、PASS/FAIL の件数を報告する:
  - `sbx node scripts/lib/__tests__/test-revise-multi-point.js`（F6・G4 を含めて全件成功すること）
  - `sbx node scripts/lib/__tests__/test-revision-scope.js`
  - `sbx node scripts/lib/__tests__/test-partial-revise.js`
- 最終報告は日本語で: 変えた行、テストの結果（件数、失敗があれば名前とエラー）。
