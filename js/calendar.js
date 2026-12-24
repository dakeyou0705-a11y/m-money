// =============================================================
// calendar.js : カレンダーの計算をするファイル【STEP 3】
// （月のマス目・週の日付・日ごとの集計。画面は views/calendar.js）
//
// 日ごとの集計のルール：
//   ・収入・支出・収支は「実績（取引）」だけで計算する。予定は含めない。
//   ・振替・投資は収入・支出に含めない（家計簿の他の画面と同じ）。
//   ・返金・立替金回収は収入とは別に集計する（収支には含める）。
//   ・シフト・カードの引き落とし予定・給料日（見込み）も表示するが、合計には含めない。
//   ・何日も続く予定（旅行など）は、続く日すべてに表示する。同じ日の予定は時刻の順に並べる【STEP 7】
//
// 週のはじまり【STEP 14】：日曜日か月曜日を選べる（meta の 'calendarWeekStart' に保存。最初は日曜日）
// =============================================================

import { getMeta, setMeta } from './db.js';
import { holidayName } from './holidays.js';
import { summarize } from './transactions.js';
import { buildStatements, unpaidStatements } from './cards.js';
import { buildPayrolls, unpaidPayrolls } from './jobs.js';
import { comparePlansInDay, planDates } from './plans.js';
import { addDays, parseDateString, toDateString } from './utils.js';

export { addDays }; // 日付を n 日ずらす（utils.js にあるものを、ここからも使えるようにする）

export const WEEKDAY_LABELS = ['日', '月', '火', '水', '木', '金', '土'];

/* ---------------- 週のはじまり【STEP 14】 ---------------- */

const WEEK_START_KEY = 'calendarWeekStart';
let weekStart = 0; // 0 = 日曜日はじまり ／ 1 = 月曜日はじまり

/** 保存してある設定を読み込む（アプリの起動時に1回） */
export async function loadWeekStart() {
  weekStart = (await getMeta(WEEK_START_KEY)) === 1 ? 1 : 0;
}

export const getWeekStart = () => weekStart;

/** 週のはじまりを変えて保存する（保存できたときだけ変わる） */
export async function saveWeekStart(value) {
  const next = Number(value) === 1 ? 1 : 0;
  await setMeta(WEEK_START_KEY, next);
  weekStart = next;
}

/** 日曜日と祝日は赤、土曜日は青（祝日の土曜日は赤）にするための印 */
export function dayColorClass(dateText) {
  const weekday = weekdayOf(dateText);
  if (weekday === 0 || holidayName(dateText)) return 'is-sun';
  return weekday === 6 ? 'is-sat' : '';
}

/** カレンダーの上の曜日の並び（週のはじまりから順に） */
export function weekdayHeadHTML() {
  return Array.from({ length: 7 }, (_, i) => (weekStart + i) % 7)
    .map((w) => `<span class="${w === 0 ? 'is-sun' : w === 6 ? 'is-sat' : ''}">${WEEKDAY_LABELS[w]}</span>`)
    .join('');
}

/** その日を含む週の最初の日（日曜日か月曜日） */
export function startOfWeek(dateText) {
  const d = parseDateString(dateText);
  d.setDate(d.getDate() - ((d.getDay() - weekStart + 7) % 7));
  return toDateString(d);
}

/** '2026-12-07' → '2026-12' */
export const monthKeyOf = (dateText) => dateText.slice(0, 7);

/** 曜日（0 = 日曜日 〜 6 = 土曜日） */
export const weekdayOf = (dateText) => parseDateString(dateText).getDay();

/** その日を含む週の7日分（週のはじまりから） */
export function weekDates(dateText) {
  const start = startOfWeek(dateText);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

/**
 * 月表示のマス目（週ごとの日付の並び）
 * 1日を含む週の最初の日から、月末を含む週の最後の日まで（4〜6週）
 */
export function monthGrid(monthKey) {
  const weeks = [];
  let cursor = startOfWeek(`${monthKey}-01`);
  do {
    const week = [];
    for (let i = 0; i < 7; i += 1) {
      week.push(cursor);
      cursor = addDays(cursor, 1);
    }
    weeks.push(week);
  } while (monthKeyOf(cursor) === monthKey);
  return weeks;
}

/** 月の最終日（'2026-02' → '2026-02-28'） */
export function lastDayOfMonth(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  return toDateString(new Date(y, m, 0));
}

/** 何も記録がない日 */
export function emptyDay(date) {
  return {
    date,
    transactions: [],
    plans: [],
    openPlans: [],
    income: 0,
    refund: 0,
    expense: 0,
    balance: 0,
    count: 0,
    hasTransfer: false,
    hasInvest: false,
    shifts: [], // その日のシフト
    dues: [], // その日が引き落とし日の、まだ記録していないカードの締め分
    paydays: [], // その日が給料日の、まだ実際の給料を入力していない締め分
  };
}

/**
 * カレンダーに表示する「これから」の情報
 * ・まだ引き落としを記録していないカードの締め分（利用額があるもの）
 * ・まだ実際の給料を入力していない給料（見込みがあるもの）
 */
export function buildUpcoming(transactions, shifts, today) {
  return {
    statements: unpaidStatements(buildStatements(transactions, { today })),
    payrolls: unpaidPayrolls(buildPayrolls(shifts, transactions, { today })),
  };
}

/**
 * 取引と予定を日付ごとにまとめる
 * 戻り値：Map（'2026-12-07' → { transactions, plans, openPlans, income, refund, expense, balance, hasTransfer, hasInvest,
 *                              shifts, dues, paydays }）
 * extra：{ shifts, statements（引き落とし予定）, payrolls（給料日） } … 表示するだけで、合計には含めない
 */
export function buildDayMap(transactions, plans, { shifts = [], statements = [], payrolls = [] } = {}) {
  const map = new Map();
  const dayOf = (date) => {
    if (!map.has(date)) map.set(date, emptyDay(date));
    return map.get(date);
  };
  for (const t of transactions) dayOf(t.date).transactions.push(t);
  for (const p of plans) {
    for (const date of planDates(p)) dayOf(date).plans.push(p); // 何日も続く予定は、続く日すべてに置く【STEP 7】
  }
  for (const s of shifts) dayOf(s.date).shifts.push(s);
  for (const s of statements) dayOf(s.dueDate).dues.push(s);
  for (const p of payrolls) dayOf(p.payDate).paydays.push(p);

  for (const day of map.values()) {
    Object.assign(day, summarize(day.transactions)); // 予定は含めない
    day.hasTransfer = day.transactions.some((t) => t.type === 'transfer');
    day.hasInvest = day.transactions.some((t) => t.type === 'invest_buy' || t.type === 'invest_sell');
    day.plans.sort(comparePlansInDay); // 何日も続く予定 → 終日 → 開始時刻の早い順【STEP 7】
    day.openPlans = day.plans.filter((p) => p.status !== 'done'); // まだ実績にしていない予定
    day.shifts.sort((a, b) => a.start.localeCompare(b.start));
  }
  return map;
}

/** 期間（from〜to）の取引の合計（予定は含めない） */
export function summarizeRange(transactions, from, to) {
  return summarize(transactions.filter((t) => t.date >= from && t.date <= to));
}

/** まだ実績にしていない予定の、収入・支出の見込み（金額のある予定だけ） */
export function sumOpenPlans(plans) {
  let income = 0;
  let expense = 0;
  for (const p of plans) {
    if (p.status === 'done' || !p.amount) continue;
    if (p.kind === 'income') income += p.amount;
    if (p.kind === 'expense') expense += p.amount;
  }
  return { income, expense };
}

/** マスの中に表示する短い金額（980 / 9,800 / 1.2万 / 12万 / 1.5億） */
export function compactAmount(amount) {
  const n = Math.abs(Math.round(amount));
  if (n < 10000) return n.toLocaleString('ja-JP');
  if (n < 100000000) {
    const man = n / 10000;
    return `${man < 10 ? Math.floor(man * 10) / 10 : Math.floor(man)}万`;
  }
  const oku = n / 100000000;
  return `${oku < 10 ? Math.floor(oku * 10) / 10 : Math.floor(oku)}億`;
}
