// =============================================================
// image-input.js : 画像から入力（レシート・銀行アプリ・証券アプリの画面）【STEP 7-2】
//
// #/image[/receipt|bank|securities]
//
// 1. 画像を選ぶ（iPhone：写真を撮る・写真ライブラリ ／ パソコン：ファイル・貼り付け・ドラッグ）
// 2. この端末の中で文字を読み取る（js/ocr.js。画像も文字も、どこにも送信しません）
// 3. 読み取った内容を、確認画面に入れる（js/ocrparse.js）。すべての項目を直せます
// 4. 「この内容で保存」を押したときだけ保存する（js/imagesave.js。まとめて1回で保存）
//
// ・画像と読み取った文字は保存しません（画面を閉じると消えます）。
// ・「要確認」がある間は保存できません。
// ・同じレシート・同じ入出金・同じ日の残高を、二重に記録しないように確かめます。
// =============================================================

import { accountName, findAccount, findHolding, getAccounts, getHoldings, holdingName, listAllSnapshots } from '../assets.js';
import { getActiveCards } from '../cards.js';
import { categoriesOfType, categoryLabel, findCategory } from '../categories.js';
import {
  bankBalanceStatus,
  findBankRowDuplicate,
  findReceiptDuplicates,
  holdingSnapshotStatus,
  latestAccountSnapshotDate,
  saveBankRecords,
  saveHoldingSnapshots,
  saveTransactionsTogether,
  splitByCategory,
} from '../imagesave.js';
import { makePreview, recognizeImage, releaseOcr } from '../ocr.js';
import { categoryForStore, parseBankScreen, parseReceipt, parseSecurities } from '../ocrparse.js';
import { resolveCategory } from '../textinput.js';
import { PAYMENT_METHODS, listAllTransactions } from '../transactions.js';
import { confirmDialog, showToast } from '../ui.js';
import {
  escapeHTML,
  formatAmountInput,
  formatDateLabel,
  formatShortDate,
  formatYen,
  isValidDateString,
  parseAmountInput,
  toHalfWidthDigits,
  todayString,
} from '../utils.js';
import { cardHintText, cardOptionsHTML } from './card-common.js';
import { setupAmountPad, setupNumberPad } from './amount-pad.js';
import { accountOptionsHTML } from './form-common.js';
import { defaultAccountFor } from './transaction-form.js';

const TYPES = [
  { id: 'receipt', icon: '🧾', label: 'レシート' },
  { id: 'bank', icon: '🏦', label: '銀行アプリ' },
  { id: 'securities', icon: '📈', label: '証券アプリ' },
];

const TIPS = {
  receipt: 'レシート全体が入るように、明るい場所でまっすぐ撮ってください。店舗名・日付・合計が写っていれば読み取れます。',
  bank: '銀行アプリの、残高と入出金明細が見える画面のスクリーンショットを選んでください。',
  securities: '証券アプリの、保有している商品ごとの「評価額」「評価損益」が見える画面のスクリーンショットを選んでください。',
};

const LOW_CONFIDENCE = 60; // 読み取りの自信がこれより低いときは、注意を表示する
const MAX_ITEMS = 60; // レシートの商品の行数の上限

let nextId = 1;
const newId = () => `r${nextId++}`;

/** カテゴリーの選択肢（値は「大カテゴリーID|小カテゴリーID」） */
function categoryOptionsHTML(type, selectedKey, placeholder = 'カテゴリーを選ぶ') {
  let html = `<option value="">${escapeHTML(placeholder)}</option>`;
  for (const c of categoriesOfType(type)) {
    const option = (key, label) => `<option value="${escapeHTML(key)}"${key === selectedKey ? ' selected' : ''}>${escapeHTML(label)}</option>`;
    html += `<optgroup label="${escapeHTML(`${c.icon || ''} ${c.name}`.trim())}">${[
      option(`${c.id}|`, c.name),
      ...(c.subs || []).map((s) => option(`${c.id}|${s.id}`, `${c.name}／${s.name}`)),
    ].join('')}</optgroup>`;
  }
  return html;
}

const categoryKey = (c) => (c?.categoryId ? `${c.categoryId}|${c.subcategoryId || ''}` : '');
const splitKey = (key) => {
  const [categoryId = '', subcategoryId = ''] = String(key || '').split('|');
  return { categoryId: categoryId || null, subcategoryId: subcategoryId || null };
};
const keyLabel = (key) => (key ? categoryLabel(splitKey(key).categoryId, splitKey(key).subcategoryId) : '');
/** 選んだカテゴリーが、今も存在するか（その種類のカテゴリーか） */
const validKey = (key, type) => {
  const { categoryId } = splitKey(key);
  return Boolean(categoryId && findCategory(categoryId)?.type === type);
};

/** 「-120」「1,280」のような金額（値引きのマイナスも使える）。正しくなければ NaN、空欄は null */
function parseSignedAmount(text) {
  const t = toHalfWidthDigits(String(text ?? ''))
    .replace(/[,，¥￥円\s]/g, '')
    .replace(/[−ー－]/g, '-');
  if (t === '') return null;
  return /^-?\d{1,10}$/.test(t) ? Number(t) : NaN;
}
const signedText = (n) => (Number.isInteger(n) ? (n < 0 ? `-${(-n).toLocaleString('ja-JP')}` : n.toLocaleString('ja-JP')) : '');
const amountText = (n) => (Number.isInteger(n) ? formatAmountInput(String(n)) : '');

export async function renderImageInput(root, ctx) {
  const state = {
    type: TYPES.some((t) => t.id === ctx.params[0]) ? ctx.params[0] : 'receipt',
    file: null,
    rotation: 0,
    reading: false,
    ocr: null, // { text, confidence }
    error: '',
    draft: null,
    saving: false,
    saved: false,
  };
  let readSeq = 0;
  let left = false;

  // 二重登録のチェックに使う、今の記録（画面を開いたときに1回読み込む）
  const [transactions, snapshots] = await Promise.all([listAllTransactions(), listAllSnapshots()]);

  root.innerHTML = template(state.type);
  const els = {
    types: root.querySelector('[data-role="types"]'),
    tips: root.querySelector('[data-role="tips"]'),
    pick: root.querySelector('[data-role="pick"]'),
    file: root.querySelector('#img-file'),
    preview: root.querySelector('[data-role="preview"]'),
    rotate: root.querySelector('[data-action="rotate"]'),
    progress: root.querySelector('[data-role="progress"]'),
    progressText: root.querySelector('[data-role="progress-text"]'),
    progressBar: root.querySelector('[data-role="progress-bar"]'),
    confirm: root.querySelector('[data-role="confirm"]'),
  };

  ctx.onLeave(() => {
    left = true;
    releaseOcr(); // 読み取りの部品を片付けて、メモリを空ける
    document.removeEventListener('paste', onPaste);
  });

  /* =============================================================
   * 画像を選ぶ・読み取る
   * ============================================================= */

  async function useFile(file) {
    if (!file) return;
    if (!/^image\//.test(file.type)) {
      showToast('画像のファイルを選んでください', { type: 'error' });
      return;
    }
    if (state.draft && !(await confirmDiscard('別の画像を読み取りますか？'))) return;
    state.file = file;
    state.rotation = 0;
    await showPreview();
    await read();
  }

  async function showPreview() {
    try {
      const canvas = await makePreview(state.file, state.rotation);
      canvas.className = 'image-preview-canvas';
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', '選んだ画像');
      els.preview.replaceChildren(canvas);
      els.preview.hidden = false;
      els.rotate.disabled = false;
    } catch (error) {
      console.error(error);
      els.preview.hidden = true;
      showToast('画像を表示できませんでした（この形式の画像は読めない場合があります）', { type: 'error' });
    }
  }

  async function read() {
    const mySeq = ++readSeq;
    state.reading = true;
    state.ocr = null;
    state.error = '';
    state.draft = null;
    renderConfirm();
    setProgress({ text: '画像を準備しています', ratio: null });
    try {
      const result = await recognizeImage(state.file, {
        rotation: state.rotation,
        onProgress: (p) => {
          if (mySeq === readSeq && !left) setProgress(p);
        },
      });
      if (mySeq !== readSeq || left) return;
      state.ocr = result;
      buildDraft();
    } catch (error) {
      if (mySeq !== readSeq || left) return;
      console.error(error);
      state.error = error?.message || String(error);
    }
    state.reading = false;
    els.progress.hidden = true;
    renderConfirm();
    els.confirm.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function setProgress({ text, ratio }) {
    els.progress.hidden = false;
    els.progressText.textContent = ratio === null || ratio === undefined ? `${text}…` : `${text}…（${Math.round(ratio * 100)}%）`;
    if (ratio === null || ratio === undefined) els.progressBar.removeAttribute('value');
    else els.progressBar.value = ratio;
  }

  /** 読み取った文字から、確認画面の下書きを作る（種類を切り替えたときも、読み直さずに作り直す） */
  function buildDraft() {
    const today = todayString();
    const text = state.ocr?.text || '';
    if (state.type === 'receipt') state.draft = receiptDraft(parseReceipt(text, { today }));
    else if (state.type === 'bank') state.draft = bankDraft(parseBankScreen(text, { today }));
    else state.draft = securitiesDraft(parseSecurities(text, { today }));
  }

  /* =============================================================
   * 下書き
   * ============================================================= */

  function receiptDraft(p) {
    const items = p.items.slice(0, MAX_ITEMS).map((i) => ({ id: newId(), name: i.name, amount: i.amount, categoryKey: categoryKey(i) }));
    // 1件で保存するときのカテゴリー：商品の金額がいちばん多いカテゴリー → 店舗名から → 分からない
    const known = items.filter((i) => i.categoryKey && i.amount > 0).map((i) => ({ ...splitKey(i.categoryKey), amount: i.amount, name: i.name }));
    const top = known.length ? splitByCategory(known, null).groups[0] : null;
    const method = p.paymentMethod || 'cash';
    const cards = getActiveCards();
    const draft = {
      kind: 'receipt',
      found: { date: Boolean(p.date), total: p.total !== null, store: Boolean(p.store), items: items.length },
      date: p.date || '',
      store: p.store || '',
      total: p.total,
      method,
      methodDefault: !p.paymentMethod,
      accountId: method === 'credit' ? '' : defaultAccountFor(method),
      cardId: p.cardId || (cards.length === 1 ? cards[0].id : ''),
      mode: 'single',
      categoryKey: top ? categoryKey(top) : categoryKey(categoryForStore(p.store)),
      memo: '',
      memoTouched: false,
      items,
      ackDuplicate: false,
    };
    draft.memo = autoMemo(draft);
    return draft;
  }

  function bankDraft(p) {
    const accountId = p.accountId || '';
    const status = accountId && p.date && p.balance !== null ? bankBalanceStatus({ accountId, date: p.date, balance: p.balance }, snapshots, transactions) : null;
    return {
      kind: 'bank',
      institution: p.institution,
      found: { account: Boolean(p.accountId), date: Boolean(p.date), balance: p.balance !== null, rows: p.rows.length },
      accountId,
      date: p.date || '',
      balance: p.balance,
      saveBalance: p.balance !== null && (!status || status.state === 'ok'),
      rows: p.rows.map((r) => ({
        id: newId(),
        date: r.date,
        name: r.name,
        amount: r.amount,
        sign: r.sign,
        transferLike: r.transferLike,
        categoryKey: categoryKey(r),
        checked: false,
      })),
    };
  }

  function securitiesDraft(p) {
    return {
      kind: 'securities',
      institution: p.institution,
      found: { date: Boolean(p.date), products: p.products.length },
      date: p.date || '',
      products: p.products.map((x) => ({
        id: newId(),
        name: x.name,
        holdingId: x.holdingId || '',
        valuation: x.valuation,
        gainRead: x.gain,
        cost: x.gain !== null && x.gain !== undefined ? x.valuation - x.gain : null, // 取得金額 ＝ 評価額 − 評価損益
        costFrom: x.gain !== null && x.gain !== undefined ? 'screen' : null,
      })),
    };
  }

  /** メモ（商品名を並べたもの） */
  function autoMemo(d) {
    return d.items
      .filter((i) => i.name && Number.isInteger(i.amount) && i.amount !== 0)
      .map((i) => i.name)
      .join('、')
      .slice(0, 1000);
  }

  /* =============================================================
   * 確認画面の表示
   * ============================================================= */

  function renderConfirm() {
    const focusKey = document.activeElement?.dataset?.bind;
    if (state.reading) {
      els.confirm.innerHTML = '';
      return;
    }
    if (state.error) {
      els.confirm.innerHTML = `
        <section class="card notice-card image-notice">
          <p class="notice-title">読み取れませんでした</p>
          <p class="notice-text">${escapeHTML(state.error)}</p>
          <p class="notice-text">もう一度画像を選ぶか、ページを読み込み直してから試してください。</p>
        </section>`;
      return;
    }
    if (!state.draft) {
      els.confirm.innerHTML = '';
      return;
    }
    const d = state.draft;
    const body = d.kind === 'receipt' ? receiptHTML(d) : d.kind === 'bank' ? bankHTML(d) : securitiesHTML(d);
    els.confirm.innerHTML = `
      ${confidenceHTML()}
      ${body}
      <div data-role="issues">${issuesHTML()}</div>
      <div class="form-actions image-actions" data-role="save">${saveHTML()}</div>
      <details class="image-raw">
        <summary>読み取った文字を見る</summary>
        <pre>${escapeHTML(state.ocr?.text || '（文字は読み取れませんでした）')}</pre>
      </details>`;
    els.confirm.querySelectorAll('[data-amount]').forEach((input) => setupAmountPad(input, { form: root }));
    els.confirm.querySelectorAll('.image-item-amount').forEach((input) => setupNumberPad(input, { form: root, kind: 'signed' })); // 値引きはマイナス
    if (focusKey) els.confirm.querySelector(`[data-bind="${CSS.escape(focusKey)}"]`)?.focus();
  }

  const shownParts = new WeakMap(); // 場所 → 今出している内容（refreshDerived で使う）

  /** 入力のたびに変わる部分だけを描き直す（入力中の欄はそのまま） */
  function refreshDerived() {
    const focusKey = document.activeElement?.dataset?.bind;
    const d = state.draft;
    if (!d) return;
    const set = (role, html) => {
      const el = els.confirm.querySelector(`[data-role="${role}"]`);
      if (!el || shownParts.get(el) === html) return; // 同じ内容なら作り直さない（金額を打ってすぐ「保存」を押しても、ボタンが消えないように）
      el.innerHTML = html;
      shownParts.set(el, html);
    };
    if (d.kind === 'receipt') {
      set('dup', duplicateHTML(d));
      set('items-sum', itemsSumHTML(d));
      set('split', splitHTML(d));
      set('card-hint', cardHintHTML(d));
    } else if (d.kind === 'bank') {
      set('bank-status', bankStatusHTML(d));
    } else {
      fillCosts(d);
      d.products.forEach((p) => set(`product-${p.id}`, productStatusHTML(d, p)));
    }
    set('issues', issuesHTML());
    set('save', saveHTML());
    if (focusKey && !els.confirm.contains(document.activeElement)) els.confirm.querySelector(`[data-bind="${CSS.escape(focusKey)}"]`)?.focus();
  }

  function confidenceHTML() {
    const c = state.ocr?.confidence ?? 0;
    const d = state.draft;
    const foundNothing =
      (d.kind === 'receipt' && !d.found.total && !d.found.items) ||
      (d.kind === 'bank' && !d.found.balance && !d.found.rows) ||
      (d.kind === 'securities' && !d.found.products);
    const lines = [];
    if (foundNothing) lines.push(`${TYPES.find((t) => t.id === state.type).label}の項目がほとんど読み取れませんでした。画像の種類（上の切り替え）が合っているか、画像の向きが正しいか（↻ 回転）を確かめてください。下の欄に、自分で入力することもできます。`);
    else if (c < LOW_CONFIDENCE) lines.push('文字がはっきり読み取れなかった部分があります。下の内容を、画像とよく見比べてください。');
    return `
      <p class="image-result-head">
        <span class="badge is-question">読み取り結果</span>
        <span>読み取りの自信：${c}%</span>
      </p>
      ${lines.map((l) => `<p class="hint is-warning">${escapeHTML(l)}</p>`).join('')}
      <p class="hint">読み取った内容は下書きです。<strong>画像と見比べて、違うところは直してから</strong>保存してください。</p>`;
  }

  const checkBadge = (show) => (show ? '<span class="badge is-check">要確認</span>' : '');
  const foundNote = (found, text = '読み取れませんでした') => (found ? '' : `<small class="text-default">${escapeHTML(text)}</small>`);

  /* ---------------- レシート ---------------- */

  function receiptHTML(d) {
    const isCredit = d.method === 'credit';
    const hasItems = d.items.some(countsAsItem);
    return `
      <section class="card form-group image-section" aria-label="レシートの内容">
        <div class="form-item ${isValidDateString(d.date) ? '' : 'needs-check'}">
          <div class="form-row">
            <label for="ri-date">${checkBadge(!isValidDateString(d.date))}日付</label>
            <input id="ri-date" type="date" value="${escapeHTML(d.date)}" data-bind="date">
          </div>
        </div>
        <div class="form-item">
          <div class="form-row">
            <label for="ri-store">店舗・取引先</label>
            <input id="ri-store" type="text" maxlength="100" value="${escapeHTML(d.store)}" placeholder="例：〇〇スーパー" data-bind="store">
          </div>
        </div>
        <div class="form-item ${Number.isInteger(d.total) && d.total > 0 ? '' : 'needs-check'}">
          <div class="form-row">
            <label for="ri-total">${checkBadge(!(Number.isInteger(d.total) && d.total > 0))}合計金額</label>
            <input id="ri-total" type="text" inputmode="numeric" maxlength="13" value="${escapeHTML(amountText(d.total))}" placeholder="0" data-bind="total" data-amount>
          </div>
          ${d.found.total ? '' : '<p class="image-field-note">合計が読み取れませんでした。レシートの「合計」の金額を入力してください。</p>'}
        </div>
      </section>

      <section class="card form-group image-section" aria-label="支払方法">
        <div class="form-item">
          <div class="form-row">
            <label for="ri-method">支払方法</label>
            <select id="ri-method" data-bind="method" data-rerender>
              ${PAYMENT_METHODS.map((m) => `<option value="${m.id}"${m.id === d.method ? ' selected' : ''}>${escapeHTML(m.name)}</option>`).join('')}
            </select>
          </div>
          ${d.methodDefault ? '<p class="image-field-note">レシートに書かれていなかったため、いつもの初期値（現金）にしています。</p>' : ''}
        </div>
        ${
          isCredit
            ? `<div class="form-item">
                <div class="form-row">
                  <label for="ri-card">カード</label>
                  <select id="ri-card" data-bind="cardId" data-rerender>${cardOptionsHTML(d.cardId)}</select>
                </div>
              </div>`
            : `<div class="form-item">
                <div class="form-row">
                  <label for="ri-account">支払元</label>
                  <select id="ri-account" data-bind="accountId" data-rerender>${accountOptionsHTML({ selectedId: d.accountId, noneOption: '指定しない（残高に反映しない）' })}</select>
                </div>
              </div>`
        }
      </section>
      <div data-role="card-hint">${cardHintHTML(d)}</div>

      <div class="segmented image-mode" role="group" aria-label="保存の仕方">
        <button type="button" data-mode="single" aria-pressed="${d.mode === 'single'}">合計を1件で保存</button>
        <button type="button" data-mode="split" aria-pressed="${d.mode === 'split'}" ${hasItems || d.mode === 'split' ? '' : 'disabled'}>カテゴリーごとに分ける</button>
      </div>

      ${
        d.mode === 'single'
          ? `<section class="card form-group image-section" aria-label="カテゴリーとメモ">
              <div class="form-item ${d.categoryKey ? '' : 'needs-check'}">
                <div class="form-row">
                  <label for="ri-category">${checkBadge(!d.categoryKey)}カテゴリー</label>
                  <select id="ri-category" data-bind="categoryKey" data-rerender>${categoryOptionsHTML('expense', d.categoryKey)}</select>
                </div>
              </div>
              <div class="form-item">
                <div class="form-row is-column">
                  <label for="ri-memo">メモ（商品名）</label>
                  <textarea id="ri-memo" rows="2" maxlength="1000" data-bind="memo">${escapeHTML(d.memo)}</textarea>
                </div>
              </div>
            </section>`
          : `<div data-role="split">${splitHTML(d)}</div>`
      }

      <section class="card image-items" aria-label="読み取った商品">
        <h2 class="card-title">読み取った商品</h2>
        ${d.items.length ? '' : '<p class="image-empty">商品の行は読み取れませんでした（合計だけでも保存できます）。</p>'}
        ${d.items.map((i) => itemHTML(d, i)).join('')}
        <button type="button" class="image-add" data-action="add-item" ${d.items.length >= MAX_ITEMS ? 'disabled' : ''}>＋ 商品の行を追加</button>
        <div data-role="items-sum">${itemsSumHTML(d)}</div>
      </section>

      <div data-role="dup">${duplicateHTML(d)}</div>`;
  }

  function itemHTML(d, i) {
    const needCategory = d.mode === 'split' && countsAsItem(i) && !i.categoryKey;
    return `
      <div class="image-item ${needCategory || Number.isNaN(i.amount) ? 'needs-check' : ''}">
        <div class="image-item-row">
          <label class="visually-hidden" for="it-name-${i.id}">商品名</label>
          <input id="it-name-${i.id}" class="image-item-name" type="text" maxlength="100" value="${escapeHTML(i.name)}" placeholder="商品名" data-bind="item:${i.id}:name">
          <label class="visually-hidden" for="it-amount-${i.id}">金額（値引きはマイナス）</label>
          <input id="it-amount-${i.id}" class="image-item-amount" type="text" maxlength="14" value="${escapeHTML(Number.isNaN(i.amount) ? '' : signedText(i.amount))}" placeholder="金額" data-bind="item:${i.id}:amount">
          <button type="button" class="image-item-remove" data-action="remove-item" data-id="${i.id}" aria-label="この行を削除">✕</button>
        </div>
        ${
          d.mode === 'split'
            ? `<label class="visually-hidden" for="it-cat-${i.id}">カテゴリー</label>
              <select id="it-cat-${i.id}" class="image-item-category" data-bind="item:${i.id}:categoryKey" data-rerender>${categoryOptionsHTML('expense', i.categoryKey)}</select>`
            : ''
        }
      </div>`;
  }

  const countsAsItem = (i) => Number.isInteger(i.amount) && i.amount !== 0;

  function itemsSumHTML(d) {
    const items = d.items.filter(countsAsItem);
    if (!items.length) return '';
    const sum = items.reduce((s, i) => s + i.amount, 0);
    const diff = Number.isInteger(d.total) ? d.total - sum : null;
    return `
      <p class="image-sum">
        <span>商品の合計 ${escapeHTML(formatYen(sum))}</span>
        ${diff !== null && diff !== 0 ? `<span>合計金額との差 ${escapeHTML(formatYen(diff, { sign: true }))}（税・値引き・読み取れなかった行など）</span>` : ''}
        ${diff === 0 ? '<span>合計金額と同じです ✓</span>' : ''}
      </p>`;
  }

  function currentSplit(d) {
    const items = d.items.filter(countsAsItem).map((i) => ({ ...splitKey(i.categoryKey), name: i.name, amount: i.amount }));
    return splitByCategory(items, d.total);
  }

  function splitHTML(d) {
    if (d.mode !== 'split') return '';
    const { groups, diff } = currentSplit(d);
    if (!groups.length) return '';
    return `
      <section class="card image-split" aria-label="カテゴリーごとの金額">
        <h2 class="card-title">カテゴリーごとに保存する金額</h2>
        ${groups
          .map(
            (g) => `
              <div class="info-row ${g.categoryId ? '' : 'needs-check'}">
                <span>${g.categoryId ? escapeHTML(categoryLabel(g.categoryId, g.subcategoryId)) : '<span class="badge is-check">要確認</span>カテゴリー未選択'}
                  <small class="text-default">${escapeHTML(g.names.join('、'))}</small></span>
                <span>${escapeHTML(formatYen(g.amount))}</span>
              </div>`,
          )
          .join('')}
        <p class="list-caption">${
          diff
            ? `商品の合計と合計金額の差（${escapeHTML(formatYen(diff, { sign: true }))}）は、各カテゴリーの金額の割合で分けて足しています。分けた金額の合計は、合計金額と同じになります。`
            : '分けた金額の合計は、合計金額と同じです。'
        }メモには、各カテゴリーの商品名が入ります。</p>
      </section>`;
  }

  function cardHintHTML(d) {
    if (d.kind !== 'receipt' || d.method !== 'credit') return '';
    const hint = cardHintText(d.cardId, d.date);
    return `<p class="hint image-hint">💳 クレジットカードは「使った日」の支出として記録します（口座の残高は、引き落としを記録したときに減ります）。${hint ? `<br>${escapeHTML(hint)}` : ''}</p>`;
  }

  function receiptDuplicates(d) {
    return findReceiptDuplicates({ date: d.date, store: d.store, total: d.total }, transactions);
  }

  function duplicateHTML(d) {
    const dups = receiptDuplicates(d);
    if (!dups.length) return '';
    return `
      <div class="hint is-warning image-dup" role="status">
        <p class="text-hint-title">${checkBadge(!d.ackDuplicate)}同じレシートを、もう記録していませんか？</p>
        <p>${escapeHTML(formatDateLabel(d.date))}に「${escapeHTML(d.store || '店舗名なし')}」で ${escapeHTML(formatYen(d.total))} の支出が、すでに記録されています${dups.length > 1 ? `（${dups.length}件に分けた記録の合計）` : ''}。</p>
        <label class="dict-check">
          <input type="checkbox" data-bind="ackDuplicate" ${d.ackDuplicate ? 'checked' : ''}>
          <span>別の買い物なので、保存する</span>
        </label>
      </div>`;
  }

  function receiptIssues(d) {
    const issues = [];
    if (!isValidDateString(d.date)) issues.push('日付を入力してください。');
    if (!(Number.isInteger(d.total) && d.total > 0)) issues.push('合計金額を入力してください（1円以上）。');
    if (d.items.some((i) => Number.isNaN(i.amount))) issues.push('商品の金額に、数字ではないものがあります（値引きは「-50」のように入力します）。');
    if (d.mode === 'single') {
      if (!validKey(d.categoryKey, 'expense')) issues.push('カテゴリーを選んでください。');
    } else {
      const items = d.items.filter(countsAsItem);
      if (!items.length) issues.push('カテゴリーごとに分けるには、金額のある商品の行が必要です。');
      if (items.some((i) => !validKey(i.categoryKey, 'expense'))) issues.push('カテゴリーを選んでいない商品があります。');
      const { groups } = currentSplit(d);
      if (Number.isInteger(d.total) && groups.length) {
        if (groups.some((g) => g.amount <= 0)) issues.push('分けた金額が0円以下になるカテゴリーがあります。商品の金額か合計金額を確かめてください。');
        else if (groups.reduce((s, g) => s + g.amount, 0) !== d.total) issues.push('分けた金額の合計が、合計金額と合いません。商品の金額を確かめてください。');
      }
    }
    if (!d.ackDuplicate && receiptDuplicates(d).length) issues.push('同じ日・同じ店舗・同じ金額の支出が、すでに記録されています（別の買い物なら、チェックを入れてください）。');
    return issues;
  }

  function receiptInputs(d) {
    const base = {
      type: 'expense',
      date: d.date,
      paymentMethod: d.method,
      accountId: d.method === 'credit' ? null : d.accountId || null,
      cardId: d.method === 'credit' ? d.cardId || null : null,
      store: d.store.trim(),
    };
    const items = d.items.filter(countsAsItem);
    if (d.mode === 'single') {
      const one = items.length === 1 && items[0].amount === d.total ? items[0].name : '';
      return [{ ...base, amount: d.total, ...splitKey(d.categoryKey), item: one, memo: one ? '' : d.memo }];
    }
    return currentSplit(d).groups.map((g) => ({
      ...base,
      amount: g.amount,
      categoryId: g.categoryId,
      subcategoryId: g.subcategoryId,
      item: g.names.length === 1 ? g.names[0] : '',
      memo: g.names.length === 1 ? '' : g.names.join('、'),
    }));
  }

  /* ---------------- 銀行アプリ ---------------- */

  function bankHTML(d) {
    const accounts = getAccounts().filter((a) => !a.archived && a.kind === 'bank');
    if (!accounts.length) {
      return `
        <section class="card notice-card image-notice">
          <p class="notice-title">銀行口座が登録されていません</p>
          <p class="notice-text">「資産」の画面で銀行口座を登録すると、銀行アプリの画面から残高と入出金を記録できます。</p>
          <a class="btn btn-secondary btn-small" href="#/account/new/bank">銀行口座を登録する</a>
        </section>`;
    }
    const accountNote = d.accountId
      ? d.found.account
        ? `画面の「${d.institution}」から選びました。`
        : ''
      : d.institution
        ? `画面の銀行名：${d.institution}（登録している口座から見つかりませんでした）`
        : '';
    return `
      <section class="card form-group image-section" aria-label="口座と残高">
        <div class="form-item ${d.accountId ? '' : 'needs-check'}">
          <div class="form-row">
            <label for="bk-account">${checkBadge(!d.accountId)}口座</label>
            <select id="bk-account" data-bind="accountId" data-rerender>${accountOptionsHTML({ selectedId: d.accountId, noneOption: '選んでください', kinds: ['bank'] })}</select>
          </div>
          ${accountNote ? `<p class="image-field-note">${escapeHTML(accountNote)}</p>` : ''}
        </div>
        <div class="form-item">
          <div class="form-row">
            <label for="bk-date">画面の日付</label>
            <input id="bk-date" type="date" value="${escapeHTML(d.date)}" data-bind="date">
          </div>
          ${d.found.date ? '' : '<p class="image-field-note">画面の日付（「〇月〇日 現在」など）が読み取れませんでした。残高を記録するときは入力してください。</p>'}
        </div>
        <div class="form-item">
          <div class="form-row">
            <label for="bk-balance">残高</label>
            <input id="bk-balance" type="text" inputmode="numeric" maxlength="13" value="${escapeHTML(amountText(d.balance))}" placeholder="読み取れませんでした" data-bind="balance" data-amount>
          </div>
        </div>
        <div data-role="bank-status">${bankStatusHTML(d)}</div>
      </section>

      <section class="card image-rows" aria-label="入出金">
        <h2 class="card-title">入出金（記録するものにチェック）</h2>
        ${d.rows.length ? d.rows.map((r) => bankRowHTML(d, r)).join('') : '<p class="image-empty">入出金の行は読み取れませんでした。</p>'}
        <p class="list-caption">ATMでの引き出し・カードの引き落とし・口座間の移動は、収入・支出ではないため、「＋」→「振替」で記録してください。読み取れなかった行は、ふつうの入力画面で記録できます。</p>
      </section>`;
  }

  /** 残高の状態（アプリの残高との比べ・記録できるか） */
  function balanceStatus(d) {
    if (!d.accountId || !isValidDateString(d.date) || d.date > todayString()) return null;
    return bankBalanceStatus({ accountId: d.accountId, date: d.date, balance: d.balance }, snapshots, transactions);
  }

  const balanceSavable = (d) => {
    const status = balanceStatus(d);
    return !status || status.state === 'ok';
  };

  function bankStatusHTML(d) {
    const status = balanceStatus(d);
    const disabled = status && status.state !== 'ok';
    let note = '';
    if (!d.accountId) note = '口座を選ぶと、アプリの残高と比べられます。';
    else if (!isValidDateString(d.date)) note = '画面の日付を入れると、その日のアプリの残高と比べられます。';
    else if (d.date > todayString()) note = '未来の日付の残高は記録できません。';
    else if (status.state === 'stale') note = `この画面（${formatDateLabel(d.date)}）は、すでに記録した残高（${formatDateLabel(status.latestDate)}）より前のものです。古い画面のため、残高は記録しません。`;
    else if (status.state === 'recorded') note = 'この日・この金額の残高は、記録済みです。';
    else {
      note = `アプリの残高（${formatDateLabel(d.date)}時点）：${formatYen(status.appBalance)}`;
      if (Number.isInteger(status.diff)) note += status.diff === 0 ? ' ／ 画面と同じです ✓' : ` ／ 画面との差：${formatYen(status.diff, { sign: true })}`;
    }
    return `
      <div class="form-item image-check-item">
        <label class="dict-check">
          <input type="checkbox" data-bind="saveBalance" ${d.saveBalance && !disabled ? 'checked' : ''} ${disabled ? 'disabled' : ''}>
          <span>この残高を記録する（「残高を確認」と同じ記録。収入・支出にはなりません）</span>
        </label>
        <p class="image-field-note">${escapeHTML(note)}</p>
      </div>`;
  }

  function rowDuplicate(d, r) {
    return d.accountId ? findBankRowDuplicate({ date: r.date, amount: r.amount, sign: r.sign }, d.accountId, transactions) : null;
  }

  function bankRowHTML(d, r) {
    const dup = rowDuplicate(d, r);
    const disabled = Boolean(dup) || r.transferLike;
    const type = r.sign === 1 ? 'income' : 'expense';
    const status = dup ? '記録済み（同じ日・同じ金額の記録があります）' : r.transferLike ? '振替で記録するもの（ATM・カードの引き落とし・口座間の移動など）' : '';
    const amountLabel = r.sign === 1 ? formatYen(r.amount, { sign: true }) : r.sign === -1 ? formatYen(-r.amount) : formatYen(r.amount);
    const checked = r.checked && !disabled;
    const needCheck = checked && (!r.sign || !validKey(r.categoryKey, type));
    return `
      <div class="image-row ${disabled ? 'is-disabled' : ''} ${needCheck ? 'needs-check' : ''}">
        <label class="image-row-main">
          <input type="checkbox" data-bind="row:${r.id}:checked" data-rerender ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''}>
          <span class="image-row-date">${escapeHTML(formatShortDate(r.date))}</span>
          <span class="image-row-name">${escapeHTML(r.name || '（名前なし）')}</span>
          <span class="image-row-amount ${r.sign === 1 ? 'is-income' : r.sign === -1 ? 'is-expense' : ''}">${escapeHTML(amountLabel)}</span>
        </label>
        ${status ? `<p class="image-field-note">${escapeHTML(status)}</p>` : ''}
        ${
          checked
            ? `<div class="image-row-edit">
                <div class="image-row-fields">
                  <label>日付<input type="date" value="${escapeHTML(r.date)}" data-bind="row:${r.id}:date"></label>
                  <label>金額<input type="text" inputmode="numeric" maxlength="13" value="${escapeHTML(amountText(r.amount))}" data-bind="row:${r.id}:amount" data-amount></label>
                </div>
                <label class="image-row-wide">名前（店舗・取引先）<input type="text" maxlength="100" value="${escapeHTML(r.name)}" data-bind="row:${r.id}:name"></label>
                <div class="image-row-fields">
                  <label>${checkBadge(!r.sign)}入金／出金
                    <select data-bind="row:${r.id}:sign" data-rerender>
                      <option value=""${r.sign ? '' : ' selected'}>選んでください</option>
                      <option value="-1"${r.sign === -1 ? ' selected' : ''}>出金（支出）</option>
                      <option value="1"${r.sign === 1 ? ' selected' : ''}>入金（収入）</option>
                    </select>
                  </label>
                  <label>${checkBadge(r.sign && !validKey(r.categoryKey, type))}カテゴリー
                    <select data-bind="row:${r.id}:categoryKey" data-rerender ${r.sign ? '' : 'disabled'}>${categoryOptionsHTML(type, r.categoryKey)}</select>
                  </label>
                </div>
              </div>`
            : ''
        }
      </div>`;
  }

  function bankIssues(d) {
    const issues = [];
    const rows = d.rows.filter((r) => r.checked && !r.transferLike);
    const saveBalance = d.saveBalance && balanceSavable(d);
    if ((rows.length || saveBalance) && !d.accountId) issues.push('口座を選んでください。');
    if (saveBalance) {
      if (!isValidDateString(d.date)) issues.push('残高を記録するには、画面の日付を入力してください。');
      else if (d.date > todayString()) issues.push('未来の日付の残高は記録できません。');
      if (!Number.isInteger(d.balance)) issues.push('残高を入力してください。');
    }
    if (rows.some((r) => !isValidDateString(r.date))) issues.push('日付が正しくない入出金があります。');
    if (rows.some((r) => !(Number.isInteger(r.amount) && r.amount > 0))) issues.push('金額が入っていない入出金があります。');
    if (rows.some((r) => !r.sign)) issues.push('「入金」か「出金」かを選んでいない行があります。');
    if (rows.some((r) => r.sign && !validKey(r.categoryKey, r.sign === 1 ? 'income' : 'expense'))) issues.push('カテゴリーを選んでいない入出金があります。');
    if (saveBalance && isValidDateString(d.date) && rows.some((r) => r.date > d.date)) issues.push('残高の日付より後の入出金は、残高と一緒に保存できません（画面の残高に含まれていないため）。');
    if (d.accountId && rows.some((r) => rowDuplicate(d, r))) issues.push('記録済みの入出金と同じ内容（日付・金額）の行にチェックが入っています。');
    return issues;
  }

  function bankRowInputs(d) {
    return d.rows
      .filter((r) => r.checked && !r.transferLike)
      .map((r) => ({
        type: r.sign === 1 ? 'income' : 'expense',
        date: r.date,
        amount: r.amount,
        ...splitKey(r.categoryKey),
        paymentMethod: r.sign === -1 && /デビット/.test(r.name) ? 'debit' : 'bank',
        accountId: d.accountId,
        store: r.name.trim(),
        item: '',
        memo: '',
      }));
  }

  /** 残高記録の基準日より前の入出金（保存しても残高は変わらないことを、お知らせする） */
  function beforeAnchorNote(d) {
    if (!d.accountId || (d.saveBalance && balanceSavable(d))) return '';
    const anchor = latestAccountSnapshotDate(d.accountId, snapshots);
    const rows = d.rows.filter((r) => r.checked && !r.transferLike && anchor && r.date < anchor);
    return rows.length
      ? `${formatDateLabel(anchor)}に残高を記録しているため、それより前の日付の入出金は、収入・支出には記録されますが、口座の残高は変わりません。`
      : '';
  }

  /* ---------------- 証券アプリ ---------------- */

  function securitiesHTML(d) {
    fillCosts(d);
    const holdings = getHoldings().filter((h) => !h.archived);
    return `
      <section class="card form-group image-section" aria-label="画面の日付">
        <div class="form-item ${isValidDateString(d.date) ? '' : 'needs-check'}">
          <div class="form-row">
            <label for="sc-date">${checkBadge(!isValidDateString(d.date))}画面の日付</label>
            <input id="sc-date" type="date" value="${escapeHTML(d.date)}" data-bind="date">
          </div>
          ${d.found.date ? '' : '<p class="image-field-note">画面の日付が読み取れませんでした。評価額を確認した日を入力してください。</p>'}
        </div>
      </section>
      ${
        holdings.length
          ? ''
          : `<section class="card notice-card image-notice">
              <p class="notice-title">投資商品が登録されていません</p>
              <p class="notice-text">「資産」の画面で証券口座と投資商品を登録すると、証券アプリの画面から評価額を記録できます。</p>
              <a class="btn btn-secondary btn-small" href="#/holding/new">投資商品を登録する</a>
            </section>`
      }
      ${d.products.length ? d.products.map((p) => productHTML(d, p, holdings)).join('') : '<p class="hint">商品ごとの「評価額」が読み取れませんでした。</p>'}
      <p class="list-caption image-caption">評価額の記録は、「評価額を更新」と同じ記録です。収入・支出にはなりません。取得金額は「評価額 − 評価損益」で計算しています。</p>`;
  }

  function holdingOptionsHTML(selectedId, holdings) {
    const byAccount = new Map();
    for (const h of holdings) {
      if (!byAccount.has(h.accountId)) byAccount.set(h.accountId, []);
      byAccount.get(h.accountId).push(h);
    }
    let html = `<option value="">記録しない</option>`;
    for (const [accountId, list] of byAccount) {
      html += `<optgroup label="${escapeHTML(accountName(findAccount(accountId)))}">${list
        .map((h) => `<option value="${escapeHTML(h.id)}"${h.id === selectedId ? ' selected' : ''}>${escapeHTML(holdingName(h))}</option>`)
        .join('')}</optgroup>`;
    }
    return html;
  }

  function productHTML(d, p, holdings) {
    return `
      <section class="card form-group image-section image-product" aria-label="${escapeHTML(p.name || '商品')}">
        <p class="image-product-name">${escapeHTML(p.name || '（商品名が読み取れませんでした）')}</p>
        <div class="form-item">
          <div class="form-row">
            <label for="pr-h-${p.id}">投資商品</label>
            <select id="pr-h-${p.id}" data-bind="product:${p.id}:holdingId" data-rerender ${holdings.length ? '' : 'disabled'}>${holdingOptionsHTML(p.holdingId, holdings)}</select>
          </div>
        </div>
        ${
          p.holdingId
            ? `<div class="form-item">
                <div class="form-row">
                  <label for="pr-v-${p.id}">評価額</label>
                  <input id="pr-v-${p.id}" type="text" inputmode="numeric" maxlength="13" value="${escapeHTML(amountText(p.valuation))}" data-bind="product:${p.id}:valuation" data-amount>
                </div>
              </div>
              <div class="form-item">
                <div class="form-row">
                  <label for="pr-c-${p.id}">取得金額</label>
                  <input id="pr-c-${p.id}" type="text" inputmode="numeric" maxlength="13" value="${escapeHTML(amountText(p.cost))}" data-bind="product:${p.id}:cost" data-amount>
                </div>
              </div>`
            : ''
        }
        <div data-role="product-${p.id}">${productStatusHTML(d, p)}</div>
      </section>`;
  }

  function productStatus(d, p) {
    if (!p.holdingId || !isValidDateString(d.date) || d.date > todayString()) return null;
    return holdingSnapshotStatus({ holdingId: p.holdingId, date: d.date, valuation: p.valuation }, snapshots, transactions);
  }

  function productStatusHTML(d, p) {
    const lines = [];
    if (!p.holdingId) {
      lines.push(
        getHoldings().some((h) => !h.archived)
          ? '登録している投資商品から見つかりませんでした。記録するときは、上で選んでください。'
          : '記録しません。',
      );
      lines.push(`画面の評価額：${formatYen(p.valuation)}${Number.isInteger(p.gainRead) ? `・評価損益：${formatYen(p.gainRead, { sign: true })}` : ''}`);
    } else {
      const status = productStatus(d, p);
      if (Number.isInteger(p.valuation) && Number.isInteger(p.cost)) {
        lines.push(`評価損益：${formatYen(p.valuation - p.cost, { sign: true })}${Number.isInteger(p.gainRead) ? `（画面：${formatYen(p.gainRead, { sign: true })}）` : ''}`);
      }
      if (p.costFrom === 'app') lines.push('評価損益が読み取れなかったため、取得金額はアプリの記録のままにしています。');
      if (!status) lines.push(isValidDateString(d.date) ? '未来の日付の評価額は記録できません。' : '画面の日付を入力してください。');
      else if (status.state === 'stale') lines.push(`この画面（${formatDateLabel(d.date)}）は、すでに記録した評価額（${formatDateLabel(status.latestDate)}）より前のものです。古い画面のため記録しません。`);
      else if (status.state === 'recorded') lines.push('この日・この評価額は、記録済みです。');
      else lines.push(`アプリの評価額（${formatDateLabel(d.date)}時点）：${formatYen(status.current.valuation)} → ${formatYen(p.valuation)} に更新します。`);
    }
    return lines.map((l) => `<p class="image-field-note">${escapeHTML(l)}</p>`).join('');
  }

  /**
   * 評価損益が読み取れなかった商品は、アプリで計算している取得金額をそのまま使う
   * （自分で取得金額を入力した商品・画面から計算できた商品は、そのまま）
   */
  function fillCosts(d) {
    for (const p of d.products) {
      if (p.cost !== null || p.costFrom !== null || !p.holdingId) continue;
      const status = productStatus(d, p);
      if (status?.state !== 'ok') continue;
      p.cost = status.current.cost;
      p.costFrom = 'app';
      const input = els.confirm.querySelector(`[data-bind="product:${p.id}:cost"]`);
      if (input && !input.value) input.value = amountText(p.cost);
    }
  }

  function securitiesTargets(d) {
    return d.products.filter((p) => p.holdingId && productStatus(d, p)?.state === 'ok');
  }

  function securitiesIssues(d) {
    const issues = [];
    const chosen = d.products.filter((p) => p.holdingId);
    if (chosen.length && !isValidDateString(d.date)) issues.push('画面の日付を入力してください。');
    const targets = securitiesTargets(d);
    if (targets.some((p) => !Number.isInteger(p.valuation))) issues.push('評価額を入力してください。');
    if (targets.some((p) => !Number.isInteger(p.cost))) issues.push('取得金額を入力してください（評価損益が読み取れなかった商品）。');
    const ids = chosen.map((p) => p.holdingId);
    if (new Set(ids).size !== ids.length) issues.push('同じ投資商品が、2つの行で選ばれています。');
    return issues;
  }

  /* ---------------- 要確認・保存ボタン ---------------- */

  function evaluate() {
    const d = state.draft;
    if (!d) return { issues: [], count: 0, label: '' };
    if (d.kind === 'receipt') {
      const count = d.mode === 'split' ? currentSplit(d).groups.length : 1;
      return { issues: receiptIssues(d), count, label: count > 1 ? `支出を${count}件に分けて保存` : 'この内容で保存' };
    }
    if (d.kind === 'bank') {
      if (!getAccounts().some((a) => !a.archived && a.kind === 'bank')) return { issues: [], count: 0, label: '保存するものがありません' };
      const rows = d.rows.filter((r) => r.checked && !r.transferLike).length;
      const balance = d.saveBalance && balanceSavable(d) ? 1 : 0;
      const parts = [rows ? `入出金${rows}件` : '', balance ? '残高' : ''].filter(Boolean);
      return { issues: bankIssues(d), count: rows + balance, label: parts.length ? `${parts.join('と')}を保存` : '保存するものを選んでください' };
    }
    const count = securitiesTargets(d).length;
    return { issues: securitiesIssues(d), count, label: count ? `評価額${count}件を記録` : '記録するものがありません' };
  }

  function issuesHTML() {
    const { issues } = evaluate();
    const notes = state.draft?.kind === 'bank' ? [beforeAnchorNote(state.draft)].filter(Boolean) : [];
    return `
      ${
        issues.length
          ? `<div class="hint is-warning text-issues" role="status">
              <p class="text-hint-title">要確認（このままでは保存できません）</p>
              <ul>${issues.map((i) => `<li>${escapeHTML(i)}</li>`).join('')}</ul>
            </div>`
          : ''
      }
      ${notes.map((n) => `<p class="hint">${escapeHTML(n)}</p>`).join('')}`;
  }

  function saveHTML() {
    const { issues, count, label } = evaluate();
    const disabled = state.saving || issues.length > 0 || count === 0;
    return `<button type="button" class="btn btn-primary" data-action="save" ${disabled ? 'disabled' : ''}>${escapeHTML(state.saving ? '保存しています…' : label)}</button>`;
  }

  /* =============================================================
   * 入力への反応
   * ============================================================= */

  function updateFromInput(el) {
    const d = state.draft;
    const bind = el.dataset.bind;
    if (!d || !bind) return;
    const value = el.type === 'checkbox' ? el.checked : el.value;
    const parts = bind.split(':');

    if (parts[0] === 'item') {
      const item = d.items.find((i) => i.id === parts[1]);
      if (!item) return;
      if (parts[2] === 'name') item.name = value;
      else if (parts[2] === 'amount') item.amount = parseSignedAmount(value);
      else if (parts[2] === 'categoryKey') item.categoryKey = value;
      if (!d.memoTouched) {
        d.memo = autoMemo(d);
        const memo = els.confirm.querySelector('[data-bind="memo"]');
        if (memo) memo.value = d.memo;
      }
      return;
    }
    if (parts[0] === 'row') {
      const row = d.rows.find((r) => r.id === parts[1]);
      if (!row) return;
      if (parts[2] === 'checked') row.checked = value;
      else if (parts[2] === 'date') row.date = value;
      else if (parts[2] === 'name') row.name = value;
      else if (parts[2] === 'amount') row.amount = amountValue(value);
      else if (parts[2] === 'categoryKey') row.categoryKey = value;
      else if (parts[2] === 'sign') {
        row.sign = value ? Number(value) : null;
        // 入金／出金を変えたら、カテゴリーも収入／支出のものから選び直す
        const type = row.sign === 1 ? 'income' : 'expense';
        if (!validKey(row.categoryKey, type)) row.categoryKey = categoryKey(resolveCategory(type, { store: row.name, item: '', text: row.name }));
      }
      return;
    }
    if (parts[0] === 'product') {
      const product = d.products.find((p) => p.id === parts[1]);
      if (!product) return;
      if (parts[2] === 'holdingId') {
        product.holdingId = value;
        if (product.costFrom === 'app') {
          product.cost = null; // 別の商品を選んだら、その商品の取得金額を入れ直す
          product.costFrom = null;
        }
      } else if (parts[2] === 'valuation') product.valuation = amountValue(value);
      else if (parts[2] === 'cost') {
        product.cost = amountValue(value);
        product.costFrom = 'user'; // 自分で入力した取得金額は、自動で入れ直さない
      }
      return;
    }

    switch (bind) {
      case 'total':
      case 'balance':
        d[bind] = amountValue(value);
        break;
      case 'method':
        d.method = value;
        d.methodDefault = false;
        if (value !== 'credit') d.accountId = defaultAccountFor(value);
        break;
      case 'memo':
        d.memo = value;
        d.memoTouched = true;
        break;
      default:
        d[bind] = value;
    }
  }

  const amountValue = (text) => {
    const n = parseAmountInput(text);
    return Number.isInteger(n) ? n : null;
  };

  els.confirm.addEventListener('input', (event) => {
    const el = event.target.closest('[data-bind]');
    if (!el || el.matches('select, [type="checkbox"]')) return;
    updateFromInput(el);
    refreshDerived();
  });

  els.confirm.addEventListener('change', (event) => {
    const el = event.target.closest('[data-bind]');
    if (!el) return;
    updateFromInput(el);
    if (el.hasAttribute('data-rerender')) renderConfirm();
    else refreshDerived();
  });

  els.confirm.addEventListener('click', async (event) => {
    const button = event.target.closest('button');
    if (!button || button.disabled) return;
    const d = state.draft;
    if (button.dataset.mode && d?.kind === 'receipt') {
      d.mode = button.dataset.mode;
      renderConfirm();
    } else if (button.dataset.action === 'add-item' && d?.kind === 'receipt') {
      const item = { id: newId(), name: '', amount: null, categoryKey: d.mode === 'split' ? d.categoryKey : '' };
      d.items.push(item);
      renderConfirm();
      els.confirm.querySelector(`[data-bind="item:${item.id}:name"]`)?.focus();
    } else if (button.dataset.action === 'remove-item' && d?.kind === 'receipt') {
      d.items = d.items.filter((i) => i.id !== button.dataset.id);
      if (!d.memoTouched) d.memo = autoMemo(d);
      if (d.mode === 'split' && !d.items.some(countsAsItem)) d.mode = 'single';
      renderConfirm();
    } else if (button.dataset.action === 'save') {
      await save();
    }
  });

  /* ---------------- 保存 ---------------- */

  async function save() {
    if (state.saving || state.saved) return; // 二重保存の防止
    const { issues, count } = evaluate();
    if (issues.length || !count) {
      showToast('内容を確認してください', { type: 'error' });
      refreshDerived();
      return;
    }
    state.saving = true;
    refreshDerived();
    const d = state.draft;
    try {
      let message;
      if (d.kind === 'receipt') {
        const records = await saveTransactionsTogether(receiptInputs(d));
        message = records.length > 1 ? `支出を${records.length}件に分けて保存しました` : '保存しました';
      } else if (d.kind === 'bank') {
        const saveBalance = d.saveBalance && balanceSavable(d);
        const { records, snapshot } = await saveBankRecords({
          accountId: d.accountId,
          rows: bankRowInputs(d),
          snapshot: saveBalance ? { date: d.date, balance: d.balance, memo: '銀行アプリの画面から記録' } : null,
        });
        message = [records.length ? `入出金${records.length}件` : '', snapshot ? '残高' : ''].filter(Boolean).join('と') + 'を保存しました';
      } else {
        const list = securitiesTargets(d).map((p) => {
          const status = productStatus(d, p);
          return {
            holdingId: p.holdingId,
            date: d.date,
            valuation: p.valuation,
            cost: p.cost,
            quantity: status.current.quantity ?? null, // 数量はアプリの記録のまま
            memo: '証券アプリの画面から記録',
          };
        });
        const saved = await saveHoldingSnapshots(list);
        message = `評価額を${saved.length}件記録しました`;
      }
      state.saved = true;
      showToast(message);
      ctx.goBack('#/home');
    } catch (error) {
      state.saving = false;
      refreshDerived();
      console.error(error);
      const detail = error.fieldErrors ? Object.values(error.fieldErrors).join(' ') : error.message;
      showToast(`保存できませんでした：${detail}`, { type: 'error' });
    }
  }

  /* ---------------- 画面上の操作 ---------------- */

  async function confirmDiscard(title = '読み取った内容を破棄しますか？') {
    return confirmDialog({
      title,
      message: '確認中の内容（まだ保存していません）は消えます。',
      confirmText: 'はい',
      cancelText: 'キャンセル',
      danger: true,
    });
  }

  root.querySelector('[data-action="close"]').addEventListener('click', async () => {
    if (state.draft && !state.saved && !(await confirmDiscard())) return;
    ctx.goBack('#/home');
  });

  els.types.addEventListener('click', (event) => {
    const button = event.target.closest('[data-type]');
    if (!button || button.dataset.type === state.type) return;
    state.type = button.dataset.type;
    els.types.querySelectorAll('[data-type]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.type === state.type)));
    els.tips.textContent = TIPS[state.type];
    if (state.ocr) {
      buildDraft(); // 読み直さずに、同じ文字から作り直す
      renderConfirm();
    }
  });

  els.file.addEventListener('change', async () => {
    const file = els.file.files?.[0];
    els.file.value = ''; // 同じ画像をもう一度選べるようにする
    await useFile(file);
  });

  els.rotate.addEventListener('click', async () => {
    if (!state.file) return;
    if (state.draft && !(await confirmDiscard('回転して読み取り直しますか？'))) return;
    state.rotation = (state.rotation + 90) % 360;
    await showPreview();
    await read();
  });

  // パソコン：画像を貼り付け（Ctrl+V）・ドラッグして入れる
  function onPaste(event) {
    if (event.target.closest?.('input, textarea')) return;
    const file = [...(event.clipboardData?.files || [])].find((f) => /^image\//.test(f.type));
    if (!file) return;
    event.preventDefault();
    useFile(file);
  }
  document.addEventListener('paste', onPaste);
  els.pick.addEventListener('dragover', (event) => {
    event.preventDefault();
    els.pick.classList.add('is-drop');
  });
  els.pick.addEventListener('dragleave', () => els.pick.classList.remove('is-drop'));
  els.pick.addEventListener('drop', (event) => {
    event.preventDefault();
    els.pick.classList.remove('is-drop');
    useFile([...(event.dataTransfer?.files || [])].find((f) => /^image\//.test(f.type)));
  });
}

function template(type) {
  return `
    <div class="tx-form text-form image-form">
      <header class="nav-bar">
        <button type="button" class="nav-btn" data-action="close">閉じる</button>
        <h1 class="nav-title">画像から入力</h1>
        <span aria-hidden="true"></span>
      </header>

      <div class="segmented image-types" data-role="types" role="group" aria-label="画像の種類">
        ${TYPES.map((t) => `<button type="button" data-type="${t.id}" aria-pressed="${t.id === type}">${t.icon} ${t.label}</button>`).join('')}
      </div>
      <p class="text-privacy">🔒 画像も読み取った文字も、保存せず、どこにも送信しません。文字の読み取りは、この端末の中で行います。読み取った内容は、確認してから保存します。</p>

      <section class="card image-pick" data-role="pick" aria-label="画像を選ぶ">
        <div class="image-preview" data-role="preview" hidden></div>
        <div class="button-row">
          <label class="btn btn-primary btn-small image-file-btn" for="img-file">📷 画像を選ぶ</label>
          <button type="button" class="btn btn-secondary btn-small" data-action="rotate" disabled>↻ 回転して読み直す</button>
        </div>
        <input id="img-file" class="visually-hidden" type="file" accept="image/*">
        <div class="image-progress" data-role="progress" hidden>
          <p data-role="progress-text" aria-live="polite"></p>
          <progress data-role="progress-bar" max="1"></progress>
        </div>
        <p class="list-caption" data-role="tips">${escapeHTML(TIPS[type])}</p>
        <p class="list-caption image-pc-note">パソコンでは、画像をここにドラッグするか、貼り付け（Ctrl+V）でも選べます。初めて読み取るときは、読み取りの部品の準備に少し時間がかかります。</p>
      </section>

      <div data-role="confirm" aria-live="polite"></div>
    </div>`;
}
