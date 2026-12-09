# 段 1 の続き — 12/9 の鮮度通知の H 35 件の控え（source_hash）の更新

根拠: 2026-12-09 の鮮度通知（run 48205956672、「出典が更新された」48 件）の仕分け（Opus 5.5 xhigh、読み取りのみ）と、2026-12-09 の毛利さんの了承（提案 1）。やり方は段 1（`01-source-hash-update.md`、`docs/tax-simulator/r8-switch/hash-update-list-r8.md` 7 章）と同じ。

## 何をするか

48 件のうち、国税庁のページは変わったが**記録の値・期間は今のページと一致する**と確かめた H の 35 件について、控えを今の版に合わせる。値は 1 つも変えない。残りの 13 件（B）は意図して残す（R5）。

## R1. 対象の記録（35 件・5 ファイル）

ファイルごとの `record_id`（この一覧に無い記録は変えない）:

```
data/tax-simulator/masters/data/salary-income-deduction/deductions.json  (11)  出典 NTA-TA-1410
  SID-R7-TIER-01 SID-R7-TIER-02 SID-R7-TIER-03 SID-R7-TIER-04 SID-R7-TIER-05
  SID-R2-TIER-01 SID-R2-TIER-02 SID-R2-TIER-03 SID-R2-TIER-04 SID-R2-TIER-05 SID-R2-TIER-06
data/tax-simulator/masters/data/income-tax/brackets-h27.json  (8)  出典 NTA-TA-2260
  IT-H27-BRACKET-01 IT-H27-BRACKET-02 IT-H27-BRACKET-03 IT-H27-BRACKET-04
  IT-H27-BRACKET-05 IT-H27-BRACKET-06 IT-H27-BRACKET-07 IT-R7-HIGHEARNER-SURCHARGE
data/tax-simulator/masters/data/income-deduction/insurance-deductions.json  (8)  出典 NTA-TA-1140
  IDED-LIFE-NEW-T1 IDED-LIFE-NEW-T2 IDED-LIFE-NEW-T3 IDED-LIFE-NEW-T4
  IDED-LIFE-OLD-T1 IDED-LIFE-OLD-T2 IDED-LIFE-OLD-T3 IDED-LIFE-OLD-T4
data/tax-simulator/masters/data/basic-deduction/deductions.json  (4)  出典 NTA-TA-1199
  BD-R2-TIER-01 BD-R2-TIER-02 BD-R2-TIER-03 BD-R2-TIER-04
data/tax-simulator/masters/data/corporate-tax/rates.json  (4)  出典 NTA-TA-5759
  CORP-R6-BASE CORP-R6-SME-LOW CORP-R7-SME-LOW-HIGHEARNER CORP-R6-SME-HIGH
```

35 件とも記録に自分の `source_hash` を持っている（段 1 で BD-R2-TIER-02〜04・SID-R2-TIER-03〜06 に書き足し済み）。今回、`source_hash` を書き足す記録は無い。

## R2. `source_hash` を今の版にする（35 件）

値は `data/nta-sources/taxanswer/<category>/<taxanswer_id>.json` の `html_hash`（64 桁の全体。main の 01fa2132c 時点、12/02 の取り込み #818 の後）:

| 出典 | ページ | 今の控え（置き換える前、12 桁） | 新しい `source_hash`（64 桁） |
| --- | --- | --- | --- |
| NTA-TA-1410 | `shotoku/1410.json` | `0c3a789da653` | `df763b0259059e8810ffe27385cf2a326b0bee008b7a62f2a67b66b9500d9a41` |
| NTA-TA-2260 | `shotoku/2260.json` | `df00bbd87d20` | `eefcf231ae9e5393dc6c975dcd79a0c482d9ddb0938df09f8eebba017c84a225` |
| NTA-TA-1140 | `shotoku/1140.json` | `20cf3d89f75d` | `0d6b822730e0f7631ad3b47d844cbb11c1eab7f8cd3dc1732227f4afe51c9d1b` |
| NTA-TA-1199 | `shotoku/1199.json` | `21507083e62c` | `140b1193b880c852fbb2cdd8414149b8cdaeb7924361c7cae648a2e010c82741` |
| NTA-TA-5759 | `hojin/5759.json` | `46869ae0e36a` | `240bbf0e09c1414db40562127a08928fd0997779f97289d697ef29f18a362704` |

置き換えの前に、その記録の今の `source_hash` が上の「今の控え」で始まることを確かめる。違っていたら変えずに最終報告に書く。

## R3. 確認日を入れる（35 件）

対象の 35 件すべてで、
- `as_of_date` を `"2026-12-09"` にする（今は 2026-10-28 が 31 件、CORP の 4 件は 2026-08-23）。
- `verified_at` を `"2026-12-09"` にする（今は 2026-10-28 が 31 件、CORP の 4 件は 2026-08-24）。

## R4. 変えてよいのは 3 項目だけ

対象の 35 件の `source_hash`・`as_of_date`・`verified_at` の 3 項目。これ以外は 1 文字も変えない。

## R5. 変えてはいけないもの

- 対象の記録の、R4 の 3 項目以外のすべて（値・率・金額・段の境目・期間 `effective_from`/`effective_to`/`applies_to_*`・`legal_status`・`data_review_status`・`verified_by`・`source_document_id`・`source_locator`・`tax_year` など）。
  - `source_locator` は段 1 と同じく変えない。CORP-R7-SME-LOW-HIGHEARNER の「注7」（今のページは注6）、SID-R7-TIER-01〜05 の「令和7年分以降」（今のページは「令和7年分」）の古い文言もそのまま残す。
- ファイル冒頭の `_extraction_source` を含む、すべての上位の項目（`_comment`・`_..._note` など）。
- 同じファイルの対象外の記録（例: IT-H25-RECONSTRUCTION-SURTAX、IDED-LIFE-NEW-U23-T1〜T4、IDED-EQ-*、SID-R8-*、BD-R7-*・BD-R8-*・BD-R9-*、CORP-LOCAL-R4 ほか法人の地方税の記録）。
- 次の B の 13 件（鮮度チェックで「出典が更新された」と出たまま残す。控えも日付も今のまま）:
  ```
  CT-R1-REDUCED ST-TYPE1 ST-TYPE2 ST-TYPE3 ST-TYPE4 ST-TYPE5 ST-TYPE6
  IDED-SELFMED-FLOOR IDED-SELFMED-CAP IT-H25-RECONSTRUCTION-SURTAX
  BLUE-DEDUCTION-650K BLUE-DEDUCTION-550K BLUE-DEDUCTION-100K
  ```
- 上の 5 ファイル以外のファイル（マスターのほかのファイル、`data/nta-sources/`、`sources/`、`data/tax-year/`、`assets/js/`、`scripts/`、`src/`、`package.json`、試験、ワークフロー、文書）。`masters:gate` などの確認を外す・弱める変更はしない。
- ファイルの書式。**文字列として、該当する行の値だけを書き換える**（行の増減を作らない）。`JSON.stringify` で書き直さない。キーの順・字下げ・改行（LF）・UTF-8（BOM なし）・最後の改行はそのまま。

道具を作るなら `.tmp-` で始まる名前にし、終わったら消す。

## 確かめること（最終報告に結果を書く）

1. `git diff --numstat` が上の 5 ファイルだけで、どのファイルも追加の行数 = 消えた行数（合計 105 = 35 件 × 3 行。ファイルごとに 33・24・24・12・12）。
2. 変わった行は `"source_hash"`・`"as_of_date"`・`"verified_at"` の行だけ。
3. 各ファイルを `JSON.parse` して、変更前（`git show HEAD:<file>`）と比べ、違う記録がちょうど R1 の 35 件で、それぞれで違う項目が R4 の 3 項目だけ、新しい `source_hash` が R2 の表の値と同じ、対象外の記録と上位の項目がまるごと同じであることを、道具で確かめる。
4. `npm run masters:validate` が通る。
5. `npm run masters:test` が通る（子プロセスの起動が EPERM で落ちる試験は、名前とエラーの 1 行目だけ書く）。この試験が書き換えた `assets/js/tax-simulator.*.js` は元に戻し、コミットしない。
6. `npm run masters:gate` が通る（4 ツールとも公開可能）。
7. `node scripts/check-master-freshness.js --as-of 2026-12-09 --json` の `findings.hashMismatch` が **13 件**で、`record_id` が R5 の B の 13 件と一致する。`hashUntracked`・`sourceUnknown`・`sourceMissing`・`blocked`・`notApproved` は 0 件のまま。
8. `npm run build` と `npm run validate` が通る。

## 公開への影響

- 計算に使う値は変わらないので、計算結果は変わらない。
- マスターのバイト列が変わるので、マスターから計算する snapshot（`src/tax-engine/masters/snapshot.js`）は `tax-masters-e013162cae852b0b` から `tax-masters-e4272400d3337cb0` に変わる。`legalStatusAsOf`（全記録の `as_of_date` の最大値。画面の「法令基準日」に出るだけで計算には使わない）は 2026-12-04 から 2026-12-09 になる。
- 公開用のまとめファイル（`assets/js/tax-simulator.*.js`・`tax-simulator-manifest.json`）はこの段では作り直さない（段 1 と同じ）。本番の `/tools/simulator-status.json` の `snapshotId` は、コミット済みの `tax-simulator-manifest.json` から出るので、**この段のマージでは変わらない**（`tax-masters-e013162cae852b0b` のまま。2026-12-09 に作り直さない状態の `npm run build` で確認）。新しい snapshot と法令基準日が本番に出るのは、次にまとめファイルを作り直したとき。

## 試験について

この段は控えの項目だけを変えるので、新しい試験は足さない（段 1 と同じ）。

## マージの時期

`basic-deduction/deductions.json` は 2027-01-04 の段（BD-R9 を `effective` に）でも触る。マージは 2026-12-25 までに終えるか、1/4 の段のマージの後に回す。オーナーの承認までマージしない。
