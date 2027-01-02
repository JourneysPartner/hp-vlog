あなたはこのリポジトリ（hp-vlog）の実装担当です。指示書は `docs/codex-tasks/revision-scope/README.md` の「追補 2」です。
R12〜R18 は作業ツリーに実装済みです（コミットされていません）。今回は README の「R13b 改行で区切る条件（追補 2b）」と、R18 のテスト 23 だけを実装してください。

## 先に読むもの

- README の「追補 2」の冒頭の原則、R13、**R13b（全部）**、R15a、R18 の 18・23。
- `scripts/lib/revision-classifier.js` の `requestClauses`（改行の扱い、`CLAUSE_TRAIL_PARTICLE` の周り）と `scanSmallClauses`。
- `scripts/lib/__tests__/test-revision-scope.js` のテスト 16〜22（流儀をそのまま使う）。

## やること

1. `scripts/lib/revision-classifier.js`（CRLF を保つ）
   - `requestClauses` の改行の規則を R13b の (a)・(b) にする（両方を満たすときだけ区切る。区切らない改行は今までどおり `buf` に残す）。
     - (a) 行末の空白を除いた `buf` の最後の文字がひらがな（`\u3041-\u3096`）で、今の助詞の一覧（`CLAUSE_TRAIL_PARTICLE`）で終わらない。`buf` が空のときは今までどおり。
     - (b) 改行の後ろ（先頭の空白・改行を除く）が README の R13b の一覧の語で始まらない。一覧は README のとおりにする（`よ`・`ね`・`か`・`も`・`や`・`と` 1 文字は入れない）。
   - `scanSmallClauses` の改行: 改行の直前（今の句。行末の空白を除く）が `は・も・を・には・については・では` で終わるときは区切らない（読点と同じ扱い）。
   - ほかの規則・部品（`WHOLE_ARTICLE_PATTERNS`・`READER_CHANGE_PATTERNS`・`LEAD` など）、`RULES[1]` 以降、`BODY_EDIT_PATTERNS`・`detectDenyIntent`・`splitRevisionPoints`・`extractSectionHint`・`isExplicitFullRewrite` は変えない。
2. `scripts/lib/__tests__/test-revision-scope.js`（LF を保つ）に、R18 のテスト 23 を 22 の後ろ（結果の表示の前）に足す。README の例をそのまま使う。
   既存のテスト 1〜22 は変えない・消さない・弱めない。

## 実装で迷ったら

- README の「実装で迷ったら」に従う。全文書き直しに**する**方へ部品を広げない。R13b の (a)・(b) の一覧を、README にない語で広げない。
- テスト 23 の期待どおりにならない例や、既存テストが落ちる場合は、テストを変えずに最終報告に【要判断】として書く。

## 進め方・厳守

- ブランチを切り替えない。コミット・push・インストールをしない。依存関係を変えない。ネットワークは使えない。
- 変えてよいのは `scripts/lib/revision-classifier.js` と `scripts/lib/__tests__/test-revision-scope.js` の 2 つだけ。
  `partial-revise.js`・`generate-draft.js`・`docs/`・`assets/`・`package.json`・ほかのテストは触らない。
  作業ツリーにある `scripts/lib/__tests__/test-fact-plan-01.js` と `assets/js/` の変更はそのまま残す。
- テストの中で本物の AI・ネットワーク・API キーを使わない。
- `.env*` と、名前に `keys`・`credentials`・`secret` を含むファイルを読まない。キーの形をした文字列を（偽物でも）書かない。
- テストは `sbx` を通して動かす。最後に次を流し、PASS/FAIL の件数を報告する:
  - `sbx node scripts/lib/__tests__/test-revision-scope.js`
  - `sbx node scripts/lib/__tests__/test-revision-classifier.js`
  - `sbx node scripts/lib/__tests__/test-partial-revise.js`
  - `sbx node scripts/lib/__tests__/test-revise-multi-point.js`
- 最終報告は日本語で: 変えた関数と要約、テストの結果（件数、失敗があれば名前とエラー）、【要判断】（あれば）。
