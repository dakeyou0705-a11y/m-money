// =============================================================
// card-common.js : 入力画面で使う「クレジットカード」の部品
// （カードの選択肢・「何月締め分・いつ引き落とし」の説明・締め分の選択肢）
// =============================================================

import { accountName, findAccount } from '../assets.js';
import { cardName, dueDateFor, findCard, getActiveCards, getCards, statementMonthFor, statementPeriod } from '../cards.js';
import { escapeHTML, formatDateLabel, formatMonthLabel, formatShortDate, isValidDateString, shiftMonth } from '../utils.js';

/** 新しく記録するときに最初に選ぶカード（使っていないカード以外の最初の1枚。なければ未指定） */
export const defaultCardId = () => getActiveCards()[0]?.id || '';

/** カードの選択肢（selectedId が「使っていないカード」でも、選択中なら表示する） */
export function cardOptionsHTML(selectedId = '', { noneLabel = '指定しない' } = {}) {
  const list = getCards().filter((c) => !c.archived || c.id === selectedId);
  const none = `<option value="">${escapeHTML(getCards().length === 0 ? 'カード未登録（指定しない）' : noneLabel)}</option>`;
  return (
    none +
    list
      .map(
        (c) =>
          `<option value="${escapeHTML(c.id)}"${c.id === selectedId ? ' selected' : ''}>${escapeHTML(c.name)}${c.archived ? '（使っていないカード）' : ''}</option>`,
      )
      .join('')
  );
}

/** 「12月締め分 → 2027年1月10日（日）に〇〇銀行から引き落とし予定」の説明 */
export function cardHintText(cardId, date) {
  if (!cardId) {
    return getCards().length === 0
      ? '「資産」→「クレジットカード」でカードを登録すると、引き落とし日が自動で計算されます。'
      : 'カードを選ぶと、引き落とし日が自動で計算されます。';
  }
  const card = findCard(cardId);
  if (!card || !isValidDateString(date)) return '';
  const month = statementMonthFor(card, date);
  const account = card.accountId ? `${accountName(findAccount(card.accountId))}から` : '';
  return `🗓️ ${formatMonthLabel(month)}締め分 → ${formatDateLabel(dueDateFor(card, month), { withYear: true })}に${account}引き落とし予定`;
}

/** 締め分の表示名「2026年12月締め分（11/16〜12/15）」 */
export function statementLabel(card, statementMonth) {
  const { start, end } = statementPeriod(card, statementMonth);
  return `${formatMonthLabel(statementMonth)}締め分（${formatShortDate(start)}〜${formatShortDate(end)}）`;
}

/**
 * 締め分の選択肢（引き落とし日の前後の数か月分）
 * aroundDate：この日に引き落とされる締め分を中心にする
 */
export function statementOptionsHTML(cardId, selectedMonth, aroundDate) {
  const card = findCard(cardId);
  if (!card) return '';
  // 引き落とし日が aroundDate に近い締め分を探す（引き落としの月 - 翌月/翌々月）
  const center = shiftMonth(aroundDate.slice(0, 7), -card.paymentMonthOffset);
  const months = [];
  for (let i = -4; i <= 2; i += 1) months.push(shiftMonth(center, i));
  if (selectedMonth && !months.includes(selectedMonth)) months.push(selectedMonth);
  months.sort().reverse();
  return months
    .map((m) => {
      const label = `${statementLabel(card, m)}・${formatShortDate(dueDateFor(card, m))}引き落とし`;
      return `<option value="${m}"${m === selectedMonth ? ' selected' : ''}>${escapeHTML(label)}</option>`;
    })
    .join('');
}

/** 引き落とし日が aroundDate にいちばん近い締め分 */
export function nearestStatementMonth(card, aroundDate) {
  const center = shiftMonth(aroundDate.slice(0, 7), -card.paymentMonthOffset);
  let best = center;
  let bestDiff = Infinity;
  for (let i = -2; i <= 2; i += 1) {
    const m = shiftMonth(center, i);
    const diff = Math.abs(new Date(dueDateFor(card, m)) - new Date(aroundDate));
    if (diff < bestDiff) {
      best = m;
      bestDiff = diff;
    }
  }
  return best;
}

export { cardName };
