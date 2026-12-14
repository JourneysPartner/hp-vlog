# 03 Rebuild of the two ad landing pages: styles, sticky-bar script, tests (PR #839)

You are working in the hp-vlog repository (static site generator, Node.js, no network).
The field manager has rewritten the two landing-page templates. They are FINAL copy and markup:

- `templates/pages/lp/ebay-export-refund.html`      -> `lp/ebay-export-refund/index.html`
- `templates/pages/lp/online-seller-tax-return.html` -> `lp/online-seller-tax-return/index.html`

Read both templates first. They use new class names (all start with `lp-`), the ids `lp-fv` (first view section),
`lp-price` (price section), `lp-contact` (final contact section), `lp-sticky-cta` (mobile sticky bar, placed after
`{{FOOTER}}`), the attribute `data-lp-cta` (in-page contact blocks), `data-price-row="<row name>"` (first-view price
line), and a new script `<script src="/assets/js/lp.js" defer></script>`.

Your job: (A) add the styles, (B) write `assets/js/lp.js`, (C) extend the existing test. Nothing else.

## Files you may change (nothing else)

- `assets/css/style.css` - APPEND one new section at the very end of the file. Do not edit, move or delete any existing rule.
- `assets/js/lp.js` - new file.
- `scripts/lib/__tests__/test-ad-landing-pages.js` - add a new section; keep every existing assertion as it is.

## Do NOT change (hard rules)

- Any template or partial (`templates/**`): not even whitespace. In particular the shared header
  (`templates/partials/header.html`), footer (`templates/partials/footer.html`, which holds the site-wide
  `.mobile-cta-bar`), and `templates/pages/services/_shared/flow.html`. If an assertion fails because of template
  content, do NOT edit the template: keep the test strict and report the assertion and the template line.
- `scripts/build.js`, `package.json` (the test file is already in `masters:test`), `.gitignore`, `netlify.toml`,
  any workflow file, `content/`, `blog/`, `assets/js/main.js`, `assets/js/tax-simulator*` (other test runs rewrite
  these by themselves - leave them as they are), `assets/images/` (no new images), any other test.
- No new dependencies, no install, no network, no commit, no push. No analytics or Google tag code.
- Do not weaken, skip or delete any existing assertion or test.

## A. Styles - append to `assets/css/style.css`

Start with the comment `/* ── 28. 広告用ランディングページ（/lp/ の 2 枚だけ）── */`. Every selector must start with
`.lp-` or with `body:has(#lp-sticky-cta)`, so no other page changes. Use the existing variables
(`--color-primary`, `--color-secondary`, `--color-text-muted`, `--color-border`, `--color-bg-gray`, `--font-display`,
`--header-height`, `--radius`, `--shadow-sm`). Mobile breakpoint: `max-width: 767.98px` (same as the site's
`.mobile-cta-bar`); small phones: `max-width: 575.98px`.

1. First view (`.lp-hero` is also `.page-hero`; your rules come later in the file, so equal specificity wins):
   - `.lp-hero`: `padding: calc(var(--header-height) + 56px) 0 56px;` and on mobile `calc(var(--header-height) + 28px) 0 36px`.
   - `.lp-hero h1`: `font-size: clamp(1.5rem, 3.6vw, 2.4rem); line-height: 1.45;`
   - `.lp-phrase { display: inline-block; }` (lines break only between phrases, so no single character falls to a new line).
   - `.lp-hero-chip`: inline-block pill, `border: 1px solid rgba(255,255,255,.45)`, radius 999px, padding `2px 12px`,
     font-size `.8rem`, colour `rgba(255,255,255,.85)`, `margin: 0 0 12px`, `position: relative`.
   - `.lp-intake-notice`: a coloured band: `display: block; max-width: 640px; margin: 12px auto; padding: 8px 14px;`
     background `#FFE8A3`, colour `#3D2E00`, `font-weight: 700`, `border-radius: 8px`, `font-size: .95rem`,
     `line-height: 1.6`, `position: relative`.
   - `.lp-hero-points`: `list-style: none; padding: 0; margin: 16px auto 0; max-width: 640px; text-align: left;`
     colour `rgba(255,255,255,.92)`, font-size `.95rem`, `position: relative`. Each `li`: `display: flex; gap: 8px;
     align-items: baseline; margin: 6px 0; line-height: 1.6;`. Icon `i` colour `#FFB088`, `flex: 0 0 auto`.
   - `.lp-fv-price strong { color: #fff; }` and `.lp-fv-price a`: colour `#FFD3B8`, underline, font-size `.85rem`, `white-space: nowrap`.
   - `.lp-hero-accountant`: `margin: 14px 0 0; position: relative;` colour `rgba(255,255,255,.85)`, font-size `.9rem`, `font-weight: 700`.
2. Button pairs (`.lp-cta-pair`, used in the first view, after the price table and in the final block):
   - `display: flex; flex-direction: column; gap: 12px; max-width: 420px; margin: 20px auto 0; position: relative;`
     From `min-width: 576px`: `flex-direction: row; justify-content: center; max-width: none;`.
   - `.lp-btn`: `min-height: 52px; justify-content: center; width: 100%;` and from 576px `width: auto; min-width: 240px;`.
   - `.lp-btn-line`: a filled LINE button with the same shape as `.btn-primary-custom`: `display: inline-flex;
     align-items: center; justify-content: center; gap: 10px; background: #06C755; color: #fff; font-weight: 700;
     border-radius: 50px; padding: 16px 32px; font-size: 1.02rem; text-decoration: none;`. Hover/focus: background
     `#05B04B`, colour stays `#fff`. `:focus-visible` outline `3px solid var(--color-secondary)`, offset 3px.
3. Sections:
   - `.lp-section { padding: 48px 0; }` and from 768px `padding: 72px 0;`.
   - `.lp-heading`: `font-family: var(--font-display); font-weight: 700; color: var(--color-secondary);
     font-size: clamp(1.3rem, 2.6vw, 1.6rem); line-height: 1.45; margin: 0 0 16px;`
   - `.lp-subheading`: `font-size: 1.05rem; font-weight: 700; color: var(--color-secondary); margin: 22px 0 6px;`
   - `.lp-text`: colour muted, `line-height: 1.85; margin: 12px 0 0;`
   - `.lp-price-note`: colour muted, `line-height: 1.85; margin: 0 0 14px;`
   - `.lp-price-terms { margin-top: 14px; }`, `.lp-price-more { margin: 12px 0 0; font-size: .92rem; }`
   - `.lp-section .lp-cta-pair { margin-top: 24px; }`
4. `.lp-work-list` (what the office does): `list-style: none; padding: 0; margin: 0;`. `li`: `display: flex; gap: 14px;
   align-items: flex-start; padding: 16px 0; border-top: 1px solid var(--color-border);` and no border on the first
   `li`. `.lp-work-icon`: `font-size: 1.5rem; color: var(--color-primary); flex: 0 0 auto; margin-top: 2px;`.
   `li h3`: `font-size: 1.02rem; color: var(--color-secondary); margin: 0 0 4px; font-weight: 700;`.
   `li p`: `margin: 0; color: var(--color-text-muted); line-height: 1.8; font-size: .95rem;`.
5. Tables as cards on small phones (`max-width: 575.98px`), for `.lp-stack-table` only:
   - the table, `tbody`, `tr`, `th`, `td`: `display: block; width: 100%;`; `thead`: `display: none;`.
   - table itself: no border, no shadow, transparent background, `border-radius: 0; overflow: visible`.
   - `tr`: `border: 1px solid var(--color-border); border-radius: var(--radius); margin: 0 0 12px; background: #fff; overflow: hidden;`
   - `th[scope="row"]`: `background: var(--color-bg-gray); padding: 10px 14px; white-space: normal; border-bottom: 1px solid var(--color-border);`
   - `td`: `padding: 8px 14px; border: 0;` (override `.about-table` and Bootstrap `.table` cell borders/box-shadow; check
     the result in the built page at 390px wide).
   - labels with generated content (`td::before { display: block; font-size: .75rem; font-weight: 700; color: var(--color-text-muted); margin-bottom: 2px; }`):
     `.lp-stack-price td:nth-of-type(1)::before { content: "目安"; }`, `.lp-stack-price td:nth-of-type(2)::before { content: "こんな場合"; }`,
     `.lp-stack-included td:nth-of-type(1)::before { content: "含まれるもの"; }`, `.lp-stack-included td:nth-of-type(2)::before { content: "別途になることが多いもの"; }`.
   The goal: on a 390px screen no table needs horizontal scrolling.
6. Accountant profile: `.lp-profile { display: flex; gap: 18px; align-items: flex-start; }`;
   `.lp-profile-photo`: `width: 88px; height: 88px; border-radius: 50%; object-fit: cover; flex: 0 0 auto; border: 3px solid #fff; box-shadow: var(--shadow-sm);`;
   `.lp-profile-name`: `font-weight: 700; color: var(--color-secondary); font-size: 1.1rem; margin: 0;`;
   `.lp-profile-title`: `color: var(--color-primary); font-size: .88rem; font-weight: 700; margin: 2px 0 8px;`;
   `.lp-profile-text`: `color: var(--color-text-muted); line-height: 1.85; margin: 0; font-size: .95rem;`.
   On `max-width: 575.98px` the photo is `72px` square.
7. Final block `.lp-final` (also `.cta-section`): `padding: 64px 0;` (mobile `48px 0`). `.lp-final p { margin-bottom: 0; }`
   (the shared `.cta-section p` has 36px), `.lp-final .lp-cta-pair { margin: 20px auto 0; }`,
   `.lp-cta-after { font-size: .88rem; color: rgba(255,255,255,.8); margin: 14px 0 0; line-height: 1.7; }`.
8. Cross-link strip `.lp-crosslink`: `background: var(--color-bg-gray); padding: 18px 0;` and its `p`:
   `margin: 0; font-size: .88rem; color: var(--color-text-muted); text-align: center;`.
9. Mobile sticky bar `#lp-sticky-cta` / `.lp-sticky-cta`:
   - Default (all widths): `display: none`.
   - Inside `@media (max-width: 767.98px)`:
     - `body:has(#lp-sticky-cta) .mobile-cta-bar { display: none !important; }` (hides the site-wide bar on these two pages only)
     - `body:has(#lp-sticky-cta) { padding-bottom: 0; }` (the site-wide rule adds 74px for its own bar)
     - `.lp-sticky-cta`: `display: flex; position: fixed; left: 0; right: 0; bottom: 0; z-index: 1000; gap: 10px;
       padding: 10px 14px calc(10px + env(safe-area-inset-bottom)); background: rgba(255,255,255,.97);
       border-top: 1px solid var(--color-border); box-shadow: 0 -4px 20px rgba(11,32,69,.12);
       transform: translateY(110%); visibility: hidden; transition: transform .25s ease, visibility 0s linear .25s;`
     - `.lp-sticky-cta.is-visible`: `transform: translateY(0); visibility: visible; transition: transform .25s ease, visibility 0s;`
     - `.lp-sticky-main`: `flex: 1; display: flex; align-items: center; justify-content: center; gap: 6px; min-height: 48px;
       background: linear-gradient(135deg, var(--color-primary), #F06A32); color: #fff; border-radius: 50px;
       font-weight: 700; font-size: .98rem; text-decoration: none;`
     - `.lp-sticky-line`: `flex: 0 0 auto; display: flex; align-items: center; justify-content: center; gap: 6px;
       min-height: 48px; padding: 0 20px; background: #06C755; color: #fff; border-radius: 50px; font-weight: 700;
       font-size: .95rem; text-decoration: none;`
   - `@media (prefers-reduced-motion: reduce) { .lp-sticky-cta, .lp-sticky-cta.is-visible { transition: none; } }`

## B. Script - new file `assets/js/lp.js`

Plain browser JavaScript (no modules, no dependencies, no network calls, no storage, no tracking), wrapped in an IIFE
with `'use strict'`, with a short Japanese header comment. Behaviour:

- Get `#lp-sticky-cta` (the bar) and `#lp-fv` (the first view). If either is missing or `IntersectionObserver` is not
  available, do nothing (the bar then stays hidden; the in-page buttons still work).
- Blockers: every element with `[data-lp-cta]` plus `footer.footer`.
- Keep two pieces of state: whether the first view intersects the viewport (start as `true`), and the set of blockers
  that currently intersect the viewport (use one `IntersectionObserver` for the first view and one for the blockers,
  default options - any pixel visible counts).
- After every observer callback: add the class `is-visible` to the bar only when the first view does NOT intersect and
  no blocker intersects; otherwise remove it. Use `classList.toggle(name, bool)`.
- Nothing else (no scroll listeners, no timers, no inline styles).

This makes the bar appear only after the first view has been scrolled past, and hide whenever the price-section
buttons, the final contact block or the footer are on screen, so it never covers them.

## C. Tests - extend `scripts/lib/__tests__/test-ad-landing-pages.js`

Keep sections 0-7 exactly as they are (including the price-match tests in section 6). Add a new section before
`=== 結果 ===`: `console.log('=== 8. 広告用ページの作り（最初の画面・固定バー・ボタン） ===');` with these assertions
(one `assert` per bullet per page where it says "each page"). Extract elements with regular expressions in the same
style as the existing helpers; normalise whitespace with the existing `normaliseWs`; strip tags with
`.replace(/<[^>]+>/g, '')`. Add small helpers as needed (e.g. `sectionById(html, id)` returning the inner HTML of
`<section ... id="ID" ...>...</section>` - the first view contains no nested `<section>`).

Use the generated output (`PAGES[slug].output`) unless the bullet says template.

1. Sticky bar, each page: exactly one element with `id="lp-sticky-cta"`; take `<div ... id="lp-sticky-cta" ...>` up to
   the next `</div>` (the bar has no nested `div`). Inside it: exactly two `<a>` tags and no other `href=`, no `<form`,
   no `<div`; one `<a>` has `href="/contact.html"` and its text is exactly `無料相談を申し込む`; the other has
   `href="https://lin.ee/u1IDDuS"` (use `LINE_URL`), `data-track="line"`, and its text is exactly `LINE`.
   Label e.g. `${slug}: 固定バーのリンクは問い合わせページと LINE の2つだけ（文言「無料相談を申し込む」「LINE」）`.
2. Sticky bar position, each page: the bar starts after `<footer class="footer">` and is not inside the `lp-fv` section.
3. Shared bar hidden only here: `assets/css/style.css` has a rule matching
   `/body:has\(#lp-sticky-cta\)\s+\.mobile-cta-bar\s*\{[^}]*display:\s*none/`, AND
   `templates/partials/footer.html` still contains `class="mobile-cta-bar"` and `href="/services.html" class="mobile-cta-sub"`
   (the site-wide bar is unchanged for other pages). One assertion.
4. Script, each page: the output has exactly one `<script src="/assets/js/lp.js" defer></script>`, and
   `assets/js/lp.js` exists and contains `lp-sticky-cta`, `lp-fv` and `IntersectionObserver` (the file check can be one
   assertion outside the loop).
5. First view, each page: exactly one `<section` with `id="lp-fv"`, and it is the first `<section` in the output.
   Inside it: `ACCOUNTANT` appears once, at least one `<a ... href="/contact.html">` and at least one `<a ... href="${LINE_URL}" ...>`.
6. Intake text inside the first view: for `online-seller-tax-return`, the `lp-fv` section contains `INTAKE` exactly once and
   contains the element with class `lp-intake-notice`; and the whole output contains `INTAKE` exactly once (so it is only
   in the first view). For `ebay-export-refund`, the `lp-fv` section contains neither `INTAKE` nor `2/10`.
7. First-view price line equals the pricing page, each page:
   - Expected row names: `ebay-export-refund` -> `['eBay輸出の消費税還付']`; `online-seller-tax-return` -> `['確定申告（個人・単発）', '記帳代行のみ']`.
   - Collect every `<span data-price-row="X">...</span>` inside the `lp-fv` section; the list of X equals the expected list (same order).
   - For each X: in `templates/pages/pricing.html`'s `pricing-table` tbody (use the existing `pricingRows` /
     `rowHeader` / `tbodyRows` helpers) there is exactly one row whose header is X; the text of the `<strong>` in the span
     equals the text of the `<strong>` in that pricing row (whitespace-normalised); and X is also a row header of the
     LP template's own `pricing-table`.
   - Every amount token in the first-view text (tags stripped, whitespace-normalised), i.e. every match of
     `/\d[\d,]*\s*(?:円|%)/g`, appears in the joined text (tags stripped, whitespace-normalised) of the referenced pricing rows.
   - The first-view section contains no `<details`.
   Label e.g. `${slug}: 最初の画面の料金の目安が pricing.html の同じ行と同じ金額`.
8. Button wording, each page, on the TEMPLATE: every `<a ...href="/contact.html"...>...</a>` has the text (tags
   stripped, whitespace-normalised) exactly `無料相談を申し込む`; there are at least 4 of them (first view, after the
   price table, final block, sticky bar); and the template does not contain `予約`.
9. LINE buttons, each page, on the TEMPLATE: at least 4 `<a>` with `href="${LINE_URL}"`, all with `data-track="line"`.
10. Price section not folded, each page, on the TEMPLATE: there is exactly one `<section` with `id="lp-price"`; it
    contains no `<details`; it contains a `[data-lp-cta]` element that comes after the closing `</table>` of its
    `pricing-table`. Also: every `<details` in the template has class `faq-item`, and no `<details` occurs before the
    text `よくある質問`.
11. Cross-link, each page: exactly one `<a>` whose `href` is the OTHER page's URL (`/lp/online-seller-tax-return/` on
    the ebay page, `/lp/ebay-export-refund/` on the online-seller page); it comes after the start of the section with
    `id="lp-contact"` and before `<footer class="footer">`; and the page has no other `href="/lp/` link.
12. Photo, each page: exactly one `<img` with `src="/assets/images/author-mori.png"`, carrying `width="96"`,
    `height="96"` and `loading="lazy"`, not inside the `lp-fv` section; and every `<img src="...">` in the output whose
    `src` starts with `/` points to a file that exists on disk (`fs.existsSync(path.join(ROOT, src))`).

## Self-check (do this before you report)

Prove that the new assertions can fail, WITHOUT editing any template on disk: run the extraction/compare logic against
in-memory strings (for example a copy of the built HTML with `5%` changed to `4%` in the first view, a sticky bar with an
extra `<a href="/services.html">`, the intake line moved out of the first view, a contact button reading
`無料相談を予約する`, a `<details>` inside the price section). Then undo every temporary change. Describe in the report
what you mutated and that the check turned false.

## How to run (inside the sandbox)

Run commands only through `sbx`. Useful commands:

- `node scripts/build.js`
- `node scripts/lib/__tests__/test-ad-landing-pages.js`
- `node scripts/lib/__tests__/test-performance-basics.js`
- `node scripts/lib/__tests__/test-service-pages-content.js`
- `node scripts/validate.js`

Do not run the full `npm run masters:test` (it takes over 10 minutes and rewrites tracked simulator files); the field
manager runs it at acceptance.

## Final report (plain text, English is fine)

- `git diff --stat` and the full diff of the three files.
- Output counts of `test-ad-landing-pages.js` (expected: 48 existing assertions pass, plus your new ones), and the
  counts of `test-performance-basics.js`, `test-service-pages-content.js`, and the error/warning counts of `validate.js`.
- How you proved the new assertions can fail.
- Any assertion that fails because of template content, with the template line (do not edit templates).
- Anything you could not do.
