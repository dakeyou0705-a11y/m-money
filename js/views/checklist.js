// =============================================================
// checklist.js（部品）: チェックリストの入力欄【STEP 10-4】
//
// 予定の入力画面と、メモ・やることの入力画面で使います。
// チェックを付けたり項目を足したりした内容は、その画面の「保存」を押したときに保存されます。
// =============================================================

import { MAX_CHECK_ITEMS, MEMO_LIMITS, checklistOf, checklistProgress } from '../memos.js';
import { createId, escapeHTML } from '../utils.js';

/** 一覧の行に出す「☑ 2/5」（チェックリストがなければ空） */
export function checklistBadgeHTML(record) {
  const progress = checklistProgress(record);
  if (!progress) return '';
  const { done, total } = progress;
  return `<span class="check-badge ${done === total ? 'is-complete' : ''}" aria-label="チェックリスト ${total}個のうち${done}個が済み">☑ ${done}/${total}</span>`;
}

/** 入力欄の枠（note：下に出す補足） */
export function checklistFieldHTML({ note = '' } = {}) {
  return `
    <div class="card form-group check-card" data-field="checklist" data-role="checklist">
      <div class="check-head">
        <span class="check-title">チェックリスト</span>
        <span class="check-count" data-role="check-count" aria-live="polite"></span>
      </div>
      <ul class="check-list" data-role="check-items"></ul>
      <button type="button" class="form-link-btn check-add" data-action="add-check">＋ 項目を追加</button>
      <p class="field-error" data-error-for="checklist" aria-live="polite"></p>
      ${note ? `<p class="check-note">${escapeHTML(note)}</p>` : ''}
    </div>`;
}

function itemHTML(item) {
  return `
    <li class="check-item" data-check-id="${escapeHTML(item.id)}">
      <label class="check-box"><input type="checkbox" ${item.done ? 'checked' : ''} aria-label="済み"></label>
      <input type="text" class="check-text" value="${escapeHTML(item.text)}" maxlength="${MEMO_LIMITS.item}" placeholder="項目" autocomplete="off" enterkeyhint="next" aria-label="項目の名前">
      <button type="button" class="check-remove" data-action="remove-check" aria-label="この項目を削除">×</button>
    </li>`;
}

/** 入力欄を動かす。戻り値：{ read() → [{ id, text, done }] } */
export function setupChecklist(form, record, errorsUI) {
  const card = form.querySelector('[data-role="checklist"]');
  const list = card.querySelector('[data-role="check-items"]');
  const count = card.querySelector('[data-role="check-count"]');
  const addButton = card.querySelector('[data-action="add-check"]');
  list.innerHTML = checklistOf(record)
    .map((item) => itemHTML({ ...item, id: item.id || createId() }))
    .join('');

  const read = () =>
    [...list.querySelectorAll('.check-item')].map((row) => ({
      id: row.dataset.checkId,
      text: row.querySelector('.check-text').value,
      done: row.querySelector('[type="checkbox"]').checked,
    }));

  function refresh() {
    const items = read().filter((item) => item.text.trim());
    count.textContent = items.length ? `${items.filter((item) => item.done).length}/${items.length}` : '';
    const full = list.children.length >= MAX_CHECK_ITEMS;
    addButton.disabled = full;
    addButton.textContent = full ? `${MAX_CHECK_ITEMS}個まで追加できます` : '＋ 項目を追加';
    errorsUI?.clear('checklist');
  }

  /** 項目を1つ足して、すぐ入力できるようにする（after：この項目のすぐ下に足す） */
  function add(after = null) {
    if (list.children.length >= MAX_CHECK_ITEMS) return;
    const html = itemHTML({ id: createId(), text: '', done: false });
    if (after) after.insertAdjacentHTML('afterend', html);
    else list.insertAdjacentHTML('beforeend', html);
    refresh();
    (after ? after.nextElementSibling : list.lastElementChild).querySelector('.check-text').focus();
  }

  addButton.addEventListener('click', () => {
    // 最後の項目がまだ空なら、増やさずにそこへ移動する
    const last = list.lastElementChild?.querySelector('.check-text');
    if (last && !last.value.trim()) last.focus();
    else add();
  });
  list.addEventListener('input', refresh);
  list.addEventListener('change', refresh);
  list.addEventListener('click', (event) => {
    const row = event.target.closest('[data-action="remove-check"]')?.closest('.check-item');
    if (!row) return;
    const next = row.nextElementSibling || row.previousElementSibling;
    row.remove();
    refresh();
    (next?.querySelector('[data-action="remove-check"]') || addButton).focus({ preventScroll: true });
  });
  // Enter（スマホの「次へ」）で、次の項目へ進む・新しい項目を足す
  list.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey) return;
    if (!event.target.matches('.check-text')) return;
    event.preventDefault();
    const row = event.target.closest('.check-item');
    if (!event.target.value.trim()) return;
    const next = row.nextElementSibling?.querySelector('.check-text');
    if (next && !next.value.trim()) next.focus();
    else add(row);
  });

  refresh();
  return { read };
}
