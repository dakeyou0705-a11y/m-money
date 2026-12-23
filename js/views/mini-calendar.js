// =============================================================
// mini-calendar.js : ホーム・資産の画面に置く、小さい月カレンダー【STEP 7】
//
// ・‹ › で月を切り替えられます。予定がある日には、ラベルの色の点が付きます。
//   （シフトは水色、カードの引き落とし・給料日はオレンジの点）
// ・日付を押すと、その日の予定・記録がすぐ下に出ます。
// ・選んでいる日付をもう一度押すと、「支出・収入・予定・シフト」から選んで、その日付で追加できます【STEP 10-3】。
//   （シフトは、バイト先を登録しているときだけ）
// ・下の一覧の予定を押すと、その予定の編集画面が開きます。
// ・「カレンダーを開く」で、いつもの大きいカレンダー画面へ移ります。
//
// 予定・記録の数え方は、大きいカレンダーと同じ（js/calendar.js の buildDayMap）です。
// 【選んだ日付で記録する】今日以外の日付を選んでいるときは、その画面の「支出」「収入」「振替」「投資」や
//   下の「＋」で開く入力画面に、その日付が入ります（data-record-date に日付を置き、app.js が読み取る）。
// =============================================================

import { WEEKDAY_LABELS, buildDayMap, buildUpcoming, emptyDay, monthGrid, monthKeyOf, weekdayOf } from '../calendar.js';
import { escapeHTML, formatDateLabel, formatDayHeading, formatMonthLabel, formatYen, shiftMonth, todayString } from '../utils.js';
import { getActiveJobs } from '../jobs.js';
import { chooseDialog } from '../ui.js';
import { ICONS, planColor, planRow, transactionRow } from './components.js';
import { statementRow } from './card-detail.js';
import { carryOver } from './form-common.js';
import { payrollRow, shiftRow } from './shifts.js';

const DOT_COUNT = 3; // 1日に表示する点の数
const TX_COUNT = 3; // 下の一覧に表示する記録の数

/** シフトも追加できるか（使っているバイト先が1つ以上あるか） */
export const canAddShift = () => getActiveJobs().length > 0;

/** 日付から追加できるもの（「支出・収入・予定・シフト」） */
export const addKindsText = () => `支出・収入・予定${canAddShift() ? '・シフト' : ''}`;

/** 「選択中。もう一度押すと…」の読み上げ用の説明 */
export const reTapLabel = () => `選択中。もう一度押すと${addKindsText()}を選んで追加`;

/**
 * 選んでいる日付をもう一度押したとき（大きいカレンダーと共通）
 *   「支出・収入・予定・シフト」から選ぶ（シフトは、バイト先があるときだけ）【STEP 10-3】
 */
export async function addOnDate(date) {
  const choice = await chooseDialog({
    title: formatDateLabel(date),
    message: '何を追加しますか？',
    options: [
      { value: 'expense', label: '💸 支出を記録' },
      { value: 'income', label: '💰 収入を記録' },
      { value: 'plan', label: '📅 予定を追加' },
      ...(canAddShift() ? [{ value: 'shift', label: '🕘 シフトを追加' }] : []),
    ],
  });
  if (choice) openAddForm(choice, date);
}

/** その日付を入れた状態で、入力画面を開く（kind：'expense' ／ 'income' ／ 'plan' ／ 'shift'） */
export function openAddForm(kind, date) {
  if (kind === 'expense' || kind === 'income') {
    carryOver({ date });
    location.hash = `#/add/${kind}`;
  } else location.hash = `#/${kind}/new/${date}`;
}

/**
 * 【選んだ日付で記録する】記録ボタンの下のお知らせ（今日以外の日付を選んでいるときだけ表示）
 * buttons：その画面のボタンの名前（例：「支出」「収入」「振替」）
 */
export const recordDateHintHTML = () => '<p class="record-date-hint" data-role="record-date-hint" aria-live="polite" hidden></p>';

export function showRecordDateHint(root, date, today, buttons) {
  const el = root.querySelector('[data-role="record-date-hint"]');
  if (!el) return;
  const picked = date !== today;
  el.hidden = !picked;
  el.textContent = picked
    ? `📅 ${formatDateLabel(date, { withYear: date.slice(0, 4) !== today.slice(0, 4) })}を選んでいます。${buttons}と下の「＋」は、この日付で入力画面を開きます。`
    : '';
}

// 画面ごとに、選んでいた日付を覚えておく（予定の画面から戻ったときに、同じ日を表示するため）
const remembered = new Map();

/** 小さいカレンダーを置く場所（中身は mountMiniCalendar で作る） */
export function miniCalendarHTML(id) {
  return `<section class="card mini-cal" data-mini-cal="${escapeHTML(id)}" aria-label="カレンダー"></section>`;
}

/**
 * 小さいカレンダーを表示する
 * id：画面の名前（'home' / 'assets'）… 選んでいた日付を画面ごとに覚えておくため
 * onSelect：選んでいる日付が決まった・変わったときに呼ぶ（選んだ日付, 今日）
 */
export function mountMiniCalendar(root, { id, transactions, plans, shifts, onSelect = null }) {
  const container = root.querySelector(`[data-mini-cal="${id}"]`);
  if (!container) return;
  const today = todayString();
  const upcoming = buildUpcoming(transactions, shifts, today); // 引き落とし予定・給料日（まだ記録していないもの）
  const days = buildDayMap(transactions, plans, { shifts, ...upcoming });
  const dayOf = (date) => days.get(date) || emptyDay(date);

  // 前に選んでいた日付（日付が変わったときは今日に戻す）
  const memory = remembered.get(id);
  const state = { selected: memory && memory.today === today ? memory.selected : today };

  function render({ focus = false } = {}) {
    remembered.set(id, { selected: state.selected, today });
    // 今日以外を選んでいるときは、この画面から開く入力画面にその日付を入れる（app.js の recordDateOnScreen）
    if (state.selected !== today) container.dataset.recordDate = state.selected;
    else delete container.dataset.recordDate;
    onSelect?.(state.selected, today);
    const monthKey = monthKeyOf(state.selected);
    container.innerHTML = `
      <div class="mini-cal-head">
        <button type="button" class="icon-btn" data-action="prev" aria-label="前の月へ">${ICONS.chevronLeft}</button>
        <h2 class="mini-cal-title" aria-live="polite">${escapeHTML(formatMonthLabel(monthKey))}</h2>
        <button type="button" class="icon-btn" data-action="next" aria-label="次の月へ">${ICONS.chevronRight}</button>
        ${state.selected !== today ? '<button type="button" class="pill-link" data-action="today">今日</button>' : ''}
        <a class="mini-cal-open" href="#/calendar/month/${state.selected}">カレンダーを開く</a>
      </div>
      <div class="mini-cal-weekdays" aria-hidden="true">
        ${WEEKDAY_LABELS.map((w, i) => `<span class="${weekendClass(i)}">${w}</span>`).join('')}
      </div>
      <div class="mini-cal-grid">
        ${monthGrid(monthKey)
          .flat()
          .map((date) => cellHTML(date, monthKey))
          .join('')}
      </div>
      ${dayHTML(dayOf(state.selected))}`;
    if (focus) container.querySelector(`.mini-cell[data-date="${state.selected}"]`)?.focus({ preventScroll: true });
  }

  /** 1日分のマス（日にちと、色の点） */
  function cellHTML(date, monthKey) {
    const day = dayOf(date);
    const colors = day.openPlans.map((p) => planColor(p));
    if (day.shifts.length) colors.push('teal');
    if (day.dues.length || day.paydays.length) colors.push('orange');
    const dots = colors.slice(0, DOT_COUNT);

    const classes = ['mini-cell', weekendClass(weekdayOf(date))];
    if (monthKeyOf(date) !== monthKey) classes.push('is-other-month');
    if (date === today) classes.push('is-today');
    if (date === state.selected) classes.push('is-selected');
    const label = [formatDateLabel(date)];
    if (date === today) label.unshift('今日');
    if (day.openPlans.length) label.push(`予定 ${day.openPlans.length}件`);
    if (day.transactions.length) label.push(`記録 ${day.transactions.length}件`);
    if (date === state.selected) label.push(reTapLabel());

    return `
      <button type="button" class="${classes.join(' ')}" data-date="${date}" aria-pressed="${date === state.selected}" aria-label="${escapeHTML(label.join('、'))}">
        <span class="mini-day">${Number(date.slice(8))}</span>
        <span class="mini-dots">${dots.map((c) => `<i class="mini-dot tint" data-color="${escapeHTML(c)}"></i>`).join('')}${
          day.transactions.length && dots.length < DOT_COUNT ? '<i class="mini-dot is-record"></i>' : ''
        }</span>
      </button>`;
  }

  /** 選んでいる日の予定・記録 */
  function dayHTML(day) {
    const inflow = day.income + day.refund;
    const sums = [inflow ? `<span class="is-income">${formatYen(inflow, { sign: true })}</span>` : '', day.expense ? `<span class="is-expense">${formatYen(-day.expense)}</span>` : '']
      .filter(Boolean)
      .join('');
    const shownTx = day.transactions.slice(0, TX_COUNT);
    const isEmpty = !day.plans.length && !day.shifts.length && !day.dues.length && !day.paydays.length && !day.transactions.length;
    return `
      <div class="mini-cal-day">
        <div class="mini-day-head">
          <h3>${escapeHTML(formatDayHeading(day.date))}</h3>
          ${sums ? `<span class="mini-day-sums">${sums}</span>` : ''}
        </div>
        ${day.dues.length || day.paydays.length ? `<ul class="list">${day.dues.map((s) => statementRow(s)).join('')}${day.paydays.map((p) => payrollRow(p)).join('')}</ul>` : ''}
        ${day.plans.length ? `<ul class="list plan-list">${day.plans.map((p) => planRow(p, { today })).join('')}</ul>` : ''}
        ${day.shifts.length ? `<ul class="list">${day.shifts.map((s) => shiftRow(s, { showDate: false })).join('')}</ul>` : ''}
        ${shownTx.length ? `<ul class="list">${shownTx.map((t) => transactionRow(t)).join('')}</ul>` : ''}
        ${
          day.transactions.length > shownTx.length
            ? `<p class="list-caption">ほかに記録が${day.transactions.length - shownTx.length}件あります（「日表示」で見られます）。</p>`
            : ''
        }
        ${isEmpty ? '<p class="mini-empty">この日の予定・記録はありません</p>' : ''}
        <div class="button-row">
          <a class="btn btn-secondary btn-small" href="#/plan/new/${day.date}">＋ 予定を追加</a>
          ${canAddShift() ? `<a class="btn btn-secondary btn-small" href="#/shift/new/${day.date}">＋ シフトを追加</a>` : ''}
          <a class="btn btn-secondary btn-small" href="#/calendar/day/${day.date}">日表示</a>
        </div>
      </div>`;
  }

  container.addEventListener('click', (event) => {
    const cell = event.target.closest('.mini-cell[data-date]');
    if (cell) {
      if (cell.dataset.date !== state.selected) {
        state.selected = cell.dataset.date; // 前後の月の日付なら、その月へ移る
        render({ focus: true });
      } else {
        addOnDate(cell.dataset.date); // 選んでいる日付をもう一度押した → 予定（・シフト）を追加
      }
      return;
    }
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (action === 'prev' || action === 'next') {
      // 今月に戻ったときは今日を、それ以外の月は1日を選ぶ（大きいカレンダーと同じ）
      const target = shiftMonth(monthKeyOf(state.selected), action === 'prev' ? -1 : 1);
      state.selected = target === monthKeyOf(today) ? today : `${target}-01`;
      render();
      container.querySelector(`[data-action="${action}"]`)?.focus({ preventScroll: true });
    } else if (action === 'today') {
      state.selected = today;
      render();
    }
  });

  render();
}

/** 日曜日・土曜日の色分け用 */
function weekendClass(weekday) {
  if (weekday === 0) return 'is-sun';
  if (weekday === 6) return 'is-sat';
  return '';
}
