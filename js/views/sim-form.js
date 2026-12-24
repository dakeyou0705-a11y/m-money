// =============================================================
// sim-form.js : グラフ・分析の「これから」の「お試し入力」の登録・編集・削除【STEP 10-1】
//
// ・#/sim/new/shift    … お試しのバイト（例：4月は1回5時間のバイトを8回）
// ・#/sim/new/income   … お試しの収入
// ・#/sim/new/expense  … お試しの支出（例：3月に旅行で5万円）
// ・#/sim/<ID>         … 登録したお試し入力の編集・削除
//
// お試し入力は、これからの貯金額の計算だけに使います。
// カレンダー・家計簿・残高・シフトには入りません（保存しても、ほかの画面の数字は変わりません）。
// =============================================================

import { findJob, getActiveJobs, regularWageOn } from '../jobs.js';
import {
  deleteSimItem,
  followsJobWage,
  getSimItem,
  lastSelectableMonth,
  monthsBetween,
  saveSimItem,
  simItemFlows,
  simItemMonths,
  simItemTitle,
  simMonthlyAmount,
  simShiftDays,
  simTypeInfo,
  validateSimItem,
} from '../simulation.js';
import { confirmDialog, showToast } from '../ui.js';
import { escapeHTML, formatAmountInput, formatDateTime, formatMonthLabel, formatYen, parseAmountInput, shiftMonth, toHalfWidthDigits, todayString } from '../utils.js';
import { setupAmountPad, setupNumberPad, syncPad } from './amount-pad.js';
import {
  amountCardHTML,
  createErrorHelpers,
  formNavHTML,
  formSnapshot,
  guardUnsavedChanges,
  notFoundTemplate,
  preventEnterSubmit,
  setBusy,
  setupAmountInput,
} from './form-common.js';

const BACK = '#/analysis/future';

export async function renderSimForm(root, ctx) {
  const isNew = ctx.params[0] === 'new';
  const existing = isNew ? null : (await getSimItem(ctx.params[0] || '')) || null;
  if (!isNew && !existing) {
    root.innerHTML = notFoundTemplate('お試し入力が見つかりませんでした');
    root.querySelector('[data-action="back"]').addEventListener('click', () => ctx.goBack(BACK));
    return undefined;
  }
  const type = existing?.type || simTypeInfo(ctx.params[1])?.id || 'shift';
  const isShift = type === 'shift';
  const today = todayString();
  const thisMonth = today.slice(0, 7);
  // 編集するバイト先は、使っていない（アーカイブした）ものでも選べるようにする
  const currentJob = existing?.jobId ? findJob(existing.jobId) : null;
  const jobs = getActiveJobs();
  if (currentJob && !jobs.includes(currentJob)) jobs.push(currentJob);
  let saving = false;
  let autoWage = !existing || followsJobWage(existing); // 時給をバイト先に合わせるか（時給を打ち込んだら合わせない）【STEP 13】

  root.innerHTML = template({ type, existing, jobs, thisMonth, last: lastSelectableMonth(today) });
  const form = root.querySelector('form');
  const $ = (selector) => form.querySelector(selector);
  const els = {
    title: $('#s-title'),
    amount: $('#f-amount'),
    job: $('#s-job'),
    wage: $('#s-wage'),
    hours: $('#s-hours'),
    count: $('#s-count'),
    transport: $('#s-transport'),
    payTiming: $('#s-timing'),
    payTimingItem: $('[data-role="timing-item"]'),
    month: $('#s-month'),
    monthLabel: $('[data-role="month-label"]'),
    repeat: $('#s-repeat'),
    endItem: $('[data-role="end-item"]'),
    endMonth: $('#s-end'),
    preview: $('[data-role="preview"]'),
  };
  const errorsUI = createErrorHelpers(form);

  // ---------- 初期値 ----------
  els.title.value = existing?.title || '';
  els.month.value = existing?.month || (isShift ? thisMonth : shiftMonth(thisMonth, 1));
  els.repeat.checked = Boolean(existing?.endMonth);
  els.endMonth.value = existing?.endMonth || shiftMonth(els.month.value, 2);
  if (isShift) {
    els.job.value = currentJob?.id || (isNew ? jobs[0]?.id || '' : '');
    if (existing) {
      els.wage.value = formatAmountInput(String(existing.hourlyWage));
      els.hours.value = String(Math.round((existing.minutes / 60) * 100) / 100);
      els.count.value = String(existing.count);
      els.transport.value = existing.transport ? formatAmountInput(String(existing.transport)) : '';
      els.payTiming.value = String(existing.payTiming);
      syncWage();
    } else fillFromJob();
  } else if (existing) els.amount.value = formatAmountInput(String(existing.amount));

  /** バイト先を選んだら、登録してある時給・交通費を入れる */
  function fillFromJob() {
    const job = findJob(els.job.value);
    if (!job) return;
    autoWage = true;
    els.transport.value = job.transport ? formatAmountInput(String(job.transport)) : '';
    syncPad(els.transport);
    syncWage();
  }

  /** 時給の欄に、働き始める月のふだんの時給を入れる（時給を打ち込んだときは変えない。計算には特別時給も入る）【STEP 13】 */
  function syncWage() {
    const job = isShift && findJob(els.job.value);
    if (!job || !autoWage) return;
    els.wage.value = formatAmountInput(String(regularWageOn(job, els.month.value === thisMonth ? today : `${els.month.value}-01`)));
    syncPad(els.wage);
  }

  function readInput() {
    const common = { type, title: els.title.value, month: els.month.value, repeat: els.repeat.checked, endMonth: els.endMonth.value };
    if (!isShift) return { ...common, amount: parseAmountInput(els.amount.value) };
    const hours = toHalfWidthDigits(els.hours.value).replace(/[．。]/g, '.').replace(/時間?$/, '').trim();
    return {
      ...common,
      jobId: els.job.value || null,
      payTiming: els.payTiming.value,
      hourlyWage: parseAmountInput(els.wage.value),
      autoWage,
      hours: hours === '' ? NaN : hours,
      count: parseAmountInput(els.count.value),
      transport: els.transport.value.trim() ? parseAmountInput(els.transport.value) : 0,
    };
  }

  /** 表示の切り替えと、金額・受け取る月のプレビュー */
  function refresh() {
    els.endItem.hidden = !els.repeat.checked;
    els.monthLabel.textContent = isShift ? (els.repeat.checked ? '働き始める月' : '働く月') : els.repeat.checked ? '始める月' : '月';
    if (els.payTimingItem) els.payTimingItem.hidden = Boolean(els.job.value);

    const { errors, value } = validateSimItem(readInput(), existing, today);
    if (Object.keys(errors).length) {
      els.preview.innerHTML = `<p class="sim-preview-empty">${isShift ? '時給・時間・回数を入れると、給料の見込みが出ます。' : '名前と金額を入れると、いつ・いくら動くかが出ます。'}</p>`;
      return;
    }
    const flows = simItemFlows(value, today);
    const total = flows.reduce((sum, f) => sum + f.amount, 0);
    const months = [...new Set(flows.map((f) => f.month))];
    const when = months.length === 0 ? '' : months.length === 1 ? formatMonthLabel(months[0]) : `${formatMonthLabel(months[0])}〜${formatMonthLabel(months[months.length - 1])}`;
    const lines = [];
    if (isShift) {
      const first = value.month > thisMonth ? value.month : thisMonth;
      const pays = new Set(simShiftDays(value, first, today).map((d) => d.amount));
      const amount = formatYen(simMonthlyAmount(value, first));
      const varies = simItemMonths(value, today).some((m) => simShiftDays(value, m, today).some((d) => !pays.has(d.amount)));
      lines.push([varies ? `${Number(first.slice(5))}月の分` : '1か月分', pays.size === 1 ? `1回 ${formatYen([...pays][0])} × ${value.count}回 ＝ ${amount}` : `${value.count}回で ${amount}`]);
      if (varies || pays.size > 1) lines.push(['昇給・特別時給', '入れて計算しています']);
    }
    lines.push([isShift ? '受け取る月' : type === 'income' ? '入る月' : '出ていく月', when || '過ぎた月のため、計算に入りません']);
    lines.push(['合計', formatYen(total, { sign: true })]);
    els.preview.innerHTML = lines.map(([label, text]) => `<div class="info-row"><span>${escapeHTML(label)}</span><strong>${escapeHTML(text)}</strong></div>`).join('');
  }
  refresh();

  const initialSnapshot = formSnapshot(form);
  const isDirty = () => !saving && formSnapshot(form) !== initialSnapshot;

  // ---------- 操作への反応 ----------
  const changed = (field) => () => {
    errorsUI.clear(field);
    refresh();
  };
  let pad = null;
  if (isShift) {
    els.job.addEventListener('change', () => {
      fillFromJob();
      ['jobId', 'hourlyWage', 'transport'].forEach((f) => errorsUI.clear(f));
      refresh();
    });
    setupAmountPad(els.wage, {
      form,
      onChange: () => {
        autoWage = false;
        changed('hourlyWage')();
      },
    });
    setupAmountInput(els.count, changed('count'));
    setupNumberPad(els.count, { form, kind: 'count' });
    setupAmountPad(els.transport, { form, onChange: changed('transport') });
    setupNumberPad(els.hours, { form, kind: 'decimal' });
    els.hours.addEventListener('input', changed('hours'));
    els.payTiming.addEventListener('change', refresh);
  } else pad = setupAmountPad(els.amount, { form, onChange: changed('amount') });
  els.title.addEventListener('input', changed('title'));
  els.month.addEventListener('change', () => {
    // 最後の月が、始める月より前にならないようにする
    if (els.endMonth.value < els.month.value) els.endMonth.value = els.month.value;
    syncWage();
    errorsUI.clear('endMonth');
    changed('month')();
  });
  els.repeat.addEventListener('change', changed('endMonth'));
  els.endMonth.addEventListener('change', changed('endMonth'));
  preventEnterSubmit(form);
  guardUnsavedChanges(ctx, form, isDirty);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return; // 二重保存の防止
    pad?.close();
    errorsUI.clearAll();
    saving = true;
    setBusy(form, true);
    try {
      await saveSimItem(readInput(), existing);
      showToast(isNew ? 'お試し入力を追加しました' : '変更を保存しました');
      ctx.goBack(BACK);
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

  $('[data-action="delete"]')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: `「${simItemTitle(existing)}」を削除しますか？`,
      message: 'お試し入力だけを削除します。家計簿・カレンダー・シフトは変わりません。\n削除すると元に戻せません。',
      confirmText: '削除',
      danger: true,
    });
    if (!ok) return;
    saving = true;
    setBusy(form, true);
    try {
      await deleteSimItem(existing.id);
      showToast('お試し入力を削除しました');
      ctx.goBack(BACK);
    } catch (error) {
      saving = false;
      setBusy(form, false);
      console.error(error);
      showToast(`削除できませんでした：${error.message}`, { type: 'error' });
    }
  });

  return undefined;
}

/* ---------------- 画面の部品 ---------------- */

const row = ({ field = '', id, label, control, role = '', hidden = false }) => `
  <div class="form-item"${field ? ` data-field="${field}"` : ''}${role ? ` data-role="${role}"` : ''}${hidden ? ' hidden' : ''}>
    <div class="form-row">
      <label for="${id}">${label}</label>
      ${control}
    </div>
    ${field ? `<p class="field-error" data-error-for="${field}" aria-live="polite"></p>` : ''}
  </div>`;

function template({ type, existing, jobs, thisMonth, last }) {
  const isShift = type === 'shift';
  const isEdit = Boolean(existing);
  const info = simTypeInfo(type);
  const months = monthsBetween(existing && existing.month < thisMonth ? existing.month : thisMonth, last);
  const monthOptions = months.map((m) => `<option value="${m}">${escapeHTML(formatMonthLabel(m))}</option>`).join('');
  const titleRow = row({
    field: 'title',
    id: 's-title',
    label: isShift ? '名前<small class="label-note">（なくてもOK）</small>' : '名前',
    control: `<input id="s-title" type="text" maxlength="50" autocomplete="off" enterkeyhint="done" placeholder="${isShift ? '例：春休みの短期バイト' : type === 'income' ? '例：お年玉' : '例：旅行'}" data-focus-for="title">`,
  });

  const shiftCard = () => `
      <div class="card form-group">
        ${row({
          field: 'jobId',
          id: 's-job',
          label: 'バイト先',
          control: `<select id="s-job" data-focus-for="jobId">
            ${jobs.map((j) => `<option value="${escapeHTML(j.id)}">${escapeHTML(j.name)}</option>`).join('')}
            <option value="">登録していないバイト</option>
          </select>`,
        })}
        ${titleRow}
      </div>

      <div class="card form-group">
        ${row({ field: 'hourlyWage', id: 's-wage', label: '時給（円）', control: '<input id="s-wage" type="text" inputmode="numeric" maxlength="7" placeholder="例：1,100" autocomplete="off" data-focus-for="hourlyWage">' })}
        ${row({ field: 'hours', id: 's-hours', label: '1回の時間<small class="label-note">（休憩を除く）</small>', control: '<input id="s-hours" type="text" inputmode="decimal" maxlength="5" placeholder="例：5、4.5" autocomplete="off" data-focus-for="hours">' })}
        ${row({ field: 'count', id: 's-count', label: '1か月の回数', control: '<input id="s-count" type="text" inputmode="numeric" maxlength="2" placeholder="例：8" autocomplete="off" data-focus-for="count">' })}
        ${row({ field: 'transport', id: 's-transport', label: '1回の交通費（円）', control: '<input id="s-transport" type="text" inputmode="numeric" maxlength="7" placeholder="なしなら空欄" autocomplete="off" data-focus-for="transport">' })}
      </div>`;

  return `
    <form class="tx-form sim-form" data-type="${type}" novalidate>
      ${formNavHTML(isEdit ? `お試しの${info.label}を編集` : `お試しの${info.label}を追加`)}

      ${isShift ? shiftCard() : `${amountCardHTML({ label: '金額' })}<div class="card form-group">${titleRow}</div>`}

      <div class="card form-group">
        ${row({ field: 'month', id: 's-month', label: '<span data-role="month-label">月</span>', control: `<select id="s-month" data-focus-for="month">${monthOptions}</select>` })}
        <div class="form-item">
          <label class="form-row switch-row" for="s-repeat">
            <span>毎月くり返す</span>
            <input id="s-repeat" type="checkbox" class="switch">
          </label>
        </div>
        ${row({ field: 'endMonth', id: 's-end', label: '最後の月', role: 'end-item', hidden: true, control: `<select id="s-end" data-focus-for="endMonth">${monthOptions}</select>` })}
        ${
          isShift
            ? row({
                id: 's-timing',
                label: '給料を受け取る月',
                role: 'timing-item',
                hidden: true,
                control: '<select id="s-timing"><option value="1">働いた月の翌月</option><option value="0">働いた月と同じ月</option></select>',
              })
            : ''
        }
      </div>

      <section class="card note-card sim-preview" data-role="preview" aria-live="polite"></section>

      <p class="hint">${
        isShift
          ? 'バイト先を選ぶと、そのバイト先の締め日・給料日に合わせて受け取る月を計算します（月の中で均等に働くものとして分けます）。税金などを引く前の金額で、深夜・残業の手当は入りません。'
          : 'クレジットカードで払うものは、引き落としの月を選んでください。'
      }</p>
      <p class="hint">お試し入力は、これからの貯金額の計算だけで使います。カレンダー・家計簿・残高には入りません。</p>

      <div class="form-actions">
        <button type="submit" class="btn btn-primary">${isEdit ? '変更を保存' : '追加する'}</button>
        ${isEdit ? '<button type="button" class="btn btn-destructive" data-action="delete">このお試し入力を削除</button>' : ''}
      </div>
      ${isEdit ? `<p class="meta-info">最終更新：${escapeHTML(formatDateTime(existing.updatedAt))}</p>` : ''}
    </form>`;
}
