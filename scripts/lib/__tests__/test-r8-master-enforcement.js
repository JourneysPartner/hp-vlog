'use strict';

/**
 * 段6: 令和8年分の所得税の記録を施行済みにしたことの不変条件テスト。
 *   node scripts/lib/__tests__/test-r8-master-enforcement.js
 */

const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const DATA_DIR = path.join(REPO_ROOT, 'data', 'tax-simulator', 'masters', 'data');
const CONFIRMATION_DATE = '2026-12-04';

let passed = 0;
let failed = 0;

function assert(condition, label) {
  if (condition) {
    console.log(`  ✓ ${label}`);
    passed++;
  } else {
    console.error(`  ✗ ${label}`);
    failed++;
  }
}

function listJsonFiles(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const filePath = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listJsonFiles(filePath));
    else if (entry.name.endsWith('.json')) files.push(filePath);
  }
  return files;
}

function collectRecords(node, acc, sourceFile) {
  if (Array.isArray(node)) {
    for (const item of node) collectRecords(item, acc, sourceFile);
    return acc;
  }
  if (!node || typeof node !== 'object') return acc;
  if (typeof node.record_id === 'string') {
    acc.push({ ...node, sourceFile });
    return acc;
  }
  for (const value of Object.values(node)) collectRecords(value, acc, sourceFile);
  return acc;
}

const records = [];
for (const filePath of listJsonFiles(DATA_DIR)) {
  const sourceFile = path.relative(DATA_DIR, filePath).split(path.sep).join('/');
  collectRecords(JSON.parse(fs.readFileSync(filePath, 'utf8')), records, sourceFile);
}
const byId = new Map(records.map(record => [record.record_id, record]));
const find = id => byId.get(id);

const switchedIds = [
  ...Array.from({ length: 7 }, (_, index) => `BD-R8-TIER-0${index + 1}`),
  ...Array.from({ length: 5 }, (_, index) => `SID-R8-TIER-0${index + 1}`),
  ...Array.from({ length: 9 }, (_, index) => `APDX5-R8-SEG-0${index + 1}`),
  'IDED-SPECREL-R8-T00', 'IDED-SPECREL-R8-T01',
  ...Array.from({ length: 4 }, (_, index) => `IDED-SPOUSE-SP-R8-S01-T${index + 1}`),
];
const stillEnactedIds = [
  ...Array.from({ length: 7 }, (_, index) => `BD-R9-TIER-0${index + 1}`),
  ...Array.from({ length: 4 }, (_, index) => `RT-SPOUSE-SP-R9-S01-T${index + 1}`),
  'RT-SPECREL-R9-T00', 'RT-SPECREL-R9-T01',
  'INV-TRANS-03', 'INV-TRANS-04', 'INV-TRANS-05',
  'CT-SPECIAL-3WARI',
  'IHT-GIFT-ADDBACK-TRANSITION', 'IHT-GIFT-ADDBACK-7Y', 'IHT-GIFT-ADDBACK-EXTRA-DEDUCTION',
  'TY-SUPPORTED-2027',
];

console.log('\n=== 段6: 令和8年分の所得税の記録 ===');
{
  assert(switchedIds.length === 27, '切り替える記録は27件');
  const wrong = switchedIds.filter(id => {
    const record = find(id);
    return !record || record.legal_status !== 'effective' || record.as_of_date !== CONFIRMATION_DATE;
  });
  assert(wrong.length === 0,
    `27件がすべて effective で as_of_date が ${CONFIRMATION_DATE}（不一致: ${wrong.join(', ') || 'なし'}）`);
}

{
  assert(stillEnactedIds.length === 21, 'enacted のまま残す記録は21件');
  const wrong = stillEnactedIds.filter(id => {
    const record = find(id);
    return !record || record.legal_status !== 'enacted';
  });
  assert(wrong.length === 0,
    `21件がすべて enacted のまま（不一致: ${wrong.join(', ') || 'なし'}）`);
}

{
  const enacted = records.filter(record => record.legal_status === 'enacted');
  assert(enacted.length === 21,
    `enacted の記録は全体で21件（実: ${enacted.length}）`);
}

{
  const record = find('TY-SUPPORTED-2026');
  assert(record && record.support_status === 'supported' && record.as_of_date === CONFIRMATION_DATE &&
    record.legal_status === 'effective',
  'TY-SUPPORTED-2026 は supported・as_of_date 2026-12-04・legal_status effective');
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
