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

---

# 追補 2（2027-01-02 夕）: PR #876 のレビュー指摘を直す（H1・H2・M1〜M6・L1）

レビュー（PR #876 のコメント。High 2・Medium 6・Low 1）の指摘は、同じ原因から来ている:
ゆるいパターンに、例外の一覧（部分を指す語・否定の言い方）を足し続けている。一覧は伸ばさず、規則を逆にする（部長の決定）。

**全文書き直しを選ぶのは、引用の外にある 1 つの文が、まるごと「記事全体の書き直し」か「記事の読者の変更」をはっきり頼む形のときだけ。
それ以外はすべて targeted。** targeted を誤って選んでも、オーナーがもう一度頼めば済む。全文書き直しを誤って選ぶと、文章が壊れる。

- 文の頭から見て、書き直しの語の前にあってよいのは、つなぎの語（そのうえで など）・お願いの前置き（お手数ですが など）・記事そのものを指す語（記事・この記事・本文・文章・全体・全文）だけ。
  ほかの名詞（この章を・表の・FAQ の・誤字がないか など）があれば、それは部分の話なので targeted。
- 文の終わりは依頼の形（〜して・〜してください・〜してほしい・〜してもらえませんか・〜をお願いします など）。
  説明・意見・理由・否定（〜しないで・〜しなくていい・〜は不要・〜してはいけません・〜必要なし）は依頼ではない。
  動詞の後ろに依頼の語尾「だけ」が続いて文が終わることを求めるので、否定の一覧は要らない。
- 文の単位は、句点（。．！!？?）・改行（助詞や読点で終わる行の改行は除く）・「ください」などの言い切りで区切ったもの。読点（、）では区切らない
  （「この章が長いので、全体的に書き直して」の後半だけを取り出すと、章の話が全文書き直しになるため）。
  例外として、読点の直後が「そのうえで・その上で・そして・それから・あわせて・併せて・さらに・加えて・最後に」なら、そこで区切る。
- 読者の変更: 目的語が 読者・対象読者・想定読者・読者層・ターゲット・ペルソナ・記事の対象 で、新しい値を言うならそれは人や事業者の種類（〜者・〜主・法人・オーナー など）。
  または「（記事を）〜向けの記事に／〜向けに書き直して」の形で、〜が人や事業者の種類。「読者を惹きつけるタイトルに変更」は当たらない。
- 同じ規則を、番号付きの経路の fallback（各指摘と前置きは `classifyRevision` で分類している）と、targeted 後のタイトル・要約の更新の「読者の変更」の判定に使う。

## R12 引用の範囲（`scripts/lib/revision-classifier.js`）— M2

- 新しい関数 `scanQuoteRanges(text)` を作る（export する）。引用の範囲 `[start, end)`（括弧を含む、いちばん外側のもの）の配列を返す。
  - 開き括弧 `「『“‘` と、対応する閉じ括弧 `」』”’`。入れ子は深さを数えて、いちばん外側の括弧の組を 1 つの範囲にする
    （`「この記事では、読者を「個人事業主」に限定して説明します。」` は全体で 1 つ）。
  - 半角の `"` は、開きと閉じを交互に数える（1 つ目が開き、2 つ目が閉じ…）。
  - 改行をまたいでよい。
  - **閉じていない開き括弧**は、そこから文字列の最後までを引用とみなす。
  - **対応する開き括弧が無い閉じ括弧**は、その前の範囲の終わり（無ければ文字列の先頭）からその閉じ括弧までを引用とみなす。
  - どちらも「疑わしいところは引用として扱う」ため。引用の中は全文書き直しの根拠にならないので、閉じ忘れが全文書き直しへの道を開かない。
- `matchesOutsideQuotes(re, text)` の引用の範囲を `scanQuoteRanges` に置き換える。ほかの挙動（重なる一致も見る・`re` を変えない）はそのまま。
- 新しい関数 `maskQuotes(text)` を作る（export する）。文字列の長さを変えずに、各引用の範囲（括弧を含む）を 1 種類の文字で塗りつぶした文字列を返す:
  - 引用の中身（いちばん外側の括弧を除き、内側の括弧の文字も除いて、前後の空白を取ったもの）が、下の `PERSON_PLAIN` の形にまるごと当たるとき（人や事業者の種類）は `\uE001`、
  - それ以外は `\uE000`。
  - 長さを変えないので、塗りつぶした文字列の位置は元の文字列の位置と同じ。

## R13 依頼の文の切り出し `requestClauses(comment)`（export する）— H1・H2・M1・M4

コメントの**元の文字列**（空白を正規化する前。改行を使うため）を受け取り、引用を `maskQuotes` で塗りつぶしてから、文の配列を返す。

1. 区切る場所:
   - 各 `。．！!？?` の直後。
   - 改行（`\r\n`・`\r`・`\n`）。ただし、改行の前の文字列（行末の空白を除く）が `を・は・が・に・で・の・と・へ・も・や・から・より・、・，・,` で終わるときは区切らない（「読者を\n法人に変えてください」は 1 つの文）。
   - `ください・下さい・お願いします・お願いいたします` の直後で、次の文字が `。．！!？?、，,` や空白でなく、
     続きが `と・って・という・とは・なんて・ませ・ね・よ・な` で始まらないとき（「全体的に書き直してください補足の説明です。」は「…ください」で区切る。
     「…してくださいとは言いません」は区切らない）。
   - 読点 `、，,`（と後ろの空白）の直後が `そのうえで・その上で・そして・それから・あわせて・併せて・さらに・加えて・最後に` のとき、その読点で区切る（読点は捨てる）。
2. 各文について: 行頭の箇条書きの記号・番号（`・･-－‐*＊•●○◦■□→` と、`1.`・`１．`・`1)`・`１）`・`1、`・`(1)`・`（１）`・`①`〜`⑳`）を取り除き、
   空白をすべて取り除き、末尾の `。．！!？?、，,` を取り除く。空になった文は捨てる。読点は文の中に残す。

## R14 全文書き直しと読者の変更の規則（`WHOLE_ARTICLE_PATTERNS`・`READER_CHANGE_PATTERNS` を置き換える）

- 下の部品で正規表現を組み立てる。**どれも `^…$` で、R13 の 1 つの文の全体に当たる**ものにする。
- `classifyRevision` の `full_regenerate` のルールの判定を、`matchesOutsideQuotes(re, text)` から
  「`requestClauses(comment)` のどれか 1 つの文に `re.test(文)` が当たる」に変える（`comment` は空白を正規化する前の元の文字列）。
  `reason` は今までどおり `パターン一致: ${re}`。`RULES[0].patterns` は `[...WHOLE_ARTICLE_PATTERNS, ...READER_CHANGE_PATTERNS]`（同じオブジェクト）のまま。
- `isReaderChangeRequest(comment)` は「`requestClauses(comment)` のどれかの文に `READER_CHANGE_PATTERNS` のどれかが当たる」を返す。禁止意図は見ない。
- 古い部品 `PART_BEFORE`・`NOT_NEGATED`・`CLAUSE` は消す（使わなくなる）。

部品（JavaScript の文字列。`new RegExp` で組み立てる。名前と中身はこのとおり。改善が必要なら下の「実装で迷ったら」に従う）:

```js
const SEP = '[、，,]?';
// 文頭に置いてよい、つなぎの語・お願いの前置き（くり返し可）
const LEAD = '(?:(?:そのうえで|その上で|そして|それから|あわせて|併せて|さらに|加えて|また|あと|それと|なお|次に|最後に|改めて|もう一度|一度|再度|やはり|やっぱり|ぜひ|是非|できれば|できたら|可能なら|可能であれば|今回は|お手数ですが|お手数をおかけしますが|恐れ入りますが|恐縮ですが|すみませんが|すみません|すいません|申し訳ありませんが|申し訳ありません|申し訳ないのですが)[、，,]?)*';
// 記事そのものを指す語
const ARTICLE = '(?:(?:この|本)?記事(?:全体|の全体|の本文)?|本文(?:全体)?|文章全体|文章|全文|全体)';
// 記事全体を表す副詞
const WHOLE_ADV = '(?:全体的に|全面的に|根本的に|抜本的に|最初から|ゼロから|一から|イチから|全部|すべて|全て|全文)';
const WHOLE_ADJ = '(?:全面的な|全体的な|根本的な|抜本的な)';
const AGAIN = '(?:もう一度|再度|改めて|一度)?';
const MANNER = '(?:(?:もっと|もう少し|少し)?(?:分かりやすく|わかりやすく|読みやすく|簡潔に|やさしく|易しく|丁寧に|具体的に))?';
const REWRITE_TE = '(?:書き直して|書きなおして|作り直して|作りなおして|書き換えて|書きかえて|リライトして|練り直して|考え直して|作成し直して|一新して)';
const REWRITE_NOUN = '(?:書き直し|作り直し|リライト|書き換え|練り直し)';
// て形の後ろに続く依頼の語尾（無くてもよい = 「〜して」で終わる）
const REQ = '(?:ください|下さい|くださいませ|くれ|ほしい|欲しい|ほしいです|欲しいです|ほしいと思います|欲しいと思います|もらえますか|もらえませんか|もらえる|もらえると(?:助かります|幸いです|嬉しいです|ありがたいです)|もらいたい|もらいたいです|いただけますか|いただけませんか|いただけると(?:助かります|幸いです|嬉しいです|ありがたいです)|いただきたい|いただきたいです|いただければ(?:と思います|幸いです)?|くれますか|くれませんか|もらってもいいですか|いただいてもいいですか|いただいてもよろしいですか)?';
// 名詞 ＋ お願いします
const ASK_NOUN = '(?:を|で)?お願い(?:します|いたします|できますか|できませんか|したいです)?';
// 人や事業者の種類（「の」「を」「は」「が」「も」「で」・読点を中に含まない。「〜の方」は可）
const PERSON_END = '(?:者|主|層|人|の方|様|さん|家|員|士|師|オーナー|法人|企業|会社|事業者|個人|全般|全体|以外|世代|シニア|学生|フリーランス|サラリーマン)';
const PERSON_PLAIN = `[^、，,。をはがもでの\\s]{0,16}?${PERSON_END}`;
const PERSON = `(?:\\uE001+|${PERSON_PLAIN})`;
const READER_OBJ = '(?:対象読者|想定読者|読者層|読者|ターゲット読者|ターゲット層|ターゲット|ペルソナ|記事の対象)';
const READER_VERB = '(?:広げて|広くして|変えて|変更して|限定して|絞って|絞り込んで|固定して|切り替えて)';
```

`WHOLE_ARTICLE_PATTERNS`（この順）:

```js
// W1a 副詞で記事全体を言う:「全体的に書き直して」「文章を全体的に書き直して」「全体的に、書き直して」「全体的に構成を見直して書き直して」
new RegExp(`^${LEAD}(?:${ARTICLE}(?:を|は|も)?${SEP})?${WHOLE_ADV}${SEP}${AGAIN}${MANNER}(?:(?:構成を)?見直して)?${REWRITE_TE}${REQ}$`),
// W1b 記事そのものを目的語にする:「記事全体を書き直して」「全文を書き直して」「本文を書き直して」
new RegExp(`^${LEAD}${ARTICLE}(?:を|は|も)${SEP}${AGAIN}${MANNER}(?:(?:構成を)?見直して)?${REWRITE_TE}${REQ}$`),
// W2a / W2b 名詞 ＋ お願いします:「全面的な書き直しをお願いします」「記事全体の書き直しをお願いします」
new RegExp(`^${LEAD}(?:${ARTICLE}の)?(?:${WHOLE_ADJ}|${WHOLE_ADV})${REWRITE_NOUN}${ASK_NOUN}$`),
new RegExp(`^${LEAD}${ARTICLE}の${REWRITE_NOUN}${ASK_NOUN}$`),
// W3 構成:「構成を見直して」「記事の構成を見直して」「全体的に構成を見直して書き直して」
new RegExp(`^${LEAD}(?:${ARTICLE}の?${SEP})?(?:${WHOLE_ADV}${SEP})?構成(?:を|から)${SEP}(?:変えて|見直して|練り直して|作り直して|組み直して|組み立て直して)(?:${REWRITE_TE})?${REQ}$`),
// W4 テーマ・方向性:「テーマを変えて」「記事の方向性を変えて」
new RegExp(`^${LEAD}(?:${ARTICLE}の)?(?:テーマ|方向性|趣旨|切り口)を${SEP}(?:変えて|変更して)${REQ}$`),
// W5 別のテーマ:「別のテーマで書いて」「別のテーマにして」
new RegExp(`^${LEAD}(?:${ARTICLE}を)?別のテーマ(?:で|に)${SEP}(?:書いて|書き直して|作り直して|作って|して|変えて)${REQ}$`),
// W6 根本的に見直す:「根本的に見直して」
new RegExp(`^${LEAD}(?:${ARTICLE}を)?(?:根本的に|抜本的に)${SEP}(?:見直して|変えて|考え直して)${REQ}$`),
```

`READER_CHANGE_PATTERNS`（この順）:

```js
// R1「ターゲットを美容室オーナーに絞って」「読者を「個人事業主全般」に広げて」「ターゲットを個人事業主から法人に変えて」「読者を変えて」
new RegExp(`^${LEAD}(?:${ARTICLE}の)?${READER_OBJ}(?:を|は)${SEP}(?:${PERSON}から${SEP})?(?:${PERSON}(?:に|へ)${SEP})?${READER_VERB}${REQ}$`),
// R2「ターゲットが広すぎるので絞って」（「ターゲットが広すぎます」だけは依頼でないので当たらない）
new RegExp(`^${LEAD}(?:${ARTICLE}の)?(?:ターゲット|ペルソナ|対象読者|想定読者|読者層|読者)が(?:広|狭)すぎる(?:ので|から|ため)${SEP}(?:もっと|もう少し|少し)?(?:絞って|絞り込んで|広げて|限定して)${REQ}$`),
// R3「法人向けの記事にして」
new RegExp(`^${LEAD}(?:${ARTICLE}を${SEP})?(?:広く|幅広く|一般的に)?${PERSON}向けの記事(?:に|へ)${SEP}(?:して|変えて|変更して|書き直して|作り直して)${REQ}$`),
// R4「記事を初心者向けに書き直して」「個人事業主全般向けに書き直して」「広く「個人事業主」向けに書き直して」
new RegExp(`^${LEAD}(?:${ARTICLE}(?:を|は)${SEP})?(?:${WHOLE_ADV}${SEP})?(?:広く|幅広く|一般的に)?${PERSON}向けに${SEP}(?:${REWRITE_TE}|変えて|変更して|して)${REQ}$`),
```

- 「全体的に見直して」だけ（書き直しの動詞が無い）は、全文書き直しにしない（校正の依頼と区別できないため。main では全文書き直しだった。targeted で十分）。
- 「テーマが違います」「記事のテーマが違います」「ターゲットが広すぎます」は、依頼の形でないので全文書き直しにしない（下の「既存テストの期待値を変えるもの」）。

## R15 タイトル・要約（M3・M6）

### R15a 「タイトル（要約）は変えないで／そのままで」は、タイトル・要約の変更の依頼として数えない（`revision-classifier.js`）— M6

- 新しい関数（内部用でよい）で、コメントを「小さい句」に分ける:
  引用を `maskQuotes` で塗りつぶしたうえで、`、，,。．！!？?` と改行、および `ので・ため・けど・けれど・けれども・ですが・ますが・のに` の直後で区切る。
  ただし、直前が `は・も・を・には・については・では` で終わる読点では区切らない（「タイトルは、変えないで」は 1 つの句）。
- 句から引用の塗りつぶし文字・空白・読点を取り除いたものが、次の `KEEP_FIELD` に当たれば「タイトル・要約をそのままにする句」:
  ```js
  const KEEP_FIELD = [
    /(?:タイトル|題名|要約|サマリー)(?:だけ|自体)?(?:は|を|も|については|には)?(?:そのまま|一切|絶対に?|全く|今のまま)?(?:変え|変更|変わ|いじ|触|直さ|修正|見直さ)[^。]{0,6}?(?:ないで|ずに|せず|ません(?!か)|ないよう|なくて|ない(?![かの？?]|でしょうか|ですか))/,
    /(?:タイトル|題名|要約|サマリー)(?:だけ|自体)?(?:は|も)(?:そのまま|今のまま|このまま|現状のまま)/,
  ];
  ```
  1 本目は `planRevisionSteps` の「タイトル全体を変えない」判定と同じ形（「タイトルは大きく変えずに」「タイトルの「完全ガイド」は変えずに」「タイトルの意味は変えずに」は当たらない。タイトルの一部・程度だけを保つ依頼は、今までどおりタイトルの変更の依頼）。
- `classifyRevision` の `title_only` のルールは、「そのままにする句」を空白で塗りつぶした文字列（長さは同じ）に対して `patterns` を判定する。
  `notPatterns`（`BODY_EDIT_PATTERNS`）の判定と、ほかのルールは元の文字列のまま。
  これで「タイトルは変えないで、「A社の例です。」→「B社の例です。」に変更して。」は title_only にならず、本文の置き換えが targeted で実行される。#825 は title_only のまま。

### R15b targeted 後のタイトル・要約の更新は、別々に判定する（`generate-draft.js` の `maybeUpdateTitleForTargeted`）— M3

- 新しい関数 `frontmatterChangeRequest(comment)` を `revision-classifier.js` に作り export する。戻り値 `{ title, summary, readerChange }`（どれも真偽値）:
  - R15a の小さい句から「そのままにする句」を除いた残りで判定する。
  - `title`: どれかの句に、次の `TITLE_CHANGE` が当たる（タイトルの名指し ＋ 30 字以内の変更の語、否定が続かない）。
  - `summary`: どれかの句に `SUMMARY_CHANGE` が当たる。「要約すると」「要約して」のような動詞の「要約」は数えない。
  - `readerChange`: `isReaderChangeRequest(comment)`。
  ```js
  const FM_CHANGE = '(?:変え|変更|直(?!接)|修正|付け直|つけ直|付けて|つけて|見直|改め|調整|短く|長く|簡潔に|自然に|分かりやすく|わかりやすく|硬い|かたい|不自然|長い|分かりにくい|わかりにくい|リネーム|差し替|入れ替|反映|入れて|加えて|含めて|外して|削って|削除|消して|に(?:して|する|しましょう))';
  const FM_NOT_NEGATED = '(?![^、，,。]{0,6}?(?:ないで|ずに|せず|ません(?!か)|ないよう|なくて|なくても|なくていい|不要|必要はな|必要ない|ない(?![かの？?]|でしょうか|ですか)))';
  const TITLE_CHANGE = new RegExp(`(?:タイトル|題名)[^、，,。]{0,30}?${FM_CHANGE}${FM_NOT_NEGATED}`);
  const SUMMARY_CHANGE = new RegExp(`(?:要約|サマリー|summary|メタ説明|メタディスクリプション|(?:メタ|meta)\\s?description)(?!する|すると|すれば|して|した|しま)[^、，,。]{0,30}?${FM_CHANGE}${FM_NOT_NEGATED}`, 'i');
  ```
- `maybeUpdateTitleForTargeted`:
  - `const req = frontmatterChangeRequest(comment); const wantTitle = req.title || req.readerChange; const wantSummary = req.summary || req.readerChange;`
  - 両方 false なら、AI を呼ばずに `content` をそのまま返す。
  - プロンプトに、変えてよい項目（タイトルだけ／要約だけ／タイトルと要約）と、
    「差し戻しコメントで変更を求められていない項目は、現在の値をそのまま返してください。」を入れる。user の `JSON形式で {"title"` の文字列はそのまま残す（テストが使う）。
  - AI の返事は、`wantTitle` のときだけ `parsed.title` を、`wantSummary` のときだけ `parsed.summary` を反映する（AI がもう片方を変えても捨てる）。JSON でない返事の扱い（1 行をタイトルにする）は `wantTitle` のときだけ。
  - `matchesOutsideQuotes` を `generate-draft.js` で使わなくなったら、require から外す。

## R16 targeted で本文が変わらないときの警告（`generate-draft.js`）— M5

- `regenerateTargeted` のオプションに `warnIfUnchanged = false` を足す。`true` のときだけ、短縮ガードを通ったあと（`rebuildWithBody` の前）に次を調べる:
  - `norm = s => String(s).replace(/\s+/g, ' ').trim()`、`sanitized = sanitizeBannedPhrases(body)`。`norm(revised) === norm(sanitized)` なら「本文が変わらなかった」。
  - そのとき、`sanitized !== body` なら `rebuildWithBodyAndWarning(existingContent, sanitized, comment + '\n\n【自動反映は一部のみ】禁止表現の自動置換だけ適用しました（LLM が本文を変更せずに返したため）。その他のご指示は手動でご確認ください。')`、
    そうでなければ `rebuildWithBodyAndWarning(existingContent, body, comment + '\n\n【自動再生成の警告】このコメントを自動で本文に反映できませんでした（LLM が本文を変更せずに返したため）。手動で該当箇所を直すか、コメントを具体化して再度お試しください。')` を返す。
    タイトル・要約の更新（`maybeUpdateTitleForTargeted`）は呼ばない。
  - これは短縮ガードの失敗のときと同じ仕組み（`needs_revision` ＋ `review_comment` の警告）。新しい状態・欄は作らない。
- `regenerateSection` のオプションにも `warnIfUnchanged = false` を足し、対象セクションが見つからず `regenerateTargeted` に切り替えるときに渡す。
- `main` の単独の差し戻しの呼び出しだけ `true` にする:
  `regenerateSection(existing, comment, classification, { warnIfUnchanged: true })`・`regenerateTargeted(existing, comment, { warnIfUnchanged: true })`。
- 番号付きの経路（`regenerateMultiPoint`。自分で「出力が入力と同じ」を判定している）と更新記事の経路（`freshness-refresh.js`。本文に変更が無いことを `no_change` として扱う）は `false` のまま（既定）。挙動を変えない。

## R17 プロンプトの文言（`scripts/lib/partial-revise.js`）— L1

- `buildSectionPrompt` の system の「差し戻しコメントに沿って改善します」→「差し戻しコメントに沿って修正します」。
  差し替えの user の 1 行目「以下の記事セクションを、差し戻しコメントに沿って改善してください。」→「…沿って修正してください。」。
- 末尾の `穏当な「です・ます」調。誇大表現禁止。` を、差し替えの `buildSectionPrompt`・`buildTargetedPrompt`・`buildTargetedPromptRetry` の 3 か所だけ
  `書き換える箇所は穏当な「です・ます」調にする。誇大表現禁止。` にする（新セクション追加の方は、全部が新しい文章なので変えない）。
- ほかの文言（`KEEP_UNCHANGED_RULE`、【絶対に守る制約】など）は変えない。

## R18 テスト（`scripts/lib/__tests__/test-revision-scope.js` に足す。本物の AI は呼ばない）

16. **レビューの例の表**（1 行 = コメント・期待する経路・必要ならタイトル／要約の呼び出し）。`classifyRevision` の結果と `isExplicitFullRewrite` を確かめる。
    「full」= `full_regenerate` / `full` かつ `isExplicitFullRewrite` が true。「full でない」= `type !== 'full_regenerate'` かつ `scope !== 'full'`。
    - full でない（H1。main では title_only か targeted か full）:
      `読者を惹きつけるタイトルに変更してください。`（さらに `title_only` / `frontmatter`）・`ターゲットを意識した見出しに変えてください。`・`ペルソナを意識した言い回しに変更して。`・
      `初心者向けの記事にしては専門用語が多いので、「課税標準額」を「税金を計算するもとになる金額」に言い換えてください。`・
      `読者を不安にさせない表現に変えてください。`・`読者を誤解させない書き方に変えてください。`・`読者を迷わせない順番に変えて。`。
      これらは `isReaderChangeRequest` も false。
    - full でない（H2）:
      `全部書き直さなくていいので、次の2文だけ直してください。「A社の例です。」→「B社の例です。」`・
      `全体的に書き直しはしないで、「1,000万円という1本の線です。」→「1,000万円を超えるか超えないかです。」に変更して。`・
      `全体的に書き直しは不要です。「課税売上高」→「課税売上高（税抜き）」に変えて。`・`一から作り直さなくて大丈夫です。数字だけ「800,000」→「80万」に変えてください。`・
      `構成を変えなくていいので、この段落の言い回しだけ直してください。`・`構成を変えてはいけません。「A」→「B」だけ直して。`・`構成を変える必要なし。「A」→「B」に変更して。`。
      番号付き: `1. 全部書き直さなくていいので、「A社の例です。」→「B社の例です。」に変えて。\n2. 「C社の例です。」→「D社の例です。」に変えて。` は `planRevisionSteps` で `fallback: false`、コメント全体の `classifyRevision` も full でない。
    - full（H2 の丁寧な依頼）: `全体的に書き直してもらえませんか。`・`全体的に書き直してほしいです。`。
    - full でない（M1）: `この文の構成を変えて、結論を先に書いてください。`・`この説明の構成を見直して、要件を箇条書きにしてください。`・`FAQの構成を変えて、質問を3つにしてください。`・
      `この説明を全体的に見直して、もう少し短くしてください。`・`具体例を全体的に見直してください。金額が古いです。`・`誤字がないか全体的に見直してください。`・
      `この段落は記事のテーマが違うので削除してください。`・`ここは記事の趣旨が違うので削除してください。`・
      `この部分は別のテーマで書いた記事があるので、そちらに任せて削除してください。`・`この内容は別のテーマでしっかり説明しているので削除してください。`。
    - full でない（M2。`isReaderChangeRequest` も false）:
      `「この記事では、読者を「個人事業主」に限定して説明します。」→「この記事では、個人事業主の方向けに説明します。」に変更して。`・
      `"構成を変えると分かりやすくなります。"→"順番を変えると分かりやすくなります。"に変更して。`・
      `“構成を変えると分かりやすくなります。”→“順番を変えると分かりやすくなります。”に変更して。`・
      閉じていない引用 `「A社の例です。」→「B社の例です。」に変更して。「全体的に書き直してください`・開き括弧の無い閉じ括弧 `全体的に書き直してください」→「B社の例です。」に変更して。`。
    - full（M4）: `記事全体を書き直してください。`・`全面的に書き直してください。`・`全文を書き直してください。`・`最初から書き直してください。`・`ゼロから書き直してください。`・
      `全体的に書き換えてください。`・`全体的にリライトしてください。`・`全体的に、書き直してください。`。
    - full でない（部長の決定）: `ターゲットが広すぎます`・`ペルソナが狭すぎる`（`isReaderChangeRequest` も false）。
    - M6: `タイトルは変えないで、「A社の例です。」→「B社の例です。」に変更して。`・`タイトルはそのままで、「A社の例です。」→「B社の例です。」に変更して。`・
      `「A社の例です。」→「B社の例です。」に変更して。タイトルは変えないでください。` はどれも `factual_correction` / `targeted`（title_only にならない）。
      #825 の原文は `title_only` / `frontmatter` のまま。
17. `scanQuoteRanges`・`maskQuotes` 単体: 入れ子の「」が外側 1 つの範囲になる・`"…"`・`“…”`・`‘…’` も範囲になる・閉じていない開き括弧は最後まで・開き括弧の無い閉じ括弧は先頭から・
    `maskQuotes` の長さが元と同じ・人の種類の引用（`「個人事業主全般」`）は `\uE001`、それ以外は `\uE000`。
    `matchesOutsideQuotes` は入れ子の引用の中だけの一致で false。
18. `requestClauses` 単体: 句点・改行・「ください」の直後で区切る／「読者を\n法人に変えてください」は 1 つ／「そのうえで」の前の読点で区切る／箇条書きの記号と番号を取る／引用は塗りつぶされている。
19. タイトル・要約（`regenerateTargeted`。モデルを差し替え。タイトル用の呼び出しには `{"title":"更新後のタイトル","summary":"更新後の要約です。"}` を返す）:
    - `タイトルも合わせて直してください。` → 2 回。タイトルだけ更新、要約は元のまま。
    - `要約も合わせて直してください。` → 2 回。要約だけ更新、タイトルは元のまま。
    - `読者を個人事業主全般に広げてください。` → 2 回。両方更新。
    - 1 回だけ（タイトル・要約とも元のまま）: `タイトルに2025年とありますが、本文の年度が2024年のままなので本文を2025年に直してください。`・
      `要約すると、この段落は冗長なので半分にしてください。`・`タイトルは変えないで、「A社の例です。」→「B社の例です。」に変更して。`・
      `タイトルはそのままで、語尾を丁寧にしてください。`・`ターゲットが広すぎます`。
    - タイトル用の呼び出しのプロンプトに「変更を求められていない項目は、現在の値をそのまま返してください」がある。
    - `frontmatterChangeRequest` 単体でも、上の例の `title`・`summary` が期待どおり。
20. M5（`regenerateTargeted`。モデルは元の本文をそのまま返す）:
    - `warnIfUnchanged: true`: 呼び出しは 1 回（タイトル用の呼び出しなし。コメントに `タイトルも合わせて直してください。` を含めても）、本文は元のまま、
      `review_status` が `needs_revision`、`review_comment` に `【自動再生成の警告】` と `本文を変更せずに返した`。
    - `warnIfUnchanged: true` で、元の本文に禁止表現（`読後`）があり、モデルが同じ本文を返す: `review_comment` に `【自動反映は一部のみ】`、本文は禁止表現を置き換えたもの、`needs_revision`。
    - `warnIfUnchanged: true` でも、モデルが 1 か所変えた本文を返せば `draft`（今までどおり）。
    - オプション無し（既定）: 元の本文をそのまま返しても `draft`（番号付き・更新記事の経路の挙動を変えていないこと）。
    - `regenerateSection`（`warnIfUnchanged: true`、対象セクションが見つからない分類）→ targeted に切り替わり、同じ警告になる。
    - `generate-draft.js` の本文に `regenerateTargeted(existing, comment, { warnIfUnchanged: true })` と
      `regenerateSection(existing, comment, classification, { warnIfUnchanged: true })` がある（`main` が単独の差し戻しで警告を有効にしていることの確認）。
21. L1: `buildTargetedPrompt`・`buildTargetedPromptRetry`・`buildSectionPrompt`（差し替え）の system と user に `改善` が無く、`書き換える箇所は穏当な「です・ます」調にする。` がある。
    `KEEP_UNCHANGED_RULE` は残っている（テスト 6 のまま）。
22. 今の経路を保つ: #872・#820 は `factual_correction` / `targeted`、#825 は `title_only` / `frontmatter`、#840・#866 は `factual_correction` / `targeted`（テスト 1・15 のまま通ること）。

## 既存テストの期待値を変えるもの（理由つき。ほかは変えない）

- `test-revision-scope.js` テスト 12 の「full」の一覧から `記事のテーマが違います`・`テーマが違います。` を外し、「full でない」の一覧に移す。
  理由: 依頼ではなく指摘（意見）なので、新しい規則では全文書き直しにしない。targeted になり、本文が変わらなければ R16 の警告でオーナーに知らせる。
- `test-revision-scope.js` テスト 13 の true の一覧から `ターゲットが広すぎます` を外し、false の一覧に移す（テスト 13 の後半「true の例は classifyRevision でも full」も、この例を含めない）。
  理由: 部長の決定（意見だけで依頼がないものは targeted）。
- `test-revision-scope.js` テスト 14: `タイトルも合わせて直してください。` は「タイトルだけ更新・要約は元のまま」、`要約も合わせて直してください。` は「要約だけ更新・タイトルは元のまま」に変える。
  理由: M3。コメントが名指しした方だけを変える。以前の期待値（両方とも変わる）は誤った挙動を正しいものとして固定していた。
- ほかの既存テスト（`test-revision-classifier.js`・`test-partial-revise.js`・`test-revise-multi-point.js`・`test-freshness-refresh.js` など）は変えない。落ちたら実装を直す。
  仕様の変更でどうしても落ちる場合は、変えずに【要判断】として報告する。

## 実装で迷ったら

- 表の期待どおりにならない例があるとき、部品を直してよいのは「原則を保ったまま、全文書き直しに**ならない**方へ」直すときだけ
  （依頼の形・記事全体の語・人の種類の条件をゆるめない）。どう直したかを、直した部品ごとに報告する。
- 全文書き直しに**する**方へ直さないと表の「full」の例が通らないときは、部品を広げずに【要判断】として報告する。
- title_only 以下のルール（`RULES[1]` 以降の正規表現）・`BODY_EDIT_PATTERNS`・`detectDenyIntent`・`splitRevisionPoints`・`extractSectionHint`・`isExplicitFullRewrite`・
  `planRevisionSteps` は変えない。

## 変えてはいけないもの（追補 2）

- 上の「変えてはいけないもの」はすべてそのまま。事実照合・`CONTENT_MODEL`・承認の流れ・`.github/workflows/`・変数・権限・秘密・依存関係・関門。
- 変えてよいファイルは `scripts/lib/revision-classifier.js`・`scripts/lib/partial-revise.js`・`scripts/generate-draft.js`・`scripts/lib/__tests__/test-revision-scope.js` の 4 つだけ。
- 既存ファイルの改行コードを保つ（作業ツリーで `revision-classifier.js`・`partial-revise.js`・`generate-draft.js` は CRLF、`test-revision-scope.js` は LF）。
