// =============================================================
// transfer-form.js : 振替の登録・編集・削除の画面
//
// ・#/add/transfer          … 振替の新規登録
// ・#/add/transfer/<口座ID>  … 振替元を選んだ状態で新規登録
// ・#/edit/<ID>             … 振替の編集・削除
// ・#/card/<カードID>/pay/<2026-12> … カードの締め分の「引き落としを記録」（card-detail.js から開く）
//
// 振替は「お金の置き場所が変わるだけ」なので、収入・支出には含めません。
//   口座間の移動     … 振替元が減り、振替先が増える（総資産は変わらない）
//   カードの引き落とし … 引き落とし口座だけが減る（支出は使った日に記録済みのため、ここでは計上しない）
// =============================================================

import { accountName, findAccount, getAccounts } from '../assets.js';
import { deleteTransaction, listAllTransactions, saveTransaction } from '../transactions.js';
import { cardName, findCard, getCards, statementFor } from '../cards.js';
import { completePlan, planToFormValues } from '../plans.js';
import { confirmDialog, showToast } from '../ui.js';
import {
  escapeHTML,
  formatAmountInput,
  formatDateLabel,
  formatDateTime,
  formatMonthLabel,
  formatYen,
  isValidDateString,
  parseAmountInput,
  todayString,
} from '../utils.js';
import { cardOptionsHTML, defaultCardId, nearestStatementMonth, statementLabel, statementOptionsHTML } from './card-common.js';
import { setupAmountPad } from './amount-pad.js';
import {
  accountOptionsHTML,
  amountCardHTML,
  carryOver,
  createErrorHelpers,
  entryKindSwitchHTML,
  formNavHTML,
  guardUnsavedChanges,
  notFoundTemplate,
  planBannerHTML,
  planDeleteNote,
  preventEnterSubmit,
  setBusy,
  takeCarried,
} from './form-common.js';

const KIND_HINTS = {
  transfer:
    '振替は、お金の置き場所が変わるだけの記録です。収入・支出には含まれず、総資産も変わりません。（例：銀行から財布へ引き出し、銀行から証券口座へ入金、電子マネーへのチャージ）',
  card_payment:
    'クレジットカードで使った分は、使った日に支出として記録済みです。ここでは口座から引き落とされた金額だけを記録し、支出には含めません（二重計上の防止）。口座の残高だけが減ります。',
};

export async function renderTransferForm(root, ctx) {
  const isEdit = ctx.name === 'edit';
  const existing = isEdit ? ctx.existing || null : null;
  if (isEdit && !existing) {
    root.innerHTML = notFoundTemplate();
    root.querySelector('[data-action="back"]').addEventListener('click', () => ctx.goBack());
    return;
  }

  // 予定を実績にする場合は、予定の内容を最初に入れておく【STEP 3】
  const plan = !isEdit && ctx.plan ? planToFormValues(ctx.plan) : null;

  // カードの締め分の「引き落としを記録」から開いた場合（ctx.statement）
  const statement = !isEdit && !plan && ctx.statement ? ctx.statement : null;

  const activeAccounts = getAccounts().filter((a) => !a.archived);
  if (!isEdit && activeAccounts.length === 0) {
    root.innerHTML = noAccountTemplate(Boolean(plan));
    root.querySelector('[data-action="cancel"]').addEventListener('click', () => ctx.goBack());
    root.querySelector('[data-role="kind-switch"]')?.addEventListener('click', (event) => {
      const kind = event.target.closest('[data-kind]')?.dataset.kind;
      if (kind && kind !== 'transfer') ctx.replace(`#/add/${kind}`);
    });
    return;
  }

  // ---------- 初期値 ----------
  const presetFrom = !isEdit && findAccount(ctx.params[1]) ? ctx.params[1] : null;
  const firstOf = (kinds, exclude) => activeAccounts.find((a) => kinds.includes(a.kind) && a.id !== exclude)?.id;
  const defaultFrom = presetFrom || firstOf(['bank']) || activeAccounts[0].id;
  const defaultTo =
    firstOf(['cash'], defaultFrom) || activeAccounts.find((a) => a.id !== defaultFrom)?.id || '';

  // 前の画面から引き継いだ内容（種類の切り替え：金額・日付 ／ 文章入力の「入力画面で直す」：振替の種類・口座・カードも）【STEP 6】
  const carried = isEdit || plan || statement ? {} : takeCarried();
  const carriedFrom = findAccount(carried.fromAccountId) ? carried.fromAccountId : null;
  const carriedTo = findAccount(carried.toAccountId) ? carried.toAccountId : null;

  const state = {
    transferKind:
      existing?.transferKind || plan?.transferKind || (statement || carried.transferKind === 'card_payment' ? 'card_payment' : 'transfer'),
  };
  let saving = false;
  let fromTouched = isEdit || Boolean(plan?.fromAccountId) || Boolean(presetFrom) || Boolean(carriedFrom); // 引き落とし口座を自分で選んだか
  let statementTouched = isEdit || Boolean(statement); // 締め分を自分で選んだか（選んでいなければ日付に合わせて選び直す）
  // カードの締め分の利用額を表示するため、取引を読み込んでおく（カードを登録しているときだけ）
  const allTransactions = getCards().length > 0 ? await listAllTransactions() : [];

  root.innerHTML = template({ isEdit, existing, plan: plan ? ctx.plan : null, statement });
  const form = root.querySelector('form');
  const els = {
    kindSwitch: form.querySelector('[data-role="kind-switch"]'),
    transferKind: form.querySelector('[data-role="transfer-kind"]'),
    amount: form.querySelector('#f-amount'),
    date: form.querySelector('#f-date'),
    from: form.querySelector('#f-from'),
    fromLabel: form.querySelector('[data-role="from-label"]'),
    toItem: form.querySelector('[data-role="to-item"]'),
    to: form.querySelector('#f-to'),
    swap: form.querySelector('[data-action="swap"]'),
    hint: form.querySelector('[data-role="kind-hint"]'),
    memo: form.querySelector('#f-memo'),
    cardArea: form.querySelector('[data-role="card-area"]'),
    card: form.querySelector('#f-card'),
    statementItem: form.querySelector('[data-role="statement-item"]'),
    statement: form.querySelector('#f-statement'),
    statementHint: form.querySelector('[data-role="statement-hint"]'),
  };
  const errorsUI = createErrorHelpers(form);

  if (existing) els.amount.value = formatAmountInput(String(existing.amount));
  else if (plan) els.amount.value = plan.amount ? formatAmountInput(String(plan.amount)) : '';
  else if (statement) els.amount.value = statement.amount ? formatAmountInput(String(statement.amount)) : '';
  else els.amount.value = carried.amount || '';
  const statementDate = statement ? (statement.dueDate <= todayString() ? statement.dueDate : todayString()) : null;
  els.date.value = existing?.date || plan?.date || statementDate || carried.date || todayString();
  els.memo.value = existing?.memo || plan?.memo || '';
  const statementFrom = statement?.card.accountId && findAccount(statement.card.accountId) ? statement.card.accountId : null;
  renderFrom(existing ? existing.fromAccountId : plan?.fromAccountId || statementFrom || carriedFrom || defaultFrom);
  renderTo(existing ? existing.toAccountId || defaultTo : plan?.toAccountId || carriedTo || defaultTo);
  // カード・締め分（カードの引き落としのとき）
  const initialCard = existing ? existing.cardId || '' : statement ? statement.cardId : carried.cardId || defaultCardId();
  els.card.innerHTML = cardOptionsHTML(initialCard);
  renderStatements(existing?.statementMonth || statement?.statementMonth || null);
  applyTransferKind();
  if (!existing && !statement && !plan?.fromAccountId) applyCardAccount();

  const initialSnapshot = snapshot();
  const carriedInput = Boolean(carried.amount);
  const isDirty = () => !saving && (carriedInput || snapshot() !== initialSnapshot);

  // ---------- 表示の更新 ----------

  function renderFrom(selectedId) {
    els.from.innerHTML = accountOptionsHTML({ selectedId, noneOption: '選んでください' });
    els.from.value = findAccount(selectedId) ? selectedId : '';
  }

  /** 振替先の選択肢（振替元と同じ口座は選べない） */
  function renderTo(selectedId) {
    const excludeId = els.from.value || null;
    els.to.innerHTML = accountOptionsHTML({ selectedId, noneOption: '選んでください', excludeId });
    let value = selectedId && selectedId !== excludeId && findAccount(selectedId) ? selectedId : '';
    if (!value) value = getAccounts().find((a) => !a.archived && a.id !== excludeId)?.id || '';
    els.to.value = value;
  }

  function applyTransferKind() {
    const isCard = state.transferKind === 'card_payment';
    els.transferKind.querySelectorAll('[data-transfer-kind]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.transferKind === state.transferKind));
    });
    els.toItem.hidden = isCard;
    els.swap.closest('.swap-item').hidden = isCard;
    els.fromLabel.textContent = isCard ? '引き落とし口座' : '振替元';
    els.hint.textContent = KIND_HINTS[state.transferKind];
    els.cardArea.hidden = !isCard;
    updateStatementHint();
  }

  /** 締め分の選択肢（カードを選んだときだけ表示） */
  function renderStatements(selectedMonth) {
    const card = findCard(els.card.value);
    els.statementItem.hidden = !card;
    if (!card) {
      els.statement.innerHTML = '';
      updateStatementHint();
      return;
    }
    const date = isValidDateString(els.date.value) ? els.date.value : todayString();
    const month = selectedMonth || nearestStatementMonth(card, date);
    els.statement.innerHTML = statementOptionsHTML(card.id, month, date);
    els.statement.value = month;
    updateStatementHint();
  }

  /** カードを選んだら、引き落とし口座をカードの設定に合わせる（自分で選んでいないときだけ） */
  function applyCardAccount() {
    const card = findCard(els.card.value);
    if (!fromTouched && card?.accountId && findAccount(card.accountId)) {
      renderFrom(card.accountId);
      renderTo(els.to.value);
    }
  }

  /** 選んだ締め分の利用額と、すでに記録済みかどうか */
  function updateStatementHint() {
    const card = findCard(els.card.value);
    let text = '';
    if (state.transferKind === 'card_payment' && card && els.statement.value) {
      const s = statementFor(card, els.statement.value, allTransactions);
      text = `${statementLabel(card, s.statementMonth)}の利用額：${formatYen(s.amount)}（${s.usage.length}件）`;
      if (s.payment && s.payment.id !== existing?.id) {
        text += `\n⚠️ この締め分の引き落としは、すでに記録しています（${formatDateLabel(s.payment.date)}・${formatYen(s.payment.amount)}）。二重には記録できません。`;
      } else if (s.amount > 0 && !statement && !isEdit) {
        text += '\n金額は、実際に引き落とされた金額を入力してください。';
      }
    } else if (state.transferKind === 'card_payment' && !card) {
      text =
        getCards().length === 0
          ? 'カードを登録すると、どの締め分の引き落としかを記録でき、引き落とし予定がカレンダーに表示されます。'
          : 'カードを選ぶと、どの締め分の引き落としかを記録できます。';
    }
    els.statementHint.textContent = text;
    els.statementHint.hidden = !text;
  }

  // ---------- 操作への反応 ----------

  els.kindSwitch?.addEventListener('click', (event) => {
    const kind = event.target.closest('[data-kind]')?.dataset.kind;
    if (!kind || kind === 'transfer') return;
    carryOver({ amount: els.amount.value, date: els.date.value });
    ctx.replace(`#/add/${kind}`);
  });

  els.transferKind.addEventListener('click', (event) => {
    const kind = event.target.closest('[data-transfer-kind]')?.dataset.transferKind;
    if (!kind || kind === state.transferKind) return;
    state.transferKind = kind;
    errorsUI.clear('toAccountId');
    applyTransferKind();
  });

  els.from.addEventListener('change', () => {
    fromTouched = true;
    errorsUI.clear('fromAccountId');
    renderTo(els.to.value);
  });

  els.card.addEventListener('change', () => {
    errorsUI.clear('cardId');
    errorsUI.clear('statementMonth');
    renderStatements(null);
    applyCardAccount();
  });

  els.statement.addEventListener('change', () => {
    statementTouched = true;
    errorsUI.clear('statementMonth');
    updateStatementHint();
  });

  els.to.addEventListener('change', () => errorsUI.clear('toAccountId'));

  els.swap.addEventListener('click', () => {
    const from = els.from.value;
    const to = els.to.value;
    renderFrom(to);
    renderTo(from);
  });

  els.date.addEventListener('input', () => {
    errorsUI.clear('date');
    // 締め分を自分で選んでいなければ、日付に近い引き落とし日の締め分を選び直す
    if (!statementTouched && findCard(els.card.value) && isValidDateString(els.date.value)) renderStatements(null);
  });
  setupAmountPad(els.amount, { form, onChange: () => errorsUI.clear('amount') });
  preventEnterSubmit(form);
  guardUnsavedChanges(ctx, form, isDirty);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return;
    errorsUI.clearAll();

    const input = {
      type: 'transfer',
      transferKind: state.transferKind,
      amount: parseAmountInput(els.amount.value),
      date: els.date.value,
      fromAccountId: els.from.value || null,
      toAccountId: state.transferKind === 'card_payment' ? null : els.to.value || null,
      memo: els.memo.value,
      cardId: state.transferKind === 'card_payment' ? els.card.value || null : null,
      statementMonth: state.transferKind === 'card_payment' && els.card.value ? els.statement.value || null : null,
    };

    saving = true;
    setBusy(form, true);
    try {
      if (plan) await completePlan(plan.id, input); // 予定を実績にする（二重に実績にしないよう、予定と同時に保存）
      else await saveTransaction(input, existing);
      showToast(plan ? '実績にしました' : statement ? '引き落としを記録しました' : isEdit ? '変更を保存しました' : '振替を記録しました');
      ctx.goBack();
    } catch (error) {
      saving = false;
      setBusy(form, false);
      if (error.fieldErrors) {
        errorsUI.show(error.fieldErrors);
        showToast('入力内容を確認してください', { type: 'error' });
      } else {
        if (!error.duplicate) console.error(error); // 二重登録は想定どおりのお知らせなので、エラーとして記録しない
        showToast(`保存できませんでした：${error.message}`, { type: 'error' });
      }
    }
  });

  form.querySelector('[data-action="delete"]')?.addEventListener('click', async () => {
    const from = accountName(findAccount(existing.fromAccountId));
    const cardText = existing.cardId ? `${cardName(findCard(existing.cardId))}・${formatMonthLabel(existing.statementMonth)}締め分・` : '';
    const what =
      existing.transferKind === 'card_payment'
        ? `カードの引き落とし（${cardText}${from}）`
        : `${from} → ${accountName(findAccount(existing.toAccountId))}`;
    const ok = await confirmDialog({
      title: 'この振替を削除しますか？',
      message: `${formatDateLabel(existing.date)}　${what}　${formatYen(existing.amount)}\n削除すると元に戻せません。${planDeleteNote(existing)}`,
      confirmText: '削除',
      danger: true,
    });
    if (!ok) return;
    saving = true;
    setBusy(form, true);
    try {
      await deleteTransaction(existing.id);
      showToast('削除しました');
      ctx.goBack();
    } catch (error) {
      saving = false;
      setBusy(form, false);
      showToast(`削除できませんでした：${error.message}`, { type: 'error' });
    }
  });

  function snapshot() {
    return JSON.stringify([
      state.transferKind,
      els.amount.value,
      els.date.value,
      els.from.value,
      els.to.value,
      els.memo.value,
      els.card.value,
      els.statement.value,
    ]);
  }

  return () => {
    if (!isEdit && window.matchMedia('(hover: hover) and (pointer: fine)').matches) els.amount.focus();
  };
}

function statementBannerHTML(statement) {
  return `
    <div class="plan-banner card-banner" role="note">
      <span class="plan-banner-icon" aria-hidden="true">💳</span>
      <span>「<strong>${escapeHTML(statement.card.name)}</strong>」の${escapeHTML(statementLabel(statement.card, statement.statementMonth))}の引き落としを記録します。利用額は <strong>${escapeHTML(formatYen(statement.amount))}</strong>（${statement.usage.length}件）です。実際に引き落とされた金額・日付を確認して保存してください。保存すると口座の残高が減ります（支出には入りません）。</span>
    </div>`;
}

function template({ isEdit, existing, plan, statement }) {
  let top = '';
  if (plan) top = planBannerHTML(plan);
  else if (statement) top = statementBannerHTML(statement);
  else if (!isEdit) top = entryKindSwitchHTML('transfer');
  return `
    <form class="tx-form" data-type="transfer" novalidate>
      ${formNavHTML(plan ? '予定を実績にする' : statement ? '引き落としを記録' : isEdit ? '振替を編集' : '振替を記録')}
      ${top}

      <div class="segmented" data-role="transfer-kind" aria-label="振替の種類"${statement ? ' hidden' : ''}>
        <button type="button" data-transfer-kind="transfer">口座間の移動</button>
        <button type="button" data-transfer-kind="card_payment">カードの引き落とし</button>
      </div>

      ${amountCardHTML()}

      <div class="card form-group">
        <div class="form-item" data-field="date">
          <div class="form-row">
            <label for="f-date">日付</label>
            <input id="f-date" type="date" required data-focus-for="date">
          </div>
          <p class="field-error" data-error-for="date" aria-live="polite"></p>
        </div>
        <div class="form-item" data-field="fromAccountId">
          <div class="form-row">
            <label for="f-from" data-role="from-label">振替元</label>
            <select id="f-from" data-focus-for="fromAccountId"></select>
          </div>
          <p class="field-error" data-error-for="fromAccountId" aria-live="polite"></p>
        </div>
        <div class="form-item swap-item">
          <button type="button" class="swap-btn" data-action="swap" aria-label="振替元と振替先を入れ替える">⇅ 入れ替え</button>
        </div>
        <div class="form-item" data-field="toAccountId" data-role="to-item">
          <div class="form-row">
            <label for="f-to">振替先</label>
            <select id="f-to" data-focus-for="toAccountId"></select>
          </div>
          <p class="field-error" data-error-for="toAccountId" aria-live="polite"></p>
        </div>
      </div>

      <div class="card form-group" data-role="card-area" hidden>
        <div class="form-item" data-field="cardId">
          <div class="form-row">
            <label for="f-card">カード</label>
            <select id="f-card" data-focus-for="cardId"></select>
          </div>
          <p class="field-error" data-error-for="cardId" aria-live="polite"></p>
        </div>
        <div class="form-item" data-field="statementMonth" data-role="statement-item" hidden>
          <div class="form-row is-column">
            <label for="f-statement">どの締め分の引き落としか</label>
            <select id="f-statement" data-focus-for="statementMonth"></select>
          </div>
          <p class="field-error" data-error-for="statementMonth" aria-live="polite"></p>
        </div>
      </div>
      <p class="hint card-hint" data-role="statement-hint" hidden></p>

      <p class="hint" data-role="kind-hint"></p>

      <div class="card form-group">
        <div class="form-item">
          <div class="form-row is-column">
            <label for="f-memo">メモ</label>
            <textarea id="f-memo" rows="2" maxlength="1000" placeholder="例：ATMで引き出し、〇〇カード 12月分"></textarea>
          </div>
        </div>
      </div>

      <div class="form-actions">
        <button type="submit" class="btn btn-primary">${plan ? '実績として保存' : statement ? '引き落としを記録する' : isEdit ? '変更を保存' : '保存する'}</button>
        ${isEdit ? '<button type="button" class="btn btn-destructive" data-action="delete">この振替を削除</button>' : ''}
      </div>
      ${
        isEdit
          ? `<p class="meta-info">登録日時：${escapeHTML(formatDateTime(existing.createdAt))}<br>最終更新：${escapeHTML(formatDateTime(existing.updatedAt))}</p>`
          : ''
      }
    </form>`;
}

function noAccountTemplate(isPlan = false) {
  return `
    <header class="nav-bar">
      <button type="button" class="nav-btn" data-action="cancel">キャンセル</button>
      <h1 class="nav-title">振替を記録</h1>
      <span></span>
    </header>
    ${isPlan ? '' : entryKindSwitchHTML('transfer')}
    <div class="empty card">
      <div class="empty-icon" aria-hidden="true">🏦</div>
      <p class="empty-title">まだ口座が登録されていません</p>
      <p class="empty-message">振替を記録するには、先に財布や銀行口座を登録してください。</p>
      <a class="btn btn-primary btn-inline" href="#/account/new/bank">口座を登録する</a>
    </div>`;
}
