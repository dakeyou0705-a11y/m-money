// =============================================================
// textinput.js : 文章入力の読み取り（ルールベースの解析）【STEP 6】
//
// 「昨日コンビニで580円使った」のような文章から、日付・金額・種類・店舗・商品・カテゴリー・口座などを読み取ります。
// ・有料のAIや外部のサービスは使いません。決まったルール（言葉の並び方）だけで、この端末の中で読み取ります。
// ・読み取るだけで、保存はしません。保存は確認画面でユーザーが「保存」を押したときだけ行います。
// ・分からない項目・あいまいな項目は issues（要確認）に入れます。要確認がある間は、そのままでは保存できません。
// ・入力した文章そのものは、どこにも保存しません。
//
// parseText(文章) の戻り値：
//   mode: 'record'（記録する文章） / 'query'（質問） / 'budget'（予算の設定【STEP 8】） / 'guide'（画面での操作を案内）
//         / 'unsupported'（まだ使えない機能） / 'unknown'（読み取れない） / 'empty'
//   mode = 'record' のとき：
//     target   'transaction'（実績） / 'plan'（予定） / 'recurring'（定期設定）
//     kind     'expense'（支出） / 'income'（収入） / 'transfer'（振替） / 'invest'（投資。investMode: 'buy'|'sell'）
//     amount, date, recurrence, startDate, store, item, name,
//     categoryId, subcategoryId, categorySource('dictionary'|'name'|'keyword'|null),
//     paymentMethod, accountId, cardId, fromAccountId, toAccountId, transferKind, holdingId, paidBy, jobId,
//     defaults … 文章に書かれていないので、いつもの初期値を入れた項目の名前
//     issues   … 要確認（[{ field, message }]）。1つでもあれば「この内容で保存」はできない
//     notes    … 補足（保存はできる）
//   mode = 'query' のとき：query（質問の内容。答えは textquery.js で計算する）
//   mode = 'budget' のとき【STEP 8】：scope('total'|'category'), categoryId, amount, fromMonth, current(今の予算), later, issues, notes
//   mode = 'guide' のとき【STEP 8】：title, message, link（貯金目標の登録など、画面で操作するものの案内）
// =============================================================

import { DEFAULT_CATEGORIES, categoriesOfType, categoryLabel, findCategory } from './categories.js';
import { classify, findEntryByName, getDictionary, normalizeName } from './dictionary.js';
import { accountName, findAccount, findHolding, getAccounts, getHoldings, holdingName } from './assets.js';
import { findCard, getActiveCards } from './cards.js';
import { findJob, getActiveJobs, isPayrollRecord, payDateFor } from './jobs.js';
import { defaultPaymentMethod, listAllTransactions, paymentMethodsFor } from './transactions.js';
import { listAllPlans } from './plans.js';
import { FREQUENCIES, WEEKDAY_LABELS, getRecurrings } from './recurrings.js';
import { budgetAmountError, budgetKey, budgetsForMonth, effectiveBudget, laterChanges } from './budgets.js';
import {
  MAX_AMOUNT,
  addDays,
  dayOfMonth,
  formatAmountInput,
  isValidDateString,
  parseDateString,
  shiftMonth,
  todayString,
} from './utils.js';
import { defaultAccountFor } from './views/transaction-form.js';

const pad2 = (n) => String(n).padStart(2, '0');
const formatMonthKey = (key) => `${Number(key.slice(0, 4))}年${Number(key.slice(5, 7))}月`;
const HARD = '\u0000'; // 読み取り済みの部分の印（言葉の区切りとして扱う）
const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/* =============================================================
 * 文字をそろえる
 * ============================================================= */

/** 読み取りやすい形にそろえる（全角英数字→半角、「1,200」→「1200」、空白をまとめる） */
function prepare(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/(\d),(?=\d{3}(?!\d))/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 名前を探すための形（ひらがな→カタカナ・小文字。文字の数と位置は変えない） */
function fold(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
}

/**
 * 読み取り作業用の文字列。読み取った部分は HARD の印に置き換えて、二重に読み取らないようにする
 * （文字の位置は変えないので、元の文章と同じ位置を指せる）
 */
function createWork(p) {
  const chars = p.split('');
  return {
    get text() {
      return chars.join('');
    },
    consume(start, end) {
      for (let i = start; i < end; i += 1) chars[i] = HARD;
    },
  };
}

/** 正規表現に合う部分を（前から順に）探す。handler が true を返したら、その部分を読み取り済みにする */
function takeEach(work, re, handler) {
  const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`;
  const regex = new RegExp(re.source, flags);
  for (const m of work.text.matchAll(regex)) {
    if (m[0].includes(HARD)) continue;
    if (handler(m)) work.consume(m.index, m.index + m[0].length);
  }
}

/** 正規表現に合う最初の部分を読み取る（見つからなければ null） */
function takeFirst(work, re) {
  let found = null;
  takeEach(work, re, (m) => {
    if (found) return false;
    found = m;
    return true;
  });
  return found;
}

/* =============================================================
 * 金額
 * ============================================================= */

const KANJI_DIGITS = { 〇: 0, 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const SMALL_UNITS = { 十: 10, 百: 100, 千: 1000 };
const BIG_UNITS = { 万: 10000, 億: 100000000 };

/** 「1万5千」「三千五百」「1.5万」「12000」などを数にする（読めなければ NaN） */
export function parseJapaneseNumber(raw) {
  const s = String(raw).replace(/[〇零一二三四五六七八九]/g, (c) => String(KANJI_DIGITS[c]));
  if (!/^[0-9.十百千万億]+$/.test(s)) return NaN;
  let total = 0;
  let section = 0;
  let digits = '';
  const num = () => (digits === '' ? null : Number(digits));
  for (const c of s) {
    if (/[0-9.]/.test(c)) {
      digits += c;
    } else if (SMALL_UNITS[c]) {
      section += (num() ?? 1) * SMALL_UNITS[c];
      digits = '';
    } else if (BIG_UNITS[c]) {
      const block = section + (num() ?? 0);
      total += (block || 1) * BIG_UNITS[c];
      section = 0;
      digits = '';
    }
  }
  total += section + (num() ?? 0);
  return Number.isFinite(total) ? total : NaN;
}

const AMOUNT_RE = /(¥\s*)?((?:\d+(?:\.\d+)?|[〇零一二三四五六七八九十百千])(?:\d|\.\d|[〇零一二三四五六七八九十百千万億])*)\s*(円)?/g;

/** 文章の中の金額をすべて読み取る（「850円」「1万円」「¥1,200」「三千円」「1万」など） */
function extractAmounts(work) {
  const found = [];
  const text = work.text;
  takeEach(work, AMOUNT_RE, (m) => {
    const [, yen, body, en] = m;
    // 「円」「¥」が付いていない数は、「1万」「5千」のように数字＋万・千の形だけを金額とみなす（「25日」「千葉」などと区別する）
    const plainUnit = /^\d+(?:\.\d+)?[万千]/.test(body);
    if (!yen && !en && !plainUnit) return false;
    // 「100円ショップ」「百円均一」などのお店の名前は金額ではない
    if (en && /^\s*(?:ショップ|均一?|ストア|ローソン|ハウス)/.test(text.slice(m.index + m[0].length))) return false;
    const value = parseJapaneseNumber(body);
    if (!Number.isInteger(value) || value <= 0) return false;
    found.push({ value, text: m[0].trim() });
    return true;
  });
  return found;
}

/* =============================================================
 * 日付・繰り返し
 * ============================================================= */

const WEEKDAY_CHARS = '日月火水木金土';
const toDate = (y, m, d) => {
  const s = `${y}-${pad2(m)}-${pad2(d)}`;
  return isValidDateString(s) ? s : null;
};
const mondayIndex = (date) => (parseDateString(date).getDay() + 6) % 7; // 月曜=0 … 日曜=6
const weekdayIndex = (ch) => WEEKDAY_CHARS.indexOf(ch); // 日曜=0 … 土曜=6

/** 「先週の金曜」などの日付（週は月曜はじまり） */
function weekdayInWeek(today, weekOffset, ch) {
  const monday = addDays(today, -mondayIndex(today) + weekOffset * 7);
  return addDays(monday, (weekdayIndex(ch) + 6) % 7);
}

/** その曜日で、今日以前のいちばん近い日（past）／今日以降のいちばん近い日（future） */
function nearestWeekday(today, ch, direction) {
  const diff = (weekdayIndex(ch) - parseDateString(today).getDay() + 7) % 7;
  return direction === 'future' ? addDays(today, diff) : addDays(today, diff === 0 ? 0 : diff - 7);
}

const MONTH_OFFSETS = { 先々月: -2, 先月: -1, 今月: 0, 来月: 1, 再来月: 2 };
const WEEK_OFFSETS = { 先々週: -2, 先週: -1, 今週: 0, 来週: 1, 再来週: 2 };
const DAY_WORDS = [
  { re: /一昨日|おととい/, offset: -2 },
  { re: /昨日|きのう|昨晩|昨夜/, offset: -1 },
  { re: /明後日|あさって/, offset: 2 },
  { re: /明日|あした|あす(?![^\s\u0000、。])/, offset: 1 },
  { re: /今日|きょう|本日|今朝|今夜|今晩/, offset: 0 },
];

/**
 * 1つの日付を読み取る
 * 戻り値：{ date, adjust } ／ 見つからなければ null。日付が正しくなければ { invalid: true }
 * adjust … 年・月・週が書かれていないので、文章の時制に合わせてずらしてよい日付（'year' | 'month' | 'week'）
 */
function extractDate(work, today) {
  const [ty, tm] = today.split('-').map(Number);
  let m;
  if ((m = takeFirst(work, /(\d{4})\s*[年/\-.]\s*(\d{1,2})\s*[月/\-.]\s*(\d{1,2})\s*日?/))) {
    const date = toDate(Number(m[1]), Number(m[2]), Number(m[3]));
    return date ? { date } : { invalid: true };
  }
  if ((m = takeFirst(work, /(先々月|先月|今月|来月|再来月)\s*(?:の\s*)?(\d{1,2})\s*日/))) {
    const date = toDate(...shiftMonth(today.slice(0, 7), MONTH_OFFSETS[m[1]]).split('-').map(Number), Number(m[2]));
    return date ? { date } : { invalid: true };
  }
  if ((m = takeFirst(work, /(先々月|先月|今月|来月|再来月)\s*(?:の\s*)?(?:月?末|終わり)/))) {
    return { date: dayOfMonth(shiftMonth(today.slice(0, 7), MONTH_OFFSETS[m[1]]), 31) };
  }
  if ((m = takeFirst(work, /(\d{1,2})\s*月\s*(\d{1,2})\s*日/)) || (m = takeFirst(work, /(?<![\d/])(\d{1,2})\/(\d{1,2})(?![\d/])/))) {
    const date = toDate(ty, Number(m[1]), Number(m[2]));
    return date ? { date, adjust: 'year' } : { invalid: true };
  }
  if ((m = takeFirst(work, /(\d{1,3})\s*日\s*(前|後)/))) {
    return { date: addDays(today, m[2] === '前' ? -Number(m[1]) : Number(m[1])) };
  }
  for (const { re, offset } of DAY_WORDS) {
    if (takeFirst(work, re)) return { date: addDays(today, offset) };
  }
  if ((m = takeFirst(work, /(先々週|先週|今週|来週|再来週)\s*(?:の\s*)?([日月火水木金土])\s*曜\s*日?/))) {
    return { date: weekdayInWeek(today, WEEK_OFFSETS[m[1]], m[2]) };
  }
  if ((m = takeFirst(work, /([日月火水木金土])\s*曜\s*日?/))) {
    return { weekday: m[1], adjust: 'week' };
  }
  if (takeFirst(work, /月末/)) return { date: dayOfMonth(today.slice(0, 7), 31) };
  if ((m = takeFirst(work, /(?<![\d月/])(\d{1,2})\s*日(?!\s*(?:前|後|間|分|目|おき|ごと))/))) {
    const date = toDate(ty, tm, Number(m[1]));
    return date ? { date, adjust: 'month' } : { invalid: true };
  }
  return null;
}

/** 年・月・週が書かれていない日付を、時制（過去・未来）に合わせて決める */
function resolveDate(info, { preferPast, preferFuture }, today) {
  if (info.adjust === 'week') return nearestWeekday(today, info.weekday, preferFuture ? 'future' : 'past');
  let date = info.date;
  const sameMonth = date.slice(0, 7) === today.slice(0, 7);
  if (info.adjust === 'year' && !sameMonth) {
    const [y, mo, d] = date.split('-').map(Number);
    if (preferPast && date > today) date = toDate(y - 1, mo, d) || date;
    if (preferFuture && date < today) date = toDate(y + 1, mo, d) || date;
  }
  if (info.adjust === 'month') {
    const day = Number(date.slice(8));
    if (preferPast && date > today) date = dayOfMonth(shiftMonth(today.slice(0, 7), -1), day);
    if (preferFuture && date < today) date = dayOfMonth(shiftMonth(today.slice(0, 7), 1), day);
  }
  return date;
}

/** 繰り返し（毎月25日・毎年11月・毎週金曜 など）を読み取る */
function extractRecurrence(work, issues) {
  let m;
  let rule = null;
  if ((m = takeFirst(work, /毎月\s*(?:の\s*)?(\d{1,2})\s*日/))) rule = { frequency: 'monthly', monthDay: Number(m[1]) };
  else if (takeFirst(work, /毎月\s*(?:の\s*)?(?:月?末|最終日|終わり)/)) rule = { frequency: 'monthly', monthDay: 31 };
  else if ((m = takeFirst(work, /毎年\s*(?:の\s*)?(\d{1,2})\s*月\s*(?:の\s*)?(?:(\d{1,2})\s*日|(末))?/))) {
    const month = Number(m[1]);
    rule = { frequency: 'yearly', month, monthDay: m[2] ? Number(m[2]) : m[3] ? MONTH_DAYS[month - 1] || null : null };
  } else if ((m = takeFirst(work, /毎週\s*(?:の\s*)?([日月火水木金土])\s*曜?\s*日?/))) {
    rule = { frequency: 'weekly', weekday: weekdayIndex(m[1]) };
  } else if ((m = takeFirst(work, /隔週\s*(?:の\s*)?(?:([日月火水木金土])\s*曜\s*日?)?/))) {
    rule = { frequency: 'interval', interval: 2, intervalUnit: 'week', weekday: m[1] ? weekdayIndex(m[1]) : null };
  } else if ((m = takeFirst(work, /(\d{1,2})\s*(日|週間?|か月|ヶ月|カ月|ケ月|ヵ月|ヵ月)\s*(ごと|毎|おき)/))) {
    const unit = m[2].startsWith('日') ? 'day' : m[2].startsWith('週') ? 'week' : 'month';
    rule = { frequency: 'interval', interval: Number(m[1]), intervalUnit: unit };
    if (m[3] === 'おき') issues.push({ field: 'recurrence', message: '「〜おき」は数え方があいまいなため、入力画面で間隔を確認してください。' });
  } else if (takeFirst(work, /毎日/)) rule = { frequency: 'daily' };
  else if (takeFirst(work, /毎週/)) rule = { frequency: 'weekly', weekday: null };
  else if (takeFirst(work, /毎月/)) rule = { frequency: 'monthly', monthDay: null };
  else if (takeFirst(work, /毎年/)) rule = { frequency: 'yearly', month: null, monthDay: null };
  if (!rule) return null;

  // 「毎月」だけで日にちが別の場所に書かれている場合（例：毎月、25日に）
  const needDay = rule.frequency === 'monthly' || rule.frequency === 'yearly' || (rule.frequency === 'interval' && rule.intervalUnit === 'month');
  const needWeekday = rule.frequency === 'weekly' || (rule.frequency === 'interval' && rule.intervalUnit === 'week');
  if (needDay && !rule.monthDay) {
    if ((m = takeFirst(work, /(?<![\d月/])(\d{1,2})\s*日(?!\s*(?:前|後|間|分|目))/))) rule.monthDay = Number(m[1]);
    else if (takeFirst(work, /月?末/)) rule.monthDay = 31;
  }
  if (needWeekday && rule.weekday == null && (m = takeFirst(work, /([日月火水木金土])\s*曜\s*日?/))) rule.weekday = weekdayIndex(m[1]);

  // 足りない項目・ありえない日付
  if (rule.frequency === 'yearly' && !(rule.month >= 1 && rule.month <= 12)) {
    issues.push({ field: 'recurrence', message: rule.month ? '月が正しくありません。' : '何月に発生するか分かりません（例：「毎年11月10日に」）。' });
  }
  if (needDay) {
    if (!rule.monthDay) issues.push({ field: 'recurrence', message: '何日に発生するか分かりません（例：「毎月25日に」「毎年11月10日に」）。' });
    else if (rule.monthDay < 1 || rule.monthDay > 31) issues.push({ field: 'recurrence', message: '日にちが正しくありません。' });
    else if (rule.frequency === 'yearly' && rule.month >= 1 && rule.month <= 12 && rule.monthDay > MONTH_DAYS[rule.month - 1]) {
      issues.push({ field: 'recurrence', message: `${rule.month}月に${rule.monthDay}日はありません。` });
    }
  }
  if (needWeekday && rule.weekday == null) issues.push({ field: 'recurrence', message: '何曜日に発生するか分かりません（例：「毎週金曜に」）。' });
  if (rule.frequency === 'interval' && !(rule.interval >= 1 && rule.interval <= 99)) {
    issues.push({ field: 'recurrence', message: '間隔は1〜99の数で入力してください。' });
  }
  return rule;
}

/** 定期設定の開始日（「来月から」「1月から」「12月25日から」）。書かれていなければ null */
function extractStartDate(work, today) {
  const [ty, tm] = today.split('-').map(Number);
  let m;
  if ((m = takeFirst(work, /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*から/))) return toDate(Number(m[1]), Number(m[2]), Number(m[3]));
  if ((m = takeFirst(work, /(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*から/)) || (m = takeFirst(work, /(\d{1,2})\/(\d{1,2})\s*から/))) {
    const month = Number(m[1]);
    return toDate(month < tm ? ty + 1 : ty, month, Number(m[2]));
  }
  if ((m = takeFirst(work, /(\d{4})\s*年\s*(\d{1,2})\s*月\s*から/))) return toDate(Number(m[1]), Number(m[2]), 1);
  if ((m = takeFirst(work, /(\d{1,2})\s*月\s*から/))) {
    const month = Number(m[1]);
    return toDate(month < tm ? ty + 1 : ty, month, 1);
  }
  if ((m = takeFirst(work, /(今月|来月|再来月)\s*から/))) return `${shiftMonth(today.slice(0, 7), MONTH_OFFSETS[m[1]])}-01`;
  if ((m = takeFirst(work, /(今日|本日|明日)\s*から/))) return m[1] === '明日' ? addDays(today, 1) : today;
  return null;
}

/* =============================================================
 * 口座・支払方法・カード・投資商品・バイト先
 * ============================================================= */

/** 一般的な言い方（どの口座か名前が書かれていないとき） */
const GENERIC_ACCOUNT_WORDS = [
  { kinds: ['securities'], label: '証券口座', re: /証券口座|証券/ },
  { kinds: ['cash'], label: '財布（現金）', re: /お?財布|お?さいふ|サイフ|現金|手持ち|手元/ },
  { kinds: ['bank'], label: '銀行口座', re: /銀行口座|銀行|預金口座|普通預金|預金|ATM|口座/i },
  { kinds: ['emoney', 'prepaid'], label: '電子マネー', re: /電子マネー|プリペイド/ },
];

/** 言葉のすぐ後ろの助詞から、その口座の役割を決める（から：お金が出る側 / に・へ：入る側 / で：支払いに使った） */
function particleAfter(p, end) {
  const rest = p.slice(end).replace(/^\s+/, '');
  const m = /^(から|より|まで|で|に|へ|の|を|は|が)/.exec(rest);
  if (!m) return { role: 'mention', length: 0 };
  const role = { から: 'from', より: 'from', まで: 'to', に: 'to', へ: 'to', で: 'via', の: 'of', を: 'obj', は: 'topic', が: 'topic' }[m[1]];
  return { role, length: p.length - end - rest.length + m[1].length };
}

/** 口座の名前で探すときの名前（例：〇〇銀行 → 「〇〇銀行」「〇〇」） */
function accountSearchNames(account) {
  const names = new Set([account.name, account.institution, accountName(account)]);
  if (account.institution) names.add(account.institution.replace(/(銀行|証券|信用金庫|信金)$/, ''));
  return [...names].map((n) => fold(String(n || '').trim())).filter((n) => n.length >= 2);
}

/** 名前が文章のどこにあるか（長い名前を優先し、重ならないように選ぶ） */
function findNameSpans(foldedText, candidates) {
  const spans = [];
  for (const c of candidates) {
    for (const name of c.names) {
      let from = 0;
      for (;;) {
        const index = foldedText.indexOf(name, from);
        if (index < 0) break;
        spans.push({ ...c, start: index, end: index + name.length });
        from = index + 1;
      }
    }
  }
  spans.sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start);
  const chosen = [];
  for (const s of spans) {
    if (chosen.some((c) => s.start < c.end && c.start < s.end)) continue;
    chosen.push(s);
  }
  return chosen.sort((a, b) => a.start - b.start);
}

/** 文章の中の口座（名前・一般的な言い方）を探す */
function scanAccounts(work, p) {
  const active = getAccounts().filter((a) => !a.archived);
  const specific = findNameSpans(fold(work.text), active.map((a) => ({ account: a, names: accountSearchNames(a) })));
  const mentions = [];
  for (const s of specific) {
    const { role, length } = particleAfter(p, s.end);
    mentions.push({ account: s.account, candidates: [s.account], label: accountName(s.account), role, start: s.start });
    work.consume(s.start, s.end + length);
  }
  for (const g of GENERIC_ACCOUNT_WORDS) {
    takeEach(work, g.re, (m) => {
      const end = m.index + m[0].length;
      const { role, length } = particleAfter(p, end);
      const candidates = active.filter((a) => g.kinds.includes(a.kind));
      mentions.push({ account: candidates.length === 1 ? candidates[0] : null, candidates, label: g.label, role, start: m.index, generic: true });
      work.consume(end, end + length);
      return true;
    });
  }
  return mentions.sort((a, b) => a.start - b.start);
}

/** 支払方法の言葉（デビット → クレジット の順に調べる。「デビットカードで」を「カードで」と間違えないため） */
const METHOD_WORDS = [
  { id: 'debit', re: /デビット(?:カード)?\s*(?:で|払い|決済)?/i },
  { id: 'credit', re: /(?:クレジット(?:カード)?|クレカ)\s*(?:で|払い|決済)?|カード\s*(?:で|払い|決済)/i },
  { id: 'paypay', re: /paypay|ペイペイ/i },
  { id: 'emoney', re: /電子マネー|suica|スイカ|pasmo|パスモ|icoca|イコカ|nanaco|ナナコ|waon|ワオン|edy|エディ|quicpay|クイックペイ|交通系/i },
  { id: 'bank', re: /銀行振込|振り?込み?|振込|口座振替|引き?落と(?:し|され)?/ },
  { id: 'cash', re: /現金|キャッシュ(?!バック|レス)/ },
];

function scanMethod(work, p) {
  for (const w of METHOD_WORDS) {
    if (!w.re.test(p)) continue;
    takeEach(work, w.re, () => true);
    return w.id;
  }
  return null;
}

/** 名前で探す（カード・投資商品・バイト先） */
function scanByName(work, list, nameOf) {
  const spans = findNameSpans(
    fold(work.text),
    list.map((item) => ({ item, names: [fold(String(nameOf(item) || '').trim())].filter((n) => n.length >= 2) })),
  );
  spans.forEach((s) => work.consume(s.start, s.end));
  return spans[0]?.item || null;
}

/**
 * 投資商品を名前の一部で探す（例：「全世界株式」→「全世界株式インデックス」）
 * 文章の言葉のかたまり（3文字以上）を名前に含む投資商品が1つだけなら、それを返す
 */
function holdingByPartialName(text) {
  const active = getHoldings().filter((h) => !h.archived);
  // 「全世界株式の評価額」のような「〇〇の△△」は、「の」の前後に分けて調べる
  const words = splitChunks(text).flatMap((chunk) => chunk.text.split('の'));
  for (const raw of words) {
    const word = fold(raw.replace(/\s+/g, ''));
    if (word.length < 3) continue;
    const hits = active.filter((h) => fold(h.name.replace(/\s+/g, '')).includes(word));
    if (hits.length === 1) return hits[0];
  }
  return null;
}

/** 口座の種類から、支払方法（受取方法）を決める */
function methodForAccount(account, type) {
  if (!account) return null;
  if (account.kind === 'cash') return 'cash';
  if (account.kind === 'bank') return 'bank';
  if (account.kind === 'emoney' || account.kind === 'prepaid') return /paypay|ペイペイ/i.test(accountName(account)) ? 'paypay' : 'emoney';
  return paymentMethodsFor(type).some((m) => m.id === 'other') ? 'other' : null;
}

/* =============================================================
 * カテゴリー（分類辞書 → カテゴリー名 → よく使う言葉）
 * ============================================================= */

/**
 * よく使う言葉とカテゴリーの対応（最初から入っているカテゴリーに合わせた、一般的な言葉だけ）
 * お店の名前は入れていません（お店ごとの分類は、分類辞書で自分で登録します）
 */
const KEYWORDS = [
  // ---------- 支出 ----------
  ['expense', 'exp-food', 'exp-food-eatout', '昼食 昼ご飯 昼ごはん お昼 ランチ 夕食 晩ご飯 晩ごはん 夜ご飯 夜ごはん 夕飯 朝食 朝ご飯 朝ごはん モーニング ディナー 外食 飲み会 居酒屋 レストラン ラーメン 焼肉 寿司 お寿司 定食 ファミレス ハンバーガー 学食 社食'],
  ['expense', 'exp-food', 'exp-food-grocery', 'スーパー 食料品 食材 野菜 果物 お米 お肉 お魚 牛乳 調味料'],
  ['expense', 'exp-food', 'exp-food-conveni', 'コンビニ'],
  ['expense', 'exp-food', 'exp-food-cafe', 'カフェ コーヒー 喫茶 喫茶店 カフェラテ'],
  ['expense', 'exp-food', 'exp-food-snack', 'お菓子 おやつ スナック ジュース 飲み物 ドリンク アイス お茶 ペットボトル チョコ'],
  ['expense', 'exp-food', null, '食費 食事 ご飯 ごはん 弁当 お弁当 おにぎり パン屋'],
  ['expense', 'exp-daily', 'exp-daily-consumable', '消耗品 洗剤 ティッシュ トイレットペーパー シャンプー ボディソープ 歯ブラシ 歯磨き粉 電池 ゴミ袋 マスク'],
  ['expense', 'exp-daily', 'exp-daily-goods', '生活用品 雑貨 100均 百均 100円ショップ 百円ショップ ドラッグストア'],
  ['expense', 'exp-daily', 'exp-daily-furniture', '家具 家電 電化製品 冷蔵庫 洗濯機 掃除機 エアコン ドライヤー'],
  ['expense', 'exp-transport', 'exp-transport-train', '電車 切符 定期券 新幹線 地下鉄'],
  ['expense', 'exp-transport', 'exp-transport-bus', 'バス代 高速バス 夜行バス 路線バス'],
  ['expense', 'exp-transport', 'exp-transport-taxi', 'タクシー'],
  ['expense', 'exp-transport', 'exp-transport-gas', 'ガソリン 給油 駐車場 高速代 高速料金'],
  ['expense', 'exp-transport', null, '交通費 運賃 乗車券'],
  ['expense', 'exp-hobby', 'exp-hobby-game', 'ゲーム 課金 ガチャ'],
  ['expense', 'exp-hobby', 'exp-hobby-live', 'ライブ コンサート チケット ファンクラブ フェス グッズ 遠征'],
  ['expense', 'exp-hobby', 'exp-hobby-music', '音楽 CD レコード'],
  ['expense', 'exp-hobby', 'exp-hobby-travel', '旅行 ホテル 宿泊 旅館 観光'],
  ['expense', 'exp-hobby', 'exp-hobby-subscription', 'サブスク サブスクリプション 月額 動画配信 音楽配信'],
  ['expense', 'exp-hobby', null, '映画 カラオケ 漫画 マンガ 書籍 雑誌 趣味 娯楽 遊び'],
  ['expense', 'exp-health', 'exp-health-gym', 'ジム フィットネス ヨガ'],
  ['expense', 'exp-health', 'exp-health-medical', '病院 医療 歯医者 診察 通院 薬代 お薬 薬局 クリニック 整体'],
  ['expense', 'exp-health', 'exp-health-beauty', '美容院 美容室 散髪 ヘアカット 床屋 化粧品 コスメ ネイル エステ'],
  ['expense', 'exp-health', 'exp-health-clothes', '洋服 衣服 衣類 シャツ ズボン スニーカー'],
  ['expense', 'exp-fixed', 'exp-fixed-rent', '家賃 管理費 共益費'],
  ['expense', 'exp-fixed', 'exp-fixed-phone', '携帯代 スマホ代 携帯料金 スマホ料金 通信費 ネット代 インターネット Wi-Fi 光回線'],
  ['expense', 'exp-fixed', 'exp-fixed-utility', '電気代 電気料金 ガス代 ガス料金 水道代 水道料金 光熱費'],
  ['expense', 'exp-fixed', 'exp-fixed-insurance', '保険 保険料'],
  ['expense', 'exp-study', 'exp-study-textbook', '教科書 参考書 教材 問題集'],
  ['expense', 'exp-study', 'exp-study-stationery', '文房具 文具 ボールペン シャーペン 消しゴム ルーズリーフ'],
  ['expense', 'exp-study', 'exp-study-license', '資格 検定 受験料 模試'],
  ['expense', 'exp-study', null, '学費 授業料 塾代'],
  // ---------- 収入 ----------
  ['income', 'inc-parttime', null, 'バイト代 アルバイト代 バイト アルバイト'],
  ['income', 'inc-salary', null, '給料 給与 月給 賃金'],
  ['income', 'inc-bonus', null, 'ボーナス 賞与 臨時収入 お年玉 ご祝儀 謝礼'],
  ['income', 'inc-refund', null, '返金 払い戻し キャッシュバック 返品'],
  ['income', 'inc-reimburse', null, '立替 立て替え 立替金 割り勘'],
  ['income', 'inc-other', null, 'お小遣い おこづかい 小遣い 仕送り'],
].flatMap(([type, cat, sub, words]) =>
  words.split(' ').map((word) => ({ type, cat, sub, word, norm: normalizeName(word) })).filter((k) => k.norm.length >= 2),
);

/** 最初から入っている小カテゴリーの名前（カテゴリーが変更・削除されたときに、名前で探し直すため） */
const DEFAULT_SUB_NAMES = new Map(DEFAULT_CATEGORIES.flatMap((c) => (c.subs || []).map((s) => [s.id, s.name])));
const DEFAULT_CAT_NAMES = new Map(DEFAULT_CATEGORIES.map((c) => [c.id, c.name]));

/** よく使う言葉の対応を、今のカテゴリーに当てはめる（削除・名前変更されていても、できるだけ探す） */
function keywordTarget(k, type) {
  const category = findCategory(k.cat);
  if (category && category.type === type) {
    const sub = k.sub && (category.subs || []).find((s) => s.id === k.sub);
    return { categoryId: category.id, subcategoryId: sub ? sub.id : null };
  }
  // 最初のカテゴリーが削除された場合：同じ名前の小カテゴリー・カテゴリーを探す
  const subName = k.sub ? DEFAULT_SUB_NAMES.get(k.sub) : null;
  for (const c of categoriesOfType(type)) {
    const sub = subName && (c.subs || []).find((s) => s.name === subName);
    if (sub) return { categoryId: c.id, subcategoryId: sub.id };
  }
  const named = categoriesOfType(type).find((c) => c.name === DEFAULT_CAT_NAMES.get(k.cat));
  return named ? { categoryId: named.id, subcategoryId: null } : null;
}

/** 文章の中のカテゴリー名・小カテゴリー名（長い名前を優先） */
function categoryByName(normText, type) {
  let best = null;
  for (const c of categoriesOfType(type)) {
    const candidates = [{ norm: normalizeName(c.name), sub: null }, ...(c.subs || []).map((s) => ({ norm: normalizeName(s.name), sub: s.id }))];
    for (const cand of candidates) {
      if (cand.norm.length < 2 || !normText.includes(cand.norm)) continue;
      if (!best || cand.norm.length > best.length) best = { categoryId: c.id, subcategoryId: cand.sub, length: cand.norm.length };
    }
  }
  return best ? { categoryId: best.categoryId, subcategoryId: best.subcategoryId } : null;
}

/** 文章の中のよく使う言葉（長い言葉を優先） */
function categoryByKeyword(normText, type) {
  let best = null;
  for (const k of KEYWORDS) {
    if (k.type !== type || !normText.includes(k.norm)) continue;
    if (best && k.norm.length <= best.norm.length) continue;
    const target = keywordTarget(k, type);
    if (target) best = { ...k, target };
  }
  return best ? { ...best.target, word: best.word } : null;
}

/**
 * カテゴリーを決める（共通分類ルール → 文章の中のカテゴリー名 → よく使う言葉）
 * 戻り値：{ categoryId, subcategoryId, source, detail } ／ 決まらなければ null
 */
export function resolveCategory(type, { store = '', item = '', text = '' }) {
  const dict = classify({ type, store, item });
  if (dict.rule) {
    return { categoryId: dict.rule.entry.categoryId, subcategoryId: dict.rule.entry.subcategoryId || null, source: 'dictionary', detail: dict.rule };
  }
  const normText = normalizeName(text);
  const byName = categoryByName(normText, type);
  if (byName) return { ...byName, source: 'name' };
  const byKeyword = categoryByKeyword(normText, type);
  if (byKeyword) return { categoryId: byKeyword.categoryId, subcategoryId: byKeyword.subcategoryId, source: 'keyword', detail: byKeyword.word };
  return null;
}

/* =============================================================
 * 店舗・商品の名前（助詞で区切って読み取る）
 * ============================================================= */

const PARTICLES = ['から', 'より', 'まで', 'で', 'に', 'へ', 'を', 'も', 'は', 'が', 'と', 'や'];
const PARTICLE_ROLE = { で: 'at', から: 'from', より: 'from', まで: 'to', に: 'for', へ: 'for', を: 'obj', も: 'obj', は: 'topic', が: 'topic', と: 'and', や: 'and' };
const isHiragana = (c) => Boolean(c) && /[ぁ-ゖ]/.test(c);

// 動詞（使った・払う・入った など）や、意味のない言葉は名前として使わない
const VERB_CHUNK_RE =
  /^(?:(?:使|払|支払|買|購入|注文|かか|掛か|入|もら|貰|受け?取|振り?込|引き?出|下ろ|おろ|預け|移|動か|チャージ|積み?立|追加|入れ|返|戻|落と|引き?落と|送|課金|貯め|貯金|稼|食べ|飲ん|行っ|行く|来|予定|つもり|見込み|済)[ぁ-ゖー]*(?:予定|つもり|見込み)?|した|して|する|します|しました|しない|です|でした|ます|ました|だった|だ|なった|なる|ある|あった|いる|いた)$/;
const FILLER_RE = /^(?:約|だいたい|大体|およそ|くらい|ぐらい|ほど|程|分|だけ|合計|全部|計|円|ちょうど|今|さっき|先ほど|あと|また|今回|お金|金額|代金|料金|支払い|会計|お会計|レシート|現在|今月|先月|来月|今年|中|ため|用)$/;

/** 読み取り済みの部分・助詞で区切った言葉のかたまり（{ text, role }） */
function splitChunks(text) {
  const chunks = [];
  let buf = '';
  let softGap = false; // 直前の区切りが空白だけか
  const push = (role) => {
    let t = buf.replace(/^[\s「『"'(（]+|[\s」』"')）]+$/g, '').trim();
    // 名前のすぐ後ろの動詞は取り除く（例：「ラーメン食べた」→「ラーメン」）
    const withoutVerb = t.replace(/(?:食べ|飲ん|買っ|買い|使っ|払っ|行っ|もらっ)[ぁ-ゖー]*$/, '').trim();
    if (withoutVerb) t = withoutVerb;
    buf = '';
    if (t) {
      chunks.push({ text: t, role });
      softGap = false;
      return;
    }
    // 名前のあとに空白をはさんで助詞が来たとき（例：「給料 が」）は、その名前の助詞とする
    const last = chunks[chunks.length - 1];
    if (role !== 'bare' && last && last.role === 'bare' && softGap) last.role = role;
  };
  for (let i = 0; i < text.length; ) {
    const c = text[i];
    if (c === HARD || /[、。,!?・]/.test(c)) {
      push('bare');
      softGap = false;
      i += 1;
      continue;
    }
    if (c === ' ' && !buf.trim()) {
      softGap = chunks.length > 0;
      i += 1;
      continue;
    }
    // 読み取り済みの部分（金額など）のすぐ後ろの「の」は、つなぎの言葉なので名前に入れない（例：「3000円の洋服」→「洋服」）
    if (c === 'の' && !buf && text[i - 1] === HARD && !isHiragana(text[i + 1])) {
      i += 1;
      continue;
    }
    const particle = PARTICLES.find((cand) => {
      if (!text.startsWith(cand, i)) return false;
      const prev = text[i - 1];
      const next = text[i + cand.length];
      // ひらがなの言葉の途中（「おにぎり」の「に」など）は助詞とみなさない
      return (prev !== undefined && !isHiragana(prev)) || !isHiragana(next);
    });
    if (particle) {
      if (buf.trim()) {
        push(PARTICLE_ROLE[particle]);
      } else {
        buf = '';
        push(PARTICLE_ROLE[particle]);
      }
      i += particle.length;
      continue;
    }
    buf += c;
    i += 1;
  }
  push('bare');

  // 「AとB」「AやB」は1つの名前にまとめる（例：おにぎり・お茶）
  const merged = [];
  for (const chunk of chunks) {
    const prev = merged[merged.length - 1];
    if (prev && prev.role === 'and') {
      prev.text = `${prev.text}・${chunk.text}`;
      prev.role = chunk.role;
    } else merged.push({ ...chunk });
  }
  return merged.filter((c) => c.text.length <= 40 && !VERB_CHUNK_RE.test(c.text) && !FILLER_RE.test(c.text) && /[^\s・]/.test(c.text));
}

/** 文章の中の分類辞書の名前（読み取り済みにして、店舗・商品の候補にする） */
function scanDictionaryNames(work, p, type) {
  const entries = getDictionary().filter((e) => e.type === type && findCategory(e.categoryId)?.type === type);
  const spans = findNameSpans(
    fold(work.text),
    entries.map((entry) => ({ entry, names: [fold(entry.name)].filter((n) => n.length >= 2) })),
  );
  const found = { store: '', item: '' };
  for (const s of spans) {
    const { role } = particleAfter(p, s.end);
    const text = p.slice(s.start, s.end);
    const asStore = s.entry.kind === 'store' || (s.entry.kind === 'service' && (role === 'via' || role === 'from'));
    if (asStore && !found.store) found.store = text;
    else if (!asStore && !found.item) found.item = text;
    work.consume(s.start, s.end);
  }
  return found;
}

/* =============================================================
 * 文章の種類の判定
 * ============================================================= */

const BUDGET_RE = /予算|貯金目標|貯蓄目標|目標金額|目標額/;
const QUESTION_RE =
  /[?]|いくら|何円|なん円|どのくらい|どれくらい|どれぐらい|教えて|おしえて|知りたい|見せて|確認したい|合計は|残高は|総額は|ですか|ますか|(?:残高|総資産|資産|合計|総額|評価額|評価損益|含み益|含み損|収支)\s*[。.!]?$/;
const PAST_RE = /た(?:よ|わ|ね|[!。.\s]|$)|ました|でした|済み/;
const PLAN_WORD_RE = /予定|つもり|見込み|予約/;
const INVEST_RE = /積み?立|つみたて|ツミタテ|投資信託|投信|nisa|ニーサ|ideco|イデコ|etf|株式|株を|投資/i;
const INVEST_SELL_RE = /売却|売った|売る|解約|取り崩|換金/;
const CARD_PAYMENT_RE = /カード.{0,8}引き?落と|引き?落と.{0,8}カード/;
const TRANSFER_VERB_RE = /引き?出|引出|下ろ|おろし|おろす|おろした|移し|移す|移動|(?<!口座)振り?替え?|チャージ|預け/;
const ADD_VERB_RE = /追加|入れた|入れる|入れて|補充|貯金し|入金し/;
const INCOME_VERB_RE = /入っ|入る|入金され|入金があ|振り?込まれ|振込まれ|もらっ|もらう|もらえ|貰っ|貰う|受け?取っ|受け?取る|受取|稼い|稼ぐ|戻って|返って|返金され/g;
const EXPENSE_VERB_RE = /使っ|使う|使い|払っ|払う|払い|支払|買っ|買う|購入|課金|かかっ|掛かっ|注文|出費|落とされ/g;
const INCOME_NOUN_RE = /給料|給与|月給|バイト代|アルバイト代|ボーナス|賞与|お?小遣い|おこづかい|仕送り|返金|払い戻し|キャッシュバック|お年玉|臨時収入|収入/;

const lastIndexOf = (text, re) => {
  let index = -1;
  for (const m of text.matchAll(re)) index = m.index;
  return index;
};

/* =============================================================
 * 予算・貯金目標の文章【STEP 8】
 *
 * ・「毎月の食費予算を3万円にして」「今月の予算を10万円にする」→ 予算の設定（確認してから保存。今月から適用）
 *   「来月から」と書いたときだけ、来月から適用する
 * ・「今月の予算はあといくら？」「食費の予算の残りは？」→ 質問（答えるだけで保存しない）
 * ・貯金目標の登録・予算をなしにする操作は、画面で行うよう案内する
 * ============================================================= */

const GOAL_RE = /貯金目標|貯蓄目標|目標金額|目標額|目標/;
const BUDGET_ASK_RE = /残り|残って|あと|超え|オーバー|状況|どう|どれだけ|使える/;
const BUDGET_REMOVE_RE = /なし|無し|なくし|無くし|なくす|削除|消し|消す|やめ|止め|解除|取り消/;
const BUDGET_OTHER_MONTH_RE = /先々月|先月|再来月|去年|昨年|今年|\d{4}\s*年|(?<![今来毎])\s*\d{1,2}\s*月/;

/** 予算の対象のカテゴリー（大カテゴリー）。小カテゴリーの名前なら、そのことも返す */
function budgetCategory(p) {
  const normText = normalizeName(p);
  const found = categoryByName(normText, 'expense') || categoryByKeyword(normText, 'expense');
  if (!found) return null;
  return { categoryId: found.categoryId, subcategoryId: found.subcategoryId || null };
}

function parseBudgetText(p, text, today) {
  const thisMonth = today.slice(0, 7);
  const work = createWork(p);
  const amounts = extractAmounts(work);
  // 「？」「いくら」などがあれば質問（金額が書かれていても）。「残り」「あと」などは金額がないときだけ質問とみなす
  const asking = QUESTION_RE.test(p) || (!amounts.length && BUDGET_ASK_RE.test(p));
  const budgetLink = { href: `#/budget/${thisMonth}`, label: '予算・貯金目標の画面を開く' };

  // 貯金目標（「予算」が書かれていないとき）
  if (GOAL_RE.test(p) && !/予算/.test(p)) {
    if (asking || !amounts.length) return { mode: 'query', text, query: { metric: 'goal' } };
    return {
      mode: 'guide',
      text,
      title: '貯金目標は画面で登録します',
      message: '目標名・目標金額・期限・貯金として数える口座を選ぶ必要があるため、「予算・貯金目標」の画面から登録してください（この文章は保存しません）。',
      link: { href: '#/goal/new', label: '貯金目標を登録する' },
    };
  }

  const category = budgetCategory(p);

  // 質問（「今月の予算はあといくら？」）
  if (asking) {
    let monthKey = thisMonth;
    const period = extractPeriod(createWork(p), today);
    if (period.monthKey) monthKey = period.monthKey;
    return {
      mode: 'query',
      text,
      query: {
        metric: 'budget',
        monthKey,
        categoryId: category?.categoryId || null,
        subcategoryId: category?.subcategoryId || null,
        periodNote: period.monthKey || period.defaulted ? '' : '予算は月ごとなので、今月の分で答えました。',
      },
    };
  }

  // 金額がない（「予算をなしにして」など）
  if (!amounts.length) {
    return {
      mode: 'guide',
      text,
      title: BUDGET_REMOVE_RE.test(p) ? '予算をなしにするときは、画面で行います' : '予算の金額が分かりませんでした',
      message: BUDGET_REMOVE_RE.test(p)
        ? '「予算・貯金目標」の画面の「予算を変更」で、その予算の欄を空欄にして保存してください（この文章は保存しません）。'
        : '「毎月の食費予算を3万円にして」「今月の予算を10万円にする」のように、金額を入れてください。質問のときは「今月の予算はあといくら？」のように入力します。',
      link: budgetLink,
    };
  }

  // 予算の設定
  const issues = [];
  const notes = [];
  const amount = amounts[0].value;
  if (amounts.length > 1) issues.push({ field: 'amount', message: `金額が${amounts.length}つあります（${amounts.map((a) => a.text).join('・')}）。1回に1つの予算を入力してください。` });
  const amountError = budgetAmountError(amount);
  if (amountError) issues.push({ field: 'amount', message: amountError });

  let fromMonth = thisMonth;
  if (/来月/.test(p)) fromMonth = shiftMonth(thisMonth, 1);
  else if (BUDGET_OTHER_MONTH_RE.test(p.replace(/今月|毎月|来月/g, ''))) {
    issues.push({ field: 'month', message: '文章で設定できるのは「今月から」「来月から」の予算です。ほかの月は、予算の画面で月を選んで設定してください。' });
  }

  const scope = category ? 'category' : 'total';
  if (category?.subcategoryId) {
    const sub = categoryLabel(category.categoryId, category.subcategoryId);
    issues.push({
      field: 'category',
      message: `予算は大きいカテゴリーごとに決めます（「${sub}」だけの予算は作れません）。「${categoryLabel(category.categoryId, null)}」全体の予算にするときは、「${categoryLabel(category.categoryId, null)}の予算を〇円にして」と入力してください。`,
    });
  }
  const key = budgetKey(scope, category?.categoryId || null);
  const current = effectiveBudget(key, fromMonth)?.amount ?? null;
  const later = laterChanges(key, fromMonth);
  if (/毎月/.test(p)) notes.push(`${formatMonthKey(fromMonth)}から毎月の予算になります（${formatMonthKey(shiftMonth(fromMonth, -1))}までの予算は変わりません）。`);
  else notes.push(`${formatMonthKey(fromMonth)}から適用します（${formatMonthKey(shiftMonth(fromMonth, -1))}までの予算は変わりません）。`);
  if (later.length) {
    notes.push(
      `${later.map((r) => `${formatMonthKey(r.fromMonth)}からは${r.amount === null ? '予算なし' : `${formatAmountInput(String(r.amount))}円`}`).join('、')}の設定があり、その月からはそちらになります。`,
    );
  }

  // カテゴリー別予算の合計が月間予算を超えないか（参考）
  const warnings = [];
  if (!issues.length) {
    const { total, categories } = budgetsForMonth(fromMonth);
    const nextTotal = scope === 'total' ? amount : total;
    const nextCategories = new Map(categories);
    if (scope === 'category') nextCategories.set(category.categoryId, amount);
    const sum = [...nextCategories.values()].reduce((a, b) => a + b, 0);
    if (nextTotal !== null && nextCategories.size && sum > nextTotal) {
      warnings.push(`カテゴリー別予算の合計（${formatAmountInput(String(sum))}円）が、月間予算（${formatAmountInput(String(nextTotal))}円）を超えます。このままでも保存できます。`);
    }
  }

  return {
    mode: 'budget',
    text,
    scope,
    categoryId: category?.categoryId || null,
    amount,
    fromMonth,
    current,
    later,
    issues,
    notes,
    warnings,
  };
}

/* =============================================================
 * 文章を読み取る（メイン）
 * ============================================================= */

export function parseText(rawText, { today = todayString() } = {}) {
  const text = String(rawText ?? '');
  const p = prepare(text);
  if (!p) return { mode: 'empty', text };

  // 予算・貯金目標の文章【STEP 8】
  if (BUDGET_RE.test(p)) return parseBudgetText(p, text, today);

  const work = createWork(p);
  const amounts = extractAmounts(work);
  // 予定の質問【STEP 7】（金額が書かれた文章は、今までどおり記録・予定の登録として読む）
  if (!amounts.length) {
    const scheduleQuery = parseScheduleQuery(p, today);
    if (scheduleQuery) return { mode: 'query', text, query: scheduleQuery };
  }
  if (QUESTION_RE.test(p) && !(amounts.length && PAST_RE.test(p))) {
    return { mode: 'query', text, query: parseQuery(p, today) };
  }

  const issues = [];
  const notes = [];
  const defaults = new Set();
  const r = {
    mode: 'record',
    text,
    target: 'transaction',
    kind: 'expense',
    investMode: 'buy',
    transferKind: 'transfer',
    amount: null,
    date: today,
    dateExplicit: false,
    recurrence: null,
    startDate: today,
    store: '',
    item: '',
    name: '',
    categoryId: null,
    subcategoryId: null,
    categorySource: null,
    categoryDetail: null,
    paymentMethod: null,
    accountId: null,
    cardId: null,
    fromAccountId: null,
    toAccountId: null,
    holdingId: null,
    paidBy: null,
    jobId: null,
    issues,
    notes,
    defaults,
  };

  // ---------- 金額 ----------
  const distinct = [...new Set(amounts.map((a) => a.value))];
  if (distinct.length > 0) r.amount = distinct[0];
  if (distinct.length > 1) {
    issues.push({ field: 'amount', message: `金額が2つ以上あります（${amounts.map((a) => a.text).join('・')}）。1件ずつ入力するか、入力画面で金額を直してください。` });
  }
  if (r.amount !== null && r.amount > MAX_AMOUNT) {
    issues.push({ field: 'amount', message: '金額が大きすぎます。' });
  }

  // ---------- 種類（先に分かるもの） ----------
  const isCardPayment = CARD_PAYMENT_RE.test(p);
  const investWords = !isCardPayment && INVEST_RE.test(p);

  // ---------- 繰り返し・日付 ----------
  r.recurrence = extractRecurrence(work, issues);
  if (r.recurrence) {
    r.startDate = extractStartDate(work, today) || today;
    if (!r.startDate || !isValidDateString(r.startDate)) {
      issues.push({ field: 'startDate', message: '開始日が正しくありません。' });
      r.startDate = today;
    }
  }
  const planWord = PLAN_WORD_RE.test(p);
  const past = PAST_RE.test(p);
  const info = extractDate(work, today);
  if (info?.invalid) issues.push({ field: 'date', message: '日付が正しくありません（存在しない日付です）。' });
  else if (info && r.recurrence) {
    // 定期設定で「から」のない日付が書かれていたら、開始日として使う（例：2027年1月10日 毎月10日に）
    if (r.startDate === today) r.startDate = resolveDate(info, { preferFuture: true }, today);
  } else if (info) {
    r.date = resolveDate(info, { preferPast: past && !planWord, preferFuture: planWord }, today);
    r.dateExplicit = true;
  }

  // ---------- 口座・支払方法・カード・投資商品・バイト先 ----------
  // カードの名前を先に探す（「学生カードで」の「カードで」を支払方法として先に読むと、カードの名前が分からなくなるため）
  const card = scanByName(work, getActiveCards(), (c) => c.name);
  const mentions = scanAccounts(work, p);
  const explicitMethod = scanMethod(work, p);
  const holding = scanByName(work, getHoldings().filter((h) => !h.archived), (h) => h.name);
  const job = scanByName(work, getActiveJobs(), (j) => j.name);

  // ---------- 種類を決める ----------
  const fromMention = mentions.find((m) => m.role === 'from');
  const toMention = mentions.find((m) => m.role === 'to');
  if (isCardPayment) {
    r.kind = 'transfer';
    r.transferKind = 'card_payment';
  } else if (investWords || (holding && /買|購入|積/.test(p))) {
    r.kind = 'invest';
    if (INVEST_SELL_RE.test(p)) r.investMode = 'sell';
  } else if (
    TRANSFER_VERB_RE.test(p) ||
    (fromMention && toMention && fromMention.label !== toMention.label) ||
    (ADD_VERB_RE.test(p) && toMention && !INCOME_NOUN_RE.test(p))
  ) {
    r.kind = 'transfer';
  } else {
    const inV = lastIndexOf(p, INCOME_VERB_RE);
    const exV = lastIndexOf(p, EXPENSE_VERB_RE);
    if (inV >= 0 || exV >= 0) r.kind = inV > exV ? 'income' : 'expense';
    else r.kind = INCOME_NOUN_RE.test(p) ? 'income' : 'expense';
  }

  // ---------- 実績・予定・定期設定 ----------
  if (r.recurrence) r.target = 'recurring';
  else if (planWord || r.date > today) r.target = 'plan';
  if (r.target === 'plan' && !planWord && past) {
    notes.push('未来の日付のため、予定として読み取りました（文章は「〜た」になっています。日付を確認してください）。');
  }

  // ---------- 店舗・商品・名前（支出・収入） ----------
  const type = r.kind === 'income' ? 'income' : 'expense';
  if (r.kind === 'expense' || r.kind === 'income') {
    const fromDict = scanDictionaryNames(work, p, type);
    const chunks = splitChunks(work.text);
    const pick = (...roles) => {
      for (const role of roles) {
        const chunk = chunks.find((c) => c.role === role && !c.used);
        if (chunk) {
          chunk.used = true;
          return chunk.text;
        }
      }
      return '';
    };
    if (type === 'expense') {
      r.store = fromDict.store || pick('at', 'from');
      r.item = fromDict.item || pick('obj', 'for', 'topic', 'bare');
    } else {
      r.store = fromDict.store || pick('from', 'at');
      r.item = fromDict.item || pick('topic', 'obj', 'for', 'bare');
    }
    if (job && type === 'income' && !r.store) r.store = job.name;

    // カテゴリー
    const category = resolveCategory(type, { store: r.store, item: r.item, text: p });
    if (category) {
      r.categoryId = category.categoryId;
      r.subcategoryId = category.subcategoryId;
      r.categorySource = category.source;
      r.categoryDetail = category.detail || null;
    }
  }

  // ---------- 口座などを決める ----------
  const resolveMention = (mention, what) => {
    if (!mention) return null;
    if (mention.account) return mention.account.id;
    if (mention.candidates.length === 0) {
      issues.push({ field: what, message: `${mention.label}が登録されていません（「資産」画面で登録するか、入力画面で選んでください）。` });
    } else {
      issues.push({
        field: what,
        message: `${mention.label}が${mention.candidates.length}つあり、どれか分かりません（${mention.candidates.map(accountName).join('・')}）。名前を書き足すか、入力画面で選んでください。`,
      });
    }
    return null;
  };
  const unusedMention = (...exclude) => mentions.find((m) => !exclude.includes(m) && m.role !== 'of');

  if (r.kind === 'expense' || r.kind === 'income') {
    const mention = type === 'expense'
      ? mentions.find((m) => m.role === 'via' || m.role === 'from') || unusedMention()
      : mentions.find((m) => m.role === 'to' || m.role === 'via') || unusedMention();
    const mentioned = resolveMention(mention, 'accountId');
    const methods = paymentMethodsFor(type);
    let method = explicitMethod && methods.some((x) => x.id === explicitMethod) ? explicitMethod : null;
    if (card && type === 'expense') method = 'credit';
    if (!method) method = methodForAccount(findAccount(mentioned), type);
    if (!method) {
      method = defaultPaymentMethod(type);
      defaults.add('paymentMethod');
    }
    if (r.target === 'transaction') {
      r.paymentMethod = method;
      if (type === 'expense' && method === 'credit') {
        r.cardId = card?.id || getActiveCards()[0]?.id || null;
        if (!card && r.cardId) defaults.add('cardId');
      } else if (mentioned) {
        r.accountId = mentioned;
      } else if (!mention) {
        r.accountId = defaultAccountFor(method) || null;
        defaults.add('accountId');
      }
    } else {
      // 予定・定期設定：書かれていない支払方法・口座は「指定しない」（入力画面と同じ）。実績にするときに選べる
      r.paymentMethod = defaults.has('paymentMethod') ? null : method;
      defaults.delete('paymentMethod');
      if (type === 'expense' && method === 'credit') r.cardId = card?.id || null;
      else r.accountId = mentioned || null;
    }
  } else if (r.kind === 'transfer') {
    const from = fromMention || null;
    const to = toMention || null;
    r.fromAccountId = resolveMention(from, 'fromAccountId');
    if (r.transferKind === 'card_payment') {
      r.cardId = card?.id || (getActiveCards().length === 1 ? getActiveCards()[0].id : null);
      if (!from) {
        const first = mentions[0];
        r.fromAccountId = first ? resolveMention(first, 'fromAccountId') : findCard(r.cardId)?.accountId || null;
      }
      if (r.target === 'transaction') {
        issues.push({ field: 'statementMonth', message: 'カードの引き落としは、どの締め分かを入力画面で選んでください（二重記録を防ぐため）。' });
      }
    } else {
      r.toAccountId = resolveMention(to, 'toAccountId');
      const other = unusedMention(from, to);
      const cashOnly = () => getAccounts().filter((a) => !a.archived && a.kind === 'cash');
      const bankOnly = () => getAccounts().filter((a) => !a.archived && a.kind === 'bank');
      const single = (list) => (list.length === 1 ? list[0].id : null);
      if (/引き?出|引出|下ろ|おろ/.test(p)) {
        // 引き出し：銀行 → 財布
        if (!from && !r.fromAccountId) r.fromAccountId = other ? resolveMention(other, 'fromAccountId') : single(bankOnly());
        if (!to && !r.toAccountId) r.toAccountId = single(cashOnly());
      } else if (/預け|入金し/.test(p)) {
        // 預け入れ：財布 → 銀行
        if (!to && !r.toAccountId) r.toAccountId = other ? resolveMention(other, 'toAccountId') : single(bankOnly());
        if (!from && !r.fromAccountId) r.fromAccountId = single(cashOnly());
      } else if (other) {
        if (!from && to) r.fromAccountId = resolveMention(other, 'fromAccountId');
        else if (from && !to) r.toAccountId = resolveMention(other, 'toAccountId');
      }
      if (!r.fromAccountId && !issues.some((i) => i.field === 'fromAccountId')) {
        issues.push({
          field: 'fromAccountId',
          message: ADD_VERB_RE.test(p)
            ? 'どこから入れたお金か分かりません。「銀行から」のように書き足すか、入力画面で振替元を選んでください。お小遣いなど、収入として記録する場合は、入力画面で「収入」に切り替えてください。'
            : '振替元（お金が出る口座）が分かりません。「〇〇から」のように書き足すか、入力画面で選んでください。',
        });
      }
      if (!r.toAccountId && !issues.some((i) => i.field === 'toAccountId')) {
        issues.push({ field: 'toAccountId', message: '振替先（お金が入る口座）が分かりません。「〇〇に」のように書き足すか、入力画面で選んでください。' });
      }
      if (r.fromAccountId && r.fromAccountId === r.toAccountId) {
        issues.push({ field: 'toAccountId', message: '振替元と振替先が同じです。' });
      }
    }
  } else if (r.kind === 'invest') {
    // 投資商品：名前 → NISA → 1つだけならそれ
    const active = getHoldings().filter((h) => !h.archived);
    let target = holding || holdingByPartialName(work.text);
    if (!target && /nisa|ニーサ/i.test(p)) {
      const nisaType = /つみたて|積み?立|ツミタテ/.test(p) && active.some((h) => h.nisa === 'tsumitate') ? 'tsumitate' : /成長/.test(p) ? 'growth' : null;
      const nisa = active.filter((h) => (nisaType ? h.nisa === nisaType : h.nisa && h.nisa !== 'none'));
      if (nisa.length === 1) target = nisa[0];
      else if (nisa.length > 1) {
        issues.push({ field: 'holdingId', message: `NISAの投資商品が${nisa.length}つあり、どれか分かりません（${nisa.map(holdingName).join('・')}）。商品名を書き足すか、入力画面で選んでください。` });
      }
    }
    if (!target && active.length === 1) {
      target = active[0];
      defaults.add('holdingId');
    }
    if (!target && !issues.some((i) => i.field === 'holdingId')) {
      issues.push({
        field: 'holdingId',
        message: active.length === 0 ? '投資商品が登録されていません。「資産」画面で投資商品を登録してください。' : 'どの投資商品か分かりません。商品名を書き足すか、入力画面で選んでください。',
      });
    }
    r.holdingId = target?.id || null;
    if (r.investMode === 'sell') {
      issues.push({ field: 'costBasis', message: '売却は、元本（取得金額）と売却益を入力画面で確認してください。' });
      r.toAccountId = resolveMention(toMention, 'toAccountId') || target?.accountId || null;
    } else if (explicitMethod === 'credit' || card) {
      r.paidBy = 'credit';
      r.cardId = card?.id || (r.target === 'transaction' ? getActiveCards()[0]?.id || null : null);
    } else {
      r.paidBy = 'account';
      const mention = mentions.find((m) => m.role === 'from' || m.role === 'via');
      r.fromAccountId = resolveMention(mention, 'fromAccountId');
      if (!mention) {
        // 書かれていなければ、投資商品の証券口座（入力画面と同じ初期値）
        r.fromAccountId = target?.accountId && findAccount(target.accountId) ? target.accountId : null;
        if (r.fromAccountId) defaults.add('fromAccountId');
      }
    }
  }

  // ---------- バイトの給料 ----------
  if (r.kind === 'income' && r.categoryId === 'inc-parttime' && r.target === 'transaction' && getActiveJobs().length > 0) {
    const jobs = getActiveJobs();
    const chosen = job || (jobs.length === 1 ? jobs[0] : null);
    if (chosen) {
      r.jobId = chosen.id;
      if (!r.store) r.store = chosen.name;
      if (!explicitMethod && !mentions.length) {
        r.paymentMethod = 'bank';
        r.accountId = chosen.accountId && findAccount(chosen.accountId) ? chosen.accountId : defaultAccountFor('bank') || null;
        defaults.add('accountId');
      }
    } else {
      issues.push({ field: 'jobId', message: `バイト先が${jobs.length}つあり、どこの給料か分かりません（${jobs.map((j) => j.name).join('・')}）。名前を書き足すか、「シフト・給料」の画面から入力してください。` });
    }
  }

  // ---------- 名前（予定・定期設定） ----------
  if (r.target === 'recurring' || r.target === 'plan') {
    r.name = r.item || r.store || '';
    if (!r.name && r.kind === 'invest' && r.holdingId) r.name = `${holdingName(findHolding(r.holdingId))}の積立`;
    if (!r.name && r.target === 'recurring') {
      r.name = r.categoryId ? categoryLabel(r.categoryId, r.subcategoryId) : { income: '定期収入', expense: '定期支出', transfer: '定期的な振替', invest: '定期的な積立' }[r.kind];
      defaults.add('name');
    }
  }

  // ---------- 足りない項目 ----------
  if (r.target === 'transaction' && r.amount === null && !issues.some((i) => i.field === 'amount')) {
    issues.push({ field: 'amount', message: '金額が分かりません（例：「850円」「1万円」）。' });
  }
  if ((r.target === 'plan' || r.target === 'recurring') && r.amount === null) {
    notes.push('金額が書かれていないため、「金額未定」として登録します（あとで入力できます）。');
  }
  if ((r.target === 'plan' || r.target === 'recurring') && (r.kind === 'expense' || r.kind === 'income') && r.amount === null && !r.categoryId) {
    // 金額もカテゴリーも分からない予定は、お金の予定かどうか分からないので確認してもらう（例：「隔週土曜にバイト」はシフトの可能性がある）
    issues.push({ field: 'amount', message: '金額もカテゴリーも分からないため、お金の予定かどうか分かりません。金額を書き足すか、入力画面で確認してください（バイトのシフトは「シフト・給料」の画面で登録します）。' });
  }
  if ((r.kind === 'expense' || r.kind === 'income') && !r.categoryId) {
    if (r.target === 'transaction') issues.push({ field: 'categoryId', message: 'カテゴリーが分かりません。入力画面で選んでください（店舗・商品を分類辞書に登録すると、次から自動で選べます）。' });
    else notes.push('カテゴリーは「指定しない」で登録します（実績にするときに選べます）。');
  }
  if (r.target === 'recurring') {
    if (r.kind === 'invest' && r.investMode === 'sell') issues.push({ field: 'kind', message: '売却は定期設定にできません。' });
    if (r.kind === 'transfer' && r.transferKind === 'card_payment') {
      issues.push({ field: 'kind', message: 'カードの引き落としは、カードの設定から自動で計算されるので、定期設定は不要です。' });
    }
  }
  if (r.target === 'plan' && r.kind === 'invest' && r.investMode === 'sell') issues.push({ field: 'kind', message: '売却の予定は登録できません（入力画面で記録してください）。' });
  if (r.target === 'plan' && r.kind === 'transfer' && r.transferKind === 'card_payment') {
    issues.push({ field: 'kind', message: 'カードの引き落とし予定は、カードの設定から自動でカレンダーに表示されるので、登録は不要です。' });
  }

  // ---------- 何も読み取れなかった ----------
  const understood =
    r.amount !== null || r.recurrence || r.categoryId || r.kind !== 'expense' || lastIndexOf(p, EXPENSE_VERB_RE) >= 0 || mentions.length > 0;
  if (!understood) {
    // 「明日の予定」「今月の学校の予定」のような「？」のない短い文は、予定の質問として答える【STEP 7】
    const scheduleQuery = parseScheduleQuery(p, today, { shortForm: true });
    return scheduleQuery ? { mode: 'query', text, query: scheduleQuery } : { mode: 'unknown', text };
  }
  return r;
}

/* =============================================================
 * 質問の読み取り（答えは textquery.js で計算する）
 * ============================================================= */

/** 期間（今月・先月・今年・12月 など）。書かれていなければ今月 */
function extractPeriod(work, today) {
  const month = today.slice(0, 7);
  const monthPeriod = (key) => ({ from: `${key}-01`, to: dayOfMonth(key, 31), monthKey: key, label: `${Number(key.slice(0, 4))}年${Number(key.slice(5))}月` });
  const yearPeriod = (y) => ({ from: `${y}-01-01`, to: `${y}-12-31`, label: `${y}年` });
  let m;
  if ((m = takeFirst(work, /(\d{4})\s*年\s*(\d{1,2})\s*月/))) {
    const key = `${m[1]}-${pad2(Number(m[2]))}`;
    if (Number(m[2]) >= 1 && Number(m[2]) <= 12) return monthPeriod(key);
  }
  if ((m = takeFirst(work, /(先々月|先月|今月|来月)/))) return monthPeriod(shiftMonth(month, MONTH_OFFSETS[m[1]]));
  if ((m = takeFirst(work, /(?<!\d)(\d{1,2})\s*月(?!\s*\d*\s*日)/))) {
    const n = Number(m[1]);
    if (n >= 1 && n <= 12) {
      const y = Number(today.slice(0, 4)) - (n > Number(today.slice(5, 7)) ? 1 : 0);
      return monthPeriod(`${y}-${pad2(n)}`);
    }
  }
  if (takeFirst(work, /今年/)) return yearPeriod(Number(today.slice(0, 4)));
  if (takeFirst(work, /去年|昨年/)) return yearPeriod(Number(today.slice(0, 4)) - 1);
  if ((m = takeFirst(work, /(\d{4})\s*年/))) return yearPeriod(Number(m[1]));
  if ((m = takeFirst(work, /(先週|今週)/))) {
    const from = addDays(today, -mondayIndex(today) + WEEK_OFFSETS[m[1]] * 7);
    return { from, to: addDays(from, 6), label: m[1] };
  }
  if (takeFirst(work, /今日|本日/)) return { from: today, to: today, label: '今日' };
  if (takeFirst(work, /昨日/)) return { from: addDays(today, -1), to: addDays(today, -1), label: '昨日' };
  if (takeFirst(work, /全部|全期間|これまで|今まで|累計|トータル/)) return { from: '1900-01-01', to: '2999-12-31', label: 'これまで全部' };
  return { ...monthPeriod(month), defaulted: true };
}


const ASSET_WORD_RE = /総資産|資産|残高|預金|貯金額|現金|財布|手持ち|評価額|評価損益|含み益|含み損|損益|nisa|ニーサ|証券|投資|電子マネー|いくらある|いくら残って|残ってる/i;
const BALANCE_WORD_RE = /収支|黒字|赤字|差し引き|差引/;
const INCOME_WORD_RE = /収入|稼い|稼ぎ|もらっ|入った|給料|給与|バイト代|アルバイト代|ボーナス|賞与|お小遣い|仕送り/;
const EXPENSE_WORD_RE = /使っ|使った|使い|支出|出費|払っ|払い|かかっ|買っ|課金/;

/**
 * 質問の内容を読み取る
 * 戻り値：{ metric: 'expense'|'income'|'balance'|'assets'|null, scope, accountId, holdingId, period, categoryIds, subcategoryId, textFilter }
 */
export function parseQuery(p, today = todayString()) {
  const work = createWork(p);
  const q = { metric: null, scope: 'total', accountId: null, holdingId: null, period: null, categoryIds: null, subcategoryId: null, categoryLabel: '', textFilter: '' };
  q.period = extractPeriod(work, today);

  // 口座・投資商品の名前
  const active = getAccounts().filter((a) => !a.archived);
  const accountSpan = findNameSpans(fold(work.text), active.map((a) => ({ account: a, names: accountSearchNames(a) })))[0];
  let holdingSpan = findNameSpans(
    fold(work.text),
    getHoldings().filter((h) => !h.archived).map((h) => ({ holding: h, names: [fold(h.name)].filter((n) => n.length >= 2) })),
  )[0];
  if (!holdingSpan && !accountSpan) {
    const partial = holdingByPartialName(work.text.replace(QUESTION_WORDS_RE, HARD));
    if (partial) holdingSpan = { holding: partial, start: 0, end: 0 };
  }

  if (BALANCE_WORD_RE.test(p)) q.metric = 'balance';
  else if (INCOME_WORD_RE.test(p) && !EXPENSE_WORD_RE.test(p)) q.metric = 'income';
  else if (EXPENSE_WORD_RE.test(p)) q.metric = 'expense';

  // カテゴリー（支出・収入）
  const tryCategory = (type) => {
    const normText = normalizeName(work.text.replaceAll(HARD, ' '));
    const byName = categoryByName(normText, type);
    if (byName) return byName;
    const byKeyword = categoryByKeyword(normText, type);
    return byKeyword ? { categoryId: byKeyword.categoryId, subcategoryId: byKeyword.subcategoryId } : null;
  };
  if (!q.metric || q.metric === 'expense') {
    const c = tryCategory('expense');
    if (c && (q.metric === 'expense' || !ASSET_WORD_RE.test(p))) {
      q.metric = 'expense';
      q.categoryIds = [c.categoryId];
      q.subcategoryId = c.subcategoryId;
    }
  }
  if (q.metric === 'income') {
    if (/給料|給与/.test(p) && !/バイト|アルバイト/.test(p)) {
      // 「給料」は、給与とアルバイトの両方を合わせる
      q.categoryIds = ['inc-salary', 'inc-parttime'].filter((id) => findCategory(id)?.type === 'income');
      q.categoryLabel = '給料（給与・アルバイト）';
    } else {
      const c = tryCategory('income');
      if (c) {
        q.categoryIds = [c.categoryId];
        q.subcategoryId = c.subcategoryId;
      }
    }
  }
  if (q.categoryIds && !q.categoryLabel) q.categoryLabel = categoryLabel(q.categoryIds[0], q.subcategoryId);

  // 「〇〇でいくら使った」の〇〇（カテゴリーでなければ、店舗・商品の名前で絞り込む）
  if ((q.metric === 'expense' || q.metric === 'income') && !q.categoryIds) {
    const chunk = splitChunks(work.text.replace(QUESTION_WORDS_RE, HARD)).find((c) => c.role === 'at' || c.role === 'from');
    if (chunk && normalizeName(chunk.text).length >= 2) q.textFilter = chunk.text;
  }

  if (q.metric) return q;

  // 資産の質問
  if (accountSpan || holdingSpan || ASSET_WORD_RE.test(p)) {
    q.metric = 'assets';
    if (holdingSpan && (!accountSpan || holdingSpan.end - holdingSpan.start >= accountSpan.end - accountSpan.start)) {
      q.scope = 'holding';
      q.holdingId = holdingSpan.holding.id;
    } else if (accountSpan) {
      q.scope = 'account';
      q.accountId = accountSpan.account.id;
    } else if (/評価損益|含み益|含み損|損益/.test(p)) q.scope = 'gain';
    else if (/nisa|ニーサ/i.test(p)) q.scope = 'nisa';
    else if (/総資産|全部の資産|資産の合計|資産全体/.test(p)) q.scope = 'total';
    else if (/現金|財布|手持ち/.test(p)) q.scope = 'cash';
    else if (/銀行|預金/.test(p)) q.scope = 'bank';
    else if (/証券|投資/.test(p)) q.scope = 'investment';
    else if (/電子マネー|その他の?資産/.test(p)) q.scope = 'other';
    else q.scope = 'total';
  }
  return q;
}

const QUESTION_WORDS_RE = /いくら|何円|なん円|どのくらい|どれくらい|どれぐらい|教えて|おしえて|知りたい|見せて|使った|使っ|払った|\?/g;

/* =============================================================
 * 予定の質問の読み取り【STEP 7】（答えは textschedule.js で作る）
 *
 * 「明日の予定は？」「来週の予定を教えて」「次のバイトはいつ？」のような質問を読み取る。
 * ・お金の質問（いくら・合計・残高 など）と、金額が書かれた文章は、予定の質問にしない
 *   （「今月の支払い予定はいくら？」はお金の質問、「来月25日に給料12万円が入る予定」は予定の登録のまま）
 * ・答えを出すだけで、何も保存しない
 * ============================================================= */

export const SCHEDULE_DEFAULT_DAYS = 7; // 期間が書かれていないときに表示する日数（今日から）

const SCHEDULE_WORD_RE = /予定|スケジュール|用事/;
// 「予定」という言葉がなくても、予定の質問として扱う聞き方
const SCHEDULE_ASK_RE =
  /いつ(?![もか])|(?:何|なに)\s*(?:か|が)\s*(?:ある|あった|あります|入って)|(?<!腹)空いて(?:る|い|ます)|あいてる|(?:アルバイト|バイト(?!代)|シフト|パート|仕事|学校|授業|講義|塾|部活|サークル|習い事)\s*(?:は|って|が|も)?\s*(?:ある|あった|あります|入って)/;
const MONEY_ASK_RE = /いくら|何円|なん円|どのくらい|どれくらい|どれぐらい|合計|総額|残高|収支|資産|評価額|金額|使った|使っ|払った/;
const NEXT_RE = /次回|次|今度|直近/;
// 「？」のない短い質問の形（期間を取り除いたあと）：「の予定」「バイトの予定」「の学校の予定」「予定一覧」
const SHORT_FORM_RE = /^\s*の?\s*(?:[^\sにでをへ、。!?]{1,12}?\s*の\s*)?(?:予定|スケジュール|用事)(?:一覧)?(?:は|って)?\s*[。.!]?$/;

// 絞り込みの言葉を探すときに取り除く言葉（質問の言い回し・「予定」など）。長いものから順に並べる
const SCHEDULE_STOP_RE = new RegExp(
  [
    'スケジュール',
    '予定',
    '用事',
    '一覧',
    'いつ(?![もか])(?:から|まで|ごろ|頃)?',
    '教えて(?:ください|下さい|ほしい)?',
    'おしえて',
    '見せて',
    '知りたい',
    '確認したい',
    'ありますか',
    'あります',
    'あったっけ',
    'あった',
    'ある',
    '入って(?:る|いる|います|ますか)?',
    '空いて(?:る|いる|ます|いますか)?',
    'あいてる',
    'でしたっけ',
    'だっけ',
    'っけ',
    'ですか',
    'ますか',
    'でしょうか',
    'かな',
    'ください',
    '下さい',
    '(?:何|なに)\\s*(?:か|が)',
    '何時',
    'なんじ',
    '次回',
    '次',
    '今度',
    '直近',
    'これから',
    '今後',
    'この先',
    '全部',
    'すべて',
    '全て',
    '[?!。、,.・]',
  ].join('|'),
  'g',
);
const HIRAGANA_RANGE = '\\u3041-\\u3096';
const SCHEDULE_PARTICLES = 'のはがをにとでもやへ';
// 言葉の区切り：空白と、ひらがな以外にはさまれた助詞（「学校の授業」「学校とバイト」）
const TOKEN_SPLIT_RE = new RegExp(`\\s+|(?<=[^${HIRAGANA_RANGE}])[${SCHEDULE_PARTICLES}](?=[^${HIRAGANA_RANGE}])`);
const EDGE_PARTICLE_RE = new RegExp(`^(?:[${SCHEDULE_PARTICLES}])+(?=[^${HIRAGANA_RANGE}])|(?<=[^${HIRAGANA_RANGE}])(?:って|[${SCHEDULE_PARTICLES}か])+$`, 'g');
const TIME_OF_DAY_RE = /^(?:午前|午後|朝|昼|夜|夕方|夕|晩|今|日中|夜中|一日|1日中|1日|中)$/;

// 言葉の種類（予定のほかに、シフト・給料日・引き落としも探すため）。上から順に調べ、最初に合ったものを使う
const SCHEDULE_TYPE_WORDS = [
  { re: /給料日?|給与|バイト代|アルバイト代|ボーナス|賞与/, types: ['payday'] },
  { re: /引き?落とし|引落|カード/, types: ['due'] },
  { re: /支払い?|支出|出費/, types: ['expense', 'due'] },
  { re: /収入|入金/, types: ['income', 'payday'] },
  { re: /アルバイト|バイト|シフト|パート|勤務|仕事/, types: ['shift'] },
];

/** 2つの日付の差（b − a の日数） */
function dayDiff(a, b) {
  const [ay, am, ad] = a.split('-').map(Number);
  const [by, bm, bd] = b.split('-').map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000);
}

/** 年が書かれていない日付は、今日にいちばん近い年にする（12月に「1月10日」→ 来年の1月10日） */
function nearestYearDate(date, today) {
  const [y, mo, d] = date.split('-').map(Number);
  let best = date;
  let bestDiff = Math.abs(dayDiff(today, date));
  for (const yy of [y - 1, y + 1]) {
    const candidate = toDate(yy, mo, d);
    if (!candidate) continue;
    const diff = dayDiff(today, candidate);
    if (Math.abs(diff) < bestDiff || (Math.abs(diff) === bestDiff && diff > 0)) {
      best = candidate;
      bestDiff = Math.abs(diff);
    }
  }
  return best;
}

const RELATIVE_DAY_WORDS = { '-2': 'おととい', '-1': '昨日', 0: '今日', 1: '明日', 2: 'あさって' };
const weekdayText = (date) => WEEKDAY_CHARS[parseDateString(date).getDay()];
const shortDate = (date) => `${Number(date.slice(5, 7))}/${Number(date.slice(8))}（${weekdayText(date)}）`;
const rangeText = (from, to) => `${shortDate(from)}〜${shortDate(to)}`;

/**
 * 予定の質問の期間
 * 戻り値：{ from, to, kind('day'|'week'|'weekend'|'month'|'year'|'default'), word, dateText, guessedYear }
 *   word … 書かれた言葉（「明日」「来週」「来月」など。日付で書かれたときは ''）
 *   dateText … 実際の日付・期間（「12月8日（火）」「12/14（月）〜12/20（日）」「2027年1月」）
 *   guessedYear … 年が書かれていなかったので、近い年（今年以外）にしたとき true
 * 日付が正しくなければ { invalid: true }、期間が書かれていなければ null
 */
function extractSchedulePeriod(work, today) {
  const [ty, tm] = today.split('-').map(Number);
  const day = (date, guessedYear = false) => {
    const withYear = Number(date.slice(0, 4)) !== ty;
    const dateText = `${withYear ? `${date.slice(0, 4)}年` : ''}${Number(date.slice(5, 7))}月${Number(date.slice(8))}日（${weekdayText(date)}）`;
    return { from: date, to: date, kind: 'day', word: RELATIVE_DAY_WORDS[dayDiff(today, date)] || '', dateText, guessedYear: guessedYear && withYear };
  };
  const month = (key, word = '', guessedYear = false) => ({
    from: `${key}-01`,
    to: dayOfMonth(key, 31),
    kind: 'month',
    word,
    dateText: formatMonthKey(key),
    guessedYear,
  });
  const year = (y, word = '') => ({ from: `${y}-01-01`, to: `${y}-12-31`, kind: 'year', word, dateText: `${y}年`, guessedYear: false });
  let m;

  // 週末・土日（「今週末」「来週の土日」）
  if ((m = takeFirst(work, /(先々週|先週|今週|来週|再来週)?\s*(?:の\s*)?(?:週末|土日)/))) {
    const word = m[1] || '今週';
    const saturday = weekdayInWeek(today, WEEK_OFFSETS[word], '土');
    const sunday = addDays(saturday, 1);
    return { from: saturday, to: sunday, kind: 'weekend', word: `${word}末`, dateText: rangeText(saturday, sunday), guessedYear: false };
  }
  // 1日（今日・明日・12月24日・12/24・来月5日・来週の金曜・金曜 など）
  const info = extractDate(work, today);
  if (info) {
    if (info.invalid) return { invalid: true };
    if (info.adjust === 'week') return day(nearestWeekday(today, info.weekday, 'future')); // 曜日だけ → 今日以降でいちばん近い日
    if (info.adjust === 'year') {
      const date = nearestYearDate(info.date, today);
      return day(date, date !== info.date);
    }
    return day(info.date); // 日にちだけ（「24日」）は今月
  }
  // 週（月曜〜日曜）
  if ((m = takeFirst(work, /(先々週|先週|今週|来週|再来週)/))) {
    const from = addDays(today, -mondayIndex(today) + WEEK_OFFSETS[m[1]] * 7);
    const to = addDays(from, 6);
    return { from, to, kind: 'week', word: m[1], dateText: rangeText(from, to), guessedYear: false };
  }
  // 月
  if ((m = takeFirst(work, /(\d{4})\s*年\s*(\d{1,2})\s*月/))) {
    const n = Number(m[2]);
    return n >= 1 && n <= 12 ? month(`${m[1]}-${pad2(n)}`) : { invalid: true };
  }
  if ((m = takeFirst(work, /(先々月|先月|今月|来月|再来月)/))) return month(shiftMonth(today.slice(0, 7), MONTH_OFFSETS[m[1]]), m[1]);
  if ((m = takeFirst(work, /(?<!\d)(\d{1,2})\s*月/))) {
    const n = Number(m[1]);
    if (n < 1 || n > 12) return { invalid: true };
    // 年が書かれていない月は、今の月にいちばん近い年（同じだけ離れていれば先の年）
    const candidates = [-1, 0, 1].map((dy) => ({ y: ty + dy, diff: (ty + dy) * 12 + n - (ty * 12 + tm) }));
    const best = candidates.reduce((a, b) => (Math.abs(b.diff) < Math.abs(a.diff) || (Math.abs(b.diff) === Math.abs(a.diff) && b.diff > 0) ? b : a));
    return month(`${best.y}-${pad2(n)}`, '', best.y !== ty);
  }
  // 年
  if ((m = takeFirst(work, /(再来年|来年|今年|去年|昨年)/))) {
    const offset = { 再来年: 2, 来年: 1, 今年: 0, 去年: -1, 昨年: -1 }[m[1]];
    return year(ty + offset, m[1]);
  }
  if ((m = takeFirst(work, /(\d{4})\s*年/))) return year(Number(m[1]));
  return null;
}

/** 絞り込みの言葉（「学校」「バイト」「歯医者」など）と、その種類 */
function extractScheduleFilter(work) {
  const tokens = work.text
    .replaceAll(HARD, ' ')
    .replace(SCHEDULE_STOP_RE, ' ')
    .split(TOKEN_SPLIT_RE)
    .map((t) => (t || '').replace(EDGE_PARTICLE_RE, '').trim())
    // 漢字・カタカナを含む言葉の最後の助詞（「引き落としは」→「引き落とし」）
    .map((t) => (new RegExp(`[^${HIRAGANA_RANGE}]`).test(t) && t.length > 2 ? t.replace(/(?:って|[はがをのにでとへ])$/, '') : t))
    .filter((t) => t && !TIME_OF_DAY_RE.test(t) && !/^\d+$/.test(t) && !new RegExp(`^[${HIRAGANA_RANGE}ー]{1,2}$`).test(t));
  const keywords = [...new Set(tokens)];
  const types = new Set();
  for (const word of keywords) {
    const hit = SCHEDULE_TYPE_WORDS.find((w) => w.re.test(word));
    if (hit) hit.types.forEach((t) => types.add(t));
  }
  return { keywords, types: [...types] };
}

/**
 * 予定の質問なら、その内容を返す（予定の質問でなければ null）
 * shortForm：「？」のない短い文（「明日の予定」）も質問として扱うか（ほかの読み取りで分からなかったときだけ true）
 * 戻り値：{ metric: 'schedule', mode('range'|'next'), period, invalidDate, keywords, types, today }
 */
export function parseScheduleQuery(p, today = todayString(), { shortForm = false } = {}) {
  if (MONEY_ASK_RE.test(p)) return null;
  const asked = SCHEDULE_ASK_RE.test(p) || (SCHEDULE_WORD_RE.test(p) && QUESTION_RE.test(p));
  if (!asked && !shortForm) return null;
  const work = createWork(p);
  const period = extractSchedulePeriod(work, today);
  // 「？」のない短い文は、「（期間）の（言葉の）予定」の形のときだけ質問にする
  //  （「明日15時に歯医者の予定」のように、時刻や「に」があるものは質問にしない）
  if (!asked && !SHORT_FORM_RE.test(work.text.replaceAll(HARD, ''))) return null;
  const filter = extractScheduleFilter(work);

  const q = { metric: 'schedule', mode: 'range', period: null, invalidDate: false, keywords: filter.keywords, types: filter.types, today };
  if (period?.invalid) {
    q.invalidDate = true;
    return q;
  }
  if (period) {
    q.period = period;
    return q;
  }
  // 期間が書かれていない：「次の〇〇」「〇〇はいつ？」は次の1件、それ以外は今日から7日間
  if (NEXT_RE.test(p) || /いつ(?![もか])/.test(p)) {
    q.mode = 'next';
    return q;
  }
  const to = addDays(today, SCHEDULE_DEFAULT_DAYS - 1);
  q.period = { from: today, to, kind: 'default', word: `今日から${SCHEDULE_DEFAULT_DAYS}日間`, dateText: rangeText(today, to), guessedYear: false };
  return q;
}

/* =============================================================
 * 保存前の確認（データベースを読む：給料の締め分・似た記録）
 * ============================================================= */

/**
 * 読み取り結果に、保存済みのデータを使った確認を加える
 * ・バイトの給料：どの締め分の給料か（給料日がいちばん近い、まだ記録していない締め分）
 * ・同じような記録・予定・定期設定がすでにあれば、お知らせ（warnings）を付ける
 */
export async function checkWithData(result, today = todayString()) {
  if (result.mode !== 'record') return result;
  const r = { ...result, issues: [...result.issues], notes: [...result.notes], warnings: [], payroll: null };
  const needsTransactions = r.target === 'transaction';
  const transactions = needsTransactions ? await listAllTransactions() : [];

  // バイトの給料
  if (r.jobId && r.target === 'transaction') {
    const job = findJob(r.jobId);
    const date = r.date;
    const paid = new Set(transactions.filter((t) => isPayrollRecord(t) && t.jobId === job.id).map((t) => t.periodMonth));
    const candidates = [];
    for (let i = -3; i <= 1; i += 1) {
      const periodMonth = shiftMonth(date.slice(0, 7), i);
      const payDate = payDateFor(job, periodMonth);
      if (payDate > addDays(date, 10) || payDate < addDays(date, -75)) continue;
      candidates.push({ periodMonth, payDate, paid: paid.has(periodMonth), diff: Math.abs(parseDateString(payDate) - parseDateString(date)) });
    }
    candidates.sort((a, b) => a.diff - b.diff);
    // 給料日がいちばん近い締め分だけを使う（記録済みなら、古い締め分にずらさず確認してもらう：二重記録の防止）
    const nearest = candidates[0];
    if (nearest && !nearest.paid) {
      r.payroll = { jobId: job.id, jobName: job.name, periodMonth: nearest.periodMonth, payDate: nearest.payDate };
    } else if (nearest) {
      r.issues.push({
        field: 'jobId',
        message: `バイト先「${job.name}」の${formatMonthKey(nearest.periodMonth)}締め分（給料日 ${Number(nearest.payDate.slice(5, 7))}月${Number(nearest.payDate.slice(8))}日）の給料は、すでに記録しています。別の締め分の給料は「シフト・給料」の画面から、給料以外の収入は入力画面で直して記録してください。`,
      });
    } else {
      r.issues.push({ field: 'jobId', message: `バイト先「${job.name}」のどの締め分の給料か分かりません。「シフト・給料」の画面から入力してください。` });
    }
  }

  // 同じような記録（同じ日・同じ金額・同じ種類）
  if (needsTransactions && r.amount) {
    const txType = r.kind === 'invest' ? (r.investMode === 'sell' ? 'invest_sell' : 'invest_buy') : r.kind;
    const same = transactions.filter((t) => t.type === txType && t.date === r.date && t.amount === r.amount);
    if (same.length) {
      r.warnings.push(`同じ日・同じ金額の${{ expense: '支出', income: '収入', transfer: '振替', invest: '投資' }[r.kind]}が、すでに${same.length}件あります。二重に記録していないか確認してください。`);
    }
  }
  if (r.target === 'plan') {
    const plans = await listAllPlans();
    const norm = normalizeName(r.name);
    // 同じ日・同じ名前・同じ金額の予定がすでにある → 二重登録を防ぐため、そのままでは保存しない
    const identical = plans.filter((x) => x.kind === r.kind && x.date === r.date && (x.amount ?? null) === r.amount && (!norm || normalizeName(x.title) === norm));
    if (identical.length) {
      r.issues.push({ field: 'duplicate', message: `同じ日・同じ内容の予定「${identical[0].title}」がすでにあります（二重登録を防ぐため、このままでは保存できません）。` });
    } else if (r.amount) {
      const same = plans.filter((x) => x.kind === r.kind && x.date === r.date && x.amount === r.amount);
      if (same.length) r.warnings.push(`同じ日・同じ金額の予定が、すでに${same.length}件あります（${same.map((x) => `「${x.title}」`).join('・')}）。`);
    }
  }
  if (r.target === 'recurring') {
    const norm = normalizeName(r.name);
    const rule = recurrenceText(r.recurrence);
    // 同じ名前・同じ繰り返し・同じ金額の定期設定がすでにある → 同じ予定が二重に作られるので、そのままでは保存しない
    const identical = getRecurrings().filter(
      (x) => x.kind === r.kind && normalizeName(x.name) === norm && recurrenceText(x) === rule && (x.amount ?? null) === r.amount,
    );
    if (identical.length) {
      r.issues.push({ field: 'duplicate', message: `同じ内容の定期設定「${identical[0].name}」がすでにあります（同じ予定が二重に作られるのを防ぐため、このままでは保存できません）。` });
    } else {
      const same = getRecurrings().filter(
        (x) => x.kind === r.kind && (normalizeName(x.name) === norm || (r.amount && x.amount === r.amount && x.frequency === r.recurrence?.frequency)),
      );
      if (same.length) r.warnings.push(`似た定期設定が、すでに${same.length}件あります（${same.map((x) => `「${x.name}」`).join('・')}）。同じ予定が二重にできないよう確認してください。`);
    }
  }
  return r;
}

/* =============================================================
 * 保存用・入力画面用のデータを作る
 * ============================================================= */

/** そのまま保存できるか（要確認がない） */
export const canSaveDirectly = (r) => r.mode === 'record' && r.issues.length === 0;

/** 「この内容で保存」で使う、保存の入力（transactions / plans / recurrings の保存関数にそのまま渡す） */
export function buildSaveInput(r) {
  if (r.target === 'transaction') {
    if (r.kind === 'expense' || r.kind === 'income') {
      return {
        type: r.kind,
        amount: r.amount,
        date: r.date,
        categoryId: r.categoryId,
        subcategoryId: r.subcategoryId,
        paymentMethod: r.paymentMethod,
        accountId: r.accountId,
        store: r.store,
        item: r.item,
        memo: '',
        cardId: r.cardId,
        jobId: r.payroll?.jobId || null,
        periodMonth: r.payroll?.periodMonth || null,
        grossPay: null,
      };
    }
    if (r.kind === 'transfer') {
      return { type: 'transfer', transferKind: 'transfer', amount: r.amount, date: r.date, fromAccountId: r.fromAccountId, toAccountId: r.toAccountId, memo: '' };
    }
    return {
      type: 'invest_buy',
      amount: r.amount,
      date: r.date,
      holdingId: r.holdingId,
      paidBy: r.paidBy,
      fromAccountId: r.paidBy === 'credit' ? null : r.fromAccountId,
      cardId: r.paidBy === 'credit' ? r.cardId : null,
      quantity: null,
      memo: '',
    };
  }
  const common = {
    kind: r.kind,
    amount: r.amount,
    memo: '',
    categoryId: r.categoryId,
    subcategoryId: r.subcategoryId,
    paymentMethod: r.paymentMethod,
    accountId: r.accountId,
    cardId: r.cardId,
    transferKind: 'transfer',
    fromAccountId: r.fromAccountId,
    toAccountId: r.toAccountId,
    holdingId: r.holdingId,
    paidBy: r.paidBy,
  };
  if (r.target === 'plan') return { ...common, title: r.name, date: r.date };
  const rule = r.recurrence || {};
  return {
    ...common,
    name: r.name,
    frequency: rule.frequency,
    monthDay: rule.monthDay ?? null,
    month: rule.month ?? null,
    weekday: rule.weekday ?? null,
    interval: rule.interval ?? null,
    intervalUnit: rule.intervalUnit ?? null,
    startDate: r.startDate,
    endDate: null,
    weekendRule: 'none',
    autoComplete: false,
  };
}

/**
 * 「入力画面で直す」で開く画面と、最初に入れておく内容
 * 戻り値：{ hash, carried }（carried は form-common.js の carryOver で入力画面に渡す）
 */
export function buildFormDraft(r) {
  const amount = r.amount ? formatAmountInput(String(r.amount)) : '';
  if (r.target === 'recurring') {
    return { hash: `#/recurring/new/${r.kind}`, carried: { recurring: buildSaveInput(r) } };
  }
  if (r.target === 'plan') {
    return { hash: `#/plan/new/${r.date}`, carried: { plan: buildSaveInput(r) } };
  }
  if (r.kind === 'income' && r.payroll) {
    return { hash: `#/job/${encodeURIComponent(r.payroll.jobId)}/pay/${r.payroll.periodMonth}`, carried: { amount, date: r.date } };
  }
  if (r.kind === 'expense' || r.kind === 'income') {
    return {
      hash: `#/add/${r.kind}`,
      carried: {
        amount,
        date: r.date,
        categoryId: r.categoryId,
        subcategoryId: r.subcategoryId,
        paymentMethod: r.paymentMethod,
        // 口座が分からなかったときは、入力画面のいつもの初期値にまかせる
        accountId: r.accountId || (r.defaults.has('accountId') || r.issues.some((i) => i.field === 'accountId') ? undefined : ''),
        cardId: r.cardId,
        store: r.store,
        item: r.item,
      },
    };
  }
  if (r.kind === 'transfer') {
    return {
      hash: '#/add/transfer',
      carried: { amount, date: r.date, transferKind: r.transferKind, fromAccountId: r.fromAccountId, toAccountId: r.toAccountId, cardId: r.cardId },
    };
  }
  const mode = r.investMode === 'sell' ? 'sell' : 'buy';
  return {
    hash: `#/add/invest/${mode}${r.holdingId ? `/${encodeURIComponent(r.holdingId)}` : ''}`,
    // 支払元が書かれていなければ、入力画面のいつもの初期値（投資商品の証券口座）にまかせる
    carried: { amount, date: r.date, fromAccountId: r.defaults.has('fromAccountId') ? undefined : r.fromAccountId, paidBy: r.paidBy, cardId: r.cardId },
  };
}

/** 店舗・商品の名前が、分類辞書に登録されていないか（保存のときに辞書へ登録できる名前） */
export function unregisteredNames(r) {
  if (r.target !== 'transaction' || (r.kind !== 'expense' && r.kind !== 'income') || !r.categoryId) return [];
  const list = [];
  for (const field of ['store', 'item']) {
    const name = String(r[field] || '').trim();
    if (!normalizeName(name) || findEntryByName(r.kind, name)) continue;
    const dict = classify({ type: r.kind, store: field === 'store' ? name : '', item: field === 'item' ? name : '' });
    if (dict[field]) continue; // 辞書の名前を含む（ルールに当てはまる）
    list.push({ field, name });
  }
  return list;
}

/** 繰り返しの説明（毎月25日・毎年11月10日・毎週金曜日 など） */
export function recurrenceText(rule) {
  if (!rule) return '';
  const day = (d) => (d >= 31 && rule.frequency !== 'yearly' ? '月末' : d ? `${d}日` : '（日にち未定）');
  switch (rule.frequency) {
    case 'monthly':
      return `毎月${day(rule.monthDay)}`;
    case 'yearly':
      return `毎年${rule.month ? `${rule.month}月` : '（月未定）'}${day(rule.monthDay)}`;
    case 'weekly':
      return `毎週${rule.weekday != null ? `${WEEKDAY_LABELS[rule.weekday]}曜日` : '（曜日未定）'}`;
    case 'daily':
      return '毎日';
    case 'interval': {
      const unit = { day: '日', week: '週間', month: 'か月' }[rule.intervalUnit];
      const extra = rule.intervalUnit === 'week' && rule.weekday != null ? `・${WEEKDAY_LABELS[rule.weekday]}曜日` : rule.intervalUnit === 'month' ? `・${day(rule.monthDay)}` : '';
      return `${rule.interval}${unit}ごと${extra}`;
    }
    default:
      return FREQUENCIES.find((f) => f.id === rule.frequency)?.label || '';
  }
}
