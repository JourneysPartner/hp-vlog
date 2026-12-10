# Task: NTA QA catalog — keep index rows when a mokuji page is empty or shrinks sharply (E1)

Repository root = cwd. Risk: High (protects the catalog used to fact-check tax articles; fail closed).
Do not commit, push, install or download anything. No network.

## Files you may change (only these)
- `scripts/crawl-nta-qa.js`
- `scripts/lib/__tests__/test-nta-qa-split.js` (add a new section; do not change existing assertions)

Do not touch anything else (no `data/`, no workflows, no package files, no other tests).
Never write key-shaped strings (tokens, secrets) anywhere, not even fake ones.

## Background
`crawlSource(sourceKey, source, options)` in `scripts/crawl-nta-qa.js` (around line 1559) collects
Q&A links from the mokuji page `source.indexUrl` into `targets`, then appends the fixed `source.docs`.
When the mokuji page answers HTTP 200 but has 0 matching links (or far fewer than before), the linked
documents are not fetched and `mergeIndexEntries` drops all their previous index rows.
The existing F2 path (catch block around line 1712) already keeps rows and files for a document whose
fetch failed: it pushes to `failedDocs`, `preservedFilePaths` and `protectedFileNames`.
Make an empty / sharply shrunk mokuji go through the same F2 outputs.

## A. New module-level helpers (put them just above `crawlSource`, after `writeIndex`)

```js
// E1: 目次のリンクが前の索引の 1 割を超えて減ったら、目次を信じない。
const MOKUJI_MAX_LOSS_DIVISOR = 10;

/**
 * E1: 目次のリンクの数を前の索引の資料の数と比べる。
 * 0 件は empty-mokuji（前の行が無くても）。前の数 P から N に減った数が P の 1 割を超えたら
 * sharp-drop（整数で (P - N) * 10 > P。P が 9 以下なら 1 件減っても sharp-drop）。
 * 問題なければ null。数でない・負の数は 0 とみなす（安全側）。
 */
function checkMokujiLinkCount(previousCount, newCount) {
  const before = Number.isInteger(previousCount) && previousCount > 0 ? previousCount : 0;
  const after = Number.isInteger(newCount) && newCount > 0 ? newCount : 0;
  if (after === 0) return 'empty-mokuji';
  if (before > 0 && (before - after) * MOKUJI_MAX_LOSS_DIVISOR > before) return 'sharp-drop';
  return null;
}

/**
 * E1: 前の索引のうち、その資料（sourceKey）の目次から来た行。
 * 決まった docs の行（url が docs の url と同じ、またはファイル名が docs の id のもの）は除く。
 */
function previousMokujiEntries(previousEntries, sourceKey, source = {}) {
  const fixedDocs = Array.isArray(source.docs) ? source.docs : [];
  const isSplit = !!(source.split || source.splitBy);
  const fixedUrls = new Set(fixedDocs.map(doc => doc && doc.url).filter(Boolean));
  const isFixedFile = (filePath) => {
    const name = String(filePath || '').split('/').pop();
    return fixedDocs.some(doc => doc && (name === `${doc.id}.json`
      || (isSplit && name.startsWith(`${doc.id}-`))));
  };
  return (Array.isArray(previousEntries) ? previousEntries : []).filter(entry => entry
    && entry.source_key === sourceKey
    && !fixedUrls.has(entry.url)
    && !isFixedFile(entry.file_path));
}

/** E1: 目次から来た資料の数（行の url の種類。url が無い行は file_path で数える）。 */
function countMokujiDocs(entries) {
  return new Set((entries || []).map(entry => (typeof entry.url === 'string' && entry.url
    ? entry.url
    : String(entry.file_path || '')))).size;
}
```

Export all four names (`MOKUJI_MAX_LOSS_DIVISOR`, `checkMokujiLinkCount`, `previousMokujiEntries`,
`countMokujiDocs`) in `module.exports`.

## B. Changes inside `crawlSource`

1. Read the previous index rows from a new option (near the other option reads at the top):
   `const previousEntries = Array.isArray(options.previousEntries) ? options.previousEntries : [];`
2. In the `if (source.indexUrl) { ... }` block, collect the links into a local `mokujiTargets` array
   instead of `targets` (same loop, same `seen` set, same regex, same `linkPattern` filter, same log line
   `目次から ${mokujiTargets.length} 件`). Then:
   ```js
   const previousRows = previousMokujiEntries(previousEntries, sourceKey, source);
   const previousCount = countMokujiDocs(previousRows);
   const newCount = mokujiTargets.length;
   const kind = checkMokujiLinkCount(previousCount, newCount);
   if (kind) {
     mokujiFailure = {
       sourceKey, docId: 'mokuji', kind, previousCount, newCount,
       reason: `${kind}: 目次のリンク ${newCount} 件、前回の索引 ${previousCount} 件`,
       filePaths: [...new Set(previousRows.map(entry => entry.file_path).filter(p => typeof p === 'string' && p))],
     };
   } else {
     targets.push(...mokujiTargets);
   }
   ```
   Declare `let mokujiFailure = null;` before the block. When the mokuji fails, no mokuji link is
   fetched at all (not even the links that were found). The fixed `source.docs` are still appended
   and processed normally (the existing `for (const doc of (source.docs || []))` line stays after the block).
   The mokuji fetch itself (`await fetchBufferFn(source.indexUrl)`) stays outside any try/catch: a fetch
   error must still propagate (existing R5 / N5 test).
3. After the result arrays are declared (`failedDocs`, `protectedFileNames`, `preservedFilePaths`,
   `failed`), and before the per-document loop, record the failure exactly like F2:
   ```js
   if (mokujiFailure) {
     failed++;
     for (const filePath of mokujiFailure.filePaths) {
       protectedFileNames.add(filePath.split('/').pop());
       if (!preservedFilePaths.includes(filePath)) preservedFilePaths.push(filePath);
     }
     const { sourceKey: key, docId, kind, previousCount, newCount, reason } = mokujiFailure;
     failedDocs.push({ sourceKey: key, docId, kind, previousCount, newCount, reason });
     warn(`[nta-qa] 取得できなかったため ${sourceKey}/mokuji は更新していません（${reason}）`);
   }
   ```
   (The `failedDocs` entry must not contain `filePaths`.)
4. Stale-file deletion: when `mokujiFailure` is set, delete no file of this source in this run:
   `const staleFileNames = mokujiFailure ? [] : getStaleSplitFileNames(...same arguments as now...);`
5. Nothing else in `crawlSource` changes. The `--limit` slicing (`list = limit ? targets.slice(0, limit) : targets`)
   stays after the check, so the check always uses the full link count.

## C. `main()`
Pass the previous index rows: `crawlSource(key, source, { limit, knownDrift: knownDrift.entries, previousEntries })`
(`previousEntries` already exists in `main`). Do not change exit codes, `buildReport`, `mergeIndexEntries` logic
or the workflow. Optionally update the comment in `mergeIndexEntries` to `R3・F2・E1`.

## D. Tests — add a new section to `scripts/lib/__tests__/test-nta-qa-split.js`
Place it inside the async IIFE, after the N5 section and before the final `結果:` line. Use the file's
`assert`, `silentWarnings`, `fs`, `os`, `path`, temp dirs from `fs.mkdtempSync(path.join(os.tmpdir(), 'nta-qa-e1-'))`
removed in `finally`. Import the new helpers in the `require` at the top. Use a logger that swallows output
(`logger: { log() {}, warn() {} }`) and `delayMs: 0`. Record every URL passed to the fake `fetchBuffer`.

Common fixture (adapt per test): `sourceKey = 'invoice'`,
`indexUrl = 'https://example.test/qa/mokuji.htm'`, `linkPattern: /pdf\/qa\/[\w-]+\.pdf$/`,
link URL for id `NN` = `https://example.test/qa/pdf/qa/NN.pdf` (the mokuji HTML uses `href="pdf/qa/NN.pdf"`),
fixed doc `{ id: 'faq', title: '確認用FAQ', url: 'https://example.test/qa/faq.pdf' }` where stated.
Mokuji HTML: `<html><head><meta charset="utf-8"></head><body>` + links + `<a href="other/x.pdf">x</a></body></html>`
(the `other/x.pdf` link must never match). `extractText` returns
`'問1 確認用の問です。 【答】 ' + '確認用の回答です。'.repeat(10)`. Existing files: write
`{ id, body: '既存の本文' + id }` JSON into `<temp>/invoice/<id>.json`. Previous index rows:
`{ source_key: 'invoice', id, file_path: 'invoice/<id>.json', url: <link URL or faq URL>, title: '前の題名' + id }`
plus one other-source row `{ source_key: 'keigen', id: 'jirei-1', file_path: 'keigen/jirei-1.json', url: 'https://example.test/jirei.pdf' }`.

- **E1 (unit, boundaries of `checkMokujiLinkCount`)** — assert each:
  (0,0)→'empty-mokuji'; (1,0)→'empty-mokuji'; (171,0)→'empty-mokuji'; (0,1)→null; (0,5)→null;
  (2,1)→'sharp-drop'; (2,2)→null; (2,3)→null; (4,3)→'sharp-drop'; (9,8)→'sharp-drop'; (10,9)→null;
  (10,8)→'sharp-drop'; (20,18)→null; (20,17)→'sharp-drop'; (171,154)→null; (171,153)→'sharp-drop';
  (171,171)→null; (171,200)→null; (10,undefined)→'empty-mokuji'; (10,NaN)→'empty-mokuji';
  (10,-1)→'empty-mokuji'; (undefined,3)→null. Also `MOKUJI_MAX_LOSS_DIVISOR === 10`.
  `previousMokujiEntries` / `countMokujiDocs`: with rows for invoice 01, 02, faq (fixed), a second row
  with the same url as 01 but file_path `invoice/01-dup.json`, and a keigen row → returns the 3 invoice
  non-faq rows and counts 2.
- **E2 (200 + 0 links, previous rows exist)**: previous rows 01, 02, faq + keigen row; files 01, 02, faq;
  mokuji has no matching link; source has the fixed faq doc. Assert:
  `result.failedDocs` deep-equals `[{ sourceKey: 'invoice', docId: 'mokuji', kind: 'empty-mokuji',
  previousCount: 2, newCount: 0, reason: 'empty-mokuji: 目次のリンク 0 件、前回の索引 2 件' }]`
  (compare with `JSON.stringify`); `result.failed === 1`; fetched URLs are exactly `[indexUrl, faqUrl]`;
  files `invoice/01.json` and `invoice/02.json` are byte-identical to before (`Buffer.equals`);
  `result.preservedFilePaths` contains `invoice/01.json` and `invoice/02.json` and not `invoice/faq.json`;
  `result.saved` has exactly one item with `relative === 'invoice/faq.json'`.
  Then `mergeIndexEntries(previous, [{ sourceKey: 'invoice', installed: result.saved,
  preservedFilePaths: result.preservedFilePaths }], silentWarnings)`: length 4; rows for 01 and 02 are the
  same objects (`===`) as in `previous`; the faq row has title `確認用FAQ`; the keigen row is kept.
  `buildReport({ failedDocs: result.failedDocs })` includes
  `- 取得できなかったため invoice/mokuji は更新していません（empty-mokuji: 目次のリンク 0 件、前回の索引 2 件）`.
- **E3 (sharp drop)**: no fixed docs (`docs` absent). Previous rows and files 01..10; mokuji links 01..08.
  Assert `failedDocs` deep-equals `[{ ..., kind: 'sharp-drop', previousCount: 10, newCount: 8,
  reason: 'sharp-drop: 目次のリンク 8 件、前回の索引 10 件' }]`; fetched URLs are exactly `[indexUrl]`
  (none of the 8 found links is fetched); all 10 files byte-identical; `preservedFilePaths` contains all
  10 paths, each once; `result.saved.length === 0`; merge keeps all 10 previous row objects (`===`) and the keigen row.
- **E4 (boundary: a normal small change is accepted)**: fixed faq doc; previous rows 01..10 + faq;
  mokuji links 01..09. Assert `failedDocs.length === 0`; fetched URLs are indexUrl, the 9 link URLs and
  the faq URL; `result.saved.length === 10`; `preservedFilePaths.length === 0`; merge result has no
  `invoice/10.json` row (normal removal), has 01..09 and faq. (This also proves the faq row is not counted:
  P = 11 would make 11 → 9 a sharp drop.)
  Second run, same setup, mokuji links 01..10 and `limit: 2`: `failedDocs.length === 0` and the only link
  URLs fetched are 01 and 02 (the check uses the count before `--limit`).
- **E5 (no previous rows + 0 links; first run)**: fixed faq doc; `previousEntries: []`; no invoice files.
  Mokuji has no matching link → `failedDocs` deep-equals `[{ sourceKey: 'invoice', docId: 'mokuji',
  kind: 'empty-mokuji', previousCount: 0, newCount: 0, reason: 'empty-mokuji: 目次のリンク 0 件、前回の索引 0 件' }]`;
  `preservedFilePaths.length === 0`; faq is still saved. Same with the `previousEntries` option omitted.
  Then `previousEntries: []` with mokuji links 01..03 → accepted: `failedDocs.length === 0`, 3 link URLs fetched,
  `saved.length === 4`.
- **E6 (split source: no file is deleted when the mokuji fails)**: `sourceKey = 'keigen'`,
  `source = { ..., split: true, indexUrl, linkPattern }` (no docs); files `keigen/aa-1.json`,
  `keigen/aa-2.json`, `keigen/orphan-1.json`; previous rows for aa-1 and aa-2 with url
  `https://example.test/qa/pdf/qa/aa.pdf`; mokuji with no matching link → `failedDocs[0].kind === 'empty-mokuji'`,
  `previousCount === 1`; all three files still exist and are byte-identical; `preservedFilePaths` contains
  `keigen/aa-1.json` and `keigen/aa-2.json`.
- **E7 (no double listing with F2)**: like E2, but `fetchBuffer` throws `new Error('HTTP 503: 確認用')` for the
  faq URL. Assert `failedDocs.map(d => d.docId)` is `['mokuji', 'faq']`, `result.failed === 2`,
  `preservedFilePaths` contains `invoice/01.json`, `invoice/02.json`, `invoice/faq.json`, and has no duplicates.

All existing sections (F2, R3, N1–N5, M1, M3, …) must pass unchanged.

## Checks to run (through sbx)
- `sbx node scripts/lib/__tests__/test-nta-qa-split.js`
- `sbx node scripts/lib/__tests__/test-nta-qa.js`
- `sbx node -e "require('./scripts/crawl-nta-qa.js')"` (loads without running main)

## Final report
List changed files, the pass/fail counts of each command above, and any deviation from this spec with the reason.
