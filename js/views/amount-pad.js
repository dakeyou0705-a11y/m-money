// =============================================================
// amount-pad.js : 数字を入れるテンキー（金額は足し算もできる）
//
// ・数字の欄を押すと、スマホのキーボードの代わりに、画面の下にテンキーが出ます。
// ・「580 ＋ 320」のように入れると、金額の欄には、いつも「合計」（900）が入ります。
//   だから、保存・種類の切り替えなど、ほかの処理は今までどおり金額の欄を読むだけで動きます。
// ・途中の式は、金額の下に小さく表示するだけです（保存はしません）。
// ・パソコンでは、キーボードの数字・「＋」・Enter（完了）でも同じように使えます。
//
// 【STEP 11-4】数字を打つ欄すべてで使えるようにしました。
// ・テンキーは画面に1つだけ作り、今選んでいる欄に入れます（欄がいくつあっても、数字が別の欄に入らないように）。
// ・右下の「＋」のキーは、欄に合わせて変わります。
//     金額 … ＋（足し算）／ decimal（口数・時間）… .（小数点）／ signed（レシートの商品）… −（値引き）／ count（回数）… なし
//
// 使い方：
//   setupAmountPad(金額の欄, { form, onChange })   … 金額（足し算・カンマの自動入力）
//   setupNumberPad(数字の欄, { form, kind })       … 金額以外（kind：'decimal' ／ 'signed' ／ 'count'）
//     form：テンキーを置く場所（フォーム、または画面全体の要素）。戻り値の close() で、テンキーを閉じます。
//   syncPad(欄) … プログラムから欄の金額を書き換えたあとに呼ぶ（途中の式を消す）
//
// テンキーで入れたときも、キーボードと同じように「input」（1文字ごと）と「change」（入力の終わり）のお知らせを出します。
// =============================================================

import { showToast } from '../ui.js';
import { formatAmountInput, toHalfWidthDigits } from '../utils.js';
import { FORMATTED, setupAmountInput } from './form-common.js';

const MAX_DIGITS = 10; // 1つの金額の桁数（今までの金額の欄と同じ）
const SPACE_DELAY_MS = 400; // テンキーを閉じたあと、下の余白を消すまでの時間

/** 文字の中の数字だけを取り出す（全角も可。先頭の余分な 0 は取る） */
const digitsOf = (text, max = MAX_DIGITS) =>
  toHalfWidthDigits(text)
    .replace(/\D/g, '')
    .replace(/^0+(?=\d)/, '')
    .slice(0, max);

const normalizePlus = (text) => String(text ?? '').replace(/＋/g, '+');

/**
 * 足し算以外の計算（引き算など）の記号が入っているか。
 * そのまま数字だけを取り出すと「100-20」が「10,020」になってしまうので、入力を止める。
 */
const hasOtherSign = (text) => /^[-−－ー*＊×/／÷]$|[\d０-９]\s*[-−－ー*＊×/／÷]\s*[\d０-９]/.test(String(text ?? '').trim());

/* =============================================================
 * テンキー本体（1つの画面に1つ）
 * ============================================================= */

/** 欄の種類ごとの、右下のキー（null：キーなし） */
const SIDE_KEYS = {
  amount: { name: 'plus', label: '＋', aria: '足す' },
  decimal: { name: 'dot', label: '.', aria: '小数点' },
  signed: { name: 'minus', label: '−', aria: 'マイナスにする・プラスに戻す' },
  count: null,
};

const shared = new WeakMap(); // 置く場所 → テンキー
const fields = new WeakMap(); // 欄 → その欄の操作

function padHTML() {
  const key = (name, label, { cls = '', aria = '' } = {}) =>
    `<button type="button" class="pad-key ${cls}" data-pad="${name}" tabindex="-1"${aria ? ` aria-label="${aria}"` : ''}>${label}</button>`;
  return `
    <div class="amount-pad-keys">
      ${key('7', '7')}${key('8', '8')}${key('9', '9')}${key('back', '⌫', { cls: 'is-sub', aria: '1文字消す' })}
      ${key('4', '4')}${key('5', '5')}${key('6', '6')}${key('clear', 'C', { cls: 'is-sub', aria: '全部消す' })}
      ${key('1', '1')}${key('2', '2')}${key('3', '3')}${key('plus', '＋', { cls: 'is-plus', aria: '足す' })}
      ${key('0', '0')}${key('00', '00')}${key('done', '完了', { cls: 'is-done' })}
    </div>`;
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
  pad.innerHTML = padHTML();
  host.append(pad);
  const sideKey = pad.querySelector('.is-plus');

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
    const side = SIDE_KEYS[field.kind];
    sideKey.style.visibility = side ? '' : 'hidden';
    if (side) {
      sideKey.dataset.pad = side.name;
      sideKey.textContent = side.label;
      sideKey.setAttribute('aria-label', side.aria);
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

/* =============================================================
 * 金額の欄（足し算・カンマの自動入力）
 * ============================================================= */

export function setupAmountPad(input, { form, onChange = () => {} }) {
  // 文字数は桁数で制限する（「1,234,567,890」は13文字 → 10桁、「999,999」は7文字 → 6桁）
  const maxLength = input.maxLength > 0 ? input.maxLength : 13;
  const maxDigits = Math.min(MAX_DIGITS, maxLength - Math.floor(maxLength / 4));
  input.removeAttribute('maxlength');

  let terms = []; // 「＋」で区切った、入力の終わった金額（数字の文字）
  let current = digitsOf(input.value, maxDigits); // いま入力している金額
  const notifier = createNotifier(input, { formatted: true }); // 合計は10桁を超えることがあるので、桁をそろえる処理は通さない

  const formula = document.createElement('p');
  formula.className = 'amount-formula';
  formula.dataset.role = 'amount-formula';
  formula.hidden = true;
  const card = input.closest('.amount-input');
  if (!card) formula.classList.add('is-row');
  (card || input.closest('.form-row') || input).after(formula);

  // ---------- 計算と表示 ----------

  const isSum = () => terms.length > 0; // 足し算の途中か

  /** 欄に表示する金額（足し算の途中は合計） */
  const shownText = () => formatAmountInput(isSum() ? String([...terms, current].reduce((sum, text) => sum + Number(text || 0), 0)) : current);

  /** 合計を金額の欄に、途中の式をその下に表示する */
  function render() {
    input.value = shownText();
    if (document.activeElement === input) input.setSelectionRange(input.value.length, input.value.length);
    renderFormula();
    notifier.input();
    onChange();
    connection.reveal();
  }

  function renderFormula() {
    formula.hidden = !isSum();
    formula.textContent = isSum() ? [...terms, current].map((text) => formatAmountInput(text)).join(' ＋ ').trimEnd() : '';
    formula.scrollTop = formula.scrollHeight; // 長い式は、最後が見えるようにする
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

  function addDigits(text) {
    current = digitsOf(current + text, maxDigits);
  }

  function addPlus() {
    if (current === '') return; // 「＋」を続けて押しても、1つだけ
    terms.push(current);
    current = '';
  }

  function backspace() {
    if (current !== '') current = current.slice(0, -1);
    else if (isSum()) current = terms.pop(); // 「＋」を消して、前の金額に戻る
  }

  /** 文字をまとめて入れる（例：'320+150'） */
  function feed(text) {
    normalizePlus(text)
      .split('+')
      .forEach((part, i) => {
        if (i > 0) addPlus();
        addDigits(part);
      });
  }

  // ---------- テンキーのボタン ----------

  function press(name) {
    sync();
    // 全部選んでいるときは、数字なら入れ直し・⌫なら全部消す（パソコンで選んだとき）
    if (name !== 'plus' && document.activeElement === input && isAllSelected(input)) {
      clearAll();
      if (/^\d+$/.test(name)) addDigits(name);
    } else if (name === 'plus') addPlus();
    else if (name === 'back') backspace();
    else if (name === 'clear') clearAll();
    else addDigits(name);
    render();
  }

  // ---------- パソコンのキーボード ----------

  const tellOnlyPlus = () => showToast('計算は足し算（＋）だけ使えます', { type: 'error' });

  input.addEventListener('beforeinput', (event) => {
    if (event.isComposing || event.inputType === 'insertCompositionText') return; // 日本語入力は、確定してから
    sync();
    const text = event.data ?? event.dataTransfer?.getData('text/plain') ?? '';
    if (event.inputType.startsWith('insert') && hasOtherSign(text)) {
      event.preventDefault();
      tellOnlyPlus();
      return;
    }
    if (/^[+＋]$/.test(text) && isAllSelected(input)) {
      event.preventDefault(); // Tabキーで選んだ直後（全部選択）の「＋」で、金額を消さずに足す
      addPlus();
      render();
      return;
    }
    if (!isSum()) return; // 金額が1つだけのときは、今までどおり好きな場所を直せる
    // 足し算の途中は、欄に「合計」が出ているので、最後の金額に入れる
    if (event.inputType.startsWith('insert')) {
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

  // 日本語入力：変換中は止められないので、始める前の状態を覚えておく
  let beforeCompose = null;
  input.addEventListener('compositionstart', () => {
    beforeCompose = { terms: [...terms], current };
    if (isSum() && isAllSelected(input)) clearAll();
  });

  /** 欄の文字が変わったあと：「＋」があれば足し算にする。ここで処理したら true */
  function takeFieldText() {
    const text = normalizePlus(input.value);
    if (!text.includes('+')) return false;
    clearAll();
    feed(text);
    render();
    return true;
  }

  // （下の setupAmountInput より先に登録して、足し算のときは桁をそろえる処理に進ませない）
  input.addEventListener('input', (event) => {
    if (event.isComposing || notifier.isSending()) return;
    if (isSum()) {
      event.stopImmediatePropagation();
      render(); // 止められなかった変更（元に戻す など）は、合計の表示に戻す
    } else if (takeFieldText()) {
      event.stopImmediatePropagation();
    }
  });
  input.addEventListener('compositionend', (event) => {
    if (beforeCompose && hasOtherSign(event.data)) {
      event.stopImmediatePropagation();
      ({ terms, current } = beforeCompose); // 入力する前に戻す
      render();
      tellOnlyPlus();
    } else if (isSum()) {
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

  const connection = connect({ input, formula, kind: 'amount', press, sync, commit: notifier.commit }, form);
  return connection;
}

/* =============================================================
 * 金額以外の数字の欄（足し算はしない）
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
