// =============================================================
// components.js : 複数の画面で使う表示部品
// =============================================================

import { findCategory, findSubcategory } from '../categories.js';
import { accountName, findAccount, findHolding, holdingName, holdingTypeInfo } from '../assets.js';
import { accountDelta } from '../balances.js';
import { paymentMethodLabel } from '../transactions.js';
import { cardName, findCard } from '../cards.js';
import { findJob, jobName } from '../jobs.js';
import { canComplete, describePlan, isOverdue, planEndDate, planKindInfo, planTimeText } from '../plans.js';
import { findLabel } from '../labels.js';
import { escapeHTML, formatMonthLabel, formatShortDate, formatYen, todayString } from '../utils.js';
import { checklistBadgeHTML } from './checklist.js';

/** 丸いアイコン（{ icon: '🍙', color: 'orange' } の形を受け取る） */
export function iconBadge(info, extraClass = '') {
  return `<span class="cat-icon ${extraClass}" data-color="${escapeHTML(info?.color || 'gray')}" aria-hidden="true"><span>${escapeHTML(info?.icon || '❔')}</span></span>`;
}

/** 色の丸だけの印（バイト先の色など） */
export function colorDotHTML(color, extraClass = '') {
  return `<span class="cat-icon color-mark ${extraClass}" data-color="${escapeHTML(color)}" aria-hidden="true"></span>`;
}

/** カテゴリーの丸いアイコン */
export function categoryIcon(category, extraClass = '') {
  return iconBadge(category, extraClass);
}

/** 取引の金額表示（支出は「-¥850」、収入は「+¥120,000」、振替・投資は「¥20,000」） */
export function signedAmount(t) {
  if (t.type === 'income') return formatYen(t.amount, { sign: true });
  if (t.type === 'expense') return formatYen(-t.amount);
  return formatYen(t.amount);
}

/**
 * 取引を画面に表示するための情報を作る
 * 戻り値：{ icon, color, title, details: [補足の文字...] }
 */
export function describeTransaction(t) {
  if (t.type === 'transfer') {
    const from = accountName(findAccount(t.fromAccountId));
    if (t.transferKind === 'card_payment') {
      const title = t.cardId ? `${cardName(findCard(t.cardId))}の引き落とし` : 'カードの引き落とし';
      const details = ['振替'];
      if (t.statementMonth) details.push(`${formatMonthLabel(t.statementMonth)}締め分`);
      details.push(`${from}から`);
      return { icon: '💳', color: 'blue', title, details };
    }
    const to = accountName(findAccount(t.toAccountId));
    return { icon: '🔁', color: 'blue', title: `${from} → ${to}`, details: ['振替'] };
  }

  if (t.type === 'invest_buy' || t.type === 'invest_sell') {
    const holding = findHolding(t.holdingId);
    const icon = holdingTypeInfo(holding?.assetType).icon;
    if (t.type === 'invest_buy') {
      let source = `${accountName(findAccount(t.fromAccountId))}から`;
      if (t.paidBy === 'credit') source = t.cardId ? cardName(findCard(t.cardId)) : 'クレジットカード';
      return { icon, color: 'indigo', title: `購入：${holdingName(holding)}`, details: ['投資', source] };
    }
    return {
      icon,
      color: 'indigo',
      title: `売却：${holdingName(holding)}`,
      details: ['投資', `売却益 ${formatYen(t.gain || 0, { sign: true })}`, `${accountName(findAccount(t.toAccountId))}へ`],
    };
  }

  // 支出・収入
  const category = findCategory(t.categoryId);
  const sub = findSubcategory(category, t.subcategoryId);
  const categoryText = category ? (sub ? `${category.name}／${sub.name}` : category.name) : '未分類';
  // 1行目：店舗名 → 商品名 → カテゴリー名 の順で、入力されているものを表示
  const title = t.store || t.item || categoryText;
  const details = [];
  if (title !== categoryText) details.push(categoryText);
  if (t.store && t.item) details.push(t.item);
  // クレジットカードは、カードを選んでいればカードの名前を表示する
  const methodLabel = t.paymentMethod === 'credit' && t.cardId ? `💳${cardName(findCard(t.cardId))}` : paymentMethodLabel(t.paymentMethod);
  details.push(methodLabel);
  if (t.jobId) details.push(`${jobName(findJob(t.jobId))}・${formatMonthLabel(t.periodMonth)}締め分`); // バイトの給料
  if (t.accountId) {
    const name = accountName(findAccount(t.accountId));
    if (name !== methodLabel) details.push(name); // 「PayPay · PayPay」のように同じ名前を2回並べない
  }
  return { icon: category?.icon, color: category?.color, title, details };
}

/**
 * 取引1件の行（タップすると編集画面へ）
 * accountId を渡すと、その口座から見た増減（+/-）を表示する
 */
export function transactionRow(t, { showDate = false, accountId = null } = {}) {
  const info = describeTransaction(t);
  const details = showDate ? [formatShortDate(t.date), ...info.details] : info.details;

  let amountText = signedAmount(t);
  let amountClass = t.type === 'income' ? 'is-income' : t.type === 'expense' ? 'is-expense' : 'is-transfer';
  if (accountId) {
    const delta = accountDelta(t, accountId);
    amountText = formatYen(delta, { sign: true });
    amountClass = delta > 0 ? 'is-income' : 'is-expense';
  }

  return `
    <li>
      <a class="row" href="#/edit/${encodeURIComponent(t.id)}">
        ${iconBadge(info)}
        <span class="row-main">
          <span class="row-title">${escapeHTML(info.title)}</span>
          <span class="row-sub">${escapeHTML(details.join(' · '))}${t.memo ? ' · 📝' : ''}</span>
        </span>
        <span class="row-amount ${amountClass}">${amountText}</span>
      </a>
    </li>`;
}

/** 取引の一覧 */
export function transactionList(items, options) {
  return `<ul class="list card">${items.map((t) => transactionRow(t, options)).join('')}</ul>`;
}

/* ---------------- 予定【STEP 3】 ---------------- */

/** 予定の金額表示（支出は「-¥80,000」、収入は「+¥250,000」、未入力は「金額未定」。「その他」の予定で未入力なら表示しない） */
export function planAmountText(plan) {
  if (!plan.amount) return plan.kind === 'event' ? '' : '金額未定';
  if (plan.kind === 'expense') return formatYen(-plan.amount);
  if (plan.kind === 'income') return formatYen(plan.amount, { sign: true });
  return formatYen(plan.amount);
}

/** 予定の状態の小さな札（未実績 / 予定日超過 / 実績済み） */
export function planStatusBadge(plan, today = todayString()) {
  if (plan.kind === 'event') return ''; // 「その他」の予定は実績にしないので表示しない
  if (plan.status === 'done') return '<span class="badge is-done">実績済み</span>';
  if (isOverdue(plan, today)) return '<span class="badge is-overdue" title="予定日を過ぎても、まだ実績にしていません">予定日超過</span>';
  return '<span class="badge is-planned">未実績</span>';
}

/** 予定の色（ラベルがあればラベルの色、なければ種類の色）【STEP 7】 */
export function planColor(plan) {
  return findLabel(plan.labelId)?.color || planKindInfo(plan.kind).color;
}

/** ラベルの小さな札（例：「学校」を緑で）【STEP 7】 */
export function labelTagHTML(labelId) {
  const label = findLabel(labelId);
  return label ? `<span class="label-tag tint" data-color="${escapeHTML(label.color)}">${escapeHTML(label.name)}</span>` : '';
}

/**
 * 予定1件の行（タップすると予定の編集画面へ）
 * まだ実績にしていない予定には「実績にする」ボタンを付ける
 * 【STEP 7】ラベル・時刻（何日も続く予定は期間）・場所も表示する
 */
export function planRow(plan, { showDate = false, today = todayString() } = {}) {
  const base = describePlan(plan);
  const label = findLabel(plan.labelId);
  const time = planTimeText(plan);
  // 「その他」の予定はラベルの色で表示する（支出・収入はカテゴリーの色のまま）
  const info = plan.kind === 'event' && label ? { ...base, color: label.color } : base;
  // 「その他」の予定で、ラベルか時刻があるときは「その他の予定」という説明を省く（行を短くするため）
  const details = plan.kind === 'event' && (label || time) ? info.details.slice(1) : [...info.details];
  if (plan.location) details.push(`📍${plan.location}`);
  const done = plan.status === 'done';
  // 2行目：日付 → 状態 → ラベル → 時刻 → 内容 の順（幅が足りないときは後ろから省略される）
  // （何日も続く予定は、時刻の欄に「12/24（木）〜12/26（土）」と期間を出すので、日付は重ねて出さない）
  const multiDay = planEndDate(plan) !== plan.date;
  const dateText = showDate && !multiDay ? `<span class="row-date">${escapeHTML(formatShortDate(plan.date))}</span>` : '';
  const subParts = [time ? `<span class="row-time">${escapeHTML(time)}</span>` : '', escapeHTML(details.join(' · '))].filter(Boolean);
  const id = encodeURIComponent(plan.id);
  const amountHTML = `<span class="row-amount ${done ? 'is-muted' : 'is-plan'}">${escapeHTML(planAmountText(plan))}</span>`;
  const action = canComplete(plan);
  return `
    <li class="plan-item ${done ? 'is-done' : ''} ${action ? 'has-action' : ''}">
      <a class="row" href="#/plan/${id}">
        ${iconBadge(info)}
        <span class="row-main">
          <span class="row-title">${recurringMark(plan)}${escapeHTML(info.title)}</span>
          <span class="row-sub">${dateText}${planStatusBadge(plan, today)}${labelTagHTML(plan.labelId)}${checklistBadgeHTML(plan)}${subParts.join(' · ')}${plan.memo ? ' · 📝' : ''}</span>
        </span>
        ${action ? '' : amountHTML}
      </a>
      ${
        // まだ実績にしていない予定：右側に「金額」と「実績にする」ボタンを縦に並べる
        action
          ? `<div class="plan-side">
               ${amountHTML}
               <a class="plan-complete-btn" href="#/plan/${id}/complete" aria-label="「${escapeHTML(plan.title)}」を実績にする">実績にする</a>
             </div>`
          : ''
      }
    </li>`;
}

/** 定期設定から作った予定の印「🔁」【STEP 4】 */
export function recurringMark(plan) {
  return plan.recurringId ? '<span class="rec-mark" title="定期設定から作った予定" aria-label="定期設定の予定">🔁</span>' : '';
}

/** 予定の一覧 */
export function planList(plans, options) {
  return `<ul class="list card plan-list">${plans.map((p) => planRow(p, options)).join('')}</ul>`;
}

/** データがないときの表示 */
export function emptyState({ icon = '📒', title, message = '', action = null }) {
  return `
    <div class="empty card">
      <div class="empty-icon" aria-hidden="true">${icon}</div>
      <p class="empty-title">${escapeHTML(title)}</p>
      ${message ? `<p class="empty-message">${escapeHTML(message)}</p>` : ''}
      ${action ? `<a class="btn btn-primary btn-inline" href="${escapeHTML(action.href)}">${escapeHTML(action.label)}</a>` : ''}
    </div>`;
}

/** 戻るボタンと右側のリンクがある、詳細画面の上部 */
export function detailNavHTML({ backLabel = '戻る', rightLabel = '', rightHref = '' } = {}) {
  return `
    <nav class="detail-nav">
      <button type="button" class="back-link" data-action="back">${ICONS.chevronLeft}<span>${escapeHTML(backLabel)}</span></button>
      ${rightHref ? `<a class="nav-link" href="${escapeHTML(rightHref)}">${escapeHTML(rightLabel)}</a>` : ''}
    </nav>`;
}

/** 左右の矢印アイコン */
export const ICONS = {
  chevronLeft:
    '<svg viewBox="0 0 24 24" aria-hidden="true" class="icon"><path d="M15 5l-7 7 7 7"/></svg>',
  chevronRight:
    '<svg viewBox="0 0 24 24" aria-hidden="true" class="icon"><path d="M9 5l7 7-7 7"/></svg>',
};
