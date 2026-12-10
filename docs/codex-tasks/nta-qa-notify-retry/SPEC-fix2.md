# Fix round 2 for PR #833 (last round)

Repository root = cwd. Do not commit, push or install. Earlier specs: SPEC.md, SPEC-fix1.md (implemented).
No key-shaped strings anywhere (use words like `dummy-token`).

## Files you may change (only these)
- `.github/workflows/refresh-nta-qa.yml`
- `.github/workflows/check-tax-simulator-masters.yml` (only `on.pull_request.paths`)
- `package.json` (only the `masters:test` file list)
- `scripts/lib/__tests__/test-nta-sources-notify.js`
- any existing test that asserts the exact `masters:test` list or the `paths` list (e.g. `scripts/lib/__tests__/test-masters-workflow.js`), only if it must be updated to match.

## L1. Notify must run when the crawl times out
In `refresh-nta-qa.yml`: add `timeout-minutes: 130` on the step `Crawl` (step-level). A step that exceeds its own
timeout fails (not cancelled), so the job fails and the existing `if: ${{ !cancelled() && failure() }}` Notify runs.
Keep the job `timeout-minutes: 150` (room for the later steps and Notify). Update the Japanese comment: worst case
~191 fetches x 31 s ≈ 99 min + retry budget 4 x (45 s + 30 s) ≈ 5 min ≈ 104 min; step limit 130 min so a hang
(slow trickle, pdftotext) ends as a step failure and Notify runs; job limit 150 min.

## L2. Run the Chatwork notify test in CI
- Append `scripts/lib/__tests__/test-nta-sources-notify.js` to the `masters:test` list in package.json (last position).
- Add `'.github/workflows/crawl-nta-sources.yml'` to `on.pull_request.paths` of `check-tax-simulator-masters.yml`.
- In the test: stop relying on a fake `curl` on PATH. Prepend to the run body a shell function
  `curl() { printf '%s\n' "$@" > "$CURL_ARGS_FILE"; printf '{}'; }` (pass CURL_ARGS_FILE via env) so the real curl can never be called;
  keep a PATH-free approach. Run with `bash --noprofile --norc -eo pipefail <file>` (same as GitHub Actions).
- If bash is unavailable: when `process.env.CI` is set, FAIL (exit 1) instead of SKIP; otherwise print SKIP and exit 0.
- Keep all existing assertions (empty outputs → exit 0, curl called, contains 失敗 and RUN_URL; full values → error_rate 5%超).
- Make sure `node scripts/run-test-files.js` handles it like the other files (check `scripts/run-test-files.js` for how pass/fail is detected and print the same result line style).

## Do not
- Do not change crawl-nta-qa.js, crawl-nta-sources.yml, schedules, permissions, secrets.

## Checks (through sbx)
- `node scripts/lib/__tests__/test-nta-sources-notify.js` (SKIP expected in sbx without CI)
- `node scripts/lib/__tests__/test-masters-workflow.js` if it exists
- js-yaml load of refresh-nta-qa.yml and check-tax-simulator-masters.yml

## Final report
Changed files, test counts, deviations with reasons.
