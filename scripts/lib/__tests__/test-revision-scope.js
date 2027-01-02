'use strict';

/**
 * 差し戻しの再生成範囲（R1〜R6）のテスト。
 *   node scripts/lib/__tests__/test-revision-scope.js
 *
 * 本物の AI・ネットワーク・API キーは使わない（content-model の関数を差し替える）。
 */

const path = require('path');
const ROOT = path.join(__dirname, '..', '..', '..');
const {
  classifyRevision, splitRevisionPoints, matchesOutsideQuotes, isExplicitFullRewrite,
} = require(path.join(ROOT, 'scripts/lib/revision-classifier'));
const partial = require(path.join(ROOT, 'scripts/lib/partial-revise'));
const CM = require(path.join(ROOT, 'scripts/lib/content-model'));
const G = require(path.join(ROOT, 'scripts/generate-draft'));

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { console.log(`  ✓ ${label}`); passed++; }
  else      { console.error(`  ✗ ${label}`); failed++; }
}

const COMMENT_872 = `「1,000万円という1本の線です。」→「1,000万円を超えるか超えないかです。」に変更して。
「税込売上1,100万円だった場合の試算です。売上税額は、1,100万円に110分の100を掛けて課税標準額を算出し、これに7.8%を掛けて計算します。」→「税込売上1,100万円だった場合の試算です。」に変更して。`;

const COMMENT_820 = `「ECモールや自社サイトで」→「AmazonやECモール、自社サイトで」に変えて。
「売上税額1,000,000円、輸入に係る消費税額600,000円」→「売上税額100万円、輸入に係る消費税額60万円」に変えて。
「1,000,000」→「100万」、「800,000」→「80万」、「600,000」→「60万」、「200,000」→「20万」、「400,000」→「40万」にそれぞれ変えて。`;

const KEEP = partial.KEEP_UNCHANGED_RULE;
const QUALITY_SENTENCE = '指摘されていない部分の品質も記事タイプの必須要素チェックリストに照らして改善すること';

const DISCLAIMER = '本記事は情報提供を目的として作成しており、特定の税務判断を推奨するものではありません。実際の税務処理・申告については、税理士等の専門家にご相談ください。個別事情によって結論が異なる場合があります。';

function makeArticle(body) {
  return `---
title: "試験用の記事タイトル"
summary: "試験用の要約です。"
review_status: "needs_revision"
review_comment: "確認してください"
updated_at: "2026-10-01T00:00:00.000Z"
---

${body}
`;
}

function standardBody() {
  return `## 消費税の課税事業者の判定

1,000万円という1本の線です。課税事業者になるかを確認します。

## 課税標準額の計算

税込売上1,100万円だった場合の試算です。売上税額は、1,100万円に110分の100を掛けて課税標準額を算出し、これに7.8%を掛けて計算します。

## 課税対象となる売上の説明

課税対象となる売上を限定して説明します。

## まとめ

制度の内容を確認しました。

---

${DISCLAIMER}`;
}

function paddedComment(length) {
  const base = '語尾をやわらかくしてください。';
  return base.repeat(Math.ceil(length / base.length)).slice(0, length);
}

const originalGenerateSimple = CM.generateSimple;
const originalGenerateContent = CM.generateContent;

async function withFakeModel(responder, run) {
  const requests = [];
  CM.generateSimple = async (request, options) => {
    requests.push({ request, options });
    const answer = await responder(request, options, requests.length);
    return typeof answer === 'string' ? { text: answer, stopReason: 'end_turn' } : answer;
  };
  try {
    return await run(requests);
  } finally {
    CM.generateSimple = originalGenerateSimple;
    CM.generateContent = originalGenerateContent;
  }
}

async function test(name, run) {
  console.log(`\n=== ${name} ===`);
  try {
    await run();
  } catch (error) {
    failed++;
    console.error(`  ✗ 例外: ${error && error.stack || error}`);
  }
}

(async () => {
  // ── 1. #872 / #820 は targeted、番号付きの経路に入らない ─────────
  await test('1 #872 と #820 は factual_correction / targeted', () => {
    for (const [label, comment] of [['#872', COMMENT_872], ['#820', COMMENT_820]]) {
      const r = classifyRevision(comment);
      assert(r.type === 'factual_correction', `${label}: type=factual_correction（実際: ${r.type}）`);
      assert(r.scope === 'targeted', `${label}: scope=targeted（実際: ${r.scope}）`);
      assert(r.type !== 'full_regenerate', `${label}: full_regenerate にしない`);
      assert(splitRevisionPoints(comment).points.length === 0,
        `${label}: splitRevisionPoints の points は 0 件（実際: ${splitRevisionPoints(comment).points.length}）`);
    }
  });

  // ── 2. 長さだけでは全文書き直しにしない ────────────────────────
  await test('2 長さだけでは full にしない（119/120/121/300/1000字・400字超の置換列挙）', () => {
    for (const n of [119, 120, 121, 300, 1000]) {
      const text = paddedComment(n);
      const normalized = text.replace(/\s+/g, ' ').trim();
      assert(normalized.length === n, `${n}字のコメントを用意（実際: ${normalized.length}）`);
      const r = classifyRevision(text);
      assert(r.type === 'factual_correction' && r.scope === 'targeted',
        `${n}字: factual_correction / targeted（実際: ${r.type}/${r.scope}）`);
    }
    const lines = Array.from({ length: 7 }, (_, i) =>
      `「変更前の長い文章その${i + 1}で、記事の説明をここに書いています。」→「変更後の長い文章その${i + 1}で、記事の説明をここに書いています。」に変更して。`);
    const longReplace = lines.join('\n');
    assert(longReplace.length > 400, `置き換え列挙が 400 字超（実際: ${longReplace.length}）`);
    const r = classifyRevision(longReplace);
    assert(r.type === 'factual_correction' && r.scope === 'targeted',
      `置き換え 5 行以上の 400 字超: targeted（実際: ${r.type}/${r.scope}）`);
  });

  // ── 3. 明示の全文書き直しは今と同じ full ─────────────────────────
  await test('3 明示の全文書き直しは full_regenerate / full・isExplicitFullRewrite=true', () => {
    const explicit = [
      '全体的に書き直してください',
      '一から作り直してください',
      '構成を見直してください',
      '別のテーマで書いてください',
      '根本的に見直してください',
      'ターゲットを美容室オーナーに絞ってください',
      '読者を「個人事業主全般」に広げてください',
      '広く「個人事業主」向けに書き直してください',
      '「A社の例」→「B社の例」に変更して。そのうえで全体的に書き直してください。',
    ];
    for (const comment of explicit) {
      const r = classifyRevision(comment);
      assert(r.type === 'full_regenerate' && r.scope === 'full',
        `full_regenerate/full: ${comment.slice(0, 24)}…（実際: ${r.type}/${r.scope}）`);
      assert(String(r.reason || '').startsWith('パターン一致:'),
        `reason がパターン一致で始まる: ${comment.slice(0, 24)}…（実際: ${r.reason}）`);
      assert(isExplicitFullRewrite(r) === true, `isExplicitFullRewrite=true: ${comment.slice(0, 24)}…`);
    }
    const filler = '語尾をやわらかくしてください。'.repeat(12);
    const pairs = [[0, 1], [2, 3], [4, 6], [7, 8]];
    for (const [a, b] of pairs) {
      const long = `${explicit[a]}。${explicit[b]}。${filler}`;
      assert(long.length >= 200, `長い明示コメントが 200 字以上（実際: ${long.length}）`);
      const r = classifyRevision(long);
      assert(r.type === 'full_regenerate' && r.scope === 'full',
        `長い例も full_regenerate/full（実際: ${r.type}/${r.scope}）`);
      assert(String(r.reason || '').startsWith('パターン一致:'),
        `長い例の reason もパターン一致（実際: ${r.reason}）`);
      assert(isExplicitFullRewrite(r) === true, '長い例も isExplicitFullRewrite=true');
    }
  });

  // ── 4. 引用の中だけの明示ルールは数えない ───────────────────────
  await test('4 引用の中だけの明示ルールは targeted・matchesOutsideQuotes', () => {
    const comments = [
      '「一般的に法人の場合は決算期を自由に選べます。」→「法人の場合は決算期を自由に選べます。」に変更して。',
      '「根本的に見直す必要はありません。」→「大きく見直す必要はありません。」に変えて。',
      '『構成を変えると分かりやすくなります。』→『順番を変えると分かりやすくなります。』に変更して。',
    ];
    for (const comment of comments) {
      const r = classifyRevision(comment);
      assert(r.type === 'factual_correction' && r.scope === 'targeted',
        `引用内のみ: targeted（実際: ${r.type}/${r.scope}）`);
      assert(isExplicitFullRewrite(r) === false, '引用内のみ: isExplicitFullRewrite=false');
    }

    assert(matchesOutsideQuotes(/一般的に[\s\S]{0,20}法人/, '「一般的に法人の場合は」') === false,
      '引用の中だけの一致は false');
    assert(matchesOutsideQuotes(/一般的に[\s\S]{0,20}法人/, '一般的に「法人」の場合') === true,
      '引用の外にかかる一致は true');
    assert(matchesOutsideQuotes(/構成を変え/, '「構成を変え」ではなく構成を変える') === true,
      '同じ語が引用の中と外の両方にあれば true');

    const re = /全体的に/g;
    re.lastIndex = 5;
    assert(matchesOutsideQuotes(re, '全体的に書き直してください') === true, 'g 付き正規表現でも判定できる');
    assert(re.lastIndex === 5, `渡した正規表現の lastIndex が変わらない（実際: ${re.lastIndex}）`);
    assert(re.flags === 'g', `渡した正規表現のフラグが変わらない（実際: ${re.flags}）`);
  });

  // ── 5. isExplicitFullRewrite が false になるもの ────────────────
  await test('5 isExplicitFullRewrite は対象外で false', () => {
    const targeted = classifyRevision('語尾をやわらかくしてください。');
    assert(targeted.scope === 'targeted' && isExplicitFullRewrite(targeted) === false,
      'デフォルトの targeted は false');
    const titleOnly = classifyRevision('タイトルを「新案」に変更して。');
    assert(titleOnly.type === 'title_only' && isExplicitFullRewrite(titleOnly) === false,
      'title_only は false');
    const section = classifyRevision('「確認事項」の章を直してください。');
    assert(section.scope === 'section' && isExplicitFullRewrite(section) === false,
      'section 系は false');
    const deny = classifyRevision('このテーマは今後書かないでください');
    assert(deny.denySuppression === true && isExplicitFullRewrite(deny) === false,
      '禁止意図（denySuppression）は false');
    const multi = { type: 'multi_point', scope: 'targeted', reason: '複数の指摘を段ごとに修正', denySuppression: false };
    assert(isExplicitFullRewrite(multi) === false, 'multi_point は false');
    assert(isExplicitFullRewrite(null) === false, 'null は false');
    assert(isExplicitFullRewrite({ type: 'full_regenerate', reason: 'パターン一致: /x/', denySuppression: true }) === false,
      'パターン一致でも denySuppression なら false');
  });

  // ── 6. targeted プロンプトの文言 ────────────────────────────────
  await test('6 targeted / section のプロンプトに KEEP_UNCHANGED_RULE がある', () => {
    assert(KEEP === '差し戻しコメントで指摘された箇所以外は、一字一句変えずに元の文章のまま残すこと（言い回しの改善・表現の統一・補足の追加・削除・並べ替えもしない）。',
      'KEEP_UNCHANGED_RULE の文言が仕様どおり');
    const meta = { title: '試験用の記事タイトル', summary: '試験用の要約です。' };
    const body = standardBody();
    const p1 = partial.buildTargetedPrompt(meta, COMMENT_872, body, '');
    const text1 = `${p1.system}\n${p1.user}`;
    assert(text1.includes(KEEP), 'buildTargetedPrompt に KEEP_UNCHANGED_RULE がある');
    assert(!text1.includes('指摘されていない部分の品質も'), 'buildTargetedPrompt に「指摘されていない部分の品質も」が無い');
    assert(!text1.includes('チェックリストに照らして改善'), 'buildTargetedPrompt に「チェックリストに照らして改善」が無い');
    assert(text1.includes(COMMENT_872), '#872 のコメント全文がそのまま入る');
    assert(text1.includes(body), '本文全文がそのまま入る');

    const p2 = partial.buildTargetedPromptRetry(meta, COMMENT_872, body, 10, body.length, '');
    const text2 = `${p2.system}\n${p2.user}`;
    assert(text2.includes(KEEP), 'buildTargetedPromptRetry に KEEP_UNCHANGED_RULE がある');
    assert(!text2.includes('指摘されていない部分の品質も'), 'buildTargetedPromptRetry に「指摘されていない部分の品質も」が無い');
    assert(!text2.includes('チェックリストに照らして改善'), 'buildTargetedPromptRetry に「チェックリストに照らして改善」が無い');
    assert(text2.includes(COMMENT_872), 'retry にも #872 のコメント全文が入る');
    assert(text2.includes(body), 'retry にも本文全文が入る');

    const ps = partial.buildSectionPrompt(meta, '確認事項を直してください。',
      { heading: '確認事項', body: '本文です。' }, { type: 'factual_correction' }, '');
    assert(`${ps.system}\n${ps.user}`.includes(KEEP), 'buildSectionPrompt（差し替え）に KEEP_UNCHANGED_RULE がある');
  });

  // ── 7. regenerateTargeted は指摘箇所だけ直す ────────────────────
  await test('7 regenerateTargeted（#872）: maxTokens 12000・2 か所だけ置換・1 回呼び出し・draft', async () => {
    const body = standardBody();
    const article = makeArticle(body);
    const old1 = '1,000万円という1本の線です。';
    const new1 = '1,000万円を超えるか超えないかです。';
    const old2 = '税込売上1,100万円だった場合の試算です。売上税額は、1,100万円に110分の100を掛けて課税標準額を算出し、これに7.8%を掛けて計算します。';
    const new2 = '税込売上1,100万円だった場合の試算です。';
    const revisedBody = body.replace(old1, new1).replace(old2, new2);

    await withFakeModel(() => revisedBody, async requests => {
      const result = await G.regenerateTargeted(article, COMMENT_872, {
        sourceBlocks: { combined: '', figures: [] },
      });
      assert(requests.length === 1, `呼び出しは 1 回（実際: ${requests.length}）`);
      const { request, options } = requests[0];
      assert(options && options.maxTokens === 12000, `本文の maxTokens が 12000（実際: ${options && options.maxTokens}）`);
      const prompt = `${request.system}\n${request.user}`;
      assert(prompt.includes(KEEP), 'system と user に KEEP_UNCHANGED_RULE がある');
      assert(!prompt.includes(QUALITY_SENTENCE), '「改善すること」の一文が無い');
      assert(!prompt.includes('チェックリストに照らして改善'), 'チェックリストに照らして改善が無い');
      const parsed = G.parseFrontmatter(result);
      assert(parsed.body.trim() === revisedBody.trim(), '2 か所以外は元の本文と同じ');
      assert(parsed.meta.review_status === 'draft', `review_status=draft（実際: ${parsed.meta.review_status}）`);
      assert(parsed.meta.title === '試験用の記事タイトル', 'タイトルは元のまま');
      assert(parsed.meta.summary === '試験用の要約です。', '要約は元のまま');
    });
  });

  // ── 8. 全文書き直しの system プロンプト ──────────────────────────
  await test('8 regenerateWithContentModel の explicitFullRewrite による文言の切替', async () => {
    const article = makeArticle(standardBody());
    await withFakeModel(() => article, async requests => {
      const systemOf = async (...args) => {
        requests.length = 0;
        await G.regenerateWithContentModel(article, '確認してください', ...args);
        const found = requests.find(r => r.request.system && r.request.system.includes('差し戻し再生成の注意'));
        assert(Boolean(found), '差し戻し再生成の注意を含む呼び出しがある');
        return found ? found.request.system : '';
      };
      const defaultSystem = await systemOf();
      assert(!defaultSystem.includes(QUALITY_SENTENCE), 'オプション無し: 改善することの一文が無い');
      assert(defaultSystem.includes(KEEP), 'オプション無し: KEEP_UNCHANGED_RULE がある');
      const falseSystem = await systemOf({ explicitFullRewrite: false });
      assert(!falseSystem.includes(QUALITY_SENTENCE), 'explicitFullRewrite=false: 改善することの一文が無い');
      assert(falseSystem.includes(KEEP), 'explicitFullRewrite=false: KEEP_UNCHANGED_RULE がある');
      const trueSystem = await systemOf({ explicitFullRewrite: true });
      assert(trueSystem.includes(QUALITY_SENTENCE), 'explicitFullRewrite=true: 改善することの一文がある');
      assert(!trueSystem.includes(KEEP), 'explicitFullRewrite=true: KEEP_UNCHANGED_RULE には置き換えない');
    });
  });

  // ── 9. タイトル・要約の更新は引用の外の語だけで判断する ──────────
  await test('9 引用の中の「対象」「限定」ではタイトル・要約を更新しない', async () => {
    const article = makeArticle(standardBody());
    const quotedComment = '「課税対象となる売上を限定して説明します。」→「課税売上を説明します。」に変更して。';
    await withFakeModel((request) => {
      if (request.user.includes('JSON形式で {"title"')) {
        return JSON.stringify({ title: '更新後のタイトル', summary: '更新後の要約です。' });
      }
      return G.parseFrontmatter(article).body;
    }, async requests => {
      const result = await G.regenerateTargeted(article, quotedComment, {
        sourceBlocks: { combined: '', figures: [] },
      });
      assert(requests.length === 1, `引用内だけなら呼び出しは 1 回（実際: ${requests.length}）`);
      const parsed = G.parseFrontmatter(result);
      assert(parsed.meta.title === '試験用の記事タイトル', 'タイトルは元のまま');
      assert(parsed.meta.summary === '試験用の要約です。', '要約は元のまま');
    });

    const outsideComment = `${quotedComment}\nタイトルも合わせて直して。`;
    await withFakeModel((request) => {
      if (request.user.includes('JSON形式で {"title"')) {
        return JSON.stringify({ title: '更新後のタイトル', summary: '更新後の要約です。' });
      }
      return G.parseFrontmatter(article).body;
    }, async requests => {
      await G.regenerateTargeted(article, outsideComment, {
        sourceBlocks: { combined: '', figures: [] },
      });
      assert(requests.length === 2, `引用の外にタイトル指示があれば 2 回呼ぶ（実際: ${requests.length}）`);
      assert(requests[1].request.user.includes('JSON形式で {"title"'), '2 回目はタイトル・要約の更新');
    });
  });

  // ── 10. 短縮の安全装置は今のまま ─────────────────────────────────
  await test('10 isBodyShrinkageSuspicious と 2 回失敗時の警告は今のまま', async () => {
    const longBody = '## 章1\n本文です。'.repeat(50);
    const gSame = partial.isBodyShrinkageSuspicious(longBody, longBody);
    assert(gSame.suspicious === false, '元と同じ長さは false');
    const gShort = partial.isBodyShrinkageSuspicious(longBody, longBody.slice(0, Math.floor(longBody.length * 0.59)));
    assert(gShort.suspicious === true, '60% 未満は suspicious=true');
    const orig4 = '## 1\nA\n## 2\nB\n## 3\nC\n## 4\nD';
    const new1 = '## 1\n' + 'あれこれ書く。'.repeat(20);
    const gH2 = partial.isBodyShrinkageSuspicious(orig4, new1);
    assert(gH2.suspicious === true, 'h2 半減未満は suspicious=true');

    const body = standardBody();
    const article = makeArticle(body);
    const shortBody = body.slice(0, Math.floor(body.length * 0.3));
    await withFakeModel(() => shortBody, async requests => {
      const result = await G.regenerateTargeted(article, COMMENT_872, {
        sourceBlocks: { combined: '', figures: [] },
      });
      assert(requests.length === 2, `2 回呼ばれる（実際: ${requests.length}）`);
      const parsed = G.parseFrontmatter(result);
      assert(parsed.body.trim() === body.trim(), '結果の本文は元の本文のまま');
      assert(parsed.meta.review_status === 'needs_revision', `review_status=needs_revision（実際: ${parsed.meta.review_status}）`);
      assert(String(parsed.meta.review_comment).includes('自動再生成の警告'), 'review_comment に自動再生成の警告が入る');
    });
  });

  // ── 11. 番号付きの経路 ───────────────────────────────────────────
  await test('11 番号付きの経路: 全文書き直しは fallback・長い指摘は targeted の段', () => {
    const tableBody = `${standardBody()}

## 比較表

| 項目 | 内容 |
|---|---|
| 売上 | 1,000万円 |`;
    const { sections } = partial.splitSections(tableBody);
    const fallbackSplit = splitRevisionPoints('1. 表を直してください\n2. 全体的に書き直してください');
    const fallbackPlan = partial.planRevisionSteps(fallbackSplit, sections);
    assert(fallbackPlan.fallback === true, '1. 表 2. 全体的に書き直してください は fallback=true');

    const longPoint = `2. 「変更前の文章です」を「変更後の文章です」に直してください。${'確認する資料の記載を根拠にしてください。'.repeat(8)}`;
    assert(longPoint.length > 120, '長い指摘が 120 字超');
    const single = classifyRevision(longPoint);
    assert(single.type === 'factual_correction' && single.scope === 'targeted',
      `単独の分類も targeted（実際: ${single.type}/${single.scope}）`);
    const plan = partial.planRevisionSteps(splitRevisionPoints(`1. 表を直してください\n${longPoint}`), sections);
    assert(plan.fallback === false, '長い番号付きの指摘は fallback=false');
    const targeted = plan.steps.find(step => step.kind === 'targeted');
    assert(Boolean(targeted), 'targeted の段がある');
    assert(targeted && targeted.points.includes(2), '長い指摘は targeted の段に入る');
    assert(targeted && targeted.classification.type === 'factual_correction' && targeted.classification.scope === 'targeted',
      'targeted の段の分類は targeted');
  });

  console.log(`\n=== 結果 ===\nPASS: ${passed} / FAIL: ${failed}`);
  process.exit(failed === 0 ? 0 : 1);
})();
