// =============================================================
// label-form.js : 予定のラベルの一覧・追加・編集・削除の画面【STEP 7】
//
// ・#/labels       … ラベルの一覧（並べ替え・使っている件数）
// ・#/label/new    … ラベルを追加
// ・#/label/<ID>   … ラベルの編集（名前・色）・削除
//
// ・名前や色を変えると、そのラベルの予定の表示もまとめて変わります（予定にはラベルのIDを保存しているため）。
// ・ラベルを削除しても予定は消えません。別のラベルへ移すか、「ラベルなし」にしてから削除します。
// ・ラベルはお金の計算には使わないので、残高・収支は変わりません。
// =============================================================

import {
  LABEL_COLORS,
  LABEL_COLOR_NAMES,
  countLabelUsage,
  deleteLabel,
  findLabel,
  getLabels,
  saveLabel,
  saveLabelOrder,
} from '../labels.js';
import { loadRecurrings } from '../recurrings.js';
import { confirmDialog, showToast } from '../ui.js';
import { escapeHTML, formatDateTime } from '../utils.js';
import { colorDotHTML, detailNavHTML } from './components.js';
import { createErrorHelpers, formNavHTML, formSnapshot, guardUnsavedChanges, preventEnterSubmit, setBusy } from './form-common.js';

/** 使っている件数の文字（例：予定 12件・定期設定 1件） */
function usageText(usage) {
  if (!usage || !usage.total) return 'まだ使われていません';
  return [usage.plans ? `予定 ${usage.plans}件` : '', usage.recurrings ? `定期設定 ${usage.recurrings}件` : ''].filter(Boolean).join('・');
}

/* =============================================================
 * ラベルの一覧  #/labels
 * ============================================================= */

export async function renderLabelList(root, ctx) {
  const usage = await countLabelUsage();

  function render() {
    const labels = getLabels();
    root.innerHTML = `
      ${detailNavHTML({ backLabel: '戻る' })}
      <header class="large-header">
        <h1>予定のラベル</h1>
      </header>

      <ul class="list card label-list">
        ${labels
          .map(
            (l, i) => `
          <li class="label-item" data-id="${escapeHTML(l.id)}">
            <a class="row" href="#/label/${encodeURIComponent(l.id)}">
              ${colorDotHTML(l.color)}
              <span class="row-main">
                <span class="row-title">${escapeHTML(l.name)}</span>
                <span class="row-sub">${escapeHTML(usageText(usage.get(l.id)))}</span>
              </span>
            </a>
            <span class="label-order">
              <button type="button" class="mini-btn" data-move="-1" aria-label="「${escapeHTML(l.name)}」を上へ"${i === 0 ? ' disabled' : ''}>↑</button>
              <button type="button" class="mini-btn" data-move="1" aria-label="「${escapeHTML(l.name)}」を下へ"${i === labels.length - 1 ? ' disabled' : ''}>↓</button>
            </span>
          </li>`,
          )
          .join('')}
        <li><a class="row add-row" href="#/label/new"><span class="add-plus" aria-hidden="true">＋</span>ラベルを追加</a></li>
      </ul>
      <p class="list-caption">予定に付けると、カレンダーにその色で表示されます。名前や色を変えると、そのラベルの予定の表示もまとめて変わります。ラベルを削除しても予定は消えません（別のラベルへ移すか「ラベルなし」にします）。ラベルはお金の計算には使いません。</p>`;
  }

  root.addEventListener('click', async (event) => {
    if (event.target.closest('[data-action="back"]')) {
      ctx.goBack('#/menu');
      return;
    }
    const move = event.target.closest('[data-move]');
    if (!move || move.disabled) return;
    const ids = getLabels().map((l) => l.id);
    const index = ids.indexOf(move.closest('[data-id]').dataset.id);
    const to = index + Number(move.dataset.move);
    if (index < 0 || to < 0 || to >= ids.length) return;
    [ids[index], ids[to]] = [ids[to], ids[index]];
    try {
      await saveLabelOrder(ids);
      render();
      // 動かしたラベルのボタンに、もう一度フォーカスを当てる（キーボードで続けて動かせるように）
      const again = root.querySelector(`[data-id="${CSS.escape(ids[to])}"] [data-move="${move.dataset.move}"]`);
      (again && !again.disabled ? again : root.querySelector(`[data-id="${CSS.escape(ids[to])}"] a`))?.focus();
    } catch (error) {
      console.error(error);
      showToast(`並べ替えできませんでした：${error.message}`, { type: 'error' });
    }
  });

  render();
}

/* =============================================================
 * ラベルの追加・編集・削除  #/label/new ・ #/label/<ID>
 * ============================================================= */

export async function renderLabelForm(root, ctx) {
  const isNew = ctx.params[0] === 'new';
  const existing = isNew ? null : findLabel(ctx.params[0]);
  if (!isNew && !existing) {
    ctx.replace('#/labels');
    return undefined;
  }
  const usage = isNew ? null : (await countLabelUsage()).get(existing.id) || null;
  // 新しいラベルは、まだ使われていない色を最初に選んでおく
  const usedColors = new Set(getLabels().map((l) => l.color));
  const state = { color: existing?.color || LABEL_COLORS.find((c) => !usedColors.has(c)) || 'blue' };
  let saving = false;

  root.innerHTML = template({ isNew, existing, usage });
  const form = root.querySelector('form');
  const els = {
    name: form.querySelector('#l-name'),
    colors: form.querySelector('[data-role="colors"]'),
    preview: form.querySelector('[data-role="preview"]'),
  };
  const errorsUI = createErrorHelpers(form);
  els.name.value = existing?.name || '';

  function renderChoices() {
    els.colors.querySelectorAll('[data-color-id]').forEach((btn) => btn.setAttribute('aria-pressed', String(btn.dataset.colorId === state.color)));
    const name = els.name.value.trim() || 'ラベル名';
    els.preview.innerHTML = `
      <span class="cal-chip tint label-preview-chip" data-color="${escapeHTML(state.color)}">${escapeHTML(name)}</span>
      <span class="label-tag tint" data-color="${escapeHTML(state.color)}">${escapeHTML(name)}</span>`;
  }
  renderChoices();

  const snapshot = () => formSnapshot(form, [state.color]);
  const initialSnapshot = snapshot();
  const isDirty = () => !saving && snapshot() !== initialSnapshot;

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
  preventEnterSubmit(form);
  guardUnsavedChanges(ctx, form, isDirty);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return; // 二重保存の防止
    errorsUI.clearAll();
    saving = true;
    setBusy(form, true);
    try {
      await saveLabel({ name: els.name.value, color: state.color }, existing);
      showToast(isNew ? 'ラベルを追加しました' : '変更を保存しました');
      ctx.goBack('#/labels');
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

  // 削除（編集のときだけ）
  form.querySelector('[data-action="delete"]')?.addEventListener('click', async () => {
    const latest = (await countLabelUsage()).get(existing.id); // 最新の件数で確認する
    let moveTo = null;
    if (latest?.total) {
      const choice = await confirmDialog({
        title: `「${existing.name}」を削除しますか？`,
        message: `このラベルは ${usageText(latest)} で使われています。\n予定は消えません。移動先のラベルを選んでください。\n削除すると元に戻せません。`,
        choices: [
          { value: '', label: 'ラベルなし' },
          ...getLabels()
            .filter((l) => l.id !== existing.id)
            .map((l) => ({ value: l.id, label: l.name })),
        ],
        choiceLabel: '移動先',
        confirmText: '移動して削除',
        danger: true,
      });
      if (choice === null) return;
      moveTo = choice || null;
    } else {
      const ok = await confirmDialog({
        title: `「${existing.name}」を削除しますか？`,
        message: 'このラベルを使っている予定・定期設定はありません。\n削除すると元に戻せません。',
        confirmText: '削除',
        danger: true,
      });
      if (!ok) return;
    }
    saving = true;
    setBusy(form, true);
    try {
      const { moved } = await deleteLabel(existing.id, moveTo);
      await loadRecurrings(); // 定期設定のラベルも変わったので、手元の一覧を読み込み直す
      showToast(moved ? `削除しました（${moved}件の予定・定期設定を移動しました）` : '削除しました');
      ctx.goBack('#/labels');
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

function template({ isNew, existing, usage }) {
  return `
    <form class="tx-form" novalidate>
      ${formNavHTML(isNew ? 'ラベルを追加' : 'ラベルを編集')}

      ${isNew ? '' : `<p class="hint">${escapeHTML(usageText(usage))}${usage?.total ? 'で使われています。' : '。'}</p>`}

      <div class="label-preview" data-role="preview" aria-hidden="true"></div>

      <div class="card form-group">
        <div class="form-item" data-field="name">
          <div class="form-row">
            <label for="l-name">名前</label>
            <input id="l-name" type="text" maxlength="20" placeholder="例：サークル" autocomplete="off" data-focus-for="name" enterkeyhint="done">
          </div>
          <p class="field-error" data-error-for="name" aria-live="polite"></p>
        </div>
        <div class="form-item">
          <div class="form-row is-column">
            <span class="label-text">色</span>
            <div class="color-row" data-role="colors" aria-label="色">
              ${LABEL_COLORS.map((c) => `<button type="button" class="color-dot" data-color-id="${c}" aria-label="${LABEL_COLOR_NAMES[c]}" aria-pressed="false">${colorDotHTML(c)}</button>`).join('')}
            </div>
          </div>
        </div>
      </div>

      <p class="hint plan-hint">名前や色を変えると、このラベルの予定の表示もまとめて変わります（予定の日付や金額は変わりません）。</p>

      <div class="form-actions">
        <button type="submit" class="btn btn-primary">${isNew ? '追加する' : '変更を保存'}</button>
        ${isNew ? '' : '<button type="button" class="btn btn-destructive" data-action="delete">このラベルを削除</button>'}
      </div>
      ${existing?.updatedAt ? `<p class="meta-info">最終更新：${escapeHTML(formatDateTime(existing.updatedAt))}</p>` : ''}
    </form>`;
}
