// =============================================================
// jobs.js : バイト先・シフト・給料の見込みの計算
//
// 【考え方】
//   ・バイト先ごとに、時給・締め日・給料日などを登録する。
//   ・働いた日の時間（シフト）を登録すると、給料の「見込み」を自動で計算する。
//     見込みは家計簿の収入には入らない（残高も変わらない）。
//   ・実際に給料が振り込まれたら「実際の給料を入力」で収入として記録する。
//     → このとき初めて収入・残高に反映される。
//   ・同じバイト先の同じ期間の給料は、1回しか記録できない（二重登録の防止）。
//
// バイト先1件のデータの形：
//   { id, name, color, hourlyWage(時給), nightPremium(深夜手当 22〜5時 25%増), overtimePremium(1日8時間を超えた分 25%増),
//     transport(1日あたりの交通費), closingDay(締め日 1〜31。31は月末), payDay(給料日 1〜31。31は月末),
//     payMonthOffset(0 = 当月、1 = 翌月、2 = 翌々月), payWeekendShift(土日なら前の平日), accountId(振込先),
//     shiftPatterns(よく使う時間 [{ id, name('早番'), start, end, breakMinutes }]。登録していなければ項目なし)【STEP 10-2】,
//     wageChanges(昇給・特別時給 [{ id, wage, from('2027-04-01'), to('2027-04-10' ／ null) }]。登録していなければ項目なし)【STEP 13】,
//       to が null … 昇給（from の日からずっと） ／ to がある … 特別時給（from〜to の間だけ）
//     memo, archived, createdAt, updatedAt }
// シフト1件のデータの形：
//   { id, jobId, date(働き始めた日), start('09:00'), end('18:00'。開始より前なら翌日の時刻), breakMinutes(休憩・分),
//     hourlyWage(その日の時給), transport(その日の交通費), memo, createdAt, updatedAt }
// =============================================================

import { STORES, deleteOne, getAll, getAllByIndex, getAllInRange, getOne, putOne, runTransaction } from './db.js';
import { findAccount } from './assets.js';
import {
  addDays,
  createId,
  dayOfMonth,
  formatDayOfMonth,
  isValidDateString,
  isValidMonthKey,
  shiftMonth,
  throwIfErrors,
  todayString,
  weekendAdjusted,
} from './utils.js';

const LIMITS = { name: 50, memo: 1000, shiftMemo: 200, patternName: 20 };
const MAX_WAGE = 100000; // 時給・交通費の上限（入力ミス防止）
const cleanText = (value, max) => String(value ?? '').trim().slice(0, max);

export const BREAK_OPTIONS = [0, 15, 30, 45, 60, 75, 90, 120, 150, 180]; // 休憩の選択肢（分）
export const MAX_PATTERNS = 10; // よく使う時間は、バイト先ごとに10件まで
export const MAX_BULK_DATES = 100; // まとめて登録できる日数
export const MAX_WAGE_CHANGES = 50; // 昇給・特別時給は、バイト先ごとに合わせて50件まで

/** 給料日の月（締めた月から何か月後か） */
export const PAY_MONTH_OPTIONS = [
  { value: 0, label: '当月' },
  { value: 1, label: '翌月' },
  { value: 2, label: '翌々月' },
];

/** バイト先の色（カレンダーの印に使う） */
export const JOB_COLORS = ['teal', 'orange', 'pink', 'indigo', 'green', 'brown', 'cyan', 'purple'];
export const JOB_COLOR_NAMES = { teal: '水色', orange: 'オレンジ', pink: 'ピンク', indigo: '藍色', green: '緑', brown: '茶色', cyan: '空色', purple: '紫' };

/* ---------------- 手元に置いておく一覧 ---------------- */

let jobs = [];

export async function loadJobs() {
  const list = await getAll(STORES.jobs);
  jobs = list.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

export const getJobs = () => jobs;
export const getActiveJobs = () => jobs.filter((j) => !j.archived);
export const findJob = (id) => (id && jobs.find((j) => j.id === id)) || null;
export const jobName = (job) => (job ? job.name : '（削除されたバイト先）');

/** 「月末締め・翌月25日払い」のような説明 */
export function payRuleText(job) {
  const month = PAY_MONTH_OPTIONS.find((o) => o.value === job.payMonthOffset)?.label || '翌月';
  return `${formatDayOfMonth(job.closingDay)}締め・${month}${formatDayOfMonth(job.payDay)}払い`;
}

/* ---------------- バイト先の入力チェック・保存 ---------------- */

const isDay = (n) => Number.isInteger(n) && n >= 1 && n <= 31;
const yenError = (value, label, { allowZero = true } = {}) => {
  const n = Number(value);
  if (value === null || value === undefined || value === '' || !Number.isInteger(n)) return `${label}を入力してください。`;
  if (n < 0 || (!allowZero && n === 0)) return `${label}は${allowZero ? 0 : 1}円以上で入力してください。`;
  if (n > MAX_WAGE) return `${label}が大きすぎます。入力内容を確認してください。`;
  return '';
};

export function validateJob(input) {
  const errors = {};
  const value = {
    name: cleanText(input.name, LIMITS.name),
    color: JOB_COLORS.includes(input.color) ? input.color : JOB_COLORS[0],
    hourlyWage: input.hourlyWage,
    nightPremium: input.nightPremium !== false,
    overtimePremium: input.overtimePremium !== false,
    transport: input.transport ?? 0,
    closingDay: Number(input.closingDay),
    payDay: Number(input.payDay),
    payMonthOffset: Number(input.payMonthOffset),
    payWeekendShift: input.payWeekendShift !== false,
    accountId: input.accountId || null,
    memo: cleanText(input.memo, LIMITS.memo),
    archived: Boolean(input.archived),
  };
  if (!value.name) errors.name = 'バイト先の名前を入力してください。';
  const wageError = yenError(value.hourlyWage, '時給', { allowZero: false });
  if (wageError) errors.hourlyWage = wageError;
  const transportError = yenError(value.transport, '交通費');
  if (transportError) errors.transport = transportError;
  if (!isDay(value.closingDay)) errors.closingDay = '締め日を選んでください。';
  if (!isDay(value.payDay)) errors.payDay = '給料日を選んでください。';
  if (!PAY_MONTH_OPTIONS.some((o) => o.value === value.payMonthOffset)) errors.payMonthOffset = '給料日の月を選んでください。';
  // 当月払いのときは、給料日が締め日より後でないとおかしい（例：15日締め・当月25日払いはOK）
  if (!errors.closingDay && !errors.payDay && value.payMonthOffset === 0 && value.payDay <= value.closingDay) {
    errors.payDay = '当月払いの場合、給料日は締め日より後の日にしてください。';
  }
  if (value.accountId && !findAccount(value.accountId)) errors.accountId = '選んだ口座が見つかりません。';
  // よく使う時間（指定がないときは、登録済みのものを変えない）【STEP 10-2】
  if (input.shiftPatterns !== undefined) {
    const patterns = validatePatterns(input.shiftPatterns);
    if (patterns.error) errors.shiftPatterns = patterns.error;
    value.shiftPatterns = patterns.value;
  }
  // 昇給・特別時給（指定がないときは、登録済みのものを変えない）【STEP 13】
  if (input.wageChanges !== undefined) {
    const changes = validateWageChanges(input.wageChanges);
    if (changes.error) errors.wageChanges = changes.error;
    value.wageChanges = changes.value;
  }
  return { errors, value };
}

/* ---------------- 昇給・特別時給【STEP 13】 ---------------- */

/** そのバイト先の「昇給・特別時給」 */
export const getWageChanges = (job) => (Array.isArray(job?.wageChanges) ? job.wageChanges : []);

/** 特別時給（期間が決まっているもの）か。そうでなければ昇給 */
export const isSpecialWage = (change) => Boolean(change?.to);

/**
 * その日の時給を調べる
 * 特別時給の期間中 → 特別時給 ／ それ以外 → その日までで、いちばん新しい昇給 ／ どちらもなければ基本の時給
 * 戻り値：{ wage, change（使った昇給・特別時給。基本の時給のときは null） }
 */
export function wageInfoOn(job, date) {
  const started = getWageChanges(job).filter((c) => c.from <= date);
  const special = started.find((c) => isSpecialWage(c) && date <= c.to);
  const raise = started.filter((c) => !isSpecialWage(c)).sort((a, b) => b.from.localeCompare(a.from))[0];
  const change = special || raise || null;
  return { wage: Number(change ? change.wage : job?.hourlyWage) || 0, change };
}

export const wageOn = (job, date) => wageInfoOn(job, date).wage;

/** その日の、ふだんの時給（昇給は入れて、特別時給は入れない） */
export const regularWageOn = (job, date) => wageOn({ ...job, wageChanges: getWageChanges(job).filter((c) => !isSpecialWage(c)) }, date);

/** from〜to の間で、いちばん高い時給（「あと何時間働けるか」を多く見積もらないため） */
export function highestWage(job, from, to) {
  // 時給が変わる可能性がある日（始まる日と、特別時給が終わった次の日）だけ調べればよい
  const days = getWageChanges(job).flatMap((c) => [c.from, ...(isSpecialWage(c) ? [addDays(c.to, 1)] : [])]);
  return Math.max(...[from, ...days.filter((d) => d > from && d <= to)].map((d) => wageOn(job, d)));
}

/** '2027-04-01' → '4/1'（今年でなければ '2027/4/1'） */
const wageDate = (date) => `${date.slice(0, 4) === todayString().slice(0, 4) ? '' : `${date.slice(0, 4)}/`}${Number(date.slice(5, 7))}/${Number(date.slice(8))}`;

/** 「昇給 2027/4/1〜」「特別時給 12/29〜2027/1/3」 */
export function wageChangeLabel(change) {
  if (!isSpecialWage(change)) return `昇給 ${wageDate(change.from)}〜`;
  return `特別時給 ${wageDate(change.from)}${change.to === change.from ? '' : `〜${change.to.slice(0, 4) === change.from.slice(0, 4) ? wageDate(change.to).replace(/^\d{4}\//, '') : wageDate(change.to)}`}`;
}

/** 昇給・特別時給の一覧をチェックする（日付の早い順に並べる）。戻り値：{ error（なければ空）, value } */
function validateWageChanges(list) {
  let error = list.length > MAX_WAGE_CHANGES ? `昇給・特別時給は、合わせて${MAX_WAGE_CHANGES}件までです。` : '';
  const fail = (index, text) => {
    if (!error) error = `${index + 1}件目：${text}`;
  };
  const value = [];
  list.forEach((c, i) => {
    const special = Boolean(c.special ?? c.to);
    const item = { id: c.id || createId(), wage: Number(c.wage), from: c.from, to: special ? c.to : null };
    const wageError = yenError(c.wage, special ? '特別時給' : '昇給後の時給', { allowZero: false });
    if (wageError) fail(i, wageError);
    if (!isValidDateString(item.from)) fail(i, `${special ? '始まる日' : 'いつから昇給するか'}を選んでください。`);
    else if (special && !isValidDateString(item.to)) fail(i, '終わる日を選んでください。');
    else if (special && item.to < item.from) fail(i, '終わる日は、始まる日と同じか、後の日にしてください。');
    else if (special && value.some((o) => isSpecialWage(o) && o.from <= item.to && item.from <= o.to)) fail(i, 'ほかの特別時給と期間が重なっています。');
    else if (!special && value.some((o) => !isSpecialWage(o) && o.from === item.from)) fail(i, '同じ日からの昇給が、もう登録されています。');
    value.push(item);
  });
  if (!error) value.sort((a, b) => a.from.localeCompare(b.from));
  return { error, value };
}

/**
 * 昇給・特別時給を変えたとき、時給を合わせたほうがよい登録済みのシフトを調べる
 * ・シフトの時給が、変更前に自動で入る時給と同じもの（自分で打ち込んだ時給のシフトは変えない）
 * ・実際の給料をまだ入力していないもの（記録が終わった給料の見込みは変えない）
 * ・基本の時給だけを変えたときは、今までどおり何も変えない
 * 戻り値：[{ id, date, oldWage, newWage }]（日付の早い順）
 */
export async function findShiftsToRewage(existing, input) {
  const { errors, value } = validateJob(input);
  throwIfErrors(errors);
  const next = { ...existing, ...value };
  const [shifts, transactions] = await Promise.all([getAllByIndex(STORES.shifts, 'jobId', existing.id), getAll(STORES.transactions)]);
  const unpaid = buildPayrolls(shifts, transactions, { jobList: [existing] }).filter((p) => !p.payment);
  return unpaid
    .flatMap((p) => p.shifts)
    .map((s) => {
      const before = wageInfoOn(existing, s.date);
      const after = wageInfoOn(next, s.date);
      const target = (before.change || after.change) && s.hourlyWage === before.wage && after.wage !== before.wage;
      return target ? { id: s.id, date: s.date, oldWage: before.wage, newWage: after.wage } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.date.localeCompare(b.date));
}

/* ---------------- よく使う時間【STEP 10-2】 ---------------- */

/** そのバイト先の「よく使う時間」 */
export const getShiftPatterns = (job) => (Array.isArray(job?.shiftPatterns) ? job.shiftPatterns : []);

/** 同じ時間かどうかを比べるための文字（例：'09:00|14:00|0'） */
export const patternKey = (p) => `${p.start}|${p.end}|${Number(p.breakMinutes) || 0}`;

/** よく使う時間の一覧をチェックする。戻り値：{ error（なければ空）, value } */
function validatePatterns(list) {
  const value = [];
  let error = '';
  const fail = (index, text) => {
    if (!error) error = `${index + 1}件目：${text}`;
  };
  if (list.length > MAX_PATTERNS) error = `よく使う時間は${MAX_PATTERNS}件までです。`;
  list.forEach((p, i) => {
    const { errors, breakMinutes } = validateTimes(p);
    const item = { id: p.id || createId(), name: cleanText(p.name, LIMITS.patternName), start: p.start, end: p.end, breakMinutes };
    if (!item.name) fail(i, '名前を入力してください（例：早番）。');
    const timeError = errors.start || errors.end || errors.breakMinutes;
    if (timeError) fail(i, timeError);
    if (value.some((other) => other.name === item.name)) fail(i, `「${item.name}」は、同じ名前がほかにあります。`);
    else if (value.some((other) => patternKey(other) === patternKey(item))) fail(i, '同じ時間が、もう登録されています。');
    value.push(item);
  });
  return { error, value };
}

/** よく使う時間を1件追加する（シフトの入力画面から） */
export async function addShiftPattern(jobId, input) {
  // 最新のバイト先のデータに書き足す（ほかの項目は変えない）
  const job = await getOne(STORES.jobs, jobId);
  if (!job) throw new Error('バイト先が見つかりません。');
  const { error, value } = validatePatterns([...getShiftPatterns(job), input]);
  if (error) throw new Error(error.replace(/^\d+件目：/, ''));
  await putOne(STORES.jobs, { ...job, shiftPatterns: value, updatedAt: new Date().toISOString() });
  await loadJobs();
}

/** rewage：一緒に時給を変えるシフト（findShiftsToRewage の結果）【STEP 13】 */
export async function saveJob(input, existing = null, { rewage = [] } = {}) {
  const { errors, value } = validateJob(input);
  throwIfErrors(errors);
  const now = new Date().toISOString();
  const record = {
    ...(existing || {}),
    ...value,
    id: existing?.id || createId(),
    archived: existing ? value.archived : false,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  // バイト先とシフトをまとめて保存する（片方だけ変わることはない）
  await runTransaction([STORES.jobs, STORES.shifts], 'readwrite', (tx) => {
    tx.objectStore(STORES.jobs).put(record);
    const shifts = tx.objectStore(STORES.shifts);
    for (const { id, oldWage, newWage } of rewage) {
      const request = shifts.get(id);
      request.onsuccess = () => {
        // 調べたあとに変わったシフト（別のタブで直した など）は、そのままにする
        if (request.result?.hourlyWage === oldWage) shifts.put({ ...request.result, hourlyWage: newWage, updatedAt: now });
      };
    }
  });
  await loadJobs();
  return record;
}

/** そのバイト先のシフトの数と、給料の記録の数 */
export async function findJobUsage(jobId) {
  const [shifts, transactions] = await Promise.all([getAllByIndex(STORES.shifts, 'jobId', jobId), getAll(STORES.transactions)]);
  return { shifts: shifts.length, transactions: transactions.filter((t) => t.jobId === jobId).length };
}

/**
 * バイト先を削除する
 * ・給料を記録しているバイト先は、過去の記録を守るため削除できない
 * ・シフトはバイト先と一緒に削除する（両方まとめて削除。片方だけ消えることはない）
 */
export async function deleteJob(jobId) {
  const usage = await findJobUsage(jobId);
  if (usage.transactions > 0) {
    const error = new Error('このバイト先は給料の記録で使われているため削除できません。');
    error.usage = usage;
    throw error;
  }
  await runTransaction([STORES.jobs, STORES.shifts], 'readwrite', (tx) => {
    tx.objectStore(STORES.jobs).delete(jobId);
    const shifts = tx.objectStore(STORES.shifts);
    const request = shifts.index('jobId').getAllKeys(jobId);
    request.onsuccess = () => request.result.forEach((key) => shifts.delete(key));
  });
  await loadJobs();
}

/* ---------------- 時間の計算 ---------------- */

/** '09:30' → 570（0時からの分） */
export function toMinutes(text) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(text || ''));
  if (!match) return NaN;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h > 23 || m > 59) return NaN;
  return h * 60 + m;
}

/** 570 → '9:30'（24時を超える時刻は「翌」を付ける） */
export function formatClock(minutes) {
  const next = minutes >= 1440;
  const m = minutes % 1440;
  return `${next ? '翌' : ''}${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
}

/** 分を「7時間30分」の形に */
export function formatMinutes(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}分`;
  return m === 0 ? `${h}時間` : `${h}時間${m}分`;
}

/** 分を「7.5時間」の形に（合計の表示用） */
export const formatHours = (minutes) => `${Math.round((minutes / 60) * 100) / 100}時間`;

// 深夜（22時〜翌5時）の時間帯。日付をまたぐシフトのため、2日分を用意する
const NIGHT_WINDOWS = [
  [0, 5 * 60],
  [22 * 60, 29 * 60],
  [46 * 60, 53 * 60],
];

/**
 * シフトの時間を計算する
 * 戻り値：{ start, end(日付をまたぐときは 1440 以上), spanMin(拘束時間), workMin(働いた時間), nightMin(深夜), overtimeMin(8時間を超えた分) }
 * ・終了が開始より前（または同じ時刻）なら、翌日の時刻として扱う
 * ・休憩は、深夜以外の時間にとったものとして計算する（深夜手当を少なく見積もらないため）
 */
export function shiftMinutes(shift) {
  const start = toMinutes(shift.start);
  let end = toMinutes(shift.end);
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  if (end <= start) end += 1440;
  const spanMin = end - start;
  const breakMin = Math.min(Math.max(Number(shift.breakMinutes) || 0, 0), spanMin);
  const nightSpan = NIGHT_WINDOWS.reduce((sum, [a, b]) => sum + Math.max(0, Math.min(end, b) - Math.max(start, a)), 0);
  const daySpan = spanMin - nightSpan;
  const breakFromNight = Math.max(0, breakMin - daySpan);
  const workMin = spanMin - breakMin;
  return {
    start,
    end,
    spanMin,
    breakMin,
    workMin,
    nightMin: nightSpan - breakFromNight,
    overtimeMin: Math.max(0, workMin - 8 * 60),
  };
}

/**
 * シフト1回分の給料の見込み（円）
 * 基本給 = 時給 × 働いた時間 / 深夜手当 = 時給 × 25% × 深夜の時間 / 残業手当 = 時給 × 25% × 8時間を超えた時間
 * （それぞれ1円未満は切り捨て。深夜と残業が重なる時間は、両方の手当が付く）
 */
export function shiftPay(shift, job) {
  const minutes = shiftMinutes(shift);
  if (!minutes) return null;
  const wage = Number(shift.hourlyWage) || 0;
  const base = Math.floor((wage * minutes.workMin) / 60);
  const night = job?.nightPremium ? Math.floor((wage * minutes.nightMin) / 240) : 0;
  const overtime = job?.overtimePremium ? Math.floor((wage * minutes.overtimeMin) / 240) : 0;
  const transport = Number(shift.transport) || 0;
  return { ...minutes, wage, base, night, overtime, transport, total: base + night + overtime + transport };
}

/* ---------------- シフトの入力チェック・保存 ---------------- */

/** 開始・終了・休憩のチェック（シフトと、よく使う時間で同じ） */
function validateTimes(input) {
  const errors = {};
  const start = toMinutes(input.start);
  const end = toMinutes(input.end);
  if (Number.isNaN(start)) errors.start = '開始時刻を入力してください。';
  if (Number.isNaN(end)) errors.end = '終了時刻を入力してください。';
  else if (!Number.isNaN(start) && start === end) errors.end = '開始と終了が同じ時刻です。';

  const breakMinutes = Number(input.breakMinutes ?? 0);
  if (!Number.isInteger(breakMinutes) || breakMinutes < 0) errors.breakMinutes = '休憩は0分以上の整数で入力してください。';
  else if (!errors.start && !errors.end) {
    const span = (end <= start ? end + 1440 : end) - start;
    if (breakMinutes >= span) errors.breakMinutes = '休憩が働いた時間より長くなっています。';
  }
  return { errors, breakMinutes };
}

export function validateShift(input) {
  const errors = {};
  const job = findJob(input.jobId);
  if (!job) errors.jobId = 'バイト先を選んでください。';
  if (!isValidDateString(input.date)) errors.date = '日付を正しく入力してください。';
  const { errors: timeErrors, breakMinutes } = validateTimes(input);
  Object.assign(errors, timeErrors);

  const wageError = yenError(input.hourlyWage, '時給', { allowZero: false });
  if (wageError) errors.hourlyWage = wageError;
  const transportError = yenError(input.transport ?? 0, '交通費');
  if (transportError) errors.transport = transportError;

  return {
    errors,
    value: {
      jobId: input.jobId,
      date: input.date,
      start: input.start,
      end: input.end,
      breakMinutes,
      hourlyWage: Number(input.hourlyWage),
      transport: Number(input.transport ?? 0),
      memo: cleanText(input.memo, LIMITS.shiftMemo),
    },
  };
}

export async function saveShift(input, existing = null) {
  const { errors, value } = validateShift(input);
  throwIfErrors(errors);
  const now = new Date().toISOString();
  const record = {
    ...(existing || {}),
    ...value,
    id: existing?.id || createId(),
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  await putOne(STORES.shifts, record);
  return record;
}

/* ---------------- まとめて登録【STEP 10-2】 ---------------- */

/** シフトの始まりと終わりを、日付も含めた分で表す（日付をまたぐシフトも比べられるように） */
function shiftSpan(shift) {
  const minutes = shiftMinutes(shift);
  if (!minutes || !isValidDateString(shift.date)) return null;
  const [y, m, d] = shift.date.split('-').map(Number);
  const base = Date.UTC(y, m - 1, d) / 60000;
  return [base + minutes.start, base + minutes.end];
}

/** 同じバイト先のシフトと、時間が重なっているか */
export function findOverlap(shift, shifts) {
  const span = shiftSpan(shift);
  if (!span) return null;
  return (
    shifts.find((other) => {
      if (other.jobId !== shift.jobId) return false;
      const o = shiftSpan(other);
      return Boolean(o) && span[0] < o[1] && o[0] < span[1];
    }) || null
  );
}

/**
 * 同じ時間のシフトを、選んだ日にまとめて登録する
 * ・同じバイト先で時間が重なる日は登録しない（二重登録の防止。確認と保存を1つの処理で行う）
 * ・途中で失敗したら、1件も登録しない
 * ・input.autoWage が true のときは、それぞれの日の時給（昇給・特別時給）で登録する【STEP 13】
 * 戻り値：{ saved: [登録したシフト], skipped: [重なっていた日付] }
 */
export async function saveShiftsTogether(input, dates) {
  const list = [...new Set(dates)].sort();
  const { errors, value } = validateShift({ ...input, date: list[0] || todayString() });
  if (!list.length) errors.dates = '働く日を選んでください。';
  else if (list.length > MAX_BULK_DATES) errors.dates = `一度に登録できるのは${MAX_BULK_DATES}日までです。`;
  else if (list.some((d) => !isValidDateString(d))) errors.dates = '日付が正しくありません。選び直してください。';
  throwIfErrors(errors);

  const now = new Date().toISOString();
  const job = findJob(value.jobId);
  const saved = [];
  const skipped = [];
  await runTransaction([STORES.shifts], 'readwrite', (tx) => {
    const store = tx.objectStore(STORES.shifts);
    const request = store.index('jobId').getAll(value.jobId);
    request.onsuccess = () => {
      for (const date of list) {
        const record = { ...value, date, hourlyWage: input.autoWage ? wageOn(job, date) : value.hourlyWage, id: createId(), createdAt: now, updatedAt: now };
        if (findOverlap(record, request.result)) skipped.push(date);
        else {
          store.put(record);
          saved.push(record);
        }
      }
    };
  });
  return { saved, skipped };
}

export const getShift = (id) => getOne(STORES.shifts, id);
export const deleteShift = (id) => deleteOne(STORES.shifts, id);
export const listAllShifts = () => getAll(STORES.shifts);
export const listShiftsInRange = (from, to) => getAllInRange(STORES.shifts, 'date', from, to);

/** シフトを日付・開始時刻の順に並べる */
export function sortShifts(list) {
  return list.sort((a, b) => a.date.localeCompare(b.date) || toMinutes(a.start) - toMinutes(b.start));
}

/* ---------------- 締め日・給料日の計算 ---------------- */

/** その月の締め日 */
export const periodEndOf = (job, monthKey) => dayOfMonth(monthKey, job.closingDay);

/**
 * 働いた日が「何月締め分」の給料になるか
 * 例：月末締めなら 12/10 → '2026-12'。15日締めなら 12/20 → '2027-01'
 */
export function periodMonthFor(job, date) {
  const month = date.slice(0, 7);
  return date <= periodEndOf(job, month) ? month : shiftMonth(month, 1);
}

/** 締め分の期間（例：15日締めの 2026-12 分 → 11/16〜12/15） */
export function payPeriod(job, periodMonth) {
  return {
    start: addDays(periodEndOf(job, shiftMonth(periodMonth, -1)), 1),
    end: periodEndOf(job, periodMonth),
  };
}

/** 締め分の給料日（土日なら前の平日にずらす設定のときは、ずらす。祝日は未対応） */
export function payDateFor(job, periodMonth) {
  const raw = dayOfMonth(shiftMonth(periodMonth, job.payMonthOffset), job.payDay);
  return job.payWeekendShift ? weekendAdjusted(raw, -1) : raw;
}

/** 給料の記録（締め分にひも付けた収入）か */
export const isPayrollRecord = (t) => t.type === 'income' && Boolean(t.jobId) && isValidMonthKey(t.periodMonth || '');

/** 給料の締め分の状態 */
export const PAYROLL_STATUS = {
  working: { label: '集計中（締め前）', short: '締め前', tone: 'gray' },
  waiting: { label: '確定（給料日前）', short: '給料日前', tone: 'orange' },
  overdue: { label: '給料日を過ぎています（未入力）', short: '未入力', tone: 'red' },
  paid: { label: '実際の給料を入力済み', short: '入力済み', tone: 'green' },
};

function makePayroll(job, periodMonth, today) {
  const { start, end } = payPeriod(job, periodMonth);
  return {
    key: `${job.id}|${periodMonth}`,
    jobId: job.id,
    job,
    periodMonth,
    start,
    end,
    payDate: payDateFor(job, periodMonth),
    shifts: [],
    workMin: 0,
    nightMin: 0,
    overtimeMin: 0,
    estimate: 0,
    payment: null,
    status: 'working',
    today,
  };
}

function finishPayroll(p) {
  sortShifts(p.shifts);
  p.workMin = 0;
  p.nightMin = 0;
  p.overtimeMin = 0;
  p.estimate = 0;
  for (const shift of p.shifts) {
    const pay = shiftPay(shift, p.job);
    if (!pay) continue;
    p.workMin += pay.workMin;
    p.nightMin += pay.nightMin;
    p.overtimeMin += pay.overtimeMin;
    p.estimate += pay.total;
  }
  if (p.payment) p.status = 'paid';
  else if (p.today <= p.end) p.status = 'working';
  else if (p.payDate < p.today) p.status = 'overdue';
  else p.status = 'waiting';
  return p;
}

/**
 * シフトと取引から、バイト先ごと・締め分ごとの給料をまとめる
 * 戻り値：締め分の一覧（給料日の早い順）
 *   { jobId, job, periodMonth, start, end, payDate, shifts, workMin, nightMin, overtimeMin, estimate(見込み), payment(実際の給料の記録), status }
 */
export function buildPayrolls(shifts, transactions, { jobList = jobs, today = todayString() } = {}) {
  const map = new Map();
  const payrollOf = (job, month) => {
    const key = `${job.id}|${month}`;
    if (!map.has(key)) map.set(key, makePayroll(job, month, today));
    return map.get(key);
  };
  const jobById = new Map(jobList.map((j) => [j.id, j]));
  for (const s of shifts) {
    const job = jobById.get(s.jobId);
    if (job) payrollOf(job, periodMonthFor(job, s.date)).shifts.push(s);
  }
  for (const t of transactions) {
    const job = jobById.get(t.jobId);
    if (job && isPayrollRecord(t)) payrollOf(job, t.periodMonth).payment = t;
  }
  return [...map.values()].map(finishPayroll).sort((a, b) => a.payDate.localeCompare(b.payDate) || a.job.name.localeCompare(b.job.name));
}

/** 1つのバイト先の、指定した締め分（シフトがなくても空の締め分として返す） */
export function payrollFor(job, periodMonth, shifts, transactions, today = todayString()) {
  const found = buildPayrolls(shifts, transactions, { jobList: [job], today }).find((p) => p.periodMonth === periodMonth);
  return found || finishPayroll(makePayroll(job, periodMonth, today));
}

/** まだ実際の給料を入力していない締め分（見込みがあるもの） */
export const unpaidPayrolls = (payrolls) => payrolls.filter((p) => p.status !== 'paid' && p.estimate > 0);
