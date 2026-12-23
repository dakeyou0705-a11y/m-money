// =============================================================
// recurring-form.js : 定期設定の登録・編集・削除の画面【STEP 4】
//
// ・#/recurring/new[/expense|income|transfer|invest] … 新規登録
// ・#/recurring/<ID>/edit                           … 編集・削除
//
// 保存すると、今日から3か月先までの「予定」を自動で作ります（残高・収支は変わりません）。
// 編集したときは、今日以降のまだ実績にしていない予定だけを、新しい内容で作り直します。
//
// 【STEP 7】種類「その他」（毎週の授業など、お金が関係ない繰り返しの予定）と、
//           ラベル・終日／時刻・場所を入力できます（作る予定にコピーされます）。
// =============================================================

import { categoriesOfType, findCategory } from '../categories.js';
import { accountName, findAccount, getHoldings, holdingName } from '../assets.js';
import { getCards } from '../cards.js';
import { paymentMethodsFor } from '../transactions.js';
import {
  FREQUENCIES,
  INTERVAL_UNITS,
  RECURRING_KINDS,
  WEEKDAY_LABELS,
  WEEKEND_RULES,
  countFuturePlans,
  deleteRecurring,
  findRecurring,
  saveRecurring,
  upcomingOccurrences,
} from '../recurrings.js';
import { confirmDialog, showToast } from '../ui.js';
import {
  escapeHTML,
  formatAmountInput,
  formatDateTime,
  formatShortDate,
  isValidDateString,
  parseAmountInput,
  parseDateString,
  todayString,
  toHalfWidthDigits,
} from '../utils.js';
import { cardOptionsHTML, defaultCardId } from './card-common.js';
import { dayOptionsHTML } from './card-form.js';
import { setupAmountPad, setupNumberPad } from './amount-pad.js';
import {
  accountOptionsHTML,
  amountCardHTML,
  createErrorHelpers,
  formNavHTML,
  formSnapshot,
  guardUnsavedChanges,
  preventEnterSubmit,
  setBusy,
  takeCarried,
} from './form-common.js';
import { labelFieldHTML, setupLabelPicker, setupTimeFields, timeFieldsHTML } from './plan-fields.js';

const CREDIT = '__credit__'; // 積立の支払元「クレジットカード（クレカ積立）」の値
const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0]; // 月曜日から並べる

const NAME_PLACEHOLDERS = {
  income: '例：給料、仕送り',
  expense: '例：家賃、Amazon Prime',
  transfer: '例：毎月の貯金',
  invest: '例：NISA積立',
  event: '例：1限 英語、サークル',
};

const KIND_HINTS = {
  income:
    '毎月決まった金額の給料・仕送りなどに使います。\nシフトを登録しているバイトの給料は「シフト・給料」で給料日と見込みが自動で表示されるので、ここに登録しなくて大丈夫です。',
  expense:
    '家賃・サブスク・保険料など。クレジットカードを選ぶと、実績にしたときにそのカードの利用として記録されます。\nカードの引き落とし（口座から引かれる日）は、カードの設定から自動で計算されるので、定期設定は不要です。',
  transfer:
    '毎月の貯金（銀行 → 貯金用の口座）など、自分の口座の間でお金を移すときに使います。収入・支出にはなりません。\nカードの引き落としは、カードの設定から自動で計算されるので、定期設定は不要です。',
  invest: 'NISAなどの積立は、支出にはなりません（銀行などから投資資産へのお金の移動として記録します）。',
  event:
    '毎週の授業・バイトのシフトの目安など、お金が関係ない繰り返しの予定に使います。カレンダーに表示するだけで、実績にはしません（残高・収支は変わりません）。\n1回だけ休み・時間が違うときは、カレンダーでその日の予定を編集・削除してください（ほかの回には影響しません）。',
};

export async function renderRecurringForm(root, ctx) {
  const isEdit = ctx.params[0] !== 'new';
  const existing = isEdit ? findRecurring(ctx.params[0]) : null;
  if (isEdit && !existing) {
    ctx.replace('#/recurrings');
    return undefined;
  }
  const today = todayString();
  const todayDate = parseDateString(today);
  const presetKind = RECURRING_KINDS.some((k) => k.id === ctx.params[1]) ? ctx.params[1] : 'expense';
  // 文章入力の「入力画面で直す」から開いたときは、読み取った内容を最初に入れておく（新規登録のときだけ）【STEP 6】
  const draft = isEdit ? null : takeCarried().recurring || null;
  const source = existing || draft; // 最初に入れる内容（編集：登録済みの設定 ／ 文章入力：読み取った内容）
  const state = { kind: source?.kind || presetKind };
  let saving = false;
  // 積立の支払元を自分で選んだか（選んでいなければ、投資商品の証券口座を自動で選ぶ）
  let investFromTouched = source?.kind === 'invest' && Boolean(source.fromAccountId || source.paidBy === 'credit');

  root.innerHTML = template({ isEdit, existing });
  const form = root.querySelector('form');
  const $ = (selector) => form.querySelector(selector);
  const els = {
    kinds: $('[data-role="kinds"]'),
    name: $('#r-name'),
    amount: $('#f-amount'),
    frequency: $('#r-frequency'),
    interval: $('#r-interval'),
    unit: $('#r-unit'),
    weekday: $('#r-weekday'),
    month: $('#r-month'),
    day: $('#r-day'),
    weekend: $('#r-weekend'),
    start: $('#r-start'),
    hasEnd: $('#r-has-end'),
    endItem: $('[data-role="end-item"]'),
    end: $('#r-end'),
    preview: $('[data-role="preview"]'),
    sections: [...form.querySelectorAll('[data-section]')],
    // 支出・収入
    category: $('#r-category'),
    subItem: $('[data-role="sub-item"]'),
    sub: $('#r-sub'),
    method: $('#r-method'),
    methodLabel: $('[data-role="method-label"]'),
    accountItem: $('[data-role="account-item"]'),
    accountLabel: $('[data-role="account-label"]'),
    account: $('#r-account'),
    cardItem: $('[data-role="card-item"]'),
    card: $('#r-card'),
    // 振替
    from: $('#r-from'),
    to: $('#r-to'),
    // 積立
    holding: $('#r-holding'),
    investFrom: $('#r-invest-from'),
    // そのほか
    memo: $('#r-memo'),
    auto: $('#r-auto'),
    autoCard: $('[data-role="auto-card"]'),
    kindHint: $('[data-role="kind-hint"]'),
    location: $('#r-location'),
  };
  const errorsUI = createErrorHelpers(form);
  const kindOf = (k) => source?.kind === k;

  // ---------- 初期値を入れる ----------
  els.name.value = source?.name || '';
  els.amount.value = source?.amount ? formatAmountInput(String(source.amount)) : '';
  els.frequency.value = source?.frequency || 'monthly';
  els.interval.value = String(source?.interval || 2);
  els.unit.value = source?.intervalUnit || 'week';
  els.weekday.value = String(source?.weekday ?? todayDate.getDay());
  els.month.value = String(source?.month || todayDate.getMonth() + 1);
  els.weekend.value = source?.weekendRule || 'none';
  els.start.value = source?.startDate || today;
  els.hasEnd.checked = Boolean(source?.endDate);
  els.end.value = source?.endDate || '';
  els.memo.value = source?.memo || '';
  els.auto.checked = Boolean(source?.autoComplete);
  renderDayOptions(source?.monthDay || todayDate.getDate());
  // 【STEP 7】ラベル・終日／時刻・場所
  const labelPicker = setupLabelPicker($('[data-role="label-picker"]'), source?.labelId, () => errorsUI.clear('labelId'));
  const timeFields = setupTimeFields(form, source, errorsUI);
  els.location.value = source?.location || '';

  renderCategoryOptions(source?.categoryId, source?.subcategoryId);
  renderMethodOptions(source?.paymentMethod);
  els.account.innerHTML = accountOptionsHTML({ selectedId: source?.accountId || '', noneOption: '指定しない' });
  els.account.value = findAccount(source?.accountId) ? source.accountId : '';
  els.card.innerHTML = cardOptionsHTML(existing ? existing.cardId || '' : draft?.cardId || defaultCardId());

  const transferFrom = kindOf('transfer') ? source.fromAccountId : '';
  const transferTo = kindOf('transfer') ? source.toAccountId : '';
  els.from.innerHTML = accountOptionsHTML({ selectedId: transferFrom || '', noneOption: '指定しない' });
  els.from.value = findAccount(transferFrom) ? transferFrom : '';
  els.to.innerHTML = accountOptionsHTML({ selectedId: transferTo || '', noneOption: '指定しない' });
  els.to.value = findAccount(transferTo) ? transferTo : '';

  els.holding.innerHTML = holdingOptionsHTML(kindOf('invest') ? source.holdingId : '');
  const investFrom = kindOf('invest') ? (source.paidBy === 'credit' ? CREDIT : source.fromAccountId) : '';
  renderInvestFrom(investFrom || '');

  applyKind();
  applyFrequency();

  const initialSnapshot = snapshot();
  const isDirty = () => !saving && (Boolean(draft) || snapshot() !== initialSnapshot);

  // ---------- 表示の更新 ----------

  /** 種類に合わせて、表示する入力欄を切り替える */
  function applyKind() {
    const isCashflow = state.kind === 'expense' || state.kind === 'income';
    form.dataset.type = isCashflow ? state.kind : 'plan';
    els.kinds.querySelectorAll('[data-kind]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.kind === state.kind));
    });
    els.sections.forEach((el) => {
      el.hidden = !el.dataset.section.split(' ').includes(state.kind);
    });
    els.name.placeholder = NAME_PLACEHOLDERS[state.kind];
    els.methodLabel.textContent = state.kind === 'income' ? '受取方法' : '支払方法';
    els.accountLabel.textContent = state.kind === 'income' ? '入金先' : '支払元';
    els.kindHint.textContent = KIND_HINTS[state.kind];
    els.autoCard.hidden = state.kind === 'event'; // 「その他」の予定は実績にしないので、自動で実績にする設定はない
    refreshCard();
  }

  /** 周期に合わせて、曜日・日にち・間隔などの入力欄を切り替える */
  function applyFrequency() {
    const f = els.frequency.value;
    const unit = els.unit.value;
    const show = {
      interval: f === 'interval',
      weekday: f === 'weekly' || (f === 'interval' && unit === 'week'),
      month: f === 'yearly',
      day: f === 'monthly' || f === 'yearly' || (f === 'interval' && unit === 'month'),
    };
    form.querySelectorAll('[data-show]').forEach((el) => {
      el.hidden = !show[el.dataset.show];
    });
    // 毎年は「1〜31日」、毎月は「1〜30日・月末」から選ぶ
    renderDayOptions(Number(els.day.value) || todayDate.getDate());
    els.endItem.hidden = !els.hasEnd.checked;
    updatePreview();
  }

  function renderDayOptions(selected) {
    const yearly = els.frequency.value === 'yearly';
    if (els.day.dataset.mode === (yearly ? 'yearly' : 'monthly')) return;
    els.day.dataset.mode = yearly ? 'yearly' : 'monthly';
    els.day.innerHTML = yearly
      ? Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}">${i + 1}日</option>`).join('')
      : dayOptionsHTML(selected);
    els.day.value = String(Math.min(Math.max(Number(selected) || 1, 1), 31));
  }

  /** 入力中の周期のルール */
  function currentRule() {
    return {
      frequency: els.frequency.value,
      interval: Number(toHalfWidthDigits(els.interval.value)),
      intervalUnit: els.unit.value,
      weekday: Number(els.weekday.value),
      month: Number(els.month.value),
      monthDay: Number(els.day.value),
      weekendRule: els.weekend.value,
      startDate: els.start.value,
      endDate: els.hasEnd.checked && els.end.value ? els.end.value : null,
      skippedDates: [],
    };
  }

  /** 「これからの予定日：12/25（金）→ 1/25（月）→ 2/25（木）」 */
  function updatePreview() {
    const rule = currentRule();
    if (!isValidDateString(rule.startDate)) {
      els.preview.textContent = '開始日を入力すると、予定日の例が表示されます。';
      return;
    }
    const from = rule.startDate > today ? rule.startDate : today;
    const dates = upcomingOccurrences(rule, from, 4).filter((o) => o.date >= today);
    let text = dates.length
      ? `🗓️ これからの予定日：${dates.slice(0, 3).map((o) => formatShortDate(o.date)).join(' → ')}${dates.length > 3 ? ' …' : ''}`
      : '🗓️ 今日以降に発生する日がありません（終了日などを確認してください）。';
    if (rule.startDate < today) text += '\n開始日が今日より前のため、予定は今日以降の分から作ります。';
    els.preview.textContent = text;
  }

  /** カテゴリーの選択肢（支出／収入で入れ替える） */
  function renderCategoryOptions(selectedId, selectedSub) {
    const type = state.kind === 'income' ? 'income' : 'expense';
    const list = categoriesOfType(type);
    els.category.innerHTML = `<option value="">指定しない</option>${list
      .map((c) => `<option value="${escapeHTML(c.id)}">${escapeHTML(`${c.icon || ''} ${c.name}`.trim())}</option>`)
      .join('')}`;
    els.category.value = list.some((c) => c.id === selectedId) ? selectedId : '';
    renderSubOptions(selectedSub);
  }

  function renderSubOptions(selectedSub) {
    const subs = findCategory(els.category.value)?.subs || [];
    els.subItem.hidden = subs.length === 0;
    els.sub.innerHTML = `<option value="">指定なし</option>${subs
      .map((s) => `<option value="${escapeHTML(s.id)}">${escapeHTML(s.name)}</option>`)
      .join('')}`;
    els.sub.value = subs.some((s) => s.id === selectedSub) ? selectedSub : '';
  }

  function renderMethodOptions(selected) {
    const methods = paymentMethodsFor(state.kind === 'income' ? 'income' : 'expense');
    els.method.innerHTML = `<option value="">指定しない</option>${methods
      .map((m) => `<option value="${escapeHTML(m.id)}">${escapeHTML(m.name)}</option>`)
      .join('')}`;
    els.method.value = methods.some((m) => m.id === selected) ? selected : '';
  }

  /** クレジットカードのときは、口座のかわりに「どのカードか」を選ぶ */
  function refreshCard() {
    const expenseCredit = state.kind === 'expense' && els.method.value === 'credit';
    const investCredit = state.kind === 'invest' && els.investFrom.value === CREDIT;
    els.accountItem.hidden = expenseCredit; // クレジットカードの支出は、使った時点では口座の残高を減らさない
    els.cardItem.hidden = !(expenseCredit || investCredit) || getCards().length === 0;
  }

  function renderInvestFrom(selectedId) {
    els.investFrom.innerHTML = `${accountOptionsHTML({ selectedId, noneOption: '指定しない' })}
      <optgroup label="その他"><option value="${CREDIT}">クレジットカード（クレカ積立）</option></optgroup>`;
    els.investFrom.value = selectedId === CREDIT || findAccount(selectedId) ? selectedId : '';
  }

  // ---------- 操作への反応 ----------

  els.kinds.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-kind]');
    if (!btn || btn.dataset.kind === state.kind) return;
    const before = state.kind;
    state.kind = btn.dataset.kind;
    if ((before === 'income') !== (state.kind === 'income')) {
      renderCategoryOptions(null, null);
      renderMethodOptions(els.method.value);
    }
    errorsUI.clearAll();
    applyKind();
  });

  [els.frequency, els.unit].forEach((el) =>
    el.addEventListener('change', () => {
      ['frequency', 'interval', 'intervalUnit', 'weekday', 'month', 'monthDay'].forEach(errorsUI.clear);
      applyFrequency();
    }),
  );
  [els.weekday, els.month, els.day, els.weekend].forEach((el) =>
    el.addEventListener('change', () => {
      ['weekday', 'month', 'monthDay'].forEach(errorsUI.clear);
      updatePreview();
    }),
  );
  setupNumberPad(els.interval, { form, kind: 'count' });
  els.interval.addEventListener('input', () => {
    errorsUI.clear('interval');
    updatePreview();
  });
  els.start.addEventListener('input', () => {
    errorsUI.clear('startDate');
    updatePreview();
  });
  els.end.addEventListener('input', () => {
    errorsUI.clear('endDate');
    updatePreview();
  });
  els.hasEnd.addEventListener('change', () => {
    errorsUI.clear('endDate');
    if (els.hasEnd.checked && !els.end.value) els.end.value = els.start.value || today;
    applyFrequency();
  });

  els.category.addEventListener('change', () => {
    errorsUI.clear('categoryId');
    renderSubOptions(null);
  });
  els.method.addEventListener('change', () => {
    errorsUI.clear('paymentMethod');
    refreshCard();
  });
  els.account.addEventListener('change', () => errorsUI.clear('accountId'));
  els.card.addEventListener('change', () => errorsUI.clear('cardId'));
  els.from.addEventListener('change', () => {
    errorsUI.clear('fromAccountId');
    errorsUI.clear('toAccountId');
  });
  els.to.addEventListener('change', () => errorsUI.clear('toAccountId'));
  els.holding.addEventListener('change', () => {
    errorsUI.clear('holdingId');
    const holding = getHoldings().find((h) => h.id === els.holding.value);
    if (!investFromTouched && holding?.accountId) renderInvestFrom(holding.accountId);
  });
  els.investFrom.addEventListener('change', () => {
    investFromTouched = true;
    errorsUI.clear('investFrom');
    refreshCard();
  });
  els.auto.addEventListener('change', () => errorsUI.clear('autoComplete'));
  els.name.addEventListener('input', () => errorsUI.clear('name'));
  setupAmountPad(els.amount, { form, onChange: () => errorsUI.clear('amount') });
  preventEnterSubmit(form);
  guardUnsavedChanges(ctx, form, isDirty);

  /** 入力内容を、保存用の形にまとめる */
  function collectInput() {
    const amountText = els.amount.value.trim();
    const rule = currentRule();
    const input = {
      kind: state.kind,
      name: els.name.value,
      amount: amountText === '' ? null : parseAmountInput(amountText), // 空欄なら「金額未定」
      frequency: rule.frequency,
      interval: els.interval.value.trim() === '' ? null : rule.interval,
      intervalUnit: rule.intervalUnit,
      weekday: rule.weekday,
      month: rule.month,
      monthDay: rule.monthDay,
      weekendRule: rule.weekendRule,
      startDate: rule.startDate,
      endDate: els.hasEnd.checked ? els.end.value || '' : null,
      memo: els.memo.value,
      autoComplete: state.kind === 'event' ? false : els.auto.checked,
      // 【STEP 7】
      labelId: labelPicker.value,
      ...timeFields.collect(),
      location: els.location.value,
    };
    if (state.kind === 'expense' || state.kind === 'income') {
      Object.assign(input, {
        categoryId: els.category.value || null,
        subcategoryId: els.sub.value || null,
        paymentMethod: els.method.value || null,
        accountId: els.accountItem.hidden ? null : els.account.value || null,
        cardId: els.cardItem.hidden ? null : els.card.value || null,
      });
    } else if (state.kind === 'transfer') {
      Object.assign(input, { fromAccountId: els.from.value || null, toAccountId: els.to.value || null });
    } else if (state.kind === 'invest') {
      const from = els.investFrom.value;
      Object.assign(input, {
        holdingId: els.holding.value || null,
        paidBy: from === CREDIT ? 'credit' : 'account',
        fromAccountId: from && from !== CREDIT ? from : null,
        cardId: from === CREDIT && !els.cardItem.hidden ? els.card.value || null : null,
      });
    }
    return input;
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return; // 二重保存の防止
    errorsUI.clearAll();
    // 「終了日を決める」をオンにして日付が空欄のとき
    if (els.hasEnd.checked && !els.end.value) {
      errorsUI.show({ endDate: '終了日を入力してください（終了日を決めない場合は、スイッチをオフにしてください）。' });
      showToast('入力内容を確認してください', { type: 'error' });
      return;
    }
    saving = true;
    setBusy(form, true);
    try {
      const record = await saveRecurring(collectInput(), existing);
      showToast(isEdit ? '変更を保存しました' : '定期設定を登録しました');
      if (isEdit) ctx.goBack(`#/recurring/${encodeURIComponent(record.id)}`);
      else ctx.replace(`#/recurring/${encodeURIComponent(record.id)}`);
    } catch (error) {
      saving = false;
      setBusy(form, false);
      if (error.fieldErrors) {
        const errors = { ...error.fieldErrors };
        // 積立の支払元は、振替元とは別の入力欄に表示する
        if (state.kind === 'invest' && errors.fromAccountId) {
          errors.investFrom = errors.fromAccountId;
          delete errors.fromAccountId;
        }
        errorsUI.show(errors);
        showToast('入力内容を確認してください', { type: 'error' });
      } else {
        console.error(error);
        showToast(`保存できませんでした：${error.message}`, { type: 'error' });
      }
    }
  });

  // 削除（編集のときだけ）
  form.querySelector('[data-action="delete"]')?.addEventListener('click', async () => {
    const count = await countFuturePlans(existing.id, today);
    const ok = await confirmDialog({
      title: `「${existing.name}」を削除しますか？`,
      message: `${count ? `今日以降のまだ実績にしていない予定 ${count}件 も削除されます。\n` : ''}過去の予定と、実績にした記録（家計簿）はそのまま残ります。\n削除すると元に戻せません。`,
      confirmText: '削除',
      danger: true,
    });
    if (!ok) return;
    saving = true;
    setBusy(form, true);
    try {
      await deleteRecurring(existing.id, today);
      showToast('定期設定を削除しました');
      ctx.replace('#/recurrings');
    } catch (error) {
      saving = false;
      setBusy(form, false);
      console.error(error);
      showToast(`削除できませんでした：${error.message}`, { type: 'error' });
    }
  });

  function snapshot() {
    return formSnapshot(form, [state.kind, labelPicker.value]);
  }

  // パソコンでは、新規登録の画面を開いたらすぐ設定名を入力できるようにする
  return () => {
    if (!isEdit && window.matchMedia('(hover: hover) and (pointer: fine)').matches) els.name.focus();
  };
}

/** 投資商品の選択肢（証券口座ごとにまとめる） */
function holdingOptionsHTML(selectedId) {
  const list = getHoldings().filter((h) => !h.archived || h.id === selectedId);
  const groups = new Map();
  for (const h of list) {
    const key = h.accountId || '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(h);
  }
  const options = [...groups.entries()]
    .map(
      ([accountId, items]) =>
        `<optgroup label="${escapeHTML(accountName(findAccount(accountId)))}">${items
          .map(
            (h) =>
              `<option value="${escapeHTML(h.id)}"${h.id === selectedId ? ' selected' : ''}>${escapeHTML(holdingName(h))}${
                h.archived ? '（使っていない商品）' : ''
              }</option>`,
          )
          .join('')}</optgroup>`,
    )
    .join('');
  return `<option value=""${selectedId ? '' : ' selected'}>指定しない</option>${options}`;
}

/** 1行の入力欄（ラベル・入力・エラー表示） */
function itemHTML({ id, label, field, control, attrs = '' }) {
  return `
    <div class="form-item" ${field ? `data-field="${field}"` : ''} ${attrs}>
      <div class="form-row">
        <label for="${id}">${label}</label>
        ${control}
      </div>
      ${field ? `<p class="field-error" data-error-for="${field}" aria-live="polite"></p>` : ''}
    </div>`;
}

function template({ isEdit, existing }) {
  const options = (list) => list.map((o) => `<option value="${o.id}">${escapeHTML(o.label)}</option>`).join('');
  return `
    <form class="tx-form plan-form" novalidate>
      ${formNavHTML(isEdit ? '定期設定を編集' : '定期設定を追加')}

      <div class="segmented plan-kinds" data-role="kinds" aria-label="定期設定の種類">
        ${RECURRING_KINDS.map((k) => `<button type="button" data-kind="${k.id}">${escapeHTML(k.short)}</button>`).join('')}
      </div>
      <p class="field-error" data-error-for="kind" aria-live="polite"></p>

      <div class="card form-group">
        ${itemHTML({
          id: 'r-name',
          label: '設定名',
          field: 'name',
          control: '<input id="r-name" type="text" maxlength="50" autocomplete="off" enterkeyhint="next" data-focus-for="name">',
        })}
        ${timeFieldsHTML('r')}
      </div>

      ${labelFieldHTML()}

      ${amountCardHTML({ label: '金額（毎回の金額。空欄なら「金額未定」）' })}

      <section class="card form-group" aria-labelledby="repeat-title">
        <h2 class="card-title" id="repeat-title">繰り返し</h2>
        ${itemHTML({ id: 'r-frequency', label: '周期', field: 'frequency', control: `<select id="r-frequency" data-focus-for="frequency">${options(FREQUENCIES)}</select>` })}
        ${itemHTML({
          id: 'r-interval',
          label: '間隔',
          field: 'interval',
          attrs: 'data-show="interval"',
          control: '<input id="r-interval" type="text" inputmode="numeric" maxlength="2" placeholder="例：2" autocomplete="off" data-focus-for="interval">',
        })}
        ${itemHTML({ id: 'r-unit', label: '単位', field: 'intervalUnit', attrs: 'data-show="interval"', control: `<select id="r-unit" data-focus-for="intervalUnit">${options(INTERVAL_UNITS)}</select>` })}
        ${itemHTML({
          id: 'r-weekday',
          label: '曜日',
          field: 'weekday',
          attrs: 'data-show="weekday"',
          control: `<select id="r-weekday" data-focus-for="weekday">${WEEKDAY_ORDER.map((w) => `<option value="${w}">${WEEKDAY_LABELS[w]}曜日</option>`).join('')}</select>`,
        })}
        ${itemHTML({
          id: 'r-month',
          label: '月',
          field: 'month',
          attrs: 'data-show="month"',
          control: `<select id="r-month" data-focus-for="month">${Array.from({ length: 12 }, (_, i) => `<option value="${i + 1}">${i + 1}月</option>`).join('')}</select>`,
        })}
        ${itemHTML({ id: 'r-day', label: '日にち', field: 'monthDay', attrs: 'data-show="day"', control: '<select id="r-day" data-focus-for="monthDay"></select>' })}
        ${itemHTML({ id: 'r-weekend', label: '土日の場合', control: `<select id="r-weekend">${options(WEEKEND_RULES)}</select>` })}
        ${itemHTML({ id: 'r-start', label: '開始日', field: 'startDate', control: '<input id="r-start" type="date" required data-focus-for="startDate">' })}
        <div class="form-item">
          <label class="form-row switch-row" for="r-has-end">
            <span>終了日を決める<small>オフなら、停止・削除するまで続きます</small></span>
            <input id="r-has-end" type="checkbox" class="switch">
          </label>
        </div>
        ${itemHTML({ id: 'r-end', label: '終了日', field: 'endDate', attrs: 'data-role="end-item" hidden', control: '<input id="r-end" type="date" data-focus-for="endDate">' })}
      </section>
      <p class="hint card-hint" data-role="preview"></p>
      <p class="hint">毎月31日（月末）の設定は、31日がない月は月末になります。毎年2月29日の設定は、うるう年でない年は2月28日になります。「土日の場合」は祝日には対応していません。</p>

      <!-- 収入・支出 -->
      <div class="card form-group" data-section="expense income">
        ${itemHTML({ id: 'r-category', label: 'カテゴリー', field: 'categoryId', control: '<select id="r-category" data-focus-for="categoryId"></select>' })}
        <div class="form-item" data-role="sub-item" hidden>
          <div class="form-row">
            <label for="r-sub">小カテゴリー</label>
            <select id="r-sub"></select>
          </div>
        </div>
        <div class="form-item" data-field="paymentMethod">
          <div class="form-row">
            <label for="r-method" data-role="method-label">支払方法</label>
            <select id="r-method" data-focus-for="paymentMethod"></select>
          </div>
          <p class="field-error" data-error-for="paymentMethod" aria-live="polite"></p>
        </div>
        <div class="form-item" data-field="accountId" data-role="account-item">
          <div class="form-row">
            <label for="r-account" data-role="account-label">支払元</label>
            <select id="r-account" data-focus-for="accountId"></select>
          </div>
          <p class="field-error" data-error-for="accountId" aria-live="polite"></p>
        </div>
      </div>

      <!-- 振替 -->
      <div class="card form-group" data-section="transfer">
        ${itemHTML({ id: 'r-from', label: '振替元', field: 'fromAccountId', control: '<select id="r-from" data-focus-for="fromAccountId"></select>' })}
        ${itemHTML({ id: 'r-to', label: '振替先', field: 'toAccountId', control: '<select id="r-to" data-focus-for="toAccountId"></select>' })}
      </div>

      <!-- 積立 -->
      <div class="card form-group" data-section="invest">
        ${itemHTML({ id: 'r-holding', label: '投資商品', field: 'holdingId', control: '<select id="r-holding" data-focus-for="holdingId"></select>' })}
        ${itemHTML({ id: 'r-invest-from', label: '支払元', field: 'investFrom', control: '<select id="r-invest-from" data-focus-for="investFrom"></select>' })}
      </div>

      <!-- クレジットカード（支出・クレカ積立のときだけ表示） -->
      <div class="card form-group" data-role="card-item" hidden>
        ${itemHTML({ id: 'r-card', label: 'カード', field: 'cardId', control: '<select id="r-card" data-focus-for="cardId"></select>' })}
      </div>

      <p class="hint plan-hint" data-role="kind-hint"></p>

      <div class="card form-group">
        <div class="form-item">
          <div class="form-row">
            <label for="r-location">場所</label>
            <input id="r-location" type="text" maxlength="100" autocomplete="off" placeholder="任意" enterkeyhint="next">
          </div>
        </div>
        <div class="form-item">
          <div class="form-row is-column">
            <label for="r-memo">メモ</label>
            <textarea id="r-memo" rows="2" maxlength="1000" placeholder="自由にメモできます（作る予定にもコピーされます）"></textarea>
          </div>
        </div>
      </div>

      <div class="card form-group" data-role="auto-card">
        <div class="form-item" data-field="autoComplete">
          <label class="form-row switch-row" for="r-auto">
            <span>予定日になったら自動で実績にする<small>オンにすると、オンにした日以降の予定が、予定日にこの内容のまま家計簿に記録され、残高に反映されます。金額が毎回同じで、必ず支払う（受け取る）ものだけにしてください。</small></span>
            <input id="r-auto" type="checkbox" class="switch" data-focus-for="autoComplete">
          </label>
          <p class="field-error" data-error-for="autoComplete" aria-live="polite"></p>
        </div>
      </div>
      <p class="hint plan-hint">予定は今日から3か月先まで自動で作ります。予定だけでは残高や収支は変わりません（「実績にする」を押したときに反映されます）。${
        isEdit
          ? '\n保存すると、今日以降のまだ実績にしていない予定は、新しい内容で作り直されます（1回分だけ変えた予定も元に戻ります）。過去の予定と、実績にした記録（家計簿）は変わりません。'
          : ''
      }</p>

      <div class="form-actions">
        <button type="submit" class="btn btn-primary">${isEdit ? '変更を保存' : '登録する'}</button>
        ${isEdit ? '<button type="button" class="btn btn-destructive" data-action="delete">この定期設定を削除</button>' : ''}
      </div>
      ${
        isEdit
          ? `<p class="meta-info">登録日時：${escapeHTML(formatDateTime(existing.createdAt))}<br>最終更新：${escapeHTML(formatDateTime(existing.updatedAt))}</p>`
          : ''
      }
    </form>`;
}
