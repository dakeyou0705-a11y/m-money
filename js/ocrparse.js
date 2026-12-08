// =============================================================
// ocrparse.js : 画像から読み取った文字から、レシート・銀行・証券の項目を取り出す【STEP 7-2】
//
// 読み取った文字には読み間違いがあるので、ここで取り出した内容は「下書き」です。
// 必ず確認画面に出して、ユーザーが直してから保存します（ここでは何も保存しません）。
//
//   parseReceipt(text)    → { store, date, total, items: [{ name, amount, categoryId, subcategoryId }], paymentMethod, ... }
//   parseBankScreen(text) → { institution, accountId, balance, date, rows: [{ date, name, amount, sign, transferLike }] }
//   parseSecurities(text) → { institution, date, products: [{ name, holdingId, valuation, gain }] }
//
// カテゴリーは、STEP 5・6 と同じ共通の分類ルール（分類辞書 → カテゴリー名 → よく使う言葉）で決めます。
// =============================================================

import { getAccounts, getHoldings } from './assets.js';
import { getActiveCards } from './cards.js';
import { normalizeName } from './dictionary.js';
import { resolveCategory } from './textinput.js';
import { MAX_AMOUNT, isValidDateString, todayString } from './utils.js';

const pad2 = (n) => String(n).padStart(2, '0');
// カタカナと形が似ている漢字（カタカナの隣にあるときだけ直す）
const KATAKANA_LOOKALIKE = { 力: 'カ', 口: 'ロ', 工: 'エ', 二: 'ニ', 卜: 'ト', 夕: 'タ' };
const JP = '\\u3041-\\u30ff\\u3400-\\u9fff々〆';

/* =============================================================
 * 文字をそろえる
 * ============================================================= */

/**
 * 読み取った文字を、取り出しやすい形にそろえる（1行ずつの配列）
 * ・全角英数字 → 半角（NFKC）
 * ・「¥」が「\」「Y」と読まれたものを「¥」に戻す
 * ・1文字ずつ空白が入った日本語（読み取りのくせ）の空白を消す（2つ以上の空白は、列の区切りとして残す）
 * ・カタカナの隣で、形の似た漢字と読み間違えた文字を直す（「力ード」→「カード」、「スーパ一」→「スーパー」）
 */
export function cleanOcrText(raw) {
  return String(raw ?? '')
    .normalize('NFKC')
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/\\(?=\s*\d)/g, '¥')
        .replace(/(^|\s)[Yy](?=\d{2,}|\d{1,3}[,.]\d{3})/g, '$1¥') // 「¥」が「Y」と読まれたもの（行の始め・空白の後の「Y398」）
        .replace(/[‐‑‒–—―−]/g, '-')
        .replace(/(?<=[ァ-ヿ])[力口工二卜夕](?![座])|[力口工二卜夕](?=[ァ-ヿ)])/g, (c) => KATAKANA_LOOKALIKE[c])
        .replace(/(?<=[ァ-ヿ])一/g, 'ー')
        .replace(/[_|]+(?=\s*[-+▲△¥]?\s*\d)/g, ' ') // 金額の前の「_」「|」（線や枠の読み間違い）
        // 「フ ァ ミ リ ー」のように1文字ずつ空白が入った行だけ、日本語の文字の間の空白を消す
        .replace(new RegExp(`(?:[${JP}] ){3,}[${JP}]`, 'g'), (run) => run.replace(/ /g, ''))
        .replace(/(\d)\s+(?=[,.]\d{3}(?!\d))/g, '$1') // 「1 ,000」→「1,000」
        .replace(/(\d)[.,]{2,}(?=\d{3}(?!\d))/g, '$1,') // 「185.,200」→「185,200」
        .replace(/([,.])\s+(?=\d{3}(?!\d))/g, '$1')
        .replace(/[ \t]{2,}/g, '  ')
        .trim(),
    )
    .filter(Boolean);
}

/* =============================================================
 * 金額・日付
 * ============================================================= */

// 金額の候補（日付・時刻・数量・単価・電話番号などの数字は除く）
const AMOUNT_RE =
  /(?<![\d/:@×*#.,]|[xX]\s?)([-+▲△]\s*)?(¥\s*)?(\d{1,3}(?:[,.]\d{3})+|\d+)(?![\d/:]|[.,]\d|\s*(?:[年月日時分秒%個点コ本枚号番階口株歳件]|ml|mL|ML|kg|g\b|cm|mm|l\b|L\b|-\d))(\s*円)?/g;

/**
 * 1行の中の金額（左から順）
 * 戻り値：[{ value（−なら負）, marked（¥・円が付いているか）, index, end }]
 */
export function amountsIn(line) {
  const out = [];
  for (const m of line.matchAll(AMOUNT_RE)) {
    const value = Number(m[3].replace(/[,.]/g, ''));
    if (!Number.isFinite(value) || value > MAX_AMOUNT) continue;
    const negative = Boolean(m[1]) && /[-▲△]/.test(m[1]);
    out.push({ value: negative ? -value : value, marked: Boolean(m[2] || m[4]), signed: Boolean(m[1]), index: m.index, end: m.index + m[0].length });
  }
  return out;
}

const toDate = (y, m, d) => {
  const s = `${y}-${pad2(m)}-${pad2(d)}`;
  return isValidDateString(s) ? s : null;
};

const FULL_DATE_RES = [
  // 2026年12月5日・2026/12/05・2026-12-05・2026.12.05
  { re: /(20\d{2})\s*[年/\-.]\s*(\d{1,2})\s*[月/\-.]\s*(\d{1,2})(?!\d)/, ymd: (m) => [Number(m[1]), Number(m[2]), Number(m[3])] },
  // 令和8年12月5日・R8.12.5
  { re: /(?:令和|R)\s*(\d{1,2}|元)\s*[年/.]\s*(\d{1,2})\s*[月/.]\s*(\d{1,2})(?!\d)/, ymd: (m) => [2018 + (m[1] === '元' ? 1 : Number(m[1])), Number(m[2]), Number(m[3])] },
  // 26/12/05（年が2けた）
  { re: /(?<![\d/.])(\d{2})\s*[/.]\s*(\d{1,2})\s*[/.]\s*(\d{1,2})(?![\d/.])/, ymd: (m) => [2000 + Number(m[1]), Number(m[2]), Number(m[3])] },
];

// 入出金の行の始めの日付で、区切りの「/」が「1」「7」とも読まれたもの（2026/12/706 → 2026/12/06）
const LOOSE_ROW_DATE_RE = /^(20\d{2})\s*[/.\-]\s*(\d{1,2})\s*[/.\-]\s*[17](\d{2})(?!\d)/;

/** 年まで書かれた日付（見つからなければ null） */
export function fullDateIn(line) {
  for (const { re, ymd } of FULL_DATE_RES) {
    const m = line.match(re);
    if (!m) continue;
    const date = toDate(...ymd(m));
    if (date) return { date, index: m.index, end: m.index + m[0].length };
  }
  return null;
}

// 月日だけの日付（12/05・12月5日・12.05）
const MONTH_DAY_RE = /(?<![\d/.])(\d{1,2})\s*(?:月\s*(\d{1,2})\s*日|[/.]\s*(\d{1,2})(?![\d/.]))/;

/** 月日だけの日付 → 基準日（asOf）以前でいちばん近い年の日付 */
function monthDayIn(line, asOf) {
  const m = line.match(MONTH_DAY_RE);
  if (!m) return null;
  const month = Number(m[1]);
  const day = Number(m[2] || m[3]);
  const year = Number(asOf.slice(0, 4));
  let date = toDate(year, month, day);
  if (date && date > asOf) date = toDate(year - 1, month, day);
  return date ? { date, index: m.index, end: m.index + m[0].length } : null;
}

/** 名前の欄から、余分な記号・印を取り除く */
const cleanName = (text) =>
  String(text ?? '')
    .replace(/[¥*＊※#_|]+/g, ' ')
    .replace(/(?:^|\s)(?:軽|外|内|非)(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-:・.]+|[\s\-:・.]+$/g, '')
    .trim();

/* =============================================================
 * レシート
 * ============================================================= */

const TOTAL_RE = /(?:^|[^小])(?:合\s*計|お\s*会\s*計|総合計|お買上げ?計|お買い上げ計|ご請求額|お支払(?:い)?金額|税込合計|合計金額)/;
const SUBTOTAL_RE = /小\s*計/;
const TAX_RE = /消費税|内税|外税|税等|税額|税率|対象|\(内|課税|非課税/;
const PAY_LINE_RE = /お預り|お預かり|預り|預かり|お釣り?|おつり|釣銭|現金|クレジット|カード|支払|お支払|ポイント(?!利用)|電子マネー|paypay|ペイペイ|残高|交通系|suica|nanaco|waon|edy|quicpay|\biD\b|決済|ご利用|承認|会員/i;
const DISCOUNT_RE = /値引|割引|クーポン|ポイント利用|まとめ買い|セール引/;
const SKIP_RE = /領収|レシート|いらっしゃいませ|ありがとう|tel|電話|〒|登録番号|責\s*no|レジ|no\.|取引|伝票|担当|点数|個数|お客様|またのご来店|営業時間|返品|交換/i;
const ADDRESS_RE = /[都道府県].{0,6}[市区町村郡]|[市区町村].{0,8}\d+-\d+|丁目|番地/;

// 支払方法（PayPay → デビット → クレジット → 電子マネー → 現金 の順に調べる）
const RECEIPT_METHODS = [
  { id: 'paypay', re: /paypay|ペイペイ/i },
  { id: 'debit', re: /デビット/ },
  { id: 'credit', re: /クレジット|クレカ|visa|master|mastercard|jcb|amex|アメックス|american express|ダイナース|diners|カード払|\biD\b|quicpay|クイックペイ/i },
  { id: 'emoney', re: /電子マネー|交通系|suica|スイカ|pasmo|パスモ|icoca|nanaco|ナナコ|waon|ワオン|edy|エディ/i },
  { id: 'cash', re: /現金|お預り|お預かり|預り|お釣り?|おつり|釣銭/ },
];

/** 店舗名・商品名からカテゴリーを決める（商品のルール → 店舗のルール → よく使う言葉） */
export function categoryForItem(name, store) {
  return resolveCategory('expense', { store, item: name, text: name }) || resolveCategory('expense', { store: '', item: '', text: store });
}

/** 店舗名だけからカテゴリーを決める */
export function categoryForStore(store) {
  return store ? resolveCategory('expense', { store, item: '', text: store }) : null;
}

/** レシートの文字から、店舗・日付・商品・合計・支払方法を取り出す */
export function parseReceipt(text, { today = todayString() } = {}) {
  const lines = cleanOcrText(text);
  const result = { store: '', date: null, total: null, items: [], paymentMethod: null, cardId: null, notes: [] };

  // 日付（最初に見つかったもの。今日より先の日付は読み間違いとして使わない）
  for (const line of lines) {
    const found = fullDateIn(line);
    if (found && found.date <= today) {
      result.date = found.date;
      break;
    }
  }

  // 合計（「合計」の行のいちばん右の金額。いくつかあれば最後の「合計」）
  let totalIndex = -1;
  lines.forEach((line, i) => {
    if (!TOTAL_RE.test(line) || TAX_RE.test(line)) return;
    const amounts = amountsIn(line).filter((a) => a.value > 0);
    if (!amounts.length) return;
    result.total = amounts[amounts.length - 1].value;
    totalIndex = i;
  });
  const subtotalIndex = lines.findIndex((line) => SUBTOTAL_RE.test(line) && amountsIn(line).length);
  const itemsEnd = [subtotalIndex, totalIndex].filter((i) => i >= 0).reduce((a, b) => Math.min(a, b), lines.length);

  // 店舗名（上から5行の中で、金額・日付・住所・電話番号などがない、最初の行）
  for (const line of lines.slice(0, 5)) {
    if (amountsIn(line).some((a) => a.marked) || fullDateIn(line) || SKIP_RE.test(line) || ADDRESS_RE.test(line)) continue;
    const name = cleanName(line);
    if (name.length >= 2 && name.length <= 40 && /[A-Za-zぁ-ヿ㐀-鿿]/.test(name)) {
      result.store = name;
      break;
    }
  }

  // 商品（合計・小計より上の、右に金額がある行）
  lines.slice(0, itemsEnd).forEach((line) => {
    if (line === result.store || SKIP_RE.test(line) || TAX_RE.test(line) || PAY_LINE_RE.test(line) || ADDRESS_RE.test(line)) return;
    if (fullDateIn(line)) return;
    const amounts = amountsIn(line);
    if (!amounts.length) return;
    const price = amounts[amounts.length - 1];
    const name = cleanName(line.slice(0, price.index));
    if (!name || !/[A-Za-zぁ-ヿ㐀-鿿]/.test(name)) return;
    if (!price.marked && !/\s{2}/.test(line.slice(0, price.index + 1)) && amounts.length === 1 && price.value < 10) return;
    let amount = price.value;
    if (DISCOUNT_RE.test(name) && amount > 0) amount = -amount; // 値引き・割引は、マイナスの行
    if (amount === 0) return;
    result.items.push({ name: name.slice(0, 100), amount });
  });

  // 合計が読めなかったときは、商品の合計を使わず「要確認」にする（読み間違いのまま保存しないため）
  // 支払方法
  const allText = lines.join('\n');
  const method = RECEIPT_METHODS.find((m) => m.re.test(allText));
  result.paymentMethod = method ? method.id : null;
  if (result.paymentMethod === 'credit') {
    const cards = getActiveCards();
    const folded = normalizeName(allText);
    result.cardId = cards.find((c) => normalizeName(c.name).length >= 2 && folded.includes(normalizeName(c.name)))?.id || null;
  }

  // カテゴリー（商品ごと）
  result.items = result.items.map((item) => {
    const c = categoryForItem(item.name, result.store);
    return { ...item, categoryId: c?.categoryId || null, subcategoryId: c?.subcategoryId || null };
  });
  return result;
}

/* =============================================================
 * 銀行アプリの画面
 * ============================================================= */

const BALANCE_RE = /残\s*高|現在高|お預り金額|預金額/;
const BALANCE_SKIP_RE = /前回|前月|引出可能|支払可能|ご利用可能|限度/;
const AS_OF_RE = /現在|時点|更新|基準日|照会日|取得日/;
const BANK_NAME_RE = /([^\s¥\d]{1,12}?(?:銀行|信用金庫|信金|信用組合|労働金庫|ろうきん|バンク|bank))|(ゆうちょ)/i;

const OUT_RE = /出金|引出|引き出|払出|支払|お支払|ご利用|デビット|振込手数料|手数料|口座振替|振込出金|お引落|引落|引き落/;
const IN_RE = /入金|振込入金|預入|預け入|給与|給料|賞与|利息|配当|返金|払戻|振込\s*[(（]?入|フリコミ|ﾌﾘｺﾐ/;
// 収入・支出ではなく、振替として記録するもの（ATM・カードの引き落とし・口座間の移動・チャージ）
const TRANSFER_LIKE_RE = /atm|引出|引き出|預入|預け入|(?<!口座)振替|カード|クレジット|jcb|visa|セゾン|楽天カード|三井住友カード|イオンカード|チャージ|定期預金|積立|証券/i;

/** 文字の中から口座を探す（銀行名・口座名が含まれる口座） */
function findAccountIn(text, kinds) {
  const folded = normalizeName(text);
  let best = null;
  for (const a of getAccounts()) {
    if (a.archived || !kinds.includes(a.kind)) continue;
    const names = [a.institution, a.name].map(normalizeName).filter((n) => n.length >= 2);
    const hit = names.filter((n) => folded.includes(n)).reduce((max, n) => Math.max(max, n.length), 0);
    if (hit && (!best || hit > best.hit)) best = { account: a, hit };
  }
  return best?.account || null;
}

/** 銀行アプリの画面の文字から、残高・日付・入出金を取り出す */
export function parseBankScreen(text, { today = todayString() } = {}) {
  const lines = cleanOcrText(text);
  const allText = lines.join('\n');
  const result = { institution: '', accountId: null, balance: null, date: null, rows: [] };

  const account = findAccountIn(allText, ['bank']);
  result.accountId = account?.id || null;
  const bankName = allText.match(BANK_NAME_RE);
  result.institution = account?.institution || (bankName ? (bankName[1] || bankName[2]).trim() : '');

  // 何日時点の画面か（「現在」「時点」「更新」の近くの日付 → なければ、入出金の行ではない、年まで書かれた日付）
  for (const line of lines) {
    const found = fullDateIn(line);
    if (found && AS_OF_RE.test(line) && found.date <= today) {
      result.date = found.date;
      break;
    }
  }

  // 残高（「残高」の行の金額。入出金の行・「前回残高」などは除く）
  lines.forEach((line, i) => {
    if (result.balance !== null || !BALANCE_RE.test(line) || BALANCE_SKIP_RE.test(line) || monthDayIn(line, today)?.index === 0) return;
    let amounts = amountsIn(line).filter((a) => a.value >= 0 && (a.marked || a.value >= 100));
    // 「残高」の次の行に金額だけが書かれている画面もある
    if (!amounts.length && lines[i + 1] && !fullDateIn(lines[i + 1])) amounts = amountsIn(lines[i + 1]).filter((a) => a.value >= 0 && a.marked);
    if (amounts.length) result.balance = amounts[amounts.length - 1].value;
    if (!result.date) {
      const near = [lines[i - 1], line, lines[i + 1]].filter(Boolean).map(fullDateIn).find((d) => d && d.date <= today);
      if (near) result.date = near.date;
    }
  });

  // 入出金の一覧（行の始めに日付があり、金額がある行）
  const asOf = result.date || today;
  for (const line of lines) {
    let found = fullDateIn(line) || monthDayIn(line, asOf);
    if (!found) {
      const m = line.match(LOOSE_ROW_DATE_RE);
      const date = m && toDate(Number(m[1]), Number(m[2]), Number(m[3]));
      if (date) found = { date, index: 0, end: m[0].length };
    }
    if (!found || found.index > 3) continue;
    const rest = line.slice(found.end);
    const amounts = amountsIn(rest).filter((a) => a.value !== 0 && (a.marked || Math.abs(a.value) >= 10 || a.signed));
    if (!amounts.length) continue;
    const first = amounts[0];
    const name = cleanName(rest.slice(0, first.index)).replace(/^[)\]】]+/, '').trim();
    let sign = null;
    if (first.value < 0) sign = -1;
    else if (first.signed) sign = 1;
    else if (OUT_RE.test(name)) sign = -1;
    else if (IN_RE.test(name)) sign = 1;
    result.rows.push({
      date: found.date,
      name: name.slice(0, 100),
      amount: Math.abs(first.value),
      sign, // 1：入金 ／ −1：出金 ／ null：分からない
      transferLike: TRANSFER_LIKE_RE.test(name) && !/デビット/.test(name),
    });
  }
  result.rows = result.rows.map((row) => {
    const type = row.sign === 1 ? 'income' : 'expense';
    const c = resolveCategory(type, { store: row.name, item: '', text: row.name });
    return { ...row, categoryId: c?.categoryId || null, subcategoryId: c?.subcategoryId || null };
  });
  return result;
}

/* =============================================================
 * 証券アプリの画面
 * ============================================================= */

const VALUATION_RE = /評価額|時価評価|評価金額|時価/;
const GAIN_RE = /評価損益|損益|含み損益|評価益|評価損/;
const TOTAL_LINE_RE = /合計|総額|総評価|資産残高|全体/;
const LABEL_ONLY_RE = /^(?:評価額|評価損益|損益|保有数量|数量|口数|取得単価|平均取得|取得金額|取得額|基準価額|前日比|時価|現在値|銘柄|商品名|保有|預り区分|口座|特定|一般|nisa|つみたて|成長)/i;
const SECURITIES_NAME_RE = /([^\s¥\d]{1,12}?証券)/;

/** 商品名らしい行か（金額がなく、文字がある行） */
function looksLikeName(line) {
  if (amountsIn(line).some((a) => a.marked || Math.abs(a.value) >= 1000)) return false;
  if (LABEL_ONLY_RE.test(line) || fullDateIn(line) || TOTAL_LINE_RE.test(line)) return false;
  const name = cleanName(line);
  return name.length >= 3 && /[A-Za-zぁ-ヿ㐀-鿿]/.test(name);
}

/** 登録している投資商品の中から、名前が合うものを探す */
function findHoldingByName(name) {
  const norm = normalizeName(name);
  if (norm.length < 3) return null;
  let best = null;
  for (const h of getHoldings()) {
    if (h.archived) continue;
    const hn = normalizeName(h.name);
    if (hn.length < 3) continue;
    let score = 0;
    if (hn === norm) score = 1000;
    else if (norm.includes(hn)) score = hn.length;
    else if (hn.includes(norm)) score = norm.length;
    if (score && (!best || score > best.score)) best = { holding: h, score };
  }
  return best?.holding || null;
}

/** 証券アプリの画面の文字から、商品ごとの評価額・評価損益と日付を取り出す */
export function parseSecurities(text, { today = todayString() } = {}) {
  const lines = cleanOcrText(text);
  const allText = lines.join('\n');
  const result = { institution: '', date: null, products: [] };
  const company = allText.match(SECURITIES_NAME_RE);
  result.institution = company ? company[1] : '';

  for (const line of lines) {
    const found = fullDateIn(line);
    if (found && AS_OF_RE.test(line) && found.date <= today) {
      result.date = found.date;
      break;
    }
  }
  if (!result.date) {
    const found = lines.map(fullDateIn).find((d) => d && d.date <= today);
    if (found) result.date = found.date;
  }

  // 「評価額」の行ごとに、1つの商品として読む（商品名は、その上の名前らしい行）
  const used = new Set();
  lines.forEach((line, i) => {
    if (!VALUATION_RE.test(line) || TOTAL_LINE_RE.test(line) || GAIN_RE.test(line.replace(VALUATION_RE, ''))) return;
    let amounts = amountsIn(line.slice(line.search(VALUATION_RE))).filter((a) => a.value > 0);
    if (!amounts.length && lines[i + 1]) amounts = amountsIn(lines[i + 1]).filter((a) => a.value > 0);
    if (!amounts.length) return;
    const valuation = amounts[0].value;

    let name = '';
    const before = cleanName(line.slice(0, line.search(VALUATION_RE)));
    if (before.length >= 3 && !LABEL_ONLY_RE.test(before)) name = before;
    for (let j = i - 1; !name && j >= Math.max(0, i - 4); j -= 1) {
      if (used.has(j)) break;
      if (looksLikeName(lines[j])) {
        name = cleanName(lines[j]);
        used.add(j);
      }
    }

    // 評価損益（同じ行の後ろ、または近くの行）
    let gain = null;
    const candidates = [line.slice(line.search(VALUATION_RE)), lines[i + 1], lines[i + 2], lines[i - 1]].filter(Boolean);
    for (const c of candidates) {
      if (!GAIN_RE.test(c)) continue;
      const part = c.slice(c.search(GAIN_RE));
      const a = amountsIn(part).find((x) => x.signed || x.marked || Math.abs(x.value) >= 1);
      if (a) {
        gain = a.value;
        break;
      }
    }
    result.products.push({ name: name.slice(0, 100), valuation, gain });
  });

  // 名前が合う登録済みの投資商品
  result.products = result.products.map((p) => ({ ...p, holdingId: findHoldingByName(p.name)?.id || null }));
  // 「評価額」の行が読めなかった登録済みの商品は、名前の行の近くの金額から読む
  for (const h of getHoldings()) {
    if (h.archived || result.products.some((p) => p.holdingId === h.id)) continue;
    const hn = normalizeName(h.name);
    if (hn.length < 4) continue;
    const i = lines.findIndex((line) => normalizeName(line).includes(hn));
    if (i < 0) continue;
    const near = [lines[i].slice(lines[i].length), lines[i + 1], lines[i + 2]].filter(Boolean);
    const sameLine = amountsIn(lines[i]).filter((a) => a.marked || a.value >= 1000);
    const valuation = sameLine.find((a) => a.value > 0)?.value ?? near.map((l) => amountsIn(l).find((a) => a.value >= 1000)).find(Boolean)?.value ?? null;
    if (valuation === null) continue;
    const gain = sameLine.find((a, k) => k > 0 && a.signed)?.value ?? null;
    result.products.push({ name: h.name, valuation, gain, holdingId: h.id });
  }
  return result;
}
