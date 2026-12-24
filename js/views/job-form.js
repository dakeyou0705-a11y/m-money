// =============================================================
// job-form.js : バイト先の登録・編集・削除の画面
//
// ・#/job/new        … 新規登録
// ・#/job/<ID>/edit  … 編集・削除
//
// 【STEP 10-2】「よく使う時間」（早番・遅番など）の登録・変更・削除を追加しました。
// 【STEP 13】「昇給」（いつから）と「特別時給」（いつからいつまで）の登録・変更・削除を追加しました。
// =============================================================

import { getAccounts } from '../assets.js';
import {
  BREAK_OPTIONS,
  JOB_COLORS,
  JOB_COLOR_NAMES,
  MAX_PATTERNS,
  MAX_WAGE_CHANGES,
  PAY_MONTH_OPTIONS,
  deleteJob,
  findJob,
  findJobUsage,
  findShiftsToRewage,
  formatMinutes,
  getShiftPatterns,
  getWageChanges,
  isSpecialWage,
  payDateFor,
  periodMonthFor,
  saveJob,
} from '../jobs.js';
import { alertDialog, chooseDialog, confirmDialog, showToast } from '../ui.js';
import { escapeHTML, formatAmountInput, formatDateLabel, formatMonthLabel, formatShortDate, formatYen, parseAmountInput, shiftMonth, todayString } from '../utils.js';
import { colorDotHTML } from './components.js';
import { dayOptionsHTML } from './card-form.js';
import { setupAmountPad } from './amount-pad.js';
import {
  accountOptionsHTML,
  createErrorHelpers,
  formNavHTML,
  formSnapshot,
  guardUnsavedChanges,
  preventEnterSubmit,
  setBusy,
} from './form-common.js';

export async function renderJobForm(root, ctx) {
  const isEdit = ctx.params[0] !== 'new';
  const existing = isEdit ? findJob(ctx.params[0]) : null;
  if (isEdit && !existing) {
    ctx.replace('#/shifts');
    return;
  }
  let saving = false;
  let color = existing?.color || JOB_COLORS[0];

  root.innerHTML = template({ isEdit, existing });
  const form = root.querySelector('form');
  const els = {
    name: form.querySelector('#f-name'),
    colors: form.querySelector('[data-role="colors"]'),
    wage: form.querySelector('#f-wage'),
    wageChanges: form.querySelector('[data-role="wage-changes"]'),
    addWage: form.querySelector('[data-role="add-wage"]'),
    transport: form.querySelector('#f-transport'),
    night: form.querySelector('#f-night'),
    overtime: form.querySelector('#f-overtime'),
    closing: form.querySelector('#f-closing'),
    payMonth: form.querySelector('#f-pay-month'),
    payDay: form.querySelector('#f-pay-day'),
    weekend: form.querySelector('#f-weekend'),
    account: form.querySelector('#f-account'),
    preview: form.querySelector('[data-role="preview"]'),
    memo: form.querySelector('#f-memo'),
    archived: form.querySelector('#f-archived'),
    patterns: form.querySelector('[data-role="patterns"]'),
    addPattern: form.querySelector('[data-action="add-pattern"]'),
  };
  const errorsUI = createErrorHelpers(form);

  // ---------- 初期値 ----------
  els.name.value = existing?.name || '';
  els.wage.value = existing ? formatAmountInput(String(existing.hourlyWage)) : '';
  els.transport.value = existing?.transport ? formatAmountInput(String(existing.transport)) : '';
  els.night.checked = existing ? existing.nightPremium !== false : true;
  els.overtime.checked = existing ? existing.overtimePremium !== false : true;
  els.closing.value = String(existing?.closingDay || 31);
  els.payMonth.value = String(existing?.payMonthOffset ?? 1);
  els.payDay.value = String(existing?.payDay || 25);
  els.weekend.checked = existing ? existing.payWeekendShift !== false : true;
  const firstBank = getAccounts().find((a) => !a.archived && a.kind === 'bank')?.id || '';
  els.account.innerHTML = accountOptionsHTML({ selectedId: existing ? existing.accountId || '' : firstBank, noneOption: '未設定' });
  els.memo.value = existing?.memo || '';
  if (els.archived) els.archived.checked = Boolean(existing?.archived);
  getShiftPatterns(existing).forEach((p) => addPatternRow(p));
  updatePatternButton();
  getWageChanges(existing).forEach((c) => addWageRow(c, isSpecialWage(c)));
  updateWageButtons();
  applyColor();
  updatePreview();

  const initialSnapshot = formSnapshot(form, [color]);
  const isDirty = () => !saving && formSnapshot(form, [color]) !== initialSnapshot;

  function applyColor() {
    els.colors.querySelectorAll('[data-color-id]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.colorId === color));
    });
  }

  /** よく使う時間の入力欄を1件分ふやす */
  function addPatternRow(pattern) {
    const li = document.createElement('li');
    li.className = 'pattern-item';
    li.dataset.patternId = pattern?.id || '';
    const minutes = Number(pattern?.breakMinutes) || 0;
    const options = BREAK_OPTIONS.includes(minutes) ? BREAK_OPTIONS : [...BREAK_OPTIONS, minutes].sort((a, b) => a - b);
    li.innerHTML = `
      <div class="pattern-line">
        <input type="text" data-p="name" maxlength="20" placeholder="名前（例：早番）" aria-label="名前" autocomplete="off">
        <select data-p="break" aria-label="休憩">${options.map((m) => `<option value="${m}">${m === 0 ? '休憩なし' : `休憩${formatMinutes(m)}`}</option>`).join('')}</select>
      </div>
      <div class="pattern-line">
        <input type="time" data-p="start" step="300" aria-label="開始">
        <span aria-hidden="true">〜</span>
        <input type="time" data-p="end" step="300" aria-label="終了">
        <button type="button" class="mini-btn is-danger" data-action="remove-pattern">削除</button>
      </div>`;
    li.querySelector('[data-p="name"]').value = pattern?.name || '';
    li.querySelector('[data-p="start"]').value = pattern?.start || '';
    li.querySelector('[data-p="end"]').value = pattern?.end || '';
    li.querySelector('[data-p="break"]').value = String(minutes);
    els.patterns.append(li);
    return li;
  }
  const readPatterns = () =>
    [...els.patterns.children].map((li) => ({
      id: li.dataset.patternId || null,
      name: li.querySelector('[data-p="name"]').value,
      start: li.querySelector('[data-p="start"]').value,
      end: li.querySelector('[data-p="end"]').value,
      breakMinutes: Number(li.querySelector('[data-p="break"]').value),
    }));
  function updatePatternButton() {
    els.addPattern.hidden = els.patterns.children.length >= MAX_PATTERNS;
  }

  /** 昇給・特別時給の入力欄を1件分ふやす【STEP 13】 */
  function addWageRow(change, special) {
    const li = document.createElement('li');
    li.className = 'pattern-item wage-item';
    li.dataset.wageId = change?.id || '';
    li.dataset.special = String(special);
    const label = special ? '特別時給' : '昇給';
    li.innerHTML = `
      <div class="pattern-line">
        <span class="badge ${special ? 'tone-orange' : 'tone-green'}">${label}</span>
        <input type="text" data-w="wage" inputmode="numeric" maxlength="7" placeholder="${special ? '例：1,500' : '例：1,150'}" aria-label="${label}の時給（円）" autocomplete="off">
        <span>円</span>
        <button type="button" class="mini-btn is-danger" data-action="remove-wage" aria-label="この${label}を削除">削除</button>
      </div>
      <div class="pattern-line">
        <input type="date" data-w="from" aria-label="${special ? '始まる日' : 'いつから'}">
        ${special ? '<span aria-hidden="true">〜</span><input type="date" data-w="to" aria-label="終わる日">' : '<span>からずっと</span>'}
      </div>`;
    const wage = li.querySelector('[data-w="wage"]');
    const from = li.querySelector('[data-w="from"]');
    const to = li.querySelector('[data-w="to"]');
    wage.value = change ? formatAmountInput(String(change.wage)) : '';
    // 昇給は来月の1日から、特別時給は今日の1日だけを、最初に入れておく
    from.value = change?.from || (special ? todayString() : `${shiftMonth(todayString().slice(0, 7), 1)}-01`);
    if (to) {
      to.value = change?.to || from.value;
      to.min = from.value;
      from.addEventListener('change', () => {
        if (!from.value) return;
        to.min = from.value;
        if (!to.value || to.value < from.value) to.value = from.value; // 終わる日が、始まる日より前にならないようにする
      });
    }
    els.wageChanges.append(li);
    setupAmountPad(wage, { form, onChange: () => errorsUI.clear('wageChanges') });
    return li;
  }
  const readWageChanges = () =>
    [...els.wageChanges.children].map((li) => {
      const wage = li.querySelector('[data-w="wage"]').value;
      return {
        id: li.dataset.wageId || null,
        special: li.dataset.special === 'true',
        wage: wage.trim() === '' ? null : parseAmountInput(wage),
        from: li.querySelector('[data-w="from"]').value,
        to: li.querySelector('[data-w="to"]')?.value || null,
      };
    });
  function updateWageButtons() {
    els.addWage.hidden = els.wageChanges.children.length >= MAX_WAGE_CHANGES;
  }

  /** 登録済みのシフトの時給も変えるかを聞く。戻り値：一緒に変えるシフトの一覧（保存をやめるときは null） */
  async function askRewage(input) {
    const targets = await findShiftsToRewage(existing, input);
    if (!targets.length) return [];
    const lines = targets.slice(0, 5).map((t) => `${formatShortDate(t.date)}　${formatYen(t.oldWage)} → ${formatYen(t.newWage)}`);
    if (targets.length > lines.length) lines.push(`ほか${targets.length - lines.length}件`);
    const answer = await chooseDialog({
      title: `登録済みのシフト${targets.length}件の時給も変えますか？`,
      message: `${lines.join('\n')}\n\n自分で時給を打ち込んだシフトと、実際の給料を入力済みの分は変わりません。`,
      options: [
        { value: 'change', label: 'シフトの時給も変える' },
        { value: 'keep', label: 'シフトはそのままにする' },
      ],
    });
    if (!answer) return null;
    return answer === 'change' ? targets : [];
  }

  /** 「今日働いた分は、いつ支給されるか」の例 */
  function updatePreview() {
    const job = {
      closingDay: Number(els.closing.value),
      payDay: Number(els.payDay.value),
      payMonthOffset: Number(els.payMonth.value),
      payWeekendShift: els.weekend.checked,
    };
    if (job.payMonthOffset === 0 && job.payDay <= job.closingDay) {
      els.preview.textContent = '当月払いの場合は、給料日を締め日より後の日にしてください。';
      return;
    }
    const today = todayString();
    const month = periodMonthFor(job, today);
    els.preview.textContent = `例：今日（${formatShortDate(today)}）働いた分は「${formatMonthLabel(month)}締め分」になり、${formatDateLabel(payDateFor(job, month), { withYear: true })}に支給される予定です。`;
  }

  // ---------- 操作への反応 ----------
  els.colors.addEventListener('click', (event) => {
    const next = event.target.closest('[data-color-id]')?.dataset.colorId;
    if (!next) return;
    color = next;
    applyColor();
  });
  [els.closing, els.payMonth, els.payDay, els.weekend].forEach((el) =>
    el.addEventListener('change', () => {
      errorsUI.clear('payDay');
      updatePreview();
    }),
  );
  els.name.addEventListener('input', () => errorsUI.clear('name'));
  els.addPattern.addEventListener('click', () => {
    addPatternRow(null).querySelector('[data-p="name"]').focus();
    updatePatternButton();
  });
  els.patterns.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action="remove-pattern"]');
    if (!button) return;
    button.closest('.pattern-item').remove(); // 「変更を保存」を押すまでは、登録したものは消えない
    errorsUI.clear('shiftPatterns');
    updatePatternButton();
    els.addPattern.focus({ preventScroll: true });
  });
  els.patterns.addEventListener('input', () => errorsUI.clear('shiftPatterns'));
  els.addWage.addEventListener('click', (event) => {
    const kind = event.target.closest('[data-add-wage]')?.dataset.addWage;
    if (!kind) return;
    addWageRow(null, kind === 'special').querySelector('[data-w="wage"]').focus();
    updateWageButtons();
  });
  els.wageChanges.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action="remove-wage"]');
    if (!button) return;
    button.closest('.wage-item').remove(); // 「変更を保存」を押すまでは、登録したものは消えない
    errorsUI.clear('wageChanges');
    updateWageButtons();
    els.addWage.querySelector('button').focus({ preventScroll: true });
  });
  els.wageChanges.addEventListener('input', () => errorsUI.clear('wageChanges'));
  setupAmountPad(els.wage, { form, onChange: () => errorsUI.clear('hourlyWage') });
  setupAmountPad(els.transport, { form, onChange: () => errorsUI.clear('transport') });
  preventEnterSubmit(form);
  guardUnsavedChanges(ctx, form, isDirty);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return;
    errorsUI.clearAll();
    const input = {
      name: els.name.value,
      color,
      hourlyWage: els.wage.value.trim() === '' ? null : parseAmountInput(els.wage.value),
      transport: els.transport.value.trim() === '' ? 0 : parseAmountInput(els.transport.value),
      nightPremium: els.night.checked,
      overtimePremium: els.overtime.checked,
      closingDay: Number(els.closing.value),
      payDay: Number(els.payDay.value),
      payMonthOffset: Number(els.payMonth.value),
      payWeekendShift: els.weekend.checked,
      accountId: els.account.value || null,
      memo: els.memo.value,
      archived: els.archived ? els.archived.checked : false,
      shiftPatterns: readPatterns(),
      wageChanges: readWageChanges(),
    };
    saving = true;
    setBusy(form, true);
    try {
      const rewage = existing ? await askRewage(input) : [];
      if (!rewage) {
        saving = false;
        setBusy(form, false);
        return;
      }
      const job = await saveJob(input, existing, { rewage });
      showToast(isEdit ? '変更を保存しました' : 'バイト先を登録しました');
      if (isEdit) ctx.goBack(`#/job/${encodeURIComponent(job.id)}`);
      else ctx.replace(`#/job/${encodeURIComponent(job.id)}`);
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

  const showInUseAlert = (usage) =>
    alertDialog({
      title: 'このバイト先は削除できません',
      message: `給料の記録 ${usage.transactions}件 で使われているため、過去の記録を守るために削除できません。\n辞めたバイト先は「使っていないバイト先にする」をオンにすると、選択肢から隠せます。`,
    });

  form.querySelector('[data-action="delete"]')?.addEventListener('click', async () => {
    const usage = await findJobUsage(existing.id);
    if (usage.transactions > 0) {
      await showInUseAlert(usage);
      return;
    }
    const ok = await confirmDialog({
      title: `「${existing.name}」を削除しますか？`,
      message: `${usage.shifts > 0 ? `このバイト先のシフト ${usage.shifts}件 も一緒に削除されます。\n` : ''}削除すると元に戻せません。`,
      confirmText: '削除',
      danger: true,
    });
    if (!ok) return;
    saving = true;
    setBusy(form, true);
    try {
      await deleteJob(existing.id);
      showToast('削除しました');
      ctx.replace('#/shifts');
    } catch (error) {
      saving = false;
      setBusy(form, false);
      if (error.usage) await showInUseAlert(error.usage);
      else showToast(`削除できませんでした：${error.message}`, { type: 'error' });
    }
  });

  return () => {
    if (!isEdit && window.matchMedia('(hover: hover) and (pointer: fine)').matches) els.name.focus();
  };
}

function template({ isEdit, existing }) {
  return `
    <form class="tx-form" novalidate>
      ${formNavHTML(isEdit ? 'バイト先を編集' : 'バイト先を追加')}

      <div class="card form-group">
        <div class="form-item" data-field="name">
          <div class="form-row">
            <label for="f-name">バイト先の名前</label>
            <input id="f-name" type="text" maxlength="50" placeholder="例：〇〇カフェ" data-focus-for="name" enterkeyhint="next">
          </div>
          <p class="field-error" data-error-for="name" aria-live="polite"></p>
        </div>
        <div class="form-item">
          <div class="form-row is-column">
            <span class="label-text">色（カレンダーの印）</span>
            <div class="color-row" data-role="colors" aria-label="カレンダーに表示する色">
              ${JOB_COLORS.map((c) => `<button type="button" class="color-dot" data-color-id="${c}" aria-label="${JOB_COLOR_NAMES[c]}" aria-pressed="false">${colorDotHTML(c)}</button>`).join('')}
            </div>
          </div>
        </div>
      </div>

      <section class="card form-group" aria-labelledby="wage-title">
        <h2 class="card-title" id="wage-title">時給・手当</h2>
        <div class="form-item" data-field="hourlyWage">
          <div class="form-row">
            <label for="f-wage">基本の時給（円）</label>
            <input id="f-wage" type="text" inputmode="numeric" maxlength="7" placeholder="例：1,100" autocomplete="off" data-focus-for="hourlyWage">
          </div>
          <p class="field-error" data-error-for="hourlyWage" aria-live="polite"></p>
        </div>
        <div class="form-item" data-field="wageChanges">
          <ul class="pattern-list wage-list" data-role="wage-changes"></ul>
          <p class="field-error" data-error-for="wageChanges" aria-live="polite"></p>
          <div class="wage-add" data-role="add-wage">
            <button type="button" class="form-link-btn" data-add-wage="raise">＋ 昇給</button>
            <button type="button" class="form-link-btn" data-add-wage="special">＋ 特別時給</button>
          </div>
        </div>
        <div class="form-item" data-field="transport">
          <div class="form-row">
            <label for="f-transport">交通費（1日あたり）</label>
            <input id="f-transport" type="text" inputmode="numeric" maxlength="7" placeholder="なしなら空欄" autocomplete="off" data-focus-for="transport">
          </div>
          <p class="field-error" data-error-for="transport" aria-live="polite"></p>
        </div>
        <div class="form-item">
          <label class="form-row switch-row" for="f-night">
            <span>深夜手当（22時〜翌5時は25%増し）</span>
            <input id="f-night" type="checkbox" class="switch">
          </label>
        </div>
        <div class="form-item">
          <label class="form-row switch-row" for="f-overtime">
            <span>残業手当（1日8時間を超えた分は25%増し）</span>
            <input id="f-overtime" type="checkbox" class="switch">
          </label>
        </div>
      </section>

      <section class="card form-group" aria-labelledby="pay-title">
        <h2 class="card-title" id="pay-title">締め日と給料日</h2>
        <div class="form-item" data-field="closingDay">
          <div class="form-row">
            <label for="f-closing">締め日</label>
            <select id="f-closing" data-focus-for="closingDay">${dayOptionsHTML(31)}</select>
          </div>
          <p class="field-error" data-error-for="closingDay" aria-live="polite"></p>
        </div>
        <div class="form-item" data-field="payMonthOffset">
          <div class="form-row">
            <label for="f-pay-month">給料日の月</label>
            <select id="f-pay-month" data-focus-for="payMonthOffset">
              ${PAY_MONTH_OPTIONS.map((o) => `<option value="${o.value}">${escapeHTML(o.label)}</option>`).join('')}
            </select>
          </div>
          <p class="field-error" data-error-for="payMonthOffset" aria-live="polite"></p>
        </div>
        <div class="form-item" data-field="payDay">
          <div class="form-row">
            <label for="f-pay-day">給料日</label>
            <select id="f-pay-day" data-focus-for="payDay">${dayOptionsHTML(25)}</select>
          </div>
          <p class="field-error" data-error-for="payDay" aria-live="polite"></p>
        </div>
        <div class="form-item">
          <label class="form-row switch-row" for="f-weekend">
            <span>土日の場合は前の平日にする<small>給料日が土日なら、前の金曜日にずらします（祝日には対応していません）</small></span>
            <input id="f-weekend" type="checkbox" class="switch">
          </label>
        </div>
        <div class="form-item" data-field="accountId">
          <div class="form-row">
            <label for="f-account">振込先</label>
            <select id="f-account" data-focus-for="accountId"></select>
          </div>
          <p class="field-error" data-error-for="accountId" aria-live="polite"></p>
        </div>
      </section>
      <p class="hint card-hint" data-role="preview"></p>
      <section class="card form-group" data-field="shiftPatterns" aria-labelledby="pattern-title">
        <h2 class="card-title" id="pattern-title">よく使う時間</h2>
        <ul class="pattern-list" data-role="patterns"></ul>
        <p class="field-error" data-error-for="shiftPatterns" aria-live="polite"></p>
        <button type="button" class="form-link-btn" data-action="add-pattern">＋ 時間を追加</button>
      </section>
      <p class="hint">「早番 9:00〜14:00」のように登録すると、シフトの入力画面で、押すだけで時間が入ります。変えたり消したりしても、登録済みのシフトは変わりません。</p>
      <p class="hint">給料の見込みは「時給 × 働いた時間 ＋ 手当 ＋ 交通費」で計算します（税金などは引いていません）。実際の金額は、振り込まれたあとに「実際の給料を入力」で記録してください。</p>

      <div class="card form-group">
        <div class="form-item">
          <div class="form-row is-column">
            <label for="f-memo">メモ</label>
            <textarea id="f-memo" rows="2" maxlength="1000" placeholder="例：店長の連絡先、シフト提出は毎月20日"></textarea>
          </div>
        </div>
      </div>

      ${
        isEdit
          ? `
        <div class="card form-group">
          <div class="form-item">
            <label class="form-row switch-row" for="f-archived">
              <span>使っていないバイト先にする<small>シフトの入力画面の選択肢に表示しなくなります（記録はそのまま残ります）</small></span>
              <input id="f-archived" type="checkbox" class="switch">
            </label>
          </div>
        </div>
        <p class="hint">「基本の時給」だけを変えても、登録済みのシフトの時給は変わりません。締め日・給料日を変えると、これまでのシフトも新しい設定で計算し直されます。</p>`
          : ''
      }

      <div class="form-actions">
        <button type="submit" class="btn btn-primary">${isEdit ? '変更を保存' : '登録する'}</button>
        ${isEdit ? '<button type="button" class="btn btn-destructive" data-action="delete">このバイト先を削除</button>' : ''}
      </div>
      ${isEdit ? `<p class="meta-info">登録したバイト先：${escapeHTML(existing.name)}</p>` : ''}
    </form>`;
}
