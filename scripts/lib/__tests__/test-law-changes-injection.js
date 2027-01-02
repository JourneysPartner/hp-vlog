'use strict';

/**
 * 改正論点の注入条件のテスト。
 *   node scripts/lib/__tests__/test-law-changes-injection.js
 *
 * 2026-08-18: 改正論点は topic.freshness_sensitive が真のトピックにしか
 * 渡していなかったが、フラグが立っているのは 1,800 件中 10 件（1%）だけで、
 * 99% のトピックではこの経路が機能していなかった。
 * 新セグメント由来のトピックは既定 false のため、新しく増えたテーマほど
 * 改正情報が届かないという逆の挙動になっていた。
 * フラグ判定を廃止し、税目・ペルソナの一致だけで渡す。
 */

const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..', '..');

const { CHANGES, getChangesForTopic, formatChangesForPrompt } =
  require(path.join(ROOT, 'scripts/lib/tax-law-changes'));

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { console.log(`  ✓ ${label}`); passed++; }
  else      { console.error(`  ✗ ${label}`); failed++; }
}

// ── 1. フラグが無くても改正論点が返る ─────────────────────────
console.log('\n=== Test 1: freshness_sensitive が無くても返る ===');
{
  // 実際に取りこぼしていたトピック形（新セグメント由来。フラグ指定なし）
  const noFlag = { tax_domain: 'invoice_system', persona: 'beauty_salon_owner' };
  assert(noFlag.freshness_sensitive === undefined, '前提: フラグは未設定');
  const got = getChangesForTopic(noFlag, 2);
  assert(got.length > 0, `フラグ無しでも改正論点が返る（${got.length} 件）`);

  // フラグの有無で結果が変わらないこと（getChangesForTopic はフラグを見ない）
  const withFlag = { ...noFlag, freshness_sensitive: true };
  assert(getChangesForTopic(withFlag, 2).length === got.length,
    'フラグの有無で結果が変わらない');
  const falseFlag = { ...noFlag, freshness_sensitive: false };
  assert(getChangesForTopic(falseFlag, 2).length === got.length,
    'フラグが false でも同じ結果');
}

// ── 2. 絞り込みは効いている（無関係な改正は返さない）──────────
console.log('\n=== Test 2: 税目・ペルソナで絞り込む ===');
{
  const inv = getChangesForTopic({ tax_domain: 'invoice_system', persona: 'beauty_salon_owner' }, 5);
  assert(inv.every(c => c.tax_domain === 'invoice_system'), '税目が一致するものだけ');

  const inh = getChangesForTopic({ tax_domain: 'inheritance_tax', persona: 'inheritance_client' }, 5);
  assert(inh.every(c => c.tax_domain === 'inheritance_tax'), '相続は相続の改正だけ');
  assert(!inh.some(c => c.tax_domain === 'invoice_system'), '相続にインボイスの改正は混ざらない');

  // ペルソナが一致しなければ返らない
  const wrongPersona = getChangesForTopic(
    { tax_domain: 'inheritance_tax', persona: 'beauty_salon_owner' }, 5);
  assert(wrongPersona.length === 0, 'ペルソナが一致しなければ返らない');

  // 上限が効く
  assert(getChangesForTopic({ tax_domain: 'inheritance_tax', persona: 'inheritance_client' }, 1).length <= 1,
    'limit=1 で1件まで');
}

// ── 3. 期限切れ・参考のみは返さない ────────────────────────────
console.log('\n=== Test 3: expired / historical_reference は返さない ===');
{
  const expired = CHANGES.filter(c => c.status === 'expired');
  assert(expired.length > 0, '前提: expired のエントリが存在する（定額減税など）');
  for (const c of expired) {
    const got = getChangesForTopic({ tax_domain: c.tax_domain, persona: c.personas[0] }, 5);
    assert(!got.some(x => x.key === c.key), `expired は返らない: ${c.title.slice(0, 24)}`);
  }
  for (const c of CHANGES.filter(x => x.status === 'historical_reference')) {
    const got = getChangesForTopic({ tax_domain: c.tax_domain, persona: c.personas[0] }, 5);
    assert(!got.some(x => x.key === c.key), `historical_reference は返らない: ${c.title.slice(0, 24)}`);
  }
}

// ── 4. プロンプト用の整形 ──────────────────────────────────────
console.log('\n=== Test 4: 整形 ===');
{
  const got = getChangesForTopic({ tax_domain: 'invoice_system', persona: 'beauty_salon_owner' }, 2);
  const text = formatChangesForPrompt(got);
  assert(text.length > 0, 'テキストが組まれる');
  assert(/根拠:/.test(text), '根拠URLが含まれる');
  assert(formatChangesForPrompt([]) === '', '空配列なら空文字');
  assert(formatChangesForPrompt(null) === '', 'null なら空文字');
}

// ── 5. 呼び出し側からフラグ判定が消えている ────────────────────
console.log('\n=== Test 5: 呼び出し側 ===');
{
  const src = fs.readFileSync(path.join(ROOT, 'scripts/generate-draft.js'), 'utf8');
  assert(!/freshness_sensitive\s*\?/.test(src),
    'freshness_sensitive による三項演算子のゲートが残っていない');
  assert(/const lawChanges = getChangesForTopic\(topic, 2\);/.test(src),
    '通常生成はフラグ無しで呼ぶ');
  assert(/const changes = getChangesForTopic\(topicLike, 2\);/.test(src),
    '差し戻し再生成でも呼ぶ');
  assert(/LAW_CHANGES_HEADING/.test(src), '見出しは定数で共有している');
  // 見出しの二重定義が無いこと（文言のズレ防止）
  assert((src.match(/近年の改正・制度変更で参考になる論点/g) || []).length === 1,
    '見出し文言は1箇所だけ（通常生成と再生成で共有）');
  assert(/\$\{changesBlock\}/.test(src), '再生成の combined に改正ブロックが入る');
}

// -- 6. 新セグメントのペルソナでも届く --------------------------------
// 2026-08-18: 新セグメント（youtuber / content_seller / construction_solo /
// retail_store / wholesale）のペルソナ名が改正カタログの語彙と全く重なって
// おらず、フラグを外しても改正論点が1件も渡らなかった。
// 未知のペルソナのときは tax_domain だけで照合する。
console.log('');
console.log('=== Test 6: 新セグメントのペルソナ ===');
{
  const NEW_SEGMENT_PERSONAS = ['youtuber', 'content_seller', 'construction_solo',
    'retail_store', 'wholesale'];
  for (const persona of NEW_SEGMENT_PERSONAS) {
    const got = getChangesForTopic({ tax_domain: 'invoice_system', persona }, 2);
    assert(got.length > 0, `${persona}: インボイスの改正が届く（${got.length} 件）`);
    assert(got.every(c => c.tax_domain === 'invoice_system'),
      `${persona}: 税目は一致している`);
  }

  // 今日実際に取りこぼした形
  const game = { tax_domain: 'bookkeeping_expenses', persona: 'youtuber' };
  assert(getChangesForTopic(game, 2).length > 0,
    '減価償却記事（youtuber × 帳簿経費）に改正論点が届く');

  // 未知ペルソナでも税目が違えば返らない（無条件に何でも渡すわけではない）
  const wrongDomain = getChangesForTopic({ tax_domain: 'inheritance_tax', persona: 'youtuber' }, 5);
  assert(wrongDomain.every(c => c.tax_domain === 'inheritance_tax'),
    '未知ペルソナでも税目の絞り込みは効く');
  // 期限切れ（定額減税）が混ざらないこと。
  // 令和8年度改正の登録で income_tax にも現役の改正が入ったため、
  // 件数ではなく「expired が返らない」ことで判定する。
  const incomeTax = getChangesForTopic({ tax_domain: 'income_tax', persona: 'youtuber' }, 5);
  assert(incomeTax.every(c => c.status !== 'expired'),
    '期限切れ（定額減税）は返らない');
  assert(!incomeTax.some(c => /定額減税/.test(c.title)),
    '定額減税が混ざらない');

  // 既知ペルソナの厳格な照合は維持される（従来の挙動を壊さない）
  assert(getChangesForTopic({ tax_domain: 'inheritance_tax', persona: 'beauty_salon_owner' }, 5).length === 0,
    '既知ペルソナは従来どおり厳格に照合される');
}

// -- 7. 令和8年度税制改正の一括登録 -----------------------------------
// 2026-08-20: 大綱と国税庁の改正の概要から、当ブログが扱う領域の項目を登録した。
console.log('');
console.log('=== Test 7: 令和8年度税制改正の登録 ===');
{
  const byKey = Object.fromEntries(CHANGES.map(c => [c.key, c]));
  const EXPECTED = [
    'r8_basic_deduction_and_dependent_threshold',
    'r8_employment_income_deduction',
    'r8_small_depreciable_assets',
    'r8_invoice_30pct_special',
    'r8_education_fund_gift_end',
  ];
  for (const k of EXPECTED) {
    assert(!!byKey[k], `登録されている: ${k}`);
  }

  // 扶養の所得ライン（公開済み記事が古い数値を書いていた論点）
  const dep = byKey.r8_basic_deduction_and_dependent_threshold;
  assert(/62万円以下（現行：58万円以下）/.test(dep.summary), '大綱の原文（62万円以下）を持っている');
  assert(/令和8年分以後/.test(dep.summary), '適用年分が入っている');
  assert(/推測で書かないこと/.test(dep.summary), '配偶者特別控除は推測で書かない注意がある');
  assert(dep.tax_domain === 'income_tax', '税目は所得税');

  // 少額減価償却資産
  const dep2 = byKey.r8_small_depreciable_assets;
  assert(/40万円未満/.test(dep2.summary) && /取得等をする日/.test(dep2.summary),
    '40万円未満と取得等の日での判定');
  assert(/令和7年4月1日現在法令等のまま/.test(dep2.summary),
    'タックスアンサーが未反映である注意');

  // 教育資金の一括贈与は期限つき
  const edu = byKey.r8_education_fund_gift_end;
  assert(edu.valid_to === '2027-03-31', '教育資金は制度終了(2026-03-31)の1年後まで警告を維持');
  assert(edu.tax_domain === 'inheritance_tax', '税目は相続税');

  // 実際にトピックへ届くこと
  assert(getChangesForTopic({ tax_domain: 'income_tax', persona: 'youtuber' }, 3)
    .some(c => c.key === 'r8_basic_deduction_and_dependent_threshold'),
    '所得税の記事に扶養の所得ラインが届く');
  assert(getChangesForTopic({ tax_domain: 'bookkeeping_expenses', persona: 'construction_solo' }, 3)
    .some(c => c.key === 'r8_small_depreciable_assets'),
    '帳簿経費の記事に少額減価償却が届く');
  assert(getChangesForTopic({ tax_domain: 'inheritance_tax', persona: 'inheritance_client' }, 5)
    .every(c => c.tax_domain === 'inheritance_tax'),
    '相続の記事には相続の改正だけ');
}

// -- 8. 飲食料品の消費税率引下げ（令和8年法律第102号）------------------
// 2026-11-09: 立案中の法律案を1件登録した。2026-12-14 に成立（令和8年法律第102号）したため、
// 2027-01-02 に成立後の条文をもとにエントリを書き換えた。status は active のまま、
// valid_to は1%の引下げ期間の終了日（令和11年3月31日）。
console.log('');
console.log('=== Test 8: 飲食料品の消費税率引下げ（令和8年法律第102号）===');
{
  const KEY = 'food_rate_cut_2027_bill';

  // personas は一覧に既にある名前だけを使う（KNOWN_PERSONAS を増やさない）。
  const personasUnion = new Set(CHANGES.flatMap(c => c.personas || []));
  const EXPECTED_KNOWN = [
    'beauty_salon_owner', 'domestic_ec_seller', 'ebay_export_seller',
    'influencer_creator', 'inheritance_client', 'reseller_marketplace_seller',
  ];
  assert(JSON.stringify([...personasUnion].sort()) === JSON.stringify(EXPECTED_KNOWN),
    'KNOWN_PERSONAS に相当する集合は足す前と同じ');
  assert(!personasUnion.has('retail_store'), 'retail_store は既知ペルソナに加わっていない');
  assert(!personasUnion.has('wholesale'), 'wholesale は既知ペルソナに加わっていない');

  const byKey = Object.fromEntries(CHANGES.map(c => [c.key, c]));
  const food = byKey[KEY];
  assert(!!food, `登録されている: ${KEY}`);
  assert(food.status === 'active', 'status は active');
  assert(food.valid_to === '2029-03-31', 'valid_to は令和11年3月31日');
  assert(food.tax_domain === 'consumption_tax', '税目は消費税');
  assert(JSON.stringify(food.personas) === JSON.stringify(['domestic_ec_seller', 'reseller_marketplace_seller']),
    'personas は既存の2つだけ');

  // 未知ペルソナ（retail_store / wholesale）は税目だけで照合される
  for (const persona of ['retail_store', 'wholesale']) {
    const got = getChangesForTopic({ tax_domain: 'consumption_tax', persona }, 2);
    assert(got.some(c => c.key === KEY), `${persona}: 消費税の記事に届く`);
  }

  // 既知ペルソナでも personas に含まれていれば届く
  const ec = getChangesForTopic({ tax_domain: 'consumption_tax', persona: 'domestic_ec_seller' }, 2);
  assert(ec.some(c => c.key === KEY), 'domestic_ec_seller: 消費税の記事に届く');

  // 既知ペルソナで personas に無ければ届かない
  const salon = getChangesForTopic({ tax_domain: 'consumption_tax', persona: 'beauty_salon_owner' }, 5);
  assert(!salon.some(c => c.key === KEY), 'beauty_salon_owner には届かない');

  // インボイスの既存2件の並びは変わらない（未知ペルソナは税目だけで照合）
  const NOW = new Date('2026-11-09');
  const inv = getChangesForTopic({ tax_domain: 'invoice_system', persona: 'retail_store' }, 2, NOW);
  assert(JSON.stringify(inv.map(c => c.key)) ===
    JSON.stringify(['r8_invoice_30pct_special', 'invoice_transitional_measures']),
    'インボイス（retail_store）の結果は足す前と同じ2件');

  // valid_to を過ぎたら返らない
  const later = getChangesForTopic(
    { tax_domain: 'consumption_tax', persona: 'domestic_ec_seller' }, 2, new Date('2029-04-01'));
  assert(!later.some(c => c.key === KEY), 'valid_to を過ぎると返らない');

  // 成立後の文言が注入される（日付・ペルソナごと）
  const ENACTED_STRINGS = [
    '令和8年法律第102号',
    '令和8年12月14日に成立',
    '施行は令和9年4月1日',
    '成立済みの法律として書く',
    '令和9年3月31日までは8%',
    '令和9年4月1日から令和11年3月31日までは1%',
    '令和11年4月1日以後は8%に戻る',
    '消費税率0.78%',
    '保税地域から引き取る飲食料品',
    '届出の特例（同法3条）は公布の日から',
    '不特定多数の者に定期的に継続して供給する契約',
    '「飲食料品特例」',
    '登録希望日から課税事業者になることもできる',
    '令和9年3月17日までに出す',
    '①だけが課税事業者になる方法だと書かないこと',
    '終了時（令和11年4月1日）にはこのような経過的な取扱いは無く',
    '契約の締結日などにかかわらず8%になる',
    '個人事業者の令和9年分・令和10年分には使えない',
    '直前の課税期間が令和9年3月31日以前に開始したものに限る',
    '令和8年12月31日までに結んだ定期供給契約',
  ];
  for (const date of ['2027-01-04', '2027-04-01', '2029-03-31']) {
    for (const persona of ['domestic_ec_seller', 'retail_store']) {
      const result = getChangesForTopic(
        { tax_domain: 'consumption_tax', persona }, 2, new Date(date));
      assert(result.some(c => c.key === KEY), `${date} / ${persona}: ${KEY} が返る`);
      const text = formatChangesForPrompt(result);
      for (const s of ENACTED_STRINGS) {
        assert(text.includes(s), `${date} / ${persona}: 整形に「${s}」が入る`);
      }
    }
  }

  // 法律案の段階の文言は注入されない
  const BILL_WORDING = /法律案|審議中|成立すれば|成立した場合|成立前|未成立|可決|予定|参議院|衆議院|国会/;
  assert(!BILL_WORDING.test(food.title), 'title に法律案段階の文言が無い');
  assert(!BILL_WORDING.test(food.summary), 'summary に法律案段階の文言が無い');
  assert(!food.summary.includes('1月1日前'), 'summary に「1月1日前」が無い（令和8年12月31日までと書く）');
  for (const date of ['2027-01-04', '2027-04-01', '2029-03-31']) {
    for (const persona of ['domestic_ec_seller', 'retail_store']) {
      // このエントリだけを整形して確かめる（別の消費税の法律案のエントリが増えても落ちないように）
      const onlyFood = getChangesForTopic(
        { tax_domain: 'consumption_tax', persona }, 2, new Date(date)).filter(c => c.key === KEY);
      assert(onlyFood.length === 1, `${date} / ${persona}: ${KEY} だけを取り出せる`);
      const text = formatChangesForPrompt(onlyFood);
      assert(!BILL_WORDING.test(text), `${date} / ${persona}: 整形に法律案段階の文言が無い`);
    }
  }

  // 記事が参照する key が引き続き解決できる
  const { materialId, resolveMaterial } = require(path.join(ROOT, 'scripts/lib/writer-materials'));
  assert(materialId({ kind: 'change', key: KEY }) === 'change:food_rate_cut_2027_bill',
    'materialId が change:food_rate_cut_2027_bill になる');
  const resolved = resolveMaterial('change:food_rate_cut_2027_bill');
  assert(resolved !== null, 'resolveMaterial が null でない');
  assert(resolved && resolved.kind === 'change', 'kind は change');
  assert(resolved && resolved.title === food.title, 'title は food.title と同じ');
  assert(resolved && resolved.url === food.reference, 'url は food.reference と同じ');
  assert(resolved && resolved.text.includes('令和8年法律第102号'),
    'resolved.text に令和8年法律第102号が入る');
  assert(resolved && !BILL_WORDING.test(resolved.text),
    'resolved.text に法律案段階の文言が無い');

  // 全記事の fact_materials にある change: の id が解決できる
  const postsDir = path.join(ROOT, 'content/posts');
  const mdFiles = fs.readdirSync(postsDir).filter(f => f.endsWith('.md'));
  for (const f of mdFiles) {
    const src = fs.readFileSync(path.join(postsDir, f), 'utf8');
    const m = src.match(/^fact_materials:\s*"([^"]*)"/m);
    if (!m) continue;
    const changeIds = m[1].split(';').map(s => s.trim()).filter(id => id.startsWith('change:'));
    for (const id of changeIds) {
      assert(resolveMaterial(id) !== null, `${f}: ${id} が解決できる`);
    }
  }

  // key の改名で壊れることに気づけるよう、参照元2記事を固定する
  for (const f of [
    '2026-11-30-solo-proprietor-invoice-consumption-tax.md',
    '2026-12-28-import-consumption-tax-credit.md',
  ]) {
    const src = fs.readFileSync(path.join(postsDir, f), 'utf8');
    const m = src.match(/^fact_materials:\s*"([^"]*)"/m);
    const ids = m ? m[1].split(';').map(s => s.trim()) : [];
    assert(ids.includes('change:food_rate_cut_2027_bill'),
      `${f} の fact_materials に change:food_rate_cut_2027_bill が含まれる`);
  }
}

console.log(`\n=== 結果 ===\nPASS: ${passed} / FAIL: ${failed}`);
process.exit(failed === 0 ? 0 : 1);
