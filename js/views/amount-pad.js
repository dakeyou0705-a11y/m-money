// =============================================================
// amount-pad.js : 支出・収入の金額を入れる、足し算のできるテンキー
//
// ・金額の欄を押すと、スマホのキーボードの代わりに、画面の下にテンキーが出ます。
// ・「580 ＋ 320」のように入れると、金額の欄には、いつも「合計」（900）が入ります。
//   だから、保存・種類の切り替えなど、ほかの処理は今までどおり金額の欄を読むだけで動きます。
// ・途中の式は、金額の下に小さく表示するだけです（保存はしません）。
// ・パソコンでは、キーボードの数字・「＋」・Enter（完了）でも同じように使えます。
//
// 使い方：setupAmountPad(金額の欄, { form, onChange })
//   戻り値の close() で、テンキーを閉じます。
// =============================================================

import { showToast } from '../ui.js';
import { formatAmountInput, toHalfWidthDigits } from '../utils.js';
import { setupAmountInput } from './form-common.js';

const MAX_DIGITS = 10; // 1つの金額の桁数（今までの金額の欄と同じ）
const SPACE_DELAY_MS = 400; // テンキーを閉じたあと、下の余白を消すまでの時間

/** 文字の中の数字だけを取り出す（全角も可。先頭の余分な 0 は取る） */
const digitsOf = (text) =>
  toHalfWidthDigits(text)
    .replace(/\D/g, '')
    .replace(/^0+(?=\d)/, '')
    .slice(0, MAX_DIGITS);

const normalizePlus = (text) => String(text ?? '').replace(/＋/g, '+');

/**
 * 足し算以外の計算（引き算など）の記号が入っているか。
 * そのまま数字だけを取り出すと「100-20」が「10,020」になってしまうので、入力を止める。
 */
const hasOtherSign = (text) => /^[-−－ー*＊×/／÷]$|[\d０-９]\s*[-−－ー*＊×/／÷]\s*[\d０-９]/.test(String(text ?? '').trim());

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

export function setupAmountPad(input, { form, onChange = () => {} }) {
  let terms = []; // 「＋」で区切った、入力の終わった金額（数字の文字）
  let current = digitsOf(input.value); // いま入力している金額

  // スマホのキーボードは出さない（代わりにテンキーを使う）。文字数は桁数で制限する
  input.setAttribute('inputmode', 'none');
  input.removeAttribute('maxlength');

  const formula = document.createElement('p');
  formula.className = 'amount-formula';
  formula.dataset.role = 'amount-formula';
  formula.hidden = true;
  input.closest('.amount-input').after(formula);

  const pad = document.createElement('div');
  pad.className = 'amount-pad';
  pad.setAttribute('role', 'group');
  pad.setAttribute('aria-label', '金額のテンキー');
  pad.hidden = true;
  pad.innerHTML = padHTML();
  form.append(pad);

  // ---------- 計算と表示 ----------

  const isSum = () => terms.length > 0; // 足し算の途中か
  const isAllSelected = () => input.value !== '' && input.selectionStart === 0 && input.selectionEnd === input.value.length;

  /** 合計を金額の欄に、途中の式をその下に表示する */
  function render() {
    if (isSum()) {
      const total = [...terms, current].reduce((sum, text) => sum + Number(text || 0), 0);
      input.value = formatAmountInput(String(total));
    } else {
      input.value = formatAmountInput(current);
    }
    if (document.activeElement === input) input.setSelectionRange(input.value.length, input.value.length);
    renderFormula();
    onChange();
  }

  function renderFormula() {
    formula.hidden = !isSum();
    formula.textContent = isSum() ? [...terms, current].map((text) => formatAmountInput(text)).join(' ＋ ').trimEnd() : '';
    formula.scrollTop = formula.scrollHeight; // 長い式は、最後が見えるようにする
  }

  function clearAll() {
    terms = [];
    current = '';
  }

  function addDigits(text) {
    current = digitsOf(current + text);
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

  // 押しても金額の欄を選んだままにする
  pad.addEventListener('mousedown', (event) => event.preventDefault());

  pad.addEventListener('click', (event) => {
    const name = event.target.closest('[data-pad]')?.dataset.pad;
    if (!name) return;
    if (name === 'done') {
      close();
      return;
    }
    // 全部選んでいるときは、数字なら入れ直し・⌫なら全部消す（パソコンで選んだとき）
    if (name !== 'plus' && document.activeElement === input && isAllSelected()) {
      clearAll();
      if (/^\d+$/.test(name)) addDigits(name);
    } else if (name === 'plus') addPlus();
    else if (name === 'back') backspace();
    else if (name === 'clear') clearAll();
    else addDigits(name);
    render();
  });

  // ---------- パソコンのキーボード ----------

  const tellOnlyPlus = () => showToast('計算は足し算（＋）だけ使えます', { type: 'error' });

  input.addEventListener('beforeinput', (event) => {
    if (event.isComposing || event.inputType === 'insertCompositionText') return; // 日本語入力は、確定してから
    const text = event.data ?? event.dataTransfer?.getData('text/plain') ?? '';
    if (event.inputType.startsWith('insert') && hasOtherSign(text)) {
      event.preventDefault();
      tellOnlyPlus();
      return;
    }
    if (/^[+＋]$/.test(text) && isAllSelected()) {
      event.preventDefault(); // Tabキーで選んだ直後（全部選択）の「＋」で、金額を消さずに足す
      addPlus();
      render();
      return;
    }
    if (!isSum()) return; // 金額が1つだけのときは、今までどおり好きな場所を直せる
    // 足し算の途中は、欄に「合計」が出ているので、最後の金額に入れる
    if (event.inputType.startsWith('insert')) {
      event.preventDefault();
      if (isAllSelected()) clearAll();
      feed(text);
      render();
    } else if (event.inputType.startsWith('delete')) {
      event.preventDefault();
      if (isAllSelected()) clearAll();
      else if (event.inputType === 'deleteContentBackward') backspace();
      else return;
      render();
    }
  });

  // 日本語入力：変換中は止められないので、始める前の状態を覚えておく
  let beforeCompose = null;
  input.addEventListener('compositionstart', () => {
    beforeCompose = { terms: [...terms], current };
    if (isSum() && isAllSelected()) clearAll();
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
    if (event.isComposing) return;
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
    current = digitsOf(input.value);
    renderFormula();
    onChange();
  });

  input.addEventListener('keydown', (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) close({ keepFocus: true });
    else if (event.key === 'Escape') close({ keepFocus: true });
  });

  // ---------- 開く・閉じる ----------

  let spaceTimer = null;

  function open() {
    if (!pad.hidden) return;
    clearTimeout(spaceTimer);
    pad.hidden = false;
    form.classList.add('has-amount-pad'); // 下のほうの項目も、テンキーの上まで動かせるように余白を作る
    const hiddenBy = input.getBoundingClientRect().bottom + 24 - (window.innerHeight - pad.offsetHeight);
    if (hiddenBy > 0) window.scrollBy(0, hiddenBy);
  }

  function close({ keepFocus = false } = {}) {
    if (!pad.hidden) {
      pad.hidden = true;
      // 余白をすぐ消すと画面が動いて、押したボタンがずれることがあるので、少し待つ
      spaceTimer = setTimeout(() => form.classList.remove('has-amount-pad'), SPACE_DELAY_MS);
    }
    if (!keepFocus && document.activeElement === input) input.blur();
  }

  // スマホ：欄を選んだら開く ／ パソコン：画面を開いたときの自動の選択では開かず、欄を押したときに開く
  input.addEventListener('focus', () => {
    if (window.matchMedia('(pointer: coarse)').matches) open();
  });
  input.addEventListener('click', open);
  // ほかの場所を押した・Tabキーで移ったときは閉じる
  input.addEventListener('focusout', (event) => {
    if (!pad.contains(event.relatedTarget)) close({ keepFocus: true });
  });
  // （開くときに画面が動くと、離した場所が金額の欄からずれることがあるので、押し始めた場所で決める）
  const isAmountArea = (target) => pad.contains(target) || Boolean(target.closest('.amount-card'));
  let pressedAmountArea = false;
  form.addEventListener('pointerdown', (event) => {
    pressedAmountArea = isAmountArea(event.target);
  });
  form.addEventListener('click', (event) => {
    if (pad.hidden || pressedAmountArea || isAmountArea(event.target)) return;
    close();
  });

  return { close };
}
