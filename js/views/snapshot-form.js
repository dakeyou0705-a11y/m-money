// =============================================================
// snapshot-form.js : 「残高を修正」「評価額を更新」の画面
//
// ・#/account/<ID>/adjust      … 口座の実際の残高を記録する
// ・#/holding/<ID>/valuation   … 投資商品の評価額を記録する
//
// どちらも収入・支出には計上しません（家計簿の収支は変わらず、資産の金額だけが変わります）。
// =============================================================

import { accountName, addAccountSnapshot, addHoldingSnapshot, findAccount, findHolding, listSnapshotsFor } from '../assets.js';
import { loadAssetOverview } from '../balances.js';
import { showToast } from '../ui.js';
import {
  escapeHTML,
  formatAmountInput,
  formatDateLabel,
  formatPercent,
  formatQuantity,
  formatYen,
  parseAmountInput,
  parseQuantityInput,
  todayString,
} from '../utils.js';
import { setupAmountPad, setupNumberPad } from './amount-pad.js';
import {
  amountCardHTML,
  createErrorHelpers,
  formNavHTML,
  formSnapshot,
  guardUnsavedChanges,
  preventEnterSubmit,
  setBusy,
} from './form-common.js';

export async function renderSnapshotForm(root, ctx) {
  const isAccount = ctx.name === 'account';
  const targetId = ctx.params[0];
  const target = isAccount ? findAccount(targetId) : findHolding(targetId);
  if (!target) {
    ctx.replace('#/assets');
    return;
  }

  const [overview, snapshots] = await Promise.all([loadAssetOverview(), listSnapshotsFor(targetId)]);
  const current = isAccount ? overview.accountById.get(targetId) : overview.holdingById.get(targetId);
  const latestDate = snapshots.reduce((max, s) => (s.date > max ? s.date : max), '');
  let saving = false;

  root.innerHTML = isAccount ? accountTemplate(target, current) : holdingTemplate(target, current);
  const form = root.querySelector('form');
  const els = {
    amount: form.querySelector('#f-amount'),
    cost: form.querySelector('#f-cost'),
    quantity: form.querySelector('#f-quantity'),
    date: form.querySelector('#f-date'),
    memo: form.querySelector('#f-memo'),
    diff: form.querySelector('[data-role="diff"]'),
    dateNote: form.querySelector('[data-role="date-note"]'),
  };
  const errorsUI = createErrorHelpers(form);

  // 今の計算上の値を最初に入れておく
  els.amount.value = formatAmountInput(String(Math.max(0, isAccount ? current.balance : current.valuation)));
  if (els.cost) els.cost.value = formatAmountInput(String(current.cost));
  if (els.quantity) els.quantity.value = current.quantity != null ? String(current.quantity) : '';
  els.date.value = todayString();

  const initialSnapshot = formSnapshot(form);
  const isDirty = () => !saving && formSnapshot(form) !== initialSnapshot;

  /** 差額・損益の表示 */
  function updateDiff() {
    const value = parseAmountInput(els.amount.value);
    if (!Number.isInteger(value)) {
      els.diff.textContent = '';
      return;
    }
    if (isAccount) {
      const diff = value - current.balance;
      els.diff.innerHTML =
        diff === 0
          ? 'アプリ上の残高と同じです。'
          : `アプリ上の残高との差：<strong class="${diff > 0 ? 'is-positive' : 'is-negative'}">${formatYen(diff, { sign: true })}</strong>（収入・支出には含めません）`;
    } else {
      const cost = parseAmountInput(els.cost.value);
      if (!Number.isInteger(cost)) {
        els.diff.textContent = '';
        return;
      }
      const gain = value - cost;
      els.diff.innerHTML = `評価損益：<strong class="${gain >= 0 ? 'is-positive' : 'is-negative'}">${formatYen(gain, { sign: true })}</strong>（${formatPercent(cost > 0 ? gain / cost : NaN)}）　前回からの変化：${formatYen(value - current.valuation, { sign: true })}`;
    }
  }

  /** 古い日付を選んだときの注意 */
  function updateDateNote() {
    const older = latestDate && els.date.value && els.date.value < latestDate;
    els.dateNote.hidden = !older;
    if (older) {
      els.dateNote.textContent = `${formatDateLabel(latestDate)}の記録の方が新しいため、この記録を保存しても今の${isAccount ? '残高' : '評価額'}は変わりません。`;
    }
  }

  setupAmountPad(els.amount, {
    form,
    onChange: () => {
      errorsUI.clear(isAccount ? 'balance' : 'valuation');
      updateDiff();
    },
  });

  // 最初に入っている金額は、タップしたときに全体を選択して、そのまま打ち直せるようにする
  let selectAllOnFocus = true;
  let justFocused = false;
  els.amount.addEventListener('focus', () => {
    if (!selectAllOnFocus) return;
    justFocused = true;
    setTimeout(() => els.amount.setSelectionRange(0, els.amount.value.length), 0);
    setTimeout(() => {
      justFocused = false;
    }, 400);
  });
  els.amount.addEventListener('mouseup', (event) => {
    if (justFocused) event.preventDefault(); // クリックした位置にカーソルが移って選択が外れるのを防ぐ
  });
  els.amount.addEventListener('input', () => {
    selectAllOnFocus = false;
  });
  if (els.cost) {
    setupAmountPad(els.cost, {
      form,
      onChange: () => {
        errorsUI.clear('cost');
        updateDiff();
      },
    });
  }
  if (els.quantity) setupNumberPad(els.quantity, { form, kind: 'decimal' });
  els.quantity?.addEventListener('input', () => errorsUI.clear('quantity'));
  els.date.addEventListener('input', () => {
    errorsUI.clear('date');
    updateDateNote();
  });
  preventEnterSubmit(form);
  guardUnsavedChanges(ctx, form, isDirty);
  updateDiff();
  updateDateNote();

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return;
    errorsUI.clearAll();
    saving = true;
    setBusy(form, true);
    try {
      if (isAccount) {
        await addAccountSnapshot({
          accountId: targetId,
          balance: parseAmountInput(els.amount.value),
          date: els.date.value,
          memo: els.memo.value,
        });
        showToast('残高を記録しました');
      } else {
        await addHoldingSnapshot({
          holdingId: targetId,
          valuation: parseAmountInput(els.amount.value),
          cost: parseAmountInput(els.cost.value),
          quantity: parseQuantityInput(els.quantity.value),
          date: els.date.value,
          memo: els.memo.value,
        });
        showToast('評価額を記録しました');
      }
      ctx.goBack(isAccount ? `#/account/${targetId}` : `#/holding/${targetId}`);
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

  return () => {
    if (window.matchMedia('(hover: hover) and (pointer: fine)').matches) els.amount.select();
  };
}

function commonTail() {
  return `
      <div class="card form-group">
        <div class="form-item" data-field="date">
          <div class="form-row">
            <label for="f-date">確認した日</label>
            <input id="f-date" type="date" required data-focus-for="date">
          </div>
          <p class="field-error" data-error-for="date" aria-live="polite"></p>
        </div>
        <div class="form-item">
          <div class="form-row is-column">
            <label for="f-memo">メモ</label>
            <textarea id="f-memo" rows="2" maxlength="1000" placeholder="例：通帳アプリで確認"></textarea>
          </div>
        </div>
      </div>
      <p class="hint is-warning" data-role="date-note" hidden></p>
      <div class="form-actions">
        <button type="submit" class="btn btn-primary">記録する</button>
      </div>`;
}

function accountTemplate(account, current) {
  return `
    <form class="tx-form" novalidate>
      ${formNavHTML('残高を修正', '記録')}
      <p class="status-text">${escapeHTML(accountName(account))}：アプリ上の残高 <strong>${formatYen(current.balance)}</strong></p>
      ${amountCardHTML({ label: '実際の残高', field: 'balance' })}
      <p class="status-text" data-role="diff"></p>
      ${commonTail()}
      <p class="hint">通帳・アプリ・財布の中身などで確認した「実際の残高」を記録します。差額は収入・支出には含めず、残高だけを合わせます。この日より後に記録した取引は、この残高から増減します。</p>
    </form>`;
}

function holdingTemplate(holding, current) {
  return `
    <form class="tx-form" novalidate>
      ${formNavHTML('評価額を更新', '記録')}
      <p class="status-text">${escapeHTML(holding.name)}：前回の評価額 <strong>${formatYen(current.valuation)}</strong>（保有数量 ${formatQuantity(current.quantity)}）</p>
      ${amountCardHTML({ label: '現在の評価額', field: 'valuation' })}
      <div class="card form-group">
        <div class="form-item" data-field="cost">
          <div class="form-row">
            <label for="f-cost">取得金額（元本）</label>
            <input id="f-cost" type="text" inputmode="numeric" maxlength="13" autocomplete="off" data-focus-for="cost">
          </div>
          <p class="field-error" data-error-for="cost" aria-live="polite"></p>
        </div>
        <div class="form-item" data-field="quantity">
          <div class="form-row">
            <label for="f-quantity">保有数量（任意）</label>
            <input id="f-quantity" type="text" inputmode="decimal" placeholder="口数・株数" maxlength="20" autocomplete="off" data-focus-for="quantity">
          </div>
          <p class="field-error" data-error-for="quantity" aria-live="polite"></p>
        </div>
      </div>
      <p class="status-text" data-role="diff"></p>
      ${commonTail()}
      <p class="hint">評価額の値上がり・値下がりは、給料などの収入・支出には含めません。投資資産の金額だけが変わります。</p>
    </form>`;
}
