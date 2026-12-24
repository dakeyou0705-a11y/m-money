// =============================================================
// home.js : ホーム画面
// 総資産・今月の収入/支出/収支・カードの引き落とし予定と給料日・これからの予定・直近の取引を表示します。
// 【STEP 7】ボタンの下に小さい月カレンダーを置きます（日付を押すとその日の予定、もう一度押すと支出・収入・予定・シフトを追加）。
// 【STEP 8】今月の収支の下に「今月の予算」「貯金目標」のカードを置きます（何も設定していなければ、小さなリンクだけ）。
// 【STEP 9-1】「すべてのデータ」を30日以上バックアップしていないとき、小さなお知らせを表示します（「あとで」で7日間、設定でずっと非表示にできます）。
// 【STEP 11-1】一番下に「これからの貯金額」のカード（最後の月末の見込み額と小さなグラフ）を置きます。計算はグラフ・分析の「これから」と同じです。
// 【選んだ日付で記録する】小さいカレンダーで今日以外の日付を選ぶと、「支出」「収入」「振替」と下の「＋」はその日付で開きます（ボタンの下にお知らせを表示）。
// =============================================================

import { getAccounts, getHoldings } from '../assets.js';
import { loadAssetOverview } from '../balances.js';
import { computeBudgetReport } from '../budgets.js';
import { splitSummary } from '../goalmoney.js';
import { getGoals, goalProgress } from '../goals.js';
import { addDays, buildUpcoming } from '../calendar.js';
import { listAllShifts } from '../jobs.js';
import { isOverdue, listAllPlans, planEndDate } from '../plans.js';
import { listAllTransactions, listTransactionsInMonth, summarize } from '../transactions.js';
import { currentMonthKey, dayOfMonth, formatDateLabel, formatMonthLabel, formatYen, todayString } from '../utils.js';
import { totalCardHTML } from './assets.js';
import { emptyState, planRow, transactionList } from './components.js';
import { statementRow } from './card-detail.js';
import { payrollRow } from './shifts.js';
import { openTextInput } from './text-input.js';
import { miniCalendarHTML, mountMiniCalendar, recordDateHintHTML, showRecordDateHint } from './mini-calendar.js';
import { HOME_GOAL_COUNT, homeBudgetCardHTML, homeGoalCardHTML } from './budget.js';
import { homeSimCardHTML, loadSim, mountHomeSimChart } from './sim-card.js';
import { backupReminder, snoozeReminder } from '../backup.js';
import { showToast } from '../ui.js';

const RECENT_COUNT = 5;
const PLAN_COUNT = 5; // ホームに表示する予定の数
const PLAN_DAYS_AHEAD = 30; // 何日先までの予定を表示するか

export async function renderHome(root, ctx) {
  const monthKey = currentMonthKey();
  const today = todayString();
  const [allItems, plans, shifts] = await Promise.all([listAllTransactions(), listAllPlans(), listAllShifts()]);
  const [monthItems, overview, sim] = await Promise.all([listTransactionsInMonth(monthKey), loadAssetOverview(allItems), loadSim(today)]);
  const { income, refund, expense, balance } = summarize(monthItems);
  const recent = allItems.slice(0, RECENT_COUNT);
  const hasAssets = getAccounts().length > 0 || getHoldings().length > 0;
  // バックアップのお知らせ【STEP 9-1】（記録が何もないときは表示しない）
  const reminder = await backupReminder({ hasData: allItems.length > 0 || hasAssets || plans.length > 0 });

  // 予定：予定日を過ぎた未実績の予定 → 今日から30日以内の予定 の順に表示【STEP 3】
  const byDate = (a, b) => a.date.localeCompare(b.date) || String(a.createdAt).localeCompare(String(b.createdAt));
  const openPlans = plans.filter((p) => p.status !== 'done');
  const overdue = openPlans.filter((p) => isOverdue(p, today)).sort(byDate);
  const horizon = addDays(today, PLAN_DAYS_AHEAD);
  const upcoming = openPlans.filter((p) => planEndDate(p) >= today && p.date <= horizon).sort(byDate); // 何日も続く予定は、最終日まで表示する【STEP 12-2】
  const shownPlans = [...overdue, ...upcoming].slice(0, PLAN_COUNT);
  const hiddenPlanCount = overdue.length + upcoming.length - shownPlans.length;

  // カードの引き落とし予定・給料日（まだ記録していないもの）：日付が過ぎたもの＋30日以内
  const { statements, payrolls } = buildUpcoming(allItems, shifts, today);
  const moneyEvents = [
    ...statements.map((s) => ({ date: s.dueDate, html: statementRow(s) })),
    ...payrolls.map((p) => ({ date: p.payDate, html: payrollRow(p) })),
  ]
    .filter((e) => e.date <= horizon)
    .sort((a, b) => a.date.localeCompare(b.date));
  const overdueMoneyCount = moneyEvents.filter((e) => e.date < today).length;

  // 今月の予算・貯金目標【STEP 8】（見るだけ。お金は動かさない）
  const monthPlans = plans.filter((p) => p.date >= `${monthKey}-01` && p.date <= dayOfMonth(monthKey, 31));
  const budgetReport = computeBudgetReport(monthKey, monthItems, monthPlans);
  const goals = getGoals();
  const goalEntries = goals.slice(0, HOME_GOAL_COUNT).map((goal) => ({ goal, progress: goalProgress(goal, overview, today) })); // 上から3つまで【STEP 11-2】
  const budgetGoalHTML =
    budgetReport.hasAny || goals.length
      ? `${budgetReport.hasAny ? homeBudgetCardHTML(budgetReport) : ''}${goals.length ? homeGoalCardHTML(goalEntries, goals.length, splitSummary(goals, overview)) : ''}`
      : '<p class="budget-setup-link"><a href="#/budget">🎯 予算・貯金目標を設定する</a></p>';

  root.innerHTML = `
    <header class="large-header">
      <p class="header-sub">${formatDateLabel(todayString(), { withYear: true })}</p>
      <h1>My Money</h1>
    </header>

    ${
      reminder
        ? `<section class="card backup-reminder" data-role="backup-reminder" aria-label="バックアップのお知らせ">
            <p class="backup-reminder-text">💾 ${
              reminder.never ? 'まだ一度もバックアップしていません' : `最後のバックアップから${reminder.days}日たちました`
            }<small>機種変更・故障に備えて、「すべてのデータ」をファイルに保存しておきましょう。</small></p>
            <div class="backup-reminder-actions">
              <a class="btn btn-primary btn-small" href="#/backup">バックアップする</a>
              <button type="button" class="btn btn-secondary btn-small" data-action="snooze-backup">あとで</button>
            </div>
          </section>`
        : ''
    }

    <form class="card text-entry" data-role="text-entry" aria-label="文章で入力">
      <label class="text-entry-label" for="home-text">✍️ 文章で入力</label>
      <div class="text-entry-row">
        <input id="home-text" type="text" maxlength="200" placeholder="例：昼食に850円使った" enterkeyhint="go" autocomplete="off">
        <button type="submit" class="btn btn-primary btn-small">確認</button>
      </div>
      <p class="text-entry-note">「今月の食費はいくら？」などの質問もできます。確認してから保存します。</p>
      <a class="text-entry-image" href="#/image">📷 画像から入力<span>レシート・銀行アプリ・証券アプリの画面</span></a>
    </form>

    ${
      hasAssets
        ? totalCardHTML(overview.totals, { linkToAssets: true })
        : `
      <section class="card notice-card">
        <p class="notice-title">総資産を表示するには</p>
        <p class="notice-text">財布・銀行口座・証券口座などを登録すると、総資産と内訳がここに表示されます。</p>
        <a class="btn btn-secondary btn-small" href="#/assets">資産を登録する</a>
      </section>`
    }

    <section class="card summary-card month-card" aria-label="今月の収支">
      <p class="summary-title">${formatMonthLabel(monthKey)}の収支</p>
      <p class="summary-balance ${balance < 0 ? 'is-negative' : ''}">${formatYen(balance, { sign: true })}</p>
      <div class="summary-grid">
        <div class="stat">
          <span class="stat-label">収入</span>
          <span class="stat-value is-income">${formatYen(income)}</span>
        </div>
        <div class="stat">
          <span class="stat-label">支出</span>
          <span class="stat-value is-expense">${formatYen(expense)}</span>
        </div>
      </div>
      ${
        refund > 0
          ? `<p class="refund-line">返金・立替金回収 <strong>${formatYen(refund, { sign: true })}</strong>（収入とは別に集計し、収支には含めています）</p>`
          : ''
      }
      <a class="card-footer-link" href="#/history/${monthKey}">今月の明細を見る<span aria-hidden="true">›</span></a>
    </section>

    ${budgetGoalHTML}

    <div class="quick-actions three">
      <a class="quick-btn" href="#/add/expense">
        <span class="quick-dot is-expense" aria-hidden="true">−</span>支出
      </a>
      <a class="quick-btn" href="#/add/income">
        <span class="quick-dot is-income" aria-hidden="true">＋</span>収入
      </a>
      <a class="quick-btn" href="#/add/transfer">
        <span class="quick-dot is-transfer" aria-hidden="true">⇄</span>振替
      </a>
    </div>
    ${recordDateHintHTML()}

    ${miniCalendarHTML('home')}

    ${
      moneyEvents.length
        ? `<section aria-labelledby="money-title">
            <div class="section-head">
              <h2 id="money-title">引き落とし・給料日</h2>
              <a href="#/calendar">カレンダー</a>
            </div>
            <ul class="list card">${moneyEvents.map((e) => e.html).join('')}</ul>
            <p class="list-caption">カード・バイト先の設定から自動で計算した予定です（金額は見込み・合計には含みません）。${
              overdueMoneyCount ? `日付を過ぎてまだ記録していないものが${overdueMoneyCount}件あります。タップして記録してください。` : 'タップすると、内容の確認や記録ができます。'
            }</p>
          </section>`
        : ''
    }

    <section aria-labelledby="plans-title">
      <div class="section-head">
        <h2 id="plans-title">これからの予定</h2>
        <a href="#/calendar">カレンダー</a>
      </div>
      <ul class="list card plan-list">
        ${shownPlans.map((p) => planRow(p, { showDate: true, today })).join('')}
        <li>
          <a class="row add-row" href="#/plan/new">
            <span class="add-plus" aria-hidden="true">＋</span>
            <span class="row-main">予定を追加</span>
          </a>
        </li>
      </ul>
      ${
        shownPlans.length === 0
          ? `<p class="list-caption">${PLAN_DAYS_AHEAD}日以内の予定はありません。毎月の給料・家賃などは、メニューの「定期設定」で登録すると、ここに自動で表示されます。</p>`
          : ''
      }
      ${
        overdue.length
          ? `<p class="list-caption">予定日を過ぎた未実績の予定が${overdue.length}件あります。支払った（受け取った）ら「実績にする」を押してください。</p>`
          : ''
      }
      ${hiddenPlanCount > 0 ? `<p class="list-caption">ほかに${hiddenPlanCount}件の予定があります（カレンダーで確認できます）。</p>` : ''}
    </section>

    <section aria-labelledby="recent-title">
      <div class="section-head">
        <h2 id="recent-title">直近の取引</h2>
        ${allItems.length > RECENT_COUNT ? '<a href="#/history">すべて見る</a>' : ''}
      </div>
      ${
        recent.length
          ? transactionList(recent, { showDate: true })
          : emptyState({
              title: 'まだ取引がありません',
              message: '上の「支出」または下の「＋」ボタンから、最初の取引を登録しましょう。',
            })
      }
    </section>

    ${homeSimCardHTML(sim)}`;

  // 小さい月カレンダー【STEP 7】
  mountMiniCalendar(root, {
    id: 'home',
    transactions: allItems,
    plans,
    shifts,
    onSelect: (date, day) => showRecordDateHint(root, date, day, '「支出」「収入」「振替」'),
  });

  // バックアップのお知らせの「あとで」：7日間は表示しない【STEP 9-1】
  root.querySelector('[data-action="snooze-backup"]')?.addEventListener('click', async () => {
    await snoozeReminder();
    root.querySelector('[data-role="backup-reminder"]')?.remove();
    showToast('7日後にもう一度お知らせします（メニューの「バックアップ」でオフにできます）');
  });

  // 文章で入力【STEP 6】：入力した文章を確認画面へ渡す（ここでは保存しない）
  root.querySelector('[data-role="text-entry"]').addEventListener('submit', (event) => {
    event.preventDefault();
    openTextInput(root.querySelector('#home-text').value);
  });

  // これからの貯金額の小さなグラフ【STEP 11-1】（画面を表示したあと、カードの近くまで来たら描く）
  return () => mountHomeSimChart(root, sim, ctx);
}
