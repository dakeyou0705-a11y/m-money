// =============================================================
// holding-form.js : 投資商品（投資信託・株式など）の登録・編集・削除の画面
//
// ・#/holding/new                … 新規登録
// ・#/holding/new/<証券口座ID>     … 証券口座を選んだ状態で新規登録
// ・#/holding/<ID>/edit           … 編集・削除
// =============================================================

import {
  HOLDING_TYPES,
  NISA_TYPES,
  createHolding,
  deleteHolding,
  findAccount,
  findHolding,
  findHoldingRecurringUsage,
  findHoldingUsage,
  getAccounts,
  updateHolding,
} from '../assets.js';
import { alertDialog, confirmDialog, showToast } from '../ui.js';
import { escapeHTML, formatAmountInput, parseAmountInput, parseQuantityInput, todayString } from '../utils.js';
import { emptyState } from './components.js';
import { setupAmountPad, setupNumberPad } from './amount-pad.js';
import {
  accountOptionsHTML,
  createErrorHelpers,
  formNavHTML,
  formSnapshot,
  guardUnsavedChanges,
  preventEnterSubmit,
  setBusy,
} from './form-common.js';

export async function renderHoldingForm(root, ctx) {
  const isEdit = ctx.params[0] !== 'new';
  const existing = isEdit ? findHolding(ctx.params[0]) : null;
  if (isEdit && !existing) {
    ctx.replace('#/assets');
    return;
  }

  const hasSecurities = getAccounts().some((a) => a.kind === 'securities' && (!a.archived || a.id === existing?.accountId));
  if (!hasSecurities) {
    root.innerHTML = `
      <header class="nav-bar">
        <button type="button" class="nav-btn" data-action="cancel">キャンセル</button>
        <h1 class="nav-title">投資商品を追加</h1>
        <span></span>
      </header>
      ${emptyState({
        icon: '📈',
        title: '先に証券口座を登録してください',
        message: '投資商品は、証券口座ごとに管理します。',
        action: { href: '#/account/new/securities', label: '証券口座を登録する' },
      })}`;
    root.querySelector('[data-action="cancel"]').addEventListener('click', () => ctx.goBack());
    return;
  }

  const presetAccount = !isEdit && findAccount(ctx.params[1])?.kind === 'securities' ? ctx.params[1] : null;
  let saving = false;

  root.innerHTML = template({ isEdit });
  const form = root.querySelector('form');
  const els = {
    account: form.querySelector('#f-account'),
    name: form.querySelector('#f-name'),
    assetType: form.querySelector('#f-asset-type'),
    nisa: form.querySelector('#f-nisa'),
    monthly: form.querySelector('#f-monthly'),
    cost: form.querySelector('#f-cost'),
    valuation: form.querySelector('#f-valuation'),
    quantity: form.querySelector('#f-quantity'),
    date: form.querySelector('#f-date'),
    memo: form.querySelector('#f-memo'),
    archived: form.querySelector('#f-archived'),
  };
  const errorsUI = createErrorHelpers(form);

  const selectedAccount = existing?.accountId || presetAccount || '';
  els.account.innerHTML = accountOptionsHTML({ selectedId: selectedAccount, kinds: ['securities'] });
  if (selectedAccount) els.account.value = selectedAccount;
  els.name.value = existing?.name || '';
  els.assetType.value = existing?.assetType || 'fund';
  els.nisa.value = existing?.nisa || 'none';
  els.monthly.value = existing?.monthlyContribution ? formatAmountInput(String(existing.monthlyContribution)) : '';
  els.memo.value = existing?.memo || '';
  if (els.date) els.date.value = todayString();
  if (els.archived) els.archived.checked = Boolean(existing?.archived);

  const initialSnapshot = formSnapshot(form);
  const isDirty = () => !saving && formSnapshot(form) !== initialSnapshot;

  setupAmountPad(els.monthly, { form, onChange: () => errorsUI.clear('monthlyContribution') });
  if (els.cost) setupAmountPad(els.cost, { form, onChange: () => errorsUI.clear('cost') });
  if (els.valuation) setupAmountPad(els.valuation, { form, onChange: () => errorsUI.clear('valuation') });
  if (els.quantity) setupNumberPad(els.quantity, { form, kind: 'decimal' });
  els.quantity?.addEventListener('input', () => errorsUI.clear('quantity'));
  els.name.addEventListener('input', () => errorsUI.clear('name'));
  els.account.addEventListener('change', () => errorsUI.clear('accountId'));
  els.date?.addEventListener('input', () => errorsUI.clear('date'));
  preventEnterSubmit(form);
  guardUnsavedChanges(ctx, form, isDirty);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return;
    errorsUI.clearAll();

    const monthlyText = els.monthly.value.trim();
    const input = {
      accountId: els.account.value || null,
      name: els.name.value,
      assetType: els.assetType.value,
      nisa: els.nisa.value,
      monthlyContribution: monthlyText === '' ? null : parseAmountInput(monthlyText),
      memo: els.memo.value,
      archived: els.archived ? els.archived.checked : false,
    };

    saving = true;
    setBusy(form, true);
    try {
      if (isEdit) {
        await updateHolding(input, existing);
        showToast('変更を保存しました');
      } else {
        await createHolding(input, {
          cost: parseAmountInput(els.cost.value),
          valuation: parseAmountInput(els.valuation.value),
          quantity: parseQuantityInput(els.quantity.value),
          date: els.date.value,
        });
        showToast('登録しました');
      }
      ctx.goBack('#/assets');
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

  /** 購入・売却の記録がある商品・定期設定で使っている商品は削除できないことを伝える */
  const showInUseAlert = (count, recurrings = 0) =>
    count > 0
      ? alertDialog({
          title: 'この商品は削除できません',
          message: `購入・売却の記録が ${count}件 あるため、過去の記録を守るために削除できません。\n手放した商品は「使っていない商品にする」をオンにすると、選択肢から隠せます。`,
        })
      : alertDialog({
          title: 'この商品は削除できません',
          message: `定期設定（定期的な積立）${recurrings}件 で使われているため削除できません。\n先にメニューの「定期設定」で、その設定を削除するか、別の商品に変更してください。`,
        });

  form.querySelector('[data-action="delete"]')?.addEventListener('click', async () => {
    // 記録がある商品は、「削除しますか？」と聞く前に、削除できないことを伝える
    const [count, recurrings] = await Promise.all([findHoldingUsage(existing.id), findHoldingRecurringUsage(existing.id)]);
    if (count > 0 || recurrings > 0) {
      await showInUseAlert(count, recurrings);
      return;
    }
    const ok = await confirmDialog({
      title: `「${existing.name}」を削除しますか？`,
      message: '評価額の記録もすべて削除されます。削除すると元に戻せません。',
      confirmText: '削除',
      danger: true,
    });
    if (!ok) return;
    saving = true;
    setBusy(form, true);
    try {
      await deleteHolding(existing.id);
      showToast('削除しました');
      ctx.goBack('#/assets');
    } catch (error) {
      saving = false;
      setBusy(form, false);
      if (error.usage) {
        await showInUseAlert(error.usage.transactions, error.usage.recurrings);
      } else {
        showToast(`削除できませんでした：${error.message}`, { type: 'error' });
      }
    }
  });
}

function template({ isEdit }) {
  return `
    <form class="tx-form" novalidate>
      ${formNavHTML(isEdit ? '投資商品を編集' : '投資商品を追加')}

      <div class="card form-group">
        <div class="form-item" data-field="accountId">
          <div class="form-row">
            <label for="f-account">証券口座</label>
            <select id="f-account" data-focus-for="accountId"></select>
          </div>
          <p class="field-error" data-error-for="accountId" aria-live="polite"></p>
        </div>
        <div class="form-item" data-field="name">
          <div class="form-row">
            <label for="f-name">商品名</label>
            <input id="f-name" type="text" maxlength="50" placeholder="例：〇〇インデックスファンド" data-focus-for="name" enterkeyhint="next">
          </div>
          <p class="field-error" data-error-for="name" aria-live="polite"></p>
        </div>
        <div class="form-item">
          <div class="form-row">
            <label for="f-asset-type">商品の種類</label>
            <select id="f-asset-type">
              ${HOLDING_TYPES.map((t) => `<option value="${t.id}">${escapeHTML(t.label)}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="form-item">
          <div class="form-row">
            <label for="f-nisa">NISA区分</label>
            <select id="f-nisa">
              ${NISA_TYPES.map((t) => `<option value="${t.id}">${escapeHTML(t.label)}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="form-item" data-field="monthlyContribution">
          <div class="form-row">
            <label for="f-monthly">毎月の積立金額（任意）</label>
            <input id="f-monthly" type="text" inputmode="numeric" placeholder="¥0" maxlength="13" autocomplete="off" data-focus-for="monthlyContribution">
          </div>
          <p class="field-error" data-error-for="monthlyContribution" aria-live="polite"></p>
        </div>
      </div>

      ${
        isEdit
          ? ''
          : `
        <h2 class="group-heading">今の保有状況</h2>
        <div class="card form-group">
          <div class="form-item" data-field="cost">
            <div class="form-row">
              <label for="f-cost">取得金額（元本）</label>
              <input id="f-cost" type="text" inputmode="numeric" placeholder="¥0" maxlength="13" autocomplete="off" data-focus-for="cost">
            </div>
            <p class="field-error" data-error-for="cost" aria-live="polite"></p>
          </div>
          <div class="form-item" data-field="valuation">
            <div class="form-row">
              <label for="f-valuation">現在の評価額</label>
              <input id="f-valuation" type="text" inputmode="numeric" placeholder="¥0" maxlength="13" autocomplete="off" data-focus-for="valuation">
            </div>
            <p class="field-error" data-error-for="valuation" aria-live="polite"></p>
          </div>
          <div class="form-item" data-field="quantity">
            <div class="form-row">
              <label for="f-quantity">保有数量（任意）</label>
              <input id="f-quantity" type="text" inputmode="decimal" placeholder="口数・株数" maxlength="20" autocomplete="off" data-focus-for="quantity">
            </div>
            <p class="field-error" data-error-for="quantity" aria-live="polite"></p>
          </div>
          <div class="form-item" data-field="date">
            <div class="form-row">
              <label for="f-date">確認した日</label>
              <input id="f-date" type="date" required data-focus-for="date">
            </div>
            <p class="field-error" data-error-for="date" aria-live="polite"></p>
          </div>
        </div>
        <p class="hint">証券会社のアプリなどで、今の「取得金額（買った金額の合計）」と「評価額（今の価値）」を確認して入力してください。新しく買うときは 0円 のまま登録し、「投資を記録」で購入を記録してもかまいません。</p>`
      }

      <div class="card form-group">
        <div class="form-item">
          <div class="form-row is-column">
            <label for="f-memo">メモ</label>
            <textarea id="f-memo" rows="2" maxlength="1000" placeholder="自由にメモできます"></textarea>
          </div>
        </div>
      </div>

      ${
        isEdit
          ? `
        <div class="card form-group">
          <div class="form-item">
            <label class="form-row switch-row" for="f-archived">
              <span>使っていない商品にする<small>入力画面の選択肢に表示しなくなります（評価額は総資産に含めたままです）</small></span>
              <input id="f-archived" type="checkbox" class="switch">
            </label>
          </div>
        </div>
        <p class="hint">評価額を変えたいときは、商品の画面の「評価額を更新」を使ってください。</p>`
          : ''
      }

      <div class="form-actions">
        <button type="submit" class="btn btn-primary">${isEdit ? '変更を保存' : '登録する'}</button>
        ${isEdit ? '<button type="button" class="btn btn-destructive" data-action="delete">この商品を削除</button>' : ''}
      </div>
    </form>`;
}
