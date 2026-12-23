// =============================================================
// invest-form.js : 投資の購入・積立／売却の登録・編集・削除の画面
//
// ・#/add/invest                 … 購入・積立の新規登録
// ・#/add/invest/buy/<商品ID>     … その商品の購入・積立
// ・#/add/invest/sell/<商品ID>    … その商品の売却
// ・#/edit/<ID>                  … 編集・削除
//
// 投資の購入は「支出」ではありません。口座のお金が投資資産に変わるだけです。
// 売却は、売却金額を「元本（取得金額）」と「売却益」に分けて記録します。
// =============================================================

import { accountName, findAccount, findHolding, getAccounts, getHoldings, holdingName } from '../assets.js';
import { loadAssetOverview } from '../balances.js';
import { deleteTransaction, saveTransaction } from '../transactions.js';
import { completePlan, planToFormValues } from '../plans.js';
import { confirmDialog, showToast } from '../ui.js';
import {
  escapeHTML,
  formatAmountInput,
  formatDateLabel,
  formatDateTime,
  formatQuantity,
  formatYen,
  parseAmountInput,
  parseQuantityInput,
  todayString,
} from '../utils.js';
import { setupAmountPad, setupNumberPad, syncPad } from './amount-pad.js';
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
import { cardHintText, cardOptionsHTML, defaultCardId } from './card-common.js';

const CREDIT = '__credit__'; // 支払元の選択肢「クレジットカード（クレカ積立）」の値

const MODE_HINTS = {
  buy: '投資の購入・積立は支出ではありません。支払元の残高が減り、同じ金額だけ投資資産が増えます（総資産は変わりません）。クレカ積立の場合は、後日の引き落としをカードの画面の「引き落としを記録」（または「振替」→「カードの引き落とし」）で記録してください。',
  sell: '売却代金を「元本（取得金額）」と「売却益」に分けて記録します。売却益は給料などの収入には含めず、投資の損益として管理します。',
};

export async function renderInvestForm(root, ctx) {
  const isEdit = ctx.name === 'edit';
  const existing = isEdit ? ctx.existing || null : null;
  if (isEdit && !existing) {
    root.innerHTML = notFoundTemplate();
    root.querySelector('[data-action="back"]').addEventListener('click', () => ctx.goBack());
    return;
  }

  // 予定を実績にする場合は、予定の内容を最初に入れておく（積立の予定は「購入・積立」）【STEP 3】
  const plan = !isEdit && ctx.plan ? planToFormValues(ctx.plan) : null;

  let mode = existing ? (existing.type === 'invest_sell' ? 'sell' : 'buy') : plan ? 'buy' : ctx.params[1] === 'sell' ? 'sell' : 'buy';
  const selectable = getHoldings().filter((h) => !h.archived || h.id === existing?.holdingId || h.id === plan?.holdingId);

  if (selectable.length === 0) {
    root.innerHTML = noHoldingTemplate(isEdit || Boolean(plan));
    root.querySelector('[data-action="cancel"]').addEventListener('click', () => ctx.goBack());
    root.querySelector('[data-role="kind-switch"]')?.addEventListener('click', (event) => {
      const kind = event.target.closest('[data-kind]')?.dataset.kind;
      if (kind && kind !== 'invest') ctx.replace(`#/add/${kind}`);
    });
    return;
  }

  const overview = await loadAssetOverview();
  let presetHolding = !isEdit && findHolding(ctx.params[2]) ? ctx.params[2] : null;
  if (plan && findHolding(plan.holdingId)) presetHolding = plan.holdingId;
  let saving = false;
  // 前の画面から引き継いだ内容（種類の切り替え：金額・日付 ／ 文章入力の「入力画面で直す」：支払元・カードも）【STEP 6】
  const carried = isEdit || plan ? {} : takeCarried();
  const carriedFrom = carried.paidBy === 'credit' ? CREDIT : findAccount(carried.fromAccountId) ? carried.fromAccountId : null;
  let accountTouched = isEdit || Boolean(plan && (plan.paidBy === 'credit' || plan.fromAccountId)) || Boolean(carriedFrom);
  let costTouched = isEdit;

  root.innerHTML = template({ isEdit, existing, selectable, plan: plan ? ctx.plan : null });
  const form = root.querySelector('form');
  const els = {
    kindSwitch: form.querySelector('[data-role="kind-switch"]'),
    mode: form.querySelector('[data-role="mode"]'),
    holding: form.querySelector('#f-holding'),
    status: form.querySelector('[data-role="holding-status"]'),
    amount: form.querySelector('#f-amount'),
    amountLabel: form.querySelector('[data-role="amount-label"]'),
    date: form.querySelector('#f-date'),
    fromItem: form.querySelector('[data-role="from-item"]'),
    from: form.querySelector('#f-from'),
    toItem: form.querySelector('[data-role="to-item"]'),
    to: form.querySelector('#f-to'),
    quantity: form.querySelector('#f-quantity'),
    quantityLabel: form.querySelector('[data-role="quantity-label"]'),
    costItem: form.querySelector('[data-role="cost-item"]'),
    cost: form.querySelector('#f-cost'),
    gain: form.querySelector('[data-role="gain"]'),
    hint: form.querySelector('[data-role="mode-hint"]'),
    memo: form.querySelector('#f-memo'),
    cardItem: form.querySelector('[data-role="card-item"]'),
    card: form.querySelector('#f-card'),
    cardHint: form.querySelector('[data-role="card-hint"]'),
  };
  const errorsUI = createErrorHelpers(form);

  // ---------- 初期値 ----------
  els.holding.value = existing?.holdingId || presetHolding || selectable.find((h) => !h.archived)?.id || '';
  if (existing) els.amount.value = formatAmountInput(String(existing.amount));
  else if (plan) els.amount.value = plan.amount ? formatAmountInput(String(plan.amount)) : '';
  else els.amount.value = carried.amount || '';
  els.date.value = existing?.date || plan?.date || carried.date || todayString();
  els.quantity.value = existing?.quantity != null ? String(existing.quantity) : '';
  els.cost.value = existing?.type === 'invest_sell' ? formatAmountInput(String(existing.costBasis)) : '';
  els.memo.value = existing?.memo || plan?.memo || '';

  els.card.innerHTML = cardOptionsHTML(existing ? existing.cardId || '' : plan?.cardId || carried.cardId || defaultCardId()); // クレカ積立のカード

  const holdingAccount = () => findHolding(els.holding.value)?.accountId || '';
  if (existing) renderFrom(existing.paidBy === 'credit' ? CREDIT : existing.fromAccountId);
  else if (plan) renderFrom(plan.paidBy === 'credit' ? CREDIT : plan.fromAccountId || holdingAccount());
  else renderFrom(carriedFrom || holdingAccount());
  renderTo(existing?.toAccountId || holdingAccount());
  applyMode();

  const initialSnapshot = snapshot();
  const carriedInput = Boolean(carried.amount);
  const isDirty = () => !saving && (carriedInput || snapshot() !== initialSnapshot);

  // ---------- 表示の更新 ----------

  function renderFrom(selectedId) {
    els.from.innerHTML = `${accountOptionsHTML({ selectedId, noneOption: '選んでください' })}
      <optgroup label="その他"><option value="${CREDIT}">クレジットカード（クレカ積立）</option></optgroup>`;
    els.from.value = selectedId === CREDIT || findAccount(selectedId) ? selectedId : '';
  }

  function renderTo(selectedId) {
    els.to.innerHTML = accountOptionsHTML({ selectedId, noneOption: '選んでください' });
    els.to.value = findAccount(selectedId) ? selectedId : '';
  }

  function applyMode() {
    const isSell = mode === 'sell';
    form.dataset.mode = mode;
    els.mode.querySelectorAll('[data-mode]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.mode === mode));
    });
    els.amountLabel.textContent = isSell ? '売却金額（受け取った金額）' : '購入金額';
    els.quantityLabel.textContent = isSell ? '売却数量（任意）' : '購入数量（任意）';
    els.fromItem.hidden = isSell;
    els.toItem.hidden = !isSell;
    els.costItem.hidden = !isSell;
    els.gain.hidden = !isSell;
    els.hint.textContent = MODE_HINTS[mode];
    updateCardItem();
    updateStatus();
    updateCost();
  }

  /** クレカ積立のときだけ、カードの選択と引き落とし予定を表示する */
  function updateCardItem() {
    const isCredit = mode === 'buy' && els.from.value === CREDIT;
    els.cardItem.hidden = !isCredit;
    const text = isCredit ? cardHintText(els.card.value, els.date.value) : '';
    els.cardHint.textContent = text;
    els.cardHint.hidden = !text;
  }

  /** 選んだ商品の現在の状況 */
  function updateStatus() {
    const row = overview.holdingById.get(els.holding.value);
    if (!row) {
      els.status.textContent = '';
      return;
    }
    els.status.textContent = `現在の状況：評価額 ${formatYen(row.valuation)} ／ 取得金額 ${formatYen(row.cost)} ／ 保有数量 ${formatQuantity(row.quantity)}`;
  }

  /** 売却した分の元本を自動で計算する（自分で入力した場合はそのまま） */
  function updateCost() {
    if (mode === 'sell' && !costTouched) {
      const row = overview.holdingById.get(els.holding.value);
      const amount = parseAmountInput(els.amount.value);
      const quantity = parseQuantityInput(els.quantity.value);
      let cost = '';
      if (row) {
        if (quantity && row.quantity) cost = Math.round((row.cost * Math.min(quantity, row.quantity)) / row.quantity);
        else if (Number.isInteger(amount) && row.valuation > 0) cost = Math.round(row.cost * Math.min(1, amount / row.valuation));
      }
      els.cost.value = cost === '' ? '' : formatAmountInput(String(cost));
      syncPad(els.cost);
    }
    updateGain();
  }

  function updateGain() {
    const amount = parseAmountInput(els.amount.value);
    const cost = parseAmountInput(els.cost.value);
    if (!Number.isInteger(amount) || !Number.isInteger(cost)) {
      els.gain.innerHTML = '売却益：<strong>—</strong>';
      return;
    }
    const gain = amount - cost;
    els.gain.innerHTML = `売却益：<strong class="${gain >= 0 ? 'is-positive' : 'is-negative'}">${formatYen(gain, { sign: true })}</strong>（売却金額 ${formatYen(amount)} − 元本 ${formatYen(cost)}）`;
  }

  // ---------- 操作への反応 ----------

  els.kindSwitch?.addEventListener('click', (event) => {
    const kind = event.target.closest('[data-kind]')?.dataset.kind;
    if (!kind || kind === 'invest') return;
    carryOver({ amount: els.amount.value, date: els.date.value });
    ctx.replace(`#/add/${kind}`);
  });

  els.mode.addEventListener('click', (event) => {
    const next = event.target.closest('[data-mode]')?.dataset.mode;
    if (!next || next === mode || isEdit || plan) return;
    mode = next;
    errorsUI.clearAll();
    applyMode();
  });

  els.holding.addEventListener('change', () => {
    errorsUI.clear('holdingId');
    if (!accountTouched) {
      renderFrom(holdingAccount());
      renderTo(holdingAccount());
    }
    updateCardItem();
    updateStatus();
    updateCost();
  });

  els.from.addEventListener('change', () => {
    accountTouched = true;
    errorsUI.clear('fromAccountId');
    updateCardItem();
  });
  els.card.addEventListener('change', () => {
    errorsUI.clear('cardId');
    updateCardItem();
  });
  els.to.addEventListener('change', () => {
    accountTouched = true;
    errorsUI.clear('toAccountId');
  });
  setupNumberPad(els.quantity, { form, kind: 'decimal' });
  els.quantity.addEventListener('input', () => {
    errorsUI.clear('quantity');
    updateCost();
  });
  els.date.addEventListener('input', () => {
    errorsUI.clear('date');
    updateCardItem();
  });

  setupAmountPad(els.amount, {
    form,
    onChange: () => {
      errorsUI.clear('amount');
      updateCost();
    },
  });
  setupAmountPad(els.cost, {
    form,
    onChange: () => {
      costTouched = true;
      errorsUI.clear('costBasis');
      updateGain();
    },
  });
  preventEnterSubmit(form);
  guardUnsavedChanges(ctx, form, isDirty);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return;
    errorsUI.clearAll();

    const quantity = parseQuantityInput(els.quantity.value);
    const base = {
      amount: parseAmountInput(els.amount.value),
      date: els.date.value,
      holdingId: els.holding.value || null,
      quantity,
      memo: els.memo.value,
    };
    const input =
      mode === 'sell'
        ? { ...base, type: 'invest_sell', toAccountId: els.to.value || null, costBasis: parseAmountInput(els.cost.value) }
        : {
            ...base,
            type: 'invest_buy',
            paidBy: els.from.value === CREDIT ? 'credit' : 'account',
            fromAccountId: els.from.value === CREDIT ? null : els.from.value || null,
            cardId: els.from.value === CREDIT ? els.card.value || null : null,
          };

    saving = true;
    setBusy(form, true);
    try {
      if (plan) await completePlan(plan.id, input); // 予定を実績にする（二重に実績にしないよう、予定と同時に保存）
      else await saveTransaction(input, existing);
      showToast(plan ? '実績にしました' : isEdit ? '変更を保存しました' : mode === 'sell' ? '売却を記録しました' : '購入を記録しました');
      ctx.goBack();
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

  form.querySelector('[data-action="delete"]')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: `この${existing.type === 'invest_sell' ? '売却' : '購入'}の記録を削除しますか？`,
      message: `${formatDateLabel(existing.date)}　${holdingName(findHolding(existing.holdingId))}　${formatYen(existing.amount)}\n削除すると元に戻せません。${planDeleteNote(existing)}`,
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
      mode,
      els.holding.value,
      els.amount.value,
      els.date.value,
      els.from.value,
      els.to.value,
      els.quantity.value,
      els.cost.value,
      els.memo.value,
      els.card.value,
    ]);
  }
}

function holdingOptionsHTML(holdings) {
  // 証券口座ごとにまとめる
  const groups = new Map();
  for (const h of holdings) {
    const key = h.accountId || '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(h);
  }
  return [...groups.entries()]
    .map(
      ([accountId, list]) =>
        `<optgroup label="${escapeHTML(accountName(findAccount(accountId)))}">${list
          .map((h) => `<option value="${escapeHTML(h.id)}">${escapeHTML(h.name)}${h.archived ? '（使っていない商品）' : ''}</option>`)
          .join('')}</optgroup>`,
    )
    .join('');
}

function template({ isEdit, existing, selectable, plan }) {
  // 編集中・予定の実績化では、購入／売却を切り替えられない
  const locked = isEdit || Boolean(plan);
  const lockedType = isEdit ? existing.type : 'invest_buy';
  return `
    <form class="tx-form" data-type="invest" novalidate>
      ${formNavHTML(plan ? '予定を実績にする' : isEdit ? '投資の記録を編集' : '投資を記録')}
      ${plan ? planBannerHTML(plan) : isEdit ? '' : entryKindSwitchHTML('invest')}

      <div class="segmented ${locked ? 'is-locked' : ''}" data-role="mode" aria-label="購入か売却か">
        <button type="button" data-mode="buy" ${locked && lockedType !== 'invest_buy' ? 'disabled' : ''}>購入・積立</button>
        <button type="button" data-mode="sell" ${locked && lockedType !== 'invest_sell' ? 'disabled' : ''}>売却</button>
      </div>

      <div class="card form-group">
        <div class="form-item" data-field="holdingId">
          <div class="form-row">
            <label for="f-holding">投資商品</label>
            <select id="f-holding" data-focus-for="holdingId">${holdingOptionsHTML(selectable)}</select>
          </div>
          <p class="field-error" data-error-for="holdingId" aria-live="polite"></p>
        </div>
      </div>
      <p class="status-text" data-role="holding-status"></p>

      ${amountCardHTML()}

      <div class="card form-group">
        <div class="form-item" data-field="date">
          <div class="form-row">
            <label for="f-date">日付</label>
            <input id="f-date" type="date" required data-focus-for="date">
          </div>
          <p class="field-error" data-error-for="date" aria-live="polite"></p>
        </div>
        <div class="form-item" data-field="fromAccountId" data-role="from-item">
          <div class="form-row">
            <label for="f-from">支払元</label>
            <select id="f-from" data-focus-for="fromAccountId"></select>
          </div>
          <p class="field-error" data-error-for="fromAccountId" aria-live="polite"></p>
        </div>
        <div class="form-item" data-field="cardId" data-role="card-item" hidden>
          <div class="form-row">
            <label for="f-card">カード</label>
            <select id="f-card" data-focus-for="cardId"></select>
          </div>
          <p class="field-error" data-error-for="cardId" aria-live="polite"></p>
        </div>
        <div class="form-item" data-field="toAccountId" data-role="to-item">
          <div class="form-row">
            <label for="f-to">入金先</label>
            <select id="f-to" data-focus-for="toAccountId"></select>
          </div>
          <p class="field-error" data-error-for="toAccountId" aria-live="polite"></p>
        </div>
        <div class="form-item" data-field="quantity">
          <div class="form-row">
            <label for="f-quantity" data-role="quantity-label">数量（任意）</label>
            <input id="f-quantity" type="text" inputmode="decimal" placeholder="口数・株数" maxlength="20" autocomplete="off" data-focus-for="quantity">
          </div>
          <p class="field-error" data-error-for="quantity" aria-live="polite"></p>
        </div>
        <div class="form-item" data-field="costBasis" data-role="cost-item">
          <div class="form-row">
            <label for="f-cost">売却した分の元本</label>
            <input id="f-cost" type="text" inputmode="numeric" placeholder="取得金額のうち" maxlength="13" autocomplete="off" data-focus-for="costBasis">
          </div>
          <p class="field-error" data-error-for="costBasis" aria-live="polite"></p>
        </div>
      </div>

      <p class="gain-line" data-role="gain" hidden></p>
      <p class="hint card-hint" data-role="card-hint" hidden></p>
      <p class="hint" data-role="mode-hint"></p>

      <div class="card form-group">
        <div class="form-item">
          <div class="form-row is-column">
            <label for="f-memo">メモ</label>
            <textarea id="f-memo" rows="2" maxlength="1000" placeholder="例：毎月のNISA積立"></textarea>
          </div>
        </div>
      </div>

      <div class="form-actions">
        <button type="submit" class="btn btn-primary">${plan ? '実績として保存' : isEdit ? '変更を保存' : '保存する'}</button>
        ${isEdit ? '<button type="button" class="btn btn-destructive" data-action="delete">この記録を削除</button>' : ''}
      </div>
      ${
        isEdit
          ? `<p class="meta-info">登録日時：${escapeHTML(formatDateTime(existing.createdAt))}<br>最終更新：${escapeHTML(formatDateTime(existing.updatedAt))}</p>`
          : ''
      }
    </form>`;
}

function noHoldingTemplate(isEdit) {
  const hasSecurities = getAccounts().some((a) => a.kind === 'securities' && !a.archived);
  return `
    <header class="nav-bar">
      <button type="button" class="nav-btn" data-action="cancel">キャンセル</button>
      <h1 class="nav-title">投資を記録</h1>
      <span></span>
    </header>
    ${isEdit ? '' : entryKindSwitchHTML('invest')}
    <div class="empty card">
      <div class="empty-icon" aria-hidden="true">📈</div>
      <p class="empty-title">まだ投資商品が登録されていません</p>
      <p class="empty-message">${
        hasSecurities
          ? '先に、持っている投資信託や株式を「投資商品」として登録してください。'
          : '先に証券口座を登録し、そのあと投資商品を登録してください。'
      }</p>
      <a class="btn btn-primary btn-inline" href="${hasSecurities ? '#/holding/new' : '#/account/new/securities'}">${
        hasSecurities ? '投資商品を登録する' : '証券口座を登録する'
      }</a>
    </div>`;
}
