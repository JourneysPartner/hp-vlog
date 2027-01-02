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
- 全文書き直しの明示ルールの正規表現そのもの（ただし下の追補 R8 で決めた置き換えだけは行う）、title_only 以下のルール、禁止意図の判定、`splitRevisionPoints`、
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

---

# 追補（2027-01-02）: ゆるいパターンで全文書き直し・タイトル変更にしない（ギャップ A・B）

R1〜R7 は実装済み（コミット `2592270da`）。そのうえで、次の 2 点を同じ PR で直す（部長の決定）。

- A. 全文書き直しの明示ルールに、別の意味の語で当たるものが残っている。
  例: `控除の対象になる金額を100万円に変えてください` は数字 1 つの変更なのに、
  `/(?:対象|読者|ペルソナ)(?:を|は|が)?[\s\S]{0,15}?(?:広[くげ]|変え|限定|絞)/` に当たって全文書き直しになる。
  `一般的に法人の場合の説明を少し足してください`（引用なし）も `/(?:広く|幅広く|一般的に)[\s\S]{0,20}(?:個人事業|法人|事業者)/` で全文書き直しになる。
  `この計算は根本的に誤っています。`（`/根本的に/`）、`表の構成を変えてください`（`/構成(?:を|から)(?:変え|見直|練り直)/`）、
  `この点は別のテーマの記事で扱うので削除してください`（`/別のテーマ/`）、`構成を変えずに、この2文を直してください`（否定なのに当たる）も同じ。
  方針: 読者の変更を全文書き直しとして数えるのは、コメントが**記事の読者・ターゲット**をはっきり言っているときだけ
  （読者・ターゲット・対象読者・ペルソナ・記事の対象・「〜向けの記事に」など）。税の用語としての「対象」だけでは数えない。
  迷うものは targeted（安全側）。はっきりした全文書き直しの依頼（守る条件 3 の例）は今までどおり全文書き直し。
- B. `maybeUpdateTitleForTargeted` は、コメントに「対象」「限定」「広く」などがあるだけで AI にタイトルと要約を書き換えさせる。
  方針: タイトル・要約を変えてよいのは、コメントがタイトル・要約を名指ししたとき（引用の外）か、A と同じ規則で読者の変更をはっきり求めたときだけ。
  規則は A と 1 つを共有する（2 つ書かない）。

## R8 全文書き直しの明示ルールを置き換える（`scripts/lib/revision-classifier.js`）

`RULES` の先頭（`type: 'full_regenerate'`）の `patterns` を、次の 2 つの配列をつないだもの `[...WHOLE_ARTICLE_PATTERNS, ...READER_CHANGE_PATTERNS]` に置き換える
（配列の中の正規表現オブジェクトをそのまま使う。コピーしない）。`READER_CHANGE_PATTERNS` は export する。
文字列の部品（`new RegExp` で組み立てる。部品の名前と中身はこのとおり）:

```js
// 部分を指す語。直前にあると、その部分だけの話なので全文書き直しの根拠にしない（「文章」の「章」は除く）。
const PART_BEFORE = '(?<!(?:表|テーブル|図|(?<!文)章|節|段落|セクション|見出し|項目|リスト|一覧|部分|箇所|計算|試算|まとめ|導入|冒頭|結論)(?:を|は|も|の)?)';
// 否定（変えずに・変えないで・見直さない・変える必要はない など）が続く動詞は数えない。
const NOT_NEGATED = '(?![ぁ-ん]{0,2}(?:ず|ない|ません)|[ぁ-ん]{0,2}(?:必要|こと)は(?:な|あり))';
// 読点・句点・感嘆符・疑問符をまたがない 1 文字。
const CLAUSE = '[^、。，．！？!?]';
```

`WHOLE_ARTICLE_PATTERNS`（記事全体の書き直し。この順）:

```js
new RegExp(`${PART_BEFORE}全体的に(?:書き直|作り直|見直)${NOT_NEGATED}`),
new RegExp(`${PART_BEFORE}全部(?:書き直|作り直)${NOT_NEGATED}`),
new RegExp(`${PART_BEFORE}一から(?:書き直|作り直)${NOT_NEGATED}`),
new RegExp(`${PART_BEFORE}構成(?:を|から)(?:変え|見直|練り直)${NOT_NEGATED}`),
new RegExp(`記事の(?:方向性|趣旨|テーマ)(?:を|が)(?:変え|違)${NOT_NEGATED}`),
new RegExp(`別のテーマ(?:で|に)(?:書い|書き直|作り直|作っ|し|変え)${NOT_NEGATED}`),
new RegExp(`${PART_BEFORE}テーマを変え${NOT_NEGATED}`),
new RegExp(`${PART_BEFORE}テーマが違(?:う|います)(?=[。．！!\\s]|$)`),
new RegExp(`${PART_BEFORE}根本的に(?:書き直|作り直|見直|練り直|変え|考え直)${NOT_NEGATED}`),
```

`READER_CHANGE_PATTERNS`（記事の読者・ターゲットの変更。この順）:

```js
new RegExp(`(?:対象読者|読者層?|ターゲット(?:読者|層)?|ペルソナ|記事の対象)(?:を|は)(?:${CLAUSE}{1,20}?(?:に|へ))?(?:広げ|広く|変え|変更|限定|絞|固定)${NOT_NEGATED}`),
/(?:ターゲット|ペルソナ|対象読者|読者層)が(?:広|狭)すぎ/,
new RegExp(`向けの記事(?:に|へ)(?:し|変え|変更|書き直|作り直)${NOT_NEGATED}`),
new RegExp(`記事を${CLAUSE}{1,20}?向けに(?:書き直|作り直|変え|し)${NOT_NEGATED}`),
new RegExp(`(?:広く|幅広く|一般的に)${CLAUSE}{0,20}?(?:個人事業|法人|事業者)${CLAUSE}{0,8}?向け(?:に|の記事に)(?:書き直|作り直|変え|変更|し)${NOT_NEGATED}`),
new RegExp(`(?:個人事業|法人|事業者)${CLAUSE}{0,10}?(?:全般|全体|幅広く|広く)${CLAUSE}{0,6}?向け(?:に|の記事に)(?:書き直|作り直|変え|変更|し)${NOT_NEGATED}`),
```

- 判定のしかたは R2 のまま（full_regenerate のルールは `matchesOutsideQuotes`）。`reason` は今までどおり `パターン一致: ${re}`。
- 新しい関数 `isReaderChangeRequest(comment)` を作り export する:
  `classifyRevision` と同じ空白の正規化（`(comment || '').replace(/\s+/g, ' ').trim()`。`null`・`undefined` は空文字）をしてから、
  `READER_CHANGE_PATTERNS.some(re => matchesOutsideQuotes(re, text))` を返す。禁止意図は見ない。
- ファイル先頭の説明コメントに、読者の変更は記事の読者・ターゲットをはっきり言うときだけ全文書き直しにすること、
  否定と部分を指す語の扱いを 2〜3 行で足す。title_only 以下のルール、`BODY_EDIT_PATTERNS`、`detectDenyIntent`、
  `splitRevisionPoints`、`extractSectionHint`、`matchesOutsideQuotes`、`isExplicitFullRewrite` は変えない。

## R9 targeted 後のタイトル・要約の更新（`scripts/generate-draft.js` の `maybeUpdateTitleForTargeted`）

- 判定を次に置き換える（ほかの行は変えない）:
  ```js
  const titleNamed = matchesOutsideQuotes(/タイトル/, comment);
  const summaryNamed = matchesOutsideQuotes(/要約|サマリー|summary|(?:メタ|meta).{0,8}(?:説明|description)/i, comment);
  if (!titleNamed && !summaryNamed && !isReaderChangeRequest(comment)) return content;
  ```
  `isReaderChangeRequest` は `./lib/revision-classifier` から読む（require の行に足す）。
  「ターゲット|対象(?:者|読者)?|ペルソナ|広[くげ]|限定|絞」の正規表現は消す。関数の上の説明コメントも新しい判定に合わせる。
- `regenerateTargeted`・`preserveTitle`・モデル呼び出しの中身・JSON の読み方は変えない。

## R10 テスト（`scripts/lib/__tests__/test-revision-scope.js` に足す。既存の 1〜11 は消さない・弱めない）

12. A の全文書き直し（`classifyRevision`）:
    - 次はすべて `full_regenerate` / `full`、`reason` が `パターン一致:` で始まり、`isExplicitFullRewrite` が `true`:
      守る条件 3 の 9 例すべてと、`全体的に構成を見直して書き直してください`・`文章を全体的に書き直してください`・`記事の構成を見直してください`・
      `記事のテーマが違います`・`テーマを変えてください`・`テーマが違います。`・`別のテーマにしてください`・`全部書き直してください`・
      `ターゲットを絞ってください`・`ターゲットが広すぎるので絞ってください`・`読者を変えてください`・`対象読者を法人に変更してください`・
      `記事の対象を法人に変えてください`・`読者は初心者に限定してください`・`読者層を広げてください`・`ペルソナを変えてください`・
      `法人向けの記事にしてください`・`記事を初心者向けに書き直してください`・`個人事業主全般向けに書き直してください`・
      `ターゲットを個人事業主から法人に変えてください`・`ターゲットを固定してください`。
    - 次はすべて `full_regenerate` にならない（`type !== 'full_regenerate'` かつ `scope !== 'full'`）:
      `控除の対象になる金額を100万円に変えてください`・`一般的に法人の場合の説明を少し足してください`・`この計算は根本的に誤っています。`・
      `この計算は根本的に見直す必要があります。`・`表の構成を変えてください`・`この章を全体的に書き直してください`・`まとめを一から書き直してください`・
      `見出しの構成を見直してください`・`この段落はテーマが違うので削除してください`・`この点は別のテーマの記事で扱うので削除してください`・
      `読者が分かりやすいように表現を変えてください`・`読者にとって分かりやすく表現を変えてください`・
      `読者は分かりやすさを求めているので表現を変えてください`・`対象者を限定する記述を追加してください`・
      `構成を変えずに、この2文を直してください`・`対象読者は変えずに次を直してください`・`テーマを変えずに直してください`・
      `対象を法人に限定して説明してください`・`説明の範囲を限定してください`・`もう少し広く説明してください`・
      `一般的に法人向けの説明が多いので、この段落を削除してください`・`法人の場合の説明をもう少し広く書いてください`・
      `課税対象を広げる改正の説明を追加してください`・`ターゲットキーワードを見出しに入れてください`・
      `根本的に見直す必要はありません`・`構成は変える必要はありません`。
    - `控除の対象になる金額を100万円に変えてください` と `一般的に法人の場合の説明を少し足してください` は、さらに `factual_correction` / `targeted`。
13. `isReaderChangeRequest` 単体:
    - `true`: `読者を「個人事業主全般」に広げてください`・`ターゲットを美容室オーナーに絞ってください`・`記事の対象を法人に変えてください`・
      `法人向けの記事にしてください`・`広く「個人事業主」向けに書き直してください`・`ターゲットが広すぎます`・改行を含む `読者を\n法人に変えてください`。
    - `false`: `控除の対象になる金額を100万円に変えてください`・`説明の範囲を限定してください`・`もう少し広く説明してください`・
      `ターゲットキーワードを見出しに入れてください`・`対象読者は変えずに次を直してください`・引用の中だけの `「読者を法人に変えてください」→「読者を個人に変えてください」に変更して。`・
      `全体的に書き直してください`（読者の変更ではない）・`''`・`null`・`undefined`。
    - 規則が 1 つであること: `READER_CHANGE_PATTERNS` のすべての要素が、`RULES[0].patterns` に同じオブジェクトとして入っている（`includes`）。
      `isReaderChangeRequest` が `true` の上の例は、`classifyRevision` でも `full_regenerate` になる。
14. B のタイトル・要約（`regenerateTargeted`。モデルを差し替え、タイトル用の呼び出しには JSON `{"title":"更新後のタイトル","summary":"更新後の要約です。"}` を返す。
    本文の呼び出しには元の本文を返す。`sourceBlocks: { combined: '', figures: [] }`）:
    - 呼び出しは 1 回だけで、タイトル・要約は元のまま: `控除の対象になる金額を100万円に変えてください。`・`説明の範囲を限定してください。`・
      `もう少し広く説明してください。`・`ターゲットキーワードを見出しに入れてください。`・`対象者の要件を正しく直してください。`。
    - 2 回目（タイトル用の呼び出し）が起き、タイトルと要約が JSON の値になる: `タイトルも合わせて直してください。`・`要約も合わせて直してください。`・
      `読者を個人事業主全般に広げてください。`・`ターゲットを美容室オーナーに絞ってください。`。
15. 今の経路を保つ: #825 の原文は `title_only` / `frontmatter`。#840・#866 の原文は `factual_correction` / `targeted`。
    `1. 表を直してください\n2. 全体的に書き直してください` は `planRevisionSteps` で `fallback: true`（既存テスト 3 と同じ）。

## 追補の守る条件（テスト 12〜15 で確かめる）

12. 読者の変更は、記事の読者・ターゲットをはっきり言うときだけ全文書き直し。税の用語の「対象」、部分を指す語の後ろの「構成」「全体的に」など、否定された動詞では全文書き直しにしない。
13. タイトル・要約を AI に書き換えさせるのは、名指し（引用の外）か、A と同じ規則で読者の変更をはっきり求めたときだけ。
14. #825・#840・#866・#872・#820 の経路は変わらない。守る条件 1〜11 のテストはすべて通る。

## R11 既存テストの追従（`scripts/lib/__tests__/test-openai-models.js`）

R5 で `main` の呼び出しが `regenerateWithContentModel(existing, comment, { explicitFullRewrite: isExplicitFullRewrite(classification) })` になったため、
R6「日次は生成失敗を取り下げに記録せず0本…」の最後の確認
`assert(source.includes('regenerateWithContentModel(existing, comment)'));` が落ちる（main では通る）。
この 1 行だけを `assert(source.includes('regenerateWithContentModel(existing, comment, { explicitFullRewrite: isExplicitFullRewrite(classification) })'));` に変える
（差し戻しの全文生成を `main` が同じ引数で呼ぶことを確かめる意図はそのまま。弱めない）。ほかの行は変えない。ファイルの改行コード（CRLF）を保つ。

## 追補の最終報告に足すこと

- テスト 12〜15 の結果。`node scripts/lib/__tests__/test-revision-classifier.js`・`test-partial-revise.js`・`test-revise-multi-point.js` を含め、
  「最終報告の形」2 のテストを全部流した結果（PASS/FAIL の件数）。
- 仕様どおりに動かない例があれば、実装で無理に合わせず【要判断】として書く。
