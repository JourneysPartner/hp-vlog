# Task: NTA QA catalog — failure notice + short retry for transient errors

Repository root = cwd. Risk: Normal. Do not commit, push or install anything.

## Files you may change (only these)
- `.github/workflows/refresh-nta-qa.yml`
- `scripts/crawl-nta-qa.js`
- `scripts/lib/__tests__/test-nta-qa-split.js`
- `scripts/lib/__tests__/test-workflow-run-injection.js` (only if needed)

Do not touch any other file (no masters data, no other workflows, no package.json).
Never write key-shaped strings (even fake tokens/secrets) anywhere.

## A. Notify step in `.github/workflows/refresh-nta-qa.yml`
Append a final step to job `refresh`:

```yaml
      - name: Notify
        if: ${{ !cancelled() && failure() }}
        env:
          NETLIFY_NOTIFY_URL: ${{ vars.NETLIFY_NOTIFY_URL }}
          NOTIFY_WEBHOOK_SECRET: ${{ secrets.NOTIFY_WEBHOOK_SECRET }}
          RUN_URL: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}
        run: |
          node scripts/notify.js \
            --event "nta_qa_refresh_failed" \
            --title "国税庁Q&Aカタログの更新に失敗しました" \
            --comment "実行ログを確認してください: ${RUN_URL}" \
          || echo "::warning::通知に失敗しました（処理は継続）"
```
(Model: `.github/workflows/crawl-nta-tsutatsu.yml` step `Notify`.) No inline `${{ }}` inside `run:`.

## B. Retry in `scripts/crawl-nta-qa.js`
Current `fetchBuffer(url, redirects)` (around line 212) does one https GET, 30 s timeout.

1. Rename the single-attempt function to `fetchOnce(url, redirects = 0)`. On non-200 it must
   read the response body (cap ~200 KB) and reject with an Error whose message stays
   `HTTP <status>: <url>` and which has properties `statusCode` (number) and `body` (Buffer).
   Timeout rejects with an Error with `code = 'ETIMEDOUT_NTA'` (message unchanged: `タイムアウト: <url>`).
   On 200, resolve the Buffer as now.
2. Add `isNtaSuspendedPage(buf)`: decode with existing `decodeHtml` and return true when the
   `<title>` contains `国税庁からのお知らせ`. Must be safe for PDFs / empty / undefined input.
3. Add `async function fetchWithRetry(url, options = {})` with options
   `fetchOnce` (default the real one), `sleep` (default `ms => new Promise(r => setTimeout(r, ms))`),
   `retries` (default `NTA_FETCH_RETRIES = 2` extra attempts → 3 attempts total),
   `retryDelayMs` (default `NTA_FETCH_RETRY_DELAY_MS = 45000`), `logger` (default console).
   Behaviour:
   - success (Buffer): if `isNtaSuspendedPage(buf)` → throw suspended error (below); else return buf.
   - error with `body` where `isNtaSuspendedPage(err.body)` → throw suspended error immediately, no retry.
   - error with `statusCode` 500-599 or `code === 'ETIMEDOUT_NTA'` → if attempts left, log a warning
     (`一時的なエラーのため <n>秒後に再試行します (<i>/<retries>): <message>`), `await sleep(retryDelayMs)`, retry;
     else rethrow the last error.
   - anything else (4xx, network errors, too many redirects) → rethrow at once, no retry.
   - Suspended error: `new Error('国税庁サイトが停止中です（「国税庁からのお知らせ」が表示されています）。時間をおいて再実行してください: ' + url)`
     with `code = 'NTA_SITE_SUSPENDED'`.
4. `fetchBuffer(url)` becomes `(url) => fetchWithRetry(url)`; `crawlSource` keeps using
   `options.fetchBuffer || fetchBuffer`, so existing tests are unaffected.
5. Export `fetchWithRetry`, `isNtaSuspendedPage`, `NTA_FETCH_RETRIES`, `NTA_FETCH_RETRY_DELAY_MS`.
6. Index (mokuji) failure must still stop the run before any write: check `crawlSource` / `main`;
   do not change that behaviour. If a suspended error reaches `main`, the process must exit non-zero
   with that message printed. Do NOT add logic to keep index rows when mokuji is empty (out of scope).

## Tests (add to `scripts/lib/__tests__/test-nta-qa-split.js`, same style as existing sections)
Use fake `fetchOnce` and a `sleep` that records calls without waiting.
- R1: 503 then 200 → returns buffer; fetchOnce called 2×; sleep called 1× with retryDelayMs.
- R2: persistent 503 → rejects with `HTTP 503`; fetchOnce called retries+1 times.
- R3: 404 → rejects at once, 1 call, no sleep. Timeout (`code ETIMEDOUT_NTA`) then 200 → succeeds.
- R4: suspension page (503 with body `<html><head><title>国税庁からのお知らせ</title></head>…`) →
  rejects at once with code `NTA_SITE_SUSPENDED` and the message containing `国税庁サイトが停止中`; 1 call, no sleep.
  Same page returned with 200 → same error.
- R5: index failure: `crawlSource` on a source with `indexUrl`, existing files and an `index.json`
  in a temp outDir, fetchBuffer throwing the suspended error for the index URL → rejects, and
  every existing file in the temp dir (including index.json) is byte-identical afterwards.
- Existing F2 and all other sections must still pass.

## Checks to run (through sbx)
- `node scripts/lib/__tests__/test-nta-qa-split.js`
- `node scripts/lib/__tests__/test-workflow-run-injection.js`
- YAML parse of the workflow: `node -e "require('js-yaml').load(require('fs').readFileSync('.github/workflows/refresh-nta-qa.yml','utf8'))"` (use the yaml lib present in node_modules; check which exists).

## Final report
List changed files, the test counts (pass/fail) of each command above, and any deviation from this spec with reason.
