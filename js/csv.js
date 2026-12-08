// =============================================================
// csv.js : 家計簿データのCSV出力【STEP 9-1】
//
// ・Excel・Numbers・Googleスプレッドシートなどの表計算ソフトで開ける「CSV」ファイルを作ります。
// ・ファイルはこの端末の中で作ります（どこにも送信しません）。
//
// 【Excel で文字化け・誤動作しないための工夫】
//   ・文字コードは UTF-8。先頭に「BOM」という印を付ける（Excel が日本語を正しく読めるように）
//   ・行の区切りは CRLF（Windows の標準）
//   ・文字の項目は "" で囲み、中の " は "" にする（カンマ・改行・" が入っていても列がずれない）
//   ・= + - @ で始まる文字は、先頭に ' を付ける（Excel が「計算式」として実行しないようにする安全対策）
//   ・金額は数字だけ（¥ やカンマを付けない）にして、表計算ソフトで合計できるようにする
// =============================================================

import { categoryLabel, findCategory, findSubcategory } from './categories.js';
import { accountName, findAccount, findHolding, holdingName } from './assets.js';
import { cardName, findCard } from './cards.js';
import { TRANSACTION_TYPES, paymentMethodLabel } from './transactions.js';

/** 列の名前（この順番で出力する） */
export const CSV_COLUMNS = ['日付', '種類', '金額', 'カテゴリー', '小カテゴリー', '店舗', '商品', '支払方法', '口座', '振替元', '振替先', 'カード', '投資商品', 'メモ'];

/** Excel に日本語を正しく読ませるための印（BOM） */
export const BOM = '﻿';

/** 計算式として扱われてしまう文字で始まるか（タブ・改行で始まるものも念のため） */
const FORMULA_START = /^[=+\-@\t\r]/;

/** 文字の項目を CSV の形にする */
export function csvText(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (FORMULA_START.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

/** 数字の項目を CSV の形にする（整数だけ。数字でなければ空欄） */
export function csvNumber(value) {
  return Number.isFinite(value) ? String(Math.round(value)) : '';
}

/** 行の一覧を CSV の文字にする（行の区切りは CRLF） */
export function toCSV(rows) {
  return rows.map((row) => row.join(',')).join('\r\n') + '\r\n';
}

/** 口座・カード・投資商品の名前（指定がなければ空欄。削除済みなら「（削除された口座）」など） */
const accountText = (id) => (id ? accountName(findAccount(id)) : '');
const cardText = (id) => (id ? cardName(findCard(id)) : '');
const holdingText = (id) => (id ? holdingName(findHolding(id)) : '');

/** 取引1件を、列ごとの値にする（CSV の形にする前の、ふつうの値） */
export function transactionValues(t) {
  const v = {
    date: t.date,
    type: TRANSACTION_TYPES[t.type] || t.type,
    amount: t.amount,
    category: '',
    subcategory: '',
    store: '',
    item: '',
    method: '',
    account: '',
    from: '',
    to: '',
    card: '',
    holding: '',
    memo: t.memo || '',
  };

  if (t.type === 'expense' || t.type === 'income') {
    const category = findCategory(t.categoryId);
    v.category = category ? category.name : categoryLabel(t.categoryId); // 見つからなければ「未分類」
    v.subcategory = findSubcategory(category, t.subcategoryId)?.name || '';
    v.store = t.store || '';
    v.item = t.item || '';
    v.method = t.paymentMethod ? paymentMethodLabel(t.paymentMethod) : '';
    v.account = accountText(t.accountId);
    v.card = cardText(t.cardId);
  } else if (t.type === 'transfer') {
    if (t.transferKind === 'card_payment') v.type = '振替（カードの引き落とし）';
    v.from = accountText(t.fromAccountId);
    v.to = accountText(t.toAccountId);
    v.card = cardText(t.cardId);
  } else if (t.type === 'invest_buy') {
    v.method = t.paidBy === 'credit' ? 'クレジットカード' : '口座から';
    v.from = accountText(t.fromAccountId);
    v.card = cardText(t.cardId);
    v.holding = holdingText(t.holdingId);
  } else if (t.type === 'invest_sell') {
    v.to = accountText(t.toAccountId);
    v.holding = holdingText(t.holdingId);
  }
  return v;
}

/** 取引の一覧を CSV の文字にする（日付の古い順。BOM は付けない） */
export function buildTransactionsCSV(transactions) {
  const sorted = [...transactions].sort(
    (a, b) => a.date.localeCompare(b.date) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')),
  );
  const rows = [CSV_COLUMNS.map(csvText)];
  for (const t of sorted) {
    const v = transactionValues(t);
    rows.push([
      v.date, // 日付は「2026-12-08」の決まった形なので、そのまま（表計算ソフトが日付として扱える）
      csvText(v.type),
      csvNumber(v.amount),
      csvText(v.category),
      csvText(v.subcategory),
      csvText(v.store),
      csvText(v.item),
      csvText(v.method),
      csvText(v.account),
      csvText(v.from),
      csvText(v.to),
      csvText(v.card),
      csvText(v.holding),
      csvText(v.memo),
    ]);
  }
  return toCSV(rows);
}

/* ---------------- 期間 ---------------- */

/**
 * 期間で絞り込む
 * period：{ type: 'month', value: '2026-12' } / { type: 'year', value: '2026' } / { type: 'all' }
 */
export function filterByPeriod(transactions, period) {
  if (period.type === 'month') return transactions.filter((t) => t.date.slice(0, 7) === period.value);
  if (period.type === 'year') return transactions.filter((t) => t.date.slice(0, 4) === period.value);
  return transactions;
}

/** 記録がある月・年の一覧（新しい順） */
export function availablePeriods(transactions) {
  const months = [...new Set(transactions.map((t) => t.date.slice(0, 7)))].sort().reverse();
  const years = [...new Set(months.map((m) => m.slice(0, 4)))];
  return { months, years };
}

/** ファイル名（例：my-money-kakeibo-2026-12.csv / my-money-kakeibo-2026.csv / my-money-kakeibo-all-20261208.csv） */
export function csvFileName(period, today) {
  if (period.type === 'month' || period.type === 'year') return `my-money-kakeibo-${period.value}.csv`;
  return `my-money-kakeibo-all-${today.replace(/-/g, '')}.csv`;
}
