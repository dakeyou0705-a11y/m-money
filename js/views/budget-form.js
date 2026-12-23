// =============================================================
// budget-form.js : 予算の設定画面【STEP 8】  #/budget/edit/<2026-12>
//
// ・月間予算（支出全体）と、カテゴリー（大カテゴリー）ごとの予算をまとめて入力します。
// ・保存すると「この月から」の予算になります。それより前の月の予算は変わりません。
//   （この月より後の月に別の予算を決めてある場合は、その月からはその予算になります）
// ・空欄にすると、この月から「予算なし」になります。
// ・予算はお金を動かしません。保存しても、残高・収支・予定・定期設定は変わりません。
// =============================================================

import { budgetAmountError, budgetKey, effectiveBudget, laterChanges, saveBudgets, summarizeSpending } from '../budgets.js';
import { categoriesOfType } from '../categories.js';
import { listTransactionsInMonth } from '../transactions.js';
import { showToast } from '../ui.js';
import { currentMonthKey, escapeHTML, formatAmountInput, formatMonthLabel, formatYen, isValidMonthKey, parseAmountInput, shiftMonth } from '../utils.js';
import { categoryIcon } from './components.js';
import { setupAmountPad } from './amount-pad.js';
import {
  createErrorHelpers,
  formNavHTML,
  formSnapshot,
  guardUnsavedChanges,
  preventEnterSubmit,
  setBusy,
  takeCarried,
} from './form-common.js';

export async function renderBudgetForm(root, ctx) {
  const monthKey = isValidMonthKey(ctx.params[1]) ? ctx.params[1] : currentMonthKey();
  const prevMonth = shiftMonth(monthKey, -1);
  const [monthItems, prevItems] = await Promise.all([listTransactionsInMonth(monthKey), listTransactionsInMonth(prevMonth)]);
  const spent = summarizeSpending(monthItems);
  const prevSpent = summarizeSpending(prevItems);

  // 入力欄の一覧（月間予算 ＋ 支出の大カテゴリー）
  const fields = [
    { field: 'total', key: budgetKey('total'), scope: 'total', categoryId: null, label: '月間予算', category: null, used: spent.expense, prevUsed: prevSpent.expense },
    ...categoriesOfType('expense').map((c, i) => ({
      field: `cat-${i}`,
      key: budgetKey('category', c.id),
      scope: 'category',
      categoryId: c.id,
      label: c.name,
      category: c,
      used: spent.byCategory.get(c.id) || 0,
      prevUsed: prevSpent.byCategory.get(c.id) || 0,
    })),
  ];

  let saving = false;
  root.innerHTML = template(monthKey, fields);
  const form = root.querySelector('form');
  const errorsUI = createErrorHelpers(form);
  const inputOf = (f) => form.querySelector(`[data-field="${f.field}"] input`);
  const sumEl = form.querySelector('[data-role="sum"]');

  // 今の予算を入れておく
  for (const f of fields) {
    const current = effectiveBudget(f.key, monthKey);
    inputOf(f).value = current ? formatAmountInput(String(current.amount)) : '';
  }
  const initialSnapshot = formSnapshot(form);

  // 文章入力の「入力画面で直す」から来たときは、読み取った金額を入れておく
  const carried = takeCarried().budget;
  if (carried) {
    const f = fields.find((x) => x.key === carried.key);
    if (f && carried.amount) inputOf(f).value = formatAmountInput(String(carried.amount));
  }

  /** 入力欄の値（空欄は null、正しくなければ NaN） */
  const valueOf = (f) => {
    const text = inputOf(f).value.trim();
    return text === '' ? null : parseAmountInput(text);
  };

  /** カテゴリー別予算の合計と、月間予算を超えていないかの表示 */
  function updateSum() {
    const total = valueOf(fields[0]);
    let sum = 0;
    let count = 0;
    for (const f of fields.slice(1)) {
      const v = valueOf(f);
      if (Number.isInteger(v)) {
        sum += v;
        count += 1;
      }
    }
    if (!count) {
      sumEl.innerHTML = '';
      return;
    }
    const over = Number.isInteger(total) && sum > total;
    sumEl.innerHTML = `
      <div class="info-row"><span>カテゴリー別予算の合計（${count}件）</span><strong>${formatYen(sum)}</strong></div>
      ${over ? `<p class="hint is-warning">⚠️ カテゴリー別予算の合計が、月間予算（${formatYen(total)}）を ${formatYen(sum - total)} 超えています。このままでも保存できます。</p>` : ''}`;
  }

  for (const f of fields) {
    setupAmountPad(inputOf(f), {
      form,
      onChange: () => {
        errorsUI.clear(f.field);
        updateSum();
      },
    });
  }
  updateSum();

  const isDirty = () => !saving && formSnapshot(form) !== initialSnapshot;
  preventEnterSubmit(form);
  guardUnsavedChanges(ctx, form, isDirty);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return; // 二重保存の防止
    errorsUI.clearAll();
    const errors = {};
    const changes = [];
    for (const f of fields) {
      const amount = valueOf(f);
      const error = Number.isNaN(amount) ? '金額は数字で入力してください。' : budgetAmountError(amount);
      if (error) errors[f.field] = error;
      else changes.push({ scope: f.scope, categoryId: f.categoryId, amount });
    }
    if (Object.keys(errors).length) {
      errorsUI.show(errors);
      showToast('入力内容を確認してください', { type: 'error' });
      return;
    }
    saving = true;
    setBusy(form, true);
    try {
      const count = await saveBudgets(monthKey, changes);
      showToast(count ? `予算を保存しました（${formatMonthLabel(monthKey)}から）` : '予算は変わっていません');
      ctx.goBack(`#/budget/${monthKey}`);
    } catch (error) {
      saving = false;
      setBusy(form, false);
      console.error(error);
      showToast(`保存できませんでした：${error.message}`, { type: 'error' });
    }
  });

  return () => {
    // 文章入力から来たときは、読み取った金額の欄を見えるようにする
    if (carried) {
      const f = fields.find((x) => x.key === carried.key);
      if (f) inputOf(f).scrollIntoView({ block: 'center' });
    }
  };
}

/** この月より後の月の予算の案内（例：2027年3月からは ¥25,000） */
function laterText(f, monthKey) {
  const later = laterChanges(f.key, monthKey);
  if (!later.length) return '';
  const parts = later.map((r) => `${formatMonthLabel(r.fromMonth)}からは${r.amount === null ? '予算なし' : formatYen(r.amount)}`);
  return `<p class="budget-ref is-later">📌 ${escapeHTML(parts.join('、'))}（その月からは、そちらの設定になります）</p>`;
}

function template(monthKey, fields) {
  const month = formatMonthLabel(monthKey);
  const prev = formatMonthLabel(shiftMonth(monthKey, -1));
  const fieldHTML = (f) => `
    <div class="form-item budget-field" data-field="${f.field}">
      <div class="form-row">
        <label for="b-${f.field}" class="budget-field-label">${f.category ? categoryIcon(f.category, 'is-small') : ''}<span>${escapeHTML(f.label)}</span></label>
        <input id="b-${f.field}" type="text" inputmode="numeric" placeholder="なし" maxlength="13" autocomplete="off" enterkeyhint="done" data-focus-for="${f.field}">
        <span class="budget-unit" aria-hidden="true">円</span>
      </div>
      <p class="budget-ref">${escapeHTML(month)}の支出 ${formatYen(f.used)}・${escapeHTML(prev)} ${formatYen(f.prevUsed)}</p>
      ${laterText(f, monthKey)}
      <p class="field-error" data-error-for="${f.field}" aria-live="polite"></p>
    </div>`;

  return `
    <form class="tx-form budget-form" novalidate>
      ${formNavHTML('予算の設定')}

      <p class="hint">${escapeHTML(month)}から適用します。${escapeHTML(prev)}までの予算は変わりません。空欄にすると、${escapeHTML(month)}から「予算なし」になります。</p>

      <h3 class="group-heading">月間予算（1か月の支出全体）</h3>
      <div class="card form-group">${fieldHTML(fields[0])}</div>

      <h3 class="group-heading">カテゴリー別予算（使う分だけ）</h3>
      <div class="card form-group">${fields.slice(1).map(fieldHTML).join('')}</div>
      <div class="card note-card budget-sum" data-role="sum" aria-live="polite"></div>

      <p class="hint plan-hint">使った金額は家計簿の支出と同じ計算です（振替・カードの引き落とし・投資は含めず、返金も引きません）。予算を保存しても、残高・収支・予定は変わりません。</p>

      <div class="form-actions">
        <button type="submit" class="btn btn-primary">${escapeHTML(month)}から適用する</button>
      </div>
    </form>`;
}
