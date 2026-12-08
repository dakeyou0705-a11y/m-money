// =============================================================
// pwa.js : ホーム画面のアプリ・オフライン対応【STEP 9-3】
//
// ・サービスワーカー（sw.js）を登録します。sw.js がこのアプリのファイルを端末に保存し、
//   インターネットにつながらないときも開けるようにします。
// ・https のアドレス（または、このパソコンの localhost）で開いたときだけ動きます。
//   iPhone で http のアドレス（python server.py --lan）を開いたときは動きませんが、アプリはふつうに使えます。
// ・このファイルは通信しません（sw.js が、このアプリ自身のファイルを取ってくるだけです）。
// =============================================================

/** サービスワーカーを登録する（使えない環境では何もしない） */
export function registerServiceWorker() {
  if (!canUseServiceWorker()) return;
  navigator.serviceWorker.register('./sw.js', { scope: './' }).catch((error) => {
    console.warn('[My Money] オフライン対応を準備できませんでした', error);
  });
}

function canUseServiceWorker() {
  return window.isSecureContext && 'serviceWorker' in navigator;
}

/** ホーム画面（アプリとして）から開いているか */
export function isStandalone() {
  return window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

/** iPhone・iPad か（iPad は「Mac」と名乗ることがあるので、タッチ操作もあわせて調べる） */
export function isIOS() {
  const ua = navigator.userAgent || '';
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

/** サービスワーカーに状態をたずねる（返事がなければ null） */
function askWorker(worker, message, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(null), timeoutMs);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      resolve(event.data || null);
    };
    try {
      worker.postMessage(message, [channel.port2]);
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });
}

/**
 * オフライン対応の状態
 * state：ready（使える）／ preparing（準備中）／ insecure（https ではない）／ unsupported（このブラウザでは使えない）
 * ready・preparing のときは、保存できたファイルの数（cached / total）と、画像読み取りの部品があるか（ocrReady）も返す
 */
export async function offlineStatus() {
  if (!window.isSecureContext) return { state: 'insecure' };
  if (!('serviceWorker' in navigator)) return { state: 'unsupported' };
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    const worker = navigator.serviceWorker.controller || registration?.active;
    if (!worker) return { state: 'preparing' };
    const info = await askWorker(worker, { type: 'status' });
    if (!info) return { state: 'preparing' };
    return { ...info, state: info.cached >= info.total ? 'ready' : 'preparing' };
  } catch {
    return { state: 'preparing' };
  }
}

/** オフライン対応の状態を、短い文で */
export function offlineStatusText(status) {
  switch (status.state) {
    case 'ready':
      return '有効';
    case 'preparing':
      return status.total ? `準備中（${status.cached}/${status.total}）` : '準備中';
    case 'insecure':
      return 'このアドレスでは使えません（https ではないため）';
    default:
      return 'このブラウザでは使えません';
  }
}

/* ---------------- パソコンの Chrome・Edge：アプリとして追加（インストール） ---------------- */

let installEvent = null; // ブラウザが「インストールできます」と知らせてくれたときの情報
const installListeners = new Set();

window.addEventListener('beforeinstallprompt', (event) => {
  installEvent = event; // ブラウザ自身の案内はそのまま（止めない）。案内画面のボタンからも開けるように覚えておく
  installListeners.forEach((fn) => fn());
});
window.addEventListener('appinstalled', () => {
  installEvent = null;
  installListeners.forEach((fn) => fn());
});

/** 案内画面の「アプリとして追加」ボタンを出せるか */
export const canPromptInstall = () => Boolean(installEvent);

/** インストールできるようになった・終わったときに呼ぶ（戻り値の関数で止める） */
export function onInstallAvailabilityChange(fn) {
  installListeners.add(fn);
  return () => installListeners.delete(fn);
}

/** ブラウザの「アプリとしてインストール」の確認を開く。戻り値：accepted ／ dismissed ／ unavailable */
export async function promptInstall() {
  const event = installEvent;
  if (!event) return 'unavailable';
  installEvent = null; // 1回しか使えない
  try {
    await event.prompt();
    const choice = await event.userChoice;
    return choice?.outcome || 'dismissed';
  } catch {
    return 'unavailable';
  } finally {
    installListeners.forEach((fn) => fn());
  }
}
