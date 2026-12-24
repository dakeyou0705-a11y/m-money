// =============================================================
// simulation.js（画面）: グラフ・分析の「これから」の中身【STEP 10-1】  #/analysis/future
//
// 【STEP 11-3】前は「貯金シミュレーション」という別の画面でした。中身はそのまま、グラフ・分析（analysis.js）の中に表示します。
//
// ・登録してあるシフト・予定・定期設定・カードの引き落としと、この画面の「お試し入力」から、
//   月末の貯金額の見込みを、表とグラフで表示します（計算は ../simulation.js）。
// ・ここで保存するのは「お試し入力」「毎月の生活費」「いつまで計算するか」だけです。
//   残高・収支・カレンダー・定期設定は、何も変わりません。
// ・グラフと目標の文章は、グラフ・分析の「月別」「年別」、ホームと同じ部品（sim-card.js）を使います【STEP 11-1】
// =============================================================

import { chartTheme, loadChartLibrary } from '../charts.js';
import { showToast } from '../ui.js';
import {
  AVERAGE_MONTHS,
  lastSelectableMonth,
  monthsBetween,
  saveSimSettings,
  simItemMonths,
  simItemTitle,
  simMonthlyAmount,
  simTypeInfo,
  simulate,
} from '../simulation.js';
import { escapeHTML, formatAmountInput, formatMonthLabel, formatShortDate, formatYen, parseAmountInput, shiftMonth, todayString } from '../utils.js';
import { iconBadge } from './components.js';
import { amountPadError, setupAmountPad, syncPad } from './amount-pad.js';
import { diffText, goalHTML, negativeAlertHTML, simChartConfig, splitNoteHTML, toneOf } from './sim-card.js';

const COLUMNS = [
  { field: 'pay', label: 'バイト代' },
  { field: 'income', label: 'ほかの収入' },
  { field: 'expense', label: '支出' },
  { field: 'card', label: 'カード・積立' },
];
const GROUP_ICONS = {
  pay: { icon: '🕘', color: 'teal' },
  income: { icon: '💰', color: 'green' },
  expense: { icon: '💸', color: 'red' },
  card: { icon: '💳', color: 'orange' },
};

/** 表の中の金額（動きがない月は「—」） */
const cellText = (n) => (n ? formatYen(n, { sign: true }) : '<span class="is-muted">—</span>');

/**
 * 「これから」の中身を root に表示する（data：../simulation.js の loadSimulationData の結果）
 * 戻り値：{ loadChart() … グラフを描く（画面を表示したあとに呼ぶ）, current() … 今の条件で計算した結果, stop() … 片付け }
 */
export function mountFuture(root, data, today = todayString()) {
  const thisMonth = today.slice(0, 7);
  let sim = simulate(data, today);

  root.innerHTML = `
    <div data-role="summary"></div>

    <section aria-labelledby="sim-try">
      <div class="section-head"><h2 id="sim-try">試しに入れてみる</h2></div>
      <div class="button-row three sim-add">
        <a class="btn btn-secondary btn-small" href="#/sim/new/shift">🕘 バイト</a>
        <a class="btn btn-secondary btn-small" href="#/sim/new/income">💰 収入</a>
        <a class="btn btn-secondary btn-small" href="#/sim/new/expense">💸 支出</a>
      </div>
      ${trialListHTML(data.simItems, today)}
      <p class="list-caption">「4月は5時間のバイトを8回」のような仮の入力です。カレンダー・家計簿・残高には入りません。本当に決まった予定は、下の「本当の予定を登録する」から入れてください（両方に入れると、二重に数えます）。</p>
    </section>

    <div data-role="result"></div>

    <section aria-labelledby="sim-settings">
      <div class="section-head"><h2 id="sim-settings">計算の条件</h2></div>
      <div class="card form-group">
        <div class="form-item">
          <div class="form-row">
            <label for="sim-living">毎月の生活費</label>
            <input id="sim-living" type="text" inputmode="numeric" maxlength="13" placeholder="例：40,000" autocomplete="off" enterkeyhint="done">
          </div>
          ${
            sim.average
              ? `<div class="sim-average"><span>参考：${sim.average.months === AVERAGE_MONTHS ? `過去${AVERAGE_MONTHS}か月` : `過去${sim.average.months}か月（記録のある月）`}の平均 ${formatYen(sim.average.amount)}</span>
            <button type="button" class="mini-btn" data-action="use-average">この金額にする</button></div>`
              : ''
          }
        </div>
        <div class="form-item">
          <div class="form-row">
            <label for="sim-end">いつまで</label>
            <select id="sim-end"></select>
          </div>
        </div>
      </div>
      <p class="list-caption">毎月の生活費には、食費・日用品など、予定や定期設定に入れていない支出の合計を入れてください。入れないと、貯金額が実際より多く見えます。参考の平均は、予定から記録した支出（家賃など）を除いた金額です。今月のように、もう記録した支出がある月は、それを引いた残りだけを数えます。</p>
    </section>

    <section aria-labelledby="sim-real">
      <div class="section-head"><h2 id="sim-real">本当の予定を登録する</h2></div>
      <ul class="list card">
        <li><a class="row add-row" href="#/shift/new"><span class="add-plus" aria-hidden="true">＋</span>シフトを追加</a></li>
        <li><a class="row add-row" href="#/plan/new"><span class="add-plus" aria-hidden="true">＋</span>予定（支出・収入など）を追加</a></li>
        <li><a class="row add-row" href="#/recurrings"><span class="add-plus" aria-hidden="true">＋</span>定期設定（毎月の給料・家賃など）</a></li>
      </ul>
      <p class="list-caption">ここで登録したものはカレンダーにも入り、この見込みにも自動で入ります。</p>
    </section>

    <div data-role="notes"></div>`;

  const $ = (selector) => root.querySelector(selector);
  const els = {
    summary: $('[data-role="summary"]'),
    result: $('[data-role="result"]'),
    notes: $('[data-role="notes"]'),
    living: $('#sim-living'),
    end: $('#sim-end'),
  };

  /* ---------------- グラフ ---------------- */

  let chart = null;
  let Chart = null;
  let chartState = 'loading'; // loading ／ ready ／ failed
  let alive = true;

  function drawChart() {
    chart?.destroy();
    chart = null;
    const box = $('.chart-box');
    if (!box) return;
    if (chartState === 'failed') {
      box.hidden = true;
      $('[data-chart-note]').hidden = false;
      return;
    }
    if (!Chart) return;
    const theme = chartTheme();
    Chart.defaults.font.family = theme.font;
    chart = new Chart(box.querySelector('canvas'), simChartConfig(sim, theme));
  }

  const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
  darkQuery.addEventListener('change', drawChart);
  function stop() {
    alive = false;
    darkQuery.removeEventListener('change', drawChart);
    chart?.destroy();
    chart = null;
  }

  /* ---------------- 表示の更新 ---------------- */

  function update() {
    sim = simulate(data, today);
    els.summary.innerHTML = summaryHTML(sim);
    els.result.innerHTML = resultHTML(sim);
    els.notes.innerHTML = notesHTML(sim);
    els.end.innerHTML = [
      `<option value="">自動（${escapeHTML(formatMonthLabel(sim.autoEnd))}まで）</option>`,
      ...monthsBetween(shiftMonth(sim.autoEnd, 1), lastSelectableMonth(today)).map((m) => `<option value="${m}">${escapeHTML(formatMonthLabel(m))}まで</option>`),
    ].join('');
    els.end.value = sim.end > sim.autoEnd ? sim.end : '';
    drawChart();
  }
  const livingText = () => (data.settings.livingCost ? formatAmountInput(String(data.settings.livingCost)) : '');
  els.living.value = livingText();
  update();

  /** 条件を変えて計算し直し、保存する（保存を待つ間に「月別」などへ切り替えても、新しい条件が使われるように） */
  async function changeSettings(changes) {
    const before = data.settings;
    data.settings = { ...before, ...changes };
    update();
    try {
      await saveSimSettings(changes);
    } catch (error) {
      data.settings = before;
      if (alive) update();
      console.error(error);
      showToast(`保存できませんでした：${error.message}`, { type: 'error' });
    }
  }

  setupAmountPad(els.living, { form: root });
  els.living.addEventListener('change', () => {
    const value = els.living.value.trim() ? parseAmountInput(els.living.value) : 0;
    if (Number.isNaN(value)) {
      // 計算の答えがマイナスのときなどは、保存せずに前の金額へ戻す【STEP 12-1】
      showToast(`${amountPadError(els.living) || '金額を読み取れません。'}前の金額に戻しました`, { type: 'error' });
      els.living.value = livingText();
      syncPad(els.living);
      return;
    }
    changeSettings({ livingCost: value || null });
  });
  els.living.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) els.living.blur(); // Enterで決定（change が動く）
  });
  els.end.addEventListener('change', () => changeSettings({ endMonth: els.end.value || null }));

  root.addEventListener('click', (event) => {
    if (event.target.closest('[data-action="use-average"]')) {
      els.living.value = formatAmountInput(String(sim.average.amount));
      syncPad(els.living);
      changeSettings({ livingCost: sim.average.amount || null });
    } else if (event.target.closest('[data-action="go-living"]')) {
      els.living.scrollIntoView({ behavior: 'smooth', block: 'center' });
      els.living.focus({ preventScroll: true });
    }
  });

  /** グラフの部品は、画面を表示したあとで読み込む（表示を待たせない） */
  function loadChart() {
    loadChartLibrary().then((library) => {
      if (!alive) return;
      Chart = library;
      chartState = library ? 'ready' : 'failed';
      drawChart();
    });
  }

  return { loadChart, current: () => sim, stop };

  /* ---------------- お試し入力の一覧 ---------------- */

  function trialListHTML(items) {
    if (!items.length) return '';
    return `
      <ul class="list card sim-trials">
        ${items
          .map((item) => {
            const info = simTypeInfo(item.type);
            const past = !simItemMonths(item, today).length;
            const span = item.endMonth ? `${formatMonthLabel(item.month)}〜${formatMonthLabel(item.endMonth)}・毎月` : formatMonthLabel(item.month);
            const detail = item.type === 'shift' ? `${Math.round((item.minutes / 60) * 100) / 100}時間 × ${item.count}回` : '';
            const amount = simMonthlyAmount(item, simItemMonths(item, today)[0]) * (item.type === 'expense' ? -1 : 1);
            return `
              <li>
                <a class="row" href="#/sim/${encodeURIComponent(item.id)}">
                  ${iconBadge(info)}
                  <span class="row-main">
                    <span class="row-title">${escapeHTML(simItemTitle(item))}</span>
                    <span class="row-sub">${escapeHTML([span, detail].filter(Boolean).join(' · '))}${past ? '（過ぎた月のため、計算に入りません）' : ''}</span>
                  </span>
                  <span class="row-amount ${past ? 'is-muted' : toneOf(amount)}">${formatYen(amount, { sign: true })}</span>
                </a>
              </li>`;
          })
          .join('')}
      </ul>`;
  }
}

/* ---------------- 結果のまとめ ---------------- */

function summaryHTML(sim) {
  const sums = COLUMNS.map((c) => ({ ...c, amount: sim.months.reduce((total, m) => total + m[c.field], 0) }));
  const change = sim.total - sim.start;
  return `
    ${
      sim.recorded
        ? ''
        : `<div class="card notice-card">
            <p class="notice-title">今の残高がまだ記録されていません</p>
            <p class="notice-text">財布や銀行口座の残高を記録すると、今の貯金額から計算できます。いまは ¥0 から計算しています。</p>
            <a class="btn btn-secondary btn-small" href="#/assets">残高を記録する</a>
          </div>`
    }
    <div class="card forecast-card sim-summary">
      <div class="forecast-head">
        <h2>${escapeHTML(formatMonthLabel(sim.end))}末の貯金額</h2>
        <span class="forecast-date">見込み</span>
      </div>
      <p class="forecast-total"><strong>${formatYen(sim.total)}</strong><span class="forecast-change">今日から ${diffText(change)}</span></p>
      <dl class="forecast-rows">
        <div><dt>今の貯金額</dt><dd>${formatYen(sim.start)}</dd></div>
        ${sums
          .filter((c) => c.amount || c.field === 'pay')
          .map((c) => `<div><dt>${escapeHTML(c.label)}</dt><dd class="${toneOf(c.amount)}">${diffText(c.amount)}</dd></div>`)
          .join('')}
        ${sim.trialTotal ? `<div class="sim-trial-total"><dt>うち、お試し入力の分</dt><dd>${diffText(sim.trialTotal)}</dd></div>` : ''}
      </dl>
      ${sim.goals.map(goalHTML).join('')}${splitNoteHTML(sim)}
      ${negativeAlertHTML(sim)}
      ${sim.livingCost ? '' : '<p class="forecast-note">毎月の生活費が入っていないので、実際より多く見えます。<button type="button" class="sim-inline-btn" data-action="go-living">生活費を入れる</button></p>'}
    </div>
    <p class="list-caption">貯金額 ＝ 現金・銀行・電子マネーなどの残高の合計です（投資は含みません）。バイト代は、税金などを引く前の見込みです。</p>`;
}

/* ---------------- グラフ・表・内訳 ---------------- */

function resultHTML(sim) {
  const total = (field) => sim.months.reduce((sum, m) => sum + m[field], 0);
  return `
    <section aria-labelledby="sim-chart">
      <div class="section-head"><h2 id="sim-chart">貯金額のグラフ</h2></div>
      <div class="card chart-card">
        <div class="chart-box">
          <canvas role="img" aria-label="月末の貯金額の見込みのグラフ（数値は下の表で確認できます）"></canvas>
        </div>
        <p class="chart-note" data-chart-note hidden>グラフを表示できませんでした。数値は下の表で確認できます。</p>
      </div>
    </section>

    <section aria-labelledby="sim-table">
      <div class="section-head"><h2 id="sim-table">月ごとの表</h2></div>
      <div class="card sim-table-card">
        <div class="table-scroll" tabindex="0" role="region" aria-labelledby="sim-table">
          <table class="data-table sim-table">
            <thead><tr><th scope="col">月末</th><th scope="col">貯金額</th><th scope="col">増減</th>${COLUMNS.map((c) => `<th scope="col">${escapeHTML(c.label)}</th>`).join('')}</tr></thead>
            <tbody>
              <tr><th scope="row">今日</th><td><strong>${formatYen(sim.start)}</strong></td><td class="is-muted">—</td>${COLUMNS.map(() => '<td class="is-muted">—</td>').join('')}</tr>
              ${sim.months
                .map(
                  (m) => `<tr>
                    <th scope="row">${escapeHTML(monthCell(m.key))}</th>
                    <td><strong class="${m.savings < 0 ? 'is-expense' : ''}">${formatYen(m.savings)}</strong></td>
                    <td class="${toneOf(m.change)}">${diffText(m.change)}</td>
                    ${COLUMNS.map((c) => `<td>${cellText(m[c.field])}</td>`).join('')}
                  </tr>`,
                )
                .join('')}
            </tbody>
            <tfoot><tr><th scope="row">合計</th><td></td><td>${diffText(total('change'))}</td>${COLUMNS.map((c) => `<td>${cellText(total(c.field))}</td>`).join('')}</tr></tfoot>
          </table>
        </div>
      </div>
      <p class="list-caption">表は横に動かせます。「カード・積立」は、クレジットカードの引き落としと、NISAなどの積立（貯金から投資に移すお金）です。</p>
    </section>

    <section aria-labelledby="sim-detail">
      <div class="section-head"><h2 id="sim-detail">月ごとの内訳</h2></div>
      <div class="card sim-months">
        ${sim.months.map(monthDetailHTML).join('')}
      </div>
    </section>`;
}

/** 表の月（1月と12月は年が変わるので、年も付ける） */
const monthCell = (key) => {
  const [y, m] = key.split('-').map(Number);
  return `${y}/${m}`;
};

function monthDetailHTML(m) {
  return `
    <details>
      <summary><span>${escapeHTML(formatMonthLabel(m.key))}</span><span class="sim-month-change ${toneOf(m.change)}">${diffText(m.change)}</span></summary>
      ${
        m.items.length
          ? `<ul class="list">${m.items.map(itemRow).join('')}</ul>`
          : '<p class="forecast-note">この月に動くお金の予定はありません。</p>'
      }
    </details>`;
}

function itemRow(item) {
  const sub = [item.date ? formatShortDate(item.date) : '', item.note || '', item.source === 'recurring' ? '定期設定から計算' : ''].filter(Boolean).join(' · ');
  const inner = `
    ${iconBadge(GROUP_ICONS[item.group], 'is-small')}
    <span class="row-main">
      <span class="row-title">${escapeHTML(item.title)}</span>
      <span class="row-sub">${item.source === 'trial' ? '<span class="badge is-planned">お試し</span>' : ''}${item.overdue ? '<span class="badge is-overdue">日付超過</span>' : ''}${escapeHTML(sub)}</span>
    </span>
    <span class="row-amount ${toneOf(item.amount)}">${formatYen(item.amount, { sign: true })}</span>`;
  return `<li>${item.href ? `<a class="row" href="${escapeHTML(item.href)}">${inner}</a>` : `<div class="row">${inner}</div>`}</li>`;
}

/* ---------------- 計算についての説明 ---------------- */

function notesHTML(sim) {
  const notes = [
    sim.overdue ? `日付を過ぎて、まだ記録していないものが${sim.overdue}件あります。今月に動くものとして数えています。受け取った・払ったものは記録すると、見込みが正しくなります。` : '',
    sim.noAmount ? `金額が未定の予定が${sim.noAmount}件あります。計算には入っていません。` : '',
    sim.capped ? '5年より先の予定は、計算に入っていません。' : '',
    'クレジットカード払いは、引き落とし日の月に数えます。口座どうしの移動は、貯金額が変わらないので数えません。',
    'シフトの給料を、定期設定の「収入」にも登録していると、二重に数えます。',
    'これは見込みを計算するだけです。残高・収支・カレンダーは変わりません。',
  ].filter(Boolean);
  return `<ul class="sim-notes">${notes.map((n) => `<li>${escapeHTML(n)}</li>`).join('')}</ul>`;
}
