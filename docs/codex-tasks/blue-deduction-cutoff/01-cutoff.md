# BLUE-DEDUCTION-* — end the validity period on 2026-12-31 (request to OpenCode, 2026-12-10)

Risk: **High** (tax simulator master data). Repository: this folder (hp-vlog worktree). Work only inside it.

## Why (already confirmed by Claude from primary sources; do not research)

From 令和9年分 the 青色申告特別控除 changes (租税特別措置法25条の2 as amended by 令和8年法律第12号 第7条, in force 2027-01-01; 附則33条: the new 25条の2 applies to 令和9年分以後 and 令和8年分以前 follow the old rules). The 55万円 tier disappears, 65万円 requires e-Tax, a 75万円 tier appears, and 10万円 gets an income restriction. The three records in this repo describe the old law, so they must stop at 2026-12-31. The new 令和9年分 records are **not** added in this job: calculation year 2027 must stop (fail-closed) instead of silently using the old amounts.

## R1. The only master change: `data/tax-simulator/masters/data/income-tax/blue-return-deduction.json`

For each of the 3 records `BLUE-DEDUCTION-650K`, `BLUE-DEDUCTION-550K`, `BLUE-DEDUCTION-100K`, replace exactly these 5 lines (same indentation, 6 spaces):

| field | now | new |
| --- | --- | --- |
| `verified_at` | `"2026-10-28"` | `null` |
| `verified_by` | `"毛利順活税理士事務所"` | `null` |
| `effective_to` | `null` | `"2026-12-31"` |
| `as_of_date` | `"2026-10-28"` | `"2026-12-10"` |
| `data_review_status` | `"approved"` | `"unverified"` |

Edit the lines as text. Do **not** re-serialise the file with `JSON.stringify`: keep key order, indentation, LF line endings, UTF-8 without BOM, and the final newline exactly as they are. Expected `git diff --numstat` for this file: `15	15`.

Everything else in the file stays byte-identical, in particular: `deduction_amount` (650000 / 550000 / 100000), `applicability_conditions`, `effective_from` (`"2020-01-01"`), `legal_status` (`"effective"`), `source_document_id`, `source_locator`, `source_hash` (`de4d4878…`, keep it: the record stays in freshness class B on purpose), `calculation_order`, `_requirements`, `_not_eligible`, `_note`, and all top-level fields (`_comment`, `_extraction_source`, `_where_applied`, `_cap_by_income`).

## R2. Tests (add only; do not change or weaken any existing assertion)

### R2-1. `scripts/lib/__tests__/test-business-and-exemption-masters.js` (reads the JSON directly; must pass whatever the approval state)

Add a section `青色申告特別控除の期間（令和8年分まで）` before the final summary line:

- The file `income-tax/blue-return-deduction.json` has exactly 3 records, ids in this order: `BLUE-DEDUCTION-650K`, `-550K`, `-100K`.
- Each record: `effective_from === "2020-01-01"`, `effective_to === "2026-12-31"`, `legal_status === "effective"`, `deduction_amount` deep-equals `{ unit: "JPY", value: "650000" }` / `"550000"` / `"100000"`, and `applicability_conditions` is exactly one `{ subject: "blue_return_tier", operator: "eq", value: "650k" | "550k" | "100k" }` (ignore `description`).
- With a small helper "records whose period overlaps calendar year Y" (`effective_from <= Y-12-31` and (`effective_to` is null or `>= Y-01-01`)): for Y = 2025 and 2026, each tier value matches exactly 1 record; for Y = 2027 and 2028, 0 records.
- With a helper "records in force on date D" (`effective_from <= D <= effective_to`, null = open): `2026-12-31` → 3 records, `2027-01-01` → 0 records.

### R2-2. `scripts/lib/__tests__/test-income-tax-engine.js` (engine through the approved-only snapshot)

Insert right **after** the two existing tests in the section `=== 事業所得・青色申告特別控除 ===` (i.e. just before `console.log('\n=== 基礎・配偶者・扶養・特定親族 ===');`), not at the end of the file:

- taxYear 2026, revenue 3,000,000, expenses 1,000,000: `e_tax_650k` → `blueReturnSpecialDeduction` 650000 and `businessIncome` 1350000; `bookkeeping_550k` → 550000 / 1450000; `simple_100k` → 100000 / 1900000. Same for `{ onDate: '2026-12-31' }` with `e_tax_650k` → 650000.
- taxYear 2027 (and `{ onDate: '2027-01-01' }`), same amounts: each of the 3 tiers **throws** an `Error` whose message contains `青色申告特別控除マスターに区分がありません`. Use try/catch and assert; an unexpected success (any amount returned) is a test failure.
- taxYear 2027 with `blueReturnTier: 'white'` and with no tier at all: `status === 'complete'`, deduction 0, `businessIncome` 2000000 (no lookup, no throw).

Use the file's existing helpers (`yen`, `amount`, `assert`, `businessEngine`). Before approval this file is expected to stop earlier (the existing 2025 test throws because the 3 records are unverified); that is intended.

### R2-3. Do not touch

`package.json` (both files are already in `masters:test`), other test files, `src/`, `scripts/` (except the 2 test files), `docs/`, `.github/`, `data/` except the one master file, `data/tax-simulator/masters/sources/`, `data/nta-sources/`, `data/tax-year/`, `simulator-dependencies.json`, golden cases, guards (`masters:gate`, freshness), and the existing `.tmp-*` files and `docs/codex-tasks/` files. `assets/js/tax-simulator*.js` and `tax-simulator-manifest.json` are rewritten by UI tests: do not restore them, just list them in the report.

## R3. Acceptance tool (throwaway, not committed): `.tmp-bd-2026-snapshot.js`

`node .tmp-bd-2026-snapshot.js <out.json>` writes a deterministic JSON of calculation results, to compare before / after:

- ① hojinnari service (`src/simulators/hojinnari/index.js`, `service.simulate(input, context, snapshotInfo)`), built the same way as the 2026 golden case `GC-HJ-STEADY-1200-R8` in `scripts/lib/__tests__/test-golden-cases.js` / `test-hojinnari-service.js` (read how they build input, context and snapshotInfo). Cases: incomeTaxYear 2026 and 2025, each with blue tier 650k, 550k, 100k and white (set the tier field the hojinnari input uses for 青色申告特別控除). That is 8 cases.
- Engine level: `calculateBusinessIncome` for taxYear 2025 and 2026 × the 3 tiers (revenue 3,000,000, expenses 1,000,000).
- Each case is stored as `{ case, result }` or `{ case, error: message }` (catch errors; never crash). Convert BigInt to strings. Remove only values that change run to run (timestamps, random ids) and list in the report which ones you removed. Keep everything else, including used-record/provenance lists.

Run it **before any edit**: `node .tmp-bd-2026-snapshot.js .tmp-bd-2026-before.json`.

## R4. Checks (run through `sbx`; report counts)

1. `npm run masters:validate` passes.
2. `node scripts/lib/__tests__/test-business-and-exemption-masters.js` passes (before approval).
3. `node scripts/lib/__tests__/test-income-tax-engine.js` fails before approval: report the first failing test name / error first line.
4. `node scripts/approve-records.js` (no `--write`): `承認できる` is exactly 3 (the 3 records), `見送り` 0.
5. **Temporary approval trial (must be undone):** save a copy of the master file as `.tmp-bd-master-backup.json`, run `node scripts/approve-records.js --by "試し" --write` (only after check 4 showed exactly these 3), then run `node scripts/lib/__tests__/test-income-tax-engine.js`, `node scripts/lib/__tests__/test-business-and-exemption-masters.js`, `node scripts/lib/__tests__/test-golden-cases.js`, `node scripts/lib/__tests__/test-hojinnari-service.js` (all must pass), and `node .tmp-bd-2026-snapshot.js .tmp-bd-2026-after-trial.json`. Compare it with `.tmp-bd-2026-before.json`: every amount must be identical; list each differing JSON path (expected only provenance fields of the 3 records, e.g. approval date/by, effective_to). Then restore the master file from the backup, check that its SHA-256 equals the SHA-256 the edited file had before the trial, report both hashes, and delete the backup.
6. `git diff --numstat` shows only the 3 files above (+ the `assets/js` files rewritten by tests).

## Safety invariants (the report must state each one and how it was checked)

- I1: only `effective_to` and the 4 approval-process fields (`verified_at`, `verified_by`, `as_of_date`, `data_review_status`) of the 3 records change; amounts, conditions, other records and other master files are unchanged.
- I2: results for calculation years 2025 and 2026 are identical before/after (trial approval state).
- I3: calculation year 2027 with a blue tier stops with an error (no amount); white / no tier gives 0 deduction.
- I4: no record is left approved by the trial; `verified_by` never contains `試し` or a person's name after the job.
- No commit, no push, no install, no network.

## Report (final message)

Changed files and numstat; the 4 invariants with evidence; results of checks 1–6 (pass/fail counts, first failure before approval); the before/after-trial comparison (identical amounts, list of differing paths); the two SHA-256 values; the list of `assets/js` files rewritten by tests; anything you could not do.
