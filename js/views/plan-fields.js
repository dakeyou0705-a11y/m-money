// =============================================================
// plan-fields.js : 予定・定期設定の入力画面で共通に使う部品【STEP 7】
//
// ・ラベルの選択（色付きのボタンを並べて、1つ選ぶ。「なし」も選べる）
// ・終日／開始・終了の時刻
// =============================================================

import { getLabels, findLabel } from '../labels.js';
import { isValidTime } from '../plans.js';
import { escapeHTML } from '../utils.js';
import { colorDotHTML } from './components.js';

/* ---------------- ラベル ---------------- */

/** ラベルを選ぶ欄（中身は setupLabelPicker で作る） */
export function labelFieldHTML() {
  return `
    <div class="card form-group">
      <div class="form-item" data-field="labelId">
        <div class="form-row is-column">
          <div class="label-field-head">
            <span class="label-text" id="label-field-title">ラベル</span>
            <a class="text-link" href="#/labels">ラベルを編集</a>
          </div>
          <div class="pill-row label-picker" data-role="label-picker" role="group" aria-labelledby="label-field-title"></div>
        </div>
        <p class="field-error" data-error-for="labelId" aria-live="polite"></p>
      </div>
    </div>`;
}

/**
 * ラベルの選択ボタンを作る
 * 戻り値：{ get value() … 選んでいるラベルのID（なしは null） }
 */
export function setupLabelPicker(container, selectedId = null, onChange = () => {}) {
  let value = findLabel(selectedId) ? selectedId : null;

  const render = () => {
    const button = (id, name, color) => `
      <button type="button" class="pill label-pill" data-label-id="${escapeHTML(id)}" aria-pressed="${String((value || '') === id)}">
        ${color ? colorDotHTML(color, 'is-dot') : '<span class="label-none-mark" aria-hidden="true"></span>'}${escapeHTML(name)}
      </button>`;
    container.innerHTML = [button('', 'なし', null), ...getLabels().map((l) => button(l.id, l.name, l.color))].join('');
  };

  container.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-label-id]');
    if (!btn) return;
    value = btn.dataset.labelId || null;
    container.querySelectorAll('[data-label-id]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
    onChange(value);
  });

  render();
  return {
    get value() {
      return value;
    },
  };
}

/* ---------------- 終日・時刻 ---------------- */

/** 終日のスイッチと、開始・終了の時刻（prefix は入力欄のIDの頭に付ける文字） */
export function timeFieldsHTML(prefix = 'p') {
  return `
    <div class="form-item">
      <label class="form-row switch-row" for="${prefix}-allday">
        <span>終日<small>オフにすると、開始・終了の時刻を入れられます</small></span>
        <input id="${prefix}-allday" type="checkbox" class="switch" data-role="allday">
      </label>
    </div>
    <div class="form-item" data-field="startTime" data-role="time-item" hidden>
      <div class="form-row">
        <label for="${prefix}-start-time">開始時刻</label>
        <input id="${prefix}-start-time" type="time" step="300" data-role="start-time" data-focus-for="startTime">
      </div>
      <p class="field-error" data-error-for="startTime" aria-live="polite"></p>
    </div>
    <div class="form-item" data-field="endTime" data-role="time-item" hidden>
      <div class="form-row">
        <label for="${prefix}-end-time">終了時刻（任意）</label>
        <input id="${prefix}-end-time" type="time" step="300" data-role="end-time" data-focus-for="endTime">
      </div>
      <p class="field-error" data-error-for="endTime" aria-live="polite"></p>
    </div>`;
}

/**
 * 終日・時刻の入力欄を動かす
 * source：最初に入れる内容（{ allDay, startTime, endTime }。なければ終日）
 * 戻り値：{ collect() … { allDay, startTime, endTime } }
 */
export function setupTimeFields(form, source = null, errorsUI = null) {
  const allDay = form.querySelector('[data-role="allday"]');
  const start = form.querySelector('[data-role="start-time"]');
  const end = form.querySelector('[data-role="end-time"]');
  const items = [...form.querySelectorAll('[data-role="time-item"]')];

  const timed = source && source.allDay === false && isValidTime(source.startTime);
  allDay.checked = !timed;
  start.value = timed ? source.startTime : '';
  end.value = timed && isValidTime(source.endTime) ? source.endTime : '';

  const apply = () => items.forEach((el) => (el.hidden = allDay.checked));
  allDay.addEventListener('change', () => {
    errorsUI?.clear('startTime');
    errorsUI?.clear('endTime');
    // 時刻を入れるときは、よく使う「10:00〜11:00」を最初に入れておく（すぐ変えられる）
    if (!allDay.checked && !start.value) {
      start.value = '10:00';
      if (!end.value) end.value = '11:00';
    }
    apply();
  });
  start.addEventListener('input', () => errorsUI?.clear('startTime'));
  end.addEventListener('input', () => errorsUI?.clear('endTime'));
  apply();

  return {
    collect() {
      if (allDay.checked) return { allDay: true, startTime: null, endTime: null };
      return { allDay: false, startTime: start.value || null, endTime: end.value || null };
    },
  };
}
