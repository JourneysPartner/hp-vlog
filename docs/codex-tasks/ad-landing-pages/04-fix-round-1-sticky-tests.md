# 04 Fix round 1 for the ad landing pages: sticky-bar behaviour test and three small CSS fixes (PR #839)

You are working in the hp-vlog repository (static site generator, Node.js, no network).
The two landing pages are built from:

- `templates/pages/lp/ebay-export-refund.html`      -> `lp/ebay-export-refund/index.html`
- `templates/pages/lp/online-seller-tax-return.html` -> `lp/online-seller-tax-return/index.html`

They load `assets/js/lp.js` (mobile sticky bar `#lp-sticky-cta`) and are styled by section 28 at the end of
`assets/css/style.css` (it starts with the comment `/* ── 28. 広告用ランディングページ（/lp/ の 2 枚だけ）── */`).
The test is `scripts/lib/__tests__/test-ad-landing-pages.js` (currently 72 assertions, all passing).

A review found that the sticky-bar behaviour is not really tested (section 8 only checks that three words occur in
`lp.js`), plus three small CSS issues. Your job: (A) three CSS fixes inside section 28, (B) a new test section that
runs the real `lp.js` with a fake `IntersectionObserver` and checks the CSS. Nothing else.

## Files you may change (nothing else)

- `assets/css/style.css` - ONLY inside section 28 (from the section-28 comment to the end of the file). Do not touch
  any rule before section 28.
- `scripts/lib/__tests__/test-ad-landing-pages.js` - add one new section; keep every existing assertion as it is.

## Do NOT change (hard rules)

- `assets/js/lp.js` (its behaviour is correct; the test must pass against it unchanged).
- Any template or partial (`templates/**`), not even whitespace: page text, prices, the shared header, footer,
  contact form, thank-you page. If an assertion fails because of template content, keep the test strict and report it.
- `scripts/build.js`, `package.json`, `.gitignore`, `netlify.toml`, any workflow file, `content/`, `blog/`,
  `assets/js/main.js`, `assets/js/tax-simulator*` (other test runs rewrite these by themselves - leave them as they
  are), `assets/images/`, any other test file.
- No new dependencies, no install, no network, no commit, no push. No analytics or Google tag code.
- Do not weaken, skip or delete any existing assertion (keep the section-8 word check too).

## A. CSS fixes (inside section 28 only)

1. Small text under the final contact block. Today `.lp-cta-after { font-size: .88rem; color: rgba(255,255,255,.8);
   margin: 14px 0 0; line-height: 1.7; }` loses to the older `.cta-section p` (specificity 0-1-1 beats 0-1-0), so the
   text renders at 1.1rem / line-height 2. Change ONLY the selector of that rule to `.lp-final .lp-cta-after`
   (0-2-0). Keep its declarations unchanged. There must be no rule left whose selector is the bare `.lp-cta-after`.
2. Anchor jump under the fixed header. The fixed header (`#header`, height `var(--header-height)` = 72px) covers the
   price heading after the in-page link `href="#lp-price"` jumps to `<section class="lp-section ..." id="lp-price">`.
   Add, outside any `@media`, right after the existing `.lp-section { padding: 48px 0; }` rule:
   `.lp-section, .lp-final { scroll-margin-top: var(--header-height); }`
   (`.lp-final` carries `id="lp-contact"`). Do not add `scroll-padding` to `html` or touch any shared rule.
3. Stacking order. In the mobile block (`@media (max-width: 767.98px)`), the `.lp-sticky-cta` rule has `z-index: 1000`,
   equal to `#header` (`z-index: 1000`, line ~217); the bar then paints over the open mobile menu. Change it to
   `z-index: 999;` and put a short Japanese comment on the line before it, e.g.
   `/* ヘッダー（1000）より下。開いたメニューを覆わない */`. Do not change `#header` or `.mobile-cta-bar`.

## B. New test section in `scripts/lib/__tests__/test-ad-landing-pages.js`

Add a new section just before the final `=== 結果 ===` block:
`console.log('=== 9. 固定バーの動き（偽の IntersectionObserver）と LP の CSS ===');`
Use `require('vm')` (Node built-in; no new dependency). Keep the existing `assert`, `read`, `PAGES`, `SLUGS`,
`sectionById`, `normaliseWs` helpers. Write the checks as pure functions that take SOURCE STRINGS
(`checkStickyBehaviour(scriptSource, html)` -> `{ ok, failures: [] }`, `checkStickyCss(cssText)` -> `{ ok, failures }`),
so the same functions can be run against mutated strings (item 4). Print failure reasons when an assertion fails
(e.g. `console.log('    ' + failures.join('; '))`), so a failure is easy to read.

### Helper 1: a fake DOM built from the generated page

`fakeLpDocument(html)` returns `{ document, el }`:

- One fake element object per thing below, each with a `name` and a `classList` that has `add`, `remove`,
  `contains` and `toggle(name, force)` (a `Set` inside; `toggle` with a boolean `force` adds when true and removes when
  false, and returns the new state). Also record every `classList` call in an array `calls` on the element, so the
  no-op cases can prove nothing touched the bar.
- `el.bar` exists only if the html contains `id="lp-sticky-cta"`; `el.firstView` only if it contains `id="lp-fv"`;
  `el.footer` only if it contains `<footer class="footer">`.
- `data-lp-cta` elements: find every occurrence of the attribute `data-lp-cta` in the html, in document order. Name the
  one that lies inside the `<section ... id="lp-price" ...>` ... `</section>` range `priceCta`, the one inside the
  opening tag of `<section ... id="lp-contact" ...>` `finalCta`, any other `other1`, `other2`, ... (there should be
  none today; the behaviour check fails if `priceCta` or `finalCta` is missing).
- `document.getElementById(id)`: `'lp-sticky-cta'` -> `el.bar || null`, `'lp-fv'` -> `el.firstView || null`, any
  other id -> `null`.
- `document.querySelectorAll(sel)`: `'[data-lp-cta]'` -> a plain array of the data-lp-cta fake elements in document
  order; any other selector -> `throw new Error('unexpected selector: ' + sel)`.
- `document.querySelector(sel)`: `'footer.footer'` -> `el.footer || null`; any other selector -> throw as above.
- Nothing else on `document` (no `addEventListener`), so a scroll listener would throw.

### Helper 2: a fake IntersectionObserver

`makeFakeIO()` returns `{ IntersectionObserver, instances }`. Each `new IntersectionObserver(callback, options)` is
pushed to `instances` as `{ callback, options, targets: [] }`-like state; `observe(target)` appends to `targets`;
`unobserve`/`disconnect` exist and do nothing. A driver function `fire(io, pairs)` takes `[[element, isIntersecting],
...]`, finds for each element the ONE instance that observes it (fail the check if none or more than one), requires
all pairs of one call to belong to the same instance, and calls `instance.callback(entries, observerObject)` with
`entries = pairs.map(([target, isIntersecting]) => ({ target, isIntersecting }))`.

### Running lp.js

`vm.runInNewContext(scriptSource, { document, IntersectionObserver }, { filename: 'lp.js' })`. The context has no
`window`, `setTimeout`, `setInterval`, `localStorage`, `sessionStorage`, `fetch`, `navigator` or `console`, so using
any of them throws (lp.js must not use them). Catch exceptions and turn them into a failure, never a crash.

### 1. Behaviour, one assert per page (`${slug}: 固定バーは最初の画面を過ぎてから出て、料金のボタン・最後の案内・フッターが見えている間は隠れる`)

`checkStickyBehaviour(read('assets/js/lp.js'), read(PAGES[slug].output))` must be ok. Inside it:

- `el.bar`, `el.firstView`, `el.priceCta`, `el.finalCta`, `el.footer` all exist; running the script throws nothing.
- Exactly 2 observer instances were created; `el.firstView` is observed by exactly one instance and `priceCta`,
  `finalCta`, `footer` are each observed by exactly one instance (the other one); the bar itself is not observed.
- Then drive this sequence and after EVERY step compare `el.bar.classList.contains('is-visible')` with the expected
  value (collect a failure like `step 3 (料金のボタンが見える): expected hidden, got shown`):

  | step | event (fire) | expected bar |
  |---|---|---|
  | 0 | none (just after the script ran) | hidden |
  | 1 | initial callbacks: `[[firstView, true]]`, then one batched call `[[priceCta, false], [finalCta, false], [footer, false]]` | hidden |
  | 2 | `[[firstView, false]]` (first view scrolled past) | shown |
  | 3 | `[[priceCta, true]]` | hidden |
  | 4 | `[[priceCta, false]]` | shown |
  | 5 | `[[finalCta, true]]` | hidden |
  | 6 | `[[footer, true]]` | hidden |
  | 7 | `[[finalCta, false]]` (footer still visible) | hidden |
  | 8 | batched `[[finalCta, true], [footer, false]]` | hidden |
  | 9 | `[[finalCta, false]]` | shown |
  | 10 | `[[firstView, true]]` (back to the top) | hidden |

- Also fail if any step makes the bar shown while `firstView` is intersecting.

### 2. No-op cases, one assert each

For each case run lp.js and require: no exception, `instances.length === 0`, and (when a bar exists) `el.bar.calls`
is empty and the bar has no `is-visible`.

- `固定バーが無いページでは何もしない`: the ebay output html with `id="lp-sticky-cta"` replaced by `id="x-sticky"`.
- `最初の画面が無いページでは何もしない`: the ebay output html with `id="lp-fv"` replaced by `id="x-fv"`.
- `IntersectionObserver が無いブラウザーでは何もしない`: the real ebay output, but the vm context has no
  `IntersectionObserver` at all (omit the key).

### 3. CSS hidden state, one assert (`固定バーは CSS で最初は隠れていて、is-visible のときだけ見える`)

Write a small parser `cssRules(cssText)` -> `[{ media, selector, body }]`: strip comments (`/\*[\s\S]*?\*/g`), scan
braces; for `@media ...` and `@supports ...` blocks record their inner rules with `media` = the prelude (whitespace
normalised, e.g. `@media (max-width: 767.98px)`); skip any other `@` block (`@keyframes` has nested braces) as a whole;
top-level rules get `media = ''`. Split selector lists on commas for matching. A declaration check is a regex on the body,
e.g. `/(^|;)\s*visibility\s*:\s*hidden\s*(;|$)/`.

`checkStickyCss(read('assets/css/style.css'))` must be ok:

- a top-level rule whose selector list contains exactly `.lp-sticky-cta` has `display: none`;
- inside `@media (max-width: 767.98px)`, a rule whose selector list contains exactly `.lp-sticky-cta` has
  `display: flex`, `position: fixed`, `visibility: hidden` and `transform: translateY(110%)`;
- inside the same media, a rule with selector exactly `.lp-sticky-cta.is-visible` has `visibility: visible` and
  `transform: translateY(0)`;
- in the whole stylesheet, no rule with a selector that contains the class `.lp-sticky-cta` (regex
  `/\.lp-sticky-cta(?![\w-])/`) but not `.is-visible` sets `visibility: visible`, and no top-level (media `''`) rule
  for `.lp-sticky-cta` sets a `display` other than `none`.

### 4. The checks really fail on broken input, two asserts

- `動きの確認は壊れた lp.js を見逃さない`: `checkStickyBehaviour` returns NOT ok for each of these in-memory variants of
  the real `lp.js` source (use `String.prototype.replace` and first assert the replacement actually changed the
  string; treat "replacement changed nothing" as a failure of this assert):
  (a) `!firstViewVisible &&` -> `firstViewVisible &&` (inverted first-view condition);
  (b) `if (footer) blockers.push(footer);` -> `` (footer not a blocker);
  (c) `visibleBlockers.size === 0` -> `true` (blockers ignored);
  (d) `var visibleBlockers = new Set();` -> `var visibleBlockers = new Set(); firstViewVisible = false; update();`
  (bar shown on load; `update` is a hoisted function declaration, so this runs without an exception).
- `CSS の確認は最初から見えるバーを見逃さない`: `checkStickyCss` returns NOT ok for the real CSS with the
  `visibility: hidden;` declaration inside the mobile `.lp-sticky-cta` rule removed, and NOT ok for the real CSS with
  `transform: translateY(110%);` removed (replace only inside section 28; assert the replacement changed the string).

### 5. The three CSS fixes, one assert each

- `最後の案内の下の小さい文は .lp-final .lp-cta-after で指定する`: a rule with selector exactly
  `.lp-final .lp-cta-after` has `font-size: .88rem` and `line-height: 1.7`; no rule anywhere has the bare selector
  `.lp-cta-after`; and in each page's output the `<p class="lp-cta-after">` is inside `sectionById(html, 'lp-contact')`
  and that section's opening tag has class `lp-final`.
- `ページ内の飛び先は固定ヘッダーの下に隠れない`: a top-level rule (media `''`) has `scroll-margin-top:
  var(--header-height)` and its selector list includes both `.lp-section` and `.lp-final`; and in each page's output,
  every `href="#lp-..."` link points to an id that exists on a `<section>` whose class list includes `lp-section` or
  `lp-final` (today only `#lp-price`), and there is at least one such link.
- `固定バーはヘッダーより下に重なる`: the integer `z-index` of the mobile `.lp-sticky-cta` rule is smaller than the
  `z-index` of the top-level `#header` rule (parse both; fail if either is missing or not an integer).

## Self-check (before you report)

- Run the test; all assertions must pass (expected: the 72 existing ones plus 11 new ones = 83; if your count differs,
  explain).
- Prove item 1 can fail beyond item 4: temporarily edit `assets/js/lp.js` on disk so that line 24 reads
  `bar.classList.toggle('is-visible', firstViewVisible && visibleBlockers.size === 0);`, run the test, confirm the two
  behaviour asserts fail, then restore `lp.js` EXACTLY (check with `git diff -- assets/js/lp.js` that it shows nothing).

## How to run (inside the sandbox)

Run commands only through `sbx`:

- `node scripts/build.js`
- `node scripts/lib/__tests__/test-ad-landing-pages.js`
- `node scripts/lib/__tests__/test-performance-basics.js`
- `node scripts/lib/__tests__/test-service-pages-content.js`
- `node scripts/validate.js`

Do not run the full `npm run masters:test` (over 10 minutes; rewrites tracked simulator files); the field manager runs it.

## Final report (plain text, English is fine)

- `git diff --stat` and the full diff of the two files you changed.
- PASS/FAIL counts of `test-ad-landing-pages.js`, `test-performance-basics.js`, `test-service-pages-content.js`, and
  the error/warning counts of `validate.js`.
- How you proved the new checks fail (item 4 results and the on-disk lp.js mutation, restored).
- Anything that fails because of template content (with the template line), and anything you could not do.
