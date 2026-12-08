// =============================================================
// card-detail.js : クレジットカード1枚の画面
//
// ・#/card/<ID>[/<2026-12>]        … カードの未払い額・次の引き落とし・締め分ごとの明細
// ・#/card/<ID>/pay/<2026-12>      … その締め分の「引き落としを記録」（振替の入力画面を開く）
// =============================================================

import { accountName, findAccount } from '../assets.js';
import {
  STATEMENT_STATUS,
  buildStatements,
  cardRuleText,
  findCard,
  statementFor,
  statementMonthFor,
  unpaidStatements,
  unpaidTotal,
} from '../cards.js';
import { listAllTransactions } from '../transactions.js';
import {
  escapeHTML,
  formatDateLabel,
  formatMonthLabel,
  formatShortDate,
  formatYen,
  isValidMonthKey,
  shiftMonth,
  todayString,
} from '../utils.js';
import { detailNavHTML, emptyState, iconBadge, ICONS, transactionRow } from './components.js';
import { statementLabel } from './card-common.js';
import { renderTransferForm } from './transfer-form.js';

const cardLink = (card, suffix = '') => `#/card/${encodeURIComponent(card.id)}${suffix}`;

/** 締め分の状態の札 */
export function statementBadge(statement) {
  const info = STATEMENT_STATUS[statement.status];
  return `<span class="badge tone-${info.tone}" title="${escapeHTML(info.label)}">${escapeHTML(info.short)}</span>`;
}

/** 引き落とし額と利用額の差についての説明 */
function differenceNote(diff) {
  const reason =
    diff > 0
      ? '年会費・手数料や、記録していない利用があるかもしれません'
      : '利用の一部が次の締め分になったか、金額の入力違いがあるかもしれません';
  return `利用額との差：${formatYen(diff, { sign: true })}（${reason}）`;
}

/** 引き落とし予定の行（ホーム・資産・カレンダーでも使う） */
export function statementRow(s, { showCard = true } = {}) {
  // 記録済み → その記録 ／ 締め前 → カードの画面 ／ 締めたあと → 「引き落としを記録」
  let href = cardLink(s.card, `/pay/${s.statementMonth}`);
  if (s.status === 'paid') href = `#/edit/${encodeURIComponent(s.payment.id)}`;
  else if (s.status === 'open') href = cardLink(s.card, `/${s.statementMonth}`);
  const title = showCard ? `${s.card.name}の引き落とし` : `${statementLabel(s.card, s.statementMonth)}`;
  const sub = [
    `<span class="row-date">${escapeHTML(formatShortDate(s.dueDate))}</span>`,
    statementBadge(s),
    escapeHTML(showCard ? `${s.statementMonth.slice(5).replace(/^0/, '')}月締め分` : `${s.usage.length}件`),
  ].join('');
  return `
    <li>
      <a class="row" href="${href}">
        ${iconBadge({ icon: '💳', color: 'orange' })}
        <span class="row-main">
          <span class="row-title">${escapeHTML(title)}</span>
          <span class="row-sub">${sub}</span>
        </span>
        <span class="row-amount is-plan">${formatYen(s.status === 'paid' ? s.payment.amount : s.amount)}</span>
      </a>
    </li>`;
}

export async function renderCardDetail(root, ctx) {
  const card = findCard(ctx.params[0]);
  if (!card) {
    ctx.replace('#/assets');
    return;
  }
  const today = todayString();
  const transactions = await listAllTransactions();
  const statements = buildStatements(transactions, { cardList: [card], today });
  const unpaid = unpaidStatements(statements);
  const account = card.accountId ? findAccount(card.accountId) : null;
  let month = isValidMonthKey(ctx.params[1] || '') ? ctx.params[1] : statementMonthFor(card, today);

  function draw() {
    const s = statementFor(card, month, transactions, today);
    root.innerHTML = `
      ${detailNavHTML({ backLabel: '資産', rightLabel: '編集', rightHref: cardLink(card, '/edit') })}
      <header class="detail-header">
        ${iconBadge({ icon: '💳', color: 'orange' }, 'is-large')}
        <div>
          <h1>${escapeHTML(card.name)}</h1>
          <p class="header-sub">${escapeHTML(cardRuleText(card))} · ${escapeHTML(account ? `${accountName(account)}から` : '引き落とし口座 未設定')}${card.archived ? ' · 使っていないカード' : ''}</p>
        </div>
      </header>

      <section class="card summary-card">
        <p class="summary-title">未払い（まだ引き落とされていない利用額）</p>
        <p class="summary-balance">${formatYen(unpaidTotal(statements))}</p>
        <p class="hero-note">クレジットカードの支出は使った日に記録済みです。総資産からは引いていません（引き落としを記録したときに口座の残高が減ります）。</p>
      </section>

      ${
        unpaid.length
          ? `<section>
              <div class="section-head"><h2>引き落とし予定</h2></div>
              <ul class="list card">${unpaid.map((u) => statementRow(u, { showCard: false })).join('')}</ul>
            </section>`
          : ''
      }

      <section>
        <div class="month-switcher card" role="group" aria-label="締め分の切り替え">
          <button type="button" class="icon-btn" data-month="${shiftMonth(month, -1)}" aria-label="前の締め分">${ICONS.chevronLeft}</button>
          <div class="month-center is-column">
            <span class="month-label">${escapeHTML(formatMonthLabel(month))}締め分</span>
            <span class="month-sub">${escapeHTML(`${formatShortDate(s.start)}〜${formatShortDate(s.end)}に使った分`)}</span>
          </div>
          <button type="button" class="icon-btn" data-month="${shiftMonth(month, 1)}" aria-label="次の締め分">${ICONS.chevronRight}</button>
        </div>

        <div class="card statement-card">
          <div class="info-row"><span>状態</span>${statementBadge(s)}</div>
          <div class="info-row"><span>利用額（${s.usage.length}件）</span><strong>${formatYen(s.amount)}</strong></div>
          <div class="info-row"><span>引き落とし日</span><span>${escapeHTML(formatDateLabel(s.dueDate, { withYear: true }))}</span></div>
          ${
            s.payment
              ? `<div class="info-row"><span>引き落とし額（記録済み）</span><strong>${formatYen(s.payment.amount)}</strong></div>
                 ${s.payment.amount !== s.amount ? `<p class="list-caption">${escapeHTML(differenceNote(s.payment.amount - s.amount))}</p>` : ''}
                 <a class="btn btn-secondary btn-small" href="#/edit/${encodeURIComponent(s.payment.id)}">引き落としの記録を見る</a>`
              : s.status === 'open'
                ? `<p class="list-caption">締め日（${escapeHTML(formatShortDate(s.end))}）までに使った分が、この締め分に入ります。</p>`
                : `<a class="btn btn-primary btn-small" href="${cardLink(card, `/pay/${month}`)}">引き落としを記録</a>`
          }
        </div>

        <div class="section-head"><h2>この締め分の利用</h2></div>
        ${
          s.usage.length
            ? `<ul class="list card">${s.usage.map((t) => transactionRow(t, { showDate: true })).join('')}</ul>`
            : emptyState({ icon: '🧾', title: 'この締め分の利用はありません' })
        }
      </section>

      <div class="button-row one">
        <a class="btn btn-secondary btn-small" href="#/add">クレジットカードで払った支出を記録</a>
      </div>
      ${card.memo ? `<p class="memo-box card">${escapeHTML(card.memo)}</p>` : ''}`;

    root.querySelector('[data-action="back"]').addEventListener('click', () => ctx.goBack('#/assets'));
    root.querySelectorAll('[data-month]').forEach((btn) =>
      btn.addEventListener('click', () => {
        month = btn.dataset.month;
        // 「戻る」の履歴を増やさずに、URLだけ今の締め分に合わせる
        history.replaceState(history.state, '', cardLink(card, `/${month}`));
        draw();
      }),
    );
  }

  draw();
}

/** #/card/<ID>/pay/<2026-12>：引き落としを記録（すでに記録済みなら、その記録の編集画面を開く） */
export async function renderCardPayment(root, ctx) {
  const card = findCard(ctx.params[0]);
  const month = ctx.params[2];
  if (!card || !isValidMonthKey(month || '')) {
    ctx.replace('#/assets');
    return;
  }
  const statement = statementFor(card, month, await listAllTransactions());
  if (statement.payment) {
    ctx.replace(`#/edit/${encodeURIComponent(statement.payment.id)}`);
    return;
  }
  ctx.statement = statement;
  return renderTransferForm(root, ctx);
}
