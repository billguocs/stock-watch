/**
 * Trading-day calendar for the schedule's 「仅交易日」 mode.
 *
 * Holidays are bundled so a scheduled task never needs the network to decide
 * whether it may run. The CN list follows the Shanghai/Shenzhen closures;
 * the HK list is best effort (half-days are treated as full sessions).
 * Weekends are always closed, including CN make-up workdays: the exchanges
 * do not open on those.
 */

const CN_HOLIDAYS = new Set([
  // 2025
  '2025-01-01',
  '2025-01-28', '2025-01-29', '2025-01-30', '2025-01-31',
  '2025-02-03', '2025-02-04',
  '2025-04-04',
  '2025-05-01', '2025-05-02', '2025-05-05',
  '2025-06-02',
  '2025-10-01', '2025-10-02', '2025-10-03', '2025-10-06', '2025-10-07', '2025-10-08',
  // 2026
  '2026-01-01', '2026-01-02',
  '2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19', '2026-02-20',
  '2026-04-06',
  '2026-05-01', '2026-05-04', '2026-05-05',
  '2026-06-19',
  '2026-09-25',
  '2026-10-01', '2026-10-02', '2026-10-05', '2026-10-06', '2026-10-07',
])

const HK_HOLIDAYS = new Set([
  // 2025
  '2025-01-01',
  '2025-01-29', '2025-01-30', '2025-01-31',
  '2025-04-04', '2025-04-18', '2025-04-21',
  '2025-05-01', '2025-05-05',
  '2025-07-01',
  '2025-10-01', '2025-10-07',
  '2025-12-25', '2025-12-26',
  // 2026
  '2026-01-01',
  '2026-02-17', '2026-02-18', '2026-02-19',
  '2026-04-03', '2026-04-06',
  '2026-05-01', '2026-05-25',
  '2026-06-19',
  '2026-07-01',
  '2026-09-26',
  '2026-10-01', '2026-10-19',
  '2026-12-25', '2026-12-26',
])

const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

export function dateKey(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function isWeekend(date = new Date()) {
  const day = date.getDay()
  return day === 0 || day === 6
}

export function isCnTradingDay(date = new Date()) {
  return !isWeekend(date) && !CN_HOLIDAYS.has(dateKey(date))
}

export function isHkTradingDay(date = new Date()) {
  return !isWeekend(date) && !HK_HOLIDAYS.has(dateKey(date))
}

/** The task runs when either market is open; a closed market is filtered later. */
export function isTradingDay(date = new Date()) {
  return isCnTradingDay(date) || isHkTradingDay(date)
}

export function weekdayName(date = new Date()) {
  return WEEKDAY_NAMES[date.getDay()] || ''
}

/** Human readable reason used by the settings UI when a day is skipped. */
export function dayScopeLabel(scope) {
  if (scope === 'weekday') return '仅工作日（周一至周五）'
  if (scope === 'trading') return '仅交易日（跳过周末与节假日）'
  return '每天'
}
