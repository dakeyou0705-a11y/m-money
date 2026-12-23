// =============================================================
// memos.js : 日付なしの「メモ・やること」と、チェックリストを扱うファイル【STEP 10-4】
//
// ・メモ・やることは、カレンダーの予定とは別に保存します（日付も金額もありません）。
//   残高・収入・支出・予定には、まったく関係しません。
// ・チェックリストは、メモと予定の両方で使います（同じ形）。
//
// メモの項目：id / title / memo / checklist / done / doneAt / createdAt / updatedAt
// チェックリスト：[{ id, text, done }]（30個まで）
// =============================================================

import { STORES, deleteOne, getAll, getOne, putOne, runTransaction } from './db.js';
import { createId, throwIfErrors } from './utils.js';

export const MEMO_LIMITS = { title: 50, memo: 1000, item: 60 };
export const MAX_CHECK_ITEMS = 30; // チェックリストの項目の数の上限
const cleanText = (value, max) => String(value ?? '').trim().slice(0, max);

/* ---------------- チェックリスト ---------------- */

/** 予定・メモに付いているチェックリスト（なければ空） */
export const checklistOf = (record) =>
  Array.isArray(record?.checklist) ? record.checklist.filter((item) => item && typeof item.text === 'string' && item.text) : [];

/** 進み具合 { done, total }（チェックリストがなければ null） */
export function checklistProgress(record) {
  const items = checklistOf(record);
  return items.length ? { done: items.filter((item) => item.done).length, total: items.length } : null;
}

/** 入力したチェックリストを、保存する形に整える（空の項目は捨てる）。戻り値：{ value, error } */
export function cleanChecklist(input) {
  const value = (Array.isArray(input) ? input : [])
    .map((item) => ({ id: item?.id || createId(), text: cleanText(item?.text, MEMO_LIMITS.item), done: Boolean(item?.done) }))
    .filter((item) => item.text);
  return { value, error: value.length > MAX_CHECK_ITEMS ? `チェックリストは${MAX_CHECK_ITEMS}個までにしてください。` : '' };
}

/** チェックを全部外した、新しいチェックリスト（コピーした予定に付ける） */
export const uncheckedCopy = (record) => checklistOf(record).map((item) => ({ id: createId(), text: item.text, done: false }));

/* ---------------- メモ・やること ---------------- */

export function validateMemo(input) {
  const errors = {};
  const checklist = cleanChecklist(input.checklist);
  const value = {
    title: cleanText(input.title, MEMO_LIMITS.title),
    memo: cleanText(input.memo, MEMO_LIMITS.memo),
    checklist: checklist.value,
  };
  if (!value.title) errors.title = 'メモ・やることの名前を入力してください。';
  if (checklist.error) errors.checklist = checklist.error;
  return { errors, value };
}

export const listMemos = () => getAll(STORES.memos);
export const getMemo = (id) => getOne(STORES.memos, id);
export const deleteMemo = (id) => deleteOne(STORES.memos, id);

/** 保存する（新規・編集）。「済み」かどうかは、ここでは変えない */
export async function saveMemo(input, existing = null) {
  const { errors, value } = validateMemo(input);
  throwIfErrors(errors);
  const now = new Date().toISOString();
  const record = {
    ...(existing || {}),
    ...value,
    id: existing?.id || createId(),
    done: Boolean(existing?.done),
    doneAt: existing?.doneAt || null,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  await putOne(STORES.memos, record);
  return record;
}

/** 「済み」にする・元に戻す（最新の内容を読んでから、済みかどうかだけを変える） */
export async function setMemoDone(id, done) {
  let saved = null;
  await runTransaction([STORES.memos], 'readwrite', (tx) => {
    const store = tx.objectStore(STORES.memos);
    const request = store.get(id);
    request.onsuccess = () => {
      if (!request.result) return; // 別のタブなどで削除されている
      saved = { ...request.result, done, doneAt: done ? new Date().toISOString() : null };
      store.put(saved);
    };
  });
  return saved;
}

/** 済みのものをまとめて削除する。戻り値：削除した件数 */
export async function deleteDoneMemos() {
  let count = 0;
  await runTransaction([STORES.memos], 'readwrite', (tx) => {
    const store = tx.objectStore(STORES.memos);
    const request = store.getAll();
    request.onsuccess = () => {
      for (const memo of request.result) {
        if (!memo.done) continue;
        store.delete(memo.id);
        count += 1;
      }
    };
  });
  return count;
}

/** 並べ方：まだのもの（新しい順）と、済みのもの（済みにした順の新しいほうから） */
export function splitMemos(list) {
  const newest = (key) => (a, b) => String(b[key] || '').localeCompare(String(a[key] || ''));
  return { open: list.filter((m) => !m.done).sort(newest('createdAt')), done: list.filter((m) => m.done).sort(newest('doneAt')) };
}
