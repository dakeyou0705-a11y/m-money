// =============================================================
// views/backup.js : バックアップ・データ管理の画面【STEP 9-1】
//   #/backup          バックアップ（ファイルに保存）・復元（ファイルを選ぶ）・CSV出力・お知らせの設定
//   #/backup/restore  復元の確認画面（ファイルの中身と、今の端末のデータを比べてから復元する）
// 【STEP 9-3】iPhone など、共有メニューでファイルを渡せる端末では「共有メニューで保存」ボタンも表示します。
//
// ・ファイルの作成・読み取りは、すべてこの端末の中で行います（インターネットには何も送りません）。
// ・ファイルを選んだだけでは、データは何も変わりません。確認画面で「復元する」を押し、
//   もう一度確認したときにはじめて変わります（今のデータを誤って消さないため）。
// =============================================================

import {
  BACKUP_KINDS,
  BackupError,
  analyzeRestore,
  backupKindInfo,
  canShareFiles,
  countStores,
  countsText,
  downloadFile,
  getLastBackups,
  getReminderSettings,
  prepareBackupShare,
  readBackupFile,
  rememberRestoreMessage,
  restoreBackup,
  saveBackupFile,
  setReminderEnabled,
  shareBackupFile,
  REMINDER_DAYS,
} from '../backup.js';
import { BOM, availablePeriods, buildTransactionsCSV, csvFileName, filterByPeriod } from '../csv.js';
import { listAllTransactions, summarize } from '../transactions.js';
import { alertDialog, confirmDialog, showToast } from '../ui.js';
import { escapeHTML, formatDateTime, formatMonthLabel, formatYen, todayString } from '../utils.js';
import { detailNavHTML, iconBadge } from './components.js';

/** 選んだバックアップファイル（確認画面へ渡す。この画面の中だけで使い、どこにも保存しない） */
let pending = null;

/** ファイルの大きさ「12 KB」「1.2 MB」 */
function sizeText(bytes) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.ceil(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const lastText = (iso) => (iso ? formatDateTime(iso) : 'まだ保存していません');

/* =============================================================
 * バックアップ・データ管理（#/backup）
 * ============================================================= */

export async function renderBackup(root, ctx) {
  const today = todayString();
  const [counts, last, reminder, transactions] = await Promise.all([countStores(), getLastBackups(), getReminderSettings(), listAllTransactions()]);
  const periods = availablePeriods(transactions);
  // CSV の期間（最初は「今月」。今月の記録がなければ、記録がある最新の月）
  const thisMonth = today.slice(0, 7);
  const canShare = canShareFiles(); // 共有メニューでファイルを渡せる端末か【STEP 9-3】
  let shareFile = null; // 共有メニューに渡すために作ったファイル（もう一度押したときに使う）
  let period = { type: 'month', value: periods.months.includes(thisMonth) || !periods.months.length ? thisMonth : periods.months[0] };

  const kindRow = (kind) => `
    <li>
      <button type="button" class="row backup-row" data-kind="${kind.id}">
        ${iconBadge({ icon: kind.icon, color: kind.color })}
        <span class="row-main">
          <span class="row-title">${escapeHTML(kind.label)}${kind.id === 'all' ? '<span class="badge backup-badge">おすすめ</span>' : ''}</span>
          <span class="row-sub backup-sub">${escapeHTML(kind.id === 'all' ? countsText(counts, ['transactions', 'plans', 'accounts', 'recurrings']) + ' など' : countsText(counts, kind.stores))}</span>
          <span class="row-sub backup-sub" data-last="${kind.id}">最終：${escapeHTML(lastText(last[kind.id]))}</span>
        </span>
        <span class="backup-save" aria-hidden="true">保存</span>
      </button>
    </li>`;

  root.innerHTML = `
    ${detailNavHTML({ backLabel: 'メニュー' })}
    <header class="large-header">
      <h1>バックアップ</h1>
      <p class="header-sub">データの保存・復元・CSV出力</p>
    </header>

    <section aria-labelledby="backup-title">
      <div class="section-head"><h2 id="backup-title">ファイルに保存（バックアップ）</h2></div>
      <ul class="list card">${BACKUP_KINDS.map(kindRow).join('')}</ul>
      <p class="list-caption">押すと、JSON形式のファイルを保存します（パソコンは「ダウンロード」フォルダ、iPhoneは「ファイル」アプリの「ダウンロード」）。機種変更やiPhone ⇄ パソコンの移行には「すべてのデータ」を使ってください。</p>
      ${
        canShare
          ? `
      <div class="card notice-card share-card">
        <p class="notice-title">📤 共有メニューで保存（iPhone向け）</p>
        <p class="notice-text">「すべてのデータ」のファイルを共有メニューに渡します。「"ファイル"に保存」を選ぶと、好きな場所に保存できます。ホーム画面のアプリで保存がうまくいかないときにも使えます。</p>
        <button type="button" class="btn btn-secondary btn-small" data-action="share">📤 すべてのデータを共有メニューで保存</button>
      </div>`
          : ''
      }
      <div class="card notice-card backup-warning" role="note">
        <p class="notice-title">⚠️ バックアップファイルの取り扱い</p>
        <ul class="backup-warning-list">
          <li>家計簿・残高などの大切な情報が入っています（パスワード・カード番号・暗証番号は入っていません）。</li>
          <li>ほかの人に送ったり、SNS・チャットに貼ったりしないでください。</li>
          <li>自分だけが使うパソコン・iPhoneに保存し、いらなくなった古いファイルは削除してください。</li>
          <li>iPhone ⇄ パソコンでファイルを移すときは、AirDrop・USBケーブルなど、自分の端末どうしで直接やり取りする方法がおすすめです。</li>
        </ul>
      </div>
    </section>

    <section aria-labelledby="restore-title">
      <div class="section-head"><h2 id="restore-title">ファイルから戻す（復元）</h2></div>
      <div class="card notice-card backup-pick">
        <p class="notice-text">保存したバックアップファイル（my-money-…json）を選んでください。選んだだけでは何も変わりません。次の画面で中身を確認してから復元します。</p>
        <label class="btn btn-secondary btn-small backup-file-btn" for="backup-file" data-role="pick-label">📂 バックアップファイルを選ぶ</label>
        <input id="backup-file" class="visually-hidden" type="file">
      </div>
    </section>

    <section aria-labelledby="csv-title">
      <div class="section-head"><h2 id="csv-title">CSV出力（家計簿）</h2></div>
      <div class="card notice-card csv-card">
        ${
          transactions.length
            ? `
        <div class="segmented csv-period" data-role="period-type" aria-label="期間">
          <button type="button" data-type="month">月</button>
          <button type="button" data-type="year">年</button>
          <button type="button" data-type="all">全期間</button>
        </div>
        <label class="csv-select" data-role="value-wrap">
          <span class="visually-hidden">出力する期間</span>
          <select data-role="period-value"></select>
        </label>
        <p class="csv-summary" data-role="csv-summary" aria-live="polite"></p>
        <button type="button" class="btn btn-primary btn-small" data-action="csv">📄 CSVファイルを保存</button>`
            : '<p class="notice-text">まだ取引がありません。家計簿に記録すると、CSVで出力できます。</p>'
        }
      </div>
      <p class="list-caption">Excel・Numbers・Googleスプレッドシートで開けます。列：日付・種類・金額・カテゴリー・小カテゴリー・店舗・商品・支払方法・口座・振替元・振替先・カード・投資商品・メモ。「=」「+」「-」「@」で始まる文字は、表計算ソフトで計算式として動かないよう、先頭に「'」を付けて出力します。CSVは見るための出力です（CSVから戻すことはできません。戻すときはバックアップファイルを使います）。</p>
    </section>

    <section aria-labelledby="reminder-title">
      <div class="section-head"><h2 id="reminder-title">お知らせ</h2></div>
      <div class="card form-group">
        <label class="form-row switch-row" for="backup-reminder">
          <span>バックアップのお知らせ<small>「すべてのデータ」を${REMINDER_DAYS}日以上保存していないとき、ホームに小さく表示します</small></span>
          <input id="backup-reminder" type="checkbox" class="switch" ${reminder.enabled ? 'checked' : ''}>
        </label>
      </div>
      <p class="list-caption">データはこの端末のブラウザの中だけに保存されています。ブラウザのデータを消したり、端末が故障したりすると元に戻せないため、ときどきバックアップしてください。</p>
    </section>`;

  /* ---------------- CSV の期間 ---------------- */
  const typeEl = root.querySelector('[data-role="period-type"]');
  const valueWrap = root.querySelector('[data-role="value-wrap"]');
  const valueEl = root.querySelector('[data-role="period-value"]');
  const summaryEl = root.querySelector('[data-role="csv-summary"]');

  function periodItems() {
    return filterByPeriod(transactions, period);
  }

  function updatePeriod() {
    if (!typeEl) return;
    typeEl.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.type === period.type)));
    valueWrap.hidden = period.type === 'all';
    if (period.type === 'month') {
      const months = periods.months.includes(period.value) ? periods.months : [period.value, ...periods.months];
      valueEl.innerHTML = months.map((m) => `<option value="${m}" ${m === period.value ? 'selected' : ''}>${formatMonthLabel(m)}</option>`).join('');
    } else if (period.type === 'year') {
      valueEl.innerHTML = periods.years.map((y) => `<option value="${y}" ${y === period.value ? 'selected' : ''}>${y}年</option>`).join('');
    }
    const items = periodItems();
    const { income, refund, expense } = summarize(items);
    const others = items.filter((t) => t.type !== 'income' && t.type !== 'expense').length;
    summaryEl.textContent = items.length
      ? `${items.length}件（収入 ${formatYen(income)}${refund ? `・返金など ${formatYen(refund)}` : ''}・支出 ${formatYen(expense)}${others ? `・振替と投資 ${others}件` : ''}）`
      : 'この期間の取引はありません。';
    root.querySelector('[data-action="csv"]').disabled = items.length === 0;
  }

  typeEl?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-type]');
    if (!button) return;
    const type = button.dataset.type;
    if (type === period.type) return;
    if (type === 'month') period = { type, value: periods.months[0] || thisMonth };
    else if (type === 'year') period = { type, value: periods.years[0] };
    else period = { type: 'all' };
    updatePeriod();
  });
  valueEl?.addEventListener('change', () => {
    period = { ...period, value: valueEl.value };
    updatePeriod();
  });
  updatePeriod();

  /* ---------------- ボタン ---------------- */
  let busy = false;
  root.addEventListener('click', async (event) => {
    if (event.target.closest('[data-action="back"]')) {
      ctx.goBack('#/menu');
      return;
    }
    if (busy) return;

    // 共有メニューで保存【STEP 9-3】
    // ・共有メニューは「ボタンを押した直後」にしか開けないため、ファイルを作るのに時間がかかって開けなかったときは、
    //   作ったファイルを覚えておき、もう一度押してもらう（2回目はすぐに開ける）
    const shareButton = event.target.closest('[data-action="share"]');
    if (shareButton) {
      busy = true;
      const defaultText = '📤 すべてのデータを共有メニューで保存';
      try {
        const prepared = shareFile && Date.now() - shareFile.preparedAt < 60_000 ? shareFile : await prepareBackupShare('all');
        let result;
        try {
          result = await shareBackupFile(prepared);
        } catch (error) {
          if (error?.name === 'NotAllowedError' && prepared !== shareFile) {
            shareFile = prepared;
            shareButton.textContent = '📤 準備ができました。もう一度押してください';
            return;
          }
          throw error;
        }
        shareFile = null;
        shareButton.textContent = defaultText;
        if (result === 'shared') {
          const lastEl = root.querySelector('[data-last="all"]');
          if (lastEl) lastEl.textContent = `最終：${lastText(prepared.exportedAt)}`;
          showToast(`📤 すべてのデータを共有メニューに渡しました（${sizeText(prepared.size)}）`);
        }
      } catch (error) {
        console.error(error);
        shareFile = null;
        shareButton.textContent = defaultText;
        showToast(`共有メニューを開けませんでした：${error.message}。上の「すべてのデータ」から保存してください`, { type: 'error' });
      } finally {
        busy = false;
      }
      return;
    }

    // バックアップを保存
    const kindButton = event.target.closest('[data-kind]');
    if (kindButton) {
      busy = true;
      try {
        const kind = backupKindInfo(kindButton.dataset.kind);
        const result = await saveBackupFile(kind.id);
        const lastEl = root.querySelector(`[data-last="${kind.id}"]`);
        if (lastEl) lastEl.textContent = `最終：${lastText(result.exportedAt)}`;
        showToast(`💾 ${kind.label}を保存しました（${sizeText(result.size)}）`);
      } catch (error) {
        console.error(error);
        showToast(`保存できませんでした：${error.message}`, { type: 'error' });
      } finally {
        busy = false;
      }
      return;
    }

    // CSV を保存
    if (event.target.closest('[data-action="csv"]')) {
      const items = periodItems();
      if (!items.length) return;
      const fileName = csvFileName(period, today);
      downloadFile(fileName, BOM + buildTransactionsCSV(items), 'text/csv;charset=utf-8');
      showToast(`📄 CSVを保存しました（${items.length}件）`);
    }
  });

  // お知らせのオン・オフ
  root.querySelector('#backup-reminder').addEventListener('change', async (event) => {
    await setReminderEnabled(event.target.checked);
    showToast(event.target.checked ? 'バックアップのお知らせをオンにしました' : 'バックアップのお知らせをオフにしました');
  });

  /* ---------------- 復元するファイルを選ぶ ---------------- */
  const fileInput = root.querySelector('#backup-file');
  const pickLabel = root.querySelector('[data-role="pick-label"]');
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = ''; // 同じファイルをもう一度選んでも反応するように
    if (!file || busy) return;
    busy = true;
    const original = pickLabel.textContent;
    pickLabel.textContent = '読み込み中…';
    try {
      const backup = await readBackupFile(file);
      pending = { backup, fileName: file.name, fileSize: file.size };
      location.hash = '#/backup/restore';
    } catch (error) {
      console.error(error);
      await alertDialog({
        title: 'このファイルは復元できません',
        message: error instanceof BackupError ? `${error.message}\n今のデータは変わっていません。` : `ファイルを読み込めませんでした（${error.message}）。今のデータは変わっていません。`,
      });
    } finally {
      busy = false;
      pickLabel.textContent = original;
    }
  });
}

/* =============================================================
 * 復元の確認（#/backup/restore）
 * ============================================================= */

export async function renderRestoreConfirm(root, ctx) {
  if (!pending) {
    // ページを再読み込みした場合など：選んだファイルは覚えていないので、選び直してもらう
    ctx.replace('#/backup');
    return;
  }
  const { backup, fileName, fileSize } = pending;
  ctx.onLeave(() => {
    pending = null; // 確認画面を離れたら、選んだファイルの中身を手放す（もう一度選び直してもらう）
  });
  const today = todayString();
  const analysis = await analyzeRestore(backup, today);
  const kind = analysis.kind;
  const full = analysis.full;

  const fullTable = () => `
    <table class="restore-table">
      <thead><tr><th scope="col">項目</th><th scope="col">今の端末</th><th scope="col">ファイル</th></tr></thead>
      <tbody>
        ${analysis.rows
          .map(
            (r) => `<tr class="${r.current !== r.file ? 'is-diff' : ''}"><th scope="row">${escapeHTML(r.label)}</th><td>${r.current}件</td><td>${r.file}件</td></tr>`,
          )
          .join('')}
      </tbody>
    </table>`;

  const mergeTable = () => `
    <table class="restore-table is-merge">
      <thead><tr><th scope="col">項目</th><th scope="col">追加</th><th scope="col">上書き</th><th scope="col">同じ</th><th scope="col">追加しない</th></tr></thead>
      <tbody>
        ${analysis.rows
          .map(
            (r) =>
              `<tr><th scope="row">${escapeHTML(r.label)}<small>ファイル ${r.file}件・今 ${r.current}件</small></th><td>${r.added}</td><td class="${r.replaced ? 'is-warn' : ''}">${r.replaced}</td><td>${r.same}</td><td>${r.skipped}</td></tr>`,
          )
          .join('')}
      </tbody>
    </table>`;

  const totals = full
    ? null
    : analysis.rows.reduce(
        (sum, r) => ({ added: sum.added + r.added, replaced: sum.replaced + r.replaced, same: sum.same + r.same, skipped: sum.skipped + r.skipped }),
        { added: 0, replaced: 0, same: 0, skipped: 0 },
      );
  const nothingToDo = !full && totals.added + totals.replaced === 0;

  const notes = [];
  if (!full) {
    notes.push('同じIDのデータはファイルの内容で上書きし、それ以外は追加します。この端末にだけあるデータは消しません。');
    if (totals.skipped) {
      notes.push(`「追加しない」${totals.skipped}件：同じ名前の分類辞書や、同じ締め分のカードの引き落とし・給料の記録が、この端末にすでにあるため追加しません（二重登録の防止）。`);
    }
    if (analysis.rebuilt) {
      notes.push(
        `定期設定${analysis.rebuilt}件を追加・上書きします。その設定の今日以降のまだ実績にしていない予定は、復元した設定の内容で作り直します（同じ予定が2つできることはありません。過去の予定と実績は変わりません）。`,
      );
    }
    if (analysis.missing.count) {
      notes.push(
        `⚠️ ${analysis.missing.count}件のデータが、この端末にない${analysis.missing.labels.join('・')}を使っています。復元すると「（削除された口座）」などと表示されます。口座や資産もそろえたいときは「すべてのデータ」のバックアップを使ってください。`,
      );
    }
  }

  root.innerHTML = `
    <header class="nav-bar">
      <button type="button" class="nav-btn" data-action="cancel">キャンセル</button>
      <h1 class="nav-title">復元の確認</h1>
      <span></span>
    </header>

    <div class="card note-card">
      <div class="info-row"><span>ファイル</span><span class="restore-file">${escapeHTML(fileName)}</span></div>
      <div class="info-row"><span>種類</span><span>${escapeHTML(kind.label)}</span></div>
      <div class="info-row"><span>作成日時</span><span>${escapeHTML(formatDateTime(backup.exportedAt))}</span></div>
      <div class="info-row"><span>大きさ</span><span>${sizeText(fileSize)}</span></div>
    </div>

    ${
      full
        ? `
    <section class="card notice-card restore-alert" role="alert">
      <p class="notice-title">今の端末のデータは、すべて置き換わります</p>
      <p class="notice-text">今のデータ（取引・資産・予定・設定など）はすべて消えて、${escapeHTML(formatDateTime(backup.exportedAt))} のバックアップの内容になります。「すべてのデータ」のファイルは、置き換えでのみ復元できます。</p>
    </section>
    <h3 class="group-heading">件数の比べ（色付きの行は件数が変わります）</h3>
    <div class="card restore-table-card">${fullTable()}</div>`
        : `
    <h3 class="group-heading">復元する内容（件数）</h3>
    <div class="card restore-table-card">${mergeTable()}</div>
    ${notes.map((n) => `<p class="hint restore-note">${escapeHTML(n)}</p>`).join('')}`
    }

    ${
      nothingToDo
        ? `<p class="hint restore-note">ファイルの内容は、すべてこの端末と同じか、追加しないものです。復元しても何も変わりません。</p>
           <div class="form-actions"><button type="button" class="btn btn-secondary" data-action="cancel">戻る</button></div>`
        : `
    <h3 class="group-heading">復元の前に</h3>
    <div class="card form-group">
      <label class="form-row switch-row" for="restore-safety">
        <span>今のデータを先に保存する（おすすめ）<small>復元の前に、今のデータを「すべてのデータ」のバックアップファイルとして保存します。元に戻したいときは、そのファイルを復元します。</small></span>
        <input id="restore-safety" type="checkbox" class="switch" checked>
      </label>
    </div>

    <div class="form-actions">
      <button type="button" class="btn ${full ? 'btn-danger' : 'btn-primary'}" data-action="restore">${full ? 'すべて置き換えて復元する' : '追加・上書きして復元する'}</button>
      <button type="button" class="btn btn-secondary" data-action="cancel">キャンセル</button>
    </div>`
    }`;

  let busy = false;

  async function runRestore(button) {
    // 1. 今のデータを先に保存する（オンのとき）
    if (root.querySelector('#restore-safety')?.checked) {
      let saved;
      try {
        saved = await saveBackupFile('all', { name: 'before-restore', record: false });
      } catch (error) {
        console.error(error);
        await alertDialog({ title: '今のデータを保存できませんでした', message: `${error.message}\n復元は行っていません。` });
        return;
      }
      const next = await confirmDialog({
        title: '今のデータを保存しました',
        message: `「${saved.fileName}」を保存しました。ファイルが保存されたことを確認してから、次へ進んでください。`,
        confirmText: '次へ',
        cancelText: 'やめる',
      });
      if (!next) return;
    }

    // 2. 最後の確認（もう一度）
    const ok = full
      ? await confirmDialog({
          title: '本当にすべて置き換えますか？',
          message: `今の端末のデータはすべて消えて、${formatDateTime(backup.exportedAt)} のバックアップの内容になります。この操作は取り消せません。`,
          confirmText: 'すべて置き換える',
          danger: true,
        })
      : await confirmDialog({
          title: '追加・上書きしますか？',
          message: `追加 ${totals.added}件・上書き ${totals.replaced}件${totals.skipped ? `・追加しない ${totals.skipped}件` : ''}。この端末にだけあるデータは消しません。`,
          confirmText: '復元する',
          danger: totals.replaced > 0,
        });
    if (!ok) return;

    // 3. 復元する（失敗したら全部取り消し。今のデータは変わらない）
    button.textContent = '復元しています…';
    try {
      const result = await restoreBackup(backup, today);
      pending = null;
      rememberRestoreMessage(
        result.full
          ? `✅ ${kind.label}を復元しました（${formatDateTime(backup.exportedAt)} のバックアップ）`
          : `✅ ${kind.label}を復元しました（追加 ${result.added}件・上書き ${result.replaced}件）`,
      );
      // 画面に覚えているデータ（カテゴリー・口座など）を読み直すため、ホームを開き直す
      location.replace(`${location.pathname}${location.search}#/home`);
      location.reload();
    } catch (error) {
      console.error(error);
      await alertDialog({ title: '復元できませんでした', message: error.message });
    }
  }

  root.addEventListener('click', async (event) => {
    if (busy) return;
    if (event.target.closest('[data-action="cancel"]')) {
      pending = null;
      ctx.goBack('#/backup');
      return;
    }
    const button = event.target.closest('[data-action="restore"]');
    if (!button) return;
    busy = true;
    const label = button.textContent;
    button.disabled = true;
    try {
      await runRestore(button);
    } finally {
      busy = false;
      if (document.contains(button)) {
        button.disabled = false;
        button.textContent = label;
      }
    }
  });
}
