// =============================================================
// dictionary.js（画面）: 分類辞書の画面  #/dictionary[/store|product|service|unregistered|categories]【STEP 5】
//
// ・店舗・取引先／商品／サービス … 辞書に登録した名前と、そのカテゴリーの一覧（検索・追加・編集）
// ・未分類 … 家計簿の記録にある店舗・商品の名前のうち、辞書に登録されていないもの
// ・カテゴリー … 大カテゴリー・小カテゴリーの一覧（追加・編集・削除・並び替え）
//
// 辞書を変えても、過去の記録（家計簿）のカテゴリーは変わりません。
// =============================================================

import { categoriesOfType, categoryLabel, countCategoryUsage, findCategory, moveCategory } from '../categories.js';
import {
  applyDictionaryChanges,
  countRecordsByEntry,
  dictKindInfo,
  findUnregistered,
  getDictionary,
  normalizeName,
} from '../dictionary.js';
import { listAllTransactions } from '../transactions.js';
import { confirmDialog, showToast } from '../ui.js';
import { escapeHTML, formatShortDate } from '../utils.js';
import { emptyState, iconBadge } from './components.js';
import { usageText } from './category-form.js';

const TABS = [
  { id: 'store', label: '店舗' },
  { id: 'product', label: '商品' },
  { id: 'service', label: 'サービス' },
  { id: 'unregistered', label: '未分類' },
  { id: 'categories', label: 'カテゴリー' },
];

const KIND_TONES = { store: 'orange', product: 'green', service: 'indigo' };

const KIND_CAPTIONS = {
  store:
    '「店舗・取引先」の欄に入力した名前に使います。商品のルールがあるときは、商品のルールが優先されます。名前の一部が同じでも使います（例：「セブンイレブン」は「セブンイレブン渋谷店」にも使われます）。',
  product: '「商品・サービス」の欄に入力した名前に使います。店舗のルールより優先されます（同じお店でも、商品ごとに分類できます）。',
  service: '「店舗・取引先」「商品・サービス」のどちらの欄に入力しても使います（サブスク・公共料金など）。',
};

// カテゴリーの「並び替え」中か（ほかの画面へ移ったら元に戻す）
let reorderMode = false;

/** 新しく登録する画面へのリンク（名前やカテゴリーを最初から入れておける） */
export function newEntryHref({ kind = 'store', type = 'expense', name = '', categoryId = '', subcategoryId = '' } = {}) {
  const parts = [kind, type, name, categoryId, subcategoryId].map((p) => encodeURIComponent(p || '-'));
  return `#/dict/new/${parts.join('/')}`;
}

const typeBadge = (type) => (type === 'income' ? '<span class="badge tone-green">収入</span>' : '');

export async function renderDictionary(root, ctx) {
  const tab = TABS.some((t) => t.id === ctx.params[0]) ? ctx.params[0] : 'store';
  const transactions = await listAllTransactions();

  root.innerHTML = `
    <header class="large-header">
      <h1>分類辞書</h1>
    </header>

    <div class="segmented dict-tabs" data-role="tabs" aria-label="表示する一覧">
      ${TABS.map((t) => `<button type="button" data-tab="${t.id}" aria-pressed="${t.id === tab}">${t.label}</button>`).join('')}
    </div>

    <label class="search-box">
      <span class="visually-hidden">検索</span>
      <input type="search" data-role="search" placeholder="${tab === 'categories' ? 'カテゴリー名で検索' : '名前・カテゴリーで検索'}" enterkeyhint="search" autocomplete="off">
    </label>

    <div data-role="content"></div>
    <p class="list-caption" data-role="no-hit" hidden>検索に合うものはありません。</p>`;

  const content = root.querySelector('[data-role="content"]');
  const search = root.querySelector('[data-role="search"]');
  const noHit = root.querySelector('[data-role="no-hit"]');

  root.querySelector('[data-role="tabs"]').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-tab]');
    if (btn && btn.dataset.tab !== tab) ctx.replace(`#/dictionary/${btn.dataset.tab}`);
  });

  /** 検索：行の data-search に、入力した文字が含まれる行だけを表示する */
  const applySearch = () => {
    const words = normalizeName(search.value) ? search.value.split(/\s+/).map(normalizeName).filter(Boolean) : [];
    let shown = 0;
    let total = 0;
    content.querySelectorAll('[data-search]').forEach((row) => {
      const hit = words.every((w) => row.dataset.search.includes(w));
      row.hidden = !hit;
      total += 1;
      if (hit) shown += 1;
    });
    // 行がすべて隠れたグループ（カテゴリーの支出・収入など）は見出しごと隠す
    content.querySelectorAll('[data-search-group]').forEach((group) => {
      group.hidden = words.length > 0 && !group.querySelector('[data-search]:not([hidden])');
    });
    content.querySelectorAll('[data-hide-on-search]').forEach((el) => {
      el.hidden = words.length > 0;
    });
    noHit.hidden = !(words.length > 0 && total > 0 && shown === 0);
  };
  search.addEventListener('input', applySearch);

  if (tab === 'unregistered') await renderUnregistered(content, ctx, transactions);
  else if (tab === 'categories') await renderCategories(content, ctx, applySearch);
  else renderEntries(content, tab, transactions);
  applySearch();
}

/* ---------------- 店舗・商品・サービスの一覧 ---------------- */

function renderEntries(content, kind, transactions) {
  const info = dictKindInfo(kind);
  const list = getDictionary().filter((e) => e.kind === kind);
  const counts = countRecordsByEntry(transactions);
  const addRow = `<li data-hide-on-search><a class="row add-row" href="${newEntryHref({ kind })}"><span class="add-plus" aria-hidden="true">＋</span>${escapeHTML(info.label)}を追加</a></li>`;

  if (list.length === 0) {
    content.innerHTML = `
      ${emptyState({
        icon: info.icon,
        title: `${info.label}はまだ登録されていません`,
        message: `家計簿に記録するときに、${kind === 'store' ? '店舗・取引先' : '商品・サービス'}の名前を入力すると、選んだカテゴリーで自動で登録されます。過去の記録にある名前は「未分類」からまとめて登録できます。`,
        action: { href: newEntryHref({ kind }), label: `${info.label}を追加する` },
      })}
      <p class="list-caption">${escapeHTML(KIND_CAPTIONS[kind])}</p>`;
    return;
  }

  content.innerHTML = `
    <section>
      <div class="section-head"><h2>${escapeHTML(info.label)}（${list.length}件）</h2></div>
      <ul class="list card">
        ${list.map((entry) => entryRow(entry, counts.get(entry.id) || 0)).join('')}
        ${addRow}
      </ul>
    </section>
    <p class="list-caption">${escapeHTML(KIND_CAPTIONS[kind])}辞書を変えても、過去の記録のカテゴリーは変わりません。</p>`;
}

function entryRow(entry, count) {
  const category = findCategory(entry.categoryId);
  const label = categoryLabel(entry.categoryId, entry.subcategoryId);
  const sub = [label];
  if (count) sub.push(`記録 ${count}件`);
  return `
    <li data-search="${escapeHTML(normalizeName(`${entry.name} ${label}`))}">
      <a class="row" href="#/dict/${encodeURIComponent(entry.id)}">
        ${iconBadge(category || { icon: '❔', color: 'gray' })}
        <span class="row-main">
          <span class="row-title">${escapeHTML(entry.name)}</span>
          <span class="row-sub">${typeBadge(entry.type)}${escapeHTML(sub.join(' · '))}</span>
        </span>
        <span class="row-chevron" aria-hidden="true">›</span>
      </a>
    </li>`;
}

/* ---------------- 未分類 ---------------- */

async function renderUnregistered(content, ctx, transactions) {
  const list = findUnregistered(transactions);
  // まとめて登録できるのは、過去の記録がいつも同じカテゴリーで、同じ名前がまだ登録されていないものだけ
  const bulk = list.filter((u) => u.sameEveryTime && u.suggestion && !u.blockedBy);

  if (list.length === 0) {
    content.innerHTML = `
      ${emptyState({
        icon: '✅',
        title: '未分類の名前はありません',
        message: '家計簿の記録にある店舗・商品の名前は、すべて辞書のルールに当てはまっています。',
      })}
      <p class="list-caption">家計簿に記録するときに、まだ辞書にない店舗・商品の名前を入力すると、ここに表示されます（入力画面で「辞書に登録する」をオフにした場合）。</p>`;
    return;
  }

  content.innerHTML = `
    <p class="hint" data-hide-on-search>家計簿の記録にある店舗・商品の名前のうち、辞書のどのルールにも当てはまらないものです。タップすると、カテゴリーを選んで登録できます。「提案」は、過去の記録で一番多かったカテゴリーです。</p>
    ${
      bulk.length
        ? `<div class="button-row one" data-hide-on-search>
             <button type="button" class="btn btn-primary btn-small" data-action="bulk">提案どおりにまとめて登録（${bulk.length}件）</button>
           </div>`
        : ''
    }
    <section>
      <div class="section-head"><h2>未分類の名前（${list.length}件）</h2></div>
      <ul class="list card">${list.map(unregisteredRow).join('')}</ul>
    </section>
    <p class="list-caption">「まとめて登録」は、過去の記録がいつも同じカテゴリーだった名前だけを登録します。「カテゴリーが分かれています」の名前は、1件ずつカテゴリーを選んでください。登録しても、過去の記録のカテゴリーは変わりません。</p>`;

  content.querySelector('[data-action="bulk"]')?.addEventListener('click', async (event) => {
    const preview = bulk
      .slice(0, 5)
      .map((u) => `・${u.name} → ${categoryLabel(u.suggestion.categoryId, u.suggestion.subcategoryId)}`)
      .join('\n');
    const ok = await confirmDialog({
      title: `${bulk.length}件を辞書に登録しますか？`,
      message: `過去の記録でいつも同じカテゴリーだった名前を、そのカテゴリーで登録します。\n${preview}${bulk.length > 5 ? `\n…ほか${bulk.length - 5}件` : ''}\n登録した内容は、あとで変更・削除できます。過去の記録は変わりません。`,
      confirmText: '登録する',
    });
    if (!ok) return;
    event.target.disabled = true;
    try {
      const result = await applyDictionaryChanges(
        { add: bulk.map((u) => ({ kind: u.kind, type: u.type, name: u.name, ...u.suggestion })) },
        'history',
      );
      showToast(`📖 ${result.added}件を辞書に登録しました${result.skipped ? `（${result.skipped}件は登録済みのため飛ばしました）` : ''}`);
      ctx.replace(location.hash); // 画面を表示し直す
    } catch (error) {
      event.target.disabled = false;
      console.error(error);
      showToast(`登録できませんでした：${error.message}`, { type: 'error' });
    }
  });
}

function unregisteredRow(u) {
  const kind = dictKindInfo(u.kind);
  const suggestion = u.suggestion ? categoryLabel(u.suggestion.categoryId, u.suggestion.subcategoryId) : '';
  const parts = [`記録 ${u.count}件`];
  if (u.lastDate) parts.push(`最後 ${formatShortDate(u.lastDate)}`);
  let note;
  let href;
  if (u.blockedBy) {
    // 同じ名前が別の種類で登録済み（例：店舗として登録済みで、商品の欄にも入力されている）
    const blockedKind = dictKindInfo(u.blockedBy.kind);
    note = `「${blockedKind.label}」として登録済みのため、${u.kind === 'store' ? '店舗・取引先' : '商品・サービス'}の欄では使われません。タップして種類を「サービス」にすると、両方の欄で使えます`;
    href = `#/dict/${encodeURIComponent(u.blockedBy.id)}`;
  } else {
    note = u.categoryKinds > 1 ? `カテゴリーが分かれています（${u.categoryKinds}種類）` : suggestion ? `提案：${suggestion}` : '';
    href = newEntryHref({ kind: u.kind, type: u.type, name: u.name, ...(u.suggestion || {}) });
  }
  const category = u.suggestion && !u.blockedBy ? findCategory(u.suggestion.categoryId) : null;
  return `
    <li data-search="${escapeHTML(normalizeName(`${u.name} ${suggestion}`))}">
      <a class="row" href="${href}">
        ${iconBadge(category || kind)}
        <span class="row-main">
          <span class="row-title">${escapeHTML(u.name)}</span>
          <span class="row-sub"><span class="badge tone-${KIND_TONES[u.kind]}">${escapeHTML(kind.short)}</span>${typeBadge(u.type)}${escapeHTML(parts.join(' · '))}</span>
          ${note ? `<span class="row-note">${escapeHTML(note)}</span>` : ''}
        </span>
        <span class="row-chevron" aria-hidden="true">›</span>
      </a>
    </li>`;
}

/* ---------------- カテゴリー ---------------- */

async function renderCategories(content, ctx, applySearch) {
  const usage = await countCategoryUsage();

  const row = (category, index, list) => {
    const subs = (category.subs || []).map((s) => s.name);
    const u = usage.get(category.id);
    const sub = [subs.length ? subs.join('・') : '小カテゴリーなし'];
    const searchText = normalizeName(`${category.name} ${subs.join(' ')}`);
    if (reorderMode) {
      return `
        <li data-search="${escapeHTML(searchText)}">
          <div class="row">
            ${iconBadge(category)}
            <span class="row-main">
              <span class="row-title">${escapeHTML(category.name)}</span>
              <span class="row-sub">${escapeHTML(sub.join(' · '))}</span>
            </span>
            <span class="reorder-btns">
              <button type="button" class="mini-btn" data-move="-1" data-id="${escapeHTML(category.id)}" aria-label="「${escapeHTML(category.name)}」を上へ"${index === 0 ? ' disabled' : ''}>↑</button>
              <button type="button" class="mini-btn" data-move="1" data-id="${escapeHTML(category.id)}" aria-label="「${escapeHTML(category.name)}」を下へ"${index === list.length - 1 ? ' disabled' : ''}>↓</button>
            </span>
          </div>
        </li>`;
    }
    return `
      <li data-search="${escapeHTML(searchText)}">
        <a class="row" href="#/category/${encodeURIComponent(category.id)}">
          ${iconBadge(category)}
          <span class="row-main">
            <span class="row-title">${escapeHTML(category.name)}</span>
            <span class="row-sub">${escapeHTML([...sub, u?.total ? usageText(u) : ''].filter(Boolean).join(' · '))}</span>
          </span>
          <span class="row-chevron" aria-hidden="true">›</span>
        </a>
      </li>`;
  };

  const section = (type, title) => {
    const list = categoriesOfType(type);
    return `
      <section data-search-group>
        <div class="section-head">
          <h2>${title}（${list.length}件）</h2>
          <button type="button" class="link-btn" data-action="reorder" data-hide-on-search>${reorderMode ? '完了' : '並び替え'}</button>
        </div>
        <ul class="list card">
          ${list.map(row).join('')}
          ${reorderMode ? '' : `<li data-hide-on-search><a class="row add-row" href="#/category/new/${type}"><span class="add-plus" aria-hidden="true">＋</span>${type === 'income' ? '収入' : '支出'}のカテゴリーを追加</a></li>`}
        </ul>
      </section>`;
  };

  const draw = () => {
    content.innerHTML = `
      ${section('expense', '支出のカテゴリー')}
      ${section('income', '収入のカテゴリー')}
      <p class="list-caption">名前・アイコン・色を変えると、過去の記録の表示も新しい内容になります。使っているカテゴリーを削除するときは、記録・予定・定期設定・分類辞書を移すカテゴリーを選んでから削除します（金額は変わらないので、残高・収支の合計は変わりません）。</p>`;
    applySearch();
  };
  draw();

  content.addEventListener('click', async (event) => {
    if (event.target.closest('[data-action="reorder"]')) {
      reorderMode = !reorderMode;
      draw();
      return;
    }
    const move = event.target.closest('[data-move]');
    if (!move || move.disabled) return;
    move.disabled = true;
    try {
      await moveCategory(move.dataset.id, Number(move.dataset.move));
      draw();
      // 動かしたカテゴリーのボタンに、もう一度フォーカスを当てる（端まで動いて押せなくなったら、反対向きのボタンへ）
      const buttons = [...content.querySelectorAll(`[data-id="${CSS.escape(move.dataset.id)}"]`)].filter((b) => !b.disabled);
      (buttons.find((b) => b.dataset.move === move.dataset.move) || buttons[0])?.focus();
    } catch (error) {
      console.error(error);
      showToast(`並び替えできませんでした：${error.message}`, { type: 'error' });
      draw();
    }
  });
  ctx.onLeave(() => {
    reorderMode = false; // ほかの画面へ移ったら、並び替えをやめる
  });
}
