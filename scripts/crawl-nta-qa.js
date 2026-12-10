#!/usr/bin/env node
'use strict';
/**
 * 国税庁のQ&A・事例集（PDF）を取得してカタログ化する。
 *
 *   node scripts/crawl-nta-qa.js                # 全対象を取得
 *   node scripts/crawl-nta-qa.js --only invoice # 1つだけ
 *   node scripts/crawl-nta-qa.js --limit 5      # 動作確認用に5件だけ
 *
 * 背景（2026-09-01）:
 *   「インボイス登録をやめたい」の記事が、取消届出書の期限を「12月31日まで」と誤り
 *   （正しくは課税期間の初日から起算して15日前の日まで）、さらに「取り消せば免税事業者に
 *   戻れる」と単純化した。実際は登録した経路で結論が変わる（経過措置なら2年縛りがある）。
 *
 *   原因は、カタログがタックスアンサー・質疑応答事例・基本通達の3種類しか収録して
 *   おらず、インボイスの詳細が載っている Q&A（PDF）が入っていなかったこと。
 *   全2,222件を全文検索しても、経過措置の2年縛りは1件も収録されていなかった。
 *
 *   これまでは必要が生じた都度、手で nta-reference-pages.js に登録して凌いできたが、
 *   4件とも記事に誤りが出てから後追いで登録している。後追いをやめるために取り込む。
 *
 * 方針:
 *   - タックスアンサー・質疑応答と同じ考え方。data/nta-qa/ に本文を保存する
 *   - 記事の主出典（source_url）には使わない。参考資料として本文を渡すのに使う
 *   - PDF のテキスト抽出は pdftotext に依存する。無い環境では明示的に失敗させる
 *   - 取得間隔を空ける（既定1.2秒）。国税庁のサーバに負荷をかけない
 */
const fs = require('fs');
const path = require('path');
const https = require('https');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'data', 'nta-qa');
const INDEX_PATH = path.join(OUT_DIR, 'index.json');
const KNOWN_DRIFT_PATH = path.join(ROOT, 'data', 'nta-qa-known-drift.json');
const FETCH_DELAY_MS = 1200;
const HOST = 'https://www.nta.go.jp';
const DOT_LEADER_RE = /[·・．.…]{6,}/;

function looksLikeTableOfContents(body) {
  return DOT_LEADER_RE.test(String(body || ''));
}

function hasAnswerLikeContent(body) {
  return /【答】|（答）|【回答要旨】|【回答】|(?:^|\s)答(?=\s|[：:]|$)/.test(String(body || ''));
}

// ── 取得対象 ─────────────────────────────────────────────────
// indexUrl: PDFリンクを拾う目次ページ（linkPattern に一致するリンクを対象にする）
// docs:     目次を持たない単発の資料
const SOURCES = {
  invoice: {
    label: 'インボイス制度に関するQ&A',
    tax_category: '消費税',
    tax_category_code: 'shohi',
    tax_domain: 'invoice_system',
    indexUrl: `${HOST}/taxes/shiraberu/zeimokubetsu/shohi/keigenzeiritsu/qa_invoice_mokuji.htm`,
    linkPattern: /pdf\/qa\/[\w-]+\.pdf$/,
    docs: [
      {
        id: 'faq',
        // 総集編（多数の問をまとめた資料）。個別の問より後ろに回す。
        digest: true,
        title: 'インボイス制度に関するQ&A（多く寄せられるご質問）',
        url: `${HOST}/taxes/shiraberu/zeimokubetsu/shohi/keigenzeiritsu/pdf/0521-1334-faq.pdf`,
      },
      {
        id: 'jireishu',
        digest: true,
        title: 'インボイス制度において事業者が注意すべき事例集',
        url: `${HOST}/taxes/shiraberu/zeimokubetsu/shohi/keigenzeiritsu/pdf/0023007-071.pdf`,
      },
    ],
  },

  // 電子帳簿保存法の一問一答。PDFではなくHTMLページで公開されている。
  // 1ページに複数の問がまとまっているため、問ごとには分けずページ単位で保存する。
  denshi_torihiki: {
    label: '電子帳簿保存法一問一答【電子取引関係】',
    tax_category: '帳簿・経費',
    tax_category_code: 'chobo',
    tax_domain: 'bookkeeping_expenses',
    format: 'html',
    indexUrl: `${HOST}/law/joho-zeikaishaku/sonota/jirei/07denshi/index.htm`,
    linkPattern: /07denshi\/[^/]+\.htm$/,
  },
  denshi_scan: {
    label: '電子帳簿保存法一問一答【スキャナ保存関係】',
    tax_category: '帳簿・経費',
    tax_category_code: 'chobo',
    tax_domain: 'bookkeeping_expenses',
    format: 'html',
    indexUrl: `${HOST}/law/joho-zeikaishaku/sonota/jirei/07scan/index.htm`,
    linkPattern: /07scan\/[^/]+\.htm$/,
  },

  // 消費税の軽減税率。8%か10%かの判断は事例ごとに分かれ、
  // タックスアンサーには一般論しかない。小売店・飲食業の読者に直結する。
  // まとめPDF1本に多数の問が入っているので、問ごとに分割して保存する。
  keigen: {
    label: '消費税の軽減税率制度に関するQ&A',
    tax_category: '消費税',
    tax_category_code: 'shohi',
    tax_domain: 'consumption_tax',
    split: true,
    docs: [
      {
        id: 'gaiyo',
        title: '消費税の軽減税率制度に関するQ&A（制度概要編）',
        url: `${HOST}/taxes/shiraberu/zeimokubetsu/shohi/keigenzeiritsu/pdf/qa/02-01.pdf`,
      },
      {
        id: 'jirei',
        title: '消費税の軽減税率制度に関するQ&A（個別事例編）',
        url: `${HOST}/taxes/shiraberu/zeimokubetsu/shohi/keigenzeiritsu/pdf/qa/03-01.pdf`,
      },
    ],
  },

  // 国境を越えた役務の提供とプラットフォーム課税。
  // 電子書籍・オンライン講座・広告など、EC・コンテンツ販売の読者に関わる。
  // 2026-08-16: プラットフォーム課税の対象（国外事業者限定）を誤った記事が出ている。
  cross_border: {
    label: '国境を越えた役務の提供に係る消費税',
    tax_category: '消費税',
    tax_category_code: 'shohi',
    tax_domain: 'overseas_transactions',
    docs: [
      {
        id: 'kokunai',
        title: '国境を越えた役務の提供に係る消費税の課税の見直し等について（国内事業者の皆さまへ）',
        url: `${HOST}/publication/pamph/pdf/cross-kokunai.pdf`,
      },
      {
        id: 'platform_kokugai',
        title: '消費税のプラットフォーム課税に関するQ&A（国外事業者用）',
        url: `${HOST}/publication/pamph/shohi/kazei/pdf/0024004-028_02-1.pdf`,
      },
      {
        id: 'platform_jigyosha',
        title: '消費税のプラットフォーム課税に関するQ&A（プラットフォーム事業者用）',
        url: `${HOST}/publication/pamph/shohi/kazei/pdf/0024004-028_02-2.pdf`,
      },
    ],
  },

  // 暗号資産の税務。売却・交換・マイニング・ステーキングなど、
  // タックスアンサーには載っていない具体的な計算と判定が並ぶ。
  // クリエイター・EC・投資をする個人事業主の読者に関わる。
  // 「（見出し）問N」ではなく「１－１ 見出し 問 … 答 …」の形式なので
  // splitBy: 'numbered' で分割する。
  kasou: {
    label: '暗号資産等に関する税務上の取扱いについて（FAQ）',
    tax_category: '所得税',
    tax_category_code: 'shotoku',
    tax_domain: 'income_tax',
    splitBy: 'numbered',
    docs: [
      {
        id: 'faq',
        title: '暗号資産等に関する税務上の取扱いについて（情報）',
        url: `${HOST}/publication/pamph/pdf/0025012-067.pdf`,
      },
    ],
  },

  // 相続税・贈与税。令和5年度改正で暦年課税の加算期間が3年から7年に延び、
  // 相続時精算課税に年110万円の基礎控除ができた。改正直後で判断が固まっておらず、
  // タックスアンサーには結論しか載っていない。具体的な計算例は質疑応答事例にある。
  // 相続は問い合わせにつながりやすく、読者の関心も高い。
  sozoku: {
    label: '相続税及び贈与税等に関する質疑応答事例（令和5年度税制改正関係）',
    tax_category: '相続税・贈与税',
    tax_category_code: 'sozoku',
    tax_domain: 'inheritance_tax',
    splitBy: 'paren',
    docs: [
      {
        id: 'r5kaisei',
        title: '相続税及び贈与税等に関する質疑応答事例（令和5年度税制改正関係）',
        url: `${HOST}/law/joho-zeikaishaku/sozoku/pdf/0024006-159.pdf`,
      },
    ],
  },

  // 相続税・贈与税の改正のあらましと、教育資金の一括贈与の非課税制度。
  // どちらも問と答の形ではないので分割しない（1件の資料として保存する）。
  sozoku_pamph: {
    label: '相続税・贈与税のパンフレット',
    tax_category: '相続税・贈与税',
    tax_category_code: 'sozoku',
    tax_domain: 'inheritance_tax',
    docs: [
      {
        id: 'kaisei_r5',
        title: '相続税及び贈与税の税制改正のあらまし（令和5年度）',
        url: `${HOST}/publication/pamph/pdf/0023006-004.pdf`,
      },
      {
        id: 'kyoiku_shikin',
        title: '祖父母などから教育資金の一括贈与を受けた場合の贈与税の非課税制度のあらまし',
        url: `${HOST}/publication/pamph/sozoku-zoyo/201304/pdf/0023004-114_02.pdf`,
      },
    ],
  },
};

// ── HTTP ────────────────────────────────────────────────────
// 1 回だけ取得する。再試行は fetchWithRetry が行う。
const NTA_ERROR_BODY_LIMIT = 200 * 1024;   // エラー応答は先頭 200KB まで読む
function fetchOnce(url, redirects = 0, options = {}) {
  const get = typeof options.get === 'function' ? options.get : https.get;
  return new Promise((resolve, reject) => {
    if (redirects > 3) return reject(new Error('リダイレクトが多すぎます'));
    const req = get(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (hp-vlog nta-qa crawler)' },
      timeout: 30000,
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        const next = new URL(res.headers.location, url).toString();
        res.resume();
        return resolve(fetchOnce(next, redirects + 1, options));
      }
      if (res.statusCode !== 200) {
        // 停止中ページ（「国税庁からのお知らせ」）かどうかを本文で見分ける。
        // 本文は上限まで控え、残りは読み捨てる。
        const chunks = [];
        let size = 0;
        let settled = false;
        const fail = () => {
          if (settled) return;
          settled = true;
          const error = new Error(`HTTP ${res.statusCode}: ${url}`);
          error.statusCode = res.statusCode;
          error.body = Buffer.concat(chunks);
          reject(error);
        };
        res.on('data', (chunk) => {
          if (size >= NTA_ERROR_BODY_LIMIT) return;
          const rest = NTA_ERROR_BODY_LIMIT - size;
          const part = chunk.length > rest ? chunk.slice(0, rest) : chunk;
          chunks.push(part);
          size += part.length;
        });
        res.on('end', fail);
        res.on('close', fail);
        return;
      }
      const chunks = [];
      let settled = false;
      // M3: 200 でも接続が途中で切れることがある（Content-Length より短いまま close）。
      // 途中までの本文を成功として返さない。
      const failIncomplete = () => {
        if (settled) return;
        settled = true;
        const error = new Error(`接続が途中で切れました: ${url}`);
        error.code = 'ECONNRESET_NTA';
        reject(error);
      };
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        if (settled) return;
        settled = true;
        resolve(Buffer.concat(chunks));
      });
      res.on('error', failIncomplete);
      res.on('close', () => {
        if (settled) return;
        if (!res.complete) return failIncomplete();
        settled = true;
        resolve(Buffer.concat(chunks));
      });
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      const error = new Error(`タイムアウト: ${url}`);
      error.code = 'ETIMEDOUT_NTA';
      reject(error);
    });
  });
}

function decodeHtml(buf) {
  const head = buf.toString('binary').slice(0, 2048);
  const m = head.match(/charset=["']?([\w-]+)/i);
  const charset = (m ? m[1] : 'utf-8').toLowerCase().replace(/[-_]/g, '');
  const enc = (charset === 'shiftjis' || charset === 'sjis' || charset === 'ms932' || charset === 'windows31j')
    ? 'shift_jis' : (charset === 'eucjp' ? 'euc-jp' : 'utf-8');
  try { return new TextDecoder(enc).decode(buf); } catch (_) { return buf.toString('utf8'); }
}

/**
 * 応答が「国税庁からのお知らせ」（メンテナンス等の停止中ページ）か。
 * PDF・空・undefined でも落ちないようにする。
 */
function isNtaSuspendedPage(body) {
  if (!body) return false;
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
  const title = decodeHtml(buf).match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return !!title && title[1].includes('国税庁からのお知らせ');
}

// 一時的なエラー（5xx・タイムアウト）だけ、待って取り直す。
const NTA_FETCH_RETRIES = 2;                 // 追加の試行回数（合計3回）
const NTA_FETCH_RETRY_DELAY_MS = 45000;      // 試行の間隔（国税庁に負荷をかけない）
// M1: 実行全体で許す再試行の回数。1 件ごとの上限だけだと、停止しかけた日に
// 何十件も 45 秒待ちを繰り返して workflow の時間を使い切る。
const NTA_FETCH_RETRY_BUDGET = 4;

function ntaSuspendedError(url) {
  const error = new Error('国税庁サイトが停止中です（「国税庁からのお知らせ」が表示されています）。'
    + `時間をおいて再実行してください: ${url}`);
  error.code = 'NTA_SITE_SUSPENDED';
  return error;
}

/** 再試行してよい一時的なエラーか（5xx とタイムアウト、途中で切れた応答だけ）。 */
function isTransientNtaError(error) {
  if (!error) return false;
  if (error.code === 'ETIMEDOUT_NTA') return true;
  if (error.code === 'ECONNRESET_NTA') return true;
  return typeof error.statusCode === 'number'
    && error.statusCode >= 500 && error.statusCode <= 599;
}

/**
 * 一時的なエラー（5xx・タイムアウト）だけ待って取り直す取得。
 * 停止中ページは再試行せず、すぐ失敗させる（時間をおかないと直らないため）。
 *
 * options.budget に { remaining } を渡すと、実行全体で使える再試行の回数を
 * 分け合う。0 になったら待たずにその場のエラーを返す。
 */
async function fetchWithRetry(url, options = {}) {
  const fetchOnceFn = typeof options.fetchOnce === 'function' ? options.fetchOnce : fetchOnce;
  const sleep = typeof options.sleep === 'function'
    ? options.sleep
    : (ms) => new Promise(r => setTimeout(r, ms));
  const retries = Number.isInteger(options.retries) ? options.retries : NTA_FETCH_RETRIES;
  const retryDelayMs = typeof options.retryDelayMs === 'number'
    ? options.retryDelayMs
    : NTA_FETCH_RETRY_DELAY_MS;
  const logger = options.logger === undefined ? console : options.logger;
  const budget = options.budget && typeof options.budget === 'object' ? options.budget : null;
  const warn = (message) => { if (logger && logger.warn) logger.warn(message); };
  const delaySeconds = Math.round(retryDelayMs / 1000);

  for (let attempt = 0; ; attempt++) {
    try {
      const buf = await fetchOnceFn(url);
      if (isNtaSuspendedPage(buf)) throw ntaSuspendedError(url);
      return buf;
    } catch (error) {
      if (error && error.code === 'NTA_SITE_SUSPENDED') throw error;
      if (error && error.body && isNtaSuspendedPage(error.body)) {
        throw ntaSuspendedError(url);
      }
      if (attempt < retries && isTransientNtaError(error)) {
        if (budget) {
          if (budget.remaining <= 0) {
            warn(`再試行の上限（実行全体で ${NTA_FETCH_RETRY_BUDGET} 回）に達したため`
              + `再試行しません: ${error.message}`);
            throw error;
          }
          budget.remaining -= 1;
        }
        warn(`一時的なエラーのため ${delaySeconds}秒後に再試行します `
          + `(${attempt + 1}/${retries}): ${error.message}`);
        await sleep(retryDelayMs);
        continue;
      }
      throw error;
    }
  }
}

// 実データの取得で共有する再試行の残り回数（プロセス内で 1 つ）。
const NTA_FETCH_BUDGET = { remaining: NTA_FETCH_RETRY_BUDGET };

function fetchBuffer(url) {
  return fetchWithRetry(url, { budget: NTA_FETCH_BUDGET });
}

// ── PDF → テキスト ───────────────────────────────────────────
let _pdftotextChecked = false;
function ensurePdftotext() {
  if (_pdftotextChecked) return;
  try {
    execFileSync('pdftotext', ['-v'], { stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    // pdftotext -v はバージョンを stderr に出して終了コード99を返す。
    // 「実行できたが非ゼロ終了」と「そもそも見つからない」を区別する。
    if (error.code === 'ENOENT') {
      throw new Error('pdftotext が見つかりません（poppler-utils が必要です）');
    }
  }
  _pdftotextChecked = true;
}

function pdfToText(buf) {
  ensurePdftotext();
  const tmp = path.join(os.tmpdir(), `nta-qa-${process.pid}-${Date.now()}`);
  const pdfPath = `${tmp}.pdf`;
  const txtPath = `${tmp}.txt`;
  try {
    fs.writeFileSync(pdfPath, buf);
    execFileSync('pdftotext', ['-enc', 'UTF-8', pdfPath, txtPath], { stdio: 'ignore' });
    return fs.readFileSync(txtPath, 'utf8');
  } finally {
    for (const f of [pdfPath, txtPath]) { try { fs.unlinkSync(f); } catch (_) { /* noop */ } }
  }
}

/** HTMLページから本文テキストを取り出す（電子帳簿保存法の一問一答はHTMLで公開されている） */
function htmlToText(html) {
  let text = String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#\d+;/g, ' ')
    .replace(/&[a-z]+;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // 本文は最初の「問○」から始まる。手前のパンくず・ページ見出しは落とす。
  const first = text.search(/問\s?[\d０-９]/);
  if (first > 0) text = text.slice(first);
  // 末尾はサイト共通のフッタ（関連リンク・サイトマップ等）。そこで切る。
  const tail = text.search(/(?:関連情報|関連リンク|サイトマップ|お問い合わせ先|このページの先頭へ)/);
  if (tail > 200) text = text.slice(0, tail);
  return text.trim();
}

/** 抽出テキストを整形し、題名（問）と本文に分ける */
function parseQaText(raw) {
  const text = String(raw || '').replace(/\r\n/g, '\n').replace(/[ \t　]+/g, ' ').trim();
  if (!text) return null;
  const flat = text.replace(/\n+/g, ' ').replace(/\s{2,}/g, ' ').trim();

  // 「（見出し） 問12 …」の形が基本。ただし章の先頭のファイルは
  // 「Ⅰ 適格請求書等保存方式の概要 （見出し） 問1 …」のように章見出しが前に付く。
  // 先頭から探すのではなく、最初の「（見出し）＋問番号」の組を拾う。
  // PDF は「（見出し） 問12 …」。HTML は「問1 電子取引の制度は…」のように
  // 見出しの括弧が無く、問文がそのまま続く。両方に対応する。
  const headed = flat.match(/（([^（）]{2,60})）\s*(問\s?[\d０-９]+(?:\s?[\-－]\s?[\d０-９]+)?)/);
  if (!headed) {
    const plain = flat.match(/^(問\s?[\d０-９]+(?:\s?[\-－]\s?[\d０-９]+)?)\s*([^。]{4,60})/);
    if (plain) {
      const no = plain[1].replace(/\s/g, '');
      return { title: `${no} ${plain[2].trim()}`, qNo: no, body: flat };
    }
  }
  const title = headed ? `${headed[2].replace(/\s/g, '')} ${headed[1]}` : null;
  const qNo = headed ? headed[2].replace(/\s/g, '') : null;

  return { title, qNo, body: flat };
}

/**
 * まとめPDF（1本に多数の問が入っている資料）を問ごとに切り分ける。
 *
 * 軽減税率の個別事例編は約10万字あり、1件として保存すると本文の上限（1,800字）で
 * 冒頭しか渡らず役に立たない。「（見出し）問N …」の区切りで分割する。
 *
 * 先頭には目次が付いており、そこにも同じ「（見出し）問N」が並ぶ。本文にだけある
 * 「【答】」と長さ、ページ番号の点線で目次を除外する。
 */
const QUESTION_CARD_RE = /問\s?[\d０-９]+(?:\s?[\-－]\s?[\d０-９]+)?/g;
const QUESTION_HEADING_RE = /（([^（）]{2,60})）/g;
// 見出しの後ろで札を探す範囲。実データでは見出しから札まで 40〜45 字。
const QUESTION_CARD_WINDOW = 100;

/** 見出しが段落の先頭（前が文末かページ番号）にあるか。 */
function startsParagraph(flat, index) {
  const before = flat.slice(0, index).replace(/\s+$/, '');
  if (!before) return true;
  if (/[。！？）」]$/.test(before)) return true;
  // ページ番号の直後は、章の見出しを挟んでいても段落の先頭とみなす。
  // 「- 52 -」の形と「-8-」の形（空白なし）の両方を見る。
  const page = before.match(/(?:^|\s)-\s*\d+\s*-([\s\S]{0,40})$/);
  return !!page && !/[。！？]/.test(page[1]);
}

/** 見出しとして扱わない文字列か（法令の引用・欄外の注記・文など）。 */
function isIgnoredHeading(text) {
  const trimmed = String(text || '').trim();
  // 法令・通達の引用（「（消法２①九の二）」「（基通５－９－12）」など）は見出しではない。
  if (/消法|消令|基通|附則|別表|通達/.test(trimmed)) return true;
  // 「（参考）」「（注）」「（参考１）」「（注２）」などの欄外の見出しも問の見出しではない。
  if (/^(?:参考|注|注釈)\s*[\d０-９]*$/.test(trimmed)) return true;
  if (/^(?:凡例|目次|はじめに)$/.test(trimmed)) return true;
  // 文（「…といいます。」など）は見出しではない。
  if (/。$/.test(trimmed)) return true;
  return false;
}

/**
 * 問の見出しの空白を整える（R2）。
 * `（` `）` `「` `」` の前後の空白を除き、続く空白を 1 つにし、前後の空白を落とす。
 * 本文には当てない（題名の見出しの部分だけに使う）。
 */
function tidyHeading(text) {
  return String(text || '')
    .replace(/\s*([（）「」])\s*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 「問N」「問N-M」を比べるための [N, M] を返す（全角数字は半角として扱う）。 */
function questionNumberKey(card) {
  const compact = String(card || '').replace(/\s+/g, '').replace(/^問/, '');
  const m = compact.match(/^([\d０-９]+)(?:[\-－]([\d０-９]+))?$/);
  if (!m) return null;
  const toNumber = (value) => Number(String(value).replace(/[０-９]/g,
    (char) => String.fromCharCode(char.charCodeAt(0) - 0xFEE0)));
  return [toNumber(m[1]), m[2] === undefined ? 0 : toNumber(m[2])];
}

/**
 * K1: 数字の間に空白が 1 つ入った札（「問1 4」）を、並びに合うときだけ 1 つの札として読む。
 *
 * poppler では本文の行頭の「問1 4」が「問1」「4」に分かれて出る。そのままでは
 * 問1（問14）と同じ番号になり、短い方（問15）が捨てられる。区切りを本文の順に
 * 並べた後、前から順に、次のすべてを満たすときだけ札の文字に「空白＋数字」を含める。
 *
 * 1. 札が「問」＋空白 0〜1 個＋半角数字 1〜2 桁だけ（全角数字・枝番付きは対象外）
 * 2. 札のすぐ後ろが「空白 1 つ＋半角数字 1〜2 桁」で、その後ろが数字でない
 * 3. そのまま読んだ番号が、すぐ前の区切り（目次も含む）の番号以下
 * 4. 合わせて読んだ番号 N が、前の区切りの番号 P について P < N ≤ P＋3
 *
 * 札の位置（cardStart）は変えない。後ろで見つけた札は relocateQuestionCard が
 * 札の文字ごと見出しの直後に動かす。
 */
function mergeSplitDigitCards(flat, marks) {
  for (let i = 1; i < marks.length; i++) {
    const mark = marks[i];
    if (!/^問 ?[0-9]{1,2}$/.test(mark.card)) continue;
    const after = flat.slice(mark.cardStart + mark.card.length);
    const next = after.match(/^ ([0-9]{1,2})(?![0-9])/);
    if (!next) continue;
    const previous = marks[i - 1];
    const compared = compareQuestionNumbers(mark.card, previous.card);
    if (compared !== -1 && compared !== 0) continue;
    const previousKey = questionNumberKey(previous.card);
    if (!previousKey) continue;
    const mergedNumber = Number(mark.card.replace(/\s/g, '').replace(/^問/, '') + next[1]);
    if (!(previousKey[0] < mergedNumber && mergedNumber <= previousKey[0] + 3)) continue;
    mark.card = `${mark.card} ${next[1]}`;
    mark.splitDigits = true;
  }
  return marks;
}

/** a < b なら -1、a = b なら 0、a > b なら 1。比べられなければ null。 */
function compareQuestionNumbers(a, b) {
  const left = questionNumberKey(a);
  const right = questionNumberKey(b);
  if (!left || !right) return null;
  if (left[0] !== right[0]) return left[0] < right[0] ? -1 : 1;
  if (left[1] !== right[1]) return left[1] < right[1] ? -1 : 1;
  return 0;
}

/**
 * kept（区切りとして残った問）の中で、後ろで見つけた札（indirect）と入れ子の
 * 見出しの区切り（nested）の前後を、すぐ隣の kept の区切りだけで見る。前後の
 * 2 つが番号の順（前 < 後）で、その札が 2 つの間に入らないときだけ、その札を
 * 外す候補として返す。答の中の参照（「問 98 の場合」など）を問の始まりと
 * 取り違えないための歯止め。
 *
 * - 前後のどちらかが無いときは外さない（端の問を落とさない）。
 * - 前後が番号の順でないときは外さない（並びの違う資料で正しい問を落とさない）。
 * - 目次の区切りは kept に入らないため、前後の区切りとして見ない。
 * - 入れ子の無い直接形は対象にしない（今までどおり）。
 */
function findOutOfOrderIndirectMarks(kept) {
  const out = [];
  for (let i = 0; i < kept.length; i++) {
    const mark = kept[i];
    if (!mark.indirect && !mark.nested) continue;
    const prev = kept[i - 1];
    const next = kept[i + 1];
    if (!prev || !next) continue;
    if (compareQuestionNumbers(prev.card, next.card) !== -1) continue;
    const fromPrev = compareQuestionNumbers(prev.card, mark.card);
    const toNext = compareQuestionNumbers(mark.card, next.card);
    if (fromPrev === null || toNext === null) continue;
    // 前後の 2 つの間（前 < 札 < 後）に入るなら、正しい区切りとして残す。
    if (fromPrev === -1 && toNext === -1) continue;
    out.push(mark);
  }
  return out;
}

/** 上の判定で外す札を取り除いた一覧を返す。 */
function filterIndirectMarks(kept) {
  const drop = new Set(findOutOfOrderIndirectMarks(kept));
  return kept.filter(mark => !drop.has(mark));
}

/**
 * 問の始まり（「（見出し）」の位置と、そこに属する「問N」の札）を集める。
 *
 * xpdf の並びは「（見出し） 問N 本文…」だが、poppler の並びでは左余白の
 * 「問N」の札が 1 行目の後ろに来る（「（見出し） 本文… 問N 本文…」）。
 * 後者も「（見出し）」を問の始まりとして拾う。札の位置だけを後で動かす。
 */
function findQuestionMarks(flat) {
  const directRe = /（([^（）]{2,60})）\s*(問\s?[\d０-９]+(?:\s?[\-－]\s?[\d０-９]+)?)/g;
  // R1: 見出しの中に括弧が 1 段だけ入る形（「（「外食」の意義）」「（…（センターフィー））」）も
  // 直接形として拾う。2 段以上の入れ子は合わなくてよい。
  const nestedDirectRe = /（((?:[^（）]|（[^（）]{1,40}）){2,80})）\s*(問\s?[\d０-９]+(?:\s?[\-－]\s?[\d０-９]+)?)/g;
  const directCardStart = m => m.index + m[0].length - m[2].length;
  // 答の中の参照（「（定期購読契約がない場合） 問 98 の場合と同様に…」）は
  // 直接形に見えても問の始まりではない。札の後ろが「の場合」「のとき」なら拾わない。
  const direct = [...flat.matchAll(directRe)].filter((m) => {
    const after = flat.slice(m.index + m[0].length);
    return !/^\s*の(?:場合|とき)/.test(after);
  });
  // 入れ子を含む見出しで新しく拾う区切りにだけ、後ろで札を探す側と同じ除外を当てる。
  // 入れ子の無い直接形は今までどおり（除外を足さない）。
  const claimedDirectCards = new Set(direct.map(directCardStart));
  // 入れ子の見出しから拾った区切りには目印を付ける（J1）。
  const nestedMatches = new Set();
  for (const m of flat.matchAll(nestedDirectRe)) {
    if (!/[（）]/.test(m[1])) continue;
    const cardStart = directCardStart(m);
    if (claimedDirectCards.has(cardStart)) continue;
    if (isIgnoredHeading(m[1])) continue;
    const after = flat.slice(m.index + m[0].length);
    if (/^\s*の(?:場合|とき)/.test(after)) continue;
    if (/^[《≪〈]/.test(after)) continue;
    if (/^\s*(?:参照|をご参照|を参照|に参照)/.test(after)) continue;
    claimedDirectCards.add(cardStart);
    nestedMatches.add(m);
    direct.push(m);
  }
  direct.sort((a, b) => a.index - b.index || directCardStart(a) - directCardStart(b));
  const marks = direct.map((m) => {
    const cardStart = directCardStart(m);
    // 見出しの終わりは外側の「）」の直後（入れ子の内側の「）」ではない）。
    const prefix = m[0].slice(0, m[0].length - m[2].length).replace(/\s+$/, '');
    return {
      index: m.index,
      heading: m[1],
      headingEnd: m.index + prefix.length,
      card: m[2],
      cardStart,
      indirect: false,
      nested: nestedMatches.has(m),
    };
  });
  const directHeadingStarts = new Set(marks.map(mark => mark.index));
  const claimedCards = new Set(marks.map(mark => mark.cardStart));
  const headings = [...flat.matchAll(QUESTION_HEADING_RE)];

  // まず「（見出し）」ごとに、100字以内で最初に条件を満たす札を候補にする。
  const candidates = [];
  for (const heading of headings) {
    if (directHeadingStarts.has(heading.index)) continue;
    if (isIgnoredHeading(heading[1])) continue;
    const headingEnd = heading.index + heading[0].length;
    // 見出しは行の先頭にあり、後ろは空白で区切られる。本文中の括弧
    //（「（スーパーマーケット）を営む」「（又は仕入れ）に係る」など）は拾わない。
    if (flat[headingEnd] !== ' ') continue;
    const cardRe = new RegExp(QUESTION_CARD_RE.source, 'g');
    cardRe.lastIndex = headingEnd;
    let card;
    while ((card = cardRe.exec(flat))) {
      const cardStart = card.index;
      // 札は文全体で探し、範囲の判定は札の始まりの位置だけで行う。
      // 範囲の端で「問100」が「問10」に切れないようにする。
      if (cardStart - headingEnd > QUESTION_CARD_WINDOW) break;
      // 間に直接形の「（見出し）＋問番号」が始まっていたら、その見出しに譲る。
      if (marks.some(mark => mark.index > heading.index && mark.index < cardStart)) break;
      // 「（見出し）」と「問N」の間に【答】が無いこと。
      const beforeCard = flat.slice(headingEnd, cardStart);
      if (beforeCard.includes('【答】')) break;
      // 見出しの途中で閉じ括弧だけが余る形（入れ子の見出しの断片）は拾わない。
      let depth = 0;
      let unbalanced = false;
      for (const char of beforeCard) {
        if (char === '（') depth++;
        else if (char === '）' && --depth < 0) { unbalanced = true; break; }
      }
      if (unbalanced) continue;
      // 答の中の参照を拾わない。
      //   問115《…》 / （問 80《…》参照） / 【問 17 参照】 / 問 14 をご参照ください
      if (flat[cardStart - 1] === '（' || flat[cardStart - 1] === '【') continue;
      const after = flat.slice(cardStart + card[0].length);
      if (/^[《≪〈]/.test(after)) continue;
      if (/^\s*(?:参照|をご参照|を参照|に参照)/.test(after)) continue;
      // 「問 98 の場合」のような参照は (a)（【答】の無い切れ端）と (b)（前後の
      // 番号の間か）で外す。本物の札のすぐ後ろは 2 行目の書き出しで「の」で
      // 始まることがあるため、ここでは「の場合」「のとき」を除外しない。
      candidates.push({
        index: heading.index,
        heading: heading[1],
        headingEnd,
        card: card[0],
        cardStart,
        paragraph: startsParagraph(flat, heading.index),
      });
      break;
    }
  }

  // 同じ札に複数の見出しが立つことがある（本文中の括弧 vs 問の見出し）。
  // 基本は札に一番近い見出しを採る。段落の先頭を先に採るのは、一番近い
  // 見出しの直前が文の途中（「。」「！」「？」「」」「）」でもページ番号でも
  // ない）ときだけにする。そうしないと、直前の文の「（注１）」などを題名に
  // 採ってしまう。
  const byCard = new Map();
  for (const candidate of candidates) {
    if (claimedCards.has(candidate.cardStart)) continue;
    const list = byCard.get(candidate.cardStart) || [];
    list.push(candidate);
    byCard.set(candidate.cardStart, list);
  }
  for (const [cardStart, list] of byCard) {
    const nearest = list.reduce((a, b) => (b.index > a.index ? b : a));
    let chosen = nearest;
    if (!nearest.paragraph) {
      const paragraph = list.filter(candidate => candidate.paragraph);
      if (paragraph.length > 0) {
        chosen = paragraph.reduce((a, b) => (b.index > a.index ? b : a));
      }
    }
    marks.push({
      index: chosen.index,
      heading: chosen.heading,
      headingEnd: chosen.headingEnd,
      card: chosen.card,
      cardStart,
      indirect: true,
    });
    claimedCards.add(cardStart);
  }

  marks.sort((a, b) => a.index - b.index);
  // K1: 数字の間に空白が入った札を、並びに合うときだけまとめて読む。
  return mergeSplitDigitCards(flat, marks);
}

/** 札を元の位置から取り除き、「（見出し）」の直後に置く（札以外の文字は変えない）。 */
function relocateQuestionCard(body, headingEnd, cardStart, card) {
  const heading = body.slice(0, headingEnd);
  const before = body.slice(headingEnd, cardStart);
  const after = body.slice(cardStart + card.length);
  const rest = (before + after).replace(/\s+/g, ' ').trim();
  return rest ? `${heading} ${card} ${rest}` : `${heading} ${card}`;
}

/**
 * 区切りの一覧で本文を切り出す。捨てた切れ端が後ろで見つけた札（indirect）か
 * 入れ子の見出しの区切り（nested）から始まっていたら、その札を「区切りではない」
 * として返す（呼び出し側で区切り直す）。
 */
function splitWithMarks(flat, marks, options = {}) {
  // K2: 入れ子の無い直接形の切れ端も、すぐ前の区切りがこの回で問として残っている
  // ときだけ外して前の問に戻す。確かめ用に false で今までどおりにもできる。
  const restoreDirectFragments = options.restoreDirectFragments !== false;
  const out = [];
  const seen = new Map();
  const rejected = new Set();
  const kept = [];
  // L1: K2 で前の問に戻した切れ端のうち、【答】を含むものを控える。
  // 戻した先の問番号は、区切り直しが収まった後に splitByQuestion が決める。
  const restoredDirect = [];
  const previousOf = new Map();
  for (let i = 1; i < marks.length; i++) previousOf.set(marks[i], marks[i - 1]);
  // 捨てる切れ端を作った区切りを外してよいか。後ろで見つけた札（indirect）と
  // 入れ子の見出し（nested）は今までどおり。入れ子の無い直接形は、その区切りの
  // すぐ前の区切りがこの回で問として残っているときだけ（K2）。目次に見える切れ端は
  // 前の問の本文に混ぜず、今までどおり捨てる。
  const canRestoreDirect = (mark, body) => {
    if (!restoreDirectFragments) return false;
    if (looksLikeTableOfContents(body)) return false;
    return kept.includes(previousOf.get(mark));
  };
  const shouldReject = (mark, body) => mark.indirect || mark.nested
    || canRestoreDirect(mark, body);
  // L1: K2 で戻す切れ端のうち【答】を含むものは、本物の問を吸い込んでいる
  // おそれがある。戻したことを報告できるように控える（【答】の無い参照は控えない）。
  const noteRestoredDirect = (mark, body) => {
    if (mark.indirect || mark.nested) return;
    if (!/【答】/.test(body)) return;
    if (!canRestoreDirect(mark, body)) return;
    if (restoredDirect.some(item => item.index === mark.index)) return;
    restoredDirect.push({
      index: mark.index,
      qNo: mark.card.replace(/\s/g, ''),
      heading: mark.heading,
    });
  };
  for (let i = 0; i < marks.length; i++) {
    const start = marks[i].index;
    const end = i + 1 < marks.length ? marks[i + 1].index : flat.length;
    let body = flat.slice(start, end).trim();
    if (marks[i].indirect) {
      body = relocateQuestionCard(
        body,
        marks[i].headingEnd - start,
        marks[i].cardStart - start,
        marks[i].card,
      );
    }
    const rejectable = shouldReject(marks[i], body);
    const qNo = marks[i].card.replace(/\s/g, '');
    // 本文は「【答】」を含む。目次には答が無く、ページ番号の点線がある。
    if (!/【答】/.test(body)) {
      if (rejectable) rejected.add(marks[i]);
      continue;
    }
    if (body.length < 150) {
      if (rejectable) {
        rejected.add(marks[i]);
        noteRestoredDirect(marks[i], body);
      }
      continue;
    }
    if (looksLikeTableOfContents(body)) {
      if (rejectable) rejected.add(marks[i]);
      continue;
    }
    // 同じ問が目次と本文で2回出る。長い方（本文）を採る
    const prev = seen.get(qNo);
    if (prev) {
      if (body.length > prev.record.body.length) {
        // 負けた側の区切りが後ろで見つけた札か入れ子の見出しなら、区切りから外す。
        // L1: 前に出てきた切れ端が K2 で前の問に戻る形で【答】を含むなら、後ろが
        // 負ける形と同じく控える（本物の問を吸い込んでいるおそれがある）。
        if (shouldReject(prev.mark, prev.record.body)) {
          rejected.add(prev.mark);
          noteRestoredDirect(prev.mark, prev.record.body);
        }
        const at = kept.indexOf(prev.mark);
        if (at >= 0) kept.splice(at, 1);
        prev.record.body = body;
        prev.record.title = `${qNo} ${tidyHeading(marks[i].heading)}`;
        prev.mark = marks[i];
        kept.push(marks[i]);
      } else if (rejectable) {
        rejected.add(marks[i]);
        noteRestoredDirect(marks[i], body);
      }
      continue;
    }
    const rec = { qNo, title: `${qNo} ${tidyHeading(marks[i].heading)}`, body };
    seen.set(qNo, { record: rec, mark: marks[i] });
    out.push(rec);
    kept.push(marks[i]);
  }
  kept.sort((a, b) => a.index - b.index);
  return { parts: out, rejected: [...rejected], kept, restoredDirect };
}

/** parts（配列）に、K2 で戻した切れ端の一覧を（数え上げに出ない形で）添える。 */
function withRestoredFragments(parts, fragments) {
  const list = Array.isArray(parts) ? parts : [];
  Object.defineProperty(list, 'restoredFragments', {
    value: Array.isArray(fragments) ? fragments : [],
    enumerable: false,
    configurable: true,
    writable: true,
  });
  return list;
}

/**
 * K2 で控えた切れ端に、戻した先の問番号を付ける。
 * 戻した先は、収束した後の区切りで切れ端より前にある最後の問（切れ端の文字は
 * その問の本文に入る）。前に残った問が無ければ報告しない。
 */
function describeRestoredFragments(restoredDirect, kept) {
  const list = [];
  const sorted = [...(restoredDirect || [])].sort((a, b) => a.index - b.index);
  for (const item of sorted) {
    let target = null;
    for (const mark of kept || []) {
      if (mark.index < item.index) target = mark;
      else break;
    }
    if (!target) continue;
    list.push({
      qNo: item.qNo,
      heading: item.heading,
      restoredTo: target.card.replace(/\s/g, ''),
    });
  }
  return list;
}

/**
 * 区切りの一覧で本文を切り出す。区切りの前後で問番号の並びを見て、答の中の
 * 参照を問の始まりと取り違えた区切りを外す（呼び出し側で区切り直す）。
 *
 * 戻り値は問の配列。K2 で前の問に戻した切れ端のうち【答】を含むものは、
 * 配列の `restoredFragments`（列挙しないプロパティ）に
 * `{ qNo, heading, restoredTo }` で入れる。数え上げ・JSON 化には出ない。
 */
function splitByQuestion(text, options = {}) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  let marks = findQuestionMarks(flat);
  if (marks.length < 5) return withRestoredFragments([], []);   // 分割対象ではない

  // (a) 後ろで見つけた札・入れ子の見出しの区切りが捨てられる切れ端を作っていたら、
  // その区切りを外して区切り直す。外すものが無くなるまで繰り返す。
  // (b) 残った後ろ向きの区切り・入れ子の見出しの区切りは、すぐ前後の kept の
  // 問番号の間にあるものだけ採る。
  // まず今までの 2 つを収束させ、その後に K2（入れ子の無い直接形の切れ端を前の
  // 問に戻す）を収束させる。先に今までの 2 つを収束させないと、後ろの入れ子の
  // 区切りが短く切っただけの本物の問まで前の問に戻してしまう。
  const settle = (restoreDirectFragments) => {
    // K2 で戻した切れ端は、区切り直しの各回で控える（戻した先は最後に決める）。
    const restoredDirect = [];
    for (;;) {
      const { parts, rejected, kept, restoredDirect: found } = splitWithMarks(flat, marks,
        { ...options, restoreDirectFragments });
      for (const item of found || []) {
        if (!restoredDirect.some(seen => seen.index === item.index)) restoredDirect.push(item);
      }
      if (rejected.length > 0) {
        const drop = new Set(rejected);
        marks = marks.filter(mark => !drop.has(mark));
        if (marks.length === 0) return null;
        continue;
      }
      const keptAfter = filterIndirectMarks(kept);
      if (keptAfter.length !== kept.length) {
        const keep = new Set(keptAfter);
        const drop = new Set(kept.filter(mark => !keep.has(mark)));
        marks = marks.filter(mark => !drop.has(mark));
        if (marks.length === 0) return null;
        continue;
      }
      return { parts, kept, restoredDirect };
    }
  };

  const base = settle(false);
  if (!base) return withRestoredFragments([], []);
  if (options.restoreDirectFragments === false) return withRestoredFragments(base.parts, []);
  const done = settle(true);
  if (!done) return withRestoredFragments([], []);
  return withRestoredFragments(done.parts,
    describeRestoredFragments(done.restoredDirect, done.kept));
}

/**
 * 番号見出し形式のまとめPDFを節ごとに切り分ける。
 *
 * 暗号資産のFAQは「１－１ 暗号資産を売却した場合〔令和○年更新〕 問 … 答 …」の形で、
 * 軽減税率のような「（見出し）問N」ではない。約14万字あるため分割しないと使えない。
 *
 * 先頭は目次で、同じ番号見出しがページ番号つきで並ぶ。
 * 本文は「問」と「答」の両方を含むので、それで目次と区別する。
 */
function splitByNumberedHeading(text) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  const re = /([\d０-９]+(?:[－-][\d０-９]+){1,2})\s+([^0-9０-９\s][^【】]{2,50}?)(?=〔|\s+問\s)/g;
  const marks = [...flat.matchAll(re)];
  if (marks.length < 5) return [];

  const out = [];
  const seen = new Map();
  for (let i = 0; i < marks.length; i++) {
    const start = marks[i].index;
    const end = i + 1 < marks.length ? marks[i + 1].index : flat.length;
    const body = flat.slice(start, end).trim();
    const no = marks[i][1].replace(/－/g, '-');
    if (!/問/.test(body) || !/答/.test(body)) continue;   // 目次には答が無い
    if (body.length < 150) continue;
    if (looksLikeTableOfContents(body)) continue;
    const prev = seen.get(no);
    if (prev) {
      if (body.length > prev.body.length) {
        prev.body = body;
        prev.title = `${no} ${marks[i][2].trim()}`;
      }
      continue;
    }
    const rec = { qNo: no, title: `${no} ${marks[i][2].trim()}`, body };
    seen.set(no, rec);
    out.push(rec);
  }
  return out;
}

/**
 * 括弧つき問番号形式のまとめPDFを問ごとに切り分ける。
 *
 * 相続税の質疑応答事例は「（問２－４）相続時精算課税に係る贈与により…
 * 【照会要旨】…【回答要旨】…」の形で、問番号が括弧に入り見出しが続く。
 *
 * 先頭は目次で、同じ「（問N）見出し」がページ番号つきで並ぶ。
 * 本文は【照会要旨】か【回答要旨】を含むので、それで目次と区別する。
 */
function splitByParenQuestion(text) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  // 見出しに括弧が入ることがある（例: …の計算（相続の開始前３年以内に…））ので、
  // 括弧を除外せず「【」「（問）」「点線」「次の（問N）」の手前までを見出しとする。
  const re = /（問\s?([\d０-９]+(?:[－-][\d０-９]+)?)\s?）\s*(.{4,90}?)(?=\s*【|\s*（問）|\s*\.{3,}|\s*（問\s?[\d０-９]|$)/g;
  const marks = [...flat.matchAll(re)];
  if (marks.length < 3) return [];

  const out = [];
  const seen = new Map();
  for (let i = 0; i < marks.length; i++) {
    const start = marks[i].index;
    const end = i + 1 < marks.length ? marks[i + 1].index : flat.length;
    const body = flat.slice(start, end).trim();
    const no = `問${marks[i][1].replace(/－/g, '-')}`;
    // 本文は照会要旨・回答要旨を含む。目次はページ番号の点線で終わる。
    // 本文は「（問）…（答）」または「【照会要旨】…【回答要旨】」を含む。
    // 目次にはどちらも無く、ページ番号の点線で終わる。
    if (!/（答）|【回答要旨】|【回答】/.test(body)) continue;
    if (body.length < 150) continue;
    if (looksLikeTableOfContents(body)) continue;
    const title = marks[i][2].replace(/\.{3,}.*$/, '').trim();
    const prev = seen.get(no);
    if (prev) {
      if (body.length > prev.body.length) {
        prev.body = body;
        prev.title = `${no} ${title}`;
      }
      continue;
    }
    const rec = { qNo: no, title: `${no} ${title}`, body };
    seen.set(no, rec);
    out.push(rec);
  }
  return out;
}

// ── 保存 ────────────────────────────────────────────────────
function shouldSkipBodyUpdate(existingRecord, newRecord) {
  if (!existingRecord || typeof existingRecord.body !== 'string') return false;
  if (!newRecord || typeof newRecord.body !== 'string') return false;
  if (!hasAnswerLikeContent(existingRecord.body) || looksLikeTableOfContents(existingRecord.body)) {
    return false;
  }
  return existingRecord.body.length >= 300
    && newRecord.body.length < existingRecord.body.length * 0.5;
}

/** 空白をすべて除いた文字の多重集合が同じか（並び順だけの違いをみる）。 */
function sameCharMultiset(a, b) {
  const count = (value) => {
    const map = new Map();
    for (const char of String(value || '').replace(/\s+/g, '')) {
      map.set(char, (map.get(char) || 0) + 1);
    }
    return map;
  };
  const left = count(a);
  const right = count(b);
  if (left.size !== right.size) return false;
  for (const [char, n] of left) {
    if (right.get(char) !== n) return false;
  }
  return true;
}

/**
 * R3: 今ファイルがある問 X のすぐ後ろに、区切り直しで分かれた問（分けた先）があるかを求める。
 *
 * parts は本文の順。X のすぐ後ろの問 Y について、空白を除いた
 * 「（Y の見出し）Y の問番号」が X の今の本文に含まれる間だけ Y を分けた先に入れ、
 * 含まれない問が来たら止める。分けた先と X の新しい本文をつないだ文字の多重集合が
 * X の今の本文と同じなら matches: true（分け直し）。
 *
 * @returns {Array<{qNo: string, children: string[], matches: boolean, title: string, body: string}>}
 */
function findSplitOffs(parts, existingRecordsByQNo) {
  const list = Array.isArray(parts) ? parts : [];
  if (list.length === 0) return [];
  const records = existingRecordsByQNo instanceof Map
    ? existingRecordsByQNo
    : new Map(Object.entries(existingRecordsByQNo || {}));
  const starts = new Map();
  for (let i = 0; i < list.length; i++) {
    if (!starts.has(list[i].qNo)) starts.set(list[i].qNo, i);
  }

  const out = [];
  for (const [qNo, record] of records) {
    if (!record || typeof record.body !== 'string') continue;
    const index = starts.get(qNo);
    if (index === undefined) continue;
    const current = record.body.replace(/\s+/g, '');
    const children = [];
    const moved = [];
    for (let i = index + 1; i < list.length; i++) {
      const next = list[i];
      const heading = String(next.title || '').slice(String(next.qNo || '').length);
      const needle = `（${heading}）${next.qNo}`.replace(/\s+/g, '');
      if (!current.includes(needle)) break;
      children.push(next.qNo);
      moved.push(next);
    }
    if (children.length === 0) continue;
    const merged = [list[index], ...moved].map(part => part.body).join('');
    out.push({
      qNo,
      children,
      matches: sameCharMultiset(record.body, merged),
      title: list[index].title,
      body: list[index].body,
    });
  }
  return out;
}

/**
 * PDF の抽出器が変わって、文字の並び順や空白の位置だけが変わった場合
 * （空白を除いた本文の文字の多重集合が同じで、題名も空白を除けば同じ）は、
 * 今ある本文を残す。1 字でも違えば本物の改訂として新しい本文を採る。
 * 空白まで含めて本文が全く同じ場合は、書き替えるものが無いので数えない。
 */
function isReorderOnly(existingRecord, newRecord) {
  if (!existingRecord || typeof existingRecord.body !== 'string') return false;
  if (!newRecord || typeof newRecord.body !== 'string') return false;
  // 空白まで含めて全く同じ本文は違いではない（件数にも入れない）。
  if (existingRecord.body === newRecord.body) return false;
  const before = existingRecord.body.replace(/\s+/g, '');
  const after = newRecord.body.replace(/\s+/g, '');
  if (!sameCharMultiset(before, after)) return false;
  if (typeof existingRecord.title !== 'string' || typeof newRecord.title !== 'string') return false;
  return existingRecord.title.replace(/\s+/g, '') === newRecord.title.replace(/\s+/g, '');
}

function getStaleSplitFileNames(source, writtenFileNames, existingFileNames, options = {}) {
  if (!source || (!source.split && !source.splitBy) || options.limitSpecified) return [];
  const written = new Set(writtenFileNames || []);
  return [...new Set(existingFileNames || [])]
    .filter(name => /\.json$/i.test(name) && !written.has(name))
    .sort();
}

/** 分割した問の、ASCII だけからなる安定した id を作る。 */
function buildEntryId(docId, qNo) {
  const compact = String(qNo || '').replace(/\s/g, '');
  const hasWideDigit = /[０-９]/.test(compact);
  // 軽減税率資料では単独の全角問番号が、別の節の半角問番号と重なる。
  // w (wide) は PDF の組版に由来するため読み順に左右されず、半角の既存 id も保てる。
  // 暗号資産・相続の階層番号は従来どおり正規化だけを行い、既存 id を変更しない。
  const wideMarker = hasWideDigit && /^問[0-9０-９]+$/.test(compact) ? 'w' : '';
  const slugNo = compact
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/－/g, '-')
    .replace(/[^0-9-]/g, '');
  return `${docId}-${slugNo}${wideMarker}`;
}

/**
 * 分割結果すべてに id を付け、全角・半角以外の衝突も安定した形で解消する。
 * 衝突時に素の id を残す問は内容のソートで決めるため、入力順には依存しない。
 */
function resolveEntryIds(docId, parts, options = {}) {
  const warn = typeof options.warn === 'function' ? options.warn : console.warn;
  const pending = (parts || []).map((part, index) => {
    const fingerprint = JSON.stringify([
      String(part.qNo || ''),
      String(part.title || ''),
      String(part.body || ''),
    ]);
    return {
      part,
      index,
      baseId: buildEntryId(docId, part.qNo),
      fingerprint,
      hash: crypto.createHash('sha256').update(fingerprint).digest('hex'),
      id: null,
    };
  });
  const groups = new Map();
  for (const entry of pending) {
    if (!groups.has(entry.baseId)) groups.set(entry.baseId, []);
    groups.get(entry.baseId).push(entry);
  }

  for (const [baseId, group] of groups) {
    if (group.length === 1) {
      group[0].id = baseId;
      continue;
    }

    const sorted = [...group].sort((a, b) => {
      if (a.fingerprint < b.fingerprint) return -1;
      if (a.fingerprint > b.fingerprint) return 1;
      return a.index - b.index;
    });
    const used = new Set([baseId]);
    sorted[0].id = baseId;
    for (let i = 1; i < sorted.length; i++) {
      const entry = sorted[i];
      const suffix = entry.hash.slice(0, 8);
      let id = `${baseId}-${suffix}`;
      let ordinal = 2;
      while (used.has(id)) id = `${baseId}-${suffix}-${ordinal++}`;
      entry.id = id;
      used.add(id);
    }

    warn(`[warn] ファイル名が衝突しました: ${baseId}\n`
      + sorted.map(entry => `       ${entry.part.title || entry.part.qNo || '(表題なし)'} → ${entry.id}`).join('\n'));
  }

  return pending.map(entry => ({ ...entry.part, id: entry.id }));
}

/** index には同じファイルを一度だけ入れる（先に来たエントリを残す）。 */
function dedupeIndexEntries(entries, options = {}) {
  const warn = typeof options.warn === 'function' ? options.warn : console.warn;
  const seen = new Set();
  const unique = [];
  for (const entry of (entries || [])) {
    if (seen.has(entry.file_path)) {
      warn(`[warn] index の重複した file_path を除外しました: ${entry.file_path}`);
      continue;
    }
    seen.add(entry.file_path);
    unique.push(entry);
  }
  return unique;
}

/** 題名が変わったか（空白の位置だけの違いは変わったとみなさない）。 */
function titlesDiffer(before, after) {
  if (typeof before !== 'string' || typeof after !== 'string') return false;
  return before.replace(/\s+/g, '') !== after.replace(/\s+/g, '');
}

/** 本文の文字列を UTF-8 のまま sha256（16 進の小文字 64 字）にする。 */
function bodySha256(body) {
  return crypto.createHash('sha256').update(String(body || ''), 'utf8').digest('hex');
}

/**
 * K3: 既知の取り出しのずれの一覧（data/nta-qa-known-drift.json）を読む。
 *
 * ファイルが無いときは空の一覧（今と同じ動き）。JSON が壊れている・形が違うときは
 * 警告を出して空の一覧として続け、理由を返す（報告に出す。PR が出る側に倒す）。
 */
function loadKnownDrift(filePath = KNOWN_DRIFT_PATH, options = {}) {
  const warn = typeof options.warn === 'function' ? options.warn : console.warn;
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return { entries: new Map(), error: null };
    const reason = firstLineReason(error);
    warn(`[warn] 既知のずれの一覧を読めませんでした（${reason}）`);
    return { entries: new Map(), error: reason };
  }
  try {
    const data = JSON.parse(raw);
    if (!data || !Array.isArray(data.entries)) {
      throw new Error('entries が配列ではありません');
    }
    const entries = new Map();
    for (const entry of data.entries) {
      if (!entry || typeof entry.file !== 'string'
        || typeof entry.keep_body_sha256 !== 'string'
        || typeof entry.drift_body_sha256 !== 'string') {
        throw new Error('entries の形が違います');
      }
      entries.set(entry.file.replace(/\\/g, '/'), entry);
    }
    return { entries, error: null };
  } catch (error) {
    const reason = firstLineReason(error);
    warn(`[warn] 既知のずれの一覧を読めませんでした（${reason}）`);
    return { entries: new Map(), error: reason };
  }
}

/** options.knownDrift（file → 行の Map）から 1 行を引く。 */
function findKnownDriftEntry(knownDrift, relative) {
  if (!knownDrift) return null;
  const key = String(relative || '').replace(/\\/g, '/');
  if (knownDrift instanceof Map) return knownDrift.get(key) || null;
  return knownDrift[key] || null;
}

function saveEntry(sourceKey, source, doc, parsed, url, options = {}) {
  const outDir = options.outDir || OUT_DIR;
  const dir = path.join(outDir, sourceKey);
  fs.mkdirSync(dir, { recursive: true });
  const file = `${doc.id}.json`;
  const relative = path.join(sourceKey, file).replace(/\\/g, '/');
  const filePath = path.join(outDir, relative);
  const title = doc.title || parsed.title || `${source.label} ${doc.id}`;
  const record = {
    id: doc.id,
    type: 'qa',
    source_key: sourceKey,
    source_label: source.label,
    tax_category: source.tax_category,
    tax_category_code: source.tax_category_code,
    tax_domain: source.tax_domain,
    q_no: parsed.qNo || null,
    digest: doc.digest === true,
    title,
    url,
    body: parsed.body,
    char_count_body: parsed.body.length,
    fetched_at: new Date().toISOString(),
  };
  let existingRecord = null;
  try { existingRecord = JSON.parse(fs.readFileSync(filePath, 'utf8')); }
  catch (_) { /* 新規ファイル、または既存ファイルを読み取れない場合は通常どおり保存する */ }

  // K3: 既知の取り出しのずれ（今の本文と、毎回同じに出るずれた本文）に
  // 両方が全く同じときは、今の本文・題名・字数を残して fetched_at だけ新しくする。
  // 題名が変わるときは当てない（題名の変更は R2・G2 の道で報告する）。
  const driftEntry = findKnownDriftEntry(options.knownDrift, relative);
  let knownDriftMismatch = false;
  if (driftEntry && existingRecord && typeof existingRecord.body === 'string'
    && typeof record.body === 'string') {
    const keptHash = bodySha256(existingRecord.body);
    const incomingHash = bodySha256(record.body);
    if (keptHash === driftEntry.keep_body_sha256
      && incomingHash === driftEntry.drift_body_sha256
      && !titlesDiffer(existingRecord.title, record.title)) {
      record.body = existingRecord.body;
      record.title = typeof existingRecord.title === 'string' ? existingRecord.title : record.title;
      record.char_count_body = typeof existingRecord.char_count_body === 'number'
        ? existingRecord.char_count_body
        : existingRecord.body.length;
      fs.writeFileSync(filePath, JSON.stringify(record, null, 2) + '\n', 'utf8');
      return { relative, record, knownDrift: true };
    }
    // 一覧にあるが条件に合わない。本文が今と違うなら、報告に出して今までどおりの道へ。
    if (existingRecord.body !== record.body) knownDriftMismatch = true;
  }

  // G2: 既にある問の題名が変わったら、報告に出すために前の題名を返す。
  const titleBefore = existingRecord && typeof existingRecord.title === 'string'
    && titlesDiffer(existingRecord.title, record.title)
    ? existingRecord.title
    : null;

  if (isReorderOnly(existingRecord, record)) {
    // 文字の並び順だけが違う（本物の改訂ではない）。今ある本文・題名を残す。
    record.body = existingRecord.body;
    record.title = existingRecord.title;
    record.char_count_body = typeof existingRecord.char_count_body === 'number'
      ? existingRecord.char_count_body
      : existingRecord.body.length;
    fs.writeFileSync(filePath, JSON.stringify(record, null, 2) + '\n', 'utf8');
    return { relative, record, reordered: true, knownDriftMismatch };
  }

  if (options.keepTitleIfSame && existingRecord && typeof existingRecord.title === 'string'
    && !titlesDiffer(existingRecord.title, record.title)) {
    // R3: 空白を除いて同じ題名なら、今の題名を残す（並びだけの違いで題名を書き替えない）。
    record.title = existingRecord.title;
  }

  if (!options.forceBodyUpdate && shouldSkipBodyUpdate(existingRecord, record)) {
    const warn = typeof options.warn === 'function' ? options.warn : console.warn;
    const displayPath = path.relative(options.root || ROOT, filePath).replace(/\\/g, '/');
    warn(`[warn] 本文が大幅に短くなるため更新を見送りました\n`
      + `       ${displayPath}  ${existingRecord.body.length}字 → ${record.body.length}字\n`
      + '       PDF のテキスト抽出が目次を拾った可能性があります');
    return { relative, record: existingRecord, skipped: true, knownDriftMismatch };
  }

  fs.writeFileSync(filePath, JSON.stringify(record, null, 2) + '\n', 'utf8');
  return { relative, record, titleBefore, knownDriftMismatch };
}

/**
 * その資料（doc.id）の、いまある問のファイルと問番号を読む。
 * 区切りの取り直しで問が消えていないかを見るのに使う。
 */
function readExistingDocEntries(outDir, sourceKey, docId) {
  const dir = path.join(outDir, sourceKey);
  const fileNames = fs.existsSync(dir)
    ? fs.readdirSync(dir)
      .filter(name => /\.json$/i.test(name)
        && (name === `${docId}.json` || name.startsWith(`${docId}-`)))
      .sort()
    : [];
  const qNos = new Set();
  const records = new Map();
  for (const name of fileNames) {
    try {
      const record = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      if (record && record.q_no) {
        qNos.add(record.q_no);
        if (!records.has(record.q_no)) records.set(record.q_no, { file: name, record });
      }
    } catch (_) { /* 読めないファイルは控えに含めない */ }
  }
  return { fileNames, qNos, records };
}

function sortQuestionNumbers(qNos) {
  return [...qNos].sort((a, b) => a.localeCompare(b, 'ja', { numeric: true }));
}

/** 取得・取り出しに失敗した資料が使っているファイル名（消さずに残す対象）。 */
function existingDocFileNames(outDir, sourceKey, docId, isSplit) {
  const dir = path.join(outDir, sourceKey);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(name => /\.json$/i.test(name)
      && (name === `${docId}.json` || (isSplit && name.startsWith(`${docId}-`))))
    .sort();
}

/** 失敗の理由は例外メッセージの 1 行目だけ（200 字まで）にする。 */
function firstLineReason(error) {
  const message = error && error.message !== undefined
    ? String(error.message)
    : String(error || '');
  const first = message.split(/\r?\n/)[0].trim();
  const reason = first || '理由不明';
  return reason.length > 200 ? reason.slice(0, 200) : reason;
}

/** R3 で更新を見送った資料の索引の行を、前のまま残す。 */
function preservedIndexEntries(entries, sourceKey, filePaths) {
  const preserved = new Set(filePaths || []);
  return (entries || []).filter(entry => entry.source_key === sourceKey
    && preserved.has(entry.file_path));
}

/** 保存した 1 件を索引の行にする。 */
function toIndexEntry(saved) {
  const r = saved.record;
  return {
    id: r.id, type: r.type, source_key: r.source_key, source_label: r.source_label,
    tax_category: r.tax_category, tax_category_code: r.tax_category_code,
    tax_domain: r.tax_domain, q_no: r.q_no, digest: r.digest, title: r.title, url: r.url,
    file_path: saved.relative, char_count_body: r.char_count_body, fetched_at: r.fetched_at,
  };
}

/**
 * 索引のつなぎ。資料（sourceKey）ごとに
 *   同じ種類の行を消す → 保存した行を足す → 前のまま残す行を足す
 * を行い、最後に重複を除いて並べる。--only でも他の資料の行は消さない。
 * runs: [{ sourceKey, installed: [{ relative, record }], preservedFilePaths: [] }]
 */
function mergeIndexEntries(previousEntries, runs, options = {}) {
  const warn = typeof options.warn === 'function' ? options.warn : console.warn;
  let entries = [...(previousEntries || [])];
  for (const run of (runs || [])) {
    entries = entries.filter(entry => entry.source_key !== run.sourceKey);
    for (const saved of (run.installed || [])) entries.push(toIndexEntry(saved));
    // R3・F2・E1 で更新を見送った資料の索引の行は、前のまま残す。
    entries.push(...preservedIndexEntries(
      previousEntries, run.sourceKey, run.preservedFilePaths || [],
    ));
  }
  entries = dedupeIndexEntries(entries, { warn });
  entries.sort((a, b) => (a.source_key + a.id).localeCompare(b.source_key + b.id));
  return entries;
}

/** R4: 取り込みの報告（R2 の件数・R3 の見送り・F2 の取得失敗・本文短縮の見送り）を Markdown にする。 */
function buildReport(summary = {}) {
  const reorderedCount = Number(summary.reorderedCount) || 0;
  const reorderedFiles = Array.isArray(summary.reorderedFiles) ? summary.reorderedFiles : [];
  const titleChanges = Array.isArray(summary.titleChanges) ? summary.titleChanges : [];
  const skippedUpdates = Number(summary.skippedUpdates) || 0;
  const skippedDocs = Array.isArray(summary.skippedDocs) ? summary.skippedDocs : [];
  const failedDocs = Array.isArray(summary.failedDocs) ? summary.failedDocs : [];
  const splitRejoined = Array.isArray(summary.splitRejoined) ? summary.splitRejoined : [];
  const splitMismatched = Array.isArray(summary.splitMismatched) ? summary.splitMismatched : [];
  const restoredFragments = Array.isArray(summary.restoredFragments) ? summary.restoredFragments : [];
  const lines = ['### 取り込みの報告', ''];
  if (reorderedCount > 0) {
    lines.push(`- 並び替え・空白の違いだけのため本文を残した ${reorderedCount} 件`);
    // 文字の入れ替えだけの本物の改訂（「８％」と「10％」の入れ替えなど）は
    // 多重集合では見分けられない。人が気になったときに見られるように一覧を出す。
    if (reorderedFiles.length > 0) {
      lines.push('', `<details><summary>本文を残したファイル（${reorderedFiles.length} 件）</summary>`, '');
      for (const file of reorderedFiles) lines.push(file);
      lines.push('', '</details>');
    }
  }
  for (const change of titleChanges) {
    lines.push(`- ${change.file}: ${change.before} → ${change.after}`);
  }
  const knownDriftFiles = Array.isArray(summary.knownDriftFiles) ? summary.knownDriftFiles : [];
  if (knownDriftFiles.length > 0) {
    lines.push(`- 既知の取り出しのずれ（data/nta-qa-known-drift.json）のため本文を残した `
      + `${knownDriftFiles.length} 件: ${knownDriftFiles.join('、')}`);
  }
  for (const file of (Array.isArray(summary.knownDriftMismatch) ? summary.knownDriftMismatch : [])) {
    lines.push(`- 既知のずれの一覧にある ${file} に、一覧と違う本文が来ました`
      + '（国税庁の改訂か、取り出しの部品の変化。中身を見てください）');
  }
  if (summary.knownDriftError) {
    lines.push(`- 既知のずれの一覧を読めませんでした（${summary.knownDriftError}）`);
  }
  for (const split of splitRejoined) {
    lines.push(`- くっついていた問を分けた: ${split.file}（${split.qNo}）→ `
      + `${(split.children || []).join('、')}`);
  }
  for (const split of splitMismatched) {
    lines.push(`- 分けた問の文字が前の本文と合わないため、${split.file}（${split.qNo}）の本文は`
      + `前のまま残しました（分けた問: ${(split.children || []).join('、')}）`);
  }
  for (const fragment of restoredFragments) {
    const label = fragment.sourceKey ? `${fragment.sourceKey}/${fragment.docId}` : fragment.docId;
    lines.push(`- ${label} の ${fragment.qNo}（${fragment.heading}）の切れ端を `
      + `${fragment.restoredTo} の本文に戻しました`
      + '（【答】があります。本物の問かもしれません。中身を見てください）');
  }
  for (const skipped of skippedDocs) {
    const label = skipped.sourceKey ? `${skipped.sourceKey}/${skipped.docId}` : skipped.docId;
    lines.push(`- 区切りを見失った問があるため ${label} は更新していません: `
      + `${sortQuestionNumbers(skipped.missing || []).join(', ')}`);
  }
  for (const failedDoc of failedDocs) {
    lines.push(`- 取得できなかったため ${failedDoc.sourceKey}/${failedDoc.docId} は更新していません`
      + `（${failedDoc.reason}）`);
  }
  if (skippedUpdates > 0) {
    lines.push(`- 本文が大幅に短くなるため更新を見送った ${skippedUpdates} 件`);
  }
  if (lines.length === 2) lines.push('- 特記事項はありません');
  return `${lines.join('\n')}\n`;
}

/** R4: NTA_QA_REPORT が指定されていれば報告を書く。指定が無ければ何もしない。 */
function writeReport(reportPath, summary) {
  if (!reportPath) return false;
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, buildReport(summary), 'utf8');
  return true;
}

function loadIndex() {
  try { return JSON.parse(fs.readFileSync(INDEX_PATH, 'utf8')); }
  catch (_) { return { version: 1, entries: [] }; }
}

function writeIndex(index) {
  index.generated_at = new Date().toISOString();
  index.total_count = index.entries.length;
  index.by_source = index.entries.reduce((acc, e) => {
    acc[e.source_key] = (acc[e.source_key] || 0) + 1;
    return acc;
  }, {});
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(INDEX_PATH, JSON.stringify(index, null, 2) + '\n', 'utf8');
}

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

// ── 本体 ────────────────────────────────────────────────────
async function crawlSource(sourceKey, source, options = {}) {
  const limitSpecified = options.limit !== undefined && options.limit !== null;
  const limit = Number.isInteger(options.limit) && options.limit > 0 ? options.limit : null;
  const delayMs = options.delayMs === undefined ? FETCH_DELAY_MS : options.delayMs;
  const logger = options.logger === undefined ? console : options.logger;
  const outDir = options.outDir || OUT_DIR;
  const root = options.root || (outDir === OUT_DIR ? ROOT : outDir);
  const fetchBufferFn = options.fetchBuffer || fetchBuffer;
  const extractText = options.extractText
    || ((buf) => (source.format === 'html' ? htmlToText(decodeHtml(buf)) : pdfToText(buf)));
  const isSplit = !!(source.split || source.splitBy);
  const knownDrift = options.knownDrift instanceof Map
    ? options.knownDrift
    : new Map(Object.entries(options.knownDrift || {}));
  const previousEntries = Array.isArray(options.previousEntries) ? options.previousEntries : [];
  const log = (m) => { if (logger && logger.log) logger.log(m); };
  const warn = (m) => { if (logger && logger.warn) logger.warn(m); };

  const targets = [];
  let mokujiFailure = null;

  // 目次ページから PDF リンクを集める
  if (source.indexUrl) {
    const html = decodeHtml(await fetchBufferFn(source.indexUrl));
    const seen = new Set();
    // href はアンカー付き（…/01.htm#a001）のことがあるので # の手前まで拾う。
    const ext = source.format === 'html' ? 'htm' : 'pdf';
    const linkRe = new RegExp(`href="([^"#]+\\.${ext})`, 'g');
    const mokujiTargets = [];
    for (const m of html.matchAll(linkRe)) {
      const href = m[1];
      if (/index\.(?:htm|pdf)$/.test(href)) continue;   // 目次自身は対象外
      if (source.linkPattern && !source.linkPattern.test(href)) continue;
      const url = new URL(href, source.indexUrl).toString();
      if (seen.has(url)) continue;
      seen.add(url);
      mokujiTargets.push({ id: path.basename(href, `.${ext}`), url, title: null });
    }
    log(`[nta-qa] ${source.label}: 目次から ${mokujiTargets.length} 件`);

    // E1: 目次が空・急減したら、見つかったリンクも取りに行かず F2 と同じ扱いにする。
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
  }
  for (const doc of (source.docs || [])) targets.push(doc);

  const list = limit ? targets.slice(0, limit) : targets;
  const saved = [];
  const skippedDocs = [];
  const failedDocs = [];
  const titleChanges = [];
  const reorderedFiles = [];
  const splitRejoined = [];
  const splitMismatched = [];
  const restoredFragments = [];
  const knownDriftFiles = [];
  const knownDriftMismatch = [];
  const protectedFileNames = new Set();
  const preservedFilePaths = [];
  let failed = 0;
  let skippedUpdates = 0;
  let reorderedCount = 0;

  // E1: 目次が空・急減したときは、F2 と同じようにファイルも索引の行も前のまま残す。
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

  const save = (doc, parsed, url, extra = {}) => {
    const result = saveEntry(sourceKey, source, doc, parsed, url,
      { warn, outDir, root, knownDrift, ...extra });
    if (result.skipped) skippedUpdates++;
    if (result.knownDrift) {
      knownDriftFiles.push(result.relative);
    } else if (result.reordered) {
      reorderedCount++;
      if (result.relative) reorderedFiles.push(result.relative);
    }
    if (result.knownDriftMismatch) knownDriftMismatch.push(result.relative);
    if (result.titleBefore) {
      titleChanges.push({
        file: result.relative, before: result.titleBefore, after: result.record.title,
      });
    }
    saved.push(result);
    return result;
  };

  for (let i = 0; i < list.length; i++) {
    const doc = list[i];
    let skippedThisDoc = false;
    try {
      // R3: 取り込み前に、その資料のいまある問番号を控える。
      const existingDoc = isSplit
        ? readExistingDocEntries(outDir, sourceKey, doc.id)
        : { fileNames: [], qNos: new Set() };
      const buf = await fetchBufferFn(doc.url);
      const text = extractText(buf);
      // まとめPDF は問ごとに分ける。分けないと本文の上限で冒頭しか渡らない。
      // まとめPDF の分け方は資料によって違う。
      //   question … 「（見出し）問N …」（軽減税率）
      //   numbered … 「１－１ 見出し 問 … 答 …」（暗号資産）
      const splitBy = source.splitBy || (source.split ? 'question' : null);
      //   paren    … 「（問N-N）見出し （問）… （答）…」（相続税）
      const parts = splitBy === 'numbered' ? splitByNumberedHeading(text)
        : splitBy === 'paren' ? splitByParenQuestion(text)
        : splitBy === 'question' ? splitByQuestion(text) : [];

      if (isSplit) {
        const newQNos = new Set(parts.map(part => part.qNo));
        const missing = parts.length > 0
          ? [...existingDoc.qNos].filter(qNo => !newQNos.has(qNo))
          : [...existingDoc.qNos];
        if (existingDoc.qNos.size > 0 && missing.length > 0) {
          // 今あるはずの問が見つからない。その資料は書かない・消さない。
          skippedThisDoc = true;
          const missingSorted = sortQuestionNumbers(missing);
          skippedDocs.push({ sourceKey, docId: doc.id, missing: missingSorted });
          for (const fileName of existingDoc.fileNames) {
            protectedFileNames.add(fileName);
            preservedFilePaths.push(path.join(sourceKey, fileName).replace(/\\/g, '/'));
          }
          warn(`[nta-qa] 区切りを見失った問があるため ${doc.id} は更新していません: `
            + `${missingSorted.join(', ')}`);
        }
      }

      if (!skippedThisDoc) {
        if (parts.length > 0) {
          // L1: K2 で前の問に戻した【答】入りの切れ端を、この資料の報告に集める。
          for (const fragment of (parts.restoredFragments || [])) {
            restoredFragments.push({ sourceKey, docId: doc.id, ...fragment });
          }
          const resolvedParts = resolveEntryIds(doc.id, parts, { warn });
          // R3: 今ある問 X のすぐ後ろの問が分けた先かを求め、X の本文短縮ガードの
          // 例外（分け直し）と、合わないときの報告に使う。
          const existingRecordsByQNo = new Map(
            [...(existingDoc.records || new Map())].map(([qNo, entry]) => [qNo, entry.record]),
          );
          const splitOffs = findSplitOffs(resolvedParts, existingRecordsByQNo);
          const splitOffByQNo = new Map(splitOffs.map(split => [split.qNo, split]));
          for (const part of resolvedParts) {
            const sub = { id: part.id, title: part.title };
            const split = splitOffByQNo.get(part.qNo);
            const result = save(sub, part, doc.url,
              split ? { forceBodyUpdate: split.matches, keepTitleIfSame: split.matches } : {});
            if (!split) continue;
            if (split.matches) {
              splitRejoined.push({
                file: result.relative, qNo: split.qNo, children: split.children,
              });
            } else if (result.skipped) {
              // 合わないときは今までどおり更新ガードに従う（前の本文のまま）。報告に出す。
              splitMismatched.push({
                file: result.relative, qNo: split.qNo, children: split.children,
              });
            }
          }
          log(`[nta-qa] ${doc.id}: ${parts.length} 問に分割`);
        } else {
          const parsed = parseQaText(text);
          if (!parsed || parsed.body.length < 50) throw new Error('本文を抽出できませんでした');
          save(doc, parsed, doc.url);
        }
      }
    } catch (error) {
      failed++;
      // F2: 取得・取り出しに失敗した資料は、ファイルも索引の行も前のまま残す。
      // 失敗した資料を「古いファイル」として消したり、索引から落としたりしない。
      const reason = firstLineReason(error);
      const failedFileNames = existingDocFileNames(outDir, sourceKey, doc.id, isSplit);
      for (const fileName of failedFileNames) {
        protectedFileNames.add(fileName);
        preservedFilePaths.push(path.join(sourceKey, fileName).replace(/\\/g, '/'));
      }
      if (!isSplit) {
        // 区切らない資料は、まだファイルが無くても索引の行を前のまま残す。
        const filePath = path.join(sourceKey, `${doc.id}.json`).replace(/\\/g, '/');
        if (!preservedFilePaths.includes(filePath)) preservedFilePaths.push(filePath);
      }
      failedDocs.push({ sourceKey, docId: doc.id, reason });
      warn(`[nta-qa] 取得できなかったため ${sourceKey}/${doc.id} は更新していません（${reason}）`);
    }
    if (i < list.length - 1 && delayMs > 0) await new Promise(r => setTimeout(r, delayMs));
    if ((i + 1) % 20 === 0) log(`[nta-qa] ${i + 1}/${list.length}`);
  }

  const sourceDir = path.join(outDir, sourceKey);
  const existingFileNames = fs.existsSync(sourceDir)
    ? fs.readdirSync(sourceDir, { withFileTypes: true })
      .filter(entry => entry.isFile())
      .map(entry => entry.name)
    : [];
  const writtenFileNames = saved.map(result => path.basename(result.relative));
  const staleFileNames = mokujiFailure ? [] : getStaleSplitFileNames(
    source,
    writtenFileNames,
    existingFileNames.filter(name => !protectedFileNames.has(name)),
    { limitSpecified },
  );
  for (const fileName of staleFileNames) fs.unlinkSync(path.join(sourceDir, fileName));
  if (staleFileNames.length > 0) {
    log(`[nta-qa] ${sourceKey}: 取り込めなくなった ${staleFileNames.length} 件を削除しました\n`
      + `         ${staleFileNames.join(', ')}`);
  }

  log(`[nta-qa] ${source.label}: ${saved.length} 件保存${failed ? `（失敗 ${failed} 件）` : ''}`
    + `${skippedUpdates ? `（本文短縮による更新見送り ${skippedUpdates} 件）` : ''}`
    + `${reorderedCount ? `（並び替え・空白の違いだけのため本文を残した ${reorderedCount} 件）` : ''}`
    + `${knownDriftFiles.length ? `（既知の取り出しのずれのため本文を残した ${knownDriftFiles.length} 件）` : ''}`);
  return {
    saved,
    failed,
    skippedUpdates,
    reorderedCount,
    reorderedFiles,
    titleChanges,
    splitRejoined,
    splitMismatched,
    restoredFragments,
    knownDriftFiles,
    knownDriftMismatch,
    skippedDocs,
    failedDocs,
    preservedFilePaths,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
  const limitArg = args.indexOf('--limit');
  const limit = limitArg >= 0 ? parseInt(args[limitArg + 1], 10) : null;

  // PDF を含む対象があるときだけ pdftotext を要求する
  const keysToRun = only ? [only] : Object.keys(SOURCES);
  // scope（適用条件）が未定義の資料は、生成時にどの記事にも添付されない。
  // 追加した資料に scope を書き忘れていたら、ここで気づけるようにする。
  {
    const { sourceKeysWithoutScope } = require('./lib/nta-qa-sources');
    const missing = sourceKeysWithoutScope(Object.keys(SOURCES));
    if (missing.length > 0) {
      console.warn(`[nta-qa] ⚠ scope 未定義の資料があります（生成時に添付されません）: ${missing.join(', ')}`
        + ' → scripts/lib/nta-qa-sources.js に追加してください');
    }
  }
  if (keysToRun.some(k => SOURCES[k] && SOURCES[k].format !== 'html')) ensurePdftotext();

  const index = loadIndex();
  const previousEntries = index.entries;
  const keys = keysToRun;
  const knownDrift = loadKnownDrift(KNOWN_DRIFT_PATH, { warn: console.warn });
  let skippedUpdates = 0;
  let reorderedCount = 0;
  const reorderedFiles = [];
  const titleChanges = [];
  const skippedDocs = [];
  const failedDocs = [];
  const splitRejoined = [];
  const splitMismatched = [];
  const restoredFragments = [];
  const knownDriftFiles = [];
  const knownDriftMismatch = [];
  const runs = [];
  for (const key of keys) {
    const source = SOURCES[key];
    if (!source) { console.error(`[nta-qa] 未知の対象: ${key}`); process.exit(1); }
    const result = await crawlSource(key, source,
      { limit, knownDrift: knownDrift.entries, previousEntries });
    skippedUpdates += result.skippedUpdates;
    reorderedCount += result.reorderedCount || 0;
    reorderedFiles.push(...(result.reorderedFiles || []));
    titleChanges.push(...(result.titleChanges || []));
    splitRejoined.push(...(result.splitRejoined || []));
    splitMismatched.push(...(result.splitMismatched || []));
    restoredFragments.push(...(result.restoredFragments || []));
    knownDriftFiles.push(...(result.knownDriftFiles || []));
    knownDriftMismatch.push(...(result.knownDriftMismatch || []));
    skippedDocs.push(...(result.skippedDocs || []));
    failedDocs.push(...(result.failedDocs || []));
    runs.push({
      sourceKey: key,
      installed: result.saved,
      preservedFilePaths: result.preservedFilePaths || [],
    });
  }
  index.entries = mergeIndexEntries(previousEntries, runs, { warn: console.warn });
  writeIndex(index);
  if (skippedUpdates > 0) {
    console.warn(`[warn] 本文が大幅に短くなるため ${skippedUpdates} 件の更新を見送りました`);
  }
  const report = { reorderedCount, reorderedFiles, titleChanges, splitRejoined, splitMismatched,
    restoredFragments,
    knownDriftFiles, knownDriftMismatch, knownDriftError: knownDrift.error,
    skippedDocs, skippedUpdates, failedDocs };
  const reportPath = process.env.NTA_QA_REPORT;
  if (reorderedCount > 0 || titleChanges.length > 0 || splitRejoined.length > 0
    || splitMismatched.length > 0 || knownDriftFiles.length > 0
    || restoredFragments.length > 0
    || knownDriftMismatch.length > 0 || knownDrift.error
    || skippedDocs.length > 0
    || skippedUpdates > 0 || failedDocs.length > 0) {
    console.log(buildReport(report).trimEnd());
  }
  writeReport(reportPath, report);
  console.log(`[nta-qa] 完了: 合計 ${index.entries.length} 件 → ${path.relative(ROOT, INDEX_PATH)}`);
}

if (require.main === module) {
  main().catch(e => { console.error('[nta-qa] 失敗:', e.message); process.exit(1); });
}

module.exports = {
  SOURCES,
  fetchOnce,
  fetchWithRetry,
  isNtaSuspendedPage,
  NTA_FETCH_RETRIES,
  NTA_FETCH_RETRY_DELAY_MS,
  NTA_FETCH_RETRY_BUDGET,
  parseQaText,
  pdfToText,
  htmlToText,
  looksLikeTableOfContents,
  hasAnswerLikeContent,
  splitByQuestion,
  splitWithMarks,
  findQuestionMarks,
  mergeSplitDigitCards,
  filterIndirectMarks,
  isIgnoredHeading,
  tidyHeading,
  questionNumberKey,
  compareQuestionNumbers,
  startsParagraph,
  relocateQuestionCard,
  splitByNumberedHeading,
  splitByParenQuestion,
  shouldSkipBodyUpdate,
  isReorderOnly,
  sameCharMultiset,
  findSplitOffs,
  titlesDiffer,
  bodySha256,
  loadKnownDrift,
  findKnownDriftEntry,
  saveEntry,
  readExistingDocEntries,
  buildReport,
  writeReport,
  sortQuestionNumbers,
  preservedIndexEntries,
  toIndexEntry,
  mergeIndexEntries,
  getStaleSplitFileNames,
  buildEntryId,
  resolveEntryIds,
  dedupeIndexEntries,
  crawlSource,
  MOKUJI_MAX_LOSS_DIVISOR,
  checkMokujiLinkCount,
  previousMokujiEntries,
  countMokujiDocs,
  OUT_DIR,
  INDEX_PATH,
  KNOWN_DRIFT_PATH,
};
