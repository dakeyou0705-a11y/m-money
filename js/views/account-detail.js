// =============================================================
// account-detail.js : 口座1件の画面  #/account/<ID>
// 残高・最終確認日・入出金の記録を表示します。
// =============================================================

import { accountName, accountSubText, deleteSnapshot, findAccount, kindInfo, listSnapshotsFor } from '../assets.js';
import { compareByTime, loadAssetOverview, touchesAccount } from '../balances.js';
import { listAllTransactions } from '../transactions.js';
import { alertDialog, confirmDialog, showToast } from '../ui.js';
import { escapeHTML, formatDateLabel, formatShortDate, formatYen, todayString } from '../utils.js';
import { holdingRow } from './assets.js';
import { detailNavHTML, emptyState, iconBadge, transactionRow } from './components.js';

const MAX_ITEMS = 100;

export async function renderAccountDetail(root, ctx) {
  const accountId = ctx.params[0];
  const account = findAccount(accountId);
  if (!account) {
    ctx.replace('#/assets'); // 削除された口座の場合は資産画面へ
    return;
  }

  const transactions = await listAllTransactions();
  const [overview, snapshots] = await Promise.all([loadAssetOverview(transactions), listSnapshotsFor(accountId)]);
  const row = overview.accountById.get(accountId);
  const isSecurities = account.kind === 'securities';
  const holdings = overview.holdings.filter((h) => h.holding.accountId === accountId);
  const holdingsValue = holdings.reduce((sum, h) => sum + h.valuation, 0);
  const today = todayString();

  // 取引と残高記録を、新しい順に並べる
  const events = [
    ...transactions.filter((t) => touchesAccount(t, accountId)).map((t) => ({ kind: 'tx', item: t })),
    ...snapshots.map((s) => ({ kind: 'snapshot', item: s })),
  ].sort((a, b) => compareByTime(b.item, a.item));

  root.innerHTML = `
    ${detailNavHTML({ backLabel: '資産', rightLabel: '編集', rightHref: `#/account/${encodeURIComponent(accountId)}/edit` })}
    <header class="detail-header">
      ${iconBadge(kindInfo(account.kind), 'is-large')}
      <div>
        <h1>${escapeHTML(accountName(account))}</h1>
        <p class="header-sub">${escapeHTML([kindInfo(account.kind).label, accountSubText(account)].filter(Boolean).join(' · '))}${account.archived ? ' · 使っていない口座' : ''}</p>
      </div>
    </header>

    <section class="card summary-card">
      <p class="summary-title">${isSecurities ? '預り金（証券口座内の現金）' : '残高'}</p>
      <p class="summary-balance ${row.balance < 0 ? 'is-negative' : ''}">${formatYen(row.balance)}</p>
      <p class="hero-note">${
        row.anchor
          ? `${formatDateLabel(row.anchor.date)}に確認した残高 ${formatYen(row.anchor.balance)} に、その後の取引 ${row.reflectedCount}件 を反映`
          : '残高の記録がありません'
      }</p>
      ${
        isSecurities
          ? `<div class="info-row"><span>投資商品の評価額</span><strong>${formatYen(holdingsValue)}</strong></div>
             <div class="info-row"><span>合計（預り金＋評価額）</span><strong>${formatYen(row.balance + holdingsValue)}</strong></div>`
          : ''
      }
      <div class="button-row">
        <a class="btn btn-secondary btn-small" href="#/account/${encodeURIComponent(accountId)}/adjust">残高を修正</a>
        <a class="btn btn-secondary btn-small" href="#/add/transfer/${encodeURIComponent(accountId)}">振替</a>
      </div>
    </section>

    ${
      isSecurities
        ? `
      <section>
        <div class="section-head"><h2>保有している投資商品</h2></div>
        <ul class="list card">
          ${holdings.map((h) => holdingRow(h)).join('')}
          <li><a class="row add-row" href="#/holding/new/${encodeURIComponent(accountId)}"><span class="add-plus" aria-hidden="true">＋</span>投資商品を追加</a></li>
        </ul>
      </section>`
        : ''
    }

    ${account.memo ? `<p class="memo-box card">${escapeHTML(account.memo)}</p>` : ''}

    <section>
      <div class="section-head"><h2>入出金の記録</h2></div>
      ${
        events.length
          ? `<ul class="list card" data-role="events">
              ${events
                .slice(0, MAX_ITEMS)
                .map((e) => (e.kind === 'tx' ? transactionRow(e.item, { showDate: true, accountId }) : snapshotRow(e.item)))
                .join('')}
            </ul>
            <p class="list-caption">「残高を確認」より下（前）の取引は、確認した残高にすでに含まれています。${
              events.some((e) => e.kind === 'tx' && e.item.date > today) ? '今日より後の日付の取引は、その日になるまで残高に反映しません。' : ''
            }${events.length > MAX_ITEMS ? `新しい${MAX_ITEMS}件だけを表示しています。` : ''}</p>`
          : emptyState({ icon: '🧾', title: 'まだ記録がありません' })
      }
    </section>`;

  root.querySelector('[data-action="back"]').addEventListener('click', () => ctx.goBack('#/assets'));

  // 残高記録をタップしたら削除できるようにする
  root.querySelector('[data-role="events"]')?.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-snapshot-id]');
    if (!button) return;
    const snapshot = snapshots.find((s) => s.id === button.dataset.snapshotId);
    if (!snapshot) return;
    if (snapshots.length <= 1) {
      await alertDialog({
        title: 'この記録は削除できません',
        message: '残高を計算する基準になっているためです。残高を変えたいときは「残高を修正」を使ってください。',
      });
      return;
    }
    const ok = await confirmDialog({
      title: 'この残高の記録を削除しますか？',
      message: `${formatDateLabel(snapshot.date)}　${formatYen(snapshot.balance)}\n削除すると、ひとつ前の記録を基準に残高を計算し直します。`,
      confirmText: '削除',
      danger: true,
    });
    if (!ok) return;
    try {
      await deleteSnapshot(snapshot);
      showToast('削除しました');
      renderAccountDetail(root, ctx);
    } catch (error) {
      showToast(error.message, { type: 'error' });
    }
  });
}

/** 残高記録の行 */
function snapshotRow(s) {
  const label = s.source === 'initial' ? '最初の残高' : '残高を確認';
  const details = [formatShortDate(s.date), s.memo].filter(Boolean).join(' · ');
  return `
    <li>
      <button type="button" class="row is-marker" data-snapshot-id="${escapeHTML(s.id)}">
        ${iconBadge({ icon: '✅', color: 'gray' })}
        <span class="row-main">
          <span class="row-title">${label}</span>
          <span class="row-sub">${escapeHTML(details)}</span>
        </span>
        <span class="row-amount is-muted">${formatYen(s.balance)}</span>
      </button>
    </li>`;
}
