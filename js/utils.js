// =============================================================
// utils.js : いろいろな場所で使う便利な関数
//（文字の安全な表示・ID作成・日付・金額の処理）
// =============================================================

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];
const pad2 = (n) => String(n).padStart(2, '0');

/** 1件あたりの金額・残高の上限（入力ミス防止のため） */
export const MAX_AMOUNT = 9_999_999_999;

/* ---------------- 文字 ---------------- */

/**
 * 画面に表示する文字を安全な形に変換する
 * （入力された「<」などの記号で画面が壊れたり、不正なプログラムが動いたりするのを防ぐ）
 */
export function escapeHTML(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 全角数字を半角数字に変換する（例：１２３ → 123） */
export function toHalfWidthDigits(text) {
  return String(text ?? '').replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
}

/** 検索用に文字をそろえる（全角/半角・大文字/小文字の違いをなくす） */
export function normalizeForSearch(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .toLowerCase();
}

/* ---------------- ID ---------------- */

/** データ1件ごとに付ける、重複しないIDを作る */
export function createId() {
  if (window.crypto && typeof window.crypto.randomUUID === 'function') {
    return window.crypto.randomUUID();
  }
  // randomUUID が使えない環境（http で開いたスマホなど）向けの予備の方法
  const bytes = window.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/* ---------------- 日付 ----------------
 * 日付は「2026-12-07」の形の文字で保存する。
 * （時刻を含めると、日本時間と世界標準時のずれで日付が1日ずれることがあるため）
 */

/** Date を「2026-12-07」の形にする（端末の現地時間で） */
export function toDateString(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** 今日の日付「2026-12-07」 */
export function todayString() {
  return toDateString(new Date());
}

/** 「2026-12-07」を Date に戻す */
export function parseDateString(text) {
  const [y, m, d] = String(text).split('-').map(Number);
  return new Date(y, m - 1, d);
}

/** 正しい日付かどうか（2月30日などの存在しない日付は false） */
export function isValidDateString(text) {
  if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const year = Number(text.slice(0, 4));
  if (year < 1900 || year > 2999) return false;
  return toDateString(parseDateString(text)) === text;
}

/** 日付を n 日ずらす（'2026-12-31' + 1 → '2027-01-01'） */
export function addDays(text, n) {
  const d = parseDateString(text);
  d.setDate(d.getDate() + n);
  return toDateString(d);
}

/**
 * その月の「〇日」の日付（その月にない日は月末にする）
 * 例：dayOfMonth('2026-02', 31) → '2026-02-28'（31 は「月末」の意味で使う）
 */
export function dayOfMonth(monthKey, day) {
  const [y, m] = monthKey.split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  return `${monthKey}-${pad2(Math.min(day, last))}`;
}

/** 「31」→「月末」、「25」→「25日」（締め日・支払日の表示用） */
export function formatDayOfMonth(day) {
  return day >= 31 ? '月末' : `${day}日`;
}

/**
 * 土日なら、平日になるまでずらす
 * direction：1 = 次の平日（カードの引き落とし）／ -1 = 前の平日（給料日）
 * ※祝日には対応していません
 */
export function weekendAdjusted(text, direction) {
  const d = parseDateString(text);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + direction);
  return toDateString(d);
}

/** 今月「2026-12」 */
export function currentMonthKey() {
  return todayString().slice(0, 7);
}

/** 「2026-12」の形かどうか */
export function isValidMonthKey(text) {
  return typeof text === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(text);
}

/** 月を前後に移動（例：shiftMonth('2026-12', 1) → '2027-01'） */
export function shiftMonth(monthKey, diff) {
  const [y, m] = monthKey.split('-').map(Number);
  const date = new Date(y, m - 1 + diff, 1);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`;
}

/** 「2026年12月」 */
export function formatMonthLabel(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  return `${y}年${m}月`;
}

/** 「12月7日（月）」または「2026年12月7日（月）」 */
export function formatDateLabel(text, { withYear = false } = {}) {
  const d = parseDateString(text);
  const base = `${d.getMonth() + 1}月${d.getDate()}日（${WEEKDAYS[d.getDay()]}）`;
  return withYear ? `${d.getFullYear()}年${base}` : base;
}

/** 「12/7（月）」 */
export function formatShortDate(text) {
  const d = parseDateString(text);
  return `${d.getMonth() + 1}/${d.getDate()}（${WEEKDAYS[d.getDay()]}）`;
}

/** 履歴の見出し用：「今日・12月7日（月）」「昨日・12月6日（日）」 */
export function formatDayHeading(text) {
  const today = todayString();
  const yesterday = toDateString(new Date(Date.now() - 24 * 60 * 60 * 1000));
  const label = formatDateLabel(text);
  if (text === today) return `今日・${label}`;
  if (text === yesterday) return `昨日・${label}`;
  return label;
}

/** 日時「2026/12/07 10:30」 */
export function formatDateTime(isoText) {
  const d = new Date(isoText);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/* ---------------- 金額 ----------------
 * 金額は「円」の整数で保存する（小数は使わない）。
 */

/** 金額を「¥1,234」の形にする。sign: true なら「+¥1,234」とプラス記号も付ける */
export function formatYen(amount, { sign = false } = {}) {
  const n = Math.round(Number(amount) || 0);
  const abs = Math.abs(n).toLocaleString('ja-JP');
  if (n < 0) return `-¥${abs}`;
  if (sign && n > 0) return `+¥${abs}`;
  return `¥${abs}`;
}

/** 入力欄の文字（「1,234」「１２３４円」など）を数値にする。数字でなければ NaN */
export function parseAmountInput(text) {
  const normalized = toHalfWidthDigits(text).replace(/[,，¥￥円\s]/g, '');
  if (!/^\d+$/.test(normalized)) return NaN;
  return Number(normalized);
}

/** 入力欄に表示する金額を「1,234」の形にそろえる */
export function formatAmountInput(text) {
  const digits = toHalfWidthDigits(text)
    .replace(/\D/g, '')
    .replace(/^0+(?=\d)/, '');
  return digits ? Number(digits).toLocaleString('ja-JP') : '';
}

/** 割合を「+12.34%」の形にする */
export function formatPercent(ratio) {
  if (!Number.isFinite(ratio)) return '—';
  const percent = ratio * 100;
  return `${percent > 0 ? '+' : ''}${percent.toFixed(2)}%`;
}

/* ---------------- 数量（投資の口数・株数） ----------------
 * 小数を使えるようにする（投資信託の口数などのため）。
 */

/** 数量の入力を数値にする。空欄は null、正しくなければ NaN */
export function parseQuantityInput(text) {
  const normalized = toHalfWidthDigits(text)
    .replace(/[．。]/g, '.')
    .replace(/[,，\s]/g, '');
  if (normalized === '') return null;
  if (!/^\d+(\.\d{1,6})?$/.test(normalized)) return NaN;
  return Number(normalized);
}

/** 数量の表示（例：1,234.5678） */
export function formatQuantity(quantity) {
  if (quantity === null || quantity === undefined || !Number.isFinite(quantity)) return '—';
  return quantity.toLocaleString('ja-JP', { maximumFractionDigits: 6 });
}

/* ---------------- 入力チェックの共通部品 ---------------- */

/** 入力チェックでエラーがあれば、項目ごとの説明（fieldErrors）を付けて処理を止める */
export function throwIfErrors(errors) {
  if (Object.keys(errors).length === 0) return;
  const error = new Error('入力内容を確認してください。');
  error.fieldErrors = errors;
  throw error;
}

/** 金額のチェック（問題がなければ空の文字を返す） */
export function moneyError(value, { label = '金額', allowZero = true } = {}) {
  if (value === null || value === undefined || value === '' || !Number.isInteger(Number(value))) {
    return `${label}を入力してください。`;
  }
  const n = Number(value);
  if (n < 0 || (!allowZero && n === 0)) return allowZero ? `${label}は0円以上で入力してください。` : `${label}は1円以上で入力してください。`;
  if (n > MAX_AMOUNT) return `${label}が大きすぎます。入力内容を確認してください。`;
  return '';
}

/** 数量のチェック（空欄は OK） */
export function quantityError(quantity) {
  if (quantity === null || quantity === undefined) return '';
  if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 1e12) return '数量は0より大きい数で入力してください（小数は6桁まで）。';
  return '';
}

/** 残高を確認した日などのチェック（未来の日付は不可） */
export function checkDateError(date) {
  if (!isValidDateString(date)) return '日付を正しく入力してください。';
  if (date > todayString()) return '未来の日付は選べません。';
  return '';
}
