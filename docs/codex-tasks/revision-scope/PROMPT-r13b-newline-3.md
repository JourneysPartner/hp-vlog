あなたはこのリポジトリ（hp-vlog）の実装担当です。指示書は `docs/codex-tasks/revision-scope/README.md` の「追補 2」です。
R12〜R18 と R13b の 2 版目は作業ツリーに実装済みです（コミットされていません）。今回は README の **R13b が 1 つの規則に書き換わった**（追補 2c）ので、それに合わせて直し、R18 のテスト 23 を新しい表に合わせてください。

## 先に読むもの

- README の R13・**R13b（全部。新しい規則）**・R14 の `LEAD`・R18 の 23・「既存テストの期待値を変えるもの」の最後の項目（テスト 23）。
- `scripts/lib/revision-classifier.js` の `LEAD_WORDS` と `requestClauses`（改行の判定と、その上の定数 `CLAUSE_TRAIL_PARTICLE`〜`STARTS_HIRAGANA_RE`）。
- `scripts/lib/__tests__/test-revision-scope.js` のテスト 23。

## やること

1. `scripts/lib/revision-classifier.js`（CRLF を保つ）の `requestClauses` の改行の判定を、README の R13b のとおりにする:
   - `before`（行末の空白を除いた `buf`）が空: 今までどおり（`flush()` だけ）。
   - (a) `before` が `。．！!？?` で終わる → 区切る。
   - (b) 改行の後ろの次の行が空白だけ（すぐ後ろが空白だけで次の改行 `\r`・`\n` が来る、または文字列の終わりまで空白だけ）→ 区切る。
     空白には全角空白も含む。`\r\n` は 1 つの改行として扱う（今のまま）。
   - (c) `before` が `CLAUSE_DIRECTIVE_END_RE`（今の一覧のまま）で終わり、かつ改行の後ろ（先頭の空白を除く）がひらがな（`\u3041-\u3096`）以外の文字で始まる、
     または `LEAD_WORDS` の語で始まる → 区切る。
   - それ以外 → 区切らず、改行を `buf` に足す（今のまま）。
   - 使わなくなる `CLAUSE_TRAIL_PARTICLE`・`CLAUSE_END_HIRAGANA`・`NEWLINE_CONTINUE_RE` は消す。`requestClauses` の上のコメントの「改行（助詞等で終わる行は除く）」も新しい規則に合わせて短く直す。
   - **`LEAD`・`LEAD_WORDS` の中身は 1 文字も変えない**。`CLAUSE_DIRECTIVE_END_RE` の一覧も変えない。語を足さない・消さない。
   - 句点・`ください` などの直後・読点の直後のつなぎの語で区切る処理（改行以外）、`cleanRequestClause`、`scanSmallClauses`・ほかの規則・部品（`WHOLE_ARTICLE_PATTERNS`・`READER_CHANGE_PATTERNS` など）、
     `RULES[1]` 以降、`BODY_EDIT_PATTERNS`・`detectDenyIntent`・`splitRevisionPoints`・`extractSectionHint`・`isExplicitFullRewrite` は変えない。
2. `scripts/lib/__tests__/test-revision-scope.js`（LF を保つ）のテスト 23 を、README の R18 の 23 のとおりにする:
   - 「3 版目で追加」の例と、「full のまま」の新しい例、`requestClauses` の新しい例を加える。
   - 「3 版目で期待を full から変えた」4 つの例は「full でない」へ移し、`requestClauses` の 3 つの例は数を 1 にする（README の「既存テストの期待値を変えるもの」に理由がある）。
   - ほかの今のテスト 23 の例は消さない。テスト 1〜22 は変えない・消さない・弱めない。

## 実装で迷ったら

- README の「実装で迷ったら」に従う。全文書き直しに**する**方へ広げない。`LEAD` の一覧や言い切りの一覧を、README にない語で広げない。
- 表の期待どおりにならない例や、テスト 23 以外の既存テストが落ちる場合は、テストを変えずに最終報告に【要判断】として書く。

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
