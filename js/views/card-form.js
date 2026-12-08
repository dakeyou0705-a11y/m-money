// =============================================================
// card-form.js : クレジットカードの登録・編集・削除の画面
//
// ・#/card/new        … 新規登録
// ・#/card/<ID>/edit  … 編集・削除
//
// 登録するのは「締め日・引き落とし日・引き落とし口座」だけです。
// カード番号・暗証番号・ログイン情報は入力しません（保存もしません）。
// =============================================================

import { PAYMENT_MONTH_OPTIONS, deleteCard, dueDateFor, findCard, findCardUsage, saveCard, statementMonthFor } from '../cards.js';
import { getAccounts } from '../assets.js';
import { alertDialog, confirmDialog, showToast } from '../ui.js';
import { escapeHTML, formatDateLabel, formatMonthLabel, formatShortDate, todayString } from '../utils.js';
import {
  accountOptionsHTML,
  createErrorHelpers,
  formNavHTML,
  formSnapshot,
  guardUnsavedChanges,
  preventEnterSubmit,
  setBusy,
} from './form-common.js';

/** よくある締め日・引き落とし日の組み合わせ（ボタンで入力できるように） */
const PRESETS = [
  { label: '月末締め・翌月27日', closingDay: 31, paymentMonthOffset: 1, paymentDay: 27 },
  { label: '月末締め・翌月26日', closingDay: 31, paymentMonthOffset: 1, paymentDay: 26 },
  { label: '15日締め・翌月10日', closingDay: 15, paymentMonthOffset: 1, paymentDay: 10 },
];

/** 1〜30日と「月末」の選択肢 */
export function dayOptionsHTML(selected) {
  let html = '';
  for (let d = 1; d <= 30; d += 1) html += `<option value="${d}"${d === selected ? ' selected' : ''}>${d}日</option>`;
  html += `<option value="31"${selected >= 31 ? ' selected' : ''}>月末</option>`;
  return html;
}

export async function renderCardForm(root, ctx) {
  const isEdit = ctx.params[0] !== 'new';
  const existing = isEdit ? findCard(ctx.params[0]) : null;
  if (isEdit && !existing) {
    ctx.replace('#/assets');
    return;
  }
  let saving = false;

  root.innerHTML = template({ isEdit, existing });
  const form = root.querySelector('form');
  const els = {
    name: form.querySelector('#f-name'),
    presets: form.querySelector('[data-role="presets"]'),
    closing: form.querySelector('#f-closing'),
    payMonth: form.querySelector('#f-pay-month'),
    payDay: form.querySelector('#f-pay-day'),
    weekend: form.querySelector('#f-weekend'),
    account: form.querySelector('#f-account'),
    preview: form.querySelector('[data-role="preview"]'),
    memo: form.querySelector('#f-memo'),
    archived: form.querySelector('#f-archived'),
  };
  const errorsUI = createErrorHelpers(form);

  // ---------- 初期値 ----------
  els.name.value = existing?.name || '';
  els.closing.value = String(existing?.closingDay || 31);
  els.payMonth.value = String(existing?.paymentMonthOffset || 1);
  els.payDay.value = String(existing?.paymentDay || 27);
  els.weekend.checked = existing ? existing.weekendShift !== false : true;
  const firstBank = getAccounts().find((a) => !a.archived && a.kind === 'bank')?.id || '';
  els.account.innerHTML = accountOptionsHTML({ selectedId: existing ? existing.accountId || '' : firstBank, noneOption: '未設定' });
  els.memo.value = existing?.memo || '';
  if (els.archived) els.archived.checked = Boolean(existing?.archived);
  updatePreview();

  const initialSnapshot = formSnapshot(form);
  const isDirty = () => !saving && formSnapshot(form) !== initialSnapshot;

  /** 「今日使うと、いつ引き落とされるか」の例 */
  function updatePreview() {
    const card = {
      closingDay: Number(els.closing.value),
      paymentDay: Number(els.payDay.value),
      paymentMonthOffset: Number(els.payMonth.value),
      weekendShift: els.weekend.checked,
    };
    const today = todayString();
    const month = statementMonthFor(card, today);
    els.preview.textContent = `例：今日（${formatShortDate(today)}）使った分は「${formatMonthLabel(month)}締め分」になり、${formatDateLabel(dueDateFor(card, month), { withYear: true })}に引き落とされる予定です。`;
  }

  // ---------- 操作への反応 ----------
  els.presets.addEventListener('click', (event) => {
    const preset = PRESETS[Number(event.target.closest('[data-preset]')?.dataset.preset)];
    if (!preset) return;
    els.closing.value = String(preset.closingDay);
    els.payMonth.value = String(preset.paymentMonthOffset);
    els.payDay.value = String(preset.paymentDay);
    updatePreview();
  });
  [els.closing, els.payMonth, els.payDay, els.weekend].forEach((el) => el.addEventListener('change', updatePreview));
  els.name.addEventListener('input', () => errorsUI.clear('name'));
  preventEnterSubmit(form);
  guardUnsavedChanges(ctx, form, isDirty);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return;
    errorsUI.clearAll();
    const input = {
      name: els.name.value,
      closingDay: Number(els.closing.value),
      paymentDay: Number(els.payDay.value),
      paymentMonthOffset: Number(els.payMonth.value),
      weekendShift: els.weekend.checked,
      accountId: els.account.value || null,
      memo: els.memo.value,
      archived: els.archived ? els.archived.checked : false,
    };
    saving = true;
    setBusy(form, true);
    try {
      const card = await saveCard(input, existing);
      showToast(isEdit ? '変更を保存しました' : 'カードを登録しました');
      if (isEdit) ctx.goBack(`#/card/${encodeURIComponent(card.id)}`);
      else ctx.replace(`#/card/${encodeURIComponent(card.id)}`);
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

  const showInUseAlert = (usage) =>
    usage.transactions > 0
      ? alertDialog({
          title: 'このカードは削除できません',
          message: `記録 ${usage.transactions}件 で使われているため、過去の記録を守るために削除できません。\n使わなくなったカードは「使っていないカードにする」をオンにすると、入力画面の選択肢から隠せます。`,
        })
      : alertDialog({
          title: 'このカードは削除できません',
          message: `定期設定 ${usage.recurrings}件 で使われているため削除できません。\n先にメニューの「定期設定」で、その設定を削除するか、別のカードに変更してください。`,
        });

  form.querySelector('[data-action="delete"]')?.addEventListener('click', async () => {
    const usage = await findCardUsage(existing.id);
    if (usage.transactions > 0 || usage.recurrings > 0) {
      await showInUseAlert(usage);
      return;
    }
    const ok = await confirmDialog({
      title: `「${existing.name}」を削除しますか？`,
      message: 'カードの設定を削除します。削除すると元に戻せません。',
      confirmText: '削除',
      danger: true,
    });
    if (!ok) return;
    saving = true;
    setBusy(form, true);
    try {
      await deleteCard(existing.id);
      showToast('削除しました');
      ctx.replace('#/assets');
    } catch (error) {
      saving = false;
      setBusy(form, false);
      if (error.usage) await showInUseAlert(error.usage);
      else showToast(`削除できませんでした：${error.message}`, { type: 'error' });
    }
  });

  return () => {
    if (!isEdit && window.matchMedia('(hover: hover) and (pointer: fine)').matches) els.name.focus();
  };
}

function template({ isEdit, existing }) {
  return `
    <form class="tx-form" novalidate>
      ${formNavHTML(isEdit ? 'カードを編集' : 'クレジットカードを追加')}

      <div class="card form-group">
        <div class="form-item" data-field="name">
          <div class="form-row">
            <label for="f-name">カードの名前</label>
            <input id="f-name" type="text" maxlength="50" placeholder="例：〇〇カード" data-focus-for="name" enterkeyhint="next">
          </div>
          <p class="field-error" data-error-for="name" aria-live="polite"></p>
        </div>
      </div>
      <p class="hint">🔒 カード番号・暗証番号・ログイン情報は入力しません（このアプリには保存されません）。</p>

      <section class="card form-group" aria-labelledby="rule-title">
        <h2 class="card-title" id="rule-title">締め日と引き落とし日</h2>
        <div class="form-item">
          <div class="pill-row preset-row" data-role="presets">
            ${PRESETS.map((p, i) => `<button type="button" class="pill" data-preset="${i}">${escapeHTML(p.label)}</button>`).join('')}
          </div>
        </div>
        <div class="form-item" data-field="closingDay">
          <div class="form-row">
            <label for="f-closing">締め日</label>
            <select id="f-closing" data-focus-for="closingDay">${dayOptionsHTML(31)}</select>
          </div>
          <p class="field-error" data-error-for="closingDay" aria-live="polite"></p>
        </div>
        <div class="form-item" data-field="paymentMonthOffset">
          <div class="form-row">
            <label for="f-pay-month">引き落としの月</label>
            <select id="f-pay-month" data-focus-for="paymentMonthOffset">
              ${PAYMENT_MONTH_OPTIONS.map((o) => `<option value="${o.value}">${escapeHTML(o.label)}</option>`).join('')}
            </select>
          </div>
          <p class="field-error" data-error-for="paymentMonthOffset" aria-live="polite"></p>
        </div>
        <div class="form-item" data-field="paymentDay">
          <div class="form-row">
            <label for="f-pay-day">引き落とし日</label>
            <select id="f-pay-day" data-focus-for="paymentDay">${dayOptionsHTML(27)}</select>
          </div>
          <p class="field-error" data-error-for="paymentDay" aria-live="polite"></p>
        </div>
        <div class="form-item">
          <label class="form-row switch-row" for="f-weekend">
            <span>土日の場合は次の平日にする<small>引き落とし日が土日なら、次の月曜日にずらします（祝日には対応していません）</small></span>
            <input id="f-weekend" type="checkbox" class="switch">
          </label>
        </div>
        <div class="form-item" data-field="accountId">
          <div class="form-row">
            <label for="f-account">引き落とし口座</label>
            <select id="f-account" data-focus-for="accountId"></select>
          </div>
          <p class="field-error" data-error-for="accountId" aria-live="polite"></p>
        </div>
      </section>
      <p class="hint card-hint" data-role="preview"></p>
      <p class="hint">締め日・引き落とし日は、カード会社の明細やアプリで確認できます。</p>

      <div class="card form-group">
        <div class="form-item">
          <div class="form-row is-column">
            <label for="f-memo">メモ</label>
            <textarea id="f-memo" rows="2" maxlength="1000" placeholder="例：ポイント還元1%、家族カードあり"></textarea>
          </div>
        </div>
      </div>

      ${
        isEdit
          ? `
        <div class="card form-group">
          <div class="form-item">
            <label class="form-row switch-row" for="f-archived">
              <span>使っていないカードにする<small>入力画面の選択肢に表示しなくなります（記録はそのまま残ります）</small></span>
              <input id="f-archived" type="checkbox" class="switch">
            </label>
          </div>
        </div>
        <p class="hint">締め日・引き落とし日を変えると、これまでの記録の「何月締め分」も新しい設定で計算し直されます。</p>`
          : ''
      }

      <div class="form-actions">
        <button type="submit" class="btn btn-primary">${isEdit ? '変更を保存' : '登録する'}</button>
        ${isEdit ? '<button type="button" class="btn btn-destructive" data-action="delete">このカードを削除</button>' : ''}
      </div>
      ${isEdit ? `<p class="meta-info">登録したカード：${escapeHTML(existing.name)}</p>` : ''}
    </form>`;
}
