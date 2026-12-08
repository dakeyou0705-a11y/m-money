// =============================================================
// cards.js : クレジットカードの設定と「締め分（請求）」の計算
//
// 【考え方】
//   ・クレジットカードで払った支出は「使った日」に支出として記録する（今までと同じ）。
//     このとき、どのカードで払ったか（cardId）も記録しておく。
//   ・カードの設定（締め日・引き落とし日）から、その支出が
//     「何月締め分」で「いつ銀行から引き落とされるか」を自動で計算する。
//   ・実際に引き落とされたら「引き落としを記録」で振替（カードの引き落とし）として記録する。
//     → 銀行の残高はこのとき初めて減る。支出には入らない（二重計上しない）。
//   ・同じカードの同じ締め分の引き落としは、1回しか記録できない（二重登録の防止）。
//
// カード1件のデータの形：
//   { id, name, closingDay(締め日 1〜31。31は月末), paymentDay(引き落とし日 1〜31。31は月末),
//     paymentMonthOffset(1 = 翌月、2 = 翌々月), accountId(引き落とし口座), weekendShift(土日なら翌平日),
//     memo, archived, createdAt, updatedAt }
//   ※カード番号・暗証番号・ログイン情報は保存しません。
// =============================================================

import { STORES, getAll, putOne, runTransaction } from './db.js';
import { findAccount } from './assets.js';
import {
  addDays,
  createId,
  dayOfMonth,
  formatDayOfMonth,
  shiftMonth,
  throwIfErrors,
  todayString,
  weekendAdjusted,
} from './utils.js';

const LIMITS = { name: 50, memo: 1000 };
const cleanText = (value, max) => String(value ?? '').trim().slice(0, max);

/** 引き落としの月（締めた月から何か月後か） */
export const PAYMENT_MONTH_OPTIONS = [
  { value: 1, label: '翌月' },
  { value: 2, label: '翌々月' },
];

/* ---------------- 手元に置いておく一覧 ---------------- */

let cards = [];

export async function loadCards() {
  const list = await getAll(STORES.cards);
  cards = list.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

export const getCards = () => cards;
export const getActiveCards = () => cards.filter((c) => !c.archived);
export const findCard = (id) => (id && cards.find((c) => c.id === id)) || null;
export const cardName = (card) => (card ? card.name : '（削除されたカード）');

/** 「15日締め・翌月10日引き落とし」のような説明 */
export function cardRuleText(card) {
  const month = PAYMENT_MONTH_OPTIONS.find((o) => o.value === card.paymentMonthOffset)?.label || '翌月';
  return `${formatDayOfMonth(card.closingDay)}締め・${month}${formatDayOfMonth(card.paymentDay)}引き落とし`;
}

/* ---------------- 入力チェック・保存 ---------------- */

const isDay = (n) => Number.isInteger(n) && n >= 1 && n <= 31;

export function validateCard(input) {
  const errors = {};
  const value = {
    name: cleanText(input.name, LIMITS.name),
    closingDay: Number(input.closingDay),
    paymentDay: Number(input.paymentDay),
    paymentMonthOffset: Number(input.paymentMonthOffset),
    accountId: input.accountId || null,
    weekendShift: input.weekendShift !== false,
    memo: cleanText(input.memo, LIMITS.memo),
    archived: Boolean(input.archived),
  };
  if (!value.name) errors.name = 'カードの名前を入力してください。';
  if (!isDay(value.closingDay)) errors.closingDay = '締め日を選んでください。';
  if (!isDay(value.paymentDay)) errors.paymentDay = '引き落とし日を選んでください。';
  if (!PAYMENT_MONTH_OPTIONS.some((o) => o.value === value.paymentMonthOffset)) {
    errors.paymentMonthOffset = '引き落としの月を選んでください。';
  }
  if (value.accountId && !findAccount(value.accountId)) errors.accountId = '選んだ口座が見つかりません。';
  return { errors, value };
}

export async function saveCard(input, existing = null) {
  const { errors, value } = validateCard(input);
  throwIfErrors(errors);
  const now = new Date().toISOString();
  const record = {
    ...(existing || {}),
    ...value,
    id: existing?.id || createId(),
    archived: existing ? value.archived : false,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  await putOne(STORES.cards, record);
  await loadCards();
  return record;
}

/** そのカードが使われている取引の数（支出・クレカ積立・引き落とし）と、定期設定の数 */
export async function findCardUsage(cardId) {
  const [transactions, recurrings] = await Promise.all([getAll(STORES.transactions), getAll(STORES.recurrings)]);
  return {
    transactions: transactions.filter((t) => t.cardId === cardId).length,
    recurrings: recurrings.filter((r) => r.cardId === cardId).length,
  };
}

/** カードを削除する（記録・定期設定で使われているカードは削除できない） */
export async function deleteCard(cardId) {
  const usage = await findCardUsage(cardId);
  if (usage.transactions > 0 || usage.recurrings > 0) {
    const error = new Error('このカードは記録で使われているため削除できません。');
    error.usage = usage;
    throw error;
  }
  await runTransaction(STORES.cards, 'readwrite', (tx) => {
    tx.objectStore(STORES.cards).delete(cardId);
  });
  await loadCards();
}

/* ---------------- 締め日・引き落とし日の計算 ---------------- */

/** その月の締め日（'2026-12' → '2026-12-15' など。31 は月末） */
export const closingDateOf = (card, monthKey) => dayOfMonth(monthKey, card.closingDay);

/**
 * 使った日が「何月締め分」になるか
 * 例：15日締めのカードで 12/10 に使った → '2026-12'、12/20 に使った → '2027-01'
 */
export function statementMonthFor(card, date) {
  const month = date.slice(0, 7);
  return date <= closingDateOf(card, month) ? month : shiftMonth(month, 1);
}

/** 締め分の利用期間（例：15日締めの 2026-12 分 → 11/16〜12/15） */
export function statementPeriod(card, statementMonth) {
  return {
    start: addDays(closingDateOf(card, shiftMonth(statementMonth, -1)), 1),
    end: closingDateOf(card, statementMonth),
  };
}

/** 締め分の引き落とし日（土日なら次の平日にずらす設定のときは、ずらす。祝日は未対応） */
export function dueDateFor(card, statementMonth) {
  const raw = dayOfMonth(shiftMonth(statementMonth, card.paymentMonthOffset), card.paymentDay);
  return card.weekendShift ? weekendAdjusted(raw, 1) : raw;
}

/** カードで払った記録か（クレジットカードの支出・クレカ積立） */
export function isCardUsage(t) {
  return (t.type === 'expense' && t.paymentMethod === 'credit') || (t.type === 'invest_buy' && t.paidBy === 'credit');
}

/** 締め分にひも付けた引き落としの記録か */
export const isStatementPayment = (t) =>
  t.type === 'transfer' && t.transferKind === 'card_payment' && Boolean(t.cardId) && Boolean(t.statementMonth);

/** 締め分の状態の表示名 */
export const STATEMENT_STATUS = {
  open: { label: '利用中（締め前）', short: '締め前', tone: 'gray' },
  billed: { label: '確定（引き落とし前）', short: '引き落とし前', tone: 'orange' },
  overdue: { label: '引き落とし日を過ぎています（未記録）', short: '未記録', tone: 'red' },
  paid: { label: '引き落とし記録済み', short: '記録済み', tone: 'green' },
};

/** 1つの締め分の情報を作る */
function makeStatement(card, statementMonth, today) {
  const { start, end } = statementPeriod(card, statementMonth);
  return {
    key: `${card.id}|${statementMonth}`,
    cardId: card.id,
    card,
    statementMonth,
    start,
    end,
    dueDate: dueDateFor(card, statementMonth),
    usage: [],
    amount: 0,
    payment: null,
    status: 'open',
    today,
  };
}

function finishStatement(s) {
  s.amount = s.usage.reduce((sum, t) => sum + t.amount, 0);
  s.usage.sort((a, b) => b.date.localeCompare(a.date) || String(b.createdAt).localeCompare(String(a.createdAt)));
  if (s.payment) s.status = 'paid';
  else if (s.today <= s.end) s.status = 'open';
  else if (s.dueDate < s.today) s.status = 'overdue';
  else s.status = 'billed';
  return s;
}

/**
 * 取引の一覧から、カードごと・締め分ごとの請求をまとめる
 * 戻り値：締め分の一覧（引き落とし日の早い順）
 *   { cardId, card, statementMonth, start, end, dueDate, usage(利用の一覧), amount(利用額の合計), payment(引き落としの記録), status }
 */
export function buildStatements(transactions, { cardList = cards, today = todayString() } = {}) {
  const map = new Map();
  const statementOf = (card, month) => {
    const key = `${card.id}|${month}`;
    if (!map.has(key)) map.set(key, makeStatement(card, month, today));
    return map.get(key);
  };
  const cardById = new Map(cardList.map((c) => [c.id, c]));
  for (const t of transactions) {
    const card = cardById.get(t.cardId);
    if (!card) continue;
    if (isCardUsage(t)) statementOf(card, statementMonthFor(card, t.date)).usage.push(t);
    else if (isStatementPayment(t)) statementOf(card, t.statementMonth).payment = t;
  }
  return [...map.values()].map(finishStatement).sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.card.name.localeCompare(b.card.name));
}

/** 1枚のカードの、指定した締め分（記録が1件もなくても、空の締め分として返す） */
export function statementFor(card, statementMonth, transactions, today = todayString()) {
  const found = buildStatements(transactions, { cardList: [card], today }).find((s) => s.statementMonth === statementMonth);
  return found || finishStatement(makeStatement(card, statementMonth, today));
}

/** まだ引き落としを記録していない締め分（利用額があるもの） */
export const unpaidStatements = (statements) => statements.filter((s) => s.status !== 'paid' && s.amount > 0);

/** カードの未払い額（引き落としを記録していない締め分の利用額の合計） */
export function unpaidTotal(statements, cardId = null) {
  return unpaidStatements(statements)
    .filter((s) => !cardId || s.cardId === cardId)
    .reduce((sum, s) => sum + s.amount, 0);
}
