# Fix round 1 for PR #833 (NTA QA notify + retry)

Repository root = cwd. Do not commit, push or install. Previous spec: `SPEC.md` in this folder (already implemented).
Never write key-shaped strings (even fake tokens) anywhere; for fake Chatwork values use plain words like `dummy-token`.

## Files you may change (only these)
- `scripts/crawl-nta-qa.js`
- `scripts/lib/__tests__/test-nta-qa-split.js`
- `.github/workflows/refresh-nta-qa.yml`
- `.github/workflows/crawl-nta-sources.yml` (only the `Notify Chatwork` step body and the two cron comments)
- new file `scripts/lib/__tests__/test-nta-sources-notify.js`
- `package.json` ONLY if a test list there must include the new test file (check how other `test-*.js` files are run, e.g. scripts in package.json or a runner; follow the same pattern; no new dependencies).

## M1. Run-wide retry budget
- In `crawl-nta-qa.js` add `NTA_FETCH_RETRY_BUDGET = 4` (total extra attempts allowed across the whole run).
- `fetchWithRetry(url, options)` gets option `budget`: an object `{ remaining: number }`. Before each retry, if `budget.remaining <= 0`, log a warning
  (`再試行の上限（実行全体で N 回）に達したため再試行しません: <message>`) and rethrow; otherwise decrement and retry.
  When `budget` is not given, no run-wide limit (keeps unit tests simple).
- The real `fetchBuffer(url)` passes one module-level shared budget object created from `NTA_FETCH_RETRY_BUDGET`.
- Export `NTA_FETCH_RETRY_BUDGET`.
- `.github/workflows/refresh-nta-qa.yml`: add `timeout-minutes: 150` to job `refresh` with a short Japanese comment
  (worst case without retries ~188 docs x 31 s ≈ 97 min, plus retry budget 4 x 45 s; leaves room before cancellation so Notify can run on failure).
- Test: shared budget `{ remaining: 2 }`, fetchOnce always 503, call fetchWithRetry on 3 different URLs sequentially with retries=2:
  total sleep calls === 2, all 3 reject with HTTP 503, budget.remaining === 0, and the 3rd URL is fetched exactly once.

## M2. crawl-nta-sources.yml Notify Chatwork robust to empty outputs
- At the top of the step `run:` (after the token check), default numeric values:
  `ERROR_RATE="${ERROR_RATE:-0}"`, `DELETED="${DELETED:-0}"`, `DELETION_HELD="${DELETION_HELD:-0}"`,
  and also FETCHED/SKIPPED/ERRORS/DURATION `:-0` for the message. Keep all values in `env:`; no `${{ }}` in `run:`.
- When JOB_STATUS is not success, include `実行: ${RUN_URL}` in the STATUS_MARK line or message.
- Fix the comments at line ~7 and ~13: `0 15 1 * *` is 毎月 2 日 JST 00:00（1 日 UTC 15:00）. Do NOT change the cron value.
- New test `scripts/lib/__tests__/test-nta-sources-notify.js` (plain node script, same style/assert/exit-code as other test files):
  load the workflow with `js-yaml`, find step `Notify Chatwork`, write its `run` body to a temp file, create a temp dir with a fake
  `curl` shell script that writes its args to a file and prints `{}`; run `bash -e <file>` with PATH prefixed by that dir and env:
  CHATWORK_API_TOKEN=dummy-token, CHATWORK_ROOM_ID=dummy-room, JOB_STATUS=failure, RUN_URL=https://example.test/run, and all
  other step env values empty strings. Assert exit 0, the fake curl was called, and its recorded args contain `失敗` and the RUN_URL.
  Second case: all values filled (ERROR_RATE=7.5, DELETED=12 ...) → exit 0, curl called, contains `error_rate 5%超`.
  If `bash` is not runnable in the environment, print `SKIP: bash unavailable` and exit 0 (the sandbox cannot start bash; the controller runs it outside).
  Never call real curl / Chatwork.

## M3. 200 body cut mid-way
- In `fetchOnce`, 200 branch: add `res.on('error', ...)` and `res.on('close', ...)`; if the response is not complete (`!res.complete`) reject with
  Error `接続が途中で切れました: <url>` and `code = 'ECONNRESET_NTA'`; guard with a settled flag so it resolves/rejects once.
- `isTransientNtaError` treats `ECONNRESET_NTA` as transient (retryable).
- Make the HTTP getter injectable for tests: `fetchOnce(url, redirects = 0, options = {})` with `options.get` defaulting to `https.get`
  (pass options through on redirect). Export `fetchOnce`.
- Tests: fake `get` returning an EventEmitter req and calling the callback with a fake res (EventEmitter, statusCode 200, headers {},
  `resume(){}`) that emits one `data` chunk, then sets `complete=false` and emits `close` → rejects with code ECONNRESET_NTA.
  A complete one (`complete=true`, `end` then `close`) → resolves the buffer. And fetchWithRetry: ECONNRESET_NTA then 200 → succeeds after 1 sleep.

## L2. Tests
- No-retry tests: 404 → 1 call, 0 sleeps (keep/confirm); error without statusCode (`code: 'ECONNRESET'`) → 1 call, 0 sleeps;
  `リダイレクトが多すぎます` error → 1 call; status boundaries 499 and 600 → no retry, 500 and 599 → retry.
  Suspension page with 200 and with 503 → 1 call, 0 sleeps (keep/confirm).
- R5: make the index.json check strict: assert `index.json` bytes are identical (Buffer.equals) in its own explicit assert, in addition to the all-files check.
- Do NOT change F2 / per-document error handling in `crawlSource`.

## Checks (through sbx)
- `node scripts/lib/__tests__/test-nta-qa-split.js`
- `node scripts/lib/__tests__/test-nta-sources-notify.js` (may SKIP in sbx)
- js-yaml load of both changed workflows.

## Final report
Changed files, test counts per command, deviations with reasons.
