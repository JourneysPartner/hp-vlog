# 依頼: 照合の判定で、境目の書き方をコードで比べ、判定の指示文を厳しくし、AI が食い違いと答えて採らなかったものを承認画面で目立たせる

あなたは実装担当です。このリポジトリ（税理士事務所のサイト hp-vlog。記事の事実照合の仕組みを含む）で、指示書どおりに実装し、試験を書いて通してください。コミット・push・パッケージの追加はしないでください（司令役の Claude が行います）。

## まず読むもの

1. `docs/codex-tasks/fact-judgment/01-judgment.md`（この依頼の指示書。要件 R1〜R10、試験 T1〜T17、既存の試験の扱い、変えてはいけないもの）
2. `docs/codex-tasks/fact-judgment/README.md`（背景と安全の条件 S1〜S8、コードの入口）
3. `docs/codex-tasks/fact-judgment/fixtures/cases.json`（試験データ。実際の記録の行と資料の原文）
4. `scripts/lib/fact-check.js` の `judgeClaims`（825〜1047 行）・`sufficientQuote`・`quoteExists`・`checkFacts` の 1531〜1535 行・1611〜1628 行・1680〜1692 行・2108〜2126 行
5. `netlify/functions/review-page.js` の 84〜278 行
6. `scripts/lib/__tests__/test-fact-ai-supported-numbers.js`（偽の AI の作りと、承認画面の確かめ方の手本）

## 変えてよいファイル

- `scripts/lib/fact-check.js`
- `netlify/functions/review-page.js`
- 新しい試験 `scripts/lib/__tests__/test-fact-judgment.js`・`scripts/lib/__tests__/test-review-page-fact-judgment.js`
- 既存の試験は、指示書の「既存の試験の扱い」に書いた直しだけ。直したものは全部、報告に名前と理由を書く。試験を消さない・弱めない・飛ばさない。

これ以外のファイルは変えないでください。

## 必ず守ること（安全の条件）と、それを確かめる試験

- S1 境目の比べ（D1）は「裏付けあり」を「食い違い」に変えるだけ。どの主張も「裏付けあり」にしない。他の状態の行には何もしない（T3・T7）。
- S2 D1 は、文の境目と同じ金額・同じ向きの境目が引用にあり、含む・含まないが 1 通りに決まるときだけ動く（T4・T5・T6）。
- S3 D1 の `correct` に入る金額は、記事の文にある金額の文字だけ（T2）。
- S4 判定の指示文は R6 の文を足すだけ（T9）。
- S5 D3-b は表示と記録の欄を足すだけ。主張の `status`・`record.remaining`・`record.status` の決め方は変えない（T12）。
- S6 `rejected_answer.quote` は資料の原文にその文字のまま在るものだけ（T11）。
- S7 画面に出す AI の文・題名は全部エスケープ。リンクは `https://` だけ（T15）。
- S8 古い記録でも画面が例外なく出る（T16）。

## 試験の動かし方

このシェルでは `sbx` だけが使えます。1 本ずつ次の形で動かしてください（中は cmd.exe。`>`・`$`・バッククォートは使えません）。

```
sbx node scripts/lib/__tests__/test-fact-judgment.js
```

少なくとも次を動かし、結果を報告してください: test-fact-judgment.js、test-review-page-fact-judgment.js、`scripts/lib/__tests__/` の `test-fact-*.js` 全部、`test-review-page*.js` 全部、test-conditional-rules.js、test-body-rule-detection.js、`test-generation-*.js`、test-published-facts-audit.js。子プロセスの起動が EPERM で落ちる試験があれば、その試験名だけ報告してください（サンドボックスの制約で、司令役が外で動かします）。`test-fact-plan-01.js` は main でも落ちます（前からの失敗。直さない）。

## 最後の報告の形（日本語）

1. 何を変えたか（関数ごと。R1〜R10 のどれに当たるか）
2. 境目を読む正規表現、引用の言い換え（R2）の式、比べ方（R3）の式、`rejected_answer` を作る式、状態を付け替える式（コードの行）
3. 試験の結果（本数・通過数。落ちたものは名前・エラー・該当箇所）
4. 期待を変えた既存の試験の名前と理由（全部）。D1 で結果が変わった既存の試験（期待は直さず、試験名・文・引用）
5. 指示書と違うやり方をした所と、その理由
6. 【要確認】迷った点
