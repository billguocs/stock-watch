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

const US_HOLIDAYS = new Set([
  // 2025 (NYSE / NASDAQ)
  '2025-01-01', '2025-01-09', '2025-01-20', '2025-02-17',
  '2025-04-18', '2025-05-26', '2025-06-19', '2025-07-04',
  '2025-09-01', '2025-11-27', '2025-12-25',
  // 2026 (NYSE / NASDAQ)
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03',
  '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07',
  '2026-11-26', '2026-12-25',
  // 2027 (NYSE / NASDAQ)
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26',
  '2027-05-31', '2027-06-18', '2027-07-05', '2027-09-06',
  '2027-11-25', '2027-12-24',
])

const US_CLOCK_FMT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  weekday: 'short',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

export function usMarketClock(date = new Date()) {
  const parts = Object.fromEntries(US_CLOCK_FMT.formatToParts(date).map((part) => [part.type, part.value]))
  const weekday = parts.weekday || ''
  const hour = Number(parts.hour) || 0
  const minute = Number(parts.minute) || 0
  return {
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
    weekday,
    isWeekend: weekday === 'Sat' || weekday === 'Sun',
    minutes: hour * 60 + minute,
  }
}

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

export function isUsTradingDay(date = new Date()) {
  const clock = usMarketClock(date)
  return !clock.isWeekend && !US_HOLIDAYS.has(clock.dateKey)
}

/** Regular US equity session in New York time (09:30–16:00 ET, DST-aware). */
export function isUsMarketOpen(date = new Date(), { bufferMinutes = 0 } = {}) {
  const clock = usMarketClock(date)
  if (clock.isWeekend || US_HOLIDAYS.has(clock.dateKey)) return false
  const open = 9 * 60 + 30 - Math.max(0, bufferMinutes)
  const close = 16 * 60 + Math.max(0, bufferMinutes)
  return clock.minutes >= open && clock.minutes <= close
}

/** The task runs when any market is open; a closed market is filtered later. */
export function isTradingDay(date = new Date()) {
  return isCnTradingDay(date) || isHkTradingDay(date) || isUsTradingDay(date)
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
