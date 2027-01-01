# 差し戻しは指摘した箇所だけを変える（第 1 段）

## 背景

レビュー画面で記事を差し戻すと、`scripts/generate-draft.js --regenerate` がコメントを
`scripts/lib/revision-classifier.js` の `classifyRevision` で分類し、再生成の範囲を決める。

- PR #872: 2 文の置き換えだけを求めたコメント（157 字）が全文書き直しになり、試算の段落が消えた。
- PR #820（公開済み）: 置き換えだけのコメント（199 字）で同じことが起きた。

原因（main 2027-01-01 で確認）:

1. `classifyRevision` の末尾: どのルールにも当たらないコメントは、**120 字以上だと `full_regenerate`（全文書き直し）**。
   長さは「記事全体を書き直して」という意味ではない。置き換えを何か所か並べれば簡単に 120 字を超える。
2. 全文書き直しのプロンプト（`regenerateWithContentModel`）に
   「指摘されていない部分の品質も記事タイプの必須要素チェックリストに照らして改善すること」がある。
3. 全文書き直しの明示ルール（`RULES` の先頭、`type: 'full_regenerate'`）は、コメント中の
   「」『』で引用した**記事の文章**にも当たる。例: `「一般的に法人の場合は…」→「…」に変更して。`
   は `/(?:広く|幅広く|一般的に)[\s\S]{0,20}(?:個人事業|法人|事業者)/` に当たり、全文書き直しになる。
   `「根本的に見直す必要はありません。」→「…」に変えて。` も `/根本的に/` で同じ。

## 実装（この PR だけ。R 番号の順に）

### R1 長さだけで全文書き直しにしない（`scripts/lib/revision-classifier.js`）

- `classifyRevision` の `if (text.length >= 120) { ... full_regenerate ... }` を削除する。
  どのルールにも当たらないコメントは、長さに関係なく今のデフォルト
  `{ type: 'factual_correction', scope: 'targeted', sectionHint: extractSectionHint(text), reason: 'デフォルト: 指摘箇所のみ最小修正（部分修正優先）', denySuppression: false }` を返す。
- ファイル先頭の説明コメントと、削除した箇所の直前のコメント（「コメントが非常に長い/抽象的な場合は full に倒す」）を実態に合わせて直す。

### R2 引用の中だけに当たった明示ルールは数えない（`scripts/lib/revision-classifier.js`）

- 新しい関数 `matchesOutsideQuotes(re, text)` を作り export する。
  - `text` の中の引用範囲 = `/「[^」]*」|『[^』]*』/g` に当たる範囲（括弧を含む）。
  - `re` の一致を**すべて**調べる（重なる一致も見る。`re` を `g` 付きで作り直し、一致のたびに `lastIndex = 一致位置 + 1` から探し直す）。
  - 一致範囲 `[start, end)` が、どれか 1 つの引用範囲の中に**完全に収まる**ものは無視する。
    1 つでも収まらない一致（引用の外に少しでもかかる一致）があれば `true`。
  - 渡された `re` 自体（`lastIndex`・フラグ）は変えない。
- `classifyRevision` のルール判定で、**`type === 'full_regenerate'` のルールだけ** `re.test(text)` の代わりに
  `matchesOutsideQuotes(re, text)` を使う。ほかのルール（title_only 以下）の判定は変えない。
  `notPatterns` の判定も変えない。
- 禁止意図（`detectDenyIntent`）の判定は変えない。
- これで、引用の外に指示がある依頼は今と同じになる:
  `広く「個人事業主」向けに書き直してください`（一致が引用の外にかかる）→ 今と同じ full。
  `「A社の例」→「B社の例」に変更して。そのうえで全体的に書き直してください。` → 今と同じ full。

### R3 全文書き直しを選んだ理由が明示の依頼かどうかを判定する関数

- `scripts/lib/revision-classifier.js` に `isExplicitFullRewrite(classification)` を作り export する。
  `classification.type === 'full_regenerate'` かつ `!classification.denySuppression` かつ
  `String(classification.reason || '').startsWith('パターン一致:')` のときだけ `true`。それ以外（null を含む）は `false`。

### R4 指摘箇所だけ直す経路のプロンプトに「それ以外は一字一句変えない」を明記する（`scripts/lib/partial-revise.js`）

- 定数 `KEEP_UNCHANGED_RULE` を作り export する。文言:
  `差し戻しコメントで指摘された箇所以外は、一字一句変えずに元の文章のまま残すこと（言い回しの改善・表現の統一・補足の追加・削除・並べ替えもしない）。`
- `buildTargetedPrompt`: user の 2 行目
  「指摘されていない箇所は元の文章をそのまま維持し、不要な書き換えはしないでください。」を `KEEP_UNCHANGED_RULE` に置き換える。
  system の末尾にも `KEEP_UNCHANGED_RULE` を足す。ほかの行（【絶対に守る制約】1〜6 など）は変えない。
- `buildTargetedPromptRetry`: system の末尾と【今回の指示】の 2 行目（「以下の記事本文を…最小限修正してください。」の次の行）に `KEEP_UNCHANGED_RULE` を足す。ほかは変えない。
- `buildSectionPrompt` の**既存セクション差し替え**（`isAdd` でない方）: user の 2 行目（「このセクション（## 見出し含む）だけを…」）の次に `KEEP_UNCHANGED_RULE` を 1 行足す。
  新セクション追加（`isAdd`）の方は変えない。
- `planRevisionSteps` の、理由 `'コメントが長く広範囲の修正と判断（120文字以上）'` を targeted に直す特例
  （`if (classification.type === 'full_regenerate' && !classification.denySuppression && classification.reason === ... )` のブロック）は
  R1 で到達しなくなるので削除する。前置き（preface）と各指摘の full / 禁止意図の判定（fallback を返す行）は変えない。

### R5 「改善すること」の一文は明示の全文書き直しだけに渡す（`scripts/generate-draft.js`）

- `regenerateWithContentModel(existingContent, comment)` を
  `regenerateWithContentModel(existingContent, comment, { explicitFullRewrite = false } = {})` にする。
- 「═══ 差し戻し再生成の注意 ═══」の 2 行目
  `- 指摘されていない部分の品質も記事タイプの必須要素チェックリストに照らして改善すること`
  は `explicitFullRewrite === true` のときだけ入れる。それ以外のときは、その行の代わりに
  `- ${KEEP_UNCHANGED_RULE}`（R4 の定数を `partial` から読む）を入れる。1 行目・3 行目とプロンプトのほかの部分は変えない。
- `main` の全文書き直しの呼び出しを
  `regenerateWithContentModel(existing, comment, { explicitFullRewrite: isExplicitFullRewrite(classification) })` にする
  （`isExplicitFullRewrite` は `./lib/revision-classifier` から読む）。
  こうすると、`ENABLE_PARTIAL_REVISE=false`（変数で全文書き直しに固定したとき）でも、明示の依頼でなければ「改善すること」は渡らない。
  範囲の決め方（`scope` の式）と `ENABLE_PARTIAL_REVISE` の意味は変えない。

### R6 指摘箇所だけ直す経路のタイトル・要約の更新は、引用の外の語だけで判断する（`scripts/generate-draft.js`）

- `maybeUpdateTitleForTargeted` の `titleRelevant` と `summaryRelevant` の正規表現の判定を、
  `re.test(comment)` から R2 の `matchesOutsideQuotes(re, comment)` に変える。正規表現そのものは変えない。
  理由: 長い置き換えコメントを targeted に送るようになるため、引用した記事の文章に「課税対象」「限定」「広く」などがあるだけで
  タイトルと要約が書き換わるのを防ぐ。

### R7 テスト

新規 `scripts/lib/__tests__/test-revision-scope.js`（既存テストの流儀: 自前の `assert` と PASS/FAIL 集計、失敗があれば `process.exit(1)`。
非同期のテストは `(async () => { ... })()` の中で順に `await` する）。`package.json` の `masters:test` の一覧の**最後**に足す。
**本物の AI は呼ばない**: `require('../content-model')` の `generateSimple`（と必要なら `generateContent`）をテストの中で差し替え、
`finally` で元に戻す（`test-fact-plan-01.js`・`test-fact-plan-02.js` と同じやり方）。`regenerateTargeted` には
`sourceBlocks: { combined: '', figures: [] }` を渡して出典の読み込みを避ける。ネットワーク・API キーを使わない。
テスト用の記事は frontmatter（`title`・`summary`・`review_status`・`review_comment`・`updated_at` を含む）と、h2 が 3 つ以上ある本文で作り、
本文の末尾には `generate-draft.js` の `ensureDisclaimer` が探す免責文を入れておく（無いと `rebuildWithBody` が補い、本文の比較がずれる）。
本文に禁止表現（`data/banned-phrases.json` の語）を入れない。

下の「守る条件」を 1 つずつ確かめるテストを書く。実際の差し戻しコメントは下の原文どおり（改行は `\n`）に使う。

既存テストの更新（新しい仕様に合わせる。テストを消さない・弱めない）:

- `scripts/lib/__tests__/test-partial-revise.js` の Test 7「長い差し戻しコメント → full」: 同じ 150 字の入力が
  `factual_correction` / `targeted` になることを確かめるテストに変える（見出しも直す）。
- `scripts/lib/__tests__/test-revise-multi-point.js` の「3b」: 単独の `classifyRevision(point)` が
  `factual_correction` / `targeted` になること、番号付きの計画でも targeted の段に入ることを確かめる形に直す
  （`classification` の `reason` はデフォルトの理由になる）。
- ほかに 120 字の規則や、変えたプロンプトの文言に依存して落ちる既存テストがあれば、仕様どおりに直し、最終報告に一覧で書く。

## 実際の差し戻しコメント（PR のボットのコメントから。テストにそのまま使う）

#872（157 字。今は full、直したあと targeted）:

```
「1,000万円という1本の線です。」→「1,000万円を超えるか超えないかです。」に変更して。
「税込売上1,100万円だった場合の試算です。売上税額は、1,100万円に110分の100を掛けて課税標準額を算出し、これに7.8%を掛けて計算します。」→「税込売上1,100万円だった場合の試算です。」に変更して。
```

#820（199 字。今は full、直したあと targeted）:

```
「ECモールや自社サイトで」→「AmazonやECモール、自社サイトで」に変えて。
「売上税額1,000,000円、輸入に係る消費税額600,000円」→「売上税額100万円、輸入に係る消費税額60万円」に変えて。
「1,000,000」→「100万」、「800,000」→「80万」、「600,000」→「60万」、「200,000」→「20万」、「400,000」→「40万」にそれぞれ変えて。
```

#840（今も直したあとも `factual_correction` / `targeted`）:

```
・「处理」→「処理」に変更して。

・今後は「処理」という文字は「処理」という文字で書いて。
```

#866（112 字。今も直したあとも `factual_correction` / `targeted`）:

```
「商品と私物を同じ口座で払う。どちらが仕入れか分からなくなり、事業分の切り分けができません。」→「商品と私物を同じ口座で払うと、どちらが仕入れか分かりにくくなり、取引の記録などで事業分を区分する手間が増えます。」に変更して。
```

#825（今も直したあとも `title_only` / `frontmatter`）:

```
タイトルの「せどり確定申告の経費はどこまで？レシートがない場合の証明方法」→「せどりの確定申告の経費はどこまで計上できる？レシートがない場合の証明方法」に変えて。
```

## 守る条件（テストで 1 つずつ確かめる）

1. #872 と #820 の原文は `factual_correction` / `targeted` に分類され、`full_regenerate` にならない。
   `splitRevisionPoints` の `points` は 0 件（番号付きの経路に入らない）。
2. 長さだけでは全文書き直しにならない: どのルールにも当たらない文（例: `語尾をやわらかくしてください。` をつないで切る）で、
   空白の正規化後の長さがちょうど 119 字・120 字・121 字・300 字・1,000 字のコメントがすべて `targeted`。
   テストの中で長さがその値であることも assert する。置き換えを 5 行以上並べた 400 字超のコメントも `targeted`
   （この例の文には、表・章・見出し・タイトル・要約・追加・誤り・修正などほかのルールの語を入れない）。
3. 明示の全文書き直しは今と同じ `full_regenerate` / `full`（`reason` が `パターン一致:` で始まる）:
   短い例 `全体的に書き直してください`・`一から作り直してください`・`構成を見直してください`・`別のテーマで書いてください`・
   `根本的に見直してください`・`ターゲットを美容室オーナーに絞ってください`・`読者を「個人事業主全般」に広げてください`・
   `広く「個人事業主」向けに書き直してください`・`「A社の例」→「B社の例」に変更して。そのうえで全体的に書き直してください。`、
   長い例（上の明示の文のうち 2 つ以上の後ろに、どのルールにも当たらない文をつないで 200 字以上にしたもの）。
   `isExplicitFullRewrite` はこれらで `true`。
4. 引用の中だけに明示ルールの語があるコメントは `targeted`:
   `「一般的に法人の場合は決算期を自由に選べます。」→「法人の場合は決算期を自由に選べます。」に変更して。`
   `「根本的に見直す必要はありません。」→「大きく見直す必要はありません。」に変えて。`
   `『構成を変えると分かりやすくなります。』→『順番を変えると分かりやすくなります。』に変更して。`
   `matchesOutsideQuotes` 単体でも: 引用の中だけの一致は `false`、引用の外にかかる一致は `true`、同じ語が引用の中と外の両方にあれば `true`、
   渡した正規表現の `lastIndex` が変わらない。
5. `isExplicitFullRewrite` は、デフォルトの targeted・title_only・section 系・禁止意図（`このテーマは今後書かないでください`）・
   `{ type: 'multi_point', ... }`・`null` で `false`。
6. targeted のプロンプト: `buildTargetedPrompt` と `buildTargetedPromptRetry` の system と user を合わせた文字列に
   `KEEP_UNCHANGED_RULE` があり、`指摘されていない部分の品質も` と `チェックリストに照らして改善` が無い。
   #872 のコメント全文と渡した本文全文が、切り詰められずにそのまま入っている（長いコメントが削られない）。
   `buildSectionPrompt`（差し替えの方）にも `KEEP_UNCHANGED_RULE` がある。
7. `regenerateTargeted`（モデルを差し替え、受け取った要求を記録）に #872 のコメントを渡すと:
   本文の要求の `maxTokens` が 12000、要求の system と user に `KEEP_UNCHANGED_RULE` があり「改善すること」の一文が無い。
   差し替えたモデルが 2 か所だけ置き換えた本文を返すと、結果の本文はその 2 か所以外が元の本文と同じで、
   `review_status` は `draft`、タイトル・要約を直すための追加の呼び出しは無い（呼び出しは 1 回）。
8. 全文書き直し（`regenerateWithContentModel`。モデルを差し替える）の system プロンプト:
   オプション無しと `{ explicitFullRewrite: false }` では `指摘されていない部分の品質も記事タイプの必須要素チェックリストに照らして改善すること` が無く、
   `KEEP_UNCHANGED_RULE` がある。`{ explicitFullRewrite: true }` ではその一文がある（今と同じ）。
9. タイトル・要約の更新: `regenerateTargeted` に `「課税対象となる売上を限定して説明します。」→「課税売上を説明します。」に変更して。`
   （引用の中にだけ「対象」「限定」）を渡すと、モデルの呼び出しは 1 回だけでタイトルと要約は元のまま。
   比較のため、引用の外に `タイトルも合わせて直して` を足したコメントでは、タイトル用の呼び出し（2 回目）が起きる。
10. 短縮の安全装置は今のまま: `isBodyShrinkageSuspicious` は 60% 未満・h2 半減未満で `suspicious: true`、
    元と同じ長さでは `false`。`regenerateTargeted` で、差し替えたモデルが 2 回とも元の 30% の本文を返すと、
    結果の本文は元の本文のまま、`review_status` は `needs_revision`、`review_comment` に `自動再生成の警告` が入る
    （2 回呼ばれる。コメントは #872）。
11. 番号付きの経路: `1. 表を直してください\n2. 全体的に書き直してください` は今と同じく `fallback: true`（既存テスト 3 のまま）。
    長い番号付きの指摘は targeted の段に入る（既存テスト 3b を直したもの）。

## 変えてはいけないもの

- 事実照合（fact-check）の挙動・モデル、`CONTENT_MODEL`、承認の流れ、`.github/workflows/`、環境変数・変数の意味、権限、依存関係（`package.json` の dependencies・`package-lock.json`）。
  `package.json` で変えてよいのは `masters:test` の一覧の末尾に新しいテストを 1 つ足すことだけ。
- `masters:gate` などの関門を弱めない。既存テストを消さない・弱めない。
- 記事（`content/`）、生成物（ルートの `*.html`、`blog/`）、`data/`。
- 全文書き直しの明示ルールの正規表現そのもの、title_only 以下のルール、禁止意図の判定、`splitRevisionPoints`、
  `isBodyShrinkageSuspicious` と閾値 0.6、targeted の出力枠 12000、`ENABLE_PARTIAL_REVISE` の扱い。
- 上に書いていないプロンプトの文言。
- `.env*` や名前に `keys`・`credentials`・`secret` を含むファイルを読まない。キーの形をした文字列を（偽物でも）書かない（Netlify のビルドが落ちる）。
- 既存ファイルの改行コード（LF／CRLF）は元のまま。

## 最終報告の形

1. 変えたファイルの一覧と、それぞれの変更の要約（R 番号ごと）。
2. 実行したテストのコマンドと結果（PASS/FAIL の件数）。少なくとも次を流す:
   `node scripts/lib/__tests__/test-revision-scope.js`、`node scripts/lib/__tests__/test-revision-classifier.js`、
   `node scripts/lib/__tests__/test-partial-revise.js`、`node scripts/lib/__tests__/test-revise-multi-point.js`、
   `node scripts/lib/__tests__/test-fact-plan-01.js`、`node scripts/lib/__tests__/test-fact-plan-02.js`、
   `node scripts/lib/__tests__/test-plain-wording-rules.js`、`node scripts/lib/__tests__/test-readability-rules.js`、
   `node scripts/lib/__tests__/test-generation-review-fixes.js`、`node scripts/lib/__tests__/test-generation-review-fixes-2.js`、
   `node scripts/lib/__tests__/test-aux-model-routing.js`、`node scripts/lib/__tests__/test-freshness-refresh.js`。
3. 直した既存テストの一覧と理由。
4. 【要判断】実装せずに残した点（あれば）。
