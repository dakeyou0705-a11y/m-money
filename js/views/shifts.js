// =============================================================
// shifts.js（画面）: シフト・給料の画面
//
// ・#/shifts[/2026-12]          … 月ごとのシフト一覧・合計時間・給料の見込み・バイト先の一覧
// ・#/job/<ID>                   … バイト先の画面（締め分ごとの見込みと実際の給料）
// ・#/job/<ID>/pay/<2026-12>     … 「実際の給料を入力」（収入の入力画面を開く）
//
// 給料の見込みは、収入・残高には入りません。
// 実際の給料を入力したときに、はじめて収入として記録されます。
// =============================================================

import { accountName, findAccount } from '../assets.js';
import {
  PAYROLL_STATUS,
  buildPayrolls,
  findJob,
  formatHours,
  formatMinutes,
  getActiveJobs,
  getJobs,
  getShiftPatterns,
  getWageChanges,
  isSpecialWage,
  listAllShifts,
  payRuleText,
  payrollFor,
  periodMonthFor,
  shiftPay,
  sortShifts,
  unpaidPayrolls,
  wageChangeLabel,
  wageOn,
} from '../jobs.js';
import { getPayLimit, payYear } from '../payyear.js';
import { listAllTransactions } from '../transactions.js';
import {
  currentMonthKey,
  escapeHTML,
  formatDateLabel,
  formatMonthLabel,
  formatShortDate,
  formatYen,
  isValidMonthKey,
  shiftMonth,
  todayString,
} from '../utils.js';
import { detailNavHTML, emptyState, iconBadge, ICONS } from './components.js';
import { limitText } from './pay-year.js';
import { patternText } from './shift-form.js';
import { renderTransactionForm } from './transaction-form.js';

const jobLink = (job, suffix = '') => `#/job/${encodeURIComponent(job.id)}${suffix}`;
const payLink = (p) => (p.payment ? `#/edit/${encodeURIComponent(p.payment.id)}` : jobLink(p.job, `/pay/${p.periodMonth}`));
// 給料日の行のリンク先：入力済み → その記録 ／ 締め前 → バイト先の画面 ／ 締めたあと → 「実際の給料を入力」
const payrollRowLink = (p) => (p.status === 'working' ? jobLink(p.job) : payLink(p));

/** 給料の締め分の状態の札 */
export function payrollBadge(p) {
  const info = PAYROLL_STATUS[p.status];
  return `<span class="badge tone-${info.tone}" title="${escapeHTML(info.label)}">${escapeHTML(info.short)}</span>`;
}

/** 給料日の行（ホーム・カレンダーでも使う） */
export function payrollRow(p) {
  const sub = [
    `<span class="row-date">${escapeHTML(formatShortDate(p.payDate))}</span>`,
    payrollBadge(p),
    escapeHTML(`${Number(p.periodMonth.slice(5))}月締め分・見込み`),
  ].join('');
  return `
    <li>
      <a class="row" href="${payrollRowLink(p)}">
        ${iconBadge({ icon: '💴', color: p.job.color })}
        <span class="row-main">
          <span class="row-title">${escapeHTML(p.job.name)}の給料日</span>
          <span class="row-sub">${sub}</span>
        </span>
        <span class="row-amount is-plan">${formatYen(p.payment ? p.payment.amount : p.estimate)}</span>
      </a>
    </li>`;
}

/** シフト1件の行 */
export function shiftRow(shift, { showDate = true, today = todayString() } = {}) {
  const job = findJob(shift.jobId);
  const pay = shiftPay(shift, job);
  const parts = [];
  if (showDate) parts.push(`<span class="row-date">${escapeHTML(formatShortDate(shift.date))}</span>`);
  if (shift.date > today) parts.push('<span class="badge is-planned">予定</span>');
  const times = `${shift.start}〜${pay && pay.end >= 1440 ? '翌' : ''}${shift.end}`;
  parts.push(escapeHTML([times, shift.breakMinutes ? `休憩${shift.breakMinutes}分` : '', pay ? formatMinutes(pay.workMin) : ''].filter(Boolean).join(' · ')));
  return `
    <li>
      <a class="row" href="#/shift/${encodeURIComponent(shift.id)}">
        ${iconBadge({ icon: '🕘', color: job?.color || 'gray' })}
        <span class="row-main">
          <span class="row-title">${escapeHTML(job ? job.name : '（削除されたバイト先）')}</span>
          <span class="row-sub">${parts.join('')}${shift.memo ? ' · 📝' : ''}</span>
        </span>
        <span class="row-amount is-muted">${pay ? formatYen(pay.total) : ''}</span>
      </a>
    </li>`;
}

/* ---------------- 月ごとのシフト一覧 ---------------- */

export async function renderShifts(root, ctx) {
  let month = isValidMonthKey(ctx.params[0] || '') ? ctx.params[0] : currentMonthKey();
  const today = todayString();
  const [allShifts, transactions, payLimit] = await Promise.all([listAllShifts(), listAllTransactions(), getPayLimit()]);
  const jobs = getJobs();
  const payrolls = buildPayrolls(allShifts, transactions, { today });
  const waiting = unpaidPayrolls(payrolls);

  function draw() {
    const shifts = sortShifts(allShifts.filter((s) => s.date.startsWith(month)));
    let workMin = 0;
    let estimate = 0;
    for (const s of shifts) {
      const pay = shiftPay(s, findJob(s.jobId));
      if (!pay) continue;
      workMin += pay.workMin;
      estimate += pay.total;
    }
    const thisMonth = currentMonthKey();

    root.innerHTML = `
      <header class="large-header with-action">
        <h1>シフト・給料</h1>
        <a class="header-action" href="#/calendar">🗓️ カレンダー</a>
      </header>

      ${
        jobs.length === 0
          ? emptyState({
              icon: '🏪',
              title: 'バイト先を登録しましょう',
              message: '時給・締め日・給料日を登録すると、シフトから給料の見込みを計算できます。',
              action: { href: '#/job/new', label: 'バイト先を登録する' },
            })
          : `
        <div class="month-switcher card">
          <button type="button" class="icon-btn" data-month="${shiftMonth(month, -1)}" aria-label="前の月へ">${ICONS.chevronLeft}</button>
          <div class="month-center">
            <span class="month-label">${formatMonthLabel(month)}</span>
            ${month !== thisMonth ? `<button type="button" class="pill-link" data-month="${thisMonth}">今月へ</button>` : ''}
          </div>
          <button type="button" class="icon-btn" data-month="${shiftMonth(month, 1)}" aria-label="次の月へ">${ICONS.chevronRight}</button>
        </div>

        <section class="card summary-card">
          <p class="summary-title">${formatMonthLabel(month)}に働いた分の見込み</p>
          <p class="summary-balance">${formatYen(estimate)}</p>
          <p class="hero-note">シフト ${shifts.length}回・合計 ${formatHours(workMin)}。見込みは収入・残高には入りません（実際の給料を入力したときに収入になります）。</p>
        </section>

        ${
          waiting.length
            ? `<section>
                <div class="section-head"><h2>これからの給料（未入力）</h2></div>
                <ul class="list card">${waiting.map((p) => payrollRow(p)).join('')}</ul>
                <p class="list-caption">締め日を過ぎた分は、タップすると「実際の給料を入力」できます。給料日は締め日・給料日の設定から計算しています。</p>
              </section>`
            : ''
        }

        <section>
          <div class="section-head"><h2>シフト</h2></div>
          <ul class="list card">
            ${shifts.map((s) => shiftRow(s, { today })).join('')}
            <li><a class="row add-row" href="#/shift/new"><span class="add-plus" aria-hidden="true">＋</span>シフトを追加</a></li>
            ${getActiveJobs().length ? `<li><a class="row add-row" href="#/shift/bulk/${month}"><span class="add-plus" aria-hidden="true">＋</span>シフトをまとめて登録</a></li>` : ''}
          </ul>
        </section>

        <section>
          <div class="section-head"><h2>年間の給料</h2></div>
          <ul class="list card">${payYearRow(month.slice(0, 4))}</ul>
        </section>
      `
      }

      <section>
        <div class="section-head"><h2>バイト先</h2></div>
        <ul class="list card">
          ${jobs.map((j) => jobRow(j)).join('')}
          <li><a class="row add-row" href="#/job/new"><span class="add-plus" aria-hidden="true">＋</span>バイト先を追加</a></li>
        </ul>
      </section>`;

    root.querySelectorAll('[data-month]').forEach((btn) =>
      btn.addEventListener('click', () => {
        month = btn.dataset.month;
        history.replaceState(history.state, '', `#/shifts/${month}`); // 「戻る」の履歴を増やさない
        draw();
      }),
    );
  }

  /** 年間の合計の行（表示している月の年。給料日で分ける） */
  function payYearRow(year) {
    const report = payYear(allShifts, transactions, year, payLimit, today);
    const sub = report.limit ? limitText(report) : '合計と、上限まであといくらかを見る';
    return `
      <li>
        <a class="row" href="#/pay-year/${year}">
          ${iconBadge({ icon: '📅', color: 'indigo' })}
          <span class="row-main">
            <span class="row-title">${year}年に受け取る給料</span>
            <span class="row-sub">${report.limit && report.remaining < 0 ? '<span class="badge tone-red">上限超過</span>' : ''}${escapeHTML(sub)}</span>
          </span>
          <span class="row-amount is-muted">${formatYen(report.total)}</span>
          <span class="row-chevron" aria-hidden="true">${ICONS.chevronRight}</span>
        </a>
      </li>`;
  }

  draw();
}

function jobRow(job) {
  const account = job.accountId ? findAccount(job.accountId) : null;
  const sub = [`時給${formatYen(wageOn(job, todayString()))}`, payRuleText(job), account ? accountName(account) : ''].filter(Boolean).join(' · ');
  return `
    <li>
      <a class="row" href="${jobLink(job)}">
        ${iconBadge({ icon: '🏪', color: job.color })}
        <span class="row-main">
          <span class="row-title">${escapeHTML(job.name)}${job.archived ? '（使っていない）' : ''}</span>
          <span class="row-sub">${escapeHTML(sub)}</span>
        </span>
        <span class="row-chevron" aria-hidden="true">${ICONS.chevronRight}</span>
      </a>
    </li>`;
}

/* ---------------- バイト先の画面 ---------------- */

export async function renderJobDetail(root, ctx) {
  const job = findJob(ctx.params[0]);
  if (!job) {
    ctx.replace('#/shifts');
    return;
  }
  const today = todayString();
  const [allShifts, transactions] = await Promise.all([listAllShifts(), listAllTransactions()]);
  const payrolls = buildPayrolls(allShifts, transactions, { jobList: [job], today });
  // 今の締め分は、シフトがなくても表示する
  const currentMonth = periodMonthFor(job, today);
  if (!payrolls.some((p) => p.periodMonth === currentMonth)) payrolls.push(payrollFor(job, currentMonth, [], []));
  payrolls.sort((a, b) => b.periodMonth.localeCompare(a.periodMonth));
  const account = job.accountId ? findAccount(job.accountId) : null;
  // これから始まる昇給と、まだ終わっていない特別時給【STEP 13】
  const wageChanges = getWageChanges(job).filter((c) => (isSpecialWage(c) ? c.to >= today : c.from > today));

  root.innerHTML = `
    ${detailNavHTML({ backLabel: 'シフト', rightLabel: '編集', rightHref: jobLink(job, '/edit') })}
    <header class="detail-header">
      ${iconBadge({ icon: '🏪', color: job.color }, 'is-large')}
      <div>
        <h1>${escapeHTML(job.name)}</h1>
        <p class="header-sub">${escapeHTML(
          [`時給${formatYen(wageOn(job, today))}`, payRuleText(job), account ? `振込先：${accountName(account)}` : '振込先 未設定'].join(' · '),
        )}${job.archived ? ' · 使っていないバイト先' : ''}</p>
      </div>
    </header>

    <div class="button-row ${job.archived ? 'one' : ''}">
      <a class="btn btn-secondary btn-small" href="#/shift/new">シフトを追加</a>
      ${job.archived ? '' : `<a class="btn btn-secondary btn-small" href="#/shift/bulk/${today.slice(0, 7)}/${encodeURIComponent(job.id)}">まとめて登録</a>`}
    </div>
    ${wageChanges.length ? `<p class="list-caption">時給の予定：${escapeHTML(wageChanges.map((c) => `${wageChangeLabel(c)} ${formatYen(c.wage)}`).join('、'))}</p>` : ''}
    <p class="list-caption">よく使う時間：${
      getShiftPatterns(job).length
        ? escapeHTML(getShiftPatterns(job).map((p) => `${p.name} ${patternText(p)}`).join('、'))
        : `登録すると、押すだけで時間が入ります（右上の「編集」から）`
    }</p>

    <section>
      <div class="section-head"><h2>締め分ごとの給料</h2></div>
      ${payrolls.slice(0, 12).map((p) => payrollCard(p)).join('')}
      ${payrolls.length > 12 ? `<p class="list-caption">新しい12件だけを表示しています。</p>` : ''}
      <p class="list-caption">見込みは「時給 × 働いた時間 ＋ 手当 ＋ 交通費」です（税金などは引いていません）。実際の金額と違うことがあります。</p>
    </section>

    ${job.memo ? `<p class="memo-box card">${escapeHTML(job.memo)}</p>` : ''}`;

  root.querySelector('[data-action="back"]').addEventListener('click', () => ctx.goBack('#/shifts'));
}

function payrollCard(p) {
  const nightText = p.nightMin > 0 ? `（深夜 ${formatHours(p.nightMin)}）` : '';
  const compareBase = p.payment ? (p.payment.grossPay ?? p.payment.amount) : null;
  return `
    <article class="card payroll-card">
      <div class="payroll-head">
        <h3>${escapeHTML(formatMonthLabel(p.periodMonth))}締め分</h3>
        ${payrollBadge(p)}
      </div>
      <p class="list-caption">${escapeHTML(`${formatShortDate(p.start)}〜${formatShortDate(p.end)}に働いた分 · 給料日 ${formatDateLabel(p.payDate)}`)}</p>
      <div class="info-row"><span>シフト</span><span>${p.shifts.length}回・${escapeHTML(formatHours(p.workMin))}${escapeHTML(nightText)}</span></div>
      <div class="info-row"><span>見込み</span><strong>${formatYen(p.estimate)}</strong></div>
      ${
        p.payment
          ? `${p.payment.grossPay !== null && p.payment.grossPay !== undefined ? `<div class="info-row"><span>総支給額</span><span>${formatYen(p.payment.grossPay)}</span></div>` : ''}
             <div class="info-row"><span>振り込まれた金額</span><strong class="is-positive">${formatYen(p.payment.amount)}</strong></div>
             <div class="info-row sub"><span>見込みとの差（${p.payment.grossPay != null ? '総支給額' : '振込額'} − 見込み）</span><span>${formatYen(compareBase - p.estimate, { sign: true })}</span></div>
             <a class="btn btn-secondary btn-small" href="${payLink(p)}">給料の記録を見る</a>`
          : p.status === 'working'
            ? `<p class="list-caption">締め日（${escapeHTML(formatShortDate(p.end))}）までのシフトが、この締め分に入ります。</p>`
            : `<a class="btn btn-primary btn-small" href="${payLink(p)}">実際の給料を入力</a>`
      }
    </article>`;
}

/** #/job/<ID>/pay/<2026-12>：実際の給料を入力（すでに入力済みなら、その記録の編集画面を開く） */
export async function renderJobPayment(root, ctx) {
  const job = findJob(ctx.params[0]);
  const month = ctx.params[2];
  if (!job || !isValidMonthKey(month || '')) {
    ctx.replace('#/shifts');
    return;
  }
  const [shifts, transactions] = await Promise.all([listAllShifts(), listAllTransactions()]);
  const payroll = payrollFor(job, month, shifts, transactions);
  if (payroll.payment) {
    ctx.replace(`#/edit/${encodeURIComponent(payroll.payment.id)}`);
    return;
  }
  ctx.payroll = payroll;
  return renderTransactionForm(root, ctx);
}

