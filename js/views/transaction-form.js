// =============================================================
// transaction-form.js : 支出・収入の登録・編集・削除の画面
//
// ・#/add          … 支出の新規登録
// ・#/add/income   … 収入の新規登録
// ・#/edit/<ID>    … 登録済みの取引を編集・削除
// ・#/job/<ID>/pay/<2026-12> … バイトの「実際の給料を入力」（収入として記録。jobs-view.js から開く）
// （振替は transfer-form.js、投資は invest-form.js）
//
// 【STEP 5】店舗・商品の名前を入力すると、分類辞書を調べて結果を表示します。
//   ・カテゴリーをまだ選んでいなければ、辞書の分類を自動で選びます（自分で選んだカテゴリーは変えません）
//   ・辞書にない名前は「未登録」と表示し、保存するときに選んだカテゴリーで辞書に登録します（チェックで選べる）
//   ・辞書は「提案」するだけで、記録の保存のしかた（金額・残高・収支）は今までと同じです
//
// 【テンキー入力】金額は、画面の下に出るテンキーで入力します（足し算ができ、合計が金額になる。amount-pad.js）。
// =============================================================

import { categoriesOfType, categoryLabel, findCategory } from '../categories.js';
import { applyDictionaryChanges, classify, dictKindInfo, findEntryByName, getDictionary, normalizeName } from '../dictionary.js';
import { accountName, findAccount, getAccounts, listAllSnapshots } from '../assets.js';
import { latestSnapshotDates } from '../balances.js';
import {
  defaultPaymentMethod,
  deleteTransaction,
  getTransaction,
  listAllTransactions,
  paymentMethodsFor,
  saveTransaction,
} from '../transactions.js';
import { completePlan, planToFormValues } from '../plans.js';
import { findJob, jobName } from '../jobs.js';
import { confirmDialog, showToast } from '../ui.js';
import {
  escapeHTML,
  formatAmountInput,
  formatDateLabel,
  formatDateTime,
  formatYen,
  parseAmountInput,
  todayString,
} from '../utils.js';
import { setupAmountPad } from './amount-pad.js';
import { cardHintText, cardOptionsHTML, defaultCardId } from './card-common.js';
import { categoryIcon } from './components.js';
import {
  accountOptionsHTML,
  amountCardHTML,
  carryOver,
  createErrorHelpers,
  entryKindSwitchHTML,
  formNavHTML,
  guardUnsavedChanges,
  notFoundTemplate,
  payrollBannerHTML,
  planBannerHTML,
  planDeleteNote,
  preventEnterSubmit,
  setBusy,
  setupAmountInput,
  takeCarried,
} from './form-common.js';

/** 支払方法ごとに、最初に選ぶ口座の種類 */
const PREFERRED_ACCOUNT_KINDS = {
  cash: ['cash'],
  debit: ['bank'],
  bank: ['bank'],
  paypay: ['emoney', 'prepaid'],
  emoney: ['emoney', 'prepaid'],
  other: [],
};

/** 名前に「PayPay」が入っている口座か */
const isPayPayAccount = (account) => /paypay|ペイペイ/i.test(accountName(account));

/** 支払方法を選んだときに、最初に選ぶ口座（STEP 6 の文章入力でも、入力画面と同じ初期値にするために使う） */
export function defaultAccountFor(method) {
  const kinds = PREFERRED_ACCOUNT_KINDS[method] || [];
  const candidates = getAccounts().filter((a) => !a.archived && kinds.includes(a.kind));
  let preferred = null;
  // PayPay は「PayPay」という名前の口座を、電子マネーはそれ以外の口座を優先する
  if (method === 'paypay') preferred = candidates.find(isPayPayAccount);
  if (method === 'emoney') preferred = candidates.find((a) => !isPayPayAccount(a));
  return (preferred || candidates[0])?.id || '';
}

export async function renderTransactionForm(root, ctx) {
  const isEdit = ctx.name === 'edit';

  // ---------- 編集の場合は、元のデータを読み込む ----------
  let existing = null;
  if (isEdit) {
    existing = ctx.existing !== undefined ? ctx.existing : (await getTransaction(ctx.params[0] || '')) || null;
    if (!existing) {
      root.innerHTML = notFoundTemplate();
      root.querySelector('[data-action="back"]').addEventListener('click', () => ctx.goBack());
      return;
    }
  }

  // ---------- 予定を実績にする場合は、予定の内容を最初に入れておく【STEP 3】 ----------
  const plan = !isEdit && ctx.plan ? planToFormValues(ctx.plan) : null;

  // ---------- バイトの給料を記録する場合（新規：ctx.payroll ／ 編集：給料の記録） ----------
  const payroll = !isEdit && !plan && ctx.payroll ? ctx.payroll : null;
  const payrollLink = payroll
    ? { jobId: payroll.jobId, periodMonth: payroll.periodMonth }
    : existing?.jobId
      ? { jobId: existing.jobId, periodMonth: existing.periodMonth }
      : null;

  const [allItems, snapshots] = await Promise.all([listAllTransactions(), listAllSnapshots()]);
  const lastCheckedDates = latestSnapshotDates(snapshots);
  // 店舗名・商品名の入力候補（過去に入力したもの＋分類辞書に登録した名前）
  const storeSuggestions = withDictionaryNames(frequentValues(allItems, 'store'), ['store', 'service']);
  const itemSuggestions = withDictionaryNames(frequentValues(allItems, 'item'), ['product', 'service']);

  // ---------- 前の画面から引き継いだ内容 ----------
  // ・種類を切り替えたとき：金額・日付
  // ・文章入力の「入力画面で直す」【STEP 6】：金額・日付・カテゴリー・支払方法・口座・カード・店舗・商品
  const carried = isEdit || plan ? {} : takeCarried();

  // ---------- 画面の状態 ----------
  const type = existing?.type || plan?.type || (payroll || ctx.params[0] === 'income' ? 'income' : 'expense');
  const carriedCategory = !payroll && findCategory(carried.categoryId)?.type === type ? findCategory(carried.categoryId) : null;
  const state = {
    type,
    categoryId: existing?.categoryId || plan?.categoryId || (payroll ? 'inc-parttime' : carriedCategory?.id || null),
    subcategoryId:
      existing?.subcategoryId ||
      plan?.subcategoryId ||
      (carriedCategory && (carriedCategory.subs || []).some((s) => s.id === carried.subcategoryId) ? carried.subcategoryId : null),
  };
  // 口座を自分で選んだか（選んでいなければ支払方法に合わせて自動で選ぶ）
  let accountTouched = isEdit || Boolean(plan?.accountId) || Boolean(payroll?.job.accountId) || Boolean(carried.accountId);
  let saving = false;

  // ---------- 分類辞書【STEP 5】 ----------
  // カテゴリーを自分で選んだか。選んでいなければ、店舗・商品の名前から辞書の分類を自動で選ぶ
  // （編集・カテゴリーのある予定・給料の記録は、最初からカテゴリーが決まっているので自動では変えない）
  let categoryTouched = isEdit || Boolean(plan?.categoryId) || Boolean(payroll);
  let autoRule = null; // 辞書から自動で選んだときのルール
  let beforeAuto = { categoryId: state.categoryId, subcategoryId: state.subcategoryId }; // 自動で選ぶ前のカテゴリー
  let dictResult = null; // 共通分類ルール classify() の結果
  let dictActions = []; // 保存するときに辞書へ反映できること（チェックで選ぶ）
  const dictChoices = new Map(); // チェックの状態（名前ごとに覚えておく）

  root.innerHTML = formTemplate({
    isEdit,
    existing,
    plan: plan ? ctx.plan : null,
    payroll,
    payrollLink,
    type: state.type,
    storeSuggestions,
    itemSuggestions,
  });

  const form = root.querySelector('form');
  const els = {
    kindSwitch: form.querySelector('[data-role="kind-switch"]'),
    amount: form.querySelector('#f-amount'),
    date: form.querySelector('#f-date'),
    method: form.querySelector('#f-method'),
    methodLabel: form.querySelector('[data-role="method-label"]'),
    accountItem: form.querySelector('[data-role="account-item"]'),
    accountLabel: form.querySelector('[data-role="account-label"]'),
    account: form.querySelector('#f-account'),
    accountHint: form.querySelector('[data-role="account-hint"]'),
    store: form.querySelector('#f-store'),
    item: form.querySelector('#f-item'),
    memo: form.querySelector('#f-memo'),
    categories: form.querySelector('[data-role="categories"]'),
    subcategories: form.querySelector('[data-role="subcategories"]'),
    creditHint: form.querySelector('[data-role="credit-hint"]'),
    cardItem: form.querySelector('[data-role="card-item"]'),
    card: form.querySelector('#f-card'),
    cardHint: form.querySelector('[data-role="card-hint"]'),
    gross: form.querySelector('#f-gross'),
    dictBox: form.querySelector('[data-role="dict-box"]'),
  };
  const errorsUI = createErrorHelpers(form);

  // ---------- 初期値を入れる ----------
  if (existing) els.amount.value = formatAmountInput(String(existing.amount));
  else if (plan) els.amount.value = plan.amount ? formatAmountInput(String(plan.amount)) : '';
  else els.amount.value = carried.amount || ''; // 給料は見込みではなく、実際に振り込まれた金額を入れてもらう
  const payrollDate = payroll ? (payroll.payDate <= todayString() ? payroll.payDate : todayString()) : null;
  // 文章入力から給料を記録するときは、文章の日付（書かれていなければ今日）を使う【STEP 6】
  els.date.value = existing?.date || plan?.date || (payroll && carried.date) || payrollDate || carried.date || todayString();
  // 定期設定の予定を実績にするときは、設定名（家賃・Amazon Prime など）を店舗・サービス名に入れておく
  els.store.value = existing?.store || (payroll ? payroll.job.name : '') || (plan?.recurringId ? plan.title : '') || carried.store || '';
  els.item.value = existing?.item || carried.item || '';
  els.memo.value = existing?.memo || plan?.memo || '';
  if (els.gross && existing?.grossPay !== null && existing?.grossPay !== undefined) {
    els.gross.value = formatAmountInput(String(existing.grossPay));
  }
  // カード：編集のときは記録されたカード、新規は使っていないカード以外の最初の1枚
  els.card.innerHTML = cardOptionsHTML(existing ? existing.cardId || '' : plan?.cardId || carried.cardId || defaultCardId()); // 予定にカードがあればそのカード
  if (existing) applyType(existing.paymentMethod, existing.accountId || '');
  else if (plan) applyType(plan.paymentMethod || undefined, plan.accountId || undefined);
  else if (payroll) applyType('bank', payroll.job.accountId || undefined);
  else applyType(carried.paymentMethod || undefined, carried.accountId || undefined);
  updateDictionary(); // 最初から入っている店舗名（予定名など）でも辞書を調べる

  const initialSnapshot = snapshot();
  const carriedInput = Boolean(carried.amount || carried.store || carried.item || carriedCategory);
  const isDirty = () => !saving && (carriedInput || snapshot() !== initialSnapshot);

  // ---------- 表示の更新 ----------

  /** 支出/収入 の切り替えを画面に反映する */
  function applyType(preferredMethod, preferredAccount) {
    form.dataset.type = state.type;
    els.kindSwitch?.querySelectorAll('[data-kind]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.kind === state.type));
    });

    // 支払方法の選択肢を入れ替える（収入では「受取方法」）
    const methods = paymentMethodsFor(state.type);
    const wanted = preferredMethod ?? els.method.value;
    els.method.innerHTML = methods
      .map((m) => `<option value="${escapeHTML(m.id)}">${escapeHTML(m.name)}</option>`)
      .join('');
    els.method.value = methods.some((m) => m.id === wanted) ? wanted : defaultPaymentMethod(state.type);
    els.methodLabel.textContent = state.type === 'income' ? '受取方法' : '支払方法';

    renderCategories();
    refreshAccount(preferredAccount);
  }

  /** 支払元／入金先 の選択肢を更新する */
  function refreshAccount(preferredAccount) {
    const isCredit = state.type === 'expense' && els.method.value === 'credit';
    els.accountItem.hidden = isCredit; // クレジットカードは使った時点では口座の残高を減らさない
    els.cardItem.hidden = !isCredit; // かわりに「どのカードで払ったか」を選ぶ
    els.creditHint.hidden = !isCredit;
    updateCardHint();
    els.accountLabel.textContent = state.type === 'income' ? '入金先' : '支払元';

    let selected;
    if (preferredAccount !== undefined) selected = preferredAccount;
    else if (accountTouched) selected = els.account.value;
    else selected = defaultAccountFor(els.method.value);

    els.account.innerHTML = accountOptionsHTML({ selectedId: selected, noneOption: '指定しない（残高に反映しない）' });
    els.account.value = selected && findAccount(selected) ? selected : '';
    updateAccountHint();
  }

  /** カードの「何月締め分・いつ引き落とし」の説明を表示する */
  function updateCardHint() {
    const text = els.cardItem.hidden ? '' : cardHintText(els.card.value, els.date.value);
    els.cardHint.textContent = text;
    els.cardHint.hidden = !text;
  }

  /** 口座についての補足を表示する */
  function updateAccountHint() {
    let text = '';
    if (!els.accountItem.hidden) {
      if (getAccounts().length === 0) {
        text = '「資産」画面で財布や銀行口座を登録すると、ここで選んだ口座の残高に自動で反映されます。';
      } else if (els.account.value) {
        const lastChecked = lastCheckedDates.get(els.account.value);
        if (lastChecked && els.date.value && els.date.value < lastChecked) {
          const name = accountName(findAccount(els.account.value));
          text = `この日付は「${name}」の残高を確認した日（${formatDateLabel(lastChecked)}）より前のため、残高は変わりません（確認した残高に含まれているとみなします）。`;
        } else if (els.date.value > todayString()) {
          text = '未来の日付の取引は、その日になるまで残高に反映されません。';
        }
      }
    }
    els.accountHint.textContent = text;
    els.accountHint.hidden = !text;
  }

  /** 大カテゴリーのボタンを表示する */
  function renderCategories() {
    els.categories.innerHTML = categoriesOfType(state.type)
      .map((category) => {
        const selected = category.id === state.categoryId;
        return `
          <button type="button" class="cat-chip ${selected ? 'is-selected' : ''}" data-category-id="${escapeHTML(category.id)}" aria-pressed="${selected}">
            ${categoryIcon(category, 'is-large')}
            <span class="cat-name">${escapeHTML(category.name)}</span>
          </button>`;
      })
      .join('');
    renderSubcategories();
  }

  /** 小カテゴリーのボタンを表示する（大カテゴリーを選ぶと表示される） */
  function renderSubcategories() {
    const category = findCategory(state.categoryId);
    const subs = category?.subs || [];
    if (subs.length === 0) {
      els.subcategories.innerHTML = '';
      els.subcategories.hidden = true;
      renderDictBox(); // 選んだカテゴリーが変わったので、辞書の表示も更新する
      return;
    }
    els.subcategories.hidden = false;
    const pill = (id, name) => {
      const selected = (state.subcategoryId || '') === id;
      return `<button type="button" class="pill ${selected ? 'is-selected' : ''}" data-sub-id="${escapeHTML(id)}" aria-pressed="${selected}">${escapeHTML(name)}</button>`;
    };
    els.subcategories.innerHTML = `
      <p class="sub-title">${escapeHTML(category.name)}の小カテゴリー</p>
      <div class="pill-row">
        ${pill('', '指定なし')}
        ${subs.map((sub) => pill(sub.id, sub.name)).join('')}
      </div>`;
    renderDictBox(); // 選んだカテゴリーが変わったので、辞書の表示も更新する
  }

  /* ---------- 分類辞書【STEP 5】 ---------- */

  /**
   * 店舗・商品の名前から辞書のルールを探す（共通分類ルール）
   * カテゴリーをまだ自分で選んでいなければ、ルールのカテゴリーを自動で選ぶ
   */
  function updateDictionary() {
    dictResult = classify({ type: state.type, store: els.store.value, item: els.item.value });
    if (!categoryTouched) {
      const rule = dictResult.rule;
      if (rule) {
        if (!autoRule) beforeAuto = { categoryId: state.categoryId, subcategoryId: state.subcategoryId };
        autoRule = rule;
        const subId = rule.entry.subcategoryId || null;
        if (state.categoryId !== rule.entry.categoryId || (state.subcategoryId || null) !== subId) {
          state.categoryId = rule.entry.categoryId;
          state.subcategoryId = subId;
          errorsUI.clear('categoryId');
          renderCategories(); // 辞書の表示もここで更新される
          return;
        }
      } else if (autoRule) {
        // 名前を変えてルールに当てはまらなくなったら、自動で選ぶ前のカテゴリーに戻す
        autoRule = null;
        state.categoryId = beforeAuto.categoryId;
        state.subcategoryId = beforeAuto.subcategoryId;
        renderCategories();
        return;
      }
    }
    renderDictBox();
  }

  /** 辞書の結果を、名前の入力欄の下に表示する */
  function renderDictBox() {
    if (!dictResult || !els.dictBox) return;
    const chosen = { categoryId: state.categoryId || null, subcategoryId: state.subcategoryId || null };
    const chosenLabel = chosen.categoryId ? categoryLabel(chosen.categoryId, chosen.subcategoryId) : '';
    const differs = (entry) => entry.categoryId !== chosen.categoryId || (entry.subcategoryId || null) !== chosen.subcategoryId;
    const hasItem = Boolean(normalizeName(els.item.value));
    const lines = [];
    dictActions = [];

    for (const field of ['store', 'item']) {
      const text = els[field].value.trim();
      const norm = normalizeName(text);
      if (!norm) continue;
      const fieldShort = field === 'store' ? '店舗' : '商品';
      const result = dictResult[field];
      let message;
      let button = '';
      let action = null;

      if (result) {
        const { entry, exact } = result;
        const isRule = dictResult.rule === result;
        const kindShort = dictKindInfo(entry.kind).short;
        const label = categoryLabel(entry.categoryId, entry.subcategoryId);
        message = exact
          ? `📖 ${kindShort}「${entry.name}」→ ${label}`
          : `📖「${text}」は${kindShort}「${entry.name}」のルール → ${label}`;
        if (!isRule) message += '（商品のルールを優先しています）';
        else if (autoRule === result && !differs(entry)) message += '（自動で選びました）';
        if (isRule && chosen.categoryId && differs(entry)) {
          button = `<button type="button" class="dict-apply" data-action="dict-apply">辞書の分類にする</button>`;
          // 選んだカテゴリーが辞書と違うとき：辞書も変えるか（名前が同じ）／この名前を別に登録するか（名前の一部が同じ）
          action = exact
            ? { key: `update:${entry.id}`, kind: 'update', entryId: entry.id, defaultOn: false, label: `辞書の「${entry.name}」も、選んだ ${chosenLabel} に変更する` }
            : { key: `add:${field}:${norm}`, kind: 'add', field, name: text, defaultOn: false, label: `「${text}」を、選んだ ${chosenLabel} で辞書に登録する` };
        }
      } else {
        const blocked = findEntryByName(state.type, text);
        if (blocked) {
          // 同じ名前が別の種類で登録済み（例：店舗として登録済みの名前を、商品の欄に入力した）
          message = `ℹ️「${text}」は${dictKindInfo(blocked.kind).label}として登録済みのため、この欄では使われません（分類辞書で種類を「サービス」にすると、両方の欄で使えます）`;
        } else {
          message = `🆕 ${fieldShort}「${text}」は辞書に未登録です`;
          action = {
            key: `add:${field}:${norm}`,
            kind: 'add',
            field,
            name: text,
            // 商品は登録する。店舗は、商品も入力したときは最初オフ（同じお店で色々な物を買うため）
            defaultOn: field === 'item' || !hasItem,
            label: chosenLabel ? `保存するときに、選んだ ${chosenLabel} で辞書に登録する` : '保存するときに、選んだカテゴリーで辞書に登録する',
          };
        }
      }

      if (action) dictActions.push(action);
      const checked = action ? (dictChoices.has(action.key) ? dictChoices.get(action.key) : action.defaultOn) : false;
      lines.push(`
        <div class="dict-line">
          <p>${escapeHTML(message)}</p>
          ${button}
          ${
            action
              ? `<label class="dict-check"><input type="checkbox" data-dict-key="${escapeHTML(action.key)}"${checked ? ' checked' : ''}><span>${escapeHTML(action.label)}</span></label>`
              : ''
          }
        </div>`);
    }

    els.dictBox.hidden = lines.length === 0;
    els.dictBox.innerHTML = lines.join('');
  }

  /** 保存するときに辞書へ反映すること（チェックが入っているもの） */
  function dictionaryChanges(categoryId, subcategoryId) {
    renderDictBox(); // 最新の入力内容で確認する
    const add = [];
    const update = [];
    for (const action of dictActions) {
      const on = dictChoices.has(action.key) ? dictChoices.get(action.key) : action.defaultOn;
      if (!on) continue;
      if (action.kind === 'update') update.push({ id: action.entryId, categoryId, subcategoryId });
      else add.push({ kind: action.field === 'store' ? 'store' : 'product', type: state.type, name: action.name, categoryId, subcategoryId });
    }
    return { add, update };
  }

  // ---------- 操作への反応 ----------

  els.kindSwitch?.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-kind]');
    if (!btn || btn.dataset.kind === state.type) return;
    const kind = btn.dataset.kind;

    // 振替・投資は別の画面へ（入力済みの金額・日付は引き継ぐ）
    if (kind === 'transfer' || kind === 'invest') {
      carryOver({ amount: els.amount.value, date: els.date.value });
      ctx.replace(`#/add/${kind}`);
      return;
    }

    state.type = kind;
    // 種類が変わったら、合わないカテゴリーの選択は外す（辞書のルールも支出・収入で別なので、選び直せるようにする）
    if (findCategory(state.categoryId)?.type !== state.type) {
      state.categoryId = null;
      state.subcategoryId = null;
      categoryTouched = false;
      autoRule = null;
      beforeAuto = { categoryId: null, subcategoryId: null };
    }
    errorsUI.clear('categoryId');
    errorsUI.clear('paymentMethod');
    applyType();
    updateDictionary();
  });

  els.categories.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-category-id]');
    if (!btn) return;
    categoryTouched = true; // 自分で選んだカテゴリーは、辞書で変えない
    autoRule = null;
    if (state.categoryId !== btn.dataset.categoryId) {
      state.categoryId = btn.dataset.categoryId;
      state.subcategoryId = null;
    }
    errorsUI.clear('categoryId');
    renderCategories();
  });

  els.subcategories.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-sub-id]');
    if (!btn) return;
    categoryTouched = true;
    autoRule = null;
    state.subcategoryId = btn.dataset.subId || null;
    renderSubcategories();
  });

  // 店舗・商品の名前を入力したら、辞書を調べる（日本語入力の変換中は、確定してから調べる）
  [els.store, els.item].forEach((input) => {
    input.addEventListener('input', (event) => {
      if (!event.isComposing) updateDictionary();
    });
    input.addEventListener('compositionend', updateDictionary);
  });

  // 辞書の表示：「辞書に登録する」などのチェック、「辞書の分類にする」ボタン
  els.dictBox.addEventListener('change', (event) => {
    const box = event.target.closest('[data-dict-key]');
    if (box) dictChoices.set(box.dataset.dictKey, box.checked);
  });
  els.dictBox.addEventListener('click', (event) => {
    if (!event.target.closest('[data-action="dict-apply"]')) return;
    const rule = dictResult?.rule;
    if (!rule) return;
    categoryTouched = true;
    autoRule = null;
    state.categoryId = rule.entry.categoryId;
    state.subcategoryId = rule.entry.subcategoryId || null;
    errorsUI.clear('categoryId');
    renderCategories();
  });

  els.method.addEventListener('change', () => {
    errorsUI.clear('paymentMethod');
    refreshAccount();
  });

  els.account.addEventListener('change', () => {
    accountTouched = true;
    errorsUI.clear('accountId');
    updateAccountHint();
  });

  els.date.addEventListener('input', () => {
    errorsUI.clear('date');
    updateAccountHint();
    updateCardHint();
  });

  els.card.addEventListener('change', () => {
    errorsUI.clear('cardId');
    updateCardHint();
  });

  const amountPad = setupAmountPad(els.amount, { form, onChange: () => errorsUI.clear('amount') }); // 足し算のできるテンキー
  if (els.gross) setupAmountInput(els.gross, () => errorsUI.clear('grossPay'));
  preventEnterSubmit(form);
  guardUnsavedChanges(ctx, form, isDirty);

  // 保存
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return; // 二重保存の防止
    amountPad.close();
    errorsUI.clearAll();

    const input = {
      type: state.type,
      amount: parseAmountInput(els.amount.value),
      date: els.date.value,
      categoryId: state.categoryId,
      subcategoryId: state.subcategoryId,
      paymentMethod: els.method.value,
      accountId: els.accountItem.hidden ? null : els.account.value || null,
      store: els.store.value,
      item: els.item.value,
      memo: els.memo.value,
      cardId: els.card.value || null,
      // バイトの給料のひも付け（編集しても外れないよう、元の情報をそのまま渡す）
      jobId: payrollLink?.jobId || null,
      periodMonth: payrollLink?.periodMonth || null,
      grossPay: els.gross && els.gross.value.trim() ? parseAmountInput(els.gross.value) : null,
    };

    saving = true;
    setBusy(form, true);
    try {
      if (plan) await completePlan(plan.id, input); // 予定を実績にする（二重に実績にしないよう、予定と同時に保存）
      else await saveTransaction(input, existing);
      const savedText = plan ? '実績にしました' : payroll ? '給料を記録しました' : isEdit ? '変更を保存しました' : '保存しました';
      // 記録を保存できたあとに、分類辞書へ登録する（辞書に登録できなくても、記録はそのまま）【STEP 5】
      try {
        const result = await applyDictionaryChanges(dictionaryChanges(input.categoryId, input.subcategoryId));
        const done = [result.added ? `${result.added}件登録` : '', result.updated ? `${result.updated}件変更` : ''].filter(Boolean).join('・');
        showToast(done ? `${savedText}（📖 辞書に${done}）` : savedText);
      } catch (dictError) {
        console.error(dictError);
        showToast(`${savedText}。辞書には登録できませんでした：${dictError.message}`, { type: 'error' });
      }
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

  // 削除（編集のときだけ）
  form.querySelector('[data-action="delete"]')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: 'この取引を削除しますか？',
      message: `${formatDateLabel(existing.date)}　${categoryLabel(existing.categoryId, existing.subcategoryId)}　${formatYen(existing.amount)}\n削除すると元に戻せません。${planDeleteNote(existing)}${existing.jobId ? '\nバイトの給料の記録のため、削除するとこの期間の給料は「未入力」に戻ります（シフトは消えません）。' : ''}`,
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
      console.error(error);
      showToast(`削除できませんでした：${error.message}`, { type: 'error' });
    }
  });

  // ---------- 補助 ----------

  function snapshot() {
    return JSON.stringify([
      state.type,
      state.categoryId,
      state.subcategoryId,
      els.amount.value,
      els.date.value,
      els.method.value,
      els.account.value,
      els.card.value,
      els.gross?.value || '',
      els.store.value,
      els.item.value,
      els.memo.value,
    ]);
  }

  // パソコンでは、画面を開いたらすぐ金額を入力できるようにする
  return () => {
    if (!isEdit && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
      els.amount.focus();
    }
  };
}

/** 入力候補に、分類辞書に登録した名前も加える（同じ名前は1つだけ）【STEP 5】 */
function withDictionaryNames(values, kinds, limit = 80) {
  const seen = new Set(values.map(normalizeName));
  const names = [...values];
  for (const entry of getDictionary()) {
    if (!kinds.includes(entry.kind) || seen.has(entry.norm)) continue;
    seen.add(entry.norm);
    names.push(entry.name);
  }
  return names.slice(0, limit);
}

/** 過去によく入力された値（入力候補用） */
function frequentValues(items, key, limit = 30) {
  const counts = new Map();
  for (const t of items) {
    const value = String(t[key] || '').trim();
    if (value) counts.set(value, (counts.get(value) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([value]) => value);
}

function formTemplate({ isEdit, existing, plan, payroll, payrollLink, type, storeSuggestions, itemSuggestions }) {
  const options = (values) => values.map((v) => `<option value="${escapeHTML(v)}"></option>`).join('');
  // 上の部分：予定のお知らせ／給料のお知らせ／種類の切り替え
  let top;
  if (plan) top = planBannerHTML(plan);
  else if (payrollLink) top = payrollBannerHTML({ payroll, jobLabel: jobName(findJob(payrollLink.jobId)), periodMonth: payrollLink.periodMonth });
  else top = entryKindSwitchHTML(type, isEdit ? ['expense', 'income'] : undefined);
  const title = plan ? '予定を実績にする' : payroll ? '実際の給料を入力' : isEdit ? '取引を編集' : '取引を追加';
  return `
    <form class="tx-form" novalidate>
      ${formNavHTML(title)}

      ${top}

      ${amountCardHTML({ label: payrollLink ? '振り込まれた金額（手取り）' : '金額' })}

      ${
        payrollLink
          ? `<div class="card form-group">
        <div class="form-item" data-field="grossPay">
          <div class="form-row">
            <label for="f-gross">総支給額（任意）</label>
            <input id="f-gross" type="text" inputmode="numeric" maxlength="13" placeholder="給与明細の金額" autocomplete="off" data-focus-for="grossPay">
          </div>
          <p class="field-error" data-error-for="grossPay" aria-live="polite"></p>
        </div>
      </div>
      <p class="hint">総支給額は、税金などが引かれる前の金額です（見込みと比べるためのメモで、収入には「振り込まれた金額」が入ります）。</p>`
          : ''
      }

      <div class="card form-group">
        <div class="form-item" data-field="date">
          <div class="form-row">
            <label for="f-date">日付</label>
            <input id="f-date" type="date" required data-focus-for="date">
          </div>
          <p class="field-error" data-error-for="date" aria-live="polite"></p>
        </div>
      </div>

      <div class="card form-group">
        <div class="form-item">
          <div class="form-row">
            <label for="f-store">店舗・取引先</label>
            <input id="f-store" type="text" list="dl-store" maxlength="100" placeholder="例：〇〇スーパー" enterkeyhint="next">
          </div>
        </div>
        <div class="form-item">
          <div class="form-row">
            <label for="f-item">商品・サービス</label>
            <input id="f-item" type="text" list="dl-item" maxlength="100" placeholder="例：お弁当" enterkeyhint="next">
          </div>
        </div>
      </div>
      <!-- 分類辞書の結果（店舗・商品の名前を入力すると表示）【STEP 5】 -->
      <div class="dict-box" data-role="dict-box" aria-live="polite" hidden></div>

      <section class="card category-card" data-field="categoryId" aria-labelledby="category-title">
        <h2 class="card-title" id="category-title">カテゴリー</h2>
        <div class="cat-grid" data-role="categories"></div>
        <div class="sub-area" data-role="subcategories" hidden></div>
        <p class="field-error" data-error-for="categoryId" aria-live="polite"></p>
        <p class="field-error" data-error-for="type" aria-live="polite"></p>
      </section>

      <div class="card form-group">
        <div class="form-item" data-field="paymentMethod">
          <div class="form-row">
            <label for="f-method" data-role="method-label">支払方法</label>
            <select id="f-method" data-focus-for="paymentMethod"></select>
          </div>
          <p class="field-error" data-error-for="paymentMethod" aria-live="polite"></p>
        </div>
        <div class="form-item" data-field="accountId" data-role="account-item">
          <div class="form-row">
            <label for="f-account" data-role="account-label">支払元</label>
            <select id="f-account" data-focus-for="accountId"></select>
          </div>
          <p class="field-error" data-error-for="accountId" aria-live="polite"></p>
        </div>
        <div class="form-item" data-field="cardId" data-role="card-item" hidden>
          <div class="form-row">
            <label for="f-card">カード</label>
            <select id="f-card" data-focus-for="cardId"></select>
          </div>
          <p class="field-error" data-error-for="cardId" aria-live="polite"></p>
        </div>
        <div class="form-item">
          <div class="form-row is-column">
            <label for="f-memo">メモ</label>
            <textarea id="f-memo" rows="3" maxlength="1000" placeholder="自由にメモできます"></textarea>
          </div>
        </div>
      </div>

      <p class="hint" data-role="account-hint" hidden></p>
      <p class="hint card-hint" data-role="card-hint" hidden></p>
      <p class="hint" data-role="credit-hint" hidden>
        💳 クレジットカードは「使った日」に支出として記録します（この時点では口座の残高は減りません）。銀行口座から引き落とされたら、カードの画面の「引き落としを記録」（または「振替」→「カードの引き落とし」）で記録してください。支出として二重に登録しないよう注意してください。
      </p>

      <div class="form-actions">
        <button type="submit" class="btn btn-primary">${plan ? '実績として保存' : payroll ? '給料を記録する' : isEdit ? '変更を保存' : '保存する'}</button>
        ${isEdit ? '<button type="button" class="btn btn-destructive" data-action="delete">この取引を削除</button>' : ''}
      </div>

      ${
        isEdit
          ? `<p class="meta-info">登録日時：${escapeHTML(formatDateTime(existing.createdAt))}<br>最終更新：${escapeHTML(formatDateTime(existing.updatedAt))}</p>`
          : ''
      }

      <datalist id="dl-store">${options(storeSuggestions)}</datalist>
      <datalist id="dl-item">${options(itemSuggestions)}</datalist>
    </form>`;
}
