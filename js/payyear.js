// =============================================================
// payyear.js : 年間の給料の合計と、自分で決めた上限の計算【STEP 10-2】
//
// 【考え方】
//   ・1月〜12月の「給料日」で年を分けます（12月に働いて1月に受け取る給料は、翌年に入る）。
//   ・締め分ごとの金額は、次の順で、あるものを使います。
//       1. 総支給額（「実際の給料を入力」で入れた、税金などを引く前の金額）
//       2. シフトから計算した見込み（税金などを引く前）
//       3. 振り込まれた金額（手取り。1と2がないときだけ）
//   ・上限の金額は、使う人が自分で決めて入れます（税金・社会保険・扶養などで違い、制度も変わるため）。
//   ・計算するだけです。シフト・収入・残高のデータは変えません。
//
// 設定の形（meta の 'payLimit'）：
//   { amount: 上限の金額（決めていなければ null）, includeTransport: 交通費を含めるか,
//     extra: { '2026': アプリに入れていない給料の金額 } }
// =============================================================

import { getMeta, setMeta } from './db.js';
import { buildPayrolls, getActiveJobs, highestWage, payDateFor, payPeriod } from './jobs.js';
import { addDays, moneyError, shiftMonth, throwIfErrors, todayString } from './utils.js';

const SETTINGS_KEY = 'payLimit';
export const YEAR_MIN = 2000;
export const YEAR_MAX = 2100;
export const isValidYear = (text) => /^\d{4}$/.test(String(text || '')) && Number(text) >= YEAR_MIN && Number(text) <= YEAR_MAX;

/** 金額の決め方の説明 */
export const PAY_SOURCES = { gross: '総支給額', estimate: '見込み', net: '振込額' };

export async function getPayLimit() {
  const saved = (await getMeta(SETTINGS_KEY)) || {};
  return { amount: saved.amount || null, includeTransport: saved.includeTransport !== false, extra: { ...(saved.extra || {}) } };
}

/** 設定の一部を保存する（changes：{ amount } ／ { includeTransport } ／ { extra: { '2026': 金額 } }） */
export async function savePayLimit(changes) {
  const errors = {};
  if (changes.amount) {
    const error = moneyError(changes.amount, { label: '上限の金額', allowZero: false });
    if (error) errors.amount = error;
  }
  for (const value of Object.values(changes.extra || {})) {
    const error = value ? moneyError(value, { label: 'アプリに入れていない給料' }) : '';
    if (error) errors.extra = error;
  }
  throwIfErrors(errors);
  const now = await getPayLimit();
  const next = { ...now, ...changes, extra: { ...now.extra, ...(changes.extra || {}) } };
  for (const [year, value] of Object.entries(next.extra)) if (!value) delete next.extra[year];
  await setMeta(SETTINGS_KEY, next);
  return next;
}

/** 締め分1つの金額と、何の金額か。交通費を含めないときは、シフトの交通費を引く */
export function payrollAmount(payroll, includeTransport) {
  const { payment, estimate, shifts } = payroll;
  const gross = payment?.grossPay;
  let source = 'estimate';
  let amount = estimate;
  if (gross !== null && gross !== undefined) [source, amount] = ['gross', gross];
  else if (!estimate && payment) [source, amount] = ['net', payment.amount];
  if (!includeTransport) amount = Math.max(0, amount - shifts.reduce((sum, s) => sum + (Number(s.transport) || 0), 0));
  return { amount, source };
}

/** その年の給料になる、最後の働く日（例：月末締め・翌月25日払いなら11月30日） */
export function lastWorkDateFor(job, year) {
  for (let month = `${year}-12`; ; month = shiftMonth(month, -1)) {
    if (payDateFor(job, month).slice(0, 4) <= String(year)) return payPeriod(job, month).end;
  }
}

/**
 * 1年分の給料をまとめる
 * 戻り値：{ year, total（合計）, paid（実際の給料を入力済みの分）, expected（まだの分）, extra（アプリに入れていない分）,
 *   months: [{ key, amount, cumulative（その月までの累計）, items }]（12か月分）,
 *   jobs: [{ job, amount, count }]（多い順）, hasNet（手取りで数えた分があるか）,
 *   limit, remaining（上限までの残り。マイナスなら超えている）, ratio, overMonth（上限を超える月。超えなければ null）,
 *   hours: [{ job, hours（あと何時間）, lastDate（この日までに働いた分が今年の給料）}] }
 */
export function payYear(shifts, transactions, year, settings, today = todayString()) {
  const y = String(year);
  const { amount: limit, includeTransport } = settings;
  const extra = settings.extra[y] || 0;
  const items = buildPayrolls(shifts, transactions, { today })
    .filter((p) => p.payDate.slice(0, 4) === y && (p.payment || p.estimate > 0))
    .map((p) => ({ payroll: p, ...payrollAmount(p, includeTransport) }));

  let cumulative = extra; // アプリに入れていない分は、年の初めに足しておく
  let overMonth = null;
  const months = Array.from({ length: 12 }, (_, i) => {
    const key = `${y}-${String(i + 1).padStart(2, '0')}`;
    const list = items.filter((item) => item.payroll.payDate.slice(0, 7) === key);
    const amount = list.reduce((sum, item) => sum + item.amount, 0);
    cumulative += amount;
    if (limit && !overMonth && amount && cumulative > limit) overMonth = key;
    return { key, amount, cumulative, items: list };
  });

  const jobs = new Map();
  for (const { payroll, amount } of items) {
    const row = jobs.get(payroll.job.id) || { job: payroll.job, amount: 0, count: 0 };
    row.amount += amount;
    row.count += 1;
    jobs.set(payroll.job.id, row);
  }
  const paid = items.filter((item) => item.payroll.payment).reduce((sum, item) => sum + item.amount, 0);
  const remaining = limit ? limit - cumulative : null;

  return {
    year: Number(y),
    total: cumulative,
    paid,
    expected: cumulative - extra - paid,
    extra,
    months,
    jobs: [...jobs.values()].sort((a, b) => b.amount - a.amount),
    hasNet: items.some((item) => item.source === 'net'),
    limit,
    remaining,
    ratio: limit ? cumulative / limit : 0,
    overMonth: overMonth || (limit && extra > limit ? `${y}-01` : null),
    hours:
      limit && remaining > 0
        ? getActiveJobs()
            .map((job) => ({ job, firstDate: addDays(lastWorkDateFor(job, Number(y) - 1), 1), lastDate: lastWorkDateFor(job, y) }))
            .filter((row) => row.lastDate >= today)
            // 昇給・特別時給があるときは、その年の給料になる期間（今日から先）で、いちばん高い時給で計算する（働ける時間を多く見積もらないため）【STEP 13】
            .map(({ job, firstDate, lastDate }) => ({ job, lastDate, hours: Math.floor(remaining / highestWage(job, firstDate > today ? firstDate : today, lastDate)) }))
        : [],
  };
}

/** バイト先と結び付いていない「給与」の収入（合計に入らないことを知らせるため） */
export function unlinkedSalaries(transactions, year) {
  const list = transactions.filter((t) => t.type === 'income' && t.categoryId === 'inc-salary' && !t.jobId && t.date.slice(0, 4) === String(year));
  return { count: list.length, amount: list.reduce((sum, t) => sum + t.amount, 0) };
}
