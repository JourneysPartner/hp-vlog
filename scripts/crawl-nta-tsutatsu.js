'use strict';

/**
 * 国税庁の法令解釈通達（基本通達）を取得してカタログ化する。
 *
 *   node scripts/crawl-nta-tsutatsu.js                 # 全対象を取得
 *   node scripts/crawl-nta-tsutatsu.js --only shotoku  # 1つだけ
 *   node scripts/crawl-nta-tsutatsu.js --limit 5       # 動作確認用に節ページを5件だけ
 *
 * 背景（2026-08-20〜21）:
 *   通達に関する誤りが2日続けて出た。
 *     所基通37-14 を「按分が必要」と書いた（実際は継続適用が条件の任意の取扱い）
 *     商品券の「発行」を非課税と書いた（実際は不課税。消基通6-4-5）
 *   タックスアンサー番号はカタログで実在を照合できるが、通達番号は照合できず、
 *   1つ間違えても検出されないまま公開されていた。
 *
 * 方針:
 *   - タックスアンサーのカタログ（data/nta-sources）と同じ考え方
 *   - 条番号 → 見出し・本文・URL の対応表を作る
 *   - 記事の主出典（source_url）には使わない。引用の照合と原文の提示に使う
 */

const fs = require('fs');
const path = require('path');
const { searchIndex } = require('./lib/catalog-search-index');
const {
  classifyTsutatsuPage, parseIndexPage, normalizeProvisionNo,
} = require('./lib/tsutatsu-parser');
const { loadAcceptedRemovals, parseAcceptedRemovals } = require('./lib/tsutatsu-accepted-removals');

const ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'data', 'nta-tsutatsu');

// 対象。所得税・消費税から始め、問題なく取得できたので法人税を追加した。
// 法人税基本通達は、リース取引・中古資産の耐用年数など「法人税の通達しか
// 存在しない論点」を個人事業者向けの記事で引くときに必要になる
// （例: リースのタックスアンサーは No.5700〜5705 の法人税しかない）。
// 相続税法基本通達は目次の構造が他と異なるため別途対応する。
const CIRCULARS = {
  shotoku: {
    label: '所得税基本通達',
    short: '所基通',
    index: 'https://www.nta.go.jp/law/tsutatsu/kihon/shotoku/01.htm',
  },
  shohi: {
    label: '消費税法基本通達',
    short: '消基通',
    index: 'https://www.nta.go.jp/law/tsutatsu/kihon/shohi/01.htm',
  },
  hojin: {
    label: '法人税基本通達',
    short: '法基通',
    index: 'https://www.nta.go.jp/law/tsutatsu/kihon/hojin/01.htm',
  },
  // 相続税は他の3通達と URL 階層も条番号の形式も違う。
  //   URL      /kihon/sisan/sozoku2/…（他は /kihon/<税目>/…）
  //   条番号   1の3・1の4共-1 のように「・」「共」が入る
  //   目次     節ページへのリンクにアンカーが付く（01/01.htm#a-1_1_2_1）
  // そのため linkKey を別に持たせる。
  sozoku: {
    label: '相続税法基本通達',
    short: '相基通',
    index: 'https://www.nta.go.jp/law/tsutatsu/kihon/sisan/sozoku2/01.htm',
    linkKey: 'sisan',
  },
  ...{
    "hyoka": {
      "label": "財産評価基本通達",
      "short": "評基通",
      "index": "https://www.nta.go.jp/law/tsutatsu/kihon/sisan/hyoka_new/01.htm"
    },
    "sochi_sozoku": {
      "label": "租税特別措置法（相続税法の特例関係）の取扱いについて",
      "short": "措通",
      "index": "https://www.nta.go.jp/law/tsutatsu/kobetsu/sozoku/sochiho/080708/01.htm"
    },
    "sochi_shotoku": {
      "label": "租税特別措置法に係る所得税の取扱いについて",
      "short": "措通",
      "index": "https://www.nta.go.jp/law/tsutatsu/kobetsu/shotoku/sochiho/801226/sinkoku/01.htm"
    },
    "sochi_joto": {
      "label": "租税特別措置法（山林所得・譲渡所得関係）の取扱いについて",
      "short": "措通",
      "index": "https://www.nta.go.jp/law/tsutatsu/kobetsu/shotoku/sochiho/710826/sanrin/sanjyou/01.htm"
    },
    "sochi_hojin": {
      "label": "租税特別措置法関係通達（法人税編）",
      "short": "措通",
      "index": "https://www.nta.go.jp/law/tsutatsu/kobetsu/hojin/sochiho/750214/01.htm"
    }
  }
};

const SLEEP_MS = 1000;   // 1 秒 1 リクエスト
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function fetchShiftJis(url) {
  const res = await fetch(url, { headers: { 'user-agent': 'hp-vlog-tsutatsu-crawler' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  // 通達ページは Shift_JIS。meta で UTF-8 を名乗るページがあれば従う。
  const head = buf.slice(0, 1024).toString('latin1');
  const enc = /charset=utf-?8/i.test(head) ? 'utf-8' : 'shift_jis';
  return new TextDecoder(enc).decode(buf);
}

function getArg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : null;
}

async function crawlCircular(key, def, limit, { fetchPage = fetchShiftJis, pause = sleep } = {}) {
  console.log(`\n=== ${def.label} ===`);
  const indexHtml = await fetchPage(def.index);
  let urls = parseIndexPage(indexHtml, def.linkKey || key, def.index);
  if (!urls.length) throw new Error('通達の本文ページが見つかりません');
  if (limit) urls = urls.slice(0, limit);
  console.log(`  節ページ: ${urls.length} 件`);

  const provisions = [];
  const errors = [];
  const non_provision_pages = [], missing_pages = [];
  const unreadable = [], fetchErrors = [];
  let done = 0;

  for (const url of urls) {
    try {
      const html = await fetchPage(url);
      const parsed = classifyTsutatsuPage(html, { url, circular: key });
      if (parsed.type === 'unreadable') {
        const error = new Error('本文ページの項目が0件です');
        error.code = 'TSUTATSU_UNREADABLE';
        throw error;
      }
      if (parsed.type === 'missing') missing_pages.push({ url });
      if (parsed.type === 'non_provision') non_provision_pages.push({ url, reason: parsed.reason });
      for (const p of parsed.provisions) {
        provisions.push({ ...p, section: parsed.sectionTitle });
      }
      if (parsed.skipped.length > 0) {
        const example = parsed.skipped[0];
        console.warn(`  [warn] 条番号として読めない見出しを ${parsed.skipped.length} 件飛ばしました`);
        console.warn(`         ${url}`);
        console.warn(`         例: ${example.no} ${example.title}`);
      }
      done++;
      if (done % 20 === 0) console.log(`  ${done}/${urls.length} …`);
    } catch (e) {
      (e.code === 'TSUTATSU_UNREADABLE' ? unreadable : fetchErrors).push(`${url}: ${e.message}`);
    }
    await pause(SLEEP_MS);
  }

  // 比率と絶対数の両方で、サイト構造の変化を見逃さない。
  errors.push(...unreadable, ...fetchErrors);
  if (missing_pages.length * 100 > urls.length * 15 || missing_pages.length > 10) {
    errors.push(`リンク切れが許容範囲を超えています（${missing_pages.length}/${urls.length} ページ）`);
  }

  // 条番号の重複を検出（同じ番号が2箇所に出るのは解析ミスの兆候）
  const byNo = new Map();
  const duplicates = [];
  for (const p of provisions) {
    if (byNo.has(p.no)) duplicates.push(p.no);
    else byNo.set(p.no, p);
  }

  console.log(`  取得: ${provisions.length} 条 / 重複 ${duplicates.length} / エラー ${errors.length}`);
  console.log(`  項目の無いページ: ${non_provision_pages.length} 件 / リンク切れ: ${missing_pages.length} 件`);
  non_provision_pages.forEach(p => console.warn(`    項目なし: ${p.url}: ${p.reason}`));
  missing_pages.forEach(p => console.warn(`    リンク切れ: ${p.url}`));
  unreadable.forEach(e => console.warn(`    読み落とし: ${e}`));
  fetchErrors.forEach(e => console.warn(`    取得の失敗: ${e}`));
  errors.slice(unreadable.length + fetchErrors.length).forEach(e => console.warn(`    ⚠ ${e}`));

  return { key, def, urls, provisions, duplicates, errors, non_provision_pages, missing_pages };
}

function provisionsByNumber(provisions, key) {
  const byNo = {};
  for (const p of provisions) {
    const entry = { no: p.no, title: p.title, body: p.body, url: p.url, section: p.section };
    if (key === 'hyoka' || key.startsWith('sochi_')) {
      if (!byNo[p.no]) byNo[p.no] = entry;
      else {
        const entries = Array.isArray(byNo[p.no]) ? byNo[p.no] : [byNo[p.no]];
        if (!entries.some(previous => previous.title === entry.title && previous.body === entry.body)) {
          byNo[p.no] = [...entries, entry];
        }
      }
    } else if (!byNo[p.no] || p.body.length > byNo[p.no].body.length) byNo[p.no] = entry;
  }
  return byNo;
}

async function main({ outDir = OUT_DIR, fetchPage, pause, acceptedRemovals } = {}) {
  // 一覧の形が崩れていたら、取得も出力もしないうちに失敗させる（安全側）。
  // 試験からだけ、JSON を読んだ後のオブジェクトを直接渡せる。
  const acceptedByCircular = acceptedRemovals === undefined
    ? loadAcceptedRemovals({ knownCatalogs: Object.keys(CIRCULARS) })
    : parseAcceptedRemovals(acceptedRemovals, Object.keys(CIRCULARS));

  const only = getArg('--only');
  const limit = Number(getArg('--limit')) || 0;
  const targets = Object.entries(CIRCULARS).filter(([k]) => !only || k === only);
  if (targets.length === 0) throw new Error(`--only の指定が不正: ${only}`);

  fs.mkdirSync(outDir, { recursive: true });

  // --only で1つだけ取得したときに、他の通達の記録を消さないよう既存を読む。
  const indexPath = path.join(outDir, 'index.json');
  let index = [];
  try {
    index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    if (!Array.isArray(index)) index = [];
  } catch (_error) { index = []; }
  let totalErrors = 0;
  let commentRemoved = 0;
  let indexUpdated = false;

  for (const [key, def] of targets) {
    const r = await crawlCircular(key, def, limit, { fetchPage, pause });
    totalErrors += r.errors.length;
    if (!r.provisions.length || r.errors.length) {
      totalErrors += r.provisions.length ? 0 : 1;
      console.error(`  ${key}: 取り込みが完了していないため既存のカタログを保持します`);
      continue;
    }

    // 本文は通達ごとに1ファイル。条番号で引ける形にする。
    const bodyPath = path.join(outDir, `${key}.json`);
    const byNo = provisionsByNumber(r.provisions, key);
    const acceptedForCircular = acceptedByCircular.get(key) || new Map();
    let removedComments = [];
    let acceptedLost = [];
    if (fs.existsSync(bodyPath)) {
      try {
        const previous = JSON.parse(fs.readFileSync(bodyPath, 'utf8')).provisions;
        if (!previous || typeof previous !== 'object' || Array.isArray(previous)) throw new Error('既存の項目を読めません');
        // 重複番号の別項目も数え、同数の番号差し替えも止める。
        const count = entries => Object.values(entries).reduce((sum, entry) => sum + (Array.isArray(entry) ? entry.length : 1), 0);
        const lost = Object.keys(previous).filter(no => !Object.hasOwn(byNo, no));
        // 前の本文に印がある番号だけ、その番号で実際に減った件数を差し引く。
        removedComments = Object.entries(previous).flatMap(([no, entry]) => {
          const entries = Array.isArray(entry) ? entry : [entry];
          const nextCount = Object.hasOwn(byNo, no) ? [].concat(byNo[no]).length : 0;
          const removed = entries.length - nextCount;
          return removed > 0 && entries.some(p => /<!--|-->/.test(p.body)) ? [{ no, removed }] : [];
        });
        const removedCommentNos = new Set(removedComments.map(entry => entry.no));
        // 受け入れ一覧にある番号で、コメントの中だった番号ではないものだけを受け入れる。
        // 照合はその通達の一覧との完全一致（Map.prototype.has）だけ。
        acceptedLost = lost.filter(no => acceptedForCircular.has(no) && !removedCommentNos.has(no));
        // 受け入れた番号の分は、前回の項目数（配列なら長さ、そうでなければ 1）だけ差し引く。
        const acceptedLostCount = acceptedLost.reduce(
          (sum, no) => sum + (Array.isArray(previous[no]) ? previous[no].length : 1), 0);
        const acceptedCount = removedComments.reduce((sum, entry) => sum + entry.removed, 0) + acceptedLostCount;
        const unexpectedLost = lost.filter(no => !removedCommentNos.has(no) && !acceptedForCircular.has(no));
        if (count(byNo) < count(previous) - acceptedCount || unexpectedLost.length) {
          totalErrors++;
          console.error(`  ${key}: 番号の消失または項目の減少（${count(previous)} → ${count(byNo)}）のため既存のカタログを保持します`);
          lost.forEach(no => console.error(`    消えた番号: ${no}${acceptedForCircular.has(no) ? '（受け入れ一覧にあり）' : ''}`));
          continue;
        }
      } catch (error) {
        totalErrors++;
        console.error(`  ${key}: 既存のカタログを確認できないため保持します: ${error.message}`);
        continue;
      }
    }
    fs.writeFileSync(bodyPath, `${JSON.stringify({
      circular: key,
      label: def.label,
      short: def.short,
      index_url: def.index,
      fetched_at: new Date().toISOString(),
      section_pages: r.urls.length,
      provisions: byNo,
      non_provision_pages: r.non_provision_pages,
      missing_pages: r.missing_pages,
      ...(key === 'hyoka' || key.startsWith('sochi_') ? { duplicates: r.duplicates } : {}),
    }, null, 2)}\n`, 'utf8');
    for (const { no, removed } of removedComments) {
      console.log(`    コメントの中だった番号: ${no}（${removed} 件）`);
      commentRemoved += removed;
    }
    for (const no of acceptedLost) {
      console.log(`    受け入れ一覧で認めた番号の消失: ${no}（${acceptedForCircular.get(no).amended_by}）`);
    }
    const searchEntries = Object.entries(byNo).flatMap(([no, entry]) => (Array.isArray(entry) ? entry : [entry]).map((p, i) => ({
      id: `tsutatsu:${key}:${no}${i ? ':' + (i + 1) : ''}`, kind: 'tsutatsu', circular: key, no, variant: i,
      title: `${def.label} ${p.title || ''}`, url: p.url, text: p.body, law_version: '',
    })));
    fs.writeFileSync(path.join(outDir, `${key}.index.json`), JSON.stringify({ entries: searchIndex(searchEntries) }) + '\n', 'utf8');

    // 同じ通達の古い記録は差し替える
    index = index.filter(e => e.circular !== key);
    index.push({
      circular: key,
      label: def.label,
      short: def.short,
      index_url: def.index,
      file: `${key}.json`,
      search_index: `${key}.index.json`,
      section_pages: r.urls.length,
      provision_count: Object.keys(byNo).length,
      errors: r.errors.length,
      fetched_at: new Date().toISOString(),
    });
    indexUpdated = true;
    console.log(`  → ${path.relative(ROOT, bodyPath)}（${Object.keys(byNo).length} 条）`);
  }

  if (indexUpdated) {
    index.sort((a, b) => a.circular.localeCompare(b.circular));
    fs.writeFileSync(indexPath, `${JSON.stringify(index, null, 2)}\n`, 'utf8');
  }
  console.log(`\n[tsutatsu] 目次: ${path.relative(ROOT, indexPath)}`);

  const ghOut = process.env.GITHUB_OUTPUT;
  if (ghOut) {
    const total = index.reduce((a, b) => a + b.provision_count, 0);
    fs.appendFileSync(ghOut, `provisions=${total}\n`);
    fs.appendFileSync(ghOut, `errors=${totalErrors}\n`);
    fs.appendFileSync(ghOut, `comment_removed=${commentRemoved}\n`);
  }

  if (totalErrors > 0) process.exitCode = 1;
}

if (require.main === module) {
  main().catch(e => {
    console.error(`[tsutatsu] 失敗: ${e.message}`);
    process.exit(1);
  });
}

module.exports = { CIRCULARS, crawlCircular, normalizeProvisionNo, provisionsByNumber, main };
