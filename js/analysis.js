// =============================================================
// analysis.js : グラフ・分析のための集計【STEP 9-2】
//
// ・この画面は「見るだけ」です。データは何も変えず、何も保存しません。
// ・計算は、ほかの画面と同じ関数を使います（数字が画面ごとに違わないように）。
//     収入・支出・収支 … transactions.js の summarize（ホーム・履歴と同じ）
//       - 振替・カードの引き落とし・投資は含めない
//       - 返金・立替金回収は収入とは分けて数え、収支には含める
//     資産 … balances.js の computeAssets（資産の画面と同じ）
//       - 月末（年別は年末）の金額。今月（今年）は今日の金額
//       - 残高を一度も記録していない期間は「記録なし」（グラフに線を描かない）
//     予算 … budgets.js の computeBudgetReport（予算の画面と同じ。実績だけで計算）
//     貯金目標 … goals.js の savingsFromAssets（予算・貯金目標の画面と同じ）
//     来月末の見込み … nextMonthForecast（資産の推移の点線）【シフトの給料の見込み】
//       - 給料の見込みは jobs.js の buildPayrolls（シフト・給料の画面と同じ）
//       - カードの引き落とし予定は cards.js の buildStatements（カードの画面と同じ）
//
// 期間の表し方：{ type: 'month' | 'year', key: '2026-12' | '2026' }
// =============================================================

import { getAccounts, getHoldings, kindInfo, listAllSnapshots } from './assets.js';
import { computeAssets } from './balances.js';
import { budgetStatus, computeBudgetReport } from './budgets.js';
import { buildStatements, dueDateFor, findCard, statementMonthFor, unpaidStatements } from './cards.js';
import { findCategory } from './categories.js';
import { getGoals, savingsFromAssets } from './goals.js';
import { buildPayrolls, listAllShifts, unpaidPayrolls } from './jobs.js';
import { isOverdue, listAllPlans } from './plans.js';
import { listAllTransactions, summarize } from './transactions.js';
import { dayOfMonth, shiftMonth, todayString } from './utils.js';

export const MONTH_SPAN = 12; // 月別のグラフに出す月数
export const YEAR_SPAN = 5; // 年別のグラフに出す年数

/* ---------------- データの読み込み ---------------- */

/** 集計に使うデータをまとめて読み込む（読むだけ） */
export async function loadAnalysisData() {
  const [transactions, snapshots, plans, shifts] = await Promise.all([listAllTransactions(), listAllSnapshots(), listAllPlans(), listAllShifts()]);
  const byMonth = new Map(); // '2026-12' → その月の取引
  for (const t of transactions) {
    const key = t.date.slice(0, 7);
    if (!byMonth.has(key)) byMonth.set(key, []);
    byMonth.get(key).push(t);
  }
  return { transactions, snapshots, plans, shifts, accounts: getAccounts(), holdings: getHoldings(), byMonth };
}

/* ---------------- 期間 ---------------- */

export const currentKey = (type, today = todayString()) => (type === 'year' ? today.slice(0, 4) : today.slice(0, 7));
export const isValidYearKey = (text) => /^\d{4}$/.test(String(text || '')) && Number(text) >= 1900;

/** 期間を n 個ずらす（月なら n か月、年なら n 年） */
export function shiftKey(type, key, n) {
  return type === 'year' ? String(Number(key) + n) : shiftMonth(key, n);
}

/** 期間の最初と最後の日（日付の文字の範囲。家計簿の月の範囲と同じく「-31」まで） */
export function periodBounds(type, key) {
  return type === 'year' ? { from: `${key}-01-01`, to: `${key}-12-31` } : { from: `${key}-01`, to: `${key}-31` };
}

/** 期間の終わりの日（資産を計算する日）。今日より後なら今日。まだ始まっていない期間は null */
export function periodEndDate(type, key, today = todayString()) {
  const { from } = periodBounds(type, key);
  if (from > today) return null;
  const end = type === 'year' ? `${key}-12-31` : dayOfMonth(key, 31);
  return end < today ? end : today;
}

/** その期間の月（'2026-01' … '2026-12'。月別ならその月だけ） */
export function monthsOf(type, key) {
  if (type === 'month') return [key];
  return Array.from({ length: 12 }, (_, i) => `${key}-${String(i + 1).padStart(2, '0')}`);
}

/** いちばん古いデータ（取引・残高の記録）の月。データがなければ null */
export function firstDataMonth(data) {
  let first = null;
  for (const t of data.transactions) if (!first || t.date < first) first = t.date;
  for (const s of data.snapshots) if (!first || s.date < first) first = s.date;
  return first ? first.slice(0, 7) : null;
}

/** 選べる期間の範囲（古いほう：データのある最初の期間 ／ 新しいほう：今月・今年） */
export function periodLimits(type, data, today = todayString()) {
  const firstMonth = firstDataMonth(data);
  const last = currentKey(type, today);
  if (!firstMonth) return { first: last, last };
  const first = type === 'year' ? firstMonth.slice(0, 4) : firstMonth;
  return { first: first < last ? first : last, last };
}

/** グラフに出す期間の並び（選んだ期間で終わる。データのある最初の期間より前は出さない） */
export function seriesKeys(type, key, data, today = todayString()) {
  const span = type === 'year' ? YEAR_SPAN : MONTH_SPAN;
  const { first } = periodLimits(type, data, today);
  const keys = [];
  for (let i = span - 1; i >= 0; i -= 1) {
    const k = shiftKey(type, key, -i);
    if (k >= first || i === 0) keys.push(k);
  }
  return keys;
}

/* ---------------- 収入・支出・収支 ---------------- */

/** その期間の取引 */
export function transactionsOf(data, type, key) {
  return monthsOf(type, key).flatMap((m) => data.byMonth.get(m) || []);
}

/** その期間の収入・返金・支出・収支（ホーム・履歴と同じ計算） */
export function cashflowOf(data, type, key) {
  return { key, ...summarize(transactionsOf(data, type, key)) };
}

export function cashflowSeries(data, type, keys) {
  return keys.map((k) => cashflowOf(data, type, k));
}

/* ---------------- 資産 ---------------- */

/** その日の資産（資産の画面と同じ計算）と、記録があるかどうか */
export function assetsAt(data, date) {
  const assets = computeAssets(data, date);
  const recorded = { cash: false, bank: false, investment: false, other: false };
  for (const row of assets.accounts) {
    if (row.anchor) recorded[kindInfo(row.account.kind).group] = true;
  }
  const holdingRecorded = assets.holdings.some((row) => row.anchor);
  if (holdingRecorded) recorded.investment = true;
  const any = Object.values(recorded).some(Boolean);
  return { assets, recorded, any, holdingRecorded };
}

/**
 * 資産の推移
 * 戻り値：[{ key, date, total, cash, bank, investment, other, holdingsValue, cost, unrealizedGain }]
 *   記録のない項目・まだ始まっていない期間は null（グラフに線を描かない）
 */
export function assetSeries(data, type, keys, today = todayString()) {
  return keys.map((key) => {
    const date = periodEndDate(type, key, today);
    const empty = { key, date, total: null, cash: null, bank: null, investment: null, other: null, holdingsValue: null, cost: null, unrealizedGain: null };
    if (!date) return empty;
    const { assets, recorded, any, holdingRecorded } = assetsAt(data, date);
    if (!any) return empty;
    const t = assets.totals;
    return {
      key,
      date,
      total: t.total,
      cash: recorded.cash ? t.cash : null,
      bank: recorded.bank ? t.bank : null,
      investment: recorded.investment ? t.investment : null,
      other: recorded.other ? t.other : null,
      holdingsValue: holdingRecorded ? t.holdingsValue : null,
      cost: holdingRecorded ? t.cost : null,
      unrealizedGain: holdingRecorded ? t.unrealizedGain : null,
    };
  });
}

/* ---------------- 来月末の見込み【シフトの給料の見込み】 ---------------- */

/**
 * 来月末の総資産の見込み（グラフ・分析の「資産の推移」の点線）
 *
 *   今日の総資産（資産の画面と同じ）
 *   ＋ 先の日付で記録した分 … 来月末までの日付で、もう記録してある収支など（来月末の日付で資産の画面と同じ計算をした差）
 *   ＋ バイトの給料の見込み … まだ実際の給料を入力していない締め分（シフトから計算）で、給料日が来月末までのもの
 *   ＋ 予定の収入 − 予定の支出 … まだ実績にしていない予定で、日付が来月末までのもの
 *        （クレジットカード払いの予定は、そのカードの引き落とし日で数える）
 *   − カードの引き落とし予定 … まだ引き落としを記録していない締め分で、引き落とし日が来月末までのもの
 *
 * ・日付を過ぎて、まだ記録していないもの（給料日・予定日・引き落とし日を過ぎたもの）も含める（overdue: true）。
 * ・振替・投資・その他の予定と、金額のない予定は含めない（資産の中での移動、または金額が分からないため）。
 * ・データは何も変えない（見るだけ）。
 *
 * 戻り値：資産を記録していなければ null。
 *   { key（来月）, date（来月末）, current（今日の総資産）, recorded（先の日付で記録した分）,
 *     payroll, planIncome, planExpense, card（それぞれの合計。支出・引き落としも正の数）, total（見込み）,
 *     items: [{ type: 'payroll' | 'plan' | 'card', date, amount（増える＋／減る−）, overdue, payroll | plan | statement }] }
 */
export function nextMonthForecast(data, today = todayString()) {
  const now = assetsAt(data, today);
  if (!now.any) return null;
  const key = shiftMonth(today.slice(0, 7), 1);
  const date = dayOfMonth(key, 31); // 来月の最後の日
  const current = now.assets.totals.total;
  const recorded = computeAssets(data, date).totals.total - current;
  const items = [];

  // バイトの給料の見込み（シフト・給料の画面と同じ計算）
  for (const p of unpaidPayrolls(buildPayrolls(data.shifts || [], data.transactions, { today }))) {
    if (p.payDate <= date) items.push({ type: 'payroll', date: p.payDate, amount: p.estimate, overdue: p.payDate < today, payroll: p });
  }

  // 予定の収入・支出（実績にしていないもの）
  for (const plan of data.plans || []) {
    if (plan.status === 'done' || !plan.amount || (plan.kind !== 'income' && plan.kind !== 'expense')) continue;
    const card = plan.kind === 'expense' && plan.paymentMethod === 'credit' ? findCard(plan.cardId) : null;
    const when = card ? dueDateFor(card, statementMonthFor(card, plan.date)) : plan.date; // カード払いは引き落とし日
    if (when > date) continue;
    items.push({ type: 'plan', date: when, amount: plan.kind === 'income' ? plan.amount : -plan.amount, overdue: isOverdue(plan, today), plan });
  }

  // カードの引き落とし予定（カードの画面と同じ計算）
  for (const s of unpaidStatements(buildStatements(data.transactions, { today }))) {
    if (s.dueDate <= date) items.push({ type: 'card', date: s.dueDate, amount: -s.amount, overdue: s.dueDate < today, statement: s });
  }

  items.sort((a, b) => a.date.localeCompare(b.date) || b.amount - a.amount);
  const sumOf = (fn) => items.filter(fn).reduce((sum, i) => sum + Math.abs(i.amount), 0);
  const payroll = sumOf((i) => i.type === 'payroll');
  const planIncome = sumOf((i) => i.type === 'plan' && i.amount > 0);
  const planExpense = sumOf((i) => i.type === 'plan' && i.amount < 0);
  const card = sumOf((i) => i.type === 'card');
  return { key, date, current, recorded, payroll, planIncome, planExpense, card, total: current + recorded + payroll + planIncome - planExpense - card, items };
}

/* ---------------- 投資損益 ---------------- */

/** その期間に売却して確定した損益（売却益の合計。資産の画面の「売却益」と同じ値の合計） */
export function realizedGainOf(data, type, key) {
  let gain = 0;
  let count = 0;
  for (const t of transactionsOf(data, type, key)) {
    if (t.type !== 'invest_sell') continue;
    gain += t.gain || 0;
    count += 1;
  }
  return { gain, count };
}

/** 投資を使っているか（投資商品がある、または売却の記録がある） */
export function hasInvestments(data) {
  return data.holdings.length > 0 || data.transactions.some((t) => t.type === 'invest_buy' || t.type === 'invest_sell');
}

/* ---------------- カテゴリー別支出 ---------------- */

/** 支出をカテゴリーごとに合計する（Map：カテゴリーID → 金額） */
export function expenseByCategory(transactions) {
  const map = new Map();
  for (const t of transactions) {
    if (t.type !== 'expense') continue;
    map.set(t.categoryId, (map.get(t.categoryId) || 0) + t.amount);
  }
  return map;
}

/**
 * カテゴリー別支出（金額の大きい順）
 * 戻り値：{ total, prevTotal, rows: [{ categoryId, category(削除済みなら null), amount, ratio, prev, diff }] }
 *   prev は前の期間（月別は前月、年別は前年）の金額
 */
export function categoryBreakdown(data, type, key) {
  const current = expenseByCategory(transactionsOf(data, type, key));
  const previous = expenseByCategory(transactionsOf(data, type, shiftKey(type, key, -1)));
  const total = [...current.values()].reduce((sum, n) => sum + n, 0);
  const prevTotal = [...previous.values()].reduce((sum, n) => sum + n, 0);
  const rows = [...current.entries()]
    .map(([categoryId, amount]) => {
      const prev = previous.get(categoryId) || 0;
      return { categoryId, category: findCategory(categoryId), amount, ratio: total > 0 ? amount / total : 0, prev, diff: amount - prev };
    })
    .sort((a, b) => b.amount - a.amount);
  // 前の期間にだけ使ったカテゴリー（今の期間は ¥0）
  const onlyPrevious = [...previous.entries()]
    .filter(([categoryId]) => !current.has(categoryId))
    .map(([categoryId, prev]) => ({ categoryId, category: findCategory(categoryId), amount: 0, ratio: 0, prev, diff: -prev }))
    .sort((a, b) => b.prev - a.prev);
  return { total, prevTotal, rows, onlyPrevious };
}

/* ---------------- 予算 ---------------- */

/**
 * 月の予算と使った金額（予算の画面・ホームのカードと同じ考え方）
 *   月間予算があれば：月間予算 と 支出全体
 *   なければ：カテゴリー別予算の合計 と その予算を決めたカテゴリーの支出の合計
 * 戻り値：{ key, budget(null ＝ 予算なし), used, ratio, level, report }
 */
export function budgetPoint(data, monthKey) {
  const report = computeBudgetReport(monthKey, data.byMonth.get(monthKey) || []);
  if (report.total) {
    const t = report.total;
    return { key: monthKey, budget: t.budget, used: t.used, ratio: t.ratio, level: t.level, byTotal: true, report };
  }
  if (report.categories.length) {
    const status = budgetStatus(report.categoryBudgetSum, report.categories.reduce((sum, c) => sum + c.used, 0));
    return { key: monthKey, budget: status.budget, used: status.used, ratio: status.ratio, level: status.level, byTotal: false, report };
  }
  return { key: monthKey, budget: null, used: report.spending.expense, ratio: null, level: null, byTotal: false, report };
}

/**
 * 予算のグラフに出す月
 *   月別：選んだ月までの12か月（データのある最初の月より前は出さない）
 *   年別：選んだ年の1月〜12月（今月より後は出さない）。予算は月ごとの設定のため
 */
export function budgetMonths(type, key, data, today = todayString()) {
  if (type === 'month') return seriesKeys('month', key, data, today);
  const thisMonth = today.slice(0, 7);
  return monthsOf('year', key).filter((m) => m <= thisMonth);
}

/* ---------------- 貯金目標 ---------------- */

/**
 * 期間の終わり（今月・今年は今日）の時点の、貯金目標の達成率
 * 戻り値：[{ goal, amount, rate, achieved }]
 */
export function goalsAt(data, date) {
  const goals = getGoals();
  if (!goals.length || !date) return goals.map((goal) => ({ goal, amount: null, rate: null, achieved: false }));
  const assets = computeAssets(data, date);
  return goals.map((goal) => {
    const { amount } = savingsFromAssets(goal, assets, date);
    return { goal, amount, rate: goal.target > 0 ? amount / goal.target : 0, achieved: amount >= goal.target };
  });
}

/* ---------------- 比較 ---------------- */

/**
 * 比べる期間
 *   月別：選んだ月・前月・前年同月 ／ 年別：選んだ年・前年
 */
export function comparisonKeys(type, key) {
  if (type === 'year') return [{ key, role: 'current' }, { key: shiftKey('year', key, -1), role: 'prev' }];
  return [
    { key, role: 'current' },
    { key: shiftMonth(key, -1), role: 'prev' },
    { key: shiftMonth(key, -12), role: 'lastYear' },
  ];
}

/**
 * 比較の表のデータ
 * 戻り値：{ columns: [{ key, role, cashflow, categories: Map, totalAssets(null ＝ 記録なし) }], categoryIds: [...] }
 */
export function comparison(data, type, key, today = todayString()) {
  const columns = comparisonKeys(type, key).map(({ key: k, role }) => {
    const items = transactionsOf(data, type, k);
    const date = periodEndDate(type, k, today);
    let totalAssets = null;
    if (date) {
      const { assets, any } = assetsAt(data, date);
      if (any) totalAssets = assets.totals.total;
    }
    return { key: k, role, cashflow: summarize(items), categories: expenseByCategory(items), totalAssets };
  });
  // カテゴリーは、選んだ期間の金額が大きい順（選んだ期間に使っていないものは、そのあと）
  const ids = new Set();
  columns.forEach((c) => c.categories.forEach((_, id) => ids.add(id)));
  const current = columns[0].categories;
  const categoryIds = [...ids].sort((a, b) => (current.get(b) || 0) - (current.get(a) || 0) || maxOf(columns, b) - maxOf(columns, a));
  return { columns, categoryIds };
}

const maxOf = (columns, id) => Math.max(...columns.map((c) => c.categories.get(id) || 0));
