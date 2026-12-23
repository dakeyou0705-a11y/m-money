// =============================================================
// db.js : データの保存場所（IndexedDB）を扱うファイル
//
// ・IndexedDB は「ブラウザの中にあるデータベース」です。
// ・家計簿のデータはすべてこの端末のブラウザ内に保存され、
//   インターネット上のサーバーには一切送信されません。
// =============================================================

const DB_NAME = 'my-money';
export const DB_VERSION = 11; // データの構造を変えるときに 1 ずつ増やす（STEP 2 で 2、STEP 3 で 3、カード・バイト機能で 4、STEP 4 で 5、STEP 5 で 6、STEP 7 で 7、STEP 8 で 8、STEP 10-1 で 9、STEP 10-4 で 10、STEP 11-2 で 11 に変更）

/** データの種類ごとの保存場所（表計算ソフトの「シート」のようなもの） */
export const STORES = Object.freeze({
  transactions: 'transactions', // 収入・支出・振替・投資の記録
  categories: 'categories', // カテゴリー（食費／外食 など）
  meta: 'meta', // アプリの内部情報（初期設定が済んだか など）
  accounts: 'accounts', // 口座・資産（財布・銀行口座・証券口座・電子マネーなど）【STEP 2】
  holdings: 'holdings', // 投資商品（投資信託・株式など。NISA区分もここ）【STEP 2】
  snapshots: 'snapshots', // 残高記録・評価額の記録（いつ・いくらだったか）【STEP 2】
  plans: 'plans', // カレンダーの予定（実績とは別に保存。予定だけでは残高・収支は変わらない）【STEP 3】
  cards: 'cards', // クレジットカードの設定（締め日・引き落とし日・引き落とし口座。カード番号は保存しない）
  jobs: 'jobs', // バイト先の設定（時給・締め日・給料日など）
  shifts: 'shifts', // シフト（働いた日・時間）
  recurrings: 'recurrings', // 定期設定（毎月の給料・家賃・NISA積立など。ここから予定を自動で作る）【STEP 4】
  dictionary: 'dictionary', // 分類辞書（店舗・商品・サービスの名前 → カテゴリー。金額・口座は保存しない）【STEP 5】
  planLabels: 'planLabels', // 予定のラベル（「学校」「バイト」など、予定を色分けするための名前と色）【STEP 7】
  budgets: 'budgets', // 予算（月間予算・カテゴリー別予算。「何月から」いくらかを保存する）【STEP 8】
  savingsGoals: 'savingsGoals', // 貯金目標（目標金額・期限・貯金として数える口座。お金は動かさない）【STEP 8】
  simItems: 'simItems', // 貯金シミュレーションの「お試し入力」（カレンダー・家計簿・残高には関係しない）【STEP 10-1】
  memos: 'memos', // 日付なしのメモ・やること（家計簿・残高・予定には関係しない）【STEP 10-4】
  goalMoves: 'goalMoves', // 貯金を目標ごとに分けた記録（入れる・出す・移す。印だけなので、残高・収支は変わらない）【STEP 11-2】
});

let dbPromise = null;

/** データベースを開く（2回目以降は、開いたものを使い回す） */
export function openDB() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('このブラウザはデータの保存（IndexedDB）に対応していません。'));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      upgradeDatabase(request.result, event.oldVersion, request.transaction);
    };

    request.onsuccess = () => {
      const db = request.result;
      // 別のタブで新しいバージョンのアプリが開かれたら、こちらは閉じて読み込み直す
      db.onversionchange = () => {
        db.close();
        location.reload();
      };
      resolve(db);
    };

    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      console.warn('別のタブで My Money が開かれているため、データベースの更新を待っています。');
    };
  });

  // 開くのに失敗したときは、次回もう一度試せるようにしておく
  dbPromise.catch(() => {
    dbPromise = null;
  });

  return dbPromise;
}

/**
 * データベースの構造を作る・更新する
 * （初めて開いたとき、または DB_VERSION を上げたときだけ実行される）
 */
function upgradeDatabase(db, oldVersion, upgradeTx) {
  // バージョン1：STEP 1 の構造
  if (oldVersion < 1) {
    const transactions = db.createObjectStore(STORES.transactions, { keyPath: 'id' });
    transactions.createIndex('date', 'date'); // 日付で素早く検索するための索引
    db.createObjectStore(STORES.categories, { keyPath: 'id' });
    db.createObjectStore(STORES.meta, { keyPath: 'key' });
  }
  // バージョン2：STEP 2（資産管理）で追加した保存場所（既存のデータはそのまま残る）
  if (oldVersion < 2) {
    db.createObjectStore(STORES.accounts, { keyPath: 'id' });
    db.createObjectStore(STORES.holdings, { keyPath: 'id' });
    const snapshots = db.createObjectStore(STORES.snapshots, { keyPath: 'id' });
    snapshots.createIndex('targetId', 'targetId'); // 口座・商品ごとに素早く探すための索引
  }
  // バージョン3：STEP 3（カレンダー）で追加した保存場所
  if (oldVersion < 3) {
    const plans = db.createObjectStore(STORES.plans, { keyPath: 'id' });
    plans.createIndex('date', 'date'); // 日付で素早く探すための索引
  }
  // バージョン4：クレジットカード・バイト先・シフトの保存場所
  if (oldVersion < 4) {
    db.createObjectStore(STORES.cards, { keyPath: 'id' });
    db.createObjectStore(STORES.jobs, { keyPath: 'id' });
    const shifts = db.createObjectStore(STORES.shifts, { keyPath: 'id' });
    shifts.createIndex('date', 'date');
    shifts.createIndex('jobId', 'jobId');
    // 「同じ締め分の引き落とし」「同じ期間の給料」を2回記録できないようにする索引
    // （linkKey が同じ取引は1件しか保存できない。linkKey がない普通の取引には関係しない）
    upgradeTx.objectStore(STORES.transactions).createIndex('linkKey', 'linkKey', { unique: true });
  }
  // バージョン5：STEP 4（定期設定）で追加した保存場所
  if (oldVersion < 5) {
    db.createObjectStore(STORES.recurrings, { keyPath: 'id' });
    // 「どの定期設定から作った予定か」で素早く探すための索引（普通の予定は recurringId が空なので対象外）
    upgradeTx.objectStore(STORES.plans).createIndex('recurringId', 'recurringId');
  }
  // バージョン6：STEP 5（分類辞書）で追加した保存場所
  if (oldVersion < 6) {
    const dictionary = db.createObjectStore(STORES.dictionary, { keyPath: 'id' });
    // 「支出/収入:そろえた名前」が同じ項目は1件しか保存できない（同じ名前の二重登録を防ぐ）
    dictionary.createIndex('key', 'key', { unique: true });
  }
  // バージョン7：STEP 7（予定のラベル）で追加した保存場所
  // （予定そのものの形は変えない。ラベル・時刻・場所などは、予定に項目を足すだけなので、今までの予定もそのまま使える）
  if (oldVersion < 7) {
    db.createObjectStore(STORES.planLabels, { keyPath: 'id' });
  }
  if (oldVersion < 8) {
    // 【STEP 8】予算・貯金目標の保存場所を追加（既存のデータには触らない）
    db.createObjectStore(STORES.budgets, { keyPath: 'id' });
    db.createObjectStore(STORES.savingsGoals, { keyPath: 'id' });
  }
  if (oldVersion < 9) {
    // 【STEP 10-1】貯金シミュレーションの「お試し入力」の保存場所を追加（既存のデータには触らない）
    db.createObjectStore(STORES.simItems, { keyPath: 'id' });
  }
  if (oldVersion < 10) {
    // 【STEP 10-4】日付なしのメモ・やることの保存場所を追加（既存のデータには触らない。予定のチェックリストは、予定に項目を足すだけ）
    db.createObjectStore(STORES.memos, { keyPath: 'id' });
  }
  if (oldVersion < 11) {
    // 【STEP 11-2】貯金を目標ごとに分けた記録の保存場所を追加（既存のデータには触らない。目標は項目を足すだけ）
    db.createObjectStore(STORES.goalMoves, { keyPath: 'id' });
  }
  // 今後のSTEPで構造を追加するときは、ここに
  // 「if (oldVersion < 12) { ... }」の形で追記していく（既存データは消さない）
}

/**
 * データベース処理をまとめて行う共通関数
 * work の中で行った処理がすべて成功したときだけ保存が確定する（途中で失敗したら全部取り消し）
 */
export function runTransaction(storeNames, mode, work) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(storeNames, mode);
        let result;
        try {
          result = work(tx);
        } catch (error) {
          try {
            tx.abort();
          } catch {
            /* すでに終了している場合は何もしない */
          }
          reject(error);
          return;
        }
        // 「保存が完全に終わった」ことを確認してから結果を返す
        tx.oncomplete = () => resolve(result instanceof IDBRequest ? result.result : result);
        tx.onerror = (event) => reject(event.target?.error || tx.error); // どの処理で失敗したかの情報を返す
        tx.onabort = () => reject(tx.error || new Error('データベースの処理が中断されました。'));
      }),
  );
}

/** すべて取得 */
export function getAll(storeName) {
  return runTransaction(storeName, 'readonly', (tx) => tx.objectStore(storeName).getAll());
}

/** 指定した範囲（例：日付が 12/1〜12/31）のデータを取得 */
export function getAllInRange(storeName, indexName, lower, upper) {
  return runTransaction(storeName, 'readonly', (tx) =>
    tx.objectStore(storeName).index(indexName).getAll(IDBKeyRange.bound(lower, upper)),
  );
}

/** 索引を使って、指定した値のデータをすべて取得（例：ある口座の残高記録すべて） */
export function getAllByIndex(storeName, indexName, key) {
  return runTransaction(storeName, 'readonly', (tx) => tx.objectStore(storeName).index(indexName).getAll(key));
}

/** 1件取得（見つからないときは undefined） */
export function getOne(storeName, key) {
  return runTransaction(storeName, 'readonly', (tx) => tx.objectStore(storeName).get(key));
}

/** 1件保存（同じIDがあれば上書き、なければ新規追加） */
export function putOne(storeName, value) {
  return runTransaction(storeName, 'readwrite', (tx) => {
    tx.objectStore(storeName).put(value);
    return value;
  });
}

/** 1件削除 */
export function deleteOne(storeName, key) {
  return runTransaction(storeName, 'readwrite', (tx) => {
    tx.objectStore(storeName).delete(key);
  });
}

/** アプリの内部情報を読む */
export async function getMeta(key) {
  const record = await getOne(STORES.meta, key);
  return record ? record.value : undefined;
}

/** アプリの内部情報を書く */
export function setMeta(key, value) {
  return putOne(STORES.meta, { key, value });
}

/**
 * ブラウザに「このデータは消さないでください」とお願いする
 * （空き容量が少ないときなどに、ブラウザが自動でデータを消すのを防ぐため）
 */
export async function requestPersistentStorage() {
  try {
    if (!navigator.storage || !navigator.storage.persist) return false;
    if (await navigator.storage.persisted()) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}
