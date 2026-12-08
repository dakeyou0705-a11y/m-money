// =============================================================
// dictionary.js : 分類辞書（店舗・商品・サービスの名前 → カテゴリー）【STEP 5】
//
// ・「ローソン → 食費／コンビニ」「電池 → 日用品／消耗品」のように、名前ごとのカテゴリーを覚えておき、
//   次に同じ名前を入力したときに、そのカテゴリーを自動で選べるようにします。
// ・手入力（家計簿の入力画面）だけでなく、STEP 6 の文章入力・STEP 7 の画像入力でも、
//   同じ classify()（共通分類ルール）を使います。
// ・辞書に保存するのは「名前・種類・支出/収入・カテゴリー」だけです（金額や口座は保存しません）。
// ・辞書を変えても、過去の記録（家計簿）のカテゴリーは変わりません。
//
// 項目1件の形：
//   { id, key, kind: 'store'|'product'|'service', name, norm, type: 'expense'|'income',
//     categoryId, subcategoryId, source: 'manual'|'learned'|'history', createdAt, updatedAt }
//   norm … 名前の書き方の違い（全角/半角・大文字/小文字・ひらがな/カタカナ・空白や記号）をそろえたもの
//   key  … 「支出/収入:norm」。データベースの索引で、同じ key の項目は1件しか保存できない（二重登録の防止）
// =============================================================

import { STORES, getAll, runTransaction } from './db.js';
import { findCategory, findSubcategory } from './categories.js';
import { createId, throwIfErrors } from './utils.js';

/** 辞書の項目の種類 */
export const DICT_KINDS = [
  { id: 'store', label: '店舗・取引先', short: '店舗', icon: '🏪', color: 'orange' },
  { id: 'product', label: '商品', short: '商品', icon: '🛒', color: 'green' },
  { id: 'service', label: 'サービス', short: 'サービス', icon: '📺', color: 'purple' },
];

export function dictKindInfo(id) {
  return DICT_KINDS.find((k) => k.id === id) || DICT_KINDS[0];
}

/**
 * 入力欄ごとに使うルールの種類
 *   「店舗・取引先」の欄   → 「店舗・取引先」と「サービス」のルール
 *   「商品・サービス」の欄 → 「商品」と「サービス」のルール
 */
const FIELD_KINDS = { store: ['store', 'service'], item: ['product', 'service'] };
export const FIELD_LABELS = { store: '店舗・取引先', item: '商品・サービス' };

const NAME_LIMIT = 100; // 家計簿の「店舗・取引先」「商品・サービス」の欄と同じ長さ
const MIN_PARTIAL_LENGTH = 2; // 「名前を含む」で探すときの、辞書の名前の最小の長さ（1文字だと誤って当たりやすい）
const TYPES = ['expense', 'income'];

/* ---------------- 名前をそろえる ---------------- */

/**
 * 名前の書き方の違いをなくす（比べるとき・探すとき用。画面には元の名前を表示する）
 * 例：「ｾﾌﾞﾝ-イレブン」「セブン イレブン」「せぶんいれぶん」→ すべて「セブンイレブン」
 */
export function normalizeName(text) {
  return String(text ?? '')
    .normalize('NFKC') // 全角英数字→半角、半角カタカナ→全角 など
    .toLowerCase()
    .replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60)) // ひらがな→カタカナ
    .replace(/[\s・\-‐‑‒–—―−_.,、。'"’“”()［］[\]【】「」『』!?／/]/g, ''); // 空白と記号（長音「ー」は残す）
}

const makeKey = (type, norm) => `${type}:${norm}`;

/* ---------------- 手元に置いておく一覧 ---------------- */

let entries = [];
let byKey = new Map();

export async function loadDictionary() {
  const list = await getAll(STORES.dictionary);
  list.sort((a, b) => a.name.localeCompare(b.name, 'ja'));
  entries = list;
  byKey = new Map(list.map((e) => [e.key, e]));
  return list;
}

export const getDictionary = () => entries;

export function findEntry(id) {
  return entries.find((e) => e.id === id) || null;
}

/** 支出/収入と名前から、登録済みの項目を探す（種類は問わない） */
export function findEntryByName(type, name) {
  const norm = normalizeName(name);
  return norm ? byKey.get(makeKey(type, norm)) || null : null;
}

/** カテゴリーが削除されているなど、使えない項目ではないか */
function isUsable(entry) {
  return findCategory(entry.categoryId)?.type === entry.type;
}

/* ---------------- 共通分類ルール ---------------- */

/**
 * 1つの入力欄の名前に合う項目を探す
 *  ① 名前が完全に同じ項目（書き方の違いはそろえて比べる）
 *  ② なければ、入力した名前に辞書の名前が含まれる項目（例：「セブンイレブン渋谷店」→「セブンイレブン」）
 *     いくつも当てはまるときは、長い名前（より詳しい名前）を優先する
 * 戻り値：{ entry, exact: 完全一致か, field } ／ 見つからなければ null
 */
export function matchName(text, type, field) {
  const norm = normalizeName(text);
  if (!norm || !TYPES.includes(type)) return null;
  const kinds = FIELD_KINDS[field];
  const exact = byKey.get(makeKey(type, norm));
  if (exact && kinds.includes(exact.kind) && isUsable(exact)) return { entry: exact, exact: true, field };
  let best = null;
  for (const entry of entries) {
    if (entry.type !== type || !kinds.includes(entry.kind) || entry.norm.length < MIN_PARTIAL_LENGTH) continue;
    if (!norm.includes(entry.norm) || !isUsable(entry)) continue;
    if (!best || entry.norm.length > best.norm.length) best = entry;
  }
  return best ? { entry: best, exact: false, field } : null;
}

/**
 * 共通分類ルール：店舗名・商品名から、使うカテゴリーを決める
 * （家計簿の入力画面・STEP 6 の文章入力・STEP 7 の画像入力で共通）
 *
 * 優先順位：① 「商品・サービス」の名前に合う「商品」「サービス」のルール
 *           ② 「店舗・取引先」の名前に合う「店舗・取引先」「サービス」のルール
 *  → 同じコンビニでも、商品ごとに分類できる（商品単位の設定が店舗単位の設定より優先）
 *
 * 戻り値：{ store: 店舗の結果, item: 商品の結果, rule: 採用した結果（なければ null） }
 */
export function classify({ type, store = '', item = '' }) {
  const itemResult = matchName(item, type, 'item');
  const storeResult = matchName(store, type, 'store');
  return { store: storeResult, item: itemResult, rule: itemResult || storeResult };
}

/* ---------------- 登録・変更・削除 ---------------- */

/** 入力内容のチェック（問題があれば error.fieldErrors 付きのエラーを投げる） */
export function validateEntry(input) {
  const errors = {};
  const kind = DICT_KINDS.some((k) => k.id === input.kind) ? input.kind : null;
  if (!kind) errors.kind = '種類を選んでください。';
  const type = TYPES.includes(input.type) ? input.type : null;
  if (!type) errors.type = '支出か収入かを選んでください。';

  const name = String(input.name ?? '')
    .trim()
    .replace(/\s+/g, ' ');
  const norm = normalizeName(name);
  if (!name) errors.name = '名前を入力してください。';
  else if (name.length > NAME_LIMIT) errors.name = `名前は${NAME_LIMIT}文字以内で入力してください。`;
  else if (!norm) errors.name = '記号だけの名前は登録できません。';

  const category = findCategory(input.categoryId);
  if (!category || (type && category.type !== type)) errors.categoryId = 'カテゴリーを選んでください。';
  throwIfErrors(errors);

  const subcategoryId = findSubcategory(category, input.subcategoryId) ? input.subcategoryId : null;
  return { kind, type, name, norm, key: makeKey(type, norm), categoryId: category.id, subcategoryId };
}

/** 同じ名前がすでに登録されているときのエラー */
function duplicateError(existing, wantedKind) {
  let message = `「${existing.name}」はすでに「${dictKindInfo(existing.kind).label}」として登録されています。`;
  if (wantedKind && wantedKind !== existing.kind) {
    message += '店舗・取引先と商品・サービスの両方の欄で使いたいときは、登録済みの項目の種類を「サービス」にしてください。';
  }
  const error = new Error(message);
  error.fieldErrors = { name: message };
  error.duplicateId = existing.id;
  return error;
}

/**
 * 1件を保存する（辞書の画面から。新規登録・編集の両方）
 * 同じ名前（支出/収入ごと）がすでにあれば保存しない。別のタブで同時に登録された場合も、データベースが2件目を拒否する。
 */
export async function saveEntry(input, existing = null) {
  const value = validateEntry(input);
  const duplicate = byKey.get(value.key);
  if (duplicate && duplicate.id !== existing?.id) throw duplicateError(duplicate, value.kind);

  const now = new Date().toISOString();
  const record = {
    ...(existing || {}),
    ...value,
    id: existing?.id || createId(),
    source: existing?.source || 'manual',
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  try {
    await runTransaction(STORES.dictionary, 'readwrite', (tx) => {
      const store = tx.objectStore(STORES.dictionary);
      if (existing) store.put(record);
      else store.add(record);
    });
  } catch (error) {
    if (error?.name !== 'ConstraintError') throw error;
    await loadDictionary(); // 別のタブで登録された項目を読み込んでから、わかりやすいエラーにする
    throw duplicateError(byKey.get(value.key) || value, value.kind);
  }
  await loadDictionary();
  return record;
}

/** 1件を削除する（過去の記録はそのまま） */
export async function deleteEntry(id) {
  await runTransaction(STORES.dictionary, 'readwrite', (tx) => {
    tx.objectStore(STORES.dictionary).delete(id);
  });
  await loadDictionary();
}

/**
 * まとめて登録・変更する（家計簿の入力画面での登録、未分類一覧の「まとめて登録」）
 *   add    … [{ kind, type, name, categoryId, subcategoryId }]   新しく登録する名前
 *   update … [{ id, categoryId, subcategoryId }]                  分類を変更する項目
 * ・すでに同じ名前がある場合は、登録せずに飛ばす（先に登録された方を優先。上書きしない）
 * ・すべて1回のデータベース処理で行う
 * 戻り値：{ added, updated, skipped }
 */
export async function applyDictionaryChanges({ add = [], update = [] }, source = 'learned') {
  if (add.length === 0 && update.length === 0) return { added: 0, updated: 0, skipped: 0 };
  const now = new Date().toISOString();
  const records = [];
  const keys = new Set();
  for (const input of add) {
    let value;
    try {
      value = validateEntry(input);
    } catch {
      continue; // 名前が空・カテゴリーが合わないものは登録しない
    }
    if (byKey.has(value.key) || keys.has(value.key)) continue;
    keys.add(value.key);
    records.push({ ...value, id: createId(), source, createdAt: now, updatedAt: now });
  }

  const result = { added: 0, updated: 0, skipped: 0 };
  await runTransaction(STORES.dictionary, 'readwrite', (tx) => {
    const store = tx.objectStore(STORES.dictionary);
    for (const record of records) {
      const request = store.add(record);
      request.onsuccess = () => {
        result.added += 1;
      };
      request.onerror = (event) => {
        // 別のタブで同じ名前が先に登録された場合：この1件だけ飛ばして、ほかの処理は続ける
        event.preventDefault();
        event.stopPropagation();
      };
    }
    for (const change of update) {
      store.get(change.id).onsuccess = (event) => {
        const entry = event.target.result;
        const category = findCategory(change.categoryId);
        if (!entry || !category || category.type !== entry.type) return; // 削除済み・種類が合わない場合は変更しない
        const subcategoryId = findSubcategory(category, change.subcategoryId) ? change.subcategoryId : null;
        store.put({ ...entry, categoryId: category.id, subcategoryId, updatedAt: now });
        result.updated += 1;
      };
    }
  });
  result.skipped = add.length - result.added;
  await loadDictionary();
  return result;
}

/* ---------------- 家計簿の記録との突き合わせ ---------------- */

/**
 * 辞書の項目ごとに、その項目が当てはまる記録（家計簿の支出・収入）の件数を数える
 * 戻り値：Map（項目ID → 件数）
 */
export function countRecordsByEntry(transactions) {
  const counts = new Map();
  const add = (result) => {
    if (result) counts.set(result.entry.id, (counts.get(result.entry.id) || 0) + 1);
  };
  for (const t of transactions) {
    if (!TYPES.includes(t.type)) continue;
    const { store, item } = classify({ type: t.type, store: t.store, item: t.item });
    add(store);
    if (item && item.entry.id !== store?.entry.id) add(item);
  }
  return counts;
}

/**
 * 未分類一覧：家計簿の記録にある店舗・商品の名前のうち、辞書のどのルールにも当てはまらないもの
 * 戻り値：[{ type, name, norm, kind, count, lastDate, suggestion, categoryKinds, blockedBy }]
 *   kind        … 登録するときの種類（店舗の欄だけ→店舗、商品の欄だけ→商品、両方→サービス）
 *   suggestion  … 過去の記録で一番多かったカテゴリー { categoryId, subcategoryId }（同じ数なら新しい方）
 *   categoryKinds … 過去の記録の大カテゴリーの種類数
 *   sameEveryTime … 過去の記録がいつも同じカテゴリーか（「まとめて登録」はこの名前だけを対象にする）
 *   blockedBy   … 同じ名前が別の種類で登録済みのとき、その項目（例：店舗として登録済みで、商品の欄に入力されている）
 */
export function findUnregistered(transactions) {
  const groups = new Map();
  for (const t of transactions) {
    if (!TYPES.includes(t.type)) continue;
    for (const field of ['store', 'item']) {
      const name = String(t[field] || '').trim();
      const norm = normalizeName(name);
      if (!norm || matchName(name, t.type, field)) continue;
      const key = makeKey(t.type, norm);
      if (!groups.has(key)) {
        groups.set(key, { type: t.type, norm, names: new Map(), fields: new Set(), records: new Map(), count: 0, lastDate: '' });
      }
      const g = groups.get(key);
      if (g.records.has(t.id)) continue; // 店舗と商品に同じ名前を入れた記録は1件と数える
      g.records.set(t.id, t);
      g.names.set(name, (g.names.get(name) || 0) + 1);
      g.fields.add(field);
      g.count += 1;
      if (t.date > g.lastDate) g.lastDate = t.date;
    }
  }

  return [...groups.values()]
    .map((g) => {
      const name = [...g.names.entries()].sort((a, b) => b[1] - a[1])[0][0]; // 一番多い書き方
      const kind = g.fields.size === 2 ? 'service' : g.fields.has('store') ? 'store' : 'product';
      // 店舗のカテゴリーは、商品を入力していない記録を優先して数える
      // （例：ローソンで「電池」を買った記録は、ローソンという店舗のカテゴリーの参考にしない）
      const all = [...g.records.values()];
      const storeOnly = kind === 'store' ? all.filter((t) => !normalizeName(t.item)) : [];
      const pool = storeOnly.length ? storeOnly : all;
      // 過去の記録のカテゴリーを数える（削除されたカテゴリーなどは数えない）
      const tally = new Map();
      const majors = new Set();
      for (const t of pool) {
        const category = findCategory(t.categoryId);
        if (!category || category.type !== g.type) continue;
        majors.add(category.id);
        const sub = findSubcategory(category, t.subcategoryId) ? t.subcategoryId : null;
        const k = `${category.id}|${sub || ''}`;
        const prev = tally.get(k) || { categoryId: category.id, subcategoryId: sub, count: 0, lastDate: '' };
        prev.count += 1;
        if (t.date > prev.lastDate) prev.lastDate = t.date;
        tally.set(k, prev);
      }
      const top = [...tally.values()].sort((a, b) => b.count - a.count || b.lastDate.localeCompare(a.lastDate))[0];
      return {
        type: g.type,
        name,
        norm: g.norm,
        kind,
        count: g.count,
        lastDate: g.lastDate,
        suggestion: top ? { categoryId: top.categoryId, subcategoryId: top.subcategoryId } : null,
        categoryKinds: majors.size,
        sameEveryTime: tally.size === 1, // 過去の記録が、いつも同じカテゴリー（小カテゴリーまで同じ）か
        blockedBy: byKey.get(makeKey(g.type, g.norm)) || null,
      };
    })
    .sort((a, b) => b.count - a.count || b.lastDate.localeCompare(a.lastDate) || a.name.localeCompare(b.name, 'ja'));
}

/** その種類のルールが使われる入力欄（例：サービス → 店舗・取引先と商品・サービスの両方） */
export function fieldsOfKind(kind) {
  return Object.keys(FIELD_KINDS).filter((field) => FIELD_KINDS[field].includes(kind));
}
