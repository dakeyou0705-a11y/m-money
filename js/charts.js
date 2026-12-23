// =============================================================
// charts.js : Chart.js（グラフを描く部品）の読み込みと、共通の見た目【STEP 9-2】
//
// ・Chart.js は vendor/chartjs/ に置いたファイルを読み込みます（外部には通信しません）。
// ・グラフの画面を開いたときに、初めて読み込みます（ほかの画面は今までどおりの速さ）。
//   ホームの小さなグラフは、一番下のカードの近くまで来たときに読み込みます【STEP 11-1】。
// ・読み込めなかったときは null を返します（画面は数値の表だけで表示します）。
// ・色は css/style.css の --chart-* を使います（ライト・ダークで別の色。色覚の違いがあっても
//   見分けやすい組み合わせを確認済み）。凡例と「数値を表で見る」があるので、色だけに頼りません。
// =============================================================

import { formatYen } from './utils.js';

const CHART_SRC = 'vendor/chartjs/chart.umd.min.js';
const LOAD_TIMEOUT = 15000; // 15秒たっても読み込めなければ、あきらめて表だけにする

let loading = null;

/** Chart.js を読み込む（2回目からは読み込み済みのものを使う） */
export function loadChartLibrary() {
  if (window.Chart) return Promise.resolve(window.Chart);
  if (loading) return loading;
  loading = new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = CHART_SRC;
    script.async = true;
    const timer = setTimeout(() => finish(null), LOAD_TIMEOUT);
    function finish(value) {
      clearTimeout(timer);
      if (!value) loading = null; // 失敗したときは、次に画面を開いたときにもう一度試す
      resolve(value);
    }
    script.onload = () => finish(window.Chart || null);
    script.onerror = () => {
      script.remove();
      finish(null);
    };
    document.head.appendChild(script);
  });
  return loading;
}

/** 今の色（ライト・ダーク）を CSS から読み取る */
export function chartTheme() {
  const style = getComputedStyle(document.documentElement);
  const get = (name) => style.getPropertyValue(name).trim();
  return {
    blue: get('--chart-blue'),
    orange: get('--chart-orange'),
    aqua: get('--chart-aqua'),
    yellow: get('--chart-yellow'),
    text: get('--text'),
    text2: get('--text-2'),
    grid: get('--chart-grid'),
    axis: get('--chart-axis'),
    surface: get('--card'),
    font: get('--font'),
  };
}

/** 軸の金額を短く（¥1.2万 ／ ¥350万 ／ ¥1.5億） */
export function compactYen(value) {
  const n = Number(value) || 0;
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  const short = (x) => String(Math.round(x * 10) / 10);
  if (abs >= 1e8) return `${sign}¥${short(abs / 1e8)}億`;
  if (abs >= 1e4) return `${sign}¥${short(abs / 1e4)}万`;
  return `${sign}¥${Math.round(abs).toLocaleString('ja-JP')}`;
}

/**
 * 棒・折れ線のグラフの共通設定
 * titles：ツールチップの見出し（例：「2026年12月」）。ラベルが短いときの補足用
 */
export function baseOptions(theme, { titles = [], stacked = false } = {}) {
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? false : { duration: 300 },
    interaction: { mode: 'index', intersect: false },
    layout: { padding: { top: 4, right: 4 } },
    plugins: {
      legend: {
        position: 'top',
        align: 'start',
        // 凡例は、系列を渡した順に並べる（線を棒の上に描くための order とは別にする）
        labels: { color: theme.text2, boxWidth: 10, boxHeight: 10, usePointStyle: true, pointStyle: 'rectRounded', padding: 12, font: { family: theme.font, size: 12 }, sort: (a, b) => a.datasetIndex - b.datasetIndex },
      },
      tooltip: {
        backgroundColor: theme.surface,
        titleColor: theme.text,
        bodyColor: theme.text,
        borderColor: theme.axis,
        borderWidth: 1,
        padding: 10,
        usePointStyle: true,
        itemSort: (a, b) => a.datasetIndex - b.datasetIndex,
        titleFont: { family: theme.font, weight: '600' },
        bodyFont: { family: theme.font },
        callbacks: {
          title: (items) => (items.length ? titles[items[0].dataIndex] || items[0].label : ''),
          label: (item) => `${item.dataset.label}：${item.raw === null || item.raw === undefined ? '記録なし' : formatYen(item.raw)}`,
        },
      },
    },
    scales: {
      x: {
        stacked,
        grid: { display: false },
        border: { color: theme.axis },
        ticks: { color: theme.text2, font: { family: theme.font, size: 11 }, maxRotation: 0, autoSkipPadding: 6 },
      },
      y: {
        stacked,
        grid: { color: theme.grid },
        border: { display: false },
        ticks: { color: theme.text2, font: { family: theme.font, size: 11 }, callback: (value) => compactYen(value), maxTicksLimit: 6 },
      },
    },
  };
}

/** 棒グラフの1系列 */
export function barDataset(label, data, color) {
  return {
    type: 'bar',
    label,
    data,
    backgroundColor: color,
    hoverBackgroundColor: color,
    borderWidth: 0,
    borderRadius: 4, // 先の角だけ丸くする（根元は borderSkipped で角を付けない）
    borderSkipped: 'start',
    categoryPercentage: 0.72,
    barPercentage: 0.88,
    order: 2,
  };
}

/** 折れ線の1系列（null の期間は線を切る） */
export function lineDataset(label, data, color, theme, { width = 2, dashed = false } = {}) {
  return {
    type: 'line',
    label,
    data,
    borderColor: color,
    backgroundColor: color,
    borderWidth: width,
    // 見込み（dashed）：点線と、中が白い点で「まだ記録ではない」ことを表す【シフトの給料の見込み】
    borderDash: dashed ? [6, 4] : [],
    pointRadius: dashed ? 4 : 3,
    pointHoverRadius: 5,
    pointBackgroundColor: dashed ? theme.surface : color,
    pointBorderColor: dashed ? color : theme.surface, // 点のまわりに背景色の細いふち
    pointBorderWidth: dashed ? 2 : 1.5,
    spanGaps: false,
    tension: 0,
    order: 1,
    forecast: dashed, // ツールチップで、見込みの線だけを選ぶための目印
  };
}
