# 段 1: 境目の比べ（D1）・判定の指示文（D2-a）・採らなかった食い違いの表示（D3-b）

背景と安全の条件 S1〜S8 は `README.md`。試験データは `fixtures/cases.json`（実際の記録の行と、その資料の原文）。

## D1 境目の比べ

### R1 境目を読む関数

`scripts/lib/fact-check.js` に、文字列から境目を読む関数を足す（名前の例: `boundaryMarks(text)`）。返す値は `[{ value, side, inclusive, token, phrase }]`。

- `value`: 円に直した整数。`token`: 金額の文字（例 `195万円`）。`phrase`: 金額と境目の語を合わせた文字（例 `195万円を超え`）。
- 読む前に全角・半角を揃え（NFKC）、数字の間のカンマと、金額と境目の語の間の空白を無視する。
- 金額は `数字（小数可）＋（億・万・千 の単位。無くてもよい）＋円`。`1億2,000万円` のような 2 段の書き方は読まなくてよい（読めない金額は境目にしない）。
- 境目の語（金額の直後。間に「を」「より」が入ってよい）:
  | 語 | side | inclusive |
  |---|---|---|
  | `超`・`超え`・`超える`・`超えて`・`超過` | lower | false |
  | `以上` | lower | true |
  | `以下` | upper | true |
  | `未満` | upper | false |
  | `A円から…B円まで`（同じ文の中で「から」の後に「まで」が続く組） | A: lower・true、B: upper・true | |
  | `B円まで`（組でない単独。表の最初の行） | upper | true |
- 単独の `A円から` は境目にしない（「100万円から控除する」のような別の意味があるため）。
- `以上`・`以下` などの直前が金額でないもの（例: 「2か所以上」「18歳未満」）は読まない。

### R2 引用の境目を揃える関数

引用（`quote`。`quoteParts` で分けた各部分）から R1 で境目を読み、次の 2 つを**足す**（元の境目も残す）。

- 下の端の言い換え: lower・true の `value` が「1 万円の倍数 + 1」（例 2,200,001）なら、`{ value: value - 1, side: 'lower', inclusive: false }` を足す（220万円超）。
- 上の端の言い換え: upper・true の `value`（Y）に対し、同じ引用の部分に lower・true の境目 X があり、`X - Y` が 1 か 1,000 で、X が 1 万円の倍数なら、`{ value: X, side: 'upper', inclusive: false }` を足す。
  例: `1,950,000円から 3,299,000円まで 10％ … 3,300,000円から 6,949,000円まで` → 3,299,000 の上の端は「3,300,000 未満」。

### R3 比べ方

`boundaryMismatch(sentence, quote)`（名前は例）を作る。

1. 記事の文の境目を R1 で読む。無ければ `null`。
2. 引用の境目を R1・R2 で読む。
3. 記事の境目 1 つずつについて、引用の境目のうち `value` と `side` が同じものを集める。
   - 1 つも無い → この境目は比べない。
   - `inclusive` が同じものが 1 つでもある → 一致。
   - 全部 `inclusive` が違う → 不一致。
4. 不一致が 1 つも無ければ `null`。あれば `{ items: [{ article, source }], correct }` を返す。
   - `article`: 記事の `phrase`（例 `195万円を超え`、`330万円以下`）。
   - `source`: 記事の `token` に、資料の向きの語を付けた文字。lower・true → `以上`、lower・false → `超`、upper・true → `以下`、upper・false → `未満`（例 `195万円以上`、`330万円未満`）。
   - `correct`: `資料の区切りは「195万円以上」「330万円未満」です（記事の「195万円を超え」「330万円以下」は資料と合いません）。` の形。不一致の境目だけを、文に出る順に並べる。金額は記事の `token` だけを使う（S3）。

### R4 判定に当てる

`judgeClaims` の答えを 1 行ずつ確かめる所で、機械の確かめ（`rejected` の判定）と期限の 2 件目の扱いが終わった後、`outsideCandidates`・`notes` を決める前に:

- `status === '裏付けあり'` で、`boundaryMismatch(c.sentence, quote)` が `null` でないとき、`status = '食い違い'`、`correct` をその `correct` にし、結果の行に `boundary_mismatch: items` を付ける。
- 主張の種類は問わない。候補の外の資料の裏付け（`page && !inCandidates`）には当てない（食い違いは候補の外の資料では採らない今の決まりを保つ）。
- `tally`（declared・rejected）の数え方は変えない。
- それ以外の状態の行には何もしない（S1）。

`correct` は文字列の変数なので、`results.set` に渡る値（`correct`・`quote_notes`）が食い違いのときの形になることを確かめる。

### R5 書き手の資料の経路

`judgeStage` の「話題の違う修正案を人へ回す」（`unrelatedCorrect`）は、`boundary_mismatch` のある行には当てない（D1 の `correct` は決まった形の文で、記事の文の語を含まないため）。

## D2-a 判定の指示文

### R6

`judgeClaims` の `instruction` の「金額・割合・期限・適用年・番号の主張は evidence_ids の資料だけを根拠にしてください。」の直後に、次の文をそのまま足す。

> 要件・判定・手続の主張は、根拠にする原文が、その結論そのもの（必要か不要か・対象か対象外か・できるかできないか・使うか使わないか）を述べているときだけ裏付けありにしてください。定義・計算方法・金額の表・別の制度や別の取引についての記述から推し量れるだけのときは資料なしにしてください。「〜には使わない」「〜は不要」「〜には当たらない」のような否定の主張は、原文がその否定を述べているか、原文が要件や対象を並べて挙げていて、その事項が含まれないことが原文だけで分かるときに限り、裏付けありにしてください。

他の文は変えない。

### R7

`LOGIC_VERSION` を `plan2-s12` にする。

## D3-b 採らなかった食い違いを目立たせる

### R8 `rejected_answer` に足す欄

`judgeClaims` の `rejected_answer`（AI が資料なし以外を答え、機械が採らなかったとき）に足す。

- `correct`: AI の答えが 食い違い・期限の書き漏れ で、`correct` が文字列のとき、空白の連続を 1 つにして前後を削り、300 字まで。空なら欄を付けない。
- `title`・`url`: AI が指した資料（`pages.find(p => p.number === evidenceNo)`）の `ref.title`・`ref.url`。資料が見つからなければ付けない。
- `quote`: 今は、指した資料がこの主張の候補でないとき空になる。候補でなくても、指した資料と `basis` から今と同じ方法（`basisRanges`・`rangeText`、数字の種類の上限も同じ）で引用を作り、`quoteExists(引用, 指した資料の ref)` が真のときだけ入れる。偽・作れないときは空（S6）。
- 行そのものの `quote`・`evidence_id`・`status`・`reject_reason` は今と同じ（S5）。

### R9 状態の名前と付け替え

- 定数 `AI_CONTRADICTION_REVIEW = 'AI は食い違いと答えた（確かめで採らなかった）'` を足し、`module.exports` に出す。
- `aiRejectedContradiction(c)`: `c.status === '資料なし'` かつ `c.rejected_answer?.status` が 食い違い・期限の書き漏れ。
- `checkFacts` の最後、`record.status` を決めた後・`record.summary` を作る前に、`record.review_items` のうち `status === '資料なし'` で `aiRejectedContradiction` が真の行の `status` を `AI_CONTRADICTION_REVIEW` に付け替える。`record.claims`・`record.rechecked`・`record.remaining` の行の `status` は変えない。
- `record.summary` の「人が確かめる箇所 N 件」の後に、1 件以上あれば `・AI が食い違いと答えて採らなかった N 件` を足す。
- 承認を止めるかどうかの式（`blockingFinding`・`record.remaining`・`record.status`）は変えない（S5）。

### R10 承認画面

`netlify/functions/review-page.js`:

- 同じ文字の定数 `AI_CONTRADICTION_REVIEW` を足す（今の `AI_SUPPORTED_NUMBERS_REVIEW` と同じ持ち方）。`factReviewGroups` の `priority` では `REVERTED_FIX_REVIEW` の次に置く。
- `renderAiContradictions(record, items)` を作る。`items` は `record.review_items` のうち `status === AI_CONTRADICTION_REVIEW` の行。0 件なら空文字。
  - 枠: `<div class="alert alert-warning" data-ai-contradictions>`。見出し（`h3.h6`）: `AI は食い違いと答えたが、機械の確かめで採らなかった文 N 件（承認は止めていません。公開前に内容を確かめてください）`
  - 1 件ごと（`border rounded p-3 mb-2 bg-white`）:
    - 見出し（あれば、小さく）と文（`factSentence`）
    - `AI の指摘（食い違い）: …` または `AI の指摘（期限の書き漏れ）: …`。`rejected_answer.correct` が無ければ `AI の指摘（食い違い）: 記録なし`
    - `機械が採らなかった理由: …`（`reject_reason`）
    - `AI が見た資料: `＋リンク。`rejected_answer.url` が `https://` で始まれば `<a target="_blank" rel="noopener">` に `rejected_answer.title`（無ければ URL）。URL が無ければ題名か `rejected_answer.evidence` の文字だけ。`rejected_answer.title` が無い古い形では `evidenceRefs(record, item)` と `record.evidence` から id で探す。
    - `rejected_answer.quote` があれば `<blockquote>` と `quoteTruncatedNote`
  - 並び: 本文の位置（`s`）の順。ただし文・制度名・要約のどれかに `住民税` を含む行は後ろにまとめ、その前に小さい見出し `住民税に関する指摘（国税の資料では確かめられないことがあります）` を置く。
- `renderFactCheckSummary`: 「AI は裏付けありと答えたが…」の枠の次に `renderAiContradictions` を出す。
- `renderFactCheck`: `renderFactReviewItems` の直前に `renderAiContradictions` を出す。
- `renderFactReviewItems`: `AI_CONTRADICTION_REVIEW` の行は畳んだ一覧（`<details>`）の中に出さない。`<details>` の件数と内訳は残りの行で数える。残りが 0 件なら `<details>` を出さない。要点の「人が確かめる箇所 N 件（内訳）」は全部の行で数える（今のまま）。
- `renderGeneralizedAnswer`（資料が無く案内に変えた箇所の「AI の答え」）と `renderFactRemaining` の「資料なしの記述が未解決です」: 元の主張の `rejected_answer.correct` があれば `AI の指摘: …` を 1 行足す。
- AI の文・題名・理由は全部 `escapeHtml`（文は `factSentence`）を通す（S7）。

## 試験

新しい試験 `scripts/lib/__tests__/test-fact-judgment.js`（偽の AI。通信なし）と、画面の `scripts/lib/__tests__/test-review-page-fact-judgment.js`。手本は `test-fact-ai-supported-numbers.js`。`fixtures/cases.json` の行と原文を使う。

### D1

- T1 関数だけ: 文 = `cases.pr796_evening.c45.claim.sentence`、引用 = 同 `quote` → 不一致 2 件（`195万円を超え`→`195万円以上`、`330万円以下`→`330万円未満`）。`correct` は R3 の例の文と一致。
- T2 `correct` にある金額の文字は、記事の文にある `195万円`・`330万円` だけ（`3,299,000`・`1,950,000` などを含まない）。
- T3 `judgeClaims`（偽の AI が c45 に 裏付けあり、No.2260 の表の行を根拠に答える）→ 行は 食い違い、`correct` は T1 の文、`boundary_mismatch` が 2 件、`quote`・`evidence_id` は AI の答えのまま。
- T4 一致する文は変わらない: 「課税所得が195万円以上330万円未満の人（税率10%）」「課税所得が330万円以上695万円未満なら税率は20%」→ 裏付けあり のまま。
- T5 引用に同じ金額の境目が無い文は変わらない: 「所得が20万円を超えると申告が必要です」に、20万円を含まない引用・「20万円以下」だけを含む引用（向きが違う）→ `null`。
- T6 表の「円から・円まで」の言い換え: 引用 `2,200,000円まで 740,000円 2,200,001円から 3,600,000円まで` に対し、「220万円超360万円以下」→ `null`、「220万円以上360万円以下」→ 不一致 1 件（`220万円以上`→`220万円超`）、「220万円以下」→ `null`、「220万円未満」→ 不一致。
- T7 資料なし・食い違い・期限の書き漏れの答えには D1 を当てない（偽の AI が c45 に 資料なし → 行は 資料なし のまま、`boundary_mismatch` なし）。候補の外の資料の裏付けにも当てない。
- T8 通し（`checkFacts`、`repair` あり）: 本文に c45 の文。偽の AI が判定で 裏付けあり → D1 で 食い違い → 修正の依頼に `correct` が入り、偽の AI が「課税所得が195万円以上330万円未満の人（税率10%）なら…」を返す → 再照合で 裏付けあり（D1 は当たらない）→ `record.status === 'ok'`、`corrections` の該当行が `resolved`。`repair: false` では `remaining` に 食い違い が残り `revise`。
- T8b 金額でない「以上」「未満」（「給与を2か所以上から受けている」「18歳未満」）は境目にならない。

### D2-a

- T9 判定の依頼の `system` に R6 の文がそのまま入っている。「金額・割合・期限・適用年・番号の主張は evidence_ids の資料だけを根拠にしてください。」と答えの形の文は残っている。`LOGIC_VERSION === 'plan2-s12'`、記録の `logic_version` も同じ。

### D3-b

- T10 候補の外の資料での食い違い（c25 の形）: 偽の AI が、主張の候補でない資料（資料表にはある No.2020）を指して 食い違い・`correct` を答える → 行は 資料なし、`reject_reason === '資料の番号がこの主張の候補でない'`、`rejected_answer` に `status`・`correct`・`title`・`url`・`quote`（No.2020 の原文にある文字）。
- T11 `basis` が資料の範囲外・読めない → `rejected_answer.quote === ''`。`correct` が 300 字を超える → 300 字。裏付けありの答えを採らなかったとき → `correct` の欄なし。
- T12 状態は変わらない: T10 の記事で、`record.status`・`record.remaining`・主張の `status` が、`rejected_answer` の新しい欄と `review_items` の状態名を除いて plan2-s11 の結果と同じ（判定の文の 資料なし は承認を止めない → `ok`）。
- T13 `review_items` の該当行の `status` が `AI_CONTRADICTION_REVIEW`、`record.summary` に `・AI が食い違いと答えて採らなかった 1 件`。AI が 裏付けあり と答えて採らなかった行・答えが 資料なし の行は付け替えない。
- T14 #809 の形（c43: 種類は期限・文に数字なし・候補の中の資料・`引用が短い・数字が引用の近くに無い`）: `review_items` に `AI_CONTRADICTION_REVIEW` で入り、`rejected_answer.correct` がある。承認は止まらない。
- T15 画面: T10・T14 の記録で、要点（`renderFactCheckSummary`）と詳細（`renderFactCheck`）の両方に `data-ai-contradictions` の枠があり、文・`AI の指摘（食い違い）: …`・理由・資料のリンク（`https://www.nta.go.jp/…`、`rel="noopener"`）・引用が出る。畳んだ一覧（`<details>`）の中には同じ文が出ない。`<script>` を入れた `correct`・`title`・`reject_reason` はエスケープされる。`javascript:` の URL はリンクにならない。住民税を含む行は後ろで、小見出しがある。
- T16 古い記録: `rejected_answer` に `correct`・`title`・`url` が無い `資料なし` の行、`review_items` が無い記録、`data/fact-check/influencer-unfiled-income-tax-return.json`（plan2-s11 の実物）で、画面が例外なく出る。plan2-s11 の実物では `data-ai-contradictions` の枠は出ない（状態名が無いため）。
- T17 `renderGeneralizedAnswer`・`renderFactRemaining`: `rejected_answer.correct` のある行で `AI の指摘: …` が出る。無い行では今と同じ文字。

## 既存の試験の扱い

- 版の文字列 `plan2-s11` → `plan2-s12` の置き換え（期待のそれ以外は変えない）。
- 判定の指示文の長さ・hash・文字数を数えている試験は、R6 の分だけ期待を直してよい。
- `rejected_answer` を `deepEqual` で丸ごと比べている試験は、R8 の欄（`correct`・`title`・`url`・候補の外のときの `quote`）の分だけ期待を直してよい。
- D1 で結果が変わる既存の試験があれば、**期待を直さずに**、試験名・文・引用を報告する（司令役が、正しい検出か誤検出かを判断する）。
- どれも、直した試験の名前と理由を全部報告する。試験を消さない・弱めない・飛ばさない。

## 変えてはいけないもの

- `data/`・`content/`・`blog/`・`.github/`・`package.json`・`package-lock.json`
- `scripts/lib/fact-evidence.js`・`scripts/lib/fact-units.js`・`scripts/lib/writer-materials.js`・`scripts/lib/article-plan.js`・`scripts/generate-draft.js`・承認の関数（`netlify/functions/review-approve*.js` など）
- `canUseOutsideEvidence`・`canUseWriterEvidence`・`blockingFinding`・`sufficientQuote`・`quoteSupportsNumbers`・`aiSupportedUnverifiedNumbers` の中身
- 抜き出し・修正（`repairBody`）・直した後の食い違い探し（B）・条件確認の中身

## 基準の試験（main 8901d31d0、Claude が sbx の外で実行）

対象 45 本（`test-fact-*.js` 全部・`test-review-page*.js`・`test-conditional-rules.js`・`test-body-rule-detection.js`・`test-generation-*.js`・`test-published-facts-audit.js`）。44 本通過、1 本失敗（2026-11-29）。

- `test-fact-plan-01.js` は main でも落ちる（前からの失敗。この依頼では直さない）。117 件通過・2 件失敗（P2 と P3/P4 が 1 件ずつ）。

この 2 件以外の失敗が増えないことを報告で確かめる。
