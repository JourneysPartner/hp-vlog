あなたはこのリポジトリ（hp-vlog、税理士事務所サイトの生成元）の実装担当です。背景と方針は `docs/codex-tasks/nta-crawl-accepted-removals/README.md` にあります。最初に読んでください。

今回の作業は、通達の取り込み（`scripts/crawl-nta-tsutatsu.js`）で、国税庁の改正で消えたことを確認済みの番号だけを、チェックイン済みの一覧で受け入れる仕組みと、その試験です。**安全側の判定（fail closed）を弱めない**ことが最優先です（リスク High）。

## 変えてよいファイル

| ファイル | 内容 |
|---|---|
| `scripts/lib/tsutatsu-accepted-removals.js`（新規） | 一覧の読み込みと形の検査 |
| `scripts/crawl-nta-tsutatsu.js` | `main()` での一覧の読み込みと、番号の消失の判定・ログ |
| `scripts/lib/__tests__/test-tsutatsu-accepted-removals.js`（新規） | 試験 |

これ以外は変えないでください。特に次は**変更禁止**です。

- `scripts/lib/tsutatsu-accepted-removals.json`（一覧の中身。Claude が国税庁の一次資料で確認して書いた。項目の追加・削除・書き換えをしない）
- `.github/workflows/`（Notify の `if:` は Claude が変更済み。試験で読むだけ）
- `data/`、`docs/codex-tasks/*/fixtures/`、`package.json`、`package-lock.json`、既存の試験ファイル
- 取得（`fetchShiftJis`・`crawlCircular`）と解析（`scripts/lib/tsutatsu-parser.js`）

既存の試験の期待を変えないと通らない場合は、変えずに止めて、その理由を報告してください。

## 守ること（安全の条件）

- S1 一覧は通達のキー（`shohi`・`hojin` など）ごとに分かれ、照合は**その通達の一覧との文字列の完全一致だけ**。`Map.prototype.has` などで比べ、前方一致・部分一致・ワイルドカード・正規表現・全角半角の正規化・前後の空白の除去・Unicode 正規化はしない。
- S2 一覧にある番号は、**その通達で**消えたときだけ受け入れる。別の通達の一覧にある番号は効かない（例: `8-2-9` は shohi だけ。hojin で `8-2-9` が消えたら今と同じく失敗）。
- S3 一覧に無い番号が 1 つでも消えたら、今と同じく既存のカタログをバイト単位でそのまま残し（`<key>.json`・`<key>.index.json`・`index.json` を書かない）、`totalErrors` を増やし、終了コード 1・`GITHUB_OUTPUT` の `errors` が 1 以上になる。一覧の番号と一覧に無い番号が混ざっていても同じ。
- S4 一覧の形が崩れていたら、何も受け入れずに失敗させる。具体的には `main()` の最初（目次や節ページの取得・出力先フォルダーの作成より前）で例外を投げ、`main()` を reject する（CLI では既存の `main().catch` が終了コード 1 にする）。取得を 1 回もせず、カタログのファイルを書かず、`GITHUB_OUTPUT` に `errors=0` を書かない。
- S5 件数の判定（`count(byNo) < count(previous) - acceptedCount`）は残す。一覧で受け入れた番号の分は、その番号の前回の項目数（配列なら長さ、そうでなければ 1）だけ `acceptedCount` に足す。コメントの中だった番号（`removedComments`）と同じ番号を二重に数えない。
- S6 一覧に無い通達・一覧が空の通達・番号が消えていない通達の動きは、今とまったく同じ（コメントの中だった番号の扱い・ログ・出力を含む）。
- S7 一覧のファイルの場所は固定（`scripts/lib/tsutatsu-accepted-removals.json`）。環境変数やコマンドの引数で差し替えられるようにしない。試験では `main()` の引数で一覧の中身（JSON を読んだ後のオブジェクト）を渡せるようにする。

## 実装の指定

### `scripts/lib/tsutatsu-accepted-removals.js`

```js
const DEFAULT_PATH = path.join(__dirname, 'tsutatsu-accepted-removals.json');
function parseAcceptedRemovals(raw, knownCatalogs) { … }   // → Map<通達のキー, Map<番号, 項目>>（凍結）
function loadAcceptedRemovals({ file = DEFAULT_PATH, knownCatalogs } = {}) { … }
module.exports = { DEFAULT_PATH, parseAcceptedRemovals, loadAcceptedRemovals };
```

`parseAcceptedRemovals` は次のどれか 1 つでも当てはまれば `Error` を投げる（メッセージは日本語で、`removals.shohi[0].no` のように場所を含める）。

- `knownCatalogs` が空でない文字列の配列でない
- `raw` が普通のオブジェクトでない（`null`・配列・文字列・数値など）
- `raw` に `description`（任意。あれば文字列）と `removals`（必須）以外のキーがある
- `removals` が普通のオブジェクトでない
- `removals` のキーが `knownCatalogs` に無い（`__proto__`・`constructor` などを含む。`Object.keys` で見る）
- 通達ごとの値が配列でない（空の配列は可）
- 項目が普通のオブジェクトでない、またはキーが `no`・`page_url`・`amended_by`・`amendment_url`・`note`・`confirmed_on` の 6 つちょうどでない（不足も余分も不可）
- `no` が文字列でない、空、空白文字（全角空白を含む）を含む、または `* ? [ ] { } ( ) | ^ $ \ +` のどれかを含む
- `page_url`・`amendment_url` が `https:` で、ホスト名が `www.nta.go.jp` の URL でない（`new URL` で確かめる）
- `amended_by`・`note` が文字列でない、または空白だけ
- `confirmed_on` が `YYYY-MM-DD` の形でない
- 同じ通達の中で `no` が重複している

`loadAcceptedRemovals` はファイルを UTF-8 で読み、`JSON.parse` して `parseAcceptedRemovals` に渡す。読めない・JSON として壊れている場合も `Error` を投げる。

### `scripts/crawl-nta-tsutatsu.js`

- `main({ outDir = OUT_DIR, fetchPage, pause, acceptedRemovals } = {})` とし、`main()` の最初で
  `acceptedRemovals === undefined` なら `loadAcceptedRemovals({ knownCatalogs: Object.keys(CIRCULARS) })`、
  そうでなければ `parseAcceptedRemovals(acceptedRemovals, Object.keys(CIRCULARS))` を呼ぶ（`null` を渡したら検査で失敗すること）。例外は握りつぶさない。
- 消えた番号の判定（今の 233〜249 行あたり）を次のようにする。
  - その通達の一覧 = 読んだ Map から `key` で取り出したもの（無ければ空）
  - `acceptedLost` = `lost` のうち、その通達の一覧にあり、`removedComments` に無い番号
  - `acceptedCount` = コメントの中だった件数（今のまま）＋ `acceptedLost` の前回の項目数
  - `unexpectedLost` = `lost` のうち、`removedComments` にも、その通達の一覧にも無い番号
  - 保持の条件は今と同じ形: `count(byNo) < count(previous) - acceptedCount || unexpectedLost.length`
- ログ（文言だけの変更。任意 Low の項目）:
  - 保持するとき: `  ${key}: 番号の消失または項目の減少（${count(previous)} → ${count(byNo)}）のため既存のカタログを保持します`
  - 消えた番号の行は今の `    消えた番号: ${no}` を残し、一覧にある番号だけ末尾に `（受け入れ一覧にあり）` を付ける（既存の試験は `消えた番号: ${no}` を含むかで見ている）
  - 取り込んだとき: カタログを書いた後に、`acceptedLost` の番号ごとに `    受け入れ一覧で認めた番号の消失: ${no}（${項目.amended_by}）`
- `GITHUB_OUTPUT` に新しい出力は足さない。`module.exports` に足すものは不要（試験は lib を直接読む）。

## 試験（`scripts/lib/__tests__/test-tsutatsu-accepted-removals.js`）

書き方は `scripts/lib/__tests__/test-tsutatsu-comments.js` に合わせる（`async function test(label, fn)`、成功・失敗の数、最後に `結果: N 成功、M 失敗`、失敗があれば `process.exitCode = 1`）。ネットワークは使わず、取得は偽の関数（`fetchPage`）、待ちは `pause: async () => {}`、出力先は `fs.mkdtempSync(path.join(os.tmpdir(), …))` の一時フォルダーで、最後に消す。`process.argv`・`process.exitCode`・`process.env.GITHUB_OUTPUT`・`console.*` は試験ごとに元に戻す。

`main()` を通す試験は `--only shohi` / `--only hojin` で動かす。目次の偽の HTML には `https://www.nta.go.jp/law/tsutatsu/kihon/<key>/…/xx.htm` 形式のリンクを置き（`scripts/lib/tsutatsu-parser.js` の `parseIndexPage` を読んで、拾われる形にする）、節ページの偽の HTML は `<h2>（見出し）</h2><p><strong>番号</strong>本文</p>` を並べたもの（`classifyTsutatsuPage` で `provisions` になることを確かめる）。前回のカタログは `{ provisions: { 番号: { no, title, body, url, section } } }`。

最低限、次を入れてください（番号は例。意図が同じなら変えてよい）。

| # | 内容 | 期待 |
|---|---|---|
| T1 | 実際の一覧ファイルを `loadAcceptedRemovals({ knownCatalogs: Object.keys(C.CIRCULARS) })` で読む | 読める。中身はちょうど shohi: `8-2-9`・`8-3-5`、hojin: `18-2-5の7`・`20-10-1` の 4 件だけ。各項目の URL が `https://www.nta.go.jp/`、`amended_by` が空でない |
| T2 | 形の崩れた一覧（上の検査の各条件を 1 つずつ。少なくとも: `null`、配列、`removals` 無し、余分な最上位キー、`removals` が配列、知らない通達のキー（`unknown`・`__proto__`）、値が配列でない、項目が文字列、`no` 無し、`no` が空・前後に空白・全角空白・`*`・`?`・`^`・`[`、`no` が数値、余分なキー、`page_url` が `http://`・別ホスト・URL でない、`amended_by` が空白だけ、`confirmed_on` の形が違う、同じ通達で `no` が重複） | どれも `parseAcceptedRemovals` が投げる |
| T3 | 存在しないファイル・壊れた JSON のファイル（一時フォルダーに作る）を `loadAcceptedRemovals` で読む | 投げる |
| T4 | shohi: 一覧の `8-2-9`・`8-3-5` だけが消え、他は同じ（新しい番号の追加があってもよい） | 取り込む。終了コード 0、`errors=0`、新しいカタログに 2 番号が無い、「受け入れ一覧で認めた番号の消失: 8-2-9」のログ |
| T5 | hojin: 一覧の `18-2-5の7`・`20-10-1` が消え、件数は増える | 取り込む（T4 と同じ確認） |
| T6 | shohi: 一覧に無い番号（例 `8-2-7`）だけが消える | 保持（3 ファイルをバイト単位で比べる）、終了コード 1、`errors=` が 1 以上、`消えた番号: 8-2-7` |
| T7 | shohi: 一覧の `8-2-9` と一覧に無い `8-2-7` が両方消える | T6 と同じく失敗・保持 |
| T8 | hojin: `8-2-9` が消える（shohi の一覧の番号）／ shohi: `20-10-1` が消える（hojin の一覧の番号） | どちらも失敗・保持 |
| T9 | 完全一致の確認: shohi で `8-2-90`、`8-2`、`8-2-9の2`、全角の `８-2-9` が消える（一覧は実物のまま） | どれも失敗・保持 |
| T10 | `main({ acceptedRemovals: 形の崩れた一覧 })`（少なくとも知らない通達のキー、`no` に `*`、`null`） | `main()` が reject する。偽の取得関数が 1 回も呼ばれない。一時フォルダーの既存ファイルが変わらない。`GITHUB_OUTPUT` が無い、または `errors=0` を含まない |
| T11 | `main({ acceptedRemovals: { removals: { hojin: [8-2-9 の項目] } } })` で shohi の `8-2-9` が消える | 失敗・保持（一覧は通達ごと） |
| T12 | `main({ acceptedRemovals: { removals: { shohi: [] } } })` で shohi の `8-2-9` が消える | 失敗・保持（一覧が空なら今と同じ） |
| T13 | コメントの中だった番号と一覧の番号が同じとき（前回の本文に `<!--` を含む `8-2-9` が消える） | 取り込む。`comment_removed=1`、二重に数えない（件数の判定が今と同じに働く） |
| T14 | ワークフロー `.github/workflows/crawl-nta-tsutatsu.yml` を `js-yaml` で読む（`test-masters-workflow.js` と同じ方法） | Notify の `if` がちょうど `${{ !cancelled() && (failure() \|\| steps.changes.outputs.changed == 'true' \|\| steps.crawl.outputs.errors != '0') }}`。Notify の `env` のキーと値が `CRAWL_PROVISIONS: ${{ steps.crawl.outputs.provisions }}`・`CRAWL_ERRORS: ${{ steps.crawl.outputs.errors }}`・`NETLIFY_NOTIFY_URL: ${{ vars.NETLIFY_NOTIFY_URL }}`・`NOTIFY_WEBHOOK_SECRET: ${{ secrets.NOTIFY_WEBHOOK_SECRET }}` の 4 つちょうど。`run` に `${{` が無く、`--event "tsutatsu_catalog_updated"` と `--comment "収録 ${CRAWL_PROVISIONS} 条 / 取得エラー ${CRAWL_ERRORS} 件"` を含む。Open PR の `if` は `steps.changes.outputs.changed == 'true'` のまま。Crawl・Verify catalog・Detect change に `if` が無い。Notify が最後のステップ |

（表の `\|` は Markdown のための書き方です。実際の文字列は `||` です。）

## 完了時に実行して結果を報告するもの（すべて `sbx` を通す）

```
sbx node scripts/lib/__tests__/test-tsutatsu-accepted-removals.js
sbx node scripts/lib/__tests__/test-tsutatsu-crawl-fixes.js
sbx node scripts/lib/__tests__/test-tsutatsu-comments.js
sbx node scripts/lib/__tests__/test-tsutatsu.js
sbx node scripts/lib/__tests__/test-workflow-change-detection.js
sbx node scripts/lib/__tests__/test-masters-workflow.js
git status --short
git diff --stat
```

子プロセスを起動する試験が sandbox の制限（EPERM など）で落ちる場合は、落ちた試験名だけ報告してください。

## 進め方

- コミット・push・パッケージの追加をしない。ネットワークを使わない。
- 作業用のファイルはリポジトリの外（OS の一時フォルダー）に置き、リポジトリに残さない。
- ファイルは UTF-8・LF で書く。コード中の説明コメント・ログ・最終報告は日本語。
- 秘密やキーの形をした文字列を、試験用の偽物でも書かない（ビルドの秘密検査で落ちる）。

## 最終報告（日本語）

go-job の形（結果・変更したファイル・実行した確認・止まった操作・残っている問題）に加えて、次を書いてください。

1. S1〜S7 のそれぞれを、どのコードのどの行で守っているか
2. T1〜T14 のそれぞれの試験名と結果
3. 既存の試験の結果（成功・失敗の数）
4. 【要判断】【要確認】として残した点
