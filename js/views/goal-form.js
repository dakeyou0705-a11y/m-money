// =============================================================
// goal-form.js : 貯金目標の画面【STEP 8】
//
// ・#/goal/<ID>       … 目標の詳細（達成率・残り必要金額・毎月の目安・月ごとの貯金額）
// ・#/goal/new        … 目標の登録
// ・#/goal/<ID>/edit  … 目標の編集・削除
//
// ・現在の貯金額は、選んだ口座の今の残高の合計です（資産の画面と同じ計算）。
//   「投資資産を含める」をオンにすると、証券口座の預り金と投資商品の評価額も足します。
// ・目標は見るためだけの設定です。登録・編集・削除しても、お金は動かず、記録や予定も作りません。
// ・【STEP 11-2】数え方を選べます：「分けた金額で数える」（新しい目標の最初の設定）／「口座の残高で数える」（今までの目標）。
//   分けた金額で数える目標は、詳細の「入れる・出す・移す」でお金を分けます（../goalmoney.js）。
// =============================================================

import { ASSET_GROUPS, accountName, getAccounts, kindInfo } from '../assets.js';
import { computeAssets } from '../balances.js';
import { isSplitGoal, splitAmountOf, splitSummary } from '../goalmoney.js';
import { deleteGoal, findGoal, getGoals, goalHistory, goalProgress, isSavingsAccountKind, loadGoalData, saveGoal, validateGoal } from '../goals.js';
import { confirmDialog, showToast } from '../ui.js';
import { escapeHTML, formatAmountInput, formatDateTime, formatMonthLabel, formatYen, parseAmountInput, todayString } from '../utils.js';
import { deadlineText, goalBarHTML } from './budget.js';
import { detailNavHTML, iconBadge } from './components.js';
import { moveButtonsHTML, overAlertHTML } from './goal-split.js';
import { setupAmountPad } from './amount-pad.js';
import {
  amountCardHTML,
  createErrorHelpers,
  formNavHTML,
  formSnapshot,
  guardUnsavedChanges,
  notFoundTemplate,
  preventEnterSubmit,
  setBusy,
} from './form-common.js';

const percentText = (ratio) => `${Math.floor(Math.max(0, ratio) * 100)}%`;

/* =============================================================
 * 目標の詳細  #/goal/<ID>
 * ============================================================= */

export async function renderGoalDetail(root, ctx) {
  const goal = findGoal(ctx.params[0]);
  if (!goal) {
    root.innerHTML = notFoundTemplate('貯金目標が見つかりませんでした');
    root.querySelector('[data-action="back"]').addEventListener('click', () => ctx.goBack('#/budget'));
    return;
  }
  const today = todayString();
  const data = await loadGoalData();
  const assets = computeAssets(data, today);
  const p = goalProgress(goal, assets, today);
  const history = goalHistory(goal, data, today);
  const split = isSplitGoal(goal) ? splitSummary(getGoals(), assets) : null; // 分けた金額で数える目標だけ【STEP 11-2】

  const statusHTML = p.achieved
    ? '<p class="goal-status is-done">🎉 目標を達成しました！</p>'
    : p.overdue
      ? '<p class="goal-status is-overdue">期限を過ぎています。期限や目標金額を見直すときは「編集」から変えられます。</p>'
      : '';

  const partsHTML = p.parts
    .map((part) =>
      part.investments
        ? `<div class="info-row sub"><span>投資資産（証券口座の預り金 ${formatYen(part.securitiesCash)}＋評価額 ${formatYen(part.holdingsValue)}）</span><span>${formatYen(part.amount)}</span></div>`
        : `<div class="info-row sub"><span>${escapeHTML(accountName(part.account))}</span><span>${formatYen(part.amount)}</span></div>`,
    )
    .join('');

  const historyHTML = history
    .map(
      (h) => `
        <div class="info-row goal-history-row">
          <span>${escapeHTML(formatMonthLabel(h.monthKey))}${h.date === today ? '<small>今日時点</small>' : ''}</span>
          <span>
            <strong>${h.recorded ? formatYen(h.amount) : '—'}</strong>
            <small class="${h.change > 0 ? 'is-income' : h.change < 0 ? 'is-expense' : ''}">${h.change === null ? '' : `前の月から ${formatYen(h.change, { sign: true })}`}</small>
          </span>
        </div>`,
    )
    .join('');

  root.innerHTML = `
    ${detailNavHTML({ backLabel: '戻る', rightLabel: '編集', rightHref: `#/goal/${encodeURIComponent(goal.id)}/edit` })}
    <header class="detail-header">
      ${iconBadge({ icon: p.achieved ? '🎉' : '🎯', color: p.achieved ? 'green' : 'orange' }, 'is-large')}
      <div>
        <h1>${escapeHTML(goal.name)}</h1>
        <p class="header-sub">${escapeHTML(deadlineText(goal, p))}</p>
      </div>
    </header>

    ${statusHTML}

    <section class="card summary-card goal-card">
      <p class="summary-title">達成率</p>
      <p class="summary-balance">${percentText(p.rate)}</p>
      ${goalBarHTML(p, goal.name)}
      <div class="budget-nums"><span>${split ? '分けてある金額' : '今の貯金額'} ${formatYen(p.current)}</span><span>目標 ${formatYen(p.target)}</span></div>
      <div class="info-row"><span>残り必要金額</span><strong>${formatYen(p.remaining)}</strong></div>
      <div class="info-row"><span>毎月の目安</span><strong>${
        p.achieved ? '—（達成済み）' : p.perMonth !== null ? `${formatYen(p.perMonth)} / 月` : goal.deadline ? '—（期限を過ぎています）' : '—（期限を決めると表示します）'
      }</strong></div>
      ${p.perMonth !== null ? `<p class="list-caption">残り必要金額 ÷ 期限までの月数（今月を含めて${p.monthsLeft}か月）で計算しています。</p>` : ''}
      ${split ? `<div class="info-row"><span>毎月貯める額<small class="label-note">（見込み用）</small></span><strong>${goal.monthly ? `${formatYen(goal.monthly)} / 月` : '—（「編集」で決められます）'}</strong></div>` : ''}
    </section>

    ${split ? splitSectionHTML(split) : `
    <section aria-labelledby="goal-parts-title">
      <div class="section-head"><h2 id="goal-parts-title">貯金として数えるもの</h2></div>
      <div class="card note-card">
        ${partsHTML || '<p class="list-caption">数える口座がありません。「編集」で口座を選んでください。</p>'}
        <div class="info-row is-total"><span>合計（今日時点）</span><strong>${formatYen(p.current)}</strong></div>
      </div>
      ${p.missingAccounts ? `<p class="list-caption">削除された口座が${p.missingAccounts}件あったため、数えていません。</p>` : ''}
    </section>`}

    <section aria-labelledby="goal-history-title">
      <div class="section-head"><h2 id="goal-history-title">月ごとの貯金額</h2></div>
      <div class="card note-card goal-history">${historyHTML}</div>
      <p class="list-caption">${split ? '各月の終わり（今月は今日）までに分けた金額です。「—」は、まだ分けていない月です。' : '各月の終わり（今月は今日）の時点の残高で計算しています。「—」は、その時点で残高の記録がまだない月です。'}</p>
    </section>

    ${goal.memo ? `<div class="card memo-box">${escapeHTML(goal.memo)}</div>` : ''}
    <p class="meta-info">目標は見るためだけの設定です（お金は動きません）。最終更新：${escapeHTML(formatDateTime(goal.updatedAt))}</p>`;

  root.querySelector('[data-action="back"]').addEventListener('click', () => ctx.goBack('#/budget'));

  /** 分けた金額で数える目標：お金を入れる・出す・移す【STEP 11-2】 */
  function splitSectionHTML(s) {
    return `
    <section aria-labelledby="goal-split-title">
      <div class="section-head"><h2 id="goal-split-title">この目標に分けたお金</h2><a href="#/split">分け方を見る</a></div>
      <div class="card note-card">
        <div class="info-row"><span>分けてある金額</span><strong>${formatYen(p.current)}</strong></div>
        <div class="info-row"><span>まだ分けていないお金</span><span>${formatYen(s.free)}</span></div>
        ${overAlertHTML(s)}
      </div>
      ${moveButtonsHTML(goal.id)}
    </section>`;
  }
}

/* =============================================================
 * 目標の登録・編集・削除  #/goal/new ・ #/goal/<ID>/edit
 * ============================================================= */

export async function renderGoalForm(root, ctx) {
  const isNew = ctx.params[0] === 'new';
  const existing = isNew ? null : findGoal(ctx.params[0]);
  if (!isNew && !existing) {
    ctx.replace('#/budget');
    return undefined;
  }
  const today = todayString();
  const data = await loadGoalData();
  const assets = computeAssets(data, today);
  // 選べる口座：証券口座以外（使っていない口座は、選んであるときだけ表示）
  const selected = new Set(existing?.accountIds || []);
  const choices = getAccounts().filter((a) => isSavingsAccountKind(a.kind) && (!a.archived || selected.has(a.id)));
  let saving = false;
  // 数え方【STEP 11-2】：新しい目標は「分けた金額」、今までの目標はそのまま
  let countBy = isNew || isSplitGoal(existing) ? 'split' : 'accounts';
  const splitNow = splitAmountOf(existing?.id); // この目標に、もう分けてある金額
  const free = splitSummary([...getGoals(), { countBy: 'split' }], assets).free;

  root.innerHTML = template({ isNew, existing, choices, assets, splitNow, free });
  const form = root.querySelector('form');
  const els = {
    name: form.querySelector('#g-name'),
    target: form.querySelector('#g-target'),
    deadline: form.querySelector('#g-deadline'),
    invest: form.querySelector('#g-invest'),
    monthly: form.querySelector('#g-monthly'),
    memo: form.querySelector('#g-memo'),
    current: form.querySelector('[data-role="current"]'),
  };
  const errorsUI = createErrorHelpers(form);

  els.name.value = existing?.name || '';
  els.target.value = existing ? formatAmountInput(String(existing.target)) : '';
  els.deadline.value = existing?.deadline || '';
  els.invest.checked = Boolean(existing?.includeInvestments);
  els.monthly.value = existing?.monthly ? formatAmountInput(String(existing.monthly)) : '';
  els.memo.value = existing?.memo || '';
  form.querySelectorAll('[data-account]').forEach((box) => {
    box.checked = selected.has(box.dataset.account);
  });

  const readInput = () => ({
    name: els.name.value,
    target: parseAmountInput(els.target.value),
    deadline: els.deadline.value,
    accountIds: [...form.querySelectorAll('[data-account]:checked')].map((b) => b.dataset.account),
    includeInvestments: els.invest.checked,
    countBy,
    monthly: els.monthly.value.trim() ? parseAmountInput(els.monthly.value) : null,
    memo: els.memo.value,
  });

  /** 今の貯金額のプレビュー（選んだ口座の残高の合計） */
  function updateCurrent() {
    const input = readInput();
    const goal = { ...input, id: existing?.id, target: Number.isInteger(input.target) && input.target > 0 ? input.target : 0, deadline: input.deadline || null };
    const p = goalProgress(goal, assets, today);
    const rateText = goal.target > 0 ? `・達成率 ${percentText(p.rate)}` : '';
    els.current.innerHTML = `${countBy === 'split' ? '分けてある金額' : '今の貯金額'} <strong>${formatYen(p.current)}</strong>${rateText}${
      goal.target > 0 && !p.achieved && p.perMonth !== null ? `<br>毎月の目安 ${formatYen(p.perMonth)}（あと${p.monthsLeft}か月）` : ''
    }`;
  }
  /** 数え方に合わせて、入力欄を出し分ける【STEP 11-2】 */
  function updateCountBy() {
    form.querySelectorAll('[data-count-by]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.countBy === countBy)));
    form.querySelectorAll('[data-for]').forEach((el) => {
      el.hidden = el.dataset.for !== countBy;
    });
    updateCurrent();
  }
  updateCountBy();
  form.addEventListener('click', (event) => {
    const button = event.target.closest('[data-count-by]');
    if (!button || button.dataset.countBy === countBy) return;
    countBy = button.dataset.countBy;
    errorsUI.clear('accounts');
    errorsUI.clear('monthly');
    updateCountBy();
  });

  const initialSnapshot = formSnapshot(form, [countBy]);
  const isDirty = () => !saving && formSnapshot(form, [countBy]) !== initialSnapshot;

  setupAmountPad(els.target, {
    form,
    onChange: () => {
      errorsUI.clear('target');
      updateCurrent();
    },
  });
  setupAmountPad(els.monthly, { form, onChange: () => errorsUI.clear('monthly') });
  els.name.addEventListener('input', () => errorsUI.clear('name'));
  els.deadline.addEventListener('change', () => {
    errorsUI.clear('deadline');
    updateCurrent();
  });
  form.addEventListener('change', (event) => {
    if (event.target.matches('[data-account], #g-invest')) {
      errorsUI.clear('accounts');
      updateCurrent();
    }
  });
  form.querySelector('[data-action="clear-deadline"]').addEventListener('click', () => {
    els.deadline.value = '';
    errorsUI.clear('deadline');
    updateCurrent();
  });
  preventEnterSubmit(form);
  guardUnsavedChanges(ctx, form, isDirty);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return; // 二重保存の防止
    errorsUI.clearAll();
    const input = readInput();
    if (Number.isNaN(input.target)) input.target = '';
    saving = true;
    setBusy(form, true);
    try {
      // 「分けた金額」から「口座の残高」に変えるときは、分けたお金が戻ることを確かめる（入力にまちがいがあれば、先にそちらを表示）【STEP 11-2】
      if (splitNow > 0 && countBy === 'accounts' && !Object.keys(validateGoal(input, existing).errors).length) {
        const ok = await confirmDialog({
          title: '数え方を変えますか？',
          message: `この目標に分けた ${formatYen(splitNow)} は「まだ分けていないお金」に戻り、動かした記録も消えます。\n口座の残高は変わりません。`,
          confirmText: '変える',
        });
        if (!ok) {
          saving = false;
          setBusy(form, false);
          return;
        }
      }
      const record = await saveGoal(input, existing);
      showToast(isNew ? '貯金目標を登録しました' : '変更を保存しました');
      if (isNew) ctx.replace(`#/goal/${encodeURIComponent(record.id)}`);
      else ctx.goBack(`#/goal/${encodeURIComponent(record.id)}`);
    } catch (error) {
      saving = false;
      setBusy(form, false);
      if (error.fieldErrors) {
        errorsUI.show(error.fieldErrors);
        showToast('入力内容を確認してください', { type: 'error' });
      } else {
        console.error(error);
        showToast(`保存できませんでした：${error.message}`, { type: 'error' });
      }
    }
  });

  form.querySelector('[data-action="delete"]')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: `「${existing.name}」を削除しますか？`,
      message: `貯金目標だけを削除します。口座の残高や記録は変わりません。${splitNow > 0 ? `\nこの目標に分けた ${formatYen(splitNow)} は「まだ分けていないお金」に戻ります。` : ''}\n削除すると元に戻せません。`,
      confirmText: '削除',
      danger: true,
    });
    if (!ok) return;
    saving = true;
    setBusy(form, true);
    try {
      await deleteGoal(existing.id);
      showToast('貯金目標を削除しました');
      ctx.replace('#/budget');
    } catch (error) {
      saving = false;
      setBusy(form, false);
      console.error(error);
      showToast(`削除できませんでした：${error.message}`, { type: 'error' });
    }
  });

  return () => {
    if (isNew && window.matchMedia('(hover: hover) and (pointer: fine)').matches) els.name.focus();
  };
}

function template({ isNew, existing, choices, assets, splitNow, free }) {
  const groups = ASSET_GROUPS.filter((g) => g.id !== 'investment')
    .map((g) => ({ group: g, items: choices.filter((a) => g.kinds.includes(a.kind)) }))
    .filter((g) => g.items.length);
  const accountHTML = groups.length
    ? groups
        .map(
          ({ group, items }) => `
          <p class="goal-account-group">${escapeHTML(group.label)}</p>
          ${items
            .map((a) => {
              const row = assets.accountById.get(a.id);
              return `
              <label class="goal-account">
                <input type="checkbox" data-account="${escapeHTML(a.id)}">
                ${iconBadge(kindInfo(a.kind), 'is-small')}
                <span class="goal-account-name">${escapeHTML(accountName(a))}${a.archived ? '<small>使っていない口座</small>' : ''}</span>
                <span class="goal-account-balance">${formatYen(row ? row.balance : 0)}</span>
              </label>`;
            })
            .join('')}`,
        )
        .join('')
    : '<p class="list-caption">口座がまだありません。資産の画面で財布や銀行口座を登録すると、ここで選べます。</p>';

  return `
    <form class="tx-form goal-form" novalidate>
      ${formNavHTML(isNew ? '貯金目標を追加' : '貯金目標を編集')}

      <div class="card form-group">
        <div class="form-item" data-field="name">
          <div class="form-row">
            <label for="g-name">目標名</label>
            <input id="g-name" type="text" maxlength="30" placeholder="例：旅行の資金" autocomplete="off" data-focus-for="name" enterkeyhint="next">
          </div>
          <p class="field-error" data-error-for="name" aria-live="polite"></p>
        </div>
      </div>

      ${amountCardHTML({ id: 'g-target', label: '目標金額', field: 'target' })}

      <div class="card form-group">
        <div class="form-item" data-field="deadline">
          <div class="form-row">
            <label for="g-deadline">期限<small class="label-note">（なくてもOK）</small></label>
            <input id="g-deadline" type="date" data-focus-for="deadline">
            <button type="button" class="mini-btn" data-action="clear-deadline" aria-label="期限をなしにする">なし</button>
          </div>
          <p class="field-error" data-error-for="deadline" aria-live="polite"></p>
        </div>
      </div>

      <h3 class="group-heading">貯金額の数え方</h3>
      <div class="segmented" role="group" aria-label="貯金額の数え方">
        <button type="button" data-count-by="split">分けた金額で数える</button>
        <button type="button" data-count-by="accounts">口座の残高で数える</button>
      </div>

      <div data-for="split">
        <div class="card form-group">
          <div class="form-item" data-field="monthly">
            <div class="form-row">
              <label for="g-monthly">毎月貯める額<small class="label-note">（なくてもOK）</small></label>
              <input id="g-monthly" type="text" inputmode="numeric" maxlength="13" placeholder="例：10,000" autocomplete="off" enterkeyhint="done" data-focus-for="monthly">
            </div>
            <p class="field-error" data-error-for="monthly" aria-live="polite"></p>
          </div>
        </div>
        <p class="list-caption">この目標のために分けた金額だけを数えます。保存したあと、目標の画面の「入れる」で分けられます（まだ分けていないお金 ${formatYen(free)}${splitNow ? `・この目標に分けてある金額 ${formatYen(splitNow)}` : ''}）。毎月貯める額は、グラフ・分析の「これから」で届く月を計算するためのもので、自動では入りません。</p>
      </div>

      <div data-for="accounts">
      <h3 class="group-heading">貯金として数える口座</h3>
      <div class="card goal-accounts" data-field="accounts">
        ${accountHTML}
        <p class="field-error" data-error-for="accounts" aria-live="polite"></p>
      </div>
      <div class="card form-group">
        <div class="form-item">
          <label class="form-row switch-row" for="g-invest">
            <span>投資資産を含める<small>証券口座の預り金と、投資信託・株式などの評価額（NISAを含む）を足します</small></span>
            <input id="g-invest" type="checkbox" class="switch">
          </label>
        </div>
      </div>
      <p class="list-caption">選んだ口座の残高を、そのまま貯金額として数えます。同じ口座をほかの目標でも選ぶと、同じお金を重ねて数えます。</p>
      </div>
      <p class="hint goal-current" data-role="current" aria-live="polite"></p>

      <div class="card form-group">
        <div class="form-item">
          <div class="form-row is-column">
            <label for="g-memo">メモ</label>
            <textarea id="g-memo" rows="2" maxlength="1000" placeholder="自由にメモできます"></textarea>
          </div>
        </div>
      </div>

      <p class="hint plan-hint">貯金目標は見るためだけの設定です。保存しても、口座の残高・収支・予定は変わりません（お金は動きません）。</p>

      <div class="form-actions">
        <button type="submit" class="btn btn-primary">${isNew ? '登録する' : '変更を保存'}</button>
        ${isNew ? '' : '<button type="button" class="btn btn-destructive" data-action="delete">この目標を削除</button>'}
      </div>
      ${existing?.updatedAt ? `<p class="meta-info">最終更新：${escapeHTML(formatDateTime(existing.updatedAt))}</p>` : ''}
    </form>`;
}
