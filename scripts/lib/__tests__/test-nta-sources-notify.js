'use strict';

/**
 * `.github/workflows/crawl-nta-sources.yml` の `Notify Chatwork` ステップの試験。
 *   node scripts/lib/__tests__/test-nta-sources-notify.js
 *
 * 本物の curl / Chatwork は呼ばない。workflow の run 本文の先頭に curl のシェル関数を置き、
 * 引数だけをファイルに書いて `{}` を返す。PATH は触らないので、本物の curl が呼ばれることはない。
 * 実行は GitHub Actions と同じ `bash --noprofile --norc -eo pipefail`。
 * 前のステップが失敗して outputs が空でも、通知が止まらないことを確かめる。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..', '..');
const WORKFLOW_PATH = path.join(ROOT, '.github', 'workflows', 'crawl-nta-sources.yml');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { console.log(`  OK ${label}`); passed++; }
  else { console.error(`  NG ${label}`); failed++; }
}

function bashAvailable() {
  const probe = spawnSync('bash', ['--noprofile', '--norc', '-c', 'exit 0'], { stdio: 'ignore' });
  return !probe.error && probe.status === 0;
}

if (!bashAvailable()) {
  // CI では飛ばさない（通知の試験が動かないまま気づかないのを防ぐ）。
  if (process.env.CI) {
    console.error('NG: bash が見つかりません（CI では通知の試験を飛ばしません）');
    process.exit(1);
  }
  console.log('SKIP: bash unavailable');
  process.exit(0);
}

const yaml = require('js-yaml');
const workflow = yaml.load(fs.readFileSync(WORKFLOW_PATH, 'utf8'));
const steps = ((workflow || {}).jobs || {}).crawl && workflow.jobs.crawl.steps;
const step = (Array.isArray(steps) ? steps : []).find(item => item && item.name === 'Notify Chatwork');
assert(!!step, 'workflow に Notify Chatwork ステップがある');
if (!step) {
  console.log(`\n結果: ${passed} passed, ${failed} failed`);
  process.exit(1);
}

// 本物の curl を呼ばせないための関数。run 本文より先に置く。
const CURL_STUB = 'curl() { printf \'%s\\n\' "$@" > "$CURL_ARGS_FILE"; printf \'{}\'; }\n';

/**
 * run 本文を一時ファイルに書き、curl の関数を前置きして実行する。
 * overrides 以外のステップ env は空文字にする（前のステップが失敗した状態）。
 */
function runNotify(overrides) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-notify-'));
  try {
    const argsFile = path.join(temp, 'curl-args.txt');

    const runFile = path.join(temp, 'notify.sh');
    fs.writeFileSync(runFile, CURL_STUB + step.run, 'utf8');

    const env = { ...process.env };
    for (const key of Object.keys(step.env || {})) env[key] = '';
    Object.assign(env, overrides);
    // bash（Git for Windows）には / 区切りのパスを渡す。
    env.CURL_ARGS_FILE = argsFile.replace(/\\/g, '/');

    const result = spawnSync(
      'bash',
      ['--noprofile', '--norc', '-eo', 'pipefail', runFile.replace(/\\/g, '/')],
      { env, encoding: 'utf8', cwd: ROOT });
    const args = fs.existsSync(argsFile) ? fs.readFileSync(argsFile, 'utf8') : '';
    return { result, args };
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

console.log('\n=== 前のステップが失敗して outputs が空でも通知する ===');
{
  const { result, args } = runNotify({
    CHATWORK_API_TOKEN: 'dummy-token',
    CHATWORK_ROOM_ID: 'dummy-room',
    JOB_STATUS: 'failure',
    RUN_URL: 'https://example.test/run',
  });
  assert(result.status === 0, `空の値でも exit 0（実際 ${result.status}）`);
  if (result.status !== 0) console.error(result.stdout, result.stderr);
  assert(args.length > 0, 'curl が呼ばれる');
  assert(args.includes('失敗'), '本文に「失敗」が入る');
  assert(args.includes('https://example.test/run'), '本文に実行の URL が入る');
}

console.log('\n=== 値がすべて入っているとき（error_rate 5%超の警告） ===');
{
  const { result, args } = runNotify({
    CHATWORK_API_TOKEN: 'dummy-token',
    CHATWORK_ROOM_ID: 'dummy-room',
    JOB_STATUS: 'success',
    RUN_URL: 'https://example.test/run',
    ERROR_RATE: '7.5',
    DELETED: '12',
    DELETION_HELD: '3',
    FETCHED: '100',
    SKIPPED: '20',
    ERRORS: '5',
    DURATION: '600',
    MODE: 'incremental',
    HAS_CHANGES: 'true',
    PR_URL: 'https://example.test/pr',
    UNLISTED_CHECK: 'done',
    UNLISTED_CATEGORY_UNLISTED: '0',
  });
  assert(result.status === 0, `値が入っていても exit 0（実際 ${result.status}）`);
  if (result.status !== 0) console.error(result.stdout, result.stderr);
  assert(args.length > 0, 'curl が呼ばれる');
  assert(args.includes('error_rate 5%超'), '本文に「error_rate 5%超」の警告が入る');
}

console.log(`\n結果: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
