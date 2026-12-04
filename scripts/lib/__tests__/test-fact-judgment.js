'use strict';

// 段1（D1・D2-a・D3-b）の試験。資料・AI は偽物にし、通信は行わない。
const assert = require('assert/strict');
const F = require('../fact-check');
const H = require('./fact-pages-test-helpers');
const cases = require('../../../docs/codex-tasks/fact-judgment/fixtures/cases.json');
const pr = cases.pr796_evening;
const c45 = pr.c45, c25 = pr.c25, c43 = cases.pr809.c43;
const tests = [];
const test = (group, name, run) => tests.push({ group, name, run });

const REVIEW = 'AI は食い違いと答えた（確かめで採らなかった）';
const R6 = '要件・判定・手続の主張は、根拠にする原文が、その結論そのもの（必要か不要か・対象か対象外か・できるかできないか・使うか使わないか）を述べているときだけ裏付けありにしてください。定義・計算方法・金額の表・別の制度や別の取引についての記述から推し量れるだけのときは資料なしにしてください。「〜には使わない」「〜は不要」「〜には当たらない」のような否定の主張は、原文がその否定を述べているか、原文が要件や対象を並べて挙げていて、その事項が含まれないことが原文だけで分かるときに限り、裏付けありにしてください。';
const baseOptions = { now: new Date('2026-11-06T00:00:00Z'), enabled: true, provider: 'anthropic',
  model: 'claude-opus-5-5', batch: false, loadEvidenceText: ref => ref.text };

const refOf = (item, needle) => {
  const evidence = item.evidence;
  return evidence[Object.keys(evidence).find(key => key.includes(needle))];
};
const unitsOf = ref => require('../fact-units').splitUnits(ref.text, { material: true });
const unitText = (ref, basis) => require('../fact-units').rangeText(ref.text, unitsOf(ref), basis).text;
const claimRow = (item, id = 'c1') => ({ id, sentence: item.claim.sentence, heading: item.claim.heading,
  type: item.claim.type, subject: item.claim.subject, claim: item.claim.claim });

const ref2260 = refOf(c45, '2260');
const ref1199 = refOf(c25, '1199');
const ref2020 = refOf(c25, '2020');
const refTsusoku60 = refOf(c43, 'tsusoku_hou:60');
const c45Quote = unitText(ref2260, '3');
const c43Quote = unitText(refTsusoku60, '7-8');

// 判定だけを直接動かし、AI の答えは資料の番号へ直して渡す。
async function rawJudge({ claims, evidence, body = '', answers }) {
  const pageCache = {}, calls = [];
  const pageOf = ref => pageCache.groups.flatMap(group => group.pack.pages).find(page => page.ref.id === ref.id);
  const rows = await F.judgeClaims(claims, evidence, body, async request => {
    if (request.task !== 'judge') throw new Error('予期しない偽AI: ' + request.task);
    calls.push(request);
    return claims.map(c => {
      const spec = answers(c, pageOf);
      const row = { id: c.id, status: spec.status };
      if (spec.evidence) row.evidence_id = pageOf(spec.evidence).number;
      if (spec.basis !== undefined) row.basis = spec.basis;
      if (spec.correct !== undefined) row.correct = spec.correct;
      return row;
    });
  }, { ...baseOptions, pageCache });
  return { rows, calls, pageCache };
}

// 通しの照合。extract・judge・repair の偽 AI を一つにまとめる。
async function checkScenario({ body, claims, refsFor, answers, replacement = '', repair = false }) {
  const calls = [];
  let phase = 'initial';
  const fake = async request => {
    calls.push(request);
    if (request.task === 'extract') return claims.map(c => ({
      sentence: phase === 'initial' ? c.sentence : c.sentenceAfter || c.sentence,
      type: c.type, subject: c.subject, claim: c.claim }));
    if (['judge', 'retry_judge'].includes(request.task)) {
      const payload = H.readPayload(request);
      return payload.claims.map(row => {
        const c = claims.find(item => row.sentence === (phase === 'initial' ? item.sentence : item.sentenceAfter || item.sentence)) || claims[0];
        return answers(c, row);
      });
    }
    if (request.task === 'repair') {
      phase = 'recheck';
      const corrections = JSON.parse(request.user).corrections;
      return corrections.map(c => ({ id: c.id, replacement }));
    }
    if (request.task === 'condition_check') return { verdict: '一致', conditions: [] };
    if (request.task === 'consistency_check') return [];
    throw new Error('予期しない偽AI: ' + request.task);
  };
  const refs = [...new Set(claims.flatMap(c => refsFor(c) || []))];
  const result = await F.checkFacts(body, { ...baseOptions, repair,
    searchEvidence: c => refsFor(c) || [], callLLM: H.numberedFake(fake, { body, refs }) });
  assert.notEqual(result.record.status, 'not_run', JSON.stringify(result.record.error));
  return { ...result, calls };
}

// D1: 境目の比べ
test('D1', 'T1: #796 c45 の境目を 2 件検出し、correct は資料の区切りを述べる', () => {
  const result = F.boundaryMismatch(c45.claim.sentence, c45.claim.quote);
  assert.deepEqual(result.items, [
    { article: '195万円を超え', source: '195万円以上' },
    { article: '330万円以下', source: '330万円未満' },
  ]);
  assert.equal(result.correct,
    '資料の区切りは「195万円以上」「330万円未満」です（記事の「195万円を超え」「330万円以下」は資料と合いません）。');
});

test('D1', 'T2: correct の金額は記事の文にある 195万円・330万円だけ', () => {
  const result = F.boundaryMismatch(c45.claim.sentence, c45.claim.quote);
  const amounts = [...new Set(result.correct.match(/[\d,.]+(?:億|万|千)?円/g))].sort();
  assert.deepEqual(amounts, ['195万円', '330万円']);
  for (const text of ['3,299,000', '1,950,000', '3,300,000', '3300000']) assert.equal(result.correct.includes(text), false, text);
});

test('D1', 'T3: 判定で裏付けありでも境目が違えば食い違いにし、引用と資料番号は変えない', async () => {
  const claim = claimRow(c45);
  const { rows } = await rawJudge({ claims: [claim], evidence: { c1: [ref2260] }, body: claim.sentence,
    answers: () => ({ status: '裏付けあり', evidence: ref2260, basis: '3' }) });
  const row = rows[0];
  assert.equal(row.status, '食い違い');
  assert.equal(row.correct, F.boundaryMismatch(c45.claim.sentence, c45.claim.quote).correct);
  assert.deepEqual(row.boundary_mismatch, [
    { article: '195万円を超え', source: '195万円以上' },
    { article: '330万円以下', source: '330万円未満' },
  ]);
  assert.equal(row.evidence_id, ref2260.id);
  assert.equal(row.quote, c45Quote);
});

test('D1', 'T4: 資料と同じ境目の文は裏付けありのまま', async () => {
  const sentences = ['課税所得が195万円以上330万円未満の人（税率10%）', '課税所得が330万円以上695万円未満なら税率は20%'];
  const claims = sentences.map((sentence, i) => ({ id: `c${i + 1}`, sentence, heading: '', type: '割合',
    subject: '所得税の税率', claim: sentence }));
  const { rows } = await rawJudge({ claims, evidence: { c1: [ref2260], c2: [ref2260] }, body: sentences.join('\n'),
    answers: () => ({ status: '裏付けあり', evidence: ref2260, basis: '3' }) });
  for (const row of rows) {
    assert.equal(row.status, '裏付けあり');
    assert.equal(row.boundary_mismatch, undefined);
  }
});

test('D1', 'T5: 同じ金額の境目が引用に無い・向きが違うときは動かない', () => {
  const sentence = '所得が20万円を超えると申告が必要です';
  assert.equal(F.boundaryMismatch(sentence, '確定申告の要否は所得金額で判定します。'), null);
  assert.equal(F.boundaryMismatch(sentence, '所得が20万円以下の人は申告が不要です。'), null);
});

test('D1', 'T6: 表の「円から・円まで」を言い換えて比べる', () => {
  const quote = '2,200,000円まで 740,000円 2,200,001円から 3,600,000円まで';
  assert.equal(F.boundaryMismatch('220万円超360万円以下', quote), null);
  assert.deepEqual(F.boundaryMismatch('220万円以上360万円以下', quote), {
    items: [{ article: '220万円以上', source: '220万円超' }],
    correct: '資料の区切りは「220万円超」です（記事の「220万円以上」は資料と合いません）。',
  });
  assert.equal(F.boundaryMismatch('220万円以下', quote), null);
  assert.deepEqual(F.boundaryMismatch('220万円未満', quote), {
    items: [{ article: '220万円未満', source: '220万円以下' }],
    correct: '資料の区切りは「220万円以下」です（記事の「220万円未満」は資料と合いません）。',
  });
});

test('D1', 'T7: 資料なし・食い違い・期限の書き漏れには D1 を当てない', async () => {
  for (const status of ['資料なし', '食い違い', '期限の書き漏れ']) {
    const claim = claimRow(c45);
    const { rows } = await rawJudge({ claims: [claim], evidence: { c1: [ref2260] }, body: claim.sentence,
      answers: () => ({ status, evidence: status === '資料なし' ? null : ref2260, basis: status === '資料なし' ? undefined : '3',
        correct: status === '資料なし' ? undefined : '資料に合わせた内容です。' }) });
    assert.equal(rows[0].status, status);
    assert.equal(rows[0].boundary_mismatch, undefined);
  }
});

test('D1', 'T7: 候補の外の資料の裏付けには D1 を当てない', async () => {
  const candidate = { id: 'test:candidate', kind: 'taxanswer', no: '9998', title: '候補の資料',
    url: 'https://example.invalid/candidate', text: '制度の案内です。' };
  const outside = { id: 'test:outside', kind: 'taxanswer', no: '9999', title: '候補の外の資料',
    url: 'https://example.invalid/outside', text: '控除は195万円以上330万円未満です。' };
  const claims = [
    { id: 'c1', sentence: '控除は195万円を超えて330万円以下です。', heading: '', type: '判定', subject: '控除', claim: '控除は195万円超330万円以下' },
    { id: 'c2', sentence: '控除は195万円以上330万円未満です。', heading: '', type: '判定', subject: '控除', claim: '控除は195万円以上330万円未満' },
  ];
  const { rows } = await rawJudge({ claims, evidence: { c1: [candidate], c2: [outside] }, body: claims.map(c => c.sentence).join('\n'),
    answers: () => ({ status: '裏付けあり', evidence: outside, basis: '1' }) });
  const row = rows.find(r => r.sentence === claims[0].sentence);
  assert.equal(row.status, '裏付けあり');
  assert.equal(row.evidence_outside_candidates, true);
  assert.equal(row.boundary_mismatch, undefined);
});

test('D1', 'T8: 通しの照合で食い違いを直し、repair:false では止める', async () => {
  const fixed = '課税所得が195万円以上330万円未満の人（税率10%）なら、所得20万円の増加で所得税は約2万円です（復興特別所得税を除く）。';
  const claim = { id: 'c1', sentence: c45.claim.sentence, sentenceAfter: fixed, type: '割合',
    subject: '所得税の税率', claim: c45.claim.claim };
  const answers = () => ({ id: 'c1', status: '裏付けあり', evidence_id: ref2260.id, quote: c45Quote });
  const repaired = await checkScenario({ body: c45.claim.sentence, claims: [claim], refsFor: () => [ref2260], answers, replacement: fixed, repair: true });
  assert.equal(repaired.body, fixed);
  assert.equal(repaired.record.status, 'ok', repaired.record.summary);
  const correction = repaired.record.corrections.find(c => c.before === c45.claim.sentence);
  assert.equal(correction.status, '食い違い');
  assert.equal(correction.after, fixed);
  assert.equal(correction.resolved, true);
  assert.ok(repaired.record.summary.includes('食い違い 1'));
  const repairRequest = repaired.calls.find(c => c.task === 'repair');
  const requested = JSON.parse(repairRequest.user).corrections[0];
  assert.equal(requested.correct, F.boundaryMismatch(c45.claim.sentence, c45.claim.quote).correct);

  const blocked = await checkScenario({ body: c45.claim.sentence, claims: [claim], refsFor: () => [ref2260], answers, repair: false });
  assert.equal(blocked.record.status, 'revise');
  assert.ok(blocked.record.remaining.some(c => c.status === '食い違い'));
});

test('D1', 'T8b: 金額でない「以上」「未満」は境目にしない', () => {
  assert.deepEqual(F.boundaryMarks('給与を2か所以上から受けている人'), []);
  assert.deepEqual(F.boundaryMarks('18歳未満の人は対象外です'), []);
});

// D2-a: 判定の指示文
test('D2-a', 'T9: 判定の指示文に R6 の文が入り、版が plan2-s12 になる', async () => {
  const claim = { id: 'c1', sentence: c45.claim.sentence, type: '割合', subject: '所得税の税率', claim: c45.claim.claim };
  const { calls, record } = await checkScenario({ body: c45.claim.sentence, claims: [claim], refsFor: () => [ref2260],
    answers: () => ({ id: 'c1', status: '裏付けあり', evidence_id: ref2260.id, quote: c45Quote }) });
  const judge = calls.find(request => request.task === 'judge');
  assert.ok(judge.system.includes(R6));
  assert.ok(judge.system.includes('金額・割合・期限・適用年・番号の主張は evidence_ids の資料だけを根拠にしてください。' + R6 + '判断できなければ資料なしにする。'));
  assert.ok(judge.system.includes('出力は [{id,status,evidence_id,basis,correct}] の形のJSON配列だけです'));
  assert.equal(F.LOGIC_VERSION, 'plan2-s12');
  assert.equal(record.logic_version, 'plan2-s12');
});

// D3-b: 採らなかった食い違い
function outsideClaims() {
  const other = { sentence: '申告の方法は国税庁のページで確認できます。', type: '判定', subject: '確定申告',
    claim: '申告の方法は国税庁のページで確認できる' };
  const first = { sentence: c25.claim.sentence, type: c25.claim.type, subject: c25.claim.subject, claim: c25.claim.claim };
  return [first, other];
}
function outsideScenario({ correct = '申告の義務は、所得金額にかかわらず残ります。', status = '食い違い' } = {}) {
  const claims = outsideClaims();
  return checkScenario({
    body: claims.map(c => c.sentence).join('\n'),
    claims,
    refsFor: c => c.sentence === claims[0].sentence ? [ref1199] : [ref2020],
    answers: (c, row) => c.sentence === claims[0].sentence
      ? { id: row.id, status, evidence_id: ref2020.id, quote: status === '資料なし' ? '' : unitText(ref2020, '3'), correct: status === '食い違い' ? correct : '' }
      : { id: row.id, status: '裏付けあり', evidence_id: ref2020.id, quote: unitText(ref2020, '1') },
    repair: false,
  });
}

test('D3-b', 'T10: 候補の外の食い違いに correct・title・url・原文の quote を残す', async () => {
  const result = await outsideScenario();
  const row = result.record.claims.find(c => c.sentence === c25.claim.sentence);
  assert.equal(row.status, '資料なし');
  assert.equal(row.reject_reason, '資料の番号がこの主張の候補でない');
  assert.equal(row.rejected_answer.status, '食い違い');
  assert.equal(row.rejected_answer.correct, '申告の義務は、所得金額にかかわらず残ります。');
  assert.equal(row.rejected_answer.title, '確定申告');
  assert.equal(row.rejected_answer.url, ref2020.url);
  assert.ok(row.rejected_answer.quote.includes('所得税の確定申告は、毎年1月1日から'));
  assert.ok(row.rejected_answer.quote.includes('確定申告をする必要があります'));
  assert.ok(row.rejected_answer.quote.includes('対象者または対象物確定申告をする必要がある方'));
});

test('D3-b', 'T11: 範囲外の basis では引用を付けず、correct は 300 字まで', async () => {
  for (const basis of ['99', '読めない']) {
    const claim = claimRow(c25);
    const outside = await rawJudge({ claims: [claim], evidence: { c1: [ref2020] }, body: claim.sentence,
      answers: () => ({ status: '食い違い', evidence: ref2020, basis, correct: '申告の義務は、所得金額にかかわらず残ります。' }) });
    assert.equal(outside.rows[0].status, '資料なし');
    assert.equal(outside.rows[0].reject_reason, '根拠の文の番号が読めない・範囲外');
    assert.equal(outside.rows[0].rejected_answer.quote, '');
  }

  const long = await outsideScenario({ correct: 'あ'.repeat(400) });
  const longRow = long.record.claims.find(c => c.sentence === c25.claim.sentence);
  assert.equal(longRow.rejected_answer.correct.length, 300);

  const shortRef = { id: 'test:short', kind: 'taxanswer', no: '9997', title: '短い資料',
    url: 'https://example.invalid/short', text: '| 70％ |' };
  const claim = { id: 'c1', sentence: '税率は70%です。', heading: '', type: '判定', subject: '税率', claim: '税率は70%' };
  const { rows } = await rawJudge({ claims: [claim], evidence: { c1: [shortRef] }, body: claim.sentence,
    answers: () => ({ status: '裏付けあり', evidence: shortRef, basis: '1' }) });
  assert.equal(rows[0].status, '資料なし');
  assert.equal(rows[0].rejected_answer.status, '裏付けあり');
  assert.equal(Object.hasOwn(rows[0].rejected_answer, 'correct'), false);
});

test('D3-b', 'T12・T13: 主張と承認の状態は変えず、画面用の名前と件数だけを足す', async () => {
  const result = await outsideScenario();
  const row = result.record.claims.find(c => c.sentence === c25.claim.sentence);
  assert.equal(result.record.status, 'ok', result.record.summary);
  assert.deepEqual(result.record.remaining, []);
  assert.equal(row.status, '資料なし');
  const item = result.record.review_items.find(c => c.sentence === c25.claim.sentence);
  assert.equal(item.status, REVIEW);
  assert.ok(result.record.summary.includes('・AI が食い違いと答えて採らなかった 1 件'));
});

test('D3-b', 'T13: 裏付けありと答えて採らなかった行・答えが資料なしの行は付け替えない', async () => {
  const shortRef = { id: 'test:short', kind: 'taxanswer', no: '9997', title: '短い資料',
    url: 'https://example.invalid/short', text: '| 70％ |' };
  const supported = await checkScenario({ body: '税率は70%です。',
    claims: [{ id: 'c1', sentence: '税率は70%です。', type: '判定', subject: '税率', claim: '税率は70%' }],
    refsFor: () => [shortRef], answers: row => ({ id: row.id, status: '裏付けあり', evidence_id: shortRef.id, quote: '| 70％ |' }), repair: false });
  const supportedItem = supported.record.review_items.find(c => c.sentence === '税率は70%です。');
  assert.equal(supportedItem.status, '資料なし');
  assert.equal(supportedItem.rejected_answer.status, '裏付けあり');
  assert.equal(supported.record.summary.includes('AI が食い違いと答えて採らなかった'), false);

  const missing = await checkScenario({ body: c25.claim.sentence,
    claims: [{ id: 'c1', sentence: c25.claim.sentence, type: '判定', subject: '20万円ルール', claim: c25.claim.claim }],
    refsFor: () => [ref1199], answers: row => ({ id: row.id, status: '資料なし' }), repair: false });
  const missingItem = missing.record.review_items.find(c => c.sentence === c25.claim.sentence);
  assert.equal(missingItem.status, '資料なし');
  assert.equal(missing.record.summary.includes('AI が食い違いと答えて採らなかった'), false);
});

test('D3-b', 'T14: #809 c43 の食い違いを人に目立たせ、承認は止めない', async () => {
  const correct = '延滞税は、申告書を提出した日の翌日から納付する日までの日数に応じて、年14.6%の割合でかかります。';
  const claim = claimRow(c43);
  const result = await checkScenario({ body: claim.sentence, claims: [claim], refsFor: () => [refTsusoku60],
    answers: row => ({ id: row.id, status: '食い違い', evidence_id: refTsusoku60.id, quote: c43Quote, correct }), repair: false });
  const row = result.record.claims[0];
  assert.equal(row.status, '資料なし');
  assert.equal(row.reject_reason, '引用が短い・数字が引用の近くに無い');
  const item = result.record.review_items.find(c => c.sentence === claim.sentence);
  assert.equal(item.status, REVIEW);
  assert.equal(item.rejected_answer.correct, correct);
  assert.equal(result.record.status, 'ok', result.record.summary);
  assert.ok(result.record.summary.includes('・AI が食い違いと答えて採らなかった 1 件'));
});

// F1: 全角のカンマ・2 段の書き方
test('F1', 'T18: 全角のカンマを読め、2 段の書き方は境目にしない', () => {
  for (const [text, token] of [
    ['１，９５０，０００円以上', '１，９５０，０００円'],
    ['１,９５０,０００円以上', '１,９５０,０００円'],
    ['1,950,000円以上', '1,950,000円'],
  ]) {
    assert.deepEqual(F.boundaryMarks(text).map(m => ({ value: m.value, side: m.side, inclusive: m.inclusive, token: m.token })),
      [{ value: 1950000, side: 'lower', inclusive: true, token }], text);
  }
  for (const text of ['1万5,000円以下', '1万2千円未満', '1億2,000万円以上']) {
    assert.deepEqual(F.boundaryMarks(text), [], text);
  }
});

test('F1', 'T19: 全角の表の行でも食い違い、correct は記事の文の金額だけ', () => {
  const quote = '１，９５０，０００円から　３，２９９，０００円まで';
  const result = F.boundaryMismatch(c45.claim.sentence, quote);
  assert.notEqual(result, null);
  assert.deepEqual(result.items, [{ article: '195万円を超え', source: '195万円以上' }]);
  assert.equal(result.correct.includes('０００円'), false);
  assert.ok(result.correct.includes('195万円'));
  const original = F.boundaryMismatch(c45.claim.sentence, c45.claim.quote);
  assert.equal(original.correct.includes('０００円'), false);
  assert.deepEqual([...new Set(original.correct.match(/[\d,.]+(?:億|万|千)?円/g))].sort(), ['195万円', '330万円']);
});

test('F1', 'T20: 全角のカンマを読み違えて同じ値にしない', () => {
  assert.equal(F.boundaryMismatch('１，０００万円以下', '２，０００万円未満'), null);
  assert.deepEqual(F.boundaryMarks('１，０００万円以下').map(m => ({ value: m.value, side: m.side, inclusive: m.inclusive })),
    [{ value: 10000000, side: 'upper', inclusive: true }]);
  assert.deepEqual(F.boundaryMarks('２，０００万円未満').map(m => ({ value: m.value, side: m.side, inclusive: m.inclusive })),
    [{ value: 20000000, side: 'upper', inclusive: false }]);
});

// F2: 「〜の部分」「〜の金額」は比べない
test('F2', 'T21: 部分の言い方の境目は D1 で比べない', async () => {
  assert.equal(F.boundaryMismatch('課税所得のうち195万円を超え330万円以下の部分の税率は10%です', c45.claim.quote), null);
  assert.equal(F.boundaryMismatch('195万円を超え、330万円以下の金額には10%', c45.claim.quote), null);
  assert.deepEqual(F.boundaryMismatch(c45.claim.sentence, c45.claim.quote).items, [
    { article: '195万円を超え', source: '195万円以上' },
    { article: '330万円以下', source: '330万円未満' },
  ]);
  const apart = F.boundaryMismatch('195万円を超える人は…。330万円以下の部分は…', c45.claim.quote);
  assert.deepEqual(apart.items, [{ article: '195万円を超え', source: '195万円以上' }]);

  const sentence = '課税所得のうち195万円を超え330万円以下の部分の税率は10%です';
  const claim = { id: 'c1', sentence, heading: c45.claim.heading, type: c45.claim.type,
    subject: c45.claim.subject, claim: c45.claim.claim };
  const { rows } = await rawJudge({ claims: [claim], evidence: { c1: [ref2260] }, body: sentence,
    answers: () => ({ status: '裏付けあり', evidence: ref2260, basis: '3', correct: 'AI の答えのまま' }) });
  assert.equal(rows[0].status, '裏付けあり');
  assert.equal(rows[0].correct, 'AI の答えのまま');
  assert.equal(rows[0].boundary_mismatch, undefined);
});

// F3: 離れた「から」と「まで」を組にしない
test('F3', 'T22: 「から」と「まで」の間が空白だけのときだけ組にする', () => {
  const apart = F.boundaryMarks('100万円から控除します。限度額は200万円まで');
  assert.deepEqual(apart.map(m => ({ value: m.value, side: m.side, inclusive: m.inclusive, token: m.token })),
    [{ value: 2000000, side: 'upper', inclusive: true, token: '200万円' }]);
  const pair = F.boundaryMarks('1,950,000円から 3,299,000円まで');
  assert.deepEqual(pair.map(m => ({ value: m.value, side: m.side, inclusive: m.inclusive })),
    [{ value: 1950000, side: 'lower', inclusive: true }, { value: 3299000, side: 'upper', inclusive: true }]);
});

test('F3', 'T23: 1,000 円刻みでない組では次の行の「未満」を足さない', () => {
  const marks = F.quoteBoundaryMarks('1,950,000円から 3,299,500円まで\n3,300,000円から');
  assert.equal(marks.some(m => m.value === 3300000 && m.side === 'upper'), false);
  assert.equal(marks.some(m => m.value === 3299500 && m.side === 'upper' && m.inclusive), true);
});

// S5: rejected_answer の有無で承認の状態を変えない
function numericOutsideClaims() {
  const other = { id: 'c2', sentence: '申告の方法は国税庁のページで確認できます。', type: '判定', subject: '確定申告',
    claim: '申告の方法は国税庁のページで確認できる' };
  const first = { id: 'c1', sentence: c45.claim.sentence, type: c45.claim.type, subject: c45.claim.subject, claim: c45.claim.claim };
  return [first, other];
}
function numericOutsideScenario() {
  const claims = numericOutsideClaims();
  return checkScenario({
    body: claims.map(c => c.sentence).join('\n'),
    claims,
    refsFor: c => c.sentence === claims[0].sentence ? [ref1199] : [ref2020],
    answers: (c, row) => c.sentence === claims[0].sentence
      ? { id: row.id, status: '食い違い', evidence_id: ref2020.id, quote: unitText(ref2020, '3'),
        correct: '課税所得が195万円以上330万円未満なら税率は10%です。' }
      : { id: row.id, status: '裏付けあり', evidence_id: ref2020.id, quote: unitText(ref2020, '1') },
    repair: false,
  });
}

test('S5', 'T24: rejected_answer を消しても status・remaining・止めるかは同じ', async () => {
  const result = await numericOutsideScenario();
  const row = result.record.claims.find(c => c.sentence === c45.claim.sentence);
  assert.equal(row.status, '資料なし');
  assert.equal(row.reject_reason, '資料の番号がこの主張の候補でない');
  assert.ok(row.rejected_answer);
  assert.ok(result.record.remaining.some(c => c.id === row.id));
  assert.equal(result.record.status, 'revise');
  const raw = '---\nrecommendation: publish\n---\n' + result.body;
  assert.ok(F.applyFactResult(raw, result).includes('fact_check_blocking: true'));

  const stripped = JSON.parse(JSON.stringify(result.record));
  for (const key of ['claims', 'rechecked', 'corrections', 'remaining', 'review_items']) {
    for (const item of stripped[key] || []) delete item.rejected_answer;
  }
  const strippedRow = stripped.claims.find(c => c.id === row.id);
  assert.equal(strippedRow.status, row.status);
  assert.deepEqual(stripped.remaining.map(c => ({ id: c.id, status: c.status })),
    result.record.remaining.map(c => ({ id: c.id, status: c.status })));
  assert.equal(stripped.status, result.record.status);
  assert.ok(F.applyFactResult(raw, { body: result.body, record: stripped }).includes('fact_check_blocking: true'));
});

// S6: 原文で確かめていない引用は残さない
test('S6', 'T25: 引用が作れない・原文に無いときは rejected_answer.quote を空にする', async () => {
  const invalids = [];
  for (const basis of ['99']) {
    const claims = numericOutsideClaims();
    const { rows } = await rawJudge({ claims, evidence: { c1: [ref1199], c2: [ref2020] },
      body: claims.map(c => c.sentence).join('\n'),
      answers: c => c.id === 'c1'
        ? { status: '食い違い', evidence: ref2020, basis, correct: '課税所得が195万円以上330万円未満なら税率は10%です。' }
        : { status: '資料なし' } });
    invalids.push(rows[0]);
  }

  const claims = numericOutsideClaims();
  const { rows } = await rawJudge({ claims, evidence: { c1: [ref1199], c2: [ref2020] },
    body: claims.map(c => c.sentence).join('\n'),
    answers: (c, pageOf) => {
      if (c.id !== 'c1') return { status: '資料なし' };
      const page = pageOf(ref2020);
      // 番号から組み立てた引用が、保存した資料の原文に無い場合を作る。
      page.ref = { ...page.ref, text: 'この資料にはその引用がありません。', text_ranges: undefined };
      return { status: '食い違い', evidence: ref2020, basis: '3', correct: '課税所得が195万円以上330万円未満なら税率は10%です。' };
    } });
  invalids.push(rows[0]);
  for (const row of invalids) {
    assert.equal(row.status, '資料なし');
    assert.ok(row.rejected_answer);
    assert.equal(row.rejected_answer.quote, '');
  }
});

// F2 の追加: 「超えて」の残りの「て」1 文字は間として許す
test('F2', 'T28: 「超えて」の後ろの「て」を間として許し、ほかの文字は許さない', () => {
  assert.equal(F.boundaryMismatch('課税所得のうち195万円を超えて330万円以下の部分の税率は10%です', c45.claim.quote), null);
  assert.equal(F.boundaryMismatch('195万円を超えて、330万円以下の金額には10%', c45.claim.quote), null);
  assert.deepEqual(F.boundaryMismatch(c45.claim.sentence, c45.claim.quote).items, [
    { article: '195万円を超え', source: '195万円以上' },
    { article: '330万円以下', source: '330万円未満' },
  ]);
  const apart = F.boundaryMismatch('195万円を超える人は…。330万円以下の部分は…', c45.claim.quote);
  assert.deepEqual(apart.items, [{ article: '195万円を超え', source: '195万円以上' }]);
  // 間にあるのが「て」以外の文字（「る」・助詞・文）のときは伝えない。
  for (const sentence of ['195万円を超える330万円以下の部分の税率は10%です',
    '195万円を超えてから330万円以下の部分の税率は10%です']) {
    assert.deepEqual(F.boundaryMismatch(sentence, c45.claim.quote).items,
      [{ article: '195万円を超え', source: '195万円以上' }], sentence);
  }
});

// N1: 印 1 の先頭の「る」「た」と、印 2 の間の波ダッシュ
test('N1', 'T29: 「を超える部分」「超～…の部分」にも印を付け、印の境目は比べない', () => {
  // 語の並びで「超え」が先に当たるので、後ろが「る部分」になる。
  assert.equal(F.boundaryMismatch('課税所得のうち330万円を超える部分には20%がかかります', c45.claim.quote), null);
  const marked = text => F.boundaryMarks(text).filter(m => m.partPhrase).map(m => m.value);
  assert.deepEqual(marked('195万円を超えた部分の税率は10%'), [1950000]);
  assert.deepEqual(marked('4,000万円を超える金額は45%'), [40000000]);
  // 全角チルダ（U+FF5E、NFKC で `~` になる）と波ダッシュ（U+301C、NFKC の後も残る）。
  for (const dash of ['\uFF5E', '\u301C']) {
    assert.equal(F.boundaryMismatch(`195万円超${dash}330万円以下の部分の税率は10%です`, c45.claim.quote), null, dash);
  }
  // 今の期待のまま（c45・離れた部分の言い方・「る」の後ろが金額）。
  assert.deepEqual(F.boundaryMismatch(c45.claim.sentence, c45.claim.quote).items, [
    { article: '195万円を超え', source: '195万円以上' },
    { article: '330万円以下', source: '330万円未満' },
  ]);
  assert.deepEqual(F.boundaryMismatch('195万円を超える人は…。330万円以下の部分は…', c45.claim.quote).items,
    [{ article: '195万円を超え', source: '195万円以上' }]);
  assert.deepEqual(F.boundaryMismatch('195万円を超える330万円以下の部分の税率は10%です', c45.claim.quote).items,
    [{ article: '195万円を超え', source: '195万円以上' }]);
});

// N2: 「…以下の金額の場合」「…以下の人」は部分の言い方にしない
test('N2', 'T30: 「金額の場合」「人」は比べ、「部分の税率」は比べない', () => {
  assert.deepEqual(F.boundaryMismatch('課税所得金額が195万円を超え330万円以下の金額の場合、税率は10%です', c45.claim.quote).items, [
    { article: '195万円を超え', source: '195万円以上' },
    { article: '330万円以下', source: '330万円未満' },
  ]);
  assert.deepEqual(F.boundaryMismatch(c45.claim.sentence, c45.claim.quote).items, [
    { article: '195万円を超え', source: '195万円以上' },
    { article: '330万円以下', source: '330万円未満' },
  ]);
  const marked = text => F.boundaryMarks(text).filter(m => m.value === 3300000).map(m => m.partPhrase);
  assert.deepEqual(marked('330万円以下の部分の税率は10%です'), [true]);
  for (const suffix of ['の場合', 'の人', 'の方', 'となる', 'である', 'なら', 'であれば']) {
    assert.deepEqual(marked(`330万円以下の金額${suffix}の税率は10%です`), [false], suffix);
  }
  // 「金額」と接尾の間に空白があっても付けない。
  assert.deepEqual(marked('330万円以下の金額 の場合の税率は10%です'), [false]);
});

// N3: 読点として書いた「，」「,」の直後の金額を読む
test('N3', 'T31: 読点の直後の金額を読んで比べる', () => {
  assert.deepEqual(F.boundaryMarks('195万円を超え，330万円以下').map(m => m.value), [1950000, 3300000]);
  assert.equal(F.boundaryMismatch('課税所得が195万円を超え，330万円以下の部分の税率は10%です', c45.claim.quote), null);
  assert.deepEqual(F.boundaryMismatch('課税所得が195万円を超え，330万円以下の人の税率は10%です', c45.claim.quote).items, [
    { article: '195万円を超え', source: '195万円以上' },
    { article: '330万円以下', source: '330万円未満' },
  ]);
  // 数字の間のカンマと 2 段の書き方は今のまま（T18・T20）。
  assert.deepEqual(F.boundaryMarks('1万5,000円以下'), []);
});

(async () => {
  const fetch = global.fetch;
  global.fetch = async () => { throw new Error('試験中の通信は禁止'); };
  let passed = 0;
  try {
    for (const t of tests) {
      try { await t.run(); passed++; console.log(`PASS 試験${t.group}: ${t.name}`); }
      catch (error) { console.error(`FAIL 試験${t.group}: ${t.name}\n${error.stack}`); }
    }
  } finally {
    global.fetch = fetch;
  }
  console.log(`D1・D2-a・D3-b: PASS ${passed} / FAIL ${tests.length - passed}`);
  if (passed !== tests.length) process.exitCode = 1;
})();
