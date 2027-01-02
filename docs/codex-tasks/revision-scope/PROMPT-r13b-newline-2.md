あなたはこのリポジトリ（hp-vlog）の実装担当です。指示書は `docs/codex-tasks/revision-scope/README.md` の「追補 2」です。
R12〜R18 と R13b の最初の版は作業ツリーに実装済みです（コミットされていません）。今回は README の **R13b の (b) が書き換わった**ので、それに合わせて直し、R18 のテスト 23 に足された例を加えてください。

## 先に読むもの

- README の R13・**R13b（全部。(b) が新しくなった）**・R14 の `LEAD`・R18 の 23。
- `scripts/lib/revision-classifier.js` の `LEAD` の定義と `requestClauses`（`CLAUSE_END_HIRAGANA`・`CONTINUE_AFTER_NEWLINE_RE` の周り）。
- `scripts/lib/__tests__/test-revision-scope.js` のテスト 23。

## やること

1. `scripts/lib/revision-classifier.js`（CRLF を保つ）の `requestClauses` の改行の判定を、README の R13b のとおりにする:
   - `buf` が空: 今までどおり。
   - (a) 行末の空白を除いた `buf` の最後の文字がひらがなでない、または `CLAUSE_TRAIL_PARTICLE` で終わる → 区切らない（今のまま）。
   - (b) それ以外で、`buf` が `(?:ください|下さい|くださいませ|お願いします|お願いいたします|ます|です|ました|でした|ません)$` で終わる → 区切る。ただし改行の後ろ（先頭の空白・改行を除く）が `と|って|なんて` で始まるときは区切らない。
   - (b) それ以外（て形など） → 改行の後ろが空、またはひらがな（`\u3041-\u3096`）以外の文字で始まる、または `LEAD` の語で始まるときだけ区切る。ひらがなで始まり `LEAD` の語でもなければ区切らない。
   - `LEAD` の語の一覧は、今の `LEAD` の中の一覧と同じものを使う（例: 一覧を `LEAD_WORDS` という文字列の定数に出して、`LEAD` をそれから組み立て、改行の判定でも使う）。
     **`LEAD` の正規表現の中身（`source`）は今と 1 文字も変えない**。一覧に語を足さない・消さない。
   - `CONTINUE_AFTER_NEWLINE_RE` は使わなくなるので消す。
   - `scanSmallClauses`・ほかの規則・部品（`WHOLE_ARTICLE_PATTERNS`・`READER_CHANGE_PATTERNS` など）、`RULES[1]` 以降、`BODY_EDIT_PATTERNS`・`detectDenyIntent`・`splitRevisionPoints`・`extractSectionHint`・`isExplicitFullRewrite` は変えない。
2. `scripts/lib/__tests__/test-revision-scope.js`（LF を保つ）のテスト 23 に、README の R18 の 23 で足された例（「2 版目で追加」の行、full のままに足された 2 つ、`requestClauses` に足された 2 つ）を加える。
   今のテスト 23 の例は消さない。テスト 1〜22 は変えない・消さない・弱めない。

## 実装で迷ったら

- README の「実装で迷ったら」に従う。全文書き直しに**する**方へ広げない。`LEAD` の一覧や言い切りの一覧を、README にない語で広げない。
- 期待どおりにならない例や、既存テストが落ちる場合は、テストを変えずに最終報告に【要判断】として書く。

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
- 最終報告は日本語で: 変えた関数と要約、`LEAD` の `source` が変わっていないことの確かめ方、テストの結果（件数、失敗があれば名前とエラー）、【要判断】（あれば）。
