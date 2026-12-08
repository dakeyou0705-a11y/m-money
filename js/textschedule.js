// =============================================================
// textschedule.js : 文章入力の「予定の質問」に答える【STEP 7】
//
// 「明日の予定は？」「来週の予定を教えて」「次のバイトはいつ？」のような質問に、
// この端末に保存されている予定・シフト・カードの引き落とし予定・給料日を集めて答えます。
// ・答えるだけで、何も保存しません（予定を作ったり、定期設定から予定を作り直したりもしません）。
// ・引き落とし予定・給料日は、カレンダーと同じ計算（js/calendar.js の buildUpcoming）を使います。
//   （まだ記録していない引き落とし・まだ実際の給料を入力していない給料日だけが出ます）
// ・何日も続く予定は、聞かれた期間の中の最初の日に1回だけ出します（行に期間が表示されます）。
//
// answerSchedule(query) の戻り値：
//   { type: 'schedule', mode('range'|'next'), title, subtitle, headline, headSub,
//     days: [{ date, plans, shifts, dues, paydays }], count, showDayHeadings, emptyText, notes: [文], links: [{ href, label }] }
//   日付が正しくないとき：{ type: 'schedule', invalid: true }
// =============================================================

import { buildUpcoming } from './calendar.js';
import { findJob, listAllShifts } from './jobs.js';
import { findLabel } from './labels.js';
import { comparePlansInDay, describePlan, listAllPlans, planEndDate } from './plans.js';
import { getRecurrings, horizonDate } from './recurrings.js';
import { listAllTransactions } from './transactions.js';
import { addDays, formatDateLabel, normalizeForSearch, parseDateString, todayString } from './utils.js';

const MAX_ITEMS = 100; // 1回の答えに表示する件数の上限
const NEXT_SEARCH_DAYS = 366; // 「次の〇〇」を探す日数（今日から1年先まで）
const SALARY_CATEGORY_IDS = ['inc-salary', 'inc-parttime'];
const SALARY_WORD_RE = /給料|給与|バイト代|ボーナス|賞与/;

/* ---------------- 言葉で絞り込む ---------------- */

/** 探すための形（全角/半角・大文字/小文字・ひらがな/カタカナの違いをなくす） */
const fold = (text) =>
  normalizeForSearch(text).replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));

/**
 * 言葉が名前に合うか
 * ・名前に言葉が含まれる（「歯医者」→「歯医者（定期検診）」）
 * ・言葉に名前の一部が含まれる（「アルバイト」→ ラベル「バイト・仕事」の「バイト」）
 */
function textHit(keyword, text) {
  const name = fold(text);
  if (!name) return false;
  if (name.includes(keyword)) return true;
  return name
    .split(/[・\s/,、()（）]+/)
    .filter((part) => part.length >= 2)
    .some((part) => keyword.includes(part));
}

/** 質問の言葉・種類から、予定・シフト・引き落とし・給料日を選ぶ道具を作る */
function buildMatcher(query) {
  const keywords = query.keywords.map(fold).filter(Boolean);
  const types = new Set(query.types);
  const all = !keywords.length && !types.size; // 絞り込みなし
  const hit = (texts) => keywords.some((k) => texts.some((t) => textHit(k, t)));
  return {
    plan(p) {
      if (all) return true;
      if (types.has('expense') && p.kind === 'expense') return true;
      if (types.has('income') && p.kind === 'income') return true;
      if (types.has('payday') && p.kind === 'income' && (SALARY_CATEGORY_IDS.includes(p.categoryId) || SALARY_WORD_RE.test(p.title))) return true;
      if (types.has('due') && p.kind === 'transfer' && p.transferKind === 'card_payment') return true;
      return hit([p.title, p.memo, p.location, findLabel(p.labelId)?.name, ...describePlan(p).details]);
    },
    shift(s) {
      return all || types.has('shift') || hit([findJob(s.jobId)?.name, s.memo]);
    },
    due(statement) {
      return all || types.has('due') || hit([statement.card?.name]);
    },
    payday(payroll) {
      return all || types.has('payday') || hit([payroll.job?.name]);
    },
  };
}

/* ---------------- 答えを作る ---------------- */

const emptyEntry = (date) => ({ date, plans: [], shifts: [], dues: [], paydays: [] });
const entryCount = (e) => e.plans.length + e.shifts.length + e.dues.length + e.paydays.length;

/** 日付ごとにまとめて、日付順に並べる */
function groupByDate(found) {
  const map = new Map();
  const entryOf = (date) => {
    if (!map.has(date)) map.set(date, emptyEntry(date));
    return map.get(date);
  };
  found.plans.forEach(({ date, item }) => entryOf(date).plans.push(item));
  found.shifts.forEach((s) => entryOf(s.date).shifts.push(s));
  found.dues.forEach((s) => entryOf(s.dueDate).dues.push(s));
  found.paydays.forEach((p) => entryOf(p.payDate).paydays.push(p));
  const days = [...map.values()].sort((a, b) => a.date.localeCompare(b.date));
  for (const day of days) {
    day.plans.sort(comparePlansInDay);
    day.shifts.sort((a, b) => a.start.localeCompare(b.start));
  }
  return days;
}

/** 件数が多いときは、前から MAX_ITEMS 件だけにする */
function limitItems(days) {
  let left = MAX_ITEMS;
  const shown = [];
  for (const day of days) {
    if (left <= 0) break;
    const e = emptyEntry(day.date);
    for (const key of ['dues', 'paydays', 'plans', 'shifts']) {
      e[key] = day[key].slice(0, Math.max(left, 0));
      left -= e[key].length;
    }
    shown.push(e);
  }
  return shown;
}

/** 「今日」「明日」「3日後」など */
function relativeText(date, today) {
  const diff = Math.round((parseDateString(date) - parseDateString(today)) / 86400000);
  return { 0: '今日', 1: '明日', 2: 'あさって' }[diff] || `${diff}日後`;
}

/** 繰り返しの予定（定期設定）が、まだ作られていない日付までを聞かれたときのお知らせ */
function horizonNote(lastDate, today) {
  const horizon = horizonDate(today);
  if (lastDate <= horizon || !getRecurrings().some((r) => r.active)) return null;
  return `繰り返しの予定（定期設定）は${formatDateLabel(horizon, { withYear: horizon.slice(0, 4) !== today.slice(0, 4) })}までの分だけ作られているため、それより先の繰り返しの予定はまだ表示されません。`;
}

/** 予定の質問に答える */
export async function answerSchedule(query) {
  if (query.invalidDate) return { type: 'schedule', invalid: true };
  const today = query.today || todayString();
  const [transactions, plans, shifts] = await Promise.all([listAllTransactions(), listAllPlans(), listAllShifts()]);
  const { statements, payrolls } = buildUpcoming(transactions, shifts, today);
  const match = buildMatcher(query);
  const what = query.keywords.length ? `「${query.keywords.join('・')}」の` : '';
  return query.mode === 'next'
    ? answerNext({ query, today, plans, shifts, statements, payrolls, match, what })
    : answerRange({ query, today, plans, shifts, statements, payrolls, match, what });
}

/** 期間の予定（今日・明日・今週・今月 など） */
function answerRange({ query, today, plans, shifts, statements, payrolls, match, what }) {
  const { period } = query;
  const { from, to } = period;
  const inRange = (date) => date >= from && date <= to;
  const found = {
    // 何日も続く予定は、期間の中の最初の日に置く
    plans: plans
      .filter((p) => p.date <= to && planEndDate(p) >= from && match.plan(p))
      .map((p) => ({ date: p.date < from ? from : p.date, item: p })),
    shifts: shifts.filter((s) => inRange(s.date) && match.shift(s)),
    dues: statements.filter((s) => inRange(s.dueDate) && match.due(s)),
    paydays: payrolls.filter((p) => inRange(p.payDate) && match.payday(p)),
  };
  const allDays = groupByDate(found);
  const count = allDays.reduce((sum, d) => sum + entryCount(d), 0);
  const days = count > MAX_ITEMS ? limitItems(allDays) : allDays;
  const single = from === to;

  const notes = [];
  if (period.kind === 'default') {
    notes.push('期間が書かれていないため、今日から7日間の予定を表示しています（「来週の予定は？」「12月24日の予定は？」のように期間も聞けます）。');
  }
  if (period.guessedYear) notes.push(`年が書かれていないため、いちばん近い${period.dateText.slice(0, 4)}年として答えています。`);
  if (count > MAX_ITEMS) notes.push(`件数が多いため、最初の${MAX_ITEMS}件だけ表示しています（続きはカレンダーで見られます）。`);
  const horizon = horizonNote(to, today);
  if (horizon) notes.push(horizon);

  const links = single
    ? [
        { href: `#/calendar/day/${from}`, label: 'カレンダーで見る' },
        { href: `#/plan/new/${from}`, label: '＋ 予定を追加' },
      ]
    : [{ href: `#/calendar/${period.kind === 'month' || period.kind === 'year' ? 'month' : 'week'}/${from}`, label: 'カレンダーで見る' }];

  return {
    type: 'schedule',
    mode: 'range',
    title: `${period.word || period.dateText}の${what}予定`,
    subtitle: period.word ? period.dateText : '',
    headline: count ? `${count}件` : '予定なし',
    headSub: '',
    days,
    count,
    showDayHeadings: !single,
    emptyText: single ? `この日の${what}予定はありません。` : `この期間の${what}予定はありません。`,
    notes,
    links,
  };
}

/** 次の予定（「次のバイトはいつ？」「次の給料日はいつ？」） */
function answerNext({ query, today, plans, shifts, statements, payrolls, match, what }) {
  const last = addDays(today, NEXT_SEARCH_DAYS - 1);
  const inRange = (date) => date >= today && date <= last;
  const candidates = {
    // まだ実績にしていない予定だけ（何日も続く予定で、もう始まっているものは今日に置く）
    plans: plans
      .filter((p) => p.status !== 'done' && p.date <= last && planEndDate(p) >= today && match.plan(p))
      .map((p) => ({ date: p.date < today ? today : p.date, item: p })),
    shifts: shifts.filter((s) => inRange(s.date) && match.shift(s)),
    dues: statements.filter((s) => inRange(s.dueDate) && match.due(s)),
    paydays: payrolls.filter((p) => inRange(p.payDate) && match.payday(p)),
  };
  const dates = [
    ...candidates.plans.map((p) => p.date),
    ...candidates.shifts.map((s) => s.date),
    ...candidates.dues.map((s) => s.dueDate),
    ...candidates.paydays.map((p) => p.payDate),
  ].sort();
  const title = `次の${what}予定`;
  const notes = [];

  if (!dates.length) {
    const horizon = horizonNote(last, today);
    if (horizon) notes.push(horizon);
    return {
      type: 'schedule',
      mode: 'next',
      title,
      subtitle: '',
      headline: '見つかりません',
      headSub: '',
      days: [],
      count: 0,
      showDayHeadings: false,
      emptyText: `今日から1年先までに、${what || 'まだ実績にしていない'}予定は見つかりませんでした。`,
      notes,
      links: [],
    };
  }

  const date = dates[0];
  const pick = (list, key) => list.filter((x) => (key ? x[key] : x.date) === date);
  const days = groupByDate({
    plans: candidates.plans.filter((p) => p.date === date),
    shifts: pick(candidates.shifts),
    dues: pick(candidates.dues, 'dueDate'),
    paydays: pick(candidates.paydays, 'payDate'),
  });
  const horizon = horizonNote(date, today);
  if (horizon) notes.push(horizon);
  return {
    type: 'schedule',
    mode: 'next',
    title,
    subtitle: '',
    headline: formatDateLabel(date, { withYear: date.slice(0, 4) !== today.slice(0, 4) }),
    headSub: relativeText(date, today),
    days,
    count: days.reduce((sum, d) => sum + entryCount(d), 0),
    showDayHeadings: false,
    emptyText: '',
    notes,
    links: [
      { href: `#/calendar/day/${date}`, label: 'カレンダーで見る' },
      { href: `#/plan/new/${date}`, label: '＋ 予定を追加' },
    ],
  };
}
