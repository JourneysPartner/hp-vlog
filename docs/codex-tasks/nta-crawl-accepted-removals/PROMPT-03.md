あなたはこのリポジトリ（hp-vlog）の実装担当です。`docs/codex-tasks/nta-crawl-accepted-removals/README.md`・`PROMPT.md`・`PROMPT-02.md` を先に読んでください。今回は #830 のマージ後の後片付けで、試験ファイル 1 本の手直しだけです。リスクは High（安全側の判定の試験）です。

## 背景（2026-12-09）

- PR #829（2db53ab）で、国税庁の改正で消えた 4 番号（消基通 shohi の `8-2-9`・`8-3-5`、法基通 hojin の `18-2-5の7`・`20-10-1`）を受け入れ一覧 `scripts/lib/tsutatsu-accepted-removals.json` に載せた。
- PR #830（e3df46f）でカタログ `data/nta-tsutatsu/` を取り込み、4 番号はカタログから消えた。一覧の 4 件はもう効かないので外す。外した後に同じ番号がもう一度消える（例: 一度戻ってからまた消える）ときは、ほかの番号と同じく保持・終了コード 1 にならなければならない。
- 一覧の JSON は Claude が書き換え済みで、今は `"removals": {}`（どの通達も 0 件）。**JSON は変えないでください。**
- 一覧を空にした今の状態で試験を動かすと、T1・T4・T5 が失敗する（63 成功・3 失敗）。T6〜T9・T13 は通るが、実物の一覧に 4 番号があることを前提にした試験なので、空の一覧では確かめたいこと（一覧の番号と一覧に無い番号の混在、別の通達の一覧、完全一致、二重計上）が抜けてしまう。

## 変えてよいファイル

- `scripts/lib/__tests__/test-tsutatsu-accepted-removals.js` だけ。

これ以外（一覧の JSON、`scripts/lib/tsutatsu-accepted-removals.js`、`scripts/crawl-nta-tsutatsu.js`、`scripts/lib/tsutatsu-parser.js`、`data/`、`.github/`、`package.json`、ほかの試験）は変えないでください。検査（`parseAcceptedRemovals` が投げる条件）を変える必要はありません（空の `removals` は今の検査で読めます）。

## 守ること（安全の条件）

- I1 実物の一覧は、どの通達でも受け入れる番号が 0 件。T1 は、実物の一覧に 1 件でも番号があれば失敗する。
- I2 実物の一覧で `main()` を動かすと、旧 4 番号のどれが消えても、既存のカタログ（`<key>.json`・`<key>.index.json`・`index.json`）をバイト単位で保持し、終了コード 1・`errors=` が 1 以上になる。ログに「（受け入れ一覧にあり）」も「受け入れ一覧で認めた番号の消失」も出ない。
- I3 T2〜T15 が確かめていたことは 1 つも減らさない。実物の一覧に頼っていた試験は、試験の中の一覧（下の `FORMER_ACCEPTED`）を `acceptedRemovals` で渡す形に移し、期待（成功・失敗、消えた番号、ログ）は今のまま。
- I4 形の崩れた一覧は今までどおり取得の前に失敗する（T10 はそのまま）。

## 1. 試験用の一覧 `FORMER_ACCEPTED` を足す

`acceptedItem` の定義の後に、#829 の実物の一覧と同じ番号・同じ通達の割り当ての試験用の一覧を定数で置いてください。

```js
// #829 の実物の一覧と同じ番号（#830 で実物からは外した）。一覧の番号が効くことを確かめる試験で使う。
const FORMER_ACCEPTED = {
  removals: {
    shohi: [acceptedItem('8-2-9'), acceptedItem('8-3-5')],
    hojin: [acceptedItem('18-2-5の7'), acceptedItem('20-10-1')],
  },
};
```

各試験の中で書き換えないこと（`runCase` は `main()` に渡すだけで、`parseAcceptedRemovals` は項目の写しを作るので、共有してよい）。

## 2. T1 を新しい状態に合わせる

試験名を `T1 実物の一覧を読み、受け入れる番号はどの通達も 0 件` にし、中身を次の確認に置き換えてください。

- `A.loadAcceptedRemovals({ knownCatalogs: KNOWN })` が投げずに `Map` を返す。
- 返った Map のキーはすべて `KNOWN` に含まれる。
- Map の全部の通達の番号の数の合計が 0（`byNo.size` の合計）。失敗のメッセージに、残っている `通達:番号` を並べる。
- `KNOWN` のどの通達でも `(map.get(key)?.size ?? 0) === 0`。
- 旧 4 番号（`shohi` の `8-2-9`・`8-3-5`、`hojin` の `18-2-5の7`・`20-10-1`）が、それぞれの通達の一覧に無い（`!map.get(key)?.has(no)`）。

「読める」だけの確認にしないこと。1 件でも番号が入っていたら、どれかの `assert` が失敗すること。

## 3. 実物の一覧に頼っていた試験を `FORMER_ACCEPTED` に移す

次の試験の `runCase({...})` に `acceptedRemovals: FORMER_ACCEPTED` を足してください。ほかの引数・期待・試験名は変えません（試験名の「一覧」は試験用の一覧を指すことになる。必要なら節の見出しのコメントに「（試験用の一覧 FORMER_ACCEPTED）」と足す程度にする）。

| 試験 | 今 | 移した後 |
|---|---|---|
| T4 | 実物の一覧で 8-2-9・8-3-5 を受け入れて成功 | `FORMER_ACCEPTED` で成功（期待は今のまま） |
| T5 | 実物の一覧で 18-2-5の7・20-10-1 を受け入れて成功 | `FORMER_ACCEPTED` で成功 |
| T6 | 一覧に無い 8-2-7 の消失で失敗 | `FORMER_ACCEPTED` で失敗 |
| T7 | 8-2-9（一覧）と 8-2-7（一覧に無い）の混在で失敗 | `FORMER_ACCEPTED` で失敗 |
| T8（2 本） | 別の通達の一覧の番号は効かない | `FORMER_ACCEPTED` で失敗 |
| T9（4 本） | 完全一致だけ | `FORMER_ACCEPTED` で失敗 |
| T13 | コメントの中だった 8-2-9 を一覧と二重に数えない | `FORMER_ACCEPTED` で成功、`comment_removed=1`、「受け入れ一覧で認めた番号の消失: 8-2-9」のログが無い（今のまま） |

T10・T11・T12・T15a〜c は既に一覧を渡しているので変えないでください。T2・T3・T14 も変えません。

## 4. T16 を足す（実物の一覧＝空では、旧 4 番号の消失も止まる）

`acceptedRemovals` を渡さずに `runCase` を呼ぶ（`main()` が実物の一覧ファイルを読む）試験を、T15 の後・T14 の前あたりに足してください。どれも `success: false`（失敗・保持。`runCase` が 3 ファイルをバイト単位で比べ、終了コード 1 と `errors=` が 1 以上を確かめる）で、`lost` に消えた番号を渡します。さらに、返った `logs` に「受け入れ一覧にあり」と「受け入れ一覧で認めた番号の消失」を含む行が無いことを確かめてください。

| 試験 | key | 前回のカタログ | 今回取得する項目 | lost |
|---|---|---|---|---|
| T16 shohi 8-2-9 | `shohi` | `8-2-8`・`8-2-9` | `8-2-8` | `8-2-9` |
| T16 shohi 8-3-5 | `shohi` | `8-3-4`・`8-3-5` | `8-3-4` | `8-3-5` |
| T16 hojin 18-2-5の7 | `hojin` | `18-1-1`・`18-2-5の7` | `18-1-1` | `18-2-5の7` |
| T16 hojin 20-10-1 | `hojin` | `20-1-1`・`20-10-1` | `20-1-1` | `20-10-1` |
| T16 shohi（T4 と同じ形） | `shohi` | T4 の `previous` | T4 の `next` | `8-2-9`・`8-3-5` |
| T16 hojin（T5 と同じ形） | `hojin` | T5 の `previous` | T5 の `next` | `18-2-5の7`・`20-10-1` |

最後の 2 本は、T4・T5 と同じ入力でも、実物の一覧では止まることを示すためのものです。

## 完了時に実行して結果を報告するもの（すべて `sbx` を通す）

```
sbx node scripts/lib/__tests__/test-tsutatsu-accepted-removals.js
sbx node scripts/lib/__tests__/test-tsutatsu-crawl-fixes.js
sbx node scripts/lib/__tests__/test-tsutatsu-comments.js
sbx node scripts/lib/__tests__/test-tsutatsu.js
git status --short
git diff --stat
```

期待: `test-tsutatsu-accepted-removals.js` は 72 成功・0 失敗（今の 66 本＋T16 の 6 本。T1 は 1 本のまま）。ほかの 3 本は前と同じ件数で失敗 0。

## 進め方

- コミット・push・パッケージの追加をしない。ネットワークを使わない。作業用のファイルをリポジトリに残さない。
- UTF-8・LF。コメント・ログ・最終報告は日本語。秘密やキーの形をした文字列を書かない（試験用の偽物も書かない）。
- 最終報告（日本語）: 変えた行の要約、T1 の確認の一覧、移した試験の一覧、T16 の結果、各試験ファイルの成功・失敗の数、【要確認】の点。
