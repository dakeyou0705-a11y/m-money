// =============================================================
// history.js : 取引履歴の画面
// 月ごとの一覧・種類の絞り込み・検索ができます。
// =============================================================

import { isTransferLike, listTransactionsInMonth, summarize } from '../transactions.js';
import {
  currentMonthKey,
  escapeHTML,
  formatDayHeading,
  formatMonthLabel,
  formatYen,
  isValidMonthKey,
  normalizeForSearch,
  shiftMonth,
  todayString,
} from '../utils.js';
import { ICONS, describeTransaction, emptyState, transactionList } from './components.js';

// 月を切り替えても、絞り込みの状態を覚えておく
const viewState = { filter: 'all', query: '' };

const FILTERS = [
  { id: 'all', label: 'すべて' },
  { id: 'expense', label: '支出' },
  { id: 'income', label: '収入' },
  { id: 'transfer', label: '振替・投資' },
];

export async function renderHistory(root, ctx) {
  const thisMonth = currentMonthKey();
  const monthKey = isValidMonthKey(ctx.params[0]) ? ctx.params[0] : thisMonth;
  const items = await listTransactionsInMonth(monthKey);

  // カレンダーで同じ月を開く（今月なら今日を選んだ状態）【STEP 3】
  const calendarHref = `#/calendar/month/${monthKey === thisMonth ? todayString() : `${monthKey}-01`}`;

  root.innerHTML = `
    <header class="large-header with-action">
      <h1>履歴</h1>
      <a class="header-action" href="${calendarHref}">🗓️ カレンダー</a>
    </header>

    <div class="month-switcher card">
      <a class="icon-btn" href="#/history/${shiftMonth(monthKey, -1)}" aria-label="前の月へ">${ICONS.chevronLeft}</a>
      <div class="month-center">
        <span class="month-label">${formatMonthLabel(monthKey)}</span>
        ${monthKey !== thisMonth ? `<a class="pill-link" href="#/history/${thisMonth}">今月へ</a>` : ''}
      </div>
      <a class="icon-btn" href="#/history/${shiftMonth(monthKey, 1)}" aria-label="次の月へ">${ICONS.chevronRight}</a>
    </div>

    <div class="segmented" data-role="filter" aria-label="表示する取引の種類">
      ${FILTERS.map((f) => `<button type="button" data-filter="${f.id}">${f.label}</button>`).join('')}
    </div>

    <label class="search-box">
      <span class="visually-hidden">取引を検索</span>
      <input type="search" data-role="search" placeholder="店舗・商品・メモ・カテゴリー・口座で検索" enterkeyhint="search" autocomplete="off">
    </label>

    <div data-role="summary"></div>
    <div data-role="list"></div>`;

  const filterEl = root.querySelector('[data-role="filter"]');
  const searchEl = root.querySelector('[data-role="search"]');
  const summaryEl = root.querySelector('[data-role="summary"]');
  const listEl = root.querySelector('[data-role="list"]');

  searchEl.value = viewState.query;

  const matchesFilter = (t) => {
    if (viewState.filter === 'all') return true;
    if (viewState.filter === 'transfer') return isTransferLike(t);
    return t.type === viewState.filter;
  };

  const update = () => {
    filterEl.querySelectorAll('[data-filter]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.filter === viewState.filter));
    });

    const words = normalizeForSearch(viewState.query).split(/\s+/).filter(Boolean);
    const visible = items.filter((t) => matchesFilter(t) && matchesSearch(t, words));
    const isFiltered = viewState.filter !== 'all' || words.length > 0;
    const { income, refund, expense, balance } = summarize(visible);

    summaryEl.innerHTML = `
      <div class="summary-strip card" aria-label="${isFiltered ? '絞り込み結果の合計' : 'この月の合計'}">
        <div><span class="stat-label">収入</span><span class="stat-value small is-income">${formatYen(income)}</span></div>
        <div><span class="stat-label">支出</span><span class="stat-value small is-expense">${formatYen(expense)}</span></div>
        <div><span class="stat-label">収支</span><span class="stat-value small">${formatYen(balance, { sign: true })}</span></div>
      </div>
      <p class="list-caption">${visible.length}件の取引${isFiltered ? '（絞り込み中）' : ''}${
        refund > 0 ? ` ／ 返金・立替金回収 ${formatYen(refund)} は収入とは別に集計（収支には含む）` : ''
      }${visible.some(isTransferLike) ? ' ／ 振替・投資は収入・支出に含めません' : ''}</p>`;

    if (items.length === 0) {
      listEl.innerHTML = emptyState({
        icon: '🗓️',
        title: `${formatMonthLabel(monthKey)}の取引はありません`,
        message: '下の「＋」ボタンから登録できます。',
      });
      return;
    }
    if (visible.length === 0) {
      listEl.innerHTML = emptyState({ icon: '🔍', title: '条件に合う取引はありません' });
      return;
    }

    listEl.innerHTML = groupByDate(visible)
      .map(([date, dayItems]) => {
        const day = summarize(dayItems);
        const hasCashflow = dayItems.some((t) => !isTransferLike(t));
        return `
          <section class="day-group">
            <div class="day-head">
              <span>${escapeHTML(formatDayHeading(date))}</span>
              <span class="day-total">${hasCashflow ? formatYen(day.balance, { sign: true }) : ''}</span>
            </div>
            ${transactionList(dayItems)}
          </section>`;
      })
      .join('');
  };

  filterEl.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-filter]');
    if (!btn) return;
    viewState.filter = btn.dataset.filter;
    update();
  });

  searchEl.addEventListener('input', () => {
    viewState.query = searchEl.value;
    update();
  });
  searchEl.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) searchEl.blur(); // スマホのキーボードを閉じる
  });

  update();
}

/** 同じ日付の取引をまとめる（並び順は保ったまま） */
function groupByDate(items) {
  const groups = new Map();
  for (const t of items) {
    if (!groups.has(t.date)) groups.set(t.date, []);
    groups.get(t.date).push(t);
  }
  return [...groups.entries()];
}

/** 検索語がすべて含まれているか */
function matchesSearch(t, words) {
  if (words.length === 0) return true;
  const info = describeTransaction(t);
  const text = normalizeForSearch([t.store, t.item, t.memo, info.title, ...info.details, t.amount].join(' '));
  return words.every((word) => text.includes(word));
}
