// =============================================================
// categories.js : カテゴリー（大カテゴリー／小カテゴリー）
//
// ・初回起動時に、下の「初期カテゴリー」をデータベースに登録します。
// ・カテゴリーの追加・編集・削除・並び替えは、分類辞書の画面から行います【STEP 5】。
// ・取引にはカテゴリーの「名前」ではなく「ID」を保存します。
//   こうしておくと、後でカテゴリー名を変えても過去の取引に反映されます。
// ・使っているカテゴリーを削除するときは、記録・予定・定期設定・分類辞書を別のカテゴリーへ移してから削除します
//   （金額は変えないので、残高・収支の合計は変わりません。変わるのはカテゴリー別の内訳だけです）。
// =============================================================

import { STORES, getAll, getMeta, runTransaction } from './db.js';
import { createId, throwIfErrors } from './utils.js';

/**
 * 初期カテゴリー
 * color は画面の色（css/style.css の data-color と対応）
 * kind は将来の集計で「通常の収入」と「返金・立替金回収」を区別するための目印
 */
export const DEFAULT_CATEGORIES = [
  // ---------- 支出 ----------
  {
    id: 'exp-food',
    type: 'expense',
    name: '食費',
    icon: '🍙',
    color: 'orange',
    subs: [
      { id: 'exp-food-eatout', name: '外食' },
      { id: 'exp-food-grocery', name: '食料品' },
      { id: 'exp-food-conveni', name: 'コンビニ' },
      { id: 'exp-food-cafe', name: 'カフェ' },
      { id: 'exp-food-snack', name: '飲料・お菓子' },
    ],
  },
  {
    id: 'exp-daily',
    type: 'expense',
    name: '日用品',
    icon: '🧻',
    color: 'teal',
    subs: [
      { id: 'exp-daily-consumable', name: '消耗品' },
      { id: 'exp-daily-goods', name: '生活用品' },
      { id: 'exp-daily-furniture', name: '家具・家電' },
    ],
  },
  {
    id: 'exp-transport',
    type: 'expense',
    name: '交通費',
    icon: '🚃',
    color: 'blue',
    subs: [
      { id: 'exp-transport-train', name: '電車' },
      { id: 'exp-transport-bus', name: 'バス' },
      { id: 'exp-transport-taxi', name: 'タクシー' },
      { id: 'exp-transport-gas', name: 'ガソリン' },
    ],
  },
  {
    id: 'exp-hobby',
    type: 'expense',
    name: '趣味・娯楽',
    icon: '🎮',
    color: 'purple',
    subs: [
      { id: 'exp-hobby-game', name: 'ゲーム' },
      { id: 'exp-hobby-live', name: 'ライブ' },
      { id: 'exp-hobby-music', name: '音楽' },
      { id: 'exp-hobby-travel', name: '旅行' },
      { id: 'exp-hobby-subscription', name: 'サブスク' },
    ],
  },
  {
    id: 'exp-health',
    type: 'expense',
    name: '健康・美容',
    icon: '💆',
    color: 'pink',
    subs: [
      { id: 'exp-health-gym', name: 'ジム' },
      { id: 'exp-health-medical', name: '医療' },
      { id: 'exp-health-beauty', name: '美容' },
      { id: 'exp-health-clothes', name: '衣服' },
    ],
  },
  {
    id: 'exp-fixed',
    type: 'expense',
    name: '固定費',
    icon: '🏠',
    color: 'indigo',
    subs: [
      { id: 'exp-fixed-rent', name: '家賃' },
      { id: 'exp-fixed-phone', name: '通信費' },
      { id: 'exp-fixed-utility', name: '光熱費' },
      { id: 'exp-fixed-insurance', name: '保険' },
    ],
  },
  {
    id: 'exp-study',
    type: 'expense',
    name: '学業',
    icon: '📚',
    color: 'yellow',
    subs: [
      { id: 'exp-study-textbook', name: '教材' },
      { id: 'exp-study-stationery', name: '文房具' },
      { id: 'exp-study-license', name: '資格' },
    ],
  },
  { id: 'exp-other', type: 'expense', name: 'その他', icon: '📦', color: 'gray' },

  // ---------- 収入 ----------
  { id: 'inc-parttime', type: 'income', name: 'アルバイト', icon: '💼', color: 'green' },
  { id: 'inc-salary', type: 'income', name: '給与', icon: '💴', color: 'mint' },
  { id: 'inc-bonus', type: 'income', name: '臨時収入', icon: '🎁', color: 'yellow' },
  { id: 'inc-refund', type: 'income', name: '返金', icon: '🔄', color: 'cyan', kind: 'refund' },
  { id: 'inc-reimburse', type: 'income', name: '立替金回収', icon: '🤝', color: 'teal', kind: 'reimbursement' },
  { id: 'inc-other', type: 'income', name: 'その他', icon: '💰', color: 'gray' },
].map((category, index) => ({ subs: [], kind: 'normal', ...category, order: index + 1 }));

let cache = [];

/** 初回起動時だけ、初期カテゴリーを登録する（2回目以降は何もしない） */
export async function ensureDefaultCategories() {
  if (await getMeta('categoriesSeeded')) return;
  await runTransaction([STORES.categories, STORES.meta], 'readwrite', (tx) => {
    const store = tx.objectStore(STORES.categories);
    DEFAULT_CATEGORIES.forEach((category) => store.put(category));
    tx.objectStore(STORES.meta).put({ key: 'categoriesSeeded', value: new Date().toISOString() });
  });
}

/** データベースからカテゴリーを読み込み、すぐ使えるように手元に置いておく */
export async function loadCategories() {
  const list = await getAll(STORES.categories);
  list.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  cache = list;
  return list;
}

/** 支出 または 収入 のカテゴリー一覧 */
export function categoriesOfType(type) {
  return cache.filter((category) => category.type === type);
}

/** IDから大カテゴリーを探す（見つからなければ null） */
export function findCategory(id) {
  return cache.find((category) => category.id === id) || null;
}

/** 大カテゴリーの中から小カテゴリーを探す（見つからなければ null） */
export function findSubcategory(category, subId) {
  if (!category || !subId) return null;
  return (category.subs || []).find((sub) => sub.id === subId) || null;
}

/** 「食費／外食」のような表示用の文字 */
export function categoryLabel(categoryId, subcategoryId) {
  const category = findCategory(categoryId);
  if (!category) return '未分類';
  const sub = findSubcategory(category, subcategoryId);
  return sub ? `${category.name}／${sub.name}` : category.name;
}

/* =============================================================
 * カテゴリーの管理（追加・編集・削除・並び替え）【STEP 5】
 * ============================================================= */

/** 選べる色（css/style.css の data-color と対応） */
export const CATEGORY_COLORS = ['red', 'orange', 'yellow', 'green', 'mint', 'teal', 'cyan', 'blue', 'indigo', 'purple', 'pink', 'brown', 'gray'];
export const CATEGORY_COLOR_NAMES = {
  red: '赤',
  orange: 'オレンジ',
  yellow: '黄色',
  green: '緑',
  mint: 'ミント',
  teal: '水色',
  cyan: '空色',
  blue: '青',
  indigo: '藍色',
  purple: '紫',
  pink: 'ピンク',
  brown: '茶色',
  gray: 'グレー',
};

/** 選べるアイコン（絵文字。初期カテゴリーのアイコンも含む） */
export const CATEGORY_ICONS = [
  '🍙', '🍜', '🍱', '☕', '🍰', '🍺', '🛒', '🧻',
  '🧴', '🪑', '🚃', '🚌', '🚕', '⛽', '✈️', '🎮',
  '🎵', '🎤', '🎬', '📚', '✏️', '🎓', '💆', '💊',
  '🏥', '👕', '💄', '🏋️', '🏠', '📱', '💡', '🛡️',
  '🐶', '👶', '🎁', '💝', '🎉', '💼', '💴', '💰',
  '🔄', '🤝', '📦', '💳', '🧾', '🏦', '📈', '⭐',
];

const CATEGORY_NAME_LIMIT = 20;

/** 削除できないカテゴリー（名前・アイコン・色・小カテゴリーは変更できる） */
const PROTECTED_REASONS = {
  'inc-parttime': 'バイトの給料（シフト・給料）の記録で使うため、削除できません。',
  'inc-refund': '返金は、通常の収入とは分けて集計するため、削除できません。',
  'inc-reimburse': '立替金回収は、通常の収入とは分けて集計するため、削除できません。',
  'exp-other': '「その他」は、どのカテゴリーにも当てはまらないときの受け皿のため、削除できません。',
  'inc-other': '「その他」は、どのカテゴリーにも当てはまらないときの受け皿のため、削除できません。',
};

/** 削除できないカテゴリーなら、その理由（削除できるなら空の文字） */
export function protectedReason(categoryId) {
  return PROTECTED_REASONS[categoryId] || '';
}

/** カテゴリーを使っているデータの保存場所（記録・予定・定期設定・分類辞書） */
const USING_STORES = [STORES.transactions, STORES.plans, STORES.recurrings, STORES.dictionary];
export const USAGE_LABELS = { transactions: '記録', plans: '予定', recurrings: '定期設定', dictionary: '分類辞書' };

const blankUsage = () => ({ total: 0, transactions: 0, plans: 0, recurrings: 0, dictionary: 0 });

/**
 * カテゴリーごとの使用件数を数える
 * 戻り値：Map（カテゴリーID → { total, transactions, plans, recurrings, dictionary, subs: Map（小カテゴリーID → 同じ形の件数） }）
 */
export async function countCategoryUsage() {
  const lists = await Promise.all(USING_STORES.map((name) => getAll(name)));
  const usage = new Map();
  USING_STORES.forEach((storeName, i) => {
    for (const record of lists[i]) {
      if (!record.categoryId) continue;
      if (!usage.has(record.categoryId)) usage.set(record.categoryId, { ...blankUsage(), subs: new Map() });
      const u = usage.get(record.categoryId);
      u[storeName] += 1;
      u.total += 1;
      if (record.subcategoryId) {
        if (!u.subs.has(record.subcategoryId)) u.subs.set(record.subcategoryId, blankUsage());
        const s = u.subs.get(record.subcategoryId);
        s[storeName] += 1;
        s.total += 1;
      }
    }
  });
  return usage;
}

/** 名前の比較用（全角/半角・大文字/小文字・前後の空白の違いをなくす） */
const sameName = (a, b) => String(a).normalize('NFKC').toLowerCase().trim() === String(b).normalize('NFKC').toLowerCase().trim();
const cleanName = (text) =>
  String(text ?? '')
    .trim()
    .replace(/\s+/g, ' ');

/** 入力内容のチェック（問題があれば error.fieldErrors 付きのエラーを投げる） */
export function validateCategory(input, existing = null) {
  const errors = {};
  const type = existing ? existing.type : ['expense', 'income'].includes(input.type) ? input.type : null;
  if (!type) errors.type = '支出か収入かを選んでください。';

  const name = cleanName(input.name);
  if (!name) errors.name = 'カテゴリーの名前を入力してください。';
  else if (name.length > CATEGORY_NAME_LIMIT) errors.name = `名前は${CATEGORY_NAME_LIMIT}文字以内で入力してください。`;
  else if (cache.some((c) => c.type === type && c.id !== existing?.id && sameName(c.name, name))) {
    errors.name = `「${name}」はすでにあります。別の名前にしてください。`;
  }

  // アイコンは一覧から選ぶ（今のアイコンはそのまま使える）
  const icon = CATEGORY_ICONS.includes(input.icon) || (existing && input.icon === existing.icon) ? input.icon : CATEGORY_ICONS[0];
  const color = CATEGORY_COLORS.includes(input.color) ? input.color : 'gray';

  const subs = [];
  const seen = [];
  for (const sub of input.subs || []) {
    const subName = cleanName(sub.name);
    if (!subName) {
      errors.subs = '名前が空欄の小カテゴリーがあります。名前を入力するか、削除してください。';
      continue;
    }
    if (subName.length > CATEGORY_NAME_LIMIT) {
      errors.subs = `小カテゴリーの名前は${CATEGORY_NAME_LIMIT}文字以内で入力してください。`;
      continue;
    }
    if (seen.some((n) => sameName(n, subName))) {
      errors.subs = `小カテゴリー「${subName}」が2つあります。`;
      continue;
    }
    seen.push(subName);
    subs.push({ id: sub.id || `sub-${createId()}`, name: subName });
  }
  throwIfErrors(errors);
  return { type, name, icon, color, subs };
}

/**
 * 記録・予定・定期設定・分類辞書のうち、条件に合うもののカテゴリーを付け替える（データベース処理の中で使う）
 * 金額や日付は変えないので、残高・収支の合計は変わらない。定期設定から予定を作り直すこともしない（重複しない）。
 * targetOf(record) が null を返したら、移動先がないので処理全体を取り消す（blocked = true）
 */
function moveRecordsInTx(tx, matches, targetOf, now) {
  const counts = { ...blankUsage(), blocked: false };
  for (const storeName of USING_STORES) {
    const store = tx.objectStore(storeName);
    store.getAll().onsuccess = (event) => {
      if (counts.blocked) return;
      for (const record of event.target.result) {
        if (!matches(record)) continue;
        const to = targetOf(record);
        if (!to) {
          counts.blocked = true;
          tx.abort();
          return;
        }
        store.put({ ...record, categoryId: to.categoryId, subcategoryId: to.subcategoryId, updatedAt: now });
        counts[storeName] += 1;
        counts.total += 1;
      }
    };
  }
  return counts;
}

/**
 * カテゴリーを保存する（新規登録・編集の両方）
 * subMoves：削除する小カテゴリーID → 使っているデータの移動先の小カテゴリーID（null なら「小カテゴリーなし」）
 * カテゴリーの保存と、削除する小カテゴリーを使っているデータの付け替えを、1回のデータベース処理で行う
 * （途中で失敗したら、何も変わらない）
 */
export async function saveCategory(input, existing = null, subMoves = new Map()) {
  const value = validateCategory(input, existing);
  const now = new Date().toISOString();
  const id = existing?.id || `cat-${createId()}`;
  const record = {
    kind: 'normal',
    order: Math.max(0, ...cache.map((c) => c.order ?? 0)) + 1,
    createdAt: now,
    ...(existing || {}),
    ...value,
    id,
    updatedAt: now,
  };

  // なくなる小カテゴリーと、その移動先（移動先も削除する場合は、その先の移動先をたどる）
  const kept = new Set(value.subs.map((s) => s.id));
  const removed = new Map();
  for (const sub of existing?.subs || []) {
    if (kept.has(sub.id)) continue;
    let target = subMoves.get(sub.id) || null;
    for (let i = 0; i < 50 && target && !kept.has(target); i += 1) target = subMoves.get(target) || null;
    removed.set(sub.id, target && kept.has(target) ? target : null);
  }

  const counts = await runTransaction([STORES.categories, ...USING_STORES], 'readwrite', (tx) => {
    tx.objectStore(STORES.categories).put(record);
    if (removed.size === 0) return blankUsage();
    return moveRecordsInTx(
      tx,
      (r) => r.categoryId === id && removed.has(r.subcategoryId),
      (r) => ({ categoryId: id, subcategoryId: removed.get(r.subcategoryId) }),
      now,
    );
  });
  await loadCategories();
  return { record, moved: counts };
}

/**
 * カテゴリーを削除する
 * target：使っているデータの移動先 { categoryId, subcategoryId }（使われていなければ null でよい）
 * データの付け替えとカテゴリーの削除を、1回のデータベース処理で行う（途中で失敗したら、何も変わらない）
 */
export async function deleteCategory(id, target = null) {
  const category = findCategory(id);
  if (!category) throw new Error('カテゴリーが見つかりません。');
  if (protectedReason(id)) throw new Error(protectedReason(id));

  let to = null;
  if (target?.categoryId) {
    const targetCategory = findCategory(target.categoryId);
    if (!targetCategory || targetCategory.type !== category.type || targetCategory.id === id) {
      throw new Error('移動先のカテゴリーを選び直してください。');
    }
    to = { categoryId: targetCategory.id, subcategoryId: findSubcategory(targetCategory, target.subcategoryId) ? target.subcategoryId : null };
  }

  const now = new Date().toISOString();
  let counts = null;
  try {
    await runTransaction([STORES.categories, ...USING_STORES], 'readwrite', (tx) => {
      counts = moveRecordsInTx(tx, (r) => r.categoryId === id, () => to, now);
      tx.objectStore(STORES.categories).delete(id);
    });
  } catch (error) {
    if (counts?.blocked) {
      // 確認した後に、別のタブなどでこのカテゴリーを使ったデータが増えた場合
      throw new Error('このカテゴリーを使っているデータが見つかりました。画面を開き直して、移動先を選んでください。');
    }
    throw error;
  }
  await loadCategories();
  return { moved: counts };
}

/** 並び順を1つ上（direction = -1）または下（+1）へ動かす（支出・収入それぞれの中で） */
export async function moveCategory(id, direction) {
  const category = findCategory(id);
  if (!category) return;
  const sameType = categoriesOfType(category.type);
  const other = sameType[sameType.indexOf(category) + direction];
  if (!other) return;
  // 全体の並びの中で2つを入れ替えてから、1から順に番号を付け直す
  const list = [...cache];
  const a = list.indexOf(category);
  const b = list.indexOf(other);
  [list[a], list[b]] = [list[b], list[a]];
  await runTransaction(STORES.categories, 'readwrite', (tx) => {
    const store = tx.objectStore(STORES.categories);
    list.forEach((c, index) => {
      if (c.order !== index + 1) store.put({ ...c, order: index + 1 });
    });
  });
  await loadCategories();
}
