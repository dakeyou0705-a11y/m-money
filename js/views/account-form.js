// =============================================================
// account-form.js : 口座・資産の登録・編集・削除の画面
//
// ・#/account/new/<種類>   … 新規登録（種類：cash / bank / securities / emoney / prepaid / other）
// ・#/account/<ID>/edit    … 編集・削除
// =============================================================

import {
  ACCOUNT_KINDS,
  BANK_ACCOUNT_TYPES,
  accountName,
  createAccount,
  deleteAccount,
  findAccount,
  findAccountUsage,
  updateAccount,
} from '../assets.js';
import { alertDialog, confirmDialog, showToast } from '../ui.js';
import { escapeHTML, parseAmountInput, todayString } from '../utils.js';
import { iconBadge } from './components.js';
import { setupAmountPad } from './amount-pad.js';
import {
  amountCardHTML,
  createErrorHelpers,
  formNavHTML,
  formSnapshot,
  guardUnsavedChanges,
  preventEnterSubmit,
  setBusy,
} from './form-common.js';

/** 種類ごとの入力欄の見出しと例 */
const KIND_TEXTS = {
  cash: { nameLabel: '名前', namePlaceholder: '例：財布' },
  bank: { institutionLabel: '銀行名', institutionPlaceholder: '例：〇〇銀行', nameLabel: '口座名（任意）', namePlaceholder: '例：生活費用' },
  securities: {
    institutionLabel: '証券会社',
    institutionPlaceholder: '例：〇〇証券',
    nameLabel: '口座名（任意）',
    namePlaceholder: '例：特定口座、NISA口座',
  },
  emoney: { nameLabel: '名前', namePlaceholder: '例：PayPay、交通系ICカード' },
  prepaid: { nameLabel: '名前', namePlaceholder: '例：図書カード、ギフトカード' },
  other: { nameLabel: '名前', namePlaceholder: '例：貸しているお金' },
};

const CASH_PRESETS = ['財布', '自宅保管', 'その他の現金'];

export async function renderAccountForm(root, ctx) {
  const isEdit = ctx.params[0] !== 'new';
  const existing = isEdit ? findAccount(ctx.params[0]) : null;
  if (isEdit && !existing) {
    ctx.replace('#/assets');
    return;
  }

  let kind = existing?.kind || (ACCOUNT_KINDS.some((k) => k.id === ctx.params[1]) ? ctx.params[1] : 'cash');
  let saving = false;

  root.innerHTML = template({ isEdit, existing });
  const form = root.querySelector('form');
  const els = {
    kinds: form.querySelector('[data-role="kinds"]'),
    institution: form.querySelector('#f-institution'),
    institutionLabel: form.querySelector('[data-role="institution-label"]'),
    name: form.querySelector('#f-name'),
    nameLabel: form.querySelector('[data-role="name-label"]'),
    presets: form.querySelector('[data-role="presets"]'),
    branch: form.querySelector('#f-branch'),
    accountType: form.querySelector('#f-account-type'),
    balance: form.querySelector('#f-amount'),
    date: form.querySelector('#f-date'),
    memo: form.querySelector('#f-memo'),
    archived: form.querySelector('#f-archived'),
  };
  const errorsUI = createErrorHelpers(form);

  // ---------- 初期値 ----------
  els.institution.value = existing?.institution || '';
  els.name.value = existing?.name || '';
  els.branch.value = existing?.branch || '';
  els.accountType.value = existing?.accountType || 'ordinary';
  els.memo.value = existing?.memo || '';
  if (els.date) els.date.value = todayString();
  if (els.archived) els.archived.checked = Boolean(existing?.archived);
  applyKind();

  const initialSnapshot = snapshot();
  const isDirty = () => !saving && snapshot() !== initialSnapshot;

  /** 種類に合わせて、表示する入力欄を切り替える */
  function applyKind() {
    els.kinds.querySelectorAll('[data-kind]').forEach((btn) => {
      const selected = btn.dataset.kind === kind;
      btn.classList.toggle('is-selected', selected);
      btn.setAttribute('aria-pressed', String(selected));
    });
    form.querySelectorAll('[data-show-for]').forEach((el) => {
      el.hidden = !el.dataset.showFor.split(' ').includes(kind);
    });
    const texts = KIND_TEXTS[kind];
    if (texts.institutionLabel) {
      els.institutionLabel.textContent = texts.institutionLabel;
      els.institution.placeholder = texts.institutionPlaceholder;
    }
    els.nameLabel.textContent = texts.nameLabel;
    els.name.placeholder = texts.namePlaceholder;
  }

  // ---------- 操作への反応 ----------

  els.kinds.addEventListener('click', (event) => {
    const next = event.target.closest('[data-kind]')?.dataset.kind;
    if (!next || next === kind) return;
    kind = next;
    errorsUI.clearAll();
    applyKind();
  });

  els.presets.addEventListener('click', (event) => {
    const value = event.target.closest('[data-preset]')?.dataset.preset;
    if (!value) return;
    els.name.value = value;
    errorsUI.clear('name');
  });

  els.institution.addEventListener('input', () => errorsUI.clear('institution'));
  els.name.addEventListener('input', () => errorsUI.clear('name'));
  els.date?.addEventListener('input', () => errorsUI.clear('date'));
  if (els.balance) setupAmountPad(els.balance, { form, onChange: () => errorsUI.clear('balance') });
  preventEnterSubmit(form);
  guardUnsavedChanges(ctx, form, isDirty);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return;
    errorsUI.clearAll();

    const input = {
      kind,
      institution: els.institution.value,
      name: els.name.value,
      branch: els.branch.value,
      accountType: els.accountType.value,
      memo: els.memo.value,
      archived: els.archived ? els.archived.checked : false,
    };

    saving = true;
    setBusy(form, true);
    try {
      if (isEdit) {
        await updateAccount(input, existing);
        showToast('変更を保存しました');
      } else {
        // 残高が空欄なら 0円 として扱う
        const balance = els.balance.value.trim() === '' ? 0 : parseAmountInput(els.balance.value);
        await createAccount(input, { balance, date: els.date.value });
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

  /** 使われている口座は削除できないことを伝える */
  const showInUseAlert = (usage) => {
    const parts = [];
    if (usage.transactions) parts.push(`取引 ${usage.transactions}件`);
    if (usage.holdings) parts.push(`投資商品 ${usage.holdings}件`);
    if (usage.settings) parts.push(`カード・バイト先・定期設定 ${usage.settings}件`);
    return alertDialog({
      title: 'この口座は削除できません',
      message: `${parts.join('・')}で使われているため、過去の記録を守るために削除できません。\n使わなくなった口座は「使っていない口座にする」をオンにすると、入力画面の選択肢から隠せます。`,
    });
  };

  form.querySelector('[data-action="delete"]')?.addEventListener('click', async () => {
    // 使われている口座は、「削除しますか？」と聞く前に、削除できないことを伝える
    const usage = await findAccountUsage(existing.id);
    if (usage.transactions > 0 || usage.holdings > 0 || usage.settings > 0) {
      await showInUseAlert(usage);
      return;
    }
    const ok = await confirmDialog({
      title: `「${accountName(existing)}」を削除しますか？`,
      message: '残高の記録もすべて削除されます。削除すると元に戻せません。',
      confirmText: '削除',
      danger: true,
    });
    if (!ok) return;
    saving = true;
    setBusy(form, true);
    try {
      await deleteAccount(existing.id);
      showToast('削除しました');
      ctx.goBack('#/assets');
    } catch (error) {
      saving = false;
      setBusy(form, false);
      if (error.usage) {
        await showInUseAlert(error.usage);
      } else {
        showToast(`削除できませんでした：${error.message}`, { type: 'error' });
      }
    }
  });

  function snapshot() {
    return formSnapshot(form, [kind]);
  }

  return () => {
    if (!isEdit && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
      (kind === 'bank' || kind === 'securities' ? els.institution : els.name).focus();
    }
  };
}

function template({ isEdit, existing }) {
  return `
    <form class="tx-form" novalidate>
      ${formNavHTML(isEdit ? '口座・資産を編集' : '口座・資産を追加')}

      <section class="card category-card" aria-labelledby="kind-title">
        <h2 class="card-title" id="kind-title">種類</h2>
        <div class="cat-grid kind-grid" data-role="kinds">
          ${ACCOUNT_KINDS.map(
            (k) => `
              <button type="button" class="cat-chip" data-kind="${k.id}" aria-pressed="false">
                ${iconBadge(k, 'is-large')}
                <span class="cat-name">${escapeHTML(k.label)}</span>
              </button>`,
          ).join('')}
        </div>
      </section>

      <div class="card form-group">
        <div class="form-item" data-field="institution" data-show-for="bank securities">
          <div class="form-row">
            <label for="f-institution" data-role="institution-label">銀行名</label>
            <input id="f-institution" type="text" maxlength="50" data-focus-for="institution" enterkeyhint="next">
          </div>
          <p class="field-error" data-error-for="institution" aria-live="polite"></p>
        </div>
        <div class="form-item" data-field="name">
          <div class="form-row">
            <label for="f-name" data-role="name-label">名前</label>
            <input id="f-name" type="text" maxlength="50" data-focus-for="name" enterkeyhint="next">
          </div>
          <p class="field-error" data-error-for="name" aria-live="polite"></p>
        </div>
        <div class="form-item" data-show-for="cash">
          <div class="pill-row preset-row" data-role="presets">
            ${CASH_PRESETS.map((p) => `<button type="button" class="pill" data-preset="${escapeHTML(p)}">${escapeHTML(p)}</button>`).join('')}
          </div>
        </div>
        <div class="form-item" data-show-for="bank">
          <div class="form-row">
            <label for="f-branch">支店名（任意）</label>
            <input id="f-branch" type="text" maxlength="50" placeholder="例：〇〇支店" enterkeyhint="next">
          </div>
        </div>
        <div class="form-item" data-show-for="bank">
          <div class="form-row">
            <label for="f-account-type">口座種別</label>
            <select id="f-account-type">
              ${BANK_ACCOUNT_TYPES.map((t) => `<option value="${t.id}">${escapeHTML(t.label)}</option>`).join('')}
            </select>
          </div>
        </div>
      </div>

      ${
        isEdit
          ? ''
          : `
        ${amountCardHTML({ label: '現在の残高', field: 'balance' })}
        <div class="card form-group">
          <div class="form-item" data-field="date">
            <div class="form-row">
              <label for="f-date">残高を確認した日</label>
              <input id="f-date" type="date" required data-focus-for="date">
            </div>
            <p class="field-error" data-error-for="date" aria-live="polite"></p>
          </div>
        </div>
        <p class="hint">今の実際の残高を入力してください（空欄なら0円）。この残高を基準に、これから記録する取引で自動的に増減します。確認した日より前の取引は、この残高に含まれているものとして扱います。</p>`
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
              <span>使っていない口座にする<small>入力画面の選択肢に表示しなくなります（残高は総資産に含めたままです）</small></span>
              <input id="f-archived" type="checkbox" class="switch">
            </label>
          </div>
        </div>
        <p class="hint">残高を変えたいときは、口座の画面の「残高を修正」を使ってください。</p>`
          : ''
      }

      <div class="form-actions">
        <button type="submit" class="btn btn-primary">${isEdit ? '変更を保存' : '登録する'}</button>
        ${isEdit ? '<button type="button" class="btn btn-destructive" data-action="delete">この口座を削除</button>' : ''}
      </div>
      ${isEdit ? `<p class="meta-info">登録した口座：${escapeHTML(accountName(existing))}</p>` : ''}
    </form>`;
}
