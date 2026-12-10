# 段 6 の当日の手順（人の手で始めた Claude が行う）

段は人の手で始める（Orca の自動化は使わない）。2027-01-01 施行の段（住民税の令和9年度分）は、社長の一度だけの自動化が 2027-01-04 9:00（日本時間）に動いて HP・LP部長へ引き継ぎ、その引き継ぎを受けて、プロジェクト `C:\Users\ko-ch\Desktop\仕事\HP・LP作成` で Claude（Opus 5.5・xhigh）を手で始める。始めた Claude はこの手順書のとおりに進める（2 章の施行の確認では、その段の版の ID を指定する。地方税法は `325AC0000000226_20270101_508AC0000000002`）。ここで新しい自動化を作らない。利用者決定（2026-11-13）: **施行の確認から下書き PR まで**を任せる。**マージはしない**（マージは利用者の承認で行う）。

作業の中身は `docs/codex-tasks/r8-switch/06-enforce-r8.md`。実装は OpenCode に任せ、Claude はコードも試験も書かない（全体の CLAUDE.md）。

> **2026-12-04 追記**: Orca の自動化「C-1 段6 施行確認と切替」は 2026-11-27〜11-30 の間に削除され、12/1〜12/7 には動かなかった。段 6 は 2026-12-04 に、人が見ている会話で手で行った（この手順書の 1〜6 章に沿って。7 章の自動化を止める手順は使わない）。プロジェクトのフォルダーは 2026-11-22 に `C:\Users\ko-ch\Desktop\仕事\HP・LP作成` へ、go-launch は `C:/Users/ko-ch/orca/projects/エージェント設定/output/go-launch/` へ移った（下の場所は直してある）。

## 0. 見ている人がいないので、許可の確認を出さない

2026-11-13 の試運転で、一時フォルダ（プロジェクトの外）のファイルを Grep で読もうとして「作業フォルダの外を読んでよいか」の確認が出て、そこで止まった。次を守る。

- ファイルの道具（Read・Grep・Glob・Write・Edit）は `C:\Users\ko-ch\Desktop\仕事\HP・LP作成` の中だけで使う。`%TEMP%`・`%LOCALAPPDATA%` など外のファイルは、道具でもコマンドでも読まない・書かない。
- 一時ファイルは `hp-vlog/.tmp-r8s6-*`（作業フォルダを作った後はその中の `.tmp-r8s6-*`）に置く。消すときは `rm -f <そのファイル>` を単独のコマンドで。
- バックグラウンドのコマンドの出力は、`> .tmp-r8s6-<名前>.log 2>&1` でプロジェクトの中に書き、Bash の `tail` で読む。完了の通知に出る出力ファイル（`%TEMP%` の中）は開かない。go-job のログの置き場所（`%LOCALAPPDATA%\go-job\logs`）も開かない。
- ほかの端末・セッションに入力を送らない。
- それでも許可の確認が出たときは、許可を広げる答え（「今後も許可」など）を選ばない。その操作をやめ、何をしようとして止まったかを 7 章の知らせに書いて止まる。

## 1. もう済んでいないか

1. `cd hp-vlog`（単独のコマンドで）→ `git fetch origin`。
2. `git show origin/main:data/tax-simulator/masters/data/basic-deduction/deductions.json > .tmp-r8s6-deductions.json` → Grep の道具でこのファイルの `BD-R8-TIER-01` の `legal_status` を見る（`effective` なら段 6 は済み）→ `rm -f .tmp-r8s6-deductions.json`。
3. `gh pr list --head r8/stage6-enforce --state all` で PR があるか見る。
4. 済み、または PR があるときは、何も変えずに 7 章（止める）へ。

## 2. 施行の確認

1. 確認の道具を main から書き出す（作業フォルダはまだ作らない）: `git show origin/main:scripts/check-law-revisions-enforced.js > .tmp-r8s6-check.js`
2. `node .tmp-r8s6-check.js 340AC0000000033_20261201_508AC0000000012 332AC0000000026_20261201_508AC0000000012` → 結果を見たら `rm -f .tmp-r8s6-check.js`。
   - 終了コード 0: 施行済み。今日（日本時間）を「確認日」として 3 に進む。
   - 1: 未施行。2: 確認できない（e-Gov に届かないなど）。どちらも何も変えずに 7 章へ（日を改めて手でやり直す）。
   - `--json` を付けると、版ごとの状態と施行日を JSON で出す。結果の判定は終了コードで見る。
3. 施行済みなら作業フォルダを作る: `git worktree add -b r8/stage6-enforce .tmp-wt-r8-stage6 origin/main`（枝が既にあれば作り直さない。7 章へ進み、その旨を知らせる）。作った worktree へ `cd`（単独のコマンドで）→ `pwd` で場所を確かめる → `npm ci`。
4. 確かめた結果（版ごとの状態と施行日）は、最後の報告と PR の本文に書く。

## 3. OpenCode に任せる

1. 依頼文を `hp-vlog/.tmp-r8s6-stage6-request.md`（作業フォルダの外・プロジェクトの中。UTF-8）に Write で書く。中身: 「指示書 `docs/codex-tasks/r8-switch/06-enforce-r8.md` のとおりに作業する。確認日は YYYY-MM-DD。コミット・push・インストールをしない。試験は `sbx` を通す。最後の報告は指示書の『確かめること』1〜5 と、直した試験の名前と理由」。
2. 起動（Bash のバックグラウンドで。完了の通知を待つ）:
   `node "C:/Users/ko-ch/orca/projects/エージェント設定/output/go-launch/go-job.mjs" --project <worktree の絶対パス> --prompt <依頼文の絶対パス> --timeout-min 90 --title r8-stage6 --model opencode-go/deepseek-v4.1-flash > ../.tmp-r8s6-gojob.log 2>&1`
   （worktree の中で動かすので、出力は一つ上の `hp-vlog/.tmp-r8s6-gojob.log` に書く。worktree の中に置くと OpenCode の変更の一覧に混ざる）
3. `tail -80 ../.tmp-r8s6-gojob.log` で要約を読む。終了コード 0 以外（拒否が 1〜2 件だけで報告が「完了」なら続けてよい）、「自動で動く設定」の変化がある、拒否が多いときは、受け入れに進まずに理由を調べる（`C:\Users\ko-ch\AI_AGENT_LESSONS\notes` は外なので Bash の `grep` で検索する）。直せなければ 7 章へ（途中の状態を報告）。

## 4. 受け入れ

1. 差分を読む。`git diff --stat` に、指示書に無いファイルが無いこと。
2. マスターの差分: `git diff -U0 -- data/tax-simulator/masters/data` の `+`・`-` の行に、`legal_status`・`as_of_date`・`support_status`・`_status`・`_caveat`・`_action_after_enforcement` 以外が無いこと（grep で確かめる）。`enacted` → `effective` の行がちょうど 27 件。
3. 試験は先に `sbx` で（`"/c/Users/ko-ch/orca/projects/エージェント設定/output/go-launch/bin/sbx" npm run masters:validate` など）。差分を読んだ後に、隔離の外で `npm run masters:test > ../.tmp-r8s6-test.log 2>&1`（10 分以上かかる。バックグラウンドで。結果は `tail` で読む）・`npm run masters:gate`。試験が書き換えた `assets/js/tax-simulator-boot.js` などは `git show HEAD:<file> > <file>` で戻す（改行だけの差のことが多い）。
4. 金額が 1 件でも変わっていたら、直さずに 7 章へ（不具合として報告）。

## 5. レビュー

1. Opus 5.5 xhigh の別セッションでレビューする（メモリ `review-subprocess-launch` の手順。依頼文・差分・レビューの結果・終わりの印のファイルは、すべて `hp-vlog/.tmp-r8s6-review-*` に置く。メモリの手順の `%TEMP%` は使わない。終わったら消す）。
2. Critical・High は OpenCode に直させ（同じ worktree で新しい依頼）、試験と差分のレビューで確かめる。Medium は直すか、理由を付けて台帳に記録する。Low は記録するだけでよい。

## 6. コミットと下書き PR

1. 文書も直す（Claude が書く）:
   - `docs/codex-tasks/r8-switch/README.md`: 段 6 の行の状態を「下書き PR #…（確認日 YYYY-MM-DD）。マージは利用者の指示」にする（PR 番号は作ってから）。
   - `docs/tax-simulator/deferred-items.md`: C-1 の末尾に段 6 の記録（確認日、27 件を effective、残りは 2027-01-01 の住民税 6 件と BD-R9）。
   - `docs/tax-simulator/r8-switch/golden-2026.md` 4 章の「結果の状態」の段落: ①は国保の代用だけで `partial`、④は `complete`、②は `complete`（施行後）。
2. コミットは段ごとに分ける（データと試験／まとめファイル／文書）。コミットの最後に `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。
3. `git push -u origin r8/stage6-enforce:r8/stage6-enforce`。
4. `gh pr create --draft`。題「段 6: 所得税の令和8年度改正の施行に合わせて記録を施行済みにする」。本文は worktree の中の `.tmp-pr-body.md` に Write で書いて `--body-file .tmp-pr-body.md`、作ったら消す。本文に書くこと: e-Gov で確かめた版と状態・施行日、公開画面の変化（単身などの結果から「施行前・概算」が消える、④は計算完了、①は国保の代用で一部概算のまま、配偶者特別控除などで住民税の令和9年度分の記録を使う結果は 2027-01-01 まで注記が残る）、金額は変わらないこと、試験とレビューの結果、マージは利用者の指示で行うこと。最後に `🤖 Generated with [Claude Code](https://claude.com/claude-code)`。
5. CI の結果を見張り、結果を報告に書く。
6. メモリの `handoff-c1-r8-switch.md` に段 6 の到達点を書く。

## 7. 止める・知らせる

> **使わない（2026-12-04）**: 自動化は 2026-11 末に削除されたので、1 の「自動化を止める」はもう当てはまらない（2027-01-01 の段も人の手で始める）。2・3（知らせる・マージしない）はそのまま守る。

1. （廃止）自動化を止める手順は無い。段は人の手で始めるので、止める自動化は無い。新しい自動化も作らない。
2. 利用者に知らせる。使えれば `PushNotification`（短く: 「段 6 の下書き PR #… ができました。マージはご指示で」など）。最後の報告にも同じことを書く。
3. **マージしない。** 本番への反映は、利用者の指示でマージした後に `/tools/simulator-status.json` で確かめる。
