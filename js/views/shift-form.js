// =============================================================
// shift-form.js : シフト（働いた日・時間）の登録・編集・削除の画面
//
// ・#/shift/new[/2026-12-07]  … 新規登録（日付を指定できる）
// ・#/shift/<ID>              … 編集・削除
//
// シフトを登録すると、給料の「見込み」を自動で計算します。
// 見込みは収入には入りません（実際の給料は「実際の給料を入力」で記録します）。
//
// 【STEP 10-2】バイト先・時間・時給の入力欄（setupShiftFields など）は、
// 「まとめて登録」の画面（shift-bulk.js）でも同じものを使います。
// 【STEP 13】時給は、バイト先に登録した「昇給」「特別時給」に合わせて、働く日ごとに自動で入ります。
//   自分で時給を打ち込んだときは、日付を変えてもその時給のままです。
// =============================================================

import {
  BREAK_OPTIONS,
  addShiftPattern,
  deleteShift,
  findJob,
  formatClock,
  formatMinutes,
  getActiveJobs,
  getJobs,
  getShift,
  getShiftPatterns,
  listAllShifts,
  patternKey,
  payDateFor,
  periodMonthFor,
  saveShift,
  shiftPay,
  wageChangeLabel,
  wageInfoOn,
  wageOn,
} from '../jobs.js';
import { confirmDialog, showToast } from '../ui.js';
import {
  escapeHTML,
  formatAmountInput,
  formatDateLabel,
  formatDateTime,
  formatMonthLabel,
  formatYen,
  isValidDateString,
  parseAmountInput,
  todayString,
} from '../utils.js';
import { colorDotHTML, emptyState } from './components.js';
import { setupAmountPad, syncPad } from './amount-pad.js';
import {
  createErrorHelpers,
  formNavHTML,
  guardUnsavedChanges,
  notFoundTemplate,
  preventEnterSubmit,
  setBusy,
} from './form-common.js';

export async function renderShiftForm(root, ctx) {
  const isEdit = ctx.params[0] !== 'new';
  const existing = isEdit ? (await getShift(ctx.params[0] || '')) || null : null;
  if (isEdit && !existing) {
    root.innerHTML = notFoundTemplate('シフトが見つかりませんでした');
    root.querySelector('[data-action="back"]').addEventListener('click', () => ctx.goBack('#/shifts'));
    return;
  }

  const jobs = getJobs().filter((j) => !j.archived || j.id === existing?.jobId);
  if (jobs.length === 0) {
    renderNoJobs(root, ctx, 'シフトを追加');
    return;
  }

  const allShifts = await listAllShifts();
  const presetDate = !isEdit && isValidDateString(ctx.params[1] || '') ? ctx.params[1] : null;
  let saving = false;

  root.innerHTML = template({ isEdit, existing, jobs });
  const form = root.querySelector('form');
  const els = {
    date: form.querySelector('#f-date'),
    memo: form.querySelector('#f-memo'),
    preview: form.querySelector('[data-role="preview"]'),
  };
  const errorsUI = createErrorHelpers(form);

  // ---------- 初期値 ----------
  els.date.value = existing?.date || presetDate || todayString();
  els.memo.value = existing?.memo || '';
  const fields = setupShiftFields(form, { jobs, allShifts, existing, errorsUI, dates: () => [els.date.value], onChange: updatePreview });
  updatePreview();

  const snapshot = () => JSON.stringify([els.date.value, els.memo.value, fields.read()]);
  const initialSnapshot = snapshot();
  const isDirty = () => !saving && snapshot() !== initialSnapshot;

  /** 働いた時間と給料の見込み */
  function updatePreview() {
    const input = fields.read();
    const job = findJob(input.jobId);
    const pay = shiftPay(input, job);
    if (!pay || pay.workMin <= 0 || !Number.isFinite(pay.total)) {
      els.preview.innerHTML = '<p class="list-caption">開始・終了の時刻と時給を入力すると、給料の見込みを計算します。</p>';
      return;
    }
    const lines = [
      ['働いた時間', `${formatMinutes(pay.workMin)}（${formatClock(pay.start)}〜${formatClock(pay.end)}・休憩${pay.breakMin}分）`],
      ['基本給', formatYen(pay.base)],
    ];
    if (pay.nightMin > 0) lines.push([`深夜手当（${formatMinutes(pay.nightMin)}）`, job?.nightPremium ? formatYen(pay.night) : '設定オフ']);
    if (pay.overtimeMin > 0) lines.push([`残業手当（${formatMinutes(pay.overtimeMin)}）`, job?.overtimePremium ? formatYen(pay.overtime) : '設定オフ']);
    if (pay.transport > 0) lines.push(['交通費', formatYen(pay.transport)]);
    let payLine = '';
    if (job && isValidDateString(els.date.value)) {
      const month = periodMonthFor(job, els.date.value);
      payLine = `<p class="list-caption">→ ${escapeHTML(formatMonthLabel(month))}締め分の給料（${escapeHTML(formatDateLabel(payDateFor(job, month)))}支給予定）に入ります。</p>`;
    }
    els.preview.innerHTML = `
      ${lines.map(([label, value]) => `<div class="info-row"><span>${escapeHTML(label)}</span><span>${escapeHTML(value)}</span></div>`).join('')}
      <div class="info-row is-total"><span>この日の見込み</span><strong>${formatYen(pay.total)}</strong></div>
      ${pay.end >= 1440 ? '<p class="list-caption">🌙 日付をまたぐシフトです（終了は翌日の時刻として計算）。</p>' : ''}
      ${payLine}`;
  }

  // ---------- 操作への反応 ----------
  els.date.addEventListener('input', () => {
    errorsUI.clear('date');
    fields.syncWage(); // その日の時給（昇給・特別時給）に合わせる
    updatePreview();
  });
  preventEnterSubmit(form);
  guardUnsavedChanges(ctx, form, isDirty);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return;
    errorsUI.clearAll();
    const input = { ...fields.read(), date: els.date.value, memo: els.memo.value };
    saving = true;
    setBusy(form, true);
    try {
      await saveShift(input, existing);
      showToast(isEdit ? '変更を保存しました' : 'シフトを登録しました');
      ctx.goBack('#/shifts');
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

  form.querySelector('[data-action="delete"]')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: 'このシフトを削除しますか？',
      message: `${formatDateLabel(existing.date)}　${existing.start}〜${existing.end}\n削除すると元に戻せません（記録済みの給料は変わりません）。`,
      confirmText: '削除',
      danger: true,
    });
    if (!ok) return;
    saving = true;
    setBusy(form, true);
    try {
      await deleteShift(existing.id);
      showToast('削除しました');
      ctx.goBack('#/shifts');
    } catch (error) {
      saving = false;
      setBusy(form, false);
      showToast(`削除できませんでした：${error.message}`, { type: 'error' });
    }
  });
}

/* =============================================================
 * 入力欄の共通部品（1件ずつの登録・まとめて登録の両方で使う）【STEP 10-2】
 * ============================================================= */

/** バイト先がまだないときの画面 */
export function renderNoJobs(root, ctx, title) {
  root.innerHTML = `
    <header class="nav-bar">
      <button type="button" class="nav-btn" data-action="cancel">キャンセル</button>
      <h1 class="nav-title">${escapeHTML(title)}</h1>
      <span></span>
    </header>
    ${emptyState({
      icon: '🏪',
      title: 'まだバイト先が登録されていません',
      message: '先にバイト先（時給・締め日・給料日）を登録してください。',
      action: { href: '#/job/new', label: 'バイト先を登録する' },
    })}`;
  root.querySelector('[data-action="cancel"]').addEventListener('click', () => ctx.goBack('#/shifts'));
}

/** 「9:00〜14:00（休憩15分）」 */
export const patternText = (p) => `${p.start}〜${p.end}${Number(p.breakMinutes) ? `（休憩${p.breakMinutes}分）` : ''}`;

/**
 * バイト先・時間・時給の入力欄を動かす（HTML は jobPillsCardHTML と shiftFieldRowsHTML）
 * jobId：最初に選ぶバイト先。existing：編集するシフト。dates()：働く日の一覧を返す。onChange：入力が変わったときに呼ぶ
 * 戻り値：{
 *   read()     … 今の入力 { jobId, start, end, breakMinutes, hourlyWage, transport, autoWage（時給を働く日に合わせているか） }
 *   syncWage() … 働く日が変わったときに呼ぶ（時給を、その日の時給に合わせる）【STEP 13】
 * }
 */
export function setupShiftFields(form, { jobs, allShifts, existing = null, jobId: firstJobId = null, errorsUI, dates, onChange }) {
  let jobId = existing?.jobId || firstJobId || getActiveJobs()[0]?.id || jobs[0].id;
  let wageTouched = Boolean(existing); // 時給・交通費を自分で変えたか（変えていなければバイト先に合わせる）
  // 時給を、働く日の時給（昇給・特別時給）に合わせるか。編集するシフトは、登録してある時給がその日の時給と同じときだけ【STEP 13】
  let autoWage = existing ? existing.hourlyWage === wageOn(findJob(existing.jobId), existing.date) : true;
  const els = {
    jobs: form.querySelector('[data-role="jobs"]'),
    start: form.querySelector('#f-start'),
    end: form.querySelector('#f-end'),
    presets: form.querySelector('[data-role="presets"]'),
    breakMin: form.querySelector('#f-break'),
    wage: form.querySelector('#f-wage'),
    wageNote: form.querySelector('[data-role="wage-note"]'),
    transport: form.querySelector('#f-transport'),
    patternOpen: form.querySelector('[data-action="open-pattern"]'),
    patternRow: form.querySelector('[data-role="pattern-row"]'),
    patternName: form.querySelector('#f-pattern-name'),
    patternError: form.querySelector('[data-role="pattern-error"]'),
  };

  const read = () => ({
    jobId,
    start: els.start.value,
    end: els.end.value,
    breakMinutes: Number(els.breakMin.value),
    hourlyWage: els.wage.value.trim() === '' ? null : parseAmountInput(els.wage.value),
    transport: els.transport.value.trim() === '' ? 0 : parseAmountInput(els.transport.value),
    autoWage,
  });

  /** 時給の欄を、働く日の時給に合わせる（自分で打ち込んだ時給は変えない）。時給の説明も書き直す */
  function syncWage() {
    const job = findJob(jobId);
    if (!job) return;
    const days = [...new Set(dates())].filter(isValidDateString).sort();
    if (!days.length) days.push(todayString());
    const infos = days.map((date) => wageInfoOn(job, date));
    if (autoWage) {
      els.wage.value = formatAmountInput(String(infos[0].wage));
      syncPad(els.wage);
    }
    const counts = new Map(); // 時給ごとの日数
    for (const { wage } of infos) counts.set(wage, (counts.get(wage) || 0) + 1);
    const { wage, change } = infos[0];
    let note = '';
    if (counts.size > 1) {
      const text = [...counts].map(([w, n]) => `${formatYen(w)}が${n}日`).join('、');
      note = autoWage ? `日によって時給が違います（${text}）。それぞれの日の時給で登録します。` : `登録した時給は、日によって違います（${text}）。`;
    } else if (change) note = autoWage ? wageChangeLabel(change) : `この日の時給は${formatYen(wage)}です（${wageChangeLabel(change)}）。`;
    const differs = !autoWage && (counts.size > 1 || (change && parseAmountInput(els.wage.value) !== wage));
    els.wageNote.hidden = !note || (!autoWage && !differs);
    els.wageNote.querySelector('span').textContent = note;
    const button = els.wageNote.querySelector('button');
    button.hidden = !differs;
    button.textContent = counts.size > 1 ? '日ごとの時給にする' : 'この時給にする';
  }

  /** そのバイト先の、いちばん新しいシフト */
  function lastShiftOf(id) {
    return allShifts
      .filter((s) => s.jobId === id && s.id !== existing?.id)
      .sort((a, b) => b.date.localeCompare(a.date) || String(b.createdAt).localeCompare(String(a.createdAt)))[0];
  }

  /** 休憩を入れる（選択肢にない分数のときは、選択肢に足す） */
  function setBreak(minutes) {
    const value = String(Number(minutes) || 0);
    if (![...els.breakMin.options].some((o) => o.value === value)) els.breakMin.add(new Option(formatMinutes(Number(value)), value));
    els.breakMin.value = value;
  }

  function setTimes({ start, end, breakMinutes }) {
    els.start.value = start;
    els.end.value = end;
    setBreak(breakMinutes);
  }

  /** バイト先を選んだときの表示（時給・交通費・よく使う時間） */
  function applyJob(source = null) {
    const job = findJob(jobId);
    els.jobs.querySelectorAll('[data-job-id]').forEach((btn) => {
      const selected = btn.dataset.jobId === jobId;
      btn.classList.toggle('is-selected', selected);
      btn.setAttribute('aria-pressed', String(selected));
    });
    if (source) {
      els.wage.value = formatAmountInput(String(source.hourlyWage));
      els.transport.value = source.transport ? formatAmountInput(String(source.transport)) : '';
    } else if (!wageTouched && job) {
      els.transport.value = job.transport ? formatAmountInput(String(job.transport)) : '';
    }
    [els.wage, els.transport].forEach(syncPad);
    syncWage();
    renderPresets();
  }

  /** よく使う時間（登録したもの → そのバイト先の過去のシフトから、多い順に3つ） */
  function renderPresets() {
    const patterns = getShiftPatterns(findJob(jobId));
    const saved = new Set(patterns.map(patternKey));
    const counts = new Map();
    for (const s of allShifts) {
      if (s.jobId !== jobId) continue;
      const key = patternKey(s);
      if (!saved.has(key)) counts.set(key, (counts.get(key) || 0) + 1);
    }
    const past = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
    const pill = (key, html) => `<button type="button" class="pill" data-preset="${escapeHTML(key)}">${html}</button>`;
    els.presets.hidden = patterns.length + past.length === 0;
    els.presets.innerHTML = [
      ...patterns.map((p) => pill(patternKey(p), `<strong>${escapeHTML(p.name)}</strong> ${escapeHTML(patternText(p))}`)),
      ...past.map(([key]) => {
        const [start, end, br] = key.split('|');
        return pill(key, escapeHTML(patternText({ start, end, breakMinutes: br })));
      }),
    ].join('');
  }

  // ---------- 初期値 ----------
  const last = lastShiftOf(jobId);
  const firstPattern = getShiftPatterns(findJob(jobId))[0];
  setTimes(existing || last || firstPattern || { start: '10:00', end: '18:00', breakMinutes: 60 });
  applyJob(existing);

  // ---------- 操作への反応 ----------
  const clearTimeErrors = () => ['start', 'end', 'breakMinutes'].forEach((f) => errorsUI.clear(f));
  els.jobs.addEventListener('click', (event) => {
    const next = event.target.closest('[data-job-id]')?.dataset.jobId;
    if (!next || next === jobId) return;
    jobId = next;
    errorsUI.clear('jobId');
    autoWage = !existing; // 登録済みのシフトは、バイト先を変えても時給は変えない
    if (!existing) {
      wageTouched = false;
      const times = lastShiftOf(jobId) || getShiftPatterns(findJob(jobId))[0];
      if (times) setTimes(times);
    }
    closePatternRow();
    applyJob();
    onChange();
  });
  els.presets.addEventListener('click', (event) => {
    const key = event.target.closest('[data-preset]')?.dataset.preset;
    if (!key) return;
    const [start, end, breakMinutes] = key.split('|');
    setTimes({ start, end, breakMinutes });
    clearTimeErrors();
    onChange();
  });
  [els.start, els.end].forEach((el) =>
    el.addEventListener('input', () => {
      clearTimeErrors();
      onChange();
    }),
  );
  els.breakMin.addEventListener('change', () => {
    errorsUI.clear('breakMinutes');
    onChange();
  });
  const wageField = (input, field) =>
    setupAmountPad(input, {
      form,
      onChange: () => {
        wageTouched = true;
        if (input === els.wage) {
          autoWage = false;
          syncWage();
        }
        errorsUI.clear(field);
        onChange();
      },
    });
  wageField(els.wage, 'hourlyWage');
  wageField(els.transport, 'transport');
  els.wageNote.querySelector('button').addEventListener('click', () => {
    autoWage = true; // 登録した時給（昇給・特別時給）に戻す
    errorsUI.clear('hourlyWage');
    syncWage();
    onChange();
  });

  // ---------- 「よく使う時間」に保存 ----------
  function closePatternRow() {
    els.patternRow.hidden = true;
    els.patternOpen.hidden = false;
    els.patternName.value = '';
    els.patternError.textContent = '';
  }
  els.patternOpen.addEventListener('click', () => {
    els.patternRow.hidden = false;
    els.patternOpen.hidden = true;
    els.patternName.focus();
  });
  els.patternName.addEventListener('input', () => {
    els.patternError.textContent = '';
  });
  let savingPattern = false;
  form.querySelector('[data-action="save-pattern"]').addEventListener('click', async () => {
    if (savingPattern) return;
    savingPattern = true;
    try {
      const { start, end, breakMinutes } = read();
      const name = els.patternName.value;
      await addShiftPattern(jobId, { name, start, end, breakMinutes });
      closePatternRow();
      renderPresets();
      showToast('よく使う時間に保存しました');
    } catch (error) {
      els.patternError.textContent = error.message;
    } finally {
      savingPattern = false;
    }
  });

  return { read, syncWage };
}

/** バイト先を選ぶカード */
export function jobPillsCardHTML(jobs) {
  return `
      <section class="card category-card" data-field="jobId" aria-labelledby="job-title">
        <h2 class="card-title" id="job-title">バイト先</h2>
        <div class="pill-row job-pills" data-role="jobs">
          ${jobs
            .map(
              (j) => `<button type="button" class="pill job-pill" data-job-id="${escapeHTML(j.id)}" aria-pressed="false">${colorDotHTML(j.color, 'is-dot')}${escapeHTML(j.name)}</button>`,
            )
            .join('')}
        </div>
        <p class="field-error" data-error-for="jobId" aria-live="polite"></p>
      </section>`;
}

/** 開始・終了・休憩・時給・交通費の入力欄（カードの中の行） */
export function shiftFieldRowsHTML() {
  return `
        <div class="form-item" data-field="start">
          <div class="form-row">
            <label for="f-start">開始</label>
            <input id="f-start" type="time" required step="300" data-focus-for="start">
          </div>
          <p class="field-error" data-error-for="start" aria-live="polite"></p>
        </div>
        <div class="form-item" data-field="end">
          <div class="form-row">
            <label for="f-end">終了</label>
            <input id="f-end" type="time" required step="300" data-focus-for="end">
          </div>
          <p class="field-error" data-error-for="end" aria-live="polite"></p>
        </div>
        <div class="form-item">
          <div class="pill-row preset-row" data-role="presets" hidden></div>
        </div>
        <div class="form-item" data-field="breakMinutes">
          <div class="form-row">
            <label for="f-break">休憩</label>
            <select id="f-break" data-focus-for="breakMinutes">
              ${BREAK_OPTIONS.map((m) => `<option value="${m}">${m === 0 ? 'なし' : formatMinutes(m)}</option>`).join('')}
            </select>
          </div>
          <p class="field-error" data-error-for="breakMinutes" aria-live="polite"></p>
        </div>
        <div class="form-item">
          <button type="button" class="form-link-btn" data-action="open-pattern">＋ この時間を「よく使う時間」に保存</button>
          <div data-role="pattern-row" hidden>
            <div class="form-row">
              <label for="f-pattern-name">よく使う時間の名前</label>
              <input id="f-pattern-name" type="text" maxlength="20" placeholder="例：早番" autocomplete="off">
              <button type="button" class="mini-btn" data-action="save-pattern">保存</button>
            </div>
            <p class="field-error" data-role="pattern-error" aria-live="polite"></p>
          </div>
        </div>
        <div class="form-item" data-field="hourlyWage">
          <div class="form-row">
            <label for="f-wage">時給（円）</label>
            <input id="f-wage" type="text" inputmode="numeric" maxlength="7" autocomplete="off" data-focus-for="hourlyWage">
          </div>
          <p class="wage-note" data-role="wage-note" aria-live="polite" hidden><span></span><button type="button" class="text-btn"></button></p>
          <p class="field-error" data-error-for="hourlyWage" aria-live="polite"></p>
        </div>
        <div class="form-item" data-field="transport">
          <div class="form-row">
            <label for="f-transport">交通費</label>
            <input id="f-transport" type="text" inputmode="numeric" maxlength="7" placeholder="なしなら空欄" autocomplete="off" data-focus-for="transport">
          </div>
          <p class="field-error" data-error-for="transport" aria-live="polite"></p>
        </div>`;
}

function template({ isEdit, existing, jobs }) {
  return `
    <form class="tx-form" novalidate>
      ${formNavHTML(isEdit ? 'シフトを編集' : 'シフトを追加')}
      ${jobPillsCardHTML(jobs)}

      <div class="card form-group">
        <div class="form-item" data-field="date">
          <div class="form-row">
            <label for="f-date">日付</label>
            <input id="f-date" type="date" required data-focus-for="date">
          </div>
          <p class="field-error" data-error-for="date" aria-live="polite"></p>
        </div>
        ${shiftFieldRowsHTML()}
      </div>
      <p class="hint">終了が開始より前の時刻（例：18:00〜翌2:00）は、日付をまたいだシフトとして計算します。予定のシフトを先に登録して、実際の時間が変わったら直す使い方もできます。</p>

      <section class="card shift-preview" data-role="preview" aria-live="polite"></section>

      <div class="card form-group">
        <div class="form-item">
          <div class="form-row is-column">
            <label for="f-memo">メモ</label>
            <textarea id="f-memo" rows="2" maxlength="200" placeholder="例：レジ担当、早上がり"></textarea>
          </div>
        </div>
      </div>

      <div class="form-actions">
        <button type="submit" class="btn btn-primary">${isEdit ? '変更を保存' : '登録する'}</button>
        ${isEdit ? '<button type="button" class="btn btn-destructive" data-action="delete">このシフトを削除</button>' : ''}
      </div>
      ${
        isEdit
          ? `<p class="meta-info">登録日時：${escapeHTML(formatDateTime(existing.createdAt))}<br>最終更新：${escapeHTML(formatDateTime(existing.updatedAt))}</p>`
          : ''
      }
    </form>`;
}

