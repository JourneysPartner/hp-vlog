あなたはこのリポジトリ（hp-vlog）の実装担当です。`docs/codex-tasks/nta-crawl-accepted-removals/README.md` と `PROMPT.md` を先に読んでください。今回は PROMPT.md の作業（コミット 5784517ee）への手直し 2 点だけです。リスクは High（安全側の判定）です。

## 変えてよいファイル

- `scripts/lib/tsutatsu-accepted-removals.js`
- `scripts/lib/__tests__/test-tsutatsu-accepted-removals.js`

これ以外（`scripts/crawl-nta-tsutatsu.js`、一覧の JSON、`package.json`、ワークフロー、`data/`、既存の試験）は変えないでください。

## 1. 一覧の Map の「凍結」をやめて、普通の Map にする

`frozenMap()`（`set`・`delete`・`clear` を上書きして `Object.freeze` する関数）を削除し、`parseAcceptedRemovals` は普通の `Map<通達のキー, Map<番号, 項目>>` を返すようにしてください。

- 理由: 一覧は `main()` の中で 1 回だけ作り、外に渡さないので、書き換えを防ぐ仕組みは要りません。上書きは `Map.prototype.set.call(map, …)` で回避でき、守れていない約束をコードに書くことになります。レビューで確かめやすい、いちばん簡単な形にします。PROMPT.md の「（凍結）」はこの指示で取り消します。
- 項目は今のまま `Object.freeze({ ...item })` で写しを凍結してよい（これは簡単で確かめやすいので残す）。
- 試験 T1 から `Object.isFrozen(map)…` と `map.set(…)` が投げることの確認の 2 行を消してください。ほかの確認（キーがちょうど 4 件など）はそのまま。
- 検査（形の崩れで投げる条件）は 1 つも弱めないこと。

## 2. 二重計上をしないことを、区別できる形で試験する（T15 を追加）

T13 は「コメントの中だった番号と一覧の番号が同じでも取り込む」ことは確かめますが、二重に数えても同じ結果になるため、二重計上の防止を証明していません。件数の判定が効く `hyoka`（同じ番号の別項目を配列で持つ通達）で、次の試験を足してください。`main()` に `acceptedRemovals: { removals: { hyoka: [<番号 11 の項目>] } }` を渡し、`--only hyoka` で動かします。偽のページの作り方は `scripts/lib/__tests__/test-tsutatsu-crawl-fixes.js` の `importCase`（hyoka の目次・節ページ）を参考にし、`P.classifyTsutatsuPage(..., { circular: 'hyoka' })` で項目として読まれることを確かめてください。

| # | 前回のカタログ（hyoka） | 今回取得する項目 | 期待 |
|---|---|---|---|
| T15a | `11`: 1 件（本文に `<!--旧注記-->` を含む）、`12`: 2 件の配列（見出しか本文が異なる）、`13`: 1 件 | `12` が 1 件だけ、`13` が 1 件 | 失敗・保持（3 ファイルをバイト単位で比べる）、終了コード 1、`errors=` が 1 以上。`11` をコメント分と一覧分で 2 回数えると通ってしまう組み合わせ |
| T15b | `11`: 1 件（コメント無し）、`12`: 2 件の配列、`13`: 1 件 | `12` が 1 件だけ、`13` が 1 件 | 失敗・保持（一覧で受け入れた番号があっても、別の番号の項目の減少は隠さない） |
| T15c | `11`: 1 件（本文に `<!--旧注記-->` を含む）、`12`: 2 件の配列、`13`: 1 件 | `12` が 2 件のまま、`13` が 1 件 | 取り込む。終了コード 0、`errors=0`、`comment_removed=1`、「受け入れ一覧で認めた番号の消失: 11」のログが無い（コメントとして 1 回だけ数える） |

件数の計算（確認用）: 前回 4 件。T15a は今回 2 件で、正しい差し引きは 1（コメント分だけ）なので 2 < 3 で失敗。二重に数えると差し引き 2 で 2 < 2 が偽になり通ってしまう。

## 完了時に実行して結果を報告するもの（すべて `sbx` を通す）

```
sbx node scripts/lib/__tests__/test-tsutatsu-accepted-removals.js
sbx node scripts/lib/__tests__/test-tsutatsu-crawl-fixes.js
sbx node scripts/lib/__tests__/test-tsutatsu-comments.js
git status --short
git diff --stat
```

## 進め方

- コミット・push・パッケージの追加をしない。ネットワークを使わない。作業用のファイルをリポジトリに残さない。
- UTF-8・LF。コメント・ログ・最終報告は日本語。秘密やキーの形をした文字列を書かない。
- 最終報告（日本語）: 変えた行の要約、T1 と T15a〜c の結果、各試験ファイルの成功・失敗の数、【要確認】の点。
