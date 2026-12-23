// =============================================================
// analysis.js（画面）: グラフ・分析【STEP 9-2】  #/analysis[/<month|year>/<2026-12|2026>]  ／  #/analysis/future
//
// ・上の「月別／年別」と ‹ › で期間を選ぶと、下のグラフ・表がすべてその期間に切り替わります。
// ・「これから」は、今日から先の貯金額の見込みです（中身は simulation.js。前の「貯金シミュレーション」の画面）【STEP 11-3】
//     月別：選んだ月までの12か月 ／ 年別：選んだ年までの5年（データのある最初の期間から）
// ・表示する内容（仕様書「11. グラフ・分析機能」）
//     収支（月別の収入・支出・収支）、資産の推移（総資産・現金・銀行預金・投資資産。今月を表示しているときは来月末の見込みを点線で）、
//     これからの貯金額（選んだ期間に関係なく、いつも今日から先）【STEP 11-1】、
//     カテゴリー別支出、投資損益、予算の使用状況、貯金目標の達成率、比較（前月・前年同月・前年）
// ・どのグラフも「数値を表で見る」で、正確な金額を確認できます。
// ・「月別」「年別」は見るだけです。データは何も変えず、何も保存しません（「これから」で保存するものは simulation.js を参照）。
//
// 表示の切り替えでは、画面を作り直さず URL だけを書き換えます（カレンダーと同じ）。
// =============================================================

import {
  assetSeries,
  budgetMonths,
  budgetPoint,
  cashflowOf,
  cashflowSeries,
  categoryBreakdown,
  comparison,
  currentKey,
  firstDataMonth,
  goalsAt,
  hasInvestments,
  isValidYearKey,
  loadAnalysisData,
  nextMonthForecast,
  periodEndDate,
  periodLimits,
  realizedGainOf,
  seriesKeys,
  shiftKey,
} from '../analysis.js';
import { barDataset, baseOptions, chartTheme, lineDataset, loadChartLibrary } from '../charts.js';
import { findCategory } from '../categories.js';
import { escapeHTML, formatDateLabel, formatMonthLabel, formatYen, isValidMonthKey, todayString } from '../utils.js';
import { ICONS, categoryIcon, detailNavHTML, emptyState, planRow } from './components.js';
import { payrollRow } from './shifts.js';
import { statementRow } from './card-detail.js';
import { getJobs } from '../jobs.js';
import { budgetBadgeHTML, budgetBarHTML, goalBarHTML, remainingText } from './budget.js';
import { analysisSimHTML, loadSimWithData, simChartConfig } from './sim-card.js';
import { mountFuture } from './simulation.js';

const TYPES = [
  { id: 'month', label: '月別', unit: '月', current: '今月' },
  { id: 'year', label: '年別', unit: '年', current: '今年' },
];

/** 切り替えボタン：期間（月別・年別）と、今日から先の見込み（これから）【STEP 11-3】 */
const TABS = [...TYPES, { id: 'future', label: 'これから' }];

const percentText = (ratio) => `${Math.floor(Math.max(0, ratio) * 100)}%`;
const DELETED_CATEGORY = { icon: '❔', color: 'gray', name: '未分類' }; // 見つからないカテゴリー（ほかの画面と同じ呼び方）

/** 期間の名前（「2026年12月」「2026年」） */
const periodLabel = (type, key) => (type === 'year' ? `${key}年` : formatMonthLabel(key));
/** 前の期間の呼び方 */
const prevName = (type) => (type === 'year' ? '前年' : '前月');
/** 差の文字（+¥2,000 ／ -¥1,000 ／ ±¥0） */
const diffText = (n) => (n === 0 ? '±¥0' : formatYen(n, { sign: true }));

export async function renderAnalysis(root, ctx) {
  const today = todayString();
  const [data, simLoaded] = await Promise.all([loadAnalysisData(), loadSimWithData(today)]);
  let sim = simLoaded?.sim || null; // これからの貯金額（計算できないときは null）
  let future = null; // 「これから」を表示しているとき：その中身（simulation.js）
  let shown = false; // 画面を表示し終わったか
  const hasData = Boolean(firstDataMonth(data)); // 「月別」「年別」に出すデータがあるか
  const state = initialState(ctx.params, data, today);

  root.innerHTML = `
    ${detailNavHTML({ backLabel: '戻る' })}
    <header class="large-header">
      <h1>グラフ・分析</h1>
    </header>
    <div data-role="controls"></div>
    <div data-role="body"></div>`;
  const els = { controls: root.querySelector('[data-role="controls"]'), body: root.querySelector('[data-role="body"]') };

  root.addEventListener('click', (event) => {
    if (event.target.closest('[data-action="back"]')) ctx.goBack('#/menu');
  });

  /** 「月別」「年別」に出すデータが何もないとき（「これから」は、データがなくても使える） */
  const emptyHTML = () =>
    emptyState({
      icon: '📊',
      title: 'まだグラフにするデータがありません',
      message: '家計簿の記録や、口座の残高を登録すると、収支・資産の推移などのグラフが表示されます。',
      action: { href: '#/add/expense', label: '記録を追加する' },
    });

  /* ---------------- グラフ（Chart.js） ---------------- */

  let charts = [];
  let specs = []; // 今の表示で描くグラフ：{ id, build(theme) }
  let alive = true;
  let Chart = null;
  let chartState = 'loading'; // loading ／ ready ／ failed

  function destroyCharts() {
    charts.forEach((c) => c.destroy());
    charts = [];
  }

  function drawCharts() {
    destroyCharts();
    if (state.future) return; // 「これから」のグラフは simulation.js が描く
    if (chartState === 'failed') {
      root.querySelectorAll('[data-chart-note]').forEach((el) => {
        el.hidden = false;
      });
      root.querySelectorAll('.chart-box').forEach((el) => {
        el.hidden = true;
      });
      root.querySelectorAll('details.chart-table').forEach((el) => {
        el.open = true;
      });
      return;
    }
    if (!Chart) return;
    const theme = chartTheme();
    Chart.defaults.font.family = theme.font;
    for (const spec of specs) {
      const canvas = root.querySelector(`canvas[data-chart="${spec.id}"]`);
      if (canvas) charts.push(new Chart(canvas, spec.build(theme)));
    }
  }

  // ライト／ダークが切り替わったら、色を合わせて描き直す
  const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
  const onSchemeChange = () => drawCharts();
  darkQuery.addEventListener('change', onSchemeChange);
  ctx.onLeave(() => {
    alive = false;
    darkQuery.removeEventListener('change', onSchemeChange);
    destroyCharts();
    future?.stop();
  });

  /* ---------------- 期間の切り替え ---------------- */

  function controlsHTML() {
    const selected = state.future ? 'future' : state.type;
    const tabs = `
        <div class="segmented" role="group" aria-label="表示の切り替え">
          ${TABS.map((t) => `<button type="button" data-type="${t.id}" aria-pressed="${t.id === selected}">${t.label}</button>`).join('')}
        </div>`;
    if (state.future || !hasData) return `<div class="analysis-controls">${tabs}</div>`; // 期間は選ばない
    const { first, last } = periodLimits(state.type, data, today);
    const type = TYPES.find((t) => t.id === state.type);
    const keys = seriesKeys(state.type, state.key, data, today);
    const range = keys.length > 1 ? `${periodLabel(state.type, keys[0])}〜${periodLabel(state.type, keys[keys.length - 1])}（${keys.length}${state.type === 'year' ? '年' : 'か月'}）` : periodLabel(state.type, keys[0]);
    return `
      <div class="analysis-controls">${tabs}
        <div class="month-switcher card">
          <button type="button" class="icon-btn" data-move="-1" aria-label="前の${type.unit}へ" ${state.key <= first ? 'disabled' : ''}>${ICONS.chevronLeft}</button>
          <div class="month-center">
            <span class="month-label" aria-live="polite">${escapeHTML(periodLabel(state.type, state.key))}</span>
            ${state.key !== last ? `<button type="button" class="pill-link" data-action="latest">${type.current}へ</button>` : ''}
          </div>
          <button type="button" class="icon-btn" data-move="1" aria-label="次の${type.unit}へ" ${state.key >= last ? 'disabled' : ''}>${ICONS.chevronRight}</button>
        </div>
        <p class="list-caption">グラフ：${escapeHTML(range)}。合計・内訳・比較：${escapeHTML(periodLabel(state.type, state.key))}。</p>
      </div>`;
  }

  function update({ focus = null } = {}) {
    history.replaceState(history.state, '', state.future ? '#/analysis/future' : `#/analysis/${state.type}/${state.key}`);
    if (future) {
      sim = future.current(); // 「これから」で変えた条件を、「月別」「年別」の欄にも反映する
      future.stop();
      future = null;
    }
    els.controls.innerHTML = controlsHTML();
    specs = [];
    if (state.future) showFuture();
    else els.body.innerHTML = hasData ? bodyHTML() : emptyHTML();
    drawCharts();
    if (focus) els.controls.querySelector(focus)?.focus({ preventScroll: true });
  }

  /** 「これから」：今日から先の貯金額の見込み【STEP 11-3】 */
  function showFuture() {
    if (!simLoaded) {
      els.body.innerHTML = '<p class="empty-day card">これからの貯金額を計算できませんでした。ページを再読み込みして、もう一度お試しください。</p>';
      return;
    }
    const box = document.createElement('div');
    els.body.replaceChildren(box);
    future = mountFuture(box, simLoaded.data, today);
    if (shown) future.loadChart();
  }

  els.controls.addEventListener('click', (event) => {
    const typeBtn = event.target.closest('[data-type]');
    if (typeBtn) {
      const next = typeBtn.dataset.type;
      if (next === (state.future ? 'future' : state.type)) return;
      state.future = next === 'future'; // 「これから」の間も、前に見ていた期間は覚えておく
      if (!state.future) {
        state.key = convertKey(state.type, next, state.key, data, today);
        state.type = next;
      }
      update({ focus: `[data-type="${next}"]` });
      return;
    }
    const move = event.target.closest('[data-move]');
    if (move && !move.disabled) {
      state.key = clampKey(state.type, shiftKey(state.type, state.key, Number(move.dataset.move)), data, today);
      update({ focus: `[data-move="${move.dataset.move}"]:not(:disabled)` });
      return;
    }
    if (event.target.closest('[data-action="latest"]')) {
      state.key = currentKey(state.type, today);
      update();
    }
  });

  /* ---------------- 中身 ---------------- */

  function bodyHTML() {
    const keys = seriesKeys(state.type, state.key, data, today);
    const titles = keys.map((k) => periodLabel(state.type, k));
    const labels = axisLabels(state.type, keys);
    return [
      cashflowSection(keys, labels, titles),
      assetSection(keys, labels, titles),
      simSection(),
      categorySection(),
      investSection(keys, labels, titles),
      budgetSection(),
      goalSection(),
      comparisonSection(),
    ].join('');
  }

  /** グラフの入れ物（グラフ本体・読み込めなかったときのお知らせ・数値の表） */
  function chartCardHTML({ id, label, table, extra = '' }) {
    return `
      <div class="card chart-card">
        ${extra}
        <div class="chart-box">
          <canvas data-chart="${id}" role="img" aria-label="${escapeHTML(`${label}のグラフ（数値は下の「数値を表で見る」で確認できます）`)}"></canvas>
        </div>
        <p class="chart-note" data-chart-note hidden>グラフを表示できませんでした。数値は下の表で確認できます。</p>
        ${table}
      </div>`;
  }

  // ---------- 1. 収支 ----------
  function cashflowSection(keys, labels, titles) {
    const current = cashflowOf(data, state.type, state.key);
    const series = cashflowSeries(data, state.type, keys);
    specs.push({
      id: 'cashflow',
      build: (theme) => ({
        data: {
          labels,
          datasets: [
            barDataset('収入', series.map((p) => p.income), theme.aqua),
            barDataset('支出', series.map((p) => p.expense), theme.orange),
            lineDataset('収支', series.map((p) => p.balance), theme.blue, theme),
          ],
        },
        options: baseOptions(theme, { titles }),
      }),
    });
    // 返金・立替金回収は、ホームと同じく収入とは別に数える（収支には含める）
    const hasRefund = series.some((p) => p.refund > 0);
    const table = tableHTML({
      head: [state.type === 'year' ? '年' : '月', '収入', ...(hasRefund ? ['返金・立替金回収'] : []), '支出', '収支'],
      rows: series.map((p) => [
        escapeHTML(periodLabel(state.type, p.key)),
        formatYen(p.income),
        ...(hasRefund ? [formatYen(p.refund)] : []),
        formatYen(p.expense),
        formatYen(p.balance, { sign: true }),
      ]),
    });
    return `
      <section aria-labelledby="an-cashflow">
        <div class="section-head"><h2 id="an-cashflow">収支</h2></div>
        <div class="summary-strip card" aria-label="${escapeHTML(periodLabel(state.type, state.key))}の収支">
          <div><span class="stat-label">収入</span><span class="stat-value small is-income">${formatYen(current.income)}</span></div>
          <div><span class="stat-label">支出</span><span class="stat-value small is-expense">${formatYen(current.expense)}</span></div>
          <div><span class="stat-label">収支</span><span class="stat-value small">${formatYen(current.balance, { sign: true })}</span></div>
        </div>
        ${current.refund > 0 ? `<p class="refund-line">返金・立替金回収 <strong>${formatYen(current.refund, { sign: true })}</strong>（収入とは別に集計し、収支には含めています）</p>` : ''}
        ${chartCardHTML({ id: 'cashflow', label: '収支', table })}
        <p class="list-caption">ホーム・履歴と同じ計算です（振替・カードの引き落とし・投資は含みません）。${
          hasRefund ? '返金・立替金回収は収入とは別に集計し、収支には含めています（そのため、返金・立替金回収がある月は「収入 − 支出」と収支が一致しません。金額は表で確認できます）。' : ''
        }</p>
      </section>`;
  }

  // ---------- 2. 資産の推移 ----------
  function assetSection(keys, labels, titles) {
    const series = assetSeries(data, state.type, keys, today);
    const head = `<div class="section-head"><h2 id="an-assets">資産の推移</h2></div>`;
    if (!series.some((p) => p.total !== null)) {
      return `
        <section aria-labelledby="an-assets">
          ${head}
          ${emptyState({ icon: '👛', title: 'この期間の資産の記録はありません', message: '財布・銀行口座・証券口座などの残高を記録すると、月末ごとの資産の推移が表示されます。', action: { href: '#/assets', label: '資産の画面へ' } })}
        </section>`;
    }
    const last = series[series.length - 1];
    const prev = assetSeries(data, state.type, [shiftKey(state.type, state.key, -1)], today)[0];
    const change = last.total !== null && prev.total !== null ? last.total - prev.total : null;
    const asOf = last.date === today ? '今日' : `${periodLabel(state.type, state.key)}末`;

    // 来月末の見込み（月別で今月を表示しているときだけ。点線で1か月先へ延ばす）【シフトの給料の見込み】
    const forecast = state.type === 'month' && state.key === currentKey('month', today) && last.total !== null ? nextMonthForecast(data, today) : null;
    const chartLabels = forecast ? axisLabels('month', [...keys, forecast.key]) : labels;
    const chartTitles = forecast ? [...titles, `${periodLabel('month', forecast.key)}末（見込み）`] : titles;
    const pad = (values) => (forecast ? [...values, null] : values); // 見込みの月は、記録の線を描かない

    const lines = [
      { field: 'total', label: '総資産', color: 'blue', width: 3 },
      { field: 'cash', label: '現金', color: 'orange' },
      { field: 'bank', label: '銀行預金', color: 'aqua' },
      { field: 'investment', label: '投資資産', color: 'yellow' },
    ].filter((l) => series.some((p) => p[l.field] !== null)); // 記録のない項目は出さない（色は項目ごとに決まっていて変わらない）
    specs.push({
      id: 'assets',
      build: (theme) => {
        const datasets = lines.map((l) => lineDataset(l.label, pad(series.map((p) => p[l.field])), theme[l.color], theme, { width: l.width || 2 }));
        const options = baseOptions(theme, { titles: chartTitles });
        if (forecast) {
          // 今日の総資産から、来月末の見込みまでを点線でつなぐ（凡例は「総資産」のすぐ後ろ）
          const values = [...series.map((p, i) => (i === series.length - 1 ? p.total : null)), forecast.total];
          datasets.splice(1, 0, lineDataset('総資産（見込み）', values, theme.blue, theme, { dashed: true }));
          // ツールチップ：見込みの月は見込みだけ、ほかの月は見込みの線を出さない（今日の点は「総資産」と同じ金額のため）
          const forecastIndex = series.length;
          options.plugins.tooltip.filter = (item) => (item.dataIndex === forecastIndex ? item.raw !== null && item.raw !== undefined : !item.dataset.forecast);
        }
        return { data: { labels: chartLabels, datasets }, options };
      },
    });
    const muted = (text) => `<span class="is-muted">${text}</span>`;
    const table = tableHTML({
      head: [state.type === 'year' ? '年末' : '月末', ...lines.map((l) => l.label)],
      rows: [
        ...series.map((p) => [escapeHTML(p.date === today ? `${periodLabel(state.type, p.key)}（今日）` : periodLabel(state.type, p.key)), ...lines.map((l) => (p[l.field] === null ? muted('記録なし') : formatYen(p[l.field])))]),
        ...(forecast ? [[escapeHTML(`${periodLabel('month', forecast.key)}（見込み）`), ...lines.map((l) => (l.field === 'total' ? formatYen(forecast.total) : muted('—')))]] : []),
      ],
    });
    return `
      <section aria-labelledby="an-assets">
        ${head}
        <div class="summary-strip card is-two" aria-label="総資産">
          <div><span class="stat-label">総資産（${escapeHTML(asOf)}）</span><span class="stat-value small">${last.total === null ? '記録なし' : formatYen(last.total)}</span></div>
          <div><span class="stat-label">${prevName(state.type)}末との差</span><span class="stat-value small">${change === null ? '—' : diffText(change)}</span></div>
        </div>
        ${chartCardHTML({ id: 'assets', label: '資産の推移', table })}
        ${forecast ? forecastCardHTML(forecast) : ''}
        <p class="list-caption">資産の画面と同じ計算で、${state.type === 'year' ? '年末' : '月末'}の金額です（${state.type === 'year' ? '今年' : '今月'}は今日の金額）。残高を記録する前の期間は線を表示しません。総資産には、その他資産（電子マネーなど）も含みます。投資資産 ＝ 証券口座の預り金 ＋ 投資商品の評価額。${
          forecast ? '' : '月別で今月を表示しているときは、来月末の見込みを点線で表示します。'
        }</p>
      </section>`;
  }

  /** 来月末の見込みの内訳【シフトの給料の見込み】 */
  function forecastCardHTML(f) {
    const groups = [
      { type: 'payroll', sign: '＋', label: 'バイトの給料の見込み', amount: f.payroll, tone: 'is-income', test: (i) => i.type === 'payroll' },
      { type: 'income', sign: '＋', label: '予定の収入', amount: f.planIncome, tone: 'is-income', test: (i) => i.type === 'plan' && i.amount > 0 },
      { type: 'expense', sign: '−', label: '予定の支出', amount: f.planExpense, tone: 'is-expense', test: (i) => i.type === 'plan' && i.amount < 0 },
      { type: 'card', sign: '−', label: 'カードの引き落とし予定', amount: f.card, tone: 'is-expense', test: (i) => i.type === 'card' },
    ].map((g) => ({ ...g, items: f.items.filter(g.test) }));
    const hasJobs = getJobs().length > 0;
    // 給料の見込みの行はいつも出す（ほかの行は、入れるものがあるときだけ）
    const shown = groups.filter((g) => g.items.length || g.type === 'payroll');
    const overdue = f.items.filter((i) => i.overdue).length;
    const rowOf = (i) => (i.type === 'payroll' ? payrollRow(i.payroll) : i.type === 'card' ? statementRow(i.statement) : planRow(i.plan, { showDate: true, today }));
    const change = f.total - f.current;
    return `
      <div class="card forecast-card" aria-labelledby="an-forecast">
        <div class="forecast-head">
          <h3 id="an-forecast">来月末の見込み</h3>
          <span class="forecast-date">${escapeHTML(formatDateLabel(f.date, { withYear: f.date.slice(0, 4) !== today.slice(0, 4) }))}</span>
        </div>
        <p class="forecast-total"><strong>${formatYen(f.total)}</strong><span class="forecast-change">今日から ${diffText(change)}</span></p>
        <dl class="forecast-rows">
          <div><dt>今日の総資産</dt><dd>${formatYen(f.current)}</dd></div>
          ${f.recorded ? `<div><dt>${f.recorded > 0 ? '＋' : '−'} 先の日付で記録した分</dt><dd>${formatYen(f.recorded, { sign: true })}</dd></div>` : ''}
          ${shown
            .map(
              (g) =>
                `<div><dt>${g.sign} ${escapeHTML(g.label)}${g.items.length ? `（${g.items.length}件）` : ''}</dt><dd class="${g.amount ? g.tone : ''}">${
                  g.amount ? formatYen(g.sign === '＋' ? g.amount : -g.amount, { sign: true }) : formatYen(0)
                }</dd></div>`,
            )
            .join('')}
        </dl>
        ${
          !f.items.find((i) => i.type === 'payroll')
            ? `<p class="forecast-note">${
                hasJobs
                  ? '来月末までに受け取る給料の見込みはありません。<a href="#/shifts">シフト・給料</a>の画面でシフトを登録すると、給料日の見込みが入ります。'
                  : '<a href="#/shifts">シフト・給料</a>の画面でバイト先とシフトを登録すると、給料の見込みが入ります。'
              }</p>`
            : ''
        }
        ${
          f.items.length
            ? `<details class="forecast-items">
                <summary>見込みに入れたものを見る（${f.items.length}件）</summary>
                ${shown
                  .filter((g) => g.items.length)
                  .map((g) => `<h4>${g.sign} ${escapeHTML(g.label)}</h4><ul class="list">${g.items.map(rowOf).join('')}</ul>`)
                  .join('')}
              </details>`
            : ''
        }
      </div>
      <p class="list-caption">点線は、今日の総資産に、来月末（${escapeHTML(formatDateLabel(f.date))}）までの給料の見込み（シフトから計算）・予定の収入と支出・カードの引き落とし予定を足し引きした見込みです。まだ記録していないものだけを数えます${
        overdue ? `（日付を過ぎてまだ記録していないもの${overdue}件を含みます。受け取った・払ったものは記録すると、見込みが正しくなります）` : ''
      }。クレジットカード払いの予定は、カードの引き落とし日で数えます。振替・投資・その他の予定と、金額が未定の予定は含みません。給料を定期設定の「収入」にも登録していると、二重に数えます。もっと先の月までの貯金額は、<a href="#/analysis/future">「これから」</a>で見られます。</p>`;
  }

  // ---------- これからの貯金額（「これから」と同じ計算・同じグラフ）【STEP 11-1】 ----------
  function simSection() {
    if (sim) specs.push({ id: 'sim', build: (theme) => simChartConfig(sim, theme) });
    return `
      <section aria-labelledby="an-sim">
        <div class="section-head"><h2 id="an-sim">これからの貯金額</h2><a href="#/analysis/future">くわしく見る</a></div>
        ${analysisSimHTML(sim, { chartHTML: (table) => chartCardHTML({ id: 'sim', label: 'これからの貯金額の見込み', table }), tableHTML })}
      </section>`;
  }

  // ---------- 3. カテゴリー別支出 ----------
  function categorySection() {
    const b = categoryBreakdown(data, state.type, state.key);
    const head = `<div class="section-head"><h2 id="an-category">カテゴリー別支出</h2></div>`;
    const prevLabel = prevName(state.type);
    if (!b.rows.length) {
      return `
        <section aria-labelledby="an-category">
          ${head}
          <p class="empty-day card">${escapeHTML(periodLabel(state.type, state.key))}の支出はありません${b.prevTotal ? `（${prevLabel} ${formatYen(b.prevTotal)}）` : ''}</p>
        </section>`;
    }
    const max = b.rows[0].amount;
    const nameOf = (row) => row.category?.name || DELETED_CATEGORY.name;
    return `
      <section aria-labelledby="an-category">
        ${head}
        <div class="card cat-rank">
          <p class="cat-rank-total">支出の合計 <strong>${formatYen(b.total)}</strong><span>${prevLabel} ${formatYen(b.prevTotal)}（${diffText(b.total - b.prevTotal)}）</span></p>
          <ol class="cat-rank-list">
            ${b.rows
              .map(
                (row) => `
              <li class="cat-rank-row">
                ${categoryIcon(row.category || DELETED_CATEGORY)}
                <div class="cat-rank-main">
                  <div class="cat-rank-top">
                    <span class="row-title">${escapeHTML(nameOf(row))}</span>
                    <span class="cat-rank-amount">${formatYen(row.amount)}</span>
                  </div>
                  <span class="cat-rank-bar" aria-hidden="true"><span style="width:${((row.amount / max) * 100).toFixed(1)}%"></span></span>
                  <div class="cat-rank-bottom">
                    <span>${(row.ratio * 100).toFixed(1)}%</span>
                    <span>${prevLabel} ${formatYen(row.prev)}（${diffText(row.diff)}）</span>
                  </div>
                </div>
              </li>`,
              )
              .join('')}
          </ol>
        </div>
        ${
          b.onlyPrevious.length
            ? `<p class="list-caption">${prevLabel}は使ったけれど、${escapeHTML(periodLabel(state.type, state.key))}は ¥0 のカテゴリー：${escapeHTML(b.onlyPrevious.map((r) => `${nameOf(r)}（${prevLabel} ${formatYen(r.prev)}）`).join('、'))}</p>`
            : ''
        }
        <p class="list-caption">割合は、その期間の支出の合計に対する割合です。棒の長さは、いちばん多いカテゴリーを基準にしています。家計簿の支出と同じ計算です（振替・カードの引き落とし・投資は含みません）。</p>
      </section>`;
  }

  // ---------- 4. 投資損益 ----------
  function investSection(keys, labels, titles) {
    const head = `<div class="section-head"><h2 id="an-invest">投資損益</h2></div>`;
    if (!hasInvestments(data)) {
      return `
        <section aria-labelledby="an-invest">
          ${head}
          ${emptyState({ icon: '📈', title: '投資の記録はありません', message: '投資商品（投資信託・株など）を登録して評価額を記録すると、評価損益と売却益が表示されます。', action: { href: '#/holding/new', label: '投資商品を追加する' } })}
        </section>`;
    }
    const assets = assetSeries(data, state.type, keys, today);
    const realized = keys.map((k) => realizedGainOf(data, state.type, k));
    const last = assets[assets.length - 1];
    const lastRealized = realized[realized.length - 1];
    specs.push({
      id: 'invest',
      build: (theme) => ({
        data: {
          labels,
          datasets: [
            barDataset('売却益（その期間）', realized.map((r) => r.gain), theme.orange),
            lineDataset('評価損益（期末）', assets.map((p) => p.unrealizedGain), theme.blue, theme),
          ],
        },
        options: baseOptions(theme, { titles }),
      }),
    });
    const table = tableHTML({
      head: [state.type === 'year' ? '年' : '月', '評価額', '評価損益', '売却益'],
      rows: keys.map((k, i) => {
        const p = assets[i];
        return [
          escapeHTML(periodLabel(state.type, k)),
          p.holdingsValue === null ? '<span class="is-muted">記録なし</span>' : formatYen(p.holdingsValue),
          p.unrealizedGain === null ? '<span class="is-muted">記録なし</span>' : formatYen(p.unrealizedGain, { sign: true }),
          realized[i].count ? formatYen(realized[i].gain, { sign: true }) : '¥0',
        ];
      }),
    });
    return `
      <section aria-labelledby="an-invest">
        ${head}
        <div class="summary-strip card" aria-label="投資損益">
          <div><span class="stat-label">評価額</span><span class="stat-value small">${last.holdingsValue === null ? '記録なし' : formatYen(last.holdingsValue)}</span></div>
          <div><span class="stat-label">評価損益</span><span class="stat-value small">${last.unrealizedGain === null ? '—' : formatYen(last.unrealizedGain, { sign: true })}</span></div>
          <div><span class="stat-label">売却益</span><span class="stat-value small">${formatYen(lastRealized.gain, { sign: true })}</span></div>
        </div>
        ${chartCardHTML({ id: 'invest', label: '投資損益', table })}
        <p class="list-caption">評価損益 ＝ 投資商品の評価額 − 取得金額（${state.type === 'year' ? '年末' : '月末'}の時点。資産の画面と同じ計算）。売却益 ＝ その${state.type === 'year' ? '年' : '月'}に売却して確定した損益の合計です（損が出たときはマイナス）。</p>
      </section>`;
  }

  // ---------- 5. 予算の使用状況 ----------
  function budgetSection() {
    const head = `<div class="section-head"><h2 id="an-budget">予算の使用状況</h2><a href="#/budget">予算の画面へ</a></div>`;
    const allMonths = budgetMonths(state.type, state.key, data, today);
    const allPoints = allMonths.map((m) => budgetPoint(data, m));
    // グラフは、予算を決めた最初の月から（予算のない月の支出を並べると、比べ方が混ざってしまうため）
    const start = allPoints.findIndex((p) => p.budget !== null);
    if (start < 0) {
      return `
        <section aria-labelledby="an-budget">
          ${head}
          ${emptyState({ icon: '🎯', title: 'この期間の予算はありません', message: '月間予算やカテゴリーごとの予算を決めると、使った金額との比べ方がここに表示されます。', action: { href: '#/budget', label: '予算を設定する' } })}
        </section>`;
    }
    const points = allPoints.slice(start);
    const months = allMonths.slice(start);
    const titles = months.map((m) => formatMonthLabel(m));
    specs.push({
      id: 'budget',
      build: (theme) => ({
        data: {
          labels: axisLabels('month', months),
          datasets: [barDataset('使った金額', points.map((p) => p.used), theme.orange), lineDataset('予算', points.map((p) => p.budget), theme.blue, theme)],
        },
        options: baseOptions(theme, { titles }),
      }),
    });
    const table = tableHTML({
      head: ['月', '予算', '使った金額', '使用率'],
      rows: points.map((p) => [
        escapeHTML(formatMonthLabel(p.key)),
        p.budget === null ? '<span class="is-muted">なし</span>' : formatYen(p.budget) + (p.byTotal ? '' : '<small>カテゴリー別の合計</small>'),
        formatYen(p.used),
        p.budget === null ? '—' : `${percentText(p.ratio)}${p.level === 'over' ? '<small>予算超過</small>' : p.level === 'warn' ? '<small>残りわずか</small>' : ''}`,
      ]),
    });
    const detail = state.type === 'month' ? monthBudgetHTML(allPoints[allPoints.length - 1]) : '';
    return `
      <section aria-labelledby="an-budget">
        ${head}
        ${detail}
        ${chartCardHTML({ id: 'budget', label: '予算と使った金額', table, extra: '<p class="chart-title">月ごとの予算と使った金額</p>' })}
        <p class="list-caption">予算の画面と同じ計算です（実績だけ。まだ実績にしていない予定は含みません）。グラフは予算を決めた最初の月からです。月間予算がない月は、カテゴリー別予算の合計と、そのカテゴリーの支出で比べます。${
          state.type === 'year' ? '予算は月ごとの設定なので、年別では選んだ年の月ごとに表示します（カテゴリーごとの使用状況は「月別」で見られます）。' : ''
        }</p>
      </section>`;
  }

  /** 月別のとき：選んだ月の月間予算・カテゴリー別予算 */
  function monthBudgetHTML(point) {
    const report = point.report;
    if (!report.hasAny) return `<p class="empty-day card">${escapeHTML(formatMonthLabel(point.key))}の予算はありません</p>`;
    const t = report.total;
    const totalHTML = t
      ? `
        <div class="card summary-card budget-card" aria-label="月間予算">
          <div class="budget-head">
            <p class="summary-title">${escapeHTML(formatMonthLabel(point.key))}の月間予算</p>
            ${budgetBadgeHTML(t)}
          </div>
          <p class="budget-big ${t.level === 'over' ? 'is-over' : t.level === 'warn' ? 'is-warn' : ''}">${escapeHTML(remainingText(t))}</p>
          ${budgetBarHTML(t, '月間予算')}
          <div class="budget-nums"><span>使った金額 ${formatYen(t.used)}（${percentText(t.ratio)}）</span><span>予算 ${formatYen(t.budget)}</span></div>
        </div>`
      : '';
    const categoryHTML = report.categories.length
      ? `
        <h3 class="group-heading">カテゴリー別予算</h3>
        <ul class="list card budget-list">
          ${report.categories
            .map(
              (c) => `
            <li class="budget-row" data-level="${c.level}">
              ${categoryIcon(c.category)}
              <div class="budget-row-main">
                <div class="budget-row-top">
                  <span class="row-title">${escapeHTML(c.category.name)}</span>
                  <span class="budget-row-amount">${formatYen(c.used)} <small>/ ${formatYen(c.budget)}</small></span>
                </div>
                ${budgetBarHTML(c, c.category.name)}
                <div class="budget-row-bottom">
                  <span class="budget-state" data-level="${c.level}">${c.level === 'warn' ? '残りわずか・' : ''}${escapeHTML(remainingText(c))}</span>
                  <span>${percentText(c.ratio)}</span>
                </div>
              </div>
            </li>`,
            )
            .join('')}
        </ul>`
      : '';
    return `${totalHTML}${categoryHTML}`;
  }

  // ---------- 6. 貯金目標の達成率 ----------
  function goalSection() {
    const head = `<div class="section-head"><h2 id="an-goal">貯金目標の達成率</h2></div>`;
    const date = periodEndDate(state.type, state.key, today);
    const goals = goalsAt(data, date);
    if (!goals.length) {
      return `
        <section aria-labelledby="an-goal">
          ${head}
          ${emptyState({ icon: '🐷', title: '貯金目標はありません', message: '目標金額と、貯金として数える口座を決めると、達成率が表示されます。', action: { href: '#/goal/new', label: '貯金目標を追加する' } })}
        </section>`;
    }
    const asOf = date === today ? '今日' : `${periodLabel(state.type, state.key)}末`;
    return `
      <section aria-labelledby="an-goal">
        ${head}
        <ul class="list card goal-list">
          ${goals
            .map(
              (g) => `
            <li>
              <a class="row goal-row" href="#/goal/${encodeURIComponent(g.goal.id)}">
                <span class="row-main">
                  <span class="goal-row-top">
                    <span class="row-title">${escapeHTML(g.goal.name)}</span>
                    <span class="goal-rate ${g.achieved ? 'is-done' : ''}">${percentText(g.rate)}</span>
                  </span>
                  ${goalBarHTML(g, g.goal.name)}
                  <span class="row-sub">${formatYen(g.amount)} / ${formatYen(g.goal.target)}${g.achieved ? '・🎉 達成' : ''}</span>
                </span>
              </a>
            </li>`,
            )
            .join('')}
        </ul>
        <p class="list-caption">${escapeHTML(asOf)}の時点の貯金額です（予算・貯金目標の画面と同じ計算。今の目標金額・口座の設定で計算しています）。${goals.some((g) => g.goal.countBy === 'split') ? '「分けた金額で数える」目標は、その時点までに分けた金額です。' : ''}</p>
      </section>`;
  }

  // ---------- 7. 比較 ----------
  function comparisonSection() {
    const { columns, categoryIds } = comparison(data, state.type, state.key, today);
    const [current, ...others] = columns;
    const roleName = { prev: prevName(state.type), lastYear: '前年同月' };
    const headCell = (c) =>
      c.role === 'current'
        ? `${escapeHTML(periodLabel(state.type, c.key))}<small>選んだ${state.type === 'year' ? '年' : '月'}</small>`
        : `${roleName[c.role]}<small>${escapeHTML(periodLabel(state.type, c.key))}</small>`;
    // 比べる期間の欄には、その期間の金額と「差（選んだ期間 − その期間）」を出す
    const row = (label, valueOf, { sign = false } = {}) => {
      const cur = valueOf(current);
      return [
        label,
        cur === null ? '<span class="is-muted">—</span>' : formatYen(cur, { sign }),
        ...others.map((c) => {
          const v = valueOf(c);
          if (v === null) return '<span class="is-muted">—</span>';
          return `${formatYen(v, { sign })}${cur === null ? '' : `<small>差 ${diffText(cur - v)}</small>`}`;
        }),
      ];
    };
    const hasRefund = columns.some((c) => c.cashflow.refund > 0);
    const rows = [
      row('収入', (c) => c.cashflow.income),
      ...(hasRefund ? [row('返金・立替金回収', (c) => c.cashflow.refund)] : []),
      row('支出', (c) => c.cashflow.expense),
      row('収支', (c) => c.cashflow.balance, { sign: true }),
      row(`総資産（${state.type === 'year' ? '年末' : '月末'}）`, (c) => c.totalAssets),
    ];
    const categoryRows = categoryIds.map((id) => {
      const category = findCategoryName(id);
      return row(`<span class="cmp-cat">${escapeHTML(category)}</span>`, (c) => c.categories.get(id) || 0);
    });
    return `
      <section aria-labelledby="an-compare">
        <div class="section-head"><h2 id="an-compare">比較</h2></div>
        <div class="card compare-card">
          <div class="table-scroll">
            <table class="data-table compare-table">
              <caption class="visually-hidden">${escapeHTML(periodLabel(state.type, state.key))}と${state.type === 'year' ? '前年' : '前月・前年同月'}の比較</caption>
              <thead><tr><th scope="col">項目</th>${columns.map((c) => `<th scope="col">${headCell(c)}</th>`).join('')}</tr></thead>
              <tbody>
                ${rows.map((r) => `<tr><th scope="row">${r[0]}</th>${r.slice(1).map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')}
                ${
                  categoryRows.length
                    ? `<tr class="compare-group"><th scope="rowgroup" colspan="${columns.length + 1}">支出のカテゴリー</th></tr>
                       ${categoryRows.map((r) => `<tr><th scope="row">${r[0]}</th>${r.slice(1).map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')}`
                    : ''
                }
              </tbody>
            </table>
          </div>
        </div>
        <p class="list-caption">「差」は、選んだ${state.type === 'year' ? '年' : '月'} − 比べる${state.type === 'year' ? '年' : '月'} です（プラスなら選んだ${state.type === 'year' ? '年' : '月'}のほうが多い）。総資産の「—」は、残高を記録する前の期間です。</p>
      </section>`;
  }

  update();

  // Chart.js は、画面を表示したあとに読み込む（読み込み中も、表と数字は見られる）
  return () => {
    shown = true;
    future?.loadChart();
    loadChartLibrary().then((library) => {
      if (!alive) return;
      Chart = library;
      chartState = library ? 'ready' : 'failed';
      drawCharts();
    });
  };
}

/* ---------------- 小さな部品 ---------------- */

/** URL から最初の期間を決める（データのある範囲・今月までに収める）。future：「これから」を表示する */
function initialState(params, data, today) {
  const type = params[0] === 'year' ? 'year' : 'month';
  const raw = params[1];
  const valid = type === 'year' ? isValidYearKey(raw) : isValidMonthKey(raw);
  const key = valid ? raw : currentKey(type, today);
  return { type, key: clampKey(type, key, data, today), future: params[0] === 'future' };
}

/** 選べる範囲に収める */
function clampKey(type, key, data, today) {
  const { first, last } = periodLimits(type, data, today);
  if (key > last) return last;
  if (key < first) return first;
  return key;
}

/** 月別 ⇔ 年別 を切り替えたときの期間 */
function convertKey(fromType, toType, key, data, today) {
  if (fromType === toType) return key;
  if (toType === 'year') return clampKey('year', key.slice(0, 4), data, today);
  // 年 → 月：今年なら今月、それ以外はその年の12月
  const month = key === today.slice(0, 4) ? today.slice(0, 7) : `${key}-12`;
  return clampKey('month', month, data, today);
}

/** グラフの横軸の文字（月別：「1月」、1月と最初の月には年も。年別：「2026年」） */
function axisLabels(type, keys) {
  if (type === 'year') return keys.map((k) => `${k}年`);
  return keys.map((k, i) => {
    const [y, m] = k.split('-').map(Number);
    return i === 0 || m === 1 ? [`${m}月`, `${y}年`] : `${m}月`;
  });
}

/** 数値の表（「数値を表で見る」を押すと開く） */
function tableHTML({ head, rows }) {
  return `
    <details class="chart-table">
      <summary>数値を表で見る</summary>
      <div class="table-scroll">
        <table class="data-table">
          <thead><tr>${head.map((h, i) => `<th scope="col"${i ? '' : ' class="is-left"'}>${escapeHTML(h)}</th>`).join('')}</tr></thead>
          <tbody>${rows.map((r) => `<tr><th scope="row">${r[0]}</th>${r.slice(1).map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody>
        </table>
      </div>
    </details>`;
}

/** カテゴリーの名前（見つからないカテゴリーは、ほかの画面と同じく「未分類」） */
function findCategoryName(id) {
  return findCategory(id)?.name || DELETED_CATEGORY.name;
}
