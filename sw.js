// =============================================================
// sw.js : サービスワーカー（オフラインでも開けるようにする係）【STEP 9-3】
//
// ブラウザの裏で動き、このアプリのファイル（画面の部品）を端末に保存しておきます。
// インターネットにつながらないとき・サーバーが止まっているときは、保存しておいたファイルで起動します。
//
// ・通信するのは「このアプリ自身のファイルを、開いたアドレスから取ってくる」ことだけです。
//   家計簿のデータ（IndexedDB）には触れず、どこにも送りません。
// ・扱うのは、このアプリのファイル（index.html・manifest・css/・js/・icons/・vendor/）だけです。
//   同じアドレスで別のプログラムを動かしたときに、じゃまをしないためです。
//
// ファイルの取り方
//   アプリのファイル  … ネット優先：まずサーバーから最新を取り、取れたら保存しておく。
//                       取れない・4秒たっても返事がないときは、保存しておいたものを使う。
//                       そのあと1分間は、サーバーを待たずに保存しておいたものをすぐ使う
//                       （電波が弱いときに、ファイルごとに4秒ずつ待って起動が遅くならないように）。
//   画像読み取りの部品（vendor/tesseract/、約6MB）
//                     … 初めて使ったときに保存し、2回目からは保存したものを使う（大きいので毎回は取らない）。
//
// ・APP_FILES に書いたファイルは、最初に開いたときにまとめて保存します（約1.4MB）。
//   ファイルを増やしたら APP_FILES に足し、VERSION を変えてください。
//   アプリを直したときも VERSION を変えると、直したファイルをまとめて保存し直します（14：祝日の表示、週のはじまりの設定）。
// ・vendor/tesseract/ のファイルを入れ替えたときは、OCR_CACHE の番号を変えてください。
// =============================================================

const VERSION = '14';
const APP_CACHE = `my-money-app-${VERSION}`;
const OCR_CACHE = 'my-money-ocr-1';
const NETWORK_TIMEOUT_MS = 4000; // これより返事が遅ければ、保存しておいたものを使う
const OFFLINE_HOLD_MS = 60_000; // つながらない・遅いと分かったら、この間はサーバーを待たない
const FETCH_ABORT_MS = 30_000; // 返事がまったく来ない通信は、ここで打ち切る（通信の枠を空けるため）
// index.html の中にある目印（同じアドレスの別のページを、このアプリとして保存しないため）
const APP_MARKER = '<meta name="application-name" content="My Money">';

const APP_FILES = [
  'index.html',
  'manifest.webmanifest',
  'css/style.css',
  'icons/apple-touch-icon.png',
  'icons/favicon-32.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/maskable-512.png',
  'js/analysis.js',
  'js/app.js',
  'js/assets.js',
  'js/backup.js',
  'js/balances.js',
  'js/budgets.js',
  'js/calendar.js',
  'js/cards.js',
  'js/categories.js',
  'js/charts.js',
  'js/csv.js',
  'js/db.js',
  'js/dictionary.js',
  'js/goalmoney.js',
  'js/goals.js',
  'js/holidays.js',
  'js/imagesave.js',
  'js/jobs.js',
  'js/labels.js',
  'js/memos.js',
  'js/ocr.js',
  'js/ocrparse.js',
  'js/payyear.js',
  'js/plans.js',
  'js/pwa.js',
  'js/recurrings.js',
  'js/simulation.js',
  'js/textinput.js',
  'js/textquery.js',
  'js/textschedule.js',
  'js/transactions.js',
  'js/ui.js',
  'js/utils.js',
  'js/views/account-detail.js',
  'js/views/account-form.js',
  'js/views/amount-pad.js',
  'js/views/analysis.js',
  'js/views/assets.js',
  'js/views/backup.js',
  'js/views/budget-form.js',
  'js/views/budget.js',
  'js/views/calendar.js',
  'js/views/card-common.js',
  'js/views/card-detail.js',
  'js/views/card-form.js',
  'js/views/category-form.js',
  'js/views/checklist.js',
  'js/views/components.js',
  'js/views/dictionary-form.js',
  'js/views/dictionary.js',
  'js/views/form-common.js',
  'js/views/goal-form.js',
  'js/views/goal-split.js',
  'js/views/history.js',
  'js/views/holding-detail.js',
  'js/views/holding-form.js',
  'js/views/home.js',
  'js/views/image-input.js',
  'js/views/install-guide.js',
  'js/views/invest-form.js',
  'js/views/job-form.js',
  'js/views/label-form.js',
  'js/views/memos.js',
  'js/views/menu.js',
  'js/views/mini-calendar.js',
  'js/views/pay-year.js',
  'js/views/plan-copy.js',
  'js/views/plan-fields.js',
  'js/views/plan-form.js',
  'js/views/recurring-form.js',
  'js/views/recurring-list.js',
  'js/views/shift-bulk.js',
  'js/views/shift-form.js',
  'js/views/shifts.js',
  'js/views/sim-card.js',
  'js/views/sim-form.js',
  'js/views/simulation.js',
  'js/views/snapshot-form.js',
  'js/views/text-input.js',
  'js/views/transaction-form.js',
  'js/views/transfer-form.js',
  'vendor/chartjs/chart.umd.min.js',
];

// 画像読み取りがオフラインでも使えるかの目安（この2つがそろっていれば使える）
const OCR_CORE_PREFIX = 'vendor/tesseract/core/';
const OCR_LANG_FILE = 'vendor/tesseract/lang/jpn.traineddata.gz';

/** このサービスワーカーが受け持つ範囲（例：https://〇〇.github.io/my-money/） */
const SCOPE = new URL(self.registration.scope);
const fullURL = (path) => new URL(path, SCOPE).href;

/** スコープの中の相対パス（例：js/app.js）。スコープの外なら null */
function appPath(url) {
  if (url.origin !== SCOPE.origin || !url.pathname.startsWith(SCOPE.pathname)) return null;
  return url.pathname.slice(SCOPE.pathname.length);
}

/** このアプリのファイルか */
function isAppPath(path) {
  return path === '' || path === 'index.html' || path === 'manifest.webmanifest' || /^(css|js|icons|vendor)\//.test(path);
}

/** つながらない・遅いと分かった時刻＋1分（この時刻までは、保存しておいたものをすぐ使う） */
let offlineUntil = 0;

/**
 * サーバーから取る（ブラウザの一時保存を使わず、変わっていないかを必ず確かめる）
 * 30秒たっても返事が始まらなければ打ち切る（返事が始まったあと＝大きいファイルの受信中は打ち切らない）
 */
function fetchFresh(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_ABORT_MS);
  return fetch(url, { cache: 'no-cache', credentials: 'same-origin', signal: controller.signal }).finally(() => clearTimeout(timer));
}

/** 保存してよい返事か（正常・同じアドレス・全体） */
function isSavable(response) {
  return response && response.status === 200 && response.type === 'basic';
}

/**
 * 返事のコピーを保存する
 * index.html は、このアプリの目印があるときだけ保存する（転送された返事も、ふつうの返事に直して保存する）
 * ・コピーは、この関数を呼んだその場で作る。画面に返したあとでは、中身がもう読めないため。
 *   （返事を画面に返す前に、この関数を呼んでください）
 */
function saveCopy(cacheName, key, response) {
  if (!isSavable(response)) return Promise.resolve(false);
  const copy = response.clone();
  return (async () => {
    const cache = await caches.open(cacheName);
    if (key === fullURL('index.html')) {
      const text = await copy.text();
      if (!text.includes(APP_MARKER)) return false;
      await cache.put(key, new Response(text, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }));
      return true;
    }
    await cache.put(key, copy);
    return true;
  })();
}

/** 転送（リダイレクト）された返事は、画面の表示に使えないことがあるので、ふつうの返事に直す */
async function plainResponse(response) {
  if (!response.redirected) return response;
  return new Response(await response.blob(), { status: response.status, statusText: response.statusText, headers: response.headers });
}

/** 決まった時間までに終わらなければ失敗にする */
function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/* ---------------- 最初に開いたとき：アプリのファイルをまとめて保存 ---------------- */

/** 1つのファイルを保存する（取れなければ、前のバージョンで保存したものを引き継ぐ） */
async function precacheOne(path) {
  const key = fullURL(path);
  try {
    if (await saveCopy(APP_CACHE, key, await fetchFresh(key))) return true;
  } catch {
    /* 下で前のバージョンのものを探す */
  }
  const previous = await caches.match(key);
  if (previous) {
    await (await caches.open(APP_CACHE)).put(key, previous);
    return true;
  }
  return false;
}

async function precache(paths = APP_FILES) {
  const results = await Promise.all(paths.map((path) => precacheOne(path).catch(() => false)));
  const failed = paths.filter((_, i) => !results[i]);
  if (failed.length) console.warn('[My Money] 保存できなかったファイル（次に開いたときにもう一度保存します）:', failed);
  return failed;
}

self.addEventListener('install', (event) => {
  self.skipWaiting(); // 新しいバージョンをすぐ使う（ネット優先なので、画面の部品が混ざっても困らない）
  event.waitUntil(precache());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // 古いバージョンの保存を片付ける（画像読み取りの部品は残す）
      const names = await caches.keys();
      await Promise.all(names.filter((name) => name.startsWith('my-money-app-') && name !== APP_CACHE).map((name) => caches.delete(name)));
      await self.clients.claim(); // 開いている画面も、すぐにこの係が受け持つ
    })(),
  );
});

/* ---------------- ファイルの取り方 ---------------- */

/** ネット優先：最新を取りに行き、だめなら保存しておいたものを使う */
async function networkFirst(event, url, key, isNavigation) {
  const cached = await caches.match(key, { cacheName: APP_CACHE });
  // 少し前に、つながらない・遅いと分かったばかりなら、サーバーを待たずに保存したものを使う
  if (cached && Date.now() < offlineUntil) return cached;

  const network = fetchFresh(url);
  // 画面に返したあとも、取れた最新のファイルの保存は最後まで続ける（返事が来た＝つながったので、待つのを再開する）
  event.waitUntil(
    network
      .then((response) => {
        offlineUntil = 0;
        return saveCopy(APP_CACHE, key, response);
      })
      .catch(() => false),
  );

  if (!cached) {
    const response = await network; // 保存がなければ、時間がかかってもサーバーの返事を待つ
    return isNavigation ? plainResponse(response) : response;
  }
  try {
    const response = await withTimeout(network, NETWORK_TIMEOUT_MS);
    if (response.ok) return isNavigation ? plainResponse(response) : response;
    return cached; // サーバーがエラーを返した（公開をやめた・故障など）：保存したもので動かす
  } catch {
    offlineUntil = Date.now() + OFFLINE_HOLD_MS; // つながらない・時間切れ
    return cached;
  }
}

/** 保存優先（画像読み取りの部品）：保存があればそれを使い、なければ取って保存する */
async function cacheFirst(event, url, key) {
  const cached = await caches.match(key, { cacheName: OCR_CACHE });
  if (cached) return cached;
  const response = await fetch(url, { credentials: 'same-origin' });
  if (isSavable(response)) event.waitUntil(saveCopy(OCR_CACHE, key, response).catch(() => false));
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || request.headers.has('range')) return;
  const url = new URL(request.url);
  const path = appPath(url);
  if (path === null || !isAppPath(path)) return; // このアプリのファイルでなければ、何もしない（ブラウザにまかせる）

  if (path.startsWith('vendor/tesseract/')) {
    event.respondWith(cacheFirst(event, url.href, fullURL(path)));
    return;
  }
  const key = fullURL(path === '' ? 'index.html' : path);
  event.respondWith(networkFirst(event, url.href, key, request.mode === 'navigate'));
});

/* ---------------- 状態の確認（メニュー・案内画面から） ---------------- */

self.addEventListener('message', (event) => {
  if (event.data?.type !== 'status') return;
  const port = event.ports[0];
  event.waitUntil(
    (async () => {
      const appKeys = new Set((await (await caches.open(APP_CACHE)).keys()).map((r) => r.url));
      const missing = APP_FILES.filter((path) => !appKeys.has(fullURL(path)));
      // 画像読み取りの部品の保存は、まだ使っていなければ作らない（caches.open は、なければ空の保存場所を作ってしまうため）
      const ocrKeys = (await caches.has(OCR_CACHE)) ? (await (await caches.open(OCR_CACHE)).keys()).map((r) => r.url) : [];
      port?.postMessage({
        version: VERSION,
        total: APP_FILES.length,
        cached: APP_FILES.length - missing.length,
        ocrReady: ocrKeys.includes(fullURL(OCR_LANG_FILE)) && ocrKeys.some((u) => u.startsWith(fullURL(OCR_CORE_PREFIX))),
      });
      // 保存できていないファイルがあれば、もう一度保存してみる（つながっているとき）
      if (missing.length) await precache(missing);
    })(),
  );
});
