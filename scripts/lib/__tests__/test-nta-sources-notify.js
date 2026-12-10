'use strict';

/**
 * `.github/workflows/crawl-nta-sources.yml` の `Notify Chatwork` ステップの試験。
 *   node scripts/lib/__tests__/test-nta-sources-notify.js
 *
 * 本物の curl / Chatwork は呼ばない。workflow の run 本文を一時ファイルに書き、
 * 偽の curl を PATH の先頭に置いて `bash -e` で実行する。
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
  const probe = spawnSync('bash', ['-c', 'exit 0'], { stdio: 'ignore' });
  return !probe.error && probe.status === 0;
}

if (!bashAvailable()) {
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

/**
 * run 本文を一時ファイルに書き、偽の curl を PATH の先頭に置いて実行する。
 * overrides 以外のステップ env は空文字にする（前のステップが失敗した状態）。
 */
function runNotify(overrides) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nta-notify-'));
  try {
    const binDir = path.join(temp, 'bin');
    fs.mkdirSync(binDir);
    const argsFile = path.join(temp, 'curl-args.txt');
    const fakeCurl = path.join(binDir, 'curl');
    fs.writeFileSync(fakeCurl,
      '#!/bin/sh\nprintf \'%s\\n\' "$@" > "$CURL_ARGS_FILE"\nprintf \'{}\'\n', 'utf8');
    fs.chmodSync(fakeCurl, 0o755);

    const runFile = path.join(temp, 'notify.sh');
    fs.writeFileSync(runFile, step.run, 'utf8');

    const env = { ...process.env };
    for (const key of Object.keys(step.env || {})) env[key] = '';
    Object.assign(env, {
      // bash（Git for Windows）には / 区切りのパスを渡す。
      PATH: `${binDir.replace(/\\/g, '/')}${path.delimiter}${process.env.PATH || ''}`,
      CURL_ARGS_FILE: argsFile.replace(/\\/g, '/'),
    }, overrides);

    const result = spawnSync('bash', ['-e', runFile.replace(/\\/g, '/')],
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
  assert(args.length > 0, '偽の curl が呼ばれる');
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
  assert(args.length > 0, '偽の curl が呼ばれる');
  assert(args.includes('error_rate 5%超'), '本文に「error_rate 5%超」の警告が入る');
}

console.log(`\n結果: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
