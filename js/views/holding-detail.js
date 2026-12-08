// =============================================================
// holding-detail.js : 投資商品1件の画面  #/holding/<ID>
// 評価額・取得金額・評価損益・売却益と、購入・売却・評価額の記録を表示します。
// =============================================================

import {
  accountName,
  deleteSnapshot,
  findAccount,
  findHolding,
  holdingTypeInfo,
  listSnapshotsFor,
  nisaInfo,
} from '../assets.js';
import { compareByTime, loadAssetOverview } from '../balances.js';
import { listAllTransactions } from '../transactions.js';
import { alertDialog, confirmDialog, showToast } from '../ui.js';
import { escapeHTML, formatDateLabel, formatPercent, formatQuantity, formatShortDate, formatYen } from '../utils.js';
import { detailNavHTML, emptyState, iconBadge, transactionRow } from './components.js';

export async function renderHoldingDetail(root, ctx) {
  const holdingId = ctx.params[0];
  const holding = findHolding(holdingId);
  if (!holding) {
    ctx.replace('#/assets');
    return;
  }

  const transactions = await listAllTransactions();
  const [overview, snapshots] = await Promise.all([loadAssetOverview(transactions), listSnapshotsFor(holdingId)]);
  const state = overview.holdingById.get(holdingId);
  const nisa = nisaInfo(holding.nisa);
  const type = holdingTypeInfo(holding.assetType);
  const gainClass = state.gain >= 0 ? 'is-positive' : 'is-negative';

  const events = [
    ...transactions.filter((t) => t.holdingId === holdingId).map((t) => ({ kind: 'tx', item: t })),
    ...snapshots.map((s) => ({ kind: 'snapshot', item: s })),
  ].sort((a, b) => compareByTime(b.item, a.item));

  root.innerHTML = `
    ${detailNavHTML({ backLabel: '戻る', rightLabel: '編集', rightHref: `#/holding/${encodeURIComponent(holdingId)}/edit` })}
    <header class="detail-header">
      ${iconBadge({ icon: type.icon, color: 'indigo' }, 'is-large')}
      <div>
        <h1>${escapeHTML(holding.name)}</h1>
        <p class="header-sub">${escapeHTML([accountName(findAccount(holding.accountId)), type.label].join(' · '))}${holding.archived ? ' · 使っていない商品' : ''}</p>
        ${nisa.short ? `<span class="badge is-nisa">${escapeHTML(nisa.label)}</span>` : ''}
      </div>
    </header>

    <section class="card summary-card">
      <p class="summary-title">評価額</p>
      <p class="summary-balance">${formatYen(state.valuation)}</p>
      <p class="gain-big ${gainClass}">${formatYen(state.gain, { sign: true })}（${formatPercent(state.gainRate)}）</p>
      <div class="info-row"><span>取得金額（元本）</span><strong>${formatYen(state.cost)}</strong></div>
      <div class="info-row"><span>保有数量</span><span>${formatQuantity(state.quantity)}</span></div>
      <div class="info-row"><span>評価額を確認した日</span><span>${state.anchor ? formatDateLabel(state.anchor.date) : '—'}</span></div>
      <div class="info-row"><span>売却益の累計（実現した損益）</span><span class="${state.realizedGain >= 0 ? 'is-positive' : 'is-negative'}">${formatYen(state.realizedGain, { sign: true })}</span></div>
      ${holding.monthlyContribution ? `<div class="info-row"><span>毎月の積立金額</span><span>${formatYen(holding.monthlyContribution)}</span></div>` : ''}
      <div class="button-row three">
        <a class="btn btn-secondary btn-small" href="#/add/invest/buy/${encodeURIComponent(holdingId)}">購入・積立</a>
        <a class="btn btn-secondary btn-small" href="#/add/invest/sell/${encodeURIComponent(holdingId)}">売却</a>
        <a class="btn btn-secondary btn-small" href="#/holding/${encodeURIComponent(holdingId)}/valuation">評価額を更新</a>
      </div>
    </section>
    <p class="list-caption">評価額は自動では更新されません。証券会社のアプリなどで確認して「評価額を更新」で記録してください。評価額の増減は収入・支出には含めません。</p>

    ${holding.memo ? `<p class="memo-box card">${escapeHTML(holding.memo)}</p>` : ''}

    <section>
      <div class="section-head"><h2>記録</h2></div>
      ${
        events.length
          ? `<ul class="list card" data-role="events">
              ${events.map((e) => (e.kind === 'tx' ? transactionRow(e.item, { showDate: true }) : snapshotRow(e.item))).join('')}
            </ul>`
          : emptyState({ icon: '🧾', title: 'まだ記録がありません' })
      }
    </section>`;

  root.querySelector('[data-action="back"]').addEventListener('click', () => ctx.goBack('#/assets'));

  root.querySelector('[data-role="events"]')?.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-snapshot-id]');
    if (!button) return;
    const snapshot = snapshots.find((s) => s.id === button.dataset.snapshotId);
    if (!snapshot) return;
    if (snapshots.length <= 1) {
      await alertDialog({
        title: 'この記録は削除できません',
        message: '評価額を計算する基準になっているためです。評価額を変えたいときは「評価額を更新」を使ってください。',
      });
      return;
    }
    const ok = await confirmDialog({
      title: 'この評価額の記録を削除しますか？',
      message: `${formatDateLabel(snapshot.date)}　評価額 ${formatYen(snapshot.valuation)}\n削除すると、ひとつ前の記録を基準に計算し直します。`,
      confirmText: '削除',
      danger: true,
    });
    if (!ok) return;
    try {
      await deleteSnapshot(snapshot);
      showToast('削除しました');
      renderHoldingDetail(root, ctx);
    } catch (error) {
      showToast(error.message, { type: 'error' });
    }
  });
}

function snapshotRow(s) {
  const label = s.source === 'initial' ? '最初の保有状況' : '評価額を確認';
  const details = [formatShortDate(s.date), `取得金額 ${formatYen(s.cost)}`, s.memo].filter(Boolean).join(' · ');
  return `
    <li>
      <button type="button" class="row is-marker" data-snapshot-id="${escapeHTML(s.id)}">
        ${iconBadge({ icon: '✅', color: 'gray' })}
        <span class="row-main">
          <span class="row-title">${label}</span>
          <span class="row-sub">${escapeHTML(details)}</span>
        </span>
        <span class="row-amount is-muted">${formatYen(s.valuation)}</span>
      </button>
    </li>`;
}
