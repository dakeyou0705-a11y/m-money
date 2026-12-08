// =============================================================
// balances.js : 残高・評価額・総資産を計算するファイル
//
// 【計算のルール】
//  1. 口座の残高 ＝ 最新の「残高記録」＋ それより後の取引による増減
//     ・「後」とは：記録の日付より後の日付の取引、
//       または同じ日付で、記録より後に登録した取引
//     ・今日より未来の日付の取引は、まだ残高に反映しない
//  2. 投資商品 ＝ 最新の「評価額の記録」＋ それより後の購入・売却
//     ・購入：取得金額と評価額が購入金額だけ増える
//     ・売却：取得金額は「元本」だけ減る。評価額は売却数量の割合（不明なら売却金額）だけ減る
//  3. 総資産 ＝ 現金 ＋ 銀行預金 ＋ 投資資産 ＋ その他資産
//     ・投資資産 ＝ 証券口座の預り金 ＋ 投資商品の評価額
//     ・NISAは投資資産の内訳として別に表示するだけ（二重に足さない）
// =============================================================

import { getAccounts, getHoldings, kindInfo, listAllSnapshots } from './assets.js';
import { listAllTransactions } from './transactions.js';
import { todayString } from './utils.js';

/** 日付 → 登録日時 の順で比べる */
export function compareByTime(a, b) {
  return a.date.localeCompare(b.date) || String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
}

/** 取引が、残高記録より「後」のものか */
export function isAfterSnapshot(t, snapshot) {
  if (t.date !== snapshot.date) return t.date > snapshot.date;
  return String(t.createdAt || '') > String(snapshot.createdAt || '');
}

/** 取引1件による、ある口座の残高の増減（関係ない取引は 0） */
export function accountDelta(t, accountId) {
  switch (t.type) {
    case 'expense':
      return t.accountId === accountId ? -t.amount : 0;
    case 'income':
      return t.accountId === accountId ? t.amount : 0;
    case 'transfer': {
      let delta = 0;
      if (t.fromAccountId === accountId) delta -= t.amount;
      if (t.toAccountId === accountId) delta += t.amount;
      return delta;
    }
    case 'invest_buy':
      return t.fromAccountId === accountId ? -t.amount : 0;
    case 'invest_sell':
      return t.toAccountId === accountId ? t.amount : 0;
    default:
      return 0;
  }
}

/** その口座に関係する取引か */
export function touchesAccount(t, accountId) {
  return t.accountId === accountId || t.fromAccountId === accountId || t.toAccountId === accountId;
}

/** asOf の日までで、いちばん新しい記録 */
function latestSnapshot(snapshots, asOf) {
  let latest = null;
  for (const s of snapshots) {
    if (s.date <= asOf && (!latest || compareByTime(s, latest) > 0)) latest = s;
  }
  return latest;
}

/** 口座の残高を計算する */
export function computeAccountBalance(accountId, snapshots, transactions, asOf = todayString()) {
  const own = snapshots.filter((s) => s.targetType === 'account' && s.targetId === accountId);
  const anchor = latestSnapshot(own, asOf);
  if (!anchor) return { balance: 0, anchor: null, reflectedCount: 0 };

  let balance = anchor.balance;
  let reflectedCount = 0;
  for (const t of transactions) {
    if (t.date > asOf || !isAfterSnapshot(t, anchor)) continue;
    const delta = accountDelta(t, accountId);
    if (delta !== 0) {
      balance += delta;
      reflectedCount += 1;
    }
  }
  return { balance, anchor, reflectedCount };
}

const round6 = (n) => Math.round(n * 1e6) / 1e6;

/** 投資商品の状態（数量・取得金額・評価額・損益）を計算する */
export function computeHoldingState(holdingId, snapshots, transactions, asOf = todayString()) {
  const own = snapshots.filter((s) => s.targetType === 'holding' && s.targetId === holdingId);
  const anchor = latestSnapshot(own, asOf);
  const related = transactions.filter(
    (t) => t.holdingId === holdingId && (t.type === 'invest_buy' || t.type === 'invest_sell') && t.date <= asOf,
  );

  // 売却益の累計（実現した損益）
  let realizedGain = 0;
  for (const t of related) if (t.type === 'invest_sell') realizedGain += t.gain || 0;

  if (!anchor) {
    return { quantity: null, cost: 0, valuation: 0, gain: 0, gainRate: null, anchor: null, realizedGain };
  }

  let quantity = anchor.quantity ?? null;
  let cost = anchor.cost;
  let valuation = anchor.valuation;

  const after = related.filter((t) => isAfterSnapshot(t, anchor)).sort(compareByTime);
  for (const t of after) {
    if (t.type === 'invest_buy') {
      cost += t.amount;
      valuation += t.amount;
      quantity = quantity !== null && t.quantity != null ? round6(quantity + t.quantity) : null;
    } else {
      const ratio = quantity && t.quantity != null ? Math.min(1, t.quantity / quantity) : null;
      cost = Math.max(0, cost - (t.costBasis || 0));
      valuation = ratio !== null ? Math.round(valuation * (1 - ratio)) : Math.max(0, valuation - t.amount);
      quantity = quantity !== null && t.quantity != null ? Math.max(0, round6(quantity - t.quantity)) : null;
    }
  }

  const gain = valuation - cost;
  return { quantity, cost, valuation, gain, gainRate: cost > 0 ? gain / cost : null, anchor, realizedGain };
}

/** すべての口座・商品の残高と、総資産を計算する */
export function computeAssets({ accounts, holdings, snapshots, transactions }, asOf = todayString()) {
  const accountRows = accounts.map((account) => ({
    account,
    ...computeAccountBalance(account.id, snapshots, transactions, asOf),
  }));
  const holdingRows = holdings.map((holding) => ({
    holding,
    ...computeHoldingState(holding.id, snapshots, transactions, asOf),
  }));

  const totals = {
    cash: 0,
    bank: 0,
    securitiesCash: 0, // 証券口座の預り金
    holdingsValue: 0, // 投資商品の評価額の合計
    investment: 0, // 投資資産 ＝ 預り金 ＋ 評価額
    other: 0,
    nisa: 0,
    nisaTsumitate: 0,
    nisaGrowth: 0,
    cost: 0, // 取得金額の合計
    unrealizedGain: 0, // 評価損益の合計
    total: 0,
  };

  for (const row of accountRows) {
    const group = kindInfo(row.account.kind).group;
    if (group === 'cash') totals.cash += row.balance;
    else if (group === 'bank') totals.bank += row.balance;
    else if (group === 'investment') totals.securitiesCash += row.balance;
    else totals.other += row.balance;
  }

  for (const row of holdingRows) {
    totals.holdingsValue += row.valuation;
    totals.cost += row.cost;
    if (row.holding.nisa === 'tsumitate') totals.nisaTsumitate += row.valuation;
    if (row.holding.nisa === 'growth') totals.nisaGrowth += row.valuation;
  }

  totals.nisa = totals.nisaTsumitate + totals.nisaGrowth;
  totals.unrealizedGain = totals.holdingsValue - totals.cost;
  totals.investment = totals.securitiesCash + totals.holdingsValue;
  totals.total = totals.cash + totals.bank + totals.investment + totals.other;

  return {
    accounts: accountRows,
    holdings: holdingRows,
    totals,
    accountById: new Map(accountRows.map((row) => [row.account.id, row])),
    holdingById: new Map(holdingRows.map((row) => [row.holding.id, row])),
  };
}

/** データベースから読み込んで、総資産などを計算する */
export async function loadAssetOverview(transactions = null) {
  const [snapshots, txList] = await Promise.all([listAllSnapshots(), transactions || listAllTransactions()]);
  return computeAssets({ accounts: getAccounts(), holdings: getHoldings(), snapshots, transactions: txList });
}

/** 口座・商品ごとの、いちばん新しい記録の日付 */
export function latestSnapshotDates(snapshots) {
  const map = new Map();
  for (const s of snapshots) {
    const current = map.get(s.targetId);
    if (!current || s.date > current) map.set(s.targetId, s.date);
  }
  return map;
}
