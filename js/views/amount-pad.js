// =============================================================
// amount-pad.js : 数字を入れるテンキー（金額は、足し算・引き算・掛け算・割り算もできる）
//
// ・数字の欄を押すと、スマホのキーボードの代わりに、画面の下にテンキーが出ます。
// ・「580 ＋ 320」のように入れると、金額の欄には、いつも「計算の答え」（900）が入ります。
//   だから、保存・種類の切り替えなど、ほかの処理は今までどおり金額の欄を読むだけで動きます。
// ・途中の式は、金額の下に小さく表示するだけです（保存はしません）。
// ・パソコンでは、キーボードの数字・記号・Enter（完了）でも同じように使えます。
//
// 【STEP 11-4】数字を打つ欄すべてで使えるようにしました。
// ・テンキーは画面に1つだけ作り、今選んでいる欄に入れます（欄がいくつあっても、数字が別の欄に入らないように）。
// ・キーの並びは、欄に合わせて変わります。
//     amount（金額） … ＋ − × ÷ と小数点 ／ decimal（口数・時間） … 小数点
//     signed（レシートの商品） … −（値引き） ／ count（回数） … 数字だけ
//
// 【STEP 12-1】金額の欄で、引き算・掛け算・割り算もできるようにしました。
// ・掛け算・割り算を先に計算します（100 ＋ 50 × 2 ＝ 200）。1円未満は四捨五入します。
// ・答えがマイナスのときは「-200」、計算できないときは「エラー」が欄に入ります。
//   どちらも金額として読めない文字なので、画面の入力チェックで保存が止まります。
//
// 使い方：
//   setupAmountPad(金額の欄, { form, onChange })   … 金額（計算・カンマの自動入力）
//   setupNumberPad(数字の欄, { form, kind })       … 金額以外（kind：'decimal' ／ 'signed' ／ 'count'）
//     form：テンキーを置く場所（フォーム、または画面全体の要素）。戻り値の close() で、テンキーを閉じます。
//   syncPad(欄) … プログラムから欄の金額を書き換えたあとに呼ぶ（途中の式を消す）
//
// テンキーで入れたときも、キーボードと同じように「input」（1文字ごと）と「change」（入力の終わり）のお知らせを出します。
// =============================================================

import { formatAmountInput, parseAmountInput, toHalfWidthDigits } from '../utils.js';
import { FORMATTED, setupAmountInput } from './form-common.js';

const MAX_DIGITS = 10; // 1つの金額の桁数（今までの金額の欄と同じ）
const MAX_DECIMALS = 6; // 小数点より下の桁数
const MAX_ANSWER = 1e13; // これより大きい答えは「エラー」にする
const SPACE_DELAY_MS = 400; // テンキーを閉じたあと、下の余白を消すまでの時間

/** 文字の中の数字だけを取り出す（全角も可。先頭の余分な 0 は取る） */
const digitsOf = (text, max = MAX_DIGITS) =>
  toHalfWidthDigits(text)
    .replace(/\D/g, '')
    .replace(/^0+(?=\d)/, '')
    .slice(0, max);

/** 計算の記号：テンキーのボタンの名前 → 記号 */
const OPERATORS = { plus: '+', minus: '-', times: '*', divide: '/' };
const OPERATOR_LABELS = { '+': '＋', '-': '−', '*': '×', '/': '÷' };

/** 打った文字・貼り付けた文字の、記号と数字を半角にそろえる（ほかの文字は取る） */
const normalizeCalc = (text) =>
  toHalfWidthDigits(text)
    .replace(/＋/g, '+')
    .replace(/[−－ー‐–]/g, '-')
    .replace(/[×＊xXｘＸ]/g, '*')
    .replace(/[÷／・]/g, '/') // 日本語入力のまま「/」のキーを押すと「・」になる
    .replace(/[．。]/g, '.')
    .replace(/[^\d.+\-*/]/g, '');

/** 計算に使う数字の形にそろえる（小数点は1つだけ。例：'1.1.5' → '1.15'） */
function numberText(text, maxDigits) {
  const [whole, ...rest] = text.split('.');
  if (!rest.length) return digitsOf(whole, maxDigits);
  return `${digitsOf(whole, maxDigits) || '0'}.${rest.join('').slice(0, MAX_DECIMALS)}`;
}

/** 計算に使う数字の表示（例：'1980.5' → '1,980.5'） */
function numberLabel(text) {
  const [whole, decimals] = text.split('.');
  return decimals === undefined ? formatAmountInput(whole) : `${formatAmountInput(whole)}.${decimals}`;
}

/**
 * 計算する。掛け算・割り算を先に計算して、最後に1円未満を四捨五入する。
 * items … [{ text: '100', operator: '+' }, …]（operator は、その数字の後ろの記号。最後の数字は空）
 * 戻り値 … { text: 欄に入れる文字, error: 保存できない理由（なければ空） }
 */
function calculate(items) {
  let total = 0; // 足し算・引き算が終わったところまで
  let sign = 1; // 今の part を足すか（1）、引くか（-1）
  let part = Number(items[0].text); // 掛け算・割り算が続いているところ
  for (let i = 1; i < items.length; i += 1) {
    const { operator } = items[i - 1];
    const number = Number(items[i].text);
    if (operator === '*') part *= number;
    else if (operator === '/') {
      if (number === 0) return { text: 'エラー', error: '0では割れません。' };
      part /= number;
    } else {
      total += sign * part;
      sign = operator === '-' ? -1 : 1;
      part = number;
    }
  }
  total += sign * part;
  if (!(Math.abs(total) < MAX_ANSWER)) return { text: 'エラー', error: '答えが大きすぎます。' };
  // コンピューターの小数の計算には、ごく小さなずれがある（115 × 1.1 ＝ 126.50000000000001 など）。
  // 14桁にそろえて、ずれを取ってから四捨五入する
  const yen = Math.round(Number(Math.abs(total).toPrecision(14)));
  const text = formatAmountInput(String(yen));
  return total < 0 && yen > 0 ? { text: `-${text}`, error: 'マイナスは保存できません。' } : { text, error: '' };
}

/* =============================================================
 * テンキー本体（1つの画面に1つ）
 * ============================================================= */

/** 金額以外の欄の、右下のキー（null：キーなし） */
const SIDE_KEYS = {
  decimal: { name: 'dot', label: '.', aria: '小数点' },
  signed: { name: 'minus', label: '−', aria: 'マイナスにする・プラスに戻す' },
  count: null,
};

const shared = new WeakMap(); // 置く場所 → テンキー
const fields = new WeakMap(); // 欄 → その欄の操作

/** テンキーのボタン。金額の欄は計算の記号つき（5列）、ほかの欄は4列 */
function keysHTML(kind) {
  const key = (name, label, { cls = '', aria = '' } = {}) =>
    `<button type="button" class="pad-key ${cls}" data-pad="${name}" tabindex="-1"${aria ? ` aria-label="${aria}"` : ''}>${label}</button>`;
  const operator = (name, aria) => key(name, OPERATOR_LABELS[OPERATORS[name]], { cls: 'is-operator', aria });
  const back = key('back', '⌫', { cls: 'is-sub', aria: '1文字消す' });
  const clear = key('clear', 'C', { cls: 'is-sub', aria: '全部消す' });
  const done = key('done', '完了', { cls: 'is-done' });
  if (kind === 'amount') {
    return `
      ${key('7', '7')}${key('8', '8')}${key('9', '9')}${operator('divide', '割る')}${back}
      ${key('4', '4')}${key('5', '5')}${key('6', '6')}${operator('times', '掛ける')}${clear}
      ${key('1', '1')}${key('2', '2')}${key('3', '3')}${operator('minus', '引く')}${done}
      ${key('0', '0')}${key('00', '00')}${key('dot', '.', { aria: '小数点' })}${operator('plus', '足す')}`;
  }
  const side = SIDE_KEYS[kind];
  return `
      ${key('7', '7')}${key('8', '8')}${key('9', '9')}${back}
      ${key('4', '4')}${key('5', '5')}${key('6', '6')}${clear}
      ${key('1', '1')}${key('2', '2')}${key('3', '3')}${side ? key(side.name, side.label, { cls: 'is-operator', aria: side.aria }) : '<span></span>'}
      ${key('0', '0')}${key('00', '00')}${done}`;
}

/** 押した場所が、どの欄のものか（欄そのもの・その行・ラベル）。なければ null */
const inputAt = (target) => target.closest('input') || target.closest('.amount-card, .form-row, label')?.querySelector('input') || null;

/** その場所のテンキー（なければ作る） */
function padOf(host) {
  if (shared.has(host)) return shared.get(host);

  const pad = document.createElement('div');
  pad.className = 'amount-pad';
  pad.setAttribute('role', 'group');
  pad.hidden = true;
  const keys = document.createElement('div');
  keys.className = 'amount-pad-keys';
  pad.append(keys);
  host.append(pad);

  let active = null; // 今入力している欄 { input, formula, kind, press(name), commit() }
  let spaceTimer = null;

  // テンキーと入力中の欄のほかを押したら閉じる（開いている間だけ、画面全体で見る）
  // ・開くときに画面が動くと、離した場所が欄からずれることがあるので、押し始めた場所でも判断する
  // ・押したボタンの処理より先に閉じて、入力した内容を確定する
  let pressed = null; // 押し始めた場所（テンキー、または欄）
  const placeOf = (target) => (pad.contains(target) ? pad : inputAt(target));
  const onPointerDown = (event) => {
    pressed = placeOf(event.target);
  };
  const onClick = (event) => {
    const inside = [pressed, placeOf(event.target)].some((place) => place === pad || place === active.input);
    pressed = null;
    if (!host.isConnected) watchOutside(false); // 画面が切り替わっていた
    else if (!inside) close(active);
  };
  function watchOutside(on) {
    const method = on ? 'addEventListener' : 'removeEventListener';
    document[method]('pointerdown', onPointerDown, true);
    document[method]('click', onClick, true);
  }

  function open(field) {
    if (!pad.hidden && active === field) return;
    clearTimeout(spaceTimer);
    active = field;
    pressed = field.input;
    watchOutside(true);
    // （目印は、ほかの画面の data-kind と重ならない名前にする。同じ名前だと、画面側が「種類の切り替え」と間違える）
    if (keys.dataset.padKind !== field.kind) {
      keys.dataset.padKind = field.kind;
      keys.innerHTML = keysHTML(field.kind);
    }
    pad.setAttribute('aria-label', field.kind === 'amount' ? '金額のテンキー' : '数字のテンキー');
    pad.hidden = false;
    host.classList.add('has-amount-pad'); // 下のほうの項目も、テンキーの上まで動かせるように余白を作る
    reveal(field);
  }

  /** 入力中の欄と途中の式が、テンキーに隠れないように画面を動かす */
  function reveal(field) {
    if (pad.hidden || active !== field) return;
    const bottom = Math.max(field.input.getBoundingClientRect().bottom + 24, field.formula && !field.formula.hidden ? field.formula.getBoundingClientRect().bottom + 6 : 0);
    const hiddenBy = bottom - (window.innerHeight - pad.offsetHeight);
    if (hiddenBy > 0) window.scrollBy(0, hiddenBy);
  }

  /** field：閉じる欄（ほかの欄で使っているテンキーは閉じない） */
  function close(field, { keepFocus = false } = {}) {
    if (!pad.hidden && active === field) {
      pad.hidden = true;
      watchOutside(false);
      // 余白をすぐ消すと画面が動いて、押したボタンがずれることがあるので、少し待つ
      spaceTimer = setTimeout(() => host.classList.remove('has-amount-pad'), SPACE_DELAY_MS);
    }
    field.commit();
    if (!keepFocus && document.activeElement === field.input) field.input.blur();
  }

  // 押しても、入力中の欄を選んだままにする
  pad.addEventListener('mousedown', (event) => event.preventDefault());

  pad.addEventListener('click', (event) => {
    const name = event.target.closest('[data-pad]')?.dataset.pad;
    if (!name || !active) return;
    if (name === 'done' || !active.input.isConnected) close(active);
    else active.press(name);
  });

  const result = { element: pad, open, close, reveal };
  shared.set(host, result);
  return result;
}

/** 欄とテンキーをつなぐ（どの種類の欄でも同じ部分） */
function connect(field, host) {
  const { input } = field;
  const pad = padOf(host);
  fields.set(input, field);
  input.setAttribute('inputmode', 'none'); // スマホのキーボードは出さない（代わりにテンキーを使う）

  const open = () => {
    field.sync();
    pad.open(field);
  };
  const close = (options) => pad.close(field, options);

  input.addEventListener('keydown', (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) close({ keepFocus: true });
    else if (event.key === 'Escape') close({ keepFocus: true });
  });
  // スマホ：欄を選んだら開く ／ パソコン：画面を開いたときの自動の選択では開かず、欄を押したときに開く
  input.addEventListener('focus', () => {
    if (window.matchMedia('(pointer: coarse)').matches) open();
  });
  input.addEventListener('click', open);
  // ほかの場所を押した・Tabキーで移ったときは閉じる
  input.addEventListener('focusout', (event) => {
    if (!pad.element.contains(event.relatedTarget)) close({ keepFocus: true });
  });

  return { close: () => close(), reveal: () => pad.reveal(field) };
}

/** テンキーで変えた内容を、キーボードで入力したときと同じお知らせ（input・change）で伝える部品 */
function createNotifier(input, { formatted = false } = {}) {
  let sending = false; // このファイルが出したお知らせの途中か
  let changed = false; // まだ change を伝えていない変更があるか
  return {
    isSending: () => sending,
    input() {
      changed = true;
      sending = true;
      input.dispatchEvent(new CustomEvent('input', { bubbles: true, detail: formatted ? FORMATTED : '' }));
      sending = false;
    },
    commit() {
      if (!changed) return;
      changed = false;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    },
  };
}

const isAllSelected = (input) => input.value !== '' && input.selectionStart === 0 && input.selectionEnd === input.value.length;

/** プログラムから欄の内容を書き換えたあとに呼ぶ（テンキーが覚えている内容をそろえて、途中の式を消す） */
export function syncPad(input) {
  fields.get(input)?.sync();
}

/** 計算の答えが保存できないとき（マイナス・0で割った など）の理由。なければ空 */
export const amountPadError = (input) => fields.get(input)?.error() || '';

/* =============================================================
 * 金額の欄（計算・カンマの自動入力）
 * ============================================================= */

export function setupAmountPad(input, { form, onChange = () => {} }) {
  // 文字数は桁数で制限する（「1,234,567,890」は13文字 → 10桁、「999,999」は7文字 → 6桁）
  const maxLength = input.maxLength > 0 ? input.maxLength : 13;
  const maxDigits = Math.min(MAX_DIGITS, maxLength - Math.floor(maxLength / 4));
  input.removeAttribute('maxlength');

  // 別の画面から引き継いだ内容が、金額として読めないとき（マイナスの答えなど）は、空欄から始める
  if (Number.isNaN(parseAmountInput(input.value))) input.value = '';

  let terms = []; // 入力の終わった数字と、その後ろの記号 [{ text: '100', operator: '+' }, …]
  let current = digitsOf(input.value, maxDigits); // いま入力している数字（小数点を含むことがある）
  let finished = false; // 「完了」などで閉じて、まだ何も押していないか
  const notifier = createNotifier(input, { formatted: true }); // 答えは10桁を超えることがあるので、桁をそろえる処理は通さない

  const formula = document.createElement('p');
  formula.className = 'amount-formula';
  formula.dataset.role = 'amount-formula';
  formula.hidden = true;
  const formulaText = document.createElement('span');
  formulaText.className = 'amount-formula-text';
  const formulaError = document.createElement('span');
  formulaError.className = 'amount-formula-error';
  formulaError.setAttribute('role', 'status');
  formula.append(formulaText, formulaError);
  const card = input.closest('.amount-input');
  if (!card) formula.classList.add('is-row');
  (card || input.closest('.form-row, .pattern-line') || input).after(formula);

  // ---------- 計算と表示 ----------

  const isCalc = () => terms.length > 0 || current.includes('.'); // 計算の途中か

  /** 今の答え（「100 ＋」のように記号で終わっているときは、その前までの答え） */
  const answer = () => calculate(current === '' ? terms : [...terms, { text: current, operator: '' }]);

  const error = () => (isCalc() ? answer().error : '');

  /** 欄に表示する金額（計算の途中は答え） */
  const shownText = () => (isCalc() ? answer().text : formatAmountInput(current));

  /** 答えを金額の欄に、途中の式をその下に表示する */
  function render() {
    input.value = shownText();
    if (document.activeElement === input) input.setSelectionRange(input.value.length, input.value.length);
    renderFormula();
    notifier.input();
    onChange();
    connection.reveal();
  }

  function renderFormula() {
    formula.hidden = !isCalc();
    formulaText.textContent = isCalc() ? [...terms.map((t) => `${numberLabel(t.text)} ${OPERATOR_LABELS[t.operator]}`), numberLabel(current)].join(' ').trim() : '';
    formulaError.textContent = error() ? `⚠️ ${error()}` : '';
    formulaText.scrollTop = formulaText.scrollHeight; // 長い式は、最後が見えるようにする
  }

  /** プログラムから欄の金額が書き換えられていたら、その金額から始める */
  function sync() {
    if (input.value === shownText()) return;
    terms = [];
    current = digitsOf(input.value, maxDigits);
    renderFormula();
  }

  function clearAll() {
    terms = [];
    current = '';
  }

  /** 数字・小数点を、今の数字の後ろに足す */
  function addDigits(text) {
    current = numberText(current + text, maxDigits);
    finished = false;
  }

  function addOperator(operator) {
    // 閉じたあとの × ÷ は、欄に出ている答えに続けて計算する（100 ＋ 50 で完了 → × 2 ＝ 300）
    if (finished && isCalc() && !error() && '*/'.includes(operator)) {
      current = digitsOf(answer().text, Infinity);
      terms = [];
    }
    finished = false;
    if (current !== '') {
      terms.push({ text: current, operator });
      current = '';
    } else if (terms.length) terms[terms.length - 1].operator = operator; // 記号を続けて押したら、後の記号にする
  }

  function backspace() {
    finished = false;
    if (current !== '') current = current.slice(0, -1);
    else if (terms.length) current = terms.pop().text; // 記号を消して、前の数字に戻る
  }

  /** 文字をまとめて入れる（例：'320+150*2'） */
  function feed(text) {
    for (const part of normalizeCalc(text).match(/[\d.]+|[+\-*/]/g) || []) {
      if (/[\d.]/.test(part)) addDigits(part);
      else addOperator(part);
    }
  }

  // ---------- テンキーのボタン ----------

  function press(name) {
    sync();
    // 全部選んでいるときは、数字なら入れ直し・⌫なら全部消す（パソコンで選んだとき。記号なら、今の金額に続けて計算する）
    if (!OPERATORS[name] && document.activeElement === input && isAllSelected(input)) {
      clearAll();
      if (name === 'back') name = 'clear';
    }
    if (OPERATORS[name]) addOperator(OPERATORS[name]);
    else if (name === 'back') backspace();
    else if (name === 'clear') clearAll();
    else addDigits(name === 'dot' ? '.' : name);
    render();
  }

  // ---------- パソコンのキーボード ----------

  input.addEventListener('beforeinput', (event) => {
    if (event.isComposing || event.inputType === 'insertCompositionText') return; // 日本語入力は、確定してから
    sync();
    const text = event.data ?? event.dataTransfer?.getData('text/plain') ?? '';
    const inserting = event.inputType.startsWith('insert');
    if (inserting && /^[+\-*/]$/.test(normalizeCalc(text)) && isAllSelected(input)) {
      event.preventDefault(); // Tabキーで選んだ直後（全部選択）の記号で、金額を消さずに計算を始める
      addOperator(normalizeCalc(text));
      render();
      return;
    }
    if (!isCalc()) return; // 金額が1つだけのときは、今までどおり好きな場所を直せる
    // 計算の途中は、欄に「答え」が出ているので、最後の数字に入れる
    if (inserting) {
      event.preventDefault();
      if (isAllSelected(input)) clearAll();
      feed(text);
      render();
    } else if (event.inputType.startsWith('delete')) {
      event.preventDefault();
      if (isAllSelected(input)) clearAll();
      else if (event.inputType === 'deleteContentBackward') backspace();
      else return;
      render();
    }
  });

  // 日本語入力：計算の途中で全部選んでから打ち始めたら、入れ直す
  input.addEventListener('compositionstart', () => {
    if (isCalc() && isAllSelected(input)) clearAll();
  });

  /** 欄の文字が変わったあと：記号か小数点があれば計算にする。ここで処理したら true */
  function takeFieldText() {
    const text = normalizeCalc(input.value);
    if (!/[+\-*/.]/.test(text)) return false;
    clearAll();
    feed(text);
    render();
    return true;
  }

  // （下の setupAmountInput より先に登録して、計算のときは桁をそろえる処理に進ませない）
  input.addEventListener('input', (event) => {
    if (event.isComposing || notifier.isSending()) return;
    if (isCalc()) {
      event.stopImmediatePropagation();
      render(); // 止められなかった変更（元に戻す など）は、答えの表示に戻す
    } else if (takeFieldText()) {
      event.stopImmediatePropagation();
    }
  });
  input.addEventListener('compositionend', (event) => {
    if (isCalc()) {
      event.stopImmediatePropagation();
      feed(event.data);
      render();
    } else if (takeFieldText()) {
      event.stopImmediatePropagation();
    }
  });

  // 金額が1つだけのとき：今までと同じ、カンマの自動入力
  setupAmountInput(input, () => {
    current = digitsOf(input.value, maxDigits);
    if (input.value !== shownText()) input.value = shownText(); // 桁数の上限を超えた分は入れない
    renderFormula();
    onChange();
  });

  const commit = () => {
    finished = true;
    notifier.commit();
  };
  const connection = connect({ input, formula, kind: 'amount', press, sync, error, commit }, form);
  return connection;
}

/* =============================================================
 * 金額以外の数字の欄（計算はしない）
 * ============================================================= */

/** キーを押したあとの文字（入れられないときは、今の文字のまま） */
const NEXT_TEXT = {
  // 口数・時間：小数点は1つだけ
  decimal(text, key) {
    if (key === 'dot') return text.includes('.') ? text : `${text || '0'}.`;
    return (text + key).replace(/^0+(?=\d)/, '');
  },
  // 回数など：数字だけ
  count: (text, key) => (text + key).replace(/\D/g, '').replace(/^0+(?=\d)/, ''),
  // レシートの商品：「−」を押すたびに、マイナス（値引き）とプラスを切り替える
  signed(text, key) {
    const minus = /^[-−－]/.test(text);
    const digits = digitsOf(key === 'minus' ? text : text + key);
    return `${(key === 'minus' ? !minus : minus) ? '-' : ''}${formatAmountInput(digits)}`;
  },
};

export function setupNumberPad(input, { form, kind }) {
  const maxLength = input.maxLength > 0 ? input.maxLength : 20;
  const notifier = createNotifier(input);

  function press(name) {
    const base = document.activeElement === input && isAllSelected(input) && name !== 'minus' ? '' : input.value; // 全部選んでいるときは入れ直す
    let next;
    if (name === 'clear') next = '';
    else if (name === 'back') next = kind === 'signed' ? NEXT_TEXT.signed(base.slice(0, -1), '') : base.slice(0, -1);
    else next = NEXT_TEXT[kind](base, name);
    if (next.length > maxLength) return;
    input.value = next;
    if (document.activeElement === input) input.setSelectionRange(next.length, next.length);
    notifier.input();
  }

  return connect({ input, kind, press, sync: () => {}, commit: notifier.commit }, form);
}
