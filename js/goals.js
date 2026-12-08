// =============================================================
// goals.js : 貯金目標を扱うファイル【STEP 8】
//
// ・貯金目標は「見るためだけ」の設定です。お金を動かしたり、記録を作ったりはしません。
//   （保存しても、残高・収支・予定・定期設定は変わりません）
// ・現在の貯金額 ＝ 選んだ口座の今の残高の合計（資産の画面と同じ計算）
//   「投資資産を含める」をオンにすると、証券口座の預り金と投資商品の評価額も足します。
//   （証券口座は「投資資産を含める」でまとめて数えるので、口座の選択肢には出しません。二重に数えないため）
// ・月ごとの貯金額 ＝ その月の終わり（今月は今日）の時点の残高で計算します。
//
// 貯金目標1件のデータの形：
//   { id, name, target(目標金額), deadline('2027-03-31'|null), accountIds: [口座ID...],
//     includeInvestments(true/false), memo, order(並び順), createdAt, updatedAt }
// =============================================================

import { STORES, getAll, runTransaction } from './db.js';
import { findAccount, getAccounts, getHoldings, kindInfo, listAllSnapshots } from './assets.js';
import { computeAssets } from './balances.js';
import { listAllTransactions } from './transactions.js';
import { createId, dayOfMonth, isValidDateString, moneyError, shiftMonth, throwIfErrors, todayString } from './utils.js';

const LIMITS = { name: 30, memo: 1000 };
export const HISTORY_MONTHS = 6; // 月ごとの貯金額を表示する月数

/** 貯金として数えられる口座（証券口座は「投資資産を含める」で数える） */
export const isSavingsAccountKind = (kind) => kindInfo(kind).group !== 'investment';

/* ---------------- 手元に置いておく一覧 ---------------- */

let goals = [];
const byOrder = (a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.createdAt).localeCompare(String(b.createdAt));

export async function loadGoals() {
  goals = (await getAll(STORES.savingsGoals)).sort(byOrder);
}

export const getGoals = () => goals;
export const findGoal = (id) => (id && goals.find((g) => g.id === id)) || null;

/* ---------------- 入力チェック・保存 ---------------- */

export function validateGoal(input, existing = null) {
  const errors = {};
  const name = String(input.name ?? '').trim().slice(0, LIMITS.name);
  if (!name) errors.name = '目標の名前を入力してください。';

  const target = Number(input.target);
  const targetError = moneyError(input.target, { label: '目標金額', allowZero: false });
  if (targetError) errors.target = targetError;

  let deadline = input.deadline || null;
  if (deadline && !isValidDateString(deadline)) errors.deadline = '期限の日付を正しく入力してください。';
  // 新しく決める期限は、今日以降にする（すでに過ぎた期限は、編集で変えないかぎりそのまま）
  else if (deadline && deadline < todayString() && deadline !== existing?.deadline) errors.deadline = '期限は今日以降の日付を選んでください。';
  if (!deadline) deadline = null;

  const accountIds = [...new Set((input.accountIds || []).filter((id) => {
    const account = findAccount(id);
    return account && isSavingsAccountKind(account.kind);
  }))];
  const includeInvestments = Boolean(input.includeInvestments);
  if (!accountIds.length && !includeInvestments) errors.accounts = '貯金として数える口座を1つ以上選ぶか、「投資資産を含める」をオンにしてください。';

  const memo = String(input.memo ?? '').trim().slice(0, LIMITS.memo);
  return { errors, value: { name, target, deadline, accountIds, includeInvestments, memo } };
}

/** 貯金目標を保存する（新規・編集） */
export async function saveGoal(input, existing = null) {
  const { errors, value } = validateGoal(input, existing);
  throwIfErrors(errors);
  const now = new Date().toISOString();
  const maxOrder = goals.reduce((max, g) => Math.max(max, g.order ?? 0), -1);
  const record = {
    ...(existing || {}),
    ...value,
    id: existing?.id || createId(),
    order: existing ? existing.order ?? 0 : maxOrder + 1,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  await runTransaction(STORES.savingsGoals, 'readwrite', (tx) => {
    tx.objectStore(STORES.savingsGoals).put(record);
  });
  await loadGoals();
  return record;
}

/** 貯金目標を削除する（口座の残高や記録は変わらない） */
export async function deleteGoal(id) {
  await runTransaction(STORES.savingsGoals, 'readwrite', (tx) => {
    tx.objectStore(STORES.savingsGoals).delete(id);
  });
  await loadGoals();
}

/** 並び順を保存する（いちばん上の目標がホームに表示される） */
export async function saveGoalOrder(ids) {
  const now = new Date().toISOString();
  await runTransaction(STORES.savingsGoals, 'readwrite', (tx) => {
    const store = tx.objectStore(STORES.savingsGoals);
    ids.forEach((id, order) => {
      const goal = findGoal(id);
      if (goal) store.put({ ...goal, order, updatedAt: now });
    });
  });
  await loadGoals();
}

/* ---------------- 計算 ---------------- */

/** 資産の計算に使うデータを読み込む（何度も計算するときは、1回だけ読み込んで使い回す） */
export async function loadGoalData() {
  const [snapshots, transactions] = await Promise.all([listAllSnapshots(), listAllTransactions()]);
  return { accounts: getAccounts(), holdings: getHoldings(), snapshots, transactions };
}

/**
 * ある時点の貯金額（computeAssets の結果から計算する）
 * 戻り値：{ amount, parts: [{ label, amount, accountId? }], recorded(残高の記録がある口座・商品があるか) }
 */
export function savingsFromAssets(goal, assets) {
  const parts = [];
  let recorded = false;
  for (const id of goal.accountIds) {
    const row = assets.accountById.get(id);
    if (!row) continue; // 削除された口座は数えない
    parts.push({ accountId: id, account: row.account, amount: row.balance });
    if (row.anchor) recorded = true;
  }
  if (goal.includeInvestments) {
    parts.push({ investments: true, amount: assets.totals.investment, securitiesCash: assets.totals.securitiesCash, holdingsValue: assets.totals.holdingsValue });
    if (assets.accounts.some((r) => kindInfo(r.account.kind).group === 'investment' && r.anchor) || assets.holdings.some((r) => r.anchor)) recorded = true;
  }
  return { amount: parts.reduce((sum, p) => sum + p.amount, 0), parts, recorded };
}

/** 期限までの月数（今月を含む。期限の月が今月なら 1。期限がない・過ぎたときは null） */
export function monthsUntil(deadline, today = todayString()) {
  if (!deadline || deadline < today) return null;
  const [ty, tm] = today.split('-').map(Number);
  const [dy, dm] = deadline.split('-').map(Number);
  return (dy - ty) * 12 + (dm - tm) + 1;
}

/**
 * 目標の進み具合
 * 戻り値：{ current, target, rate(0〜), remaining, achieved, overdue, monthsLeft, perMonth, parts, missingAccounts }
 */
export function goalProgress(goal, assets, today = todayString()) {
  const { amount: current, parts } = savingsFromAssets(goal, assets);
  const remaining = Math.max(0, goal.target - current);
  const achieved = current >= goal.target;
  const overdue = Boolean(goal.deadline && goal.deadline < today && !achieved);
  const monthsLeft = monthsUntil(goal.deadline, today);
  const perMonth = !achieved && monthsLeft ? Math.ceil(remaining / monthsLeft) : null;
  const missingAccounts = goal.accountIds.filter((id) => !assets.accountById.has(id)).length;
  return { current, target: goal.target, rate: goal.target > 0 ? current / goal.target : 0, remaining, achieved, overdue, monthsLeft, perMonth, parts, missingAccounts };
}

/** 月の終わりの日（今月なら今日） */
function monthEnd(monthKey, today) {
  const end = dayOfMonth(monthKey, 31);
  return end < today ? end : today;
}

/**
 * 月ごとの貯金額（月末時点。今月は今日時点）
 * 戻り値：新しい月から順に [{ monthKey, date, amount, change(前の月との差。分からなければ null), recorded }]
 */
export function goalHistory(goal, data, today = todayString(), months = HISTORY_MONTHS) {
  const thisMonth = today.slice(0, 7);
  const points = [];
  // 前の月との差を出すため、1か月多く計算する
  for (let i = months; i >= 0; i -= 1) {
    const monthKey = shiftMonth(thisMonth, -i);
    const date = monthEnd(monthKey, today);
    const assets = computeAssets(data, date);
    const { amount, recorded } = savingsFromAssets(goal, assets);
    points.push({ monthKey, date, amount, recorded });
  }
  const rows = points.slice(1).map((p, i) => {
    const prev = points[i];
    return { ...p, change: p.recorded && prev.recorded ? p.amount - prev.amount : null };
  });
  return rows.reverse();
}
