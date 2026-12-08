// =============================================================
// dictionary-form.js : 分類辞書の項目の登録・編集・削除の画面【STEP 5】
//
// ・#/dict/new[/種類/支出か収入/名前/カテゴリーID/小カテゴリーID] … 新しく登録
//     （未分類一覧から開くと、名前と提案のカテゴリーが最初から入る。空の部分は「-」）
// ・#/dict/<ID> … 編集・削除
//
// 辞書を変えても、過去の記録（家計簿）のカテゴリーは変わりません。
// =============================================================

import { categoriesOfType, findCategory } from '../categories.js';
import { DICT_KINDS, FIELD_LABELS, deleteEntry, fieldsOfKind, findEntry, normalizeName, saveEntry } from '../dictionary.js';
import { listAllTransactions } from '../transactions.js';
import { confirmDialog, showToast } from '../ui.js';
import { escapeHTML, formatDateTime } from '../utils.js';
import { createErrorHelpers, formNavHTML, formSnapshot, guardUnsavedChanges, preventEnterSubmit, setBusy } from './form-common.js';

const KIND_HINTS = {
  store: '「店舗・取引先」の欄に入力した名前に使います。\n例：ローソン、〇〇スーパー、〇〇株式会社（給料の振込元）',
  product: '「商品・サービス」の欄に入力した名前に使います。店舗のルールより優先されます（同じお店でも、商品ごとに分類できます）。\n例：おにぎり、コーヒー、電池',
  service: '「店舗・取引先」「商品・サービス」のどちらの欄に入力しても使います。\n例：Netflix、Spotify、電気代',
};

const SOURCE_LABELS = {
  manual: '分類辞書の画面で登録',
  learned: '家計簿の入力画面で登録',
  history: '未分類一覧からまとめて登録',
};

const MIN_PARTIAL_LENGTH = 2;

/** URLに入れた最初の値を読み取る（「-」は空） */
function readPreset(parts) {
  const value = (i) => (parts[i] && parts[i] !== '-' ? parts[i] : '');
  return {
    kind: DICT_KINDS.some((k) => k.id === value(0)) ? value(0) : 'store',
    type: value(1) === 'income' ? 'income' : 'expense',
    name: value(2),
    categoryId: value(3),
    subcategoryId: value(4),
  };
}

export async function renderDictionaryForm(root, ctx) {
  const isNew = ctx.params[0] === 'new';
  const existing = isNew ? null : findEntry(ctx.params[0]);
  if (!isNew && !existing) {
    ctx.replace('#/dictionary');
    return undefined;
  }
  const preset = isNew ? readPreset(ctx.params.slice(1)) : null;
  const state = { kind: existing?.kind || preset.kind };
  let saving = false;

  // 「この名前が入っている記録」を数えるために、記録の店舗・商品の名前をそろえておく
  const records = (await listAllTransactions())
    .filter((t) => t.type === 'expense' || t.type === 'income')
    .map((t) => ({ type: t.type, store: normalizeName(t.store), item: normalizeName(t.item) }));

  root.innerHTML = template({ isNew, existing });
  const form = root.querySelector('form');
  const $ = (selector) => form.querySelector(selector);
  const els = {
    kinds: $('[data-role="kinds"]'),
    kindHint: $('[data-role="kind-hint"]'),
    name: $('#d-name'),
    type: $('#d-type'),
    category: $('#d-category'),
    subItem: $('[data-role="sub-item"]'),
    sub: $('#d-sub'),
    count: $('[data-role="count"]'),
  };
  const errorsUI = createErrorHelpers(form);

  els.name.value = existing?.name || preset.name;
  els.type.value = existing?.type || preset.type;
  renderCategoryOptions(existing?.categoryId || preset.categoryId, existing?.subcategoryId || preset.subcategoryId);
  applyKind();

  const snapshot = () => formSnapshot(form, [state.kind]);
  const initialSnapshot = snapshot();
  const isDirty = () => !saving && snapshot() !== initialSnapshot;

  // ---------- 表示の更新 ----------

  function applyKind() {
    els.kinds.querySelectorAll('[data-kind]').forEach((btn) => btn.setAttribute('aria-pressed', String(btn.dataset.kind === state.kind)));
    els.kindHint.textContent = KIND_HINTS[state.kind];
    updateCount();
  }

  /** カテゴリーの選択肢（支出／収入で入れ替える） */
  function renderCategoryOptions(selectedId, selectedSub) {
    const list = categoriesOfType(els.type.value);
    els.category.innerHTML = `<option value="">選んでください</option>${list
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

  /** 入力中の名前が入っている記録の件数 */
  function updateCount() {
    const norm = normalizeName(els.name.value);
    if (!norm) {
      els.count.hidden = true;
      return;
    }
    const fields = fieldsOfKind(state.kind);
    const count = records.filter(
      (r) =>
        r.type === els.type.value &&
        fields.some((f) => r[f] === norm || (norm.length >= MIN_PARTIAL_LENGTH && r[f].includes(norm))),
    ).length;
    els.count.hidden = false;
    els.count.textContent = `家計簿の記録のうち、「${fields.map((f) => FIELD_LABELS[f]).join('」「')}」の欄にこの名前が入っている${
      els.type.value === 'income' ? '収入' : '支出'
    }：${count}件\n辞書を変えても、これらの記録のカテゴリーは変わりません（次に入力するときから使われます）。`;
  }

  // ---------- 操作への反応 ----------

  els.kinds.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-kind]');
    if (!btn) return;
    state.kind = btn.dataset.kind;
    errorsUI.clear('kind');
    applyKind();
  });
  els.name.addEventListener('input', () => {
    errorsUI.clear('name');
    updateCount();
  });
  els.type.addEventListener('change', () => {
    errorsUI.clear('type');
    errorsUI.clear('categoryId');
    renderCategoryOptions(els.category.value, els.sub.value); // 種類が合わないカテゴリーは選び直し
    updateCount();
  });
  els.category.addEventListener('change', () => {
    errorsUI.clear('categoryId');
    renderSubOptions(null);
  });

  preventEnterSubmit(form);
  guardUnsavedChanges(ctx, form, isDirty);

  // 保存
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return; // 二重保存の防止
    errorsUI.clearAll();
    saving = true;
    setBusy(form, true);
    try {
      const record = await saveEntry(
        {
          kind: state.kind,
          type: els.type.value,
          name: els.name.value,
          categoryId: els.category.value || null,
          subcategoryId: els.sub.value || null,
        },
        existing,
      );
      showToast(isNew ? `📖「${record.name}」を辞書に登録しました` : '変更を保存しました');
      ctx.goBack(`#/dictionary/${record.kind}`);
    } catch (error) {
      saving = false;
      setBusy(form, false);
      if (error.fieldErrors) {
        errorsUI.show(error.fieldErrors);
        showToast(error.duplicateId ? '同じ名前がすでに登録されています' : '入力内容を確認してください', { type: 'error' });
      } else {
        console.error(error);
        showToast(`保存できませんでした：${error.message}`, { type: 'error' });
      }
    }
  });

  // 削除（編集のときだけ）
  $('[data-action="delete"]')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: `「${existing.name}」を辞書から削除しますか？`,
      message: '過去の記録（家計簿）はそのまま残ります。\n次からこの名前を入力しても、カテゴリーは自動で選ばれなくなります。',
      confirmText: '削除',
      danger: true,
    });
    if (!ok) return;
    saving = true;
    setBusy(form, true);
    try {
      await deleteEntry(existing.id);
      showToast('辞書から削除しました');
      ctx.goBack(`#/dictionary/${existing.kind}`);
    } catch (error) {
      saving = false;
      setBusy(form, false);
      console.error(error);
      showToast(`削除できませんでした：${error.message}`, { type: 'error' });
    }
  });

  // パソコンでは、新しく登録するときはすぐ名前を入力できるようにする（名前が入っていればカテゴリーへ）
  return () => {
    if (!isNew || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    (els.name.value ? els.category : els.name).focus();
  };
}

function template({ isNew, existing }) {
  return `
    <form class="tx-form" novalidate>
      ${formNavHTML(isNew ? '辞書に登録' : '辞書の項目を編集')}

      <div class="segmented" data-role="kinds" aria-label="種類">
        ${DICT_KINDS.map((k) => `<button type="button" data-kind="${k.id}">${escapeHTML(k.label)}</button>`).join('')}
      </div>
      <p class="field-error" data-error-for="kind" aria-live="polite"></p>
      <p class="hint plan-hint" data-role="kind-hint"></p>

      <div class="card form-group">
        <div class="form-item" data-field="name">
          <div class="form-row">
            <label for="d-name">名前</label>
            <input id="d-name" type="text" maxlength="100" placeholder="例：ローソン" autocomplete="off" data-focus-for="name" enterkeyhint="next">
          </div>
          <p class="field-error" data-error-for="name" aria-live="polite"></p>
        </div>
        <div class="form-item" data-field="type">
          <div class="form-row">
            <label for="d-type">支出・収入</label>
            <select id="d-type" data-focus-for="type">
              <option value="expense">支出</option>
              <option value="income">収入</option>
            </select>
          </div>
          <p class="field-error" data-error-for="type" aria-live="polite"></p>
        </div>
        <div class="form-item" data-field="categoryId">
          <div class="form-row">
            <label for="d-category">カテゴリー</label>
            <select id="d-category" data-focus-for="categoryId"></select>
          </div>
          <p class="field-error" data-error-for="categoryId" aria-live="polite"></p>
        </div>
        <div class="form-item" data-role="sub-item" hidden>
          <div class="form-row">
            <label for="d-sub">小カテゴリー</label>
            <select id="d-sub"></select>
          </div>
        </div>
      </div>

      <p class="hint plan-hint" data-role="count" hidden></p>
      <p class="hint">保存すると、次から家計簿の入力画面でこの名前を入力したときに、このカテゴリーが自動で選ばれます（自分で選んだカテゴリーは変わりません）。名前の全角・半角、大文字・小文字、ひらがな・カタカナ、空白や記号の違いは、同じ名前とみなします。支出と収入は別々に登録できます（例：Amazon の支出と、Amazon からの返金）。</p>

      <div class="form-actions">
        <button type="submit" class="btn btn-primary">${isNew ? '登録する' : '変更を保存'}</button>
        ${isNew ? '' : '<button type="button" class="btn btn-destructive" data-action="delete">辞書から削除</button>'}
      </div>
      ${
        existing
          ? `<p class="meta-info">${escapeHTML(SOURCE_LABELS[existing.source] || '')}<br>登録日時：${escapeHTML(formatDateTime(existing.createdAt))}<br>最終更新：${escapeHTML(formatDateTime(existing.updatedAt))}</p>`
          : ''
      }
    </form>`;
}
