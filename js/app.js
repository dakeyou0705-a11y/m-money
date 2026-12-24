// =============================================================
// app.js : アプリの起動と、画面の切り替え
//
// 画面はURLの「#」以降で切り替えます。
//   #/home                    ホーム
//   #/history[/2026-11]       履歴（月を指定できる）
//   #/assets                  資産の一覧
//   #/menu                    メニュー
//   #/add[/expense|income]    支出・収入を登録
//   #/add/transfer[/口座ID]    振替を登録
//   #/add/invest[/buy|sell/商品ID] 投資の購入・売却を登録
//   #/edit/<取引ID>            取引の編集・削除（種類に合わせた画面を開く）
//   #/account/new/<種類>       口座の登録
//   #/account/<ID>            口座の画面（/edit 編集、/adjust 残高を修正）
//   #/holding/new[/証券口座ID]  投資商品の登録
//   #/holding/<ID>            投資商品の画面（/edit 編集、/valuation 評価額を更新）
//   #/calendar[/month|week|day[/2026-12-07]] カレンダー【STEP 3】
//   #/plan/new[/2026-12-07]   予定の登録【STEP 3】
//   #/plan/<ID>               予定の編集・削除（/complete 予定を実績にする【STEP 3】、/copy コピー・/send 送る【STEP 10-4】）
//   #/memos                   日付なしのメモ・やることの一覧 ／ #/memo/new・#/memo/<ID> 追加・編集・削除【STEP 10-4】
//   #/card/new                クレジットカードの登録
//   #/card/<ID>[/2026-12]     カードの画面（/edit 編集、/pay/<2026-12> その締め分の引き落としを記録）
//   #/shifts[/2026-12]        シフト・給料（月ごとのシフト一覧・給料の見込み・バイト先の一覧）
//   #/shift/new[/2026-12-07]  シフトの登録 ／ #/shift/<ID> シフトの編集・削除
//   #/shift/bulk[/2027-01[/<バイト先のID>]] シフトのまとめて登録【STEP 10-2】
//   #/pay-year[/2027]         年間の給料の合計と上限【STEP 10-2】
//   #/job/new                 バイト先の登録
//   #/job/<ID>                バイト先の画面（/edit 編集、/pay/<2026-12> 実際の給料を入力）
//   #/recurrings              定期設定の一覧【STEP 4】
//   #/recurring/new[/種類]     定期設定の登録 ／ #/recurring/<ID> 設定の画面（/edit 編集・削除）【STEP 4】
//   #/dictionary[/store|product|service|unregistered|categories] 分類辞書【STEP 5】
//   #/dict/new[/種類/支出か収入/名前/カテゴリー/小カテゴリー] 辞書に登録 ／ #/dict/<ID> 辞書の項目の編集・削除【STEP 5】
//   #/category/new/<expense|income> カテゴリーの追加 ／ #/category/<ID> カテゴリーの編集・削除【STEP 5】
//   #/text                    文章で入力（読み取った内容を確認してから保存／質問に答える）【STEP 6】
//   #/labels                  予定のラベルの一覧【STEP 7】
//   #/label/new ／ #/label/<ID> ラベルの追加 ／ 編集・削除【STEP 7】
//   #/image[/receipt|bank|securities] 画像から入力（レシート・銀行アプリ・証券アプリの画面）【STEP 7-2】
//   #/budget[/2026-12]        予算・貯金目標（月ごとの予算と使った金額・貯金目標の一覧）【STEP 8】
//   #/budget/edit/<2026-12>   予算の設定（その月から適用）【STEP 8】
//   #/goal/new ／ #/goal/<ID>  貯金目標の登録 ／ 目標の詳細（/edit 編集・削除）【STEP 8】
//   #/split                   貯金を目標ごとに分ける（/in 入れる・/out 出す・/move 移す）【STEP 11-2】
//   #/backup                  バックアップ・データ管理（保存・復元するファイルを選ぶ・CSV出力）【STEP 9-1】
//   #/backup/restore          復元の確認（ファイルの中身を確認してから復元する）【STEP 9-1】
//   #/analysis[/month|year/<2026-12|2026>] グラフ・分析【STEP 9-2】
//   #/analysis/future         グラフ・分析の「これから」（月末の貯金額の見込み）【STEP 10-1 → 11-3 でグラフ・分析の中へ】
//   #/simulation              前の専用画面のアドレス（「これから」に移る）【STEP 11-3】
//   #/sim/new/<shift|income|expense> お試し入力の追加 ／ #/sim/<ID> お試し入力の編集・削除【STEP 10-1】
//   #/install                 アプリとして使う（ホーム画面への追加・オフライン・データの引っ越しの案内）【STEP 9-3】
//
// 【選んだ日付で記録する】カレンダーの画面で今日以外の日付を選んでいるとき、
//   その画面のボタンや下の「＋」を押すと、選んだ日付を入れた入力画面を開きます。
// =============================================================

import { openDB, requestPersistentStorage } from './db.js';
import { ensureDefaultCategories, loadCategories } from './categories.js';
import { loadAssets } from './assets.js';
import { loadCards } from './cards.js';
import { loadWeekStart } from './calendar.js';
import { loadJobs } from './jobs.js';
import { loadRecurrings, runDailyRecurringTasks } from './recurrings.js';
import { loadDictionary } from './dictionary.js';
import { ensureDefaultLabels, loadLabels } from './labels.js';
import { loadBudgets } from './budgets.js';
import { loadGoals } from './goals.js';
import { listenForRestore, takeRestoreMessage } from './backup.js';
import { getTransaction } from './transactions.js';
import { closeAllDialogs, showToast } from './ui.js';
import { escapeHTML, isValidDateString } from './utils.js';
import { carryOver, expireCarried } from './views/form-common.js';
import { renderHome } from './views/home.js';
import { renderHistory } from './views/history.js';
import { renderAssets } from './views/assets.js';
import { renderMenu } from './views/menu.js';
import { renderTransactionForm } from './views/transaction-form.js';
import { renderTransferForm } from './views/transfer-form.js';
import { renderInvestForm } from './views/invest-form.js';
import { renderAccountDetail } from './views/account-detail.js';
import { renderAccountForm } from './views/account-form.js';
import { renderHoldingDetail } from './views/holding-detail.js';
import { renderHoldingForm } from './views/holding-form.js';
import { renderSnapshotForm } from './views/snapshot-form.js';
import { renderCalendar } from './views/calendar.js';
import { renderPlanComplete, renderPlanForm } from './views/plan-form.js';
import { renderPlanCopy, renderPlanSend } from './views/plan-copy.js';
import { renderMemoForm, renderMemos } from './views/memos.js';
import { renderCardForm } from './views/card-form.js';
import { renderCardDetail, renderCardPayment } from './views/card-detail.js';
import { renderJobForm } from './views/job-form.js';
import { renderShiftForm } from './views/shift-form.js';
import { renderShiftBulk } from './views/shift-bulk.js';
import { renderPayYear } from './views/pay-year.js';
import { renderJobDetail, renderJobPayment, renderShifts } from './views/shifts.js';
import { renderRecurringDetail, renderRecurringList } from './views/recurring-list.js';
import { renderRecurringForm } from './views/recurring-form.js';
import { renderDictionary } from './views/dictionary.js';
import { renderDictionaryForm } from './views/dictionary-form.js';
import { renderCategoryForm } from './views/category-form.js';
import { renderTextInput } from './views/text-input.js';
import { renderImageInput } from './views/image-input.js';
import { renderLabelForm, renderLabelList } from './views/label-form.js';
import { renderBudget } from './views/budget.js';
import { renderBudgetForm } from './views/budget-form.js';
import { renderGoalDetail, renderGoalForm } from './views/goal-form.js';
import { renderGoalSplit, renderSplitMove } from './views/goal-split.js';
import { renderBackup, renderRestoreConfirm } from './views/backup.js';
import { renderAnalysis } from './views/analysis.js';
import { renderInstallGuide } from './views/install-guide.js';
import { renderSimForm } from './views/sim-form.js';
import { registerServiceWorker } from './pwa.js';

/**
 * URLから、表示する画面を決める
 * tab：下のタブバーで光らせるボタン / fullscreen：タブバーを隠す画面（入力画面）
 */
function resolveRoute(name, params) {
  switch (name) {
    case 'home':
      return { render: renderHome, tab: 'home' };
    case 'history':
      return { render: renderHistory, tab: 'calendar' }; // 履歴は、カレンダーの「一覧で見る」から開く画面【STEP 10-3】
    case 'assets':
      return { render: renderAssets, tab: 'assets' };
    case 'menu':
      return { render: renderMenu, tab: 'menu' };
    case 'add': {
      const kind = params[0];
      const render = kind === 'transfer' ? renderTransferForm : kind === 'invest' ? renderInvestForm : renderTransactionForm;
      return { render, fullscreen: true };
    }
    case 'edit':
      return { render: renderEdit, fullscreen: true };
    case 'account':
      if (params[0] === 'new' || params[1] === 'edit') return { render: renderAccountForm, fullscreen: true };
      if (params[1] === 'adjust') return { render: renderSnapshotForm, fullscreen: true };
      return { render: renderAccountDetail, tab: 'assets' };
    case 'holding':
      if (params[0] === 'new' || params[1] === 'edit') return { render: renderHoldingForm, fullscreen: true };
      if (params[1] === 'valuation') return { render: renderSnapshotForm, fullscreen: true };
      return { render: renderHoldingDetail, tab: 'assets' };
    case 'calendar':
      return { render: renderCalendar, tab: 'calendar' };
    case 'plan':
      if (params[1] === 'complete') return { render: renderPlanComplete, fullscreen: true };
      if (params[1] === 'copy') return { render: renderPlanCopy, fullscreen: true };
      if (params[1] === 'send') return { render: renderPlanSend, fullscreen: true };
      return { render: renderPlanForm, fullscreen: true };
    case 'memos':
      return { render: renderMemos, tab: 'calendar' };
    case 'memo':
      return { render: renderMemoForm, fullscreen: true };
    case 'card':
      if (params[0] === 'new' || params[1] === 'edit') return { render: renderCardForm, fullscreen: true };
      if (params[1] === 'pay') return { render: renderCardPayment, fullscreen: true };
      return { render: renderCardDetail, tab: 'assets' };
    case 'shifts':
      return { render: renderShifts, tab: 'menu' };
    case 'shift':
      if (params[0] === 'bulk') return { render: renderShiftBulk, fullscreen: true };
      return { render: renderShiftForm, fullscreen: true };
    case 'pay-year':
      return { render: renderPayYear, tab: 'menu' };
    case 'job':
      if (params[0] === 'new' || params[1] === 'edit') return { render: renderJobForm, fullscreen: true };
      if (params[1] === 'pay') return { render: renderJobPayment, fullscreen: true };
      return { render: renderJobDetail, tab: 'menu' };
    case 'recurrings':
      return { render: renderRecurringList, tab: 'menu' };
    case 'recurring':
      if (params[0] === 'new' || params[1] === 'edit') return { render: renderRecurringForm, fullscreen: true };
      return { render: renderRecurringDetail, tab: 'menu' };
    case 'dictionary':
      return { render: renderDictionary, tab: 'menu' };
    case 'dict':
      return { render: renderDictionaryForm, fullscreen: true };
    case 'category':
      return { render: renderCategoryForm, fullscreen: true };
    case 'text':
      return { render: renderTextInput, fullscreen: true };
    case 'image':
      return { render: renderImageInput, fullscreen: true };
    case 'labels':
      return { render: renderLabelList, tab: 'menu' };
    case 'label':
      return { render: renderLabelForm, fullscreen: true };
    case 'budget':
      if (params[0] === 'edit') return { render: renderBudgetForm, fullscreen: true };
      return { render: renderBudget, tab: 'menu' };
    case 'goal':
      if (params[0] === 'new' || params[1] === 'edit') return { render: renderGoalForm, fullscreen: true };
      return { render: renderGoalDetail, tab: 'menu' };
    case 'split':
      if (params[0]) return { render: renderSplitMove, fullscreen: true };
      return { render: renderGoalSplit, tab: 'menu' };
    case 'backup':
      if (params[0] === 'restore') return { render: renderRestoreConfirm, fullscreen: true };
      return { render: renderBackup, tab: 'menu' };
    case 'analysis':
      return { render: renderAnalysis, tab: 'menu' };
    case 'simulation':
      return { render: (root, ctx) => ctx.replace('#/analysis/future'), tab: 'menu' };
    case 'sim':
      return { render: renderSimForm, fullscreen: true };
    case 'install':
      return { render: renderInstallGuide, tab: 'menu' };
    default:
      return null;
  }
}

/** 編集画面：取引の種類に合わせた画面を開く */
async function renderEdit(root, ctx) {
  ctx.existing = (await getTransaction(ctx.params[0] || '')) || null;
  const type = ctx.existing?.type;
  if (type === 'transfer') return renderTransferForm(root, ctx);
  if (type === 'invest_buy' || type === 'invest_sell') return renderInvestForm(root, ctx);
  return renderTransactionForm(root, ctx);
}

const appEl = document.getElementById('app');
const tabbarEl = document.getElementById('tabbar');

let renderToken = 0; // 画面の切り替えが連続したとき、古い表示を捨てるための番号
let leaveHandlers = []; // 画面を離れるときの後片付け
let lastRouteWasFullscreen = false;
const scrollPositions = new Map(); // 画面ごとのスクロール位置（入力画面から戻ったときに元の位置へ戻す）

// 「戻る」でアプリの外に出てしまわないよう、アプリ内で何画面進んだかを覚えておく
let currentDepth = 0;

/*
 * 【選んだ日付で記録する】
 * 新しい記録を入力する画面へのリンク（日付などを指定していないもの）。
 * カードの引き落とし・給料・予定から開く入力画面は、それぞれの日付を使うので対象にしない。
 */
const NEW_RECORD_LINKS = new Set(['#/add', '#/add/expense', '#/add/income', '#/add/transfer', '#/add/invest']);

/** 表示中の画面で選んでいる日付（今日以外を選んでいるときだけ。カレンダーが data-record-date に置く） */
function recordDateOnScreen() {
  const date = appEl.querySelector('[data-record-date]')?.dataset.recordDate;
  return isValidDateString(date) ? date : null;
}
let replacing = false;

history.scrollRestoration = 'manual';

function syncHistoryDepth() {
  const state = history.state;
  if (state && typeof state.depth === 'number') {
    currentDepth = state.depth; // 「戻る」「進む」で来た場合
  } else {
    // リンクで新しく進んだ場合は +1、置き換えの場合は同じ深さ
    currentDepth = replacing ? currentDepth : currentDepth + 1;
    history.replaceState({ depth: currentDepth }, '');
  }
  replacing = false;
}

/** 今の画面を、別の画面に置き換える（「戻る」の履歴を増やさない） */
function replaceRoute(hash) {
  if (location.hash === hash) {
    render();
    return;
  }
  replacing = true;
  location.replace(hash);
}

/** URLから「どの画面か」と「追加の情報」を読み取る */
function parseRoute() {
  const parts = location.hash
    .replace(/^#\/?/, '')
    .split('/')
    .filter(Boolean)
    .map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    });
  const route = resolveRoute(parts[0], parts.slice(1));
  if (route) return { name: parts[0], params: parts.slice(1), route };
  return { name: 'home', params: [], route: resolveRoute('home', []) };
}

/**
 * 定期設定から予定を作る・自動で実績にする（その日の1回目だけ実際に行う）【STEP 4】
 * アプリを開いたまま日付が変わった場合も、次に画面を切り替えたときに行う。
 */
async function runRecurringTasks() {
  try {
    const result = await runDailyRecurringTasks();
    if (result?.completed) showToast(`🔁 定期設定から${result.completed}件を自動で実績にしました`);
    if (result?.failed) {
      showToast(`自動で実績にできなかった予定が${result.failed}件あります（予定日超過として表示しています）`, { type: 'error' });
    }
  } catch (error) {
    console.error(error);
    showToast(`定期設定の予定を作れませんでした：${error.message}`, { type: 'error' });
  }
}

/** 今のURLに合った画面を表示する */
async function render() {
  const token = ++renderToken;
  expireCarried(); // 前の画面へ引き継いだ内容が、受け取られずに残っていたら捨てる
  await runRecurringTasks(); // 今日の分が済んでいれば、すぐに終わる
  const { name, params, route } = parseRoute();

  // 前の画面の後片付け
  leaveHandlers.forEach((fn) => {
    try {
      fn();
    } catch (error) {
      console.error(error);
    }
  });
  leaveHandlers = [];
  closeAllDialogs();

  // 各画面に渡す道具
  const ctx = {
    name,
    params,
    /** 前の画面に戻る（前の画面がなければ fallback の画面へ） */
    goBack(fallback = '#/home') {
      if (currentDepth > 0) history.back();
      else replaceRoute(fallback);
    },
    /** 今の画面を別の画面に置き換える */
    replace: replaceRoute,
    /** 画面を離れるときに実行する処理を登録する */
    onLeave(fn) {
      if (token === renderToken) leaveHandlers.push(fn);
      else fn();
    },
  };

  const view = document.createElement('div');
  view.className = `view view-${name}`;
  let afterMount = null;
  try {
    afterMount = await route.render(view, ctx);
  } catch (error) {
    console.error(error);
    view.innerHTML = errorTemplate('画面を表示できませんでした', error);
  }

  // 表示の準備中に別の画面へ移動していたら、この表示は使わない
  if (token !== renderToken) return;

  document.body.classList.toggle('is-fullscreen', Boolean(route.fullscreen));
  tabbarEl.querySelectorAll('[data-tab]').forEach((link) => {
    const active = link.dataset.tab === route.tab;
    link.classList.toggle('is-active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });

  appEl.replaceChildren(view);

  // 入力画面から戻ってきたときは、元のスクロール位置に戻す
  const restoreY = lastRouteWasFullscreen && !route.fullscreen ? scrollPositions.get(location.hash) || 0 : 0;
  window.scrollTo(0, restoreY);
  lastRouteWasFullscreen = Boolean(route.fullscreen);

  if (typeof afterMount === 'function') afterMount();
}

function errorTemplate(title, error, hint = 'ページを再読み込みして、もう一度お試しください。') {
  return `
    <div class="error-box card">
      <h2>${escapeHTML(title)}</h2>
      <p>${escapeHTML(hint)}</p>
      <details>
        <summary>詳しい情報</summary>
        <pre>${escapeHTML(error?.message || String(error))}</pre>
      </details>
      <button type="button" class="btn btn-primary" data-action="reload">再読み込み</button>
    </div>`;
}

appEl.addEventListener('click', (event) => {
  if (event.target.closest('[data-action="reload"]')) location.reload();
});

// 予期しないエラーが起きたら、画面下にお知らせする
window.addEventListener('unhandledrejection', (event) => {
  console.error(event.reason);
  showToast(`エラーが発生しました：${event.reason?.message || event.reason}`, { type: 'error' });
});
window.addEventListener('error', (event) => {
  console.error(event.error || event.message);
  showToast(`エラーが発生しました：${event.message}`, { type: 'error' });
});

/** アプリの起動 */
async function start() {
  try {
    await openDB();
    await ensureDefaultCategories();
    await loadCategories();
    await loadAssets();
    await ensureDefaultLabels(); // 予定のラベル：初めて開いたときだけ、最初のラベルを用意する【STEP 7】
    await Promise.all([loadCards(), loadJobs(), loadRecurrings(), loadDictionary(), loadLabels(), loadBudgets(), loadGoals(), loadWeekStart()]);
  } catch (error) {
    console.error(error);
    appEl.innerHTML = errorTemplate(
      'データを読み込めませんでした',
      error,
      'プライベートブラウズ（シークレットモード）では正しく動かないことがあります。通常のウィンドウで開き直してください。',
    );
    return;
  }

  requestPersistentStorage(); // 結果は待たない

  // 復元したあとの再読み込みなら、結果をお知らせする【STEP 9-1】
  const restoredMessage = takeRestoreMessage();
  if (restoredMessage) showToast(restoredMessage);
  // ほかのタブで復元したら、このタブも読み直す（古い内容のまま保存して、復元したデータを上書きしないように）
  listenForRestore(() => location.reload());

  // スマホでアプリに戻ってきたとき、日付が変わっていれば定期設定の予定を作る（入力中の画面はそのまま）
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') runRecurringTasks();
  });

  // 「支出」「収入」「振替」「投資」や下の「＋」を押したとき、カレンダーで選んでいる日付を入力画面へ引き継ぐ
  document.addEventListener('click', (event) => {
    const link = event.target.closest?.('a[href]');
    if (!link || !NEW_RECORD_LINKS.has(link.getAttribute('href'))) return;
    const date = recordDateOnScreen();
    if (date) carryOver({ date });
  });

  window.addEventListener('hashchange', (event) => {
    try {
      scrollPositions.set(new URL(event.oldURL).hash, window.scrollY);
    } catch {
      /* 記録できなくても問題ない */
    }
    syncHistoryDepth();
    render();
  });

  if (!location.hash) history.replaceState(history.state, '', '#/home');
  if (!history.state || typeof history.state.depth !== 'number') history.replaceState({ depth: 0 }, '');
  currentDepth = history.state.depth;
  render();

  // オフライン対応の準備（https か localhost のときだけ。画面の表示を待たせない）【STEP 9-3】
  registerServiceWorker();
}

start();
