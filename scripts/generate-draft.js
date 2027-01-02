'use strict';

const fs   = require('fs');
const path = require('path');
const { writeGithubOutputs } = require('./lib/github-output');

const ROOT      = path.join(__dirname, '..');
const POSTS_DIR = path.join(ROOT, 'content', 'posts');

const { TOPICS, getShitsugiTopicStats, getSuggestTopicStats, getGscTopicStats } = require('./topic-pool');
const { selectDailyTopics, demandKindOf } = require('./lib/topic-selector');
const { getRefsForTopic, formatRefsForPrompt, resolveSourceForTopic } = require('./lib/tax-authority-refs');
const { buildSourceBodyBlock, findTsutatsuFromSourceKankei,
  buildTsutatsuBlockFromSourceKankei, loadSourceFigures } = require('./lib/nta-source-body');
const lawSources = require('./lib/law-sources');
const materials = require('./lib/materials-bundle');
const factCheck = require('./lib/fact-check');
const articlePlan = require('./lib/article-plan');
const { SOURCE_UNCONFIRMED_RULE, WRITER_RULES } = require('./lib/grounding-rules');
const { buildNonTaxSourceBlock, findNonTaxSource } = require('./lib/official-sources');
const { checkCitations, buildProvisionBlock, findProvision } = require('./lib/nta-tsutatsu');
const { buildReferencePagesBlock, findReferencePages,
  findUnappliedReferencePages, formatReferencePages } = require('./lib/nta-reference-pages');
const { getChangesForTopic, formatChangesForPrompt } = require('./lib/tax-law-changes');
const { loadDenylist, findMatchingEntry, isTimeLimitedExpired, detectDenyIntent } = require('./lib/denylist');
const { classifyRevision, splitRevisionPoints, isExplicitFullRewrite, frontmatterChangeRequest } = require('./lib/revision-classifier');
const partial = require('./lib/partial-revise');
const { buildGenerationPrompt } = require('./lib/article-prompt-builder');
const { buildReplacementOutlineBlock, formatReplacementFrontmatter, normalizeReplacementSlugs } = require('./lib/replaces');
const contentModel = require('./lib/content-model');
const auxModel = require('./lib/aux-model');
const { normalizeGeneratedDraft, checkLlmTitle, isPlaceholderTitle, clearPlaceholderTitleWarning } = require('./lib/draft-normalizer');
const { restoreSourceGuardFields, restoreMissingSystemFields } = require('./lib/source-guard');
const freshnessRefresh = require('./lib/freshness-refresh');
const freshnessCandidates = require('./lib/freshness-candidates');
const {
  resolveTargetQuery, deriveIntentType, findTargetQueryOwner,
} = require('./lib/target-query');
const { lintSeo } = require('./lib/seo-lint');
const { buildRetitlePrompt, retitleForSeo } = require('./lib/title-retry');
const { createWithdrawalRecorder, findWithdrawnQuery } = require('./lib/withdrawn-topics');

// 未マージ下書き（draft/* ブランチ）を重複検知コーパスに含めるための extraCorpus。
// collect-pending-drafts.js が生成前に .pending-drafts.json を書き出す。
// これが無い環境（ローカル / テスト）では空配列を返し、従来どおり main のみを見る。
function loadPendingDraftCorpus() {
  try {
    const p = path.join(ROOT, '.pending-drafts.json');
    if (!fs.existsSync(p)) return [];
    const arr = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (Array.isArray(arr) && arr.length) {
      console.log(`[generate] 未マージ下書き ${arr.length} 件を重複検知コーパスに追加`);
      return arr;
    }
  } catch (e) {
    console.warn('[generate] .pending-drafts.json 読込失敗（無視して続行）:', e.message);
  }
  return [];
}

function readJsonOr(pathname, fallback) {
  try {
    if (!fs.existsSync(pathname)) return fallback;
    return JSON.parse(fs.readFileSync(pathname, 'utf8'));
  } catch (_) {
    return fallback;
  }
}

function loadTargetQueryInputs() {
  const suggestRaw = readJsonOr(path.join(ROOT, 'data', 'search-suggest', 'raw-latest.json'), { seeds: [] });
  const latestPath = path.join(ROOT, 'data', 'search-console', 'latest.json');
  const latest = readJsonOr(latestPath, {});
  let gscQueries = [];
  if (latest.files && typeof latest.files.queries === 'string') {
    const queryData = readJsonOr(path.join(ROOT, 'data', 'search-console', latest.files.queries), {});
    gscQueries = Array.isArray(queryData.rows) ? queryData.rows : [];
  } else if (latest.files && Array.isArray(latest.files.queries)) {
    gscQueries = latest.files.queries;
  }
  return { suggestRaw, gscQueries };
}

// ── トピックに必ず source_url / source_title を埋める fallback ─────
// validate.js は approved/scheduled/published 段階で source_url 空欄を ERROR にするため、
// 生成記事には必ず非空の出典を持たせる。scenario-expansion で対応済みだが、
// 念のため generate-draft でも二重防御する。
// 出典が弱い（domain-fallback/ultimate/unknown）トピックに対し、LLM(GPT-5.6 Luna)で
// 検証済みカタログから的確な出典を選定する。provenance='llm-auto'（人の確認は従来どおり必要）。
// フラグ ENABLE_LLM_SOURCE_SELECT!=='true' または OPENAI_API_KEY 未設定なら何もしない。
const LLM_SOURCE_WEAK_PROVENANCE = new Set(['domain-fallback', 'ultimate', 'unknown']);
async function enrichSourceWithLLM(topic) {
  if (process.env.ENABLE_LLM_SOURCE_SELECT !== 'true') return;
  if (!process.env.OPENAI_API_KEY) return;
  if (!LLM_SOURCE_WEAK_PROVENANCE.has(topic.source_provenance)) return;
  try {
    const { resolveSourceWithLLM, makeOpenAILuna } = require('./lib/llm-source-selector');
    const callLLM = makeOpenAILuna();
    const terms = String(topic.tax_terms || '').trim().split(/\s+/).filter(Boolean);
    if (terms.length > 0) {
      const { selectSourcesPerTerm, splitPrimaryAndSupplements } = require('./lib/topic-sources');
      const results = await selectSourcesPerTerm(
        topic,
        terms,
        narrowedTopic => resolveSourceWithLLM(narrowedTopic, { callLLM }),
      );
      for (const picked of results) {
        console.log(`[source] 論点別選定: ${picked.term} → No.${picked.no} ` +
          `conf=${picked.confidence} (${picked.tier})`);
      }
      const { primary, supplements, skipped } = splitPrimaryAndSupplements(results);
      if (primary) {
        topic.source_url = primary.url;
        topic.source_title = primary.title;
        topic.source_provenance = 'llm-auto';
        topic.source_confidence = primary.confidence;
        topic.source_term = primary.term;
        topic.source_supplements = supplements;
        if (skipped.length > 0) {
          console.log(`[source] 正本: カタログ外または確信度不足の No.${skipped[0].no}「${skipped[0].term}」を補助に回した`);
        }
        console.log(`[source] 正本: No.${primary.no} conf=${primary.confidence}` +
          `「${primary.term}」/ 補助${supplements.length}件`);
      } else {
        console.log(`[source] 論点別選定: 適合候補なし（${topic.source_provenance} のまま）: ${topic.slug}`);
      }
      return;
    }

    const picked = await resolveSourceWithLLM(topic, { callLLM });
    if (picked) {
      const before = topic.source_provenance;
      topic.source_url = picked.url;
      topic.source_title = picked.title;
      topic.source_provenance = 'llm-auto';
      topic.source_confidence = picked.confidence;
      console.log(`[source] LLM選定(${picked.tier}) ${before}→llm-auto: No.${picked.no} ` +
        `conf=${picked.confidence} 理由=${picked.reason}`);
    } else {
      console.log(`[source] LLM選定: 適合候補なし（${topic.source_provenance} のまま）: ${topic.slug}`);
    }
  } catch (e) {
    console.warn(`[source] LLM選定失敗（${topic.source_provenance} のまま）: ${e.message}`);
  }
}

// ── 出典を探す前に「税務の論点語」を決める ────────────────────
// 企画の段階にあるのは読者の場面のことば（オンライン講座・セット販売・区分）で、
// 国税庁のページは税務の概念のことば（前受金・譲渡等の時期）で書かれている。
// 語が重ならないため、企画のことばだけで出典を探しても当たらない。
// 実測では正解が 52位 だったものが、論点語を足すと 1位 になった。
// 失敗しても生成は止めず、論点語なし（＝従来どおり）で続ける。
async function enrichTaxTerms(topic) {
  if (process.env.DISABLE_TAX_TERMS === 'true') return;
  try {
    const { resolveTaxTerms } = require('./lib/tax-terms');
    const terms = await resolveTaxTerms(topic, async ({ system, user }) => (await callSimpleOpenAI({ system, user }, 256)).text);
    if (terms.length > 0) {
      topic.tax_terms = terms.join(' ');
      console.log(`[source] 税務の論点語: ${terms.join(' / ')}`);
    } else {
      console.log(`[source] 税務の論点語: 特定できず（従来どおり企画のことばで探す）`);
    }
  } catch (e) {
    console.warn(`[source] 論点語の特定に失敗（従来どおり続行）: ${e.message}`);
  }
}

async function resolveGenericSupplement(topic) {
  if (process.env.ENABLE_LLM_SOURCE_SELECT === 'true' && process.env.OPENAI_API_KEY) {
    const { resolveSourceWithLLM, makeOpenAILuna } = require('./lib/llm-source-selector');
    try {
      return await resolveSourceWithLLM({ ...topic, source_url: '', source_title: '', source_provenance: '' }, { callLLM: makeOpenAILuna() });
    } catch (_) {
      throw new Error('補助出典の選定を実施できませんでした');
    }
  }
  const picked = resolveSourceForTopic({ ...topic, source_url: '', source_provenance: '' });
  return picked && !LLM_SOURCE_WEAK_PROVENANCE.has(picked.provenance) ? picked : null;
}

// 出典が「人の確認が必要」な状態か。承認時と同じ判定を使う。
// 判定に失敗した場合は、出典の決め方が弱いかどうかだけで判断する。
// 記事の企画メタから、国税庁 Q&A を引くための語を組み立てて原文を添える。
// 語は「読者の場面のことば」と「税務の概念のことば」の両方を渡す。
// カタログが未取得でも空文字が返るだけで、生成は止まらない。
function buildQaBlockForTopic(topic, attached) {
  try {
    const { buildQaBlock } = require('./lib/nta-qa');
    const metaText = [
      topic.tax_terms, topic.pain_point, topic.primary_question,
      topic.reader_problem, topic.search_intent, topic.title,
    ].filter(Boolean).join(' ');
    const keywords = metaText.split(/[\s、。？?・／/]+/).filter(w => w.length >= 2);
    // scopeText: 資料の主題語が記事の企画メタに含まれるかの判定用（切り出し前の全文）
    const block = buildQaBlock(keywords, { taxDomain: topic.tax_domain, maxDocs: 3, scopeText: metaText,
      ...(attached ? { onMaterials: refs => attached.push(...refs) } : {}) });
    if (block) {
      const nos = (block.match(/【[^】]+】/g) || []).join(' ');
      console.log(`[source] 国税庁Q&Aの原文を添付: ${nos} (${block.length} 文字)`);
    }
    return block;
  } catch (error) {
    console.warn(`[source] Q&Aの参照に失敗（添付なしで続行）: ${error.message}`);
    return '';
  }
}

function isSourceUnconfirmed(topic) {
  if (!topic || !topic.source_url) return false;
  try {
    const { checkSourceAlignment } = require('./lib/source-alignment');
    const r = checkSourceAlignment({
      source_url: topic.source_url,
      source_title: topic.source_title,
      source_provenance: topic.source_provenance,
      source_confidence: topic.source_confidence,
      pain_point: topic.pain_point,
      tax_domain: topic.tax_domain,
    });
    return r.needs_source_review === true;
  } catch (_error) {
    return LLM_SOURCE_WEAK_PROVENANCE.has(topic.source_provenance);
  }
}

function ensureSourceOnTopic(topic) {
  const source = resolveSourceForTopic(topic);
  topic.source_url = source.url;
  topic.source_title = source.title;
  topic.source_provenance = source.provenance;
  topic.source_confidence = source.confidence;
  return topic;
}

// ── ペルソナ定義 ─────────────────────────────────────────────────
const PERSONAS = [
  { id: 'ebay_export_seller',          label: 'eBay輸出セラー',               categories: ['消費税', 'インボイス', '海外取引'] },
  { id: 'domestic_ec_seller',          label: '国内EC物販セラー',              categories: ['消費税', 'インボイス', '帳簿・経費'] },
  { id: 'reseller_marketplace_seller', label: 'フリマ・転売セラー',            categories: ['所得税', '帳簿・経費', 'インボイス'] },
  { id: 'influencer_creator',          label: 'インフルエンサー・クリエイター', categories: ['所得税', '帳簿・経費', 'インボイス'] },
  { id: 'beauty_salon_owner',          label: '美容サロンオーナー',            categories: ['消費税', '所得税', '帳簿・経費'] },
  { id: 'inheritance_client',          label: '相続・贈与の依頼者',            categories: ['相続'] },
  // 業種を問わない広義ペルソナ（PR #214 の curation 結果を活かすため追加）
  { id: 'general_individual_proprietor', label: '個人事業者全般',              categories: ['所得税', '帳簿・経費', '消費税'] },
  { id: 'general_corporation',           label: '法人全般',                    categories: ['法人税', '消費税', '帳簿・経費'] },
  // Phase 4 で追加した新カテゴリ。topic-selector 側で選定されるため、生成側にも必ず登録する。
  { id: 'youtuber',                       label: 'YouTuber・動画配信者',        categories: ['所得税', '帳簿・経費', 'インボイス'] },
  { id: 'content_seller',                 label: 'コンテンツ販売者',            categories: ['所得税', '消費税', 'インボイス'] },
  { id: 'construction_solo',              label: '1人親方・建設業の個人事業者', categories: ['所得税', '帳簿・経費', '源泉徴収'] },
  { id: 'retail_store',                   label: '小売店オーナー',              categories: ['消費税', '帳簿・経費', 'インボイス'] },
  { id: 'wholesale',                      label: '卸売業者',                    categories: ['消費税', '帳簿・経費', '法人税'] },
];

const PERSONA_MAP = Object.fromEntries(PERSONAS.map(p => [p.id, p]));

function getPersonaForTopic(topic) {
  const persona = PERSONA_MAP[topic.persona];
  if (persona) return persona;
  const fallbackLabel = topic.customer_segment || topic.persona || '事業者';
  console.warn(`[generate] ⚠ 未登録 persona=${topic.persona || '(empty)'} のため fallback label=${fallbackLabel} で生成します`);
  return {
    id: topic.persona || 'unknown',
    label: fallbackLabel,
    categories: topic.category ? [topic.category] : [],
  };
}

// ── ペルソナ別 相談導線（営業色を排し、自然な文脈で相談を促す）───
const CTA_MAP = {
  ebay_export_seller:          '輸出免税や消費税還付は取引形態によって判断が分かれるケースが多く、お一人で判断に迷われた際は税理士にご相談いただくと安心です。毛利順活税理士事務所では、eBayセラーの税務相談を承っております。',
  domestic_ec_seller:          '仕入税額控除の要件や帳簿の付け方は、取扱商品や販売チャネルによって異なります。「自分のケースではどうなるか」を確認したい場合は、税理士への相談がおすすめです。',
  reseller_marketplace_seller: 'せどり・転売の税務は、取引量が増えるほど判断が複雑になります。確定申告の時期に慌てないためにも、早めに税理士に相談しておくと安心です。',
  influencer_creator:          '広告収入・PR案件・海外プラットフォームからの入金など、収入源が多岐にわたる場合は税務処理も複雑になりがちです。不安な点があれば、税理士に相談してみてください。',
  beauty_salon_owner:          'サロン経営では、開業届から日々の記帳、消費税の届出判断まで、段階ごとに異なる税務対応が必要です。「今の自分に必要な手続きは何か」を整理したい方は、お気軽にご相談ください。',
  inheritance_client:          '相続税は、財産の種類や相続人の状況によって計算方法や特例の適用が大きく変わります。「うちの場合はどうなるか」を知りたい方は、早めに税理士へご相談されることをおすすめします。',
  general_individual_proprietor: '個人事業の税務は、青色申告・経費区分・専従者給与・消費税の判定など、業種を問わず共通の論点が多くあります。自分のケースにどう当てはまるかを整理したい方は、税理士への相談がおすすめです。',
  general_corporation:           '法人の税務は、法人税の計算・役員報酬・減価償却・消費税の判定など、論点が多岐にわたります。設立直後や事業拡大期は判断ミスが影響しやすいため、税理士に早めにご相談いただくと安心です。',
  youtuber:                       'YouTube収入は、広告収入・投げ銭・企業案件・機材費など論点が分かれやすい分野です。収入規模や活動形態に応じた申告方法を整理したい場合は、税理士への相談がおすすめです。',
  content_seller:                 'コンテンツ販売では、販売形態・継続課金・プラットフォーム手数料・消費税の扱いで判断が分かれることがあります。自分の商品設計に合う処理を確認したい方は、早めにご相談ください。',
  construction_solo:              '1人親方の税務は、外注か給与かの判定、工具や材料費、源泉徴収、帳簿管理など実務上の確認点が多くあります。現場ごとの契約形態に不安がある場合は、税理士に相談しておくと安心です。',
  retail_store:                   '小売店では、軽減税率・在庫評価・返品値引・商品券など、日々の販売処理が税務に直結します。店舗の取扱商品や販売方法に合わせて整理したい方は、お気軽にご相談ください。',
  wholesale:                      '卸売業では、返品値引・廃棄ロス・委託販売・在庫管理など、取引条件によって処理が変わる論点があります。継続取引のルールを整えたい場合は、税理士への相談がおすすめです。',
};

// ── 記事タイプ別の構成指示と目安文字数 ─────────────────────────
const ARTICLE_TYPE_INSTRUCTIONS = {
  basic_explainer: `この記事は「基本解説」タイプです（本命記事）。
【必須要素】
1. 制度の正式名称・根拠法令の明示（例：「消費税法第7条に基づく輸出免税」）
2. 全体像を示す構造図（箇条書きまたはテーブルで関係性を可視化）
3. 専門用語には初出時に括弧書きで平易な説明を必ず添える
4. 要件・計算方法・手続きを順序立てて体系的に解説
5. 「そもそも○○とは」→「誰が対象か」→「何をすればよいか」の順で構成
6. 読者が「自分に該当するか」をセルフチェックできる判定フローまたはチェックリスト
【構成の注意】
- 冒頭で結論（この制度で何ができるか/何をすべきか）を1〜2文で示す
- 原則を先に述べ、例外は後から補足する
- 「誰にとっての記事か」を冒頭で明示する`,

  comparison_decision: `この記事は「比較・判断」タイプです（本命記事）。
【必須要素】
1. 比較対象の明確な定義（各選択肢の正式名称・概要）
2. 比較表（GFMテーブル形式で、項目・メリット・デメリット・適用条件を整理）
3. 具体的な数値シミュレーション（売上○万円の場合にどちらが有利か）
4. 「どちらを選ぶべきか」の判断フローチャート（条件分岐を明示）
5. 判断を誤った場合のリスク・修正手続きの説明
【構成の注意】
- 冒頭で「この記事を読めば、○○と△△のどちらが自分に合うか判断できます」と明示
- 比較は対等に扱い、片方に誘導しない
- 読者の売上規模・事業形態別に推奨パターンを提示する`,

  edge_case: `この記事は「判断に迷うケース」タイプです（補強記事）。
【必須要素】
1. 「原則」の簡潔な説明（3行以内で要約。詳細は本命記事に委ねる）
2. 例外・グレーゾーンとなる具体的な条件パターン（2〜3パターン）
3. 各パターンの【想定事例】を明記した具体シナリオ
4. 「こう判断する」の根拠（通達・FAQ・実務慣行の引用）
5. 判断に迷った場合の対処法（専門家相談の推奨、書類準備のアドバイス）
【構成の注意】
- 冒頭で「○○の原則は理解しているが、△△のケースで迷っている方向けの記事です」と明示
- 各パターンは独立した小見出し（h3）で区切る
- 「結論が人によって異なる」ことを正直に伝え、判断材料を提供する`,

  industry_example: `この記事は「業種別具体例」タイプです（補強記事）。
【必須要素】
1. この業種の典型的な取引フロー・ビジネスモデルの簡潔な説明
2. 業界特有の用語と税務用語の対応表（テーブル形式）
3. この業種ならではの税務論点（他業種との違いを強調）
4. 実際の取引に即した仕訳例・計算例（数値を含む）
5. この業種で特に多い失敗パターンと対策
【構成の注意】
- 冒頭で対象読者の業種を明示し、「あなたの業種特有の論点をまとめました」と伝える
- 業界用語はそのまま使い、税務用語との対応を括弧書きで補足
- 一般論の解説は最小限に留め、この業種に特化した情報に集中する`,

  filing_practice: `この記事は「申告実務」タイプです（補強記事）。
【必須要素】
1. 手続き全体のタイムライン（テーブルまたはステップ形式で時系列整理）
2. 必要書類の一覧（チェックリスト形式、入手先も記載）
3. 「いつまでに」「何を」「どこに」提出するかの明確な整理
4. よくある記入ミス・提出漏れの具体例と防止策
5. 期限に遅れた場合のペナルティと救済措置
【構成の注意】
- 冒頭で「この記事では○○の申告・届出手続きを時系列で整理します」と明示
- 時系列に沿って「準備期間→書類作成→提出→事後確認」の順で構成
- 各ステップで「ここで間違えやすいポイント」を付記する`,

  misconception_fix: `この記事は「よくある誤解」タイプです（補強記事）。
【必須要素】
1. 冒頭で「○○と思っていませんか？」と誤解を提示
2. 誤解が生じる原因・背景の説明（なぜ多くの人がそう思うのか）
3. 正しい理解の根拠（法令・通達の引用）
4. 誤解のまま対応した場合の具体的なリスク（金額例を含む）
5. 正しい対応手順のステップバイステップ説明
【構成の注意】
- 「誤解 → 正解 → 根拠 → リスク → 正しい対応」の順で構成
- 読者を責めるトーンにせず、「よくある誤解なので確認しましょう」と寄り添う
- 誤解と正解を対比する表を含めると効果的`,

  case_study: `この記事は「ケーススタディ」タイプです（補強記事）。
【必須要素】
1. 【想定事例】と冒頭に明記した具体的な設定（人物像・事業内容・金額）
2. 数値を含む詳細な計算過程（ステップごとに分解して表示）
3. 計算結果のまとめ表（テーブル形式）
4. 条件が異なる場合の結果変動シミュレーション（「もし○○だったら」）
5. 事例から得られる教訓・実務ポイントのまとめ
【構成の注意】
- 「これは想定事例であり、実在する個人・法人とは関係ありません」と明記
- 計算過程は省略せず、読者が自分で再計算できる粒度で示す
- 最後に「自分のケースとの違い」を確認するためのチェックポイントを記載`,
};

// ── 記事タイプ別の目安文字数 ─────────────────────────────────────
// 単一の情報源は article-prompt-static.js。以前ここに独自のコピーがあり、
// 本文長を 5,000〜7,000 文字へ引き上げた際に旧値（1600〜2600 等）が残って
// 差し戻し全文再生成だけ短い記事を作る不整合になっていたため、import に統一。
const {
  WORD_COUNT_GUIDE, WORD_COUNT_GUIDE_FALLBACK, maxTokensFor, selectConditionalRules,
  findUnappliedRules, wordCountGuideFor, READABILITY_RULES, PLAIN_WORDING_RULES,
} = require('./lib/article-prompt-static');
const { checkBodyLength } = require('./lib/article-length');

// 改正論点ブロックの見出し。通常生成と差し戻し再生成で同じ文言を使うため定数にする。
const LAW_CHANGES_HEADING = `

═══ 近年の改正・制度変更で参考になる論点 ═══
本テーマは改正論点と関係がある可能性があります。読者の実務に影響しうる場合に限り、現行ルールと改正点を区別して触れてください。
（「最新ニュースだから書く」のではなく、「読者の判断に影響するから書く」を基準に取り上げ要否を判断すること）
`;

// ── 記事タイプ別の必須要素チェックリスト（内部ロジック）──────────
const ARTICLE_TYPE_CHECKLIST = {
  basic_explainer: [
    'この記事が答える疑問',
    '冒頭の結論',
    '制度の基本',
    '対象者',
    'よくある誤解',
    '実務上の注意点',
    '相談が必要になる境目',
  ],
  comparison_decision: [
    '冒頭の結論',
    '比較表',
    '判断軸',
    'どちらが向くか',
    '例外や注意点',
    '実務での選び方',
  ],
  edge_case: [
    'ケース設定',
    '条件分岐',
    'どこで結論が変わるか',
    '確認すべき事実や証憑',
    '間違えやすい点',
  ],
  industry_example: [
    '業種特有の事情',
    '一般論との違い',
    '具体例',
    '実務上の注意点',
  ],
  filing_practice: [
    '実務フロー',
    '必要書類',
    '保存資料',
    'ミスしやすい点',
    '相談が必要な場面',
  ],
  misconception_fix: [
    '誤解されやすい言い方',
    '何が違うか',
    '正しい考え方',
    '実務上の扱い',
  ],
  case_study: [
    '事例設定',
    '論点',
    '判断の流れ',
    '処理方法',
    '同様ケースへの注意点',
  ],
};

// ── 生成後の自己点検（軽量なヒューリスティック）────────────────
function selfCheckContent(content, articleType, slug) {
  const m = content.match(/^---\r?\n[\s\S]+?\r?\n---\r?\n([\s\S]*)$/);
  const body = m ? m[1] : content;
  const warnings = [];

  // 通達の引用がカタログに実在するか照合する。
  // タックスアンサー番号は捏造防止の仕組みがあるが、通達番号は
  // 照合できず、1つ間違えても検出されないまま公開されていた
  // （2026-08-20 所基通37-14 / 2026-08-21 消基通6-4-5）。
  try {
    const { checkCitations } = require('./lib/nta-tsutatsu');
    const { unknown } = checkCitations(body);
    if (unknown.length > 0) {
      const list = [...new Set(unknown.map(u => u.matched))].join(', ');
      warnings.push(`通達番号がカタログに無い: ${list} — 番号が正しいか確認してください`);
    }
  } catch (e) {
    console.warn(`[self-check] 通達の照合に失敗（${e.message}）→ 照合をスキップ`);
  }
  // 法令の条番号も同様に照合する（民法第915条 等）。カタログに無い条は捏造の疑い。
  try {
    const bad = lawSources.findLawCitations(body).filter(c => !c.found);
    if (bad.length > 0) {
      warnings.push(`法令の条番号がカタログに無い: ${[...new Set(bad.map(c => c.matched))].join(', ')} — 条番号が正しいか確認してください`);
    }
  } catch (e) {
    console.warn(`[self-check] 法令の照合に失敗（${e.message}）→ 照合をスキップ`);
  }

  const h2Count = (body.match(/^## /gm) || []).length;
  if (h2Count < 3) {
    warnings.push(`h2見出しが${h2Count}個（3個以上推奨）`);
  }

  const hasTable = /\|.+\|/.test(body) && /\|[-:]+\|/.test(body);
  const tableRecommended = ['comparison_decision', 'filing_practice', 'case_study'];
  if (tableRecommended.includes(articleType) && !hasTable) {
    warnings.push(`${articleType} タイプにはテーブルの使用を推奨`);
  }

  if (articleType === 'case_study' && !/想定事例/.test(body)) {
    warnings.push('case_study タイプには【想定事例】の明記を推奨');
  }

  if (articleType === 'misconception_fix' && !/思っていませんか|誤解/.test(body)) {
    warnings.push('misconception_fix タイプには冒頭の誤解提示を推奨');
  }

  const hasConclusion = /^## /.test(body) &&
    (body.indexOf('結論') < 500 || body.indexOf('まとめると') < 500 ||
     body.indexOf('ポイントは') < 500 || body.indexOf('答えは') < 500);
  if (!hasConclusion && body.length > 200) {
    warnings.push('冒頭500文字以内に結論・要点の記載を推奨');
  }

  // ── リスク数値表現の検知（ハルシネーション抑止用 flag）─────────────
  // L2/L3 該当: 業種別/区分別/年度別の具体数値が、対応する出典 ref（国税庁
  // タックスアンサー No.XXXX）を本文に併記せずに書かれているケースを検出。
  // 検出 = ブロックではなく **警告のみ**（人間レビューに委ねる）。
  const numericRisks = detectRiskyNumericClaims(body);
  if (numericRisks.length > 0) {
    warnings.push(
      `具体数値の出典不足の可能性 (${numericRisks.length} 件): 業種別/区分別/年度別の数値に対応する国税庁 No.XXXX が近接していません`
    );
    for (const r of numericRisks.slice(0, 5)) {
      warnings.push(`  - ${r.phrase}（行 ${r.line}）`);
    }
  }

  // ── データ駆動禁止フレーズの残存検知 ─────────────────────────
  // sanitizeBannedPhrases で replacement=null のものは置換されず残るため、
  // ここで再検出して warning を立てる（レビュー画面で人間が判断）。
  const bannedHits = bannedPhrasesLib.detectBannedInBody(body);
  if (bannedHits.length > 0) {
    warnings.push(
      `禁止指定フレーズの残存 (${bannedHits.length} 件): data/banned-phrases.json のエントリに該当`
    );
    for (const h of bannedHits.slice(0, 5)) {
      warnings.push(`  - "${h.match}"（pattern: ${h.pattern}）`);
    }
  }

  if (warnings.length > 0) {
    console.warn(`[self-check] ${slug}: ${warnings.length} 件の改善推奨事項`);
    for (const w of warnings) {
      console.warn(`[self-check]   - ${w}`);
    }
  } else {
    console.log(`[self-check] ${slug}: OK`);
  }
  return warnings;
}

// ── リスク数値表現の検知 ─────────────────────────────────────────
// L2: 「第○種事業は X%」「小売業は X%」「卸売業は X%」など業種・区分別の率
// L3: 「令和X年から X 円」「X年から基礎控除 X 万円」など改正値
// 検出した数値表現の近傍（前後 ~200 字）に「No.XXXX」（タックスアンサー番号）
// または明示的な出典 URL がない場合のみ warning として返す。
function detectRiskyNumericClaims(body) {
  const PATTERNS = [
    // 業種別みなし仕入率パターン
    /(?:第[一二三四五六]種事業|卸売業|小売業|製造業|飲食店業|サービス業|不動産業)[はが]?\s*\d{1,3}\s*[%％]/g,
    // 「みなし仕入率 X%」「源泉徴収率 X%」など
    /(?:みなし仕入率|源泉徴収率|還付率|軽減税率)\s*(?:は|が|＝)?\s*\d{1,3}\s*[%％]/g,
    // 改正値: 「令和X年から〜X円」「X年改正後〜X万円」
    /令和\d+年(?:から|以後|度)?[\s\S]{0,30}?\d{1,4}\s*(?:円|万円|％|%)/g,
    /\d{1,4}\s*年(?:改正|度)[\s\S]{0,30}?\d{1,4}\s*(?:円|万円|％|%)/g,
  ];
  const lines = body.split(/\r?\n/);
  const results = [];
  for (const re of PATTERNS) {
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(body)) !== null) {
      const matched = m[0];
      const idx = m.index;
      // 近傍 ±200 字に出典マークがあるか
      const ctxStart = Math.max(0, idx - 200);
      const ctxEnd   = Math.min(body.length, idx + matched.length + 200);
      const context  = body.slice(ctxStart, ctxEnd);
      const hasSource =
        /No\.\s*\d{3,4}/.test(context) ||         // タックスアンサー番号
        /nta\.go\.jp/.test(context) ||             // 国税庁ドメイン
        /国税庁(?:タックスアンサー|公式)?/.test(context.replace(matched, '')) ||
        /[消所相贈]?税法第\d+条/.test(context);     // 法令条文
      if (!hasSource) {
        // 行番号を概算
        const upto = body.slice(0, idx);
        const line = (upto.match(/\n/g) || []).length + 1;
        results.push({ phrase: matched, line });
      }
    }
  }
  // 重複除去
  const uniq = [];
  const seen = new Set();
  for (const r of results) {
    const key = `${r.phrase}@${r.line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    uniq.push(r);
  }
  return uniq;
}

// ── 関連記事リンクテキスト（相手の記事タイプに応じた導線文言）────
const RELATED_LINK_TEXTS = {
  basic_explainer:     '基本から確認したい方はこちら',
  comparison_decision: '比較・判断のポイントはこちら',
  edge_case:           '判断に迷うケースについてはこちら',
  industry_example:    '業種別の具体例はこちら',
  filing_practice:     '申告実務の注意点はこちら',
  misconception_fix:   'よくある誤解と正しい理解はこちら',
  case_study:          '具体的な事例で確認するにはこちら',
};



// ── 既存記事のスラグ一覧を取得 ──────────────────────────────────
function getExistingSlugs() {
  if (!fs.existsSync(POSTS_DIR)) return new Set();
  const files = fs.readdirSync(POSTS_DIR).filter(f => f.endsWith('.md'));
  const slugs = new Set();
  for (const file of files) {
    const raw = fs.readFileSync(path.join(POSTS_DIR, file), 'utf8');
    const m = raw.match(/^slug:\s*"?([^"\n\r]+)"?/m);
    if (m) slugs.add(m[1].trim());
    const topicId = raw.match(/^topic_id:\s*"?([^"\n\r]+)"?/m);
    if (topicId) slugs.add(topicId[1].trim());
  }
  return slugs;
}

// ── 直近の差し戻しコメントを収集 ────────────────────────────────
function getRecentRevisionComments(limit = 3) {
  if (!fs.existsSync(POSTS_DIR)) return [];
  const files = fs.readdirSync(POSTS_DIR).filter(f => f.endsWith('.md'));
  const comments = [];
  for (const file of files) {
    const raw = fs.readFileSync(path.join(POSTS_DIR, file), 'utf8');
    const status  = (raw.match(/^review_status:\s*"?([^"\n\r]+)"?/m) || [])[1] || '';
    const comment = (raw.match(/^review_comment:\s*"?([^"\n\r]+)"?/m) || [])[1] || '';
    if (status === 'needs_revision' && comment) {
      const updated = (raw.match(/^updated_at:\s*"?([^"\n\r]+)"?/m) || [])[1] || '';
      comments.push({ file, comment, updated });
    }
  }
  comments.sort((a, b) => (b.updated || '').localeCompare(a.updated || ''));
  return comments.slice(0, limit);
}

// ── ペアグループから未使用ペアを選択 ────────────────────────────
//
// 新しい選定ロジック (lib/topic-selector) を使用する。
// 旧 pickPair() は削除し、selectDailyTopics() に一本化。
//
// selectDailyTopics() は以下を行う:
//   1. 既存slug除外（site-corpus全体）
//   2. cooldown フィルタ（subcluster 30日 / pain_point 30日 / 同slug 永久）
//   3. 類似度フィルタ（slug/title/intent をJaccardで計算、閾値0.55）
//   4. カテゴリ偏り是正（直近7日で大分類が30%超ならハードブロック）
//   5. 既定の 1 本モードでは本命だけ、DRAFT_COUNT=2 では本命+補強をペアリング
//   6. 同日2本の最終類似度チェック
// 選定で 2 本揃わなかったときの理由（通知に載せる）。pickPair が毎回上書きする。
let lastSelectionWarnings = [];

function resolveDraftCount(value = process.env.DRAFT_COUNT) {
  return String(value || '1').trim() === '2' ? 2 : 1;
}

function resolveForcedTopics(forceSlugs, topics = TOPICS) {
  return forceSlugs.map(slug => {
    const topic = topics.find(candidate => candidate.slug === slug);
    if (!topic) throw new Error(`--force-slug: slug "${slug}" がトピックプールに見つかりません`);
    return topic;
  });
}

async function pickPair(dateStr, draftCount = resolveDraftCount(), options = {}) {
  const pendingDrafts = options.pendingDrafts || loadPendingDraftCorpus();
  const topics = options.topics || TOPICS;
  const select = options.select || selectDailyTopics;
  const { picks, explanation } = select(topics, {
    now: new Date(), extraCorpus: pendingDrafts, count: draftCount, withdrawn: options.recorder?.entries,
  });
  logTopicSelection(explanation);
  if (picks.length === 0) {
    // 【重要】ランダムフォールバックはしない。関連性ゲート等で候補が空になった場合、
    // 不適合な記事を作らないために「その日は生成しない」を選ぶ（空を返す）。
    console.warn('[generate] 選定候補が0件のため、本日は記事を生成しません（関連性/品質ゲート等で全除外、または枯渇）。');
    return [];
  }

  return picks;
}

const DEDUP_WARNING = '重複確認を実施できませんでした（AI の応答を得られず）';
async function checkPregenDuplicate(topic, corpus, check) {
  const replacements = normalizeReplacementSlugs(topic.replaces);
  const comparison = corpus.filter(p => p && p.slug && !replacements.includes(p.slug));
  let result;
  for (let attempt = 0; attempt < 2; attempt++) {
    try { result = await check([topic], comparison); }
    catch (_) { result = { results: [], skipped: true }; }
    if (!result.skipped || result.disabled) break;
    if (attempt === 0) console.warn('[generate] 生成前の重複確認に失敗 → 1 回だけ再試行します');
  }
  // 同じ候補オブジェクトを再利用しても、前回の警告を引き継がない。
  topic.__dedupWarning = result.skipped && !result.disabled ? DEDUP_WARNING : '';
  const duplicate = !result.skipped && result.results.find(r =>
    (result.results.length === 1 || [topic.slug, topic.url_slug].filter(Boolean).includes(r.slug))
    && r.duplicate && !replacements.includes(r.similar_to));
  return { ...result, duplicate };
}

// 検索語・URL が確定した候補を確認する。失敗時だけ一度再試行する。
async function checkPreparedDuplicates(topics, options = {}) {
  const corpus = options.corpus || require('./lib/site-corpus').readAllPostsSorted().concat(loadPendingDraftCorpus());
  const check = options.checkAI || require('./lib/ai-dedup').checkDuplicatesWithAI;
  const ready = [];
  for (const topic of topics) {
    const { duplicate } = await checkPregenDuplicate(topic, corpus, check);
    if (duplicate) {
      const why = `生成前に重複: ${topic.slug}（相手 ${duplicate.similar_to || '不明'}）`;
      console.warn(`[generate] ${why}`);
      lastSelectionWarnings.push(why);
      options.recorder?.record(topic, 'pregen-dedup', duplicate);
    } else ready.push(topic);
  }
  return ready;
}

// 2 本モードは従来どおり補充を一度だけ行う。AI 判定は各候補の検索語確定後だけ。
async function preparePairCandidates(picks, draftCount, options = {}) {
  const context = options.context || createQueryContext();
  const common = { ...options, context, checkWithdrawnQuery: true };
  const prepare = async topics => {
    await prepareSources(topics, common);
    return checkPreparedDuplicates(await prepareQueries(topics, common), common);
  };
  const ready = await prepare(picks);
  if (options.force || ready.length >= draftCount) return ready;
  const env = options.env || process.env;
  const remaining = resolvePositiveLimit(env.DRAFT_MAX_CANDIDATES, 5) - picks.length;
  if (remaining <= 0) return ready;
  const used = new Set(picks.map(t => t.slug));
  const kinds = new Set(ready.map(demandKindOf).filter(Boolean));
  const pool = (options.topics || TOPICS).filter(t => !used.has(t.slug));
  const { picks: additions } = (options.select || selectDailyTopics)(pool, {
    now: options.now || new Date(), count: draftCount, extraCorpus: options.pendingDrafts || loadPendingDraftCorpus(),
    withdrawn: options.recorder?.entries,
  });
  const candidates = additions.filter(t => !used.has(t.slug) && !(demandKindOf(t) && kinds.has(demandKindOf(t))))
    .slice(0, Math.min(draftCount - ready.length, remaining));
  return ready.concat(await prepare(candidates));
}

// ── 生成後の重複判定 ─────────────────────────────────────────
// 生成物の frontmatter（title / summary）と本文の見出しで既存記事と照合する。
// 同じ実行で先に生成した記事は content/posts に書かれているので、コーパスから除く。
async function checkGeneratedArticle(content, topic, sameRunSlugs = [], options = {}) {
  try {
    const { checkGeneratedDuplicateWithAI } = require('./lib/ai-dedup');
    const { readAllPostsSorted } = require('./lib/site-corpus');
    const { meta, body } = parseFrontmatter(content);
    const headings = body.split(/\r?\n/).filter(l => l.startsWith('## ')).map(l => l.slice(3).trim());
    const replaces = Array.isArray(topic.replaces) ? topic.replaces : [];
    const exclude = new Set([topic.slug, topic.url_slug, ...sameRunSlugs, ...replaces].filter(Boolean));
    const sourceCorpus = Array.isArray(options.corpus)
      ? options.corpus
      : readAllPostsSorted().concat(loadPendingDraftCorpus());
    const corpus = sourceCorpus.filter(p => p && p.slug && !exclude.has(p.slug));
    const article = {
      slug: topic.url_slug || topic.slug, title: meta.title || '', summary: meta.summary || '', headings,
      persona: topic.persona, category: topic.category, pain_point: topic.pain_point || '',
      article_type: topic.article_type || '',
    };
    const checkImpl = options.checkImpl || checkGeneratedDuplicateWithAI;
    const r = await checkImpl(article, corpus);
    if (r.duplicate && replaces.includes(r.similar_to)) {
      console.log(`[generate] 生成後の重複判定: 置き換え対象のため許容: ${r.similar_to}`);
      return { ...r, duplicate: false, replacement_allowed: true };
    }
    if (r.skipped) console.log('[generate] 生成後の重複判定: スキップ（aux未有効 or エラー）');
    else console.log(`[generate] 生成後の重複判定: ${r.duplicate ? '重複 → ' + r.similar_to : '重複なし'}`);
    return r;
  } catch (e) {
    console.warn(`[generate] 生成後の重複判定に失敗（記事はそのまま通す）: ${e.message}`);
    return { duplicate: false, skipped: true };
  }
}

// ── JST の今日の日付文字列 (YYYY-MM-DD) ─────────────────────────
function getTodayJST() {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });
}

// ── テンプレートベース生成（APIキー未設定時フォールバック）────────
function generateFromTemplate(dateStr, topic, pairedTopic) {
  const now     = new Date().toISOString();
  const persona = getPersonaForTopic(topic);
  const cta     = CTA_MAP[topic.persona] || 'ご不明な点がございましたらお気軽にご相談ください。';
  const articleType = topic.article_type || 'basic_explainer';
  const mainTypes = new Set(['basic_explainer', 'comparison_decision']);
  const articleRole = mainTypes.has(articleType) ? 'main' : 'support';

  const sourceBlock = topic.source_url
    ? `source_url: "${topic.source_url}"\nsource_title: "${topic.source_title}"`
    : `source_url: ""\nsource_title: ""`;

  const relatedSlug      = pairedTopic ? (pairedTopic.url_slug || pairedTopic.slug) : '';
  const relatedTitle     = pairedTopic ? pairedTopic.title : '';
  const relatedLinkText  = pairedTopic ? (RELATED_LINK_TEXTS[pairedTopic.article_type] || 'あわせて読みたい') : '';

  return `---
title: "${topic.title}"
slug: "${topic.url_slug || topic.slug}"
category: "${topic.category}"
primary_persona: "${topic.persona}"
secondary_persona: ""
article_type: "${articleType}"
article_role: "${articleRole}"
related_slug: "${relatedSlug}"
related_title: "${relatedTitle}"
related_link_text: "${relatedLinkText}"
${sourceBlock}
search_intent: "${topic.search_intent || ''}"
reader_problem: "${topic.reader_problem || ''}"
success_outcome: "${topic.success_outcome || ''}"
primary_question: "${topic.primary_question || ''}"
macro: "${topic.macro || ''}"
cluster: "${topic.cluster || ''}"
subcluster: "${topic.subcluster || ''}"
tax_domain: "${topic.tax_domain || ''}"
business_stage: "${topic.business_stage || ''}"
life_stage: "${topic.life_stage || ''}"
pain_point: "${topic.pain_point || ''}"
procedure_stage: "${topic.procedure_stage || ''}"
topic_id: "${topic.slug || ''}"
target_query: "${topic.target_query || ''}"
secondary_queries: "${Array.isArray(topic.secondary_queries) ? topic.secondary_queries.join(',') : ''}"
intent_type: "${topic.intent_type || ''}"${formatReplacementFrontmatter(topic.replaces)}
summary: "${persona.label}向けに、${topic.category}の基本と実務上の注意点を解説します。"
review_status: "draft"
review_comment: "テンプレートから自動生成された下書きです。内容の加筆・修正が必要です。"
approved_at: ""
publish_at: ""
published_at: ""
pr_number: ""
preview_url: ""
created_at: "${now}"
updated_at: "${now}"
---

## はじめに

${persona.label}の方にとって、${topic.category}は事業運営に直結する重要なテーマです。本記事では、${topic.hint}について、基本的な考え方と実務上のポイントを整理します。

なお、個別の事情によって取り扱いが異なる場合がありますので、具体的な判断は税理士等の専門家にご確認ください。

## ${topic.category}の基本的な考え方

${topic.hint}について、まず押さえておきたい基本事項を解説します。

<!-- TODO: 国税庁等の公的情報を根拠に、具体的な制度説明を加筆してください -->

## 実務上の注意点

${persona.label}が${topic.category}に対応する際、特に注意したいポイントを整理します。

- 届出や申告の期限を確認し、余裕を持って準備を進めること
- 帳簿や証拠書類を日頃から整理しておくこと
- 判断に迷う場合は、早めに専門家に相談すること

<!-- TODO: テーマに即した具体的な注意点に差し替えてください -->

## まとめ

本記事では、${persona.label}向けに${topic.category}の基本と実務上の注意点を解説しました。制度の詳細や個別の事情への対応については、税理士等の専門家への相談をおすすめします。

${cta}

毛利順活税理士事務所では、初回のご相談を無料で承っております。お気軽にお問い合わせください。

---

本記事は情報提供を目的として作成しており、特定の税務判断を推奨するものではありません。実際の税務処理・申告については、税理士等の専門家にご相談ください。個別事情によって結論が異なる場合があります。
`;
}

// ── 標準免責事項ブロック ─────────────────────────────────────────
const DISCLAIMER_BLOCK = `\n\n---\n\n本記事は情報提供を目的として作成しており、特定の税務判断を推奨するものではありません。実際の税務処理・申告については、税理士等の専門家にご相談ください。個別事情によって結論が異なる場合があります（免責事項）。\n`;

function ensureDisclaimer(content) {
  const m = content.match(/^---\r?\n[\s\S]+?\r?\n---\r?\n([\s\S]*)$/);
  const body = m ? m[1] : content;
  const hasDisclaimer =
    /本記事は.{0,30}情報提供/.test(body) ||
    /免責/.test(body) ||
    /個別事情/.test(body);
  if (hasDisclaimer) return content;
  console.warn('[generate] 免責事項が検出できなかったため自動補完します');
  return content.replace(/\s*$/, '') + DISCLAIMER_BLOCK;
}

// 誇大表現等のハードコード禁止フレーズ（永続的に有効）
const BANNED_REPLACEMENTS = [
  [/必ず節税/g,    '節税につながる場合があります'],
  [/絶対安心/g,    '安心につながります'],
  [/確実に節税/g,  '節税につながる場合があります'],
  [/100%節税/g,    '節税につながる場合があります'],
  [/受賞歴/g,      '実績'],
  [/最優秀/g,      '高い評価'],
  [/No\.1税理士/g, '税理士'],
];

// data/banned-phrases.json から動的に読み込む禁止フレーズ
// （ユーザーが差し戻しコメントで「今後〜書かないで」と指示したものが蓄積される）
const bannedPhrasesLib = require('./lib/banned-phrases');

function sanitizeBannedPhrases(content) {
  let out = content;
  // ① ハードコード禁止フレーズ
  for (const [re, rep] of BANNED_REPLACEMENTS) {
    if (re.test(out)) {
      console.warn(`[generate] 禁止表現を置換: ${re}`);
      out = out.replace(re, rep);
    }
  }
  // ② データ駆動禁止フレーズ（data/banned-phrases.json）
  //    replacement あり → 自動置換、無し → 検出ログのみ（self-check で警告）
  const { text: outAfterData, applied } = bannedPhrasesLib.applyBannedPhrasesToBody(out);
  out = outAfterData;
  for (const a of applied) {
    if (a.hasReplacement) {
      console.warn(`[generate] 動的禁止フレーズを置換: ${a.pattern}`);
    } else {
      console.warn(`[generate] ⚠ 動的禁止フレーズ検出（置換無し、要レビュー）: ${a.pattern}`);
    }
  }
  return out;
}

function postProcess(content) {
  return ensureDisclaimer(sanitizeBannedPhrases(content));
}

// ── LLM 出力を囲むコードフェンスだけを外す ───────────────────────
// 記事本文は自前のコードフェンス（計算式ブロック等）を含むことがある。
// 以前の正規表現は /m フラグ付きだったため ^``` が行頭のどこにでも一致し、
// 本文の途中にあるフェンスを「出力全体を囲むフェンス」と誤認して、
// 記事全体をそのフェンスの中身に置き換えてしまっていた。
//
// 実例 2026-08-17: 5,711 文字の記事が
//   「合計所得金額 ＝ 売上（総収入金額） − 必要経費」（25 文字）
// に置き換わり、差し戻し再生成が3回続けて失敗した。
// full 経路では ensureDisclaimer が免責文を足すため 136 文字の記事が
// そのままコミットされ、記事が壊れた。
//
// 通常生成が同じ事故を起こしていないのは、draft-normalizer が
// /m を付けずに文字列全体へアンカーしているため。こちらもそれに揃える。
//
// 対策は二重にする。
//   ① /m を使わず、文字列全体がフェンスで囲まれている場合だけ中身を採用
//   ② 取り出した中身が元の 60% 未満なら本文内フェンスへの誤一致とみなし捨てる
const FENCE_MIN_RATIO = 0.6;
function stripWrappingFence(text) {
  const s = String(text || '').trim();
  const candidates = [
    // 出力全体がフェンス
    s.match(/^```(?:markdown|md|yaml|yml)?[ \t]*\r?\n([\s\S]+)\r?\n```$/),
    // 「はい、修正しました。」のような短い前置きの後にフェンスが始まる
    s.match(/^[\s\S]{0,200}?\r?\n```(?:markdown|md|yaml|yml)?[ \t]*\r?\n([\s\S]+)\r?\n```$/),
  ];
  for (const m of candidates) {
    if (!m) continue;
    const inner = m[1].trim();
    if (inner.length >= s.length * FENCE_MIN_RATIO) return inner;
    console.warn(`[generate] ⚠ フェンス除去を中止: 中身 ${inner.length}/${s.length} 文字は本文内フェンスへの誤一致と判断`);
  }
  return s;
}

// OpenAI クライアントの直接生成は廃止した。
// provider 設定（CONTENT_MODEL_PROVIDER=anthropic）を無視して OpenAI を
// 直叩きしてしまうため、生成・再生成とも content-model 経由に統一する。

function extractText(completion) {
  const choice = completion && completion.choices && completion.choices[0];
  if (!choice) return '';
  if (choice.message && typeof choice.message.content === 'string') {
    return choice.message.content;
  }
  if (choice.message && Array.isArray(choice.message.content)) {
    return choice.message.content.map(p => (typeof p === 'string' ? p : p.text || '')).join('');
  }
  return '';
}

// ── 本文生成（content-model 経由。CONTENT_MODEL / 失敗時は呼び出し元へ返す）────
// strictFormat=true で「---開始・コードブロック禁止・h2 3個以上」を強く指示する。
// shortfall={produced,min} を渡すと「前回は短すぎた」旨と増量方針を追加指示する
// （本文長の下限割れリトライ用）。
async function generateWithContentModel(dateStr, topic, pairedTopic, strictFormat, shortfall) {
  const now     = new Date().toISOString();
  const persona = getPersonaForTopic(topic);
  const cta     = CTA_MAP[topic.persona] || 'ご不明な点がございましたらお気軽にご相談ください。';
  const articleType = topic.article_type || 'basic_explainer';
  const mainTypes = new Set(['basic_explainer', 'comparison_decision']);
  const articleRole = mainTypes.has(articleType) ? 'main' : 'support';
  const replacementOutlineBlock = buildReplacementOutlineBlock(topic, POSTS_DIR);

  // 安全弁: 出典が確定していない（人の確認が必要な状態）のときは、
  // そのページを「根拠」として本文に引かせない。
  //
  // 2026-08-24: 論点に合う候補が無いまま No.6101「消費税の基本的なしくみ」が選ばれ、
  // その本文がプロンプトに添付された結果、記事の冒頭が総論の言い回しで書かれた。
  // 承認は出典ガードが正しく止めたが、本文の中身は既に汚染されていた。
  // 確定していない出典は、参考として渡すことはしても根拠としては名指しさせない。
  // 国税庁に該当ページが無い論点（逝去直後の手続き等）は、法令カタログの条文を主出典に据える。
  // 2026-09-08 の本命記事は No.4205 を確信度0.55で選ぶしかなく「要修正」になった。
  // 手続き段階に根拠条文があり、かつ国税庁出典が未確定のときだけ差し替える。
  if (isSourceUnconfirmed(topic)) {
    const lawPrimary = lawSources.primarySourceFor(topic);
    if (lawPrimary) {
      console.log(`[source] 国税庁出典が未確定 → 法令を主出典に: ${lawPrimary.title}（${lawPrimary.url}）`);
      topic.source_url = lawPrimary.url;
      topic.source_title = lawPrimary.title;
      topic.source_provenance = lawPrimary.provenance;
      topic.source_confidence = lawPrimary.confidence;
    }
  }
  const sourceUnconfirmed = isSourceUnconfirmed(topic);
  if (sourceUnconfirmed) {
    console.log(`[source] 出典が未確定のため根拠としては渡さない: ${topic.source_url}`);
  }

  const supplementalSourceLabels = Array.isArray(topic.source_supplements)
    ? topic.source_supplements.map((source) => {
      const urlNo = String(source.url || '').match(/\/(\d{4})\.htm(?:[?#]|$)/);
      const no = source.no && source.no !== 'N/A' ? source.no : (urlNo && urlNo[1]);
      return `「${source.title || source.url}」（${no ? `No.${no}` : source.url}）`;
    }).filter(Boolean)
    : [];

  const sourceInstruction = !topic.source_url
    ? '- このテーマは公的URLが未指定です。source_url / source_title は空文字のまま出力してください。本文中で根拠を示す場合は「国税庁によると」等の一般的な表現に留めてください\n' + SOURCE_UNCONFIRMED_RULE
    : sourceUnconfirmed
      ? SOURCE_UNCONFIRMED_RULE
      : `- 出典として「${topic.source_title}」（${topic.source_url}）を参照すること` +
        (supplementalSourceLabels.length > 0
          ? `。補助出典: ${supplementalSourceLabels.join('、')}`
          : '');

  // 国税庁タックスアンサー / 関連レファレンス（必要な場合に優先して参考にする）
  const ntaRefs = getRefsForTopic(topic, 4);
  const ntaRefsList = ntaRefs.length > 0
    ? `\n\n═══ 関連する国税庁タックスアンサー / 公式情報（必要に応じて参考）═══\n以下は本テーマに関連しうる国税庁タックスアンサー等の公式情報です。\n必ずすべてを引用する必要はありませんが、原則確認・誤解整理・税目典型論点では優先的に参考にしてください。\nタックスアンサー番号は捏造せず、ここに掲載のものか確実に存在するもののみ記載すること。\n${formatRefsForPrompt(ntaRefs)}`
    : '';

  // 出典の「本文」をカタログから読み、プロンプトに含める。
  // タイトルとURLだけを渡していた頃は、LLM が出典を読まずに記憶で書き、
  // 読んでいない文書を引用する事故が続いた（2026-08-16 に判明）。
  // 主出典＋参考1件の全文を渡し、記憶ではなく本文を根拠にさせる。
  const materialBundle = sourceUnconfirmed ? null : materials.buildMaterialsBundle(topic, ntaRefs);
  const sourceBodyBlock = materialBundle ? materialBundle.sourceBody : '';
  topic.__rule_source_titles = (materialBundle?.pages?.sources || []).map(s => s.title).join(' ');
  if (sourceBodyBlock) {
    // 【主出典】/【参考】の行をそのまま出す。以前は No.4桁 だけ拾っていたため、
    // 質疑応答事例が主出典のときは参考のタックスアンサーしか表示されなかった。
    const labels = (sourceBodyBlock.match(/【(?:主出典|参考)】[^\n]*/g) || [])
      .map(l => l.replace(/国税庁\s*/, '').slice(0, 70));
    console.log(`[source] 出典本文をプロンプトに添付: ${labels.join(' ／ ')} (${sourceBodyBlock.length} 文字)`);
  } else if (topic.source_url) {
    // パンフレット等カタログ外の出典。従来どおりタイトル+URLのみで生成する。
    console.log(`[source] 出典本文なし（カタログ外）→ タイトル/URLのみ: ${topic.source_url}`);
  }

  // 出典の「図」（画像）。本文に数値が無く図にだけ書かれている事例があるため、
  // 主出典に図があれば画像そのものをモデルに渡す（2026-09-06 の事故対応）。
  // 図は主出典のものだけ。参考出典の図は渡さない（どちらの図か区別できなくなる）。
  const figureInfo = sourceUnconfirmed
    ? { figures: [], hasFigures: false, title: '' }
    : loadSourceFigures(topic);
  const sourceFigures = figureInfo.figures;
  for (const f of sourceFigures) f.sourceTitle = figureInfo.title;
  if (sourceFigures.length > 0) {
    console.log(`[source] 出典の図を添付: ${sourceFigures.length} 枚（${figureInfo.title}）`);
  }
  // 図はあるのに渡せなかった場合（ページ更新でハッシュ不一致・ファイル欠落など）は、
  // 図に書かれている内容を推測させない。ここを塞がないと数値が創作される。
  const figureGuardBlock = (figureInfo.hasFigures && sourceFigures.length === 0)
    ? '\n\n═══ 出典の図について ═══\nこの出典には図（画像）が含まれていますが、その画像は渡せていません。\n図に書かれている数値・続柄・関係を推測して書かないでください。\n設例の数値を自分で作ることも禁止です。図に依存する説明が必要な場合は、\n具体的な数値を出さずに判定の考え方だけを説明してください。'
    : '';

  // 税以外の論点（社会保険等）に触れるテーマは、所管官庁の出典を併せて渡す。
  // 国税庁のタックスアンサーは税以外を扱っていないため、これが無いと
  // 記事の主題が裏付けのないまま書かれる（2026-08-17 の社会保険記事）。
  const nonTaxBlock = buildNonTaxSourceBlock(topic);
  if (nonTaxBlock) {
    const found = findNonTaxSource(topic);
    console.log(`[source] 税以外の出典を添付: ${found.label}（${found.agency}）`);
  }

  // タックスアンサー未収録の国税庁資料（制度改正直後など）。
  // タックスアンサーと同等に参照させるが、主出典（source_url）にはしない。
  const refPagesBlock = buildReferencePagesBlock(topic);
  if (refPagesBlock) {
    const pages = findReferencePages(topic);
    console.log(`[source] 参考資料を添付: ${pages.map(p => p.label).join(' / ')}`);
  }

  // 国税庁 Q&A の原文。制度の細かい要件や例外は、タックスアンサーより
  // Q&A に詳しく書かれていることがある。
  // 2026-09-01: インボイス登録の取消しの記事が、届出書の期限（15日前）と
  // 経過措置による2年縛りを外した。どちらも Q&A にしか載っておらず、
  // カタログに入っていなかったため照合できなかった。
  const qaMaterials = [];
  const qaBlock = buildQaBlockForTopic(topic, qaMaterials);

  // 法令の原文（民法・戸籍法・不動産登記法等）と手続き機関のページ。相続の手続き段階から引く。
  const lawRefs = lawSources.refsForTopic(topic);
  const lawBlock = lawSources.buildLawProvisionBlock(lawRefs.articles) + lawSources.buildAgencyPagesBlock(lawRefs.pages);
  topic.source_bundle = [...new Set([...(topic.source_bundle || '').split(';').filter(Boolean),
    ...lawRefs.articles.map(a => `${lawSources.LAWS[a.key].short}${lawSources.articleLabel(a.num)}`)])].slice(0, 20).join(';');
  if (lawRefs.articles.length || lawRefs.pages.length) {
    console.log(`[source] 法令の原文を添付: ${lawRefs.articles.map(a => a.law + '第' + lawSources.articleLabel(a.num)).join('、') || 'なし'} ／ 機関ページ ${lawRefs.pages.length} 件`);
  }

  // 通達だけで決まる実務論点を記憶で補わせないため、原典の関係法令欄を橋渡しする。
  const tsutatsuBlock = (materialBundle ? materialBundle.chainBlock : '') + buildTsutatsuBlockFromSourceKankei(topic, { exclude: materialBundle?.chain.attached || [] });
  if (tsutatsuBlock) {
    const refs = findTsutatsuFromSourceKankei(topic);
    const labels = refs.map(c => {
      const provision = findProvision(c.no, c.circular);
      return provision ? provision.short + c.no : c.matched;
    });
    console.log(`[source] 通達の原文を添付: ${labels.join('、')}`);
  }
  let ntaRefsBlock = ntaRefsList + sourceBodyBlock + figureGuardBlock + nonTaxBlock + refPagesBlock + qaBlock + lawBlock + tsutatsuBlock;

  // 近年の税法改正論点（テーマが影響範囲なら参考にする。無理に書かない）
  //
  // 以前は topic.freshness_sensitive が真のトピックにしか渡していなかった。
  // だが実測するとフラグが立っているのは 1,800 件中 10 件（1%）だけで、
  // 99% のトピックではこの経路が最初から機能していなかった。
  // 新セグメント由来のトピック（scenario-expansion）は既定 false になるため、
  // 新しく増えたテーマほど改正情報が届かないという逆の挙動になっていた。
  // 2026-08-18 の少額減価償却資産の特例（出典が令和7年4月1日現在法令等のままで
  // 改正未反映）も、このトピックがフラグ無しだったため改正情報が渡らなかった。
  //
  // getChangesForTopic 自身が税目とペルソナで絞り込み、上限2件、
  // status が expired / historical_reference のものは返さない作りなので、
  // フラグによる二重の絞り込みは無くてよい。
  const lawChanges = getChangesForTopic(topic, 2);
  let lawChangesBlock = lawChanges.length > 0
    ? `${LAW_CHANGES_HEADING}${formatChangesForPrompt(lawChanges)}`
    : '';
  const planBlock = articlePlan.enabled() ? await articlePlan.prepareArticlePlan(topic, {
    existing: [...(materialBundle?.pages.sources || []), ...(materialBundle?.chain.attached || []),
      ...qaMaterials, ...lawRefs.articles,
      ...(tsutatsuBlock ? findTsutatsuFromSourceKankei(topic) : [])],
    references: [...ntaRefs, { url: topic.source_url }, ...(topic.source_supplements || [])], changes: lawChanges,
  }) : '';
  lawChangesBlock += planBlock + (planBlock && sourceUnconfirmed ? `\n${SOURCE_UNCONFIRMED_RULE}` : '');
  // 差し戻しと同じく、計画がW規則を持つときは出典側の重複行を外す。
  if (WRITER_RULES.every(rule => planBlock.includes(rule))) {
    ntaRefsBlock = ntaRefsBlock.split('\n').filter(line => !WRITER_RULES.includes(line.replace(/^\d+\.\s*/, ''))).join('\n');
  }

  const typeInstruction = ARTICLE_TYPE_INSTRUCTIONS[articleType] || '';

  const wordCount = wordCountGuideFor({
    articleType, intentType: topic.intent_type, articleRole,
  });
  const roleLabel = articleRole === 'main' ? '本命記事' : '補強記事';
  const checklist = ARTICLE_TYPE_CHECKLIST[articleType] || [];

  const searchIntent   = topic.search_intent || '';
  const readerProblem  = topic.reader_problem || '';
  const successOutcome = topic.success_outcome || '';
  const primaryQuestion = topic.primary_question || '';

  const systemPrompt = `あなたは日本の税理士事務所（毛利順活税理士事務所）のブログライターです。
${persona.label}が実務で直面する税務上の疑問に答える、検索意図に合った独自価値のある記事を書いてください。

═══ 最上位ルール ═══
この記事の目的は「記事の量産」ではなく「読者の検索意図に正確に応え、独自の価値を提供すること」です。
記事は、検索順位を取るためだけではなく、特定の悩みを持つ見込み客が判断・行動しやすくなるために作るものです。
SEOはその結果として取りにいきます。単なる言い換えや薄い量産記事は禁止です。

以下の順で優先してください:
1. 読者が検索した疑問に直接答える
2. 他のサイトにはない具体性・実務性を提供する
3. 結果として「この税理士事務所に相談してみよう」と思わせる

═══ 企画メタ情報（この記事の設計意図）═══
検索意図: ${searchIntent || '（テーマから推測してください）'}
読者の課題: ${readerProblem || '（テーマから推測してください）'}
読者が得られる到達点: ${successOutcome || '（テーマから推測してください）'}
中心疑問: ${primaryQuestion || '（テーマから推測してください）'}

═══ 記事の役割: ${roleLabel} ═══
${articleRole === 'main'
  ? `この記事は「本命記事」です。
- このテーマの入口・全体像を提供する記事です
- 原則・基本ルールを網羅的に解説してください
- 補強記事で掘り下げる例外・応用には深入りせず、基本の理解を優先してください`
  : `この記事は「補強記事」です。
- 本命記事では扱いきれない例外・応用・具体例を深掘りする記事です
- 原則の説明は最小限（3行以内の要約）に留め、すぐに本題に入ってください
- 「原則は理解している読者」を想定し、応用的な内容に集中してください`}

═══ 記事タイプ別の構成指示 ═══
${typeInstruction}

═══ 記事タイプの必須要素チェックリスト ═══
この記事タイプ（${articleType}）では、以下の要素を必ず本文に含めてください:
${checklist.map((item, i) => `${i + 1}. ${item}`).join('\n')}

═══ 出典・根拠の引用ルール ═══
以下の優先順位で根拠を示してください:
1. 国税庁タックスアンサー（No.XXXX形式で番号を明記。必要な場合に優先して参考にする）
2. 法令・通達（条文番号を明記。例：「消費税法第7条」「所得税法第37条第1項」）
3. 国税庁公式ページ・パンフレット・e-Tax手続案内
4. 自社の実務観点による整理・解説（「実務上の一般的な取り扱いとして」等、根拠の強さを明示）

タックスアンサー活用の位置づけ:
- 「必ず全記事で使う」ものではなく、「必要な場合に優先して参考にする」
- 原則確認・制度の基本整理・よくある誤解の確認・税目ごとの典型論点の洗い出しには有力に使う
- 業種別具体例・実務フロー・ケース判断では、無理に毎回タックスアンサーに寄せなくてよい
- 番号は正確に記載し、存在しない番号を捏造しないこと
- 不確かな場合は番号を省略し、「国税庁のウェブサイトで確認できます」と案内すること

出典の禁止事項:
- タックスアンサーの要約や言い換えだけで記事を作ること
- 見出しだけ焼き直すこと
- 原則だけで終わること（必ず例外・実務上の注意・相談の境目を加えること）
${sourceInstruction}${ntaRefsBlock}${lawChangesBlock}

═══ コンテンツ構成ルール ═══
1. 結論ファースト: 冒頭で「この記事で分かること」「結論」を1〜2文で示す
2. 対象読者の明示: 「誰にとっての記事か」を冒頭で明確にする
3. 原則→例外の順序: 原則を先に述べ、例外は後から補足する
4. 実務メモ: 税理士ならではの実務上の注意点・コツを随所に挟む（「実務上は○○に注意が必要です」）
5. 相談の目安: 「自分で判断できる範囲」と「専門家に相談すべき範囲」の境界を示す
6. テーブルの活用: 比較・一覧・チェックリスト・計算結果は積極的にGFMテーブルで表現する

═══ SEOルール ═══
- summary（meta description）は「○○を解説します」のような曖昧な文言ではなく、記事の結論や具体的な情報を含む文にすること
- h2見出しにはテーマのキーワードを自然に含めること
- 見出しの階層は h2 → h3 の順で使い、h1 は使わないこと（テンプレート側で自動出力）
- 記事タイトルと内容に乖離がないこと

═══ 顧客獲得ルール ═══
- 記事の主目的は「情報提供」であり、営業色を出さないこと
- 記事の終盤またはまとめ部分で、以下を自然に示すこと:
  - 自力で進めやすいケース
  - 専門家に相談した方がよいケース
  - 相談すると何が整理できるか
- 「税理士に相談すべきケース」は、記事の文脈の中で自然に言及する（専用セクションを作らない）
- 本文中で「当事務所では〜」「弊所では〜」等の自己PRは一切行わない
- 免責事項の後に置く相談導線のみが唯一の営業接点とする
- 目的は問い合わせを無理に増やすことではなく、相談すべき読者が自然に相談しやすくなること

═══ 文体・トーン ═══
- 税理士事務所として穏当で信頼感のある文体にすること
- 「です・ます」調で統一すること
- 読者（${persona.label}）に直接語りかける視点で書くこと
- 他のペルソナ（他業種）の話題には触れず、このペルソナに集中すること

═══ 禁止事項 ═══
- 誇大表現（「必ず節税」「絶対安心」「確実に節税」「100%節税」等）は使用禁止
- 「受賞歴」「最優秀」「No.1税理士」等の自称・権威付けは禁止
- 断定を避け、「〜の場合があります」「〜が一般的です」等の穏当な表現を使うこと
- 事実（法令・通達）と解釈（実務上の判断）を混同しないこと
- 本文中に他の記事への直接リンクは挿入しないこと（関連記事の導線はサイト側で自動生成します）

═══ 末尾の必須要素 ═══
- 記事末尾に必ず以下の免責事項ブロックを含めること（文言は変更しない）:
  「本記事は情報提供を目的として作成しており、特定の税務判断を推奨するものではありません。実際の税務処理・申告については、税理士等の専門家にご相談ください。個別事情によって結論が異なる場合があります。」
- 免責事項の後に、以下の相談導線を自然に入れること（営業色を排した文脈で）:
  「${cta}」
  「毛利順活税理士事務所では、初回のご相談を無料で承っております。お気軽にお問い合わせください。」

═══ 記事のヒント ═══
${topic.hint}${replacementOutlineBlock}`;

  const revisions = getRecentRevisionComments(3);
  let revisionHint = '';
  if (revisions.length > 0) {
    const items = revisions.map(r => `- ${r.comment}`).join('\n');
    revisionHint = `\n\n過去の記事で以下のレビュー指摘がありました。同様の問題を避けてください:\n${items}`;
  }

  // 強い形式指定（retry 時）。frontmatter はシステム側で再構築するが、
  // 本文の構造崩れ（h2 不足・前置き混入）を防ぐために明示する。
  if (strictFormat) {
    revisionHint += `\n\n═══ 出力フォーマット厳守（必須）═══
- 出力は必ず frontmatter の \`---\` から開始する
- コードブロック（\`\`\`）で全体を囲まない
- frontmatter と Markdown 本文以外の説明文・前置きを書かない
- 本文には h2（## ）見出しを3個以上含める
${ARTICLE_TYPE_CHECKLIST[topic.article_type] && (topic.article_type === 'comparison_decision' || topic.article_type === 'filing_practice' || topic.article_type === 'case_study')
  ? '- この記事タイプでは GFM テーブル（| 列 | 列 | と |---|---|）を必ず1つ以上含める'
  : ''}`;
  }

  // 本文長の下限割れリトライ。何文字足りないかを具体的に伝え、
  // 「水増しではなく中身で埋める」方向を指示する。
  if (shortfall && shortfall.min) {
    const need = Math.max(0, shortfall.min - shortfall.produced);
    revisionHint += `\n\n═══ 本文が短すぎたため再生成（必須）═══
前回の出力は本文 ${shortfall.produced} 文字で、下限 ${shortfall.min} 文字に ${need} 文字届いていません。
今回は必ず ${shortfall.min} 文字以上にしてください。

【増やし方（この順で検討する。水増しは禁止）】
1. 「実際によくあるケース」を 2〜3 個入れる（具体的な金額・状況を伴うもの）
2. 判断が分かれる境目を条件別に分解する（「Aなら〜、Bなら〜」）
3. よくある間違いを「なぜ間違えるのか」の原因まで書く
4. 帳簿・証憑の具体的な書き方を記載例つきで示す
5. FAQ を 3〜5 問入れる（本文の焼き直しではなく周辺の疑問）

❌ 同じ内容の言い換え、前置きの引き伸ばし、「〜が重要です」だけの段落で
   字数を稼ぐことは禁止。内容が増えていない増量は品質欠陥として扱う。`;
  }

  // 本文長の上限超過リトライ。何文字削るかを具体的に伝える。
  // プロンプトの指示値は受入基準より低く設定済み（キャリブレーション）なので、
  // ここに来る時点で想定より長い出力になっている。
  if (shortfall && shortfall.max) {
    const over = Math.max(0, shortfall.produced - shortfall.max);
    revisionHint += `\n\n═══ 本文が長すぎたため再生成（必須）═══
前回の出力は本文 ${shortfall.produced} 文字で、上限 ${shortfall.max} 文字を ${over} 文字超えています。
今回は必ず ${shortfall.max} 文字以内にしてください。目標は ${Math.floor(shortfall.max * 0.92)} 文字前後です。

【削り方（この順で検討する）】
1. 表の行数を減らす（最重要の3〜4行に絞る）
2. ケース・例示の数を減らす（代表 1〜2 個に絞る）
3. 同じ内容の言い換え・前置き・重複する注意書きを削除する
4. FAQ を 3 問程度に絞る
5. 「専門家に相談した方がいいケース」を 3〜4 項目に絞る

❌ 以下は削ってはいけない（削ると記事として成立しない）:
   リード文 / まず結論 / 判断ポイント / チェックリスト / 免責文 / CTA
❌ 途中で打ち切らないこと。まとめ・免責文・CTA まで必ず完結させたうえで
   上限内に収めること。`;
  }

  const sourceUrl      = topic.source_url || '';
  const sourceTitle    = topic.source_title || '';
  const relatedSlug    = pairedTopic ? (pairedTopic.url_slug || pairedTopic.slug) : '';
  const relatedTitle   = pairedTopic ? pairedTopic.title : '';
  const relatedLinkText = pairedTopic ? (RELATED_LINK_TEXTS[pairedTopic.article_type] || 'あわせて読みたい') : '';

  const userPrompt = `以下の条件でブログ記事の下書きを1本作成してください。

テーマ: ${topic.title}
ターゲット読者: ${persona.label}
カテゴリ: ${topic.category}
記事タイプ: ${articleType}
記事の役割: ${roleLabel}${revisionHint}

【記事作成前の計画（出力には含めない）】
記事を書き始める前に、以下を内部的に整理してから執筆してください:
1. 検索意図: 「${searchIntent || topic.title}」— この疑問に直接答えているか？
2. 読者の課題: 「${readerProblem || '（テーマから推測）'}」— この迷いを解消できているか？
3. 読者が得られる到達点: 「${successOutcome || '（テーマから推測）'}」— この状態に導けているか？
4. 必須要素チェック: ${checklist.join(' / ')} — すべて本文に含められるか？
5. テーブルを使って整理すべき情報はあるか？
6. 自力で進めやすいケースと、専門家に相談すべきケースの境目を自然に示せているか？

以下の形式でそのまま出力してください（コードブロック不要）:

---
title: "${topic.title}"
slug: "${topic.url_slug || topic.slug}"
category: "${topic.category}"
primary_persona: "${topic.persona}"
secondary_persona: ""
article_type: "${articleType}"
article_role: "${articleRole}"
related_slug: "${relatedSlug}"
related_title: "${relatedTitle}"
related_link_text: "${relatedLinkText}"
source_url: "${sourceUrl}"
source_title: "${sourceTitle}"
search_intent: "${searchIntent}"
reader_problem: "${readerProblem}"
success_outcome: "${successOutcome}"
primary_question: "${primaryQuestion}"
macro: "${topic.macro || ''}"
cluster: "${topic.cluster || ''}"
subcluster: "${topic.subcluster || ''}"
tax_domain: "${topic.tax_domain || ''}"
business_stage: "${topic.business_stage || ''}"
life_stage: "${topic.life_stage || ''}"
pain_point: "${topic.pain_point || ''}"
procedure_stage: "${topic.procedure_stage || ''}"
topic_id: "${topic.slug || ''}"
target_query: "${topic.target_query || ''}"
secondary_queries: "${Array.isArray(topic.secondary_queries) ? topic.secondary_queries.join(',') : ''}"
intent_type: "${topic.intent_type || ''}"${formatReplacementFrontmatter(topic.replaces)}
summary: "（記事の結論や具体的な情報を含む自然な文章。120文字以内。「○○を解説します」のような曖昧な表現ではなく、読者が検索結果で見て「これが知りたかった」と思える内容にすること）"
review_status: "draft"
review_comment: ""
approved_at: ""
publish_at: ""
published_at: ""
pr_number: ""
preview_url: ""
created_at: "${now}"
updated_at: "${now}"
---

（Markdown本文 ${wordCount}）`;

  // 本文生成は content-model 経由（CONTENT_MODEL_PROVIDER=anthropic なら
  // CONTENT_MODEL + prompt caching、失敗時は呼び出し元へ返す）。
  // 固定ルールは article-prompt-static の STATIC_RULES（キャッシュ対象）に集約。
  // userPrompt/systemPrompt の従来文面はフォールバック互換のため温存しつつ、
  // builder の中間表現を主経路にする。
  const promptIR = buildGenerationPrompt({
    topic, persona, cta, articleType, articleRole,
    ntaRefsBlock, lawChangesBlock, revisionHint,
    relatedSlug, relatedTitle, relatedLinkText, now,
    // ペア記事情報: タイトル主題の重複防止のため、相手記事の役割・中心疑問を渡す
    pairedTopic, pairedArticleType: pairedTopic && pairedTopic.article_type,
    pairedArticleRole: pairedTopic && pairedTopic.article_role,
    replacementOutlineBlock,
    sourceFigures,
  });
  // Gatewayの出力枠はcontent-model側で固定し、字数からの見積もりを使わない。
  // Anthropicの出力枠は「受入上限の文字数に相当するトークン数」に固定する（記事タイプ別）。
  // プロンプトでの字数指示は努力目標で超過を防ぎきれないが、max_tokens は
  // 途中切れを防ぐため、受入上限の 1.15 倍まで収まる枠を確保する。
  // 実測 0.874 token/文字（2026-08-15, Claude Sonnet 4.6, 日本語）。
  const maxTokens = contentModel.resolveProvider() === 'gateway' ? undefined : maxTokensFor({
    articleType, intentType: topic.intent_type, articleRole,
  });
  const result = await contentModel.generateContent(promptIR, { maxTokens });
  assertCompleteBody(result);
  // raw を返す（frontmatter 正規化は呼び出し側 generateArticle で行う）。
  // provider/model は content-model がログ出力済み。
  // 出力上限に達した本文は、後処理や免責文の補完へ渡さない。
  return {
    raw: result.text || '',
    provider: result.provider,
    model: result.model,
    stopReason: result.stopReason || null,
  };
}

// ── 本文末尾の完全性チェック ───────────────────────────────────────
// max_tokens 到達 / LLM 早期終端による途中打ち切りを検出する。
// 正常な記事は disclaimer + CTA の段落で終わるため、本文末尾が
// 句点 / 閉じ括弧 / 改行 で終わるはず。それ以外で終わっていれば打ち切り疑い。
function checkBodyTailComplete(body) {
  if (!body || typeof body !== 'string') return { ok: false, reason: 'empty' };
  const tail = body.replace(/\s+$/, '');           // 末尾空白除去
  const lastChar = tail.slice(-1);
  // 正常終端: 句点・記号・閉じタグ・閉じ括弧
  const COMPLETE_END = /[。！？）」』\]\>]/;
  if (COMPLETE_END.test(lastChar)) return { ok: true };
  // 「</strong>」「---」で終わるパターンも許容
  if (/<\/strong>\s*$/.test(tail) || /-{3,}\s*$/.test(tail)) return { ok: true };
  return { ok: false, reason: `末尾が「${tail.slice(-20)}」で句点なし — truncation 疑い` };
}

// ── LLM raw 出力に免責文が含まれているか判定 ────────────────────────
// ensureDisclaimer() は免責文がなければ自動補完してしまうため、
// それを検出するには postProcess 前の raw に対して判定する必要がある。
//
// 2026-06-25 のリグレッション事例:
//   LLM が「免税事業者・簡易」で途中切断 → 免責文が含まれない
//   → ensureDisclaimer が免責文を自動付与
//   → postProcess 後の末尾が「。」になり checkBodyTailComplete を通過
//   → 警告ゼロで draft 化 → user が気付くまで放置
function rawHasDisclaimer(raw) {
  if (!raw) return false;
  return /本記事は.{0,30}情報提供/.test(raw) ||
         /個別事情によって結論が異なる/.test(raw);
}

// ── 書き上がった本文を見て、適用漏れの論点別ルールを反映させる ─────
//
// 論点別ルールと参考資料の判定は企画メタ（title / search_intent / pain_point 等）の
// 語句一致で行っている。だが企画メタは「何を書く予定か」でしかなく、
// 「実際に何を書いたか」は本文にしかない。
//
// 実例（2026-08-19）: 「電気工事・配管の資格更新費や専用工具は経費になる？」は
// 企画メタに「減価償却」「少額」「耐用年数」のいずれも含まないが、工具の話をすれば
// 本文は当然に減価償却の閾値表を書く。結果、令和8年度改正（40万円未満）を反映させる
// ルールが一度も渡らず、古い30万円だけの表が生成された。
//
// 記事を捨てるのではなく、不足していたルールと参考資料を渡して直させる。
async function applyMissingRulesToBody(content, topic, articleType, intentType) {
  if (process.env.RULE_FIX_MODE === 'rewrite' && process.env.RULE_POSTFIX !== 'off') {
    return rewriteMissingRulesToBody(content, topic, articleType, intentType);
  }
  const { body } = parseFrontmatter(content);
  const result = await require('./lib/body-patches').postfixRules(body, {
    topic, articleType, intentType,
    cta: CTA_MAP[topic.persona] || 'ご不明な点がございましたらお気軽にご相談ください。',
  });
  return { ...result, content: result.applied ? rebuildWithBody(content, result.body) : content };
}

async function rewriteMissingRulesToBody(content, topic, articleType, intentType) {
  const { meta, body } = parseFrontmatter(content);
  const missingRules = findUnappliedRules(topic, body);
  const missingRefs  = findUnappliedReferencePages(topic, body);

  // 本文が引いている通達の原文を添える。
  // 番号が正しくても内容の性質を取り違える誤りがあったため
  // （2026-08-20: 所基通37-14 は任意の取扱いなのに「按分が必要」と書いた）、
  // 原文を見せて記述が合っているか確かめさせる。
  const cited = checkCitations(body);
  const known = cited.citations.filter(c => c.found);
  const provisionBlock = buildProvisionBlock(known.map(c => ({ no: c.no, circular: c.circular })));

  if (missingRules.length === 0 && missingRefs.length === 0 && cited.citations.length === 0) {
    return { content, applied: false };
  }

  const names = [
    ...missingRules.map(r => r.key),
    ...missingRefs.map(r => r.key),
    ...cited.citations.map(c => c.matched),
  ].join(', ');
  if (cited.unknown.length) {
    console.warn(`[rules] ⚠ カタログに無い通達番号: ${cited.unknown.map(u => u.matched).join(', ')}`);
  }
  if (known.length) {
    console.log(`[rules] 通達の原文を添付: ${known.map(c => c.matched).join(', ')}`);
  }
  console.warn(`[rules] ⚠ 本文に企画メタで予測できなかった論点あり → 反映させます: ${names}`);

  const RULE_SEP = `

`;
  const rulesBlock = missingRules.length
    ? `

═══ この記事に必ず適用する論点別ルール（正確性・最優先）═══
${missingRules.map(r => r.text).join(RULE_SEP)}`
    : '';
  const refsBlock = formatReferencePages(missingRefs);

  const comment = [
    'この記事の本文には、企画時に想定していなかった論点が含まれています。',
    '添付した論点別ルールと参考資料に合っていない記述があれば、その箇所だけを最小限修正してください。',
    'すでに正しい場合は、本文を一切変更せずそのまま全文出力してください。',
    '添付資料に書かれていないことを補って書かないでください。',
    // 通達は「〜を認めるものとする」という書き方が多く、任意の取扱いを
    // 義務のように書き換える誤りが起きた（2026-08-20 所基通37-14）。
    // 原文を添えたうえで、記述が原文と合っているかを直させる。
    ...(provisionBlock ? [
      '添付した通達の原文と、本文の記述が食い違っていないか見てください。',
      'とくに「〜が必要」「〜しなければならない」と書いている箇所が、',
      '原文では「〜することができる」「〜を認めるものとする」という',
      '任意の取扱いになっていないかを確かめ、食い違っていれば直してください。',
    ] : []),
    ...(cited.unknown.length ? [
      `本文の「${cited.unknown.map(u => u.matched).join('」「')}」は、`,
      '国税庁の通達カタログに存在しない条番号です。',
      '正しい番号が分からない場合は、条番号を書かずに内容だけを記述してください。',
      '推測で別の番号に置き換えないでください。',
    ] : []),
    // 2026-08-21: 「確認し」と書いたため、LLM が確認作業そのものを文章にして
    // 本文の先頭に書き、それが記事として公開されかけた。
    // 出力は記事の本文だけであることを明示する。
    '【出力の形式】出力は記事の本文（Markdown）だけにしてください。',
    '検討の過程・確認結果・修正方針の説明を本文に書かないでください。',
    '「差し戻しコメント」「論点別ルール」「該当箇所」などの語を本文に登場させないでください。',
    '本文は元の書き出しからそのまま始めてください。',
  ].join('');

  const p1 = partial.buildTargetedPrompt(meta, comment, body, `${refsBlock}${provisionBlock}${rulesBlock}`);
  let revised;
  try {
    revised = postProcessBodyOnly((await callSimpleOpenAI({ system: p1.system, user: p1.user }, 12000, { kind: 'body' })).text);
  } catch (e) {
    if (e.contentBodyTruncated) throw e;
    console.warn(`[rules] ⚠ ルール反映の再生成に失敗（${e.message}）→ 元の本文を維持します`);
    return { content, applied: false, failed: true, names };
  }

  // LLM が検討過程を本文の前に書いてしまった場合は取り除く。
  // 短縮ガードは縮んだときしか反応せず、前置きが足されて「増えた」場合は
  // 素通りしていた（2026-08-21 に記事へ混入）。
  const pre = partial.stripAnalysisPreamble(body, revised);
  if (pre.stripped) {
    console.warn(`[rules] ⚠ 本文の前に検討過程が書かれていたので除去しました（${pre.stripped.length} 文字）`);
    logRawOutput('除去した前置き', pre.stripped);
    revised = pre.body;
  }

  // 除去しても作業指示側の語彙が残っているなら、本文を作り替えている。
  // 記事を壊すより元の本文を維持するほうが安全なので破棄する。
  const contamination = partial.findInternalProcessWords(revised);
  if (contamination.contaminated) {
    console.warn(`[rules] ⚠ 本文に作業用の語が混入（${contamination.words.join(', ')}）→ 元の本文を維持します`);
    logRawOutput('混入したルール反映の出力', revised);
    return { content, applied: false, failed: true, names };
  }

  // 本文が壊れていないかは既存のガードで判定する（差し戻し再生成と同じ基準）。
  const guard = partial.isBodyShrinkageSuspicious(body, revised, 0.6);
  if (guard.suspicious) {
    console.warn(`[rules] ⚠ ルール反映の結果が異常（${guard.reason}）→ 元の本文を維持します`);
    logRawOutput('ルール反映の LLM 生出力', revised);
    return { content, applied: false, failed: true, names };
  }

  const len = checkBodyLength(revised, articleType, intentType);
  if (len.tooLong) {
    console.warn(`[rules] ⚠ ルール反映で上限超過（${len.produced} / ${len.max}）→ 元の本文を維持します`);
    return { content, applied: false, failed: true, names };
  }

  console.log(`[rules] ルールを反映しました（${body.trim().length} → ${revised.trim().length} 文字）`);
  return { content: rebuildWithBody(content, revised), applied: true, names };
}

// ── 新規記事を生成し、frontmatter を保証して返す（retry 付き）─────
// 1. 本文生成（content-model）
// 2. normalizeGeneratedDraft で frontmatter をシステム側から再構築
// 3. 本文 h2 が0個など形式異常なら、strictFormat で1回だけ再生成
// 4. 超過は段落の短縮を一度だけ行い、不足は警告する（切り戻し変数あり）
// 5. ルールの部分修正後も字数・完結性を点検し、必要な警告を残す
// ── タイトルが確定できなかったときに、本文からタイトルだけ作り直す ─────
// 2026-08-25: モデルがタイトルを出せず「[要レビュー] {slug}」の仮置きのまま
// 下書きが出来た。本文は6,807文字あり完成していたので、タイトルだけ引き直せば済む。
// 失敗したら仮置きのままにする（承認側で止まる）。
async function retryTitleOnce(body, topic) {
  const { system, user } = buildRetitlePrompt(body, topic);

  const raw = (await callSimpleOpenAI({ system, user }, 200)).text;
  const candidate = raw.split(/\r?\n/)[0].replace(/^["'「『]|["'」』]$/g, '').trim();
  const check = checkLlmTitle(candidate, { macro: topic.macro, article_type: topic.article_type });
  if (!check.ok) {
    console.warn(`[generate] タイトル再取得も不採用（${check.reasons.join(' / ')}）: "${candidate}"`);
    return null;
  }
  return candidate;
}

function isUsableSummary(value) {
  const summary = String(value || '').trim();
  return summary.length >= 10 && summary.length <= 200 && !/^（.*）$/.test(summary);
}

async function retrySummaryOnce(body, topic, currentSummary) {
  const lead = String(body || '').split(/^##\s+/m)[0].trim().slice(0, 500);
  const system = [
    'あなたは日本の税務ブログの編集者です。記事本文に合った要約を1つ作ります。',
    '制約:',
    '- 120文字以内。',
    '- 先頭60文字以内に主検索語の語と記事の結論を置く。',
    '- 記事に書かれていない内容を足さない。',
    '出力は要約の文字列のみ。前置きも引用符も付けない。',
  ].join('\n');
  const user = [
    `主検索語: ${topic.target_query || ''}`,
    `現在の要約: ${currentSummary || ''}`,
    '',
    '# 本文の冒頭',
    lead,
  ].join('\n');
  const raw = (await callSimpleOpenAI({ system, user }, 250)).text;
  const candidate = raw.split(/\r?\n/)[0].replace(/^["'「『]|["'」』]$/g, '').trim();
  return isUsableSummary(candidate) ? candidate : null;
}

async function generateArticle(dateStr, topic, pairedTopic) {
  const now = new Date().toISOString();
  let gen = await generateWithContentModel(dateStr, topic, pairedTopic, false);
  let normalized = normalizeGeneratedDraft(postProcess(gen.raw), topic, { now, pairedTopic });

  if (normalized.bodyH2Count === 0) {
    console.warn(`[generate] 本文に h2 見出しが0個（形式異常の可能性）→ strictFormat で1回再生成`);
    try {
      const retryGen = await generateWithContentModel(dateStr, topic, pairedTopic, true);
      const retryNorm = normalizeGeneratedDraft(postProcess(retryGen.raw), topic, { now, pairedTopic });
      gen = retryGen;
      if (retryNorm.bodyH2Count > 0) {
        normalized = retryNorm;
        console.log('[generate] 再生成で h2 見出しを確保しました');
      } else {
        console.warn('[generate] 再生成後も h2 が0個。frontmatter は保証済みのため本文をそのまま採用します');
        normalized = retryNorm;
      }
    } catch (e) {
      console.warn(`[generate] strictFormat 再生成失敗（${e.message}）→ 初回結果を使用`);
    }
  }

  // ── 本文長チェック（旧動作は明示した場合だけ）────────────────
  // プロンプトの指示値は受入基準を LENGTH_OVERSHOOT で割った値
  // （article-prompt-static.js のキャリブレーション）。それでもレンジを
  // 外れた場合、既定は超過の短縮だけ。不足の増量・全文再生成は明示時だけ。
  const articleTypeForLen = topic.article_type || 'basic_explainer';
  let lenCheck = checkBodyLength(normalized.content, articleTypeForLen, topic.intent_type);
  if (!lenCheck.ok && ((lenCheck.tooLong && process.env.LENGTH_FIX_MODE === 'regenerate')
    || (lenCheck.tooShort && process.env.LENGTH_RETRY_SHORT === 'true'))) {
    const dir = lenCheck.tooShort ? '短い' : '長い';
    const bound = lenCheck.tooShort
      ? `下限 ${lenCheck.min} 文字`
      : `上限 ${lenCheck.max} 文字`;
    console.warn(
      `[generate] 本文が${dir}（${lenCheck.produced} 文字 / ${bound}）→ ${lenCheck.tooShort ? '増量' : '圧縮'}指示つきで1回再生成`,
    );
    try {
      // shortfall に min を渡すと増量指示、max を渡すと圧縮指示になる
      const hint = lenCheck.tooShort
        ? { produced: lenCheck.produced, min: lenCheck.min }
        : { produced: lenCheck.produced, max: lenCheck.max };
      const retryGen = await generateWithContentModel(dateStr, topic, pairedTopic, false, hint);
      const retryNorm = normalizeGeneratedDraft(postProcess(retryGen.raw), topic, { now, pairedTopic });
      const retryLen = checkBodyLength(retryNorm.content, articleTypeForLen, topic.intent_type);
      // 意図と逆方向に動いた結果は採用しない（短くしたいのに伸びた等）。
      const improved = retryNorm.bodyH2Count > 0 && (
        lenCheck.tooShort
          ? retryLen.produced > lenCheck.produced
          : retryLen.produced < lenCheck.produced
      );
      if (improved) {
        gen = retryGen;
        normalized = retryNorm;
        lenCheck = retryLen;
        console.log(
          `[generate] 再生成で ${retryLen.produced} 文字に${retryLen.ok ? '（レンジ内）' : '（レンジ外のまま）'}`,
        );
      } else {
        console.warn(
          `[generate] 再生成が改善しなかった（${retryLen.produced} 文字）→ 初回結果を維持`,
        );
      }
    } catch (e) {
      console.warn(`[generate] 文字数調整の再生成に失敗（${e.message}）→ 初回結果を使用`);
    }
  }

  if (lenCheck.tooLong && process.env.LENGTH_FIX_MODE !== 'regenerate') {
    const { body } = parseFrontmatter(normalized.content);
    const shortened = await require('./lib/body-patches').shortenBody(body, {
      topic, articleType: articleTypeForLen, intentType: topic.intent_type,
      cta: CTA_MAP[topic.persona] || 'ご不明な点がございましたらお気軽にご相談ください。',
    });
    if (shortened) {
      normalized = { ...normalized, content: rebuildWithBody(normalized.content, shortened), body: shortened };
      lenCheck = checkBodyLength(normalized.content, articleTypeForLen, topic.intent_type);
    }
  }

  // ── タイトルが仮置きに落ちていたら、本文から1回だけ作り直す ──────
  // 仮置き（[要レビュー] {slug}）のまま出すと、レビュー画面に slug が並び、
  // 承認もできない。本文は出来ているので、タイトルだけ引き直せば救える。
  if (isPlaceholderTitle(normalized.title)) {
    console.warn('[generate] タイトルが仮置きのまま → 本文からタイトルだけ1回作り直します');
    try {
      const retitled = await retryTitleOnce(normalized.body, topic);
      if (retitled) {
        const renorm = normalizeGeneratedDraft(normalized.content, topic, {
          now, pairedTopic, titleOverride: retitled,
        });
        if (!isPlaceholderTitle(renorm.title)) {
          normalized = renorm;
          console.log(`[generate] タイトルを作り直しました: "${renorm.title}"`);
        }
      } else {
        console.warn('[generate] タイトルを作り直せませんでした → 仮置きのまま（承認側で止まります）');
      }
    } catch (e) {
      console.warn(`[generate] タイトル作り直しに失敗（${e.message}）→ 仮置きのまま`);
    }
  }

  // ── 狙う検索語の機械点検。題名・要約だけを各1回まで作り直す ─────
  let seoIssues = [];
  if (topic.target_query) {
    let seo = lintSeo({
      title: normalized.title,
      summary: normalized.summary,
      body: normalized.body,
      target_query: topic.target_query,
      secondary_queries: topic.secondary_queries,
    });

    try {
      const retitle = await retitleForSeo({
        title: normalized.title, summary: normalized.summary, body: normalized.body,
        topic, seoFails: seo.fails, retry: retryTitleOnce, lintSeo, checkTitle: checkLlmTitle,
      });
      if (retitle.accepted) {
        normalized = normalizeGeneratedDraft(normalized.content, topic, {
          now, pairedTopic, titleOverride: retitle.title, summaryOverride: normalized.summary,
        });
        seo = lintSeo({
          title: normalized.title, summary: normalized.summary, body: normalized.body,
          target_query: topic.target_query, secondary_queries: topic.secondary_queries,
        });
        console.log(`[seo] 題名を作り直しました: "${normalized.title}"`);
      }
    } catch (e) {
      console.warn(`[seo] 題名の作り直しに失敗（${e.message}）→ 元の題名を維持`);
    }

    if (seo.fails.includes('summary_missing_query')) {
      try {
        const resummary = await retrySummaryOnce(normalized.body, topic, normalized.summary);
        if (resummary) {
          const retriedSeo = lintSeo({
            title: normalized.title, summary: resummary, body: normalized.body,
            target_query: topic.target_query, secondary_queries: topic.secondary_queries,
          });
          const before = seo.fails.filter(code => code.startsWith('summary_')).length;
          const after = retriedSeo.fails.filter(code => code.startsWith('summary_')).length;
          if (after < before) {
            normalized = normalizeGeneratedDraft(normalized.content, topic, {
              now, pairedTopic, titleOverride: normalized.title, summaryOverride: resummary,
            });
            seo = lintSeo({
              title: normalized.title, summary: normalized.summary, body: normalized.body,
              target_query: topic.target_query, secondary_queries: topic.secondary_queries,
            });
            console.log('[seo] 要約を作り直しました');
          }
        }
      } catch (e) {
        console.warn(`[seo] 要約の作り直しに失敗（${e.message}）→ 元の要約を維持`);
      }
    }

    seoIssues = [
      ...seo.fails.map(code => `⚠ SEO: ${code}`),
      ...seo.warns.map(code => `⚠ SEO: ${code}`),
    ];
    const details = [...seo.fails, ...seo.warns].join(', ') || '問題なし';
    console.log(`[seo] 点検: fail ${seo.fails.length} / warn ${seo.warns.length}（${details}）`);
  }

  // ── 本文を見て、適用漏れの論点別ルール・参考資料を反映させる ──────
  // 文字数調整まで終わった最終形に対して行う（ここで直した内容を
  // 後続の再生成で上書きされないようにするため）。
  let ruleFix = { applied: false };
  try {
    ruleFix = await applyMissingRulesToBody(normalized.content, topic, articleTypeForLen, topic.intent_type);
    if (ruleFix.applied) {
      normalized = { ...normalized, content: ruleFix.content, body: parseFrontmatter(ruleFix.content).body };
    }
  } catch (e) {
    if (e.contentBodyTruncated) throw e;
    console.warn(`[rules] ⚠ ルール反映の判定に失敗（${e.message}）→ そのまま続行します`);
  }

  if (normalized.hadFrontmatter === false) {
    console.log('[generate] LLM出力に frontmatter が無かったため topic metadata から構築しました');
  }
  if (normalized.bodyH2Count < 3) {
    console.warn(`[self-check] h2 見出しが ${normalized.bodyH2Count} 個（3個以上推奨）`);
  }

  // ── truncation 検知（3 層判定） ─────────────────────────────────
  // postProcess の ensureDisclaimer() が免責文を自動付与すると
  // 末尾が「。」で終わり tail check が通過してしまうため、
  // raw 出力に対する判定を併用する。
  //
  //   ① stop_reason === 'max_tokens' / 'length' — LLM が物理的に切れた
  //   ② raw に免責文がない — LLM が免責文を出す前に止まった可能性大
  //   ③ raw 末尾が句点で終わらない — まとめセクション内などで途切れた
  //
  // いずれかが該当すれば review_comment に警告を埋め込む。
  const stopHitMaxTokens = gen.stopReason === 'max_tokens' || gen.stopReason === 'length';
  const disclaimerWasMissingInRaw = !rawHasDisclaimer(gen.raw);
  const rawTailCheck = checkBodyTailComplete(gen.raw);

  let content = normalized.content;
  if (ruleFix.applied && ruleFix.warning) {
    const { meta } = parseFrontmatter(content);
    content = factCheck.updateMeta(content, {
      review_warning: [meta.review_warning, ruleFix.warning].filter(Boolean).join(' / '),
    });
  }
  // ルール反映で本文長が変わっている可能性があるため測り直す。
  if (ruleFix.applied) lenCheck = checkBodyLength(normalized.content, articleTypeForLen, topic.intent_type);

  const warnings = [];
  warnings.push(...seoIssues);
  // 本文に出てきた論点のルールを反映できなかった場合は、人が見て直せるように残す。
  // 記事は捨てず、警告つきでレビューに回す。
  if (ruleFix.failed) {
    warnings.push(
      `⚠ ${ruleFix.warning || `論点別ルールが未反映: ${ruleFix.names}（該当箇所が現行の制度に合うか確認してください）`}`,
    );
  }
  if (ruleFix.applied) {
    console.log(`[rules] 反映済みルール: ${ruleFix.names}`);
  }
  if (stopHitMaxTokens || disclaimerWasMissingInRaw || !rawTailCheck.ok) {
    const warnLines = [];
    if (stopHitMaxTokens)         warnLines.push(`stop_reason=${gen.stopReason}`);
    if (disclaimerWasMissingInRaw) warnLines.push('免責文が生成されず自動補完');
    if (!rawTailCheck.ok)         warnLines.push(rawTailCheck.reason);
    warnings.push(`⚠ 末尾途切れの疑い（${warnLines.join(' / ')}） — 公開前に末尾を確認してください`);
  }
  // 再生成後もレンジ外だった場合は、レビュー時に気付けるよう残す。
  if (lenCheck.tooShort) {
    warnings.push(
      `⚠ 本文が短い（${lenCheck.produced} 文字 / 目安 ${lenCheck.min} 文字以上） — 内容の追記を検討してください`,
    );
  } else if (lenCheck.tooLong) {
    warnings.push(
      `⚠ 本文が長い（${lenCheck.produced} 文字 / 上限 ${lenCheck.max} 文字） — 内容の圧縮が必要です`,
    );
  }
  if (warnings.length > 0) {
    const warningMsg = warnings.join(' ／ ');
    console.warn(`[self-check] ${warningMsg}`);
    // review_comment フィールドに警告を埋め込む（既存の空 review_comment を上書き）
    const warningForFrontmatter = warningMsg
      .replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]+/g, ' ');
    content = content.replace(
      /^review_comment:\s*""\s*$/m,
      `review_comment: "${warningForFrontmatter}"`,
    );
  }

  return {
    content, provider: gen.provider, model: gen.model,
    h2: normalized.bodyH2Count, bodyLength: lenCheck.produced,
  };
}

// ── 既存記事の frontmatter をパースする ─────────────────────────
function parseFrontmatter(raw) {
  const match = raw.match(/^---\r?\n([\s\S]+?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) return { meta: {}, body: raw };
  const meta = {};
  for (const line of match[1].split('\n')) {
    const m = line.match(/^(\w[\w_]*):\s*"?([^"]*)"?\s*$/);
    if (m) meta[m[1]] = m[2];
  }
  return { meta, body: match[2] };
}

// ── 再生成プロンプトに添付する出典ブロックを組む ───────────────────
// 出典の本文・税以外の出典を、通常生成と同じように再生成の経路にも渡す。
// 渡していなかった頃は、差し戻しても LLM が記憶で書き直すため
// 同じ誤りが残り続けた（2026-08-14〜17 に4件）。
// full / section / targeted のどの経路でも同じブロックを使う。
async function buildRegenSourceBlocks(meta = {}, body = '', options = {}) {
  const topicLike = {
    slug: meta.slug, title: meta.title, category: meta.category,
    tax_domain: meta.tax_domain, pain_point: meta.pain_point,
    search_intent: meta.search_intent, reader_problem: meta.reader_problem,
    primary_question: meta.primary_question, summary: meta.summary,
    subcluster: meta.subcluster,
    source_url: meta.source_url, source_title: meta.source_title,
    // 法令の根拠（相続の手続き段階）を引くのに使う
    procedure_stage: meta.procedure_stage, life_stage: meta.life_stage,
    ...materials.topicFromMeta(meta),
  };
  // 再生成の本文は元記事の主出典で直す。汎用ページだけ補助資料を足す。
  await materials.supplementGenericSource(topicLike, {
    enrichTaxTerms: options.enrichTaxTerms || enrichTaxTerms,
    resolveSource: options.resolveSupplement || resolveGenericSupplement,
  });
  const materialBundle = materials.buildMaterialsBundle(topicLike);
  Object.assign(meta, { source_bundle: materialBundle.sourceBundle, tax_terms: topicLike.tax_terms,
    materials_warning: topicLike.materials_warning });
  // 論点別ルール（CONDITIONAL_RULES）。通常生成と full 経路は builder 経由で
  // dynamicSystem に載るが、targeted / section 経路は builder を通らないため
  // 載っていなかった。事実誤認の差し戻しは targeted に振り分けられるので、
  // 「同じ誤りを繰り返さないためのルール」が最も必要な経路に届いていなかった
  // （2026-08-18 の3割特例で判明）。ここで組み立てて渡す。
  const rules = selectConditionalRules(topicLike);
  const RULE_SEP = `

`;   // ルール間の区切り（実改行2つ）
  const rulesBlock = rules.length
    ? `

═══ この記事に必ず適用する論点別ルール（正確性・最優先）═══
${rules.join(RULE_SEP)}`
    : '';
  if (rules.length) console.log(`[regenerate] 論点別ルールを適用: ${rules.length} 件`);

  let sourceBody = (materialBundle.sourceBody || SOURCE_UNCONFIRMED_RULE + '\n' + WRITER_RULES.join('\n')) + materialBundle.chainBlock;
  const nonTax = buildNonTaxSourceBlock(topicLike);
  const refPages = buildReferencePagesBlock(topicLike);
  // 差し戻し再生成にも Q&A の原文を渡す。事実誤認の差し戻しは targeted に
  // 振り分けられるため、原文が最も必要になるのがこの経路になる。
  const qaMaterials = [];
  const qaBlock = buildQaBlockForTopic(topicLike, qaMaterials);

  // 出典の図（画像）。日次生成と同じ部品で主出典の図だけを読む。
  // 差し戻し再生成にこれが無かったため、図つき出典の記事を差し戻すと図を見ないまま
  // 書き直していた（#572 の書き直しはコメントに図の数値を書き写して通した）。
  const figureInfo = loadSourceFigures(topicLike);
  const figures = figureInfo.figures;
  for (const f of figures) f.sourceTitle = figureInfo.title;
  if (figures.length) console.log(`[regenerate] 出典の図を添付: ${figures.length} 枚（${figureInfo.title}）`);
  const figureGuard = (figureInfo.hasFigures && figures.length === 0)
    ? `

═══ 出典の図について ═══
この出典には図（画像）が含まれていますが、その画像は渡せていません。
図に書かれている数値・続柄・関係を推測して書かないでください。設例の数値を自分で作ることも禁止です。`
    : '';

  // 近年の改正論点。通常生成と同じものを再生成にも渡す。
  // 事実誤認の差し戻しは targeted に振り分けられるため、
  // 改正情報が最も必要な場面がこの経路になる。
  const changes = getChangesForTopic(topicLike, 2);
  const changesBlock = changes.length
    ? `${LAW_CHANGES_HEADING}${formatChangesForPrompt(changes)}`
    : '';
  if (changes.length) {
    console.log(`[regenerate] 改正論点を添付: ${changes.map(c => c.title.slice(0, 30)).join(' / ')}`);
  }
  if (refPages) {
    console.log(`[regenerate] 参考資料を添付: ${findReferencePages(topicLike).map(p => p.label).join(' / ')}`);
  }
  if (sourceBody) console.log(`[regenerate] 出典本文を添付 (${sourceBody.length} 文字)`);
  else console.warn('[regenerate] ⚠ 出典本文を添付できませんでした（カタログに本文が無い出典）');
  if (nonTax) {
    const f = findNonTaxSource(topicLike);
    console.log(`[regenerate] 税以外の出典を添付: ${f.label}（${f.agency}）`);
  }
  // 本文が引いている通達の原文。差し戻し再生成でも、記述が原文と
  // 合っているか確かめられるようにする。
  let provisions = '';
  const fullMaterials = [...materialBundle.pages.sources, ...materialBundle.chain.attached];
  const newMaterials = [...fullMaterials, ...qaMaterials, ...changes];
  if (body) {
    const cited = checkCitations(body);
    const known = cited.citations.filter(c => c.found && !materialBundle.chain.attached.some(ref => ref.circular === c.circular && ref.no === c.no));
    provisions = buildProvisionBlock(known.map(c => ({ no: c.no, circular: c.circular })));
    newMaterials.push(...known);
    fullMaterials.push(...known);
    meta.source_bundle = [...new Set([...(meta.source_bundle || '').split(';').filter(Boolean),
      ...known.map(c => `${findProvision(c.no, c.circular).short}${c.no}`)])].slice(0, 20).join(';');
    if (known.length) console.log(`[regenerate] 通達の原文を添付: ${known.map(c => c.matched).join(', ')}`);
    if (cited.unknown.length) {
      console.warn(`[regenerate] ⚠ カタログに無い通達番号: ${cited.unknown.map(u => u.matched).join(', ')}`);
    }
  }

  // 法令の原文: 段階の根拠条文と、本文が実際に引いている条（民法第915条 等）を合わせて渡す。
  // 差し戻しで「条文と合っているか」を確かめられるようにする。カタログに無い条番号は警告。
  let lawBlock = '';
  try {
    const lawRefs = lawSources.refsForTopic(topicLike);
    const cited = lawSources.findLawCitations(body || '');
    const unknownLaw = cited.filter(c => !c.found);
    if (unknownLaw.length) console.warn(`[regenerate] ⚠ カタログに無い法令の条番号: ${unknownLaw.map(c => c.matched).join(', ')}`);
    const seenArt = new Set();
    const lawArticles = [...lawRefs.articles, ...lawSources.articlesForCitations(cited)]
      .filter(a => !seenArt.has(a.key + ':' + a.num) && seenArt.add(a.key + ':' + a.num));
    lawBlock = lawSources.buildLawProvisionBlock(lawArticles) + lawSources.buildAgencyPagesBlock(lawRefs.pages);
    newMaterials.push(...lawArticles);
    meta.source_bundle = [...new Set([...(meta.source_bundle || '').split(';').filter(Boolean),
      ...lawArticles.map(a => `${lawSources.LAWS[a.key].short}${lawSources.articleLabel(a.num)}`)])].slice(0, 20).join(';');
    if (lawArticles.length) console.log(`[regenerate] 法令の原文を添付: ${lawArticles.map(a => a.law + '第' + lawSources.articleLabel(a.num)).join('、')}`);
  } catch (e) {
    console.warn(`[regenerate] 法令の添付に失敗（続行）: ${e.message}`);
  }

  const restoredPlan = articlePlan.resolveArticlePlan(meta, newMaterials);
  const planBlock = articlePlan.restoreArticlePlan(meta, newMaterials, restoredPlan);
  const fullPlanBlock = articlePlan.restoreArticlePlan(meta, fullMaterials, restoredPlan);
  // 全文・部分差し戻しの双方で計画が規則を持つときだけ、出典側の重複行を外す。
  if (WRITER_RULES.every(rule => planBlock.includes(rule) && fullPlanBlock.includes(rule))) {
    sourceBody = sourceBody.split('\n').filter(line => !WRITER_RULES.includes(line.replace(/^\d+\.\s*/, ''))).join('\n');
  }
  return { sourceBody, nonTax, refPages, rulesBlock, changesBlock, provisions, figures, lawBlock, planBlock, fullPlanBlock,
    combined: `${sourceBody}${nonTax}${refPages}${qaBlock}${figureGuard}${provisions}${lawBlock}${changesBlock}${rulesBlock}${planBlock}` };
}

// ── 差し戻し対応の再生成 (OpenAI API) ──────────────────────────────
async function regenerateWithContentModel(existingContent, comment, { explicitFullRewrite = false } = {}) {
  // 注: 実際の呼び出しは下部の contentModel.generateSimple に移行済み。
  // createOpenAIClient() は使わない（provider 設定を無視して OpenAI 直叩きになる）。
  const { meta, body: existingBody } = parseFrontmatter(existingContent);
  const persona = PERSONA_MAP[meta.primary_persona] || { label: meta.primary_persona || '' };
  const cta     = CTA_MAP[meta.primary_persona] || 'ご不明な点がございましたらお気軽にご相談ください。';
  const now     = new Date().toISOString();
  const articleType = meta.article_type || 'basic_explainer';
  const articleRole = meta.article_role || 'main';

  const sourceInstruction = meta.source_url
    ? `- 出典として「${meta.source_title || ''}」（${meta.source_url}）を参照すること`
    : '- source_url / source_title は空文字のまま出力してください';

  const { sourceBody: regenSourceBody, nonTax: regenNonTax, provisions: regenProvisions, figures: regenFigures, fullPlanBlock: regenPlanBlock } =
    await buildRegenSourceBlocks(meta, existingBody);

  const typeInstruction = ARTICLE_TYPE_INSTRUCTIONS[articleType] || '';

  const wordCount = wordCountGuideFor({ articleType, intentType: meta.intent_type, articleRole });
  const roleLabel = articleRole === 'main' ? '本命記事' : '補強記事';
  const checklist = ARTICLE_TYPE_CHECKLIST[articleType] || [];

  const searchIntent    = meta.search_intent || '';
  const readerProblem   = meta.reader_problem || '';
  const successOutcome  = meta.success_outcome || '';
  const primaryQuestion = meta.primary_question || '';

  const systemPrompt = `あなたは日本の税理士事務所（毛利順活税理士事務所）のブログライターです。
差し戻しコメントを踏まえて記事を改善してください。改善時も以下のルールを遵守すること。

═══ 最上位ルール ═══
この記事の目的は「読者の検索意図に正確に応え、独自の価値を提供すること」です。
差し戻しで別テーマの記事に変えてはいけません。検索意図・対象読者・記事の役割を維持したまま改善してください。

═══ 企画メタ情報（維持すべき設計意図）═══
検索意図: ${searchIntent || '（元の記事テーマから維持）'}
読者の課題: ${readerProblem || '（元の記事テーマから維持）'}
読者が得られる到達点: ${successOutcome || '（元の記事テーマから維持）'}
中心疑問: ${primaryQuestion || '（元の記事テーマから維持）'}

═══ 記事の役割: ${roleLabel} ═══
${articleRole === 'main'
  ? '本命記事として、テーマの入口・全体像を網羅的に提供してください。'
  : '補強記事として、原則の説明は最小限に留め、例外・応用・具体例の深掘りに集中してください。'}

${typeInstruction}

═══ 必須要素チェックリスト ═══
${checklist.map((item, i) => `${i + 1}. ${item}`).join('\n')}

═══ 出典・根拠の引用ルール ═══
引用の優先順位: 1. タックスアンサー（No.XXXX、必要な場合に優先参考） 2. 法令・通達 3. 国税庁公式ページ 4. 実務観点の整理
タックスアンサー番号は正確に記載し、不確かな場合は番号を省略すること。
出典の単なる言い換えや原則だけで終わることは禁止。
${sourceInstruction}
${regenSourceBody}${regenNonTax}${regenProvisions}${regenPlanBlock}

═══ コンテンツ構成ルール ═══
- 結論ファースト: 冒頭で結論を1〜2文で示す
- 原則→例外の順序で構成する
- 実務上の注意点を随所に挟む
- テーブルを積極的に活用する
- 自力で進めやすいケースと専門家に相談すべきケースの境目を自然に示す

═══ 文体・トーン ═══
- 税理士事務所として穏当で信頼感のある「です・ます」調
- 読者（${persona.label}）に直接語りかける視点
- 誇大表現・自称・権威付けは禁止
- 断定を避け、穏当な表現を使うこと

${READABILITY_RULES}

${PLAIN_WORDING_RULES}

═══ 禁止事項 ═══
- 本文中に他の記事への直接リンクは挿入しないこと
- 本文中で「当事務所では〜」等の自己PRは行わないこと
- 事実と解釈を混同しないこと

═══ 末尾の必須要素 ═══
- 免責事項: 「本記事は情報提供を目的として作成しており、特定の税務判断を推奨するものではありません。実際の税務処理・申告については、税理士等の専門家にご相談ください。個別事情によって結論が異なる場合があります。」
- 相談導線: 「${cta}」
  「毛利順活税理士事務所では、初回のご相談を無料で承っております。お気軽にお問い合わせください。」

═══ 差し戻し再生成の注意 ═══
- コメントで指摘された箇所を重点的に修正すること
- ${explicitFullRewrite === true ? '指摘されていない部分の品質も記事タイプの必須要素チェックリストに照らして改善すること' : partial.KEEP_UNCHANGED_RULE}
- 修正の際に記事全体の論理的一貫性が保たれるよう注意すること`;

  const userPrompt = `以下のブログ記事に対して、レビュー担当者から差し戻しがありました。
コメントの内容を踏まえて、記事を改善してください。

【差し戻しコメント】
${comment}

【現在の記事（全文）】
${existingBody}

【記事情報】
タイトル: ${meta.title || ''}
ターゲット読者: ${persona.label}
カテゴリ: ${meta.category || ''}
記事タイプ: ${articleType}
記事の役割: ${roleLabel}

【改善前の確認（出力には含めない）】
1. 差し戻しコメントの指摘は具体的にどの部分に関するか？
2. 必須要素チェック: ${checklist.join(' / ')} — すべて本文に含まれているか？
3. 出典・根拠は適切に引用されているか？
4. テーブルで整理すべき情報はあるか？
5. 自力で進めやすいケースと専門家に相談すべきケースの境目が示せているか？

改善した記事を、以下の形式でそのまま出力してください（コードブロック不要）:

---
title: "${meta.title || ''}"
slug: "${meta.slug || ''}"
category: "${meta.category || ''}"
primary_persona: "${meta.primary_persona || ''}"
secondary_persona: "${meta.secondary_persona || ''}"
article_type: "${articleType}"
article_role: "${articleRole}"
related_slug: "${meta.related_slug || ''}"
related_title: "${meta.related_title || ''}"
related_link_text: "${meta.related_link_text || ''}"
source_url: "${meta.source_url || ''}"
source_title: "${meta.source_title || ''}"
search_intent: "${searchIntent}"
reader_problem: "${readerProblem}"
success_outcome: "${successOutcome}"
primary_question: "${primaryQuestion}"
summary: "（記事の結論や具体的情報を含む要約。120文字以内。曖昧な表現を避けること）"
review_status: "draft"
review_comment: ""
approved_at: ""
publish_at: ""
published_at: ""
pr_number: "${meta.pr_number || ''}"
preview_url: "${meta.preview_url || ''}"
created_at: "${meta.created_at || now}"
updated_at: "${now}"
---

（改善した Markdown 本文 ${wordCount}）`;

  // full_regenerate も content-model 経由。失敗時は呼び出し元へ返す。
  // 差し戻し再生成は per-article 指示が多いため cache 効果は限定的だが provider 統一のため使用。
  // 本文長は生成時と同じレンジなので出力枠も同じ式で揃える
  // （差し戻し再生成だけ上限を超えられる、という抜け穴を作らない）。
  //
  // 出力枠: 元本文を全文渡すようになったため、入力が長くなっても出力枠は
  // 受入上限どおり確保する。ここを絞ると本文が途中で切れる。
  const regenResult = await contentModel.generateSimple(
    { system: systemPrompt, user: userPrompt, figures: regenFigures }, { maxTokens: maxTokensFor(articleType), kind: 'body' });
  assertCompleteBody(regenResult);
  const raw = regenResult.text || '';
  if (regenResult.usage) {
    const u = regenResult.usage;
    // 実際に応答した provider/model を記録する。
    console.log(`[regenerate] full: provider=${regenResult.provider} model=${regenResult.model} ` +
      `入力 ${u.input_tokens ?? u.prompt_tokens ?? '?'} / 出力 ${u.output_tokens ?? u.completion_tokens ?? '?'} token`);
  }
  const output = postProcess(stripWrappingFence(raw));
  return recordMaterialMetadata(/^---\r?\n/.test(output) ? output : rebuildWithBody(existingContent, output), meta);
}

// 差し戻し再生成が失敗したとき、LLM が実際に何を返したのかをログに残す。
// これが無かったため、2026-08-17 の3連続失敗で原因の特定に時間がかかった
// （実際の原因は本文内のコードフェンスへの誤一致だったが、出力が見えず
//   「LLM が短い出力を返す」までしか分からなかった）。
function logRawOutput(label, raw) {
  const s = String(raw || '');
  const oneLine = (t) => t.replace(/\r?\n/g, '⏎');
  const head = oneLine(s.slice(0, 300));
  const tail = s.length > 450 ? ' … ' + oneLine(s.slice(-150)) : '';
  console.warn(`[regenerate] ${label}: ${s.length} 文字 | ${head}${tail}`);
}

// ── シンプルな system/user プロンプトでモデルを呼ぶ（部分再生成用）──
// 本文に直結する部分修正（section / targeted / title_only）は品質維持のため
// content-model（本文 provider = Sonnet 4.6、失敗時は呼び出し元へ返す fallback）を使う。
function assertCompleteBody(result) {
  if (['max_tokens', 'length'].includes(result.stopReason)) {
    const error = new Error('本文が出力上限で途切れたため生成を中止しました');
    error.contentBodyTruncated = true;
    error.contentCandidateFailed = true;
    error.diagnostic = '出力上限で途切れ';
    throw error;
  }
  if (!result.text?.trim() || ['refusal', 'content_filter'].includes(result.stopReason)) {
    const error = new Error('本文生成モデルの応答を読み取れません');
    error.contentCandidateFailed = true;
    error.diagnostic = '応答を読み取れない';
    throw error;
  }
}

function requireContentCredentials() {
  const keyName = contentModel.resolveProvider() === 'gateway' ? 'AI_GATEWAY_API_KEY' : 'ANTHROPIC_API_KEY';
  if (!process.env[keyName]) throw new Error(`${keyName} が必要です`);
  return keyName;
}

async function callSimpleOpenAI({ system, user, figures }, maxTokens, options = {}) {
  const result = await contentModel.generateSimple({ system, user, figures }, { maxTokens, ...options });
  if (options.kind === 'body') assertCompleteBody(result);
  return { ...result, text: (result.text || '').trim() };
}

// ── 部分再生成: title_only（本文を保持し title/summary だけ更新）──
async function regenerateTitleOnly(existingContent, comment) {
  const { meta } = parseFrontmatter(existingContent);

  // ① コメントに新タイトルが明示されていれば、LLM を呼ばず直接置換する。
  //    これは最も信頼でき、ユーザー意図を取りこぼさない。
  const directTitle = partial.extractDirectTitleSwap(comment);
  if (directTitle && directTitle.newTitle && directTitle.newTitle.length >= 4 && directTitle.newTitle.length <= 120) {
    let finalTitle = directTitle.newTitle;
    const cur = meta.title || '';
    // 旧タイトル指定が現タイトルの一部（例: 「｜初動を整理」のような suffix を伴う）なら、
    // suffix/prefix を保持したまま該当部分のみ置換する。
    if (directTitle.oldTitle && cur && cur.includes(directTitle.oldTitle) && cur !== directTitle.oldTitle) {
      finalTitle = cur.replace(directTitle.oldTitle, directTitle.newTitle);
      console.log(`[regenerate] title_only: 部分一致 → サフィックス/プレフィックスを保持して置換 → "${finalTitle}"`);
    } else {
      console.log(`[regenerate] title_only: コメントから新タイトルを直接抽出 → "${finalTitle}"`);
    }
    const now = new Date().toISOString();
    return partial.applyTitleOnly(
      existingContent,
      { title: finalTitle, summary: meta.summary }, // summary は据え置き
      now,
    ).replace(/\s*$/, '\n').trimEnd() + '\n';
  }

  // ②  コメントに「要約/サマリーの旧→新」が明示されていれば、LLM を呼ばず直接置換する。
  //     旧 summary が現 summary の部分一致なら、その箇所だけ置換（PR #128 と同思想）。
  const directSummary = partial.extractDirectSummarySwap(comment);
  if (directSummary && directSummary.newSummary && directSummary.newSummary.length >= 4 && directSummary.newSummary.length <= 300) {
    const curSummary = meta.summary || '';
    let finalSummary;
    if (directSummary.oldSummary && curSummary.includes(directSummary.oldSummary)) {
      // 部分一致: 該当部分だけ置換、他は維持
      finalSummary = curSummary.replace(directSummary.oldSummary, directSummary.newSummary);
      console.log(`[regenerate] summary 直接抽出: 部分一致 → 該当部分のみ置換`);
    } else {
      // 全体置換 or 旧 summary 未指定
      finalSummary = directSummary.newSummary;
      console.log(`[regenerate] summary 直接抽出: 全体を新 summary に置換`);
    }
    const now = new Date().toISOString();
    return partial.applyTitleOnly(
      existingContent,
      { title: meta.title, summary: finalSummary }, // title は据え置き
      now,
    ).replace(/\s*$/, '\n').trimEnd() + '\n';
  }

  // ③ 明示指定が無ければ LLM に整文してもらう（既存ロジック）。
  const { system, user } = partial.buildTitleOnlyPrompt(meta, comment);
  const { text: raw } = await callSimpleOpenAI({ system, user }, 512);
  // JSON 抽出
  let title = meta.title, summary = meta.summary;
  try {
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]);
      if (parsed.title)   title = parsed.title;
      if (parsed.summary) summary = parsed.summary;
    }
  } catch (e) {
    console.warn(`[regenerate] title_only JSON 解析失敗 → 元タイトル維持: ${e.message}`);
  }
  const now = new Date().toISOString();
  return partial.applyTitleOnly(existingContent, { title, summary }, now).replace(/\s*$/, '\n').trimEnd() + '\n';
}

// ── タイトルの禁止フレーズガード ──────────────────────────────
// 差し戻しで「今後使わない」と指定された語は本文だけでなくタイトルからも消す。
// 再生成スコープが targeted/section/full でも、タイトル（frontmatter）が旧いまま
// 禁止フレーズを含んでいれば、title_only 再生成でタイトルを作り直す。
function _titleFromContent(content) {
  const m = String(content).match(/^title:\s*"?([^"\n\r]+?)"?\s*$/m);
  return m ? m[1] : '';
}
async function enforceTitleBannedPhrases(content, comment) {
  let out = content;
  // テーマ中心の語（例: 認知機能低下の記事で「認知機能」）だと 1 回では残ることが
  // あるため、最大 2 回まで作り直す。禁止語を明示した合成コメントで強く指示する。
  for (let attempt = 1; attempt <= 2; attempt++) {
    const hits = bannedPhrasesLib.detectBannedInTitle(_titleFromContent(out));
    if (hits.length === 0) return out;
    const words = [...new Set(hits.map(h => h.match))];
    console.log(`[regenerate] タイトルに禁止フレーズ検出（${words.join(', ')}）→ タイトルを再生成（試行${attempt}）`);
    const strongComment =
      `${comment}\n【最重要】タイトルに次の語を絶対に使わないでください（言い換える）: ${words.map(w => `「${w}」`).join('、')}。` +
      `記事の主題であっても、これらの語は別表現（例: 判断能力の低下 / もしものとき / 元気なうち 等）に置き換えてタイトルを作り直してください。`;
    try {
      out = await regenerateTitleOnly(out, strongComment);
    } catch (e) {
      console.warn(`[regenerate] タイトル再生成に失敗: ${e.message}`);
      return out;
    }
  }
  const still = bannedPhrasesLib.detectBannedInTitle(_titleFromContent(out));
  if (still.length > 0) {
    console.warn(`[regenerate] ⚠ 再生成後もタイトルに禁止フレーズが残存（${still.map(h => h.match).join(', ')}）。レビューで手動修正してください。`);
    // 少なくとも人間が気づけるよう、レビュー用コメントに残す
    out = out.replace(/^review_comment:\s*.*$/m, `review_comment: "⚠タイトルに禁止語が残っています（${still.map(h => h.match).join(', ')}）。手動修正してください"`);
  }
  return out;
}

// ── 部分再生成: section（対象セクションのみ差し替え／追加）──────
async function regenerateSection(existingContent, comment, classification, { preserveTitle = false, sourceBlocks, warnIfUnchanged = false } = {}) {
  const { meta, body } = parseFrontmatter(existingContent);
  const { intro, sections } = partial.splitSections(body);
  const { combined: srcBlock, figures: srcFigures } = sourceBlocks || await buildRegenSourceBlocks(meta, body);
  existingContent = recordMaterialMetadata(existingContent, meta);

  if (classification.type === 'add_section') {
    // 新セクションを生成して末尾（まとめの前）に挿入
    const { system, user } = partial.buildSectionPrompt(meta, comment, null, classification, srcBlock);
    // 1 セクションのみの出力。本文長引き上げに伴い 1 章も長くなるため 4096 に拡張。
    const notes = partial.removeNewInternalNotes('', postProcessBodyOnly((await callSimpleOpenAI({ system, user, figures: srcFigures }, 4096, { kind: 'body' })).text));
    if (notes.contaminated) return internalNotesWarning(existingContent, body, comment);
    const newSection = notes.body;
    // まとめセクションがあればその前に、なければ末尾に追加
    const concludeIdx = sections.findIndex(s => /まとめ|結論|おわり/.test(s.heading));
    const parsedNew = partial.splitSections(newSection).sections[0] ||
      { heading: '補足', body: newSection };
    if (concludeIdx >= 0) sections.splice(concludeIdx, 0, parsedNew);
    else sections.push(parsedNew);
    const newBody = partial.joinSections(intro, sections);
    return rebuildWithBody(existingContent, newBody);
  }

  // 既存セクションの差し替え
  const idx = partial.findTargetSectionIndex(sections, classification.sectionHint, classification.type);
  if (idx < 0) {
    // 対象が特定できない → targeted にフォールバック（全文最小修正）
    console.warn('[regenerate] 対象セクション特定不可 → targeted にフォールバック');
    return regenerateTargeted(existingContent, comment, { preserveTitle: preserveTitle || Boolean(classification && classification.preserveTitle), sourceBlocks, warnIfUnchanged });
  }
  const { system, user } = partial.buildSectionPrompt(meta, comment, sections[idx], classification, srcBlock);
  const notes = partial.removeNewInternalNotes(sections[idx].raw, postProcessBodyOnly((await callSimpleOpenAI({ system, user, figures: srcFigures }, 4096, { kind: 'body' })).text));
  if (notes.contaminated) return internalNotesWarning(existingContent, body, comment);
  const revisedRaw = notes.body;
  const reparsed = partial.splitSections(revisedRaw).sections[0];
  if (reparsed) sections[idx] = reparsed;
  else sections[idx] = { heading: sections[idx].heading, body: revisedRaw };
  const newBody = partial.joinSections(intro, sections);
  return rebuildWithBody(existingContent, newBody);
}

// ── 部分再生成: targeted（本文全体を渡し最小修正）──────────────
// 本文全体を再出力させるため、本文生成と同じ 12,000 トークンを必ず確保する。
// 以前は maxTokens 未指定で generateSimple のデフォルト 2048 が効き、
// 本文が途中で切れる事故が発生していた（PR #129 で修正済）。
// 本文長を 5,000〜7,000 文字に引き上げた際、ここが 4096 のままだと
// 出力が切れ → 下の shrinkage ガードが発火 → 差し戻しが破棄され
// 「修正したのに反映されない」事故になるため、生成側と同じ枠にする。
//
// セーフティ: LLM が「コメントに該当する箇所が本文に無い」状況で混乱して
// 本文を ASCII フローチャート等に書き換えてしまう事故があった（実例 2026-05-29）。
// 出力本文が元の 60% 未満（または h2 章数が半減未満）なら不正出力と判定し、
// 元本文を維持して human レビューに委ねる。
// 差し戻し再生成でも、LLM が検討過程を本文の前に書くことがある。
// ルール自動反映と同じ処理をかける（2026-08-21 の事故と同じ経路の prompt を使うため）。
function sanitizeRevisedBody(originalBody, revisedBody, label) {
  const pre = partial.stripAnalysisPreamble(originalBody, revisedBody);
  if (pre.stripped) {
    console.warn(`[regenerate] ⚠ ${label}: 本文の前の検討過程を除去（${pre.stripped.length} 文字）`);
    logRawOutput(`${label} の前置き`, pre.stripped);
    return pre.body;
  }
  return revisedBody;
}

function internalNotesWarning(existingContent, body, comment) {
  const note = '\n\n【自動再生成の警告】このコメントを自動で本文に反映できませんでした（LLM が作業の説明を本文に書いたため）。手動で該当箇所を直すか、コメントを具体化して再度お試しください。';
  return rebuildWithBodyAndWarning(existingContent, body, comment + note);
}

async function regenerateTargeted(existingContent, comment, { preserveTitle = false, sourceBlocks, materialsRecorded = false, warnIfUnchanged = false } = {}) {
  const { body, meta } = parseFrontmatter(existingContent);
  const origLen = body.trim().length;

  // 1 回目: 通常プロンプト
  const { combined: srcBlock, figures: srcFigures } = sourceBlocks || await buildRegenSourceBlocks(meta, body);
  if (!materialsRecorded) existingContent = recordMaterialMetadata(existingContent, meta);
  const p1 = partial.buildTargetedPrompt(meta, comment, body, srcBlock);
  let { text: raw } = await callSimpleOpenAI({ system: p1.system, user: p1.user, figures: srcFigures }, 12000, { kind: 'body' });
  let revised = sanitizeRevisedBody(body, postProcessBodyOnly(raw), 'targeted');
  let notes = partial.removeNewInternalNotes(body, revised);
  if (notes.contaminated) return internalNotesWarning(existingContent, body, comment);
  revised = notes.body;
  let guard = partial.isBodyShrinkageSuspicious(body, revised, 0.6);

  // 2 回目: 1 回目が shrinkage 判定なら、より厳しいプロンプトでリトライ
  if (guard.suspicious) {
    console.warn(`[regenerate] ⚠ targeted 1 回目: ${guard.reason}`);
    logRawOutput('targeted 1 回目の LLM 生出力', raw);
    console.warn('[regenerate] より厳しいプロンプトでリトライ...');
    const prevLen = (revised || '').trim().length;
    const p2 = partial.buildTargetedPromptRetry(meta, comment, body, prevLen, origLen, srcBlock);
    raw = (await callSimpleOpenAI({ system: p2.system, user: p2.user, figures: srcFigures }, 12000, { kind: 'body' })).text;
    revised = sanitizeRevisedBody(body, postProcessBodyOnly(raw), 'targeted リトライ');
    notes = partial.removeNewInternalNotes(body, revised);
    if (notes.contaminated) return internalNotesWarning(existingContent, body, comment);
    revised = notes.body;
    guard = partial.isBodyShrinkageSuspicious(body, revised, 0.6);
  }

  if (guard.suspicious) {
    console.warn(`[regenerate] ⚠ targeted: リトライ後も本文が異常に短縮。${guard.reason}`);
    logRawOutput('targeted リトライの LLM 生出力', raw);
    // LLM による全文再生成は破棄するが、決定論的な禁止表現サニタイズ（例: 読後→読み終えたあと）
    // だけは元本文に適用しておく。禁止表現が原因の差し戻しは、LLM が全文を返せなくても
    // これで最低限は是正できる。
    const sanitized = sanitizeBannedPhrases(body);
    if (sanitized !== body) {
      console.warn('[regenerate] ⚠ 全文再生成は破棄。禁止表現の自動置換のみ適用して needs_revision を維持します。');
      const partialNote = `\n\n【自動反映は一部のみ】禁止表現の自動置換だけ適用しました（LLM が ${guard.reason} のため全文再生成は破棄）。その他のご指示は手動でご確認ください。`;
      return rebuildWithBodyAndWarning(existingContent, sanitized, comment + partialNote);
    }
    console.warn('[regenerate] ⚠ 元本文を維持し、review_comment に警告を追記します。');
    const warnNote = `\n\n【自動再生成の警告】このコメントを自動で本文に反映できませんでした（LLM が ${guard.reason}）。手動で該当箇所を直すか、コメントを具体化して再度お試しください。`;
    return rebuildWithBodyAndWarning(existingContent, body, comment + warnNote);
  }
  if (warnIfUnchanged) {
    const norm = s => String(s).replace(/\s+/g, ' ').trim();
    const sanitized = sanitizeBannedPhrases(body);
    if (norm(revised) === norm(sanitized)) {
      if (sanitized !== body) {
        console.warn('[regenerate] ⚠ targeted: 本文が変わらなかった（禁止表現の自動置換のみ適用）');
        return rebuildWithBodyAndWarning(existingContent, sanitized,
          comment + '\n\n【自動反映は一部のみ】禁止表現の自動置換だけ適用しました（LLM が本文を変更せずに返したため）。その他のご指示は手動でご確認ください。');
      }
      console.warn('[regenerate] ⚠ targeted: 本文が変わらなかった → review_comment に警告を追記します。');
      return rebuildWithBodyAndWarning(existingContent, body,
        comment + '\n\n【自動再生成の警告】このコメントを自動で本文に反映できませんでした（LLM が本文を変更せずに返したため）。手動で該当箇所を直すか、コメントを具体化して再度お試しください。');
    }
  }
  let result = rebuildWithBody(existingContent, revised);
  if (!preserveTitle) result = await maybeUpdateTitleForTargeted(result, comment, meta);
  return result;
}

function getMultiPointRevisionPlan(existingContent, comment) {
  if ([process.env.ENABLE_MULTI_POINT_REVISE, process.env.ENABLE_PARTIAL_REVISE]
    .some(value => String(value).toLowerCase() === 'false')) return null;
  const split = splitRevisionPoints(comment);
  if (split.points.length < 2) return null;
  console.log(`[regenerate] 指摘を ${split.points.length} 点に分割`);
  const { body } = parseFrontmatter(existingContent);
  const plan = partial.planRevisionSteps(split, partial.splitSections(body).sections);
  for (const item of plan.classifications) {
    console.log(`[regenerate] 指摘 ${item.no}: type=${item.type} scope=${item.scope} sectionHint=${item.sectionHint}`);
  }
  if (plan.fallback) {
    console.log(`[regenerate] コメント全体の処理へ戻す: ${plan.reason}`);
    return null;
  }
  return plan;
}

async function regenerateMultiPoint(existingContent, comment, plan, { sourceBlocks, buildSourceBlocks = buildRegenSourceBlocks } = {}) {
  const { meta, body: originalBody } = parseFrontmatter(existingContent);
  const split = splitRevisionPoints(comment);
  const sources = sourceBlocks || await buildSourceBlocks(meta, originalBody);
  const preparedContent = recordMaterialMetadata(existingContent, meta);
  let content = preparedContent;
  let body = originalBody;
  const failed = new Map();
  const sameBody = (before, after) => sanitizeBannedPhrases(before).replace(/\s+/g, ' ').trim() === after.replace(/\s+/g, ' ').trim();
  const fail = (step, reason) => {
    for (const no of step.points) failed.set(no, reason);
    console.warn(`[regenerate] ${step.kind} 指摘 ${step.points.join(',')}: 失敗（${reason}）`);
  };
  console.log(`[regenerate] 段: ${plan.steps.map(step => `${step.kind} ${step.heading || ''} [${step.points.join(',')}]`).join(' → ')}`);
  for (const step of plan.steps) {
    if (step.kind === 'title') {
      const instruction = [split.preface, ...split.points.filter(p => step.points.includes(p.no)).map(p => p.text)]
        .filter(Boolean).join('\n\n');
      content = await regenerateTitleOnly(rebuildWithBody(content, body), instruction);
    } else if (step.kind === 'targeted') {
      const inputContent = rebuildWithBody(content, body);
      const revised = await regenerateTargeted(inputContent, step.instruction, {
        preserveTitle: true, sourceBlocks: sources, materialsRecorded: true,
      });
      const parsed = parseFrontmatter(revised);
      if (parsed.meta.review_status === 'needs_revision') {
        fail(step, parsed.meta.review_comment.match(/LLM が ?([^）]+)/)?.[1] || '本文の修正を採用できない');
        body = sanitizeBannedPhrases(body);
        continue;
      }
      if (sameBody(parseFrontmatter(inputContent).body, parsed.body)) {
        fail(step, '出力が入力と同じ');
        continue;
      }
      body = parsed.body;
    } else {
      const { intro, sections } = partial.splitSections(body);
      const section = step.kind === 'section' ? sections[step.sectionIndex] : null;
      const before = section?.raw || '';
      const prompt = partial.buildSectionPrompt(meta, step.instruction, section, step.classification, sources.combined);
      const raw = (await callSimpleOpenAI({ ...prompt, figures: sources.figures }, 4096, { kind: 'body' })).text;
      const revised = sanitizeRevisedBody(before, postProcessBodyOnly(raw), step.kind);
      const notes = partial.removeNewInternalNotes(before, revised);
      const parsed = partial.splitSections(notes.body);
      const guard = partial.isBodyShrinkageSuspicious(before, notes.body, 0.6);
      const reason = notes.contaminated ? 'LLM が作業の説明を本文に書いたため'
        : parsed.intro.trim() || parsed.sections.length !== 1 || !parsed.sections[0].body.trim()
          ? '出力が章として読めない' : guard.suspicious ? guard.reason
            : step.kind === 'section' && sameBody(before, notes.body) ? '出力が入力と同じ' : '';
      if (reason) { fail(step, reason); continue; }
      if (step.kind === 'section') sections[step.sectionIndex] = parsed.sections[0];
      else {
        const concludeIdx = sections.findIndex(s => /まとめ|結論|おわり/.test(s.heading));
        sections.splice(concludeIdx < 0 ? sections.length : concludeIdx, 0, parsed.sections[0]);
      }
      body = partial.joinSections(intro, sections);
    }
    console.log(`[regenerate] ${step.kind} 指摘 ${step.points.join(',')}: 成功`);
  }

  // 明示された旧文が残ったままなら、段が正常に出力されても未反映とする。
  const count = (text, old) => text.split(old).length - 1;
  const swap = /(?:「([^」\r\n]+)」|『([^』\r\n]+)』)を[\s、，,]*(?:(?:「([^」\r\n]+)」|『([^』\r\n]+)』)(?:という内容)?に\s*(?:直(?!接)|変更|変え|修正|訂正|置き換|置換|書き換|書換|差し替|差替|改め|統一|し[てま])|(?:削除|消し|取り除))/g;
  for (const point of split.points) {
    for (const match of point.text.matchAll(swap)) {
      const old = match[1] || match[2];
      const replacement = match[3] || match[4];
      const unapplied = replacement?.includes(old)
        ? count(body, replacement) <= count(originalBody, replacement)
        : count(body, old) >= count(originalBody, old);
      if (!failed.has(point.no) && old.length >= 6 && originalBody.includes(old) && unapplied) {
        failed.set(point.no, '指定の文が残っている');
        console.warn(`[regenerate] 指摘 ${point.no}: 指定の文が残っている`);
      }
    }
  }
  if (!failed.size) return rebuildWithBody(content, body);
  const reasons = [...failed].sort((a, b) => a[0] - b[0]).map(([no, reason]) => `${no} 点目（${reason}）`).join('・');
  if (failed.size === split.points.length) {
    return rebuildWithBodyAndWarning(preparedContent, originalBody,
      `${comment}\n\n【自動再生成の警告】差し戻しの指摘を自動で本文に反映できませんでした（${reasons}）。該当箇所を手動で直すか、その指摘だけで再度差し戻してください。`);
  }
  return rebuildWithBodyAndWarning(content, body,
    `${comment}\n\n【自動反映は一部のみ】差し戻しの指摘 ${split.points.length} 点のうち、${reasons}を自動で反映できませんでした。該当箇所を手動で直すか、その指摘だけで再度差し戻してください。`);
}

/**
 * targeted 修正後、差し戻しコメントがタイトルや要約にも影響する場合に更新する。
 * タイトル・要約は別々に判定し、変更を求められた項目だけを反映する
 * （読者の変更をはっきり求めたときは両方）。求められていない項目は現在の値のまま。
 */
async function maybeUpdateTitleForTargeted(content, comment, origMeta) {
  const req = frontmatterChangeRequest(comment);
  const wantTitle = req.title || req.readerChange;
  const wantSummary = req.summary || req.readerChange;
  if (!wantTitle && !wantSummary) return content;
  const targetLabel = wantTitle && wantSummary ? 'タイトルと要約' : wantTitle ? 'タイトルだけ' : '要約だけ';

  const { body, meta } = parseFrontmatter(content);
  const { text: raw } = await callSimpleOpenAI({
    system: 'あなたは日本の税理士事務所のブログ編集者です。差し戻しコメントを踏まえて、記事のタイトルと要約（summary）を修正してください。JSON形式で返してください。',
    user: `差し戻しコメントの指摘を踏まえ、以下の記事の${targetLabel}を修正してください。
変更してよい項目: ${targetLabel}
差し戻しコメントで変更を求められていない項目は、現在の値をそのまま返してください。
JSON形式で {"title":"修正後タイトル","summary":"修正後要約（120文字以内）"} だけを返してください。

【差し戻しコメント】
${comment}

【現在のタイトル】
${meta.title}

【現在の要約】
${meta.summary || ''}

【記事本文の冒頭】
${body.slice(0, 500)}`,
  }, 300);
  if (!raw || raw.trim().length < 4) return content;

  let newTitle = meta.title;
  let newSummary = meta.summary;
  try {
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]);
      if (wantTitle && parsed.title) newTitle = parsed.title.replace(/^["「『]|["」』]$/g, '');
      if (wantSummary && parsed.summary) newSummary = parsed.summary.replace(/^["「『]|["」』]$/g, '');
    }
  } catch (e) {
    const line = raw.trim().replace(/^["「『]|["」』]$/g, '');
    if (wantTitle && line.length >= 4) newTitle = line;
  }

  let result = content;
  if (newTitle !== meta.title) {
    console.log(`[regenerate] targeted後タイトル更新: "${meta.title}" → "${newTitle}"`);
    result = result.replace(
      /^(title:\s*)".*"$/m,
      `$1"${newTitle.replace(/"/g, '\\"')}"`,
    );
  }
  if (newSummary !== meta.summary) {
    console.log(`[regenerate] targeted後要約更新: "${meta.summary}" → "${newSummary}"`);
    result = result.replace(
      /^(summary:\s*)".*"$/m,
      `$1"${newSummary.replace(/"/g, '\\"')}"`,
    );
  }
  return result;
}

// targeted 二度失敗時: 元本文を維持しつつ、review_comment 末尾に
// 警告を追記して needs_revision のままにする（人間に判断を委ねる）。
function rebuildWithBodyAndWarning(existingContent, body, augmentedComment) {
  const m = existingContent.match(/^(---\r?\n[\s\S]+?\r?\n---\r?\n)([\s\S]*)$/);
  if (!m) return existingContent;
  const now = new Date().toISOString();
  // augmentedComment は改行を含むため YAML エスケープ（\n に変換）
  const safe = String(augmentedComment || '')
    .replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    .replace(/\r\n/g, '\\n').replace(/\n/g, '\\n').replace(/\r/g, '\\n');
  const fmBlock = m[1]
    .replace(/^(updated_at:\s*).*$/m, `$1"${now}"`)
    .replace(/^(review_status:\s*).*$/m, `$1"needs_revision"`)
    .replace(/^(review_comment:\s*).*$/m, `$1"${safe}"`);
  return (fmBlock + body).replace(/\s*$/, '\n');
}

// 本文だけ後処理（禁止表現置換のみ。免責は本文側で維持される前提）
function postProcessBodyOnly(text) {
  return sanitizeBannedPhrases(stripWrappingFence(text));
}

// 既存 frontmatter を保ち、本文だけ差し替えて updated_at / review_status を更新
function rebuildWithBody(existingContent, newBody) {
  const m = existingContent.match(/^(---\r?\n[\s\S]+?\r?\n---\r?\n)([\s\S]*)$/);
  if (!m) return existingContent;
  const now = new Date().toISOString();
  const fmBlock = m[1]
    .replace(/^(updated_at:\s*).*$/m, `$1"${now}"`)
    .replace(/^(review_status:\s*).*$/m, `$1"draft"`)
    .replace(/^(review_comment:\s*).*$/m, `$1""`);
  const ensured = ensureDisclaimer(`${fmBlock}${newBody}`);
  return ensured.replace(/\s*$/, '\n');
}

// ── CLI 引数ヘルパー ────────────────────────────────────────────────
function getArg(name, args = process.argv.slice(2)) {
  const idx = args.indexOf(name);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : null;
}

function writeRefreshOutputs({ result, reason, diffFile }) {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (!outputPath) return;
  const rows = { refresh_result: result, refresh_reason: reason };
  if (diffFile) rows.refresh_diff_file = diffFile;
  writeGithubOutputs(outputPath, rows);
}

function recordMaterialMetadata(content, meta) {
  const updates = { source_bundle: meta.source_bundle || '', tax_terms: meta.tax_terms || '' };
  if (articlePlan.enabled()) for (const key of articlePlan.META_FIELDS) {
    if (meta[key] !== undefined) updates[key] = meta[key];
  }
  for (const key of ['source_url', 'source_title', 'source_provenance', 'source_confidence']) {
    if (meta[key] !== undefined) updates[key] = meta[key];
  }
  if (meta.materials_warning) {
    const { meta: current } = parseFrontmatter(content);
    updates.review_warning = meta.fact_plan_status
      ? articlePlan.appendWarnings(current.review_warning, meta.materials_warning)
      : [...new Set([current.review_warning, meta.materials_warning].filter(Boolean))].join(' / ');
  }
  return factCheck.updateMeta(content, updates);
}

async function runFactCheckForArticle(content, options = {}) {
  const { meta, body } = parseFrontmatter(content);
  const oldUnknown = new Set(checkCitations(body).unknown.map(c => c.matched));
  const oldLawUnknown = new Set(lawSources.findLawCitations(body).filter(c => !c.found).map(c => c.matched));
  const oldMissing = new Set(findUnappliedRules(meta, body).map(r => r.key));
  const oldBanned = new Set(bannedPhrasesLib.detectBannedInBody(body).map(h => h.match));
  const validateRepair = revised => !checkBodyLength(revised, meta.article_type || 'basic_explainer', meta.intent_type).tooLong &&
    checkCitations(revised).unknown.every(c => oldUnknown.has(c.matched)) &&
    lawSources.findLawCitations(revised).filter(c => !c.found).every(c => oldLawUnknown.has(c.matched)) &&
    findUnappliedRules(meta, revised).every(r => oldMissing.has(r.key)) &&
    bannedPhrasesLib.detectBannedInBody(revised).every(h => oldBanned.has(h.match));
  try {
    const result = await (options.factCheck || factCheck.checkArticle)(content, { ...options, validateRepair });
    console.log(`[fact-check] ${meta.slug}: ${result.record.status} / ${result.record.summary} / 入力 ${result.record.input_chars_total ?? 0} 字`);
    return result.content;
  } catch (_) {
    // 記録の保存に失敗した場合も、記事を未照合として止める。例外の詳細は出さない。
    const result = await factCheck.checkFacts(body, { ...options, enabled: false });
    result.record.summary = '照合または照合記録の保存を実施できませんでした';
    if (options.persist !== false) {
      try {
        const file = factCheck.recordPath(meta.slug, options.recordDir);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify({ ...factCheck.compactRecord(result.record), slug: meta.slug }, null, 2) + '\n', 'utf8');
      } catch (_) { console.warn('[fact-check] 未実施の照合記録も保存できませんでした'); }
    }
    return factCheck.applyFactResult(content, result, options);
  }
}

async function finalizeRegeneration(existing, content, classification, options = {}) {
  content = factCheck.inheritFactMetadata(existing, content);
  content = clearPlaceholderTitleWarning(content);
  const normalize = raw => factCheck.normalizeBody(parseFrontmatter(raw).body);
  if (normalize(existing) === normalize(content)) return content;
  return runFactCheckForArticle(content, { ...options, previousRaw: existing });
}

async function runRefreshMode(args = process.argv.slice(2), dependencies = {}) {
  const filename = dependencies.filename || getArg('--filename', args);
  const reasonsFile = dependencies.reasonsFile || getArg('--reasons-file', args);
  if (!filename || !/^[\w-]+\.md$/.test(filename) || !reasonsFile) {
    throw new Error('--refresh では --filename と --reasons-file が必要です');
  }
  const filepath = path.join(dependencies.postsDir || POSTS_DIR, filename);
  if (!fs.existsSync(filepath)) throw new Error(`記事ファイルが見つかりません: ${filename}`);
  const content = fs.readFileSync(filepath, 'utf8');
  const reasonsData = JSON.parse(fs.readFileSync(reasonsFile, 'utf8'));
  let reasons = Array.isArray(reasonsData) ? reasonsData : reasonsData.reasons;
  if (!Array.isArray(reasons)) throw new Error('理由一覧が不正です');
  const auditLib = require('./lib/fact-audit');
  const audit = dependencies.factAudit || auditLib.readLatestAudits(dependencies.auditDir)[parseFrontmatter(content).meta.slug];
  const auditReason = auditLib.auditReason({ body: require('gray-matter')(content).content }, audit);
  reasons = reasons.filter(reason => reason.kind !== 'fact_mismatch');
  if (auditReason) reasons.push({ ...auditReason, audit });
  const calendar = readJsonOr(path.join(ROOT, 'data', 'tax-calendar.json'), null);
  const taxYear = freshnessCandidates.currentTaxYear(new Date(), calendar);
  let result;
  try {
    result = await freshnessRefresh.runRefresh({
      content,
      reasons,
      taxYear,
      regenerateSection: dependencies.regenerateSection || regenerateSection,
      regenerateTargeted: dependencies.regenerateTargeted || regenerateTargeted,
      findInternalProcessWords: dependencies.findInternalProcessWords,
      now: dependencies.now || new Date(),
    });
  } catch (_) {
    // LLM / 出典処理の例外文に認証情報が含まれる可能性があるため、出力へは詳細を載せない。
    result = { status: 'failed', reason: '再生成処理に失敗しました。' };
  }

  if (result.status === 'changed') {
    result.content = await finalizeRegeneration(content, result.content, { scope: 'body' }, dependencies);
    result.diff = freshnessRefresh.diffSections(parseFrontmatter(content).body, parseFrontmatter(result.content).body);
    fs.writeFileSync(filepath, result.content, 'utf8');
    const os = require('os');
    const diffFile = path.join(process.env.RUNNER_TEMP || os.tmpdir(), `refresh-diff-${process.pid}-${Date.now()}.json`);
    fs.writeFileSync(diffFile, JSON.stringify(result.diff, null, 2), 'utf8');
    console.log(`[refresh] 更新案を作成しました: ${filename}`);
    writeRefreshOutputs({ result: 'changed', reason: result.reason, diffFile });
  } else {
    console.log(`[refresh] ${result.status === 'no_change' ? '変更なし' : '失敗'}: ${result.reason}`);
    writeRefreshOutputs({ result: result.status, reason: result.reason });
  }
  return result;
}

// ── エントリポイント ─────────────────────────────────────────────
function resolvePositiveLimit(value, fallback) {
  const text = String(value || '').trim();
  const number = Number(text);
  return /^\d+$/.test(text) && Number.isSafeInteger(number) && number > 0 ? number : fallback;
}

// 1 本が確定するまでだけ再選定する。取り下げた候補は同じ実行でも再利用しない。
async function runSingleDraft(dateStr, options = {}) {
  const env = options.env || process.env;
  const maxCandidates = resolvePositiveLimit(env.DRAFT_MAX_CANDIDATES, 5);
  const maxGenerations = resolvePositiveLimit(env.DRAFT_MAX_GENERATIONS, 2);
  const recorder = options.recorder || createWithdrawalRecorder(options);
  const pending = options.pendingDrafts || loadPendingDraftCorpus();
  const corpus = options.corpus || require('./lib/site-corpus').readAllPostsSorted().concat(pending.filter(p => p && p.slug));
  const select = options.select || selectDailyTopics;
  const checkAI = options.checkAI || require('./lib/ai-dedup').checkDuplicatesWithAI;
  const context = options.context || createQueryContext();
  const tried = new Set();
  const attempts = [];
  let generations = 0;
  let ending = '';
  let stopForApiFailure = false;
  let previousFailureStatus;
  let selectionWarnings = [];
  const finishAttempt = (topic, result) => {
    attempts.push(`${tried.size}) ${topic.slug} → ${result}`);
    console.log(`[generate] 試行 ${tried.size}/${maxCandidates}: ${topic.slug} → ${result}`);
  };
  while (tried.size < maxCandidates) {
    const pool = (options.topics || TOPICS).filter(topic => !tried.has(topic.slug));
    const { picks, explanation } = select(pool, {
      now: options.now || new Date(), extraCorpus: pending, count: 1, withdrawn: recorder.entries,
    });
    logTopicSelection(explanation);
    selectionWarnings = (explanation.warnings || []).slice();
    // 確定する記事は最大 1 本なので demandKindOf の種類ごとの 1 日 1 件も保つ。
    const topic = picks[0];
    if (!topic) { ending = '候補が尽きたため本日は生成しません'; break; }
    tried.add(topic.slug);
    await prepareSources([topic], options);
    const before = recorder.additions.length;
    const ready = await prepareQueries([topic], { ...options, context, recorder, checkWithdrawnQuery: true });
    if (!ready.length) {
      previousFailureStatus = undefined;
      const entry = recorder.additions[before];
      finishAttempt(topic, entry ? `${entry.stage}（${entry.reason}）` : '検索語・URL slug の判定で取り下げ');
      continue;
    }
    const ai = await checkPregenDuplicate(topic, corpus, checkAI);
    const duplicate = ai.duplicate;
    if (duplicate) {
      previousFailureStatus = undefined;
      console.warn(`[generate] AI重複判定: ${topic.slug} → 重複(${duplicate.similar_to}): ${duplicate.reason}`);
      console.log('[generate] AI重複判定で 1 件除外 → 残り 0 件');
      recorder.record(topic, 'pregen-dedup', duplicate);
      finishAttempt(topic, `生成前に重複（相手 ${duplicate.similar_to || '不明'}）`);
      continue;
    }
    console.log(ai.skipped ? '[generate] AI重複判定: スキップ（aux未有効 or エラー）' : '[generate] AI重複判定: 重複なし');
    if (generations >= maxGenerations) {
      finishAttempt(topic, '本文生成の上限のため本文を作成せず');
      ending = `本文生成の上限 ${maxGenerations} 回に達したため本日は生成しません`;
      break;
    }
    // 既存 generateArticle を呼ぶ候補の数を数える。
    // 段落の短縮・部分修正は候補の生成回数に重複して数えない。
    generations++;
    let generationFailure;
    const results = await generateTopics(ready, dateStr, { ...options, recorder,
      onGenerationFailure: failure => {
        generationFailure = failure;
        if (failure.status && failure.status === previousFailureStatus) failure.apiFailure = true;
        previousFailureStatus = failure.status;
      } });
    if (results.length) {
      finishAttempt(topic, '下書き 1 本を確定');
      return { results, attempts, generations, reason: '', candidates: tried.size };
    }
    if (generationFailure) {
      finishAttempt(topic, generationFailure.reason);
      if (generationFailure.apiFailure) {
        stopForApiFailure = true;
        ending = '本文生成モデルの呼び出しに失敗したため本日は生成しません';
        break;
      }
      continue;
    }
    previousFailureStatus = undefined;
    const entry = recorder.additions[before];
    finishAttempt(topic, `生成後に重複（相手 ${entry?.similar_to || '不明'}）`);
  }
  if (!ending) ending = `候補の確認上限 ${maxCandidates} 件に達したため本日は生成しません`;
  // 先行候補の理由が長くても、API失敗の診断を通知の600文字に必ず残す。
  const reportAttempts = stopForApiFailure ? [attempts.at(-1), ...attempts.slice(0, -1)] : attempts;
  const reason = [...[...reportAttempts, ...selectionWarnings, ending].join(' / ').replace(/[\r\n]+/g, ' ').trim()].slice(0, 600).join('');
  return { results: [], attempts, generations, reason, candidates: tried.size };
}

function logTopicSelection(explanation) {
  // 選定ログを表示（運用での偏り確認用）
  console.log('[generate] === topic selection ===');
  for (const step of explanation.steps) {
    console.log(`[generate] ${step.step}:`, JSON.stringify({
      remaining: step.remaining, blocked: step.blocked,
    }));
  }
  if (explanation.macroRatios14 || (explanation.steps.find(s => s.macroRatios14))) {
    const ratios = explanation.steps.find(s => s.macroRatios14);
    if (ratios) {
      const r14 = Object.entries(ratios.macroRatios14)
        .map(([k, v]) => `${k}:${(v * 100).toFixed(0)}%`)
        .join(' ');
      console.log(`[generate] 直近14日 macro比率: ${r14}`);
    }
  }
  lastSelectionWarnings = (explanation.warnings || []).slice();
  if (explanation.warnings) {
    for (const w of explanation.warnings) console.warn(`[generate] ⚠ ${w}`);
  }
  if (explanation.picks) {
    for (const p of explanation.picks) {
      const parts = p.priority_breakdown || {};
      console.log(`[generate] picked: ${p.slug} (${p.macro}/${p.cluster}, ${p.persona}, ${p.article_role}) ` +
        `priority=${p.priority} [demand=${parts.demand || 0} season=${parts.season || 0} ` +
        `lead=${parts.lead || 0} balance=${parts.balance || 0} ` +
        `cluster連投減点=${parts.cluster_recent || 0}]`);
      console.log(`[select] ${p.reason}`);
    }
  }
}

async function prepareSources(pair, options = {}) {
  // 各トピックに source_url / source_title が必ず付くよう fallback を適用
  if (options.ensureInitial !== false) pair.forEach(options.ensureSource || ensureSourceOnTopic);

  // 出典が弱かったトピックだけ、税務の論点語を決めてから探し直す。
  // 対応表（curated）や明示指定で決まったものは、人が確認済みなので触らない。
  if (options.ensureInitial !== false) for (const t of pair) {
    if (!LLM_SOURCE_WEAK_PROVENANCE.has(t.source_provenance) && t.source_provenance !== 'auto') continue;
    const before = t.source_url;
    await (options.enrichTaxTerms || enrichTaxTerms)(t);
    if (!t.tax_terms) continue;
    (options.ensureSource || ensureSourceOnTopic)(t);
    if (t.source_url !== before) {
      console.log(`[source] 論点語で探し直し: ${t.source_provenance} → ${t.source_title}`);
    }
  }

  // 出典が domain-fallback/ultimate（＝的確な出典が見つからず汎用に倒れた）場合、
  // ENABLE_LLM_SOURCE_SELECT=true かつ OPENAI_API_KEY があれば LLM(GPT-5.6 Luna)で
  // カタログから的確な出典を選定する（A→C）。失敗しても生成は止めない。
  for (const t of pair) {
    await (options.enrichSource || enrichSourceWithLLM)(t);
  }
  for (const topic of pair) await materials.supplementGenericSource(topic, {
    enrichTaxTerms: options.enrichTaxTerms || enrichTaxTerms,
    resolveSource: options.resolveSupplement || resolveGenericSupplement,
  });
  const gscStats = getGscTopicStats();
  if (gscStats.total > 0 || gscStats.disabled) {
    console.log(`[generate] GSC 由来の候補: ${gscStats.included}件`
      + `${gscStats.invalid ? `（形式不正スキップ ${gscStats.invalid}件）` : ''}`
      + `${gscStats.disabled ? '（無効化中）' : ''}`);
  }

}

function createQueryContext() {
  const queryInputs = loadTargetQueryInputs();
  const pendingForQuery = loadPendingDraftCorpus();
  const { readAllPostsSorted } = require('./lib/site-corpus');
  const targetQueryCorpus = readAllPostsSorted().concat(pendingForQuery.filter(Boolean));
  const takenUrlSlugs = getExistingSlugs();
  for (const post of pendingForQuery) {
    if (post && post.slug) takenUrlSlugs.add(post.slug);
    if (post && post.topic_id) takenUrlSlugs.add(post.topic_id);
  }

  return { queryInputs, targetQueryCorpus, takenUrlSlugs };
}

async function prepareQueries(pair, options = {}) {
  // 出典の補完後、本文生成前に全トピックの主検索語とURL slugを確定する。
  // ペア相手の related_slug に確定後のURL slugを入れるため、生成ループより先に行う。
  const { queryInputs, targetQueryCorpus, takenUrlSlugs } = options.context || createQueryContext();

  const queryReadyPair = [];
  for (const topic of pair) {
    topic.topic_id = topic.slug;
    const resolved = await (options.resolveQuery || resolveTargetQuery)(
      topic,
      async ({ system, user }) => (await callSimpleOpenAI({ system, user }, 600)).text,
      { ...queryInputs, existingSlugs: takenUrlSlugs },
    );
    topic.target_query = resolved ? resolved.target_query : '';
    topic.secondary_queries = resolved ? resolved.secondary_queries : [];
    topic.intent_type = resolved && resolved.intent_type
      ? resolved.intent_type
      : deriveIntentType(topic.primary_question || topic.title || '');
    topic.target_query_evidence = resolved ? resolved.evidence : { suggest: [], gsc: [] };

    let urlSlug = resolved && resolved.slug_words ? resolved.slug_words : topic.slug;
    if (takenUrlSlugs.has(urlSlug)) {
      urlSlug = topic.slug;
    }
    if (takenUrlSlugs.has(urlSlug)) {
      const why = `URL slug「${urlSlug}」は既存記事・未マージ下書き・同じ実行の別記事と重複 → 取り下げ`;
      if (options.force) {
        console.error(`[generate] --force-slug: ${why}`);
        process.exit(1);
      }
      console.warn(`[generate] ⚠ ${why}`);
      lastSelectionWarnings.push(why);
      options.recorder?.record(topic, 'url-slug-taken', { reason: why, url_slug: urlSlug });
      continue;
    }
    topic.url_slug = urlSlug;

    if (topic.target_query) {
      const owner = findTargetQueryOwner(topic.target_query, targetQueryCorpus);
      const replaces = Array.isArray(topic.replaces)
        ? topic.replaces
        : String(topic.replaces || '').split(',').map(v => v.trim()).filter(Boolean);
      if (owner && !replaces.includes(owner.slug)) {
        const why = `狙う検索語「${topic.target_query}」は ${owner.slug} が既に持っている → 取り下げ`;
        if (options.force) {
          console.error(`[generate] --force-slug: ${why}`);
          process.exit(1);
        }
        console.warn(`[generate] ⚠ ${why}`);
        lastSelectionWarnings.push(why);
        options.recorder?.record(topic, 'target-query-owned', { reason: why, similar_to: owner.slug });
        continue;
      }
    }

    // 手動指定は従来どおり取り下げ記録を無視する。
    const withdrawnQuery = options.checkWithdrawnQuery && !options.force && findWithdrawnQuery(topic.target_query, options.recorder?.entries || []);
    if (withdrawnQuery) {
      const why = '狙う検索語「' + topic.target_query + '」は取り下げ記録と同じ → 取り下げ';
      console.warn('[generate] ⚠ ' + why);
      lastSelectionWarnings.push(why);
      options.recorder.record(topic, 'target-query-withdrawn', { reason: why, similar_to: withdrawnQuery.topic_id });
      continue;
    }
    takenUrlSlugs.add(topic.url_slug);
    const evidence = topic.target_query_evidence || { suggest: [], gsc: [] };
    console.log(`[query] 主検索語: ${topic.target_query || '（未確定）'} / ` +
      `副: ${topic.secondary_queries.join(' / ') || '（なし）'} / 型: ${topic.intent_type} / ` +
      `裏取り: suggest ${(evidence.suggest || []).length} 件・gsc ${(evidence.gsc || []).length} 件 / ` +
      `slug: ${topic.url_slug}`);
    queryReadyPair.push(topic);
  }
  pair = queryReadyPair;
  console.log(`[generate] 検索語・URL slug確定後の生成本数: ${pair.length}`);

  return pair;
}

async function generateTopics(pair, dateStr, options = {}) {
  const results = [];
  const postsDir = options.postsDir || POSTS_DIR;
  // 本文生成 provider/model の表示（content-model の解決結果）
  const contentProvider = contentModel.resolveProvider();
  const contentModelId  = contentModel.resolveModel(contentProvider);
  const contentKeyName = contentProvider === 'gateway' ? 'AI_GATEWAY_API_KEY' : 'ANTHROPIC_API_KEY';
  const hasContentKey = !!process.env[contentKeyName];
  const generationFailed = (err, apiFailure) => {
    const diagnostic = err.diagnostic || contentModel.safeDiagnostic(err);
    const reason = `${apiFailure ? '本文生成モデルの呼び出しに失敗' : '本文生成に失敗'}（${diagnostic}）`;
    console.warn(`[generate] ${reason}`);
    lastSelectionWarnings.push(reason);
    const failure = { apiFailure, reason, status: err.status };
    options.onGenerationFailure?.(failure);
    return failure;
  };
  let previousFailureStatus;

  for (let i = 0; i < pair.length; i++) {
    const topic = pair[i];
    const pairedTopic = pair.length === 2 ? pair[1 - i] : null;

    console.log(`[generate] ── 記事 ${i + 1}/${pair.length} ──`);
    // タイトルは LLM が本文生成と同時に決定するため、ここでは slug を識別子として表示。
    // 参考タイトル（curated TOPICS の場合のみ存在）は併記する。
    console.log(`[generate] slug: ${topic.url_slug || topic.slug} / topic_id: ${topic.slug}${topic.title ? ` / 参考タイトル: ${topic.title}` : ''}`);
    console.log(`[generate] ペルソナ: ${topic.persona} / カテゴリ: ${topic.category}`);
    console.log(`[generate] タイプ: ${topic.article_type || 'basic_explainer'} / ペアグループ: ${topic.pair_group || 'なし'}`);
    console.log(`[generate] 本文生成: content-model 経由 provider=${contentProvider} model=${contentModelId} cache=${contentProvider === 'anthropic' && contentModel.useCache()}`);
    if (pairedTopic) {
      console.log(`[generate] ペア記事: ${pairedTopic.title}`);
    }

    const revisionComments = getRecentRevisionComments(3);
    if (i === 0 && revisionComments.length > 0) {
      console.log(`[generate] 差し戻しコメント ${revisionComments.length} 件を改善ヒントとして使用`);
    }

    let content, usedModel = contentModelId;

    if (options.generateArticle || hasContentKey) {
      try {
        const art = await (options.generateArticle || generateArticle)(dateStr, topic, pairedTopic);
        content = art.content;
        usedModel = art.model || contentModelId;

      } catch (err) {
        const failure = generationFailed(err, !!err.contentModelCallFailed);
        const repeated = err.status && err.status === previousFailureStatus;
        previousFailureStatus = err.status;
        if (failure.apiFailure || repeated) break;
        if (err.contentCandidateFailed) options.recorder?.record(topic, 'generation-failed-candidate', { reason: '本文生成モデルが候補の生成に失敗' });
        continue;
      }
      previousFailureStatus = undefined;
    } else {
      generationFailed(new Error('モデルの認証情報が未設定です'), true);
      break;
    }

    if (topic.__dedupWarning) {
      const { meta } = parseFrontmatter(content);
      content = factCheck.updateMeta(content, {
        review_warning: [meta.review_warning, topic.__dedupWarning].filter(Boolean).join(' / '),
      });
    }

    const filename = `${dateStr}-${topic.url_slug || topic.slug}.md`;
    const filepath = path.join(postsDir, filename);

    fs.mkdirSync(postsDir, { recursive: true });
    fs.writeFileSync(filepath, content + '\n', 'utf8');
    console.log(`[generate] 生成完了: content/posts/${filename}`);

    (options.selfCheck || selfCheckContent)(content, topic.article_type || 'basic_explainer', topic.url_slug || topic.slug);

    // 生成後の AI 重複判定は切り戻し時だけ。通常は検索語確定後の一度で済ませる。
    const dup = (options.env || process.env).POSTGEN_DEDUP === 'true'
      ? await (options.checkGenerated || checkGeneratedArticle)(content, topic, results.map(r => r.slug))
      : { duplicate: false, skipped: true };
    if (dup.duplicate) {
      fs.unlinkSync(filepath);
      const why = `生成後の重複判定: ${topic.url_slug || topic.slug} は ${dup.similar_to} と重複（${dup.reason}）→ 取り下げ`;
      console.warn(`[generate] ⚠ ${why}`);
      lastSelectionWarnings.push(why);
      options.recorder?.record(topic, 'postgen-dedup', { reason: dup.reason || why, similar_to: dup.similar_to });
      continue;
    }

    // 題名・論点別ルールの確定後、取り下げない記事だけに照合の費用をかける。
    const beforeFactBody = parseFrontmatter(content).body;
    content = await runFactCheckForArticle(content, { ...options,
      recordDir: options.recordDir || (postsDir !== POSTS_DIR ? path.join(postsDir, '.fact-check') : undefined) });
    fs.writeFileSync(filepath, content + '\n', 'utf8');
    // 本文を修正した場合だけ再点検する。管理項目の追加だけなら既存の点検で足りる。
    if (parseFrontmatter(content).body !== beforeFactBody) {
      (options.selfCheck || selfCheckContent)(content, topic.article_type || 'basic_explainer', topic.url_slug || topic.slug);
    }

    results.push({ filename, slug: topic.url_slug || topic.slug, model: usedModel });
  }

  return results;
}

async function main() {
  const args = process.argv.slice(2);
  const shitsugiStats = getShitsugiTopicStats();
  console.log(`[generate] 質疑応答由来の候補: ${shitsugiStats.included}件（変換スキップ ${shitsugiStats.skipped}件）`);
  const suggestStats = getSuggestTopicStats();
  if (suggestStats.total > 0 || suggestStats.disabled) {
    console.log(`[generate] 検索需要由来の候補: ${suggestStats.included}件` +
      `${suggestStats.invalid ? `（形式不正スキップ ${suggestStats.invalid}件）` : ''}` +
      `${suggestStats.disabled ? '（無効化中）' : ''}`);
  }

  // ── 選定 dry-run モード（OpenAI を呼ばずに選定結果のみ出力）──
  if (args.includes('--explain') || args.includes('--dry-run')) {
    const { picks, explanation } = selectDailyTopics(TOPICS, { now: new Date(), extraCorpus: loadPendingDraftCorpus() });
    console.log('\n=== Topic Selection Explanation ===\n');
    console.log(JSON.stringify(explanation, null, 2));
    console.log('\n=== Final Picks ===\n');
    if (picks.length === 0) {
      console.log('（候補なし）');
    }
    for (const p of picks) {
      console.log(`- [${p.macro}/${p.cluster}] ${p.slug}`);
      console.log(`    title: ${p.title}`);
      console.log(`    persona/category: ${p.persona} / ${p.category}`);
      console.log(`    article_type/role: ${p.article_type} (${p.article_role || (['basic_explainer','comparison_decision'].includes(p.article_type)?'main':'support')})`);
      const detail = (explanation.picks || []).find(item => item.slug === p.slug);
      if (detail) {
        const parts = detail.priority_breakdown;
        console.log(`    priority: ${detail.priority} (demand=${parts.demand}, season=${parts.season}, lead=${parts.lead}, balance=${parts.balance})`);
        console.log(`    reason: ${detail.reason}`);
      }
    }
    return;
  }

  // ── 公開記事の更新案 ─────────────────────────────────────────
  // 通常の差し戻し処理には入らず、理由ごとの部分再生成を行う。
  if (args.includes('--refresh')) {
    await runRefreshMode(args);
    return;
  }

  // ── 再生成モード ──────────────────────────────────────────────
  if (args.includes('--regenerate')) {
    const filename = getArg('--filename');
    const comment  = getArg('--comment');
    if (!filename || !comment) {
      console.error('[regenerate] --filename と --comment は必須です');
      process.exit(1);
    }

    const filepath = path.join(POSTS_DIR, filename);
    if (!fs.existsSync(filepath)) {
      console.error(`[regenerate] ファイルが見つかりません: ${filepath}`);
      process.exit(1);
    }

    const existing = fs.readFileSync(filepath, 'utf8');
    console.log(`[regenerate] 対象: content/posts/${filename}`);
    console.log(`[regenerate] コメント: ${comment}`);

    // ── テーマ禁止チェック ──────────────────────────────────────
    // 当該記事の frontmatter から topic 情報を取り出し、以下のいずれかなら
    // 同テーマ再生成をしない（明示的に止める）:
    //   1. denylist (data/topic-denylist.json) に登録済み
    //   2. 単年限定 / historical_only / valid_to が過ぎている
    //   3. コメント自体が「今後このテーマは生成しない」と明示している
    //      （review-revise 側で denylist 登録するが、念のためここでも再判定）
    const { meta: existingMeta } = parseFrontmatter(existing);
    const isRefreshRegeneration = freshnessRefresh.isRefreshArticle(existingMeta);
    if (freshnessRefresh.shouldCheckRegenerateDenylist(existingMeta)) {
      const topicSnapshot = {
        slug:           existingMeta.slug,
        title:          existingMeta.title,
        cluster:        existingMeta.cluster,
        subcluster:     existingMeta.subcluster,
        category:       existingMeta.category,
        primary_persona: existingMeta.primary_persona,
        primary_question: existingMeta.primary_question,
        search_intent:  existingMeta.search_intent,
        reader_problem: existingMeta.reader_problem,
        historical_only: existingMeta.historical_only === 'true',
        valid_to:       existingMeta.valid_to,
      };
      const denyHit = findMatchingEntry(topicSnapshot, loadDenylist(), new Date());
      const timeLimited = isTimeLimitedExpired(topicSnapshot, new Date());
      const commentDeny = detectDenyIntent(comment);
      if (denyHit || timeLimited.expired || commentDeny) {
        const reasons = [];
        if (denyHit) reasons.push(`denylist[${denyHit.type}=${denyHit.value}]`);
        if (timeLimited.expired) reasons.push(`time_limited[${timeLimited.reason}]`);
        if (commentDeny) reasons.push('コメントで明示的に「今後このテーマは生成しない」指示');
        console.error(`[regenerate] テーマ禁止のため再生成を中止: ${reasons.join(' / ')}`);
        console.error('[regenerate] frontmatter の review_status を needs_revision のまま残し、再生成スキップを報告します。');

        // 既存ファイルは触らず、GitHub Actions の outputs にスキップ理由を出力
        const ghOutput = process.env.GITHUB_OUTPUT;
        if (ghOutput) {
          writeGithubOutputs(ghOutput, {
            regenerate_skipped: 'true',
            regenerate_skip_reason: reasons.join('; '),
          });
        }
        // 非ゼロ終了で「スキップ」を表現（CIから検知しやすく）
        process.exit(2);
      }
    }

    // ── 差し戻しコメントを分類し、再生成範囲を決める（部分再生成）──
    const multiPointPlan = isRefreshRegeneration ? null : getMultiPointRevisionPlan(existing, comment);
    const classification = multiPointPlan ? {
      type: 'multi_point', scope: [...new Set(multiPointPlan.steps.map(step => step.kind))].join('+'),
      reason: '複数の指摘を段ごとに修正', denySuppression: false,
    } : classifyRevision(comment);
    console.log(`[regenerate] 分類: type=${classification.type} scope=${classification.scope} (${classification.reason})`);

    // ENABLE_PARTIAL_REVISE=false で従来の全文再生成に固定可能
    const partialEnabled = (process.env.ENABLE_PARTIAL_REVISE || 'true').toLowerCase() !== 'false';
    const scope = isRefreshRegeneration
      ? (classification.scope === 'frontmatter' || classification.scope === 'title_only'
        ? 'frontmatter'
        : (!partialEnabled || classification.scope === 'full' ? 'targeted' : classification.scope))
      : (partialEnabled ? classification.scope : 'full');

    if (!isRefreshRegeneration || scope !== 'frontmatter') {
      requireContentCredentials();
    }

    let content;

    if (isRefreshRegeneration) {
      const refreshResult = await freshnessRefresh.regenerateRefreshDraft({
        existing,
        comment,
        classification,
        partialEnabled,
        regenerateSection,
        regenerateTargeted,
      });
      content = refreshResult.content;
      console.log(refreshResult.warning
        ? '[regenerate] 更新案を自動反映できなかったため、手動確認の警告を記録しました'
        : `[regenerate] 更新案を ${refreshResult.scope} で再生成しました`);
    } else if (multiPointPlan) {
      content = await regenerateMultiPoint(existing, comment, multiPointPlan);
    } else if (scope === 'frontmatter') {
      // title_only: 本文を保ったまま title/summary だけ調整（最も安価）
      content = await regenerateTitleOnly(existing, comment);
      console.log('[regenerate] title_only: 本文を保持し frontmatter のみ更新');
    } else if (scope === 'section') {
      // section スコープ: 対象セクションだけ抽出して差し替え／追加
      content = await regenerateSection(existing, comment, classification, { warnIfUnchanged: true });
      console.log('[regenerate] section: 対象セクションのみ差し替え');
    } else if (scope === 'targeted') {
      // targeted: 本文全体を渡し「指摘箇所のみ最小修正」
      content = await regenerateTargeted(existing, comment, { warnIfUnchanged: true });
      console.log('[regenerate] targeted: 指摘箇所のみ最小修正');
    } else {
      // full: 全文再生成（従来）
      console.log(`[regenerate] full: 全文再生成（本文 provider=${contentModel.resolveProvider()}）...`);
      content = await regenerateWithContentModel(existing, comment, { explicitFullRewrite: isExplicitFullRewrite(classification) });
    }

    if (!isRefreshRegeneration) {
    // ── frontmatter 欠落の救済 ────────────────────────────────────
    // full_regenerate は LLM 出力をそのまま使うため、LLM が frontmatter を
    // 出し忘れると後続の restoreSourceGuardFields が例外を投げ、ジョブごと
    // 落ちる（2026-08-17 に発生。通常生成は draft-normalizer が
    // frontmatter をコード側で構築するため同じ事故は起きない）。
    // 本文だけが返ってきた場合は、元記事の frontmatter を被せて救済する。
    if (!/^---\r?\n[\s\S]+?\r?\n---\r?\n/.test(content)) {
      const m = existing.match(/^(---\r?\n[\s\S]+?\r?\n---\r?\n)/);
      if (m) {
        console.warn('[regenerate] ⚠ 再生成結果に frontmatter が無い → 元記事の frontmatter を復元');
        content = m[1] + content.replace(/^\s*/, '');
      } else {
        throw new Error('再生成結果にも元記事にも frontmatter が無く復元できません');
      }
    }

    // 差し戻しで禁止指定された語がタイトルに残っていれば、タイトルからも除去する
    content = await enforceTitleBannedPhrases(content, comment);

    // LLM output must never rewrite source identity or the metadata used to
    // validate it.  Restore the complete guard tuple for every regeneration
    // path (full / section / targeted / title_only).
    // 再生成で frontmatter の管理項目が抜け落ちることがある。
    // 2026-08-29: 適合スコア・recommendation・分類など15項目が失われ、
    // レビュー画面に判定が出ない記事ができた。欠けた分だけ元記事から補う。
    {
      const fixed = restoreMissingSystemFields(existing, content);
      if (fixed.restored.length > 0) {
        content = fixed.content;
        console.warn(`[regenerate] ⚠ frontmatter の項目が欠落 → 元記事から復元: ${fixed.restored.join(', ')}`);
      }
    }

    content = restoreSourceGuardFields(existing, content, {
      resolveSource: resolveSourceForTopic,
    });
    // 出典が弱い（domain-fallback 等）ままなら LLM 出典選定を試みる
    {
      const { meta: srcMeta } = parseFrontmatter(content);
      if (LLM_SOURCE_WEAK_PROVENANCE.has(srcMeta.source_provenance)) {
        const topicLike = {
          slug: srcMeta.slug, title: srcMeta.title,
          persona: srcMeta.primary_persona || srcMeta.persona,
          customer_segment: srcMeta.primary_persona || srcMeta.persona,
          tax_domain: srcMeta.tax_domain || srcMeta.category,
          pain_point: srcMeta.pain_point || '',
          search_intent: srcMeta.search_intent || '',
          source_provenance: srcMeta.source_provenance,
          source_url: srcMeta.source_url, source_title: srcMeta.source_title,
        };
        await prepareSources([topicLike], { ensureInitial: false });
        if (topicLike.source_provenance !== srcMeta.source_provenance) {
          content = content
            .replace(/^(source_url:\s*).*$/m, `$1"${topicLike.source_url}"`)
            .replace(/^(source_title:\s*).*$/m, `$1"${topicLike.source_title}"`)
            .replace(/^(source_provenance:\s*).*$/m, `$1"${topicLike.source_provenance}"`)
            .replace(/^(source_confidence:\s*).*$/m, `$1${topicLike.source_confidence}`);
          console.log(`[regenerate] LLM出典選定で出典を更新: ${srcMeta.source_provenance} → ${topicLike.source_provenance}`);
        }
        content = recordMaterialMetadata(content, { tax_terms: srcMeta.tax_terms, source_bundle: srcMeta.source_bundle, ...topicLike });
      }
    }
    }

    content = await finalizeRegeneration(existing, content, classification);
    fs.writeFileSync(filepath, isRefreshRegeneration ? content : content + '\n', 'utf8');
    console.log(`[regenerate] 再生成完了: content/posts/${filename}`);

    const ghOut = process.env.GITHUB_OUTPUT;
    if (ghOut) {
      writeGithubOutputs(ghOut, { revision_type: classification.type, revision_scope: scope });
    }

    const { meta: regenMeta } = parseFrontmatter(content);
    selfCheckContent(content, regenMeta.article_type || 'basic_explainer', regenMeta.slug || filename);
    return;
  }

  // ── 指定slug生成モード（--force-slug で特定トピックだけ生成）──
  const forceSlugs = (getArg('--force-slug') || '').split(',').map(s => s.trim()).filter(Boolean);
  const forceDate = getArg('--date');

  // ── 通常の新規生成モード（既定1本、DRAFT_COUNT=2 で従来のペア生成）──
  const dateStr = forceDate || getTodayJST();
  const draftCount = resolveDraftCount();
  let pair = [];
  let singleRun;
  const recorder = createWithdrawalRecorder({ force: forceSlugs.length > 0 });
  if (forceSlugs.length > 0) {
    pair = resolveForcedTopics(forceSlugs);
    // --force-slug は選定（既存 slug 除外・cooldown・重複判定）を通らない。
    // 公開済みや未マージ下書きと同じ slug を指定すると、同じ記事がもう1本立つので止める。
    const taken = getExistingSlugs();
    for (const p of loadPendingDraftCorpus()) {
      if (p && p.slug) taken.add(p.slug);
      if (p && p.topic_id) taken.add(p.topic_id);
    }
    const dup = pair.filter(t => taken.has(t.slug)).map(t => t.slug);
    if (dup.length) {
      console.error(`[generate] --force-slug: 既に記事がある slug です（公開済みか未マージ下書き）: ${dup.join(', ')}`);
      process.exit(1);
    }
    console.log(`[generate] --force-slug: ${pair.map(t => t.slug).join(', ')}`);
  } else {
    if (draftCount === 1) {
      singleRun = await runSingleDraft(dateStr, { recorder });
      lastSelectionWarnings = singleRun.results.length ? [] : [singleRun.reason];
    } else {
      pair = await pickPair(dateStr, draftCount, { recorder });
    }
  }
  const expectedCount = forceSlugs.length > 0 ? forceSlugs.length : draftCount;

  console.log(`[generate] 日付: ${dateStr}`);
  console.log(`[generate] 生成本数: ${singleRun ? singleRun.results.length : pair.length}`);

  const results = singleRun ? singleRun.results : await (async () => {
    pair = await preparePairCandidates(pair, draftCount, { force: forceSlugs.length > 0, recorder });
    return generateTopics(pair, dateStr, { recorder });
  })();

  // GitHub Actions 出力変数（2本分）
  const ghOutput = process.env.GITHUB_OUTPUT;
  if (ghOutput) {
    const outputs = { date: dateStr, count: results.length };

    // 1本目（0 本の日は書かない。以前は results[0] を参照して例外で落ちていた）
    if (results[0]) {
      outputs.filename1 = results[0].filename;
      outputs.slug1 = results[0].slug;
      outputs.model1 = results[0].model;
    }

    // 2本目（ある場合）
    if (results.length >= 2) {
      outputs.filename2 = results[1].filename;
      outputs.slug2 = results[1].slug;
      outputs.model2 = results[1].model;
    }

    // 0 本は従来どおり理由を渡す。2 本モードだけ、1 本で終わった理由も渡す。
    // 既定の 1 本モードで 1 本できた場合は「2 本目不足」の理由を出さない。
    if (results.length === 0 || (expectedCount === 2 && results.length < 2)) {
      const reason = lastSelectionWarnings.join(' / ').replace(/[\r\n]+/g, ' ').trim()
        || (results.length === 0
          ? '選定候補が無かったか、生成後の判定で全件を取り下げました'
          : '選定を通過した候補が1件だけでした');
      outputs.single_reason = reason;
    }

    // カンマ区切りリスト（通知・コミット用）
    outputs.filenames = results.map(r => r.filename).join(',');
    outputs.slugs = results.map(r => r.slug).join(',');
    writeGithubOutputs(ghOutput, outputs);
  }
}

if (require.main === module) {
  main().catch(err => {
    console.error('[generate] エラー:', err.message);
    process.exit(1);
  });
}

module.exports = {
  main,
  getExistingSlugs,
  generateFromTemplate,
  generateArticle,
  generateWithContentModel,
  regenerateWithContentModel,
  regenerateSection,
  regenerateTargeted,
  regenerateMultiPoint,
  getMultiPointRevisionPlan,
  callSimpleOpenAI,
  requireContentCredentials,
  applyMissingRulesToBody,
  checkPreparedDuplicates,
  preparePairCandidates,
  checkGeneratedArticle,
  parseFrontmatter,
  resolveDraftCount,
  pickPair,
  runSingleDraft,
  resolvePositiveLimit,
  prepareQueries,
  generateTopics,
  resolveForcedTopics,
  runRefreshMode,
  prepareSources,
  buildRegenSourceBlocks,
  recordMaterialMetadata,
  finalizeRegeneration,
  runFactCheckForArticle,
};
