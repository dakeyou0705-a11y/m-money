// =============================================================
// budget.js : 予算・貯金目標の画面【STEP 8】  #/budget[/2026-12]
//
// ・上の ‹ › で月を切り替えて、その月の予算と使った金額を表示します。
//   - 月間予算（支出全体）とカテゴリー別予算（大カテゴリー）。どちらか一方だけでも使えます
//   - 使った金額は、家計簿の「支出」と同じ計算です（振替・カードの引き落とし・投資は含めません。返金は引きません）
//   - 80%以上でオレンジ「残りわずか」、100%を超えたら赤で「¥〇〇 超過」
//   - まだ実績にしていない支出の予定は、「予定も含めた見込み」として参考に表示します（使った金額には含めません）
// ・その下に、貯金目標の一覧（今日時点の貯金額・達成率）を表示します。
// ・この画面は見るだけです。お金は動かしません。
//
// ホームの「今月の予算」「貯金目標」のカードも、このファイルで作ります。
// 【STEP 11-2】貯金を目標ごとに分けているときは「まだ分けていないお金」も表示します。ホームには目標を3つまで並べます。
// =============================================================

import { budgetStatus, computeBudgetReport } from '../budgets.js';
import { splitSummary } from '../goalmoney.js';
import { getGoals, goalProgress, saveGoalOrder } from '../goals.js';
import { computeAssets } from '../balances.js';
import { getAccounts, getHoldings, listAllSnapshots } from '../assets.js';
import { listPlansInRange } from '../plans.js';
import { listAllTransactions, listTransactionsInMonth } from '../transactions.js';
import { showToast } from '../ui.js';
import { currentMonthKey, dayOfMonth, escapeHTML, formatDateLabel, formatMonthLabel, formatYen, isValidMonthKey, shiftMonth, todayString } from '../utils.js';
import { ICONS, categoryIcon, detailNavHTML } from './components.js';

/* =============================================================
 * 表示の部品（ホームでも使う）
 * ============================================================= */

const percentText = (ratio) => `${Math.floor(Math.max(0, ratio) * 100)}%`;

/**
 * 予算の棒グラフ
 * 濃い部分が使った金額、薄い部分が「予定も含めた見込み」
 */
export function budgetBarHTML(status, label) {
  const used = Math.min(100, Math.max(0, status.ratio * 100));
  const forecast = status.budget > 0 ? Math.min(100, Math.max(0, (status.forecast / status.budget) * 100)) : 0;
  return `
    <div class="budget-bar" data-level="${status.level}" role="img" aria-label="${escapeHTML(`${label}：予算の${percentText(status.ratio)}を使用`)}">
      ${status.planned > 0 ? `<span class="budget-bar-planned" style="width:${forecast.toFixed(1)}%"></span>` : ''}
      <span class="budget-bar-used" style="width:${used.toFixed(1)}%"></span>
    </div>`;
}

/** 残り・超過の文字（「残り ¥12,000」／「¥3,000 超過」） */
export function remainingText(status) {
  return status.remaining < 0 ? `${formatYen(-status.remaining)} 超過` : `残り ${formatYen(status.remaining)}`;
}

/** 状態の札（残りわずか・超過） */
export function budgetBadgeHTML(status) {
  if (status.level === 'over') return '<span class="badge tone-red">予算超過</span>';
  if (status.level === 'warn') return '<span class="badge tone-orange">残りわずか</span>';
  return '';
}

/** 予定も含めた見込みの1行 */
function forecastHTML(status) {
  if (!(status.planned > 0)) return '';
  const rest = status.forecastRemaining < 0 ? `${formatYen(-status.forecastRemaining)} 超過の見込み` : `残り ${formatYen(status.forecastRemaining)}`;
  return `<p class="budget-forecast">予定も含めた見込み <strong>${formatYen(status.forecast)}</strong>（未実績の予定 ${formatYen(status.planned)}・${rest}）</p>`;
}

/** 貯金目標の棒グラフ */
export function goalBarHTML(progress, label) {
  const width = Math.min(100, Math.max(0, progress.rate * 100));
  return `
    <div class="budget-bar goal-bar" data-level="${progress.achieved ? 'done' : 'goal'}" role="img" aria-label="${escapeHTML(`${label}：達成率${percentText(progress.rate)}`)}">
      <span class="budget-bar-used" style="width:${width.toFixed(1)}%"></span>
    </div>`;
}

/** 期限の文字（「2027年3月31日まで・あと4か月」「期限を過ぎています」） */
export function deadlineText(goal, progress) {
  if (!goal.deadline) return '期限なし';
  const date = formatDateLabel(goal.deadline, { withYear: true });
  if (progress.achieved) return `${date}まで`;
  if (progress.overdue) return `${date}まで（期限を過ぎています）`;
  return `${date}まで・あと${progress.monthsLeft}か月（今月を含む）`;
}

/** ホーム：今月の予算のカード */
export function homeBudgetCardHTML(report) {
  const monthLabel = formatMonthLabel(report.monthKey);
  const overNames = report.categories.filter((c) => c.level === 'over').map((c) => c.category.name);
  let main;
  if (report.total) {
    const t = report.total;
    main = `
      <p class="budget-big ${t.level === 'over' ? 'is-over' : ''}">${escapeHTML(remainingText(t))}</p>
      ${budgetBarHTML(t, '月間予算')}
      <div class="budget-nums"><span>使った金額 ${formatYen(t.used)}</span><span>予算 ${formatYen(t.budget)}</span></div>`;
  } else {
    // 月間予算がないときは、予算を決めたカテゴリーの合計で表示する
    const budget = report.categoryBudgetSum;
    const used = report.categories.reduce((sum, c) => sum + c.used, 0);
    const status = budgetStatus(budget, used);
    main = `
      <p class="budget-big ${status.level === 'over' ? 'is-over' : ''}">${escapeHTML(remainingText(status))}</p>
      ${budgetBarHTML(status, 'カテゴリー別予算の合計')}
      <div class="budget-nums"><span>使った金額 ${formatYen(used)}</span><span>カテゴリー別予算の合計 ${formatYen(budget)}</span></div>`;
  }
  return `
    <section class="card summary-card budget-home-card" aria-label="${escapeHTML(monthLabel)}の予算">
      <div class="budget-head">
        <p class="summary-title">${escapeHTML(monthLabel)}の予算</p>
        ${report.total ? budgetBadgeHTML(report.total) : ''}
      </div>
      ${main}
      ${
        overNames.length
          ? `<p class="budget-alert is-over">予算を超えたカテゴリー ${overNames.length}件：${escapeHTML(overNames.join('、'))}</p>`
          : report.warnCount
            ? `<p class="budget-alert is-warn">残りわずかのカテゴリー ${report.warnCount}件</p>`
            : ''
      }
      <a class="card-footer-link" href="#/budget">予算・貯金目標を見る<span aria-hidden="true">›</span></a>
    </section>`;
}

/** ホームに並べる目標の数【STEP 11-2】 */
export const HOME_GOAL_COUNT = 3;

/** まだ分けていないお金の1行（目標ごとに分けていないときは何も出さない）【STEP 11-2】 */
function freeMoneyHTML(split) {
  if (!split) return '';
  return `
    <a class="split-line" href="#/split"><span>まだ分けていないお金</span><strong>${formatYen(split.free)}<span aria-hidden="true"> ›</span></strong></a>
    ${split.over ? `<p class="split-alert">⚠️ 分けた合計が、今の貯金額より <strong>${formatYen(split.over)}</strong> 多くなっています。</p>` : ''}`;
}

/**
 * ホーム：貯金目標のカード
 * entries：上から3つまでの [{ goal, progress }]、count：目標の数、split：分けた金額のまとめ（goalmoney.js の splitSummary）
 */
export function homeGoalCardHTML(entries, count, split = null) {
  if (entries.length > 1) return homeGoalListHTML(entries, count, split);
  const [{ goal, progress }] = entries;
  return `
    <section class="card summary-card goal-home-card" aria-label="貯金目標">
      <div class="budget-head">
        <p class="summary-title">貯金目標</p>
        ${progress.achieved ? '<span class="badge tone-green">🎉 達成</span>' : progress.overdue ? '<span class="badge tone-orange">期限切れ</span>' : ''}
      </div>
      <p class="goal-home-name">${escapeHTML(goal.name)}</p>
      <p class="budget-big">${percentText(progress.rate)}<small>達成</small></p>
      ${goalBarHTML(progress, goal.name)}
      <div class="budget-nums"><span>今 ${formatYen(progress.current)}</span><span>目標 ${formatYen(progress.target)}</span></div>
      ${freeMoneyHTML(split)}
      <a class="card-footer-link" href="#/goal/${encodeURIComponent(goal.id)}">目標の詳細を見る<span aria-hidden="true">›</span></a>
    </section>`;
}

/** 目標が2つ以上あるとき：並べて表示する【STEP 11-2】 */
function homeGoalListHTML(entries, count, split) {
  return `
    <section class="card summary-card goal-home-card" aria-label="貯金目標">
      <p class="summary-title">貯金目標</p>
      <ul class="goal-home-list">
        ${entries
          .map(
            ({ goal, progress }) => `
          <li>
            <a href="#/goal/${encodeURIComponent(goal.id)}">
              <span class="goal-row-top"><span class="row-title">${escapeHTML(goal.name)}</span><span class="goal-rate ${progress.achieved ? 'is-done' : ''}">${percentText(progress.rate)}</span></span>
              ${goalBarHTML(progress, goal.name)}
              <span class="budget-nums"><span>今 ${formatYen(progress.current)}${progress.achieved ? '・🎉 達成' : progress.overdue ? '・期限を過ぎています' : ''}</span><span>目標 ${formatYen(progress.target)}</span></span>
            </a>
          </li>`,
          )
          .join('')}
      </ul>
      ${count > entries.length ? `<p class="budget-alert">ほかに${count - entries.length}件の目標があります</p>` : ''}
      ${freeMoneyHTML(split)}
      <a class="card-footer-link" href="#/budget">貯金目標をすべて見る<span aria-hidden="true">›</span></a>
    </section>`;
}

/* =============================================================
 * 予算・貯金目標の画面
 * ============================================================= */

export async function renderBudget(root, ctx) {
  const thisMonth = currentMonthKey();
  const monthKey = isValidMonthKey(ctx.params[0]) ? ctx.params[0] : thisMonth;
  const today = todayString();
  const [monthItems, plans, snapshots, allItems] = await Promise.all([
    listTransactionsInMonth(monthKey),
    listPlansInRange(`${monthKey}-01`, dayOfMonth(monthKey, 31)),
    listAllSnapshots(),
    listAllTransactions(),
  ]);
  // 予定は、その月の日付のものだけ（複数日の予定の重なりは使わない）
  const monthPlans = plans.filter((p) => p.date >= `${monthKey}-01` && p.date <= dayOfMonth(monthKey, 31));
  const report = computeBudgetReport(monthKey, monthItems, monthPlans);
  const assets = computeAssets({ accounts: getAccounts(), holdings: getHoldings(), snapshots, transactions: allItems }, today);
  const split = splitSummary(getGoals(), assets); // 目標ごとに分けた金額のまとめ【STEP 11-2】

  function render() {
    root.innerHTML = `
      ${detailNavHTML({ backLabel: '戻る' })}
      <header class="large-header">
        <h1>予算・貯金目標</h1>
      </header>

      <div class="month-switcher card">
        <a class="icon-btn" href="#/budget/${shiftMonth(monthKey, -1)}" aria-label="前の月へ">${ICONS.chevronLeft}</a>
        <div class="month-center">
          <span class="month-label">${formatMonthLabel(monthKey)}</span>
          ${monthKey !== thisMonth ? `<a class="pill-link" href="#/budget/${thisMonth}">今月へ</a>` : ''}
        </div>
        <a class="icon-btn" href="#/budget/${shiftMonth(monthKey, 1)}" aria-label="次の月へ">${ICONS.chevronRight}</a>
      </div>

      <section aria-labelledby="budget-title">
        <div class="section-head">
          <h2 id="budget-title">予算</h2>
          <a href="#/budget/edit/${monthKey}">${report.hasAny ? '予算を変更' : '予算を設定'}</a>
        </div>
        ${report.hasAny ? budgetSectionHTML(report) : budgetEmptyHTML(monthKey)}
      </section>

      <section aria-labelledby="goal-title">
        <div class="section-head">
          <h2 id="goal-title">貯金目標</h2>
          <a href="#/split">貯金を分ける</a>
        </div>
        ${split ? `<div class="card split-line-card">${freeMoneyHTML(split)}</div>` : ''}
        ${goalListHTML()}
        <p class="list-caption">貯金額は今日時点の金額です（資産の画面と同じ計算）。目標は見るためだけの設定で、お金を動かしたり記録を作ったりはしません。${getGoals().length > HOME_GOAL_COUNT ? `上から${HOME_GOAL_COUNT}つまでの目標がホームに表示されます。` : ''}</p>
      </section>`;
  }

  function goalListHTML() {
    const goals = getGoals();
    return `
      <ul class="list card goal-list">
        ${goals
          .map((g, i) => {
            const progress = goalProgress(g, assets, today);
            const status = progress.achieved ? '🎉 達成' : progress.overdue ? '期限を過ぎています' : g.deadline ? `あと${progress.monthsLeft}か月` : '期限なし';
            return `
              <li class="label-item goal-item" data-id="${escapeHTML(g.id)}">
                <a class="row goal-row" href="#/goal/${encodeURIComponent(g.id)}">
                  <span class="row-main">
                    <span class="goal-row-top">
                      <span class="row-title">${escapeHTML(g.name)}</span>
                      <span class="goal-rate ${progress.achieved ? 'is-done' : ''}">${percentText(progress.rate)}</span>
                    </span>
                    ${goalBarHTML(progress, g.name)}
                    <span class="row-sub">${formatYen(progress.current)} / ${formatYen(g.target)}・${escapeHTML(status)}</span>
                  </span>
                </a>
                ${
                  goals.length > 1
                    ? `<span class="label-order">
                        <button type="button" class="mini-btn" data-move="-1" aria-label="「${escapeHTML(g.name)}」を上へ"${i === 0 ? ' disabled' : ''}>↑</button>
                        <button type="button" class="mini-btn" data-move="1" aria-label="「${escapeHTML(g.name)}」を下へ"${i === goals.length - 1 ? ' disabled' : ''}>↓</button>
                      </span>`
                    : ''
                }
              </li>`;
          })
          .join('')}
        <li><a class="row add-row" href="#/goal/new"><span class="add-plus" aria-hidden="true">＋</span>貯金目標を追加</a></li>
      </ul>`;
  }

  root.addEventListener('click', async (event) => {
    if (event.target.closest('[data-action="back"]')) {
      ctx.goBack('#/menu');
      return;
    }
    const move = event.target.closest('[data-move]');
    if (!move || move.disabled) return;
    const ids = getGoals().map((g) => g.id);
    const index = ids.indexOf(move.closest('[data-id]').dataset.id);
    const to = index + Number(move.dataset.move);
    if (index < 0 || to < 0 || to >= ids.length) return;
    [ids[index], ids[to]] = [ids[to], ids[index]];
    try {
      await saveGoalOrder(ids);
      render();
      const again = root.querySelector(`[data-id="${CSS.escape(ids[to])}"] [data-move="${move.dataset.move}"]`);
      (again && !again.disabled ? again : root.querySelector(`[data-id="${CSS.escape(ids[to])}"] a`))?.focus();
    } catch (error) {
      console.error(error);
      showToast(`並べ替えできませんでした：${error.message}`, { type: 'error' });
    }
  });

  render();
}

/** 予算がまだない月の表示 */
function budgetEmptyHTML(monthKey) {
  return `
    <div class="empty card">
      <div class="empty-icon" aria-hidden="true">🎯</div>
      <p class="empty-title">${escapeHTML(formatMonthLabel(monthKey))}の予算はありません</p>
      <p class="empty-message">1か月の支出全体の予算（月間予算）や、食費などのカテゴリーごとの予算を決めると、使った金額と残りが表示されます。</p>
      <a class="btn btn-primary btn-inline" href="#/budget/edit/${monthKey}">予算を設定する</a>
    </div>`;
}

/** 予算の表示（月間予算・カテゴリー別予算） */
function budgetSectionHTML(report) {
  const t = report.total;
  const totalHTML = t
    ? `
      <section class="card summary-card budget-card" aria-label="月間予算">
        <div class="budget-head">
          <p class="summary-title">月間予算（支出全体）</p>
          ${budgetBadgeHTML(t)}
        </div>
        <p class="budget-big ${t.level === 'over' ? 'is-over' : t.level === 'warn' ? 'is-warn' : ''}">${escapeHTML(remainingText(t))}</p>
        ${budgetBarHTML(t, '月間予算')}
        <div class="budget-nums"><span>使った金額 ${formatYen(t.used)}（${percentText(t.ratio)}）</span><span>予算 ${formatYen(t.budget)}</span></div>
        ${forecastHTML(t)}
      </section>`
    : `
      <div class="card note-card">
        <div class="info-row"><span>月間予算（支出全体）</span><span>なし</span></div>
        <div class="info-row"><span>この月の支出</span><strong>${formatYen(report.spending.expense)}</strong></div>
      </div>`;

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
              ${forecastHTML(c)}
            </div>
          </li>`,
          )
          .join('')}
      </ul>`
    : '';

  const notes = [];
  if (t && report.categories.length && report.categoryBudgetSum > t.budget) {
    notes.push(`<p class="hint is-warning">⚠️ カテゴリー別予算の合計（${formatYen(report.categoryBudgetSum)}）が、月間予算（${formatYen(t.budget)}）を超えています。</p>`);
  }
  if (report.categories.length && report.unbudgetedExpense > 0) {
    notes.push(`<p class="list-caption">予算を決めていないカテゴリーの支出：${formatYen(report.unbudgetedExpense)}${t ? '（月間予算の「使った金額」には含めています）' : ''}</p>`);
  }
  return `
    ${totalHTML}
    ${categoryHTML}
    ${notes.join('')}
    <p class="list-caption">使った金額は、家計簿の支出と同じ計算です（クレジットカードは使った日の月に数えます。振替・カードの引き落とし・投資は含めず、返金・立替金の回収も引きません）。予算を変えると、その月から先の予算が変わります（前の月は変わりません）。</p>`;
}
