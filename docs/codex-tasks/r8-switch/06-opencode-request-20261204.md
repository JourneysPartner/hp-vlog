# OpenCode request: stage 6 (Reiwa 8 income-tax records enacted -> effective), 2026-12-04

Work in this repository (hp-vlog). Follow the spec `docs/codex-tasks/r8-switch/06-enforce-r8.md` exactly (read it fully first). This file adds the confirmation date, one note-text decision, the safety invariants and the report format.

- Confirmation date (`<確認日>` in the spec): **2026-12-04**. It was checked on 2026-12-04 with `scripts/check-law-revisions-enforced.js` (exit 0: 所得税法 `340AC0000000033_20261201_508AC0000000012` and 租税特別措置法 `332AC0000000026_20261201_508AC0000000012` are both `CurrentEnforced`, enforced 2026-12-01). Do not run that script yourself (no network in the sandbox).
- Do not commit, push, install packages, or run `npm ci`. Do not touch `.git`, `.env*`, or any config outside this task.
- Run every test/command through `sbx` (for example `sbx npm run masters:validate`).

## Scope (the only files you may change)

1. Masters (R1/R2 of the spec), line-level text edits only, never `JSON.parse` -> `JSON.stringify` rewrites:
   - `data/tax-simulator/masters/data/basic-deduction/deductions.json`
   - `data/tax-simulator/masters/data/salary-income-deduction/deductions.json`
   - `data/tax-simulator/masters/data/salary-income-deduction/appendix5.json`
   - `data/tax-simulator/masters/data/income-deduction/specific-relative-deduction.json`
   - `data/tax-simulator/masters/data/income-deduction/spouse-special-deduction.json`
   - `data/tax-simulator/masters/data/tax-year/tax-year-master.json` (only `TY-SUPPORTED-2026`)
2. UI text (R3): `src/ui/law-change-notice.js` only (the string for 2026; other years stay `undefined`).
3. Tests (R4) under `scripts/lib/__tests__/` only. You may add a new test file; if you do, add it to the `masters:test` list in `package.json` (that list is the only `package.json` change allowed).
4. Bundle (R5): after all tests pass, restore anything under `assets/js/` that the tests rewrote (`git show HEAD:<file>` content; you cannot run `git checkout`, so overwrite the file with the HEAD content using your edit tool, or tell me in the report which files differ and I will restore them), then run `sbx npm run simulator:bundle` once. Its new output under `assets/js/` (new `tax-simulator.<hash>.js`, `tax-simulator-manifest.json`, `tax-simulator-boot.js`) is expected. Do not delete the old `tax-simulator.79dfd4b0.js` unless the bundler itself removes it.

Nothing else. In particular never change: `src/tax-engine/**`, `src/simulators/**`, any other file under `src/ui/`, `data/tax-simulator/golden-cases/official-examples.json`, `data/tax-simulator/sources/source-registry.json` (or anything under `sources/`), `data/nta-sources/`, docs.

## Note text decision (overrides spec R2.1 for this one string)

The new `_status` of the BD-R8 block in `basic-deduction/deductions.json` (line 534, which currently ends with 「人による原本照合待ち。」) must be exactly:

```
施行済み。令和8年12月1日施行・令和8年分以後の所得税に適用（令和8年法律第12号 附則1条4号イ・2条1項）。2026-12-04 に e-Gov で施行を確認し、legal_status を effective にした。値の承認は利用者の承認による §50-1-20 の人による原本照合の例外（台帳 C-14、docs/tax-simulator/r8-switch/c14-c15-sources.md 3 章）。
```

> 訂正（2026-12-04、PR #822 のレビューの Medium 1 への直し）: 上の文は送ったときの記録として残す。引用の「附則1条4号イ・2条1項」は誤りで、マスターの文は「（令和8年法律第12号。所得税法86条は附則1条4号イ・9条1項、措法41条の16の2は附則1条4号ロ・45条1項）」に直した。附則の本文と e-Gov の出典は `docs/tax-simulator/r8-switch/c14-c15-sources.md` 3-5 章。

All other note texts: exactly as written in spec R2.2-R2.4, with `<確認日>` replaced by `2026-12-04`.

## Safety invariants (must all hold; prove them with tests)

1. **No amount changes.** No value, threshold, rate, period (`effective_from`/`effective_to`/`applies_to_*`), `data_review_status`, `verified_at`, `verified_by`, `promulgated_at`, `source_*` field changes in any master. In the masters diff, the only changed keys are `legal_status`, `as_of_date`, `support_status`, `_status`, `_caveat`, `_action_after_enforcement`.
2. **Exactly 27 records switch** `enacted` -> `effective` with `as_of_date` `2026-12-04`: BD-R8-TIER-01..07, SID-R8-TIER-01..05, APDX5-R8-SEG-01..09, IDED-SPECREL-R8-T00/T01, IDED-SPOUSE-SP-R8-S01-T1..T4. Today the repository has 48 `enacted` records; afterwards it must have exactly 21.
3. **These 21 stay `enacted`** (unchanged lines): BD-R9-TIER-01..07, RT-SPOUSE-SP-R9-S01-T1..T4, RT-SPECREL-R9-T00/T01, INV-TRANS-03/04/05, CT-SPECIAL-3WARI, IHT-GIFT-ADDBACK-TRANSITION, IHT-GIFT-ADDBACK-7Y, IHT-GIFT-ADDBACK-EXTRA-DEDUCTION, TY-SUPPORTED-2027.
4. `TY-SUPPORTED-2026.support_status` is `supported`, its `as_of_date` is `2026-12-04`; its `legal_status` stays `effective`.
5. **No expected amount in any test changes.** Do not edit any amount literal, `expected.*` reference, or golden value. If any amount assertion fails after the data change, STOP: do not fix it, do not edit the expectation; report it as 【要判断】 with the test name, expected and actual.
6. No test is deleted, skipped or weakened. Converting a "notice is attached" assertion into an equivalent one on a resident-tax R9 input (spec R4.1) is required, not weakening; keep the original single-person input as a "no notice" assertion.

## Tests to change or add (spec R4)

Known places (check for others by running the suite):
- `scripts/lib/__tests__/test-hojinnari-service.js` ~line 950 (R9-10 ① 2026 with notice), ~line 1223 (GC-HJ-STEADY-1200-R8: now `partial` with `NHI_PRIOR_FISCAL_YEAR_RATE_APPLIED` and WITHOUT `MASTER_PENDING_LAW_APPLIED`; amounts unchanged).
- `scripts/lib/__tests__/test-yakuin-hoshu-service.js` ~line 544 (R9-10 ④ A/B/C 2026 with notice), ~line 679 (GC-YH-MODE-C-500K-R8: now `complete` with no `MASTER_PENDING_LAW_APPLIED`; amounts unchanged).
- `scripts/lib/__tests__/test-hojinnari-ui.js` ~line 858 (notice text -> spec R3 text), ~line 972 (golden UI flow status; ① stays `partial`).
- `scripts/lib/__tests__/test-yakuin-ui.js` ~line 727 (golden UI flow status: ④ becomes `complete`).
- For each 2026 ①/④ test that asserted the notice is attached: keep the single-person input but assert the notice is NOT attached (and for ④ `complete` unless another reason exists; for ① `partial` only through `NHI_PRIOR_FISCAL_YEAR_RATE_APPLIED`), and add the same "notice attached" check on an input that uses resident-tax R9 records (e.g. spouse with total income 700,000 yen = salary 1,440,000 yen, spouse special deduction), asserting `resultStatus === 'partial'`, `MASTER_PENDING_LAW_APPLIED` present, and some `usedMasterRecords[].recordId` starting with `RT-SPOUSE-SP-R9-S01-`.
- Add a test (new file or an existing masters test) that reads the master JSON files and asserts invariants 2, 3 and 4 by record id (27 `effective` with `as_of_date` 2026-12-04; the 21 listed `enacted`; total `enacted` count 21; TY-SUPPORTED-2026 `supported`).
- ② (2027 3割特例) and ③ (2028 gift add-back) notice tests stay as they are.
- Tests that inject a fake `MASTER_PENDING_LAW_APPLIED` warning to check display stay as they are.

## Commands to run (all through sbx), in this order

1. `sbx npm run masters:validate`
2. `sbx npm run masters:test` (long; if a test fails only with a child-process EPERM from the sandbox, report its name and first error line)
3. `sbx npm run masters:gate` (all 4 services publishable)
4. `sbx npm run build` and `sbx npm run validate`
5. Restore `assets/js/` files the tests rewrote, then `sbx npm run simulator:bundle` once.

## Final report format

1. The spec's 「確かめること」 1-5 with the actual output lines (status, warning codes, ① `summary.amount` must still be 825,140 yen).
2. The list of every existing test you changed: file, test name, and why the change is the spec's expected behaviour change.
3. New tests added (file, names).
4. Any other `_` notes in the 27 records' blocks that still say 施行前 / enacted (spec R2.5), listed but not changed.
5. Files changed (full list), and which `assets/js/` files the tests rewrote and whether you restored them.
6. Any 【要判断】 item.
