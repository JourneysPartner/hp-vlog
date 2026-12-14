# 05 Owner's changes of 2026-12-14: date-switching intake band and new section order, with tests (PR #839)

You are working in the hp-vlog repository (static site generator, Node.js, no network).
The two landing pages are built from:

- `templates/pages/lp/ebay-export-refund.html`      -> `lp/ebay-export-refund/index.html`
- `templates/pages/lp/online-seller-tax-return.html` -> `lp/online-seller-tax-return/index.html`

The test is `scripts/lib/__tests__/test-ad-landing-pages.js` (it runs the build first; 83 assertions before this job).
Production host: `mori-zeirishi.net`. Deploy previews: `deploy-preview-<PR number>--luminous-malasada-5506ed.netlify.app`.

## What the field manager already did (do not redo, do not touch outside the band lines)

1. On both pages the whole "担当する税理士" section (heading, round photo `author-mori.png`, name, title, career text)
   moved from between the price section `#lp-price` and the shared flow section to the very bottom: directly after the
   small cross-link block `<div class="lp-crosslink">...</div>` and directly before `{{FOOTER}}` (which starts with
   `<!-- ========== FOOTER ========== -->` and `<footer class="footer">`). Its text did not change.
2. In the online-seller template, lines 30-31 are now:
   ```html
       <!-- 新規受付の案内: この 1 行だけを差し替える（件数は書かない）。最初の画面の中に置き、畳まない -->
       <p class="lp-intake-notice">年内受付締め切りは12月25日まで</p>
   ```
   These two lines are what you replace in part 1.

## Your job

Part 1: make the yellow band switch by Japan date. Part 2: one CSS rule. Part 3: update the test. Nothing else.

## Files you may change (nothing else)

- `templates/pages/lp/online-seller-tax-return.html` - ONLY the two lines quoted above (replace them). Nothing else in
  that file, not even whitespace.
- `assets/css/style.css` - ONLY add one rule inside section 28 (see part 2).
- `scripts/lib/__tests__/test-ad-landing-pages.js`

## Do NOT change (hard rules)

- `templates/pages/lp/ebay-export-refund.html`, any partial, any other template.
- `assets/js/lp.js`, `assets/js/main.js`, `assets/js/tax-simulator*` (other test runs rewrite these by themselves -
  leave them as they are), any CSS rule outside section 28, `scripts/build.js`, `scripts/lib/*.js`, `package.json`,
  `.gitignore`, `netlify.toml`, any workflow file, `content/`, `blog/`, any other test file.
- No new dependencies, no install, no network, no commit, no push. No analytics or Google tag code.
- Do not weaken, skip or delete any existing assertion, except the exact edits listed in part 3. Keep section 9
  (sticky bar, CSS) exactly as it is.

## Part 1. The band (online-seller template, replacing the two lines above)

The owner's schedule, by the calendar date in Japan (Asia/Tokyo, UTC+9, no daylight saving), with the year:

| Japan date (inclusive) | band |
|---|---|
| up to and including 2026-12-25 | `年内受付締め切りは12月25日まで` |
| 2026-12-26 through 2027-02-10 | `令和8年分の確定申告：新規の受付は 2/10 まで。件数に限りがあります。` |
| from 2027-02-11 | no band at all |

Both texts exactly as written (half-width digits; the first has no punctuation; the second is the page's earlier text).
No other words, no counts, no "残りわずか".

Write, in this order (4-space indent like the surrounding hero markup):

1. A Japanese HTML comment (one or two lines) saying: the band switches by the Japan date (UTC+9) in the small script
   right below; in the HTML it is empty and hidden, so without JavaScript nothing is shown and an expired deadline is
   never left on screen; the date override `?lp-date=YYYY-MM-DD` works only on
   `deploy-preview-<number>--….netlify.app`. The comment must NOT contain any word of the test's `FORBIDDEN` list
   (notably `年内`, `12月31日`, `12/31`, `届出`, `確実`) - write "1 つ目の文" / "2 つ目の文" instead of quoting texts.
2. Exactly `<p class="lp-intake-notice" id="lp-intake" hidden></p>` (empty).
3. Directly after it (only a newline and indentation between), one inline script
   `<script data-lp-intake>` ... `</script>` (the attribute keeps it apart from the site's bare `<script>` tags; it is
   synchronous on purpose, so the band is decided while the page is parsed and the first view does not jump).

The script, plain ES5 (`var`, `function`, no arrow functions, no `let/const`, no template literals), wrapped in an
IIFE `(function () { ... })();`, must:

- `var band = document.getElementById('lp-intake'); if (!band) return;`
- Hold the schedule as an array named `PHASES` of `{ last: 'YYYY-MM-DD', text: '...' }`, in date order:
  `{ last: '2026-12-25', text: '年内受付締め切りは12月25日まで' }` and
  `{ last: '2027-02-10', text: '令和8年分の確定申告：新規の受付は 2/10 まで。件数に限りがあります。' }`.
  Each text occurs exactly once in the whole template (only in this array).
- Compute today's Japan date as a full `YYYY-MM-DD` string from the device clock, independent of the device time zone:
  `var jst = new Date(Date.now() + 9 * 60 * 60 * 1000);` and then ONLY the UTC getters `jst.getUTCFullYear()`,
  `jst.getUTCMonth() + 1`, `jst.getUTCDate()`, zero-padded to two digits (a small `pad` function). Use exactly the
  expression `9 * 60 * 60 * 1000` and exactly those three getter names (the test mutates them).
- Date override for review, ONLY on deploy previews: read `location.search` with a regex like
  `/[?&]lp-date=(\d{4}-\d{2}-\d{2})(?:&|$)/`; use the captured date as today ONLY IF
  `/^deploy-preview-\d+--[a-z0-9-]+\.netlify\.app$/.test(location.hostname)` (write this regex literally). On any other
  host, or with a malformed value, ignore it silently.
- Pick the first phase whose `last` is >= today (plain string comparison of full `YYYY-MM-DD` strings - never compare
  month/day without the year). If one is found: `band.textContent = phase.text; band.hidden = false;`. If none: do
  nothing (the band stays empty and hidden).
- Touch nothing else: no `innerHTML`, `insertAdjacentHTML`, `document.write`, `fetch`, `XMLHttpRequest`, storage,
  cookies, `eval`, `new Function`, timers, event listeners, `window`, `console`.

## Part 2. CSS (section 28 of `assets/css/style.css` only)

Right after the existing `.lp-intake-notice { display: block; ... }` rule add:

```css
/* 受付の帯は、ページの脚本が日付で表示を決めるまで隠す（Bootstrap が読めなくても隠れるように） */
.lp-intake-notice[hidden] { display: none; }
```

(Needed because `.lp-intake-notice { display: block }` would otherwise override the browser's `[hidden]` rule.)

## Part 3. The test (`scripts/lib/__tests__/test-ad-landing-pages.js`)

### A. Constants

- Replace `INTAKE` by two constants:
  `const INTAKE_DEC = '年内受付締め切りは12月25日まで';`
  `const INTAKE_JAN = '令和8年分の確定申告：新規の受付は 2/10 まで。件数に限りがあります。';`
  and `const INTAKE_TEXTS = [INTAKE_DEC, INTAKE_JAN];`. Update every existing use of `INTAKE` as described below.
- `const BAND_HTML = '<p class="lp-intake-notice" id="lp-intake" hidden></p>';`
- `const ACCOUNTANT_HEADING = '<h2 class="lp-heading">担当する税理士</h2>';`
- `const ACCOUNTANT_TEXT = '担当する税理士 毛利 順活（もうり よしいく） 税理士 ／ 毛利順活税理士事務所 代表 国税局で法人税・所得税・消費税・相続税など主要な税目を 20 年余り担当し、税理士として独立。ネット販売・個人事業主・相続の税務を全国オンラインで支援しています。';`
  (= `textOf` of the accountant section's inner HTML).
- Keep `FORBIDDEN` exactly as it is.

### B. Section 3 (受付案内) - same 4 asserts, updated

1. templates-wide: each of `INTAKE_TEXTS` occurs exactly once under `templates/`, and only in the online-seller
   template (label: `templates/ 全体で受付の 2 つの文はそれぞれ online-seller のテンプレートの 1 か所だけ（...）`).
2. online-seller output: each of `INTAKE_TEXTS` occurs exactly once (label `online-seller: 生成物に受付の 2 つの文が1回ずつ`).
3. eBay output: contains none of `INTAKE_TEXTS`, no `2/10`, no `12月25日`, no `lp-intake`, no `data-lp-intake`
   (label `ebay: 受付の帯も文も 2/10 も無い`).
4. online-seller template: `lp-intake-notice` occurs exactly once, the element is exactly `BAND_HTML` (empty, hidden),
   and neither of `INTAKE_TEXTS` matches `/\d+\s*(件|名|人|社|枠)/` or contains `残り` (label
   `online-seller: lp-intake-notice は空で隠れた1要素で、文に件数を書いていない`).

### C. Section 7 (表現の安全) - one targeted exception, plus 1 new assert

1. Forbidden-word loop (still one assert per page): eBay template checked exactly as today. Online-seller template:
   require that the JS string literal `'年内受付締め切りは12月25日まで'` (with the single quotes) occurs exactly once,
   remove that one occurrence, require that the removal changed the string, then apply the same `FORBIDDEN` check to
   the rest (so `年内` is allowed only in that one schedule entry). Label for online-seller:
   `online-seller-tax-return: 禁止表現が無い（受付の帯の 1 つ目の文だけ「年内」を許す）`; eBay keeps its label.
2. New: `「年内」は online-seller の受付の帯の脚本の 1 回だけ`: in the outputs, `年内` occurs exactly once in the
   online-seller page and it lies inside the `<script data-lp-intake>` element; 0 times in the eBay page.

### D. Section 8 (作り) - update 2 asserts, add 5

Update:
- `online-seller: 受付案内は最初の画面にだけ1回（lp-intake-notice）` -> label
  `online-seller: 受付の帯と脚本は最初の画面にだけ1回`: in `sectionById(output, 'lp-fv')`: `BAND_HTML` once, one
  `<script data-lp-intake>` element, each of `INTAKE_TEXTS` once; and in the whole output `BAND_HTML`,
  `<script data-lp-intake>` and each text exactly once.
- `ebay: 最初の画面に受付案内も 2/10 も無い`: the eBay first view contains none of `INTAKE_TEXTS`, no `2/10`, no
  `lp-intake`.

Add:
1. `online-seller: 受付の帯は最初の画面の見出しの直後、脚本の後ろに説明文`: in the online-seller first view, between the
   first `</h1>` and `BAND_HTML` there are only whitespace and HTML comments (`/^(?:\s|<!--[\s\S]*?-->)*$/`); between
   the end of `BAND_HTML` and `<script data-lp-intake>` only whitespace; between that script's `</script>` and the next
   `<p class="page-hero-sub">` only whitespace.
2. A pure function `checkAccountantOrder(html, crossTarget)` -> `{ ok, failures: [] }` and one assert per page
   `${slug}: 担当する税理士の欄は、もう 1 枚へのリンクの下・フッターの直前にある` using
   `checkAccountantOrder(read(PAGES[slug].output), CROSSLINKS[slug])`. Inside it:
   - `ACCOUNTANT_HEADING` occurs exactly once.
   - The accountant section = from the last `<section` opening tag before the heading to the first `</section>` after
     the heading (inclusive); its opening tag is exactly `<section class="lp-section bg-gray">`.
   - The cross-link block matches exactly once:
     `/<div class="lp-crosslink">\s*<div class="container">\s*<p>[\s\S]*?<\/p>\s*<\/div>\s*<\/div>/`, and its `<p>`
     contains `href="${crossTarget}"`.
   - The `<section ... id="lp-contact" ...>` opening tag comes before the cross-link block.
   - Between the end of the cross-link block and the start of the accountant section: only whitespace and HTML comments.
   - Between the end of the accountant section and `<footer class="footer">`: only whitespace and HTML comments; and
     `<footer class="footer">` occurs exactly once.
   - A readable failure message for each broken rule.
3. One assert per page `${slug}: 担当する税理士の欄の文は変わっていない`: `textOf` of the accountant section's inner HTML
   equals `ACCOUNTANT_TEXT`, and the section has exactly one `<img`, with `src="/assets/images/author-mori.png"` and
   `alt="税理士 毛利 順活"`.
4. `順序の確認は元の並び・割り込みを見逃さない`: on the online-seller output, in memory only, `checkAccountantOrder` must
   return NOT ok for each variant (first assert each variant differs from the original; an unchanged variant fails
   this assert): (a) old order - cut the accountant section out and insert it right before the first
   `<section class="section-py bg-gray">` (the flow section); (b) insert `<div class="x">x</div>` right before
   `<footer class="footer">`; (c) insert `<p>x</p>` right after the cross-link block.

### E. New section 10, just before `=== 結果 ===`:
`console.log('=== 10. 受付の帯の切り替え（日本の日付） ===');`

Helpers (pure, reusable on mutated strings):

- `bandScript(html)` -> the inner source of the single `<script data-lp-intake>...</script>` (fail if not exactly one).
- `runBand(source, { epochMs, hostname, search })` -> `{ hidden, text, sets: [], error }`. Run with
  `vm.runInNewContext(source, context, { filename: 'lp-intake.js' })`, where `context` has ONLY: `document`
  (`getElementById('lp-intake')` returns a fake band `{ hidden: true, textContent: '' }` implemented with getters/setters
  that record every property set in `sets`; any other id returns `null`; no other methods), `location`
  (`{ hostname, search }`), and `Date` = a subclass of the real `Date` whose `now()` returns `epochMs` and whose
  no-argument constructor uses `epochMs` (with arguments it behaves like the real `Date`, so local getters follow the
  process time zone). No `window`, `console`, timers, `fetch`, storage, `navigator`. Catch exceptions into `error`.
- `withTimeZone(tz, fn)`: set `process.env.TZ = tz`, then PROVE the switch took effect:
  `new Date(Date.UTC(2026, 11, 25, 15)).getTimezoneOffset()` must equal the expected value (`Asia/Tokyo` -540,
  `UTC` 0, `America/Los_Angeles` 480); run `fn`; finally restore the previous `TZ` (delete it if it was unset). If the
  runtime switch does not take effect on this platform, run the cases for that zone in a child process instead
  (`execFileSync(process.execPath, [...], { env: { ...process.env, TZ: tz } })`, e.g. re-running this file with a
  `--band-cases` flag that prints JSON) - either way the offset proof must pass, or the assert fails.

Date cases (JST times; convert with `Date.UTC(...)` minus 9 hours). For each case, one assert that runs it under all
three zones (`Asia/Tokyo`, `UTC`, `America/Los_Angeles`) with `hostname: 'mori-zeirishi.net', search: ''` and expects
no error, and either `{ hidden: false, text: <expected> }` or, for "none", `{ hidden: true, text: '' }` with no
`textContent`/`hidden` set at all (`sets` empty). Label like `帯: 2026-12-25 23:59:59.999 JST は 1 つ目の文（3 つの時間帯）`.

| JST time | expected |
|---|---|
| 2026-11-30 12:00 | INTAKE_DEC |
| 2026-12-14 12:00 | INTAKE_DEC |
| 2026-12-25 23:59:00 | INTAKE_DEC |
| 2026-12-25 23:59:59.999 | INTAKE_DEC |
| 2026-12-26 00:00:00 | INTAKE_JAN |
| 2027-01-15 12:00 | INTAKE_JAN |
| 2027-02-10 23:59:00 | INTAKE_JAN |
| 2027-02-10 23:59:59.999 | INTAKE_JAN |
| 2027-02-11 00:00:00 | none |
| 2027-12-20 12:00 (next December) | none |
| 2028-01-20 12:00 | none |

Also check the case results against each other: for the 3 edge pairs (12-25 23:59:59.999 vs 12-26 00:00, 02-10
23:59:59.999 vs 02-11 00:00) the two results differ in every zone.

Override asserts (clock fixed at 2026-12-14 12:00 JST, zones `Asia/Tokyo` and `America/Los_Angeles`):

- `帯の日付の上書きはデプロイプレビューでだけ効く`: host `deploy-preview-839--luminous-malasada-5506ed.netlify.app`:
  `?lp-date=2026-12-26` -> INTAKE_JAN; `?utm_source=x&lp-date=2027-02-10` -> INTAKE_JAN; `?lp-date=2027-02-11` -> none;
  `?lp-date=2026-12-25` -> INTAKE_DEC; `''` -> INTAKE_DEC; malformed `?lp-date=2026-1-1`, `?lp-date=20261226`,
  `?lp-date=2026-12-26x` -> INTAKE_DEC.
- `帯の日付の上書きは本番などでは効かない`: with `?lp-date=2027-02-11` and with `?lp-date=2026-12-26`, every one of
  these hosts gives INTAKE_DEC: `mori-zeirishi.net`, `www.mori-zeirishi.net`, `luminous-malasada-5506ed.netlify.app`,
  `main--luminous-malasada-5506ed.netlify.app`, `ad-landing-pages--luminous-malasada-5506ed.netlify.app`,
  `deploy-preview-839--luminous-malasada-5506ed.netlify.app.example.com`, `xdeploy-preview-839--a.netlify.app`,
  `localhost`, `127.0.0.1`.

Static / no-JS assert `JavaScript が動かないときと脚本の前は帯を出さない`:
- the online-seller template and output contain `BAND_HTML` exactly once (empty element with `hidden`);
- with the CSS parser from section 9 (`cssRules`), a top-level rule (media `''`) whose selector list contains exactly
  `.lp-intake-notice[hidden]` has `display: none`;
- the script source contains none of: `innerHTML`, `insertAdjacentHTML`, `document.write`, `fetch`, `XMLHttpRequest`,
  `localStorage`, `sessionStorage`, `cookie`, `eval`, `Function(`, `setTimeout`, `setInterval`, `addEventListener`,
  `window`, `=>`, `let `, `const `, a backtick;
- running it at 2026-12-14 12:00 JST sets only `textContent` and `hidden` (in `sets`).

Mutation assert `切り替えの確認は壊れた脚本を見逃さない`: for each in-memory variant of the real script source (assert
each replacement changed the string), rerun the date and override cases above; the variant must fail at least one
case: (a) `getUTCFullYear` -> `getFullYear`, `getUTCMonth` -> `getMonth`, `getUTCDate` -> `getDate` (local getters);
(b) `9 * 60 * 60 * 1000` -> `0` (UTC date); (c) the literal `/^deploy-preview-\d+--[a-z0-9-]+\.netlify\.app$/.test(location.hostname)`
-> `true` (no host guard); (d) `jst.getUTCFullYear()` -> `2026` (year ignored, so next December would show the first
text again).

## Self-check (before you report)

- Run the test; all assertions must pass. Report the final count and how it is made up (83 before).
- Temporarily change `INTAKE_DEC` in the test to `年内受付締め切りは12月25日まで。` (added full stop), run the test,
  confirm the band asserts fail, restore the constant exactly.

## How to run (inside the sandbox)

Run commands only through `sbx`:

- `node scripts/build.js`
- `node scripts/lib/__tests__/test-ad-landing-pages.js`
- `node scripts/lib/__tests__/test-performance-basics.js`
- `node scripts/lib/__tests__/test-service-pages-content.js`
- `node scripts/lib/__tests__/test-google-ads-tag.js`
- `node scripts/validate.js`

Do not run the full `npm run masters:test` (over 10 minutes; rewrites tracked simulator files); the field manager runs it.

## Final report (plain text, English is fine)

- `git diff --stat` and the full diff of the three files you changed.
- PASS/FAIL counts of the four tests above and the error/warning counts of `validate.js`.
- Whether the runtime `TZ` switch worked or you used child processes; the offset proof.
- The self-check result.
- Anything that fails because of template content (with the template line), and anything you could not do.
