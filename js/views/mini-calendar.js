// =============================================================
// mini-calendar.js : 日付から「支出・収入・予定・シフト」を追加する部品（カレンダーの画面で使う）
//
// ・選んでいる日付をもう一度押すと、「支出・収入・予定・シフト」から選んで、その日付で追加できます【STEP 10-3】。
//   （シフトは、バイト先を登録しているときだけ）
// 【STEP 13】ホーム・資産に置いていた小さい月カレンダーはなくしました（この部品だけを残しています）。
//   ファイルの名前は前のままです。
// =============================================================

import { formatDateLabel } from '../utils.js';
import { getActiveJobs } from '../jobs.js';
import { chooseDialog } from '../ui.js';
import { carryOver } from './form-common.js';

/** シフトも追加できるか（使っているバイト先が1つ以上あるか） */
export const canAddShift = () => getActiveJobs().length > 0;

/** 日付から追加できるもの（「支出・収入・予定・シフト」） */
export const addKindsText = () => `支出・収入・予定${canAddShift() ? '・シフト' : ''}`;

/** 「選択中。もう一度押すと…」の読み上げ用の説明 */
export const reTapLabel = () => `選択中。もう一度押すと${addKindsText()}を選んで追加`;

/**
 * 選んでいる日付をもう一度押したとき
 *   「支出・収入・予定・シフト」から選ぶ（シフトは、バイト先があるときだけ）【STEP 10-3】
 */
export async function addOnDate(date) {
  const choice = await chooseDialog({
    title: formatDateLabel(date),
    message: '何を追加しますか？',
    options: [
      { value: 'expense', label: '💸 支出を記録' },
      { value: 'income', label: '💰 収入を記録' },
      { value: 'plan', label: '📅 予定を追加' },
      ...(canAddShift() ? [{ value: 'shift', label: '🕘 シフトを追加' }] : []),
    ],
  });
  if (choice) openAddForm(choice, date);
}

/** その日付を入れた状態で、入力画面を開く（kind：'expense' ／ 'income' ／ 'plan' ／ 'shift'） */
export function openAddForm(kind, date) {
  if (kind === 'expense' || kind === 'income') {
    carryOver({ date });
    location.hash = `#/add/${kind}`;
  } else location.hash = `#/${kind}/new/${date}`;
}
