// =============================================================
// transactions.js : 取引（収入・支出・振替・投資）を扱うファイル
//
// 取引の種類（type）：
//   expense     支出（家計簿の支出になる）
//   income      収入（家計簿の収入になる）
//   transfer    振替（お金の置き場所が変わるだけ。収入・支出にはしない）
//   invest_buy  投資の購入・積立（支出にはしない。口座 → 投資資産 への移動）
//   invest_sell 投資の売却（収入にはしない。元本と売却益を分けて記録）
//
// 共通の項目：id / type / date('2026-12-07') / amount(円・1以上の整数) / memo / createdAt / updatedAt
//
// 支出・収入の項目：
//   categoryId, subcategoryId, paymentMethod, store, item,
//   accountId … 支払元（支出）または入金先（収入）の口座。null なら残高に反映しない
// 振替の項目：
//   transferKind … 'transfer'（口座間の移動）または 'card_payment'（クレジットカードの引き落とし）
//   fromAccountId … 振替元（引き落とし口座） / toAccountId … 振替先（カード引き落としは null）
// 投資の購入の項目：
//   holdingId, paidBy('account' または 'credit'), fromAccountId, quantity(任意)
// 投資の売却の項目：
//   holdingId, toAccountId(入金先), quantity(任意), costBasis(売却した分の元本), gain(売却益 = 売却金額 - 元本)
// 予定から実績にした取引の項目【STEP 3】：
//   planId … もとの予定のID（予定を二重に実績にしないため、予定とひも付ける）
// クレジットカード・バイトの項目：
//   cardId … どのカードで払ったか（クレジットカードの支出・クレカ積立）
//            カードの引き落とし（振替）では、どのカードの引き落としか
//   statementMonth … カードの引き落としが「何月締め分」か（'2026-12'）
//   jobId / periodMonth … 給料の収入が、どのバイト先の「何月締め分」か
//   grossPay … 給料の総支給額（任意。振込額 amount とは別に、比べるためにメモしておく）
//   linkKey … 二重登録を防ぐための印（'card:カードID:2026-12' / 'pay:バイト先ID:2026-12'）
//             同じ印の取引は1件しか保存できない（データベースの索引で確実に防ぐ）
// =============================================================

import { STORES, getAll, getAllByIndex, getAllInRange, getOne, runTransaction } from './db.js';
import { findCategory } from './categories.js';
import { findAccount, findHolding } from './assets.js';
import { findCard } from './cards.js';
import { findJob } from './jobs.js';
import { MAX_AMOUNT, createId, isValidDateString, isValidMonthKey, moneyError, quantityError } from './utils.js';

export { MAX_AMOUNT };

/** 取引の種類と表示名 */
export const TRANSACTION_TYPES = {
  expense: '支出',
  income: '収入',
  transfer: '振替',
  invest_buy: '投資の購入',
  invest_sell: '投資の売却',
};

/** 文字の長さの上限 */
const TEXT_LIMITS = { store: 100, item: 100, memo: 1000 };

/**
 * 支払方法
 * クレジットカードは「使った日」に支出として記録する（口座の残高はまだ減らない）。
 * 後日の口座引き落としは「振替 → カードの引き落とし」で記録する（支出にはしない＝二重計上の防止）。
 */
export const PAYMENT_METHODS = [
  { id: 'cash', name: '現金', forIncome: true },
  { id: 'credit', name: 'クレジットカード', forIncome: false },
  { id: 'debit', name: 'デビットカード', forIncome: false },
  { id: 'bank', name: '銀行振込', forIncome: true },
  { id: 'paypay', name: 'PayPay', forIncome: true }, // 支出：PayPay残高で支払い / 収入：PayPayで受け取り
  { id: 'emoney', name: '電子マネー', forIncome: true },
  { id: 'other', name: 'その他', forIncome: true },
];

/** 支出 / 収入 で選べる支払方法 */
export function paymentMethodsFor(type) {
  return type === 'income' ? PAYMENT_METHODS.filter((m) => m.forIncome) : PAYMENT_METHODS;
}

/** 最初に選ばれている支払方法 */
export function defaultPaymentMethod(type) {
  return type === 'income' ? 'bank' : 'cash';
}

/** 支払方法の表示名 */
export function paymentMethodLabel(id) {
  return PAYMENT_METHODS.find((m) => m.id === id)?.name || '未設定';
}

/** 家計簿の収入・支出になる取引か */
export function isCashflow(t) {
  return t.type === 'income' || t.type === 'expense';
}

/** 振替・投資（収入・支出にはならない取引）か */
export function isTransferLike(t) {
  return t.type === 'transfer' || t.type === 'invest_buy' || t.type === 'invest_sell';
}

/** 返金・立替金回収か（通常の収入とは区別して集計する） */
export function isRefundIncome(t) {
  if (t.type !== 'income') return false;
  const kind = findCategory(t.categoryId)?.kind;
  return kind === 'refund' || kind === 'reimbursement';
}

/** 新しい日付が先、同じ日付なら後から登録したものが先 になるよう並べる */
function sortNewestFirst(list) {
  return list.sort(
    (a, b) => b.date.localeCompare(a.date) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')),
  );
}

/** すべての取引（新しい順） */
export async function listAllTransactions() {
  return sortNewestFirst(await getAll(STORES.transactions));
}

/** 指定した月（例：'2026-12'）の取引（新しい順） */
export async function listTransactionsInMonth(monthKey) {
  return sortNewestFirst(await getAllInRange(STORES.transactions, 'date', `${monthKey}-01`, `${monthKey}-31`));
}

/** 1件取得 */
export function getTransaction(id) {
  return getOne(STORES.transactions, id);
}

/**
 * 1件削除
 * 予定から実績にした取引（planId がある）を削除したときは、その予定を「未実績」に戻す。
 * （もう一度「実績にする」ができるように。取引の削除と予定の更新は同時に行う）
 * 定期設定の予定の場合、その予定はもう「自動で実績にする」の対象にしない。
 */
export function deleteTransaction(id) {
  return runTransaction([STORES.transactions, STORES.plans], 'readwrite', (tx) => {
    const transactions = tx.objectStore(STORES.transactions);
    const request = transactions.get(id);
    request.onsuccess = () => {
      const record = request.result;
      transactions.delete(id);
      if (!record?.planId) return;
      const plans = tx.objectStore(STORES.plans);
      const planRequest = plans.get(record.planId);
      planRequest.onsuccess = () => {
        const plan = planRequest.result;
        if (plan && plan.transactionId === id) {
          const reset = { ...plan, status: 'planned', transactionId: null, doneAt: null, updatedAt: new Date().toISOString() };
          // 定期設定の予定は、記録を削除したあと「自動で実績にする」で勝手に記録し直さないようにする【STEP 4】
          if (plan.recurringId) reset.noAutoComplete = true;
          plans.put(reset);
        }
      };
    };
  });
}

const cleanText = (value, key) => String(value ?? '').trim().slice(0, TEXT_LIMITS[key]);

/**
 * 入力内容をチェックして、保存できる形に整える
 * 戻り値：{ errors: { 項目名: 'エラーの説明' }, value: 整えたデータ }
 */
export function validateTransaction(input) {
  const errors = {};
  const type = input.type;
  if (!Object.prototype.hasOwnProperty.call(TRANSACTION_TYPES, type)) {
    errors.type = '取引の種類が正しくありません。';
    return { errors, value: {} };
  }

  const amount = Number(input.amount);
  if (!Number.isInteger(amount) || amount <= 0) {
    errors.amount = '金額を入力してください（1円以上）。';
  } else if (amount > MAX_AMOUNT) {
    errors.amount = '金額が大きすぎます。入力内容を確認してください。';
  }

  const date = input.date;
  if (!isValidDateString(date)) errors.date = '日付を正しく入力してください。';

  // カード・バイトのひも付けは、その種類の取引のときだけ残す（種類を変えたときに古い情報が残らないよう、いったん空にする）
  const common = {
    type,
    date,
    amount,
    memo: cleanText(input.memo, 'memo'),
    cardId: null,
    statementMonth: null,
    jobId: null,
    periodMonth: null,
    grossPay: null,
    linkKey: null,
  };

  let value;
  if (type === 'expense' || type === 'income') value = { ...common, ...validateCashflow(input, type, errors) };
  else if (type === 'transfer') value = { ...common, ...validateTransfer(input, errors) };
  else value = { ...common, ...validateInvest(input, type, amount, errors) };

  // 二重登録を防ぐための印
  if (value.statementMonth) value.linkKey = `card:${value.cardId}:${value.statementMonth}`;
  else if (value.periodMonth) value.linkKey = `pay:${value.jobId}:${value.periodMonth}`;
  return { errors, value };
}

/** カードの選択のチェック（空欄は「カード未指定」としてOK） */
function checkCard(cardId, errors) {
  if (!cardId) return null;
  if (!findCard(cardId)) errors.cardId = '選んだカードが見つかりません。';
  return cardId;
}

/** 支出・収入の項目 */
function validateCashflow(input, type, errors) {
  const category = findCategory(input.categoryId);
  if (!category || category.type !== type) errors.categoryId = 'カテゴリーを選んでください。';

  let subcategoryId = input.subcategoryId || null;
  if (subcategoryId && !(category?.subs || []).some((sub) => sub.id === subcategoryId)) {
    subcategoryId = null; // 選んだ大カテゴリーに含まれない小カテゴリーは外す
  }

  const paymentMethod = input.paymentMethod;
  if (!paymentMethodsFor(type).some((m) => m.id === paymentMethod)) {
    errors.paymentMethod = type === 'income' ? '受取方法を選んでください。' : '支払方法を選んでください。';
  }

  // クレジットカードの支出は、使った時点では口座の残高を減らさない（引き落とし時に振替で減らす）
  let accountId = input.accountId || null;
  if (type === 'expense' && paymentMethod === 'credit') accountId = null;
  if (accountId && !findAccount(accountId)) errors.accountId = '選んだ口座・資産が見つかりません。';

  const value = {
    categoryId: input.categoryId,
    subcategoryId,
    paymentMethod,
    accountId,
    store: cleanText(input.store, 'store'),
    item: cleanText(input.item, 'item'),
  };

  // クレジットカードの支出：どのカードで払ったか（締め日から引き落とし日を計算するため）
  if (type === 'expense' && paymentMethod === 'credit') value.cardId = checkCard(input.cardId, errors);

  // バイトの給料：どのバイト先の、何月締め分か
  if (type === 'income' && input.jobId) {
    if (!findJob(input.jobId)) errors.jobId = 'バイト先が見つかりません。';
    if (!isValidMonthKey(input.periodMonth || '')) errors.periodMonth = 'どの期間の給料か選んでください。';
    value.jobId = input.jobId;
    value.periodMonth = input.periodMonth || null;
    if (input.grossPay !== null && input.grossPay !== undefined && input.grossPay !== '') {
      const grossError = moneyError(input.grossPay, { label: '総支給額' });
      if (grossError) errors.grossPay = grossError;
      value.grossPay = grossError ? null : Number(input.grossPay);
    }
  }
  return value;
}

/** 振替の項目 */
function validateTransfer(input, errors) {
  const transferKind = input.transferKind === 'card_payment' ? 'card_payment' : 'transfer';
  const fromAccountId = input.fromAccountId || null;
  if (!findAccount(fromAccountId)) {
    errors.fromAccountId = transferKind === 'card_payment' ? '引き落とし口座を選んでください。' : '振替元を選んでください。';
  }

  let toAccountId = null;
  if (transferKind === 'transfer') {
    toAccountId = input.toAccountId || null;
    if (!findAccount(toAccountId)) errors.toAccountId = '振替先を選んでください。';
    else if (toAccountId === fromAccountId) errors.toAccountId = '振替元と振替先が同じです。';
    return { transferKind, fromAccountId, toAccountId };
  }

  // カードの引き落とし：どのカードの、何月締め分か（カードを選ばない記録もできる）
  const cardId = checkCard(input.cardId, errors);
  let statementMonth = null;
  if (cardId) {
    statementMonth = input.statementMonth || null;
    if (!isValidMonthKey(statementMonth || '')) errors.statementMonth = '何月締め分の引き落としか選んでください。';
  }
  return { transferKind, fromAccountId, toAccountId, cardId, statementMonth };
}

/** 投資の購入・売却の項目 */
function validateInvest(input, type, amount, errors) {
  const holdingId = input.holdingId || null;
  if (!findHolding(holdingId)) errors.holdingId = '投資商品を選んでください。';

  const quantity = input.quantity ?? null;
  const qError = quantityError(quantity);
  if (qError) errors.quantity = qError;

  if (type === 'invest_buy') {
    const paidBy = input.paidBy === 'credit' ? 'credit' : 'account';
    const fromAccountId = paidBy === 'account' ? input.fromAccountId || null : null;
    if (paidBy === 'account' && !findAccount(fromAccountId)) errors.fromAccountId = '支払元を選んでください。';
    const cardId = paidBy === 'credit' ? checkCard(input.cardId, errors) : null; // クレカ積立のカード
    return { holdingId, paidBy, fromAccountId, quantity, cardId };
  }

  // 売却
  const toAccountId = input.toAccountId || null;
  if (!findAccount(toAccountId)) errors.toAccountId = '入金先を選んでください。';
  const costBasis = input.costBasis;
  const costError = moneyError(costBasis, { label: '売却した分の取得金額（元本）' });
  if (costError) errors.costBasis = costError;
  const gain = !costError && Number.isInteger(amount) ? amount - costBasis : 0;
  return { holdingId, toAccountId, quantity, costBasis: costError ? 0 : costBasis, gain };
}

/**
 * 取引を保存する（新規登録・編集の両方）
 * existing に元のデータを渡すと「編集」になり、IDと登録日時はそのまま引き継ぐ。
 * 入力に問題があれば、保存せずにエラーを投げる（error.fieldErrors に項目ごとの説明）。
 */
export async function saveTransaction(input, existing = null) {
  const record = buildTransactionRecord(input, existing);
  try {
    await runTransaction(STORES.transactions, 'readwrite', (tx) => {
      const store = tx.objectStore(STORES.transactions);
      // 新規は add（同じIDがあれば上書きせずに失敗する）、編集は put（上書き）
      if (existing) store.put(record);
      else store.add(record);
    });
  } catch (error) {
    throw friendlySaveError(error, record);
  }
  return record;
}

/**
 * 二重登録で保存できなかったときの、わかりやすい説明
 * （linkKey が同じ取引がすでにあると、データベースが ConstraintError で保存を止める）
 */
export function friendlySaveError(error, record) {
  if (error?.name !== 'ConstraintError') return error;
  let message = 'すでに同じ記録があるため、保存できませんでした。';
  if (record?.linkKey?.startsWith('card:')) {
    message = 'このカードのこの締め分の引き落としは、すでに記録しています（二重に記録できません）。';
  } else if (record?.linkKey?.startsWith('pay:')) {
    message = 'このバイト先のこの期間の給料は、すでに記録しています（二重に記録できません）。';
  }
  const friendly = new Error(message);
  friendly.duplicate = true;
  return friendly;
}

/** 二重登録を防ぐ印（linkKey）が同じ取引を探す（画面で「記録済み」を表示するため） */
export async function findByLinkKey(linkKey) {
  return (await getAllByIndex(STORES.transactions, 'linkKey', linkKey))[0] || null;
}

/**
 * 入力をチェックして、保存する形のデータを作る（保存はしない）
 * 予定の「実績にする」でも、通常の保存と同じチェックを使うために分けている。
 */
export function buildTransactionRecord(input, existing = null) {
  const { errors, value } = validateTransaction(input);
  if (Object.keys(errors).length > 0) {
    const error = new Error('入力内容を確認してください。');
    error.fieldErrors = errors;
    throw error;
  }

  const now = new Date().toISOString();
  return {
    ...(existing || {}), // 将来追加される項目（予定とのひも付け planId など）を編集時に消さないよう、元のデータを引き継ぐ
    ...value,
    id: existing?.id || createId(),
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
}

/**
 * 収入・支出・収支の合計を計算する
 * ・振替と投資は含めない（お金の置き場所が変わるだけのため）
 * ・返金・立替金回収は、通常の収入（income）とは分けて refund に集計する。収支（balance）には含める
 */
export function summarize(list) {
  let income = 0;
  let refund = 0;
  let expense = 0;
  for (const t of list) {
    if (t.type === 'expense') expense += t.amount;
    else if (t.type === 'income') {
      if (isRefundIncome(t)) refund += t.amount;
      else income += t.amount;
    }
  }
  return { income, refund, expense, balance: income + refund - expense, count: list.length };
}
