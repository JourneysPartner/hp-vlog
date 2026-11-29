'use strict';

const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const { deflateRawSync, inflateRawSync } = require('zlib');
const matter = require('gray-matter');
const contentModel = require('./content-model');
const partial = require('./partial-revise');
const { searchEvidence } = require('./fact-evidence');
const { writerMaterials, materialFingerprint, searchWriterEvidence, resolveMaterial, materialId, resolveWriterMaterials } = require('./writer-materials');
const { positiveLimit } = require('./source-excerpt');
const { LAW_SCOPE_RULE } = require('./grounding-rules');
const { tokenizeForMatcher } = require('./nta-source-matcher');
const { splitUnits, renderUnits, rangeText, unitNumber, basisRanges } = require('./fact-units');
const { buildPages, pageGroups } = require('./fact-pages');
const TYPES = ['金額', '期限', '割合', '適用年', '番号', '要件', '判定', '手続'];
// 歯止めの延期は段A/Bの内部だけで許可し、通常の呼び出しから無効化させない。
const STAGE_TALLY = Symbol('段A/Bの採用した答え');
const JUDGE_RETRIED = Symbol('判定の聞き直し済み');
const REPAIR_RETRIED = Symbol('修正の直し済み');
const EXTRACT_RETRIED = Symbol('抜き出し直し済み');
// 指定された言い換えだけを受け付け、説明付きの名前などへは広げない。
const TYPE_ALIASES = new Map([
  ...['対象・条件', '対象', '条件', '対象者', '要件・条件'].map(label => [label, '要件']),
  ['保存期間', '期限'],
  ...['届出', '申請', '選択', '届出・申請・選択'].map(label => [label, '手続']),
  ...['条文', '通達', 'タックスアンサー', '条文・通達・タックスアンサー'].map(label => [label, '番号']),
  ['税率', '割合'],
]);
const NUMERIC_TYPES = new Set(['金額', '割合', '期限', '適用年', '番号']);
const REVIEW_TYPES = new Set(['要件', '判定', '手続']);
const STATUSES = ['裏付けあり', '食い違い', '資料なし', '期限の書き漏れ'];
const ROOT = path.join(__dirname, '..', '..');
const WARNING_RE = /【事実の照合】[\s\S]*?【\/事実の照合】/g;

function config(options = {}) {
  const provider = options.provider || process.env.FACT_CHECK_PROVIDER || 'anthropic';
  const model = options.model || process.env.FACT_CHECK_MODEL || 'claude-opus-5-5';
  const effort = provider === 'gateway' ? null : (options.effort ?? process.env.FACT_CHECK_EFFORT) || null;
  const extractEffort = provider === 'gateway' ? null : (options.extractEffort ?? process.env.FACT_CHECK_EXTRACT_EFFORT) || effort;
  const poll = options.batchPollSeconds ?? process.env.FACT_CHECK_BATCH_POLL_SECONDS;
  return { provider, model, extractModel: options.extractModel || process.env.FACT_CHECK_EXTRACT_MODEL || model, effort, extractEffort,
    modelOptions: effort === null ? {} : { output_config: { effort } },
    extractModelOptions: extractEffort === null ? {} : { output_config: { effort: extractEffort } },
    batch: provider === 'anthropic' && (options.batch ?? (process.env.FACT_CHECK_BATCH === 'true')) === true,
    batchMaxWaitMs: Math.min(180, positiveLimit(options.batchMaxWaitMinutes ?? process.env.FACT_CHECK_BATCH_MAX_WAIT_MINUTES, 60)) * 60000,
    batchPollMs: (poll !== undefined && poll !== '' && Number.isFinite(Number(poll)) ? Math.max(5, Number(poll)) : 30) * 1000,
    enabled: options.enabled ?? (process.env.FACT_CHECK_ENABLED !== 'false'),
    failOpen: options.failOpen ?? (process.env.FACT_CHECK_FAIL_OPEN === 'true'),
    maxClaims: positiveLimit(options.maxClaims ?? process.env.FACT_CHECK_MAX_CLAIMS, writerMaterials(options).length ? 80 : 40),
    maxNumericClaims: positiveLimit(options.maxNumericClaims ?? process.env.FACT_CHECK_MAX_NUMERIC_CLAIMS, 120),
    timeoutMs: provider === 'gateway' ? Math.min(900000, positiveLimit(options.timeoutMs ?? process.env.FACT_CHECK_TIMEOUT_MS, 900000))
      : positiveLimit(options.timeoutMs ?? process.env.FACT_CHECK_TIMEOUT_MS, 600000) };
}

function normalizeBody(body) {
  return String(body).replace(/\r\n?/g, '\n').replace(/[^\S\n]+$/gm, '').trimEnd();
}
function bodyHash(body) { return createHash('sha256').update(normalizeBody(body)).digest('hex'); }

/** 原文は表に一度だけ保存し、判定と修正からはIDで参照する。 */
function compactRecord(record) {
  const evidence = {};
  const compact = rows => (rows || []).map(({ evidence: refs, ...row }) => {
    const ids = (refs || []).map(ref => {
      let id = ref.id;
      if (evidence[id] && JSON.stringify(evidence[id]) !== JSON.stringify(ref)) id += ':' + bodyHash(JSON.stringify(ref)).slice(0, 16);
      evidence[id] = { ...ref };
      return id;
    });
    return { ...row, evidence_ids: ids };
  });
  const result = { ...record };
  for (const key of ['claims', 'rechecked', 'corrections', 'remaining', 'review_items']) result[key] = compact(record[key]);
  // 日本語2000文字×120件は表だけでも600KBを超える。長い原文は可逆圧縮で保持する。
  for (const ref of Object.values(evidence)) if (Buffer.byteLength(ref.text || '') > 2500) {
    ref.text_deflate_base64 = deflateRawSync(Buffer.from(ref.text)).toString('base64');
    delete ref.text;
  }
  return { ...result, evidence };
}

function evidenceRefs(record, row) {
  return (row.evidence || (row.evidence_ids || []).map(id => record.evidence?.[id]).filter(Boolean)).map(ref =>
    ref.text_deflate_base64 ? { ...ref, text: inflateRawSync(Buffer.from(ref.text_deflate_base64, 'base64'), { maxOutputLength: 2000000 }).toString('utf8') } : ref);
}

/** 再照合を優先し、修正済みや重複を除いて候補外資料の採用を表示する。承認の判定には使わない。 */
function outsideCandidateClaims(record) {
  const resolved = new Set((record.corrections || []).filter(c => c.resolved).map(c => c.id));
  const rewritten = new Set((record.corrections || []).filter(c => typeof c.before === 'string' && typeof c.after === 'string' && c.after).map(c => c.before));
  const rows = [...(record.claims || []).filter(c => c && !resolved.has(c.id) && !rewritten.has(c.sentence)), ...(record.rechecked || [])];
  return [...new Map(rows.filter(Boolean).map(c => [claimKey(c), c])).values()]
    .filter(c => c.status === '裏付けあり' && c.evidence_outside_candidates === true);
}

function normalizedClaim(text) {
  return normalizedQuote(String(text).replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`]/g, ''));
}

function actualSentence(body, sentence) {
  if (body.includes(sentence)) return sentence;
  const needle = normalizedClaim(sentence);
  if (!needle) return '';
  // 記号を除いた一致から原文へ戻す。保存・修正にはMarkdownの原文を使う。
  return sentenceRows(body).map(s => s.trim()).find(s => normalizedClaim(s) === needle) || '';
}

function normalizedRatio(numerator, denominator, { negative = false, percentage = false } = {}) {
  const parse = value => {
    const parts = value.match(/[0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?|[〇零一二三四五六七八九]+|[十百千万億]/g) || [];
    const precision = Math.max(0, ...parts.map(c => (c.split('.')[1] || '').length));
    const scale = 10n ** BigInt(precision);
    const digits = '〇一二三四五六七八九';
    let total = 0n, section = 0n, num = 0n, hasNumber = false, hasSection = false;
    for (const c of parts) {
      const unit = { 十: 10n, 百: 100n, 千: 1000n, 万: 10000n, 億: 100000000n }[c];
      if (!unit) {
        const [integer, decimal = ''] = /[0-9]/.test(c) ? c.replace(/,/g, '').split('.')
          : [[...c].map(d => d === '零' ? 0 : digits.indexOf(d)).join('')];
        num = BigInt(integer + decimal.padEnd(precision, '0'));
        hasNumber = true;
      } else if (unit < 10000n) {
        section += (hasNumber ? num : scale) * unit;
        num = 0n; hasNumber = false; hasSection = true;
      } else {
        total += (hasNumber || hasSection ? section + num : scale) * unit;
        section = num = 0n; hasNumber = hasSection = false;
      }
    }
    return { number: total + section + num, scale };
  };
  // 浮動小数点へ丸めず、百分率と分数を約分した同じ割合へ揃える。
  const n = parse(numerator), d = parse(denominator);
  if (!d.number) return null;
  const top = n.number * d.scale * (negative ? -1n : 1n);
  const bottom = d.number * n.scale * (percentage ? 100n : 1n);
  let a = top < 0n ? -top : top, b = bottom;
  while (b) [a, b] = [b, a % b];
  return `割合:${top / a}/${bottom / a}`;
}

function normalizedNumbers(text, range, forms) {
  const normalized = normalizedNumberText(text).replace(/(令和|平成|昭和)元年/g, '$11年');
  const numbers = [];
  const add = (number, start, end) => {
    numbers.push(number);
    if (forms) forms.push({ number, start, end });
  };
  const digits = '[0-9〇零一二三四五六七八九十百千]+';
  const dates = `(?<!分の)(?<![0-9〇零一二三四五六七八九十百千万億.,])(?:(?:(令和|平成|昭和|大正|明治)(元|${digits})年(?!間)|([0-9]{4})年(?!間))(?:(${digits})月(?:(${digits})日)?)?|(${digits})月(${digits})日)`;
  const tokens = new RegExp(`${dates}|[0-9〇零一二三四五六七八九十百千万億]+(?:,[0-9]{3})*(?:\\.[0-9]+)?(?:[万億][0-9〇零一二三四五六七八九十百千万億]*(?:,[0-9]{3})*(?:\\.[0-9]+)?)*`, 'g');
  const matches = [...normalized.matchAll(tokens)];
  for (let i = 0; i < matches.length; i++) {
    const match = matches[i];
    if (match[1] || match[3] || match[6]) {
      if (range && (match.index < range[0] || match.index + match[0].length > range[1])) continue;
      // 日付は年・月・日を分けずに照合し、和暦と西暦は換算しない。
      const read = value => value === '元' ? '1' : normalizedNumbers(`第${value}`)[0];
      const year = match[1] ? match[1] + read(match[2]) : match[3] || '';
      const month = match[4] || match[6], day = match[5] || match[7];
      add(`日付:${year}${month ? '-' + read(month) : ''}${day ? '-' + read(day) : ''}`, match.index, match.index + match[0].length);
      continue;
    }
    const value = match[0];
    const prefix = normalized.slice(0, match.index);
    const suffix = normalized.slice(match.index + value.length);
    // 範囲の端で切れた日付・金額・割合の断片を、別の数として採用しない。
    const next = matches[i + 1];
    const fraction = suffix.startsWith('分の');
    // 「年数四年」などの名詞は読む。「数十」「十数」の概数は分数の分子も含めて除外する。
    if (/(?:^|[^\p{Script=Han}]|[十百千])数$/u.test(prefix) && !/[0-9]/.test(value)) {
      if (fraction && next && next.index === match.index + value.length + 2) i++;
      continue;
    }
    const nextSuffix = next ? normalized.slice(next.index + next[0].length) : '';
    const percent = suffix.match(/^(?:%|パーセント)/)?.[0] || '';
    const nextPercent = nextSuffix.match(/^(?:%|パーセント)/)?.[0] || '';
    // 中黒の列挙は最後の「割」を共有する。読点の列挙には広げない。
    const wariTail = suffix.match(new RegExp(`^(?:・${digits})*割(?!合)(?:(${digits})分)?`));
    const wari = wariTail;
    const directWari = wari && suffix.startsWith('割');
    const bu = directWari && wariTail[1];
    const unit = suffix.match(/^(?:円|年|月|日|歳|人|件|か月|ヶ月|カ月|ケ月|箇月)/)?.[0] || '';
    const end = fraction && next ? next.index + next[0].length + nextPercent.length
      : match.index + value.length + (wari ? wariTail[0].length : percent.length || unit.length);
    if (range && (match.index < range[0] || end > range[1])) {
      if (fraction && next && next.index === match.index + value.length + 2) i++;
      if (bu) i++;
      continue;
    }
    // 「十分」「不十分」の十は数として読まない。「十分の一」は分数として残す。
    if (value === '十' && suffix.startsWith('分') && !/^分の[0-9〇零一二三四五六七八九十百千]/.test(suffix)) continue;
    // 「一定」「一般」などの漢数字は、数を示す文脈が無ければ読まない。
    if (!wari && !/[0-9]/.test(value) && !/(?:令和|平成|昭和|第|分の)$/.test(prefix) &&
      !/^(?:年|月|日|円|万|億|%|パーセント|割|分|歳|人|件|か月|ヶ月|カ月|ケ月|箇月)/.test(suffix)) continue;
    if (wari) {
      if (/[.,]$/.test(prefix)) return [null];
      const negative = /[-−]$/.test(prefix);
      const ratio = normalizedRatio(value, '10');
      if (bu) {
        const n = BigInt(ratio.split(':')[1].split('/')[0]), d = BigInt(ratio.split('/')[1]);
        const b = normalizedRatio(bu, '100').split(':')[1].split('/').map(BigInt);
        add(normalizedRatio(String(n * b[1] + b[0] * d), String(d * b[1]), { negative }), match.index - Number(negative), end);
        i++;
      } else add(negative ? normalizedRatio(value, '10', { negative }) : ratio, match.index - Number(negative), end);
      continue;
    }
    if (fraction || percent) {
      // 不完全な分数や数の断片は数字なしへ戻さず、照合不能として残す。
      if (/[.,]$/.test(prefix) || (fraction && (!next || next.index !== match.index + value.length + 2 ||
        (next[0] === '一' && /^(?:定|般)/.test(nextSuffix))))) return [null];
      const ratio = normalizedRatio(fraction ? next[0] : value, fraction ? value : '100', {
        negative: /[-−]$/.test(prefix),
        percentage: fraction && Boolean(nextPercent),
      });
      if (ratio === null) return [null];
      add(ratio, match.index - Number(/[-−]$/.test(prefix)), end);
      if (fraction) i++;
      continue;
    }
    const digitChars = '〇一二三四五六七八九';
    let total = 0, section = 0, num = 0, hasNumber = false, hasSection = false;
    // アラビア数字・漢数字と万・億をまとめ、同じ金額を一つの数にする。
    for (const c of value.match(/[0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?|[〇零一二三四五六七八九]+|[十百千万億]/g) || []) {
      const unit = { 十: 10, 百: 100, 千: 1000, 万: 10000, 億: 100000000 }[c];
      if (!unit) {
        num = /[0-9]/.test(c) ? Number(c.replace(/,/g, '')) : Number([...c].map(d => d === '零' ? 0 : digitChars.indexOf(d)).join(''));
        hasNumber = true;
      } else if (unit < 10000) {
        section += (hasNumber ? num : 1) * unit;
        num = 0; hasNumber = false; hasSection = true;
      } else {
        total += (hasNumber || hasSection ? section + num : 1) * unit;
        section = num = 0; hasNumber = hasSection = false;
      }
    }
    const number = total + section + num;
    // 桁数が大きく正確に揃えられない数は、丸めて一致させない。
    add(Number.isFinite(number) && Math.abs(number) <= Number.MAX_SAFE_INTEGER ? String(number) : value, match.index, end);
  }
  return numbers;
}

function sufficientQuote(claim, result, ref, status, sumSupport) {
  const parts = quoteParts(result?.quote).map(normalizedQuote);
  if (!parts.length || parts.length > 2 || !ref || parts.some(p => !p)) return false;
  const wholeSentence = evidenceTexts(ref).some(text => sentenceRows(text).some(s => parts.includes(normalizedQuote(s.trim())) && /。$/.test(s.trim()) && s.trim() !== '。'));
  if (parts.join('').length < 15 && !wholeSentence) return false;
  if (['期限', '金額', '割合', '適用年'].includes(claim.type)) {
    const sumClaim = status === '裏付けあり' ? claim : null;
    claim = numberCheckClaim(claim, ref);
    let numbers = normalizedNumbers(status === '裏付けあり' ? claim.claim : numberCheckText(result.correct, ref));
    if (status === '裏付けあり') {
      const sentenceNumbers = normalizedNumbers(claim.sentence);
      // 要約だけで数字が書き換わった主張を通さず、要約に数字が無ければ原文を照合する。
      if (!numbersInSentence(numbers, claim.sentence)) return false;
      if (!numbers.length) numbers = sentenceNumbers;
    }
    if (numbers.includes(null)) return false;
    if (!numbers.length) return status !== '裏付けあり' || !isNumericClaim(claim);
    // 不正な割合による照合不能は、従来どおり採用した原文全体で止める。
    if (evidenceTexts(ref).some(text => normalizedNumbers(text).includes(null))) return false;
    // 空白・文字幅を揃えた引用位置を原文へ戻し、同じ抜粋の前後300文字だけを使う。
    if (!quoteSupportsNumbers(numbers, result, ref, sumClaim, sumSupport)) return false;
  }
  return true;
}

/** 数字の照合範囲は、原文の引用位置の前後300字に限定する。 */
function quoteSupportsNumbers(numbers, result, ref, claim = null, sumSupport) {
  if (!numbers.length || numbers.includes(null)) return false;
  const rawParts = quoteParts(result.quote);
  const parts = rawParts.map(normalizedQuote);
  if (!parts.length || !ref) return false;
  const supports = parts.map(() => []);
  for (const [partIndex, quote] of parts.entries()) for (const text of evidenceTexts(ref)) {
    let normalized = '';
    const positions = [];
    for (const match of text.matchAll(/[｡-ﾟ][ﾞﾟ]?|[\s\S]/gu)) {
      const part = normalizedQuote(match[0]);
      normalized += part;
      for (let i = 0; i < part.length; i++) positions.push([match.index, match.index + match[0].length]);
    }
    const numberPositions = [];
    const numberText = normalizedNumberText(text, numberPositions);
    for (let at = normalized.indexOf(quote); at >= 0; at = normalized.indexOf(quote, at + 1)) {
      const start = Math.max(0, positions[at][0] - 300);
      const end = positions[at + quote.length - 1][1] + 300;
      const from = numberPositions.findIndex(([begin]) => begin >= start);
      let to = numberPositions.length;
      while (to > 0 && numberPositions[to - 1][1] > end) to--;
      const quoted = normalizedNumbers(numberText, [from, to]);
      if (quoted.includes(null)) continue;
      // 年だけの例外は引用そのものだけ。基準日の年は裏付けに使わない。
      const dates = normalizedNumbers(withoutAsOfDates(normalizedNumberText(rawParts[partIndex])));
      const supported = new Set(numbers.filter(n => quoted.includes(n) || (typeof n === 'string' && /^日付:[^-]+$/.test(n) && dates.some(d => d?.startsWith(n + '-')))));
      const sums = sumNumberSupport(numbers.filter(n => !supported.has(n)), quoted, claim, text.slice(Math.max(0, start - 20), end + 20));
      for (const sum of sums) supported.add(sum.number);
      supports[partIndex].push({ numbers: supported, sums });
    }
  }
  // 同じ引用が何度も現れても、別々の出現位置の近傍を一つの引用の裏付けに混ぜない。
  const covers = sets => numbers.every(n => sets.some(s => s.numbers.has(n)));
  let selected;
  if (parts.length === 1) {
    const found = supports[0].find(s => covers([s]));
    if (found) selected = [found];
  } else if (parts.length === 2) {
    supports[0].some(a => supports[1].some(b => {
      if (!covers([a, b])) return false;
      selected = [a, b]; return true;
    }));
  }
  if (selected && sumSupport) sumSupport.push(...new Map(selected.flatMap(s => s.sums).map(s => [s.number, s])).values());
  return Boolean(selected);
}

/** 一つの引用位置の範囲だけで、文にも現れる金額を使った二項の合計を確かめる。 */
function sumNumberSupport(numbers, quoted, claim, window) {
  if (claim?.type !== '金額' || /[×✕＊*÷]|倍|につき|当たり|あたり|乗じ|乗ず|掛け|乗算|[0-9〇一二三四五六七八九十百千]分の[0-9〇一二三四五六七八九十百千]|[0-9][\/／][0-9]/.test(window)) return [];
  const amount = n => typeof n === 'string' && /^\d+(?:\.\d+)?$/.test(n) && Number(n) >= 10000;
  const positions = [], forms = [];
  const sentence = normalizedNumbers(normalizedNumberText(claim.sentence, positions), undefined, forms);
  const totals = new Set(forms.filter(f => {
    const start = positions[f.start][0], end = positions[f.end - 1][1];
    const before = claim.sentence.slice(0, start).split(/[。、，]/).at(-1);
    const after = claim.sentence.slice(end);
    if (/^の(?:合計(?!所得)|合算)/.test(after)) return true;
    return [...before.matchAll(/合計|合算|総額|合わせて|併せて|あわせて|加えた|足した|加算した|上乗せした/g)]
      .some(m => before.length - m.index <= 8 &&
        !(m[0] === '合計' && before.slice(m.index + m[0].length).startsWith('所得')) &&
        !(m[0] === '総額' && (before[m.index - 1] === 'の' || before[m.index + m[0].length] === 'は')) &&
        (!['合わせて', 'あわせて', '併せて'].includes(m[0]) || /[とをに円]/.test(before[m.index - 1] || '')));
  }).map(f => f.number));
  const parts = [...new Set(quoted.filter(amount))];
  const equalsSum = (a, b, n) => {
    // 小数も丸めて一致させず、同じ桁数の整数として足す。
    const precision = Math.max(...[a, b, n].map(v => (v.split('.')[1] || '').length));
    const units = v => { const [whole, fraction = ''] = v.split('.'); return BigInt(whole + fraction.padEnd(precision, '0')); };
    return units(a) + units(b) === units(n);
  };
  const sums = [];
  for (const n of numbers.filter(n => amount(n) && totals.has(n))) {
    let found;
    for (let i = 0; i < parts.length && !found; i++) for (let j = i + 1; j < parts.length; j++) {
      const a = parts[i], b = parts[j];
      if ((sentence.includes(a) || sentence.includes(b)) && equalsSum(a, b, n)) {
        found = { number: n, parts: [a, b] }; break;
      }
    }
    if (found) sums.push(found);
  }
  return sums;
}

function quoteParts(quote) { return typeof quote === 'string' && quote ? quote.split('\n…\n') : []; }
function quoteExists(quote, ref) {
  const parts = quoteParts(quote);
  return parts.length > 0 && parts.length <= 2 && parts.every(part => normalizedQuote(part) && evidenceTexts(ref).some(text => normalizedQuote(text).includes(normalizedQuote(part))));
}

const BOUNDARY_UNITS = { 億: 100000000, 万: 10000, 千: 1000 };
const BOUNDARY_WORDS = new Map([
  ['超', ['lower', false]], ['超え', ['lower', false]], ['超える', ['lower', false]],
  ['超えて', ['lower', false]], ['超過', ['lower', false]], ['以上', ['lower', true]],
  ['以下', ['upper', true]], ['未満', ['upper', false]],
]);

/** 比べるための正規化。元の文字の位置を保ち、金額の数字の間のカンマだけを落とす。 */
function boundarySource(text) {
  const original = String(text || '');
  // 全角・半角を揃えた後の文字で、カンマが数字の間にあるかを判定する。
  const parts = [];
  for (let i = 0; i < original.length; i++) parts.push(original[i].normalize('NFKC'));
  let normalized = '';
  const positions = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    // 数字の間のカンマだけを無視する（文章の読点は残す）。
    if (part === ',' && /\d$/.test(normalized) && /^\d/.test(parts[i + 1] || '')) continue;
    normalized += part;
    for (let j = 0; j < part.length; j++) positions.push([i, i + 1]);
  }
  return { original, text: normalized, positions };
}

/** 金額の直後の境目の語（超・以上・以下・未満・から〜まで）を読む。 */
function boundaryMarks(text) {
  // 全角・半角を揃え、数字の間のカンマだけを無視する（文章の読点は残す）。
  const { original, text: source, positions } = boundarySource(text);
  const found = [];
  for (const match of source.matchAll(/(\d+(?:\.\d+)?)(億|万|千)?円/g)) {
    const before = source.slice(0, match.index);
    // 「1億2,000万円」「1万5,000円」のような 2 段の書き方や、数字の途中からは読まない。
    // 読点として書いた「，」「,」は数字の間のカンマと違って残るので、直後の金額は読む。
    if (/[\d.億万千]$/.test(before)) continue;
    const value = Math.round(Number(match[1]) * (BOUNDARY_UNITS[match[2]] || 1));
    if (!Number.isSafeInteger(value)) continue;
    const rest = source.slice(match.index + match[0].length);
    const mark = rest.match(/^\s*(を|より)?\s*(超過|超え|超える|超えて|超|以上|以下|未満|まで|から)/);
    if (!mark) continue;
    // correct に出す金額は、記事の文に書かれた元の文字（カンマを含む）を使う。
    const token = original.slice(positions[match.index][0], positions[match.index + match[0].length - 1][1]);
    found.push({ value, token, word: mark[2], joiner: mark[1] || '',
      phrase: `${token}${mark[1] || ''}${mark[2]}`, index: match.index,
      end: match.index + match[0].length + mark[0].length });
  }
  const marks = [];
  let pendingFrom = null;
  for (const mark of found) {
    if (mark.word === 'から') { pendingFrom = mark; continue; }
    if (mark.word === 'まで') {
      // 「から」と「まで」の間に空白以外があるときは組にしない（離れた「まで」を単独で扱う）。
      if (pendingFrom && /^\s*$/.test(source.slice(pendingFrom.end, mark.index))) {
        marks.push({ value: pendingFrom.value, side: 'lower', inclusive: true, token: pendingFrom.token,
          phrase: pendingFrom.phrase, start: pendingFrom.index, end: pendingFrom.end });
        marks.push({ value: mark.value, side: 'upper', inclusive: true, token: mark.token,
          phrase: mark.phrase, start: mark.index, end: mark.end });
      } else {
        marks.push({ value: mark.value, side: 'upper', inclusive: true, token: mark.token,
          phrase: mark.phrase, start: mark.index, end: mark.end });
      }
      pendingFrom = null;
      continue;
    }
    pendingFrom = null;
    const [side, inclusive] = BOUNDARY_WORDS.get(mark.word);
    marks.push({ value: mark.value, side, inclusive, token: mark.token, phrase: mark.phrase,
      start: mark.index, end: mark.end });
  }
  // 「〜の部分」「〜の金額」と書いた境目は、所得税法 89 条のような区切られた部分の言い方。
  // 記事の側だけで印を付け、比べない（引用には伝えない）。後ろの境目から前へ伝える。
  // 語の並びで「超え」が先に当たるので、`超える部分`・`超えた部分` の先頭の 1 文字は許す。
  // ただし「…以下の金額の場合」「…以下の人の税率」は、その金額の人についての主張なので印を付けない。
  marks.forEach(mark => { mark.partPhrase = /^\s*[るた]?の?(部分|金額)(?!\s*(?:の場合|の人|の方|となる|である|なら|であれば))/.test(source.slice(mark.end)); });
  for (let i = marks.length - 2; i >= 0; i--) {
    if (!marks[i + 1].partPhrase) continue;
    // 語の並びで「超え」が先に当たるので、「超えて」の残りの「て」1 文字だけは間として許す。
    // 「195万円超～330万円以下」の波ダッシュ（`~`・`〜`）も間として許す。
    if (/^て?[\s、,~〜]*$/.test(source.slice(marks[i].end, marks[i + 1].start))) marks[i].partPhrase = true;
  }
  return marks;
}

/** 引用の境目に、表の「A円から B円まで」を言い換えた端を足す（元の境目も残す）。 */
function quoteBoundaryMarks(text) {
  const parts = quoteParts(text);
  const source = parts.length ? parts : [String(text || '')];
  const marks = source.flatMap(part => {
    const own = boundaryMarks(part);
    const added = [];
    for (const mark of own) {
      // 2,200,001円から は「2,200,000円超」と同じ（1 万円の倍数 + 1 の下の端）。
      if (mark.side === 'lower' && mark.inclusive && mark.value % 10000 === 1) {
        added.push({ value: mark.value - 1, side: 'lower', inclusive: false, token: mark.token, phrase: `${mark.token}超` });
      }
    }
    const lowers = own.filter(mark => mark.side === 'lower' && mark.inclusive);
    for (const mark of own) {
      if (mark.side !== 'upper' || !mark.inclusive) continue;
      const lower = lowers.find(candidate => candidate.value - mark.value === 1 || candidate.value - mark.value === 1000);
      // 3,299,000円まで の上は、次の 3,300,000円から があれば「3,300,000円未満」。
      if (lower && lower.value % 10000 === 0) {
        added.push({ value: lower.value, side: 'upper', inclusive: false, token: lower.token, phrase: `${lower.token}未満` });
      }
    }
    return [...own, ...added];
  });
  return marks;
}

/** 記事の文の境目と引用の境目を比べ、食い違う境目だけを返す。 */
function boundaryMismatch(sentence, quote) {
  const article = boundaryMarks(sentence);
  if (!article.length) return null;
  const source = quoteBoundaryMarks(quote);
  const items = [];
  for (const mark of article) {
    // 「〜の部分」「〜の金額」と書いた境目は、資料の表と含み方が違っても正しい。
    if (mark.partPhrase) continue;
    const same = source.filter(candidate => candidate.value === mark.value && candidate.side === mark.side);
    if (!same.length) continue;
    if (same.some(candidate => candidate.inclusive === mark.inclusive)) continue;
    // 引用側は記事と逆の含み方で 1 通りに決まっている。向きの語もその含み方から作る。
    const inclusive = !mark.inclusive;
    const word = mark.side === 'lower' ? (inclusive ? '以上' : '超') : (inclusive ? '以下' : '未満');
    items.push({ article: mark.phrase, source: `${mark.token}${word}` });
  }
  if (!items.length) return null;
  const correct = `資料の区切りは${items.map(item => `「${item.source}」`).join('')}です（記事の${items.map(item => `「${item.article}」`).join('')}は資料と合いません）。`;
  return { items, correct };
}

// 型だけで数字の事実にしない。読めない数や漢数字の条文・通達番号は止める側に残す。
function isNumericClaim(c) {
  return NUMERIC_TYPES.has(c.type) && (normalizedNumbers(c.sentence).length > 0 ||
    /No\.|(?:第)?[〇零一二三四五六七八九十百千万億]+条|[〇零一二三四五六七八九十百千万億]+[-−][〇零一二三四五六七八九十百千万億]+/i.test(normalizedQuote(c.sentence)));
}

function uncheckedClaimBlocksApproval(c) {
  return isNumericClaim(c) || (!NUMERIC_TYPES.has(c.type) && !REVIEW_TYPES.has(c.type));
}

function evidenceTexts(ref) {
  return ref.text_ranges ? ref.text_ranges.map(([start, end]) => ref.text.slice(start, end)) : [ref.text];
}

function parseJson(value) {
  if (Array.isArray(value)) return value;
  const text = String(typeof value === 'string' ? value : value?.text || '').trim();
  const start = text.indexOf('[');
  if (start < 0) return JSON.parse(text);
  // 文字列内の角括弧やエスケープを数えず、最初の配列の対応する終端まで読む。
  let depth = 0, quoted = false, escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === '[') depth++;
    else if (ch === ']' && --depth === 0) return JSON.parse(text.slice(start, i + 1));
  }
  return JSON.parse(text.slice(start));
}

function normalizedQuote(text) {
  // 互換文字（①→1等）は別の意味を持つため、文字幅と空白だけを揃える。
  return String(text || '').replace(/[！-～]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[｡-ﾟ]+/g, s => s.normalize('NFKC')).replace(/\s+/g, '');
}

/** 数字専用の正規化。NUL は数・日付・分数・「割」の列挙の意味を持たない区切り。 */
function normalizedNumberText(text, positions) {
  const source = String(text || '');
  const gaps = /(?<=[0-9０-９〇零一二三四五六七八九十百千万億%％])\s+(?=[0-9０-９〇零一二三四五六七八九十百千])/g;
  // 「５ 千万円」「800 千円」は一つの金額。漢数字の列挙や「法令184 十九」には広げない。
  const amountGap = (at, length) => /[0-9０-９]/.test(source[at - 1]) &&
    /^[十百千][〇零一二三四五六七八九十百千]*[万億円]/.test(source.slice(at + length));
  if (!positions) return normalizedQuote(source.replace(gaps, (gap, at) => amountGap(at, gap.length) ? gap : '\u0000'));
  let normalized = '', cursor = 0;
  const append = (part, start, end) => {
    normalized += part;
    for (let i = 0; i < part.length; i++) positions.push([start, end]);
  };
  const appendRange = (start, end) => {
    for (const m of source.slice(start, end).matchAll(/[｡-ﾟ][ﾞﾟ]?|[\s\S]/gu)) {
      append(normalizedQuote(m[0]), start + m.index, start + m.index + m[0].length);
    }
  };
  for (const m of source.matchAll(gaps)) {
    if (amountGap(m.index, m[0].length)) continue;
    appendRange(cursor, m.index);
    append('\u0000', m.index, m.index + m[0].length);
    cursor = m.index + m[0].length;
  }
  appendRange(cursor, source.length);
  return normalized;
}

// 数字の確認だけで、根拠自身のタックスアンサー番号を除く。番号の主張は従来どおり。
function ownTaxAnswerCitations(text, ref) {
  if (ref?.kind !== 'taxanswer' || !/^\d{4}$/.test(String(ref.no))) return [];
  return [...text.matchAll(/(?:No\.?|タックスアンサー(?:No\.?)?|TA)(\d{4})(?!\d)/gi)].filter(m => m[1] === String(ref.no));
}
function numberCheckText(text, ref) {
  let normalized = normalizedNumberText(text);
  for (const m of ownTaxAnswerCitations(normalized, ref).reverse()) normalized = normalized.slice(0, m.index) + normalized.slice(m.index + m[0].length);
  return normalized;
}
function numberCheckClaim(claim, ref) {
  return claim.type === '番号' ? claim : { ...claim, claim: numberCheckText(claim.claim, ref), sentence: numberCheckText(claim.sentence, ref) };
}
function withoutAsOfDates(text) {
  const digits = '[0-9〇零一二三四五六七八九十百千]+';
  return text.replace(new RegExp(`(?:(?:令和|平成|昭和|大正|明治)(?:元|${digits})|[0-9]{4})年(?:${digits}月(?:${digits}日)?)?現在(?:法令等)?`, 'g'), '');
}

/** 年だけの日付は同じ文の同じ元号・年の年月日だけで補い、基準日からは補わない。 */
function numbersInSentence(numbers, sentence) {
  const present = normalizedNumbers(sentence);
  const dates = normalizedNumbers(withoutAsOfDates(normalizedNumberText(sentence)));
  return numbers.every(n => present.includes(n) || (typeof n === 'string' && /^日付:[^-]+$/.test(n) && dates.some(d => d?.startsWith(n + '-'))));
}

/** 年だけの要約を同じ文の具体的な日付へ広げ、保持・除去する数字と本文の表記を対応付ける。 */
function expandYearDates(numbers, sentence) {
  const dates = normalizedNumbers(withoutAsOfDates(normalizedNumberText(sentence)));
  return [...new Set(numbers.flatMap(n => typeof n === 'string' && /^日付:[^-]+$/.test(n)
    ? [n, ...dates.filter(d => d?.startsWith(n + '-'))] : [n]))];
}

// 元の表記と位置を保持する。数字の読み方自体は normalizedNumbers に共通化する。
function supportedNumberForms(text, ref, supported) {
  const positions = [];
  const normalized = normalizedNumberText(text, positions);
  const forms = [], citations = ownTaxAnswerCitations(normalized, ref);
  normalizedNumbers(normalized, undefined, forms);
  const expanded = expandYearDates(supported, text);
  return [...new Set(forms.filter(f => expanded.includes(f.number) &&
    !citations.some(m => f.start >= m.index && f.end <= m.index + m[0].length)).map(f =>
    text.slice(positions[f.start][0], positions[f.end - 1][1])).filter(form => {
      const numbers = normalizedNumbers(form);
      return numbers.length && numbers.every(n => expanded.includes(n));
    }))];
}

function partialQuoteNumbers(claim, grounded, ref) {
  const checked = numberCheckClaim(claim, ref);
  const summary = normalizedNumbers(checked.claim);
  const sentence = normalizedNumbers(checked.sentence);
  if (!numbersInSentence(summary, checked.sentence) || evidenceTexts(ref).some(text => normalizedNumbers(text).includes(null))) return null;
  const numbers = summary.length ? summary : sentence;
  if (!numbers.length || numbers.includes(null)) return null;
  const sums = [];
  const supported = numbers.filter(n => quoteSupportsNumbers([n], grounded, ref, claim, sums));
  const missing = numbers.filter(n => !supported.includes(n));
  if (!supported.length || !missing.length) return null;
  return { forms: supportedNumberForms(claim.sentence, ref, supported), ...(sums.length ? { sum_support: sums } : {}) };
}

function isScenarioAmount(c) {
  return c.type === '金額' && /想定|設例/.test(`${c.heading} ${c.sentence}`) &&
    !/控除|税額|上限|限度|非課税|基礎|税率|制度/.test(c.sentence);
}

function tableCells(row) {
  if (!row.startsWith('|')) return null;
  return row.slice(1).replace(/\|\s*$/, '').split('|');
}

/** 空行や文章を越えず、区切り行の直前の見出しを同じ表のデータ行だけへ渡す。 */
function tableClaimContext(body, units) {
  const headers = new Map(), structural = new Set();
  const byStart = new Map(units.map(u => [u.start, u]));
  const separator = row => /^\|(?:\s*:?-+:?\s*\|)+\s*$/.test(row);
  let offset = 0, previous = null, header = '';
  for (const line of body.split('\n')) {
    const unit = byStart.get(offset + line.length - line.trimStart().length);
    const row = line.trim();
    if (!row.startsWith('|')) header = '';
    else if (separator(row)) {
      header = previous?.text.startsWith('|') && !separator(previous.text) ? previous.text : '';
      if (header) structural.add(previous.s);
      if (unit) structural.add(unit.s);
    } else if (header && unit) headers.set(unit.s, header);
    previous = unit;
    offset += line.length + 1;
  }
  return { headers, structural };
}

async function extractClaims(body, callLLM, options = {}) {
  const units = splitUnits(body);
  if (!units.length) return { claims: [], dropped: 0, discarded: 0, droppedClaims: [], discardedClaims: [] };
  const tableContext = tableClaimContext(body, units);
  const enhanced = writerRefs(options).length > 0;
  const read = async rows => {
    const request = { task: 'extract', maxTokens: 8000,
    system: '記事本文から税務の事実を述べた文を漏れなく抜き出してください。出力は JSON 配列だけです。要件・金額・割合・期限・適用年・手続・番号・判定を対象にします。type は次の8語のどれか1語をそのまま書いてください: 要件・金額・割合・期限・適用年・手続・番号・判定。要件は対象・条件、期限は保存期間を含む、手続は届出・申請・選択、番号は条文・通達・タックスアンサーのことです。s は主張を述べた本文の文の番号、subject は制度名・論点名（かっこの補足を付けない）、claim は主張の1文要約です。claim は60文字以内にしてください。想定と明示された設例の金額は対象外です。ただし設例中でも税率・控除額など制度の数値は対象です。制度を説明する文には、期限を書いていなくても要件や判定の主張を作り、期限の書き漏れを判定できるようにしてください。番号だけの引用も対象です。形は [{s,type,subject,claim}] です。',
    user: renderUnits(rows),
    };
    if (enhanced) request.system += '\n' + CALCULATED_CLAIM_RULE + '\n' + MISCONCEPTION_EXTRACT_RULE;
    return parseJson(await callLLM(request));
  };
  let data;
  try { data = await read(units); }
  catch (error) {
    if (!(error instanceof SyntaxError) || options[EXTRACT_RETRIED]) throw error;
    const boundaries = units.filter(u => u.heading && u.start > 0).map(u => u.start);
    if (!boundaries.length) throw error;
    const at = boundaries.reduce((best, next) => Math.abs(next - body.length / 2) < Math.abs(best - body.length / 2) ? next : best);
    data = [];
    let retryError;
    // 各半分を一度だけ再抽出する。片方の失敗を隠して部分的な結果を通さない。
    for (const rowsHalf of [units.filter(u => u.start < at), units.filter(u => u.start >= at)]) {
      try {
        const rows = await read(rowsHalf);
        if (!Array.isArray(rows)) throw new Error('主張一覧が不正です');
        data.push(...rows);
      } catch (err) { retryError ||= err; }
    }
    if (retryError) throw retryError;
  }
  if (!Array.isArray(data)) throw new Error('主張一覧が不正です');
  const seen = new Set();
  const discardedClaims = [];
  const valid = [];
  let calculatedSkipped = 0;
  const fields = c => ({ ...Object.fromEntries(['sentence', 'heading', 'type', 'subject', 'claim'].map(key => [key, typeof c?.[key] === 'string' ? c[key] : ''])),
    ...(typeof c?.type_label === 'string' ? { type_label: c.type_label } : {}), ...(Number.isInteger(c?.s) ? { s: c.s } : {}) });
  for (const original of data) {
    const label = typeof original?.type === 'string' ? original.type.trim()
      .replace(/[！-～]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0)).replace(/[｡-ﾟ]+/g, text => text.normalize('NFKC')) : '';
    const type = TYPES.includes(label) ? label : TYPE_ALIASES.get(label);
    const c = { ...original, type: type || original?.type };
    // 元の名前は LLM の別フィールドではなく、実際に読み替えた type から記録する。
    delete c.type_label;
    if (type && type !== original.type) c.type_label = original.type;
    const number = unitNumber(c?.s);
    let unit = number ? units[number - 1] || null : null;
    // 表の見出し・区切りを指した要件等は、別の行の主張へ移して重複にしない。
    if (unit && REVIEW_TYPES.has(c.type) && tableContext.structural.has(unit.s)) unit = null;
    if (unit) {
      const near = units.filter(u => !u.heading && Math.abs(u.s - unit.s) <= 2);
      const numbers = normalizedNumbers(c.claim);
      const contains = u => numbersInSentence(numbers, u.text);
      if (isNumericClaim({ ...c, sentence: c.claim }) && numbers.length) {
        // 読めない割合が同じ原文にある場合は抽出し、後段の歯止めで止める。
        if (unit.heading || !contains(unit)) { const matches = near.filter(contains); unit = matches.length === 1 ? matches[0] : null; }
      } else {
        const words = [...tokenizeForMatcher(c.claim || '')];
        const overlap = u => {
          const count = text => words.filter(w => normalizedQuote(text).toLowerCase().includes(w)).length;
          if (!REVIEW_TYPES.has(c.type)) return count(u.text);
          if (tableContext.structural.has(u.s)) return 0;
          const header = tableContext.headers.get(u.s);
          // 表のデータ行では行の語が合っても全数字が必要。数字の無い主張には見出しを足さない。
          if (header && numbers.length && !contains(u)) return 0;
          return count(header && numbers.length ? header + ' ' + u.text : u.text);
        };
        if (unit.heading || !overlap(unit)) {
          const best = near.filter(contains).map(u => ({ u, score: overlap(u) }))
            .sort((a, b) => b.score - a.score || a.u.s - b.u.s).find(p => p.score);
          unit = best?.u || null;
        }
      }
    }
    const sentence = unit?.text || '';
    const heading = unit ? units.filter(u => u.heading && u.s < unit.s).at(-1)?.text.replace(/^\s*#{1,6}\s+/, '') || '' : '';
    const resolved = { ...c, sentence, heading, s: unit?.s };
    if (unit && isScenarioAmount(resolved)) continue;
    if (unit && enhanced && isCalculatedClaim(resolved)) { calculatedSkipped++; continue; }
    if (!sentence || !TYPES.includes(c.type) || typeof c.subject !== 'string' || !c.subject.trim() || typeof c.claim !== 'string') {
      const pointed = number ? units[number - 1] : null;
      discardedClaims.push({ ...fields({ ...c, sentence: sentence || (typeof c?.claim === 'string' ? c.claim : '') }),
        status: sentence ? '主張の形式が不正' : '本文に見つからない', ...(pointed ? { pointed_sentence: pointed.text } : {}) });
      continue;
    }
    const key = claimKey(resolved);
    if (seen.has(key)) continue;
    seen.add(key); valid.push(resolved);
  }
  if (enhanced && !options[EXTRACT_RETRIED]) {
    const targets = [...new Set(discardedClaims.filter(c => c.status === '主張の形式が不正').map(c => c.s))];
    // 同じ文は一度だけ。最大10文ずつ・3回で、失敗分と上限の外は未照合のまま残す。
    for (let i = 0; i < Math.min(targets.length, 30); i += 10) {
      const numbers = new Set(targets.slice(i, i + 10));
      const selected = units.filter(u => !u.heading && numbers.has(u.s));
      if (!selected.length) continue;
      try {
        const retry = await extractClaims(body, async request => {
          const rows = parseJson(await callLLM({ ...request, task: 'retry_extract', immediate: true, user: renderUnits(selected) }));
          if (!Array.isArray(rows)) throw new Error('主張一覧が不正です');
          return rows.filter(c => numbers.has(unitNumber(c?.s)));
        }, { ...options, [EXTRACT_RETRIED]: true });
        const recovered = [...retry.claims, ...retry.droppedClaims].filter(c => numbers.has(c.s));
        for (let j = discardedClaims.length - 1; j >= 0; j--) {
          const c = discardedClaims[j], own = recovered.filter(r => r.s === c.s);
          if (!numbers.has(c.s) || c.status !== '主張の形式が不正' || !own.length) continue;
          const needed = normalizedNumbers(c.claim), found = own.flatMap(r => normalizedNumbers(r.claim));
          // 文全体の数字ではなく、拾い直した要約に実際に含まれる数字だけで回復を確かめる。
          if (!needed.includes(null) && needed.every(n => found.includes(n))) discardedClaims.splice(j, 1);
        }
        calculatedSkipped += retry.calculated_skipped || 0;
        for (const { id, status, ...c } of recovered) if (!seen.has(claimKey(c))) { seen.add(claimKey(c)); valid.push(c); }
      } catch (_) { /* 抜き出し直せない主張は、元の未照合として残す。 */ }
    }
  }
  const max = positiveLimit(options.maxClaims, 40);
  const maxNumeric = positiveLimit(options.maxNumericClaims, 120);
  const numericCount = valid.filter(isNumericClaim).length;
  let numeric = 0, review = 0;
  const chosen = numericCount > maxNumeric || valid.length - numericCount > max
    ? [...valid].sort((a, b) => TYPES.indexOf(a.type) - TYPES.indexOf(b.type)).filter(c => isNumericClaim(c) ? numeric++ < maxNumeric : review++ < max)
    : valid;
  const kept = new Set(chosen);
  const droppedClaims = valid.filter(c => !kept.has(c)).map(c => ({ ...fields(c), status: '上限で未照合' }));
  return { claims: chosen.map((c, i) => ({ id: `c${i + 1}`, ...fields(c) })),
    dropped: droppedClaims.length, discarded: discardedClaims.length, droppedClaims, discardedClaims,
    ...(enhanced ? { calculated_skipped: calculatedSkipped } : {}) };
}

// 同じ文・種類・制度名でも、要約の数字が違えば別の主張（例: 48万円 と 2,400万円）。
// 数字を見ずにまとめると、2 つ目の数字が照合されないまま消えて止まらない。
function claimKey(c) {
  return `${c.sentence}:${c.type}:${c.subject}:${JSON.stringify([...new Set(normalizedNumbers(c.claim).map(String))].sort())}`;
}

// 照合の作り（抜き出しの重複除去・判定の指示文など）を変えたら上げる。版の違う記録は差し戻しで使い回さない。
const LOGIC_VERSION = 'plan2-s12';

const AI_SUPPORTED_NUMBERS_REVIEW = 'AI は裏付けあり（数字は機械で確かめられなかった）';
const AI_CONTRADICTION_REVIEW = 'AI は食い違いと答えた（確かめで採らなかった）';
const REVERTED_FIX_REVIEW = '自動修正を元の文に戻した（修正案を確かめる）';
// quoteExists が偽のときに付く理由。引用が資料の原文に無いことを画面で断る。
const QUOTE_NOT_IN_SOURCE_REASON = '引用が資料に無い';

function aiRejectedContradiction(c) {
  return c.status === '資料なし' && ['食い違い', '期限の書き漏れ'].includes(c.rejected_answer?.status);
}

function aiSupportedUnverifiedNumbers(c) {
  return c.status === '資料なし' && c.reject_reason === '引用が短い・数字が引用の近くに無い' &&
    c.rejected_answer?.status === '裏付けあり' && ['金額', '割合', '期限', '適用年'].includes(c.type) &&
    isNumericClaim(c) && !c.invalid_ratio && !['食い違い', '期限の書き漏れ'].includes(c.stage_a_status) &&
    !['食い違い', '期限の書き漏れ', '資料なし'].includes(c.retry_status);
}

// 同じ制度の 2 件目の期限の書き漏れは、根拠を確かめていないので自動で直さず、止めて人が確かめる。
const NO_REPAIR_REASONS = new Set(['同じ制度の期限の書き漏れは記録済み']);

function blockingFinding(c) {
  return !c.correct_requires_review && c.status !== '裏付けあり' && !(c.status === '資料なし' && (REVIEW_TYPES.has(c.type) || (NUMERIC_TYPES.has(c.type) && !isNumericClaim(c))));
}

// 候補外の兄弟制度から数字や修正内容を持ち込まない。
function canUseOutsideEvidence(claim, status) {
  return status === '裏付けあり' && REVIEW_TYPES.has(claim.type);
}

function writerRefs(options) {
  const ids = writerMaterials(options);
  return ids.length ? options.resolvedWriterMaterials || resolveWriterMaterials(ids) : [];
}

/** 候補外の緩和は、解決できた書き手の資料かつ制度の関連がある原文だけ。 */
function canUseWriterEvidence(claim, status, ref, refs) {
  if (!ref || isNumericClaim(claim) || !['裏付けあり', '食い違い', '期限の書き漏れ'].includes(status)) return false;
  const own = refs.find(e => e.id === ref.id || (materialId(e) && materialId(e) === materialId(ref)));
  if (!own || own.kind === 'change') return false;
  const text = own.kind === 'taxanswer' ? own.text.split('関連リンク')[0] : own.text;
  return [1, 3].includes(require('./article-plan').relevantMaterial(claim.subject, own, text).condition);
}

const CALCULATED_CLAIM_RULE = '「試算」「計算例」と明記した見出し・表・文の中で、資料の数字から計算した結果の金額のうち、要約に計算式（×・÷・＝・=）があるものだけを主張から外す。割合・期限・適用年・番号は外さない。計算に使った制度の数字（税率・控除額・みなし仕入率など）は主張にする。';
const MISCONCEPTION_EXTRACT_RULE = '「よくある誤解」「NG例」「〜と考えるのは誤り」のように、誤りの例として書かれた文は、その文が伝えたい正しい内容（例: 「〜にはならない」）をclaimにする。';
const MISCONCEPTION_CONTEXT_RULE = '記事の文が誤りの例（『よくある誤解』『NG例』『〜と考えるのは誤り』など）として書かれている場合は、その文の主張は「その考えは誤り」である。直前の見出しと前後の文を踏まえて判断する。';
function isCalculatedClaim(c) {
  return c.type === '金額' && /試算|計算例/.test(`${c.heading} ${c.sentence}`) && /[×÷＝=]/.test(c.claim);
}

const CONDITION_SYSTEM = '記事の文が、根拠の文と同じ条件を述べているかを確かめます。記事の文に書かれた条件（誰が・誰に・年齢・続柄・「かつ」と「または」・日付や期限・金額・回数・場所）を1つずつ挙げ、根拠の文での書き方と比べてください。言い換えは一致としてよい。ただし、対象が広がる・狭まる、「かつ」と「または」の取り違え、対象者や条件の追加・欠落、日付・期限・金額の違いは不一致です。根拠の文に書かれていない条件は記載なしです。記事の文が根拠の文の条件の一部だけを書いていて、書いた部分が正しいなら一致です（書いていない条件があるだけでは不一致にしない）。ただし、書いていない条件のせいで記事の文が誤った意味になる場合（例: 「AかつB」が要件なのに「Aなら対象」と書く）は不一致です。不一致のときは correct に、根拠の文に合わせて記事の文を直した文（記事の文と同じ形・長さ）を書いてください。出力はJSONだけ: {"conditions":[{"article":"記事の条件","source":"根拠での書き方","match":"一致|不一致|記載なし"}],"verdict":"一致|不一致|記載なし","correct":"不一致のときだけ"}';

// 直した後の本文と、題名・要約・本文の他の箇所との食い違いを探す（B）。
const CONSISTENCY_SYSTEM = `記事の一部の文を、資料に合わせて直しました。corrections の before が直す前の文、after が直した後の文、correct が資料に基づく正しい内容です。
記事の題名（title）・要約（summary）・本文（body。[番号] 付き、見出しを含む）の中から、直した後の内容と矛盾する記述を全部挙げてください。
矛盾する記述とは、直す前の誤った内容を前提にしている記述、直す前の誤った内容を言い換えて繰り返している記述、直した後の内容と同時には成り立たない記述です。
直した文（after）そのものは挙げない。矛盾しない記述や、詳しさが違うだけの記述は挙げない。記憶で補わず、corrections の correct と after だけを基準にする。
出力は JSON 配列だけです: [{"where":"title" または "summary" または本文の番号,"text":"該当する記述を元の文字のまま","correction":"直しの id","reason":"何が矛盾するか（1文）","suggestion":"直した内容に合わせた書き方の例（1文）"}]
無ければ [] を出力してください。`;

function sentenceContext(body, sentence) {
  const units = splitUnits(body), at = units.findIndex(u => !u.heading && u.text === sentence);
  const previous = units.slice(0, at), next = units.slice(at + 1);
  return { heading: previous.filter(u => u.heading).at(-1)?.text.replace(/^\s*#{1,6}\s+/, '') || '',
    prev: previous.filter(u => !u.heading).at(-1)?.text || '', next: next.find(u => !u.heading)?.text || '' };
}

function normalizedCondition(value) {
  // 小数点・正負の符号は条件の数字の一部なので、句読点として消さない。
  return normalizedClaim(value).replace(/(?<=\d),(?=\d{3}(?:\D|$))/g, '')
    .replace(/[、。!?「」『』（）()]/g, '').replace(/(?<!\d)[.,]|[.,](?!\d)/g, '');
}

function substantiveCondition(row) {
  const meaning = value => normalizedCondition(value).replace(/直接|原則|など/g, '');
  if (meaning(row.article) === meaning(row.source)) return false;
  return row.match === '不一致' && /対象|贈与者|受贈者|相続人|法人|個人|事業者|申請者|納税者|従業員|役員|本人|歳|年齢|子|孫|父母|祖父母|配偶者|続柄|直系|卑属|尊属|かつ|または|及び|又は|年|月|日|期限|金額|円|万円|回|場所|居住|住所|住宅|土地|都|道|府|県|市|区|町|村|国内|国外|海外|税務署|以上|以下|未満|超|でき|出来|戻れ|ません|ない|届出|申請|承認|申告者|要件/.test(`${row.article} ${row.source}`);
}

function canFinalizeStageA(claim, candidates) {
  const ref = claim.evidence.find(e => e.id === claim.evidence_id);
  if (!ref) return false;
  if (ref.id === candidates[0]?.id) return true;
  const relevance = e => require('./article-plan').relevantMaterial(claim.subject, e,
    e.kind === 'taxanswer' ? (e.text || '').split('関連リンク')[0] : e.text || '').condition;
  const match = relevance(ref);
  // 一般的な制度名が兄弟ページの題名にも当たる条件3は、一意に結びつく場合だけ採る。
  return match === 1 || (match === 3 && !candidates.some(e => e.id !== ref.id && [1, 3].includes(relevance(e))));
}

function sentenceWords(claim) {
  const subject = tokenizeForMatcher(claim.subject || '');
  return [...tokenizeForMatcher(claim.sentence)].filter(word => !subject.has(word));
}

function unrelatedCorrect(claim, correct) {
  const words = sentenceWords(claim), after = tokenizeForMatcher(correct);
  return words.length > 0 && words.filter(word => after.has(word)).length < words.length * 0.3;
}

async function checkConditions(claims, call, addReviewItem, options, body, stage, evidence) {
  const items = claims.filter(c => c.status === '裏付けあり' && REVIEW_TYPES.has(c.type));
  for (let i = 0; i < items.length; i += 4) await Promise.all(items.slice(i, i + 4).map(async c => {
    try {
      const ret = await call({ task: 'condition_check', immediate: true, maxTokens: 4000,
        system: CONDITION_SYSTEM + '\n「直接」「原則」「など」のような言い回しの有無や、より詳しい書き方への言い換えは一致とする。対象者・年齢・続柄・「かつ」と「または」・日付や期限・金額・回数・場所に加え、肯定と否定・範囲の向き・届出と申請や承認の違い、誤った意味になる要件の欠落も不一致とする。\n' + MISCONCEPTION_CONTEXT_RULE,
        user: JSON.stringify({ article: c.sentence, source: c.quote, ...sentenceContext(body, c.sentence) }) });
      const text = String(typeof ret === 'string' ? ret : ret?.text || '').trim();
      const data = ret?.verdict ? ret : JSON.parse(text.match(/```(?:json)?\s*([\s\S]*?)```/)?.[1] || text);
      if (!['一致', '不一致', '記載なし'].includes(data?.verdict) || !Array.isArray(data.conditions)) throw new Error('条件確認の形が不正');
      c.condition_check = { verdict: data.verdict, conditions: data.conditions.slice(0, 12).map(row => ({
        article: String(row.article || '').slice(0, 160), source: String(row.source || '').slice(0, 160),
        match: ['一致', '不一致', '記載なし'].includes(row.match) ? row.match : '記載なし',
      })) };
      if (data.verdict !== '不一致') return;
      const correct = typeof data.correct === 'string' ? data.correct.trim() : '';
      if (!c.condition_check.conditions.some(substantiveCondition) || normalizedCondition(correct) === normalizedCondition(c.sentence)) {
        addReviewItem({ ...c, status: '条件の違いを要確認' }); return;
      }
      const ref = c.evidence.find(e => e.id === c.evidence_id);
      const numbers = normalizedNumbers(numberCheckText(correct, ref));
      const allowed = (!c.evidence_outside_candidates || canUseWriterEvidence(c, '食い違い', ref, writerRefs(options))) &&
        (stage !== 'A' || canFinalizeStageA(c, evidence[c.id]));
      if (correct && unrelatedCorrect(c, correct)) { addReviewItem({ ...c, status: '条件の違いを要確認', correct }); return; }
      if (allowed && correct && !numbers.includes(null) && (!numbers.length || quoteSupportsNumbers(numbers, c, ref))) {
        c.status = '食い違い'; c.correct = correct; c.condition_mismatch = true;
      } else addReviewItem({ ...c, status: '条件の違いを要確認' });
    } catch (_) { c.condition_check = { verdict: '確認できません', conditions: [] }; }
  }));
}

/** 修正で変えていない数字だけの新たな資料なしは、その修正の失敗とは数えない。 */
function unchangedNumericClaim(finding, claim, replacement, originals) {
  if (claim.status !== '資料なし' || !NUMERIC_TYPES.has(claim.type)) return false;
  if (!normalizedClaim(claim.sentence) || !normalizedClaim(replacement).includes(normalizedClaim(claim.sentence))) return false;
  const numbers = normalizedNumbers(claim.claim), before = normalizedNumbers(finding.sentence), after = normalizedNumbers(replacement);
  if (!numbers.length || numbers.includes(null) || !numbers.every(n => before.includes(n) && after.includes(n))) return false;
  const prior = originals.filter(c => c.type === claim.type && c.subject === claim.subject &&
    JSON.stringify(normalizedNumbers(c.claim)) === JSON.stringify(numbers));
  return !prior.length || prior.every(c => c.status === '裏付けあり');
}

function sourceDate(version) {
  const s = String(version || '');
  const era = s.match(/(令和|平成)(元|\d+)年(\d+)月(\d+)日/);
  if (era) return new Date(Date.UTC((era[1] === '令和' ? 2018 : 1988) + (era[2] === '元' ? 1 : Number(era[2])), Number(era[3]) - 1, Number(era[4])));
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return new Date(s.slice(0, 10));
  return null;
}

function quoteNotes(page, citations) {
  return (citations || []).map(cited => {
    const notes = [];
    let length = 0;
    const last = page.units.findIndex(u => u.end === cited.end);
    if (last < 0) return '';
    for (const unit of page.units.slice(last + 1)) {
      if (unit.segment !== page.units[last].segment) break;
      if (!/^(?:（注|\(注|※|（※|ただし|なお)/.test(unit.text.trimStart())) break;
      const nextLength = length + (notes.length ? 1 : 0) + unit.text.length;
      if (notes.length === 3 || nextLength > 600) break;
      notes.push(unit.text);
      length = nextLength;
    }
    return notes.join('\n');
  }).filter(Boolean).join('\n…\n');
}

async function judgeClaims(claims, evidence, body, callLLM, options = {}) {
  const ownWriter = writerRefs(options);
  const ownTally = ownWriter.length && !options[STAGE_TALLY];
  const results = new Map(), queued = [];
  const units = splitUnits(body);
  for (const c of claims) {
    const refs = evidence[c.id] || [];
    if (!refs.length) results.set(c.id, { id: c.id, sentence: c.sentence, heading: c.heading, type: c.type, subject: c.subject, claim: c.claim,
      ...(typeof c.type_label === 'string' ? { type_label: c.type_label } : {}),
      s: units.find(u => !u.heading && u.text === c.sentence)?.s,
      status: '資料なし', quote: '', correct: '', evidence: [], evidence_id: '' });
    else queued.push(c);
  }
  const stageTally = options[STAGE_TALLY] || (ownTally ? { answers: new Map(), deadlineSubjects: new Set() } : null);
  const deadlineSubjects = stageTally?.deadlineSubjects || new Set();
  const tally = { declared: 0, rejected: 0, missing: 0, total: 0, samples: [] };
  const instruction = `主張を添付した原文だけで照合してください。evidence の中の、各主張の evidence_ids の資料を優先して根拠にしてください。要件・判定・手続の主張で、evidence_ids の資料に根拠が無く、この資料表の別の資料に根拠があるときは、その資料の番号を evidence_id に書いてかまいません。金額・割合・期限・適用年・番号の主張は evidence_ids の資料だけを根拠にしてください。要件・判定・手続の主張は、根拠にする原文が、その結論そのもの（必要か不要か・対象か対象外か・できるかできないか・使うか使わないか）を述べているときだけ裏付けありにしてください。定義・計算方法・金額の表・別の制度や別の取引についての記述から推し量れるだけのときは資料なしにしてください。「〜には使わない」「〜は不要」「〜には当たらない」のような否定の主張は、原文がその否定を述べているか、原文が要件や対象を並べて挙げていて、その事項が含まれないことが原文だけで分かるときに限り、裏付けありにしてください。判断できなければ資料なしにする。記憶で補わない。括弧書き・ただし書きの対象を取り違えない。${LAW_SCOPE_RULE} 出力は [{id,status,evidence_id,basis,correct}] の形のJSON配列だけです（correct は食い違い・期限の書き漏れのときだけ、資料なしでは evidence_id・basis も書かない）。statusは裏付けあり／食い違い／資料なし／期限の書き漏れ。裏付けあり・食い違い・期限の書き漏れでは basis に根拠の文の番号（連続4つまで）を書き（金額・期限・割合・適用年・番号の主張は連続2つまで）、evidence_id にその資料の番号を書いてください。食い違いには correct に原文に基づく正しい内容を書く。制度の適用期限が原文にあるのに番号付きの本文のどこにも書かれていない場合、制度ごとに1件だけ期限の書き漏れとし、correctに期限を書いてください。設例の額を制度の上限と混同しないでください。その主張の数字・期間そのものが、原文で適用時期によって段階的に変わるのに、番号付きの本文のどこにも段階や対象の時期が書かれていない場合に限り、食い違いとし、correct に段階を書いてください。特定の年分の値として正しく書いている場合は裏付けありとしてください。主張が制度の控除額・上限額を「最高」「最大」「上限」などとして述べているのに、原文の注・ただし書きでは条件によって別の額（より高い額など）になると書かれていて、その文にも前後の文にもその条件と額が書かれていない場合は、食い違いとし、correct に条件と額を書いてください。数字の根拠が同じ資料の離れた2か所にあるときに限り、basis に範囲を2つまで "12-13,30" の形で書いてください。`;
  const example = '\n例: [{"id":"c1","status":"裏付けあり","evidence_id":3,"basis":"12-13"}]';
  const cache = options.pageCache;
  const batching = options.batch && !options.batch.disabled;
  let groups;
  if (!batching && cache?.groups?.length) {
    // 初回の固定部分をそのまま使い、不足するページだけを可変部分へ追加する。
    groups = cache.groups.map(g => ({ ...g, claims: [] }));
    for (const c of queued) {
      const own = new Set((evidence[c.id] || []).map(e => e.id));
      const group = [...groups].sort((a, b) => b.pack.pages.filter(p => own.has(p.id)).length - a.pack.pages.filter(p => own.has(p.id)).length)[0];
      group.claims.push(c);
    }
  } else {
    groups = pageGroups(queued, evidence, options)
      .map(g => ({ ...g, staticSystem: instruction + example + '\n\n' + g.pack.block }));
    if (cache && (!batching || !cache.groups)) cache.groups = groups;
  }
  const judgeBatch = async (batch, group, depth = 0) => {
    const known = new Set(group.pack.pages.map(p => p.id));
    const missing = Object.fromEntries(batch.map(c => [c.id, (evidence[c.id] || []).filter(e => !known.has(e.id))]));
    const extra = buildPages(batch, missing, options, group.pack.pages.length + 1);
    const pages = [...group.pack.pages, ...extra.pages];
    const byId = new Map(pages.map(p => [p.id, p]));
    const contained = (ref, page) => evidenceTexts(ref).every(text => {
      const required = ref.kind === 'taxanswer' && Number.isInteger(ref.text_start) ? text.slice(0, Math.max(0, page.source.length - ref.text_start)) : text;
      return !required || evidenceTexts(page.ref).some(part => normalizedQuote(part).includes(normalizedQuote(required)));
    });
    // 再照合の主張の抜粋が固定資料（キャッシュ）に無い、または追加で上限を超える場合は、
    // 根拠を削ったり照合を止めたりせず、その主張だけで資料を作り直して判定する（キャッシュは使わない）。
    const fits = group.pack.block.length + extra.block.length <= 100000 &&
      batch.every(c => (evidence[c.id] || []).every(ref => !known.has(ref.id) || contained(ref, byId.get(ref.id))));
    if (!fits) {
      if (group.fresh) throw new Error('判定の資料に主張の抜粋を収められません');
      for (const g of pageGroups(batch, evidence, options)) {
        await judgeBatch(g.claims, { ...g, fresh: true, staticSystem: instruction + example + '\n\n' + g.pack.block }, depth);
      }
      return;
    }
    let data;
    try {
      const ret = await callLLM({ task: 'judge', maxTokens: 16000, system: group.staticSystem, staticSystem: group.staticSystem,
        user: JSON.stringify({ today: (options.now || new Date()).toISOString().slice(0, 10), body: renderUnits(units),
          ...(extra.pages.length ? { evidence: extra.block } : {}),
          claims: batch.map(({ id, sentence, claim, type, subject }) => {
            const s = units.find(u => !u.heading && u.text === sentence)?.s;
            return { id, ...(s ? { s } : { sentence }), type, subject, claim,
              evidence_ids: (evidence[id] || []).map(e => byId.get(e.id).number) };
          }) }),
      });
      if (['max_tokens', 'length'].includes(ret?.stopReason) || ret?.stop_reason === 'max_tokens') throw new SyntaxError('判定の出力が上限に達しました');
      // 答えの形が想定と違うときに原因を追えるよう、先頭だけログに残す（公開資料に基づく判定で秘密情報は含まない）。
      if (!ownWriter.length && (options.provider || process.env.FACT_CHECK_PROVIDER) !== 'gateway') console.log(`[fact-check] 判定の出力（先頭）: ${String(typeof ret === 'string' ? ret : Array.isArray(ret) ? JSON.stringify(ret) : ret?.text || '').slice(0, 1500)}`);
      data = parseJson(ret);
    } catch (error) {
      if (!(error instanceof SyntaxError) || depth >= 3 || batch.length < 2) throw error;
      let retryError;
      const at = Math.ceil(batch.length / 2);
      for (const half of [batch.slice(0, at), batch.slice(at)]) {
        try { await judgeBatch(half, group, depth + 1); } catch (err) { retryError ||= err; }
      }
      if (retryError) throw retryError;
      return;
    }
    if (!Array.isArray(data)) throw new Error('判定結果が不正です');
    tally.total += batch.length;
    for (const c of batch) {
      const beforeTally = { ...tally, samples: tally.samples.length };
      const rows = data.filter(r => String(r?.id ?? '') === c.id);
      const r = rows.length === 1 ? rows[0] : null;
      let status = STATUSES.includes(r?.status) ? r.status : '資料なし';
      // 答えが無い・形が不正なものは資料なし。確認で落とした理由は記録に残す（全部落ちる不具合を見逃さないため）。
      let reason = !r ? (rows.length > 1 ? '同じ主張の答えが複数' : '答えが無い') : !STATUSES.includes(r.status) ? '状態が不正' : '';
      // correct は空の代わりに null で返ることがある。文字列でも空でもないものだけを不正とする。
      let correct = typeof r?.correct === 'string' ? r.correct : r?.correct == null ? '' : null;
      if (correct === null) { status = '資料なし'; reason ||= '正しい内容が文字列でない'; }
      const candidates = (evidence[c.id] || []).map(e => byId.get(e.id).ref);
      const evidenceNo = unitNumber(r?.evidence_id);
      const citedPage = evidenceNo ? pages.find(p => p.number === evidenceNo) : null;
      const inCandidates = citedPage && candidates.some(e => e.id === citedPage.id);
      const page = inCandidates || canUseOutsideEvidence(c, status) || canUseWriterEvidence(c, status, citedPage?.ref, ownWriter) ? citedPage : null;
      const ranges = basisRanges(r?.basis);
      // 2範囲では各範囲の上限を先に守る。単一範囲の3〜4文に対する従来の救済は維持する。
      const maxUnits = ranges?.length === 2 && NUMERIC_TYPES.has(c.type) ? 2 : 4;
      let citations = page && ranges?.map(basis => rangeText(page.source, page.units, basis, maxUnits));
      if (citations?.some(c => !c)) citations = null;
      const joinQuotes = parts => parts?.map(c => c.text).join('\n…\n') || '';
      let tooMany = NUMERIC_TYPES.has(c.type) && citations && ranges.some(basis => !rangeText(page.source, page.units, basis, 2));
      if (tooMany && status !== '資料なし') {
        // 各範囲を独立に連続1〜2文へ絞る。範囲間の隙間を引用へ取り込まない。
        const choices = citations.map(cited => {
          const selected = page.units.filter(u => u.start >= cited.start && u.end <= cited.end);
          const candidates = [];
          for (let i = 0; i < selected.length; i++) for (const length of [1, 2]) {
            if (i + length <= selected.length) candidates.push(rangeText(page.source, page.units, `${selected[i].s}-${selected[i + length - 1].s}`, 2));
          }
          return candidates.filter(Boolean);
        });
        const combinations = choices.length === 1 ? choices[0].map(c => [c]) : choices[0].flatMap(a => choices[1].map(b => [a, b]));
        const rescued = combinations.find(parts => {
          const grounded = { correct: correct ?? '', quote: joinQuotes(parts) };
          const checked = numberCheckClaim(c, page.ref);
          const numbers = normalizedNumbers(status === '裏付けあり' ? checked.claim : c.type === '番号' ? correct : numberCheckText(correct, page.ref));
          if (status === '裏付けあり' && !numbers.length) numbers.push(...normalizedNumbers(checked.sentence));
          return quoteExists(grounded.quote, page.ref) && sufficientQuote(c, grounded, page.ref, status) &&
            (numbers.length ? quoteSupportsNumbers(numbers, grounded, page.ref, status === '裏付けあり' ? c : null) : status !== '裏付けあり' || !isNumericClaim(checked));
        });
        if (rescued) { citations = rescued; tooMany = false; }
      }
      const quote = joinQuotes(citations);
      let supportedNumbers = null;
      const sumSupport = [];
      const ref = page?.ref;
      const grounded = { ...r, correct: correct ?? '', quote };
      if (status !== '資料なし') {
        const rejected = !evidenceNo ? '資料の番号が読めない' : !page ? '資料の番号がこの主張の候補でない' : !quote ? '根拠の文の番号が読めない・範囲外'
          : tooMany ? '数字の主張の根拠が2文を超える'
          : !quoteExists(quote, ref) ? QUOTE_NOT_IN_SOURCE_REASON
            : !sufficientQuote(c, grounded, ref, status, sumSupport) ? '引用が短い・数字が引用の近くに無い'
              : ['食い違い', '期限の書き漏れ'].includes(status) && !correct.trim() ? '正しい内容が空' : '';
        if (inCandidates && status === '裏付けあり' && ['金額', '割合', '期限', '適用年'].includes(c.type) && rejected === '引用が短い・数字が引用の近くに無い') {
          const partial = partialQuoteNumbers(c, grounded, ref);
          if (partial?.forms.length) { supportedNumbers = partial.forms; sumSupport.push(...(partial.sum_support || [])); }
        }
        if (rejected) { status = '資料なし'; reason = rejected; }
      }
      if (r && STATUSES.includes(r.status) && r.status !== '資料なし') {
        tally.declared++;
        if (status === '資料なし') { tally.rejected++; if (tally.samples.length < 3) tally.samples.push({ reason, row: r }); }
      } else if (!r) tally.missing++;
      // 同じ制度の期限の2件目は修正対象に加えない。
      if (status === '期限の書き漏れ') {
        if (deadlineSubjects.has(c.subject)) {
          status = '資料なし'; reason = '同じ制度の期限の書き漏れは記録済み';
        } else deadlineSubjects.add(c.subject);
      }
      // 記事の文と資料の境目（超・以上・以下・未満）が食い違うときだけ、裏付けありを食い違いにする。
      // 候補の外の資料の裏付けには当てない（食い違いは候補の外の資料では採らない今の決まりを保つ）。
      let boundary = null;
      if (status === '裏付けあり' && inCandidates) {
        boundary = boundaryMismatch(c.sentence, quote);
        if (boundary) { status = '食い違い'; correct = boundary.correct; }
      }
      // 提示済み資料でも、引用と数字などの確認を通った場合だけ候補末尾へ加える。
      const outsideCandidates = status !== '資料なし' && page && !inCandidates;
      if (outsideCandidates) candidates.push(page.ref);
      const date = ref && sourceDate(ref.law_version);
      const cutoff = new Date(options.now || new Date());
      cutoff.setUTCMonth(cutoff.getUTCMonth() - 18);
      const notes = ['食い違い', '期限の書き漏れ'].includes(status) ? quoteNotes(page, citations) : '';
      // 採らなかった AI の答えを、承認画面で読める形にする（表示のための欄だけ。行の状態は変えない）。
      const rejectedAnswer = reason && r && STATUSES.includes(r.status) && r.status !== '資料なし' ? (() => {
        const answer = { status: r.status, evidence: citedPage?.id || r.evidence_id,
          basis: String(r.basis ?? '').slice(0, 40), quote };
        const answerCorrect = ['食い違い', '期限の書き漏れ'].includes(r.status) && typeof correct === 'string'
          ? correct.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
        if (answerCorrect) answer.correct = answerCorrect;
        if (citedPage?.ref?.title) answer.title = citedPage.ref.title;
        if (citedPage?.ref?.url) answer.url = citedPage.ref.url;
        // 候補の外の資料でも、指した資料と basis から引用を作り、原文にあるときだけ残す。
        if (!answer.quote && citedPage && ranges) {
          const maxUnits = ranges.length === 2 && NUMERIC_TYPES.has(c.type) ? 2 : 4;
          const built = ranges.map(basis => rangeText(citedPage.source, citedPage.units, basis, maxUnits));
          const joined = built.every(Boolean) ? built.map(part => part.text).join('\n…\n') : '';
          if (joined && quoteExists(joined, citedPage.ref)) answer.quote = joined;
        }
        return answer;
      })() : null;
      // 数字の不足と区別し、採用した原文全体の不正な割合による却下は人への振り分けで緩めない。
      const invalidRatio = reason === '引用が短い・数字が引用の近くに無い' && ['金額', '割合', '期限', '適用年'].includes(c.type) &&
        [c.claim, c.sentence, ...evidenceTexts(ref)].some(text => normalizedNumbers(text).includes(null));
      results.set(c.id, { id: c.id, sentence: c.sentence, heading: c.heading, type: c.type, subject: c.subject, claim: c.claim,
        ...(typeof c.type_label === 'string' ? { type_label: c.type_label } : {}),
        s: units.find(u => !u.heading && u.text === c.sentence)?.s,
        status, quote: status === '資料なし' ? '' : quote, correct: status === '資料なし' ? '' : correct,
        ...(notes ? { quote_notes: notes } : {}),
        evidence: candidates, evidence_id: status === '資料なし' ? '' : ref.id,
        ...(outsideCandidates ? { evidence_outside_candidates: true } : {}),
        ...(supportedNumbers ? { supported_numbers: supportedNumbers } : {}),
        ...(sumSupport.length ? { sum_support: sumSupport } : {}),
        ...(reason ? { reject_reason: reason } : {}),
        ...(invalidRatio ? { invalid_ratio: true } : {}),
        ...(rejectedAnswer ? { rejected_answer: rejectedAnswer } : {}),
        ...(boundary ? { boundary_mismatch: boundary.items } : {}),
        ...(status === '裏付けあり' && date && date <= cutoff ? { warning: '注意: 根拠の基準日が古い' } : {}),
      });
      if (stageTally) stageTally.answers.set(c.id, { total: 1,
        declared: tally.declared - beforeTally.declared, rejected: tally.rejected - beforeTally.rejected,
        missing: tally.missing - beforeTally.missing, samples: tally.samples.slice(beforeTally.samples) });
    }
    if (ownWriter.length && !options[JUDGE_RETRIED]) {
      const eligible = new Set([QUOTE_NOT_IN_SOURCE_REASON, '引用が短い・数字が引用の近くに無い', '根拠の文の番号が読めない・範囲外', '数字の主張の根拠が2文を超える', '正しい内容が空']);
      const rejected = batch.filter(c => eligible.has(results.get(c.id)?.reject_reason) && results.get(c.id)?.rejected_answer);
      const pack = { pages, block: pages.map(p => p.block).join('\n\n') };
      for (let i = 0; i < rejected.length; i += 10) {
        const items = rejected.slice(i, i + 10);
        const previousTally = new Map(items.map(c => [c.id, stageTally.answers.get(c.id)]));
        const previousDeadlines = new Set(stageTally.deadlineSubjects);
        try {
          const retried = await judgeClaims(items, evidence, body, req => callLLM({ ...req, task: 'retry_judge', immediate: true,
            user: JSON.stringify({ ...JSON.parse(req.user), retry: items.map(c => ({ id: c.id, reason: results.get(c.id).reject_reason,
              answer: data.find(r => String(r?.id ?? '') === c.id) })),
              instruction: '前回の答えは示した理由のため採れませんでした。引用する文の番号と、correct の数字は引用の文にある数字だけで書き直してください。' }) }),
          { ...options, [JUDGE_RETRIED]: true, [STAGE_TALLY]: stageTally, batch: null,
            pageCache: { groups: [{ pack, staticSystem: instruction + example + '\n\n' + pack.block, claims: [] }] } });
          for (const c of retried) {
            if (c.status !== '資料なし') results.set(c.id, c);
            else {
              const retryStatus = ['食い違い', '期限の書き漏れ'].includes(c.rejected_answer?.status)
                ? c.rejected_answer.status : !c.reject_reason ? '資料なし' : '';
              if (retryStatus) {
                results.set(c.id, { ...results.get(c.id), retry_status: retryStatus });
              }
              stageTally.answers.set(c.id, previousTally.get(c.id));
            }
          }
        } catch (_) {
          for (const [id, row] of previousTally) stageTally.answers.set(id, row);
          stageTally.deadlineSubjects.clear();
          for (const subject of previousDeadlines) stageTally.deadlineSubjects.add(subject);
        } // 聞き直せなくても、元の資料なしとその歯止めを維持する。
      }
    }
  };
  for (const group of groups) if (group.claims.length) await judgeBatch(group.claims, group);
  // 段A/Bは採用した答えの合計で同じ歯止めを掛ける。従来経路はこの場で確かめる。
  if (!stageTally) checkTally(tally, options);
  else if (ownTally) checkTally(mergeTally(stageTally.answers), options);
  return claims.map(c => results.get(c.id)).filter(Boolean);
}

/** 本文の番号は、同じ文を裏付けたタックスアンサー自身の番号だけで補う。 */
function supportNumbersFromSiblings(claims) {
  const citation = /(?:No\.?|タックスアンサー(?:No\.?)?|TA)(\d{4})(?!\d)/gi;
  const subject = text => String(text || '').normalize('NFKC').replace(/\s+/g, '');
  const conflicts = new Set(['食い違い', '期限の書き漏れ']);
  return claims.map(c => {
    if (c.type !== '番号' || c.status !== '資料なし' || NO_REPAIR_REASONS.has(c.reject_reason) || !c.sentence) return c;
    if ((c.rejected_answer && c.rejected_answer.status !== '裏付けあり') || conflicts.has(c.stage_a_status) || conflicts.has(c.retry_status) || !subject(c.subject)) return c;
    const summary = normalizedQuote(c.claim);
    const numbers = [...new Set([...summary.matchAll(citation)].map(m => m[1]))];
    if (!numbers.length) return c;
    const sentence = normalizedQuote(c.sentence), sentenceNumbers = new Set();
    for (const m of sentence.matchAll(citation)) {
      sentenceNumbers.add(m[1]);
      const following = sentence.slice(m.index + m[0].length).match(/^(?:[・、,]\d{4}(?!\d))*/)[0];
      for (const no of following.match(/\d{4}/g) || []) sentenceNumbers.add(no);
    }
    if (numbers.length !== sentenceNumbers.size || numbers.some(no => !sentenceNumbers.has(no))) return c;
    const remainder = summary.replace(citation, '').replace(/国税庁|タックスアンサー/g, '');
    if (/[0-9〇零一二三四五六七八九十百千万億兆壱壹弐貳参參肆伍陸漆柒捌玖拾佰仟萬阡]/.test(remainder)) return c;
    const relevance = ref => require('./article-plan').relevantMaterial(c.subject, ref, (ref.text || '').split('関連リンク')[0]).condition;
    const relatedTaxAnswers = (c.evidence || []).filter(ref => ref.kind === 'taxanswer' && relevance(ref) > 0);
    const matches = numbers.map(no => {
      for (const sibling of claims) {
        if (sibling === c || sibling.sentence !== c.sentence || sibling.type === '番号' || sibling.status !== '裏付けあり' ||
            subject(sibling.subject) !== subject(c.subject) || sibling.evidence_outside_candidates === true) continue;
        const ref = (sibling.evidence || []).find(e => e.id === sibling.evidence_id && e.kind === 'taxanswer' && normalizedQuote(e.no) === no &&
          (c.evidence || []).some(candidate => candidate.id === e.id));
        if (ref) {
          const condition = relevance(ref);
          if (condition === 1 || (condition === 3 && relatedTaxAnswers.length === 1 && relevance(relatedTaxAnswers[0]) === 3 && relatedTaxAnswers[0].id === ref.id)) return { sibling, ref };
        }
      }
      return null;
    });
    if (matches.some(m => !m)) return c;
    const { sibling, ref } = matches[0];
    const { reject_reason, rejected_answer, ...supported } = c;
    return { ...supported, status: '裏付けあり', evidence_id: ref.id, quote: sibling.quote, correct: '',
      number_from_sibling: { id: sibling.id, sentence: sibling.sentence, type: sibling.type, subject: sibling.subject,
        previous_status: '資料なし', previous_reject_reason: reject_reason || '' } };
  });
}

function mergeTally(answers) {
  const tally = { declared: 0, rejected: 0, missing: 0, total: 0, samples: [] };
  for (const row of answers.values()) {
    for (const key of ['declared', 'rejected', 'missing', 'total']) tally[key] += row[key];
    tally.samples.push(...row.samples);
  }
  return tally;
}
function checkTally(tally, options = {}) {
  const judged = tally.declared + tally.missing;
  if ((tally.rejected >= 3 && tally.rejected * 2 >= tally.declared) || (tally.missing >= 3 && tally.missing * 2 >= tally.total)) {
    if ((options.provider || process.env.FACT_CHECK_PROVIDER) !== 'gateway') console.warn(`[fact-check] 確認で落とした答えの例: ${JSON.stringify(tally.samples).slice(0, 1500)}`);
    const error = new Error(`判定の答えの多くが確認を通りません（落とした ${tally.rejected}/${tally.declared}・答え無し ${tally.missing}/${judged}）`);
    error.diagnostic = error.message;
    throw error;
  }
}

function sentenceRows(body) {
  return splitUnits(String(body)).map(u => u.text);
}

// 元の誤りの文を探す文字列。終わりの句点だけを外す（N7）。
// 「〜出せますが、例外があります。」のように後ろに句を足した直しも「含む文」にするため。
function containmentNeedle(sentence) {
  return normalizedClaim(sentence).replace(/[。．.]$/, '');
}

// 置き換えの中で元の誤りの文を含む文が、再照合の行で全部「裏付けあり」か（N7）。
// 前に言葉を足しただけの直しは、元の誤りを含む文そのものが裏付けられたときだけ「直った」とする。
// 含む文が無ければ今までどおり通し、行が無い・裏付けありでない行があれば止める側に倒す。
function reconfirmedOriginal(replacement, sentence, rows) {
  const needle = containmentNeedle(sentence);
  if (!needle) return true;
  const containing = splitUnits(String(replacement)).filter(u => !u.heading).map(u => normalizedClaim(u.text)).filter(s => s.includes(needle));
  return containing.every(s => {
    const judged = rows.filter(r => normalizedClaim(r.sentence) === s);
    return judged.length > 0 && judged.every(r => r.status === '裏付けあり');
  });
}

function changedText(before, after) {
  const counts = new Map();
  for (const row of sentenceRows(before)) counts.set(row, (counts.get(row) || 0) + 1);
  const changed = [];
  let heading = '';
  for (const row of sentenceRows(after)) {
    if (/^\s*#{1,6}\s/.test(row)) heading = row.trim();
    const n = counts.get(row) || 0;
    if (n) counts.set(row, n - 1);
    else if (row.trim()) changed.push(`${heading}\n${row}`);
  }
  return changed.join('\n');
}

/** 見出しの階層と表の見出し行を含めて、差分の影響を節単位で追う。 */
function affectedClaims(before, after, previous, extracted) {
  const sections = text => {
    const rows = splitUnits(text), result = [{ heading: '', context: '', rows: [], headers: [] }], parents = [];
    for (const [i, row] of rows.entries()) {
      if (row.heading) {
        const level = row.text.match(/^\s*(#+)/)[1].length;
        parents.length = level; parents[level - 1] = row.text;
        result.push({ heading: row.text.replace(/^\s*#{1,6}\s+/, ''), context: parents.join('\n'), rows: [], headers: [] });
      }
      const section = result.at(-1);
      section.rows.push(row.text);
      if (/^\s*\|/.test(row.text) && /^\s*\|(?:\s*:?-+:?\s*\|)+\s*$/.test(rows[i + 1]?.text || '')) section.headers.push(row.text);
    }
    return result;
  };
  const oldSections = sections(before), newSections = sections(after), affected = new Set();
  for (let i = 0; i < Math.max(oldSections.length, newSections.length); i++) {
    if (oldSections.length !== newSections.length || oldSections[i]?.context !== newSections[i]?.context ||
        JSON.stringify(oldSections[i]?.headers) !== JSON.stringify(newSections[i]?.headers)) affected.add(i);
  }
  const remaining = new Map();
  for (const row of sentenceRows(after)) remaining.set(row, (remaining.get(row) || 0) + 1);
  const removedDates = [];
  for (const [i, section] of oldSections.entries()) for (const row of section.rows) {
    const n = remaining.get(row) || 0;
    if (n) remaining.set(row, n - 1);
    else if (normalizedNumbers(row).some(n => typeof n === 'string' && n.startsWith('日付:')) || /まで|までの間|以後/.test(row)) {
      affected.add(i); removedDates.push(row);
    }
  }
  const locations = (c, list) => {
    const exact = list.flatMap((s, i) => s.rows.includes(c.sentence) ? [i] : []);
    if (exact.length) return exact;
    const headings = list.flatMap((s, i) => s.heading === c.heading ? [i] : []);
    return headings.length ? headings : list.map((_, i) => i); // 位置が曖昧なら再判定する。
  };
  const inAffected = c => locations(c, oldSections).some(i => affected.has(i)) || locations(c, newSections).some(i => affected.has(i));
  // 直前の見出しの名前だけでなく、見出しの階層（例: 令和6年分 > 基礎控除 → 令和7年分 > 基礎控除）が変わった文も判定し直す。
  const contexts = (list, sentence) => list.filter(s => s.rows.includes(sentence)).map(s => s.context);
  const headingChanged = c => newSections.some(s => s.rows.includes(c.sentence) && s.heading !== c.heading) ||
    contexts(newSections, c.sentence).some(context => !contexts(oldSections, c.sentence).includes(context));
  const subjects = [...new Set([...extracted.map(c => c.subject), ...previous.filter(c =>
    !actualSentence(after, c.sentence) || inAffected(c) || headingChanged(c) || removedDates.some(row => subjectsOverlap(c.subject, row))).map(c => c.subject)])];
  return { subjects, needsJudge: c => inAffected(c) || headingChanged(c) || subjects.some(subject => subjectsOverlap(subject, c.subject)) };
}

function subjectsOverlap(a, b) {
  const words = tokenizeForMatcher(a), other = tokenizeForMatcher(b);
  return a === b || !words.size || !other.size || [...words].some(word => other.has(word));
}

/** 修正対象以外の原文が、同じ順番で残ることを確認する。 */
function preservesOtherText(before, after, findings) {
  const targets = new Set(findings.map(f => f.sentence));
  const intervals = splitUnits(before).filter(u => !u.heading && targets.has(u.text));
  const anchors = [];
  let at = 0;
  for (const interval of intervals) {
    if (interval.start > at) anchors.push(before.slice(at, interval.start));
    at = Math.max(at, interval.end);
  }
  anchors.push(before.slice(at));
  const normalized = after.replace(/\s+/g, ' ');
  let cursor = 0;
  for (const anchor of anchors) {
    const needle = anchor.replace(/\s+/g, ' ').trim();
    if (!needle) continue;
    const found = normalized.indexOf(needle, cursor);
    if (found < 0) return false;
    cursor = found + needle.length;
  }
  const headings = text => [...text.matchAll(/^#{1,6}\s+.+$/gm)].map(m => m[0]).join('\n');
  return headings(before) === headings(after);
}

/** 指示文と列の歯止めで、同じ保持・除去数字と行ごとの集約を使う。 */
function repairNumberGuards(findings) {
  const numberGuards = new Map(findings.filter(f => f.status === '資料なし').map(f => {
    const originalNumbers = normalizedNumbers(f.sentence);
    const keep = f.keep || [];
    const keepNumbers = expandYearDates([...keep.flatMap(c => normalizedNumbers(c.claim)), ...(f.supported_numbers || []).flatMap(n => normalizedNumbers(n))], f.sentence)
      .filter(n => originalNumbers.includes(n));
    const summaryNumbers = normalizedNumbers(f.claim);
    // 同じ文の食い違い・期限の直しが正しいとする数字は、その直しのために残してよい（S1）。
    // ただし、その数字を資料の文（quote・quote_notes・keep_numbers）で確かめられているものに限る（R18）。
    const siblingNumbers = findings
      .filter(g => g !== f && g.sentence === f.sentence && ['食い違い', '期限の書き漏れ'].includes(g.status))
      .flatMap(g => {
        const candidates = [g.correct || '', g.quote_notes || '', ...(g.keep_numbers || [])]
          .flatMap(text => expandYearDates(normalizedNumbers(text), text));
        const evidenceNumbers = [g.quote || '', g.quote_notes || ''].flatMap(text => expandYearDates(normalizedNumbers(text), text))
          .concat((g.keep_numbers || []).flatMap(text => expandYearDates(normalizedNumbers(text), text)));
        return candidates.filter(n => n !== null && evidenceNumbers.includes(n));
      });
    const removeNumbers = expandYearDates(f.supported_numbers && !summaryNumbers.length ? originalNumbers : summaryNumbers, f.sentence)
      .filter(n => originalNumbers.includes(n) && !keepNumbers.includes(n) && !siblingNumbers.includes(n));
    return [f, { originalNumbers, keepNumbers, siblingNumbers, removeNumbers }];
  }));
  const rowRemovals = new Map();
  for (const [f, guard] of numberGuards) if (tableCells(f.sentence)) {
    rowRemovals.set(f.sentence, [...new Set([...(rowRemovals.get(f.sentence) || []), ...guard.removeNumbers])]);
  }
  return { numberGuards, rowRemovals };
}

function repairInstructions(findings) {
  const { rowRemovals, numberGuards } = repairNumberGuards(findings);
  const sentenceCounts = new Map();
  for (const f of findings) sentenceCounts.set(f.sentence, (sentenceCounts.get(f.sentence) || 0) + 1);
  return findings.map(f => {
    const grouped = sentenceCounts.get(f.sentence) > 1;
    const sameSentenceIds = grouped ? findings.filter(g => g.sentence === f.sentence).map(g => g.id) : [];
    const siblingNumbers = numberGuards.get(f)?.siblingNumbers || [];
    const shared = grouped
      ? '。この文には same_sentence_ids の指摘が全部かかっています。全部の指摘を満たす1つの置き換えを作り、どの id にも同じ replacement を返す'
        + (f.status === '資料なし' && siblingNumbers.length ? '。同じ文の食い違い・期限の直し（correct）にある数字は、その直しのために残してよい。外すのは資料の無い部分だけ' : '')
      : '';
    return { ...f,
      ...(grouped ? { same_sentence_ids: sameSentenceIds } : {}),
      ...(f.supported_numbers ? { keep_numbers: f.supported_numbers } : {}),
      instruction: (f.status === '食い違い' ? '根拠の原文に合わせて、この文だけを直す。正しい内容は correct に従う。quote_notes に、条件によって別の額・要件になると書かれているときは、その条件と額も落とさずに書く。元の文が過去の年分を扱っていない限り、過去の年分の扱い（「令和元年以前は」など）は書かない。quote・quote_notes に例外（「〜の場合を除く」「ただし〜」など）や、別の判定のしかた・選択肢（「〜に代えて〜で判定することもできる」「いずれかを選べる」など）が書かれているときは、それを落とさずに書く' :
        f.status === '期限の書き漏れ' ? 'この制度の説明に、根拠の適用期限を1文で足す' :
          f.type === '番号' ? '資料が無い番号を消し、番号を推測せず内容だけにする' :
            '資料が無い具体的な要件・金額・割合・期限・適用年・手続・判定を外し、「詳しくは国税庁の〇〇で確認」程度の案内に置き換える。keep にある裏付けのある内容（数字を含む）は残し、資料が無い部分だけを外す' +
            (f.supported_numbers ? '。keep_numbers の数字は表記どおり残し、それ以外の資料の無い数字だけを外す' : '')) +
            (f.status === '資料なし' && rowRemovals.get(f.sentence)?.length ? '。表の行は、外す数字のある列だけを書き換え、他の列は元のまま残す' : '') + shared,
    };
  });
}

function correctionPairs(before, after, findings, replacements) {
  // 実際に採用した編集を唯一の対応にする。却下・空の編集は元の文のまま。
  if (replacements || findings.every(f => Object.hasOwn(f, 'after'))) {
    return new Map(findings.map(f => [f.sentence, replacements ? replacements.get(f.sentence) || f.sentence : f.after || f.sentence]));
  }
  const units = splitUnits(before);
  const targets = [...new Set(findings.map(f => f.sentence))].map(sentence => ({ sentence, at: units.find(u => !u.heading && u.text === sentence)?.start ?? -1 }))
    .filter(t => t.at >= 0).sort((a, b) => a.at - b.at);
  const pairs = new Map();
  let cursor = 0, previousEnd = 0;
  for (let i = 0; i < targets.length; i++) {
    const t = targets[i];
    const preceding = before.slice(previousEnd, t.at).trim();
    const precedingAt = preceding ? after.indexOf(preceding, cursor) : cursor;
    const start = precedingAt < 0 ? cursor : precedingAt + preceding.length;
    const end = t.at + t.sentence.length;
    const following = before.slice(end, targets[i + 1]?.at ?? before.length).trim();
    const nextUnit = splitUnits(after).find(u => u.start >= start && !u.heading);
    const followingAt = following ? after.indexOf(following, start) : targets[i + 1] ? nextUnit?.end ?? start : after.length;
    pairs.set(t.sentence, after.slice(start, followingAt < 0 ? after.length : followingAt).trim());
    cursor = followingAt < 0 ? start : followingAt;
    previousEnd = end;
  }
  return pairs;
}

async function repairBody(body, findings, callLLM, options = {}) {
  const enhanced = writerRefs(options).length > 0;
  const units = splitUnits(body);
  const corrections = repairInstructions(findings).map(({ id, sentence, heading, status, type, subject, correct, quote, quote_notes, instruction, keep = [], keep_numbers, earlier_fix }) => {
    const at = units.find(u => !u.heading && u.text === sentence)?.start ?? -1;
    const context = text => sentenceRows(text).map(s => s.trim()).filter(s => s && !/^#{1,6}\s/.test(s));
    return { id, sentence, heading, prev: context(body.slice(0, at)).at(-1) || '', next: context(body.slice(at + sentence.length))[0] || '',
      status, type, correct, quote, instruction: instruction + (enhanced && status === '食い違い' ? '。元の文の話題・役割（例・注意・手順など）は変えず、誤りの部分だけを直す' : '') +
        (earlier_fix ? '。earlier_fix は 1 回目の修正で直した点です。その正しい内容は保ったまま、correct の指摘に合わせて直す' : ''),
      keep, ...(quote_notes ? { quote_notes } : {}), ...(keep_numbers ? { keep_numbers } : {}), ...(earlier_fix ? { earlier_fix } : {}),
      ...(enhanced ? { subject, ...sentenceContext(body, sentence) } : {}) };
  });
  const ret = await callLLM({ task: 'repair', maxTokens: 8000,
    system: '指摘された文だけを最小限修正し、各文の置き換え後の文を [{id,replacement}] のJSON配列だけで出力してください。replacement は元の文の位置にそのまま入る（改行・見出しを含めない）。表の行は列の数を変えずに直し、期限を足すときは該当する列の中に書く。主題・構成・見出し・文体は変えず、他の文はそのまま残す。検討の過程・確認結果・修正方針の説明を本文に書かない。「差し戻しコメント」「論点別ルール」「該当箇所」などの語を本文に登場させない。本文は元の書き出しからそのまま始める。frontmatterやコードフェンスは出力しない。根拠に無いことを記憶で補わない。' + (enhanced ? '\n' + MISCONCEPTION_CONTEXT_RULE : ''),
    user: JSON.stringify({ corrections }),
  });
  let data;
  try { data = parseJson(ret); if (!Array.isArray(data)) throw new SyntaxError(); }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { body, accepted: false, reason: '修正のJSONを読めないため、元の本文を維持しました' };
  }
  const rejected = new Map(), replacements = new Map();
  const { numberGuards, rowRemovals } = repairNumberGuards(findings);
  for (const f of findings) {
    const rows = data.filter(r => r?.id === f.id);
    const replacement = typeof rows[0]?.replacement === 'string' ? rows[0].replacement.trim() : '';
    let reason = '';
    if (!units.some(u => !u.heading && u.text === f.sentence)) reason = '修正対象が本文の文に一致しません';
    else if (rows.length > 1) reason = '修正のidが重複しています';
    else if (!replacement) reason = '置き換え後の文が空です';
    else if (normalizedClaim(replacement) === normalizedClaim(f.sentence)) reason = '置き換え後の文が元の文と同じです';
    else if (/[\r\n]/.test(rows[0].replacement) || /(^|\s)#{1,6}\s/.test(replacement)) reason = '改行または見出しを含んでいます';
    else if (replacement.length > f.sentence.length * 3 && replacement.length > 200) reason = '置き換え後の文が長すぎます';
    else if (f.sentence.startsWith('|') && (replacement.match(/\|/g) || []).length !== (f.sentence.match(/\|/g) || []).length) reason = '表の列数が変わっています';
    if (!reason && enhanced && ['食い違い', '期限の書き漏れ'].includes(f.status)) {
      const before = sentenceWords(f), after = tokenizeForMatcher(replacement);
      if (before.filter(word => after.has(word)).length < before.length / 2) reason = '元の文の話題を残していません';
    }
    if (!reason && ['食い違い', '期限の書き漏れ'].includes(f.status)) {
      const originalNumbers = expandYearDates(normalizedNumbers(f.sentence), f.sentence);
      const allowedNumbers = new Set(corrections
        .filter(c => c.sentence === f.sentence && ['食い違い', '期限の書き漏れ'].includes(c.status))
        .flatMap(c => [c.sentence, c.correct || '', c.quote_notes || '', ...(c.keep_numbers || [])])
        .flatMap(text => expandYearDates(normalizedNumbers(text), text)));
      const revisedNumbers = expandYearDates(normalizedNumbers(replacement), replacement);
      if (revisedNumbers.some(n => n === null ? !originalNumbers.includes(null) : !allowedNumbers.has(n))) {
        reason = '根拠の正しい内容に無い数字を足しています';
      }
    }
    // 具体を外す修正だけで、裏付けのある数字を守り、資料の無い数字を残さない。
    if (!reason && f.status === '資料なし') {
      const { originalNumbers, keepNumbers, siblingNumbers, removeNumbers } = numberGuards.get(f);
      const revisedNumbers = normalizedNumbers(replacement);
      const keep = f.keep || [];
      const rowRemoveNumbers = rowRemovals.get(f.sentence) || [];
      let checkedNumbers = revisedNumbers;
      if (rowRemoveNumbers.length) {
        const before = tableCells(f.sentence), after = tableCells(replacement);
        const changing = before.map(cell => normalizedNumbers(cell).some(n => rowRemoveNumbers.includes(n)));
        if (!after || after.length !== before.length || before.some((cell, i) => !changing[i] && normalizedQuote(cell) !== normalizedQuote(after[i]))) {
          reason = '外さない列を書き換えています';
        } else checkedNumbers = after.flatMap((cell, i) => changing[i] ? normalizedNumbers(cell) : []);
      }
      if (!reason) {
        if (originalNumbers.includes(null) && (keep.length || f.supported_numbers?.length)) reason = '数字を読めないため確かめられません';
        else if (!keepNumbers.every(n => revisedNumbers.includes(n))) reason = '裏付けのある数字を消しています';
        else if (removeNumbers.some(n => revisedNumbers.includes(n))) reason = '資料の無い数字が残っています';
        else if (enhanced && REVIEW_TYPES.has(f.type) && checkedNumbers.some(n => !keepNumbers.includes(n) && !siblingNumbers.includes(n))) reason = '資料の無い数字が残っています';
      }
    }
    if (reason) rejected.set(f.id, reason);
    else replacements.set(f.id, replacement);
  }
  const checkSentences = () => {
    for (const f of findings) if (rejected.has(f.id)) for (const same of findings.filter(r => r.sentence === f.sentence)) {
      replacements.delete(same.id);
      if (!rejected.has(same.id)) rejected.set(same.id, '同じ文の別の指摘の置き換えを採れませんでした');
    }
    // 同じ文の複数の指摘から異なる置き換えが返った場合は、その文を維持する。
    const bySentence = new Map();
    for (const f of findings) if (replacements.has(f.id)) {
      if (!bySentence.has(f.sentence)) bySentence.set(f.sentence, []);
      bySentence.get(f.sentence).push(f);
    }
    for (const rows of bySentence.values()) if (new Set(rows.map(f => replacements.get(f.id))).size > 1) {
      for (const f of rows) { replacements.delete(f.id); rejected.set(f.id, '同じ文の置き換えが一致しません'); }
    }
  };
  checkSentences();
  if (enhanced && !options[REPAIR_RETRIED]) {
    const retryReasons = new Set(['置き換え後の文が元の文と同じです', '改行または見出しを含んでいます', '置き換え後の文が長すぎます', '表の列数が変わっています',
      '裏付けのある数字を消しています', '資料の無い数字が残っています', '外さない列を書き換えています', '同じ文の別の指摘の置き換えを採れませんでした', '同じ文の置き換えが一致しません', '元の文の話題を残していません', '根拠の正しい内容に無い数字を足しています']);
    const retry = findings.filter(f => retryReasons.has(rejected.get(f.id)));
    if (retry.length) {
      try {
        const again = await repairBody(body, retry, req => callLLM({ ...req, task: 'retry_repair', immediate: true,
          user: JSON.stringify({ ...JSON.parse(req.user), previous: retry.map(f => ({ id: f.id, replacement: data.find(r => r?.id === f.id)?.replacement || '', reason: rejected.get(f.id) })),
            instruction: '前回の置き換えは示した理由のため採れませんでした。その指摘だけを直してください。同じ文の指摘はまとめて同じ1つの置き換えを返してください。' }) }),
        { ...options, [REPAIR_RETRIED]: true });
        if (again.accepted) for (const f of retry) {
          if (again.rejected.has(f.id)) rejected.set(f.id, again.rejected.get(f.id));
          else if (again.replacements.has(f.sentence)) { replacements.set(f.id, again.replacements.get(f.sentence)); rejected.delete(f.id); }
        }
      } catch (_) { /* 直しに失敗しても、採れない置き換えは元のまま残す。 */ }
    }
  }
  if (enhanced) checkSentences();
  const edits = new Map(findings.filter(f => replacements.has(f.id)).map(f => [f.sentence, replacements.get(f.id)]));
  const intervals = units.filter(u => !u.heading && edits.has(u.text)).map(u => ({ at: u.start, end: u.end, replacement: edits.get(u.text) }));
  let revised = body;
  for (const edit of intervals.sort((a, b) => b.at - a.at)) revised = revised.slice(0, edit.at) + edit.replacement + revised.slice(edit.end);
  const stripped = partial.stripAnalysisPreamble(body, revised).body;
  if (stripped !== revised.trim()) revised = stripped;
  const guard = partial.isBodyShrinkageSuspicious(body, revised, 0.6);
  if (guard.suspicious || partial.findInternalProcessWords(revised).contaminated || /^---\n/.test(revised) ||
      !preservesOtherText(body, revised, findings) || (options.validateRepair && !options.validateRepair(revised))) {
    return { body, accepted: false, reason: '修正結果が本文の保全条件を満たさないため、元の本文を維持しました' };
  }
  return { body: revised, accepted: true, rejected, replacements: edits };
}

/**
 * 1 回目の置き換え X1 の中の各文を 2 回目の置き換えに替えて X2 を作る。
 * 位置が文字どおり見つからない・置き換えても X1 のままなら「戻す」（S3）。
 */
function secondReplacement(first, replaced) {
  // 1 回目の置き換えを文に分け、同じ文だけを替える。長い文の中の一部分を
  // 文字列で置き換えて文を壊さないよう、本文への当て直し（applyRepairPairs）と同じ当て方にする。
  // 置き換える文が文の単位で見つからなければ「戻す」（S3）。
  const units = new Set(splitUnits(first).filter(u => !u.heading).map(u => u.text));
  for (const sentence of replaced.keys()) {
    if (!units.has(sentence)) return { x2: first, reverted: true, reason: '置き換えの位置が見つかりません' };
  }
  const x2 = applyRepairPairs(first, replaced);
  if (x2 === first) return { x2, reverted: true, reason: '置き換えの位置が見つかりません' };
  return { x2, reverted: false, reason: '' };
}

/** 元の本文に、採った置き換えだけを後ろから当て直す（条件確認の戻しと同じ作り）。 */
function applyRepairPairs(body, repairPairs) {
  let revised = body;
  const edits = splitUnits(body).filter(u => !u.heading && repairPairs.has(u.text));
  for (const u of edits.sort((a, b) => b.start - a.start)) revised = revised.slice(0, u.start) + repairPairs.get(u.text) + revised.slice(u.end);
  return revised;
}

async function checkFacts(body, options = {}) {
  const requestedWriterIds = writerMaterials(options);
  const resolvedWriter = resolveWriterMaterials(requestedWriterIds);
  const writerIds = resolvedWriter.length ? requestedWriterIds : [];
  if (requestedWriterIds.length) options = { ...options, resolvedWriterMaterials: resolvedWriter };
  const cfg = config(requestedWriterIds.length && !writerIds.length ? { ...options, writer_materials: [] } : options);
  const unresolvedWriter = requestedWriterIds.length - resolvedWriter.length;
  const unresolvedSummary = unresolvedWriter ? `・書き手の資料のうち引けない ${unresolvedWriter} 件` : '';
  const record = { version: 1, logic_version: LOGIC_VERSION, status: 'not_run', model: cfg.model, provider: cfg.provider,
    extract_model: cfg.extractModel, effort: cfg.effort, extract_effort: cfg.extractEffort, batch: cfg.batch,
    checked_at: (options.now || new Date()).toISOString(), body_sha256: bodyHash(body), claims: [], rechecked: [], corrections: [], dropped: 0, discarded: 0, discarded_claims: [],
    calls: [], input_chars_total: 0, output_chars_total: 0, review_items: [], summary: cfg.enabled ? '照合を実施できませんでした' : '照合を無効にしています' };
  if (requestedWriterIds.length) record.writer_materials = materialFingerprint(requestedWriterIds, resolvedWriter.length);
  if (writerIds.length) {
    record.stages = { A: { claims: 0, pages: 0, input_chars: 0 }, B: { claims: 0, pages: 0, input_chars: 0 } };
    record.calculated_skipped = 0;
  }
  if (!cfg.enabled) { record.summary += unresolvedSummary; return { body, record }; }
  const validModel = model => (cfg.provider === 'anthropic' && /^claude-/.test(model)) ||
    (cfg.provider === 'openai' && /^(gpt-|o[134](?:-|$))/.test(model)) ||
    (cfg.provider === 'gateway' && /^[A-Za-z0-9._-]+\/[A-Za-z0-9._:-]+$/.test(model));
  if (!validModel(cfg.model) || !validModel(cfg.extractModel) ||
      [cfg.effort, cfg.extractEffort].some(e => e !== null && !['low', 'medium', 'high', 'xhigh', 'max'].includes(e))) {
    record.summary = '照合のモデル設定が不正です' + unresolvedSummary;
    return { body, record };
  }
  const batch = cfg.batch ? contentModel.createBatchContext({ ...options.batchRuntime,
    maxWaitMs: cfg.batchMaxWaitMs, pollMs: cfg.batchPollMs }) : null;
  const extracting = request => ['extract', 'retry_extract'].includes(request.task);
  const caller = options.callLLM || (async request => cfg.provider === 'gateway'
    ? require('./gateway-model').callGateway({ model: request.model, system: request.system, user: request.user, maxTokens: 64000,
      task: (again ? 'again_' : rechecking ? 'recheck_' : '') + (request.stageB && request.task === 'judge' ? 'stage_b_judge' : request.task), signal: request.signal, timeoutMs: cfg.timeoutMs })
    : contentModel.generateContent({ staticSystem: extracting(request) ? '' : request.staticSystem || request.system,
    dynamicSystem: extracting(request) ? request.system : '', user: request.user },
    { provider: cfg.provider, model: request.model, modelOptions: extracting(request) ? cfg.extractModelOptions : cfg.modelOptions, maxTokens: request.maxTokens,
      fallback: false, signal: request.signal, timeoutMs: cfg.timeoutMs, batch: request.stageB || request.immediate ? null : batch }));
  let again = false;
  let rechecking = false;
  const call = async request => {
    const batching = !request.stageB && !request.immediate && batch && !batch.disabled;
    const task = request.stageB && request.task === 'judge' ? 'stage_b_judge' : request.task;
    const entry = { task: again ? `again_${task}` : rechecking ? `recheck_${task}` : task,
      model: extracting(request) ? cfg.extractModel : cfg.model, mode: batching ? 'batch' : 'sync',
      input_chars: request.system.length + request.user.length, output_chars: 0 };
    record.calls.push(entry);
    record.input_chars_total += request.system.length + request.user.length;
    const controller = new AbortController();
    const abort = () => controller.abort();
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted) abort();
    const started = batch?.now();
    let timer;
    try {
      const ret = await Promise.race([Promise.resolve().then(() => caller({ ...request, model: entry.model, signal: controller.signal })),
        new Promise((_, reject) => {
          if (controller.signal.aborted) return reject(new Error('照合の時間切れ'));
          controller.signal.addEventListener('abort', () => reject(new Error('照合の時間切れ')), { once: true });
          timer = setTimeout(abort, cfg.timeoutMs + (batching ? batch.remainingMs() + 250000 : 0));
        })]);
      for (const key of ['mode', 'wait_seconds', 'batch_error']) if (ret?.[key] !== undefined) entry[key] = ret[key];
      entry.output_chars = (Array.isArray(ret) ? JSON.stringify(ret) : typeof ret === 'string' ? ret : ret?.text || '').length;
      record.output_chars_total += entry.output_chars;
      if (ret?.usage) entry.usage = Object.fromEntries(Object.entries({ input_tokens: ret.usage.input_tokens ?? ret.usage.prompt_tokens,
        output_tokens: ret.usage.output_tokens ?? ret.usage.completion_tokens,
        cache_creation_input_tokens: ret.usage.cache_creation_input_tokens, cache_read_input_tokens: ret.usage.cache_read_input_tokens }).filter(([, v]) => cfg.provider === 'gateway' ? Number.isFinite(v) : v !== undefined));
      return ret;
    } catch (error) {
      for (const key of ['mode', 'wait_seconds', 'batch_error']) if (error[key] !== undefined) entry[key] = error[key];
      throw error;
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abort);
      if (batching && entry.wait_seconds === undefined) entry.wait_seconds = Math.floor(Math.max(0, batch.now() - started) / 1000);
    }
  };
  const search = options.searchEvidence || searchEvidence;
  const pageCache = {};
  const stageBCache = {};
  let uncheckedNumeric = 0;
  const addReviewItem = (c, force = false) => {
    if (!force && record.review_items.some(r => claimKey(r) === claimKey(c))) return;
    // 一覧には候補の所在を残し、判定に使わない原文は重ねて保存しない。
    record.review_items.push({ ...c, evidence: (c.evidence || []).map(({ id, title, url }) => ({ id, title, url })) });
  };
  const addStageAReviewItem = c => {
    const answer = c.stage_a_answer;
    const ref = (c.evidence || []).find(e => e.id === answer.evidence)
      || { id: answer.evidence, title: answer.title || String(answer.evidence), url: answer.url || '' };
    addReviewItem({ ...c, status: `段Aの${answer.status}を要確認（段Bは裏付けあり）`,
      evidence: [ref], quote: '', evidence_id: '',
      review_reason: '段Aは食い違い・期限の書き漏れ、段Bで裏付けあり' });
  };
  const matchesCorrection = (f, c, pairs) => f.subject === c.subject || Boolean(normalizedClaim(c.sentence) && normalizedClaim(pairs.get(f.sentence) || '').includes(normalizedClaim(c.sentence)));
  const analyze = async (text, fullBody, findings = [], pairs = new Map(), previous = null) => {
    const globalCandidates = new Map();
    const candidates = c => {
      if (writerIds.length && globalCandidates.has(c)) return globalCandidates.get(c);
      const refs = search(c, options);
      const required = findings.filter(f => f.evidence_id && matchesCorrection(f, c, pairs)).map(f => f.evidence.find(e => e.id === f.evidence_id)).filter(Boolean);
      const pinned = new Map((writerIds.length ? required : [...refs.slice(0, 1), ...required]).map(e => [e.id, e]));
      if (pinned.size > 7) throw new Error('修正の根拠が候補の上限を超えました');
      // 主出典の順番を保ち、修正の根拠を検索結果より先に確保する。
      for (const ref of refs) if (!pinned.has(ref.id)) pinned.set(ref.id, ref);
      const selected = [...pinned.values()].slice(0, 7);
      if (writerIds.length) globalCandidates.set(c, selected);
      return selected;
    };
    const stageACandidates = c => {
      const refs = (options.searchWriterEvidence || searchWriterEvidence)(c, { ...options, resolvedWriterMaterials: resolvedWriter });
      const required = findings.filter(f => f.evidence_id && matchesCorrection(f, c, pairs)).map(f => f.evidence.find(e => e.id === f.evidence_id)).filter(Boolean);
      const pinned = new Map(required.map(e => [e.id, e]));
      if (pinned.size > 4) return null; // 必須の根拠を削らず、この主張だけ段Bへ直接回す。
      for (const ref of refs) if (!pinned.has(ref.id)) pinned.set(ref.id, ref);
      return [...pinned.values()].slice(0, 4);
    };
    const extracted = await extractClaims(text, call, writerIds.length ? { ...cfg, writer_materials: writerIds, resolvedWriterMaterials: resolvedWriter } : cfg);
    record.dropped += extracted.dropped;
    record.discarded += extracted.discarded;
    if (writerIds.length) record.calculated_skipped += extracted.calculated_skipped || 0;
    const trackUnchecked = (c, discarded = false) => {
      const blocks = (!discarded || rechecking) && uncheckedClaimBlocksApproval(c);
      if (discarded) record.discarded_claims.push({ ...c, stage: rechecking ? '再照合' : '抜き出し', blocks_approval: blocks });
      if (blocks) uncheckedNumeric++;
      else {
        const { pointed_sentence, ...reviewClaim } = c;
        addReviewItem({ ...reviewClaim,
          ...(discarded && !rechecking ? { status: '照合で文を特定できなかった', ...(pointed_sentence !== undefined ? { pointed_sentence } : {}) } : {}),
          evidence: writerIds.length ? stageACandidates(reviewClaim) || candidates(reviewClaim) : candidates(reviewClaim) });
      }
    };
    extracted.droppedClaims.forEach(c => trackUnchecked(c));
    extracted.discardedClaims.forEach(c => trackUnchecked(c, true));
    if (!extracted.claims.length && (!rechecking || !extracted.discarded) && text.replace(/^\s*#{1,6}\s+.*$/gm, '').trim().length >= 200) {
      const error = new Error('主張を抜き出せませんでした'); error.emptyClaims = true; throw error;
    }
    let claims = extracted.claims, reused = [];
    if (previous) {
      const { subjects, needsJudge } = affectedClaims(options.previousBody, fullBody, previous, claims);
      const fullUnits = splitUnits(fullBody);
      const retained = previous.filter(c => actualSentence(fullBody, c.sentence) === c.sentence);
      reused = retained.filter(c => !needsJudge(c));
      const rejudged = retained.filter(needsJudge).map(c => ({ id: c.id, sentence: c.sentence, type: c.type, subject: c.subject, claim: c.claim,
        ...(typeof c.type_label === 'string' ? { type_label: c.type_label } : {}),
        heading: fullUnits.filter(u => u.heading && u.start < (fullUnits.find(u => !u.heading && u.text === c.sentence)?.start ?? 0))
          .at(-1)?.text.replace(/^\s*#{1,6}\s+/, '') || '' }));
      const seen = new Set(claims.map(claimKey));
      claims = [...claims, ...rejudged.filter(c => !seen.has(claimKey(c)))];
      record.incremental = { reused: reused.length, rejudged: claims.length, subjects };
      claims = claims.map((c, i) => ({ ...c, id: `c${i + 1}` }));
      reused = reused.map((c, i) => ({ ...c, id: `c${claims.length + i + 1}`, s: fullUnits.find(u => !u.heading && u.text === c.sentence)?.s }));
      if (writerIds.length) for (const c of reused) if (c.stage_a_answer) addStageAReviewItem(c);
    }
    if (!writerIds.length) {
      const evidence = Object.fromEntries(claims.map(c => [c.id, candidates(c)]));
      return supportNumbersFromSiblings([...await judgeClaims(claims, evidence, fullBody, call, { ...options, pageCache, batch }), ...reused]);
    }
    const answerTally = new Map(), deadlineSubjects = new Set();
    const loadText = options.loadEvidenceText || (ref => ['qa', 'change'].includes(ref.kind)
      ? resolveMaterial(materialId(ref))?.text : require('./fact-evidence').loadEvidenceText(ref));
    const judgeStage = async (stage, items, select, cache) => {
      const evidence = Object.fromEntries(items.map(c => [c.id, select(c)]));
      const start = record.input_chars_total;
      record.stages[stage].claims += items.length;
      record.stages[stage].pages += new Set(Object.values(evidence).flat().map(e => e.id)).size;
      try {
        const result = await judgeClaims(items, evidence, fullBody, stage === 'B' ? req => call({ ...req, stageB: true }) : call,
          { ...options, pageCache: cache, batch: stage === 'B' ? null : batch, loadEvidenceText: loadText,
            [STAGE_TALLY]: { answers: answerTally, deadlineSubjects } });
        await checkConditions(result, call, addReviewItem, options, fullBody, stage, evidence);
        for (const c of result) if (['食い違い', '期限の書き漏れ'].includes(c.status) && !c.boundary_mismatch &&
            (stage !== 'A' || canFinalizeStageA(c, evidence[c.id])) && unrelatedCorrect(c, c.correct)) {
          // 判定と引用の検証結果は保ち、話題の違う修正案だけを人へ回す。
          c.correct_requires_review = true;
        }
        return result.map(c => ({ ...c, stage }));
      } finally { record.stages[stage].input_chars += record.input_chars_total - start; }
    };
    const stageAEvidence = new Map(claims.map(c => [c.id, stageACandidates(c)]));
    const directB = new Set(claims.filter(c => stageAEvidence.get(c.id) === null).map(c => c.id));
    const stageA = await judgeStage('A', claims.filter(c => !directB.has(c.id)), c => stageAEvidence.get(c.id), pageCache);
    const byClaimId = new Map(claims.map(c => [c.id, c]));
    const retry = new Set([...directB, ...stageA.filter(c => shouldUseStageB(c, () => candidates(byClaimId.get(c.id)), resolvedWriter, stageAEvidence.get(c.id))).map(c => c.id)]);
    const stageATally = new Map(answerTally);
    deadlineSubjects.clear();
    for (const c of stageA) if (!retry.has(c.id) && c.status === '期限の書き漏れ') deadlineSubjects.add(c.subject);
    const stageB = retry.size ? await judgeStage('B', claims.filter(c => retry.has(c.id)), candidates, stageBCache) : [];
    // 段Bの資料なし（候補・答えなしや却下を含む）では、段Aで落ちた答えの歯止めを消さない。
    for (const c of stageB) if (c.status === '資料なし' && stageATally.has(c.id)) {
      const previous = stageATally.get(c.id), current = answerTally.get(c.id);
      // 段B自身で却下・欠落した答えも数える。候補なしで行が増えなかった場合は二重に数えない。
      if (current !== previous) answerTally.set(c.id, mergeTally(new Map([['A', previous], ['B', current]])));
    }
    for (const c of stageB) {
      const previous = stageA.find(a => a.id === c.id);
      const answer = ['食い違い', '期限の書き漏れ'].includes(previous?.status)
        ? { status: previous.status, evidence: previous.evidence_id, quote: previous.quote.slice(0, 200),
          correct: previous.correct.replace(/\s+/g, ' ').trim().slice(0, 200) }
        : previous?.rejected_answer;
      if (c.status === '裏付けあり' && ['食い違い', '期限の書き漏れ'].includes(answer?.status)) {
        const ref = [...previous.evidence, ...[...stageAEvidence.values()].flatMap(refs => refs || []),
          ...(pageCache.groups || []).flatMap(group => group.pack.pages.map(page => page.ref))]
          .find(e => e.id === answer.evidence);
        c.stage_a_answer = { ...answer, ...(ref ? { title: ref.title, url: ref.url } : {}) };
        addStageAReviewItem({ ...c, evidence: [...c.evidence, ...(ref ? [ref] : [])] });
      }
    }
    const final = new Map(stageB.map(c => [c.id, c]));
    const tally = { declared: 0, rejected: 0, missing: 0, total: 0, samples: [] };
    for (const row of answerTally.values()) {
      for (const key of ['declared', 'rejected', 'missing', 'total']) tally[key] += row[key];
      tally.samples.push(...row.samples);
    }
    checkTally(tally, cfg);
    const original = new Map(stageA.map(c => [c.id, c]));
    const adopted = [...claims.map(c => {
      const previous = original.get(c.id), result = final.get(c.id) || previous;
      const status = [previous?.status, previous?.rejected_answer?.status, previous?.retry_status]
        .find(status => ['食い違い', '期限の書き漏れ'].includes(status));
      // 段Bに採れる答えが無くても、段Aの聞き直しで取り下げた裏付けを復活させない。
      const adopted = result && previous?.retry_status === '資料なし' && !result.retry_status
        ? { ...result, retry_status: '資料なし' } : result;
      return adopted && ['食い違い', '期限の書き漏れ'].includes(status) ? { ...adopted, stage_a_status: status } : adopted;
    }).filter(Boolean), ...reused];
    for (const c of adopted) if (c.correct_requires_review) addReviewItem(c);
    return supportNumbersFromSiblings(adopted);
  };
  let revisedBody = body;
  try {
    record.claims = options.previousClaims ? await analyze(changedText(options.previousBody, body), body, [], new Map(), options.previousClaims) : await analyze(body, body);
    // 書き手の文（前回記録の再利用を含む）だけを人へ回す。再照合の判定は緩めない。
    const aiSupportedNumbers = record.claims.filter(aiSupportedUnverifiedNumbers);
    for (const c of aiSupportedNumbers) addReviewItem({ ...c, status: AI_SUPPORTED_NUMBERS_REVIEW });
    const actionableClaims = record.claims.filter(c => !aiSupportedUnverifiedNumbers(c));
    const missingReview = writerIds.length ? actionableClaims.filter(c => c.status === '資料なし' && REVIEW_TYPES.has(c.type) && !NO_REPAIR_REASONS.has(c.reject_reason)) : [];
    const missingSentences = new Set(missingReview.map(c => c.sentence));
    const tooManyMissing = missingSentences.size > 8 || missingReview.length > record.claims.length * 0.2;
    const autoReview = missingSentences.size > 0 && !tooManyMissing;
    const findings = actionableClaims.filter(c => (blockingFinding(c) || (autoReview && missingReview.includes(c))) && !NO_REPAIR_REASONS.has(c.reject_reason)).map(c => ({ ...c,
      keep: c.status === '資料なし' ? record.claims.filter(k => k.sentence === c.sentence && k.status === '裏付けあり' && k.evidence_outside_candidates !== true)
        .map(({ type, subject, claim }) => ({ type, subject, claim })) : [],
    }));
    const onlyConditions = findings.length > 0 && findings.every(c => c.condition_mismatch);
    const beforeRepair = { dropped: record.dropped, discarded: record.discarded, discarded_claims: [...record.discarded_claims], calculated: record.calculated_skipped,
      uncheckedNumeric, review: [...record.review_items] };
    let repairPairs = new Map();
    const reviewCondition = c => {
      addReviewItem({ ...c, status: '条件の違いを要確認' });
      c.status = '裏付けあり'; c.correct = ''; delete c.condition_mismatch;
    };
    if (findings.length && options.repair !== false) {
      let repair;
      try { repair = await repairBody(body, findings, call, options); }
      catch (error) {
        if (!onlyConditions) throw error;
        repair = { accepted: false, reason: '条件確認の修正案を採れませんでした' };
      }
      if (repair.accepted) {
        revisedBody = repair.body;
        let changes = changedText(body, revisedBody);
        const pairs = correctionPairs(body, revisedBody, findings, repair.replacements);
        repairPairs = pairs;
        for (const [sentence, replacement] of repair.replacements) {
          const f = findings.find(f => f.sentence === sentence);
          if (replacement && replacement !== f.sentence && !changes.includes(replacement) && revisedBody.includes(replacement)) changes += `\n${f.heading ? '## ' + f.heading : ''}\n${replacement}`;
        }
        rechecking = true;
        try { record.rechecked = changes.trim() ? await analyze(changes, revisedBody, findings, pairs) : []; }
        catch (error) { if (!onlyConditions) throw error; record.rechecked = []; }
        // 再照合の条件確認だけの誤警報は、既に通った判定を取り消さない。
        for (const c of record.rechecked) if (c.condition_mismatch) reviewCondition(c);
        if (writerIds.length) for (const r of record.rechecked) {
          const f = findings.find(f => matchesCorrection(f, r, pairs) && unchangedNumericClaim(f, r, pairs.get(f.sentence) || '', record.claims));
          if (!f) continue;
          r.unchanged_numeric = true;
          if (!record.claims.some(c => c.type === r.type && c.subject === r.subject && JSON.stringify(normalizedNumbers(c.claim)) === JSON.stringify(normalizedNumbers(r.claim)))) addReviewItem(r);
        }
        const blocksRepair = c => blockingFinding(c) && !(writerIds.length && c.unchanged_numeric);
        record.corrections = findings.map(f => ({ ...f, before: f.sentence,
          after: repair.rejected.has(f.id) ? '' : pairs.get(f.sentence) || '',
          generalized: f.status === '資料なし',
          ...(repair.rejected.has(f.id) ? { reason: repair.rejected.get(f.id) } : {}),
          resolved: !repair.rejected.has(f.id) && !revisedBody.includes(f.sentence) && !record.rechecked.some(c => blocksRepair(c) && matchesCorrection(f, c, pairs)),
        }));
        // 期限追記は元の文を残せる。解決の裏付けは自身の置き換え文に限り、止める側は広い対応を維持する。
        for (const c of record.corrections) if (['食い違い', '期限の書き漏れ'].includes(c.status)) {
          c.resolved = !repair.rejected.has(c.id) && changes.trim().length > 0 && record.rechecked.some(r =>
            r.status === '裏付けあり' && (!c.condition_mismatch || (r.type === c.type && r.subject === c.subject)) &&
            Boolean(normalizedClaim(r.sentence)) && normalizedClaim(pairs.get(c.sentence) || '').includes(normalizedClaim(r.sentence))) &&
            !record.rechecked.some(r => matchesCorrection(c, r, pairs) && blocksRepair(r)) &&
            // 食い違いの直しは、置き換えの中の元の誤りの文を含む文が再照合で全部裏付けられたときだけ直ったとする（N7）。
            (c.status !== '食い違い' || c.condition_mismatch || reconfirmedOriginal(pairs.get(c.sentence) || '', c.sentence, record.rechecked));
        }
        // 数字を残した一般化は、その置き換え自身の数字が再照合で裏付けられたときだけ解決する。
        for (const c of record.corrections) if (c.status === '資料なし' && c.supported_numbers?.length) {
          const required = c.supported_numbers.flatMap(n => normalizedNumbers(n));
          const supported = record.rechecked.filter(r => r.status === '裏付けあり' && ['金額', '割合', '期限', '適用年'].includes(r.type) && normalizedClaim(r.sentence) &&
            normalizedClaim(pairs.get(c.sentence) || '').includes(normalizedClaim(r.sentence))).flatMap(r => {
            const summary = normalizedNumbers(r.claim), sentence = normalizedNumbers(r.sentence);
            return summary.filter(n => n !== null && sentence.includes(n));
          });
          c.resolved = c.resolved && required.length > 0 && !required.includes(null) && required.every(n => supported.includes(n));
        }
        if (writerIds.length) for (const c of record.corrections) if (c.generalized && REVIEW_TYPES.has(c.type) &&
            record.rechecked.some(r => r.status !== '裏付けあり' && matchesCorrection(c, r, pairs))) c.resolved = false;

        // 再照合で置き換えの中に食い違い・期限の書き漏れが残った文だけを、もう 1 回だけ直す。
        // 直せない・直しても残るなら、その文は書き手の元の文に戻す（S1〜S8）。
        const beforeRechecked = [...record.rechecked];
        const insideReplacement = (text, row) => {
          const needle = normalizedClaim(row.sentence);
          return Boolean(needle) && normalizedClaim(text).includes(needle);
        };
        const errorRow = r => ['食い違い', '期限の書き漏れ'].includes(r.status) && blocksRepair(r);
        const retryTargets = new Map();
        for (const f of findings) {
          if (retryTargets.has(f.sentence)) continue;
          const own = findings.filter(x => x.sentence === f.sentence);
          const ownCorrections = record.corrections.filter(c => c.sentence === f.sentence);
          const first = pairs.get(f.sentence);
          // 条件確認だけの指摘・置き換えを採れなかった文・置き換えの中に無い誤りは対象にしない。
          // 止めない指摘だけの文（資料なしの要件・判定・手続を案内に変える修正）も対象にしない（M1）。
          if (!ownCorrections.length || !ownCorrections.some(c => c.after) || own.some(x => x.condition_mismatch) ||
              !own.some(blockingFinding) || !first) continue;
          const errors = record.rechecked.filter(r => errorRow(r) && insideReplacement(first, r));
          if (errors.length) retryTargets.set(f.sentence, { sentence: f.sentence, findings: own, first, errors });
        }
        if (retryTargets.size) {
          // 予備の道（作り直した本文を採れないとき）は、2 回目の判定で変える前の対応表を使う。
          const firstPairs = new Map(pairs);
          const retryFindings = [], seenRetryIds = new Set();
          for (const target of retryTargets.values()) for (const r of target.errors) {
            if (seenRetryIds.has(r.id)) continue;
            seenRetryIds.add(r.id);
            retryFindings.push({ id: r.id, sentence: r.sentence, heading: r.heading, status: r.status, type: r.type, subject: r.subject,
              correct: r.correct, quote: r.quote, ...(r.quote_notes ? { quote_notes: r.quote_notes } : {}),
              evidence_id: r.evidence_id, evidence: r.evidence, keep: [],
              earlier_fix: target.findings.map(x => ({ before: x.sentence, correct: x.correct, quote: x.quote })) });
          }
          const revertedTargets = new Map(), keptTargets = new Map(), proposals = new Map();
          let secondChanges = '', e2 = [], retryCrashed = false, revertAll = false;
          try {
            again = true;
            const second = await repairBody(revisedBody, retryFindings, call, options);
            const acceptedTargets = new Map();
            if (!second.accepted) {
              for (const target of retryTargets.values()) revertedTargets.set(target.sentence, {
                ...target, proposal: target.first, recheckRows: target.errors, cause: `2 回目の修正を採れませんでした（${second.reason}）` });
            } else for (const target of retryTargets.values()) {
              const replaced = new Map(), reasons = [];
              for (const r of target.errors) {
                const next = second.replacements.get(r.sentence);
                if (second.rejected.has(r.id) || !next) reasons.push(second.rejected.get(r.id) || '置き換え後の文がありません');
                else replaced.set(r.sentence, next);
              }
              // 1 回目の置き換えの中に置き換えの位置が無ければ、その修正は採らない（S3）。
              const { x2, reverted: positionMissing, reason: positionReason } = secondReplacement(target.first, replaced);
              proposals.set(target.sentence, x2);
              if (positionMissing) reasons.push(positionReason);
              if (reasons.length) revertedTargets.set(target.sentence, { ...target, proposal: replaced.size ? x2 : target.first, recheckRows: target.errors, cause: `2 回目の修正を採れませんでした（${reasons[0]}）` });
              else acceptedTargets.set(target.sentence, { ...target, x2, replaced });
            }
            // 置き換えた X2 が 2 回目の本文に無いときは、丸ごとの再照合を飛ばさず、その対象だけ戻す。
            // （本文に入るのは X2 なので、見つからない X2 を「残す」にはしない。）
            for (const target of [...acceptedTargets.values()]) {
              if (second.body.includes(target.x2)) continue;
              acceptedTargets.delete(target.sentence);
              revertedTargets.set(target.sentence, { ...target, proposal: target.x2, recheckRows: target.errors,
                cause: '2 回目の修正を採れませんでした（置き換えの位置が見つかりません）' });
            }
            if (acceptedTargets.size) {
              secondChanges = changedText(revisedBody, second.body);
              for (const target of acceptedTargets.values()) for (const [sentence, next] of target.replaced) {
                if (next !== sentence && !secondChanges.includes(next) && second.body.includes(next)) {
                  const row = retryFindings.find(f => f.sentence === sentence);
                  secondChanges += `\n${row?.heading ? '## ' + row.heading : ''}\n${next}`;
                }
              }
              // 2 回目に手を付けなかった文の止める行も見落とさないよう、残す候補の置き換え X2 を丸ごと渡す（H1）。
              for (const target of acceptedTargets.values()) {
                if (!target.x2 || target.x2 === target.sentence || secondChanges.includes(target.x2) || !second.body.includes(target.x2)) continue;
                const heading = target.findings[0]?.heading;
                secondChanges += `\n${heading ? '## ' + heading : ''}\n${target.x2}`;
              }
              const secondPairs = new Map([...retryTargets.keys()].map(S => [S, proposals.get(S)]));
              for (const target of acceptedTargets.values()) for (const [sentence, next] of target.replaced) secondPairs.set(sentence, next);
              const retryAnalyzeFindings = [...findings.filter(f => retryTargets.has(f.sentence)), ...retryFindings];
              e2 = secondChanges.trim() ? await analyze(secondChanges, second.body, retryAnalyzeFindings, secondPairs) : [];
              // 条件確認の誤警報と、変えていない数字の扱いは 1 回目と同じく当てる。
              for (const c of e2) if (c.condition_mismatch) reviewCondition(c);
              if (writerIds.length) for (const r of e2) {
                const f = retryAnalyzeFindings.find(x => matchesCorrection(x, r, secondPairs) && unchangedNumericClaim(x, r, secondPairs.get(x.sentence) || '', record.claims));
                if (!f) continue;
                r.unchanged_numeric = true;
                if (!record.claims.some(c => c.type === r.type && c.subject === r.subject && JSON.stringify(normalizedNumbers(c.claim)) === JSON.stringify(normalizedNumbers(r.claim)))) addReviewItem(r);
              }
              for (const target of acceptedTargets.values()) {
                if (e2.some(r => insideReplacement(target.x2, r) && errorRow(r))) revertedTargets.set(target.sentence, {
                  ...target, proposal: target.x2, recheckRows: e2.filter(r => errorRow(r) && insideReplacement(target.x2, r)), cause: '2 回目の再照合でも誤りが残りました' });
                else keptTargets.set(target.sentence, target);
              }
            }
          } catch (error) {
            retryCrashed = true;
            keptTargets.clear(); revertedTargets.clear();
            for (const target of retryTargets.values()) revertedTargets.set(target.sentence, {
              ...target, proposal: proposals.get(target.sentence) || target.first, recheckRows: target.errors, cause: '2 回目の修正・再照合を実施できませんでした' });
          } finally { again = false; }
          // 本文は元の本文に、残った置き換えだけを当て直す。戻した文は書き手の元の文のまま残る。
          for (const [S, target] of keptTargets) repairPairs.set(S, target.x2);
          for (const S of revertedTargets.keys()) repairPairs.delete(S);
          const rebuilt = applyRepairPairs(body, repairPairs);
          const rebuiltUnits = splitUnits(rebuilt);
          let rebuiltValid = [...revertedTargets.keys()].every(S => rebuiltUnits.some(u => !u.heading && u.text === S));
          try { if (rebuiltValid && options.validateRepair && !options.validateRepair(rebuilt)) rebuiltValid = false; }
          catch (_) { rebuiltValid = false; }
          if (rebuiltValid) {
            revisedBody = rebuilt;
          } else {
            // 戻した文を元のとおりに置けない（起きない想定）。安全側で全部の修正を採らない。
            revisedBody = body; repairPairs = new Map(); revertAll = true;
            // 残すにした対象も含め、すべて戻したものとして記録する（H2）。
            keptTargets.clear();
            for (const c of record.corrections) {
              c.after = ''; c.resolved = false; c.reverted = true;
              c.proposal = proposals.get(c.sentence) || firstPairs.get(c.sentence) || '';
              c.reason = '再照合で誤りが残ったため、元の文に戻しました';
              c.retry = { status: 'reverted', first_after: firstPairs.get(c.sentence) || '',
                ...(c.proposal && c.proposal !== (firstPairs.get(c.sentence) || '') ? { second_after: c.proposal } : {}),
                cause: '元の文に戻せなかったため、すべての修正を採りませんでした' };
            }
            revertedTargets.clear();
            for (const c of record.corrections) revertedTargets.set(c.sentence, { sentence: c.sentence,
              findings: findings.filter(f => f.sentence === c.sentence), first: firstPairs.get(c.sentence) || '',
              proposal: c.proposal, recheckRows: beforeRechecked.filter(r => insideReplacement(firstPairs.get(c.sentence) || '', r)),
              cause: c.retry.cause });
          }
          for (const [S, target] of revertedTargets) for (const c of record.corrections.filter(c => c.sentence === S && !c.reverted)) {
            c.after = ''; c.resolved = false; c.reverted = true; c.proposal = target.proposal;
            c.reason = '再照合で誤りが残ったため、元の文に戻しました';
            c.retry = { status: 'reverted', first_after: target.first,
              ...(target.proposal && target.proposal !== target.first ? { second_after: target.proposal } : {}), cause: target.cause };
          }
          const keptE2 = e2.filter(r => [...keptTargets.values()].some(t => insideReplacement(t.x2, r)));
          const keptE2Claims = new Set(keptE2.map(r => normalizedClaim(r.sentence)).filter(Boolean));
          // 最後の本文に当てた置き換えの中の文（見出しを除く。戻した対象は repairPairs から消えている）。
          // 句点を外して比べるのは、この置き換えた文の中だけにする（N7・R10）。
          const repairedUnits = new Set();
          for (const x of repairPairs.values()) for (const u of splitUnits(String(x))) if (!u.heading) repairedUnits.add(normalizedClaim(u.text));
          // 最後の本文の文のうち、その行の文を含むものを集める（文の単位で見る）。
          // 置き換えた文は終わりの句点を外して比べ（N7。後ろに句を足した直しも含む文にする）、
          // 置き換えていない本文と見出しは句点までで比べる（記事の別の所の問いの文で止めすぎない。R10）。
          const coveringSentences = r => {
            const strict = normalizedClaim(r.sentence);
            const needle = containmentNeedle(r.sentence);
            return sentenceRows(revisedBody).map(s => normalizedClaim(s)).filter(s =>
              repairedUnits.has(s) ? Boolean(needle) && s.includes(needle) : s.includes(strict));
          };
          // 2 回目の残す行のうち、その文を判定した行が全部「裏付けあり」か（N7）。
          // 行が 1 つ以上あることは keptE2Claims が確かめる。
          const reconfirmedInE2 = s => keptE2.filter(x => normalizedClaim(x.sentence) === s).every(x => x.status === '裏付けあり');
          // 1 回目の再照合の行を消すのは、最後の本文にその文を含む文がもう無いか、その全部を
          // 2 回目の残す行が見直したときだけ（止める側に倒す）。対象の X1 の中にあるというだけでは消さない。
          // 止める行は、その文を含む本文の文が 2 回目に全部裏付けられたときだけ消す（N7）。
          // 期限の書き漏れの行は今までどおり消す（N-S4）。
          const firstRemoved = beforeRechecked.filter(r => [...retryTargets.values()].some(t => insideReplacement(t.first, r)) &&
            coveringSentences(r).every(s => keptE2Claims.has(s) &&
              (!(blocksRepair(r) && r.status !== '期限の書き漏れ') || reconfirmedInE2(s))));
          // 人が確かめる箇所から消すのは、最後の本文にその文がもう無いときだけ。
          // 2 回目の残す行が同じ文を見直したというだけでは消さない（同じ鍵の項目は足し直されないため）。
          const removedRows = (revertAll ? beforeRechecked : [...firstRemoved, ...e2.filter(r => !keptE2.includes(r))])
            .filter(r => !actualSentence(revisedBody, r.sentence));
          const removedKeys = new Set(removedRows.map(claimKey));
          const claimKeys = new Set(record.claims.map(claimKey));
          record.review_items = record.review_items.filter(r => r.status === REVERTED_FIX_REVIEW || claimKeys.has(claimKey(r)) || !removedKeys.has(claimKey(r)));
          record.rechecked = revertAll ? [] : [...beforeRechecked.filter(r => !firstRemoved.includes(r)), ...keptE2];
          // 残した修正の解決は、2 回目の置き換えと再照合の結果で計算し直す。
          const keptPairs = new Map(pairs);
          for (const [S, target] of keptTargets) keptPairs.set(S, target.x2);
          for (const [S, target] of keptTargets) {
            const ownE2 = e2.filter(r => insideReplacement(target.x2, r));
            // 2 回目に残した 1 回目の止める行も、残した置き換えの中にあるものは「直った」の計算に入れる（L1）。
            // 2 回目は元の食い違いの文を直したが、その置き換えの中の別の誤りが残ったときは直ったとしない。
            // 置き換えの中にあるかは、終わりの句点を外して比べる（後ろに句を足した直しも拾う。R9）。
            const keptFirstRows = beforeRechecked.filter(r => {
              const needle = containmentNeedle(r.sentence);
              return !firstRemoved.includes(r) && Boolean(needle) && normalizedClaim(target.x2).includes(needle);
            });
            // 1 回目の残した行は置き換えの中にあると決まっているので、制度名の一致は見ない（R9）。
            const firstStops = keptFirstRows.some(blocksRepair);
            for (const c of record.corrections.filter(c => c.sentence === S)) {
              const secondStops = ownE2.some(r => blocksRepair(r) && matchesCorrection(c, r, keptPairs));
              c.after = target.x2;
              c.retry = { status: 'kept', first_after: target.first };
              c.resolved = !repair.rejected.has(c.id) && !revisedBody.includes(c.sentence) && !firstStops && !secondStops;
              if (['食い違い', '期限の書き漏れ'].includes(c.status)) {
                c.resolved = !repair.rejected.has(c.id) && secondChanges.trim().length > 0 && ownE2.some(r =>
                  r.status === '裏付けあり' && (!c.condition_mismatch || (r.type === c.type && r.subject === c.subject)) &&
                  Boolean(normalizedClaim(r.sentence)) && normalizedClaim(target.x2).includes(normalizedClaim(r.sentence))) &&
                  !firstStops && !secondStops &&
                  // 食い違いの直しは、2 回目の置き換えの中の元の誤りの文を含む文が全部裏付けられたときだけ直ったとする（N7）。
                  (c.status !== '食い違い' || c.condition_mismatch || reconfirmedOriginal(target.x2, c.sentence, ownE2));
              }
              if (c.status === '資料なし' && c.supported_numbers?.length) {
                const required = c.supported_numbers.flatMap(n => normalizedNumbers(n));
                const supported = ownE2.filter(r => r.status === '裏付けあり' && ['金額', '割合', '期限', '適用年'].includes(r.type) && normalizedClaim(r.sentence) &&
                  normalizedClaim(target.x2).includes(normalizedClaim(r.sentence))).flatMap(r => {
                  const summary = normalizedNumbers(r.claim), sentence = normalizedNumbers(r.sentence);
                  return summary.filter(n => n !== null && sentence.includes(n));
                });
                c.resolved = c.resolved && required.length > 0 && !required.includes(null) && required.every(n => supported.includes(n));
              }
              if (writerIds.length && c.generalized && REVIEW_TYPES.has(c.type) && ownE2.some(r => r.status !== '裏付けあり' && matchesCorrection(c, r, keptPairs))) c.resolved = false;
            }
          }
          // 採らなかった修正案と、再照合の指摘（正しい内容・引用・根拠）を人が確かめる箇所に残す。
          for (const [S, target] of revertedTargets) {
            const f = target.findings[0] || findings.find(x => x.sentence === S);
            if (!f) continue;
            const rows = (target.recheckRows || []).map(({ status, claim, correct, quote, evidence_id }) => ({ status, claim, correct, quote, evidence_id }));
            const evidence = [...(f.evidence || []), ...(target.recheckRows || []).flatMap(row => row.evidence || [])];
            addReviewItem({ id: f.id, sentence: S, heading: f.heading, type: f.type, subject: f.subject, claim: f.claim, s: f.s,
              status: REVERTED_FIX_REVIEW, proposal: target.proposal, recheck: rows,
              evidence: [...new Map(evidence.filter(e => e && e.id).map(e => [e.id, e])).values()] }, true);
          }
          record.repair_retry = { targets: retryTargets.size, kept: keptTargets.size, reverted: revertedTargets.size };
          if (retryCrashed) record.repair_warning = [record.repair_warning, '再照合で誤りが残った修正を元の文に戻しました（2 回目を実施できませんでした）'].filter(Boolean).join(' / ');
        }
      } else record.repair_warning = repair.reason;
    }
    const unverifiedConditions = record.claims.filter(c => c.condition_mismatch && !record.corrections.find(f => f.id === c.id)?.resolved);
    if (unverifiedConditions.length && onlyConditions && unverifiedConditions.length === findings.length) {
      // 判定が裏付けた元の文へ戻す。採れなかった条件修正の再照合結果を承認判断に混ぜない。
      revisedBody = body; record.rechecked = [];
      record.dropped = beforeRepair.dropped; record.discarded = beforeRepair.discarded;
      record.discarded_claims = beforeRepair.discarded_claims;
      record.calculated_skipped = beforeRepair.calculated; uncheckedNumeric = beforeRepair.uncheckedNumeric;
      record.review_items = beforeRepair.review;
      record.corrections = [];
      for (const c of record.claims) if (c.condition_mismatch) reviewCondition(c);
    } else for (const c of unverifiedConditions) {
      const replacement = repairPairs.get(c.sentence);
      if (replacement && replacement !== c.sentence && !findings.some(f => f.sentence === c.sentence && !f.condition_mismatch)) {
        // 置き換えが複数文でも丸ごと戻し、別の指摘で確かめた編集だけを元本文に適用する。
        repairPairs.delete(c.sentence);
        revisedBody = body;
        const edits = splitUnits(body).filter(u => !u.heading && repairPairs.has(u.text));
        for (const u of edits.sort((a,b) => b.start - a.start)) revisedBody = revisedBody.slice(0,u.start) + repairPairs.get(u.text) + revisedBody.slice(u.end);
        record.rechecked = record.rechecked.filter(r => !normalizedClaim(replacement).includes(normalizedClaim(r.sentence)));
        for (const f of record.corrections.filter(f => f.sentence === c.sentence)) { f.after = ''; f.resolved = false; }
      }
      reviewCondition(c);
      record.corrections = record.corrections.filter(f => !(f.id === c.id && f.condition_mismatch && !f.resolved));
    }
    // 直した後の本文と、題名・要約・本文の他の箇所との食い違いを探す（B）。本文は変えない（S3）。
    // 実際に本文へ入った食い違い・期限の直しがあり、直しを止めていないときだけ動く（S5）。
    const title = String(options.article_meta?.title || '');
    const summaryText = String(options.article_meta?.summary || '');
    const applied = record.corrections.filter(f => f.resolved && ['食い違い', '期限の書き漏れ'].includes(f.status) &&
      typeof f.after === 'string' && f.after && revisedBody.includes(f.after));
    if (applied.length && options.repair !== false) {
      const bodyUnits = splitUnits(revisedBody);
      const appliedByCorrection = new Map(applied.map(f => [f.id, f]));
      // 直した文が出てくる位置（全部の出現）。単位との重なりで「直した文そのもの」を判じる（R20）。
      const fixedRanges = applied.flatMap(f => {
        const ranges = [];
        for (let at = revisedBody.indexOf(f.after); at >= 0; at = revisedBody.indexOf(f.after, at + 1)) ranges.push([at, at + f.after.length]);
        return ranges;
      });
      const headingBefore = s => bodyUnits.filter(u => u.heading && u.s < s).at(-1)?.text.replace(/^\s*#{1,6}\s+/, '') || '';
      try {
        // 記録の task を consistency_check そのものにする（recheck_ を付けない）。
        rechecking = false; again = false;
        const answer = await call({ task: 'consistency_check', maxTokens: 4000, system: CONSISTENCY_SYSTEM,
          user: JSON.stringify({
            corrections: applied.map(f => ({ id: f.id, before: f.before, after: f.after, correct: f.correct || '' })),
            title, summary: summaryText,
            body: renderUnits(bodyUnits),
          }) });
        const rows = parseJson(answer);
        if (!Array.isArray(rows)) throw new Error('直した内容との食い違いの答えが配列ではありません');
        const findings = [], seen = new Set();
        let dropped = 0;
        for (const row of rows) {
          // 形の違いは答え全体を失敗にする（R16）。中身の違いだけをこの行の dropped にする。
          if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('直した内容との食い違いの行がオブジェクトではありません');
          const whereText = typeof row.where === 'string' ? row.where.trim() : '';
          const key = whereText === 'title' || whereText === 'summary' ? whereText : unitNumber(row.where);
          if (!(key === 'title' || key === 'summary' || Number.isInteger(key))) throw new Error('直した内容との食い違いの場所を読めません');
          if (typeof row.text !== 'string' || !row.text.trim()) throw new Error('直した内容との食い違いの記述を読めません');
          if (typeof row.correction !== 'string') throw new Error('直した内容との食い違いの直しの id を読めません');
          const text = row.text.trim(), correction = row.correction.trim();
          const unit = key === 'title' || key === 'summary' ? null : bodyUnits.find(u => u.s === key) || null;
          // 番号に当たる単位が無い（中身の違い）。
          if (!unit && !(key === 'title' || key === 'summary')) { dropped++; continue; }
          const targets = key === 'title' ? [title] : key === 'summary' ? [summaryText]
            : unit.heading ? [unit.text, unit.text.replace(/^\s*#{1,6}\s+/, '')] : [unit.text];
          // 記事にその文字のまま在るものだけを採る（S6）。
          if (!targets.some(target => target.includes(text))) { dropped++; continue; }
          // 直した文そのものは指摘にしない（S6・R20）。単位の範囲が直した文の範囲と重なるときだけ捨てる。
          if (unit && fixedRanges.some(([start, end]) => unit.start < end && start < unit.end)) { dropped++; continue; }
          if (!appliedByCorrection.has(correction)) { dropped++; continue; }
          const dedupe = `${key === 'title' || key === 'summary' ? key : 'body:' + key}\n${text}`;
          if (seen.has(dedupe)) continue;
          seen.add(dedupe);
          findings.push({ where: key === 'title' || key === 'summary' ? key : 'body',
            s: unit ? unit.s : null,
            ...(unit?.heading ? { heading_unit: true, heading: '' } : { heading: unit ? headingBefore(unit.s) : '' }),
            text: text.slice(0, 300),
            correction_id: correction,
            reason: typeof row.reason === 'string' ? row.reason.trim().slice(0, 300) : '',
            suggestion: typeof row.suggestion === 'string' ? row.suggestion.trim().slice(0, 300) : '' });
        }
        record.consistency = { checked: true, corrections: applied.map(f => f.id), afters: applied.map(f => f.after), findings, dropped };
      } catch (error) {
        // 中断は今の他の呼び出しと同じくそのまま投げる（S4）。
        if (options.signal?.aborted) throw error;
        record.consistency = { checked: false, failed: true, corrections: applied.map(f => f.id), afters: applied.map(f => f.after),
          findings: [], dropped: 0, error: contentModel.safeDiagnostic(error) };
      }
    }
    // 前回の照合で止めた理由を、その文字が今もそのまま在るときだけ引き継ぐ（R17）。
    const previousConsistency = options.previous_consistency && typeof options.previous_consistency === 'object' &&
      !Array.isArray(options.previous_consistency) ? options.previous_consistency : null;
    if (previousConsistency) {
      const carriedFindings = [];
      for (const f of Array.isArray(previousConsistency.findings) ? previousConsistency.findings : []) {
        if (!f || typeof f !== 'object' || Array.isArray(f) || typeof f.where !== 'string' || typeof f.text !== 'string') continue;
        if (!['title', 'summary', 'body'].includes(f.where)) continue;
        const here = f.where === 'title' ? title : f.where === 'summary' ? summaryText : revisedBody;
        if (!f.text || !here.includes(f.text)) continue;
        if (record.consistency?.findings?.some(g => g.where === f.where && g.text === f.text)) continue;
        if (carriedFindings.some(g => g.where === f.where && g.text === f.text)) continue;
        carriedFindings.push({ ...f, carried: true });
      }
      const previousAfters = (Array.isArray(options.previous_consistency_afters) ? options.previous_consistency_afters : [])
        .filter(after => typeof after === 'string' && after);
      // 今回 B が成功し、前回の直した文を全部そのまま確かめたなら、引き継がない（R24）。
      const verifiedByCurrent = record.consistency?.checked === true &&
        previousAfters.every(after => applied.some(f => f.after === after));
      const carriedFailure = previousConsistency.failed === true &&
        previousAfters.length > 0 && previousAfters.every(after => revisedBody.includes(after)) && !verifiedByCurrent;
      if (carriedFailure) {
        if (record.consistency) {
          record.consistency.failed = true;
          record.consistency.carried_failure = true;
          const currentAfters = Array.isArray(record.consistency.afters) ? record.consistency.afters : [];
          record.consistency.afters = [...new Set([...currentAfters, ...previousAfters])];
        } else {
          record.consistency = { checked: false, failed: true, carried: true, corrections: [], afters: previousAfters, findings: [], dropped: 0 };
        }
      }
      if (carriedFindings.length) {
        if (!record.consistency) record.consistency = { checked: true, carried: true, corrections: [], findings: [], dropped: 0 };
        record.consistency.findings.push(...carriedFindings);
      }
    }
    const unresolved = actionableClaims.filter(c => c.status !== '裏付けあり' && !record.corrections.find(f => f.id === c.id)?.resolved);
    const pending = [...unresolved, ...record.rechecked.filter(c => c.status !== '裏付けあり' && !(writerIds.length && c.unchanged_numeric))];
    for (const c of pending) if (!blockingFinding(c)) addReviewItem(c);
    record.remaining = pending.filter(blockingFinding);
    const mismatches = record.remaining.filter(c => ['食い違い', '期限の書き漏れ'].includes(c.status)).length;
    const consistencyBlocks = Boolean(record.consistency && (record.consistency.failed || record.consistency.findings.length > 0));
    // 数字の未照合と、種類を問わない食い違い・期限の書き漏れは引き続き止める。
    record.status = record.remaining.length || uncheckedNumeric || consistencyBlocks ? 'revise' : 'ok';
    // AI が食い違いと答えて機械が採らなかった行だけ、承認画面で目立たせる名前へ付け替える。
    record.review_items = record.review_items.map(c =>
      c.status === '資料なし' && aiRejectedContradiction(c) ? { ...c, status: AI_CONTRADICTION_REVIEW } : c);
    const repaired = record.corrections.filter(c => c.resolved).length;
    record.summary = `主張 ${record.claims.length} 件: 裏付けあり ${record.claims.filter(c => c.status === '裏付けあり').length}・修正 ${repaired}（食い違い ${record.corrections.filter(c => c.resolved && c.status === '食い違い').length}・期限 ${record.corrections.filter(c => c.resolved && c.status === '期限の書き漏れ').length}・具体を外した ${record.corrections.filter(c => c.resolved && c.generalized).length}）・残った食い違い ${mismatches}・未解決 ${record.remaining.length}・上限で未照合 ${record.dropped}${record.repair_retry?.reverted ? `・元の文に戻した ${record.repair_retry.reverted}` : ''}`;
    record.summary += `・捨てた主張 ${record.discarded}`;
    record.summary += `・人が確かめる箇所 ${record.review_items.length} 件`;
    const aiContradictions = record.review_items.filter(c => c.status === AI_CONTRADICTION_REVIEW).length;
    if (aiContradictions) record.summary += `・AI が食い違いと答えて採らなかった ${aiContradictions} 件`;
    if (record.consistency?.findings?.length) record.summary += `・直した内容と食い違う箇所 ${record.consistency.findings.length} 件`;
    if (record.consistency?.failed) record.summary += '・直した内容との食い違いを確かめられませんでした';
    if (aiSupportedNumbers.length) record.summary += `・AI 裏付けあり・数字未確認 ${aiSupportedNumbers.length} 件`;
    if (writerIds.length && record.calculated_skipped) record.summary += `・試算の数字として照合しなかった ${record.calculated_skipped} 件`;
    if (writerIds.length && missingReview.length && tooManyMissing) record.summary += '・資料なしが多いため具体を外していません';
    const outsideCount = outsideCandidateClaims(record).length;
    if (outsideCount) record.summary += `・候補の外の資料で裏付け ${outsideCount} 件`;
  } catch (error) {
    // 要約は固定文。原因は鍵を伏せた短い診断だけを error に残す（原因が分からないまま全部止まるのを防ぐ）。
    record.status = 'not_run';
    record.summary = error.emptyClaims ? '主張を抜き出せませんでした' : '照合を実施できませんでした（設定・API応答・カタログを確認してください）';
    if (!error.emptyClaims) {
      record.error = error.diagnostic || contentModel.safeDiagnostic(error);
      console.warn(`[fact-check] 照合を実施できませんでした: ${record.error}`);
    }
    revisedBody = body;
    record.corrections = [];
  }
  record.body_sha256 = bodyHash(revisedBody);
  if (record.input_chars_total > 150000) {
    const warning = `照合の入力が多い（${record.input_chars_total} 字）`;
    record.summary += ` / ${warning}`;
    console.warn(`[fact-check] ${warning}`);
  }
  if (writerIds.length) {
    const effective = [...record.claims, ...record.rechecked];
    record.summary += `・書き手の資料で判定 ${effective.filter(c => c.stage === 'A').length} 件・全体を探した ${effective.filter(c => c.stage === 'B').length} 件`;
  }
  record.summary += unresolvedSummary;
  return { body: revisedBody, record };
}

/** 確認を通った食い違いも、全体検索に根拠が無ければ段Bで判定し直す。 */
function shouldUseStageB(result, globalCandidates, refs = [], stageACandidates = []) {
  if (NO_REPAIR_REASONS.has(result.reject_reason)) return false;
  if (['食い違い', '期限の書き漏れ'].includes(result.status) && !canFinalizeStageA(result, stageACandidates)) return true;
  if (result.evidence_outside_candidates && canUseWriterEvidence(result, result.status, result.evidence.find(e => e.id === result.evidence_id), refs)) return false;
  return result.status === '資料なし' || (['食い違い', '期限の書き漏れ'].includes(result.status) &&
    !globalCandidates().some(ref => ref.id === result.evidence_id));
}

function updateMeta(raw, updates, body, removeKeys = []) {
  const m = raw.match(/^(---\r?\n)([\s\S]*?)(\r?\n---\r?\n)([\s\S]*)$/);
  if (!m) throw new Error('frontmatter がありません');
  let fm = m[2].replace(/\r/g, '');
  if (removeKeys.length) {
    const removed = new Set(removeKeys);
    let removing = false;
    fm = fm.split('\n').filter(line => {
      const key = line.match(/^([^:\s]+):/)?.[1];
      if (key) removing = removed.has(key);
      return !removing;
    }).join('\n');
  }
  for (const [key, value] of Object.entries(updates)) {
    const line = `${key}: ${['number', 'boolean'].includes(typeof value) ? value : JSON.stringify(String(value ?? ''))}`;
    const re = new RegExp(`^${key}:.*$`, 'm');
    fm = re.test(fm) ? fm.replace(re, () => line) : fm + '\n' + line;
  }
  return `---\n${fm}\n---\n${body === undefined ? m[4].replace(/\r\n/g, '\n') : body}`;
}

function applyFactResult(raw, result, options = {}) {
  const { data: meta } = matter(raw);
  const cfg = config(options);
  const ownRevise = ['revise', 'not_run'].includes(meta.fact_check_status) && meta.recommendation === 'revise' &&
    Object.hasOwn(meta, 'fact_check_prev_recommendation');
  const previous = ownRevise ? meta.fact_check_prev_recommendation : meta.recommendation || '';
  const block = result.record.status === 'revise' || (result.record.status === 'not_run' && !cfg.failOpen);
  const warnings = String(meta.review_warning || '').replace(WARNING_RE, '').replace(/(?:\s*\/\s*)+$/, '').trim();
  const stale = [...result.record.claims, ...(result.record.rechecked || [])].some(c => c.warning);
  const warning = block || result.record.status === 'not_run' || stale || result.record.repair_warning
    ? `【事実の照合】${result.record.summary}${result.record.repair_warning ? ' / ' + result.record.repair_warning : ''}${stale ? ' / 注意: 根拠の基準日が古い' : ''}【/事実の照合】` : '';
  return updateMeta(raw, {
    fact_check_version: 1, fact_check_status: result.record.status, fact_check_summary: result.record.summary,
    fact_check_model: result.record.model, fact_check_prev_recommendation: previous, fact_check_blocking: block,
    recommendation: previous === 'reject' ? 'reject' : block ? 'revise' : previous,
    review_warning: [warnings, warning].filter(Boolean).join(' / '),
  }, result.body, Object.keys(meta).filter(key => key.startsWith('fact_check_override')));
}

function recordPath(slug, dir = path.join(ROOT, 'data', 'fact-check')) {
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(slug || '')) throw new Error('照合記録のslugが不正です');
  return path.join(dir, `${slug}.json`);
}

async function checkArticle(raw, options = {}) {
  const { data: meta, content: body } = matter(raw);
  const slug = String(meta.slug || options.slug || '');
  const file = recordPath(slug, options.recordDir);
  // 前回の照合で止めた理由を引き継ぐ（R17）。読めない・壊れている記録では引き継がず、照合は続ける。
  let previousConsistency = {};
  let previousRecordConsistency = null;
  try {
    const prior = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (prior && typeof prior === 'object' && !Array.isArray(prior) && prior.slug === slug &&
        prior.consistency && typeof prior.consistency === 'object' && !Array.isArray(prior.consistency)) {
      // 新しい記録は直した文そのもの（afters）を使う。id は照合ごとに振り直されるので、無い古い記録だけ id で引く（R24）。
      const ids = new Set(Array.isArray(prior.consistency.corrections) ? prior.consistency.corrections : []);
      const afters = Array.isArray(prior.consistency.afters)
        ? prior.consistency.afters.filter(after => typeof after === 'string' && after)
        : (Array.isArray(prior.corrections) ? prior.corrections : [])
          .filter(c => c && ids.has(c.id) && typeof c.after === 'string' && c.after).map(c => c.after);
      previousConsistency = { previous_consistency: prior.consistency, previous_consistency_afters: afters };
      previousRecordConsistency = { consistency: prior.consistency, afters };
    }
  } catch (_) { /* 記録が無い・読めないときは今までどおり照合する。 */ }
  let incremental = {};
  if (typeof options.previousRaw === 'string') {
    try {
      const before = matter(options.previousRaw);
      const prior = JSON.parse(fs.readFileSync(file, 'utf8'));
      const cfg = config(options);
      const currentWriter = writerMaterials({ ...articleEvidenceOptions(meta), ...options });
      const writerMatches = JSON.stringify(prior.writer_materials || null) === JSON.stringify(currentWriter.length ? materialFingerprint(currentWriter) : null);
      const rows = [...(prior.claims || []), ...(prior.rechecked || [])];
      const validRow = c => c && typeof c.id === 'string' && typeof c.sentence === 'string' && c.sentence.trim() &&
        typeof c.subject === 'string' && c.subject.trim() && typeof c.claim === 'string' && typeof c.heading === 'string' &&
        TYPES.includes(c.type) && STATUSES.includes(c.status) && typeof c.quote === 'string' && typeof c.correct === 'string' &&
        (c.evidence_outside_candidates !== true || canUseOutsideEvidence(c, c.status) ||
          canUseWriterEvidence(c, c.status, evidenceRefs(prior, c).find(e => e.id === c.evidence_id), resolveWriterMaterials(currentWriter))) &&
        (Array.isArray(c.evidence) || (Array.isArray(c.evidence_ids) && c.evidence_ids.every(id => prior.evidence?.[id]))) &&
        (c.status === '資料なし' || (typeof c.evidence_id === 'string' && c.evidence_id && c.quote.trim()));
      if (writerMatches && prior.version === 1 && prior.logic_version === LOGIC_VERSION && prior.incremental === undefined && prior.slug === slug && before.data.slug === slug && prior.body_sha256 === bodyHash(before.content) &&
          ['ok', 'revise'].includes(prior.status) && prior.model === cfg.model && prior.provider === cfg.provider &&
          (prior.extract_model ?? prior.model) === cfg.extractModel && (prior.effort ?? null) === cfg.effort &&
          (prior.extract_effort ?? prior.effort ?? null) === cfg.extractEffort &&
          Array.isArray(prior.claims) && Array.isArray(prior.rechecked) && Array.isArray(prior.corrections) &&
          prior.dropped === 0 && prior.discarded === 0 && rows.every(validRow)) {
        const resolved = new Set(prior.corrections.filter(c => c.resolved).map(c => c.id));
        const effective = [...prior.claims.filter(c => !resolved.has(c.id)), ...prior.rechecked];
        const seen = new Set();
        const previousClaims = effective.filter(c => {
          const key = claimKey(c);
          if (seen.has(key)) return false;
          seen.add(key); return true;
        }).map(c => ({ ...c, evidence: evidenceRefs(prior, c) }));
        const validRefs = c => c.evidence.every(ref => ref && typeof ref.id === 'string' && ref.id && typeof ref.text === 'string' &&
          (!ref.text_ranges || (Array.isArray(ref.text_ranges) && ref.text_ranges.every(range => Array.isArray(range) && range.length === 2 &&
            range.every(Number.isInteger) && range[0] >= 0 && range[1] >= range[0] && range[1] <= ref.text.length)))) &&
          (c.status === '資料なし' || c.evidence.some(ref => ref.id === c.evidence_id && quoteExists(c.quote, ref))) &&
          // 旧03uで候補外資料から作られ、候補に出どころが無い保持数字は再利用しない。
          (!c.supported_numbers?.length || c.evidence.some(ref => ref.id === c.rejected_answer?.evidence));
        if (!previousClaims.every(validRefs)) throw new Error('前回の照合記録の根拠が不正です');
        incremental = { previousBody: before.content, previousClaims };
      }
    } catch (_) { /* 読めない記録は使い回さず、全体を照合する。 */ }
  }
  const result = await checkFacts(body, { ...articleEvidenceOptions(meta), ...options, ...incremental, ...previousConsistency,
    article_meta: { title: String(meta.title || ''), summary: String(meta.summary || '') } });
  result.record.slug = slug;
  // 照合できなかった回も、前回の止めた理由を記録に残して引き継ぎを切らさない（R25）。
  // 状態・要約・止めるかは今の not_run の扱いのまま変えない。
  if (result.record.status === 'not_run' && !result.record.consistency && previousRecordConsistency) {
    const prior = previousRecordConsistency.consistency;
    const findings = (Array.isArray(prior.findings) ? prior.findings : [])
      .filter(f => f && typeof f === 'object' && !Array.isArray(f))
      .map(f => ({ ...f, carried: true }));
    result.record.consistency = { ...prior, carried: true, findings, afters: previousRecordConsistency.afters };
  }
  if (options.persist !== false) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(compactRecord(result.record), null, 2) + '\n', 'utf8');
  }
  return { ...result, content: applyFactResult(raw, result, options), recordFile: file };
}

/** 下書きと公開済み記事の照合に、同じ記事資料を渡す。 */
function articleEvidenceOptions(meta) {
  return { tax_terms: meta.tax_terms, source_bundle: meta.source_bundle, tax_domain: meta.tax_domain, source_url: meta.source_url,
    // 記事の分野に合う Q&A を選ぶ語。書き手に Q&A を渡すとき（buildQaBlockForTopic）と同じ欄。
    qa_scope_text: [meta.tax_terms, meta.pain_point, meta.primary_question, meta.reader_problem, meta.search_intent, meta.title]
      .filter(Boolean).join(' '),
    source_supplements: [...(Array.isArray(meta.source_supplements) ? meta.source_supplements : []),
      ...[2, 3, 4].filter(n => meta[`source_${n}_url`]).map(n => ({ url: meta[`source_${n}_url`] }))],
    ...(meta.fact_materials ? { writer_materials: String(meta.fact_materials).split(';').filter(Boolean) } : {}) };
}

/** 再生成モデルに照合の管理項目や既存の品質判定を書き換えさせない。 */
function inheritFactMetadata(original, regenerated) {
  const { data: before } = matter(original);
  const { data: after } = matter(regenerated);
  const planned = Object.hasOwn(before, 'fact_plan_status');
  const updates = Object.fromEntries(Object.entries(before).filter(([key]) => key.startsWith('fact_check_') && !key.startsWith('fact_check_override')));
  for (const key of ['fact_plan_status', 'fact_plan', 'fact_plan_missing', 'fact_materials']) {
    if (before[key] !== undefined) updates[key] = before[key];
  }
  if (before.fact_materials && after.fact_materials) {
    const recorded = String(before.fact_materials).split(';');
    const added = String(after.fact_materials).split(';').filter(id => !planned || recorded.includes(id) || resolveWriterMaterials([id]).length);
    updates.fact_materials = [...new Set([...recorded, ...added])].filter(Boolean).join(';');
  }
  if (before.fact_check_version) {
    const previousWarning = String(before.review_warning || '');
    const addedWarning = String(after.review_warning || '').replace(WARNING_RE, '').replace(/(?:\s*\/\s*)+$/, '').trim();
    const previousParts = planned ? previousWarning.split(' / ').map(part => part.trim().replace(/^(?:\s*\/\s*)+/, '')).filter(Boolean) : [];
    const addedParts = planned ? addedWarning.split(' / ').map(part => part.trim().replace(/^(?:\s*\/\s*)+/, '')).filter(Boolean) : [];
    const addedOtherWarning = planned
      ? addedParts.some(part => !part.startsWith('計画:') && !previousParts.includes(part))
      : addedWarning && !previousWarning.includes(addedWarning);
    const newBlocking = after.recommendation === 'reject' ||
      (after.recommendation === 'revise' && (before.recommendation !== 'revise' || addedOtherWarning));
    updates.recommendation = newBlocking ? after.recommendation : before.recommendation || '';
    if (newBlocking) updates.fact_check_prev_recommendation = after.recommendation;
    updates.review_warning = planned ? [...new Set([...previousParts, ...addedParts])].join(' / ')
      : [previousWarning, addedOtherWarning ? addedWarning : ''].filter(Boolean).join(' / ');
  } else if (before.recommendation === 'revise' || before.recommendation === 'reject') {
    updates.recommendation = before.recommendation;
  }
  const removeKeys = Object.keys(after).filter(key => key.startsWith('fact_check_override'));
  return Object.keys(updates).length || removeKeys.length ? updateMeta(regenerated, updates, undefined, removeKeys) : regenerated;
}

module.exports = { extractClaims, judgeClaims, searchEvidence, repairBody, repairInstructions, checkFacts, checkArticle,
  articleEvidenceOptions,
  applyFactResult, updateMeta, recordPath, changedText, preservesOtherText, normalizedQuote, sourceDate, config, inheritFactMetadata, secondReplacement,
  normalizeBody, bodyHash, compactRecord, evidenceRefs, outsideCandidateClaims, normalizedNumbers, sufficientQuote, quoteParts, correctionPairs, supportNumbersFromSiblings, WARNING_RE,
  LOGIC_VERSION, AI_CONTRADICTION_REVIEW, aiRejectedContradiction, boundaryMarks, boundaryMismatch,
  quoteBoundaryMarks, QUOTE_NOT_IN_SOURCE_REASON, REVERTED_FIX_REVIEW };
