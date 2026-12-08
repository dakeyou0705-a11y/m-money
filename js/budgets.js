// =============================================================
// budgets.js : 予算（月間予算・カテゴリー別予算）を扱うファイル【STEP 8】
//
// 【予算の保存のしかた】
//   予算は「何月から、いくらにするか」を1件ずつ保存します。
//     例）2026年12月から 食費 30,000円 ／ 2027年3月から 食費 25,000円
//   ある月の予算 ＝ その月までに始まった設定のうち、いちばん新しいもの。
//   ・予算を変えると、その月から先が変わります。それより前の月の予算は変わりません。
//   ・「この月から予算なし」にするときは、金額を null にした設定を保存します。
//   ・同じ月・同じ予算の設定は1件だけです（IDを「予算の種類＋月」で決めているので、二重にできません）。
//
// 【使った金額の計算】
//   家計簿の「支出」と同じ計算です（ホーム・履歴の支出の合計と一致します）。
//   ・クレジットカードの支出は、使った日の月に数えます（引き落としは振替なので数えません）
//   ・振替・カードの引き落とし・投資の購入は数えません
//   ・返金・立替金の回収は収入として記録するので、使った金額から引きません
//
// 予算はお金を動かしません。保存しても、残高・収支・予定・定期設定は変わりません。
//
// 予算1件のデータの形：
//   { id, scope('total'|'category'), categoryId(カテゴリー別のときだけ), fromMonth('2026-12'),
//     amount(円。null ＝ この月から予算なし), createdAt, updatedAt }
// =============================================================

import { STORES, getAll, runTransaction } from './db.js';
import { categoriesOfType, findCategory } from './categories.js';
import { MAX_AMOUNT, isValidMonthKey } from './utils.js';

/** 「残りわずか」と表示する割合（80%以上） */
export const WARN_RATIO = 0.8;

/* ---------------- 手元に置いておく一覧 ---------------- */

let records = [];

export async function loadBudgets() {
  records = (await getAll(STORES.budgets)).sort((a, b) => a.fromMonth.localeCompare(b.fromMonth));
}

export const getBudgetRecords = () => records;

/** 予算の種類を表す文字（'total' ／ 'category:exp-food'） */
export const budgetKey = (scope, categoryId = null) => (scope === 'total' ? 'total' : `category:${categoryId}`);
const keyOf = (r) => budgetKey(r.scope, r.categoryId);
const idFor = (key, fromMonth) => `budget:${key}:${fromMonth}`;

/** ある予算の種類の設定（古い月から順） */
function recordsOf(key) {
  return records.filter((r) => keyOf(r) === key);
}

/**
 * ある月に有効な設定（なければ null）
 * 戻り値：{ amount, fromMonth, record } ／ amount が null なら「予算なし」
 */
export function effectiveBudget(key, monthKey) {
  let found = null;
  for (const r of recordsOf(key)) if (r.fromMonth <= monthKey) found = r;
  if (!found || found.amount === null) return null;
  return { amount: found.amount, fromMonth: found.fromMonth, record: found };
}

/** monthKey より後の月から始まる設定（「この月からは別の予算です」の案内用） */
export function laterChanges(key, monthKey) {
  return recordsOf(key).filter((r) => r.fromMonth > monthKey);
}

/**
 * ある月の予算をまとめて返す
 * 戻り値：{ total: 金額|null, categories: Map(カテゴリーID → 金額) }
 * 削除されたカテゴリーの予算は含めない
 */
export function budgetsForMonth(monthKey) {
  const total = effectiveBudget('total', monthKey)?.amount ?? null;
  const categories = new Map();
  for (const c of categoriesOfType('expense')) {
    const b = effectiveBudget(budgetKey('category', c.id), monthKey);
    if (b) categories.set(c.id, b.amount);
  }
  return { total, categories };
}

/** その月に、予算が1つでも設定されているか */
export function hasBudgetIn(monthKey) {
  const { total, categories } = budgetsForMonth(monthKey);
  return total !== null || categories.size > 0;
}

/* ---------------- 入力チェック・保存 ---------------- */

/** 予算の金額のチェック（null は「予算なし」で OK） */
export function budgetAmountError(amount) {
  if (amount === null) return '';
  if (!Number.isInteger(amount) || amount < 1) return '予算は1円以上で入力してください（なしにするときは空欄）。';
  if (amount > MAX_AMOUNT) return '金額が大きすぎます。入力内容を確認してください。';
  return '';
}

/**
 * 予算をまとめて保存する（fromMonth の月から適用）
 * changes：[{ scope, categoryId, amount(null ＝ この月から予算なし) }]
 * ・その月の前と同じ金額になる場合は、その月の設定を消す（前の月の設定がそのまま続く）
 * ・fromMonth より後の月の設定は、そのまま残す
 * 戻り値：実際に変わった件数
 */
export async function saveBudgets(fromMonth, changes) {
  if (!isValidMonthKey(fromMonth)) throw new Error('月が正しくありません。');
  const now = new Date().toISOString();
  const puts = [];
  const deletes = [];
  for (const change of changes) {
    const scope = change.scope === 'total' ? 'total' : 'category';
    const categoryId = scope === 'category' ? change.categoryId : null;
    if (scope === 'category') {
      const category = findCategory(categoryId);
      if (!category || category.type !== 'expense') throw new Error('予算のカテゴリーが見つかりません。');
    }
    const amount = change.amount === null || change.amount === undefined ? null : Number(change.amount);
    const error = budgetAmountError(amount);
    if (error) throw new Error(error);

    const key = budgetKey(scope, categoryId);
    const id = idFor(key, fromMonth);
    const own = recordsOf(key);
    const current = own.find((r) => r.fromMonth === fromMonth) || null;
    // この月より前から続いている金額（なければ null ＝ 予算なし）
    let before = null;
    for (const r of own) if (r.fromMonth < fromMonth) before = r.amount;

    const effectiveNow = current ? current.amount : before;
    if (effectiveNow === amount) continue; // 変わらない
    if (amount === before) {
      if (current) deletes.push(id); // 前の月と同じになるので、この月の設定はいらない
      continue;
    }
    puts.push({
      id,
      scope,
      categoryId,
      fromMonth,
      amount,
      createdAt: current?.createdAt || now,
      updatedAt: now,
    });
  }
  if (!puts.length && !deletes.length) return 0;
  await runTransaction(STORES.budgets, 'readwrite', (tx) => {
    const store = tx.objectStore(STORES.budgets);
    puts.forEach((record) => store.put(record));
    deletes.forEach((id) => store.delete(id));
  });
  await loadBudgets();
  return puts.length + deletes.length;
}

/* ---------------- 使った金額 ---------------- */

/**
 * 月の支出を集計する
 * transactions：その月の取引（listTransactionsInMonth の結果）
 * plans：その月の予定（見込みの計算用。省略できる）
 * 戻り値：{ expense, byCategory: Map, planned, plannedByCategory: Map }
 *   planned … まだ実績にしていない支出の予定の合計（参考。使った金額には含めない）
 */
export function summarizeSpending(transactions, plans = []) {
  let expense = 0;
  const byCategory = new Map();
  for (const t of transactions) {
    if (t.type !== 'expense') continue; // 振替・投資・収入（返金を含む）は数えない
    expense += t.amount;
    byCategory.set(t.categoryId, (byCategory.get(t.categoryId) || 0) + t.amount);
  }
  let planned = 0;
  const plannedByCategory = new Map();
  for (const p of plans) {
    if (p.kind !== 'expense' || p.status === 'done' || !(p.amount > 0)) continue;
    planned += p.amount;
    if (p.categoryId) plannedByCategory.set(p.categoryId, (plannedByCategory.get(p.categoryId) || 0) + p.amount);
  }
  return { expense, byCategory, planned, plannedByCategory };
}

/**
 * 予算1つの状態
 * 戻り値：{ budget, used, remaining, ratio, level('ok'|'warn'|'over'), planned, forecast, forecastRemaining }
 */
export function budgetStatus(budget, used, planned = 0) {
  const remaining = budget - used;
  const ratio = budget > 0 ? used / budget : 0;
  const level = used > budget ? 'over' : ratio >= WARN_RATIO ? 'warn' : 'ok';
  const forecast = used + planned;
  return { budget, used, remaining, ratio, level, planned, forecast, forecastRemaining: budget - forecast };
}

/**
 * 月の予算と使った金額をまとめて計算する
 * 戻り値：{
 *   monthKey, total: 状態|null,
 *   categories: [{ category, ...状態 }]（カテゴリーの並び順）,
 *   categoryBudgetSum, overCount, warnCount, hasAny,
 *   spending（summarizeSpending の結果）, unbudgetedExpense（予算のないカテゴリーの支出）
 * }
 */
export function computeBudgetReport(monthKey, transactions, plans = []) {
  const budgets = budgetsForMonth(monthKey);
  const spending = summarizeSpending(transactions, plans);
  const total = budgets.total !== null ? budgetStatus(budgets.total, spending.expense, spending.planned) : null;
  const categories = [];
  let unbudgetedExpense = 0;
  for (const category of categoriesOfType('expense')) {
    const used = spending.byCategory.get(category.id) || 0;
    if (!budgets.categories.has(category.id)) {
      unbudgetedExpense += used;
      continue;
    }
    const planned = spending.plannedByCategory.get(category.id) || 0;
    categories.push({ category, ...budgetStatus(budgets.categories.get(category.id), used, planned) });
  }
  // 削除されたカテゴリーなどの支出も「予算のない支出」に数える
  for (const [categoryId, used] of spending.byCategory) {
    if (!findCategory(categoryId)) unbudgetedExpense += used;
  }
  const categoryBudgetSum = categories.reduce((sum, c) => sum + c.budget, 0);
  const all = [...(total ? [total] : []), ...categories];
  return {
    monthKey,
    total,
    categories,
    categoryBudgetSum,
    overCount: categories.filter((c) => c.level === 'over').length,
    warnCount: categories.filter((c) => c.level === 'warn').length,
    hasAny: all.length > 0,
    spending,
    unbudgetedExpense,
  };
}
