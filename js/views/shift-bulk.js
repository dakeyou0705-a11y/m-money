// =============================================================
// shift-bulk.js : シフトのまとめて登録【STEP 10-2】
//
// ・#/shift/bulk[/2027-01[/<バイト先のID>]]  … 最初に表示する月・最初に選ぶバイト先を指定できる
//
// 同じ時間のシフトを、カレンダーで選んだ何日分も一度に登録します。
// ・登録するデータは、1件ずつ登録したときとまったく同じ形です（あとから1件ずつ直せます）。
// ・同じバイト先で時間が重なる日は登録しません（二重登録の防止）。
// ・途中で失敗したときは、1件も登録しません（jobs.js の saveShiftsTogether）。
// ・昇給・特別時給を登録しているときは、それぞれの日の時給で登録します（時給を打ち込んだときは、全部の日がその時給）【STEP 13】。
// =============================================================

import { WEEKDAY_LABELS, monthGrid, monthKeyOf, weekdayOf } from '../calendar.js';
import { findJob, findOverlap, formatHours, getActiveJobs, jobName, listAllShifts, payDateFor, periodMonthFor, saveShiftsTogether, shiftPay, wageOn } from '../jobs.js';
import { listSimItems, simItemMonths, simItemTitle } from '../simulation.js';
import { alertDialog, showToast } from '../ui.js';
import { currentMonthKey, escapeHTML, formatDateLabel, formatMonthLabel, formatShortDate, formatYen, isValidMonthKey, shiftMonth, todayString } from '../utils.js';
import { ICONS } from './components.js';
import { createErrorHelpers, formNavHTML, guardUnsavedChanges, preventEnterSubmit, setBusy } from './form-common.js';
import { jobPillsCardHTML, renderNoJobs, setupShiftFields, shiftFieldRowsHTML } from './shift-form.js';

const weekendClass = (weekday) => (weekday === 0 ? 'is-sun' : weekday === 6 ? 'is-sat' : '');

export async function renderShiftBulk(root, ctx) {
  const jobs = getActiveJobs();
  if (!jobs.length) {
    renderNoJobs(root, ctx, 'まとめて登録');
    return;
  }
  const today = todayString();
  const [allShifts, simItems] = await Promise.all([listAllShifts(), listSimItems()]);
  const shiftsByDate = new Map();
  for (const s of allShifts) shiftsByDate.set(s.date, [...(shiftsByDate.get(s.date) || []), s]);

  let month = isValidMonthKey(ctx.params[1] || '') ? ctx.params[1] : currentMonthKey();
  const selected = new Set();
  let saving = false;

  root.innerHTML = template(jobs);
  const form = root.querySelector('form');
  const els = {
    calendar: form.querySelector('[data-role="calendar"]'),
    picked: form.querySelector('[data-role="picked"]'),
    preview: form.querySelector('[data-role="preview"]'),
    submit: form.querySelector('.form-actions [type="submit"]'),
  };
  const errorsUI = createErrorHelpers(form);
  const firstJobId = jobs.some((j) => j.id === ctx.params[2]) ? ctx.params[2] : null;
  const fields = setupShiftFields(form, { jobs, allShifts, jobId: firstJobId, errorsUI, dates: () => [...selected], onChange: refresh });

  const isDirty = () => !saving && selected.size > 0;

  /* ---------------- カレンダー ---------------- */

  function renderCalendar() {
    els.calendar.innerHTML = `
      <div class="mini-cal-head">
        <button type="button" class="icon-btn" data-action="prev" aria-label="前の月へ">${ICONS.chevronLeft}</button>
        <h3 class="mini-cal-title" aria-live="polite">${escapeHTML(formatMonthLabel(month))}</h3>
        <button type="button" class="icon-btn" data-action="next" aria-label="次の月へ">${ICONS.chevronRight}</button>
      </div>
      <div class="mini-cal-weekdays" aria-hidden="true">
        ${WEEKDAY_LABELS.map((w, i) => `<span class="${weekendClass(i)}">${w}</span>`).join('')}
      </div>
      <div class="mini-cal-grid">
        ${monthGrid(month)
          .flat()
          .map((date) => (monthKeyOf(date) === month ? cellHTML(date) : '<span class="mini-cell is-blank"></span>'))
          .join('')}
      </div>`;
    updateCells();
  }

  function cellHTML(date) {
    const dots = (shiftsByDate.get(date) || []).slice(0, 3).map((s) => `<i class="mini-dot tint" data-color="${escapeHTML(findJob(s.jobId)?.color || 'gray')}"></i>`);
    return `
      <button type="button" class="mini-cell bulk-cell ${weekendClass(weekdayOf(date))} ${date === today ? 'is-today' : ''}" data-date="${date}">
        <span class="mini-day">${Number(date.slice(8))}</span>
        <span class="mini-dots">${dots.join('')}</span>
      </button>`;
  }

  /** 選んだ日・重なっている日の印を付け直す（マスは作り直さないので、キーボードの位置が変わらない） */
  function updateCells() {
    const input = fields.read();
    els.calendar.querySelectorAll('.bulk-cell').forEach((cell) => {
      const { date } = cell.dataset;
      const on = selected.has(date);
      const conflict = on && Boolean(findOverlap({ ...input, date }, allShifts));
      cell.classList.toggle('is-picked', on);
      cell.classList.toggle('is-conflict', conflict);
      cell.setAttribute('aria-pressed', String(on));
      const count = (shiftsByDate.get(date) || []).length;
      cell.setAttribute(
        'aria-label',
        [formatDateLabel(date), count ? `登録済みのシフト${count}件` : '', conflict ? '時間が重なるため登録しません' : ''].filter(Boolean).join('、'),
      );
    });
  }

  /* ---------------- 選んだ日と、給料の見込み ---------------- */

  function refresh() {
    updateCells();
    const input = fields.read();
    const job = findJob(input.jobId);
    const dates = [...selected].sort();
    const conflicts = dates.filter((date) => findOverlap({ ...input, date }, allShifts));
    const targets = dates.filter((date) => !conflicts.includes(date));

    els.picked.innerHTML = dates.length
      ? `<p class="bulk-picked"><strong>${dates.length}日</strong>を選んでいます：${escapeHTML(datesText(dates))}</p>
         <button type="button" class="form-link-btn" data-action="clear-dates">すべて選び直す</button>`
      : '<p class="bulk-picked">働く日を押してください（もう一度押すと取り消し）。月をまたいで選べます。</p>';
    els.submit.textContent = targets.length ? `${targets.length}件を登録する` : '登録する';

    const pay = shiftPay(input, job);
    if (!targets.length || !pay || pay.workMin <= 0 || !Number.isFinite(pay.total) || !input.hourlyWage) {
      els.preview.innerHTML = conflicts.length
        ? conflictHTML(conflicts)
        : '<p class="list-caption">時間と働く日を選ぶと、給料の見込みを計算します。</p>';
      return;
    }
    // 時給ごと・給料日ごとの回数と金額
    const wages = new Map();
    const periods = new Map();
    const count = (map, key, amount) => {
      const row = map.get(key) || { count: 0, amount: 0 };
      map.set(key, { count: row.count + 1, amount: row.amount + amount });
    };
    let total = 0;
    for (const date of targets) {
      const hourlyWage = input.autoWage ? wageOn(job, date) : input.hourlyWage;
      const amount = shiftPay({ ...input, hourlyWage }, job).total;
      total += amount;
      count(wages, hourlyWage, amount);
      count(periods, periodMonthFor(job, date), amount);
    }
    els.preview.innerHTML = `
      ${
        wages.size === 1
          ? `<div class="info-row"><span>1回分</span><span>${escapeHTML(formatHours(pay.workMin))}・${formatYen(total / targets.length)}</span></div>`
          : [...wages]
              .map(([wage, row]) => `<div class="info-row"><span>時給${formatYen(wage)}（${row.count}回）</span><span>1回 ${escapeHTML(formatHours(pay.workMin))}・${formatYen(row.amount / row.count)}</span></div>`)
              .join('')
      }
      <div class="info-row"><span>回数・合計時間</span><span>${targets.length}回・${escapeHTML(formatHours(pay.workMin * targets.length))}</span></div>
      ${[...periods]
        .map(
          ([key, row]) =>
            `<div class="info-row sub"><span>${escapeHTML(formatDateLabel(payDateFor(job, key), { withYear: true }))}支給（${row.count}回）</span><span>${formatYen(row.amount)}</span></div>`,
        )
        .join('')}
      <div class="info-row is-total"><span>給料の見込み</span><strong>${formatYen(total)}</strong></div>
      ${pay.end >= 1440 ? '<p class="list-caption">🌙 日付をまたぐシフトです（終了は翌日の時刻として計算）。</p>' : ''}
      ${conflictHTML(conflicts)}
      ${trialNoteHTML(input.jobId, targets)}`;
  }

  const datesText = (dates) => dates.map((d) => formatShortDate(d)).join('、');

  function conflictHTML(conflicts) {
    if (!conflicts.length) return '';
    return `<p class="bulk-warning">⚠️ ${escapeHTML(datesText(conflicts))}は、同じバイト先のシフトと時間が重なるため登録しません。</p>`;
  }

  /** これからの貯金額のお試し入力と、二重に数えそうなときのお知らせ */
  function trialNoteHTML(jobId, dates) {
    const months = new Set(dates.map(monthKeyOf));
    const items = simItems.filter((item) => item.type === 'shift' && (!item.jobId || item.jobId === jobId) && simItemMonths(item, today).some((m) => months.has(m)));
    if (!items.length) return '';
    return `<p class="list-caption">これからの貯金額のお試し入力に、同じ月のバイト（${escapeHTML(items.map(simItemTitle).join('、'))}）があります。同じ内容なら、登録したあとでお試し入力のほうを消してください（両方あると二重に数えます）。</p>`;
  }

  renderCalendar();
  refresh();

  /* ---------------- 操作への反応 ---------------- */

  form.addEventListener('click', (event) => {
    const cell = event.target.closest('.bulk-cell');
    if (cell) {
      const { date } = cell.dataset;
      if (selected.has(date)) selected.delete(date);
      else selected.add(date);
      errorsUI.clear('dates');
      fields.syncWage(); // 選んだ日の時給（昇給・特別時給）に合わせる
      refresh();
      return;
    }
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (action === 'prev' || action === 'next') {
      month = shiftMonth(month, action === 'prev' ? -1 : 1);
      renderCalendar();
      els.calendar.querySelector(`[data-action="${action}"]`).focus({ preventScroll: true });
    } else if (action === 'clear-dates') {
      selected.clear();
      fields.syncWage();
      refresh();
    }
  });
  preventEnterSubmit(form);
  guardUnsavedChanges(ctx, form, isDirty);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return; // 二重登録の防止
    errorsUI.clearAll();
    const input = fields.read();
    const dates = [...selected];
    if (dates.length && dates.every((date) => findOverlap({ ...input, date }, allShifts))) {
      errorsUI.show({ dates: '選んだ日は、すべて登録済みのシフトと時間が重なっています。' });
      return;
    }
    saving = true;
    setBusy(form, true);
    try {
      const { saved, skipped } = await saveShiftsTogether(input, dates);
      if (skipped.length) {
        await alertDialog({
          title: saved.length ? `${saved.length}件のシフトを登録しました` : 'シフトは登録していません',
          message: `${datesText(skipped)}は、${jobName(findJob(input.jobId))}の登録済みのシフトと時間が重なるため、登録していません。`,
        });
      } else showToast(`${saved.length}件のシフトを登録しました`);
      ctx.goBack(`#/shifts/${monthKeyOf(saved[0]?.date || dates.sort()[0])}`);
    } catch (error) {
      saving = false;
      setBusy(form, false);
      if (error.fieldErrors) {
        errorsUI.show(error.fieldErrors);
        showToast('入力内容を確認してください', { type: 'error' });
      } else {
        console.error(error);
        showToast(`登録できませんでした（1件も登録していません）：${error.message}`, { type: 'error' });
      }
    }
  });
}

function template(jobs) {
  return `
    <form class="tx-form bulk-form" novalidate>
      ${formNavHTML('シフトをまとめて登録')}

      ${jobPillsCardHTML(jobs)}

      <div class="card form-group">
        ${shiftFieldRowsHTML()}
      </div>

      <section class="card mini-cal" data-field="dates" aria-labelledby="bulk-dates">
        <h2 class="card-title" id="bulk-dates">働く日</h2>
        <div data-role="calendar"></div>
        <div data-role="picked" aria-live="polite"></div>
        <p class="field-error" data-error-for="dates" aria-live="polite"></p>
      </section>
      <p class="hint">色の点は、登録済みのシフトがある日です。</p>

      <section class="card shift-preview" data-role="preview" aria-live="polite"></section>

      <div class="form-actions">
        <button type="submit" class="btn btn-primary">登録する</button>
      </div>
      <p class="hint">登録したあとで、1件ずつ時間を変えたり削除したりできます。収入と口座の残高は変わりません。</p>
    </form>`;
}
