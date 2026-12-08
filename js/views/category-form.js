// =============================================================
// category-form.js : カテゴリーの追加・編集・削除の画面【STEP 5】
//
// ・#/category/new/expense|income … 新しいカテゴリーを追加
// ・#/category/<ID>               … 編集（名前・アイコン・色・小カテゴリー）・削除
//
// ・名前・アイコン・色を変えると、過去の記録の表示も新しい内容になります（記録にはカテゴリーのIDを保存しているため）。
// ・使っているカテゴリー・小カテゴリーを削除するときは、移動先を選んでから削除します。
//   金額は変えないので、残高・収支の合計は変わりません（カテゴリー別の内訳だけが変わります）。
// =============================================================

import {
  CATEGORY_COLORS,
  CATEGORY_COLOR_NAMES,
  CATEGORY_ICONS,
  USAGE_LABELS,
  categoriesOfType,
  countCategoryUsage,
  deleteCategory,
  findCategory,
  protectedReason,
  saveCategory,
} from '../categories.js';
import { loadDictionary } from '../dictionary.js';
import { loadRecurrings } from '../recurrings.js';
import { confirmDialog, showToast } from '../ui.js';
import { createId, escapeHTML, formatDateTime } from '../utils.js';
import { colorDotHTML, iconBadge } from './components.js';
import { createErrorHelpers, formNavHTML, formSnapshot, guardUnsavedChanges, preventEnterSubmit, setBusy } from './form-common.js';

const TYPE_LABELS = { expense: '支出', income: '収入' };
const NEW_ICON = '⭐';
const NEW_COLOR = 'blue';

/** 使用件数の文字（例：記録 12件・予定 3件・分類辞書 2件） */
export function usageText(usage) {
  if (!usage || !usage.total) return '';
  return Object.keys(USAGE_LABELS)
    .filter((key) => usage[key])
    .map((key) => `${USAGE_LABELS[key]} ${usage[key]}件`)
    .join('・');
}

/** カテゴリーを変更したあと、手元の一覧を読み込み直す（分類辞書・定期設定もカテゴリーを持っているため） */
export async function reloadAfterCategoryChange() {
  await Promise.all([loadDictionary(), loadRecurrings()]);
}

export async function renderCategoryForm(root, ctx) {
  const isNew = ctx.params[0] === 'new';
  const existing = isNew ? null : findCategory(ctx.params[0]);
  if (!isNew && !existing) {
    ctx.replace('#/dictionary/categories');
    return undefined;
  }
  const usage = isNew ? null : (await countCategoryUsage()).get(existing.id) || null;
  const lock = isNew ? '' : protectedReason(existing.id);
  const state = {
    type: existing?.type || (ctx.params[1] === 'income' ? 'income' : 'expense'),
    icon: existing?.icon || NEW_ICON,
    color: existing?.color || NEW_COLOR,
    // 小カテゴリー（original：保存済みのもの）
    subs: (existing?.subs || []).map((s) => ({ id: s.id, name: s.name, original: true })),
    // 保存したときに削除する小カテゴリー { id, name, moveTo: 移動先の小カテゴリーID（null なら小カテゴリーなし）, count }
    deleted: [],
  };
  let saving = false;
  const subCount = (id) => usage?.subs.get(id)?.total || 0;

  root.innerHTML = template({ isNew, existing, usage, lock, icon: state.icon });
  const form = root.querySelector('form');
  const $ = (selector) => form.querySelector(selector);
  const els = {
    types: $('[data-role="types"]'),
    name: $('#c-name'),
    preview: $('[data-role="preview"]'),
    icons: $('[data-role="icons"]'),
    colors: $('[data-role="colors"]'),
    subs: $('[data-role="subs"]'),
    deleted: $('[data-role="deleted"]'),
  };
  const errorsUI = createErrorHelpers(form);

  els.name.value = existing?.name || '';
  renderChoices();
  renderSubs();

  const snapshot = () => formSnapshot(form, [state.type, state.icon, state.color, JSON.stringify(state.subs.map((s) => [s.id, s.name])), JSON.stringify(state.deleted)]);
  const initialSnapshot = snapshot();
  const isDirty = () => !saving && snapshot() !== initialSnapshot;

  // ---------- 表示の更新 ----------

  /** 種類・アイコン・色の選択状態と、見本の表示 */
  function renderChoices() {
    els.types?.querySelectorAll('[data-type]').forEach((btn) => btn.setAttribute('aria-pressed', String(btn.dataset.type === state.type)));
    els.icons.querySelectorAll('[data-icon]').forEach((btn) => btn.setAttribute('aria-pressed', String(btn.dataset.icon === state.icon)));
    els.colors.querySelectorAll('[data-color-id]').forEach((btn) => btn.setAttribute('aria-pressed', String(btn.dataset.colorId === state.color)));
    const name = els.name.value.trim() || 'カテゴリー名';
    els.preview.innerHTML = `${iconBadge({ icon: state.icon, color: state.color }, 'is-large')}<span>${escapeHTML(name)}</span>`;
  }

  const categoryName = () => els.name.value.trim() || existing?.name || 'このカテゴリー';
  const subName = (id) => state.subs.find((s) => s.id === id)?.name || '（名前なし）';

  /** 小カテゴリーの一覧（名前の入力欄・並び替え・削除） */
  function renderSubs() {
    els.subs.innerHTML = state.subs.length
      ? state.subs
          .map((s, i) => {
            const count = s.original ? subCount(s.id) : 0;
            return `
              <li class="sub-edit-row" data-index="${i}">
                <input type="text" value="${escapeHTML(s.name)}" maxlength="20" placeholder="小カテゴリーの名前" autocomplete="off"
                       aria-label="小カテゴリー${i + 1}の名前" data-role="sub-name" enterkeyhint="done">
                ${count ? `<span class="sub-edit-count" title="使っているデータの件数">${count}件</span>` : ''}
                <button type="button" class="mini-btn" data-move="-1" aria-label="「${escapeHTML(s.name)}」を上へ"${i === 0 ? ' disabled' : ''}>↑</button>
                <button type="button" class="mini-btn" data-move="1" aria-label="「${escapeHTML(s.name)}」を下へ"${i === state.subs.length - 1 ? ' disabled' : ''}>↓</button>
                <button type="button" class="mini-btn is-danger" data-remove aria-label="「${escapeHTML(s.name)}」を削除">削除</button>
              </li>`;
          })
          .join('')
      : '<li class="sub-empty">小カテゴリーはありません（大カテゴリーだけで記録します）</li>';

    els.deleted.hidden = state.deleted.length === 0;
    els.deleted.innerHTML = state.deleted.length
      ? `<p class="sub-title">保存すると削除する小カテゴリー</p>
         <ul class="sub-deleted-list">
           ${state.deleted
             .map(
               (d) => `
             <li>
               <span>「${escapeHTML(d.name || '（名前なし）')}」${
                 d.count ? `<small>使っているデータ ${d.count}件 → ${escapeHTML(d.moveTo ? `${categoryName()}／${subName(d.moveTo)}` : `${categoryName()}（小カテゴリーなし）`)} へ移動</small>` : ''
               }</span>
               <button type="button" class="mini-btn" data-undo="${escapeHTML(d.id)}">元に戻す</button>
             </li>`,
             )
             .join('')}
         </ul>`
      : '';
  }

  /** 小カテゴリーを削除する（保存済みで使われているものは、移動先を選ぶ。実際の削除は「保存」したとき） */
  async function removeSub(index) {
    const sub = state.subs[index];
    if (!sub.original) {
      state.subs.splice(index, 1); // まだ保存していない小カテゴリーは、そのまま消す
      renderSubs();
      return;
    }
    const count = subCount(sub.id);
    let moveTo = null;
    if (count > 0) {
      const others = state.subs.filter((s) => s !== sub);
      const choice = await confirmDialog({
        title: `小カテゴリー「${sub.name || '（名前なし）'}」を削除しますか？`,
        message: `この小カテゴリーは ${usageText(usage.subs.get(sub.id))} で使われています。\n使っているデータの移動先を選んでください（「保存」を押したときに移動して削除します）。\n金額は変わらないので、残高・収支の合計は変わりません。`,
        choices: [
          { value: '', label: `小カテゴリーなし（「${categoryName()}」だけにする）` },
          ...others.map((s) => ({ value: s.id, label: s.name || '（名前なし）' })),
        ],
        choiceLabel: '移動先',
        confirmText: '削除する',
        danger: true,
      });
      if (choice === null) return;
      moveTo = choice || null;
    }
    // この小カテゴリーを移動先にしていた削除予定は、この小カテゴリーの移動先へ移す
    state.deleted.forEach((d) => {
      if (d.moveTo === sub.id) d.moveTo = moveTo;
    });
    state.subs.splice(index, 1);
    state.deleted.push({ id: sub.id, name: sub.name, moveTo, count });
    errorsUI.clear('subs');
    renderSubs();
  }

  // ---------- 操作への反応 ----------

  els.types?.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-type]');
    if (!btn) return;
    state.type = btn.dataset.type;
    errorsUI.clear('name');
    renderChoices();
  });

  els.icons.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-icon]');
    if (!btn) return;
    state.icon = btn.dataset.icon;
    renderChoices();
  });

  els.colors.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-color-id]');
    if (!btn) return;
    state.color = btn.dataset.colorId;
    renderChoices();
  });

  els.name.addEventListener('input', () => {
    errorsUI.clear('name');
    renderChoices();
  });

  els.subs.addEventListener('input', (event) => {
    const input = event.target.closest('[data-role="sub-name"]');
    if (!input) return;
    state.subs[Number(input.closest('[data-index]').dataset.index)].name = input.value;
    errorsUI.clear('subs');
  });

  els.subs.addEventListener('click', (event) => {
    const row = event.target.closest('[data-index]');
    if (!row) return;
    const index = Number(row.dataset.index);
    const move = event.target.closest('[data-move]');
    if (move) {
      const to = index + Number(move.dataset.move);
      if (to < 0 || to >= state.subs.length) return;
      [state.subs[index], state.subs[to]] = [state.subs[to], state.subs[index]];
      renderSubs();
      // 動かした行のボタンに、もう一度フォーカスを当てる（キーボードで続けて動かせるように）
      const again = els.subs.querySelector(`[data-index="${to}"] [data-move="${move.dataset.move}"]`);
      (again && !again.disabled ? again : els.subs.querySelector(`[data-index="${to}"] input`))?.focus();
      return;
    }
    if (event.target.closest('[data-remove]')) removeSub(index);
  });

  els.deleted.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-undo]');
    if (!btn) return;
    const index = state.deleted.findIndex((d) => d.id === btn.dataset.undo);
    if (index < 0) return;
    const [d] = state.deleted.splice(index, 1);
    state.subs.push({ id: d.id, name: d.name, original: true });
    renderSubs();
  });

  $('[data-action="add-sub"]').addEventListener('click', () => {
    state.subs.push({ id: `sub-${createId()}`, name: '', original: false });
    renderSubs();
    els.subs.querySelector(`[data-index="${state.subs.length - 1}"] input`)?.focus();
  });

  preventEnterSubmit(form);
  guardUnsavedChanges(ctx, form, isDirty);

  // 保存
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return; // 二重保存の防止
    errorsUI.clearAll();
    const input = {
      type: state.type,
      name: els.name.value,
      icon: state.icon,
      color: state.color,
      subs: state.subs.map((s) => ({ id: s.id, name: s.name })),
    };
    const moves = new Map(state.deleted.map((d) => [d.id, d.moveTo]));
    saving = true;
    setBusy(form, true);
    try {
      const { moved } = await saveCategory(input, existing, moves);
      await reloadAfterCategoryChange();
      showToast(isNew ? 'カテゴリーを追加しました' : moved.total ? `変更を保存しました（${moved.total}件のデータの小カテゴリーを移動）` : '変更を保存しました');
      ctx.goBack('#/dictionary/categories');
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

  // カテゴリーの削除（編集のときだけ。削除できないカテゴリーにはボタンがない）
  $('[data-action="delete"]')?.addEventListener('click', async () => {
    const latest = (await countCategoryUsage()).get(existing.id); // 最新の件数で確認する
    let target = null;
    if (latest?.total) {
      const choices = categoriesOfType(existing.type)
        .filter((c) => c.id !== existing.id)
        .flatMap((c) => [
          { value: `${c.id}|`, label: `${c.name}（小カテゴリーなし）`, group: c.name },
          ...(c.subs || []).map((s) => ({ value: `${c.id}|${s.id}`, label: `${c.name}／${s.name}`, group: c.name })),
        ]);
      const choice = await confirmDialog({
        title: `「${existing.name}」を削除しますか？`,
        message: `このカテゴリーは ${usageText(latest)} で使われています。\n削除する前に、これらを移すカテゴリーを選んでください。金額は変わらないので、残高・収支の合計は変わりません（カテゴリー別の内訳だけが変わります）。\n削除すると元に戻せません。`,
        choices,
        choiceLabel: '移動先',
        confirmText: '移動して削除',
        danger: true,
      });
      if (choice === null) return;
      const [categoryId, subcategoryId] = choice.split('|');
      target = { categoryId, subcategoryId: subcategoryId || null };
    } else {
      const ok = await confirmDialog({
        title: `「${existing.name}」を削除しますか？`,
        message: 'このカテゴリーを使っている記録・予定・定期設定・分類辞書はありません。\n削除すると元に戻せません。',
        confirmText: '削除',
        danger: true,
      });
      if (!ok) return;
    }
    saving = true;
    setBusy(form, true);
    try {
      const { moved } = await deleteCategory(existing.id, target);
      await reloadAfterCategoryChange();
      showToast(moved.total ? `削除しました（${moved.total}件のデータを移動しました）` : '削除しました');
      ctx.goBack('#/dictionary/categories');
    } catch (error) {
      saving = false;
      setBusy(form, false);
      console.error(error);
      showToast(`削除できませんでした：${error.message}`, { type: 'error' });
    }
  });

  // パソコンでは、新しく追加するときはすぐ名前を入力できるようにする
  return () => {
    if (isNew && window.matchMedia('(hover: hover) and (pointer: fine)').matches) els.name.focus();
  };
}

function template({ isNew, existing, usage, lock, icon }) {
  // 一覧にないアイコン（今後のために念のため）は、先頭に追加して選べるようにする
  const icons = CATEGORY_ICONS.includes(icon) ? CATEGORY_ICONS : [icon, ...CATEGORY_ICONS];
  return `
    <form class="tx-form" novalidate>
      ${formNavHTML(isNew ? 'カテゴリーを追加' : 'カテゴリーを編集')}

      ${
        isNew
          ? `<div class="segmented" data-role="types" aria-label="支出か収入か">
               <button type="button" data-type="expense">支出</button>
               <button type="button" data-type="income">収入</button>
             </div>`
          : `<p class="hint">${TYPE_LABELS[existing.type]}のカテゴリーです。${usage?.total ? `${escapeHTML(usageText(usage))} で使われています。` : 'まだ使われていません。'}</p>`
      }

      <div class="category-preview" data-role="preview" aria-hidden="true"></div>

      <div class="card form-group">
        <div class="form-item" data-field="name">
          <div class="form-row">
            <label for="c-name">名前</label>
            <input id="c-name" type="text" maxlength="20" placeholder="例：ペット" autocomplete="off" data-focus-for="name" enterkeyhint="done">
          </div>
          <p class="field-error" data-error-for="name" aria-live="polite"></p>
        </div>
        <div class="form-item">
          <div class="form-row is-column">
            <span class="label-text">アイコン</span>
            <div class="icon-grid" data-role="icons" aria-label="アイコン">
              ${icons.map((i) => `<button type="button" class="icon-choice" data-icon="${escapeHTML(i)}" aria-pressed="false" aria-label="アイコン ${escapeHTML(i)}">${escapeHTML(i)}</button>`).join('')}
            </div>
          </div>
        </div>
        <div class="form-item">
          <div class="form-row is-column">
            <span class="label-text">色</span>
            <div class="color-row" data-role="colors" aria-label="色">
              ${CATEGORY_COLORS.map((c) => `<button type="button" class="color-dot" data-color-id="${c}" aria-label="${CATEGORY_COLOR_NAMES[c]}" aria-pressed="false">${colorDotHTML(c)}</button>`).join('')}
            </div>
          </div>
        </div>
      </div>

      <section class="card form-group sub-edit-card" data-field="subs" aria-labelledby="subs-title">
        <h2 class="card-title" id="subs-title">小カテゴリー</h2>
        <ul class="sub-edit-list" data-role="subs"></ul>
        <button type="button" class="add-sub-btn" data-action="add-sub"><span aria-hidden="true">＋</span>小カテゴリーを追加</button>
        <p class="field-error" data-error-for="subs" aria-live="polite"></p>
        <div class="sub-deleted" data-role="deleted" hidden></div>
      </section>

      <p class="hint plan-hint">名前・アイコン・色を変えると、過去の記録の表示も新しい内容になります（記録の金額や日付は変わりません）。
小カテゴリーを削除すると、使っている記録などは選んだ移動先に移ります（「保存」を押したときに行います）。</p>

      <div class="form-actions">
        <button type="submit" class="btn btn-primary">${isNew ? '追加する' : '変更を保存'}</button>
        ${!isNew && !lock ? '<button type="button" class="btn btn-destructive" data-action="delete">このカテゴリーを削除</button>' : ''}
      </div>
      ${lock ? `<p class="list-caption">🔒 ${escapeHTML(lock)}（名前・アイコン・色・小カテゴリーは変更できます）</p>` : ''}
      ${
        existing?.updatedAt
          ? `<p class="meta-info">最終更新：${escapeHTML(formatDateTime(existing.updatedAt))}</p>`
          : ''
      }
    </form>`;
}
