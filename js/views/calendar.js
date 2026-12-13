// =============================================================
// calendar.js（画面）: カレンダー  #/calendar[/<month|week|day>[/<日付>]]
//
// ・月表示（最初の表示）／週表示／日表示 を切り替えられます（週は日曜日はじまり）。
// ・家計簿の記録（実績）は自動でカレンダーに表示されます。
//     収入 … 緑　／　支出 … 赤　／　振替・投資 … 青い点　／　予定（まだ実績にしていないもの）… 紫の点
//     シフト … 水色の点　／　カードの引き落とし予定・給料日（まだ記録していないもの）… オレンジの点
// ・日付をタップすると、その日の収入・支出・収支、予定、記録の一覧が表示されます。
// ・予定は残高・収支には含めません（「実績にする」と記録になり、そこで反映されます）。
//
// 【STEP 7】
// ・月表示のマスには、予定の名前をラベルの色で2件まで表示し、3件目からは「+2」のようにまとめます。
// ・選んでいる日付をもう一度押す（パソコンはダブルクリックでも同じ）と…
//     予定の名前の上 → その予定の編集画面 ／ それ以外の場所 → その日付を入れた「予定を追加」画面
//   バイト先を登録しているときは、「予定を追加」と「シフトを追加」を選べます。
//
// 表示の切り替え（月の移動・日付の選択など）では、画面を作り直さず、
// URL だけを書き換えます。入力画面から戻ったときに、同じ表示に戻るようにするためです。
// =============================================================

import {
  WEEKDAY_LABELS,
  addDays,
  buildDayMap,
  buildUpcoming,
  compactAmount,
  emptyDay,
  lastDayOfMonth,
  monthGrid,
  monthKeyOf,
  sumOpenPlans,
  summarizeRange,
  weekDates,
  weekdayOf,
} from '../calendar.js';
import { listAllTransactions } from '../transactions.js';
import { listAllPlans } from '../plans.js';
import { listAllShifts } from '../jobs.js';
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
import { carryOver } from './form-common.js';
import { addOnDate, canAddShift, reTapLabel } from './mini-calendar.js';

const MODES = [
  { id: 'month', label: '月', unit: '月' },
  { id: 'week', label: '週', unit: '週' },
  { id: 'day', label: '日', unit: '日' },
];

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
  const [transactions, plans, shifts] = await Promise.all([listAllTransactions(), listAllPlans(), listAllShifts()]);
  const upcoming = buildUpcoming(transactions, shifts, today); // 引き落とし予定・給料日（まだ記録していないもの）
  const days = buildDayMap(transactions, plans, { shifts, ...upcoming });
  const dayOf = (date) => days.get(date) || emptyDay(date);

  root.innerHTML = `
    <header class="large-header with-action">
      <h1>カレンダー</h1>
      <a class="header-action" data-role="list-link" href="#/history">一覧で見る</a>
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
  function update({ focusDate = false } = {}) {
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
      els.label.textContent = formatDateLabel(state.date, { withYear: state.date.slice(0, 4) !== today.slice(0, 4) });
      els.body.innerHTML = dayDetailHTML(dayOf(state.date), { withHeading: false });
    }

    if (focusDate) els.body.querySelector(`.cal-cell[data-date="${state.date}"]`)?.focus({ preventScroll: true });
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
          ${WEEKDAY_LABELS.map((w, i) => `<span class="${weekendClass(i)}">${w}</span>`).join('')}
        </div>
        <div class="cal-grid">
          ${monthGrid(monthKey)
            .flat()
            .map((date) => cellHTML(date, monthKey))
            .join('')}
        </div>
      </div>
      ${legendHTML()}
      <p class="list-caption cal-tip">選んでいる日付をもう一度押すと${canAddShift() ? '「予定」か「シフト」を選んで追加' : '「予定を追加」'}、予定の名前を押すとその予定の編集画面が開きます（パソコンはダブルクリックでも同じです）。</p>
      ${summaryStripHTML(total, `${formatMonthLabel(monthKey)}の合計`)}
      ${totalsCaptionHTML(total, openPlans)}
      ${dayDetailHTML(dayOf(state.date), { withHeading: true })}`;
  }

  /** 月表示の1マス */
  function cellHTML(date, monthKey) {
    const day = dayOf(date);
    const inflow = day.income + day.refund; // 返金・立替金回収も「入ってきたお金」として緑で表示
    const hasTransfer = day.hasTransfer || day.hasInvest;
    const openCount = day.openPlans.length; // まだ実績にしていない予定と「その他」の予定（実績にした予定は記録の金額で表示）
    const shiftCount = day.shifts.length;
    const dueCount = day.dues.length + day.paydays.length;

    const classes = ['cal-cell', weekendClass(weekdayOf(date))];
    if (monthKeyOf(date) !== monthKey) classes.push('is-other-month');
    if (date === today) classes.push('is-today');
    if (date === state.date) classes.push('is-selected');

    // 読み上げ用の説明（例：「12月7日（月）、収入 ¥3,000、支出 ¥1,280、予定 1件」）
    const label = [formatDateLabel(date)];
    if (date === today) label.unshift('今日');
    if (inflow) label.push(`収入 ${formatYen(inflow)}`);
    if (day.expense) label.push(`支出 ${formatYen(day.expense)}`);
    if (hasTransfer) label.push('振替・投資あり');
    if (openCount) label.push(`予定 ${openCount}件（${day.openPlans.slice(0, 3).map((p) => p.title).join('・')}${openCount > 3 ? 'など' : ''}）`);
    if (shiftCount) label.push(`シフト ${shiftCount}件`);
    if (day.dues.length) label.push('カードの引き落とし予定');
    if (day.paydays.length) label.push('給料日');
    if (date === state.date) label.push(reTapLabel());

    return `
      <button type="button" class="${classes.join(' ')}" data-date="${date}" aria-pressed="${date === state.date}" aria-label="${escapeHTML(label.join('、'))}">
        <span class="cal-day">${Number(date.slice(8))}</span>
        ${chipsHTML(day.openPlans, date)}
        ${inflow ? `<span class="cal-amt is-income">+${compactAmount(inflow)}</span>` : ''}
        ${day.expense ? `<span class="cal-amt is-expense">-${compactAmount(day.expense)}</span>` : ''}
        ${
          hasTransfer || shiftCount || dueCount
            ? `<span class="cal-dots">${hasTransfer ? '<i class="cal-dot is-transfer"></i>' : ''}${
                shiftCount ? '<i class="cal-dot is-shift"></i>' : ''
              }${dueCount ? '<i class="cal-dot is-due"></i>' : ''}</span>`
            : ''
        }
      </button>`;
  }

  // ---------- 週表示 ----------

  function weekHTML(dates) {
    const total = summarizeRange(transactions, dates[0], dates[6]);
    const openPlans = plans.filter((p) => p.date >= dates[0] && p.date <= dates[6] && p.status !== 'done');
    return `
      ${summaryStripHTML(total, 'この週の合計')}
      ${totalsCaptionHTML(total, openPlans)}
      ${dates.map((date) => weekDayHTML(dayOf(date))).join('')}`;
  }

  function weekDayHTML(day) {
    const inflow = day.income + day.refund;
    const isEmpty = isEmptyDay(day);
    return `
      <section class="week-day ${day.date === today ? 'is-today' : ''}">
        <button type="button" class="week-day-head ${weekendClass(weekdayOf(day.date))}" data-goto-day="${day.date}"
                aria-label="${escapeHTML(formatDateLabel(day.date))}を日表示で開く">
          <span class="week-day-label">${escapeHTML(formatDayHeading(day.date))}</span>
          <span class="week-day-amounts">
            ${inflow ? `<span class="is-income">${formatYen(inflow, { sign: true })}</span>` : ''}
            ${day.expense ? `<span class="is-expense">${formatYen(-day.expense)}</span>` : ''}
          </span>
          <span class="row-chevron" aria-hidden="true">›</span>
        </button>
        ${day.dues.length || day.paydays.length ? upcomingListHTML(day) : ''}
        ${day.plans.length ? planList(day.plans, { today }) : ''}
        ${day.shifts.length ? shiftListHTML(day) : ''}
        ${day.transactions.length ? transactionList(day.transactions) : ''}
        ${isEmpty ? '<p class="week-empty">記録・予定はありません</p>' : ''}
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
                 <h2 id="${headingId}">${escapeHTML(formatDayHeading(day.date))}</h2>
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
        ${isEmpty ? '<p class="empty-day card">この日の記録・予定はありません</p>' : ''}
        <div class="button-row">
          <button type="button" class="btn btn-secondary btn-small" data-action="add-record" data-date="${day.date}">＋ 記録を追加</button>
          <a class="btn btn-secondary btn-small" href="#/plan/new/${day.date}">＋ 予定を追加</a>
          <a class="btn btn-secondary btn-small" href="#/shift/new/${day.date}">＋ シフトを追加</a>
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
      //   予定の名前の上 → その予定の編集画面 ／ それ以外 → その日付を入れた「予定を追加」画面
      //   （バイト先があるときは「予定を追加」「シフトを追加」を選ぶ）
      const chip = event.target.closest('[data-plan-id]');
      if (chip) location.hash = `#/plan/${encodeURIComponent(chip.dataset.planId)}`;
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
    // 「＋ 記録を追加」→ その日付を入れた状態で入力画面を開く
    const add = event.target.closest('[data-action="add-record"]');
    if (add) {
      carryOver({ date: add.dataset.date });
      location.hash = '#/add/expense';
    }
  });

  update();
}

/* ---------------- 部品 ---------------- */

const CHIP_COUNT = 2; // 1マスに名前を表示する予定の数

/**
 * 月表示のマスに出す、予定の名前（ラベルの色）【STEP 7】
 * 何日も続く予定は、続きの日はマスの左端を平らにして「つながっている」ように見せる
 */
export function chipsHTML(plans, date) {
  if (!plans.length) return '';
  const shown = plans.slice(0, CHIP_COUNT);
  const rest = plans.length - shown.length;
  return `<span class="cal-chips">${shown
    .map((p) => {
      const classes = ['cal-chip', 'tint'];
      if (p.date < date) classes.push('is-cont'); // 前の日から続いている
      if (p.endDate && p.endDate > date) classes.push('is-cont-next'); // 次の日へ続く
      return `<span class="${classes.join(' ')}" data-color="${escapeHTML(planColor(p))}" data-plan-id="${escapeHTML(p.id)}">${escapeHTML(p.title)}</span>`;
    })
    .join('')}${rest > 0 ? `<span class="cal-more">+${rest}</span>` : ''}</span>`;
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

/** 日曜日・土曜日の色分け用 */
function weekendClass(weekday) {
  if (weekday === 0) return 'is-sun';
  if (weekday === 6) return 'is-sat';
  return '';
}

/** 色の説明 */
function legendHTML() {
  return `
    <div class="cal-legend" aria-hidden="true">
      <span><i class="legend-mark is-income">+</i>収入</span>
      <span><i class="legend-mark is-expense">-</i>支出</span>
      <span><i class="cal-dot is-transfer"></i>振替・投資</span>
      <span><i class="legend-chip"></i>予定（ラベルの色）</span>
      <span><i class="cal-dot is-shift"></i>シフト</span>
      <span><i class="cal-dot is-due"></i>引き落とし・給料日</span>
    </div>`;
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
