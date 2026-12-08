// =============================================================
// assets.js : 資産（口座・投資商品）と「残高記録」のデータを扱うファイル
//
// 【残高の考え方】
//   口座の残高は「残高記録（いつ・いくらだったか）」を基準にして、
//   それより後に登録した取引を足し引きして計算します（計算は balances.js）。
//   残高そのものを取引のたびに書き換えないので、取引を編集・削除しても
//   残高が自動的に正しく計算し直されます。
//
// 口座1件のデータの形：
//   { id, kind, name, institution, branch, accountType, memo, archived, createdAt, updatedAt }
// 投資商品1件のデータの形：
//   { id, accountId(証券口座), name, assetType, nisa, monthlyContribution, memo, archived, ... }
// 残高記録1件のデータの形：
//   口座：{ id, targetType:'account', targetId, date, balance, source, memo, createdAt }
//   商品：{ id, targetType:'holding', targetId, date, valuation, cost, quantity, source, memo, createdAt }
// =============================================================

import { STORES, deleteOne, getAll, getAllByIndex, putOne, runTransaction } from './db.js';
import { checkDateError, createId, moneyError, quantityError, throwIfErrors } from './utils.js';

/* ---------------- 種類の定義 ---------------- */

/** 口座・資産の種類 */
export const ACCOUNT_KINDS = [
  { id: 'cash', label: '現金', icon: '👛', color: 'green', group: 'cash' },
  { id: 'bank', label: '銀行預金', icon: '🏦', color: 'blue', group: 'bank' },
  { id: 'securities', label: '証券口座', icon: '📈', color: 'indigo', group: 'investment' },
  { id: 'emoney', label: '電子マネー', icon: '📱', color: 'orange', group: 'other' },
  { id: 'prepaid', label: 'プリペイド', icon: '🎫', color: 'pink', group: 'other' },
  { id: 'other', label: 'その他資産', icon: '💎', color: 'gray', group: 'other' },
];

/** 総資産の内訳のまとまり */
export const ASSET_GROUPS = [
  { id: 'cash', label: '現金', kinds: ['cash'] },
  { id: 'bank', label: '銀行預金', kinds: ['bank'] },
  { id: 'investment', label: '投資資産', kinds: ['securities'] },
  { id: 'other', label: 'その他資産', kinds: ['emoney', 'prepaid', 'other'] },
];

/** 銀行口座の種別 */
export const BANK_ACCOUNT_TYPES = [
  { id: 'ordinary', label: '普通預金' },
  { id: 'time', label: '定期預金' },
  { id: 'savings', label: '貯蓄預金' },
  { id: 'checking', label: '当座預金' },
  { id: 'other', label: 'その他' },
];

/** 投資商品の種別 */
export const HOLDING_TYPES = [
  { id: 'fund', label: '投資信託', icon: '📊' },
  { id: 'stock', label: '株式', icon: '🏢' },
  { id: 'etf', label: 'ETF', icon: '🧺' },
  { id: 'bond', label: '債券', icon: '📜' },
  { id: 'other', label: 'その他', icon: '💹' },
];

/** NISAの区分（NISAは投資資産の「内訳」。総資産に二重に足さない） */
export const NISA_TYPES = [
  { id: 'none', label: 'NISAではない（課税口座）', short: '' },
  { id: 'tsumitate', label: 'NISA つみたて投資枠', short: 'NISA つみたて' },
  { id: 'growth', label: 'NISA 成長投資枠', short: 'NISA 成長' },
];

const LIMITS = { name: 50, institution: 50, branch: 50, memo: 1000 };
const cleanText = (value, max) => String(value ?? '').trim().slice(0, max);
const last = (list) => list[list.length - 1];

export const kindInfo = (kind) => ACCOUNT_KINDS.find((k) => k.id === kind) || last(ACCOUNT_KINDS);
export const holdingTypeInfo = (id) => HOLDING_TYPES.find((t) => t.id === id) || last(HOLDING_TYPES);
export const nisaInfo = (id) => NISA_TYPES.find((t) => t.id === id) || NISA_TYPES[0];
export const bankTypeLabel = (id) => BANK_ACCOUNT_TYPES.find((t) => t.id === id)?.label || '';

/* ---------------- 手元に置いておく一覧（画面表示を速くするため） ---------------- */

let accounts = [];
let holdings = [];
const kindOrder = (kind) => ACCOUNT_KINDS.findIndex((k) => k.id === kind);

/** データベースから口座・投資商品を読み込み直す（変更のたびに呼ぶ） */
export async function loadAssets() {
  const [accountList, holdingList] = await Promise.all([getAll(STORES.accounts), getAll(STORES.holdings)]);
  accounts = accountList.sort(
    (a, b) => kindOrder(a.kind) - kindOrder(b.kind) || String(a.createdAt).localeCompare(String(b.createdAt)),
  );
  holdings = holdingList.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

export const getAccounts = () => accounts;
export const getHoldings = () => holdings;
export const findAccount = (id) => (id && accounts.find((a) => a.id === id)) || null;
export const findHolding = (id) => (id && holdings.find((h) => h.id === id)) || null;

/** 口座の表示名（例：〇〇銀行（生活費用）、財布） */
export function accountName(account) {
  if (!account) return '（削除された口座）';
  if (account.kind === 'bank' || account.kind === 'securities') {
    return account.name ? `${account.institution}（${account.name}）` : account.institution;
  }
  return account.name;
}

/** 口座の補足（例：渋谷支店 · 普通預金） */
export function accountSubText(account) {
  if (!account) return '';
  const parts = [];
  if (account.kind === 'bank') {
    if (account.branch) parts.push(account.branch);
    const type = bankTypeLabel(account.accountType);
    if (type) parts.push(type);
  }
  if (kindInfo(account.kind).group === 'other') parts.push(kindInfo(account.kind).label);
  return parts.join(' · ');
}

/** 投資商品の表示名 */
export function holdingName(holding) {
  return holding ? holding.name : '（削除された商品）';
}

/* ---------------- 口座 ---------------- */

/** 口座の入力チェック */
export function validateAccount(input) {
  const errors = {};
  const kind = ACCOUNT_KINDS.some((k) => k.id === input.kind) ? input.kind : null;
  if (!kind) errors.kind = '種類を選んでください。';

  const needsInstitution = kind === 'bank' || kind === 'securities';
  const value = {
    kind,
    name: cleanText(input.name, LIMITS.name),
    institution: needsInstitution ? cleanText(input.institution, LIMITS.institution) : '',
    branch: kind === 'bank' ? cleanText(input.branch, LIMITS.branch) : '',
    accountType:
      kind === 'bank' ? (BANK_ACCOUNT_TYPES.some((t) => t.id === input.accountType) ? input.accountType : 'ordinary') : '',
    memo: cleanText(input.memo, LIMITS.memo),
    archived: Boolean(input.archived),
  };

  if (needsInstitution && !value.institution) {
    errors.institution = kind === 'bank' ? '銀行名を入力してください。' : '証券会社名を入力してください。';
  }
  if (kind && !needsInstitution && !value.name) errors.name = '名前を入力してください。';
  return { errors, value };
}

/**
 * 口座を新しく登録する
 * initial：{ balance: 今の残高, date: 残高を確認した日 } → 最初の「残高記録」になる
 */
export async function createAccount(input, initial) {
  const { errors, value } = validateAccount(input);
  const balanceError = moneyError(initial.balance, { label: '残高' });
  if (balanceError) errors.balance = balanceError;
  const dateError = checkDateError(initial.date);
  if (dateError) errors.date = dateError;
  throwIfErrors(errors);

  const now = new Date().toISOString();
  const account = { ...value, archived: false, id: createId(), createdAt: now, updatedAt: now };
  const snapshot = {
    id: createId(),
    targetType: 'account',
    targetId: account.id,
    date: initial.date,
    balance: initial.balance,
    source: 'initial',
    memo: '',
    createdAt: now,
  };
  // 口座と最初の残高記録は「両方保存」か「両方保存しない」のどちらかになるよう、まとめて保存する
  await runTransaction([STORES.accounts, STORES.snapshots], 'readwrite', (tx) => {
    tx.objectStore(STORES.accounts).put(account);
    tx.objectStore(STORES.snapshots).put(snapshot);
  });
  await loadAssets();
  return account;
}

/** 口座の情報を変更する（残高は「残高を修正」で変更する） */
export async function updateAccount(input, existing) {
  const { errors, value } = validateAccount(input);
  throwIfErrors(errors);
  const record = { ...existing, ...value, updatedAt: new Date().toISOString() };
  await putOne(STORES.accounts, record);
  await loadAssets();
  return record;
}

/** その口座が、取引・投資商品・カードやバイト先・定期設定で使われている数 */
export async function findAccountUsage(accountId) {
  const [transactions, holdingList, cardList, jobList, recurringList] = await Promise.all([
    getAll(STORES.transactions),
    getAll(STORES.holdings),
    getAll(STORES.cards),
    getAll(STORES.jobs),
    getAll(STORES.recurrings),
  ]);
  const usedByRecurring = (r) => r.accountId === accountId || r.fromAccountId === accountId || r.toAccountId === accountId;
  return {
    transactions: transactions.filter(
      (t) => t.accountId === accountId || t.fromAccountId === accountId || t.toAccountId === accountId,
    ).length,
    holdings: holdingList.filter((h) => h.accountId === accountId).length,
    // カードの引き落とし口座・給料の振込先・定期設定の口座
    settings: [...cardList, ...jobList].filter((item) => item.accountId === accountId).length + recurringList.filter(usedByRecurring).length,
  };
}

/** 口座を削除する（取引で使われている口座は、過去の記録を守るため削除できない） */
export async function deleteAccount(accountId) {
  const usage = await findAccountUsage(accountId);
  if (usage.transactions > 0 || usage.holdings > 0 || usage.settings > 0) {
    const error = new Error('この口座は使われているため削除できません。');
    error.usage = usage;
    throw error;
  }
  await deleteWithSnapshots(STORES.accounts, accountId);
  await loadAssets();
}

/** 口座・商品と、その残高記録をまとめて削除する */
function deleteWithSnapshots(storeName, id) {
  return runTransaction([storeName, STORES.snapshots], 'readwrite', (tx) => {
    tx.objectStore(storeName).delete(id);
    const snapshots = tx.objectStore(STORES.snapshots);
    const request = snapshots.index('targetId').getAllKeys(id);
    request.onsuccess = () => request.result.forEach((key) => snapshots.delete(key));
  });
}

/* ---------------- 投資商品 ---------------- */

/** 投資商品の入力チェック */
export function validateHolding(input) {
  const errors = {};
  const account = findAccount(input.accountId);
  if (!account || account.kind !== 'securities') errors.accountId = '証券口座を選んでください。';

  const value = {
    accountId: input.accountId || null,
    name: cleanText(input.name, LIMITS.name),
    assetType: HOLDING_TYPES.some((t) => t.id === input.assetType) ? input.assetType : 'fund',
    nisa: NISA_TYPES.some((t) => t.id === input.nisa) ? input.nisa : 'none',
    monthlyContribution: input.monthlyContribution ?? null,
    memo: cleanText(input.memo, LIMITS.memo),
    archived: Boolean(input.archived),
  };
  if (!value.name) errors.name = '商品名を入力してください。';
  if (value.monthlyContribution !== null) {
    const error = moneyError(value.monthlyContribution, { label: '毎月の積立金額', allowZero: false });
    if (error) errors.monthlyContribution = error;
  }
  return { errors, value };
}

/** 保有状況（取得金額・評価額・数量・確認日）のチェック */
function validateHoldingStatus(status, errors) {
  const costError = moneyError(status.cost, { label: '取得金額' });
  if (costError) errors.cost = costError;
  const valuationError = moneyError(status.valuation, { label: '評価額' });
  if (valuationError) errors.valuation = valuationError;
  const qError = quantityError(status.quantity);
  if (qError) errors.quantity = qError;
  const dateError = checkDateError(status.date);
  if (dateError) errors.date = dateError;
}

/**
 * 投資商品を新しく登録する
 * status：{ cost: 取得金額, valuation: 評価額, quantity: 保有数量(任意), date: 確認日 }
 */
export async function createHolding(input, status) {
  const { errors, value } = validateHolding(input);
  validateHoldingStatus(status, errors);
  throwIfErrors(errors);

  const now = new Date().toISOString();
  const holding = { ...value, archived: false, id: createId(), createdAt: now, updatedAt: now };
  const snapshot = {
    id: createId(),
    targetType: 'holding',
    targetId: holding.id,
    date: status.date,
    valuation: status.valuation,
    cost: status.cost,
    quantity: status.quantity ?? null,
    source: 'initial',
    memo: '',
    createdAt: now,
  };
  await runTransaction([STORES.holdings, STORES.snapshots], 'readwrite', (tx) => {
    tx.objectStore(STORES.holdings).put(holding);
    tx.objectStore(STORES.snapshots).put(snapshot);
  });
  await loadAssets();
  return holding;
}

/** 投資商品の情報を変更する（評価額は「評価額を更新」で変更する） */
export async function updateHolding(input, existing) {
  const { errors, value } = validateHolding(input);
  throwIfErrors(errors);
  const record = { ...existing, ...value, updatedAt: new Date().toISOString() };
  await putOne(STORES.holdings, record);
  await loadAssets();
  return record;
}

/** その商品を使った取引（購入・売却）の数 */
export async function findHoldingUsage(holdingId) {
  const transactions = await getAll(STORES.transactions);
  return transactions.filter((t) => t.holdingId === holdingId).length;
}

/** その商品を使っている定期設定（定期的な積立）の数【STEP 4】 */
export async function findHoldingRecurringUsage(holdingId) {
  const list = await getAll(STORES.recurrings);
  return list.filter((r) => r.holdingId === holdingId).length;
}

/** 投資商品を削除する（購入・売却の記録がある商品・定期設定で使っている商品は削除できない） */
export async function deleteHolding(holdingId) {
  const [count, recurrings] = await Promise.all([findHoldingUsage(holdingId), findHoldingRecurringUsage(holdingId)]);
  if (count > 0 || recurrings > 0) {
    const error = new Error('この商品は使われているため削除できません。');
    error.usage = { transactions: count, recurrings };
    throw error;
  }
  await deleteWithSnapshots(STORES.holdings, holdingId);
  await loadAssets();
}

/* ---------------- 残高記録・評価額の記録 ---------------- */

export function listSnapshotsFor(targetId) {
  return getAllByIndex(STORES.snapshots, 'targetId', targetId);
}

export function listAllSnapshots() {
  return getAll(STORES.snapshots);
}

/** 口座の「実際の残高」を記録する（残高の修正）。収入・支出には計上しない */
export async function addAccountSnapshot({ accountId, balance, date, memo }) {
  if (!findAccount(accountId)) throw new Error('口座が見つかりません。');
  const errors = {};
  const balanceError = moneyError(balance, { label: '残高' });
  if (balanceError) errors.balance = balanceError;
  const dateError = checkDateError(date);
  if (dateError) errors.date = dateError;
  throwIfErrors(errors);

  const snapshot = {
    id: createId(),
    targetType: 'account',
    targetId: accountId,
    date,
    balance,
    source: 'manual',
    memo: cleanText(memo, LIMITS.memo),
    createdAt: new Date().toISOString(),
  };
  await putOne(STORES.snapshots, snapshot);
  return snapshot;
}

/** 投資商品の「評価額」を記録する（評価額の更新）。収入には計上しない */
export async function addHoldingSnapshot({ holdingId, valuation, cost, quantity, date, memo }) {
  if (!findHolding(holdingId)) throw new Error('投資商品が見つかりません。');
  const errors = {};
  validateHoldingStatus({ valuation, cost, quantity, date }, errors);
  throwIfErrors(errors);

  const snapshot = {
    id: createId(),
    targetType: 'holding',
    targetId: holdingId,
    date,
    valuation,
    cost,
    quantity: quantity ?? null,
    source: 'manual',
    memo: cleanText(memo, LIMITS.memo),
    createdAt: new Date().toISOString(),
  };
  await putOne(STORES.snapshots, snapshot);
  return snapshot;
}

/** 残高記録を削除する（基準が1つもなくなる場合は削除できない） */
export async function deleteSnapshot(snapshot) {
  const list = await listSnapshotsFor(snapshot.targetId);
  if (list.length <= 1) {
    throw new Error('この記録は残高の計算の基準になっているため削除できません。残高を変えたいときは「残高を修正」を使ってください。');
  }
  await deleteOne(STORES.snapshots, snapshot.id);
}
