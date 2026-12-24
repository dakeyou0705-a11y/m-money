// =============================================================
// holidays.js : 日本の祝日を計算するファイル【STEP 14】
//
// 「国民の祝日に関する法律」のきまりから、端末の中だけで計算します（通信はしません）。
//   ・日付が決まっている祝日（元日・文化の日など）
//   ・「1月の第2月曜日」のように決まる祝日（成人の日・海の日など）
//   ・春分の日・秋分の日（太陽の動きから計算。正式な日は、前の年の2月に国が発表します）
//   ・振替休日（祝日が日曜日のとき、そのあとの祝日でない最初の日）
//   ・国民の休日（前の日と次の日が、どちらも祝日の日）
//   ・その年だけの変更（2019年の即位の日など、2020年・2021年のオリンピックによる移動）
//
// ・計算できるのは2000年〜2099年です。それ以外の年は、祝日なしとして扱います。
// ・法律が変わって祝日が増えたり動いたりしたときは、このファイルを直す必要があります。
// ・表示に使うだけです。給料日・引き落とし日の「土日ならずらす」計算には使いません。
// =============================================================

import { addDays, parseDateString } from './utils.js';

const FIRST_YEAR = 2000;
const LAST_YEAR = 2099;
const pad2 = (n) => String(n).padStart(2, '0');

/** その年だけの変更（null は、その年にはない祝日） */
const SPECIAL = {
  2019: { 天皇誕生日: null, 即位の日: '05-01', 即位礼正殿の儀: '10-22' },
  2020: { 海の日: '07-23', スポーツの日: '07-24', 山の日: '08-10' },
  2021: { 海の日: '07-22', スポーツの日: '07-23', 山の日: '08-08' },
};

/** その月の第n月曜日（'07-20' の形） */
function nthMonday(year, month, n) {
  const first = new Date(year, month - 1, 1).getDay();
  return `${pad2(month)}-${pad2(1 + ((8 - first) % 7) + (n - 1) * 7)}`;
}

/** 春分・秋分の日にち（1980年〜2099年に使える計算式） */
const equinoxDay = (year, base) => Math.floor(base + 0.242194 * (year - 1980)) - Math.floor((year - 1980) / 4);

/** その年の「国民の祝日」（振替休日・国民の休日は含まない）：{ 名前: '01-01' } */
function namedHolidays(year) {
  const list = {
    元日: '01-01',
    成人の日: nthMonday(year, 1, 2),
    建国記念の日: '02-11',
    春分の日: `03-${pad2(equinoxDay(year, 20.8431))}`,
    憲法記念日: '05-03',
    こどもの日: '05-05',
    海の日: year >= 2003 ? nthMonday(year, 7, 3) : '07-20',
    敬老の日: year >= 2003 ? nthMonday(year, 9, 3) : '09-15',
    秋分の日: `09-${pad2(equinoxDay(year, 23.2488))}`,
    [year >= 2020 ? 'スポーツの日' : '体育の日']: nthMonday(year, 10, 2),
    文化の日: '11-03',
    勤労感謝の日: '11-23',
    天皇誕生日: year >= 2020 ? '02-23' : '12-23',
  };
  if (year >= 2007) Object.assign(list, { 昭和の日: '04-29', みどりの日: '05-04' });
  else list.みどりの日 = '04-29';
  if (year >= 2016) list.山の日 = '08-11';
  return { ...list, ...SPECIAL[year] };
}

const cache = new Map(); // 年 → Map（日付 → 祝日の名前）。一度計算した年は覚えておく

/** 1年分の祝日：Map（'2027-01-01' → '元日'） */
export function holidaysOf(year) {
  if (cache.has(year)) return cache.get(year);
  const holidays = new Map();
  if (year >= FIRST_YEAR && year <= LAST_YEAR) {
    for (const [name, day] of Object.entries(namedHolidays(year))) {
      if (day) holidays.set(`${year}-${day}`, name);
    }
    const named = [...holidays.keys()].sort();
    const isNamed = new Set(named);
    // 振替休日：日曜日の祝日のあとで、最初の祝日でない日
    for (const date of named) {
      if (parseDateString(date).getDay() !== 0) continue;
      let next = addDays(date, 1);
      while (isNamed.has(next)) next = addDays(next, 1);
      holidays.set(next, '振替休日');
    }
    // 国民の休日：前の日と次の日が、どちらも祝日の日
    for (const date of named) {
      const middle = addDays(date, 1);
      if (!holidays.has(middle) && isNamed.has(addDays(date, 2)) && parseDateString(middle).getDay() !== 0) holidays.set(middle, '国民の休日');
    }
  }
  cache.set(year, holidays);
  return holidays;
}

/** その日の祝日の名前（祝日でなければ ''） */
export const holidayName = (dateText) => holidaysOf(Number(dateText.slice(0, 4))).get(dateText) || '';
