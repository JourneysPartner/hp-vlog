# 依頼: 照合の判定（plan2-s12）のレビューの直し F1〜F5 と試験 T18〜T27

あなたは実装担当です。このリポジトリ（税理士事務所のサイト hp-vlog。記事の事実照合の仕組みを含む）で、指示書どおりに直し、試験を書いて通してください。コミット・push・パッケージの追加はしないでください（司令役の Claude が行います）。

## まず読むもの

1. `docs/codex-tasks/fact-judgment/02-review-fixes.md`（この依頼の指示書。F1〜F5、試験 T18〜T27）
2. `docs/codex-tasks/fact-judgment/01-judgment.md`（元の指示書。R1〜R10 と「変えてはいけないもの」）
3. `scripts/lib/fact-check.js` の `boundarySource`・`boundaryMarks`・`quoteBoundaryMarks`・`boundaryMismatch`（364〜471 行）と、`judgeClaims` の 1040〜1130 行
4. `netlify/functions/review-page.js` の `renderAiContradictions`
5. `scripts/lib/__tests__/test-fact-judgment.js`・`test-review-page-fact-judgment.js`（今ある試験の作り）

## 変えてよいファイル

- `scripts/lib/fact-check.js`
- `netlify/functions/review-page.js`
- `scripts/lib/__tests__/test-fact-judgment.js`・`scripts/lib/__tests__/test-review-page-fact-judgment.js`（足すだけ。今ある試験は変えない・消さない・弱めない・飛ばさない）
- `docs/codex-tasks/fact-judgment/fixtures/cases.json`（足すだけ。今ある行は変えない）

これ以外のファイルは変えないでください。

## 必ず守ること（安全の条件）と、それを確かめる試験

- S1 境目の比べは「裏付けあり」を「食い違い」に変えるだけ。今回の直しで、どの主張も新しく「裏付けあり」にしない。F2 は「比べない」だけで、状態を作らない（T21）。
- S2 読めない書き方（2 段の書き方・数字の途中）は境目なしにする。読み違えた値で比べない（T18・T20）。
- S3 `correct` に入る金額は記事の文の元の文字だけ（T19）。
- S5 `rejected_answer` の有無で、主張の `status`・`record.remaining`・`record.status`・止めるかどうかが変わらない（T24）。
- S6 `rejected_answer.quote` に、今回新しく原文で確かめていない文字を入れない（T25）。
- S7 画面に足す文字は固定の文だけ。AI の文はエスケープしたまま（T27）。
- `LOGIC_VERSION`・判定の指示文・`canUseOutsideEvidence` は変えない。

## 試験の動かし方

このシェルでは `sbx` だけが使えます。1 本ずつ次の形で動かしてください（中は cmd.exe。`>`・`$`・バッククォートは使えません）。

```
sbx node scripts/lib/__tests__/test-fact-judgment.js
```

少なくとも次を動かし、結果を報告してください: test-fact-judgment.js、test-review-page-fact-judgment.js、`scripts/lib/__tests__/` の `test-fact-*.js` 全部、`test-review-page*.js` 全部。`test-fact-plan-01.js` は main でも落ちます（前からの失敗 2 件。直さない）。

## 最後の報告の形（日本語）

1. 何を変えたか（関数ごと。F1〜F5 のどれに当たるか）
2. 直した式（カンマの判定、読まない条件、部分の言い方の印の付け方と伝え方、「から…まで」の組の条件、F5 の理由の文字列の一覧と定数）
3. 試験の結果（本数・通過数。落ちたものは名前・エラー・該当箇所）
4. 指示書と違うやり方をした所と、その理由
5. 【要確認】迷った点
