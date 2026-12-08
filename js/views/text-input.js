// =============================================================
// text-input.js : 文章入力の確認画面【STEP 6】
//
// ・#/text … 「昨日コンビニで580円使った」のような文章を入力すると、読み取った内容をプレビューで表示する
//   - 文章を入力しただけでは保存しません。「この内容で保存」を押したときだけ保存します
//   - 分からない・あいまいな項目は「要確認」と表示し、要確認がある間は「この内容で保存」は押せません
//     （「入力画面で直す」で、読み取った内容を入れた入力画面を開けます）
//   - 質問（「今月の食費はいくら？」など）には、家計簿のデータを集計して答えます（保存はしません）
//   - 予定の質問（「明日の予定は？」「次のバイトはいつ？」など）には、予定・シフトなどを集めて答えます（保存はしません）【STEP 7】
//   - 予算の設定（「毎月の食費予算を3万円にして」）は、確認してから「この月から」の予算として保存します【STEP 8】
//     予算の質問（「今月の予算はあといくら？」）には答えるだけです。貯金目標の登録は画面へ案内します
//     答えの行を押して予定の画面へ移り、戻ってきたときは、同じ質問を入れたままにします
// ・入力した文章は保存せず、どこにも送信しません（この端末の中で読み取るだけです）
// =============================================================

import { accountName, findAccount, findHolding, holdingName } from '../assets.js';
import { cardName, findCard } from '../cards.js';
import { categoryLabel } from '../categories.js';
import { budgetKey, saveBudgets } from '../budgets.js';
import { applyDictionaryChanges } from '../dictionary.js';
import { findJob } from '../jobs.js';
import { savePlan } from '../plans.js';
import { saveRecurring } from '../recurrings.js';
import { paymentMethodLabel, saveTransaction } from '../transactions.js';
import {
  buildFormDraft,
  buildSaveInput,
  canSaveDirectly,
  checkWithData,
  parseText,
  recurrenceText,
  unregisteredNames,
} from '../textinput.js';
import { answerQuery } from '../textquery.js';
import { showToast } from '../ui.js';
import { escapeHTML, formatDateLabel, formatDayHeading, formatMonthLabel, formatYen, todayString } from '../utils.js';
import { statementRow } from './card-detail.js';
import { planRow } from './components.js';
import { carryOver } from './form-common.js';
import { payrollRow, shiftRow } from './shifts.js';

const PARSE_DELAY = 250; // 入力が止まってから読み取るまでの時間（ミリ秒）
const TEXT_LIMIT = 200;

const EXAMPLES = [
  '昼食に850円使った',
  '昨日コンビニで580円使った',
  '銀行から2万円引き出した',
  'バイト代が12万円入った',
  'NISAに1万円積み立てた',
  '毎月25日に給料12万円が入る',
  '毎月1日にサブスク980円を支払う',
  '来月25日に給料12万円が入る予定',
  '今月の食費はいくら？',
  '現在の総資産を教えて',
  '銀行預金だけの合計を教えて',
  '毎月の食費予算を3万円にして',
  '今月の予算はあといくら？',
  '明日の予定は？',
  '来週の予定を教えて',
  '次のバイトはいつ？',
];

// ホームの入力欄から渡された文章（画面を開いたときに1回だけ使う。保存はしない）
let pendingText = '';
// 予定の質問の答えから、予定などの画面へ移ったときの質問（戻ってきたときに1回だけ使う。保存はしない）【STEP 7】
let returnText = '';

/** 文章入力の画面を開く（ホームの入力欄から） */
export function openTextInput(text = '') {
  pendingText = String(text || '').slice(0, TEXT_LIMIT);
  returnText = '';
  location.hash = '#/text';
}

export async function renderTextInput(root, ctx) {
  root.innerHTML = template();
  const els = {
    text: root.querySelector('#t-text'),
    result: root.querySelector('[data-role="result"]'),
    examples: root.querySelector('[data-role="examples"]'),
  };
  els.text.value = pendingText || returnText;
  pendingText = '';
  returnText = '';

  let current = null; // 表示している読み取り結果
  let seq = 0; // 読み取りの番号（入力が続いたときに、古い結果を表示しないため）
  let timer = null;
  let saving = false;
  const dictChecks = new Map(); // 辞書に登録するチェック（名前ごとに覚えておく。最初はオフ）
  ctx.onLeave(() => clearTimeout(timer));

  /** 文章を読み取って、プレビューを表示する */
  async function update() {
    clearTimeout(timer);
    const mySeq = ++seq;
    const today = todayString();
    let result = parseText(els.text.value, { today });
    let answer = null;
    try {
      if (result.mode === 'record') result = await checkWithData(result, today);
      else if (result.mode === 'query') answer = await answerQuery(result.query);
    } catch (error) {
      console.error(error);
      if (mySeq !== seq) return null;
      els.result.innerHTML = `<p class="hint is-warning">読み取りの途中で問題が起きました：${escapeHTML(error.message)}</p>`;
      current = null;
      return null;
    }
    if (mySeq !== seq) return null; // もっと新しい入力がある
    current = result;
    renderResult(result, answer);
    return result;
  }

  function scheduleUpdate() {
    clearTimeout(timer);
    timer = setTimeout(update, PARSE_DELAY);
  }

  /* ---------------- 表示 ---------------- */

  function renderResult(result, answer) {
    els.examples.hidden = result.mode !== 'empty' && result.mode !== 'unknown';
    switch (result.mode) {
      case 'empty':
        els.result.innerHTML = '';
        return;
      case 'unsupported':
        els.result.innerHTML = `
          <section class="card notice-card text-result">
            <p class="notice-title">まだ使えない機能です</p>
            <p class="notice-text">${escapeHTML(result.message)}</p>
          </section>`;
        return;
      case 'budget':
        els.result.innerHTML = budgetHTML(result);
        return;
      case 'guide':
        els.result.innerHTML = `
          <section class="card notice-card text-result">
            <p class="notice-title">${escapeHTML(result.title)}</p>
            <p class="notice-text">${escapeHTML(result.message)}</p>
            ${result.link ? `<a class="btn btn-secondary btn-small" href="${escapeHTML(result.link.href)}">${escapeHTML(result.link.label)}</a>` : ''}
          </section>`;
        return;
      case 'unknown':
        els.result.innerHTML = `
          <section class="card notice-card text-result">
            <p class="notice-title">読み取れませんでした</p>
            <p class="notice-text">金額（「850円」「1万円」など）や、「使った」「入った」「引き出した」などの言葉を入れてみてください。下の「入力の例」も参考にしてください。</p>
          </section>`;
        return;
      case 'query':
        els.result.innerHTML = answer?.type === 'schedule' ? scheduleHTML(answer) : answerHTML(answer);
        return;
      default:
        els.result.innerHTML = recordHTML(result);
    }
  }

  /** 質問の答え */
  function answerHTML(answer) {
    if (!answer || answer.unknown) {
      return `
        <section class="card notice-card text-result">
          <p class="notice-title">質問の内容が分かりませんでした</p>
          <p class="notice-text">「今月の食費はいくら？」「先月の収入は？」「今月の収支は？」「現在の総資産を教えて」「財布の残高は？」「NISAの評価額は？」「明日の予定は？」のように入力してください。</p>
        </section>`;
    }
    const toneClass = answer.tone === 'expense' ? 'is-expense' : answer.tone === 'income' ? 'is-income' : '';
    const rows = answer.rows
      .map(
        (row) => `
          <div class="info-row ${row.sub ? 'sub' : ''}">
            <span>${escapeHTML(row.label)}</span>
            <span class="${row.tone === 'expense' ? 'is-expense' : row.tone === 'income' ? 'is-income' : ''}">${escapeHTML(row.value)}</span>
          </div>`,
      )
      .join('');
    return `
      <section class="card text-result answer-card" aria-label="質問の答え">
        <p class="text-badges"><span class="badge is-question">質問</span></p>
        <p class="summary-title">${escapeHTML(answer.title)}</p>
        <p class="answer-amount ${toneClass}">${escapeHTML(answer.amountText ?? formatYen(answer.amount, { sign: answer.signed }))}</p>
        ${rows ? `<div class="answer-rows">${rows}</div>` : ''}
        ${answer.notes.map((n) => `<p class="list-caption">${escapeHTML(n)}</p>`).join('')}
        ${answer.link ? `<a class="btn btn-secondary btn-small answer-link" href="${escapeHTML(answer.link.href)}">${escapeHTML(answer.link.label)}</a>` : ''}
      </section>
      <p class="hint">質問への答えです。記録としては保存しません。</p>`;
  }

  /** 予算の設定の確認【STEP 8】 */
  function budgetHTML(r) {
    const issueFields = new Set(r.issues.map((i) => i.field));
    const target = r.scope === 'total' ? '月間予算（支出全体）' : `${categoryLabel(r.categoryId, null)}の予算`;
    const canSave = r.issues.length === 0;
    const row = (label, value, field = null) => `
      <div class="info-row ${field && issueFields.has(field) ? 'needs-check' : ''}">
        <span>${escapeHTML(label)}</span>
        <span>${field && issueFields.has(field) ? '<span class="badge is-check">要確認</span> ' : ''}${escapeHTML(value)}</span>
      </div>`;
    return `
      <section class="card text-result preview-card" aria-label="読み取った内容">
        <p class="text-badges">
          <span class="badge is-target">予算</span>
          <span class="badge is-kind" data-kind="expense">支出の予算</span>
          ${r.issues.length ? `<span class="badge is-check">要確認 ${r.issues.length}件</span>` : ''}
        </p>
        <p class="answer-amount ${issueFields.has('amount') ? 'needs-check' : ''}">${escapeHTML(formatYen(r.amount))}</p>
        <div class="preview-rows">
          ${row('対象', target, 'category')}
          ${row('適用する月', `${formatMonthLabel(r.fromMonth)}から`, 'month')}
          ${row('今の予算', r.current === null ? 'なし' : formatYen(r.current))}
        </div>
      </section>
      ${
        r.issues.length
          ? `<div class="hint is-warning text-issues" role="status">
              <p class="text-hint-title">要確認（このままでは保存できません）</p>
              <ul>${r.issues.map((i) => `<li>${escapeHTML(i.message)}</li>`).join('')}</ul>
            </div>`
          : ''
      }
      ${r.warnings?.length ? `<div class="hint is-warning"><ul>${r.warnings.map((w) => `<li>⚠️ ${escapeHTML(w)}</li>`).join('')}</ul></div>` : ''}
      <div class="hint"><ul>${[...r.notes, '予算を保存しても、残高・収支・予定は変わりません。'].map((n) => `<li>${escapeHTML(n)}</li>`).join('')}</ul></div>
      <div class="form-actions text-actions">
        <button type="button" class="btn btn-primary" data-action="save" ${canSave ? '' : 'disabled'}>この内容で予算を設定</button>
        <button type="button" class="btn btn-secondary" data-action="edit">予算の画面で直す</button>
      </div>`;
  }

  /** 予定の質問の答え【STEP 7】 */
  function scheduleHTML(answer) {
    if (answer.invalid) {
      return `
        <section class="card notice-card text-result">
          <p class="notice-title">日付が正しくありません</p>
          <p class="notice-text">「2月30日」「13月」のような、ない日付が書かれています。日付を確かめて、もう一度入力してください。</p>
        </section>`;
    }
    const today = todayString();
    const dayHTML = (d) => {
      const rows = [
        ...d.dues.map((s) => statementRow(s)),
        ...d.paydays.map((p) => payrollRow(p)),
        ...d.plans.map((p) => planRow(p, { today })),
        ...d.shifts.map((s) => shiftRow(s, { showDate: false, today })),
      ].join('');
      return `
        <div class="schedule-day">
          ${answer.showDayHeadings ? `<h3 class="schedule-day-head">${escapeHTML(formatDayHeading(d.date))}</h3>` : ''}
          <ul class="list plan-list">${rows}</ul>
        </div>`;
    };
    return `
      <section class="card text-result answer-card schedule-answer" aria-label="質問の答え" data-keep-text>
        <p class="text-badges"><span class="badge is-question">質問</span><span class="badge tone-purple">予定</span></p>
        <p class="summary-title">${escapeHTML(answer.title)}</p>
        ${answer.subtitle ? `<p class="schedule-sub">${escapeHTML(answer.subtitle)}</p>` : ''}
        <p class="answer-amount schedule-headline">${escapeHTML(answer.headline)}${
          answer.headSub ? `<span class="schedule-head-sub">${escapeHTML(answer.headSub)}</span>` : ''
        }</p>
        ${
          answer.days.length
            ? `<div class="schedule-days">${answer.days.map(dayHTML).join('')}</div>`
            : `<p class="schedule-empty">${escapeHTML(answer.emptyText)}</p>`
        }
        ${answer.notes.map((n) => `<p class="list-caption">${escapeHTML(n)}</p>`).join('')}
        ${
          answer.links.length
            ? `<div class="button-row schedule-links${answer.links.length === 1 ? ' one' : ''}">${answer.links
                .map((l) => `<a class="btn btn-secondary btn-small" href="${escapeHTML(l.href)}">${escapeHTML(l.label)}</a>`)
                .join('')}</div>`
            : ''
        }
      </section>
      <p class="hint">質問への答えです。何も保存しません。行を押すと、その予定・シフトなどの画面が開きます。</p>`;
  }

  /** 記録する文章のプレビュー */
  function recordHTML(r) {
    const issueFields = new Set(r.issues.map((i) => i.field));
    const rows = previewRows(r, issueFields);
    const canSave = canSaveDirectly(r);
    const dictNames = canSave ? unregisteredNames(r) : [];
    const targetLabel = { transaction: '記録', plan: '予定', recurring: '定期設定' }[r.target];
    const kindLabel = kindText(r);
    const amountText = r.amount !== null ? formatYen(r.amount) : r.target === 'transaction' ? '金額が分かりません' : '金額未定';
    const amountClass = r.kind === 'expense' ? 'is-expense' : r.kind === 'income' ? 'is-income' : '';

    return `
      <section class="card text-result preview-card" aria-label="読み取った内容">
        <p class="text-badges">
          <span class="badge is-target">${escapeHTML(targetLabel)}</span>
          <span class="badge is-kind" data-kind="${escapeHTML(r.kind)}">${escapeHTML(kindLabel)}</span>
          ${r.issues.length ? `<span class="badge is-check">要確認 ${r.issues.length}件</span>` : ''}
        </p>
        <p class="answer-amount ${issueFields.has('amount') ? 'needs-check' : amountClass}">${escapeHTML(amountText)}</p>
        <div class="preview-rows">${rows}</div>
        ${r.defaults.size ? '<p class="list-caption">「いつもの初期値」は、文章に書かれていないため、入力画面と同じ初期値を入れた項目です。</p>' : ''}
      </section>

      ${
        r.issues.length
          ? `<div class="hint is-warning text-issues" role="status">
              <p class="text-hint-title">要確認（このままでは保存できません）</p>
              <ul>${r.issues.map((i) => `<li>${escapeHTML(i.message)}</li>`).join('')}</ul>
            </div>`
          : ''
      }
      ${r.warnings?.length ? `<div class="hint is-warning"><ul>${r.warnings.map((w) => `<li>⚠️ ${escapeHTML(w)}</li>`).join('')}</ul></div>` : ''}
      ${r.notes.length ? `<div class="hint"><ul>${r.notes.map((n) => `<li>${escapeHTML(n)}</li>`).join('')}</ul></div>` : ''}
      ${dictNames.length ? dictHTML(r, dictNames) : ''}

      <div class="form-actions text-actions">
        <button type="button" class="btn btn-primary" data-action="save" ${canSave ? '' : 'disabled'}>${escapeHTML(saveLabel(r))}</button>
        <button type="button" class="btn btn-secondary" data-action="edit">入力画面で直す</button>
      </div>`;
  }

  /** 辞書に登録するチェック（最初はオフ） */
  function dictHTML(r, names) {
    const label = categoryLabel(r.categoryId, r.subcategoryId);
    return `
      <div class="dict-box text-dict">
        ${names
          .map((n) => {
            const key = `${r.kind}:${n.field}:${n.name}`;
            return `
              <div class="dict-line">
                <label class="dict-check">
                  <input type="checkbox" data-dict-key="${escapeHTML(key)}" ${dictChecks.get(key) ? 'checked' : ''}>
                  <span>「${escapeHTML(n.name)}」を${n.field === 'store' ? '店舗・取引先' : '商品'}として、${escapeHTML(label)} で辞書に登録する（次から自動で分類されます）</span>
                </label>
              </div>`;
          })
          .join('')}
      </div>`;
  }

  /** プレビューの各行 */
  function previewRows(r, issueFields) {
    const rows = [];
    const row = (label, value, { field = null, isDefault = false, note = '' } = {}) => {
      const check = field && (Array.isArray(field) ? field.some((f) => issueFields.has(f)) : issueFields.has(field));
      rows.push(`
        <div class="info-row ${check ? 'needs-check' : ''}">
          <span>${escapeHTML(label)}</span>
          <span>
            ${check ? '<span class="badge is-check">要確認</span> ' : ''}${escapeHTML(value)}
            ${isDefault ? '<small class="text-default">いつもの初期値</small>' : ''}
            ${note ? `<small class="text-default">${escapeHTML(note)}</small>` : ''}
          </span>
        </div>`);
    };
    const isDefault = (field) => r.defaults.has(field);
    const acc = (id) => (id ? accountName(findAccount(id)) : '');

    // 日付・繰り返し
    if (r.target === 'recurring') {
      row('繰り返し', recurrenceText(r.recurrence), { field: 'recurrence' });
      row('開始日', formatDateLabel(r.startDate, { withYear: true }), { field: 'startDate' });
    } else {
      row(r.target === 'plan' ? '予定日' : '日付', formatDateLabel(r.date, { withYear: true }), { field: 'date', note: r.dateExplicit ? '' : '今日' });
    }
    if (r.target !== 'transaction') row(r.target === 'plan' ? '予定名' : '設定名', r.name || '（自動で付けます）', { isDefault: isDefault('name') });

    if (r.kind === 'expense' || r.kind === 'income') {
      const sourceNote = categorySourceText(r);
      row('カテゴリー', r.categoryId ? categoryLabel(r.categoryId, r.subcategoryId) : r.target === 'transaction' ? '分かりません' : '指定しない', {
        field: 'categoryId',
        note: sourceNote,
      });
      if (r.store) row(r.kind === 'income' ? '取引先' : '店舗・取引先', r.store);
      if (r.item) row(r.kind === 'income' ? '内容' : '商品・サービス', r.item);
      const methodLabel = r.kind === 'income' ? '受取方法' : '支払方法';
      row(methodLabel, r.paymentMethod ? paymentMethodLabel(r.paymentMethod) : '指定しない', { isDefault: isDefault('paymentMethod') });
      if (r.paymentMethod === 'credit' && r.kind === 'expense') {
        row('カード', r.cardId ? cardName(findCard(r.cardId)) : '指定しない', { field: 'cardId', isDefault: isDefault('cardId') });
      } else {
        row(r.kind === 'income' ? '入金先' : '支払元', r.accountId ? acc(r.accountId) : r.target === 'transaction' && !issueFields.has('accountId') ? '指定しない（残高に反映しない）' : '指定しない', {
          field: 'accountId',
          isDefault: isDefault('accountId'),
        });
      }
      if (r.payroll) {
        row('バイトの給料', `${r.payroll.jobName}・${formatMonthLabel(r.payroll.periodMonth)}締め分`, {
          note: `給料日 ${formatDateLabel(r.payroll.payDate)}`,
        });
      } else if (r.jobId) {
        row('バイト先', findJob(r.jobId)?.name || '', { field: 'jobId' });
      }
    } else if (r.kind === 'transfer') {
      if (r.transferKind === 'card_payment') {
        row('カード', r.cardId ? cardName(findCard(r.cardId)) : '分かりません', { field: 'cardId' });
        row('引き落とし口座', acc(r.fromAccountId) || '分かりません', { field: 'fromAccountId' });
        row('締め分', '入力画面で選びます', { field: 'statementMonth' });
      } else {
        row('振替元', acc(r.fromAccountId) || '分かりません', { field: 'fromAccountId', isDefault: isDefault('fromAccountId') });
        row('振替先', acc(r.toAccountId) || '分かりません', { field: 'toAccountId', isDefault: isDefault('toAccountId') });
      }
    } else if (r.kind === 'invest') {
      row('投資商品', r.holdingId ? holdingName(findHolding(r.holdingId)) : '分かりません', { field: 'holdingId', isDefault: isDefault('holdingId') });
      if (r.investMode === 'sell') {
        row('入金先', acc(r.toAccountId) || '分かりません', { field: ['toAccountId', 'costBasis'] });
      } else if (r.paidBy === 'credit') {
        row('支払元', `クレジットカード（${r.cardId ? cardName(findCard(r.cardId)) : 'カード未指定'}）`, { field: 'cardId' });
      } else {
        row('支払元', acc(r.fromAccountId) || (r.target === 'transaction' ? '分かりません' : '指定しない'), {
          field: 'fromAccountId',
          isDefault: isDefault('fromAccountId'),
        });
      }
    }
    if (issueFields.has('kind')) row('種類', kindText(r), { field: 'kind' });
    return rows.join('');
  }

  /* ---------------- 操作 ---------------- */

  els.text.addEventListener('input', scheduleUpdate);
  // Enter で改行せず、すぐに読み取る（日本語入力の変換中の Enter は除く）
  els.text.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      update();
    }
  });

  root.querySelector('[data-action="close"]').addEventListener('click', () => ctx.goBack('#/home'));

  els.examples.addEventListener('click', (event) => {
    const button = event.target.closest('[data-example]');
    if (!button) return;
    els.text.value = button.dataset.example;
    update();
    els.text.focus();
  });

  // 予定の質問の答えから別の画面へ移るときは、戻ってきたときのために質問を覚えておく【STEP 7】
  els.result.addEventListener('click', (event) => {
    if (event.target.closest('[data-keep-text] a[href]')) returnText = els.text.value;
  });

  els.result.addEventListener('change', (event) => {
    const box = event.target.closest('[data-dict-key]');
    if (box) dictChecks.set(box.dataset.dictKey, box.checked);
  });

  els.result.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-action]');
    if (!button || button.disabled) return;
    if (button.dataset.action === 'save') await save();
    if (button.dataset.action === 'edit') await openForm();
  });

  /** 「この内容で保存」：今の文章をもう一度読み取ってから保存する（読み取り前の古い内容を保存しないため） */
  async function save() {
    if (saving) return; // 二重保存の防止
    saving = true;
    setButtonsBusy(true);
    try {
      const r = await update();
      // 予算の設定【STEP 8】：この月からの予算として保存する（同じ月の設定は1件だけなので、二重にならない）
      if (r?.mode === 'budget' && r.issues.length === 0) {
        const count = await saveBudgets(r.fromMonth, [{ scope: r.scope, categoryId: r.categoryId, amount: r.amount }]);
        showToast(count ? `予算を設定しました（${formatMonthLabel(r.fromMonth)}から）` : '同じ予算がすでに設定されています');
        ctx.replace(`#/budget/${r.fromMonth}`);
        return;
      }
      if (!r || r.mode !== 'record' || !canSaveDirectly(r)) {
        saving = false;
        setButtonsBusy(false);
        showToast('内容を確認してください', { type: 'error' });
        return;
      }
      const input = buildSaveInput(r);
      let savedText;
      if (r.target === 'transaction') {
        await saveTransaction(input);
        savedText = r.payroll ? '給料を記録しました' : '保存しました';
      } else if (r.target === 'plan') {
        await savePlan(input);
        savedText = '予定を登録しました';
      } else {
        await saveRecurring(input);
        savedText = '定期設定を登録しました';
      }
      // 記録を保存できたあとに、チェックした名前を分類辞書へ登録する（辞書に登録できなくても、記録はそのまま）
      const add = unregisteredNames(r)
        .filter((n) => dictChecks.get(`${r.kind}:${n.field}:${n.name}`))
        .map((n) => ({ kind: n.field === 'store' ? 'store' : 'product', type: r.kind, name: n.name, categoryId: r.categoryId, subcategoryId: r.subcategoryId }));
      try {
        const result = await applyDictionaryChanges({ add });
        showToast(result.added ? `${savedText}（📖 辞書に${result.added}件登録）` : savedText);
      } catch (dictError) {
        console.error(dictError);
        showToast(`${savedText}。辞書には登録できませんでした：${dictError.message}`, { type: 'error' });
      }
      ctx.goBack('#/home');
    } catch (error) {
      saving = false;
      setButtonsBusy(false);
      if (!error.duplicate) console.error(error); // 二重登録は想定どおりのお知らせなので、エラーとして記録しない
      const detail = error.fieldErrors ? Object.values(error.fieldErrors).join(' ') : error.message;
      showToast(`保存できませんでした：${detail}`, { type: 'error' });
    }
  }

  /** 「入力画面で直す」：読み取った内容を入れた入力画面を開く */
  async function openForm() {
    if (saving) return;
    const r = await update();
    if (r?.mode === 'budget') {
      // 予算の設定画面を、読み取った金額を入れた状態で開く【STEP 8】
      carryOver({ budget: { key: budgetKey(r.scope, r.categoryId), amount: r.amount } });
      ctx.replace(`#/budget/edit/${r.fromMonth}`);
      return;
    }
    if (!r || r.mode !== 'record') return;
    const draft = buildFormDraft(r);
    carryOver(draft.carried);
    ctx.replace(draft.hash);
  }

  function setButtonsBusy(busy) {
    els.result.querySelectorAll('[data-action]').forEach((b) => {
      if (busy) {
        b.dataset.wasDisabled = String(b.disabled);
        b.disabled = true;
      } else {
        b.disabled = b.dataset.wasDisabled === 'true';
      }
    });
  }

  // 最初の表示
  await update();
  return () => {
    // 画面を表示したあと、文章の入力欄にカーソルを置く（ホームから文章を渡されたときは置かない）
    if (!els.text.value) els.text.focus();
  };
}

/* ---------------- 表示用の文字 ---------------- */

function kindText(r) {
  if (r.kind === 'transfer') return r.transferKind === 'card_payment' ? 'カードの引き落とし' : '振替';
  if (r.kind === 'invest') return r.investMode === 'sell' ? '投資（売却）' : '投資（購入・積立）';
  return r.kind === 'income' ? '収入' : '支出';
}

function saveLabel(r) {
  if (r.target === 'plan') return 'この内容で予定を登録';
  if (r.target === 'recurring') return 'この内容で定期設定を登録';
  return 'この内容で保存';
}

function categorySourceText(r) {
  if (!r.categoryId) return '';
  if (r.categorySource === 'dictionary') return `📖 分類辞書「${r.categoryDetail?.entry?.name || ''}」から`;
  if (r.categorySource === 'name') return 'カテゴリー名から';
  if (r.categorySource === 'keyword') return `「${r.categoryDetail}」から`;
  return '';
}

function template() {
  return `
    <div class="tx-form text-form">
      <header class="nav-bar">
        <button type="button" class="nav-btn" data-action="close">閉じる</button>
        <h1 class="nav-title">文章で入力</h1>
        <span aria-hidden="true"></span>
      </header>

      <div class="card text-input-card">
        <label for="t-text" class="visually-hidden">記録したい内容・質問</label>
        <textarea id="t-text" rows="2" maxlength="${TEXT_LIMIT}" placeholder="例：昨日コンビニで580円使った" enterkeyhint="done" autocomplete="off"></textarea>
      </div>
      <p class="text-privacy">🔒 入力した文章は保存せず、どこにも送信しません（この端末の中だけで読み取ります）。読み取った内容は、確認してから保存します。</p>

      <div data-role="result" aria-live="polite"></div>

      <section class="text-examples" data-role="examples">
        <div class="section-head"><h2>入力の例</h2></div>
        <div class="pill-row">
          ${EXAMPLES.map((e) => `<button type="button" class="pill" data-example="${escapeHTML(e)}">${escapeHTML(e)}</button>`).join('')}
        </div>
        <p class="list-caption">1回に1件ずつ入力してください。予算は「毎月の食費予算を3万円にして」のように設定できます（貯金目標は「予算・貯金目標」の画面で登録します）。レシート・銀行アプリ・証券アプリの画面は「📷 画像から入力」で読み取れます。</p>
      </section>
    </div>`;
}
