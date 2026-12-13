// =============================================================
// assets.js（画面）: 資産の一覧画面  #/assets
// 総資産と、現金・銀行預金・投資資産・その他資産の内訳、クレジットカード（未払い額・次の引き落とし）を表示します。
// 【STEP 7】総資産の下に小さい月カレンダーを置きます（ホームと同じ部品）。
// =============================================================

import {
  accountName,
  accountSubText,
  findAccount,
  holdingTypeInfo,
  kindInfo,
  nisaInfo,
} from '../assets.js';
import { loadAssetOverview } from '../balances.js';
import { buildStatements, cardRuleText, getCards, isCardUsage, unpaidStatements, unpaidTotal } from '../cards.js';
import { listAllTransactions } from '../transactions.js';
import { listAllPlans } from '../plans.js';
import { listAllShifts } from '../jobs.js';
import { escapeHTML, formatPercent, formatShortDate, formatYen } from '../utils.js';
import { iconBadge } from './components.js';
import { miniCalendarHTML, mountMiniCalendar, recordDateHintHTML, showRecordDateHint } from './mini-calendar.js';

export async function renderAssets(root) {
  const [transactions, plans, shifts] = await Promise.all([listAllTransactions(), listAllPlans(), listAllShifts()]);
  const overview = await loadAssetOverview(transactions);
  const { totals } = overview;
  const statements = buildStatements(transactions);

  const activeAccounts = overview.accounts.filter((row) => !row.account.archived);
  const archivedAccounts = overview.accounts.filter((row) => row.account.archived);
  const activeHoldings = overview.holdings.filter((row) => !row.holding.archived);
  const archivedHoldings = overview.holdings.filter((row) => row.holding.archived);
  const byGroup = (group) => activeAccounts.filter((row) => kindInfo(row.account.kind).group === group);

  // 証券口座ごとの「預り金＋商品の評価額」
  const securitiesTotal = (accountId) =>
    overview.accountById.get(accountId).balance +
    overview.holdings.filter((h) => h.holding.accountId === accountId).reduce((sum, h) => sum + h.valuation, 0);

  root.innerHTML = `
    <header class="large-header">
      <h1>資産</h1>
    </header>

    ${totalCardHTML(totals)}

    ${miniCalendarHTML('assets')}

    <div class="quick-actions">
      <a class="quick-btn" href="#/add/transfer"><span class="quick-dot is-transfer" aria-hidden="true">⇄</span>振替を記録</a>
      <a class="quick-btn" href="#/add/invest"><span class="quick-dot is-invest" aria-hidden="true">↗</span>投資を記録</a>
    </div>
    ${recordDateHintHTML()}

    ${groupSection({
      title: '現金',
      total: totals.cash,
      rows: byGroup('cash').map((row) => accountRow(row)),
      addHref: '#/account/new/cash',
      addLabel: '財布などの現金を追加',
    })}

    ${groupSection({
      title: '銀行預金',
      total: totals.bank,
      rows: byGroup('bank').map((row) => accountRow(row)),
      addHref: '#/account/new/bank',
      addLabel: '銀行口座を追加',
    })}

    ${groupSection({
      title: '投資資産',
      total: totals.investment,
      rows: [
        ...byGroup('investment').map((row) => accountRow(row, securitiesTotal(row.account.id), securitiesSub(row, overview))),
        ...activeHoldings.map((row) => holdingRow(row)),
      ],
      addHref: '#/account/new/securities',
      addLabel: '証券口座を追加',
      extraAdd: { href: '#/holding/new', label: '投資商品を追加（NISAもここ）' },
      note: totals.holdingsValue || totals.nisa ? investmentNote(totals) : '',
    })}

    ${groupSection({
      title: 'その他資産',
      total: totals.other,
      rows: byGroup('other').map((row) => accountRow(row)),
      addHref: '#/account/new/emoney',
      addLabel: '電子マネー・プリペイドなどを追加',
    })}

    ${cardSectionHTML(statements, transactions)}

    ${
      archivedAccounts.length || archivedHoldings.length
        ? `
      <details class="archived-section">
        <summary>使っていない口座・商品（${archivedAccounts.length + archivedHoldings.length}）</summary>
        <p class="list-caption">残高・評価額は総資産に含まれています。</p>
        <ul class="list card">
          ${archivedAccounts.map((row) => accountRow(row)).join('')}
          ${archivedHoldings.map((row) => holdingRow(row)).join('')}
        </ul>
      </details>`
        : ''
    }`;

  // 小さい月カレンダー【STEP 7】
  // 今日以外の日付を選ぶと、「振替を記録」「投資を記録」と下の「＋」はその日付で開く【選んだ日付で記録する】
  mountMiniCalendar(root, {
    id: 'assets',
    transactions,
    plans,
    shifts,
    onSelect: (date, day) => showRecordDateHint(root, date, day, '「振替を記録」「投資を記録」'),
  });
}

/** クレジットカードの一覧（未払い額は総資産から引かない。引き落としを記録したときに口座の残高が減る） */
function cardSectionHTML(statements, transactions) {
  const cards = getCards().filter((c) => !c.archived);
  const archived = getCards().filter((c) => c.archived);
  const unassigned = getCards().length ? transactions.filter((t) => isCardUsage(t) && !t.cardId).length : 0;
  const rows = [...cards, ...archived].map((card) => {
    const next = unpaidStatements(statements).find((s) => s.cardId === card.id);
    const sub = next ? `次の引き落とし ${formatShortDate(next.dueDate)}・${formatYen(next.amount)}` : cardRuleText(card);
    return `
      <li>
        <a class="row" href="#/card/${encodeURIComponent(card.id)}">
          ${iconBadge({ icon: '💳', color: 'orange' })}
          <span class="row-main">
            <span class="row-title">${escapeHTML(card.name)}${card.archived ? '（使っていない）' : ''}</span>
            <span class="row-sub">${escapeHTML(sub)}</span>
          </span>
          <span class="row-amount-stack">
            <span class="row-amount">${formatYen(unpaidTotal(statements, card.id))}</span>
            <span class="row-amount-sub">未払い</span>
          </span>
        </a>
      </li>`;
  });
  return `
    <section class="asset-section">
      <div class="section-head">
        <h2>クレジットカード</h2>
        <span class="section-total">未払い ${formatYen(unpaidTotal(statements))}</span>
      </div>
      <ul class="list card">
        ${rows.join('')}
        <li><a class="row add-row" href="#/card/new"><span class="add-plus" aria-hidden="true">＋</span>クレジットカードを追加</a></li>
      </ul>
      <p class="list-caption">未払い額（まだ引き落とされていない利用額）は総資産から引いていません。引き落としを記録したときに、口座の残高が減ります。${
        unassigned ? `カードを選んでいないクレジットカードの記録が${unassigned}件あります（記録を開いてカードを選ぶと、引き落とし予定に入ります）。` : ''
      }</p>
    </section>`;
}

/** 総資産のカード（ホーム画面でも使う） */
export function totalCardHTML(totals, { linkToAssets = false } = {}) {
  return `
    <section class="card summary-card" aria-label="総資産">
      <p class="summary-title">総資産</p>
      <p class="summary-balance ${totals.total < 0 ? 'is-negative' : ''}">${formatYen(totals.total)}</p>
      <div class="summary-grid tile-grid">
        <div class="stat"><span class="stat-label">現金</span><span class="stat-value">${formatYen(totals.cash)}</span></div>
        <div class="stat"><span class="stat-label">銀行預金</span><span class="stat-value">${formatYen(totals.bank)}</span></div>
        <div class="stat"><span class="stat-label">投資資産</span><span class="stat-value">${formatYen(totals.investment)}</span></div>
        <div class="stat"><span class="stat-label">その他資産</span><span class="stat-value">${formatYen(totals.other)}</span></div>
      </div>
      <p class="nisa-line">
        <span>うちNISA評価額</span>
        <strong>${formatYen(totals.nisa)}</strong>
      </p>
      ${linkToAssets ? '<a class="card-footer-link" href="#/assets">資産の内訳を見る<span aria-hidden="true">›</span></a>' : ''}
    </section>`;
}

function investmentNote(totals) {
  const gainClass = totals.unrealizedGain >= 0 ? 'is-positive' : 'is-negative';
  return `
    <div class="card note-card">
      <div class="info-row"><span>投資商品の評価額</span><strong>${formatYen(totals.holdingsValue)}</strong></div>
      <div class="info-row"><span>取得金額（元本）</span><span>${formatYen(totals.cost)}</span></div>
      <div class="info-row"><span>評価損益</span><strong class="${gainClass}">${formatYen(totals.unrealizedGain, { sign: true })}（${formatPercent(totals.cost > 0 ? totals.unrealizedGain / totals.cost : NaN)}）</strong></div>
      <div class="info-row"><span>NISA評価額</span><strong>${formatYen(totals.nisa)}</strong></div>
      <div class="info-row sub"><span>　つみたて投資枠</span><span>${formatYen(totals.nisaTsumitate)}</span></div>
      <div class="info-row sub"><span>　成長投資枠</span><span>${formatYen(totals.nisaGrowth)}</span></div>
      <p class="list-caption">NISAは投資資産の内訳です（総資産に二重には足していません）。</p>
    </div>`;
}

function securitiesSub(row, overview) {
  const count = overview.holdings.filter((h) => h.holding.accountId === row.account.id).length;
  return `預り金 ${formatYen(row.balance)} · 商品 ${count}件`;
}

function groupSection({ title, total, rows, addHref, addLabel, extraAdd = null, note = '' }) {
  return `
    <section class="asset-section">
      <div class="section-head">
        <h2>${escapeHTML(title)}</h2>
        <span class="section-total">${formatYen(total)}</span>
      </div>
      <ul class="list card">
        ${rows.join('')}
        <li><a class="row add-row" href="${addHref}"><span class="add-plus" aria-hidden="true">＋</span>${escapeHTML(addLabel)}</a></li>
        ${extraAdd ? `<li><a class="row add-row" href="${extraAdd.href}"><span class="add-plus" aria-hidden="true">＋</span>${escapeHTML(extraAdd.label)}</a></li>` : ''}
      </ul>
      ${note}
    </section>`;
}

/** 口座1件の行 */
export function accountRow(row, amount = row.balance, subOverride = '') {
  const account = row.account;
  const sub =
    subOverride ||
    [accountSubText(account), row.anchor ? `確認 ${formatShortDate(row.anchor.date)}` : ''].filter(Boolean).join(' · ');
  return `
    <li>
      <a class="row" href="#/account/${encodeURIComponent(account.id)}">
        ${iconBadge(kindInfo(account.kind))}
        <span class="row-main">
          <span class="row-title">${escapeHTML(accountName(account))}</span>
          <span class="row-sub">${escapeHTML(sub)}</span>
        </span>
        <span class="row-amount ${amount < 0 ? 'is-negative' : ''}">${formatYen(amount)}</span>
      </a>
    </li>`;
}

/** 投資商品1件の行 */
export function holdingRow(row) {
  const holding = row.holding;
  const nisa = nisaInfo(holding.nisa).short;
  const sub = [accountName(findAccount(holding.accountId)), holdingTypeInfo(holding.assetType).label].join(' · ');
  return `
    <li>
      <a class="row" href="#/holding/${encodeURIComponent(holding.id)}">
        ${iconBadge({ icon: holdingTypeInfo(holding.assetType).icon, color: 'indigo' })}
        <span class="row-main">
          <span class="row-title">${nisa ? `<span class="badge is-nisa">${escapeHTML(nisa)}</span>` : ''}${escapeHTML(holding.name)}</span>
          <span class="row-sub">${escapeHTML(sub)}</span>
        </span>
        <span class="row-amount-stack">
          <span class="row-amount">${formatYen(row.valuation)}</span>
          <span class="row-amount-sub ${row.gain >= 0 ? 'is-positive' : 'is-negative'}">${formatYen(row.gain, { sign: true })}</span>
        </span>
      </a>
    </li>`;
}
