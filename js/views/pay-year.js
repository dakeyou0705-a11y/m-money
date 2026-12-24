// =============================================================
// pay-year.js : 年間の給料の画面【STEP 10-2】  #/pay-year[/2027]
//
// ・1〜12月に受け取る給料（給料日で分ける）の合計を、バイト先ごと・月ごとに表示します。
// ・自分で決めた上限の金額まで「あといくら」「あと約何時間」、何月に超えそうかを表示します。
// ・この画面で保存するのは、上限・交通費を含めるか・アプリに入れていない給料だけです。
//   計算は ../payyear.js（シフト・収入・残高は変えません）。
// =============================================================

import { listAllShifts } from '../jobs.js';
import { PAY_SOURCES, YEAR_MAX, YEAR_MIN, getPayLimit, isValidYear, payYear, savePayLimit, unlinkedSalaries } from '../payyear.js';
import { listAllTransactions } from '../transactions.js';
import { showToast } from '../ui.js';
import { escapeHTML, formatAmountInput, formatDateLabel, formatYen, parseAmountInput, todayString } from '../utils.js';
import { ICONS, detailNavHTML, iconBadge } from './components.js';
import { amountPadError, setupAmountPad, syncPad } from './amount-pad.js';

const monthNumber = (key) => Number(key.slice(5));
const WARN_RATIO = 0.8; // 上限の80%から色を変える（予算と同じ）

/** 上限までの棒グラフ */
function limitBarHTML(report) {
  const level = report.remaining < 0 ? 'over' : report.ratio >= WARN_RATIO ? 'warn' : 'ok';
  const width = Math.min(100, Math.max(0, report.ratio * 100));
  return `
    <div class="budget-bar" data-level="${level}" role="img" aria-label="上限の${Math.floor(report.ratio * 100)}%">
      <span class="budget-bar-used" style="width:${width.toFixed(1)}%"></span>
    </div>`;
}

/** 「上限まで あと¥300,000」「上限を¥20,000超える見込み」 */
export function limitText(report) {
  if (!report.limit) return '';
  return report.remaining < 0 ? `上限を${formatYen(-report.remaining)}超える見込み` : `上限まで あと${formatYen(report.remaining)}`;
}

export async function renderPayYear(root, ctx) {
  const today = todayString();
  let year = Number(isValidYear(ctx.params[0]) ? ctx.params[0] : today.slice(0, 4));
  const [shifts, transactions, saved] = await Promise.all([listAllShifts(), listAllTransactions(), getPayLimit()]);
  let settings = saved;

  root.innerHTML = `
    ${detailNavHTML({ backLabel: 'シフト' })}
    <header class="large-header"><h1>年間の給料</h1></header>
    <div class="month-switcher card">
      <button type="button" class="icon-btn" data-year="-1" aria-label="前の年へ">${ICONS.chevronLeft}</button>
      <div class="month-center"><span class="month-label" data-role="year" aria-live="polite"></span></div>
      <button type="button" class="icon-btn" data-year="1" aria-label="次の年へ">${ICONS.chevronRight}</button>
    </div>
    <div data-role="summary"></div>

    <section aria-labelledby="limit-title">
      <div class="section-head"><h2 id="limit-title">上限の設定</h2></div>
      <div class="card form-group">
        <div class="form-item">
          <div class="form-row">
            <label for="y-limit">上限の金額<small class="label-note">（1年）</small></label>
            <input id="y-limit" type="text" inputmode="numeric" maxlength="13" placeholder="決めた金額を入力" autocomplete="off" enterkeyhint="done">
          </div>
        </div>
        <div class="form-item">
          <label class="form-row switch-row" for="y-transport">
            <span>交通費を含めて数える</span>
            <input id="y-transport" type="checkbox" class="switch">
          </label>
        </div>
        <div class="form-item">
          <div class="form-row">
            <label for="y-extra">アプリに入れていない給料<small class="label-note" data-role="extra-year"></small></label>
            <input id="y-extra" type="text" inputmode="numeric" maxlength="13" placeholder="なければ空欄" autocomplete="off" enterkeyhint="done">
          </div>
        </div>
      </div>
      <p class="list-caption">上限の金額と、交通費を含めるかどうかは、税金・社会保険・家族の扶養・学校や奨学金などの決まりで違い、変わることもあります。勤務先や家族に確認して、自分で決めた金額を入れてください。</p>
      <p class="list-caption">このアプリを使い始める前に受け取った給料や、登録していないバイトの給料は「アプリに入れていない給料」に入れると、合計に足します。</p>
    </section>

    <div data-role="detail"></div>`;

  const $ = (selector) => root.querySelector(selector);
  const els = {
    year: $('[data-role="year"]'),
    summary: $('[data-role="summary"]'),
    detail: $('[data-role="detail"]'),
    limit: $('#y-limit'),
    transport: $('#y-transport'),
    extra: $('#y-extra'),
    extraYear: $('[data-role="extra-year"]'),
  };

  const amountText = (value) => (value ? formatAmountInput(String(value)) : '');
  function fillInputs() {
    els.limit.value = amountText(settings.amount);
    els.transport.checked = settings.includeTransport;
    els.extra.value = amountText(settings.extra[year]);
    els.extraYear.textContent = `（${year}年）`;
    [els.limit, els.extra].forEach(syncPad);
  }

  function update() {
    const report = payYear(shifts, transactions, year, settings, today);
    els.year.textContent = `${year}年`;
    root.querySelector('[data-year="-1"]').disabled = year <= YEAR_MIN;
    root.querySelector('[data-year="1"]').disabled = year >= YEAR_MAX;
    els.summary.innerHTML = summaryHTML(report);
    els.detail.innerHTML = detailHTML(report, unlinkedSalaries(transactions, year));
  }
  fillInputs();
  update();

  async function change(changes) {
    try {
      settings = await savePayLimit(changes);
    } catch (error) {
      const text = error.fieldErrors ? Object.values(error.fieldErrors)[0] : `保存できませんでした：${error.message}`;
      if (!error.fieldErrors) console.error(error);
      showToast(text, { type: 'error' });
    }
    fillInputs(); // 保存できなかったときは、前の内容に戻る
    update();
  }

  /** 金額を変えたら保存する（空欄・0円は「なし」）。toChanges：金額 → 保存する内容 */
  const saveOnChange = (input, toChanges) => {
    setupAmountPad(input, { form: root });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) input.blur(); // Enterで決定（change が動く）
    });
    input.addEventListener('change', () => {
      const amount = input.value.trim() ? parseAmountInput(input.value) : 0;
      if (Number.isNaN(amount)) {
        // 計算の答えがマイナスのときなどは、保存せずに前の金額へ戻す【STEP 12-1】
        showToast(`${amountPadError(input) || '金額を読み取れません。'}前の金額に戻しました`, { type: 'error' });
        fillInputs();
      } else change(toChanges(amount || null));
    });
  };
  saveOnChange(els.limit, (amount) => ({ amount }));
  saveOnChange(els.extra, (amount) => ({ extra: { [year]: amount } }));
  els.transport.addEventListener('change', () => change({ includeTransport: els.transport.checked }));

  root.addEventListener('click', (event) => {
    if (event.target.closest('[data-action="back"]')) {
      ctx.goBack('#/shifts');
      return;
    }
    const step = Number(event.target.closest('[data-year]')?.dataset.year);
    if (!step) return;
    year += step;
    history.replaceState(history.state, '', `#/pay-year/${year}`); // 「戻る」の履歴を増やさない
    fillInputs();
    update();
  });
}

/* ---------------- 合計と上限 ---------------- */

function summaryHTML(report) {
  const over = report.overMonth ? `<p class="sim-alert">⚠️ ${monthNumber(report.overMonth)}月に受け取る給料で、上限を超える見込みです。</p>` : '';
  const hours = report.hours.length
    ? `<div class="pay-hours">
        <p class="pay-hours-title">上限まで、あと働ける時間の目安</p>
        ${report.hours
          .map(
            ({ job, hours: h, lastDate }) => `
              <div class="info-row sub"><span>${escapeHTML(job.name)}だけなら<small class="label-note">（${escapeHTML(formatDateLabel(lastDate, { withYear: lastDate.slice(0, 4) !== String(report.year) }))}までに働いた分が${report.year}年の給料）</small></span><span>約${h}時間</span></div>`,
          )
          .join('')}
        <p class="list-caption">登録済みのシフトを引いた残りです。その期間の時給のうち、いちばん高い時給で計算しています（深夜・残業の手当と交通費は入れていません）。</p>
      </div>`
    : '';
  return `
    <section class="card summary-card pay-summary">
      <p class="summary-title">${report.year}年に受け取る給料（見込みを含む）</p>
      <p class="summary-balance">${formatYen(report.total)}</p>
      ${report.limit ? `${limitBarHTML(report)}<p class="pay-limit-text ${report.remaining < 0 ? 'is-over' : ''}"><strong>${escapeHTML(limitText(report))}</strong><span>上限 ${formatYen(report.limit)}</span></p>` : ''}
      ${over}
      <div class="info-row sub"><span>実際の給料を入力済み</span><span>${formatYen(report.paid)}</span></div>
      <div class="info-row sub"><span>シフトからの見込み（未入力）</span><span>${formatYen(report.expected)}</span></div>
      ${report.extra ? `<div class="info-row sub"><span>アプリに入れていない給料</span><span>${formatYen(report.extra)}</span></div>` : ''}
      ${hours}
    </section>`;
}

/* ---------------- バイト先ごと・月ごと ---------------- */

function detailHTML(report, unlinked) {
  const notes = [
    '年は給料日で分けています。12月に働いて1月に受け取る給料は、次の年に入ります。',
    '金額は、税金などを引く前の「総支給額」（入力したとき）→ シフトからの見込み → 振込額の順で、あるものを使っています。',
    report.hasNet ? '振込額（手取り）で数えた給料があります。総支給額を入力すると、正しい合計になります。' : '',
    unlinked.count ? `バイト先を選ばずに記録した「給与」の収入が${unlinked.count}件（${formatYen(unlinked.amount)}）あります。この合計には入っていません。` : '',
  ].filter(Boolean);
  return `
    ${
      report.jobs.length
        ? `<section aria-labelledby="pay-jobs">
            <div class="section-head"><h2 id="pay-jobs">バイト先ごと</h2></div>
            <ul class="list card">
              ${report.jobs
                .map(
                  ({ job, amount, count }) => `
                    <li>
                      <a class="row" href="#/job/${encodeURIComponent(job.id)}">
                        ${iconBadge({ icon: '🏪', color: job.color })}
                        <span class="row-main"><span class="row-title">${escapeHTML(job.name)}</span><span class="row-sub">給料 ${count}回分</span></span>
                        <span class="row-amount">${formatYen(amount)}</span>
                      </a>
                    </li>`,
                )
                .join('')}
            </ul>
          </section>`
        : ''
    }
    <section aria-labelledby="pay-months">
      <div class="section-head"><h2 id="pay-months">月ごと（受け取る月）</h2></div>
      <div class="card sim-table-card">
        <div class="table-scroll" tabindex="0" role="region" aria-labelledby="pay-months">
          <table class="data-table pay-table">
            <thead><tr><th scope="col">月</th><th scope="col">給料</th><th scope="col">累計</th></tr></thead>
            <tbody>
              ${report.extra ? `<tr><th scope="row">アプリに入れていない分</th><td>${formatYen(report.extra)}</td><td>${formatYen(report.extra)}</td></tr>` : ''}
              ${report.months.map((m) => monthRowHTML(m, report)).join('')}
            </tbody>
          </table>
        </div>
      </div>
    </section>
    <ul class="sim-notes">${notes.map((n) => `<li>${escapeHTML(n)}</li>`).join('')}</ul>`;
}

function monthRowHTML(m, report) {
  const over = report.limit && m.amount && m.cumulative > report.limit;
  const sources = [...new Set(m.items.map((item) => PAY_SOURCES[item.source]))].join('・');
  return `
    <tr>
      <th scope="row">${monthNumber(m.key)}月</th>
      <td>${m.amount ? `${formatYen(m.amount)}<small class="pay-source">${escapeHTML(sources)}</small>` : '<span class="is-muted">—</span>'}</td>
      <td class="${over ? 'is-expense' : ''}">${m.amount ? formatYen(m.cumulative) : '<span class="is-muted">—</span>'}</td>
    </tr>`;
}
