// =============================================================
// goalmoney.js : 貯金を目標ごとに分ける【STEP 11-2】
//
// 【考え方】
//   ・分けるのは「アプリの中の印」だけです。銀行のお金は動かず、残高・収支・カレンダー・定期設定は変わりません。
//   ・分けられるお金 ＝ 現金・銀行・電子マネーなどの残高の合計（投資は含めない。グラフ・分析の「これから」の「今の貯金額」と同じ）
//   ・まだ分けていないお金 ＝ 分けられるお金 − 目標に分けた金額の合計
//   ・お金を使って残高が減り、分けた合計のほうが多くなることがあります。勝手には減らさず、画面でお知らせします。
//
// 【保存するもの】（goalMoves）
//   「いつ・どこから・どこへ・いくら」を1件ずつ保存し、目標の金額はその合計で計算します。
//     { id, date, fromGoalId, toGoalId, amount, createdAt, updatedAt }
//       入れる … fromGoalId が null（まだ分けていないお金から）
//       出す   … toGoalId が null（まだ分けていないお金へ）
//       移す   … どちらも目標（1件の記録なので、片方だけ動くことはない）
//
// ・対象は、数え方が「分けた金額で数える」（countBy: 'split'）の目標だけです。
//   「口座の残高で数える」目標（今までの目標）は、今までどおり口座の残高で計算します。
// =============================================================

import { kindInfo } from './assets.js';
import { loadAssetOverview } from './balances.js';
import { STORES, getAll, runTransaction } from './db.js';
import { createId, formatYen, moneyError, throwIfErrors, todayString } from './utils.js';

/** 分けた金額で数える目標か */
export const isSplitGoal = (goal) => goal?.countBy === 'split';

/** 動かし方 */
export const MOVE_KINDS = [
  { id: 'in', label: '入れる', title: '目標にお金を入れる' },
  { id: 'out', label: '出す', title: '目標からお金を出す' },
  { id: 'move', label: '移す', title: '別の目標へ移す' },
];

/* ---------------- 手元に置いておく一覧 ---------------- */

let moves = [];
const byTime = (a, b) => a.date.localeCompare(b.date) || String(a.createdAt).localeCompare(String(b.createdAt));

/** 記録を読み直す（goals.js の loadGoals から呼ぶ） */
export async function loadGoalMoves() {
  moves = (await getAll(STORES.goalMoves)).sort(byTime);
}

/** 動かした記録（古い順） */
export const getGoalMoves = () => moves;

/* ---------------- 計算 ---------------- */

/** 1件の記録で、その目標がいくら増えるか（減るときはマイナス） */
const deltaOf = (move, goalId) => (move.toGoalId === goalId ? move.amount : 0) - (move.fromGoalId === goalId ? move.amount : 0);

const sumFor = (list, goalId) => list.reduce((sum, m) => sum + deltaOf(m, goalId), 0);

/** その日までに、目標に分けた金額 */
export function splitAmountOf(goalId, date = todayString()) {
  return goalId ? sumFor(moves.filter((m) => m.date <= date), goalId) : 0;
}

/** その日までに、動かした記録があるか */
export const hasMovesUntil = (goalId, date) => moves.some((m) => m.date <= date && deltaOf(m, goalId) !== 0);

/** その月に入れた金額（出した分は引く。「毎月貯める額」のうち、今月もう入れた分を調べるため） */
export const putInMonth = (goalId, monthKey) => sumFor(moves.filter((m) => m.date.slice(0, 7) === monthKey), goalId);

/** 分けられるお金：現金・銀行・電子マネーなどの残高の合計（computeAssets の結果から） */
export const savingsTotal = (assets) => assets.accounts.reduce((sum, row) => (kindInfo(row.account.kind).group === 'investment' ? sum : sum + row.balance), 0);

/**
 * 分けた金額のまとめ（分けた金額で数える目標が1つもなければ null）
 * 戻り値：{ total（分けられるお金）, assigned（分けた合計）, free（まだ分けていないお金。足りないときは0）, over（分けた合計のほうが多い分） }
 */
export function splitSummary(goals, assets) {
  const list = goals.filter(isSplitGoal);
  if (!list.length) return null;
  const total = savingsTotal(assets);
  const assigned = list.reduce((sum, g) => sum + splitAmountOf(g.id), 0);
  return { total, assigned, free: Math.max(0, total - assigned), over: Math.max(0, assigned - total) };
}

/* ---------------- 保存 ---------------- */

/**
 * 記録と目標をまとめて読み、work で確かめてから保存する（1つのまとまった処理。別のタブと同時に動かしても、入れすぎにならない）
 * work({ list, goals, store }) … 画面に出すエラーは throwIfErrors で投げる（投げたら、何も保存されない）
 */
async function changeMoves(work) {
  let failure = null;
  let result;
  try {
    await runTransaction([STORES.goalMoves, STORES.savingsGoals], 'readwrite', (tx) => {
      const store = tx.objectStore(STORES.goalMoves);
      const goalsRequest = tx.objectStore(STORES.savingsGoals).getAll();
      const request = store.getAll(); // 先に頼んだ目標の一覧は、この時点で読み終わっている
      request.onsuccess = () => {
        try {
          result = work({ list: request.result.sort(byTime), goals: goalsRequest.result.filter(isSplitGoal), store });
        } catch (error) {
          failure = error;
          tx.abort();
        }
      };
    });
  } catch (error) {
    throw failure || error;
  }
  await loadGoalMoves();
  return result;
}

const sumAll = (list, goals) => goals.reduce((sum, g) => sum + sumFor(list, g.id), 0);

/**
 * お金を動かす（入れる・出す・移す）
 * input：{ id（画面を開いたときに決めた番号。同じ番号は1回しか保存しない ＝ 二重登録の防止）, kind, fromGoalId, toGoalId, amount }
 */
export async function saveMove(input) {
  const errors = {};
  const kind = MOVE_KINDS.some((k) => k.id === input.kind) ? input.kind : 'in';
  const fromGoalId = kind === 'in' ? null : input.fromGoalId || null;
  const toGoalId = kind === 'out' ? null : input.toGoalId || null;
  if (kind !== 'in' && !fromGoalId) errors.from = '目標を選んでください。';
  if (kind !== 'out' && !toGoalId) errors.to = '目標を選んでください。';
  if (kind === 'move' && fromGoalId && fromGoalId === toGoalId) errors.to = '別の目標を選んでください。';
  const amountError = moneyError(input.amount, { label: '金額', allowZero: false });
  if (amountError) errors.amount = amountError;
  throwIfErrors(errors);

  const amount = Number(input.amount);
  const total = savingsTotal(await loadAssetOverview());
  return changeMoves(({ list, goals, store }) => {
    const saved = input.id && list.find((m) => m.id === input.id);
    if (saved) return saved; // もう保存してある（ボタンの連打など）
    const find = (id) => goals.find((g) => g.id === id);
    if (fromGoalId && !find(fromGoalId)) throwIfErrors({ from: 'この目標は見つかりませんでした。選び直してください。' });
    if (toGoalId && !find(toGoalId)) throwIfErrors({ to: 'この目標は見つかりませんでした。選び直してください。' });
    if (fromGoalId) {
      const have = sumFor(list, fromGoalId);
      if (amount > have) throwIfErrors({ amount: `「${find(fromGoalId).name}」に分けてある金額（${formatYen(have)}）より多くは${kind === 'out' ? '出せません' : '移せません'}。` });
    } else {
      const free = Math.max(0, total - sumAll(list, goals));
      if (amount > free) throwIfErrors({ amount: free ? `まだ分けていないお金（${formatYen(free)}）より多くは入れられません。` : 'まだ分けていないお金がありません。' });
    }
    const now = new Date().toISOString();
    const record = { id: input.id || createId(), date: todayString(), fromGoalId, toGoalId, amount, createdAt: now, updatedAt: now };
    store.add(record);
    return record;
  });
}

/** 記録を1件取り消す（取り消すと計算が合わなくなるときは、取り消さない） */
export async function deleteMove(id) {
  const total = savingsTotal(await loadAssetOverview());
  return changeMoves(({ list, goals, store }) => {
    const move = list.find((m) => m.id === id);
    if (!move) return false; // もう取り消してある
    const rest = list.filter((m) => m.id !== id);
    // その後の「出す」「移す」で、分けた金額がマイナスになる時がないか、古い順に確かめる
    for (const goal of goals) {
      let amount = 0;
      for (const m of rest) {
        amount += deltaOf(m, goal.id);
        if (amount < 0) throw new Error(`取り消すと「${goal.name}」がマイナスになります。先に、あとから出した（移した）記録を取り消してください。`);
      }
    }
    const after = sumAll(rest, goals);
    if (after > sumAll(list, goals) && after > total) throw new Error('取り消すと、分けた合計が貯金額より多くなります。');
    store.delete(id);
    return true;
  });
}

/**
 * 目標の削除・数え方の変更のとき：その目標に分けたお金を、まだ分けていないお金に戻す（呼び出した側の処理の中で行う）
 * ・ほかの目標との「移す」の記録は、相手の目標の金額が変わらないように「まだ分けていないお金」との記録に直す
 */
export function releaseGoal(tx, goalId) {
  const store = tx.objectStore(STORES.goalMoves);
  const request = store.getAll();
  request.onsuccess = () => {
    const updatedAt = new Date().toISOString();
    for (const m of request.result) {
      if (m.fromGoalId !== goalId && m.toGoalId !== goalId) continue;
      if (m.fromGoalId && m.toGoalId) store.put({ ...m, [m.fromGoalId === goalId ? 'fromGoalId' : 'toGoalId']: null, updatedAt });
      else store.delete(m.id);
    }
  };
}
