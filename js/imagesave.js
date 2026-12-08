// =============================================================
// imagesave.js : 画像から読み取った内容を、確認したあとに保存する【STEP 7-2】
//
// ・保存はいつも「まとめて1回」で行います（途中で失敗したら、どれも保存しません）。
//   例：レシートを3つのカテゴリーに分けて保存するとき、3件すべてが保存されるか、1件も保存されないかのどちらか
// ・取引は、ふつうの入力画面と同じチェック（transactions.js の buildTransactionRecord）を通してから保存します。
// ・銀行アプリの残高・証券アプリの評価額は「残高を確認」「評価額を更新」と同じ記録（snapshots）として保存します。
//   収入・支出にはなりません。
//
// 【残高の計算との関係】（js/balances.js）
//   残高 ＝ 最新の残高記録 ＋ その記録より「後」の取引
//   銀行アプリの画面の残高には、画面に出ている入出金がすでに含まれています。
//   そのため、入出金と残高を一緒に保存するときは、残高の記録を「入出金より後に登録した」ことにします。
//   （入出金の分が、残高に二重に足されないようにするため）
// =============================================================

import { STORES, runTransaction } from './db.js';
import { findAccount, findHolding } from './assets.js';
import { accountDelta, compareByTime, computeAccountBalance, computeHoldingState } from './balances.js';
import { normalizeName } from './dictionary.js';
import { buildTransactionRecord } from './transactions.js';
import { checkDateError, createId, moneyError, quantityError, throwIfErrors } from './utils.js';

const SOURCE = 'image'; // 画像から記録した印（残高記録・評価額の記録の source）
const MEMO_LIMIT = 1000;

/* =============================================================
 * レシート
 * ============================================================= */

/**
 * 商品をカテゴリーごとにまとめ、合計金額に合うように金額を決める
 * ・商品の金額の合計と、レシートの合計（税・値引きを含む）の差は、各カテゴリーの金額の割合で分ける
 * ・1円未満の端数は、端数の大きいカテゴリーから1円ずつ足す（分けた金額の合計が、必ずレシートの合計と同じになる）
 * items：[{ name, amount, categoryId, subcategoryId }]
 * 戻り値：{ groups: [{ categoryId, subcategoryId, amount, base（商品の合計）, names }], itemSum, diff }
 */
export function splitByCategory(items, total) {
  const map = new Map();
  for (const item of items) {
    const key = `${item.categoryId || ''}|${item.subcategoryId || ''}`;
    if (!map.has(key)) map.set(key, { categoryId: item.categoryId || null, subcategoryId: item.subcategoryId || null, base: 0, names: [] });
    const group = map.get(key);
    group.base += item.amount;
    if (item.name) group.names.push(item.name);
  }
  const groups = [...map.values()];
  groups.forEach((g) => {
    g.amount = g.base;
  });
  const itemSum = groups.reduce((sum, g) => sum + g.base, 0);
  const diff = Number.isInteger(total) ? total - itemSum : 0;

  const positive = groups.filter((g) => g.base > 0);
  const positiveSum = positive.reduce((sum, g) => sum + g.base, 0);
  if (diff !== 0 && positiveSum > 0) {
    const shares = positive.map((g) => {
      const exact = (diff * g.base) / positiveSum;
      const floor = Math.floor(exact);
      g.amount += floor;
      return { g, floor, rest: exact - floor };
    });
    let left = diff - shares.reduce((sum, s) => sum + s.floor, 0);
    shares.sort((a, b) => b.rest - a.rest);
    for (let i = 0; left > 0; i += 1, left -= 1) shares[i % shares.length].g.amount += 1;
  }
  groups.sort((a, b) => b.amount - a.amount);
  return { groups, itemSum, diff };
}

/**
 * 同じレシートをもう記録していないか（同じ日・同じ店舗で、同じ金額の支出）
 * ・1件の支出の金額が合計と同じ
 * ・または、その日・その店舗の支出（カテゴリーごとに分けて保存したもの）の合計が、合計と同じ
 * 戻り値：見つかった支出の一覧（なければ空）
 */
export function findReceiptDuplicates({ date, store, total }, transactions) {
  if (!date || !Number.isInteger(total) || total <= 0) return [];
  const storeKey = normalizeName(store);
  const sameDay = transactions.filter((t) => t.type === 'expense' && t.date === date && normalizeName(t.store) === storeKey);
  const exact = sameDay.filter((t) => t.amount === total);
  if (exact.length) return exact;
  const sum = sameDay.reduce((s, t) => s + t.amount, 0);
  return sameDay.length > 1 && sum === total ? sameDay : [];
}

/**
 * 取引を何件かまとめて保存する（すべて保存できるか、1件も保存しないか）
 * inputs：取引の入力（transactions.js の validateTransaction と同じ形）の配列
 */
export async function saveTransactionsTogether(inputs) {
  if (!inputs.length) throw new Error('保存する記録がありません。');
  const records = inputs.map((input) => buildTransactionRecord(input)); // 1件でも問題があれば、ここで止まる
  await runTransaction(STORES.transactions, 'readwrite', (tx) => {
    const store = tx.objectStore(STORES.transactions);
    records.forEach((record) => store.add(record)); // add：同じIDがあれば上書きせずに失敗する
  });
  return records;
}

/* =============================================================
 * 銀行アプリ
 * ============================================================= */

/** その口座の記録（残高記録・評価額の記録）のうち、いちばん新しいもの */
function latestOf(snapshots, targetId) {
  let latest = null;
  for (const s of snapshots) {
    if (s.targetId === targetId && (!latest || compareByTime(s, latest) > 0)) latest = s;
  }
  return latest;
}

/**
 * 入出金の行を、もう記録していないか（同じ口座・同じ日・同じ金額・同じ向きの取引）
 * row：{ date, amount, sign（1：入金 ／ −1：出金 ／ null：分からない） }
 */
export function findBankRowDuplicate(row, accountId, transactions) {
  if (!accountId || !row.date || !row.amount) return null;
  return (
    transactions.find((t) => {
      if (t.date !== row.date) return false;
      const delta = accountDelta(t, accountId);
      return row.sign ? delta === row.sign * row.amount : Math.abs(delta) === row.amount;
    }) || null
  );
}

/**
 * 画面の残高を記録できるか
 * 戻り値：
 *   { state: 'stale', latestDate }  … すでに記録した残高より前の日付の画面（古い画面なので記録しない）
 *   { state: 'recorded' }           … 同じ日・同じ金額の残高をもう記録している
 *   { state: 'ok', appBalance, diff, latestDate } … 記録できる（appBalance：その日のアプリの残高）
 */
export function bankBalanceStatus({ accountId, date, balance }, snapshots, transactions) {
  const own = snapshots.filter((s) => s.targetType === 'account' && s.targetId === accountId);
  const latest = latestOf(own, accountId);
  if (latest && date < latest.date) return { state: 'stale', latestDate: latest.date };
  if (own.some((s) => s.date === date && s.balance === balance)) return { state: 'recorded' };
  const { balance: appBalance } = computeAccountBalance(accountId, snapshots, transactions, date);
  return { state: 'ok', appBalance, diff: Number.isInteger(balance) ? balance - appBalance : null, latestDate: latest?.date || null };
}

/** 残高記録の基準日（この日より前の取引は、残高の計算に使われない） */
export function latestAccountSnapshotDate(accountId, snapshots) {
  return latestOf(
    snapshots.filter((s) => s.targetType === 'account'),
    accountId,
  )?.date || null;
}

/** 記録より後の時刻（同じ日の取引より「後」に登録したことにするため） */
function timeAfter(records) {
  const last = Math.max(Date.now(), ...records.map((r) => Date.parse(r.createdAt) + 1));
  return new Date(last).toISOString();
}

/**
 * 銀行アプリの画面から、入出金と残高をまとめて保存する
 * rows：取引の入力の配列（すべて accountId の口座の入出金）
 * snapshot：{ date, balance, memo } または null（残高は記録しない）
 */
export async function saveBankRecords({ accountId, rows, snapshot }) {
  if (!findAccount(accountId)) throw new Error('口座が見つかりません。');
  if (!rows.length && !snapshot) throw new Error('保存するものがありません。');
  const records = rows.map((input) => buildTransactionRecord(input));

  let snap = null;
  if (snapshot) {
    const errors = {};
    const balanceError = moneyError(snapshot.balance, { label: '残高' });
    if (balanceError) errors.balance = balanceError;
    const dateError = checkDateError(snapshot.date);
    if (dateError) errors.date = dateError;
    // 画面の残高より後の日付の入出金は、画面の残高に含まれていないため、一緒には保存しない
    if (!dateError && records.some((r) => r.date > snapshot.date)) errors.rows = '残高の日付より後の入出金があります。';
    throwIfErrors(errors);
    snap = {
      id: createId(),
      targetType: 'account',
      targetId: accountId,
      date: snapshot.date,
      balance: snapshot.balance,
      source: SOURCE,
      memo: String(snapshot.memo ?? '').trim().slice(0, MEMO_LIMIT),
      createdAt: timeAfter(records), // 入出金より「後」に登録した記録にする
    };
  }

  await runTransaction([STORES.transactions, STORES.snapshots], 'readwrite', (tx) => {
    const store = tx.objectStore(STORES.transactions);
    records.forEach((record) => store.add(record));
    if (snap) tx.objectStore(STORES.snapshots).add(snap);
  });
  return { records, snapshot: snap };
}

/* =============================================================
 * 証券アプリ
 * ============================================================= */

/**
 * 画面の評価額を記録できるか
 * 戻り値：
 *   { state: 'stale', latestDate }   … すでに記録した評価額より前の日付の画面
 *   { state: 'recorded' }            … 同じ日・同じ評価額をもう記録している
 *   { state: 'ok', current }         … 記録できる（current：その日のアプリの状態 { valuation, cost, quantity, gain }）
 */
export function holdingSnapshotStatus({ holdingId, date, valuation }, snapshots, transactions) {
  const own = snapshots.filter((s) => s.targetType === 'holding' && s.targetId === holdingId);
  const latest = latestOf(own, holdingId);
  if (latest && date < latest.date) return { state: 'stale', latestDate: latest.date };
  if (own.some((s) => s.date === date && s.valuation === valuation)) return { state: 'recorded' };
  return { state: 'ok', current: computeHoldingState(holdingId, snapshots, transactions, date) };
}

/**
 * 証券アプリの画面から、投資商品の評価額をまとめて記録する
 * list：[{ holdingId, date, valuation, cost, quantity, memo }]
 */
export async function saveHoldingSnapshots(list) {
  if (!list.length) throw new Error('保存するものがありません。');
  const now = new Date().toISOString();
  const seen = new Set();
  const snaps = list.map((item) => {
    if (!findHolding(item.holdingId)) throw new Error('投資商品が見つかりません。');
    if (seen.has(item.holdingId)) throw new Error('同じ投資商品が2回選ばれています。');
    seen.add(item.holdingId);
    const errors = {};
    const costError = moneyError(item.cost, { label: '取得金額' });
    if (costError) errors.cost = costError;
    const valuationError = moneyError(item.valuation, { label: '評価額' });
    if (valuationError) errors.valuation = valuationError;
    const qError = quantityError(item.quantity ?? null);
    if (qError) errors.quantity = qError;
    const dateError = checkDateError(item.date);
    if (dateError) errors.date = dateError;
    throwIfErrors(errors);
    return {
      id: createId(),
      targetType: 'holding',
      targetId: item.holdingId,
      date: item.date,
      valuation: item.valuation,
      cost: item.cost,
      quantity: item.quantity ?? null,
      source: SOURCE,
      memo: String(item.memo ?? '').trim().slice(0, MEMO_LIMIT),
      createdAt: now,
    };
  });
  await runTransaction(STORES.snapshots, 'readwrite', (tx) => {
    const store = tx.objectStore(STORES.snapshots);
    snaps.forEach((s) => store.add(s));
  });
  return snaps;
}
