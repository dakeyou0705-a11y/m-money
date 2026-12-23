// =============================================================
// menu.js : メニュー画面  #/menu
// 各機能への入口と、データの保存状況を表示します。
// 【STEP 8】「予算・貯金目標」の入口と、データの件数を追加しました。
// 【STEP 9-1】「バックアップ」の入口と、最終バックアップ日時を追加しました。
// 【STEP 9-2】「グラフ・分析」の入口を追加しました。
// 【STEP 9-3】「アプリとして使う」の入口と、開き方・オフライン対応の状態を追加しました。
// 【STEP 10-1】「貯金シミュレーション」の入口を追加しました。
// 【STEP 10-4】「メモ・やること」の入口を追加しました。
// =============================================================

import { getAccounts, getHoldings } from '../assets.js';
import { categoriesOfType } from '../categories.js';
import { DICT_KINDS, getDictionary } from '../dictionary.js';
import { listAllPlans } from '../plans.js';
import { listMemos } from '../memos.js';
import { getCards } from '../cards.js';
import { getJobs, listAllShifts } from '../jobs.js';
import { getRecurrings } from '../recurrings.js';
import { getLabels } from '../labels.js';
import { getBudgetRecords, hasBudgetIn } from '../budgets.js';
import { getGoals } from '../goals.js';
import { listAllTransactions } from '../transactions.js';
import { getLastBackups } from '../backup.js';
import { isStandalone, offlineStatus, offlineStatusText } from '../pwa.js';
import { currentMonthKey, escapeHTML, formatDateTime } from '../utils.js';
import { iconBadge } from './components.js';

export async function renderMenu(root) {
  const [transactions, plans, shifts, memos] = await Promise.all([listAllTransactions(), listAllPlans(), listAllShifts(), listMemos()]);
  const openMemoCount = memos.filter((m) => !m.done).length; // まだ済んでいないメモ・やること【STEP 10-4】
  // まだ実績にしていない予定（「その他」の予定は実績にしないので数えない）
  const openPlanCount = plans.filter((p) => p.status !== 'done' && p.kind !== 'event').length;
  const storage = await storageInfo();
  const standalone = isStandalone(); // ホーム画面のアプリとして開いているか【STEP 9-3】
  const lastBackup = (await getLastBackups()).all || null; // 「すべてのデータ」を最後に保存した日時【STEP 9-1】
  const recurringList = getRecurrings();
  const activeRecurrings = recurringList.filter((r) => r.active).length;
  const recurringSub = recurringList.length
    ? `有効 ${activeRecurrings}件${recurringList.length > activeRecurrings ? `・停止中 ${recurringList.length - activeRecurrings}件` : ''}`
    : '毎月の給料・家賃・サブスク・NISA積立など';
  // 分類辞書【STEP 5】
  const dictionary = getDictionary();
  const categoryCount = categoriesOfType('expense').length + categoriesOfType('income').length;
  const dictionarySub = dictionary.length
    ? DICT_KINDS.map((k) => `${k.short} ${dictionary.filter((e) => e.kind === k.id).length}件`).join('・')
    : '店舗・商品ごとのカテゴリー、カテゴリーの追加・編集';
  // 予算・貯金目標【STEP 8】
  const goalCount = getGoals().length;
  const budgetSub =
    hasBudgetIn(currentMonthKey()) || goalCount
      ? [hasBudgetIn(currentMonthKey()) ? '今月の予算あり' : '今月の予算なし', goalCount ? `貯金目標 ${goalCount}件` : ''].filter(Boolean).join('・')
      : '月間予算・カテゴリー別予算・貯金目標';

  const link = (href, icon, color, title, sub = '') => `
    <li>
      <a class="row" href="${href}">
        ${iconBadge({ icon, color })}
        <span class="row-main">
          <span class="row-title">${escapeHTML(title)}</span>
          ${sub ? `<span class="row-sub">${escapeHTML(sub)}</span>` : ''}
        </span>
        <span class="row-chevron" aria-hidden="true">›</span>
      </a>
    </li>`;

  root.innerHTML = `
    <header class="large-header">
      <h1>メニュー</h1>
    </header>

    <section>
      <div class="section-head"><h2>記録する</h2></div>
      <ul class="list card">
        ${link('#/text', '✍️', 'pink', '文章で入力', '「昼食に850円使った」「今月の食費は？」など')}
        ${link('#/image', '📷', 'teal', '画像から入力', 'レシート・銀行アプリ・証券アプリの画面を読み取る')}
        ${link('#/add/expense', '🧾', 'red', '支出・収入を記録')}
        ${link('#/add/transfer', '🔁', 'blue', '振替を記録', '銀行→財布、カードの引き落とし など')}
        ${link('#/add/invest', '📈', 'indigo', '投資を記録', 'NISA積立・購入・売却')}
        ${link('#/plan/new', '🗓️', 'purple', '予定を追加', '給料日・引き落とし日・イベント など')}
        ${link('#/shift/new', '🕘', 'teal', 'シフトを追加', '働いた日・時間から給料の見込みを計算')}
      </ul>
    </section>

    <section>
      <div class="section-head"><h2>管理する</h2></div>
      <ul class="list card">
        ${link('#/budget', '🎯', 'red', '予算・貯金目標', budgetSub)}
        ${link('#/simulation', '🔮', 'purple', '貯金シミュレーション', 'バイト・支出の予定から、これからの貯金額を表とグラフで')}
        ${link('#/analysis', '📊', 'indigo', 'グラフ・分析', '収支・資産の推移・カテゴリー別・投資損益（月別・年別）')}
        ${link('#/calendar', '📅', 'purple', 'カレンダー', `月・週・日の表示${openPlanCount ? `／未実績の予定 ${openPlanCount}件` : ''}`)}
        ${link('#/memos', '📝', 'yellow', 'メモ・やること', memos.length ? `まだのもの ${openMemoCount}件${memos.length > openMemoCount ? `・済み ${memos.length - openMemoCount}件` : ''}` : '日付が決まっていないこと・買いたいもの など')}
        ${link('#/recurrings', '🔁', 'cyan', '定期設定', recurringSub)}
        ${link('#/labels', '🏷️', 'green', '予定のラベル', getLabels().length ? `${getLabels().map((l) => l.name).join('・')}` : '予定を色分けする名前と色（学校・バイトなど）')}
        ${link('#/dictionary', '📖', 'brown', '分類辞書', dictionarySub)}
        ${link('#/shifts', '💴', 'teal', 'シフト・給料', 'バイト先・シフト・給料の見込みと実際の給料')}
        ${link('#/assets', '💳', 'orange', 'クレジットカード', getCards().length ? `${getCards().length}枚・締め日と引き落とし日` : '締め日・引き落とし日の設定')}
        ${link('#/history', '📒', 'orange', '家計簿（取引の履歴）')}
        ${link('#/assets', '👛', 'green', '資産管理', '現金・銀行・投資・NISA')}
        ${link('#/account/new/bank', '🏦', 'blue', '口座・資産を追加')}
        ${link('#/holding/new', '📊', 'indigo', '投資商品を追加')}
      </ul>
    </section>

    <section>
      <div class="section-head"><h2>データ</h2></div>
      <ul class="list card">
        ${link('#/backup', '💾', 'blue', 'バックアップ・CSV出力', `最終：${lastBackup ? formatDateTime(lastBackup) : 'まだ保存していません'}`)}
        ${link('#/install', '📲', 'green', 'アプリとして使う', standalone ? 'ホーム画面のアプリで開いています・データの引っ越し' : 'iPhoneのホーム画面に追加・オフライン・データの引っ越し')}
      </ul>
      <div class="card note-card">
        <div class="info-row"><span>保存場所</span><span>この端末のブラウザの中</span></div>
        <div class="info-row"><span>最終バックアップ（すべてのデータ）</span><span>${escapeHTML(lastBackup ? formatDateTime(lastBackup) : 'まだありません')}</span></div>
        <div class="info-row"><span>取引</span><span>${transactions.length}件</span></div>
        <div class="info-row"><span>予定</span><span>${plans.length}件</span></div>
        <div class="info-row"><span>メモ・やること</span><span>${memos.length}件</span></div>
        <div class="info-row"><span>定期設定</span><span>${recurringList.length}件</span></div>
        <div class="info-row"><span>予算の設定・貯金目標</span><span>${getBudgetRecords().length}件・${goalCount}件</span></div>
        <div class="info-row"><span>分類辞書・カテゴリー</span><span>${dictionary.length}件・${categoryCount}件</span></div>
        <div class="info-row"><span>口座・資産</span><span>${getAccounts().length}件</span></div>
        <div class="info-row"><span>投資商品</span><span>${getHoldings().length}件</span></div>
        <div class="info-row"><span>クレジットカード</span><span>${getCards().length}件</span></div>
        <div class="info-row"><span>バイト先・シフト</span><span>${getJobs().length}件・${shifts.length}件</span></div>
        <div class="info-row"><span>使用している容量</span><span>${escapeHTML(storage.usage)}</span></div>
        <div class="info-row"><span>ブラウザによる自動削除の防止</span><span>${escapeHTML(storage.persisted)}</span></div>
        <div class="info-row"><span>開き方</span><span>${standalone ? 'ホーム画面のアプリ' : 'ブラウザ'}</span></div>
        <div class="info-row"><span>オフライン対応</span><span data-role="offline-status">確認中…</span></div>
      </div>
      <p class="list-caption">データは外部のサーバーには送信されません。ブラウザのデータを消したり端末が故障したりすると元に戻せないため、ときどき「バックアップ」で「すべてのデータ」をファイルに保存してください。</p>
    </section>`;

  // オフライン対応の状態は、画面を表示したあとで調べて書き込む（表示を待たせない）【STEP 9-3】
  offlineStatus().then((status) => {
    const el = root.querySelector('[data-role="offline-status"]');
    if (el) el.textContent = offlineStatusText(status);
  });
}

async function storageInfo() {
  const info = { usage: '—', persisted: '確認できません' };
  try {
    if (navigator.storage?.estimate) {
      const { usage } = await navigator.storage.estimate();
      if (Number.isFinite(usage)) info.usage = usage < 1024 * 1024 ? `${Math.ceil(usage / 1024)} KB` : `${(usage / 1024 / 1024).toFixed(1)} MB`;
    }
    if (navigator.storage?.persisted) info.persisted = (await navigator.storage.persisted()) ? '有効' : '未設定';
  } catch {
    /* 確認できなくても問題ない */
  }
  return info;
}
