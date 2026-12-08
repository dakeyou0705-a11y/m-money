// =============================================================
// views/install-guide.js : 「アプリとして使う」案内の画面  #/install【STEP 9-3】
//   ・この端末の状態（開き方・オフライン対応・開いているアドレス）
//   ・iPhone のホーム画面に追加する手順と注意
//   ・パソコン（Windows）での使い方
//   ・データの引っ越し（バックアップ → 復元）
//   ・オフラインでできること
// この画面は表示するだけで、データを変えたり、通信したりはしません。
// =============================================================

import { canPromptInstall, isIOS, isStandalone, offlineStatus, offlineStatusText, onInstallAvailabilityChange, promptInstall } from '../pwa.js';
import { showToast } from '../ui.js';
import { escapeHTML } from '../utils.js';
import { detailNavHTML } from './components.js';

/** 画像読み取りの部品の状態（オフラインで使えるか） */
function ocrText(status) {
  if (status.state !== 'ready' && status.state !== 'preparing') return '—';
  return status.ocrReady ? 'オフラインでも使えます' : '初めて使うときに準備します（約6MB）';
}

export async function renderInstallGuide(root, ctx) {
  const standalone = isStandalone();
  const address = `${location.origin}${location.pathname}`;
  const isHttps = location.protocol === 'https:';

  root.innerHTML = `
    ${detailNavHTML({ backLabel: 'メニュー' })}
    <header class="large-header">
      <h1>アプリとして使う</h1>
      <p class="header-sub">ホーム画面への追加・オフライン・データの引っ越し</p>
    </header>

    <section aria-labelledby="install-status-title">
      <div class="section-head"><h2 id="install-status-title">この端末の状態</h2></div>
      <div class="card note-card install-status">
        <div class="info-row"><span>開き方</span><span>${standalone ? 'ホーム画面のアプリ' : 'ブラウザ'}</span></div>
        <div class="info-row"><span>オフライン対応</span><span data-role="offline">確認中…</span></div>
        <div class="info-row"><span>画像の読み取り</span><span data-role="ocr">確認中…</span></div>
        <div class="info-row"><span>開いているアドレス</span><span class="install-address">${escapeHTML(address)}</span></div>
      </div>
      <p class="list-caption">家計簿のデータは、<strong>開いているアドレスごと・ブラウザごと</strong>に、この端末の中に別々に保存されます。インターネットには送られません。</p>
      <div class="install-action" data-role="install-action" hidden>
        <button type="button" class="btn btn-primary btn-small" data-action="install">💻 このパソコンにアプリとして追加</button>
      </div>
    </section>

    <section aria-labelledby="install-ios-title">
      <div class="section-head"><h2 id="install-ios-title">iPhone のホーム画面に追加する</h2></div>
      <div class="card notice-card">
        <ol class="guide-steps">
          <li><strong>Safari</strong> で、公開した My Money のアドレス（<strong>https://</strong> で始まるもの）を開きます。</li>
          <li>画面の下（または上）にある<strong>共有ボタン</strong>（四角から矢印が出ているマーク）を押します。</li>
          <li>メニューを下にスクロールして、<strong>「ホーム画面に追加」</strong>を押します。</li>
          <li>名前が「My Money」になっていることを確かめて、<strong>「追加」</strong>を押します。</li>
          <li>これからは、<strong>ホーム画面の「My Money」のアイコン</strong>から開いてください。</li>
        </ol>
        ${isIOS() && !standalone ? `<p class="guide-now">${isHttps ? '👉 いま Safari で開いています。上の手順で、ホーム画面に追加できます。' : '👉 いまのアドレスは http なので、ホーム画面に追加してもオフラインでは使えません。https のアドレスで開いてください。'}</p>` : ''}
      </div>
      <div class="card notice-card backup-warning" role="note">
        <p class="notice-title">⚠️ iPhone での大切な注意</p>
        <ul class="backup-warning-list">
          <li><strong>Safari で開いたときと、ホーム画面のアイコンから開いたときでは、データが別々になります</strong>（iPhone の仕様）。いつもアイコンから開いてください。</li>
          <li><strong>ホーム画面のアイコンを削除すると、そのデータも消えます。</strong>削除する前に、必ず「すべてのデータ」をバックアップしてください。</li>
          <li>Safari だけで使っていると、しばらく開かなかったときに、iPhone がデータを消すことがあります。ホーム画面のアイコンから使うのがおすすめです。</li>
          <li>パソコンの <code>python server.py --lan</code> で開いた http のアドレスは確認用です。そこで入力したデータは、https のアドレスとは別になります。</li>
        </ul>
      </div>
    </section>

    <section aria-labelledby="install-pc-title">
      <div class="section-head"><h2 id="install-pc-title">パソコン（Windows）で使う</h2></div>
      <div class="card notice-card">
        <ul class="guide-list">
          <li>いままでどおり、<strong>start.bat</strong> をダブルクリックして開けます（<code>http://localhost:8000/</code>）。</li>
          <li>一度開いたあとは、黒い画面（サーバー）が止まっていても、同じアドレスやブックマークから開けます（オフライン対応）。アプリの更新は、start.bat で開いたときに反映されます。</li>
          <li>Edge・Chrome では、アドレスバーの右にある<strong>「アプリをインストール」</strong>ボタン（またはメニューの「アプリ」）から、デスクトップやスタートメニューに追加できます。</li>
          <li>公開したアドレス（https://〜）をパソコンで開くと、<code>localhost:8000</code> とは<strong>別の空の家計簿</strong>になります。どちらか一方を使い続けてください。</li>
        </ul>
      </div>
    </section>

    <section aria-labelledby="install-move-title">
      <div class="section-head"><h2 id="install-move-title">データを引っ越す</h2></div>
      <div class="card notice-card">
        <p class="notice-text">iPhone ⇄ パソコン、http → https など、使う場所を変えるときの手順です。</p>
        <ol class="guide-steps">
          <li>今まで使っていた方で、「バックアップ・CSV出力」の<strong>「すべてのデータ」</strong>を保存します。</li>
          <li>そのファイルを、新しく使う端末に移します。</li>
          <li>新しく使う方で、「バックアップ・CSV出力」の<strong>「バックアップファイルを選ぶ」</strong>から、内容を確かめて復元します。</li>
        </ol>
        <a class="btn btn-secondary btn-small install-link" href="#/backup">💾 バックアップ・CSV出力を開く</a>
      </div>
      <p class="list-caption">ファイルは、自分の端末どうしで直接やり取りする方法（Mac なら AirDrop、USBメモリなど）がいちばん安全です。iCloud Drive・OneDrive・メールなどで移すと、ファイルはそのサービスのサーバーに保存されます。移し終わったら削除してください。</p>
    </section>

    <section aria-labelledby="install-offline-title">
      <div class="section-head"><h2 id="install-offline-title">オフラインでできること</h2></div>
      <div class="card notice-card">
        <ul class="guide-list">
          <li>記録・編集・カレンダー・予算・グラフ・バックアップ・CSV出力は、すべて端末の中で動くので、<strong>オフラインでも使えます</strong>。</li>
          <li>画像からの入力（文字の読み取り）は、一度インターネットにつながっているときに使うと、そのあとはオフラインでも使えます。</li>
          <li>アプリの更新は、インターネットにつながっているときに開くと、自動で最新になります。</li>
        </ul>
      </div>
    </section>`;

  // オフライン対応の状態は、画面を表示したあとで調べて書き込む（表示を待たせない）
  offlineStatus().then((status) => {
    const offlineEl = root.querySelector('[data-role="offline"]');
    const ocrEl = root.querySelector('[data-role="ocr"]');
    if (offlineEl) offlineEl.textContent = offlineStatusText(status);
    if (ocrEl) ocrEl.textContent = ocrText(status);
  });

  /* ---------------- パソコン：アプリとして追加 ---------------- */
  const actionEl = root.querySelector('[data-role="install-action"]');
  const updateInstallButton = () => {
    actionEl.hidden = standalone || !canPromptInstall();
  };
  updateInstallButton();
  ctx.onLeave(onInstallAvailabilityChange(updateInstallButton));

  root.addEventListener('click', async (event) => {
    if (event.target.closest('[data-action="back"]')) {
      ctx.goBack('#/menu');
      return;
    }
    if (event.target.closest('[data-action="install"]')) {
      const outcome = await promptInstall();
      if (outcome === 'accepted') showToast('💻 アプリとして追加しました');
      updateInstallButton();
    }
  });
}
