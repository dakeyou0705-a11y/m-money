// =============================================================
// goal-split.js : 貯金を目標ごとに分ける画面【STEP 11-2】
//
// ・#/split                       … まとめ（分けられるお金・目標ごとの金額・まだ分けていないお金・動かした記録）
// ・#/split/<in|out|move>[/<ID>]  … 入れる・出す・移す（ID は、最初に選んでおく目標）
//
// ・動かすのはアプリの中の印だけです。銀行のお金・残高・収支・カレンダーは変わりません（計算と保存は ../goalmoney.js）。
// =============================================================

import { loadAssetOverview } from '../balances.js';
import { MOVE_KINDS, deleteMove, getGoalMoves, isSplitGoal, saveMove, savingsTotal, splitAmountOf, splitSummary } from '../goalmoney.js';
import { findGoal, getGoals, goalProgress } from '../goals.js';
import { confirmDialog, showToast } from '../ui.js';
import { createId, escapeHTML, formatAmountInput, formatDateLabel, formatYen, parseAmountInput, todayString } from '../utils.js';
import { goalBarHTML } from './budget.js';
import { detailNavHTML } from './components.js';
import { setupAmountPad, syncPad } from './amount-pad.js';
import { amountCardHTML, createErrorHelpers, formNavHTML, formSnapshot, guardUnsavedChanges, preventEnterSubmit, setBusy } from './form-common.js';

const HISTORY_COUNT = 20; // 最初に表示する記録の数
const FREE_NAME = 'まだ分けていないお金';
const splitGoals = () => getGoals().filter(isSplitGoal);
const percentText = (ratio) => `${Math.floor(Math.max(0, ratio) * 100)}%`;

/** 入れる・出す・移す のボタン（goalId：最初に選んでおく目標） */
export function moveButtonsHTML(goalId = '') {
  const suffix = goalId ? `/${encodeURIComponent(goalId)}` : '';
  // 「移す」は、分ける目標が2つ以上あるときだけ
  const kinds = MOVE_KINDS.filter((k) => k.id !== 'move' || splitGoals().length > 1);
  return `
    <div class="button-row ${kinds.length === 3 ? 'three' : ''} split-actions">
      ${kinds.map((k) => `<a class="btn ${k.id === 'in' ? 'btn-primary' : 'btn-secondary'} btn-small" href="#/split/${k.id}${suffix}">${k.label}</a>`).join('')}
    </div>`;
}

/** 分けた合計のほうが、貯金額より多いときのお知らせ */
export function overAlertHTML(split) {
  if (!split?.over) return '';
  return `<p class="split-alert">⚠️ 分けた合計が、今の貯金額より <strong>${formatYen(split.over)}</strong> 多くなっています。使った分を、どれかの目標から「出す」で減らしてください。</p>`;
}

/* =============================================================
 * まとめ  #/split
 * ============================================================= */

export async function renderGoalSplit(root, ctx) {
  const today = todayString();
  const assets = await loadAssetOverview();
  let showAll = false;

  function render() {
    const goals = splitGoals();
    const others = getGoals().filter((g) => !isSplitGoal(g));
    const split = splitSummary(getGoals(), assets);
    root.innerHTML = `
      ${detailNavHTML({ backLabel: '戻る' })}
      <header class="large-header">
        <h1>貯金を分ける</h1>
      </header>
      ${goals.length ? summaryHTML(split) + goalsHTML(goals) : emptyHTML()}
      ${othersHTML(others, goals.length)}
      ${goals.length ? historyHTML() : ''}`;
  }

  function summaryHTML(split) {
    return `
      <section class="card summary-card split-card" aria-label="${FREE_NAME}">
        <p class="summary-title">${FREE_NAME}</p>
        <p class="summary-balance">${formatYen(split.free)}</p>
        <div class="info-row"><span>今の貯金額<small class="label-note">（現金・銀行・電子マネーなど）</small></span><strong>${formatYen(split.total)}</strong></div>
        <div class="info-row"><span>目標に分けた合計</span><strong>${formatYen(split.assigned)}</strong></div>
        ${overAlertHTML(split)}
      </section>
      ${moveButtonsHTML()}
      <p class="list-caption">分けるのは、アプリの中の印だけです。銀行のお金は動かず、残高・収支も変わりません。投資は含みません。</p>`;
  }

  function goalsHTML(goals) {
    return `
      <section aria-labelledby="split-goals">
        <div class="section-head"><h2 id="split-goals">目標ごとの金額</h2></div>
        <ul class="list card goal-list">
          ${goals
            .map((g) => {
              const p = goalProgress(g, assets, today);
              const status = p.achieved ? '🎉 達成' : g.monthly ? `毎月 ${formatYen(g.monthly)}` : '';
              return `
                <li>
                  <a class="row goal-row" href="#/goal/${encodeURIComponent(g.id)}">
                    <span class="row-main">
                      <span class="goal-row-top"><span class="row-title">${escapeHTML(g.name)}</span><span class="split-amount">${formatYen(p.current)}</span></span>
                      ${goalBarHTML(p, g.name)}
                      <span class="row-sub">目標 ${formatYen(g.target)}・${percentText(p.rate)}${status ? `・${escapeHTML(status)}` : ''}</span>
                    </span>
                  </a>
                </li>`;
            })
            .join('')}
          <li><a class="row add-row" href="#/goal/new"><span class="add-plus" aria-hidden="true">＋</span>貯金目標を追加</a></li>
        </ul>
      </section>`;
  }

  function emptyHTML() {
    return `
      <div class="empty card">
        <div class="empty-icon" aria-hidden="true">🐷</div>
        <p class="empty-title">貯金を分ける目標がまだありません</p>
        <p class="empty-message">「旅行」「パソコン」などの目標を作ると、今の貯金（${formatYen(savingsTotal(assets))}）を目標ごとに分けられます。銀行のお金は動きません。</p>
        <a class="btn btn-primary btn-inline" href="#/goal/new">貯金目標を追加する</a>
      </div>`;
  }

  /** 口座の残高で数える目標（今までの目標） */
  function othersHTML(others, hasSplit) {
    if (!others.length) return '';
    return `
      <section aria-labelledby="split-others">
        <div class="section-head"><h2 id="split-others">口座の残高で数えている目標</h2></div>
        <ul class="list card">
          ${others.map((g) => `<li><a class="row" href="#/goal/${encodeURIComponent(g.id)}/edit"><span class="row-main"><span class="row-title">${escapeHTML(g.name)}</span><span class="row-sub">押すと、数え方を変えられます</span></span></a></li>`).join('')}
        </ul>
        <p class="list-caption">選んだ口座の残高を、そのまま貯金額として数える目標です。${hasSplit ? '上の「分けた合計」には入っていないので、同じお金を重ねて数えることがあります。' : ''}編集画面で「分けた金額で数える」に変えると、ここで分けられます。</p>
      </section>`;
  }

  function historyHTML() {
    const moves = [...getGoalMoves()].reverse();
    if (!moves.length) return '<p class="list-caption">まだ1回も分けていません。「入れる」から始めてください。</p>';
    const shown = showAll ? moves : moves.slice(0, HISTORY_COUNT);
    return `
      <section aria-labelledby="split-history">
        <div class="section-head"><h2 id="split-history">動かした記録</h2></div>
        <ul class="list card split-history">
          ${shown
            .map((m) => {
              const { title, kind } = describeMove(m);
              const sign = kind === 'in' ? 1 : kind === 'out' ? -1 : 0;
              return `
                <li class="split-move">
                  <span class="row-main">
                    <span class="row-title">${escapeHTML(title)}</span>
                    <span class="row-sub">${escapeHTML(formatDateLabel(m.date, { withYear: m.date.slice(0, 4) !== today.slice(0, 4) }))}</span>
                  </span>
                  <span class="row-amount ${sign > 0 ? 'is-income' : sign < 0 ? 'is-expense' : ''}">${formatYen(m.amount * (sign || 1), { sign: sign !== 0 })}</span>
                  <button type="button" class="mini-btn" data-undo="${escapeHTML(m.id)}" aria-label="${escapeHTML(`「${title}」${formatYen(m.amount)}を取り消す`)}">取り消す</button>
                </li>`;
            })
            .join('')}
        </ul>
        ${shown.length < moves.length ? `<button type="button" class="btn btn-secondary btn-small split-more" data-action="show-all">すべて表示（${moves.length}件）</button>` : ''}
      </section>`;
  }

  let busy = false;
  root.addEventListener('click', async (event) => {
    if (event.target.closest('[data-action="back"]')) {
      ctx.goBack('#/budget');
      return;
    }
    if (event.target.closest('[data-action="show-all"]')) {
      showAll = true;
      render();
      return;
    }
    const undo = event.target.closest('[data-undo]');
    if (!undo || busy) return;
    const move = getGoalMoves().find((m) => m.id === undo.dataset.undo);
    if (!move) return;
    busy = true;
    try {
      const ok = await confirmDialog({
        title: 'この記録を取り消しますか？',
        message: `${describeMove(move).title}：${formatYen(move.amount)}\n分けた金額が、動かす前に戻ります。銀行のお金・残高は変わりません。`,
        confirmText: '取り消す',
        cancelText: 'やめる',
        danger: true,
      });
      if (!ok) return;
      await deleteMove(move.id);
      showToast('記録を取り消しました');
      render();
    } catch (error) {
      console.error(error);
      showToast(error.message, { type: 'error' });
    } finally {
      busy = false;
    }
  });

  render();
}

/** 記録1件の説明 */
function describeMove(move) {
  const name = (id) => `「${findGoal(id)?.name || '削除された目標'}」`;
  if (move.fromGoalId && move.toGoalId) return { kind: 'move', title: `${name(move.fromGoalId)}から${name(move.toGoalId)}へ` };
  return move.toGoalId ? { kind: 'in', title: `${name(move.toGoalId)}に入れた` } : { kind: 'out', title: `${name(move.fromGoalId)}から出した` };
}

/* =============================================================
 * 入れる・出す・移す  #/split/<in|out|move>[/<ID>]
 * ============================================================= */

export async function renderSplitMove(root, ctx) {
  const goals = splitGoals();
  if (!goals.length) {
    ctx.replace('#/split');
    return;
  }
  const split = splitSummary(getGoals(), await loadAssetOverview());
  const kinds = MOVE_KINDS.filter((k) => k.id !== 'move' || goals.length > 1);
  const moveId = createId(); // この画面から保存するのは1回だけ（ボタンを連打しても、同じ番号なので増えない）
  let kind = kinds.some((k) => k.id === ctx.params[0]) ? ctx.params[0] : 'in';
  let saving = false;
  const first = goals.some((g) => g.id === ctx.params[1]) ? ctx.params[1] : goals[0].id;
  const second = goals.find((g) => g.id !== first)?.id || '';

  const options = goals.map((g) => `<option value="${escapeHTML(g.id)}">${escapeHTML(g.name)}（${formatYen(splitAmountOf(g.id))}）</option>`).join('');
  root.innerHTML = `
    <form class="tx-form split-form" novalidate>
      ${formNavHTML('貯金を分ける')}
      <div class="segmented" role="group" aria-label="動かし方">
        ${kinds.map((k) => `<button type="button" data-kind="${k.id}">${k.label}</button>`).join('')}
      </div>
      ${amountCardHTML()}
      <div class="split-quick" data-role="quick"></div>
      <div class="card form-group">
        <div class="form-item" data-field="from">
          <div class="form-row"><label for="sp-from">どこから</label><select id="sp-from" data-focus-for="from">${options}</select><span class="split-free" data-role="from-free">${FREE_NAME}</span></div>
          <p class="field-error" data-error-for="from" aria-live="polite"></p>
        </div>
        <div class="form-item" data-field="to">
          <div class="form-row"><label for="sp-to">どこへ</label><select id="sp-to" data-focus-for="to">${options}</select><span class="split-free" data-role="to-free">${FREE_NAME}</span></div>
          <p class="field-error" data-error-for="to" aria-live="polite"></p>
        </div>
      </div>
      <div class="card note-card split-preview" data-role="preview" aria-live="polite"></div>
      <p class="hint">動かすのは、アプリの中の印だけです。銀行のお金・残高・収支は変わりません。</p>
      <div class="form-actions"><button type="submit" class="btn btn-primary"></button></div>
    </form>`;

  const form = root.querySelector('form');
  const $ = (selector) => form.querySelector(selector);
  const els = { amount: $('#f-amount'), from: $('#sp-from'), to: $('#sp-to'), quick: $('[data-role="quick"]'), preview: $('[data-role="preview"]'), submit: $('.form-actions [type="submit"]') };
  const errorsUI = createErrorHelpers(form);
  els.from.value = first;
  els.to.value = kind === 'move' ? second : first;

  const amountOf = (id) => splitAmountOf(id);
  /** 動かせる金額の上限 */
  const limit = () => (kind === 'in' ? split.free : amountOf(els.from.value));

  let shownQuick = null; // 今出している「毎月の額」などのボタン
  function update() {
    form.querySelectorAll('[data-kind]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.kind === kind)));
    els.from.hidden = kind === 'in';
    $('[data-role="from-free"]').hidden = kind !== 'in';
    els.to.hidden = kind === 'out';
    $('[data-role="to-free"]').hidden = kind !== 'out';
    els.submit.textContent = MOVE_KINDS.find((k) => k.id === kind).label;

    const max = limit();
    const goal = kind === 'in' ? findGoal(els.to.value) : null;
    const quick = [
      goal?.monthly && goal.monthly <= max ? { amount: goal.monthly, label: `毎月の額 ${formatYen(goal.monthly)}` } : null,
      goal && goal.target > amountOf(goal.id) && goal.target - amountOf(goal.id) < max ? { amount: goal.target - amountOf(goal.id), label: `目標まで ${formatYen(goal.target - amountOf(goal.id))}` } : null,
      max > 0 ? { amount: max, label: `全部 ${formatYen(max)}` } : null,
    ].filter(Boolean);
    const quickHTML = quick.length
      ? quick.map((x) => `<button type="button" class="mini-btn" data-amount="${x.amount}">${x.label}</button>`).join('')
      : `<p class="list-caption">${kind === 'in' ? `${FREE_NAME}がありません。残高を記録するか、ほかの目標から出してください。` : 'この目標には、まだお金を入れていません。'}</p>`;
    if (quickHTML !== shownQuick) els.quick.innerHTML = shownQuick = quickHTML; // 同じ内容なら作り直さない（押している途中のボタンが消えないように）

    // 動かす前と後の金額
    const amount = Number(parseAmountInput(els.amount.value)) || 0;
    const rows = [];
    const add = (name, before, change) => rows.push(`<div class="info-row"><span>${escapeHTML(name)}</span><span>${formatYen(before)} → <strong class="${before + change < 0 ? 'is-expense' : ''}">${formatYen(before + change)}</strong></span></div>`);
    if (kind === 'in') add(FREE_NAME, split.free, -amount);
    else add(findGoal(els.from.value).name, amountOf(els.from.value), -amount);
    if (kind === 'out') {
      // 分けた合計のほうが多いときは、足りない分を埋めてから増える
      add(FREE_NAME, split.free, Math.max(0, amount - split.over));
    } else if (kind !== 'move' || els.from.value !== els.to.value) add(findGoal(els.to.value).name, amountOf(els.to.value), amount);
    els.preview.innerHTML = rows.join('');
  }
  update();

  const snapshot = () => formSnapshot(form, [kind]);
  const initial = snapshot();
  guardUnsavedChanges(ctx, form, () => !saving && snapshot() !== initial);
  preventEnterSubmit(form);
  setupAmountPad(els.amount, {
    form,
    onChange: () => {
      errorsUI.clear('amount');
      update();
    },
  });
  form.addEventListener('change', () => {
    errorsUI.clearAll();
    update();
  });
  form.addEventListener('click', (event) => {
    const kindBtn = event.target.closest('[data-kind]');
    const quick = event.target.closest('[data-amount]');
    if (kindBtn && kindBtn.dataset.kind !== kind) {
      // 今まで選んでいた目標を、切り替えたあとの欄にも引き継ぐ
      const current = kind === 'in' ? els.to.value : els.from.value;
      kind = kindBtn.dataset.kind;
      if (kind === 'in') els.to.value = current;
      else els.from.value = current;
      if (kind === 'move' && els.to.value === current) els.to.value = goals.find((g) => g.id !== current).id;
      errorsUI.clearAll();
      update();
    } else if (quick) {
      els.amount.value = formatAmountInput(quick.dataset.amount);
      syncPad(els.amount);
      errorsUI.clear('amount');
      update();
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return; // 二重保存の防止
    errorsUI.clearAll();
    const amount = parseAmountInput(els.amount.value);
    saving = true;
    setBusy(form, true);
    try {
      await saveMove({ id: moveId, kind, fromGoalId: els.from.value, toGoalId: els.to.value, amount: Number.isNaN(amount) ? '' : amount });
      showToast({ in: '目標に入れました', out: '目標から出しました', move: '別の目標へ移しました' }[kind]);
      ctx.goBack('#/split');
    } catch (error) {
      saving = false;
      setBusy(form, false);
      if (error.fieldErrors) {
        errorsUI.show(error.fieldErrors);
        showToast('入力内容を確認してください', { type: 'error' });
      } else {
        console.error(error);
        showToast(`保存できませんでした：${error.message}`, { type: 'error' });
      }
    }
  });
}
