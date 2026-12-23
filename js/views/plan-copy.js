// =============================================================
// plan-copy.js : 予定のコピーと、予定を1件ずつ送る画面【STEP 10-4】
//
// ・#/plan/<ID>/copy … カレンダーで選んだ何日分でも、同じ予定を作る
// ・#/plan/<ID>/send … 予定を文章にして、共有メニュー（LINEなど）で送る・文章をコピーする
//
// 【送る文章】予定名・日付・時刻・場所だけです。金額・口座・カード・カテゴリーは入れません。
//   メモとチェックリストは、画面で選んだときだけ入れます。
//   このアプリは通信しません。共有メニューで選んだアプリに、画面に見えている文章だけを渡します。
// =============================================================

import { WEEKDAY_LABELS, monthGrid, monthKeyOf, weekdayOf } from '../calendar.js';
import { MAX_COPY_DATES, copyPlan, findPrivateWords, getPlan, hasSamePlan, listAllPlans, planDates, planShareParts, planTimeText } from '../plans.js';
import { alertDialog, chooseDialog, showToast } from '../ui.js';
import { escapeHTML, formatDateLabel, formatMonthLabel, formatShortDate, shiftMonth, todayString } from '../utils.js';
import { ICONS, planColor } from './components.js';
import { createErrorHelpers, formNavHTML, guardUnsavedChanges, notFoundTemplate, preventEnterSubmit, setBusy } from './form-common.js';

const weekendClass = (weekday) => (weekday === 0 ? 'is-sun' : weekday === 6 ? 'is-sat' : '');
const datesText = (dates) => dates.map((d) => formatShortDate(d)).join('、');

/** 予定が見つからないとき */
function renderNotFound(root, ctx) {
  root.innerHTML = notFoundTemplate('予定が見つかりませんでした');
  root.querySelector('[data-action="back"]').addEventListener('click', () => ctx.goBack('#/calendar'));
}

/* =============================================================
 * コピー  #/plan/<ID>/copy
 * ============================================================= */

export async function renderPlanCopy(root, ctx) {
  const plan = (await getPlan(ctx.params[0] || '')) || null;
  if (!plan) {
    renderNotFound(root, ctx);
    return;
  }
  const today = todayString();
  const allPlans = await listAllPlans();
  const plansByDate = new Map();
  for (const p of allPlans) for (const date of planDates(p)) plansByDate.set(date, [...(plansByDate.get(date) || []), p]);

  let month = monthKeyOf(plan.date < today ? today : plan.date);
  const selected = new Set();
  let saving = false;

  root.innerHTML = copyTemplate(plan);
  const form = root.querySelector('form');
  const els = {
    calendar: form.querySelector('[data-role="calendar"]'),
    picked: form.querySelector('[data-role="picked"]'),
    submit: form.querySelector('.form-actions [type="submit"]'),
  };
  const errorsUI = createErrorHelpers(form);
  const isSame = (date) => hasSamePlan(plan, date, allPlans);

  function renderCalendar() {
    els.calendar.innerHTML = `
      <div class="mini-cal-head">
        <button type="button" class="icon-btn" data-action="prev" aria-label="前の月へ">${ICONS.chevronLeft}</button>
        <h3 class="mini-cal-title" aria-live="polite">${escapeHTML(formatMonthLabel(month))}</h3>
        <button type="button" class="icon-btn" data-action="next" aria-label="次の月へ">${ICONS.chevronRight}</button>
      </div>
      <div class="mini-cal-weekdays" aria-hidden="true">
        ${WEEKDAY_LABELS.map((w, i) => `<span class="${weekendClass(i)}">${w}</span>`).join('')}
      </div>
      <div class="mini-cal-grid">
        ${monthGrid(month)
          .flat()
          .map((date) => (monthKeyOf(date) === month ? cellHTML(date) : '<span class="mini-cell is-blank"></span>'))
          .join('')}
      </div>`;
    updateCells();
  }

  function cellHTML(date) {
    const dots = (plansByDate.get(date) || []).slice(0, 3).map((p) => `<i class="mini-dot tint" data-color="${escapeHTML(planColor(p))}"></i>`);
    return `
      <button type="button" class="mini-cell bulk-cell ${weekendClass(weekdayOf(date))} ${date === today ? 'is-today' : ''}" data-date="${date}">
        <span class="mini-day">${Number(date.slice(8))}</span>
        <span class="mini-dots">${dots.join('')}</span>
      </button>`;
  }

  function updateCells() {
    els.calendar.querySelectorAll('.bulk-cell').forEach((cell) => {
      const { date } = cell.dataset;
      const on = selected.has(date);
      const same = on && isSame(date);
      const count = (plansByDate.get(date) || []).length;
      cell.classList.toggle('is-picked', on);
      cell.classList.toggle('is-same', same);
      cell.setAttribute('aria-pressed', String(on));
      cell.setAttribute('aria-label', [formatDateLabel(date), count ? `予定${count}件` : '', same ? '同じ名前の予定があります' : ''].filter(Boolean).join('、'));
    });
  }

  function refresh() {
    updateCells();
    const dates = [...selected].sort();
    const same = dates.filter(isSame);
    els.picked.innerHTML = dates.length
      ? `<p class="bulk-picked"><strong>${dates.length}日</strong>を選んでいます：${escapeHTML(datesText(dates))}</p>
         ${same.length ? `<p class="bulk-warning">⚠️ ${escapeHTML(datesText(same))}には、同じ名前の予定があります。</p>` : ''}
         <button type="button" class="form-link-btn" data-action="clear-dates">すべて選び直す</button>`
      : '<p class="bulk-picked">コピーする日を押してください（もう一度押すと取り消し）。月をまたいで選べます。</p>';
    els.submit.textContent = dates.length ? `${dates.length}日にコピーする` : 'コピーする';
  }

  renderCalendar();
  refresh();

  form.addEventListener('click', (event) => {
    const cell = event.target.closest('.bulk-cell');
    if (cell) {
      const { date } = cell.dataset;
      if (selected.has(date)) selected.delete(date);
      else selected.add(date);
      errorsUI.clear('dates');
      refresh();
      return;
    }
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (action === 'prev' || action === 'next') {
      month = shiftMonth(month, action === 'prev' ? -1 : 1);
      renderCalendar();
      els.calendar.querySelector(`[data-action="${action}"]`).focus({ preventScroll: true });
    } else if (action === 'clear-dates') {
      selected.clear();
      refresh();
    }
  });
  preventEnterSubmit(form);
  guardUnsavedChanges(ctx, form, () => !saving && selected.size > 0);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return; // 二重登録の防止
    saving = true;
    errorsUI.clearAll();
    setBusy(form, true);
    const unlock = () => {
      saving = false;
      setBusy(form, false);
    };
    try {
      let dates = [...selected].sort();
      const same = dates.filter(isSame);
      if (same.length) {
        const others = dates.filter((d) => !same.includes(d));
        const choice = await chooseDialog({
          title: '同じ名前の予定があります',
          message: `${datesText(same)}には、「${plan.title}」がすでにあります。`,
          options: [...(others.length ? [{ value: 'skip', label: `その日を除いて${others.length}日にコピー` }] : []), { value: 'all', label: `その日にも作る（${dates.length}日）` }],
        });
        if (!choice) {
          unlock();
          return;
        }
        if (choice === 'skip') dates = others;
      }
      const { saved, skipped } = await copyPlan(plan.id, dates, { allowSame: same });
      if (skipped.length) {
        await alertDialog({
          title: saved.length ? `${saved.length}件の予定を作りました` : '予定は作っていません',
          message: `${datesText(skipped)}は、同じ名前の予定がすでにあるため、作っていません。`,
        });
      } else showToast(`${saved.length}件の予定を作りました`);
      ctx.goBack(`#/calendar/month/${saved[0]?.date || plan.date}`);
    } catch (error) {
      unlock();
      if (error.fieldErrors) {
        errorsUI.show(error.fieldErrors);
        showToast('コピーする日を確認してください', { type: 'error' });
      } else {
        console.error(error);
        showToast(`コピーできませんでした（1件も作っていません）：${error.message}`, { type: 'error' });
      }
    }
  });
}

/** コピーする予定の説明（日付・時刻・場所） */
function planSummaryHTML(plan) {
  const time = planTimeText(plan);
  const when = plan.endDate && plan.endDate > plan.date ? time : `${formatDateLabel(plan.date)}${time ? ` ${time}` : ''}`;
  return `
    <section class="card copy-source">
      <p class="copy-title">${escapeHTML(plan.title)}</p>
      <p class="copy-sub">${escapeHTML([when, plan.location ? `📍${plan.location}` : ''].filter(Boolean).join(' · '))}</p>
    </section>`;
}

function copyTemplate(plan) {
  const notes = ['コピーした予定は「未実績」で始まります。金額・ラベル・時刻・場所・メモは、元の予定と同じです。'];
  if (plan.checklist?.length) notes.push('チェックリストのチェックは、全部外れた状態になります。');
  if (plan.endDate && plan.endDate > plan.date) notes.push('何日も続く予定は、選んだ日から同じ日数の予定になります。');
  if (plan.recurringId) notes.push('定期設定とはつながりません。定期設定を変えても、コピーした予定は変わりません。');
  if (plan.kind !== 'event') notes.push('残高と収支は変わりません（来月の見込みや貯金シミュレーションには、予定として入ります）。');
  return `
    <form class="tx-form bulk-form" novalidate>
      ${formNavHTML('予定をコピー', 'コピー')}
      ${planSummaryHTML(plan)}
      <section class="card mini-cal" data-field="dates" aria-labelledby="copy-dates">
        <h2 class="card-title" id="copy-dates">コピーする日</h2>
        <div data-role="calendar"></div>
        <div data-role="picked" aria-live="polite"></div>
        <p class="field-error" data-error-for="dates" aria-live="polite"></p>
      </section>
      <p class="hint">色の点は、予定がある日です。一度に${MAX_COPY_DATES}日まで選べます。</p>
      <div class="form-actions">
        <button type="submit" class="btn btn-primary">コピーする</button>
      </div>
      <p class="hint">${notes.map((n) => escapeHTML(n)).join('<br>')}</p>
    </form>`;
}

/* =============================================================
 * 送る  #/plan/<ID>/send
 * ============================================================= */

export async function renderPlanSend(root, ctx) {
  const plan = (await getPlan(ctx.params[0] || '')) || null;
  if (!plan) {
    renderNotFound(root, ctx);
    return;
  }
  const parts = planShareParts(plan);
  const canShare = typeof navigator.share === 'function';
  let sharing = false;

  root.innerHTML = `
    <div class="tx-form send-form">
      <header class="nav-bar">
        <button type="button" class="nav-btn" data-action="close">閉じる</button>
        <h1 class="nav-title">予定を送る</h1>
        <span></span>
      </header>
      ${
        parts.memo || parts.checklist
          ? `<div class="card form-group">
              ${parts.memo ? switchRow('memo', 'メモも入れる') : ''}
              ${parts.checklist ? switchRow('checklist', 'チェックリストも入れる') : ''}
            </div>`
          : ''
      }
      <div class="card form-group">
        <div class="form-item">
          <div class="form-row is-column">
            <label for="send-text">送る文章（ここで直せます）</label>
            <textarea id="send-text" rows="6" maxlength="4000"></textarea>
          </div>
        </div>
      </div>
      <div data-role="warning" aria-live="polite"></div>
      <div class="form-actions">
        ${canShare ? '<button type="button" class="btn btn-primary" data-action="share">送るアプリを選ぶ</button>' : ''}
        <button type="button" class="btn ${canShare ? 'btn-secondary' : 'btn-primary'}" data-action="copy">文章をコピー</button>
      </div>
      <p class="hint">金額・口座・カード・カテゴリーは、自動では入りません。${
        canShare ? '「送るアプリを選ぶ」でLINEなどを選ぶと、上の文章だけが渡ります。' : 'コピーした文章を、LINEなどに貼り付けて送ってください。'
      }<br>送った文章は、相手と、送るのに使ったサービスに渡ります。ここで直しても、元の予定は変わりません。</p>
    </div>`;

  const textarea = root.querySelector('#send-text');
  const warning = root.querySelector('[data-role="warning"]');
  textarea.value = parts.base;

  function refresh() {
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.max(textarea.scrollHeight, 120)}px`;
    const words = findPrivateWords(textarea.value);
    warning.innerHTML = words.length
      ? `<p class="bulk-warning send-warning">⚠️ 金額か、登録してある口座・カードなどの名前が入っています：${escapeHTML(words.slice(0, 5).join('、'))}。送ってよいか確認してください。</p>`
      : '';
  }
  refresh();
  textarea.addEventListener('input', refresh);

  // メモ・チェックリストを付け足す・外す（自分で直したほかの部分は、そのまま残す）
  root.querySelectorAll('[data-part]').forEach((box) => {
    const block = parts[box.dataset.part];
    box.addEventListener('change', () => {
      const text = textarea.value;
      if (box.checked) textarea.value = `${text.trimEnd()}\n\n${block}`;
      else {
        const at = text.lastIndexOf(block);
        if (at >= 0) textarea.value = `${text.slice(0, at).trimEnd()}${text.slice(at + block.length)}`;
        else showToast('文章が直されているため、手で消してください', { type: 'error' });
      }
      refresh();
    });
  });

  root.querySelector('[data-action="close"]').addEventListener('click', () => ctx.goBack(`#/plan/${encodeURIComponent(plan.id)}`));

  root.querySelector('[data-action="share"]')?.addEventListener('click', async () => {
    const text = textarea.value.trim();
    if (sharing || !text) return;
    sharing = true;
    try {
      await navigator.share({ text });
    } catch (error) {
      if (error?.name !== 'AbortError') {
        console.error(error);
        showToast('共有メニューを開けませんでした。「文章をコピー」を使ってください。', { type: 'error' });
      }
    } finally {
      sharing = false;
    }
  });

  root.querySelector('[data-action="copy"]').addEventListener('click', async () => {
    const text = textarea.value.trim();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      showToast('文章をコピーしました');
    } catch (error) {
      // コピーが使えないブラウザ：文章を選んだ状態にして、自分でコピーできるようにする
      console.warn(error);
      textarea.focus();
      textarea.select();
      showToast('文章を選びました。コピーしてください（Ctrl+C）');
    }
  });
}

function switchRow(part, label) {
  return `
    <div class="form-item">
      <label class="form-row switch-row" for="send-${part}">
        <span>${label}</span>
        <input id="send-${part}" type="checkbox" class="switch" data-part="${part}">
      </label>
    </div>`;
}
