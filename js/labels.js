// =============================================================
// labels.js : 予定のラベル（色分け）を扱うファイル【STEP 7】
//
// ラベルは「学校」「バイト・仕事」のような、予定を色で分けるための名前と色です。
//   ・予定・定期設定には、ラベルのID（labelId）だけを保存します。
//     ラベルの名前や色を変えると、そのラベルの予定の表示もまとめて変わります。
//   ・ラベルを削除しても予定は消えません。別のラベルへ移すか「ラベルなし」にします。
//   ・ラベルはお金の計算には使いません（残高・収支は変わりません）。
//
// ラベル1件のデータの形：{ id, name, color, order(並び順), createdAt, updatedAt }
// =============================================================

import { STORES, getAll, runTransaction } from './db.js';
import { CATEGORY_COLORS, CATEGORY_COLOR_NAMES } from './categories.js';
import { createId, throwIfErrors } from './utils.js';

/** 選べる色（カテゴリーと同じ13色） */
export const LABEL_COLORS = CATEGORY_COLORS;
export const LABEL_COLOR_NAMES = CATEGORY_COLOR_NAMES;

/**
 * 最初に用意するラベル（名前・色の変更、削除は自由）
 * IDを決めておくことで、2つのタブで同時に初めて開いても、同じラベルが2つできない
 */
export const DEFAULT_LABELS = [
  { id: 'label-private', name: 'プライベート', color: 'blue' },
  { id: 'label-school', name: '学校', color: 'green' },
  { id: 'label-work', name: 'バイト・仕事', color: 'orange' },
  { id: 'label-fun', name: '遊び・イベント', color: 'purple' },
  { id: 'label-family', name: '家族', color: 'red' },
  { id: 'label-health', name: '通院・健康', color: 'yellow' },
];

const NAME_LIMIT = 20;
const META_KEY = 'defaultLabelsCreated';

/* ---------------- 手元に置いておく一覧 ---------------- */

let labels = [];

const byOrder = (a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.createdAt).localeCompare(String(b.createdAt));

export async function loadLabels() {
  labels = (await getAll(STORES.planLabels)).sort(byOrder);
}

export const getLabels = () => labels;
export const findLabel = (id) => (id && labels.find((l) => l.id === id)) || null;

/**
 * 最初のラベルを用意する（初めて STEP 7 の画面を開いたときに1回だけ）
 * 一度用意したあとは、ユーザーが全部削除しても作り直さない
 */
export async function ensureDefaultLabels() {
  const now = new Date().toISOString();
  await runTransaction([STORES.planLabels, STORES.meta], 'readwrite', (tx) => {
    const meta = tx.objectStore(STORES.meta);
    const request = meta.get(META_KEY);
    request.onsuccess = () => {
      if (request.result) return; // すでに用意した
      const store = tx.objectStore(STORES.planLabels);
      DEFAULT_LABELS.forEach((label, i) => {
        const add = store.add({ ...label, order: i, createdAt: now, updatedAt: now });
        // 同じIDのラベルがすでにある場合は、そのまま残す（上書きしない）
        add.onerror = (event) => {
          event.preventDefault();
          event.stopPropagation();
        };
      });
      meta.put({ key: META_KEY, value: true });
    };
  });
}

/* ---------------- 入力チェック・保存 ---------------- */

const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function validateLabel(input, existing = null) {
  const errors = {};
  const name = String(input.name ?? '').trim().slice(0, NAME_LIMIT);
  if (!name) errors.name = 'ラベルの名前を入力してください。';
  else if (labels.some((l) => l.id !== existing?.id && sameName(l.name, name))) errors.name = '同じ名前のラベルがあります。';
  const color = LABEL_COLORS.includes(input.color) ? input.color : 'blue';
  return { errors, value: { name, color } };
}

/** ラベルを保存する（新規・編集） */
export async function saveLabel(input, existing = null) {
  const { errors, value } = validateLabel(input, existing);
  throwIfErrors(errors);
  const now = new Date().toISOString();
  const maxOrder = labels.reduce((max, l) => Math.max(max, l.order ?? 0), -1);
  const record = {
    ...(existing || {}),
    ...value,
    id: existing?.id || createId(),
    order: existing ? existing.order ?? 0 : maxOrder + 1,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  await runTransaction(STORES.planLabels, 'readwrite', (tx) => {
    tx.objectStore(STORES.planLabels).put(record);
  });
  await loadLabels();
  return record;
}

/** 並び順を保存する（ids の順に 0, 1, 2 … を付け直す） */
export async function saveLabelOrder(ids) {
  const now = new Date().toISOString();
  await runTransaction(STORES.planLabels, 'readwrite', (tx) => {
    const store = tx.objectStore(STORES.planLabels);
    ids.forEach((id, order) => {
      const label = findLabel(id);
      if (label) store.put({ ...label, order, updatedAt: now });
    });
  });
  await loadLabels();
}

/**
 * ラベルを使っている予定・定期設定の数
 * 戻り値：Map（ラベルID → { plans, recurrings, total }）
 */
export async function countLabelUsage() {
  const [plans, recurrings] = await Promise.all([getAll(STORES.plans), getAll(STORES.recurrings)]);
  const usage = new Map();
  const entry = (id) => {
    if (!usage.has(id)) usage.set(id, { plans: 0, recurrings: 0, total: 0 });
    return usage.get(id);
  };
  for (const p of plans) {
    if (!p.labelId) continue;
    entry(p.labelId).plans += 1;
    entry(p.labelId).total += 1;
  }
  for (const r of recurrings) {
    if (!r.labelId) continue;
    entry(r.labelId).recurrings += 1;
    entry(r.labelId).total += 1;
  }
  return usage;
}

/**
 * ラベルを削除する
 * 使っている予定・定期設定は moveTo のラベルへ移す（moveTo が null なら「ラベルなし」）。
 * 予定の移動とラベルの削除は、1つのまとまった処理で同時に行う（途中で失敗したら全部取り消し）。
 * 予定そのもの（日付・金額など）は変えないので、残高・収支は変わらない。
 */
export async function deleteLabel(id, moveTo = null) {
  if (moveTo === id) moveTo = null;
  if (moveTo && !findLabel(moveTo)) throw new Error('移動先のラベルが見つかりません。');
  let moved = 0;
  const now = new Date().toISOString();
  await runTransaction([STORES.planLabels, STORES.plans, STORES.recurrings], 'readwrite', (tx) => {
    for (const storeName of [STORES.plans, STORES.recurrings]) {
      const request = tx.objectStore(storeName).openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        if (cursor.value.labelId === id) {
          cursor.update({ ...cursor.value, labelId: moveTo, updatedAt: now });
          moved += 1;
        }
        cursor.continue();
      };
    }
    tx.objectStore(STORES.planLabels).delete(id);
  });
  await loadLabels();
  return { moved };
}

/* ---------------- 表示用 ---------------- */

/** 予定・定期設定の色（ラベルがあればラベルの色、なければ fallback） */
export function labelColorOf(item, fallback = 'purple') {
  return findLabel(item?.labelId)?.color || fallback;
}
