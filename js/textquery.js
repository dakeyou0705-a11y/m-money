// =============================================================
// textquery.js : 文章入力の「質問」に答える【STEP 6】
//
// 「今月の食費はいくら？」「現在の総資産を教えて」などの質問に、この端末の家計簿データを集計して答えます。
// ・答えるだけで、取引として保存はしません。
// ・収入・支出・収支は、ホーム・履歴と同じ計算（summarize）を使います。
//   （振替・投資は収入・支出に含めない。返金・立替金回収は「収入」とは分けて数える）
// ・資産は、ホーム・資産の画面と同じ計算（loadAssetOverview：今日時点の残高）を使います。
//
// answerQuery(query) の戻り値：
//   { title, amount, signed(+−を付けるか), tone('income'|'expense'|''), rows: [{ label, value, sub, tone }],
//     notes: [文], link: { href, label } | null }
//   読み取れない質問のときは { unknown: true }
//   予定の質問（「明日の予定は？」など）は textschedule.js で答える【STEP 7】
//   予算・貯金目標の質問（「今月の予算はあといくら？」など）にも答える【STEP 8】
//   amountText があるときは、金額の代わりにその文字を大きく表示する（「予算なし」「45%」など）
// =============================================================

import { accountName, findAccount, findHolding, holdingName, kindInfo } from './assets.js';
import { loadAssetOverview } from './balances.js';
import { categoryLabel, findCategory } from './categories.js';
import { normalizeName } from './dictionary.js';
import { answerSchedule } from './textschedule.js';
import { isRefundIncome, listAllTransactions, listTransactionsInMonth, summarize } from './transactions.js';
import { computeBudgetReport, summarizeSpending } from './budgets.js';
import { isSplitGoal, splitSummary } from './goalmoney.js';
import { getGoals, goalProgress } from './goals.js';
import { listPlansInRange } from './plans.js';
import { dayOfMonth, formatMonthLabel, formatPercent, formatYen } from './utils.js';

const BREAKDOWN_COUNT = 5; // 内訳に表示するカテゴリーの数

/** 質問に答える */
export async function answerQuery(query) {
  if (!query || !query.metric) return { unknown: true };
  if (query.metric === 'schedule') return answerSchedule(query); // 予定の質問【STEP 7】
  if (query.metric === 'assets') return answerAssets(query);
  if (query.metric === 'budget') return answerBudget(query); // 【STEP 8】
  if (query.metric === 'goal') return answerGoals(); // 【STEP 8】
  return answerFlow(query);
}

/* =============================================================
 * 収入・支出・収支
 * ============================================================= */

async function answerFlow(query) {
  const { period } = query;
  const all = await listAllTransactions();
  const inPeriod = all.filter((t) => t.date >= period.from && t.date <= period.to);
  const notes = [];
  if (period.defaulted) notes.push('期間が書かれていないため、今月の分で計算しました（「先月の」「今年の」なども使えます）。');
  const link = period.monthKey ? { href: `#/history/${period.monthKey}`, label: `${period.label}の履歴を見る` } : { href: '#/history', label: '履歴を見る' };

  // ---------- 収支 ----------
  if (query.metric === 'balance') {
    const s = summarize(inPeriod);
    const rows = [
      { label: '収入', value: formatYen(s.income), tone: 'income' },
      ...(s.refund ? [{ label: '返金・立替金の回収', value: formatYen(s.refund), tone: 'income' }] : []),
      { label: '支出', value: formatYen(s.expense), tone: 'expense' },
    ];
    notes.push('振替（口座間の移動・カードの引き落とし）と投資は、収入・支出に含めていません。');
    return { title: `${period.label}の収支`, amount: s.balance, signed: true, tone: s.balance < 0 ? 'expense' : '', rows, notes, link };
  }

  const type = query.metric; // 'expense' | 'income'
  const typeLabel = type === 'expense' ? '支出' : '収入';
  let list = inPeriod.filter((t) => t.type === type);

  // カテゴリーで絞り込む
  if (query.categoryIds?.length) {
    list = list.filter((t) => query.categoryIds.includes(t.categoryId) && (!query.subcategoryId || t.subcategoryId === query.subcategoryId));
  }
  // 店舗・商品の名前で絞り込む（例：「コンビニでいくら使った？」でカテゴリーが見つからなかったとき）
  let filterLabel = '';
  if (query.textFilter) {
    const word = normalizeName(query.textFilter);
    list = list.filter((t) => normalizeName(`${t.store || ''} ${t.item || ''}`).includes(word));
    filterLabel = `「${query.textFilter}」の`;
  }

  // 収入全体のときは、ホームと同じく返金・立替金回収を分けて数える
  const filtered = Boolean(query.categoryIds?.length || query.textFilter);
  let amount;
  const rows = [];
  if (type === 'income' && !filtered) {
    const s = summarize(list);
    amount = s.income;
    if (s.refund) {
      rows.push({ label: '返金・立替金の回収（収入とは別に集計）', value: formatYen(s.refund), tone: 'income' });
    }
  } else {
    amount = list.reduce((sum, t) => sum + t.amount, 0);
  }
  rows.unshift({ label: '件数', value: `${list.length}件` });

  // 内訳（カテゴリー全体のときはカテゴリー別、大カテゴリーのときは小カテゴリー別）
  const breakdown = new Map();
  const byCategory = !query.categoryIds?.length;
  const bySub = !byCategory && query.categoryIds.length === 1 && !query.subcategoryId;
  for (const t of list) {
    if (type === 'income' && !filtered && isRefundIncome(t)) continue;
    let key = null;
    if (byCategory) key = categoryLabel(t.categoryId, null);
    else if (bySub || query.categoryIds.length > 1) {
      key = query.categoryIds.length > 1 ? categoryLabel(t.categoryId, null) : findCategory(t.categoryId)?.subs?.find((s) => s.id === t.subcategoryId)?.name || '小カテゴリーなし';
    }
    if (key) breakdown.set(key, (breakdown.get(key) || 0) + t.amount);
  }
  if (breakdown.size > 1) {
    const sorted = [...breakdown.entries()].sort((a, b) => b[1] - a[1]);
    const shown = sorted.slice(0, BREAKDOWN_COUNT);
    const rest = sorted.slice(BREAKDOWN_COUNT).reduce((sum, [, v]) => sum + v, 0);
    shown.forEach(([label, value]) => rows.push({ label, value: formatYen(value), sub: true }));
    if (rest) rows.push({ label: 'そのほか', value: formatYen(rest), sub: true });
  }

  const what = query.categoryLabel || (filterLabel ? `${filterLabel}${typeLabel}` : typeLabel);
  if (type === 'expense') notes.push('クレジットカードの支出は、使った日に数えています（引き落としは支出に含めません）。');
  if (query.textFilter) notes.push(`店舗・商品の名前に「${query.textFilter}」が入っている${typeLabel}を合計しました。`);
  if (!list.length) notes.push('この期間に当てはまる記録はありません。');
  return { title: `${period.label}の${what}`, amount, signed: false, tone: type, rows, notes, link };
}

/* =============================================================
 * 資産（今日時点）
 * ============================================================= */

async function answerAssets(query) {
  const overview = await loadAssetOverview();
  const { totals } = overview;
  const notes = ['今日時点の金額です（登録した残高に、そのあとの記録を足し引きして計算しています）。'];
  const assetsLink = { href: '#/assets', label: '資産の画面を見る' };
  // 使っていない口座でも、残高が残っていれば表示する（総資産の計算と合わせるため）
  const visible = (row, value) => !(row.account || row.holding).archived || value !== 0;
  const accountRows = (group) =>
    overview.accounts
      .filter((row) => kindInfo(row.account.kind).group === group && visible(row, row.balance))
      .map((row) => ({ label: accountName(row.account), value: formatYen(row.balance), sub: true }));

  switch (query.scope) {
    case 'account': {
      const row = overview.accountById.get(query.accountId);
      const account = row?.account || findAccount(query.accountId);
      if (!row) return { unknown: true };
      const rows = [];
      let amount = row.balance;
      let title = `${accountName(account)}の残高`;
      if (account.kind === 'securities') {
        // 証券口座は、預り金と投資商品の評価額を合わせた金額
        const holdings = overview.holdings.filter((h) => h.holding.accountId === account.id && visible(h, h.valuation));
        const value = holdings.reduce((sum, h) => sum + h.valuation, 0);
        amount = row.balance + value;
        title = `${accountName(account)}の資産`;
        rows.push({ label: '預り金', value: formatYen(row.balance) });
        holdings.forEach((h) => rows.push({ label: holdingName(h.holding), value: formatYen(h.valuation), sub: true }));
      }
      return { title, amount, signed: false, tone: '', rows, notes, link: { href: `#/account/${encodeURIComponent(account.id)}`, label: '口座の画面を見る' } };
    }
    case 'holding': {
      const row = overview.holdingById.get(query.holdingId);
      if (!row) return { unknown: true };
      const holding = row.holding || findHolding(query.holdingId);
      return {
        title: `${holdingName(holding)}の評価額`,
        amount: row.valuation,
        signed: false,
        tone: '',
        rows: [
          { label: '取得金額（元本）', value: formatYen(row.cost) },
          { label: '評価損益', value: `${formatYen(row.gain, { sign: true })}（${formatPercent(row.gainRate ?? NaN)}）`, tone: row.gain < 0 ? 'expense' : 'income' },
        ],
        notes,
        link: { href: `#/holding/${encodeURIComponent(holding.id)}`, label: '投資商品の画面を見る' },
      };
    }
    case 'cash':
      return { title: '現金の合計', amount: totals.cash, signed: false, tone: '', rows: accountRows('cash'), notes, link: assetsLink };
    case 'bank':
      return { title: '銀行預金の合計', amount: totals.bank, signed: false, tone: '', rows: accountRows('bank'), notes, link: assetsLink };
    case 'other':
      return { title: 'その他資産（電子マネーなど）の合計', amount: totals.other, signed: false, tone: '', rows: accountRows('other'), notes, link: assetsLink };
    case 'investment':
      return {
        title: '投資資産の合計',
        amount: totals.investment,
        signed: false,
        tone: '',
        rows: [
          { label: '証券口座の預り金', value: formatYen(totals.securitiesCash) },
          { label: '投資商品の評価額', value: formatYen(totals.holdingsValue) },
          { label: '評価損益', value: formatYen(totals.unrealizedGain, { sign: true }), tone: totals.unrealizedGain < 0 ? 'expense' : 'income' },
        ],
        notes,
        link: assetsLink,
      };
    case 'nisa': {
      const holdings = overview.holdings.filter((h) => (h.holding.nisa === 'tsumitate' || h.holding.nisa === 'growth') && visible(h, h.valuation));
      return {
        title: 'NISAの評価額',
        amount: totals.nisa,
        signed: false,
        tone: '',
        rows: [
          { label: 'つみたて投資枠', value: formatYen(totals.nisaTsumitate) },
          { label: '成長投資枠', value: formatYen(totals.nisaGrowth) },
          ...holdings.map((h) => ({ label: holdingName(h.holding), value: formatYen(h.valuation), sub: true })),
        ],
        notes: [...notes, 'NISAは投資資産の内訳です（総資産に二重には足していません）。'],
        link: assetsLink,
      };
    }
    case 'gain':
      return {
        title: '投資の評価損益',
        amount: totals.unrealizedGain,
        signed: true,
        tone: totals.unrealizedGain < 0 ? 'expense' : 'income',
        rows: [
          { label: '投資商品の評価額', value: formatYen(totals.holdingsValue) },
          { label: '取得金額（元本）', value: formatYen(totals.cost) },
          { label: '損益率', value: formatPercent(totals.cost > 0 ? totals.unrealizedGain / totals.cost : NaN) },
        ],
        notes,
        link: assetsLink,
      };
    default:
      return {
        title: '総資産',
        amount: totals.total,
        signed: false,
        tone: '',
        rows: [
          { label: '現金', value: formatYen(totals.cash) },
          { label: '銀行預金', value: formatYen(totals.bank) },
          { label: '投資資産', value: formatYen(totals.investment) },
          { label: 'その他資産', value: formatYen(totals.other) },
          { label: 'うちNISA評価額', value: formatYen(totals.nisa), sub: true },
        ],
        notes,
        link: assetsLink,
      };
  }
}

/* =============================================================
 * 予算・貯金目標【STEP 8】（答えるだけで、何も保存しない）
 * ============================================================= */

const BUDGET_CALC_NOTE = '使った金額は家計簿の支出と同じ計算です（振替・カードの引き落とし・投資は含めず、返金も引きません）。';

/** 予算1つの答え */
function budgetStatusAnswer(title, s, extraRows, notes, link) {
  const over = s.remaining < 0;
  const rows = [
    { label: '予算', value: formatYen(s.budget) },
    { label: '使った金額', value: `${formatYen(s.used)}（${Math.floor(s.ratio * 100)}%）`, tone: over ? 'expense' : '' },
    ...(s.planned > 0
      ? [{ label: '予定も含めた見込み', value: `${formatYen(s.forecast)}（${s.forecastRemaining < 0 ? `${formatYen(-s.forecastRemaining)} 超過` : `残り ${formatYen(s.forecastRemaining)}`}）`, sub: true }]
      : []),
    ...extraRows,
  ];
  if (s.level === 'over') notes.unshift('予算を超えています。');
  else if (s.level === 'warn') notes.unshift('予算の80%以上を使っています（残りわずか）。');
  return {
    title,
    amount: over ? -s.remaining : s.remaining,
    amountText: over ? `${formatYen(-s.remaining)} 超過` : formatYen(s.remaining),
    signed: false,
    tone: over ? 'expense' : '',
    rows,
    notes,
    link,
  };
}

async function answerBudget(query) {
  const { monthKey } = query;
  const from = `${monthKey}-01`;
  const to = dayOfMonth(monthKey, 31);
  const [items, plans] = await Promise.all([listTransactionsInMonth(monthKey), listPlansInRange(from, to)]);
  const report = computeBudgetReport(monthKey, items, plans.filter((p) => p.date >= from && p.date <= to));
  const label = formatMonthLabel(monthKey);
  const link = { href: `#/budget/${monthKey}`, label: '予算の画面を見る' };
  const notes = [];
  if (query.periodNote) notes.push(query.periodNote);

  // カテゴリーの予算
  if (query.categoryId) {
    const name = categoryLabel(query.categoryId, null);
    if (query.subcategoryId) notes.push(`予算はカテゴリーごとなので、「${categoryLabel(query.categoryId, query.subcategoryId)}」を含む「${name}」全体で答えました。`);
    const c = report.categories.find((x) => x.category.id === query.categoryId);
    if (!c) {
      const used = summarizeSpending(items).byCategory.get(query.categoryId) || 0;
      return {
        title: `${label}の${name}の予算`,
        amount: 0,
        amountText: '予算なし',
        signed: false,
        tone: '',
        rows: [{ label: `${name}の支出`, value: formatYen(used) }],
        notes: [...notes, `${label}の${name}の予算は決めていません。「毎月の${name}予算を3万円にして」のように入力すると設定できます。`],
        link,
      };
    }
    notes.push(BUDGET_CALC_NOTE);
    return budgetStatusAnswer(`${label}の${name}の予算の残り`, c, [], notes, link);
  }

  // 月間予算
  const categoryRows = report.categories.map((c) => ({
    label: `${c.category.name}（予算 ${formatYen(c.budget)}）`,
    value: c.remaining < 0 ? `${formatYen(-c.remaining)} 超過` : `残り ${formatYen(c.remaining)}`,
    tone: c.level === 'over' ? 'expense' : '',
    sub: true,
  }));
  if (report.total) {
    notes.push(BUDGET_CALC_NOTE);
    return budgetStatusAnswer(`${label}の予算の残り（支出全体）`, report.total, categoryRows, notes, link);
  }
  if (report.categories.length) {
    const budget = report.categoryBudgetSum;
    const used = report.categories.reduce((sum, c) => sum + c.used, 0);
    notes.push('月間予算（支出全体）は決めていないため、カテゴリー別予算の合計で答えました。', BUDGET_CALC_NOTE);
    if (report.overCount) notes.unshift(`予算を超えたカテゴリーが${report.overCount}件あります。`);
    return {
      title: `${label}のカテゴリー別予算の残り（合計）`,
      amount: budget - used,
      amountText: used > budget ? `${formatYen(used - budget)} 超過` : formatYen(budget - used),
      signed: false,
      tone: used > budget ? 'expense' : '',
      rows: [{ label: 'カテゴリー別予算の合計', value: formatYen(budget) }, { label: '使った金額', value: formatYen(used) }, ...categoryRows],
      notes,
      link,
    };
  }
  return {
    title: `${label}の予算`,
    amount: 0,
    amountText: '予算なし',
    signed: false,
    tone: '',
    rows: [{ label: `${label}の支出`, value: formatYen(report.spending.expense) }],
    notes: [...notes, `${label}の予算は決めていません。「今月の予算を10万円にする」「毎月の食費予算を3万円にして」のように入力すると設定できます。`],
    link,
  };
}

async function answerGoals() {
  const goals = getGoals();
  if (!goals.length) {
    return {
      title: '貯金目標',
      amount: 0,
      amountText: 'まだありません',
      signed: false,
      tone: '',
      rows: [],
      notes: ['貯金目標は「予算・貯金目標」の画面で登録できます（目標名・目標金額・期限・数える口座を選びます）。'],
      link: { href: '#/goal/new', label: '貯金目標を登録する' },
    };
  }
  const overview = await loadAssetOverview();
  const pct = (p) => `${Math.floor(Math.max(0, p.rate) * 100)}%`;
  const notes = ['貯金額は今日時点の金額です（資産の画面と同じ計算）。'];
  // 貯金を目標ごとに分けているときは、まだ分けていないお金も答える【STEP 11-2】
  const split = splitSummary(goals, overview);
  const splitRows = split ? [{ label: 'まだ分けていないお金', value: formatYen(split.free) }] : [];
  if (split?.over) notes.push(`分けた合計が、今の貯金額より${formatYen(split.over)}多くなっています。`);
  if (goals.length === 1) {
    const g = goals[0];
    const p = goalProgress(g, overview);
    if (p.achieved) notes.unshift('🎉 目標を達成しています！');
    else if (p.overdue) notes.unshift('期限を過ぎています。');
    return {
      title: `${g.name}の達成率`,
      amount: p.current,
      amountText: pct(p),
      signed: false,
      tone: p.achieved ? 'income' : '',
      rows: [
        { label: isSplitGoal(g) ? '分けてある金額' : '今の貯金額', value: formatYen(p.current) },
        { label: '目標金額', value: formatYen(p.target) },
        { label: '残り必要金額', value: formatYen(p.remaining) },
        ...(p.perMonth !== null ? [{ label: '毎月の目安', value: `${formatYen(p.perMonth)} / 月（あと${p.monthsLeft}か月）` }] : []),
        ...splitRows,
      ],
      notes,
      link: { href: `#/goal/${encodeURIComponent(g.id)}`, label: '目標の詳細を見る' },
    };
  }
  return {
    title: '貯金目標の達成状況',
    amount: goals.length,
    amountText: `${goals.length}件`,
    signed: false,
    tone: '',
    rows: [
      ...goals.map((g) => {
        const p = goalProgress(g, overview);
        return { label: g.name, value: `${p.achieved ? '🎉 ' : ''}${pct(p)}（${formatYen(p.current)} / ${formatYen(p.target)}）`, tone: p.achieved ? 'income' : '' };
      }),
      ...splitRows,
    ],
    notes,
    link: { href: '#/budget', label: '予算・貯金目標の画面を見る' },
  };
}
