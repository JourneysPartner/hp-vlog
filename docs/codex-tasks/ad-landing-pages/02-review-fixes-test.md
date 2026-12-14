# 02 Test update after review round 1 (PR #839)

You are working in the hp-vlog repository (static site generator, Node.js, no network).
The field manager has already edited the two landing-page templates. They are FINAL:

- `templates/pages/lp/ebay-export-refund.html`: its `pricing-table` tbody now has three rows, copied verbatim from `templates/pages/pricing.html`: `eBay輸出の消費税還付`, `確定申告（個人・単発）`, `記帳代行のみ`.
- Both `templates/pages/lp/ebay-export-refund.html` and `templates/pages/lp/online-seller-tax-return.html`: the price notes list (`<ul class="service-list" style="margin-top:18px;">`) now also holds the line from `templates/pages/pricing.html` line 179:
  `<li>表にないご依頼（修正申告・過年度の申告・遺産分割の相談など）は個別にお見積りします</li>`

Your job is to update the existing test `scripts/lib/__tests__/test-ad-landing-pages.js` so it checks these two changes. Nothing else.

## File you may change (nothing else)

- `scripts/lib/__tests__/test-ad-landing-pages.js`

## Do NOT change (hard rules)

- Any template (`templates/**`), including the two LP templates and `pricing.html` - not even whitespace. If an assertion fails because of template content, do NOT edit the template: keep the test strict and report the failing assertion and the template line.
- `scripts/build.js`, `package.json`, `.gitignore`, any workflow file, `content/`, `blog/`, `assets/` (in particular `assets/js/tax-simulator*`, which other test runs rewrite by themselves - leave them as they are), any other test.
- No new dependencies, no install, no network, no commit, no push.
- Do not weaken, skip or delete any existing assertion. Keep the file's style (Japanese labels, `assert(cond, label)`, `✓`/`✗`, final `PASS: n / FAIL: m`).

## Change A - eBay price rows (section 6)

Change `PRICING_HEADERS['ebay-export-refund']` to:

```js
'ebay-export-refund': ['eBay輸出の消費税還付', '確定申告（個人・単発）', '記帳代行のみ'],
```

Leave the existing loop as it is (it already asserts that the expected headers are present and that every LP row equals one row of the pricing page's `pricing-table` tbody, whitespace-normalised). Leave `'online-seller-tax-return'` unchanged.

## Change B - "個別にお見積り" line on both pages (section 6)

Add one assertion per page (so 2 new assertions in total), placed in section 6 after the existing `料金が決まる要素` loop and before the `顧問` loop:

- From `pricingSrc`, take all `<li>` texts (whitespace-normalised with the existing `normaliseWs`; the existing `pricingListItems` set already holds them) that start with `表にないご依頼`. There must be exactly one; call it the pricing sentence.
- For each LP template: take all its `<li>` texts (same extraction and normalisation). Exactly one of them starts with `表にないご依頼`, and it is identical to the pricing sentence.
- The assertion for a page fails if the pricing page has zero or more than one such line, if the LP has zero or more than one, or if the texts differ in any character (after whitespace normalisation).
- Label, for example: `${slug}: 表にないご依頼の見積りの文が pricing.html と同じ`.

Do not hardcode the sentence as the only source of truth: derive it from `pricing.html` as described, so a future change to the pricing page makes this test fail until both LPs are updated.

Expected result after your change: the test prints `PASS: 48 / FAIL: 0` (46 before, plus the 2 new assertions).

## Self-check (do this before you report)

Temporarily prove that the new assertions can fail, then undo every temporary change:
- Change B: run the test with a modified copy of the logic or an in-memory string (do NOT edit the template files on disk) and show that a different sentence or a missing line makes the check false. If you cannot do that without touching templates, describe the reasoning in the report instead.

## How to run (inside the sandbox)

Run commands only through `sbx`. Useful commands:

- `node scripts/lib/__tests__/test-ad-landing-pages.js`
- `node scripts/lib/__tests__/test-service-pages-content.js`
- `node scripts/lib/__tests__/test-performance-basics.js`

Do not run the full `npm run masters:test` (it takes over 10 minutes and rewrites tracked simulator files); the field manager runs it at acceptance.

## Final report (plain text, English is fine)

- The diff of `scripts/lib/__tests__/test-ad-landing-pages.js` (unified diff).
- Output of the test (PASS/FAIL counts) and of `test-service-pages-content.js` and `test-performance-basics.js` (counts).
- How you proved the new assertions can fail.
- Any assertion that fails because of template content, with the template line (do not edit templates).
- Anything you could not do.
