// =============================================================
// recurring-list.js : 定期設定の一覧と、設定ごとの画面【STEP 4】
//
// ・#/recurrings      … 一覧（設定名・金額・周期・次回発生日・種類・有効／停止）
// ・#/recurring/<ID>  … 設定の画面（次回発生日・これからの予定・発生履歴・一時停止／再開）
//
// 定期設定から作るのはカレンダーの「予定」だけです。残高・収支は、予定を「実績にする」まで変わりません。
// =============================================================

import { listAllPlans } from '../plans.js';
import { listAllTransactions } from '../transactions.js';
import {
  countFuturePlans,
  describeRecurring,
  findRecurring,
  frequencyText,
  getRecurrings,
  listPlansOfRecurring,
  nextOccurrenceDate,
  pauseRecurring,
  recurringKindInfo,
  resumeRecurring,
  upcomingOccurrences,
} from '../recurrings.js';
import { confirmDialog, showToast } from '../ui.js';
import { addDays, escapeHTML, formatDateLabel, formatShortDate, formatYen, todayString } from '../utils.js';
import { detailNavHTML, emptyState, iconBadge, planAmountText, planList } from './components.js';

const KIND_TONES = { income: 'green', expense: 'red', transfer: 'blue', invest: 'indigo', event: 'purple' };
const HISTORY_COUNT = 24; // 発生履歴に表示する数

const recurringLink = (r, suffix = '') => `#/recurring/${encodeURIComponent(r.id)}${suffix}`;

/** 種類の札（収入・支出・振替・積立） */
function kindBadge(setting) {
  const info = recurringKindInfo(setting.kind);
  return `<span class="badge tone-${KIND_TONES[setting.kind] || 'gray'}">${escapeHTML(info.short)}</span>`;
}

/** 金額の表示（収入は +、支出は −、金額未定は「金額未定」） */
function amountHTML(setting, { muted = false } = {}) {
  const tone = setting.kind === 'income' ? 'is-income' : setting.kind === 'expense' ? 'is-expense' : 'is-transfer';
  return `<span class="row-amount ${muted ? 'is-muted' : tone}">${escapeHTML(planAmountText(setting))}</span>`;
}

/** 一覧の1行 */
function recurringRow(setting, plans, today) {
  const info = describeRecurring(setting);
  const next = nextOccurrenceDate(setting, plans, today);
  const overdue = plans.filter((p) => p.status !== 'done' && p.kind !== 'event' && p.date < today).length;
  const parts = [kindBadge(setting)];
  if (!setting.active) parts.push('<span class="badge tone-gray">停止中</span>');
  if (overdue) parts.push(`<span class="badge is-overdue">予定日超過 ${overdue}件</span>`);
  // 次回発生日を先に表示する（幅が足りないときは、後ろの周期の方が省略される）
  const sub = [];
  if (setting.active) sub.push(next ? `次回 ${formatShortDate(next)}` : '終了');
  sub.push(frequencyText(setting));
  return `
    <li>
      <a class="row" href="${recurringLink(setting)}">
        ${iconBadge(info)}
        <span class="row-main">
          <span class="row-title">${escapeHTML(setting.name)}</span>
          <span class="row-sub">${parts.join('')}${escapeHTML(sub.join(' · '))}</span>
        </span>
        ${amountHTML(setting, { muted: !setting.active })}
      </a>
    </li>`;
}

/* ---------------- 一覧 ---------------- */

export async function renderRecurringList(root) {
  const today = todayString();
  const plans = await listAllPlans();
  const plansBySetting = new Map();
  for (const p of plans) {
    if (!p.recurringId) continue;
    if (!plansBySetting.has(p.recurringId)) plansBySetting.set(p.recurringId, []);
    plansBySetting.get(p.recurringId).push(p);
  }
  const settings = getRecurrings().map((r) => {
    const own = plansBySetting.get(r.id) || [];
    return { r, own, next: nextOccurrenceDate(r, own, today) };
  });
  // 有効な設定は次回発生日が近い順、終了した設定・停止中の設定はその後ろ
  const active = settings.filter((s) => s.r.active).sort((a, b) => (a.next || '9999').localeCompare(b.next || '9999'));
  const paused = settings.filter((s) => !s.r.active);
  const addRow = `<li><a class="row add-row" href="#/recurring/new"><span class="add-plus" aria-hidden="true">＋</span>定期設定を追加</a></li>`;

  root.innerHTML = `
    <header class="large-header with-action">
      <h1>定期設定</h1>
      <a class="header-action" href="#/calendar">🗓️ カレンダー</a>
    </header>

    ${
      settings.length === 0
        ? emptyState({
            icon: '🔁',
            title: '定期設定はまだありません',
            message: '毎月の給料・家賃・サブスク・NISA積立など、決まった日に発生するお金の動きを登録すると、カレンダーに予定を自動で作ります。',
            action: { href: '#/recurring/new', label: '定期設定を追加する' },
          })
        : `
      <section>
        <div class="section-head"><h2>有効な設定</h2></div>
        <ul class="list card">
          ${active.map((s) => recurringRow(s.r, s.own, today)).join('')}
          ${addRow}
        </ul>
      </section>
      ${
        paused.length
          ? `<section>
              <div class="section-head"><h2>停止中</h2></div>
              <ul class="list card">${paused.map((s) => recurringRow(s.r, s.own, today)).join('')}</ul>
            </section>`
          : ''
      }`
    }
    <p class="list-caption">定期設定から、今日から3か月先までの「予定」を自動で作ります（🔁 の印が付きます）。予定だけでは残高・収支は変わりません。支払った（受け取った）ら、予定の「実績にする」を押してください。</p>`;
}

/* ---------------- 設定の画面 ---------------- */

export async function renderRecurringDetail(root, ctx) {
  const setting = findRecurring(ctx.params[0]);
  if (!setting) {
    ctx.replace('#/recurrings');
    return;
  }
  const today = todayString();
  const [plans, transactions] = await Promise.all([listPlansOfRecurring(setting.id), listAllTransactions()]);
  const txById = new Map(transactions.map((t) => [t.id, t]));
  const info = describeRecurring(setting);
  const kind = recurringKindInfo(setting.kind);
  const byDate = (a, b) => a.date.localeCompare(b.date);

  const isEvent = setting.kind === 'event'; // 「その他」の予定は実績にしないので、予定日超過・発生履歴はない【STEP 7】
  const open = plans.filter((p) => p.status !== 'done');
  const upcoming = open.filter((p) => p.date >= today).sort(byDate);
  const overdue = isEvent ? [] : open.filter((p) => p.date < today).sort(byDate);
  // 実績にした予定は、実際に記録した金額で表示する
  const done = plans
    .filter((p) => p.status === 'done')
    .map((p) => (txById.has(p.transactionId) ? { ...p, amount: txById.get(p.transactionId).amount } : p))
    .sort((a, b) => b.date.localeCompare(a.date));
  const doneTotal = done.reduce((sum, p) => sum + (p.amount || 0), 0);

  const next = nextOccurrenceDate(setting, plans, today);
  // 作った予定より先の予定日（3か月より先）
  const beyond =
    setting.active && setting.generatedThrough ? upcomingOccurrences(setting, addDays(setting.generatedThrough, 1), 3) : [];

  const period = `${formatDateLabel(setting.startDate, { withYear: true })}〜${
    setting.endDate ? formatDateLabel(setting.endDate, { withYear: true }) : '（終了日なし）'
  }`;
  const statusText = setting.active ? '有効' : `停止中${setting.pausedAt ? `（${formatShortDate(setting.pausedAt.slice(0, 10))}から）` : ''}`;
  const autoText = setting.autoComplete ? `オン（${formatShortDate(setting.autoCompleteFrom || today)}以降の予定）` : 'オフ';

  root.innerHTML = `
    ${detailNavHTML({ backLabel: '定期設定', rightLabel: '編集', rightHref: recurringLink(setting, '/edit') })}
    <header class="detail-header">
      ${iconBadge(info, 'is-large')}
      <div>
        <h1>${escapeHTML(setting.name)}</h1>
        <p class="header-sub">${escapeHTML(kind.label)}${setting.active ? '' : ' · 停止中'}</p>
      </div>
    </header>

    <div class="card note-card">
      <div class="info-row"><span>金額</span><strong>${escapeHTML(planAmountText(setting) || 'なし')}</strong></div>
      <div class="info-row"><span>周期</span><span>${escapeHTML(frequencyText(setting))}</span></div>
      <div class="info-row"><span>次回発生日</span><strong>${escapeHTML(next ? formatDateLabel(next, { withYear: true }) : setting.active ? '終了しました' : '停止中')}</strong></div>
      <div class="info-row"><span>期間</span><span>${escapeHTML(period)}</span></div>
      ${info.details.length ? `<div class="info-row"><span>内容</span><span>${escapeHTML(info.details.join(' · '))}</span></div>` : ''}
      ${isEvent ? '' : `<div class="info-row"><span>自動で実績にする</span><span>${escapeHTML(autoText)}</span></div>`}
      <div class="info-row"><span>状態</span><span>${escapeHTML(statusText)}</span></div>
    </div>

    <div class="button-row">
      ${
        setting.active
          ? '<button type="button" class="btn btn-secondary btn-small" data-action="pause">一時停止</button>'
          : '<button type="button" class="btn btn-primary btn-small" data-action="resume">再開する</button>'
      }
      <a class="btn btn-secondary btn-small" href="${recurringLink(setting, '/edit')}">編集</a>
    </div>

    ${
      overdue.length
        ? `<section>
            <div class="section-head"><h2>予定日を過ぎた未実績の予定</h2></div>
            ${planList(overdue, { showDate: true, today })}
            <p class="list-caption">支払った（受け取った）場合は「実績にする」を押してください。なかった場合は、予定をタップして削除できます。</p>
          </section>`
        : ''
    }

    <section>
      <div class="section-head"><h2>これからの予定</h2></div>
      ${
        upcoming.length
          ? planList(upcoming, { showDate: true, today })
          : `<p class="list-caption">${setting.active ? '3か月以内の予定はありません。' : '停止中のため、予定は作っていません。「再開する」を押すと、今日以降の予定を作ります。'}</p>`
      }
      ${
        beyond.length
          ? `<p class="list-caption">その先の予定日：${escapeHTML(beyond.map((o) => formatShortDate(o.date)).join('、'))}…（3か月前になったら、自動で予定を作ります）</p>`
          : ''
      }
      ${
        upcoming.length
          ? '<p class="list-caption">1回分だけ日付や金額を変える・スキップするときは、その予定をタップして編集・削除してください（ほかの回には影響しません）。</p>'
          : ''
      }
    </section>

    ${
      isEvent
        ? '<p class="list-caption">「その他」の繰り返しの予定は、カレンダーに表示するだけです（実績にはしないので、残高・収支は変わりません）。</p>'
        : `<section>
      <div class="section-head"><h2>発生履歴（実績にした記録）</h2></div>
      ${
        done.length
          ? `${planList(done.slice(0, HISTORY_COUNT), { showDate: true, today })}
             <p class="list-caption">実績にした回数 ${done.length}回・合計 ${escapeHTML(formatYen(doneTotal))}${
               done.length > HISTORY_COUNT ? `（新しい${HISTORY_COUNT}件だけを表示しています）` : ''
             }。金額は、家計簿に記録した金額です。設定の金額を変えても、これまでの記録は変わりません。</p>`
          : '<p class="list-caption">まだ実績にした記録はありません。</p>'
      }
    </section>`
    }

    ${setting.memo ? `<p class="memo-box card">${escapeHTML(setting.memo)}</p>` : ''}`;

  root.querySelector('[data-action="back"]').addEventListener('click', () => ctx.goBack('#/recurrings'));

  root.querySelector('[data-action="pause"]')?.addEventListener('click', async (event) => {
    const count = await countFuturePlans(setting.id, today);
    const ok = await confirmDialog({
      title: `「${setting.name}」を一時停止しますか？`,
      message: `${count ? `今日以降のまだ実績にしていない予定 ${count}件 を削除し、` : ''}再開するまで新しい予定を作りません。\n過去の予定と、実績にした記録（家計簿）はそのまま残ります。`,
      confirmText: '一時停止',
    });
    if (!ok) return;
    event.target.disabled = true;
    try {
      await pauseRecurring(setting.id, today);
      showToast('一時停止しました');
      ctx.replace(location.hash); // 画面を表示し直す
    } catch (error) {
      event.target.disabled = false;
      console.error(error);
      showToast(`停止できませんでした：${error.message}`, { type: 'error' });
    }
  });

  root.querySelector('[data-action="resume"]')?.addEventListener('click', async (event) => {
    const ok = await confirmDialog({
      title: `「${setting.name}」を再開しますか？`,
      message: '今日以降の予定を、3か月先まで作ります。\n停止していた期間の予定は作りません。',
      confirmText: '再開する',
    });
    if (!ok) return;
    event.target.disabled = true;
    try {
      await resumeRecurring(setting.id, today);
      showToast('再開しました');
      ctx.replace(location.hash);
    } catch (error) {
      event.target.disabled = false;
      console.error(error);
      showToast(`再開できませんでした：${error.message}`, { type: 'error' });
    }
  });
}
