// =============================================================
// plans.js : カレンダーの「予定」を扱うファイル【STEP 3】
//
// 予定は「これから起きる（はずの）お金の動き」のメモです。実績（取引）とは別に保存します。
//   ・予定を登録しただけでは、残高も収入・支出も変わりません。
//   ・実際に支払った・受け取ったときに「実績にする」と、取引として保存され、
//     そのとき初めて家計簿と残高に反映されます。
//   ・1つの予定は1回だけ実績にできます（二重登録の防止）。
//
// 予定の項目：
//   id / kind / title / date / amount(任意) / memo / status / transactionId / doneAt / createdAt / updatedAt
//   recurringId / recurringDate … 定期設定から作った予定のとき：どの設定の、本来いつの発生分か【STEP 4】
//   noAutoComplete … 「自動で実績にする」で記録したあと、その記録を削除した予定（もう自動では実績にしない）【STEP 4】
//   labelId … 予定のラベル（色分け。なければ null）【STEP 7】
//   allDay / startTime / endTime … 終日か、開始・終了の時刻（'10:40' の形。終了は任意）【STEP 7】
//     ※ STEP 6 までに登録した予定には allDay がない → 終日として扱う
//   endDate … 何日も続く予定の最終日（支出・収入・その他の予定。1日だけの予定は null）【STEP 7・12-2】
//     ※ 何日も続く予定でも、金額は開始日（date）に1回だけ数える。日数分にはしない
//   location … 場所（任意）【STEP 7】
//   checklist … チェックリスト [{ id, text, done }]（なければ空か、項目なし。形は memos.js と同じ）【STEP 10-4】
//   kind（種類）：
//     expense 支出の予定 … categoryId, subcategoryId, paymentMethod, accountId, cardId(クレジットカードのとき)
//     income  収入の予定 … categoryId, subcategoryId, paymentMethod, accountId
//     transfer 振替の予定 … transferKind, fromAccountId, toAccountId
//     invest  積立・投資の予定 … holdingId, paidBy, fromAccountId, cardId(クレカ積立のとき)
//     event   その他の予定（ライブ・旅行など。実績にはしない）
//   status：'planned'（未実績） / 'done'（実績にした）
// =============================================================

import { STORES, getAll, getAllInRange, getOne, putOne, runTransaction } from './db.js';
import { categoryLabel, findCategory } from './categories.js';
import { accountName, findAccount, findHolding, getAccounts, getHoldings, holdingName } from './assets.js';
import { cardName, findCard, getCards } from './cards.js';
import { findLabel } from './labels.js';
import { checklistOf, cleanChecklist, uncheckedCopy } from './memos.js';
import { buildTransactionRecord, friendlySaveError, paymentMethodsFor } from './transactions.js';
import { addDays, createId, formatDateLabel, formatShortDate, isValidDateString, moneyError, throwIfErrors, todayString } from './utils.js';

/** 予定の種類 */
export const PLAN_KINDS = [
  { id: 'expense', label: '支出', icon: '💸', color: 'red' },
  { id: 'income', label: '収入', icon: '💰', color: 'green' },
  { id: 'transfer', label: '振替', icon: '🔁', color: 'blue' },
  { id: 'invest', label: '積立', icon: '📈', color: 'indigo' },
  { id: 'event', label: 'その他', icon: '📅', color: 'purple' },
];

/** 予定の種類ごとに、実績にしたときの取引の種類 */
const TX_TYPE_FOR_KIND = { expense: 'expense', income: 'income', transfer: 'transfer', invest: 'invest_buy' };

export const planKindInfo = (kind) => PLAN_KINDS.find((k) => k.id === kind) || PLAN_KINDS[PLAN_KINDS.length - 1];

/** 実績にできる予定か（「その他」の予定は、お金の記録ではないので実績にしない） */
export const canComplete = (plan) => Boolean(plan) && plan.kind !== 'event' && plan.status !== 'done';

/** 予定日を過ぎても、まだ実績にしていない予定か（何日も続く予定は、最終日を過ぎてから）【STEP 12-2】 */
export const isOverdue = (plan, today = todayString()) =>
  plan.kind !== 'event' && plan.status !== 'done' && planEndDate(plan) < today;

/** 実績にするときの日付：予定日が今日より前ならその日、未来なら今日（早めに支払った場合など） */
export function actualDateFor(plan, today = todayString()) {
  return plan.date <= today ? plan.date : today;
}

const LIMITS = { title: 50, memo: 1000, location: 100 };
const cleanText = (value, max) => String(value ?? '').trim().slice(0, max);

/** 何日も続く予定の長さの上限（日数） */
export const MAX_SPAN_DAYS = 366;

/** 「何日から何日まで」を選べる種類か（振替・積立は、お金が動く日が1日なので選べない）【STEP 12-2】 */
export const canSpan = (kind) => ['expense', 'income', 'event'].includes(kind);

/** 時刻の形（'00:00'〜'23:59'） */
export const isValidTime = (text) => typeof text === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(text);

/** 終日の予定か（STEP 6 までの予定には allDay がないので、終日として扱う） */
export const isAllDay = (plan) => plan.allDay !== false || !isValidTime(plan.startTime);

/** 予定の最終日（1日だけの予定は、その日） */
export const planEndDate = (plan) => (plan.endDate && plan.endDate > plan.date ? plan.endDate : plan.date);

/** 予定がある日付の一覧（何日も続く予定は、開始日から最終日まで） */
export function planDates(plan) {
  const last = planEndDate(plan);
  const dates = [plan.date];
  for (let d = addDays(plan.date, 1); d <= last && dates.length < MAX_SPAN_DAYS; d = addDays(d, 1)) dates.push(d);
  return dates;
}

/** 2つの日付の間の日数（b − a） */
export function daysBetween(a, b) {
  const [ay, am, ad] = a.split('-').map(Number);
  const [by, bm, bd] = b.split('-').map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000);
}

/* ---------------- 入力チェック ---------------- */

/** oneDay：1日だけの予定にする（定期設定から作る予定） */
export function validatePlan(input, { oneDay = false } = {}) {
  const errors = {};
  const kind = PLAN_KINDS.some((k) => k.id === input.kind) ? input.kind : null;
  if (!kind) errors.kind = '種類を選んでください。';

  if (!isValidDateString(input.date)) errors.date = '日付を正しく入力してください。';

  // 金額は任意（空欄は null）。入力した場合は1円以上の整数
  const amount = input.amount ?? null;
  if (amount !== null) {
    const amountError = moneyError(amount, { label: '金額', allowZero: false });
    if (amountError) errors.amount = amountError;
  }

  const value = {
    kind,
    title: cleanText(input.title, LIMITS.title),
    date: input.date,
    amount,
    memo: cleanText(input.memo, LIMITS.memo),
    categoryId: null,
    subcategoryId: null,
    paymentMethod: null,
    accountId: null,
    transferKind: null,
    fromAccountId: null,
    toAccountId: null,
    holdingId: null,
    paidBy: null,
    cardId: null, // どのカードで払う予定か（実績にするとき、そのカードを選んだ状態にする）
    // 【STEP 7】ラベル・時刻・何日も続く予定・場所（お金の計算には使わない）
    labelId: null,
    allDay: true,
    startTime: null,
    endTime: null,
    endDate: null,
    location: cleanText(input.location, LIMITS.location),
  };

  // ラベル（任意）
  if (input.labelId) {
    if (findLabel(input.labelId)) value.labelId = input.labelId;
    else errors.labelId = '選んだラベルが見つかりません。削除された可能性があります。';
  }

  // チェックリスト（指定がないとき … 文章入力・定期設定など … は、項目を付けない・登録済みのものを変えない）【STEP 10-4】
  if (input.checklist !== undefined) {
    const checklist = cleanChecklist(input.checklist);
    value.checklist = checklist.value;
    if (checklist.error) errors.checklist = checklist.error;
  }

  // 何日も続く予定（支出・収入・その他）。最終日が開始日と同じなら1日だけの予定
  const spans = canSpan(kind) && !oneDay;
  if (spans && input.endDate) {
    if (!isValidDateString(input.endDate)) errors.endDate = '終了日を正しく入力してください。';
    else if (isValidDateString(input.date) && input.endDate < input.date) errors.endDate = '終了日は開始日と同じか、後の日にしてください。';
    else if (isValidDateString(input.date) && daysBetween(input.date, input.endDate) >= MAX_SPAN_DAYS) {
      errors.endDate = `何日も続く予定は${MAX_SPAN_DAYS}日までにしてください。`;
    } else if (input.endDate > input.date) value.endDate = input.endDate;
  }

  // 時刻（終日でないときは開始時刻が必要。終了時刻は任意）
  // allDay が書かれていない入力（文章入力・STEP 6 までの予定など）は、開始時刻がなければ終日にする
  const timed = input.allDay === false || (input.allDay === undefined && isValidTime(input.startTime));
  if (timed) {
    value.allDay = false;
    if (!isValidTime(input.startTime)) errors.startTime = '開始時刻を入力してください（時刻を決めない場合は「終日」をオンにしてください）。';
    else value.startTime = input.startTime;
    if (input.endTime) {
      if (!isValidTime(input.endTime)) errors.endTime = '終了時刻を正しく入力してください。';
      else if (!value.endDate && value.startTime && input.endTime <= value.startTime) {
        errors.endTime = `終了時刻は開始時刻より後にしてください${spans ? '（日をまたぐ場合は、終了日を次の日にしてください）' : ''}。`;
      } else value.endTime = input.endTime;
    }
  }

  const optionalCard = (id) => {
    if (!id) return null;
    if (!findCard(id)) errors.cardId = '選んだカードが見つかりません。';
    return id;
  };

  const optionalAccount = (id, field) => {
    if (!id) return null;
    if (!findAccount(id)) errors[field] = '選んだ口座・資産が見つかりません。';
    return id;
  };

  if (kind === 'expense' || kind === 'income') {
    // カテゴリー・支払方法・口座は任意（実績にするときに選び直せる）
    const category = findCategory(input.categoryId);
    if (input.categoryId && (!category || category.type !== kind)) errors.categoryId = 'カテゴリーを選び直してください。';
    value.categoryId = category && category.type === kind ? category.id : null;
    value.subcategoryId =
      value.categoryId && (category.subs || []).some((s) => s.id === input.subcategoryId) ? input.subcategoryId : null;
    value.paymentMethod = paymentMethodsFor(kind).some((m) => m.id === input.paymentMethod) ? input.paymentMethod : null;
    // クレジットカードの支出は、使った時点では口座の残高を減らさないので口座は持たない
    value.accountId =
      kind === 'expense' && value.paymentMethod === 'credit' ? null : optionalAccount(input.accountId, 'accountId');
    if (kind === 'expense' && value.paymentMethod === 'credit') value.cardId = optionalCard(input.cardId);
  } else if (kind === 'transfer') {
    value.transferKind = input.transferKind === 'card_payment' ? 'card_payment' : 'transfer';
    value.fromAccountId = optionalAccount(input.fromAccountId, 'fromAccountId');
    value.toAccountId = value.transferKind === 'card_payment' ? null : optionalAccount(input.toAccountId, 'toAccountId');
    if (value.fromAccountId && value.fromAccountId === value.toAccountId) errors.toAccountId = '振替元と振替先が同じです。';
  } else if (kind === 'invest') {
    if (input.holdingId && !findHolding(input.holdingId)) errors.holdingId = '投資商品が見つかりません。';
    value.holdingId = input.holdingId || null;
    value.paidBy = input.paidBy === 'credit' ? 'credit' : 'account';
    value.fromAccountId = value.paidBy === 'credit' ? null : optionalAccount(input.fromAccountId, 'fromAccountId');
    if (value.paidBy === 'credit') value.cardId = optionalCard(input.cardId);
  }

  // 予定名が空のときは、内容から自動で付ける（「その他」の予定は必須）
  if (!value.title) {
    if (kind === 'event') errors.title = '予定名を入力してください。';
    else if (kind) value.title = defaultTitle(value);
  }
  return { errors, value };
}

/** 予定名を入力しなかったときの名前 */
function defaultTitle(plan) {
  if (plan.kind === 'expense' || plan.kind === 'income') {
    return plan.categoryId ? categoryLabel(plan.categoryId, plan.subcategoryId) : `${planKindInfo(plan.kind).label}の予定`;
  }
  if (plan.kind === 'transfer') {
    if (plan.transferKind === 'card_payment') return 'カードの引き落とし';
    if (plan.fromAccountId && plan.toAccountId) {
      return `${accountName(findAccount(plan.fromAccountId))} → ${accountName(findAccount(plan.toAccountId))}`;
    }
    return '振替の予定';
  }
  if (plan.kind === 'invest') return plan.holdingId ? `${holdingName(findHolding(plan.holdingId))}の積立` : '積立の予定';
  return '予定';
}

/* ---------------- 読み込み・保存 ---------------- */

export function listAllPlans() {
  return getAll(STORES.plans);
}

/** 期間内（'2026-12-01'〜'2026-12-31' など）の予定 */
export function listPlansInRange(from, to) {
  return getAllInRange(STORES.plans, 'date', from, to);
}

export function getPlan(id) {
  return getOne(STORES.plans, id);
}

/**
 * 予定を保存する（新規・編集）
 * 実績にした予定の情報（status・transactionId）は、編集しても変えない。
 */
export async function savePlan(input, existing = null) {
  const { errors, value } = validatePlan(input);
  throwIfErrors(errors);
  const now = new Date().toISOString();
  const record = {
    recurringId: null,
    ...(existing || {}),
    ...value,
    id: existing?.id || createId(),
    status: existing?.status || 'planned',
    transactionId: existing?.transactionId || null,
    doneAt: existing?.doneAt || null,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  // 実績にした予定の種類は変えられない（実績の取引と食い違わないように）
  if (existing?.status === 'done' && existing.kind !== record.kind) {
    throwIfErrors({ kind: '実績にした予定の種類は変更できません。' });
  }
  await putOne(STORES.plans, record);
  return record;
}

/**
 * 予定を削除する
 * 実績にした予定でも、実績の取引（家計簿の記録）は削除しない。
 * （取引に残っている「どの予定から作ったか」の印だけ外す。予定の削除と同時に行う）
 * 定期設定から作った予定は、その発生日を定期設定に記録して、作り直さないようにする【STEP 4】
 */
export function deletePlan(id) {
  return runTransaction([STORES.plans, STORES.transactions, STORES.recurrings], 'readwrite', (tx) => {
    const plans = tx.objectStore(STORES.plans);
    const request = plans.get(id);
    request.onsuccess = () => {
      const plan = request.result;
      plans.delete(id);
      if (plan?.recurringId && plan.recurringDate) rememberSkippedDate(tx, plan);
      if (!plan?.transactionId) return;
      const transactions = tx.objectStore(STORES.transactions);
      const txRequest = transactions.get(plan.transactionId);
      txRequest.onsuccess = () => {
        const record = txRequest.result;
        if (record && record.planId === id) transactions.put({ ...record, planId: null });
      };
    };
  });
}

/* ---------------- 予定のコピー【STEP 10-4】 ---------------- */

export const MAX_COPY_DATES = 100; // 一度にコピーできる日数

/** その日から始まる、同じ種類・同じ名前の予定があるか */
export const hasSamePlan = (source, date, plans) => plans.some((p) => p.date === date && p.kind === source.kind && p.title === source.title);

/**
 * 予定を、選んだ日にコピーする
 * ・コピーは「未実績」で始まり、定期設定とも、元の予定の実績ともつながらない。チェックリストのチェックは外す。
 * ・何日も続く予定は、同じ日数の予定にする。
 * ・同じ種類・同じ名前の予定がすでにある日は作らない（二重登録の防止）。
 *   allowSame に入っている日は、画面で確認ずみなので作る。
 * ・確認と保存を1つの処理で行い、途中で失敗したら1件も作らない。
 * 戻り値：{ saved: [作った予定], skipped: [作らなかった日付] }
 */
export async function copyPlan(id, dates, { allowSame = [] } = {}) {
  const list = [...new Set(dates)].sort();
  const errors = {};
  if (!list.length) errors.dates = 'コピーする日を選んでください。';
  else if (list.length > MAX_COPY_DATES) errors.dates = `一度にコピーできるのは${MAX_COPY_DATES}日までです。`;
  else if (list.some((d) => !isValidDateString(d))) errors.dates = '日付が正しくありません。選び直してください。';
  throwIfErrors(errors);

  const now = new Date().toISOString();
  const allowed = new Set(allowSame);
  const saved = [];
  const skipped = [];
  let failure = null;
  try {
    await runTransaction([STORES.plans], 'readwrite', (tx) => {
      const store = tx.objectStore(STORES.plans);
      const request = store.getAll();
      request.onsuccess = () => {
        const source = request.result.find((p) => p.id === id);
        if (!source) {
          failure = new Error('元の予定が見つかりません。削除された可能性があります。');
          tx.abort();
          return;
        }
        // 定期設定・実績とのつながりは引き継がない
        const { recurringDate, noAutoComplete, ...content } = source;
        const span = daysBetween(source.date, planEndDate(source));
        for (const date of list) {
          if (!allowed.has(date) && hasSamePlan(source, date, request.result)) {
            skipped.push(date);
            continue;
          }
          const record = {
            ...content,
            id: createId(),
            date,
            endDate: span > 0 ? addDays(date, span) : null,
            checklist: uncheckedCopy(source),
            recurringId: null,
            status: 'planned',
            transactionId: null,
            doneAt: null,
            createdAt: now,
            updatedAt: now,
          };
          store.put(record);
          saved.push(record);
        }
      };
    });
  } catch (error) {
    throw failure || error;
  }
  return { saved, skipped };
}

/* ---------------- 予定を文章にする（1件ずつ送る）【STEP 10-4】 ---------------- */

/**
 * 送る文章に入れる予定名
 * 名前を付けずに登録した予定には、カテゴリー・口座・投資商品の名前が自動で付いているので、
 * そのときは「支出の予定」のような言い方に変える。
 */
function shareTitle(plan) {
  const isAuto = plan.kind !== 'event' && plan.transferKind !== 'card_payment' && plan.title === defaultTitle(plan);
  return isAuto ? `${planKindInfo(plan.kind).label}の予定` : plan.title;
}

/**
 * 予定を、送るための文章にする { base, memo, checklist }
 * 金額・口座・カード・カテゴリー・支払方法・ラベルは入れない。メモとチェックリストは、画面で選んだときだけ付け足す。
 */
export function planShareParts(plan, today = todayString()) {
  const end = planEndDate(plan);
  const withYear = plan.date.slice(0, 4) !== today.slice(0, 4) || end.slice(0, 4) !== plan.date.slice(0, 4);
  const allDay = isAllDay(plan);
  const endTime = !allDay && isValidTime(plan.endTime) ? plan.endTime : '';
  const start = `${formatDateLabel(plan.date, { withYear })}${allDay ? '' : ` ${plan.startTime}`}`;
  let when = start;
  if (end !== plan.date) when = `${start}〜${formatDateLabel(end, { withYear })}${endTime ? ` ${endTime}` : ''}`;
  else if (!allDay) when = `${start}〜${endTime}`;
  const items = checklistOf(plan);
  return {
    base: [`📅 ${shareTitle(plan)}`, when, plan.location ? `📍 ${plan.location}` : ''].filter(Boolean).join('\n'),
    memo: plan.memo || '',
    checklist: items.map((item) => `${item.done ? '☑' : '□'} ${item.text}`).join('\n'),
  };
}

/** 送る文章に、金額や口座などの名前のような文字が入っていないか。戻り値：見つかったもの（なければ空） */
export function findPrivateWords(text) {
  const found = [];
  const amounts = text.match(/[¥￥]\s*[0-9０-９][0-9０-９,，]*|[0-9０-９][0-9０-９,，.．]*\s*(?:円|万円|万|千円)/g) || [];
  found.push(...amounts);
  const names = [
    ...getAccounts().flatMap((a) => [accountName(a), a.name, a.institution, a.branch]),
    ...getCards().map(cardName),
    ...getHoldings().map(holdingName),
  ];
  for (const name of names) if (name && name.length >= 2 && text.includes(name)) found.push(name);
  return [...new Set(found)];
}

/** 定期設定に「この発生日の予定は削除した（作り直さない）」と記録する */
function rememberSkippedDate(tx, plan) {
  const settings = tx.objectStore(STORES.recurrings);
  const request = settings.get(plan.recurringId);
  request.onsuccess = () => {
    const setting = request.result;
    if (!setting) return; // 定期設定がすでに削除されている
    const skipped = new Set(setting.skippedDates || []);
    if (skipped.has(plan.recurringDate)) return;
    skipped.add(plan.recurringDate);
    settings.put({ ...setting, skippedDates: [...skipped].sort() });
  };
}

/**
 * 予定を実績にする（取引として保存し、予定を「実績にした」状態にする）
 * ・取引の保存と予定の更新は、必ず同時に行う（片方だけ保存されることはない）
 * ・保存する直前に予定をもう一度読み、すでに実績になっていたら保存しない（二重登録の防止）
 */
export async function completePlan(planId, input) {
  const record = buildTransactionRecord(input); // 入力チェック（問題があれば error.fieldErrors 付きで止まる）
  let failure = null;
  try {
    await runTransaction([STORES.plans, STORES.transactions], 'readwrite', (tx) => {
      const plans = tx.objectStore(STORES.plans);
      const request = plans.get(planId);
      request.onsuccess = () => {
        const plan = request.result;
        if (!plan) failure = Object.assign(new Error('予定が見つかりません。削除された可能性があります。'), { code: 'missing' });
        else if (plan.status === 'done') failure = Object.assign(new Error('この予定はすでに実績にしています。'), { code: 'done' });
        else if (TX_TYPE_FOR_KIND[plan.kind] !== record.type) failure = Object.assign(new Error('予定の種類と記録の種類が合いません。'), { code: 'kind' });
        if (failure) {
          tx.abort();
          return;
        }
        const now = new Date().toISOString();
        tx.objectStore(STORES.transactions).add({ ...record, planId }); // add：同じIDがあれば上書きせずに失敗する
        plans.put({ ...plan, status: 'done', transactionId: record.id, doneAt: now, updatedAt: now });
      };
    });
  } catch (error) {
    throw failure || friendlySaveError(error, record);
  }
  return { ...record, planId };
}

/* ---------------- 表示用 ---------------- */

/**
 * 予定の時刻・期間の文字【STEP 7】
 *   1日だけ：「10:40〜12:10」「10:40〜」（終日なら空）
 *   何日も続く：「12/24（木）〜12/26（土）」「12/24（木）10:00〜12/26（土）15:00」
 */
export function planTimeText(plan) {
  const allDay = isAllDay(plan);
  const end = planEndDate(plan);
  if (end !== plan.date) {
    const from = `${formatShortDate(plan.date)}${allDay ? '' : plan.startTime}`;
    const to = `${formatShortDate(end)}${!allDay && isValidTime(plan.endTime) ? plan.endTime : ''}`;
    return `${from}〜${to}`;
  }
  if (allDay) return '';
  return `${plan.startTime}〜${isValidTime(plan.endTime) ? plan.endTime : ''}`;
}

/** 同じ日の予定の並び順：何日も続く予定 → 終日 → 開始時刻の早い順（同じなら登録した順） */
export function comparePlansInDay(a, b) {
  const rank = (p) => (planEndDate(p) !== p.date ? 0 : isAllDay(p) ? 1 : 2);
  return (
    rank(a) - rank(b) ||
    (isAllDay(a) ? '' : a.startTime).localeCompare(isAllDay(b) ? '' : b.startTime) ||
    String(a.createdAt).localeCompare(String(b.createdAt))
  );
}

/** 予定を画面に表示するための情報 { icon, color, title, details } */
export function describePlan(plan) {
  const kind = planKindInfo(plan.kind);
  const details = [`${kind.label}の予定`];
  let icon = kind.icon;
  let color = kind.color;

  if (plan.kind === 'expense' || plan.kind === 'income') {
    const category = findCategory(plan.categoryId);
    if (category) {
      icon = category.icon;
      color = category.color;
      const label = categoryLabel(plan.categoryId, plan.subcategoryId);
      if (label !== plan.title) details.push(label);
    }
    if (plan.paymentMethod === 'credit' && plan.cardId) details.push(`💳${cardName(findCard(plan.cardId))}`);
    if (plan.accountId) details.push(accountName(findAccount(plan.accountId)));
  } else if (plan.kind === 'transfer') {
    if (plan.transferKind === 'card_payment' && plan.fromAccountId) details.push(`${accountName(findAccount(plan.fromAccountId))}から`);
  } else if (plan.kind === 'invest') {
    if (plan.paidBy === 'credit') details.push(plan.cardId ? `💳${cardName(findCard(plan.cardId))}` : 'クレジットカード');
    else if (plan.fromAccountId) details.push(`${accountName(findAccount(plan.fromAccountId))}から`);
  }
  return { icon, color, title: plan.title, details };
}

/** 予定を、実績にするときの入力画面の初期値に変換する */
export function planToFormValues(plan, today = todayString()) {
  return { ...plan, type: TX_TYPE_FOR_KIND[plan.kind], date: actualDateFor(plan, today) };
}
