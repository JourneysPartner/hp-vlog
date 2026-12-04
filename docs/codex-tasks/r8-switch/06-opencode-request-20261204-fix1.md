# OpenCode follow-up 1 for stage 6 (2026-12-04): keep the status assertion in the ① R9-10 test

Context: the stage 6 changes from the previous job are in the working tree (do not revert or redo them). Spec: `docs/codex-tasks/r8-switch/06-enforce-r8.md`; previous request: `docs/codex-tasks/r8-switch/06-opencode-request-20261204.md`.

Do not commit, push or install. Run commands through `sbx`.

## The one change

In `scripts/lib/__tests__/test-hojinnari-service.js`, the loop `=== R8: 2026年・対応外の年 ===` (around line 950) now asserts:

```js
assert(!warningCode(actual, 'MASTER_PENDING_LAW_APPLIED') &&
  actual.excludedItems.some(item => item.code === 'CORP_DEFENSE_SPECIAL_TAX_EXCLUDED'),
  'R9-10 ①' + label + 'の2026年は単身入力で施行前注記なし（防衛特別法人税の除外でpartial）');
```

The original assertion checked `actual.resultStatus === 'partial'`; the new one dropped it, which weakens the test. Add `actual.resultStatus === 'partial' &&` as the first condition of that assertion (the label already says partial; `src/simulators/hojinnari/service.js` sets `partial` when the defense special corporate tax item is excluded). Change nothing else in any file.

## Check

1. `sbx node scripts/lib/__tests__/test-hojinnari-service.js` passes (0 failed).
2. If the new condition fails, do not change anything else: report the actual `resultStatus`, warning codes and excluded item codes for both labels (平年度・移行年度).

## Report

The diff of the change and the last lines of the test output (passed/failed counts).
