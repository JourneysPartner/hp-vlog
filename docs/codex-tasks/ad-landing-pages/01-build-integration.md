# 01 Build integration and tests for two ad landing pages

You are working in the hp-vlog repository (static site generator, Node.js, no network).
Two new page templates already exist and are FINAL copy written by the field manager:

- `templates/pages/lp/ebay-export-refund.html`      -> generated as `lp/ebay-export-refund/index.html`, URL `/lp/ebay-export-refund/`
- `templates/pages/lp/online-seller-tax-return.html` -> generated as `lp/online-seller-tax-return/index.html`, URL `/lp/online-seller-tax-return/`

`listStaticPages()` in `scripts/build.js` already picks them up (`templates/pages/<dir>/<name>.html` -> `/<dir>/<name>/`).
Both templates carry `<meta name="robots" content="noindex">` in `<head>`, written exactly like `templates/pages/contact-thanks.html`.

## Goal

1. Pages with a robots noindex meta must not get a canonical link and must not appear in `sitemap.xml`.
2. Generated `/lp/` output is ignored by git, like `/services/`.
3. A new test file proves the pages are generated correctly and that the copy keeps the safety rules below.

## Files you may change (nothing else)

- `scripts/build.js` - only the two small changes described below, plus adding `hasRobotsNoindex` to the existing `module.exports` list.
- `.gitignore` - add `/lp/` to the block "段階2で増えたサブディレクトリ出力" (keep the comment style; mention `templates/pages/lp/*.html` as the source).
- `scripts/lib/__tests__/test-ad-landing-pages.js` - new file.
- `package.json` - append ` scripts/lib/__tests__/test-ad-landing-pages.js` to the END of the file list in the `masters:test` script. Change nothing else in package.json.

## Do NOT change (hard rules)

- `templates/pages/lp/*.html` - do not edit the copy, not even whitespace. If a test you write fails because of the template content, do NOT "fix" the template: leave the test strict, and report the failing assertion and the template line in your final report.
- `templates/pages/contact-thanks.html`, `templates/pages/privacy.html`, any other template or partial, `content/`, `blog/`, `assets/` (in particular `assets/js/tax-simulator*` files, which `masters:test` rewrites by itself - leave them as they are), `lp-project`, `scripts/lib/sitemap.js`, `scripts/lib/site-schema.js`, any workflow file.
- No new dependencies, no install, no network, no commit, no push.
- Do not add any analytics/Google tag code. Do not write HTML files directly from `scripts/build.js`; pages must keep going through the existing static-page loop.
- Do not weaken, skip or delete any existing test or gate.

## Change 1 - `scripts/build.js`: noindex pages get no canonical

`renderHeadCommon(entry, src)` (around line 1057) drops the canonical line for `NO_CANONICAL_PAGES` (`404.html`, `contact-thanks.html`).
Add one small helper near it, e.g.

```js
// <meta name="robots" content="...noindex..."> がテンプレートにあるページ（検索対象外）
function hasRobotsNoindex(src) {
  return /<meta\s+name="robots"\s+content="[^"]*\bnoindex\b[^"]*"\s*\/?>/i.test(String(src || ''));
}
```

and drop the canonical line when `NO_CANONICAL_PAGES.has(entry.src) || hasRobotsNoindex(src)`. Keep everything else in the head (og:url etc.) unchanged. Update the comment above `NO_CANONICAL_PAGES` in one short Japanese line to say noindex templates are also treated this way.

## Change 2 - `scripts/build.js`: noindex pages stay out of the sitemap

Where `staticPages` is built for `generateSitemapXml` (around line 1424), additionally filter out entries whose template source (`templates/pages/<entry.src>`) satisfies `hasRobotsNoindex`. Read the file with `fs.readFileSync(path.join(PAGES_DIR, e.src), 'utf8')`. Add a one-line Japanese comment. Do not change `scripts/lib/sitemap.js`.

Expected effect: the existing output does not change at all (contact-thanks is already excluded and is the only other noindex template); only the two new pages are kept out.

## Change 3 - new test `scripts/lib/__tests__/test-ad-landing-pages.js`

Follow the style of `scripts/lib/__tests__/test-service-pages-content.js` and `test-performance-basics.js`: `'use strict'`, a short Japanese header comment, `passed`/`failed` counters, `assert(cond, label)` printing `✓`/`✗`, Japanese labels, a final `PASS: n / FAIL: m` line and `process.exit(failed > 0 ? 1 : 0)`. Normalise CRLF to LF when reading. Make it self-contained: first run the build like `test-performance-basics.js` does (`execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build.js')], { cwd: ROOT, stdio: ['ignore', 'ignore', 'pipe'] })`) and assert it succeeded.

Constants: `PAGES = { 'ebay-export-refund': ..., 'online-seller-tax-return': ... }` with template path and output path.
`INTAKE = '新規の受付は 2/10 まで。件数に限りがあります。'`, `ACCOUNTANT = '近畿税理士会所属 税理士 毛利順活'`, `LINE_URL = 'https://lin.ee/u1IDDuS'`.

Assertions (one `assert` per bullet per page where it says "each page"):

1. Generation
   - each page: the output file exists.
   - each page: no `{{` left in the output.
2. noindex / canonical / sitemap / structured data
   - each page: output contains `<meta name="robots" content="noindex">` exactly once.
   - each page: output contains no `rel="canonical"`.
   - `sitemap.xml` contains no `/lp/` at all.
   - `sitemap.xml` still contains `https://mori-zeirishi.net/services/ebay-export/` and `https://mori-zeirishi.net/pricing/`, and still does not contain `contact-thanks` (regression guard).
   - `contact-thanks.html` output still has no `rel="canonical"`; `services/ebay-export/index.html` and `pricing/index.html` still have exactly one `rel="canonical"` (regression guard for the new rule).
   - each page: no JSON-LD object whose `@type` is `Service` (parse the `<script type="application/ld+json">` blocks like `jsonLd()` in test-service-pages-content.js).
   - `analytics-page-map.json` has keys `/lp/ebay-export-refund/` and `/lp/online-seller-tax-return/` (pages are measured).
   - unit check of the helper: `scripts/build.js` already ends with `module.exports = Object.freeze({ ... })` (and `if (require.main === module) main();`). Add `hasRobotsNoindex` to that existing export list, `require('../../build')` in the test, and check: the contact-thanks style meta `<meta name="robots" content="noindex">` (true), `<meta name="robots" content="noindex, nofollow">` (true), `<meta name="robots" content="index, follow">` (false), a template with no robots meta (false), and the real `templates/pages/contact-thanks.html` (true) and `templates/pages/pricing.html` (false).
3. Intake notice (one easily replaceable place, online-seller only)
   - Across ALL files under `templates/` (recursive), the string `INTAKE` occurs exactly once, and that file is `templates/pages/lp/online-seller-tax-return.html`.
   - output of online-seller page contains `INTAKE` exactly once; output of eBay page contains it 0 times and contains no `2/10`.
   - in the online-seller template, the element with class `lp-intake-notice` occurs exactly once and its text contains no number of cases (no match for `/\d+\s*(件|名|人|社|枠)/`).
4. Tax accountant line
   - each page: output contains `ACCOUNTANT` exactly once.
5. Contact routes
   - each page: every `<a ...>` whose href contains `lin.ee` has exactly `href="https://lin.ee/u1IDDuS"` and `data-track="line"`; there are at least 2 such links per page.
   - each page: there is at least one `<a ... href="/contact.html" ...>`.
   - each page: the `{{SERVICE_FLOW_HTML}}` steps are present in order: `お問い合わせ（フォーム・LINE・電話）`, `30 分の無料オンライン面談`, `お見積り`, `ご契約`, `資料の受け渡し` (as `<h4>` texts, same check as test-service-pages-content.js).
6. Prices identical to the pricing page (read `templates/pages/pricing.html` as the source of truth; compare template sources, whitespace-normalised: collapse runs of whitespace to one space and trim)
   - each page: every `<tr>` inside a `<table ... pricing-table ...>` tbody of the LP template equals (normalised) one `<tr>` of the `pricing-table` tbody in pricing.html. Expected rows: eBay page = the row whose header is `eBay輸出の消費税還付`; online-seller page = rows `確定申告（個人・単発）` and `記帳代行のみ`. Assert the expected row headers are present AND every LP row matches.
   - online-seller page: every `<tr>` in the tbody of its other table (the `about-table` table without `pricing-table`) equals one `<tr>` of the first `about-table` tbody in pricing.html (rows `決算・確定申告` and `記帳代行`).
   - each page: contains the exact sentence `表示はすべて税込です。事業の規模や取引の件数で変わるため、目安としてご覧ください。正式な金額は無料相談のあとにお見積りでご提示します。` and that same sentence is present in pricing.html.
   - each page: every `<li>` of its `料金が決まる要素` list appears as a `<li>` in pricing.html.
   - each page template: does not contain `顧問`.
7. Wording guard on the two LP template sources (not on generated output, because the shared header/footer are out of scope)
   - none of: `必ず`, `確実`, `最大`, `最安`, `No.1`, `ナンバーワン`, `日本一`, `専門`, `特化`, `最適`, `豊富`, `得意`, `強い`, `他の税理士`, `他社`, `還付金を受け取れます`, `戻ります`, `届出`, `年内`, `12月31日`, `12/31`.
   - none of the generated LP outputs contains a string that looks like a key or token (`/AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{30,}/`).

## How to run (inside the sandbox)

Run commands only through `sbx`. Useful commands:

- `node scripts/build.js`
- `node scripts/lib/__tests__/test-ad-landing-pages.js`
- `node scripts/lib/__tests__/test-service-pages-content.js`
- `node scripts/lib/__tests__/test-performance-basics.js`
- `node scripts/validate.js`

Do not run the full `npm run masters:test` (it takes over 10 minutes and rewrites tracked simulator files); the field manager runs it at acceptance.

## Final report (plain text, English is fine)

- Files changed, with a one-line reason each.
- The exact diff summary of `scripts/build.js` (which functions/lines).
- Output of the new test (PASS/FAIL counts) and of `test-service-pages-content.js` and `test-performance-basics.js` (counts).
- Any assertion that fails because of template content, with the template line (do not edit templates).
- Anything you could not do.
