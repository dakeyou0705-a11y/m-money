// =============================================================
// plan-form.js : 予定の登録・編集・削除の画面【STEP 3】
//
// ・#/plan/new[/<日付>]     … 予定の新規登録（カレンダーから開くと、その日付が入る）
// ・#/plan/<ID>             … 予定の編集・削除
// ・#/plan/<ID>/complete    … 予定を実績にする（支出・収入・振替・投資の入力画面を開く）
//
// 予定は家計簿の記録（実績）とは別に保存します。登録しても残高・収支は変わりません。
// 「実績にする」と取引として保存され、そこで初めて家計簿と残高に反映されます。
// 1つの予定は1回だけ実績にできます（二重登録の防止）。
//
// 【STEP 7】ラベル（色分け）・終日／時刻・場所 を入力できます。
// 【STEP 10-4】チェックリストを付けられます。編集画面から「コピー」「送る」を開けます（plan-copy.js）。
// 【STEP 12-2】支出・収入・その他の予定は、「開始日」と「終了日」を選べます（何日から何日まで）。
//   ・最初は同じ日。1日だけの予定は、開始日だけ選べばよい（終了日も一緒に動く）。
//   ・何日も続く予定でも、金額は開始日に1回だけ数えます。
// =============================================================

import { categoriesOfType, findCategory } from '../categories.js';
import { accountName, findAccount, getHoldings, holdingName } from '../assets.js';
import { getTransaction, paymentMethodsFor } from '../transactions.js';
import { PLAN_KINDS, canComplete, canSpan, daysBetween, deletePlan, getPlan, isOverdue, planEndDate, planTimeText, savePlan } from '../plans.js';
import { getCards } from '../cards.js';
import { findRecurring } from '../recurrings.js';
import { cardOptionsHTML, defaultCardId } from './card-common.js';
import { confirmDialog, showToast } from '../ui.js';
import {
  addDays,
  escapeHTML,
  formatAmountInput,
  formatDateLabel,
  formatDateTime,
  formatYen,
  isValidDateString,
  parseAmountInput,
  todayString,
} from '../utils.js';
import { planStatusBadge, signedAmount } from './components.js';
import { setupAmountPad } from './amount-pad.js';
import {
  accountOptionsHTML,
  amountCardHTML,
  createErrorHelpers,
  formNavHTML,
  formSnapshot,
  guardUnsavedChanges,
  notFoundTemplate,
  preventEnterSubmit,
  setBusy,
  takeCarried,
} from './form-common.js';
import { renderTransactionForm } from './transaction-form.js';
import { renderTransferForm } from './transfer-form.js';
import { renderInvestForm } from './invest-form.js';
import { checklistFieldHTML, setupChecklist } from './checklist.js';
import { labelFieldHTML, setupLabelPicker, setupTimeFields, timeFieldsHTML } from './plan-fields.js';

const CREDIT = '__credit__'; // 積立の支払元「クレジットカード（クレカ積立）」の値

const TITLE_PLACEHOLDERS = {
  expense: '例：家賃、電気代（空欄でもOK）',
  income: '例：給料、ボーナス（空欄でもOK）',
  transfer: '例：カードの引き落とし（空欄でもOK）',
  invest: '例：NISA積立（空欄でもOK）',
  event: '例：ライブ、旅行、歯医者',
};

const KIND_HINTS = {
  money:
    '予定は家計簿の記録とは別に保存します。登録しても残高や収支は変わりません。実際に支払った（受け取った）ときに「実績にする」を押すと、家計簿に記録されて残高に反映されます。',
  event:
    '「その他」の予定は、カレンダーに表示するだけのメモです（実績にはしません）。お金の動きがある予定は「支出」「収入」などを選んでください。\n毎週の授業・バイトなど、繰り返す予定は、メニューの「定期設定」で種類「その他」を選ぶと自動で作られます。',
};

const REPEAT_NOTE = '毎月の給料・家賃など、繰り返しの予定は、メニューの「定期設定」で登録すると自動で作られます。';

/* =============================================================
 * 予定の登録・編集
 * ============================================================= */

export async function renderPlanForm(root, ctx) {
  const isEdit = ctx.params[0] !== 'new';
  let existing = null;
  let linkedTx = null; // 実績にした取引
  if (isEdit) {
    existing = (await getPlan(ctx.params[0] || '')) || null;
    if (!existing) {
      root.innerHTML = notFoundTemplate('予定が見つかりませんでした');
      root.querySelector('[data-action="back"]').addEventListener('click', () => ctx.goBack('#/calendar'));
      return;
    }
    if (existing.status === 'done' && existing.transactionId) {
      linkedTx = (await getTransaction(existing.transactionId)) || null;
    }
  }

  const today = todayString();
  const presetDate = !isEdit && isValidDateString(ctx.params[1]) ? ctx.params[1] : today;
  const locked = existing?.status === 'done'; // 実績にした予定は、種類を変えられない
  // 文章入力の「入力画面で直す」から開いたときは、読み取った内容を最初に入れておく（新規登録のときだけ）【STEP 6】
  const draft = isEdit ? null : takeCarried().plan || null;
  const source = existing || draft; // 最初に入れる内容（編集：登録済みの予定 ／ 文章入力：読み取った内容）

  const state = {
    kind: source?.kind || 'expense',
    transferKind: source?.kind === 'transfer' ? source.transferKind || 'transfer' : 'transfer',
  };
  let saving = false;
  // 積立の支払元を自分で選んだか（選んでいなければ、投資商品の証券口座を自動で選ぶ）
  let investFromTouched = source?.kind === 'invest' && Boolean(source.fromAccountId || source.paidBy === 'credit');

  root.innerHTML = template({ isEdit, existing, linkedTx, locked, today });

  const form = root.querySelector('form');
  const els = {
    kinds: form.querySelector('[data-role="plan-kind"]'),
    title: form.querySelector('#p-title'),
    date: form.querySelector('#f-date'),
    amount: form.querySelector('#f-amount'),
    memo: form.querySelector('#f-memo'),
    sections: [...form.querySelectorAll('[data-section]')],
    // 支出・収入
    category: form.querySelector('#p-category'),
    subItem: form.querySelector('[data-role="sub-item"]'),
    sub: form.querySelector('#p-sub'),
    method: form.querySelector('#p-method'),
    methodLabel: form.querySelector('[data-role="method-label"]'),
    accountItem: form.querySelector('[data-role="account-item"]'),
    accountLabel: form.querySelector('[data-role="account-label"]'),
    account: form.querySelector('#p-account'),
    creditHint: form.querySelector('[data-role="credit-hint"]'),
    // 振替
    transferKind: form.querySelector('[data-role="transfer-kind"]'),
    fromLabel: form.querySelector('[data-role="from-label"]'),
    from: form.querySelector('#p-from'),
    toItem: form.querySelector('[data-role="to-item"]'),
    to: form.querySelector('#p-to'),
    // 積立
    holding: form.querySelector('#p-holding'),
    investFrom: form.querySelector('#p-invest-from'),
    // クレジットカード（支出・クレカ積立）
    cardItem: form.querySelector('[data-role="card-item"]'),
    card: form.querySelector('#p-card'),
    // 補足
    kindHint: form.querySelector('[data-role="kind-hint"]'),
    // 開始日・終了日【STEP 12-2】
    dateLabel: form.querySelector('[data-role="date-label"]'),
    endDateItem: form.querySelector('[data-role="end-date-item"]'),
    endDate: form.querySelector('#p-end-date'),
    spanNote: form.querySelector('[data-role="span-note"]'),
    spanAmountNote: form.querySelector('[data-role="span-amount-note"]'),
    location: form.querySelector('#p-location'), // 【STEP 7】
  };
  const errorsUI = createErrorHelpers(form);

  // ---------- 初期値を入れる ----------
  const kindOf = (k) => source?.kind === k;
  els.title.value = source?.title || '';
  els.date.value = (isValidDateString(source?.date) && source.date) || presetDate;
  els.amount.value = source?.amount ? formatAmountInput(String(source.amount)) : '';
  els.memo.value = source?.memo || '';

  // 【STEP 7】ラベル・終日／時刻・場所
  const labelPicker = setupLabelPicker(form.querySelector('[data-role="label-picker"]'), source?.labelId, () => errorsUI.clear('labelId'));
  const timeFields = setupTimeFields(form, source, errorsUI);
  // 終了日【STEP 12-2】。1日だけの予定は、開始日と同じ日を入れておく
  els.endDate.value = isValidDateString(source?.endDate) && source.endDate > els.date.value ? source.endDate : els.date.value;
  let span = daysBetween(els.date.value, els.endDate.value); // 開始日から終了日までの日数（1日だけなら 0。終了日のほうが前なら null）
  els.location.value = source?.location || '';
  const checklist = setupChecklist(form, source, errorsUI); // 【STEP 10-4】

  renderCategoryOptions(source?.categoryId, source?.subcategoryId);
  renderMethodOptions(source?.paymentMethod);
  els.account.innerHTML = accountOptionsHTML({ selectedId: source?.accountId || '', noneOption: '指定しない' });
  els.account.value = findAccount(source?.accountId) ? source.accountId : '';

  const transferFrom = kindOf('transfer') ? source.fromAccountId : '';
  const transferTo = kindOf('transfer') ? source.toAccountId : '';
  els.from.innerHTML = accountOptionsHTML({ selectedId: transferFrom || '', noneOption: '指定しない' });
  els.from.value = findAccount(transferFrom) ? transferFrom : '';
  els.to.innerHTML = accountOptionsHTML({ selectedId: transferTo || '', noneOption: '指定しない' });
  els.to.value = findAccount(transferTo) ? transferTo : '';

  els.holding.innerHTML = holdingOptionsHTML(kindOf('invest') ? source.holdingId : '');
  const investFrom = kindOf('invest') ? (source.paidBy === 'credit' ? CREDIT : source.fromAccountId) : '';
  renderInvestFrom(investFrom || '');
  els.card.innerHTML = cardOptionsHTML(existing ? existing.cardId || '' : draft?.cardId || defaultCardId());

  applyKind();

  const initialSnapshot = snapshot();
  const isDirty = () => !saving && (Boolean(draft) || snapshot() !== initialSnapshot);

  // ---------- 表示の更新 ----------

  /** 予定の種類に合わせて、表示する入力欄を切り替える */
  function applyKind() {
    const isCashflow = state.kind === 'expense' || state.kind === 'income';
    form.dataset.type = isCashflow ? state.kind : 'plan';
    els.kinds.querySelectorAll('[data-plan-kind]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.planKind === state.kind));
    });
    els.sections.forEach((el) => {
      el.hidden = !el.dataset.section.split(' ').includes(state.kind);
    });
    els.title.placeholder = TITLE_PLACEHOLDERS[state.kind];
    els.methodLabel.textContent = state.kind === 'income' ? '受取方法' : '支払方法';
    els.accountLabel.textContent = state.kind === 'income' ? '入金先' : '支払元';
    els.kindHint.textContent = state.kind === 'event' ? KIND_HINTS.event : `${KIND_HINTS.money}\n${REPEAT_NOTE}`;
    refreshCashflow();
    applyTransferKind();
    refreshDates();
  }

  /** 開始日・終了日の表示（終了日があるのは、支出・収入・その他の予定）【STEP 12-2】 */
  function refreshDates() {
    const spans = canSpan(state.kind);
    els.endDateItem.hidden = !spans;
    els.dateLabel.textContent = spans ? '開始日' : '日付';
    // 開始日より前は選べないようにする（変わったときだけ。毎回入れ直すと、キーボードで日付を打っている途中の数字が消える）
    if (els.endDate.min !== els.date.value) els.endDate.min = els.date.value;
    const days = spans && span > 0 ? span + 1 : 1;
    els.spanNote.hidden = days === 1;
    els.spanNote.textContent = `${days}日間の予定です。カレンダーには、毎日表示します。`;
    els.spanAmountNote.hidden = days === 1 || state.kind === 'event';
    els.spanAmountNote.textContent = `金額は、${days}日間の合計を入れてください。日数分にはせず、開始日に1回だけ数えます。`;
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

  /** 小カテゴリーの選択肢（小カテゴリーがある大カテゴリーを選んだときだけ表示） */
  function renderSubOptions(selectedSub) {
    const subs = findCategory(els.category.value)?.subs || [];
    els.subItem.hidden = subs.length === 0;
    els.sub.innerHTML = `<option value="">指定なし</option>${subs
      .map((s) => `<option value="${escapeHTML(s.id)}">${escapeHTML(s.name)}</option>`)
      .join('')}`;
    els.sub.value = subs.some((s) => s.id === selectedSub) ? selectedSub : '';
  }

  /** 支払方法（受取方法）の選択肢 */
  function renderMethodOptions(selected) {
    const methods = paymentMethodsFor(state.kind === 'income' ? 'income' : 'expense');
    els.method.innerHTML = `<option value="">指定しない</option>${methods
      .map((m) => `<option value="${escapeHTML(m.id)}">${escapeHTML(m.name)}</option>`)
      .join('')}`;
    els.method.value = methods.some((m) => m.id === selected) ? selected : '';
  }

  /** クレジットカードの支出は、口座を選ばない（使った時点では口座の残高は減らないため） */
  function refreshCashflow() {
    const isCredit = state.kind === 'expense' && els.method.value === 'credit';
    els.accountItem.hidden = isCredit;
    els.creditHint.hidden = !isCredit;
    refreshCard();
  }

  /** クレジットカードの支出・クレカ積立のときは「どのカードか」を選ぶ（実績にするとき、そのカードを選んだ状態にする） */
  function refreshCard() {
    const expenseCredit = state.kind === 'expense' && els.method.value === 'credit';
    const investCredit = state.kind === 'invest' && els.investFrom.value === CREDIT;
    els.cardItem.hidden = !(expenseCredit || investCredit) || getCards().length === 0;
  }

  function applyTransferKind() {
    const isCard = state.transferKind === 'card_payment';
    els.transferKind.querySelectorAll('[data-transfer-kind]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.transferKind === state.transferKind));
    });
    els.toItem.hidden = isCard;
    els.fromLabel.textContent = isCard ? '引き落とし口座' : '振替元';
  }

  /** 積立の支払元の選択肢（クレカ積立も選べる） */
  function renderInvestFrom(selectedId) {
    els.investFrom.innerHTML = `${accountOptionsHTML({ selectedId, noneOption: '指定しない' })}
      <optgroup label="その他"><option value="${CREDIT}">クレジットカード（クレカ積立）</option></optgroup>`;
    els.investFrom.value = selectedId === CREDIT || findAccount(selectedId) ? selectedId : '';
  }

  // ---------- 操作への反応 ----------

  els.kinds.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-plan-kind]');
    if (!btn || btn.disabled || btn.dataset.planKind === state.kind) return;
    const before = state.kind;
    state.kind = btn.dataset.planKind;
    // 支出⇔収入を切り替えたら、カテゴリー・支払方法の選択肢を入れ替える
    if ((before === 'income') !== (state.kind === 'income')) {
      renderCategoryOptions(null, null);
      renderMethodOptions(els.method.value);
    }
    errorsUI.clearAll();
    applyKind();
  });

  els.category.addEventListener('change', () => {
    errorsUI.clear('categoryId');
    renderSubOptions(null);
  });
  els.method.addEventListener('change', refreshCashflow);
  els.account.addEventListener('change', () => errorsUI.clear('accountId'));

  els.transferKind.addEventListener('click', (event) => {
    const kind = event.target.closest('[data-transfer-kind]')?.dataset.transferKind;
    if (!kind || kind === state.transferKind) return;
    state.transferKind = kind;
    errorsUI.clear('toAccountId');
    applyTransferKind();
  });
  els.from.addEventListener('change', () => {
    errorsUI.clear('fromAccountId');
    errorsUI.clear('toAccountId');
  });
  els.to.addEventListener('change', () => errorsUI.clear('toAccountId'));

  els.holding.addEventListener('change', () => {
    errorsUI.clear('holdingId');
    // 支払元をまだ選んでいなければ、その商品の証券口座を選んでおく
    const holding = getHoldings().find((h) => h.id === els.holding.value);
    if (!investFromTouched && holding?.accountId) renderInvestFrom(holding.accountId);
  });
  els.investFrom.addEventListener('change', () => {
    investFromTouched = true;
    errorsUI.clear('investFrom');
    refreshCard();
  });
  els.card.addEventListener('change', () => errorsUI.clear('cardId'));

  els.title.addEventListener('input', () => errorsUI.clear('title'));
  // 開始日を変えたら、終了日も同じ日数だけ動かす【STEP 12-2】
  els.date.addEventListener('input', () => {
    errorsUI.clear('date');
    errorsUI.clear('endDate');
    if (!isValidDateString(els.date.value)) return; // 入力の途中
    if (span !== null) els.endDate.value = addDays(els.date.value, span);
    else if (els.endDate.value >= els.date.value) span = daysBetween(els.date.value, els.endDate.value); // 終了日を先に選んでいたとき
    refreshDates();
  });
  els.endDate.addEventListener('input', () => {
    errorsUI.clear('endDate');
    const { value } = els.endDate;
    if (!value) span = 0; // 空欄にしたら、1日だけの予定
    else if (isValidDateString(value) && isValidDateString(els.date.value)) span = value >= els.date.value ? daysBetween(els.date.value, value) : null;
    refreshDates();
  });
  setupAmountPad(els.amount, { form, onChange: () => errorsUI.clear('amount') });
  preventEnterSubmit(form);
  guardUnsavedChanges(ctx, form, isDirty);

  /** 入力内容を、保存用の形にまとめる */
  function collectInput() {
    const amountText = els.amount.value.trim();
    const input = {
      kind: state.kind,
      title: els.title.value,
      date: els.date.value,
      amount: amountText === '' ? null : parseAmountInput(amountText), // 空欄なら「金額未定」
      memo: els.memo.value,
      // 【STEP 7】
      labelId: labelPicker.value,
      ...timeFields.collect(),
      endDate: canSpan(state.kind) ? els.endDate.value || null : null, // 【STEP 12-2】
      location: els.location.value,
      checklist: checklist.read(), // 【STEP 10-4】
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
      Object.assign(input, {
        transferKind: state.transferKind,
        fromAccountId: els.from.value || null,
        toAccountId: state.transferKind === 'card_payment' ? null : els.to.value || null,
      });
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

  /** 保存する（成功したら保存した予定、失敗したら null） */
  async function save() {
    errorsUI.clearAll();
    // 終了日が、途中まで（「2026/12/」など）しか入力されていないとき
    if (canSpan(state.kind) && els.endDate.validity.badInput) {
      errorsUI.show({ endDate: '終了日を最後まで入力してください。' });
      showToast('入力内容を確認してください', { type: 'error' });
      return null;
    }
    saving = true;
    setBusy(form, true);
    try {
      return await savePlan(collectInput(), existing);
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
      return null;
    }
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return; // 二重保存の防止
    const record = await save();
    if (!record) return;
    showToast(isEdit ? '変更を保存しました' : '予定を追加しました');
    ctx.goBack(`#/calendar/month/${record.date}`);
  });

  // 「実績にする」（編集画面の上のボタン）
  form.querySelector('[data-action="complete"]')?.addEventListener('click', async () => {
    if (saving) return;
    let plan = existing;
    if (isDirty()) {
      // 変更があれば、先に予定を保存してから実績の入力へ進む
      plan = await save();
      if (!plan) return;
    }
    if (!canComplete(plan)) {
      showToast('変更を保存しました');
      ctx.goBack(`#/calendar/month/${plan.date}`);
      return;
    }
    saving = true; // 画面を離れるので、未保存の確認は出さない
    ctx.replace(`#/plan/${encodeURIComponent(plan.id)}/complete`);
  });

  // 「コピー」「送る」（編集のときだけ）【STEP 10-4】。変更があれば、先に予定を保存してから進む
  const openWith = (page, move) => async () => {
    if (saving) return;
    let plan = existing;
    if (isDirty()) {
      plan = await save();
      if (!plan) return;
      showToast('変更を保存しました');
    }
    saving = true; // 画面を離れるので、未保存の確認は出さない
    move(`#/plan/${encodeURIComponent(plan.id)}/${page}`);
  };
  form.querySelector('[data-action="copy-plan"]')?.addEventListener('click', openWith('copy', (hash) => ctx.replace(hash))); // コピーしたあとは、カレンダーへ戻る
  form.querySelector('[data-action="send-plan"]')?.addEventListener('click', openWith('send', (hash) => { location.hash = hash; })); // 閉じると、この画面へ戻る

  // 削除（編集のときだけ）
  form.querySelector('[data-action="delete"]')?.addEventListener('click', async () => {
    const amountText = existing.amount ? `　${formatYen(existing.amount)}` : '';
    const ok = await confirmDialog({
      title: 'この予定を削除しますか？',
      message: `${planEndDate(existing) === existing.date ? formatDateLabel(existing.date) : planTimeText(existing)}　${existing.title}${amountText}\n削除すると元に戻せません。${
        existing.status === 'done' ? '\n実績にした記録（家計簿の取引）は削除されず、そのまま残ります。' : ''
      }${existing.recurringId ? '\n定期設定から作った予定です。この回だけ削除され、ほかの回の予定はそのまま残ります（この回は作り直されません）。' : ''}`,
      confirmText: '削除',
      danger: true,
    });
    if (!ok) return;
    saving = true;
    setBusy(form, true);
    try {
      await deletePlan(existing.id);
      showToast('予定を削除しました');
      ctx.goBack(`#/calendar/month/${existing.date}`);
    } catch (error) {
      saving = false;
      setBusy(form, false);
      console.error(error);
      showToast(`削除できませんでした：${error.message}`, { type: 'error' });
    }
  });

  function snapshot() {
    return formSnapshot(form, [state.kind, state.transferKind, labelPicker.value]);
  }

  // パソコンでは、新規登録の画面を開いたらすぐ予定名を入力できるようにする
  return () => {
    if (!isEdit && window.matchMedia('(hover: hover) and (pointer: fine)').matches) els.title.focus();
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

/** 定期設定から作った予定のお知らせ【STEP 4】 */
function recurringBannerHTML(plan) {
  const setting = findRecurring(plan.recurringId);
  const text = setting
    ? `定期設定「<a href="#/recurring/${encodeURIComponent(setting.id)}">${escapeHTML(setting.name)}</a>」から作った予定です。ここでの変更は、この回だけに反映されます。毎回の内容を変えるときは、定期設定を編集してください。`
    : '定期設定（削除済み）から作った予定です。';
  return `
    <div class="plan-banner recurring-banner" role="note">
      <span class="plan-banner-icon" aria-hidden="true">🔁</span>
      <span>${text}</span>
    </div>`;
}

/** 編集画面の上に出す「予定の状態」 */
function statusCardHTML(plan, linkedTx, today) {
  if (plan.kind === 'event') return '';
  const badge = planStatusBadge(plan, today);

  if (plan.status === 'done') {
    const body = linkedTx
      ? `${escapeHTML(formatDateLabel(linkedTx.date))}に <strong>${escapeHTML(signedAmount(linkedTx))}</strong> で家計簿に記録しました。`
      : '実績の記録が見つかりません。';
    return `
      <section class="card plan-status" aria-label="予定の状態">
        <p class="plan-status-head">${badge}</p>
        <p class="plan-status-text">${body}</p>
        <p class="plan-status-note">金額などを直すときは、実績の記録を編集してください。実績にした予定の種類は変更できません。</p>
        ${linkedTx ? `<a class="btn btn-secondary btn-small" href="#/edit/${encodeURIComponent(linkedTx.id)}">実績の記録を見る</a>` : ''}
      </section>`;
  }

  const text = isOverdue(plan, today)
    ? 'まだ家計簿に記録していません。支払った（受け取った）場合は「実績にする」で記録してください。予定が中止になった場合は、この予定を削除してください。'
    : 'まだ家計簿には記録していません（残高・収支には反映されていません）。';
  return `
    <section class="card plan-status ${isOverdue(plan, today) ? 'is-overdue' : ''}" aria-label="予定の状態">
      <p class="plan-status-head">${badge}</p>
      <p class="plan-status-text">${text}</p>
      <button type="button" class="btn btn-primary btn-small" data-action="complete">実績にする</button>
    </section>`;
}

function template({ isEdit, existing, linkedTx, locked, today }) {
  return `
    <form class="tx-form plan-form" novalidate>
      ${formNavHTML(isEdit ? '予定を編集' : '予定を追加')}

      ${isEdit && existing.recurringId ? recurringBannerHTML(existing) : ''}
      ${isEdit ? statusCardHTML(existing, linkedTx, today) : ''}

      <div class="segmented plan-kinds ${locked ? 'is-locked' : ''}" data-role="plan-kind" aria-label="予定の種類">
        ${PLAN_KINDS.map(
          (k) =>
            `<button type="button" data-plan-kind="${k.id}" ${locked && k.id !== existing.kind ? 'disabled' : ''}>${escapeHTML(k.label)}</button>`,
        ).join('')}
      </div>
      <p class="field-error" data-error-for="kind" aria-live="polite"></p>

      <div class="card form-group">
        <div class="form-item" data-field="title">
          <div class="form-row">
            <label for="p-title">予定名</label>
            <input id="p-title" type="text" maxlength="50" autocomplete="off" enterkeyhint="next" data-focus-for="title">
          </div>
          <p class="field-error" data-error-for="title" aria-live="polite"></p>
        </div>
        <div class="form-item" data-field="date">
          <div class="form-row">
            <label for="f-date" data-role="date-label">日付</label>
            <input id="f-date" type="date" required data-focus-for="date">
          </div>
          <p class="field-error" data-error-for="date" aria-live="polite"></p>
        </div>
        <!-- 終了日（支出・収入・その他の予定）【STEP 12-2】 -->
        <div class="form-item" data-field="endDate" data-role="end-date-item" hidden>
          <div class="form-row">
            <label for="p-end-date">終了日</label>
            <input id="p-end-date" type="date" data-focus-for="endDate">
          </div>
          <p class="span-note" data-role="span-note" aria-live="polite" hidden></p>
          <p class="field-error" data-error-for="endDate" aria-live="polite"></p>
        </div>
        ${timeFieldsHTML('p')}
      </div>

      ${labelFieldHTML()}

      ${amountCardHTML({ label: '金額（任意）' })}
      <p class="hint" data-role="span-amount-note" aria-live="polite" hidden></p>

      <!-- 支出・収入の予定 -->
      <div class="card form-group" data-section="expense income">
        <div class="form-item" data-field="categoryId">
          <div class="form-row">
            <label for="p-category">カテゴリー</label>
            <select id="p-category" data-focus-for="categoryId"></select>
          </div>
          <p class="field-error" data-error-for="categoryId" aria-live="polite"></p>
        </div>
        <div class="form-item" data-role="sub-item" hidden>
          <div class="form-row">
            <label for="p-sub">小カテゴリー</label>
            <select id="p-sub"></select>
          </div>
        </div>
        <div class="form-item">
          <div class="form-row">
            <label for="p-method" data-role="method-label">支払方法</label>
            <select id="p-method"></select>
          </div>
        </div>
        <div class="form-item" data-field="accountId" data-role="account-item">
          <div class="form-row">
            <label for="p-account" data-role="account-label">支払元</label>
            <select id="p-account" data-focus-for="accountId"></select>
          </div>
          <p class="field-error" data-error-for="accountId" aria-live="polite"></p>
        </div>
      </div>
      <p class="hint" data-section="expense" data-role="credit-hint" hidden>
        💳 クレジットカードの支出は、使った日の予定として登録します。後日の口座からの引き落としは、種類「振替」→「カードの引き落とし」で予定を登録できます。
      </p>

      <!-- 振替の予定 -->
      <div class="segmented" data-section="transfer" data-role="transfer-kind" aria-label="振替の種類">
        <button type="button" data-transfer-kind="transfer">口座間の移動</button>
        <button type="button" data-transfer-kind="card_payment">カードの引き落とし</button>
      </div>
      <div class="card form-group" data-section="transfer">
        <div class="form-item" data-field="fromAccountId">
          <div class="form-row">
            <label for="p-from" data-role="from-label">振替元</label>
            <select id="p-from" data-focus-for="fromAccountId"></select>
          </div>
          <p class="field-error" data-error-for="fromAccountId" aria-live="polite"></p>
        </div>
        <div class="form-item" data-field="toAccountId" data-role="to-item">
          <div class="form-row">
            <label for="p-to">振替先</label>
            <select id="p-to" data-focus-for="toAccountId"></select>
          </div>
          <p class="field-error" data-error-for="toAccountId" aria-live="polite"></p>
        </div>
      </div>

      <!-- 積立の予定 -->
      <div class="card form-group" data-section="invest">
        <div class="form-item" data-field="holdingId">
          <div class="form-row">
            <label for="p-holding">投資商品</label>
            <select id="p-holding" data-focus-for="holdingId"></select>
          </div>
          <p class="field-error" data-error-for="holdingId" aria-live="polite"></p>
        </div>
        <div class="form-item" data-field="investFrom">
          <div class="form-row">
            <label for="p-invest-from">支払元</label>
            <select id="p-invest-from" data-focus-for="investFrom"></select>
          </div>
          <p class="field-error" data-error-for="investFrom" aria-live="polite"></p>
        </div>
      </div>

      <!-- クレジットカード（支出・クレカ積立のときだけ表示） -->
      <div class="card form-group" data-role="card-item" hidden>
        <div class="form-item" data-field="cardId">
          <div class="form-row">
            <label for="p-card">カード</label>
            <select id="p-card" data-focus-for="cardId"></select>
          </div>
          <p class="field-error" data-error-for="cardId" aria-live="polite"></p>
        </div>
      </div>

      <div class="card form-group">
        <div class="form-item">
          <div class="form-row">
            <label for="p-location">場所</label>
            <input id="p-location" type="text" maxlength="100" autocomplete="off" placeholder="任意" enterkeyhint="next">
          </div>
        </div>
        <div class="form-item">
          <div class="form-row is-column">
            <label for="f-memo">メモ</label>
            <textarea id="f-memo" rows="2" maxlength="1000" placeholder="自由にメモできます"></textarea>
          </div>
        </div>
      </div>

      <!-- 【STEP 10-4】 -->
      ${checklistFieldHTML({
        note: existing?.recurringId
          ? '定期設定の内容を変える・停止する・削除すると、今日以降の予定は作り直され（または消え）、この回に付けたチェックリストも消えます。'
          : '',
      })}

      <p class="hint plan-hint" data-role="kind-hint"></p>

      <div class="form-actions">
        <button type="submit" class="btn btn-primary">${isEdit ? '変更を保存' : '予定を追加'}</button>
        ${
          isEdit
            ? `<div class="button-row plan-tools">
                 <button type="button" class="btn btn-secondary" data-action="copy-plan">📋 コピー</button>
                 <button type="button" class="btn btn-secondary" data-action="send-plan">💬 送る</button>
               </div>
               <button type="button" class="btn btn-destructive" data-action="delete">この予定を削除</button>`
            : ''
        }
      </div>
      ${
        isEdit
          ? `<p class="meta-info">登録日時：${escapeHTML(formatDateTime(existing.createdAt))}<br>最終更新：${escapeHTML(formatDateTime(existing.updatedAt))}${
              existing.doneAt ? `<br>実績にした日時：${escapeHTML(formatDateTime(existing.doneAt))}` : ''
            }</p>`
          : ''
      }
    </form>`;
}

/* =============================================================
 * 予定を実績にする  #/plan/<ID>/complete
 * 予定の種類に合わせて、支出・収入／振替／投資の入力画面を「予定の内容を入れた状態」で開く。
 * ============================================================= */

export async function renderPlanComplete(root, ctx) {
  const plan = (await getPlan(ctx.params[0] || '')) || null;
  if (!canComplete(plan)) {
    root.innerHTML = plan ? cannotCompleteTemplate(plan) : notFoundTemplate('予定が見つかりませんでした');
    root.querySelector('[data-action="back"]').addEventListener('click', () => ctx.goBack('#/calendar'));
    return undefined;
  }
  ctx.plan = plan;
  if (plan.kind === 'transfer') return renderTransferForm(root, ctx);
  if (plan.kind === 'invest') return renderInvestForm(root, ctx);
  return renderTransactionForm(root, ctx);
}

/** 実績にできない予定（すでに実績にした／「その他」の予定）を開いたとき */
function cannotCompleteTemplate(plan) {
  const done = plan.status === 'done';
  return `
    <header class="nav-bar">
      <button type="button" class="nav-btn" data-action="back">戻る</button>
      <h1 class="nav-title">予定を実績にする</h1>
      <span></span>
    </header>
    <div class="empty card">
      <div class="empty-icon" aria-hidden="true">${done ? '✅' : '📅'}</div>
      <p class="empty-title">${done ? 'この予定はすでに実績にしています' : '「その他」の予定は実績にできません'}</p>
      <p class="empty-message">${
        done
          ? '同じ予定を2回記録することはできません（二重登録の防止）。'
          : 'お金の動きがある場合は、予定の種類を「支出」「収入」などに変更してください。'
      }</p>
      ${
        done && plan.transactionId
          ? `<a class="btn btn-primary btn-inline" href="#/edit/${encodeURIComponent(plan.transactionId)}">実績の記録を見る</a>`
          : `<a class="btn btn-primary btn-inline" href="#/plan/${encodeURIComponent(plan.id)}">予定を開く</a>`
      }
    </div>`;
}
