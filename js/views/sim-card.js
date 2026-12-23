// =============================================================
// sim-card.js : 「これからの貯金額」の表示の部品【STEP 11-1】
//
// 次の3つの画面で、同じ部品・同じ計算（../simulation.js）を使います（金額が画面ごとに違わないように）。
//   ・グラフ・分析の「これから」（#/analysis/future）… グラフ・目標の文章
//   ・グラフ・分析の「月別」「年別」（#/analysis）   … 「これからの貯金額」の欄（グラフ・表・目標に届く月）
//   ・ホーム                                         … 一番下のカード（最後の月末の見込み額と、小さなグラフ）
//
// ・ここにあるのは表示だけです。データは何も変えず、何も保存しません。
// =============================================================

import { baseOptions, chartTheme, lineDataset, loadChartLibrary } from '../charts.js';
import { loadSimulationData, simulate } from '../simulation.js';
import { escapeHTML, formatMonthLabel, formatYen, todayString } from '../utils.js';

/* ---------------- 小さな部品 ---------------- */

/** 差の文字（+¥2,000 ／ -¥1,000 ／ ±¥0） */
export const diffText = (n) => (n === 0 ? '±¥0' : formatYen(n, { sign: true }));
export const toneOf = (n) => (n > 0 ? 'is-income' : n < 0 ? 'is-expense' : '');

/** 横軸の月（最初と1月には年も付ける） */
function axisLabels(keys) {
  return keys.map((k, i) => {
    const [y, m] = k.split('-').map(Number);
    return i === 0 || m === 1 ? [`${m}月末`, `${y}年`] : `${m}月末`;
  });
}

/** 貯金額がマイナスになる、最初の月（なければ undefined） */
const negativeMonth = (sim) => sim.months.find((m) => m.savings < 0);

export function negativeAlertHTML(sim) {
  const negative = negativeMonth(sim);
  return negative ? `<p class="sim-alert">⚠️ ${escapeHTML(formatMonthLabel(negative.key))}末に、貯金額がマイナスになる見込みです。</p>` : '';
}

/** 貯金目標1つ分の見込み */
export function goalHTML(outlook, index, goals) {
  const { goal, reached, fell, shortage, sameBase, split, monthly, remaining } = outlook;
  const deadline = goal.deadline ? goal.deadline.slice(0, 7) : null;
  let text;
  if (reached === 'now') text = fell ? '今は届いています' : '目標の金額に届いています';
  else if (reached) {
    text = `${split ? `毎月${formatYen(monthly)}ずつで、` : ''}<strong>${escapeHTML(formatMonthLabel(reached))}末</strong>に届く見込み`;
    if (deadline) text += reached <= deadline ? '（期限に間に合います）' : `（期限の${escapeHTML(formatMonthLabel(deadline))}には間に合いません）`;
  } else if (split) {
    // 分けた金額で数える目標【STEP 11-2】
    text = monthly
      ? `毎月${formatYen(monthly)}ずつでは、50年以内に届きません（あと <strong>${formatYen(remaining)}</strong>）`
      : `あと <strong>${formatYen(remaining)}</strong>（<a href="#/goal/${encodeURIComponent(goal.id)}/edit">毎月貯める額</a>を決めると、届く月が分かります）`;
  } else text = `この期間では届きません（あと <strong>${formatYen(shortage)}</strong>）`;
  if (fell) text += `が、<strong>${escapeHTML(formatMonthLabel(fell))}末</strong>に目標を下回る見込みです`;
  // 目標の口座が、貯金額の全部ではないとき：計算のしかたを最後の目標の下に1回だけ書く
  // （分けた金額で数える目標は計算のしかたが違うので、口座で数える目標だけの説明と分かるように書く）
  const byAccounts = goals.filter((g) => !g.split);
  const needsNote = index === goals.length - 1 && byAccounts.some((g) => !g.sameBase && g.reached !== 'now');
  const noteTarget = byAccounts.length < goals.length ? '口座の残高で数える目標' : '目標';
  return `
    <p class="sim-goal">🎯 <a href="#/goal/${encodeURIComponent(goal.id)}">${escapeHTML(goal.name)}</a>（${formatYen(goal.target)}）：${text}</p>
    ${needsNote && !(goals.length === 1 && sameBase) ? `<p class="forecast-note">${noteTarget}は、これからの増減がすべてその目標の口座に入るものとして計算しています。</p>` : ''}`;
}

/** 貯金を目標ごとに分けているとき：分ける金額が、貯金額や増える見込みより多いときのお知らせ【STEP 11-2】 */
export function splitNoteHTML(sim) {
  const s = sim.split;
  if (!s) return '';
  const notes = [
    s.over ? `分けた合計が、今の貯金額より <strong>${formatYen(s.over)}</strong> 多くなっています。` : '',
    s.tooMuch ? `毎月貯める額の合計（${formatYen(s.monthlyTotal)}）が、貯金の増える見込み（月平均 ${diffText(s.average)}）より多いです。` : '',
    !s.over && s.shortMonth ? `このままだと、<strong>${escapeHTML(formatMonthLabel(s.shortMonth))}末</strong>に、分ける金額の合計が貯金額を超える見込みです。` : '',
  ].filter(Boolean);
  return notes.length ? `<p class="split-alert">⚠️ ${notes.join('')}<a href="#/split">分け方を見直す</a></p>` : '';
}

/* ---------------- グラフ ---------------- */

/** グラフに引く目標の線（まだ届いていない、いちばん上の目標。離れすぎて貯金額の線がつぶれるときは引かない） */
function goalLine(sim) {
  const top = Math.max(sim.start, ...sim.months.map((m) => m.savings), 1);
  const found = sim.goals.find((g) => g.line !== null && g.reached !== 'now');
  if (!found || found.line > top * 2) return null;
  return { line: found.line, label: found.sameBase ? `目標（${found.goal.name}）` : `「${found.goal.name}」に届く金額` };
}

/**
 * これからの貯金額のグラフ（Chart.js に渡す設定）
 * small：ホームの小さなグラフ（目標の線・凡例を出さない）
 */
export function simChartConfig(sim, theme, { small = false } = {}) {
  const labels = ['今日', ...axisLabels(sim.months.map((m) => m.key))];
  const titles = ['今日', ...sim.months.map((m) => `${formatMonthLabel(m.key)}末（見込み）`)];
  const datasets = [lineDataset('貯金額', [sim.start, ...sim.months.map((m) => m.savings)], theme.blue, theme, { width: 3 })];
  const options = baseOptions(theme, { titles });
  const target = small ? null : goalLine(sim);
  if (target) {
    datasets.push({ ...lineDataset(target.label, labels.map(() => target.line), theme.orange, theme), pointRadius: 0, pointHoverRadius: 0 });
  } else options.plugins.legend.display = false; // 線が1本だけなら、凡例はいらない
  if (small) options.scales.y.ticks.maxTicksLimit = 4;
  return { data: { labels, datasets }, options };
}

/* ---------------- グラフ・分析の画面の欄 ---------------- */

/** 計算に入れるものが何もないか（残高の記録も、これから動くお金もない） */
const isEmptySim = (sim) => !sim.recorded && !sim.months.some((m) => m.items.length);

/** これからの貯金額を計算する。戻り値：{ data, sim }（計算できないときは null。ほかの部分の表示を止めないため） */
export async function loadSimWithData(today = todayString()) {
  try {
    const data = await loadSimulationData();
    return { data, sim: simulate(data, today) };
  } catch (error) {
    console.error(error);
    return null;
  }
}

/** 計算した結果だけ（ホームで使う） */
export const loadSim = async (today) => (await loadSimWithData(today))?.sim || null;

/** 計算の条件についての注意（生活費が入っていない・お試し入力が入っている・残高の記録がない） */
function conditionNotes(sim) {
  return [
    sim.recorded ? '' : '今の残高がまだ記録されていないので、¥0 から計算しています。',
    sim.livingCost ? '' : '毎月の生活費が入っていないので、実際より多く見えます。',
    sim.trialTotal ? `お試し入力の分（${diffText(sim.trialTotal)}）も入っています。` : '',
  ].filter(Boolean);
}

/**
 * グラフ・分析の「月別」「年別」：「これからの貯金額」の中身（見出しの下）
 * chartHTML(table) … グラフの入れ物を作る関数（グラフ・分析の画面のものを使う）
 */
export function analysisSimHTML(sim, { chartHTML, tableHTML }) {
  if (!sim) return '<p class="empty-day card">計算できませんでした。ページを再読み込みして、もう一度お試しください。</p>';
  if (isEmptySim(sim)) {
    return `
      <div class="card notice-card">
        <p class="notice-title">これから動くお金がまだありません</p>
        <p class="notice-text">残高・シフト・予定・定期設定を登録するか、「これから」で「お試し入力」をすると、これからの貯金額が表示されます。</p>
        <a class="btn btn-secondary btn-small" href="#/analysis/future">「これから」を開く</a>
      </div>`;
  }
  const notes = conditionNotes(sim);
  const table = tableHTML({
    head: ['月末', '貯金額', '増減'],
    rows: [
      ['今日', formatYen(sim.start), '<span class="is-muted">—</span>'],
      ...sim.months.map((m) => [
        escapeHTML(formatMonthLabel(m.key)),
        `<span class="${m.savings < 0 ? 'is-expense' : ''}">${formatYen(m.savings)}</span>`,
        `<span class="${toneOf(m.change)}">${diffText(m.change)}</span>`,
      ]),
    ],
  });
  return `
    <div class="summary-strip card is-two" aria-label="これからの貯金額">
      <div><span class="stat-label">今の貯金額</span><span class="stat-value small">${formatYen(sim.start)}</span></div>
      <div><span class="stat-label">${escapeHTML(formatMonthLabel(sim.end))}末（見込み）</span><span class="stat-value small ${sim.total < 0 ? 'is-expense' : ''}">${formatYen(sim.total)}</span></div>
    </div>
    ${chartHTML(table)}
    ${sim.goals.length || negativeMonth(sim) ? `<div class="card sim-outlook">${sim.goals.map(goalHTML).join('')}${splitNoteHTML(sim)}${negativeAlertHTML(sim)}</div>` : ''}
    <p class="list-caption">いつも今日から先の見込みです（上で選んだ期間では変わりません）。貯金額 ＝ 現金・銀行・電子マネーなどの残高の合計で、投資は含みません。${notes.join('')}お試し入力・生活費・いつまで計算するかは、<a href="#/analysis/future">「これから」</a>で変えられます。</p>`;
}

/* ---------------- ホームの一番下のカード ---------------- */

export function homeSimCardHTML(sim) {
  // 計算できないとき・何も登録していないときは、入口のリンクだけ
  if (!sim || isEmptySim(sim)) return '<p class="budget-setup-link"><a href="#/analysis/future">🔮 これからの貯金額を見る</a></p>';
  const notes = conditionNotes(sim);
  return `
    <section class="card summary-card sim-home-card" aria-label="これからの貯金額">
      <a class="sim-home-top" href="#/analysis/future">
        <span class="budget-head">
          <span class="summary-title">これからの貯金額</span>
          <span class="forecast-date">見込み</span>
        </span>
        <span class="sim-home-when">${escapeHTML(formatMonthLabel(sim.end))}末の貯金額</span>
        <span class="budget-big ${sim.total < 0 ? 'is-over' : ''}">${formatYen(sim.total)}<small>今日から ${diffText(sim.total - sim.start)}</small></span>
      </a>
      <div class="chart-box is-small" data-role="sim-chart">
        <canvas role="img" aria-label="${escapeHTML(`これからの貯金額のグラフ。今日 ${formatYen(sim.start)}、${formatMonthLabel(sim.end)}末の見込み ${formatYen(sim.total)}`)}"></canvas>
      </div>
      ${negativeAlertHTML(sim)}
      ${notes.length ? `<p class="forecast-note">${notes.join('')}</p>` : ''}
      <a class="card-footer-link" href="#/analysis/future">表・内訳を見る<span aria-hidden="true">›</span></a>
    </section>`;
}

/**
 * ホームの小さなグラフを描く（画面を表示したあとに呼ぶ）
 * グラフの部品は、カードが見える近くまで来たときに初めて読み込む（ホームを開く速さを変えないため）
 */
export function mountHomeSimChart(root, sim, ctx) {
  const box = root.querySelector('[data-role="sim-chart"]');
  if (!box || !sim) return;
  let chart = null;
  let Chart = null;
  let alive = true;

  function draw() {
    if (!Chart || !alive) return;
    chart?.destroy();
    const theme = chartTheme();
    Chart.defaults.font.family = theme.font;
    chart = new Chart(box.querySelector('canvas'), simChartConfig(sim, theme, { small: true }));
  }

  async function start() {
    const library = await loadChartLibrary();
    if (!alive) return;
    Chart = library;
    if (Chart) draw();
    else box.hidden = true; // 読み込めなかったときは、金額だけを表示する
  }

  const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
  darkQuery.addEventListener('change', draw);
  let observer = null;
  if ('IntersectionObserver' in window) {
    observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        observer.disconnect();
        start();
      },
      { rootMargin: '300px 0px' },
    );
    observer.observe(box);
  } else start();

  ctx.onLeave(() => {
    alive = false;
    observer?.disconnect();
    darkQuery.removeEventListener('change', draw);
    chart?.destroy();
  });
}
