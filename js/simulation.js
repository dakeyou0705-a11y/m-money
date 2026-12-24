// =============================================================
// simulation.js : これからの貯金額の計算と「お試し入力」の保存【STEP 10-1】
//
// 【考え方】
//   ・「今の貯金額」に、これから入るお金・出ていくお金を月ごとに足し引きして、月末の貯金額を見込みます。
//   ・貯金額 ＝ 現金・銀行・電子マネーなどの残高の合計（投資は含めない。証券口座へ移すお金は、貯金から減る）。
//   ・計算するだけです。残高・収支・カレンダー・定期設定のデータは、何も変えません。
//
// 【使うもの】（ほかの画面と同じ関数を使うので、数字が画面ごとに違わない）
//   バイト代 … シフトから計算した給料の見込み（jobs.js の buildPayrolls。給料日の月に数える。税金などを引く前）
//   予定     … まだ実績にしていない、金額のある予定（plans.js）
//   定期設定 … 予定は3か月先までしか作られないので、その先は設定のルールから計算する（予定は作らない）
//   カード   … まだ引き落としを記録していない締め分（cards.js の buildStatements。引き落とし日の月に数える）
//   先の日付で記録した分 … 今日より先の日付で、もう記録してある収支など
//   毎月の生活費 … 画面で入れた金額。その月にもう記録した支出（予定から記録したものを除く）を引いた残りだけ
//   お試し入力 … この画面だけで使う、仮のバイト・収入・支出
//
// 【二重に数えないためのルール】
//   ・実績にした予定、給料を入力した締め分、引き落としを記録した締め分は、もう残高に入っているので数えない。
//   ・クレジットカード払いは「使った日」ではなく「引き落とし日」に1回だけ数える。
//   ・「カードの引き落とし」の振替の予定は数えない（カードの締め分から計算しているため）。
//   ・口座どうしの移動（銀行 → 財布 など）は、貯金額の合計が変わらないので数えない。
//   ・定期設定の先の分は、予定を作り終えた日（generatedThrough）の翌日から計算する。
//
// お試し入力1件のデータの形（simItems）：
//   共通            { id, type('shift'|'income'|'expense'), title, month('2027-04'), endMonth('2027-06'|null), createdAt, updatedAt }
//   バイト（shift） { jobId|null, payTiming(0 = 同じ月 ／ 1 = 翌月。バイト先を選ばないとき), hourlyWage, autoWage(バイト先の時給に合わせるか。昇給・特別時給も入る)【STEP 13】, minutes(1回の時間), count(月の回数), transport(1回の交通費) }
//   収入・支出      { amount }
//   endMonth があるときは、month から endMonth まで毎月くり返す
// =============================================================

import { getAccounts, getHoldings, findAccount, findHolding, holdingName, listAllSnapshots } from './assets.js';
import { accountDelta, computeAssets } from './balances.js';
import { buildStatements, cardName, dueDateFor, findCard, statementMonthFor, unpaidStatements } from './cards.js';
import { STORES, deleteOne, getAll, getMeta, getOne, putOne, setMeta } from './db.js';
import { isSplitGoal, putInMonth } from './goalmoney.js';
import { getGoals, isSavingsAccountKind, savingsFromAssets } from './goals.js';
import { buildPayrolls, findJob, jobName, listAllShifts, payDateFor, periodMonthFor, unpaidPayrolls, wageOn } from './jobs.js';
import { describePlan, isOverdue, listAllPlans } from './plans.js';
import { actualDateOf, getRecurrings, nominalDatesBetween } from './recurrings.js';
import { listAllTransactions } from './transactions.js';
import { addDays, createId, dayOfMonth, isValidMonthKey, moneyError, shiftMonth, throwIfErrors, todayString } from './utils.js';

export const MAX_MONTHS = 60; // 何か月先まで計算できるか（5年）
export const AVERAGE_MONTHS = 3; // 生活費の参考にする、過去の月数
const MAX_OCCURRENCES = 5000; // 1つの定期設定から計算する回数の上限（毎日 × 5年でも足りる数）
const SETTINGS_KEY = 'simSettings';
const LIMITS = { title: 50 };
const cleanText = (value, max) => String(value ?? '').trim().slice(0, max);

/* ---------------- お試し入力の種類 ---------------- */

export const SIM_TYPES = [
  { id: 'shift', label: 'バイト', icon: '🕘', color: 'teal' },
  { id: 'income', label: '収入', icon: '💰', color: 'green' },
  { id: 'expense', label: '支出', icon: '💸', color: 'red' },
];
export const simTypeInfo = (id) => SIM_TYPES.find((t) => t.id === id) || null;

/** 月の一覧で、いちばん先に選べる月 */
export const lastSelectableMonth = (today = todayString()) => shiftMonth(today.slice(0, 7), MAX_MONTHS);

/** from〜to の月の一覧 */
export function monthsBetween(from, to) {
  const list = [];
  for (let m = from; m <= to; m = shiftMonth(m, 1)) list.push(m);
  return list;
}

/** お試し入力の名前（名前を入れていないバイトは、バイト先の名前） */
export function simItemTitle(item) {
  if (item.title) return item.title;
  if (item.type === 'shift') return item.jobId && findJob(item.jobId) ? jobName(findJob(item.jobId)) : 'バイト';
  return simTypeInfo(item.type)?.label || '';
}

/**
 * お試しのバイトの時給を、バイト先に合わせるか【STEP 13】
 * 合わせるものは、昇給・特別時給も入れて計算する。時給を打ち込んだものは、ずっとその時給
 * （autoWage がない前のデータは、バイト先の基本の時給と同じときだけ、バイト先に合わせる）
 */
export function followsJobWage(item) {
  const job = item.jobId ? findJob(item.jobId) : null;
  return Boolean(job) && (item.autoWage ?? item.hourlyWage === job.hourlyWage);
}
const simWageOn = (item, date) => (followsJobWage(item) ? wageOn(findJob(item.jobId), date) : item.hourlyWage);

/**
 * お試しのバイトの、1か月分の1回ごとの日付と金額
 * 月の中で均等に働くものとして数える（今月の分は、今日から月末までで均等に）
 * 金額は 時給 × 時間 ＋ 交通費（1円未満は切り捨て。深夜・残業の手当は入れない）
 */
export function simShiftDays(item, month, today = todayString()) {
  const start = month === today.slice(0, 7) ? today : `${month}-01`;
  const days = Number(dayOfMonth(month, 31).slice(8)) - Number(start.slice(8)) + 1;
  return Array.from({ length: item.count }, (_, i) => {
    const date = addDays(start, Math.floor(((i + 0.5) * days) / item.count));
    return { date, amount: Math.floor((simWageOn(item, date) * item.minutes) / 60) + item.transport };
  });
}

/** お試し入力の、1か月分の金額（昇給などで月によって違うときは、month の月の金額） */
export const simMonthlyAmount = (item, month = item.month) =>
  item.type === 'shift' ? simShiftDays(item, month).reduce((sum, d) => sum + d.amount, 0) : item.amount;

/* ---------------- お試し入力の保存 ---------------- */

export const listSimItems = async () =>
  (await getAll(STORES.simItems)).sort((a, b) => a.month.localeCompare(b.month) || String(a.createdAt).localeCompare(String(b.createdAt)));
export const getSimItem = (id) => getOne(STORES.simItems, id);
export const deleteSimItem = (id) => deleteOne(STORES.simItems, id);

/** 整数の項目のチェック */
function wholeNumberError(value, label, min, max, unit) {
  const n = Number(value);
  if (value === null || value === '' || !Number.isInteger(n)) return `${label}を入力してください。`;
  if (n < min || n > max) return `${label}は${min}〜${max}${unit}で入力してください。`;
  return '';
}

export function validateSimItem(input, existing = null, today = todayString()) {
  const errors = {};
  const type = simTypeInfo(input.type) ? input.type : null;
  if (!type) errors.type = '種類を選んでください。';
  const thisMonth = today.slice(0, 7);
  const last = lastSelectableMonth(today);
  const title = cleanText(input.title, LIMITS.title);

  // 過ぎた月は選べない（前に登録したものを、月を変えずに直すのはよい）
  const month = input.month;
  if (!isValidMonthKey(month) || month > last) errors.month = '月を選んでください。';
  else if (month < thisMonth && month !== existing?.month) errors.month = '今月以降の月を選んでください。';

  let endMonth = input.repeat ? input.endMonth : null;
  if (input.repeat) {
    if (!isValidMonthKey(endMonth) || endMonth > last) errors.endMonth = 'いつまでくり返すか、最後の月を選んでください。';
    else if (isValidMonthKey(month) && endMonth < month) errors.endMonth = '最後の月は、始める月より後にしてください。';
    else if (endMonth === month) endMonth = null; // 1か月だけなら、くり返しなしと同じ
  }

  const value = { type, title, month, endMonth };
  if (type === 'shift') {
    const job = input.jobId ? findJob(input.jobId) : null;
    if (input.jobId && !job) errors.jobId = '選んだバイト先が見つかりません。選び直してください。';
    const wageError = wholeNumberError(input.hourlyWage, '時給', 1, 100000, '円');
    if (wageError) errors.hourlyWage = wageError;
    const minutes = Math.round(Number(input.hours) * 60);
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 24 * 60) errors.hours = '1回の時間は、24時間までで入力してください（例：5、4.5）。';
    const countError = wholeNumberError(input.count, '回数', 1, 60, '回');
    if (countError) errors.count = countError;
    const transportError = wholeNumberError(input.transport ?? 0, '交通費', 0, 100000, '円');
    if (transportError) errors.transport = transportError;
    Object.assign(value, {
      jobId: job ? job.id : null,
      payTiming: Number(input.payTiming) === 0 ? 0 : 1,
      hourlyWage: Number(input.hourlyWage),
      autoWage: Boolean(job && input.autoWage),
      minutes,
      count: Number(input.count),
      transport: Number(input.transport ?? 0),
    });
  } else {
    if (!title) errors.title = '名前を入力してください（例：旅行）。';
    const amountError = moneyError(input.amount, { label: '金額', allowZero: false });
    if (amountError) errors.amount = amountError;
    value.amount = Number(input.amount);
  }
  return { errors, value };
}

export async function saveSimItem(input, existing = null) {
  const { errors, value } = validateSimItem(input, existing);
  throwIfErrors(errors);
  const now = new Date().toISOString();
  const record = { ...value, id: existing?.id || createId(), createdAt: existing?.createdAt || now, updatedAt: now };
  await putOne(STORES.simItems, record);
  return record;
}

/* ---------------- 条件（毎月の生活費・いつまで計算するか） ---------------- */

/** { livingCost: 毎月の生活費（決めていなければ null）, endMonth: 延ばした最後の月（自動なら null） } */
export async function getSimSettings() {
  return { livingCost: null, endMonth: null, ...((await getMeta(SETTINGS_KEY)) || {}) };
}

export async function saveSimSettings(changes) {
  const next = { ...(await getSimSettings()), ...changes };
  await setMeta(SETTINGS_KEY, next);
  return next;
}

/* ---------------- データの読み込み ---------------- */

/** 計算に使うデータをまとめて読み込む（読むだけ） */
export async function loadSimulationData() {
  const [transactions, snapshots, plans, shifts, simItems, settings] = await Promise.all([
    listAllTransactions(),
    listAllSnapshots(),
    listAllPlans(),
    listAllShifts(),
    listSimItems(),
    getSimSettings(),
  ]);
  return { transactions, snapshots, plans, shifts, simItems, settings, recurrings: getRecurrings(), accounts: getAccounts(), holdings: getHoldings() };
}

/* ---------------- 生活費 ---------------- */

/** 予定から記録したものを除いた、その月の支出（家賃など、予定・定期設定で数えるものと二重にならないように） */
function unplannedExpense(data, month) {
  const planned = new Set(data.plans.map((p) => p.transactionId).filter(Boolean));
  return data.transactions
    .filter((t) => t.type === 'expense' && t.date.slice(0, 7) === month && !planned.has(t.id))
    .reduce((sum, t) => sum + t.amount, 0);
}

/**
 * 生活費の参考：過去3か月（先月まで）の、予定から記録したものを除いた支出の平均
 * 使い始めて3か月たっていないときは、記録のある月だけで平均する。記録がなければ null
 */
export function averageLivingCost(data, today = todayString()) {
  const thisMonth = today.slice(0, 7);
  const first = data.transactions.reduce((min, t) => (!min || t.date < min ? t.date : min), '').slice(0, 7);
  if (!first) return null;
  const months = monthsBetween(shiftMonth(thisMonth, -AVERAGE_MONTHS), shiftMonth(thisMonth, -1)).filter((m) => m >= first);
  if (!months.length) return null;
  const total = months.reduce((sum, m) => sum + unplannedExpense(data, m), 0);
  return { amount: Math.round(total / months.length), months: months.length };
}

/* ---------------- これから動くお金を集める ---------------- */

/** 貯金に数える口座か（口座を指定していないとき・削除された口座のときは、貯金から動くものとして数える） */
function isSavingsAccount(accountId) {
  const account = findAccount(accountId);
  return !account || isSavingsAccountKind(account.kind);
}

/**
 * 予定・定期設定の1回分が、貯金額をいつ・いくら変えるか（変えないものは null）
 * p：予定（または、予定と同じ項目を持つ定期設定）
 */
function flowOf(p, date) {
  const byCard = (card) => (card ? dueDateFor(card, statementMonthFor(card, date)) : date); // カード払いは引き落とし日
  switch (p.kind) {
    case 'income':
      return isSavingsAccount(p.accountId) ? { date, group: 'income', amount: p.amount } : null;
    case 'expense': {
      if (p.paymentMethod !== 'credit') return isSavingsAccount(p.accountId) ? { date, group: 'expense', amount: -p.amount } : null;
      const card = findCard(p.cardId);
      return { date: byCard(card), group: 'card', amount: -p.amount };
    }
    case 'invest':
      if (p.paidBy === 'credit') return { date: byCard(findCard(p.cardId)), group: 'card', amount: -p.amount, invest: true };
      return isSavingsAccount(p.fromAccountId) ? { date, group: 'card', amount: -p.amount, invest: true } : null;
    case 'transfer': {
      if (p.transferKind === 'card_payment') return null; // カードの締め分から計算している
      if (!p.fromAccountId || !p.toAccountId) return null; // どこからどこへか決まっていない移動
      const from = isSavingsAccount(p.fromAccountId);
      const to = isSavingsAccount(p.toAccountId);
      if (from === to) return null; // 貯金どうし・証券口座どうしの移動は、貯金額が変わらない
      return { date, group: 'card', amount: from ? -p.amount : p.amount, invest: true };
    }
    default:
      return null; // その他の予定（お金は動かない）
  }
}

/** お試しのバイトを、給料を受け取る月ごとの金額に分ける */
function simShiftFlows(item, month, today) {
  const job = item.jobId ? findJob(item.jobId) : null;
  // 締め日で分ける（バイト先を選んでいないときは、「給料を受け取る月」の設定のとおり）
  const byMonth = new Map();
  for (const { date, amount } of simShiftDays(item, month, today)) {
    const payMonth = job ? payDateFor(job, periodMonthFor(job, date)).slice(0, 7) : shiftMonth(month, item.payTiming);
    const row = byMonth.get(payMonth) || { month: payMonth, count: 0, amount: 0 };
    row.count += 1;
    row.amount += amount;
    byMonth.set(payMonth, row);
  }
  return [...byMonth.values()];
}

/** お試し入力の「働く月・お金が動く月」の一覧（過ぎた月は除く） */
export function simItemMonths(item, today = todayString()) {
  const thisMonth = today.slice(0, 7);
  const to = item.endMonth || item.month;
  if (to < thisMonth) return [];
  return monthsBetween(item.month > thisMonth ? item.month : thisMonth, to);
}

/** お試し入力1件が、いつ・いくら動かすか */
export function simItemFlows(item, today = todayString()) {
  const thisMonth = today.slice(0, 7);
  const base = { source: 'trial', trial: item, title: simItemTitle(item) };
  return simItemMonths(item, today).flatMap((month) => {
    if (item.type === 'shift') {
      return simShiftFlows(item, month, today).map((f) => ({
        ...base,
        month: f.month < thisMonth ? thisMonth : f.month,
        group: 'pay',
        amount: f.amount,
        note: `${Number(month.slice(5))}月に働く分・${f.count}回`,
      }));
    }
    return [{ ...base, month, group: item.type, amount: item.type === 'income' ? item.amount : -item.amount }];
  });
}

/**
 * これから動くお金の一覧（定期設定の先の分と、毎月の生活費を除く）
 * 1件：{ month, date, group: 'pay'|'income'|'expense'|'card', amount（増える＋／減る−）, source, title, note, overdue, invest, href, endless }
 *   endless … 定期設定から作った予定（ずっと続くので、「いつまで計算するか」を決めるときには使わない）
 */
function collectFlows(data, today) {
  const thisMonth = today.slice(0, 7);
  const flows = [];
  const add = (flow) => flows.push({ ...flow, month: flow.date < today ? thisMonth : flow.date.slice(0, 7), overdue: flow.overdue ?? flow.date < today });

  // バイトの給料の見込み（シフト・給料の画面と同じ計算）
  for (const p of unpaidPayrolls(buildPayrolls(data.shifts, data.transactions, { today }))) {
    add({ source: 'payroll', date: p.payDate, group: 'pay', amount: p.estimate, title: jobName(p.job), note: `${Number(p.periodMonth.slice(5))}月締め分・シフト${p.shifts.length}回`, href: `#/job/${encodeURIComponent(p.jobId)}` });
  }

  // 予定（実績にしていない、金額のあるもの）
  for (const plan of data.plans) {
    if (plan.status === 'done' || !plan.amount) continue;
    const flow = flowOf(plan, plan.date);
    if (!flow) continue;
    add({ ...flow, source: 'plan', title: describePlan(plan).title, endless: Boolean(plan.recurringId), overdue: isOverdue(plan, today), href: `#/plan/${encodeURIComponent(plan.id)}` });
  }

  // カードの引き落とし予定（カードの画面と同じ計算）
  for (const s of unpaidStatements(buildStatements(data.transactions, { today }))) {
    add({ source: 'card', date: s.dueDate, group: 'card', amount: -s.amount, title: `${cardName(s.card)}の引き落とし`, note: `${Number(s.statementMonth.slice(5))}月締め分`, href: `#/card/${encodeURIComponent(s.cardId)}/${s.statementMonth}` });
  }

  // 今日より先の日付で、もう記録してある分（貯金額の口座の増減だけ）
  const recordedAccounts = new Set(data.snapshots.filter((s) => s.targetType === 'account' && s.date <= today).map((s) => s.targetId));
  const savingsIds = data.accounts.filter((a) => isSavingsAccountKind(a.kind) && recordedAccounts.has(a.id)).map((a) => a.id);
  for (const t of data.transactions) {
    if (t.date <= today) continue;
    const amount = savingsIds.reduce((sum, id) => sum + accountDelta(t, id), 0);
    if (!amount) continue;
    const group = t.type === 'income' ? (t.jobId ? 'pay' : 'income') : t.type === 'expense' ? 'expense' : 'card';
    const title = t.store || t.item || (t.holdingId ? holdingName(findHolding(t.holdingId)) : '') || { income: '収入', expense: '支出', transfer: '振替' }[t.type] || '投資';
    add({ source: 'recorded', date: t.date, group, amount, title, note: '記録済み（先の日付）', invest: group === 'card' && t.transferKind !== 'card_payment', href: `#/edit/${encodeURIComponent(t.id)}` });
  }

  // お試し入力
  for (const item of data.simItems) {
    for (const flow of simItemFlows(item, today)) flows.push({ ...flow, date: null, overdue: false, href: `#/sim/${encodeURIComponent(item.id)}` });
  }
  return flows;
}

/** 定期設定から、まだ予定を作っていない先の分を計算する（予定は作らない） */
function collectRecurringFlows(data, today, lastMonth) {
  const end = dayOfMonth(lastMonth, 31);
  const flows = [];
  for (const rule of data.recurrings) {
    if (!rule.active || !rule.amount || rule.kind === 'event') continue;
    const from = rule.generatedThrough && rule.generatedThrough >= today ? addDays(rule.generatedThrough, 1) : today;
    const skipped = new Set(rule.skippedDates || []);
    // 土日をずらすと前の月に入ることがあるので、少し先の日まで調べる
    for (const nominal of nominalDatesBetween(rule, from, addDays(end, 3), MAX_OCCURRENCES)) {
      if (skipped.has(nominal)) continue;
      const flow = flowOf(rule, actualDateOf(rule, nominal));
      if (!flow || flow.date > end) continue;
      const month = flow.date < today ? today.slice(0, 7) : flow.date.slice(0, 7);
      flows.push({ ...flow, month, source: 'recurring', title: rule.name, overdue: false, endless: true, href: `#/recurring/${encodeURIComponent(rule.id)}` });
    }
  }
  return flows;
}

/* ---------------- これからの貯金額の計算 ---------------- */

const GROUPS = ['pay', 'income', 'expense', 'card'];

/**
 * 月ごとの貯金額を計算する
 * 戻り値：
 *   { today, start（今の貯金額）, recorded（残高の記録があるか）,
 *     autoEnd（入力した予定がある最後の月）, end（計算した最後の月）, capped（5年より先の予定があるか）,
 *     months: [{ key, date, pay, income, expense, card（支出・カードは減る分をマイナスで）, change, savings（月末の貯金額）, trial（うちお試し入力）, items }],
 *     total（最後の月末の貯金額）, trialTotal, noAmount（金額が未定の予定の数）, overdue（日付を過ぎて記録していないものの数）,
 *     livingCost, average, goals: [{ goal, current, remaining, reached（届く月。もう届いていれば 'now'、届かなければ null）, fell（届いたあとで下回る月）, shortage, line, split, monthly }],
 *     split（貯金を目標ごとに分けているときの見込み。分けていなければ null）【STEP 11-2】 }
 */
export function simulate(data, today = todayString()) {
  const thisMonth = today.slice(0, 7);
  const limit = lastSelectableMonth(today);
  const assets = computeAssets(data, today);
  const savingsRows = assets.accounts.filter((row) => isSavingsAccountKind(row.account.kind));
  const start = savingsRows.reduce((sum, row) => sum + row.balance, 0);
  const recorded = savingsRows.some((row) => row.anchor);

  const flows = collectFlows(data, today);
  // いつまで計算するか：入力したもの（ずっと続く定期設定を除く）で、いちばん先にお金が動く月まで。少なくとも来月まで
  const lastFlow = flows.reduce((max, f) => (!f.endless && f.month > max ? f.month : max), shiftMonth(thisMonth, 1));
  const capped = lastFlow > limit;
  const autoEnd = capped ? limit : lastFlow;
  const chosen = data.settings.endMonth;
  const end = chosen && chosen > autoEnd ? (chosen > limit ? limit : chosen) : autoEnd;
  flows.push(...collectRecurringFlows(data, today, end));

  const livingCost = data.settings.livingCost;
  const months = [];
  let savings = start;
  for (const key of monthsBetween(thisMonth, end)) {
    const items = flows.filter((f) => f.month === key);
    if (livingCost) {
      // もう記録した支出は、引いた残りだけを数える（記録した分は、残高・カードの引き落とし予定などに入っている）
      const used = unplannedExpense(data, key);
      const amount = Math.max(0, livingCost - used);
      if (amount) items.push({ month: key, date: null, group: 'expense', amount: -amount, source: 'living', title: '毎月の生活費', note: used ? 'もう記録した支出を除いた残り' : '', overdue: false });
    }
    items.sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || String(a.date || '9999').localeCompare(String(b.date || '9999')));
    const sum = (fn) => items.filter(fn).reduce((total, f) => total + f.amount, 0);
    const row = { key, date: dayOfMonth(key, 31), items, trial: sum((f) => f.source === 'trial'), invest: sum((f) => f.invest) };
    for (const group of GROUPS) row[group] = sum((f) => f.group === group);
    row.change = row.pay + row.income + row.expense + row.card;
    savings += row.change;
    row.savings = savings;
    months.push(row);
  }

  const goals = goalOutlook(assets, months, start, today);
  return {
    today,
    start,
    recorded,
    autoEnd,
    end,
    capped,
    months,
    total: savings,
    trialTotal: months.reduce((sum, m) => sum + m.trial, 0),
    noAmount: data.plans.filter((p) => p.status !== 'done' && !p.amount && p.kind !== 'event' && p.date.slice(0, 7) <= end).length,
    overdue: flows.filter((f) => f.overdue).length,
    livingCost,
    average: averageLivingCost(data, today),
    goals,
    split: splitOutlook(goals, months, start),
  };
}

/**
 * 貯金目標に届く月
 * これからの増減が、すべてその目標の口座に入るものとして計算する（今の金額は、貯金目標の画面と同じ）。
 * 「投資資産を含める」目標は、積立などで証券口座へ移す分も貯まったものとして数える（値動きは見込まない）。
 */
function goalOutlook(assets, months, start, today) {
  return getGoals().map((goal) => {
    const { amount: current } = savingsFromAssets(goal, assets, today);
    const remaining = Math.max(0, goal.target - current);
    if (isSplitGoal(goal)) return splitGoalOutlook(goal, current, remaining, months, today);
    let value = current;
    let reached = remaining === 0 ? 'now' : null;
    let fell = null; // いったん届いたあとで、目標の金額を下回る最初の月
    for (const m of months) {
      value += m.change - (goal.includeInvestments ? m.invest : 0);
      if (!reached && value >= goal.target) reached = m.key;
      else if (reached && !fell && value < goal.target) fell = m.key;
    }
    return {
      goal,
      current,
      remaining,
      reached,
      fell,
      final: value,
      shortage: Math.max(0, goal.target - value),
      // グラフの線：貯金額がこの金額になると目標に届く（投資を含む目標は、貯金額だけでは決まらないので線を引かない）
      line: goal.includeInvestments ? null : start + (goal.target - current),
      sameBase: !goal.includeInvestments && current === start,
    };
  });
}

/* ---------------- 貯金を目標ごとに分けているとき【STEP 11-2】 ---------------- */

const MAX_GOAL_MONTHS = 600; // 何か月先まで「届く月」を調べるか（50年）

/**
 * 分けた金額で数える目標に届く月
 * 「毎月貯める額」を毎月末に入れるものとして計算する（今月もう入れた分があれば、今月は残りだけ）。
 * 届く月は、計算する期間より先でも計算する。amounts は、月ごとの分けた金額の見込み（目標の金額で止める）
 */
function splitGoalOutlook(goal, current, remaining, months, today) {
  const thisMonth = today.slice(0, 7);
  const monthly = remaining ? goal.monthly || 0 : 0;
  const first = Math.max(0, monthly - Math.max(0, putInMonth(goal.id, thisMonth)));
  const amountAt = (i) => (remaining ? Math.min(goal.target, current + first + monthly * i) : current);
  let reached = remaining === 0 ? 'now' : null;
  if (!reached && monthly) {
    const count = remaining <= first ? 0 : Math.ceil((remaining - first) / monthly);
    if (count <= MAX_GOAL_MONTHS) reached = shiftMonth(thisMonth, count);
  }
  const amounts = months.map((_, i) => amountAt(i));
  const final = amounts[amounts.length - 1];
  return { goal, split: true, monthly, amounts, current, remaining, reached, fell: null, final, shortage: Math.max(0, goal.target - final), line: null, sameBase: false };
}

/**
 * 分けた合計と、貯金額の見込みを比べる
 * 戻り値：{ assigned, over（今、分けた合計のほうが多い分）, monthlyTotal（毎月貯める額の合計）, average（貯金の増える見込みの月平均）,
 *           tooMuch（毎月の合計のほうが多いか）, shortMonth（分ける合計が貯金額を超える最初の月） }
 */
function splitOutlook(goals, months, start) {
  const list = goals.filter((g) => g.split);
  if (!list.length) return null;
  const assigned = list.reduce((sum, g) => sum + g.current, 0);
  const monthlyTotal = list.reduce((sum, g) => sum + g.monthly, 0);
  const average = Math.round((months[months.length - 1].savings - start) / months.length);
  const short = months.find((m, i) => list.reduce((sum, g) => sum + g.amounts[i], 0) > m.savings);
  return { assigned, over: Math.max(0, assigned - start), monthlyTotal, average, tooMuch: monthlyTotal > 0 && monthlyTotal > average, shortMonth: short ? short.key : null };
}
