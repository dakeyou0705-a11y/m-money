// =============================================================
// backup.js : バックアップ（JSONファイルに保存）と復元（JSONファイルから戻す）【STEP 9-1】
//
// 【大切な考え方】
//   ・ファイルを作る・読む・中身を確かめる処理は、すべてこの端末の中で行います。
//     インターネットには何も送りません（外部のサーバー・ライブラリは使いません）。
//   ・バックアップファイルには、家計簿・残高などの大切な情報が入ります。
//     （パスワード・カード番号・暗証番号は、もともとアプリに保存していないので入りません）
//   ・復元は「1つのまとまった処理（トランザクション）」で行います。
//     途中で1件でも失敗したら全部取り消すので、今のデータが中途半端に変わることはありません。
//
// 【バックアップの種類】
//   all        すべてのデータ（機種変更・iPhone ⇄ パソコンの移行用）
//   dictionary 分類辞書だけ（分類辞書・カテゴリー）
//   recurring  定期設定だけ
//   calendar   カレンダー（予定・実績＝家計簿の記録・繰り返し設定・ラベル・シフトとバイト先）
//
// 【ファイルの形】
//   { format: 'my-money-backup', formatVersion: 1, app: 'My Money', kind: 'all',
//     dbVersion: 9, exportedAt: '2026-12-08T06:30:00.000Z',
//     counts: { transactions: 120, ... },   … 件数（読み込むときに、ファイルが途中で切れていないかの確認に使う）
//     data: { transactions: [...], ... } }   … データそのもの（保存場所ごと）
//
// 【復元の方法】
//   すべてのデータ … 今の端末のデータをすべて消して、ファイルの内容に置き換える（置き換えのみ）
//   一部のデータ   … 追加・上書き（同じIDのデータはファイルの内容で上書き、それ以外は追加。
//                     この端末にだけあるデータは消さない）
//                     同じ名前の分類辞書・同じ締め分の引き落とし記録などが、別のIDですでにある場合は
//                     「追加しない（スキップ）」にする（二重登録の防止）
//
// 【前のバージョンのファイル】
//   保存場所が増える前に作ったファイル（dbVersion が小さいもの）には、新しい保存場所のデータがありません。
//   そのときは「0件」として扱い、今までどおり復元できるようにします（STORE_SINCE）。
//
// 【定期設定の予定を二重に作らない】
//   ・予定のIDは「rec:設定のID:発生日」の決まった形なので、復元しても同じ予定が2つできることはない。
//   ・定期設定を追加・上書きしたときは、その設定の「今日以降の、まだ実績にしていない予定」を
//     復元した設定の内容で作り直す（設定を変更したときと同じ考え方。過去の予定と実績は変えない）。
// =============================================================

import { DB_VERSION, STORES, getMeta, runTransaction, setMeta } from './db.js';
import { isFuturePlan } from './recurrings.js';
import { TRANSACTION_TYPES } from './transactions.js';
import { addDays, isValidDateString, todayString } from './utils.js';

export const BACKUP_FORMAT = 'my-money-backup';
export const BACKUP_FORMAT_VERSION = 1; // ファイルの形を変えるときに 1 ずつ増やす
export const MAX_FILE_SIZE = 100 * 1024 * 1024; // 読み込めるファイルの大きさの上限（100MB）
export const REMINDER_DAYS = 30; // 何日バックアップしていないと、ホームでお知らせするか
const SNOOZE_DAYS = 7; // お知らせの「あとで」を押したとき、何日間表示しないか
const DAY_MS = 24 * 60 * 60 * 1000;

/** この端末だけの情報（バックアップに入れない・復元しても上書きしない） */
const DEVICE_META_KEYS = ['lastBackup', 'backupReminder'];

/** 保存場所の表示名 */
export const STORE_LABELS = {
  transactions: '取引（家計簿の記録）',
  plans: '予定',
  recurrings: '定期設定',
  accounts: '口座・資産',
  snapshots: '残高・評価額の記録',
  holdings: '投資商品',
  cards: 'クレジットカード',
  jobs: 'バイト先',
  shifts: 'シフト',
  budgets: '予算の設定',
  savingsGoals: '貯金目標',
  goalMoves: '貯金を目標ごとに分けた記録',
  simItems: 'お試し入力（貯金シミュレーション）',
  memos: 'メモ・やること',
  dictionary: '分類辞書',
  categories: 'カテゴリー',
  planLabels: '予定のラベル',
  meta: 'アプリの内部情報',
};

/** 確認画面で件数を並べる順番（アプリの内部情報は表示しない） */
export const STORE_ORDER = [
  'transactions',
  'plans',
  'memos',
  'recurrings',
  'accounts',
  'snapshots',
  'holdings',
  'cards',
  'jobs',
  'shifts',
  'budgets',
  'savingsGoals',
  'goalMoves',
  'simItems',
  'dictionary',
  'categories',
  'planLabels',
];

const ALL_STORES = Object.values(STORES);

/** バックアップ機能ができたあと（dbVersion 8 より後）に増えた保存場所と、増えたときの dbVersion */
const STORE_SINCE = { [STORES.simItems]: 9, [STORES.memos]: 10, [STORES.goalMoves]: 11 };

/** バックアップの種類 */
export const BACKUP_KINDS = [
  {
    id: 'all',
    label: 'すべてのデータ',
    icon: '💾',
    color: 'blue',
    stores: ALL_STORES,
    description: '家計簿・資産・カレンダー・定期設定・分類辞書・予算など、全部',
  },
  {
    id: 'dictionary',
    label: '分類辞書',
    icon: '📖',
    color: 'brown',
    stores: [STORES.dictionary, STORES.categories],
    description: '分類辞書と、カテゴリー（追加・編集したものも含む）',
  },
  {
    id: 'recurring',
    label: '定期設定',
    icon: '🔁',
    color: 'cyan',
    stores: [STORES.recurrings],
    description: '毎月の給料・家賃・サブスク・積立などの設定',
  },
  {
    id: 'calendar',
    label: 'カレンダー',
    icon: '📅',
    color: 'purple',
    stores: [STORES.plans, STORES.transactions, STORES.recurrings, STORES.planLabels, STORES.shifts, STORES.jobs, STORES.memos],
    description: '予定・実績（家計簿の記録）・繰り返し設定・ラベル・シフトとバイト先・メモ',
  },
];

export const backupKindInfo = (id) => BACKUP_KINDS.find((k) => k.id === id) || null;

/** 同じ値を2件保存できない項目（データベースの索引で決まっているもの） */
const UNIQUE_FIELDS = { transactions: 'linkKey', dictionary: 'key' };

/** 日付で探す索引があるデータ（日付が正しくないと、画面に表示されなくなる） */
const DATE_INDEXED = ['transactions', 'plans', 'shifts'];

/** ほかのデータを指している項目（一部だけ復元したとき、指している先がこの端末にあるかを確かめる） */
const REF_FIELDS = [
  ['accountId', 'accounts'],
  ['fromAccountId', 'accounts'],
  ['toAccountId', 'accounts'],
  ['cardId', 'cards'],
  ['holdingId', 'holdings'],
  ['categoryId', 'categories'],
  ['labelId', 'planLabels'],
  ['jobId', 'jobs'],
];
const REF_LABELS = { accounts: '口座', cards: 'クレジットカード', holdings: '投資商品', categories: 'カテゴリー', planLabels: '予定のラベル', jobs: 'バイト先' };

/** 復元できないファイルのときのエラー（画面にそのまま表示できる文章を持つ） */
export class BackupError extends Error {}

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/* =============================================================
 * データを読む
 * ============================================================= */

/** 指定した保存場所のデータを、1つのまとまった処理でまとめて読む（読む途中で内容が変わらないように） */
function readStores(names) {
  const data = {};
  return runTransaction(names, 'readonly', (tx) => {
    for (const name of names) {
      const request = tx.objectStore(name).getAll();
      request.onsuccess = () => {
        data[name] = request.result;
      };
    }
  }).then(() => data);
}

/** 保存場所ごとの件数 */
export function countStores(names = ALL_STORES) {
  const counts = {};
  return runTransaction(names, 'readonly', (tx) => {
    for (const name of names) {
      const request = tx.objectStore(name).count();
      request.onsuccess = () => {
        counts[name] = request.result;
      };
    }
  }).then(() => counts);
}

/** 「取引 120件・予定 30件」のような短い説明 */
export function countsText(counts, names = STORE_ORDER) {
  const parts = STORE_ORDER.filter((name) => names.includes(name) && counts[name] !== undefined).map(
    (name) => `${STORE_LABELS[name].replace(/（.*）/, '')} ${counts[name]}件`,
  );
  return parts.join('・');
}

/* =============================================================
 * バックアップ（ファイルに保存）
 * ============================================================= */

/** バックアップの中身を作る */
export async function createBackup(kindId) {
  const kind = backupKindInfo(kindId);
  if (!kind) throw new Error('バックアップの種類が正しくありません。');
  const raw = await readStores(kind.stores);
  const data = {};
  for (const name of kind.stores) {
    data[name] = name === STORES.meta ? raw[name].filter((r) => !DEVICE_META_KEYS.includes(r.key)) : raw[name];
  }
  const counts = Object.fromEntries(kind.stores.map((name) => [name, data[name].length]));
  return {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    app: 'My Money',
    kind: kind.id,
    dbVersion: DB_VERSION,
    exportedAt: new Date().toISOString(),
    counts,
    data,
  };
}

const pad2 = (n) => String(n).padStart(2, '0');

/** ファイル名に付ける日時「20261208-1530」（端末の現地時間） */
export function fileStamp(date = new Date()) {
  return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}-${pad2(date.getHours())}${pad2(date.getMinutes())}`;
}

/**
 * ファイルとして保存する（ブラウザの「ダウンロード」の仕組みを使う。通信はしない）
 * 戻り値：ファイルの大きさ（バイト）
 */
export function downloadFile(fileName, content, type) {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const url = URL.createObjectURL(blob); // この端末の中だけで使える、一時的なファイルの場所
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.hidden = true;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000); // 保存が始まったあとで片付ける
  return blob.size;
}

/**
 * バックアップファイルを作って保存する
 * name：ファイル名の種類の部分（省略すると all / dictionary など）
 * record：最終バックアップ日時として記録するか
 */
export async function saveBackupFile(kindId, { name = kindId, record = true } = {}) {
  const backup = await createBackup(kindId);
  const fileName = `my-money-${name}-${fileStamp(new Date(backup.exportedAt))}.json`;
  const size = downloadFile(fileName, JSON.stringify(backup), 'application/json');
  if (record) await markBackedUp(kindId, backup.exportedAt);
  return { fileName, size, counts: backup.counts, exportedAt: backup.exportedAt };
}

/* ---------------- 共有メニューで保存（iPhone向け）【STEP 9-3】 ----------------
 * iPhone の共有メニュー（「"ファイル"に保存」など）にバックアップファイルを渡します。
 * ファイルはこの端末の中で作り、共有メニューに渡すだけです（アプリは通信しません）。
 * 共有メニューで選んだ保存先・送り先にどう渡るかは、選んだもの（ファイル・AirDrop・メールなど）によります。
 */

/** 共有メニューでファイルを渡せるか（iPhone の Safari など。パソコンの多くのブラウザでは使えない） */
export function canShareFiles() {
  try {
    if (typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') return false;
    const probe = new File(['{}'], 'my-money-check.json', { type: 'application/json' });
    return navigator.canShare({ files: [probe] });
  } catch {
    return false;
  }
}

/** 共有するバックアップファイルを作る（まだ共有はしない） */
export async function prepareBackupShare(kindId = 'all', { name = kindId } = {}) {
  const backup = await createBackup(kindId);
  const fileName = `my-money-${name}-${fileStamp(new Date(backup.exportedAt))}.json`;
  const file = new File([JSON.stringify(backup)], fileName, { type: 'application/json' });
  return { kindId, file, fileName, size: file.size, exportedAt: backup.exportedAt, preparedAt: Date.now() };
}

/**
 * 共有メニューを開く（ボタンを押した直後に呼ぶ必要があります）
 * 戻り値：'shared'（保存・送信した）／ 'cancelled'（閉じた）
 * ボタンを押してから時間がたって開けなかったときは、NotAllowedError のエラーになります。
 */
export async function shareBackupFile(prepared, { record = true } = {}) {
  try {
    await navigator.share({ files: [prepared.file] });
  } catch (error) {
    if (error?.name === 'AbortError') return 'cancelled';
    throw error;
  }
  if (record) await markBackedUp(prepared.kindId, prepared.exportedAt);
  return 'shared';
}

/** 最終バックアップ日時を記録する（種類ごと） */
async function markBackedUp(kindId, at) {
  const current = (await getMeta('lastBackup')) || {};
  await setMeta('lastBackup', { ...current, [kindId]: at });
}

/** 最終バックアップ日時（{ all: '2026-12-08T…', dictionary: … }。まだなければ空） */
export async function getLastBackups() {
  return (await getMeta('lastBackup')) || {};
}

/* ---------------- ホームのお知らせ ---------------- */

/** お知らせの設定（{ enabled: 表示するか, snoozeUntil: この日時までは表示しない }） */
export async function getReminderSettings() {
  return { enabled: true, snoozeUntil: null, ...((await getMeta('backupReminder')) || {}) };
}

/** お知らせを表示する・しない */
export async function setReminderEnabled(enabled) {
  const settings = await getReminderSettings();
  await setMeta('backupReminder', { ...settings, enabled: Boolean(enabled), snoozeUntil: null });
}

/** 「あとで」：7日間はお知らせを表示しない */
export async function snoozeReminder(now = new Date()) {
  const settings = await getReminderSettings();
  await setMeta('backupReminder', { ...settings, snoozeUntil: new Date(now.getTime() + SNOOZE_DAYS * DAY_MS).toISOString() });
}

/**
 * ホームにお知らせを表示するか
 * ・「すべてのデータ」のバックアップから30日以上たっている（一度もなければ、使い始めてから30日以上）
 * ・記録が1件もないときは表示しない
 * 戻り値：表示しないなら null ／ 表示するなら { days, never }
 */
export async function backupReminder({ hasData }, now = new Date()) {
  if (!hasData) return null;
  const [settings, last, firstUse] = await Promise.all([getReminderSettings(), getLastBackups(), getMeta('categoriesSeeded')]);
  if (!settings.enabled) return null;
  if (settings.snoozeUntil && Date.parse(settings.snoozeUntil) > now.getTime()) return null;
  const since = Date.parse(last.all || firstUse || '');
  if (Number.isNaN(since)) return null;
  const days = Math.floor((now.getTime() - since) / DAY_MS);
  if (days < REMINDER_DAYS) return null;
  return { days, never: !last.all };
}

/* =============================================================
 * ファイルを読んで確かめる
 * ============================================================= */

/** 選んだファイルを読んで、My Money のバックアップか確かめる（だめなら BackupError） */
export async function readBackupFile(file) {
  if (!file) throw new BackupError('ファイルが選ばれていません。');
  if (file.size === 0) throw new BackupError('ファイルが空です。');
  if (file.size > MAX_FILE_SIZE) {
    throw new BackupError('ファイルが大きすぎます（100MBまで）。My Money のバックアップファイルか確認してください。');
  }
  let text;
  try {
    text = await file.text();
  } catch {
    throw new BackupError('ファイルを読み込めませんでした。もう一度選び直してください。');
  }
  return parseBackupText(text);
}

/** 文字からバックアップを読み取る */
export function parseBackupText(text) {
  let backup;
  try {
    backup = JSON.parse(String(text).replace(/^﻿/, ''));
  } catch {
    throw new BackupError('ファイルを読み取れませんでした。ファイルが壊れているか、バックアップのファイル（.json）ではありません。');
  }
  validateBackup(backup);
  return backup;
}

/** 前のバージョンのファイルにはない保存場所を「0件」として補う（そのファイルが作られたあとに増えたものだけ） */
function fillNewerStores(backup, kind) {
  for (const name of kind.stores) {
    if (backup.dbVersion < (STORE_SINCE[name] || 0) && backup.data[name] === undefined && backup.counts[name] === undefined) {
      backup.data[name] = [];
      backup.counts[name] = 0;
    }
  }
}

/** バックアップの中身を確かめる（おかしなところがあれば BackupError。1か所でもあれば復元しない） */
export function validateBackup(backup) {
  const fail = (message) => {
    throw new BackupError(message);
  };
  if (!isPlainObject(backup) || backup.format !== BACKUP_FORMAT) fail('My Money のバックアップファイルではありません。');
  if (!Number.isInteger(backup.formatVersion) || backup.formatVersion < 1 || !Number.isInteger(backup.dbVersion) || backup.dbVersion < 1) {
    fail('ファイルの形式が正しくありません。');
  }
  if (backup.formatVersion > BACKUP_FORMAT_VERSION || backup.dbVersion > DB_VERSION) {
    fail('新しいバージョンのアプリで作られたファイルです。このアプリを最新にしてから復元してください。');
  }
  const kind = backupKindInfo(backup.kind);
  if (!kind) fail('バックアップの種類が分かりません。');
  if (typeof backup.exportedAt !== 'string' || Number.isNaN(Date.parse(backup.exportedAt))) fail('ファイルの作成日時が正しくありません。');
  if (!isPlainObject(backup.data) || !isPlainObject(backup.counts)) fail('ファイルの中身が足りません。');

  fillNewerStores(backup, kind);

  const extra = Object.keys(backup.data).filter((name) => !kind.stores.includes(name));
  if (extra.length) fail('この種類のバックアップには入っていないはずのデータが含まれています。');

  for (const name of kind.stores) {
    const list = backup.data[name];
    const label = STORE_LABELS[name];
    if (!Array.isArray(list)) fail(`「${label}」のデータがありません。ファイルの一部が欠けている可能性があります。`);
    if (backup.counts[name] !== list.length) fail(`「${label}」の件数が合いません。ファイルが途中で切れているか、書き換えられています。`);
    const keyField = name === STORES.meta ? 'key' : 'id';
    const uniqueField = UNIQUE_FIELDS[name];
    const keys = new Set();
    const uniques = new Set();
    list.forEach((record, index) => {
      const where = `「${label}」の${index + 1}件目`;
      if (!isPlainObject(record)) fail(`${where}の形が正しくありません。`);
      const key = record[keyField];
      if (typeof key !== 'string' || !key) fail(`${where}にIDがありません。`);
      if (keys.has(key)) fail(`${where}のIDが、ほかのデータと重複しています。`);
      keys.add(key);
      if (DATE_INDEXED.includes(name) && !isValidDateString(record.date)) fail(`${where}の日付が正しくありません。`);
      if (name === STORES.transactions && (!TRANSACTION_TYPES[record.type] || !Number.isFinite(record.amount))) {
        fail(`${where}の種類または金額が正しくありません。`);
      }
      if (uniqueField && record[uniqueField] != null) {
        if (uniques.has(record[uniqueField])) fail(`${where}が、ほかのデータと重複しています。`);
        uniques.add(record[uniqueField]);
      }
    });
  }
  return true;
}

/* =============================================================
 * 復元の内容を調べる（確認画面用。ここではまだ何も変えない）
 * ============================================================= */

/** 中身が同じか（項目の並び順は気にしない） */
function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function sameContent(name, a, b) {
  // 定期設定の「どの日まで予定を作ったか」は端末ごとに進むので、比べない
  if (name === STORES.recurrings) return stableStringify({ ...a, generatedThrough: null }) === stableStringify({ ...b, generatedThrough: null });
  return stableStringify(a) === stableStringify(b);
}

/** カテゴリーを上書きするとき、この端末にしかない小カテゴリーは残す（その小カテゴリーを使った記録があるかもしれないため） */
function mergeCategory(old, record) {
  const fileSubs = Array.isArray(record.subs) ? record.subs : [];
  const ids = new Set(fileSubs.map((s) => s.id));
  const extra = (old.subs || []).filter((s) => !ids.has(s.id));
  return extra.length ? { ...record, subs: [...fileSubs, ...extra] } : record;
}

/** 一部だけ復元するときに使う保存場所（定期設定を復元するときは、予定の作り直しのため「予定」も使う） */
function involvedStores(kind) {
  return kind.stores.includes(STORES.recurrings) && !kind.stores.includes(STORES.plans) ? [...kind.stores, STORES.plans] : kind.stores;
}

/**
 * 追加・上書きの計画を立てる（データベースはまだ変えない）
 * current：今の端末のデータ { 保存場所: [データ...] }
 * 戻り値：{ ops: { 保存場所: { puts, deletes } }, stats: { 保存場所: { added, replaced, same, skipped } }, rebuilt, removedPlans }
 */
function planMerge(backup, current, today) {
  const kind = backupKindInfo(backup.kind);
  const yesterday = addDays(today, -1);
  const ops = {};
  const stats = {};
  const changedRecurrings = new Set();

  for (const name of kind.stores) {
    const op = (ops[name] = { puts: [], deletes: [] });
    const stat = (stats[name] = { added: 0, replaced: 0, same: 0, skipped: 0 });
    const existing = new Map(current[name].map((r) => [r.id, r]));
    const uniqueField = UNIQUE_FIELDS[name];
    const holders = new Map(); // 同じ値を2件保存できない項目の値 → その値を使っているデータのID
    if (uniqueField) current[name].forEach((r) => r[uniqueField] != null && holders.set(r[uniqueField], r.id));

    for (const record of backup.data[name]) {
      const old = existing.get(record.id) || null;
      let next = name === STORES.categories && old ? mergeCategory(old, record) : record;
      if (old && sameContent(name, old, next)) {
        stat.same += 1;
        continue;
      }
      if (uniqueField) {
        const value = next[uniqueField];
        const holder = value != null ? holders.get(value) : undefined;
        if (holder !== undefined && holder !== next.id) {
          stat.skipped += 1; // 別のIDで同じものがすでにある → 追加しない（二重登録の防止）
          continue;
        }
        if (old && old[uniqueField] != null && old[uniqueField] !== value) holders.delete(old[uniqueField]);
        if (value != null) holders.set(value, next.id);
      }
      if (name === STORES.recurrings) {
        changedRecurrings.add(next.id);
        // 定期設定だけのバックアップには予定が入っていないので、今日以降の予定を、次に開いたときに作り直す
        if (kind.id === 'recurring') next = { ...next, generatedThrough: yesterday };
      }
      op.puts.push(next);
      if (old) stat.replaced += 1;
      else stat.added += 1;
    }
  }

  // 追加・上書きした定期設定の「今日以降の、まだ実績にしていない予定」を削除する（ファイルに入っている予定は除く）
  // → 次にアプリを開いたとき、復元した設定の内容で作り直される（IDが決まった形なので重複しない）
  let removedPlans = 0;
  if (changedRecurrings.size) {
    const filePlanIds = new Set((backup.data[STORES.plans] || []).map((p) => p.id));
    if (!ops[STORES.plans]) ops[STORES.plans] = { puts: [], deletes: [] };
    const op = ops[STORES.plans];
    for (const plan of current[STORES.plans]) {
      if (changedRecurrings.has(plan.recurringId) && isFuturePlan(plan, today) && !filePlanIds.has(plan.id)) {
        op.deletes.push(plan.id);
        removedPlans += 1;
      }
    }
  }
  return { ops, stats, rebuilt: changedRecurrings.size, removedPlans };
}

/** ファイルのデータが指している口座・カードなどが、この端末にもファイルにもないものを数える */
function findMissingRefs(backup, current) {
  const known = {};
  for (const [, store] of REF_FIELDS) {
    if (!known[store]) known[store] = new Set([...(current[store] || []).map((r) => r.id), ...(backup.data[store] || []).map((r) => r.id)]);
  }
  const missingStores = new Set();
  let count = 0;
  for (const [name, list] of Object.entries(backup.data)) {
    if (name === STORES.meta) continue;
    for (const record of list) {
      let missing = false;
      for (const [field, store] of REF_FIELDS) {
        const value = record[field];
        if (typeof value === 'string' && value && !known[store].has(value)) {
          missing = true;
          missingStores.add(store);
        }
      }
      if (missing) count += 1;
    }
  }
  return { count, labels: [...missingStores].map((s) => REF_LABELS[s]) };
}

/**
 * 復元の確認画面に表示する内容を調べる
 * 戻り値：{ kind, full, rows: [{ store, label, current, file, added, replaced, same, skipped }], missing, rebuilt, removedPlans }
 */
export async function analyzeRestore(backup, today = todayString()) {
  const kind = backupKindInfo(backup.kind);
  if (kind.id === 'all') {
    const counts = await countStores();
    const rows = STORE_ORDER.map((name) => ({ store: name, label: STORE_LABELS[name], current: counts[name], file: backup.data[name].length }));
    return { kind, full: true, rows, currentTotal: rows.reduce((sum, r) => sum + r.current, 0) };
  }
  const current = await readStores(ALL_STORES);
  const plan = planMerge(backup, current, today);
  const rows = STORE_ORDER.filter((name) => kind.stores.includes(name)).map((name) => ({
    store: name,
    label: STORE_LABELS[name],
    current: current[name].length,
    file: backup.data[name].length,
    ...plan.stats[name],
  }));
  return { kind, full: false, rows, missing: findMissingRefs(backup, current), rebuilt: plan.rebuilt, removedPlans: plan.removedPlans };
}

/* =============================================================
 * 復元する
 * ============================================================= */

/** 復元に失敗したときの、分かりやすい説明 */
function friendlyRestoreError(error) {
  const name = error?.name || '';
  let message;
  if (error instanceof BackupError) message = error.message;
  else if (name === 'ConstraintError') message = 'ほかのデータと重複する内容があったため、復元を中止しました。';
  else if (name === 'QuotaExceededError') message = '端末の空き容量が足りないため、復元できませんでした。';
  else message = `復元できませんでした（${error?.message || name || '原因不明'}）。`;
  const result = new Error(`${message}今のデータは変わっていません。`);
  result.cause = error;
  return result;
}

/** すべてのデータ：今のデータをすべて消して、ファイルの内容に置き換える（1つのまとまった処理） */
async function replaceAll(backup) {
  const now = new Date().toISOString();
  let failure = null;
  try {
    await runTransaction(ALL_STORES, 'readwrite', (tx) => {
      const metaStore = tx.objectStore(STORES.meta);
      const request = metaStore.getAll();
      request.onsuccess = () => {
        try {
          const keep = request.result.filter((r) => DEVICE_META_KEYS.includes(r.key) && r.key !== 'lastBackup');
          for (const name of ALL_STORES) {
            const store = tx.objectStore(name);
            store.clear();
            if (name !== STORES.meta) backup.data[name].forEach((record) => store.put(record));
          }
          const fileMeta = backup.data.meta.filter((r) => !DEVICE_META_KEYS.includes(r.key));
          [...keep, ...fileMeta].forEach((record) => metaStore.put(record));
          // 初期のカテゴリー・ラベルを作り直さないようにする（復元したカテゴリー・ラベルを上書きしないため）
          if (!fileMeta.some((r) => r.key === 'categoriesSeeded')) metaStore.put({ key: 'categoriesSeeded', value: now });
          if (!fileMeta.some((r) => r.key === 'defaultLabelsCreated')) metaStore.put({ key: 'defaultLabelsCreated', value: true });
          // 今のデータは、このファイルの作成時点のデータと同じ → 最終バックアップ日時はファイルの作成日時
          metaStore.put({ key: 'lastBackup', value: { all: backup.exportedAt } });
        } catch (error) {
          failure = error;
          tx.abort();
        }
      };
    });
  } catch (error) {
    throw friendlyRestoreError(failure || error);
  }
  return { full: true, counts: backup.counts };
}

/** 一部のデータ：追加・上書き（この端末にだけあるデータは消さない。1つのまとまった処理） */
async function mergeInto(backup, today) {
  const kind = backupKindInfo(backup.kind);
  const names = involvedStores(kind);
  let plan = null;
  let failure = null;
  try {
    await runTransaction(names, 'readwrite', (tx) => {
      const current = {};
      let waiting = names.length;
      for (const name of names) {
        const request = tx.objectStore(name).getAll();
        request.onsuccess = () => {
          current[name] = request.result;
          waiting -= 1;
          if (waiting > 0) return;
          // すべて読み終えたら、最新のデータで計画を立て直してから書き込む（確認画面のあとで変わっていても正しく動くように）
          try {
            plan = planMerge(backup, current, today);
            for (const [storeName, op] of Object.entries(plan.ops)) {
              const store = tx.objectStore(storeName);
              op.deletes.forEach((id) => store.delete(id));
              op.puts.forEach((record) => store.put(record));
            }
          } catch (error) {
            failure = error;
            tx.abort();
          }
        };
      }
    });
  } catch (error) {
    throw friendlyRestoreError(failure || error);
  }
  const total = (key) => Object.values(plan.stats).reduce((sum, s) => sum + s[key], 0);
  return {
    full: false,
    stats: plan.stats,
    added: total('added'),
    replaced: total('replaced'),
    same: total('same'),
    skipped: total('skipped'),
    rebuilt: plan.rebuilt,
    removedPlans: plan.removedPlans,
  };
}

/**
 * 復元する（すべて → 置き換え ／ 一部 → 追加・上書き）
 * 成功したら、ほかのタブにも「データが変わった」ことを知らせる（古い表示のまま保存しないように）
 */
export async function restoreBackup(backup, today = todayString()) {
  try {
    validateBackup(backup); // 念のため、もう一度確かめる
  } catch (error) {
    throw friendlyRestoreError(error);
  }
  const result = backup.kind === 'all' ? await replaceAll(backup) : await mergeInto(backup, today);
  notifyOtherTabs();
  return result;
}

/* ---------------- ほかのタブ・再読み込みのあとへの連絡 ---------------- */

const CHANNEL_NAME = 'my-money';
const RESTORED_KEY = 'my-money-restored';
const TAB_ID = `${Date.now()}-${Math.random()}`; // このタブの印（自分が送った知らせには反応しないため）

/** 同じ端末で開いている、ほかのタブに知らせる（端末の中だけの連絡。通信はしない） */
function notifyOtherTabs() {
  try {
    if (typeof BroadcastChannel !== 'function') return;
    const channel = new BroadcastChannel(CHANNEL_NAME);
    channel.postMessage({ type: 'restored', from: TAB_ID });
    channel.close();
  } catch {
    /* 対応していないブラウザでは何もしない */
  }
}

/** ほかのタブで復元したら callback を呼ぶ（アプリの起動時に1回だけ登録する。このタブで復元したときは呼ばない） */
export function listenForRestore(callback) {
  try {
    if (typeof BroadcastChannel !== 'function') return;
    const channel = new BroadcastChannel(CHANNEL_NAME);
    channel.onmessage = (event) => {
      if (event.data?.type === 'restored' && event.data.from !== TAB_ID) callback();
    };
  } catch {
    /* 対応していないブラウザでは何もしない */
  }
}

/** 再読み込みしたあとに表示するお知らせを覚えておく（このタブの中だけ） */
export function rememberRestoreMessage(message) {
  try {
    sessionStorage.setItem(RESTORED_KEY, message);
  } catch {
    /* 覚えておけなくても問題ない */
  }
}

/** 覚えておいたお知らせを取り出す（1回だけ） */
export function takeRestoreMessage() {
  try {
    const message = sessionStorage.getItem(RESTORED_KEY);
    sessionStorage.removeItem(RESTORED_KEY);
    return message;
  } catch {
    return null;
  }
}
