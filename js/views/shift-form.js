// =============================================================
// shift-form.js : シフト（働いた日・時間）の登録・編集・削除の画面
//
// ・#/shift/new[/2026-12-07]  … 新規登録（日付を指定できる）
// ・#/shift/<ID>              … 編集・削除
//
// シフトを登録すると、給料の「見込み」を自動で計算します。
// 見込みは収入には入りません（実際の給料は「実際の給料を入力」で記録します）。
// =============================================================

import {
  deleteShift,
  findJob,
  formatClock,
  formatMinutes,
  getActiveJobs,
  getJobs,
  getShift,
  listAllShifts,
  payDateFor,
  periodMonthFor,
  saveShift,
  shiftPay,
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
import {
  createErrorHelpers,
  formNavHTML,
  guardUnsavedChanges,
  notFoundTemplate,
  preventEnterSubmit,
  setBusy,
  setupAmountInput,
} from './form-common.js';

/** 休憩の選択肢（分） */
const BREAK_OPTIONS = [0, 15, 30, 45, 60, 75, 90, 120, 150, 180];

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
    root.innerHTML = `
      <header class="nav-bar">
        <button type="button" class="nav-btn" data-action="cancel">キャンセル</button>
        <h1 class="nav-title">シフトを追加</h1>
        <span></span>
      </header>
      ${emptyState({
        icon: '🏪',
        title: 'まだバイト先が登録されていません',
        message: '先にバイト先（時給・締め日・給料日）を登録してください。',
        action: { href: '#/job/new', label: 'バイト先を登録する' },
      })}`;
    root.querySelector('[data-action="cancel"]').addEventListener('click', () => ctx.goBack('#/shifts'));
    return;
  }

  const allShifts = await listAllShifts();
  const presetDate = !isEdit && isValidDateString(ctx.params[1] || '') ? ctx.params[1] : null;
  let jobId = existing?.jobId || getActiveJobs()[0]?.id || jobs[0].id;
  let saving = false;
  let wageTouched = isEdit; // 時給を自分で変えたか（変えていなければバイト先に合わせる）

  root.innerHTML = template({ isEdit, existing, jobs });
  const form = root.querySelector('form');
  const els = {
    jobs: form.querySelector('[data-role="jobs"]'),
    date: form.querySelector('#f-date'),
    start: form.querySelector('#f-start'),
    end: form.querySelector('#f-end'),
    presets: form.querySelector('[data-role="presets"]'),
    breakMin: form.querySelector('#f-break'),
    wage: form.querySelector('#f-wage'),
    transport: form.querySelector('#f-transport'),
    memo: form.querySelector('#f-memo'),
    preview: form.querySelector('[data-role="preview"]'),
  };
  const errorsUI = createErrorHelpers(form);

  // ---------- 初期値 ----------
  els.date.value = existing?.date || presetDate || todayString();
  const last = lastShiftOf(jobId);
  els.start.value = existing?.start || last?.start || '10:00';
  els.end.value = existing?.end || last?.end || '18:00';
  els.breakMin.value = String(existing?.breakMinutes ?? last?.breakMinutes ?? 60);
  els.memo.value = existing?.memo || '';
  applyJob(existing);

  const initialSnapshot = snapshot();
  const isDirty = () => !saving && snapshot() !== initialSnapshot;

  /** そのバイト先の、いちばん新しいシフト */
  function lastShiftOf(id) {
    return allShifts
      .filter((s) => s.jobId === id && s.id !== existing?.id)
      .sort((a, b) => b.date.localeCompare(a.date) || String(b.createdAt).localeCompare(String(a.createdAt)))[0];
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
      els.wage.value = formatAmountInput(String(job.hourlyWage));
      els.transport.value = job.transport ? formatAmountInput(String(job.transport)) : '';
    }
    renderPresets();
    updatePreview();
  }

  /** よく使う時間（そのバイト先の過去のシフトから、多い順に3つ） */
  function renderPresets() {
    const counts = new Map();
    for (const s of allShifts) {
      if (s.jobId !== jobId) continue;
      const key = `${s.start}|${s.end}|${s.breakMinutes}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
    els.presets.hidden = top.length === 0;
    els.presets.innerHTML = top
      .map(([key]) => {
        const [start, end, br] = key.split('|');
        const label = `${start}〜${end}${Number(br) ? `（休憩${br}分）` : ''}`;
        return `<button type="button" class="pill" data-preset="${escapeHTML(key)}">${escapeHTML(label)}</button>`;
      })
      .join('');
  }

  /** 働いた時間と給料の見込み */
  function updatePreview() {
    const job = findJob(jobId);
    const pay = shiftPay(
      {
        start: els.start.value,
        end: els.end.value,
        breakMinutes: Number(els.breakMin.value),
        hourlyWage: parseAmountInput(els.wage.value),
        transport: els.transport.value.trim() === '' ? 0 : parseAmountInput(els.transport.value),
      },
      job,
    );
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
  els.jobs.addEventListener('click', (event) => {
    const next = event.target.closest('[data-job-id]')?.dataset.jobId;
    if (!next || next === jobId) return;
    jobId = next;
    errorsUI.clear('jobId');
    if (!isEdit) {
      wageTouched = false;
      const lastOfJob = lastShiftOf(jobId);
      if (lastOfJob) {
        els.start.value = lastOfJob.start;
        els.end.value = lastOfJob.end;
        els.breakMin.value = String(lastOfJob.breakMinutes);
      }
    }
    applyJob();
  });
  els.presets.addEventListener('click', (event) => {
    const key = event.target.closest('[data-preset]')?.dataset.preset;
    if (!key) return;
    const [start, end, br] = key.split('|');
    els.start.value = start;
    els.end.value = end;
    els.breakMin.value = br;
    errorsUI.clear('start');
    errorsUI.clear('end');
    updatePreview();
  });
  [els.start, els.end].forEach((el) =>
    el.addEventListener('input', () => {
      errorsUI.clear('start');
      errorsUI.clear('end');
      errorsUI.clear('breakMinutes');
      updatePreview();
    }),
  );
  els.breakMin.addEventListener('change', () => {
    errorsUI.clear('breakMinutes');
    updatePreview();
  });
  els.date.addEventListener('input', () => {
    errorsUI.clear('date');
    updatePreview();
  });
  setupAmountInput(els.wage, () => {
    wageTouched = true;
    errorsUI.clear('hourlyWage');
    updatePreview();
  });
  setupAmountInput(els.transport, () => {
    wageTouched = true;
    errorsUI.clear('transport');
    updatePreview();
  });
  preventEnterSubmit(form);
  guardUnsavedChanges(ctx, form, isDirty);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return;
    errorsUI.clearAll();
    const input = {
      jobId,
      date: els.date.value,
      start: els.start.value,
      end: els.end.value,
      breakMinutes: Number(els.breakMin.value),
      hourlyWage: els.wage.value.trim() === '' ? null : parseAmountInput(els.wage.value),
      transport: els.transport.value.trim() === '' ? 0 : parseAmountInput(els.transport.value),
      memo: els.memo.value,
    };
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

  function snapshot() {
    return JSON.stringify([
      jobId,
      els.date.value,
      els.start.value,
      els.end.value,
      els.breakMin.value,
      els.wage.value,
      els.transport.value,
      els.memo.value,
    ]);
  }
}

function template({ isEdit, existing, jobs }) {
  return `
    <form class="tx-form" novalidate>
      ${formNavHTML(isEdit ? 'シフトを編集' : 'シフトを追加')}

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
      </section>

      <div class="card form-group">
        <div class="form-item" data-field="date">
          <div class="form-row">
            <label for="f-date">日付</label>
            <input id="f-date" type="date" required data-focus-for="date">
          </div>
          <p class="field-error" data-error-for="date" aria-live="polite"></p>
        </div>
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
        <div class="form-item" data-field="hourlyWage">
          <div class="form-row">
            <label for="f-wage">時給（円）</label>
            <input id="f-wage" type="text" inputmode="numeric" maxlength="7" autocomplete="off" data-focus-for="hourlyWage">
          </div>
          <p class="field-error" data-error-for="hourlyWage" aria-live="polite"></p>
        </div>
        <div class="form-item" data-field="transport">
          <div class="form-row">
            <label for="f-transport">交通費</label>
            <input id="f-transport" type="text" inputmode="numeric" maxlength="7" placeholder="なしなら空欄" autocomplete="off" data-focus-for="transport">
          </div>
          <p class="field-error" data-error-for="transport" aria-live="polite"></p>
        </div>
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

