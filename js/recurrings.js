// =============================================================
// recurrings.js : 定期設定（毎月の給料・家賃・サブスク・NISA積立など）【STEP 4】
//
// 【考え方】
//   ・定期設定は「いつ・何が・いくら」発生するかのルールです。
//   ・ルールから、カレンダーの「予定」を自動で作ります（今日から3か月先まで）。
//     予定を作っただけでは、残高・収入・支出は変わりません。
//     実際に支払った・受け取ったときに「実績にする」と、はじめて家計簿と残高に反映されます。
//   ・アプリを開かなかった期間の予定も、次に開いたときにまとめて作ります（予定日を過ぎた予定は「予定日超過」）。
//   ・設定を変更・停止・削除して変わるのは「今日以降の、まだ実績にしていない予定」だけです。
//     過去の予定と、実績（家計簿の記録）は変わりません。
//
// 【同じ予定を二重に作らない仕組み】
//   1. 予定のIDを「rec:設定のID:発生日」の決まった形にする。
//      同じIDの予定はデータベースに1件しか保存できないので、何回作ろうとしても2件目はできない。
//   2. どの日付まで予定を作ったか（generatedThrough）を設定に記録し、次はその翌日から作る。
//   3. 予定を1回分だけ削除したとき（今月はスキップなど）は、その発生日を skippedDates に記録し、作り直さない。
//   4. 予定の作成と generatedThrough の更新は、1つのまとまった処理（トランザクション）で同時に行う。
//      2つのタブで同時に開いても、処理は1つずつ順番に行われる。
//
// 定期設定1件のデータの形：
//   { id, kind('income'|'expense'|'transfer'|'invest'|'event'), name(設定名), amount(円。null なら金額未定),
//     frequency('daily'|'weekly'|'monthly'|'yearly'|'interval'),
//     weekday(0=日〜6=土), monthDay(1〜31。31は月末), month(毎年の月 1〜12),
//     interval(間隔の数), intervalUnit('day'|'week'|'month'),
//     startDate, endDate(null なら終了日なし), weekendRule('none'|'before'|'after'),
//     categoryId, subcategoryId, paymentMethod, accountId, cardId,       … 収入・支出
//     transferKind('transfer'), fromAccountId, toAccountId,               … 振替
//     holdingId, paidBy('account'|'credit'), fromAccountId, cardId,       … 積立
//     labelId, allDay, startTime, endTime, location,                      … ラベル・時刻・場所（すべての種類）【STEP 7】
//     memo, active(有効なら true／停止中なら false), pausedAt,
//     autoComplete(予定日になったら自動で実績にする。最初はオフ), autoCompleteFrom(オンにした日。この日以降の予定だけが対象),
//     generatedThrough(この発生日まで予定を作った), skippedDates(1回分だけ削除した発生日), createdAt, updatedAt }
// 定期設定から作った予定には、recurringId(設定のID) と recurringDate(本来の発生日) を付けます。
//
// 【STEP 7】種類「その他（event）」：毎週の授業・バイトなど、お金が関係ない繰り返しの予定。
//   作る予定は「その他」の予定（カレンダーに表示するだけ。実績にはしない）。自動で実績にする設定はできない。
//   予定のIDは他の種類と同じ「rec:設定のID:発生日」なので、何回作ろうとしても同じ予定が2つできることはない。
// =============================================================

import { STORES, getAll, getAllByIndex, runTransaction } from './db.js';
import { categoryLabel, findCategory } from './categories.js';
import { accountName, findAccount, findHolding, holdingName } from './assets.js';
import { cardName, findCard } from './cards.js';
import { buildTransactionRecord } from './transactions.js';
import { completePlan, isAllDay, planToFormValues, validatePlan } from './plans.js';
import { findLabel } from './labels.js';
import {
  addDays,
  createId,
  dayOfMonth,
  formatDayOfMonth,
  isValidDateString,
  parseDateString,
  shiftMonth,
  throwIfErrors,
  todayString,
  weekendAdjusted,
} from './utils.js';

/** 定期設定の種類 */
export const RECURRING_KINDS = [
  { id: 'income', label: '定期収入', short: '収入', icon: '💰', color: 'green' },
  { id: 'expense', label: '定期支出', short: '支出', icon: '💸', color: 'red' },
  { id: 'transfer', label: '定期的な振替', short: '振替', icon: '🔁', color: 'blue' },
  { id: 'invest', label: '定期的な積立', short: '積立', icon: '📈', color: 'indigo' },
  { id: 'event', label: '繰り返しの予定（その他）', short: 'その他', icon: '📅', color: 'purple' }, // 【STEP 7】
];

/** 繰り返しの周期 */
export const FREQUENCIES = [
  { id: 'monthly', label: '毎月' },
  { id: 'yearly', label: '毎年' },
  { id: 'weekly', label: '毎週' },
  { id: 'daily', label: '毎日' },
  { id: 'interval', label: '間隔を指定' },
];

/** 「間隔を指定」の単位 */
export const INTERVAL_UNITS = [
  { id: 'day', label: '日ごと' },
  { id: 'week', label: '週ごと' },
  { id: 'month', label: 'か月ごと' },
];

/** 発生日が土日のときの扱い（祝日には対応していません） */
export const WEEKEND_RULES = [
  { id: 'none', label: 'そのまま', short: '' },
  { id: 'before', label: '前の平日にする', short: '土日は前の平日' },
  { id: 'after', label: '次の平日にする', short: '土日は次の平日' },
];

export const WEEKDAY_LABELS = ['日', '月', '火', '水', '木', '金', '土'];

/** 予定を何か月先まで作るか */
export const HORIZON_MONTHS = 3;

const MAX_INTERVAL = 99; // 「〇日ごと」などの数の上限
const MAX_PER_RUN = 1000; // 1つの設定から1回に作る予定の上限（安全のため）
const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]; // 各月の最大の日（2月は29日まで選べる）
const LIMITS = { name: 50 };
const cleanText = (value, max) => String(value ?? '').trim().slice(0, max);
const isDay = (n) => Number.isInteger(n) && n >= 1 && n <= 31;

export const recurringKindInfo = (kind) => RECURRING_KINDS.find((k) => k.id === kind) || RECURRING_KINDS[1];

/** 定期設定から作る予定のID（同じ設定・同じ発生日なら必ず同じIDになる） */
export const planIdFor = (recurringId, nominalDate) => `rec:${recurringId}:${nominalDate}`;

/** 予定を作る範囲の最後の日（今日から3か月後） */
export function horizonDate(today = todayString()) {
  return dayOfMonth(shiftMonth(today.slice(0, 7), HORIZON_MONTHS), Number(today.slice(8)));
}

/* ---------------- 手元に置いておく一覧 ---------------- */

let recurrings = [];

export async function loadRecurrings() {
  const list = await getAll(STORES.recurrings);
  recurrings = list.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

export const getRecurrings = () => recurrings;
export const findRecurring = (id) => (id && recurrings.find((r) => r.id === id)) || null;
export const recurringName = (r) => (r ? r.name : '（削除された定期設定）');

/** その定期設定から作った予定（過去・未来・実績済みすべて） */
export function listPlansOfRecurring(recurringId) {
  return getAllByIndex(STORES.plans, 'recurringId', recurringId);
}

/* ---------------- 発生日の計算 ---------------- */

/** 2つの日付の間の日数（b − a） */
function daysBetween(a, b) {
  const [ay, am, ad] = a.split('-').map(Number);
  const [by, bm, bd] = b.split('-').map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000);
}

/** 2つの月の間の月数（'2026-12' → '2027-03' は 3） */
function monthsBetween(a, b) {
  return (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + (Number(b.slice(5, 7)) - Number(a.slice(5, 7)));
}

/**
 * 周期を「何日ごと」または「何か月ごと」の形にそろえる
 * 戻り値：{ unit: 'day', step, base } … base から step 日ごと
 *         { unit: 'month', step, baseMonth, day } … baseMonth から step か月ごとの day 日（その月にない日は月末）
 */
function scheduleOf(rule) {
  const start = rule.startDate;
  if (!isValidDateString(start)) return null;
  const n = Number(rule.interval);
  let unit;
  let step;
  let weekday = null;
  switch (rule.frequency) {
    case 'daily':
      [unit, step] = ['day', 1];
      break;
    case 'weekly':
      [unit, step, weekday] = ['day', 7, rule.weekday];
      break;
    case 'monthly':
      [unit, step] = ['month', 1];
      break;
    case 'yearly':
      [unit, step] = ['month', 12];
      break;
    case 'interval':
      if (!Number.isInteger(n) || n < 1) return null;
      if (rule.intervalUnit === 'week') [unit, step, weekday] = ['day', 7 * n, rule.weekday];
      else if (rule.intervalUnit === 'month') [unit, step] = ['month', n];
      else [unit, step] = ['day', n];
      break;
    default:
      return null;
  }

  if (unit === 'day') {
    let base = start;
    if (weekday !== null && weekday !== undefined) {
      // 開始日以降で、最初のその曜日
      const diff = (Number(weekday) - parseDateString(start).getDay() + 7) % 7;
      base = addDays(start, diff);
    }
    return { unit, step, base };
  }

  const day = Number(rule.monthDay);
  if (!isDay(day)) return null;
  // 開始日以降で、最初の発生日がある月
  let baseMonth = rule.frequency === 'yearly' ? `${start.slice(0, 4)}-${String(rule.month).padStart(2, '0')}` : start.slice(0, 7);
  if (rule.frequency === 'yearly' && monthsBetween(start.slice(0, 7), baseMonth) < 0) baseMonth = shiftMonth(baseMonth, 12);
  if (dayOfMonth(baseMonth, day) < start) baseMonth = shiftMonth(baseMonth, rule.frequency === 'yearly' ? 12 : 1);
  return { unit, step, baseMonth, day };
}

/** k 回目（0 から数える）の発生日 */
function occurrenceAt(schedule, k) {
  if (schedule.unit === 'day') return addDays(schedule.base, k * schedule.step);
  return dayOfMonth(shiftMonth(schedule.baseMonth, k * schedule.step), schedule.day);
}

/** date 以降で最初の発生日が、何回目か */
function firstIndexOnOrAfter(schedule, date) {
  let k;
  if (schedule.unit === 'day') k = Math.ceil(daysBetween(schedule.base, date) / schedule.step);
  else k = Math.ceil(monthsBetween(schedule.baseMonth, date.slice(0, 7)) / schedule.step);
  k = Math.max(0, k);
  while (k > 0 && occurrenceAt(schedule, k - 1) >= date) k -= 1;
  while (occurrenceAt(schedule, k) < date) k += 1;
  return k;
}

/**
 * from〜to の間の「本来の発生日」の一覧（古い順）
 * 開始日より前・終了日より後の日は含めない。毎月31日は、31日がない月では月末になる。
 */
export function nominalDatesBetween(rule, from, to, limit = MAX_PER_RUN) {
  const schedule = scheduleOf(rule);
  if (!schedule) return [];
  const lower = from > rule.startDate ? from : rule.startDate;
  const upper = rule.endDate && rule.endDate < to ? rule.endDate : to;
  if (lower > upper) return [];
  const dates = [];
  for (let k = firstIndexOnOrAfter(schedule, lower); dates.length < limit; k += 1) {
    const date = occurrenceAt(schedule, k);
    if (date > upper) break;
    if (date >= lower) dates.push(date);
  }
  return dates;
}

/** 本来の発生日を、土日の扱いに合わせてずらした日（予定の日付） */
export function actualDateOf(rule, nominalDate) {
  if (rule.weekendRule === 'before') return weekendAdjusted(nominalDate, -1);
  if (rule.weekendRule === 'after') return weekendAdjusted(nominalDate, 1);
  return nominalDate;
}

/**
 * from 以降の発生日を count 件（1回分だけ削除した日は除く）
 * 戻り値：[{ nominal: 本来の発生日, date: 土日をずらした日 }]
 */
export function upcomingOccurrences(rule, from, count = 3) {
  const skipped = new Set(rule.skippedDates || []);
  // 終了日がない設定でも、必要な件数が見つかったところで止まる
  return nominalDatesBetween(rule, from, '2999-12-31', count + skipped.size)
    .filter((nominal) => !skipped.has(nominal))
    .slice(0, count)
    .map((nominal) => ({ nominal, date: actualDateOf(rule, nominal) }));
}

/**
 * 次回発生日（まだ実績にしていない、今日以降の最初の予定日）
 * plans：その設定から作った予定。予定を1回分だけ動かした場合も反映される。
 * 作った予定より先（3か月より先）は、ルールから計算する。停止中・終了済みは null。
 */
export function nextOccurrenceDate(setting, plans = [], today = todayString()) {
  if (!setting.active) return null;
  const candidates = plans.filter((p) => p.status !== 'done' && p.date >= today).map((p) => p.date);
  const from = setting.generatedThrough && setting.generatedThrough >= today ? addDays(setting.generatedThrough, 1) : today;
  const computed = upcomingOccurrences(setting, from, 3).find((o) => o.date >= today);
  if (computed) candidates.push(computed.date);
  candidates.sort();
  return candidates[0] || null;
}

/* ---------------- 表示用の文字 ---------------- */

/** 「毎月25日」「毎年11月1日」「毎週月曜日」「2週ごと・金曜日」など */
export function frequencyText(rule) {
  const weekday = `${WEEKDAY_LABELS[rule.weekday] ?? ''}曜日`;
  const day = rule.monthDay >= 31 ? '月末' : `${rule.monthDay}日`;
  let text;
  switch (rule.frequency) {
    case 'daily':
      text = '毎日';
      break;
    case 'weekly':
      text = `毎週${weekday}`;
      break;
    case 'monthly':
      text = rule.monthDay >= 31 ? '毎月末' : `毎月${day}`;
      break;
    case 'yearly':
      text = `毎年${rule.month}月${rule.monthDay}日`;
      break;
    case 'interval':
      if (rule.intervalUnit === 'week') text = `${rule.interval}週ごと・${weekday}`;
      else if (rule.intervalUnit === 'month') text = `${rule.interval}か月ごと・${formatDayOfMonth(rule.monthDay)}`;
      else text = `${rule.interval}日ごと`;
      break;
    default:
      text = '';
  }
  const weekend = WEEKEND_RULES.find((w) => w.id === rule.weekendRule)?.short;
  return weekend ? `${text}（${weekend}）` : text;
}

/** 定期設定を画面に表示するための情報 { icon, color, title, details } */
export function describeRecurring(setting) {
  const kind = recurringKindInfo(setting.kind);
  let icon = kind.icon;
  let color = kind.color;
  const details = [];
  if (setting.kind === 'expense' || setting.kind === 'income') {
    const category = findCategory(setting.categoryId);
    if (category) {
      icon = category.icon;
      color = category.color;
      details.push(categoryLabel(setting.categoryId, setting.subcategoryId));
    }
    if (setting.paymentMethod === 'credit' && setting.cardId) details.push(`💳${cardName(findCard(setting.cardId))}`);
    else if (setting.accountId) details.push(accountName(findAccount(setting.accountId)));
  } else if (setting.kind === 'transfer') {
    if (setting.fromAccountId || setting.toAccountId) {
      details.push(`${accountName(findAccount(setting.fromAccountId))} → ${accountName(findAccount(setting.toAccountId))}`);
    }
  } else if (setting.kind === 'invest') {
    if (setting.holdingId) details.push(holdingName(findHolding(setting.holdingId)));
    if (setting.paidBy === 'credit') details.push(setting.cardId ? `💳${cardName(findCard(setting.cardId))}` : 'クレジットカード');
    else if (setting.fromAccountId) details.push(`${accountName(findAccount(setting.fromAccountId))}から`);
  }
  // 【STEP 7】ラベル・時刻・場所（「その他」はラベルの色で表示）
  const label = findLabel(setting.labelId);
  if (label) {
    details.push(label.name);
    if (setting.kind === 'event') color = label.color;
  }
  if (!isAllDay(setting)) details.push(`${setting.startTime}〜${setting.endTime || ''}`);
  if (setting.location) details.push(`📍${setting.location}`);
  return { icon, color, title: setting.name, details };
}

/* ---------------- 入力チェック ---------------- */

export function validateRecurring(input, today = todayString()) {
  const errors = {};
  const kind = RECURRING_KINDS.some((k) => k.id === input.kind) ? input.kind : null;
  if (!kind) errors.kind = '種類を選んでください。';
  const name = cleanText(input.name, LIMITS.name);
  if (!name) errors.name = '設定名を入力してください。';

  // 金額・カテゴリー・口座などは、予定と同じチェックを使う（ここで問題がなければ、作る予定も正しい形になる）
  const startDate = input.startDate;
  const { errors: planErrors, value: content } = validatePlan({
    ...input,
    kind: kind || 'expense',
    title: name || '定期設定',
    date: isValidDateString(startDate) ? startDate : today,
    endDate: null, // 定期設定の終了日は「繰り返しの終わり」。作る予定は1日だけの予定にする【STEP 7】
    transferKind: 'transfer', // カードの引き落としは、カードの設定から自動で計算するので定期設定では扱わない
  }, { oneDay: true });
  for (const [field, message] of Object.entries(planErrors)) {
    if (!['kind', 'title', 'date'].includes(field)) errors[field] = message;
  }

  // ---------- 周期 ----------
  const frequency = FREQUENCIES.some((f) => f.id === input.frequency) ? input.frequency : null;
  if (!frequency) errors.frequency = '繰り返しの周期を選んでください。';
  const schedule = { frequency, weekday: null, monthDay: null, month: null, interval: null, intervalUnit: null };
  if (frequency === 'interval') {
    schedule.intervalUnit = INTERVAL_UNITS.some((u) => u.id === input.intervalUnit) ? input.intervalUnit : null;
    if (!schedule.intervalUnit) errors.intervalUnit = '間隔の単位を選んでください。';
    const n = Number(input.interval);
    if (!Number.isInteger(n) || n < 1 || n > MAX_INTERVAL) errors.interval = `間隔は1〜${MAX_INTERVAL}の数で入力してください。`;
    schedule.interval = Number.isInteger(n) ? n : null;
  }
  const needWeekday = frequency === 'weekly' || (frequency === 'interval' && schedule.intervalUnit === 'week');
  const needDay = frequency === 'monthly' || frequency === 'yearly' || (frequency === 'interval' && schedule.intervalUnit === 'month');
  if (needWeekday) {
    const w = Number(input.weekday);
    if (!Number.isInteger(w) || w < 0 || w > 6) errors.weekday = '曜日を選んでください。';
    else schedule.weekday = w;
  }
  if (needDay) {
    const d = Number(input.monthDay);
    if (!isDay(d)) errors.monthDay = '日にちを選んでください。';
    else schedule.monthDay = d;
  }
  if (frequency === 'yearly') {
    const m = Number(input.month);
    if (!Number.isInteger(m) || m < 1 || m > 12) errors.month = '月を選んでください。';
    else {
      schedule.month = m;
      if (schedule.monthDay && schedule.monthDay > MONTH_DAYS[m - 1]) errors.monthDay = `${m}月に${schedule.monthDay}日はありません。`;
    }
  }

  // ---------- 開始日・終了日・土日の扱い ----------
  if (!isValidDateString(startDate)) errors.startDate = '開始日を正しく入力してください。';
  const endDate = input.endDate || null;
  if (endDate && !isValidDateString(endDate)) errors.endDate = '終了日を正しく入力してください。';
  else if (endDate && !errors.startDate && endDate < startDate) errors.endDate = '終了日は開始日と同じか、後の日にしてください。';
  const weekendRule = WEEKEND_RULES.some((w) => w.id === input.weekendRule) ? input.weekendRule : 'none';

  const value = {
    kind,
    name,
    amount: content.amount,
    ...schedule,
    startDate,
    endDate,
    weekendRule,
    categoryId: content.categoryId,
    subcategoryId: content.subcategoryId,
    paymentMethod: content.paymentMethod,
    accountId: content.accountId,
    cardId: content.cardId,
    transferKind: kind === 'transfer' ? 'transfer' : null,
    fromAccountId: content.fromAccountId,
    toAccountId: content.toAccountId,
    holdingId: content.holdingId,
    paidBy: content.paidBy,
    memo: content.memo,
    // 【STEP 7】ラベル・時刻・場所（作る予定にコピーする）
    labelId: content.labelId,
    allDay: content.allDay,
    startTime: content.startTime,
    endTime: content.endTime,
    location: content.location,
    autoComplete: kind === 'event' ? false : Boolean(input.autoComplete), // 「その他」の予定は実績にしないので、自動で実績にもしない
  };

  // 終了日までに1回も発生しない設定は保存しない
  const scheduleOk = !['frequency', 'interval', 'intervalUnit', 'weekday', 'monthDay', 'month', 'startDate', 'endDate'].some((f) => errors[f]);
  if (scheduleOk && endDate && nominalDatesBetween(value, startDate, endDate, 1).length === 0) {
    errors.endDate = '開始日から終了日までの間に、発生する日がありません。';
  }

  // 自動で実績にする場合は、家計簿に記録できるだけの項目がそろっていること
  // （足りない項目は、金額もカテゴリーなども一度にまとめて知らせる）
  if (value.autoComplete && kind && Object.keys(errors).length === 0) {
    if (value.amount === null) errors.amount = '自動で実績にする場合は、金額を入力してください。';
    try {
      buildTransactionRecord(transactionInputFor({ ...content, amount: value.amount ?? 1, kind, title: name }, today));
    } catch (error) {
      if (!error.fieldErrors) throw error;
      Object.assign(errors, error.fieldErrors);
    }
    if (Object.keys(errors).length > 0) {
      errors.autoComplete = '自動で実績にするには、金額・カテゴリー・支払方法・口座など、家計簿に記録するのに必要な項目をすべて選んでください。';
    }
  }
  return { errors, value };
}

/** 予定を、家計簿に記録するときの入力の形にする（自動で実績にするとき・入力チェック用） */
function transactionInputFor(plan, today) {
  // 定期設定の名前を「店舗・サービス名」として記録する（履歴で「Amazon Prime」などと表示されるように）
  return { ...planToFormValues(plan, today), store: plan.title };
}

/* ---------------- 予定を作る ---------------- */

/** 定期設定から、1回分の予定を作る */
function planFromSetting(setting, nominalDate, date, now) {
  // endDate：定期設定の終了日を、予定の「何日も続く予定の最終日」と取り違えないよう、空にしておく【STEP 7】
  const { value } = validatePlan({ ...setting, title: setting.name, date, endDate: null }, { oneDay: true });
  return {
    ...value,
    id: planIdFor(setting.id, nominalDate),
    recurringId: setting.id,
    recurringDate: nominalDate,
    status: 'planned',
    transactionId: null,
    doneAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * 1つの定期設定の予定を、through の日（本来の発生日）まで作る（データベースの処理の中で使う）
 * notBefore：この日より前の日付になる予定は作らない（新規登録・変更・再開のときは今日）
 * 戻り値：generatedThrough を更新した設定
 */
function generateInTx(tx, setting, { through, notBefore = null, now, onCreate = () => {} }) {
  const plans = tx.objectStore(STORES.plans);
  const from = setting.generatedThrough ? addDays(setting.generatedThrough, 1) : setting.startDate;
  const skipped = new Set(setting.skippedDates || []);
  const dates = nominalDatesBetween(setting, from, through);
  // 上限まで作ったときは、作り終えた日までを記録する（残りは次回に作る）
  if (dates.length >= MAX_PER_RUN) through = dates[dates.length - 1];
  for (const nominal of dates) {
    if (skipped.has(nominal)) continue; // 1回分だけ削除した予定は作り直さない
    const date = actualDateOf(setting, nominal);
    if (notBefore && date < notBefore) continue;
    const request = plans.add(planFromSetting(setting, nominal, date, now)); // add：同じIDの予定があれば作らない
    request.onsuccess = onCreate;
    request.onerror = (event) => {
      // すでに同じ予定がある（実績にした予定など）→ 作らずに続ける（処理全体は止めない）
      event.preventDefault();
      event.stopPropagation();
    };
  }
  const generatedThrough = setting.generatedThrough && setting.generatedThrough > through ? setting.generatedThrough : through;
  return { ...setting, generatedThrough };
}

/**
 * 「今日以降の、まだ実績にしていない予定」を削除する（設定の変更・停止・削除のとき）
 * 過去の予定（予定日超過のものも含む）と、実績にした予定は残す。
 * 削除が終わってから then を実行する（同じIDの予定を作り直すときに、削除より先に作らないように）
 */
function removeFuturePlansInTx(tx, recurringId, today, then = () => {}) {
  const plans = tx.objectStore(STORES.plans);
  const request = plans.index('recurringId').getAll(recurringId);
  request.onsuccess = () => {
    let removed = 0;
    for (const plan of request.result) {
      if (isFuturePlan(plan, today)) {
        plans.delete(plan.id);
        removed += 1;
      }
    }
    then(removed);
  };
}

/** 今日以降の、まだ実績にしていない予定か */
export const isFuturePlan = (plan, today = todayString()) =>
  plan.status !== 'done' && plan.date >= today && (plan.recurringDate || plan.date) >= today;

/** 今日以降の、まだ実績にしていない予定の数（変更・停止・削除の確認画面で使う） */
export async function countFuturePlans(recurringId, today = todayString()) {
  const plans = await listPlansOfRecurring(recurringId);
  return plans.filter((p) => isFuturePlan(p, today)).length;
}

/**
 * すべての有効な定期設定について、予定を3か月先まで作る（アプリの起動時・日付が変わったとき）
 * アプリを開かなかった期間の分も、前回作った日の翌日から漏れなく作る。
 */
export async function generateAllPlans(today = todayString()) {
  const through = horizonDate(today);
  const now = new Date().toISOString();
  let created = 0;
  await runTransaction([STORES.recurrings, STORES.plans], 'readwrite', (tx) => {
    const store = tx.objectStore(STORES.recurrings);
    const request = store.getAll();
    request.onsuccess = () => {
      for (const setting of request.result) {
        if (!setting.active) continue;
        if (setting.generatedThrough && setting.generatedThrough >= through) continue; // 作り終えている
        store.put(generateInTx(tx, setting, { through, now, onCreate: () => (created += 1) }));
      }
    };
  });
  await loadRecurrings();
  return created;
}

/**
 * 「自動で実績にする」がオンの設定の、予定日が来た予定を実績にする
 * ・オンにした日より前の予定は対象にしない
 * ・実績にした記録を削除した予定（noAutoComplete）は、もう自動では実績にしない
 * ・実績にする処理は STEP 3 と同じ（予定がすでに実績なら保存しない＝二重登録の防止）
 */
export async function autoCompleteDuePlans(today = todayString()) {
  let completed = 0;
  let failed = 0;
  for (const setting of getRecurrings()) {
    if (!setting.active || !setting.autoComplete || !setting.autoCompleteFrom) continue;
    const plans = await listPlansOfRecurring(setting.id);
    const due = plans
      .filter((p) => p.status !== 'done' && !p.noAutoComplete && p.amount && p.date <= today && p.date >= setting.autoCompleteFrom)
      .sort((a, b) => a.date.localeCompare(b.date));
    for (const plan of due) {
      try {
        await completePlan(plan.id, transactionInputFor(plan, today));
        completed += 1;
      } catch (error) {
        if (error.code === 'done' || error.code === 'missing') continue; // 別のタブで先に実績にした など
        console.warn('自動で実績にできませんでした', plan, error);
        failed += 1;
      }
    }
  }
  return { completed, failed };
}

let lastRunDay = null;
let running = null;

/**
 * 今日の分の「予定の自動作成・自動で実績にする」が済んでいなければ行う
 * （同じ日に何度呼んでも、実際に処理するのは1回だけ）
 * 戻り値：{ created, completed, failed } / すでに済んでいれば null
 */
export function runDailyRecurringTasks() {
  const today = todayString();
  if (lastRunDay === today) return Promise.resolve(null);
  if (running) return running;
  running = (async () => {
    try {
      const created = await generateAllPlans(today);
      const { completed, failed } = await autoCompleteDuePlans(today);
      return { created, completed, failed };
    } finally {
      lastRunDay = today; // 失敗しても、同じ日に何度もエラーを出さない（次に起動したときにもう一度行う）
      running = null;
    }
  })();
  return running;
}

/* ---------------- 保存・停止・再開・削除 ---------------- */

/**
 * 定期設定を保存する（新規・編集）
 * 編集したときは、今日以降のまだ実績にしていない予定を削除して、新しい内容で作り直す。
 * 過去の予定と実績はそのまま（金額を変えても、変更前の記録の金額は変わらない）。
 */
export async function saveRecurring(input, existing = null, today = todayString()) {
  const { errors, value } = validateRecurring(input, today);
  throwIfErrors(errors);
  const now = new Date().toISOString();
  const id = existing?.id || createId();
  let saved = null;
  let failure = null;
  try {
    await runTransaction([STORES.recurrings, STORES.plans], 'readwrite', (tx) => {
      const store = tx.objectStore(STORES.recurrings);
      const request = store.get(id);
      request.onsuccess = () => {
        const current = request.result || null; // 保存する直前の最新の内容（1回分だけ削除した日などを引き継ぐ）
        if (existing && !current) {
          failure = new Error('定期設定が見つかりません。削除された可能性があります。');
          tx.abort();
          return;
        }
        const keepAutoFrom = current?.autoComplete && current.autoCompleteFrom;
        const record = {
          ...(current || {}),
          ...value,
          id,
          active: current ? current.active : true,
          pausedAt: current?.pausedAt || null,
          autoCompleteFrom: value.autoComplete ? (keepAutoFrom ? current.autoCompleteFrom : today) : null,
          skippedDates: (current?.skippedDates || []).filter((d) => d >= today), // 過去の分はもう使わないので片付ける
          generatedThrough: addDays(today, -1), // 今日以降の分を、新しい内容で作り直す
          createdAt: current?.createdAt || now,
          updatedAt: now,
        };
        removeFuturePlansInTx(tx, id, today, () => {
          saved = record.active ? generateInTx(tx, record, { through: horizonDate(today), notBefore: today, now }) : record;
          store.put(saved);
        });
      };
    });
  } catch (error) {
    throw failure || error;
  }
  await loadRecurrings();
  return saved;
}

/** 一時停止：今日以降のまだ実績にしていない予定を削除し、予定を作らなくする */
export async function pauseRecurring(id, today = todayString()) {
  let removed = 0;
  await updateInTx(id, (tx, store, current) => {
    removeFuturePlansInTx(tx, id, today, (count) => {
      removed = count;
      const yesterday = addDays(today, -1);
      store.put({
        ...current,
        active: false,
        pausedAt: new Date().toISOString(),
        generatedThrough: current.generatedThrough && current.generatedThrough < yesterday ? current.generatedThrough : yesterday,
        updatedAt: new Date().toISOString(),
      });
    });
  });
  await loadRecurrings();
  return removed;
}

/** 再開：停止していた期間の分は作らず、今日以降の分を作る */
export async function resumeRecurring(id, today = todayString()) {
  const now = new Date().toISOString();
  await updateInTx(id, (tx, store, current) => {
    const yesterday = addDays(today, -1);
    const record = {
      ...current,
      active: true,
      pausedAt: null,
      generatedThrough: current.generatedThrough && current.generatedThrough > yesterday ? current.generatedThrough : yesterday,
      updatedAt: now,
    };
    store.put(generateInTx(tx, record, { through: horizonDate(today), notBefore: today, now }));
  });
  await loadRecurrings();
}

/** 削除：今日以降のまだ実績にしていない予定も削除する（過去の予定と実績は残す） */
export async function deleteRecurring(id, today = todayString()) {
  await updateInTx(id, (tx, store) => {
    removeFuturePlansInTx(tx, id, today, () => store.delete(id));
  });
  await loadRecurrings();
}

/** 最新の設定を読んでから変更する共通部分（設定が見つからなければエラー） */
async function updateInTx(id, work) {
  let failure = null;
  try {
    await runTransaction([STORES.recurrings, STORES.plans], 'readwrite', (tx) => {
      const store = tx.objectStore(STORES.recurrings);
      const request = store.get(id);
      request.onsuccess = () => {
        if (!request.result) {
          failure = new Error('定期設定が見つかりません。削除された可能性があります。');
          tx.abort();
          return;
        }
        work(tx, store, request.result);
      };
    });
  } catch (error) {
    throw failure || error;
  }
}

/** その口座・投資商品・カードを使っている定期設定の数（削除できるかの確認用） */
export async function countRecurringsUsing({ accountId = null, holdingId = null, cardId = null }) {
  const list = await getAll(STORES.recurrings);
  return list.filter(
    (r) =>
      (accountId && (r.accountId === accountId || r.fromAccountId === accountId || r.toAccountId === accountId)) ||
      (holdingId && r.holdingId === holdingId) ||
      (cardId && r.cardId === cardId),
  ).length;
}
