// =============================================================
// form-common.js : 入力画面で共通して使う部品
// （ナビゲーションバー・金額入力・エラー表示・口座の選択肢 など）
// =============================================================

import { ASSET_GROUPS, accountName, getAccounts } from '../assets.js';
import { confirmDialog } from '../ui.js';
import {
  escapeHTML,
  formatAmountInput,
  formatDateLabel,
  formatMonthLabel,
  formatShortDate,
  formatYen,
  toHalfWidthDigits,
} from '../utils.js';

/* ---------------- 記録の種類の切り替え（支出／収入／振替／投資） ---------------- */

export const ENTRY_KINDS = [
  { id: 'expense', label: '支出' },
  { id: 'income', label: '収入' },
  { id: 'transfer', label: '振替' },
  { id: 'invest', label: '投資' },
];

export function entryKindSwitchHTML(current, allowed = ENTRY_KINDS.map((k) => k.id)) {
  return `
    <div class="segmented kind-switch" data-role="kind-switch" aria-label="記録の種類">
      ${ENTRY_KINDS.filter((k) => allowed.includes(k.id))
        .map((k) => `<button type="button" data-kind="${k.id}" aria-pressed="${k.id === current}">${k.label}</button>`)
        .join('')}
    </div>`;
}

/*
 * 前の画面で入力した内容を、次の入力画面へ引き継ぐ（1回だけ受け取れる）
 * ・種類を切り替えたとき：{ amount, date }
 * ・文章入力の「入力画面で直す」【STEP 6】：
 *     支出・収入 { amount, date, categoryId, subcategoryId, paymentMethod, accountId, cardId, store, item }
 *     振替 { amount, date, transferKind, fromAccountId, toAccountId, cardId } ／ 投資 { amount, date, fromAccountId, paidBy, cardId }
 *     予定 { plan: 予定の内容 } ／ 定期設定 { recurring: 定期設定の内容 }
 *   accountId などが undefined のときは、入力画面のいつもの初期値を使う
 */
let carried = null;
let carriedAge = 0; // 引き継いだあと、何回画面が切り替わったか

export function carryOver(values) {
  carried = values;
  carriedAge = 0;
}

export function takeCarried() {
  const values = carried || {};
  carried = null;
  return values;
}

/*
 * 画面が切り替わるたびに app.js が呼ぶ。引き継いだ内容は「すぐ次の画面」だけで使い、
 * 受け取られなかったとき（例：投資商品がまだなくて、投資の入力画面が開けなかった）は捨てる。
 * （あとで別の画面から開いた入力画面に、古い日付・金額が入らないように）
 */
export function expireCarried() {
  if (!carried) return;
  carriedAge += 1;
  if (carriedAge > 1) carried = null;
}

/* ---------------- 画面の部品 ---------------- */

/** 入力画面の上のバー（キャンセル / タイトル / 保存） */
export function formNavHTML(title, saveLabel = '保存') {
  return `
    <header class="nav-bar">
      <button type="button" class="nav-btn" data-action="cancel">キャンセル</button>
      <h1 class="nav-title">${escapeHTML(title)}</h1>
      <button type="submit" class="nav-btn nav-btn-end">${escapeHTML(saveLabel)}</button>
    </header>`;
}

/** 金額の入力欄（大きな数字） */
export function amountCardHTML({ id = 'f-amount', label = '金額', field = 'amount' } = {}) {
  return `
    <div class="card amount-card" data-field="${field}">
      <label for="${id}" class="amount-label" data-role="amount-label">${escapeHTML(label)}</label>
      <div class="amount-input">
        <span class="yen" aria-hidden="true">¥</span>
        <input id="${id}" type="text" inputmode="numeric" placeholder="0" maxlength="13"
               autocomplete="off" enterkeyhint="done" data-focus-for="${field}">
      </div>
      <p class="field-error" data-error-for="${field}" aria-live="polite"></p>
    </div>`;
}

/** 「予定を実績にする」ときに、入力画面の上に出すお知らせ【STEP 3】 */
export function planBannerHTML(plan) {
  return `
    <div class="plan-banner" role="note">
      <span class="plan-banner-icon" aria-hidden="true">🗓️</span>
      <span>予定「<strong>${escapeHTML(plan.title)}</strong>」（${escapeHTML(formatDateLabel(plan.date))}）を実績にします。実際の金額・日付を確認して保存してください。保存すると家計簿と残高に反映されます。</span>
    </div>`;
}

/**
 * バイトの給料を記録するときに、入力画面の上に出すお知らせ
 * payroll：新しく記録するときの締め分の情報（見込みなど） / 編集のときは null
 */
export function payrollBannerHTML({ payroll, jobLabel, periodMonth }) {
  const month = escapeHTML(formatMonthLabel(periodMonth));
  const text = payroll
    ? `バイト先「<strong>${escapeHTML(jobLabel)}</strong>」の${month}締め分（${escapeHTML(formatShortDate(payroll.start))}〜${escapeHTML(formatShortDate(payroll.end))}）の給料を記録します。見込みは <strong>${escapeHTML(formatYen(payroll.estimate))}</strong>（シフト${payroll.shifts.length}回）です。実際に振り込まれた金額を入力してください。保存すると収入と残高に反映されます。`
    : `バイト先「<strong>${escapeHTML(jobLabel)}</strong>」の${month}締め分の給料の記録です。`;
  return `
    <div class="plan-banner payroll-banner" role="note">
      <span class="plan-banner-icon" aria-hidden="true">💴</span>
      <span>${text}</span>
    </div>`;
}

/** 予定から実績にした記録を削除するときの補足（削除の確認画面に付け足す）【STEP 3】 */
export function planDeleteNote(record) {
  return record?.planId ? '\n予定から実績にした記録のため、削除すると予定は「未実績」に戻ります。' : '';
}

/** 見つからなかったときの表示 */
export function notFoundTemplate(message = '取引が見つかりませんでした') {
  return `
    <header class="nav-bar">
      <button type="button" class="nav-btn" data-action="back">戻る</button>
      <h1 class="nav-title"></h1>
      <span></span>
    </header>
    <div class="empty card">
      <div class="empty-icon" aria-hidden="true">🔍</div>
      <p class="empty-title">${escapeHTML(message)}</p>
      <p class="empty-message">すでに削除された可能性があります。</p>
    </div>`;
}

/**
 * 口座の選択肢（種類ごとにまとめる）
 * selectedId：選択中の口座 / noneOption：「指定しない」の表示名（不要なら null）
 * excludeId：選択肢から外す口座 / kinds：表示する種類だけに絞る
 */
export function accountOptionsHTML({ selectedId = '', noneOption = null, excludeId = null, kinds = null } = {}) {
  const list = getAccounts().filter(
    (a) => (!a.archived || a.id === selectedId) && a.id !== excludeId && (!kinds || kinds.includes(a.kind)),
  );
  let html = noneOption !== null ? `<option value="">${escapeHTML(noneOption)}</option>` : '';
  for (const group of ASSET_GROUPS) {
    const items = list.filter((a) => group.kinds.includes(a.kind));
    if (items.length === 0) continue;
    html += `<optgroup label="${escapeHTML(group.label)}">${items
      .map(
        (a) =>
          `<option value="${escapeHTML(a.id)}"${a.id === selectedId ? ' selected' : ''}>${escapeHTML(accountName(a))}${a.archived ? '（使っていない口座）' : ''}</option>`,
      )
      .join('')}</optgroup>`;
  }
  return html;
}

/* ---------------- 入力の補助 ---------------- */

/** テンキー（amount-pad.js）が、カンマまで入れ終わった金額を伝えるときの目印 */
export const FORMATTED = 'formatted-amount';

/** 金額の入力欄：入力中に「1,234」のようにカンマを自動で入れる */
export function setupAmountInput(input, onChange = () => {}) {
  const format = () => {
    const caret = input.selectionStart ?? input.value.length;
    const digitsBeforeCaret = toHalfWidthDigits(input.value.slice(0, caret)).replace(/\D/g, '').length;
    const digits = toHalfWidthDigits(input.value).replace(/\D/g, '').slice(0, 10);
    const formatted = formatAmountInput(digits);
    if (formatted !== input.value) {
      input.value = formatted;
      if (document.activeElement === input) {
        // カーソル位置がずれないように戻す
        let pos = 0;
        let count = 0;
        while (pos < formatted.length && count < digitsBeforeCaret) {
          if (/\d/.test(formatted[pos])) count += 1;
          pos += 1;
        }
        input.setSelectionRange(pos, pos);
      }
    }
    onChange();
  };
  input.addEventListener('input', (event) => {
    if (event.isComposing || event.detail === FORMATTED) return; // 日本語入力の変換中・テンキーの入力は触らない
    format();
  });
  input.addEventListener('compositionend', format);
}

/** Enterキーでうっかり保存されないようにする（Ctrl+Enter / ⌘+Enter で保存） */
export function preventEnterSubmit(form) {
  form.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      form.querySelector('button[type="submit"]')?.click();
    } else if (event.target.matches('input')) {
      event.preventDefault();
    }
  });
}

/** 保存中は保存・削除ボタンを押せないようにする（二重保存の防止） */
export function setBusy(form, busy) {
  form.querySelectorAll('button').forEach((btn) => {
    if (btn.type === 'submit' || btn.dataset.action === 'delete') btn.disabled = busy;
  });
}

/** エラー表示の部品 */
export function createErrorHelpers(form) {
  const clear = (field) => {
    form.querySelectorAll(`[data-error-for="${field}"]`).forEach((el) => {
      el.textContent = '';
    });
    form.querySelectorAll(`[data-field="${field}"]`).forEach((el) => el.classList.remove('has-error'));
  };

  const clearAll = () => {
    form.querySelectorAll('[data-error-for]').forEach((el) => clear(el.dataset.errorFor));
  };

  /** エラーを表示して、最初のエラーの場所へ移動する */
  const show = (errors) => {
    let first = null;
    for (const [field, text] of Object.entries(errors)) {
      const message = form.querySelector(`[data-error-for="${field}"]`);
      if (message) message.textContent = text;
      const wrapper = form.querySelector(`[data-field="${field}"]`);
      wrapper?.classList.add('has-error');
      const target = form.querySelector(`[data-focus-for="${field}"]`) || wrapper;
      if (target && !target.closest('[hidden]')) {
        if (!first || first.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_PRECEDING) first = target;
      }
    }
    if (!first) return;
    if (first.matches('input, select, textarea')) first.focus();
    else first.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  return { clear, clearAll, show };
}

/**
 * 保存していない入力があるときの確認
 * ・「キャンセル」を押したとき
 * ・パソコンでページを閉じようとしたとき
 */
export function guardUnsavedChanges(ctx, form, isDirty) {
  const onBeforeUnload = (event) => {
    if (isDirty()) {
      event.preventDefault();
      event.returnValue = '';
    }
  };
  window.addEventListener('beforeunload', onBeforeUnload);
  ctx.onLeave(() => window.removeEventListener('beforeunload', onBeforeUnload));

  form.querySelector('[data-action="cancel"]')?.addEventListener('click', async () => {
    if (isDirty()) {
      const ok = await confirmDialog({
        title: '入力内容を破棄しますか？',
        message: '保存していない内容は失われます。',
        confirmText: '破棄する',
        cancelText: '編集を続ける',
        danger: true,
      });
      if (!ok) return;
    }
    ctx.goBack();
  });
}

/** フォームの入力内容を、変更の確認用に1つの文字にまとめる */
export function formSnapshot(form, extra = []) {
  const values = [...form.querySelectorAll('input, select, textarea')].map((el) =>
    el.type === 'checkbox' ? el.checked : el.value,
  );
  return JSON.stringify([...values, ...extra]);
}
