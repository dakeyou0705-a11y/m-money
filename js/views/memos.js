// =============================================================
// memos.js（画面）: 日付なしのメモ・やること【STEP 10-4】
//
// ・#/memos        … 一覧（まだのもの・済みのもの）。上の欄からすぐ追加できます
// ・#/memo/new     … くわしく書いて追加
// ・#/memo/<ID>    … 編集・削除・「予定にする」
//
// 家計簿・残高・予定には関係しません。日付が決まったら「予定にする」で、
// 同じ内容を入れた予定の入力画面を開きます（元のメモは残ります）。
// =============================================================

import { MEMO_LIMITS, checklistOf, deleteDoneMemos, deleteMemo, getMemo, listMemos, saveMemo, setMemoDone, splitMemos } from '../memos.js';
import { confirmDialog, showToast } from '../ui.js';
import { createId, escapeHTML, formatDateTime } from '../utils.js';
import { checklistBadgeHTML, checklistFieldHTML, setupChecklist } from './checklist.js';
import { detailNavHTML, emptyState } from './components.js';
import {
  carryOver,
  createErrorHelpers,
  formNavHTML,
  formSnapshot,
  guardUnsavedChanges,
  notFoundTemplate,
  preventEnterSubmit,
  setBusy,
} from './form-common.js';

const BACK = '#/memos';

/* =============================================================
 * 一覧  #/memos
 * ============================================================= */

export async function renderMemos(root, ctx) {
  let memos = await listMemos();
  let saving = false;

  root.innerHTML = `
    ${detailNavHTML()}
    <header class="large-header"><h1>メモ・やること</h1></header>
    <form class="memo-add card" data-role="quick" novalidate>
      <label class="visually-hidden" for="memo-quick">新しいメモ・やること</label>
      <input id="memo-quick" type="text" maxlength="${MEMO_LIMITS.title}" placeholder="例：レポートを出す" autocomplete="off" enterkeyhint="done">
      <button type="submit" class="btn btn-primary btn-small">追加</button>
    </form>
    <p class="list-caption">日付が決まっていないことを書いておけます。<a href="#/memo/new">メモやチェックリストを付けて追加</a></p>
    <div data-role="list"></div>`;

  const quick = root.querySelector('[data-role="quick"]');
  const input = quick.querySelector('input');
  const listEl = root.querySelector('[data-role="list"]');
  root.querySelector('[data-action="back"]').addEventListener('click', () => ctx.goBack('#/calendar'));

  function update() {
    const { open, done } = splitMemos(memos);
    if (!memos.length) {
      listEl.innerHTML = emptyState({ icon: '📝', title: 'メモ・やることはまだありません', message: '上の欄に書いて「追加」を押すと、ここに並びます。' });
      return;
    }
    listEl.innerHTML = `
      ${open.length ? `<h2 class="group-heading">まだのもの（${open.length}件）</h2><ul class="list card memo-list">${open.map(memoRow).join('')}</ul>` : '<p class="empty-day card">まだのものはありません</p>'}
      ${
        done.length
          ? `<div class="section-head memo-done-head"><h2 class="group-heading">済み（${done.length}件）</h2><button type="button" class="text-btn" data-action="clear-done">すべて削除</button></div>
             <ul class="list card memo-list">${done.map(memoRow).join('')}</ul>`
          : ''
      }`;
  }
  update();

  quick.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return; // 二重登録の防止
    if (!input.value.trim()) {
      input.focus();
      return;
    }
    saving = true;
    try {
      await saveMemo({ title: input.value });
      input.value = '';
      memos = await listMemos();
      update();
    } catch (error) {
      console.error(error);
      showToast(`保存できませんでした：${error.message}`, { type: 'error' });
    } finally {
      saving = false;
    }
  });

  listEl.addEventListener('click', async (event) => {
    const check = event.target.closest('[data-toggle-memo]');
    try {
      if (check) {
        const memo = memos.find((m) => m.id === check.dataset.toggleMemo);
        if (!memo) return;
        await setMemoDone(memo.id, !memo.done);
        memos = await listMemos();
        update();
        listEl.querySelector(`[data-toggle-memo="${CSS.escape(memo.id)}"]`)?.focus({ preventScroll: true });
        showToast(memo.done ? '「まだ」に戻しました' : '済みにしました');
      } else if (event.target.closest('[data-action="clear-done"]')) {
        const count = memos.filter((m) => m.done).length;
        const ok = await confirmDialog({
          title: `済みの${count}件を削除しますか？`,
          message: '削除すると元に戻せません。まだのものは残ります。',
          confirmText: '削除',
          danger: true,
        });
        if (!ok) return;
        const removed = await deleteDoneMemos();
        memos = await listMemos();
        update();
        showToast(`${removed}件を削除しました`);
      }
    } catch (error) {
      console.error(error);
      showToast(`変更できませんでした：${error.message}`, { type: 'error' });
    }
  });
}

/** 一覧の1行（左の丸で「済み」、右側を押すと編集） */
function memoRow(memo) {
  const sub = [checklistBadgeHTML(memo), memo.memo ? `<span class="memo-text">${escapeHTML(memo.memo.replace(/\s+/g, ' '))}</span>` : ''].filter(Boolean).join('');
  return `
    <li class="memo-item ${memo.done ? 'is-done' : ''}">
      <button type="button" class="memo-check" data-toggle-memo="${escapeHTML(memo.id)}" aria-pressed="${Boolean(memo.done)}" aria-label="「${escapeHTML(memo.title)}」を${memo.done ? 'まだに戻す' : '済みにする'}"></button>
      <a class="memo-link" href="#/memo/${encodeURIComponent(memo.id)}">
        <span class="row-title">${escapeHTML(memo.title)}</span>
        ${sub ? `<span class="row-sub">${sub}</span>` : ''}
      </a>
      <span class="row-chevron" aria-hidden="true">›</span>
    </li>`;
}

/* =============================================================
 * 追加・編集  #/memo/new ／ #/memo/<ID>
 * ============================================================= */

export async function renderMemoForm(root, ctx) {
  const isNew = ctx.params[0] === 'new';
  const existing = isNew ? null : (await getMemo(ctx.params[0] || '')) || null;
  if (!isNew && !existing) {
    root.innerHTML = notFoundTemplate('メモが見つかりませんでした');
    root.querySelector('[data-action="back"]').addEventListener('click', () => ctx.goBack(BACK));
    return undefined;
  }
  let saving = false;
  root.innerHTML = template(existing);
  const form = root.querySelector('form');
  const title = form.querySelector('#m-title');
  const memo = form.querySelector('#m-memo');
  title.value = existing?.title || '';
  memo.value = existing?.memo || '';
  const errorsUI = createErrorHelpers(form);
  const checklist = setupChecklist(form, existing, errorsUI);

  const initialSnapshot = formSnapshot(form);
  const isDirty = () => !saving && formSnapshot(form) !== initialSnapshot;

  title.addEventListener('input', () => errorsUI.clear('title'));
  preventEnterSubmit(form);
  guardUnsavedChanges(ctx, form, isDirty);

  /** 保存する（失敗したら null） */
  async function save() {
    errorsUI.clearAll();
    saving = true;
    setBusy(form, true);
    try {
      return await saveMemo({ title: title.value, memo: memo.value, checklist: checklist.read() }, existing);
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
      return null;
    }
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving || !(await save())) return; // 二重保存の防止
    showToast(isNew ? 'メモを追加しました' : '変更を保存しました');
    ctx.goBack(BACK);
  });

  // 「予定にする」：同じ内容を入れた、予定の入力画面を開く（変更があれば、先にメモを保存する）
  form.querySelector('[data-action="to-plan"]')?.addEventListener('click', async () => {
    if (saving) return;
    const record = isDirty() ? await save() : existing;
    if (!record) return;
    saving = true; // 画面を離れるので、未保存の確認は出さない
    carryOver({
      plan: { kind: 'event', title: record.title, memo: record.memo, checklist: checklistOf(record).map((item) => ({ ...item, id: createId() })) },
    });
    ctx.replace('#/plan/new');
    showToast('日付を選んで保存してください');
  });

  form.querySelector('[data-action="delete"]')?.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: `「${existing.title}」を削除しますか？`, message: '削除すると元に戻せません。', confirmText: '削除', danger: true });
    if (!ok) return;
    saving = true;
    setBusy(form, true);
    try {
      await deleteMemo(existing.id);
      showToast('メモを削除しました');
      ctx.goBack(BACK);
    } catch (error) {
      saving = false;
      setBusy(form, false);
      console.error(error);
      showToast(`削除できませんでした：${error.message}`, { type: 'error' });
    }
  });

  return () => {
    if (isNew && window.matchMedia('(hover: hover) and (pointer: fine)').matches) title.focus();
  };
}

function template(existing) {
  return `
    <form class="tx-form memo-form" novalidate>
      ${formNavHTML(existing ? 'メモを編集' : 'メモを追加')}
      <div class="card form-group">
        <div class="form-item" data-field="title">
          <div class="form-row">
            <label for="m-title">名前</label>
            <input id="m-title" type="text" maxlength="${MEMO_LIMITS.title}" autocomplete="off" enterkeyhint="next" placeholder="例：レポートを出す" data-focus-for="title">
          </div>
          <p class="field-error" data-error-for="title" aria-live="polite"></p>
        </div>
        <div class="form-item">
          <div class="form-row is-column">
            <label for="m-memo">メモ</label>
            <textarea id="m-memo" rows="3" maxlength="${MEMO_LIMITS.memo}" placeholder="自由にメモできます"></textarea>
          </div>
        </div>
      </div>
      ${checklistFieldHTML()}
      ${
        existing
          ? `<button type="button" class="btn btn-secondary memo-to-plan" data-action="to-plan">📅 日付を決めて予定にする</button>
             <p class="hint">同じ内容の予定を作ります。このメモは残ります。</p>`
          : ''
      }
      <div class="form-actions">
        <button type="submit" class="btn btn-primary">${existing ? '変更を保存' : 'メモを追加'}</button>
        ${existing ? '<button type="button" class="btn btn-destructive" data-action="delete">このメモを削除</button>' : ''}
      </div>
      ${
        existing
          ? `<p class="meta-info">登録日時：${escapeHTML(formatDateTime(existing.createdAt))}<br>最終更新：${escapeHTML(formatDateTime(existing.updatedAt))}${
              existing.done && existing.doneAt ? `<br>済みにした日時：${escapeHTML(formatDateTime(existing.doneAt))}` : ''
            }</p>`
          : '<p class="hint">家計簿・残高・カレンダーには表示されません。</p>'
      }
    </form>`;
}
