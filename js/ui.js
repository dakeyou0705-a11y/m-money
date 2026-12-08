// =============================================================
// ui.js : 画面の共通部品（確認ダイアログ・お知らせメッセージ）
// =============================================================

import { escapeHTML } from './utils.js';

/* ---------------- お知らせメッセージ（画面下に少しだけ表示） ---------------- */

let toastTimer = null;

export function showToast(message, { type = 'info' } = {}) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = message;
  el.dataset.type = type;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), type === 'error' ? 4000 : 2400);
}

/* ---------------- 確認ダイアログ ---------------- */

const openDialogs = new Set();

/**
 * 「本当に削除しますか？」のような確認を表示する
 * 「OK側」を押したら true、キャンセルしたら false が返る
 *
 * choices を渡すと、選択肢（プルダウン）付きの確認になる【STEP 5】
 *   choices：[{ value, label, group }]（group が同じものは、まとめて見出しを付ける）
 *   「OK側」を押したら選んだ value、キャンセルしたら null が返る
 */
export function confirmDialog({ title, message = '', confirmText = 'OK', cancelText = 'キャンセル', danger = false, choices = null, choiceLabel = '' }) {
  return new Promise((resolve) => {
    const previousFocus = document.activeElement;
    const backdrop = document.createElement('div');
    backdrop.className = 'dialog-backdrop';
    backdrop.innerHTML = `
      <div class="dialog" role="alertdialog" aria-modal="true" aria-labelledby="dialog-title" ${message ? 'aria-describedby="dialog-message"' : ''}>
        <div class="dialog-body">
          <h2 id="dialog-title">${escapeHTML(title)}</h2>
          ${message ? `<p id="dialog-message">${escapeHTML(message)}</p>` : ''}
          ${choices ? choicesHTML(choices, choiceLabel) : ''}
        </div>
        <div class="dialog-actions ${cancelText === null ? 'is-single' : ''}">
          ${cancelText === null ? '' : `<button type="button" data-answer="no">${escapeHTML(cancelText)}</button>`}
          <button type="button" data-answer="yes" class="${danger ? 'is-danger' : 'is-primary'}">${escapeHTML(confirmText)}</button>
        </div>
      </div>`;

    let closed = false;
    const close = (answer) => {
      if (closed) return;
      closed = true;
      openDialogs.delete(close);
      document.removeEventListener('keydown', onKeydown, true);
      backdrop.classList.remove('show');
      setTimeout(() => backdrop.remove(), 200);
      if (previousFocus && document.contains(previousFocus)) previousFocus.focus({ preventScroll: true });
      if (choices) resolve(answer ? backdrop.querySelector('[data-role="choice"]').value : null);
      else resolve(answer);
    };

    const onKeydown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close(false);
      } else if (event.key === 'Tab') {
        // ダイアログの外にフォーカスが出ないようにする
        const buttons = [...backdrop.querySelectorAll('button, select')];
        const index = buttons.indexOf(document.activeElement);
        event.preventDefault();
        const next = event.shiftKey ? index - 1 : index + 1;
        buttons[(next + buttons.length) % buttons.length].focus();
      }
    };

    backdrop.addEventListener('click', (event) => {
      const button = event.target.closest('[data-answer]');
      if (button) close(button.dataset.answer === 'yes');
      else if (event.target === backdrop) close(false);
    });

    openDialogs.add(close);
    document.addEventListener('keydown', onKeydown, true);
    document.body.appendChild(backdrop);
    requestAnimationFrame(() => backdrop.classList.add('show'));
    // 削除などの操作で、うっかり Enter を押しても実行されないよう「キャンセル」を選択状態にしておく
    (backdrop.querySelector('[data-answer="no"]') || backdrop.querySelector('[data-answer="yes"]')).focus();
  });
}

/** 確認ダイアログの選択肢（プルダウン） */
function choicesHTML(choices, label) {
  let html = '';
  let openGroup = null;
  for (const choice of choices) {
    const group = choice.group || null;
    if (group !== openGroup) {
      if (openGroup) html += '</optgroup>';
      if (group) html += `<optgroup label="${escapeHTML(group)}">`;
      openGroup = group;
    }
    html += `<option value="${escapeHTML(choice.value)}">${escapeHTML(choice.label)}</option>`;
  }
  if (openGroup) html += '</optgroup>';
  return `
    <label class="dialog-choice">
      ${label ? `<span>${escapeHTML(label)}</span>` : ''}
      <select data-role="choice">${html}</select>
    </label>`;
}

/** お知らせだけを表示する（ボタンは「OK」のみ） */
export function alertDialog({ title, message = '' }) {
  return confirmDialog({ title, message, confirmText: 'OK', cancelText: null });
}

/**
 * 選択肢をボタンで縦に並べたダイアログ【カレンダーからシフト追加】
 *   options：[{ value, label }]（上から順に並びます。いちばん下に「キャンセル」が付きます）
 *   選んだボタンの value が返ります。キャンセル・Escキー・外側を押したときは null。
 *
 * 開いた直後（0.5秒以内）のクリックは無視します。
 * パソコンでダブルクリックしたとき、2回目のクリックで勝手に選ばれたり閉じたりしないようにするためです。
 */
export function chooseDialog({ title, message = '', options, cancelText = 'キャンセル' }) {
  return new Promise((resolve) => {
    const previousFocus = document.activeElement;
    const openedAt = Date.now();
    const backdrop = document.createElement('div');
    backdrop.className = 'dialog-backdrop';
    backdrop.innerHTML = `
      <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title" ${message ? 'aria-describedby="dialog-message"' : ''}>
        <div class="dialog-body">
          <h2 id="dialog-title">${escapeHTML(title)}</h2>
          ${message ? `<p id="dialog-message">${escapeHTML(message)}</p>` : ''}
        </div>
        <div class="dialog-actions is-stacked">
          ${options.map((o, i) => `<button type="button" data-choice="${i}">${escapeHTML(o.label)}</button>`).join('')}
          <button type="button" data-answer="no" class="is-cancel">${escapeHTML(cancelText)}</button>
        </div>
      </div>`;

    let closed = false;
    const close = (answer) => {
      if (closed) return;
      closed = true;
      const value = answer === false ? null : answer; // closeAllDialogs からは false が届く
      openDialogs.delete(close);
      document.removeEventListener('keydown', onKeydown, true);
      backdrop.classList.remove('show');
      setTimeout(() => backdrop.remove(), 200);
      // 画面を移るとき（何かを選んだとき）は、元の場所にフォーカスを戻さない
      if (value === null && previousFocus && document.contains(previousFocus)) previousFocus.focus({ preventScroll: true });
      resolve(value);
    };

    const onKeydown = (event) => {
      const buttons = [...backdrop.querySelectorAll('button')];
      const index = buttons.indexOf(document.activeElement);
      if (event.key === 'Escape') {
        event.preventDefault();
        close(null);
      } else if (event.key === 'Tab' || event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        // ダイアログの外にフォーカスが出ないようにする（↑↓キーでも移動できます）
        event.preventDefault();
        const next = event.shiftKey || event.key === 'ArrowUp' ? index - 1 : index + 1;
        buttons[(next + buttons.length) % buttons.length].focus();
      }
    };

    backdrop.addEventListener('click', (event) => {
      if (Date.now() - openedAt < 500) return; // ダブルクリックの2回目など
      const choice = event.target.closest('[data-choice]');
      if (choice) close(options[Number(choice.dataset.choice)].value);
      else if (event.target.closest('[data-answer="no"]') || event.target === backdrop) close(null);
    });

    openDialogs.add(close);
    document.addEventListener('keydown', onKeydown, true);
    document.body.appendChild(backdrop);
    requestAnimationFrame(() => backdrop.classList.add('show'));
    backdrop.querySelector('[data-choice]')?.focus();
  });
}

/** 画面を移動するときに、開いているダイアログを閉じる */
export function closeAllDialogs() {
  [...openDialogs].forEach((close) => close(false));
}
