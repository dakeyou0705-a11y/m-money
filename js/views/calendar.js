// =============================================================
// calendar.js（画面）: カレンダー  #/calendar[/<month|week|day>[/<日付>]]
//
// ・月表示（最初の表示）／週表示／日表示 を切り替えられます。
// ・家計簿の記録（実績）は自動でカレンダーに表示されます。
//     収入 … 緑　／　支出 … 赤　／　振替・投資 … 青い点　／　予定（まだ実績にしていないもの）… 紫の点
//     シフト … 働く時間（「9-14」など）をバイト先の色で【STEP 10-3】
//     カードの引き落とし予定・給料日（まだ記録していないもの）… オレンジの点
// ・日付をタップすると、その日の収入・支出・収支、予定、記録の一覧が表示されます。
// ・予定は残高・収支には含めません（「実績にする」と記録になり、そこで反映されます）。
//
// 【STEP 7】
// ・月表示のマスには、予定の名前をラベルの色で2件まで表示し、3件目からは「+2」のようにまとめます。
// ・選んでいる日付をもう一度押す（パソコンはダブルクリックでも同じ）と…
//     予定の名前・シフトの時間の上 → その予定・シフトの編集画面
//     それ以外の場所 → 「支出・収入・予定・シフト」から選んで、その日付で追加【STEP 10-3】
//
// 【STEP 10-3】
// ・下のタブから直接開けるようにしました（履歴の一覧は「一覧で見る」から）。
// ・予定・シフト・収入と支出・振替と投資・引き落としと給料日を、表示するか選べます（端末に覚えておく）。
//   隠すのは見た目だけで、収入・支出・収支の合計は変わりません。
//
// 【STEP 10-4】日付なしの「メモ・やること」を、上の「📝 メモ」から開けます（数字は、まだのものの件数）。
//
// 【STEP 14】祝日は、日付を赤くして名前を表示します（計算は holidays.js）。
//   週のはじまりを、日曜日・月曜日から選べます（端末に覚えておく。合計の計算では、週表示の「この週」の範囲だけが変わります）。
//
// 表示の切り替え（月の移動・日付の選択など）では、画面を作り直さず、
// URL だけを書き換えます。入力画面から戻ったときに、同じ表示に戻るようにするためです。
// =============================================================

import {
  addDays,
  buildDayMap,
  buildUpcoming,
  compactAmount,
  dayColorClass,
  emptyDay,
  getWeekStart,
  lastDayOfMonth,
  monthGrid,
  monthKeyOf,
  saveWeekStart,
  sumOpenPlans,
  summarizeRange,
  weekDates,
  weekdayHeadHTML,
} from '../calendar.js';
import { holidayName } from '../holidays.js';
import { isTransferLike, listAllTransactions } from '../transactions.js';
import { showToast } from '../ui.js';
import { listAllPlans } from '../plans.js';
import { getMeta, setMeta } from '../db.js';
import { findJob, jobName, listAllShifts } from '../jobs.js';
import { listMemos } from '../memos.js';
import {
  currentMonthKey,
  escapeHTML,
  formatDateLabel,
  formatDayHeading,
  formatMonthLabel,
  formatYen,
  isValidDateString,
  isValidMonthKey,
  shiftMonth,
  todayString,
} from '../utils.js';
import { ICONS, planColor, planList, transactionList } from './components.js';
import { statementRow } from './card-detail.js';
import { payrollRow, shiftRow } from './shifts.js';
import { addKindsText, addOnDate, canAddShift, openAddForm, reTapLabel } from './mini-calendar.js';

const MODES = [
  { id: 'month', label: '月', unit: '月' },
  { id: 'week', label: '週', unit: '週' },
  { id: 'day', label: '日', unit: '日' },
];

/** 表示するか選べるもの（mark：色の説明を兼ねた印）【STEP 10-3】 */
const FILTERS = [
  { id: 'plans', label: '予定', mark: '<i class="legend-chip"></i>' },
  { id: 'shifts', label: 'シフト', mark: '<i class="legend-chip is-shift"></i>' },
  { id: 'cash', label: '収入・支出', mark: '<i class="legend-mark is-income">+</i><i class="legend-mark is-expense">-</i>' },
  { id: 'transfer', label: '振替・投資', mark: '<i class="cal-dot is-transfer"></i>' },
  { id: 'upcoming', label: '引き落とし・給料日', mark: '<i class="cal-dot is-due"></i>' },
];
const HIDDEN_KEY = 'calendarHidden'; // 隠しているものの id の一覧（meta に保存）

export async function renderCalendar(root, ctx) {
  const today = todayString();

  // ---------- URL から、表示のしかたと日付を読み取る ----------
  const state = {
    mode: MODES.some((m) => m.id === ctx.params[0]) ? ctx.params[0] : 'month',
    date: today, // 選んでいる日（週表示・日表示ではその週・その日）
  };
  const dateParam = ctx.params[1];
  if (isValidDateString(dateParam)) state.date = dateParam;
  else if (isValidMonthKey(dateParam) && dateParam !== currentMonthKey()) state.date = `${dateParam}-01`;

  // ---------- データの読み込み（記録と予定を日付ごとにまとめる） ----------
  const [transactions, plans, shifts, savedHidden, memos] = await Promise.all([
    listAllTransactions(),
    listAllPlans(),
    listAllShifts(),
    getMeta(HIDDEN_KEY),
    listMemos(),
  ]);
  const openMemos = memos.filter((m) => !m.done).length; // まだ済んでいないメモ・やること【STEP 10-4】
  const upcoming = buildUpcoming(transactions, shifts, today); // 引き落とし予定・給料日（まだ記録していないもの）
  const days = buildDayMap(transactions, plans, { shifts, ...upcoming });
  const hidden = new Set((Array.isArray(savedHidden) ? savedHidden : []).filter((id) => FILTERS.some((f) => f.id === id)));
  const shown = (id) => !hidden.has(id);

  /** その日の内容（隠しているものを除く。収入・支出・収支の合計は、隠しても変わらない） */
  function dayOf(date) {
    const day = days.get(date) || emptyDay(date);
    if (!hidden.size) return day;
    const view = {
      ...day,
      plans: shown('plans') ? day.plans : [],
      openPlans: shown('plans') ? day.openPlans : [],
      shifts: shown('shifts') ? day.shifts : [],
      dues: shown('upcoming') ? day.dues : [],
      paydays: shown('upcoming') ? day.paydays : [],
      transactions: day.transactions.filter((t) => shown(isTransferLike(t) ? 'transfer' : 'cash')),
      hasTransfer: shown('transfer') && day.hasTransfer,
      hasInvest: shown('transfer') && day.hasInvest,
    };
    view.someHidden = isEmptyDay(view) && !isEmptyDay(day); // 隠しているものだけがある日
    return view;
  }

  root.innerHTML = `
    <header class="large-header with-action">
      <h1>カレンダー</h1>
      <div class="header-actions">
        <a class="header-action" href="#/memos" aria-label="メモ・やること${openMemos ? `（まだのもの${openMemos}件）` : ''}">📝 メモ${openMemos ? ` ${openMemos}` : ''}</a>
        <a class="header-action" data-role="list-link" href="#/history">一覧で見る</a>
      </div>
    </header>

    <div class="segmented" data-role="mode" aria-label="表示の切り替え">
      ${MODES.map((m) => `<button type="button" data-mode="${m.id}">${m.label}</button>`).join('')}
    </div>

    <div class="month-switcher card cal-nav">
      <button type="button" class="icon-btn" data-action="prev">${ICONS.chevronLeft}</button>
      <div class="month-center">
        <span class="month-label" data-role="label" aria-live="polite"></span>
        <button type="button" class="pill-link" data-action="today">今日</button>
      </div>
      <button type="button" class="icon-btn" data-action="next">${ICONS.chevronRight}</button>
    </div>

    <div data-role="body"></div>`;

  const els = {
    mode: root.querySelector('[data-role="mode"]'),
    label: root.querySelector('[data-role="label"]'),
    prev: root.querySelector('[data-action="prev"]'),
    next: root.querySelector('[data-action="next"]'),
    today: root.querySelector('[data-action="today"]'),
    listLink: root.querySelector('[data-role="list-link"]'),
    body: root.querySelector('[data-role="body"]'),
  };

  /** 表示を今の state に合わせて作り直す */
  function update({ focusDate = false, focusFilter = '', focusWeekStart = false } = {}) {
    // URL を書き換える（「戻る」の履歴は増やさない）。別の画面へ移動中なら書き換えない
    if (location.hash.startsWith('#/calendar')) {
      history.replaceState(history.state, '', `#/calendar/${state.mode}/${state.date}`);
    }
    // 今日以外を選んでいるときは、下の「＋」で開く入力画面にその日付を入れる（app.js の recordDateOnScreen）
    if (state.date !== today) root.dataset.recordDate = state.date;
    else delete root.dataset.recordDate;

    els.mode.querySelectorAll('[data-mode]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.mode === state.mode));
    });
    const unit = MODES.find((m) => m.id === state.mode).unit;
    els.prev.setAttribute('aria-label', `前の${unit}へ`);
    els.next.setAttribute('aria-label', `次の${unit}へ`);
    els.today.hidden = state.date === today;
    els.listLink.href = `#/history/${monthKeyOf(state.date)}`;

    if (state.mode === 'month') {
      els.label.textContent = formatMonthLabel(monthKeyOf(state.date));
      els.body.innerHTML = monthHTML();
    } else if (state.mode === 'week') {
      // スマホの幅に収まるよう短く表示（例：「12/6〜12/12」。今年以外は年も付ける）
      const dates = weekDates(state.date);
      const year = dates[0].slice(0, 4);
      els.label.textContent = `${year !== today.slice(0, 4) ? `${year}年 ` : ''}${monthDay(dates[0])}〜${monthDay(dates[6])}`;
      els.body.innerHTML = weekHTML(dates);
    } else {
      const holiday = holidayName(state.date);
      els.label.innerHTML = `${escapeHTML(formatDateLabel(state.date, { withYear: state.date.slice(0, 4) !== today.slice(0, 4) }))}${holiday ? `<small class="holiday-name">${escapeHTML(holiday)}</small>` : ''}`;
      els.body.innerHTML = filterHTML() + dayDetailHTML(dayOf(state.date), { withHeading: false });
    }

    if (focusDate) els.body.querySelector(`.cal-cell[data-date="${state.date}"]`)?.focus({ preventScroll: true });
    if (focusFilter) els.body.querySelector(`[data-filter="${focusFilter}"]`)?.focus({ preventScroll: true });
    if (focusWeekStart) els.body.querySelector('[data-week-start][aria-pressed="true"]')?.focus({ preventScroll: true });
  }

  // ---------- 月表示 ----------

  function monthHTML() {
    const monthKey = monthKeyOf(state.date);
    const first = `${monthKey}-01`;
    const last = lastDayOfMonth(monthKey);
    const total = summarizeRange(transactions, first, last);
    const openPlans = plans.filter((p) => p.date >= first && p.date <= last && p.status !== 'done');
    return `
      <div class="cal card">
        <div class="cal-weekdays" aria-hidden="true">
          ${weekdayHeadHTML()}
        </div>
        <div class="cal-grid">
          ${monthGrid(monthKey)
            .map((week) => {
              const withHoliday = week.some((date) => holidayName(date)); // 祝日がある週は、どの日も名前の1行分をあけて、続く予定の高さをそろえる
              return week.map((date) => cellHTML(date, monthKey, withHoliday)).join('');
            })
            .join('')}
        </div>
      </div>
      ${filterHTML()}
      <p class="list-caption cal-tip">選んでいる日付をもう一度押すと、${addKindsText()}を選んで追加できます。予定の名前${canAddShift() ? 'やシフトの時間' : ''}を押すと編集画面が開きます（パソコンはダブルクリックでも同じです）。</p>
      ${optionsHTML(canAddShift() ? `<a href="#/shift/bulk/${monthKey}">🕘 シフトをまとめて登録</a>` : '')}
      ${summaryStripHTML(total, `${formatMonthLabel(monthKey)}の合計`)}
      ${totalsCaptionHTML(total, openPlans)}
      ${dayDetailHTML(dayOf(state.date), { withHeading: true })}`;
  }

  /** 色の説明を兼ねた、表示するものの選択【STEP 10-3】 */
  function filterHTML() {
    return `
      <div class="cal-filter" role="group" aria-label="カレンダーに表示するもの">
        ${FILTERS.map(
          (f) => `<button type="button" class="cal-filter-btn" data-filter="${f.id}" aria-pressed="${shown(f.id)}"><span class="cal-filter-mark" aria-hidden="true">${f.mark}</span><span>${f.label}</span></button>`,
        ).join('')}
      </div>
      <p class="cal-filter-note">${
        hidden.size
          ? '<strong>一部を隠しています</strong>（合計は変わりません） <button type="button" class="text-btn" data-action="show-all">すべて表示</button>'
          : '押すと、表示する・しないを切り替えられます。'
      }</p>`;
  }

  /** 週のはじまりの切り替え【STEP 14】（左側に link を置ける） */
  function optionsHTML(link = '') {
    return `
      <div class="cal-options">
        ${link}
        <div class="week-start" role="group" aria-label="週のはじまり">
          <span>週のはじまり</span>
          ${WEEK_STARTS.map((w) => `<button type="button" data-week-start="${w.value}" aria-pressed="${w.value === getWeekStart()}" aria-label="${w.label}日">${w.label}</button>`).join('')}
        </div>
      </div>`;
  }

  /** 月表示の1マス */
  function cellHTML(date, monthKey, withHoliday) {
    const day = dayOf(date);
    const inflow = shown('cash') ? day.income + day.refund : 0; // 返金・立替金回収も「入ってきたお金」として緑で表示
    const expense = shown('cash') ? day.expense : 0;
    const hasTransfer = day.hasTransfer || day.hasInvest;
    const openCount = day.openPlans.length; // まだ実績にしていない予定と「その他」の予定（実績にした予定は記録の金額で表示）
    const shiftCount = day.shifts.length;
    const dueCount = day.dues.length + day.paydays.length;

    const holiday = holidayName(date);

    const classes = ['cal-cell', dayColorClass(date)];
    if (monthKeyOf(date) !== monthKey) classes.push('is-other-month');
    if (date === today) classes.push('is-today');
    if (date === state.date) classes.push('is-selected');

    // 読み上げ用の説明（例：「12月7日（月）、収入 ¥3,000、支出 ¥1,280、予定 1件」）
    const label = [formatDateLabel(date)];
    if (date === today) label.unshift('今日');
    if (holiday) label.push(holiday);
    if (inflow) label.push(`収入 ${formatYen(inflow)}`);
    if (expense) label.push(`支出 ${formatYen(expense)}`);
    if (hasTransfer) label.push('振替・投資あり');
    if (openCount) label.push(`予定 ${openCount}件（${day.openPlans.slice(0, 3).map((p) => p.title).join('・')}${openCount > 3 ? 'など' : ''}）`);
    if (shiftCount) label.push(`シフト ${shiftCount}件（${day.shifts.map((s) => `${jobName(findJob(s.jobId))} ${s.start}から${s.end}`).join('・')}）`);
    if (day.dues.length) label.push('カードの引き落とし予定');
    if (day.paydays.length) label.push('給料日');
    if (date === state.date) label.push(reTapLabel());

    return `
      <button type="button" class="${classes.join(' ')}" data-date="${date}" aria-pressed="${date === state.date}" aria-label="${escapeHTML(label.join('、'))}">
        <span class="cal-day">${Number(date.slice(8))}</span>
        ${withHoliday ? `<span class="cal-holiday ${holiday.length > 5 ? 'is-long' : ''}">${holidayCellHTML(holiday)}</span>` : ''}
        ${chipsHTML(day.openPlans, date, day.shifts)}
        ${inflow ? `<span class="cal-amt is-income">+${compactAmount(inflow)}</span>` : ''}
        ${expense ? `<span class="cal-amt is-expense">-${compactAmount(expense)}</span>` : ''}
        ${
          hasTransfer || dueCount
            ? `<span class="cal-dots">${hasTransfer ? '<i class="cal-dot is-transfer"></i>' : ''}${dueCount ? '<i class="cal-dot is-due"></i>' : ''}</span>`
            : ''
        }
      </button>`;
  }

  // ---------- 週表示 ----------

  function weekHTML(dates) {
    const total = summarizeRange(transactions, dates[0], dates[6]);
    const openPlans = plans.filter((p) => p.date >= dates[0] && p.date <= dates[6] && p.status !== 'done');
    return `
      ${filterHTML()}
      ${optionsHTML()}
      ${summaryStripHTML(total, 'この週の合計')}
      ${totalsCaptionHTML(total, openPlans)}
      ${dates.map((date) => weekDayHTML(dayOf(date))).join('')}`;
  }

  function weekDayHTML(day) {
    const inflow = shown('cash') ? day.income + day.refund : 0;
    const expense = shown('cash') ? day.expense : 0;
    const isEmpty = isEmptyDay(day);
    return `
      <section class="week-day ${day.date === today ? 'is-today' : ''}">
        <button type="button" class="week-day-head ${dayColorClass(day.date)}" data-goto-day="${day.date}"
                aria-label="${escapeHTML([formatDateLabel(day.date), holidayName(day.date)].filter(Boolean).join('、'))}を日表示で開く">
          <span class="week-day-label">${escapeHTML(formatDayHeading(day.date))}${holidayTagHTML(day.date)}</span>
          <span class="week-day-amounts">
            ${inflow ? `<span class="is-income">${formatYen(inflow, { sign: true })}</span>` : ''}
            ${expense ? `<span class="is-expense">${formatYen(-expense)}</span>` : ''}
          </span>
          <span class="row-chevron" aria-hidden="true">›</span>
        </button>
        ${day.dues.length || day.paydays.length ? upcomingListHTML(day) : ''}
        ${day.plans.length ? planList(day.plans, { today }) : ''}
        ${day.shifts.length ? shiftListHTML(day) : ''}
        ${day.transactions.length ? transactionList(day.transactions) : ''}
        ${isEmpty ? `<p class="week-empty">${day.someHidden ? HIDDEN_TEXT : '記録・予定はありません'}</p>` : ''}
      </section>`;
  }

  // ---------- 1日の詳細（月表示の下・日表示） ----------

  function dayDetailHTML(day, { withHeading }) {
    const cashflow = day.transactions.filter((t) => t.type === 'income' || t.type === 'expense');
    const transfers = day.transactions.filter((t) => t.type === 'transfer');
    const invests = day.transactions.filter((t) => t.type === 'invest_buy' || t.type === 'invest_sell');
    const sumOf = (list) => list.reduce((sum, t) => sum + t.amount, 0);
    const buy = sumOf(invests.filter((t) => t.type === 'invest_buy'));
    const sell = sumOf(invests.filter((t) => t.type === 'invest_sell'));
    const investText = [buy ? `購入 ${formatYen(buy)}` : '', sell ? `売却 ${formatYen(sell)}` : ''].filter(Boolean).join('・');
    const isEmpty = isEmptyDay(day);
    const headingId = `day-title-${day.date}`;

    return `
      <section class="day-detail" ${withHeading ? `aria-labelledby="${headingId}"` : 'aria-label="この日の記録と予定"'}>
        ${
          withHeading
            ? `<div class="section-head">
                 <h2 id="${headingId}">${escapeHTML(formatDayHeading(day.date))}${holidayTagHTML(day.date)}</h2>
                 <button type="button" class="text-btn" data-goto-day="${day.date}">日表示</button>
               </div>`
            : ''
        }
        ${summaryStripHTML(day, 'この日の合計')}
        ${
          day.refund > 0
            ? `<p class="list-caption">返金・立替金回収 ${formatYen(day.refund)} は収入とは別に集計しています（収支には含みます）。</p>`
            : ''
        }
        ${
          day.dues.length || day.paydays.length
            ? `<h3 class="group-heading">引き落とし・給料日の予定</h3>${upcomingListHTML(day)}
               <p class="list-caption">まだ記録していない引き落とし・給料です（合計には含みません）。タップすると、内容の確認や記録ができます。</p>`
            : ''
        }
        ${day.plans.length ? `<h3 class="group-heading">予定（${day.plans.length}件）</h3>${planList(day.plans, { today })}` : ''}
        ${day.shifts.length ? `<h3 class="group-heading">シフト（${day.shifts.length}件）</h3>${shiftListHTML(day)}` : ''}
        ${cashflow.length ? `<h3 class="group-heading">収入・支出（${cashflow.length}件）</h3>${transactionList(cashflow)}` : ''}
        ${transfers.length ? `<h3 class="group-heading">振替　${formatYen(sumOf(transfers))}</h3>${transactionList(transfers)}` : ''}
        ${invests.length ? `<h3 class="group-heading">投資　${investText}</h3>${transactionList(invests)}` : ''}
        ${isEmpty ? `<p class="empty-day card">${day.someHidden ? HIDDEN_TEXT : 'この日の記録・予定はありません'}</p>` : ''}
        <div class="button-row cal-add" role="group" aria-label="この日に追加">
          ${ADD_BUTTONS.map((b) => `<button type="button" class="btn btn-secondary btn-small" data-add="${b.kind}" data-date="${day.date}">＋ ${b.label}</button>`).join('')}
        </div>
      </section>`;
  }

  // ---------- 操作への反応 ----------

  els.mode.addEventListener('click', (event) => {
    const mode = event.target.closest('[data-mode]')?.dataset.mode;
    if (!mode || mode === state.mode) return;
    state.mode = mode;
    update();
  });

  const move = (diff) => {
    if (state.mode === 'month') {
      // 今月に戻ったときは今日を、それ以外の月は1日を選ぶ
      const target = shiftMonth(monthKeyOf(state.date), diff);
      state.date = target === monthKeyOf(today) ? today : `${target}-01`;
    } else {
      state.date = addDays(state.date, state.mode === 'week' ? diff * 7 : diff);
    }
    update();
  };
  els.prev.addEventListener('click', () => move(-1));
  els.next.addEventListener('click', () => move(1));
  els.today.addEventListener('click', () => {
    state.date = today;
    update();
  });

  els.body.addEventListener('click', (event) => {
    // 月表示のマスをタップ → その日を選ぶ（前後の月の日付なら、その月へ移動）
    const cell = event.target.closest('.cal-cell[data-date]');
    if (cell) {
      if (cell.dataset.date !== state.date) {
        state.date = cell.dataset.date;
        update({ focusDate: true });
        return;
      }
      // 選んでいる日付をもう一度押した（ダブルクリック・2回目のタップ）【STEP 7】
      //   予定の名前・シフトの時間の上 → その編集画面 ／ それ以外 → 何を追加するか選ぶ【STEP 10-3】
      const chip = event.target.closest('[data-plan-id], [data-shift-id]');
      if (chip?.dataset.planId) location.hash = `#/plan/${encodeURIComponent(chip.dataset.planId)}`;
      else if (chip) location.hash = `#/shift/${encodeURIComponent(chip.dataset.shiftId)}`;
      else addOnDate(cell.dataset.date);
      return;
    }
    // 週表示の日付・「日表示」→ その日の日表示へ
    const dayLink = event.target.closest('[data-goto-day]');
    if (dayLink) {
      state.mode = 'day';
      state.date = dayLink.dataset.gotoDay;
      update();
      window.scrollTo(0, 0);
      return;
    }
    // 「＋ 支出」など → その日付を入れた状態で入力画面を開く
    const add = event.target.closest('[data-add]');
    if (add) {
      openAddForm(add.dataset.add, add.dataset.date);
      return;
    }
    // 週のはじまり【STEP 14】
    const weekStart = event.target.closest('[data-week-start]')?.dataset.weekStart;
    if (weekStart !== undefined) {
      if (Number(weekStart) !== getWeekStart()) changeWeekStart(Number(weekStart));
      return;
    }
    // 表示するものの選択【STEP 10-3】
    const filter = event.target.closest('[data-filter]')?.dataset.filter;
    if (filter) {
      if (hidden.has(filter)) hidden.delete(filter);
      else hidden.add(filter);
      changeHidden(filter);
    } else if (event.target.closest('[data-action="show-all"]')) {
      hidden.clear();
      changeHidden(FILTERS[0].id);
    }
  });

  /** 週のはじまりを変えて、覚えておく */
  async function changeWeekStart(value) {
    try {
      await saveWeekStart(value);
      update({ focusWeekStart: true });
    } catch (error) {
      console.error(error);
      showToast(`週のはじまりを保存できませんでした：${error.message}`, { type: 'error' });
    }
  }

  /** 表示を変えて、選んだ内容を覚えておく */
  function changeHidden(focusFilter) {
    update({ focusFilter });
    setMeta(HIDDEN_KEY, [...hidden]).catch((error) => {
      console.error(error);
      showToast(`表示の設定を保存できませんでした：${error.message}`, { type: 'error' });
    });
  }

  update();
}

/* ---------------- 部品 ---------------- */

const PLAN_CHIP_COUNT = 2; // 1マスに名前を表示する予定の数
const CHIP_COUNT = 3; // 1マスに表示する、予定の名前とシフトの時間の合計の数
const HIDDEN_TEXT = '表示しているものはありません（隠しているものがあります）';
const WEEK_STARTS = [
  { value: 0, label: '日曜' },
  { value: 1, label: '月曜' },
];
const ADD_BUTTONS = [
  { kind: 'expense', label: '支出' },
  { kind: 'income', label: '収入' },
  { kind: 'plan', label: '予定' },
  { kind: 'shift', label: 'シフト' },
];

/** マスに入る短い時間（「9-14」「17:30-22」。日付をまたぐときは「22-翌2」）。長いときは「-」の後で折り返す */
function shortTimeHTML(shift) {
  const short = (time) => {
    const [h, m] = time.split(':');
    return m === '00' ? String(Number(h)) : `${Number(h)}:${m}`;
  };
  return escapeHTML(`${short(shift.start)}-`) + `<wbr>${escapeHTML(`${shift.end <= shift.start ? '翌' : ''}${short(shift.end)}`)}`;
}

/**
 * 月表示のマスに出す、予定の名前（ラベルの色）【STEP 7】と、シフトの時間（バイト先の色）【STEP 10-3】
 * 何日も続く予定は、続きの日はマスの左端を平らにして「つながっている」ように見せる
 */
function chipsHTML(plans, date, shifts) {
  if (!plans.length && !shifts.length) return '';
  const shownPlans = plans.slice(0, PLAN_CHIP_COUNT);
  const shownShifts = shifts.slice(0, CHIP_COUNT - shownPlans.length);
  const rest = plans.length + shifts.length - shownPlans.length - shownShifts.length;
  const shiftChips = shownShifts.map(
    (s) => `<span class="cal-chip is-shift tint" data-color="${escapeHTML(findJob(s.jobId)?.color || 'gray')}" data-shift-id="${escapeHTML(s.id)}">${shortTimeHTML(s)}</span>`,
  );
  return `<span class="cal-chips">${shownPlans
    .map((p) => {
      const classes = ['cal-chip', 'tint'];
      if (p.date < date) classes.push('is-cont'); // 前の日から続いている
      if (p.endDate && p.endDate > date) classes.push('is-cont-next'); // 次の日へ続く
      return `<span class="${classes.join(' ')}" data-color="${escapeHTML(planColor(p))}" data-plan-id="${escapeHTML(p.id)}">${escapeHTML(p.title)}</span>`;
    })
    .join('')}${shiftChips.join('')}${rest > 0 ? `<span class="cal-more">+${rest}</span>` : ''}</span>`;
}

/** 記録・予定・シフト・引き落とし予定・給料日が何もない日か */
function isEmptyDay(day) {
  return !day.transactions.length && !day.plans.length && !day.shifts.length && !day.dues.length && !day.paydays.length;
}

/** その日の引き落とし予定・給料日 */
function upcomingListHTML(day) {
  return `<ul class="list card">${day.dues.map((s) => statementRow(s)).join('')}${day.paydays.map((p) => payrollRow(p)).join('')}</ul>`;
}

/** その日のシフト */
function shiftListHTML(day) {
  return `<ul class="list card">${day.shifts.map((s) => shiftRow(s, { showDate: false })).join('')}</ul>`;
}

/** 「2026-12-06」→「12/6」 */
function monthDay(date) {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8))}`;
}

/** マスの中の祝日の名前。入りきらないときは「勤労感謝｜の日」のように、きりのよいところで折り返す【STEP 14】 */
const holidayCellHTML = (name) => escapeHTML(name).replace(/(?=(の日|休日|記念日|誕生日|正殿の儀)$)/, '<wbr>');

/** 日付の横に付ける、祝日の名前【STEP 14】 */
function holidayTagHTML(date) {
  const name = holidayName(date);
  return name ? ` <span class="holiday-name">${escapeHTML(name)}</span>` : '';
}

/** 収入・支出・収支の3つ並び（実績だけの合計） */
function summaryStripHTML({ income, expense, balance }, label) {
  return `
    <div class="summary-strip card" aria-label="${escapeHTML(label)}">
      <div><span class="stat-label">収入</span><span class="stat-value small is-income">${formatYen(income)}</span></div>
      <div><span class="stat-label">支出</span><span class="stat-value small is-expense">${formatYen(expense)}</span></div>
      <div><span class="stat-label">収支</span><span class="stat-value small">${formatYen(balance, { sign: true })}</span></div>
    </div>`;
}

/** 合計についての補足（返金の扱い・まだ実績にしていない予定） */
function totalsCaptionHTML(total, openPlans) {
  const notes = [];
  if (total.refund > 0) notes.push(`返金・立替金回収 ${formatYen(total.refund)} は収入とは別に集計（収支には含む）`);
  const money = openPlans.filter((p) => p.kind !== 'event');
  if (money.length > 0) {
    const { income, expense } = sumOpenPlans(money);
    const amounts = [income ? `収入 ${formatYen(income)}` : '', expense ? `支出 ${formatYen(expense)}` : ''].filter(Boolean);
    notes.push(`未実績の予定 ${money.length}件${amounts.length ? `（${amounts.join('・')}）` : ''}は合計に含みません`);
  }
  return notes.length ? `<p class="list-caption">${escapeHTML(notes.join(' ／ '))}</p>` : '';
}
