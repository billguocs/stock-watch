/**
 * Task schedule model.
 *
 * A task can fire from a cron expression, at a fixed interval inside a daily
 * window, or at several clock times per day. Every mode can additionally be
 * restricted to natural days, weekdays, or exchange trading days.
 *
 * The shape is kept plain JSON so it can live in state.json untouched:
 *   { mode: 'cron'|'interval'|'times', cron, everyMin, from, to, times, days }
 */

import { isTradingDay } from './calendar.js'
import { cronMatches, parseCron } from './cron.js'

export const SCHEDULE_MODES = ['cron', 'interval', 'times']
export const DAY_SCOPES = ['all', 'weekday', 'trading']
export const DEFAULT_TIMES = ['09:40', '10:30', '13:10', '14:30', '15:40']

const HHMM = /^([01]?\d|2[0-3]):([0-5]\d)$/

export function parseTime(text) {
  const match = HHMM.exec(String(text || '').trim())
  if (!match) return null
  return Number(match[1]) * 60 + Number(match[2])
}

export function formatTime(minutes) {
  const value = Math.max(0, Math.min(1439, Number(minutes) || 0))
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`
}

function normalizeTimes(raw) {
  const list = Array.isArray(raw) ? raw : String(raw || '').split(/[\s,，;；]+/)
  const minutes = []
  for (const item of list) {
    const value = parseTime(item)
    if (value !== null) minutes.push(value)
  }
  const unique = [...new Set(minutes)].sort((a, b) => a - b)
  return (unique.length ? unique : DEFAULT_TIMES.map(parseTime)).map(formatTime)
}

function normalizeDays(raw) {
  return DAY_SCOPES.includes(raw) ? raw : 'weekday'
}

/** Normalize anything (including a legacy `task.cron`) into a valid schedule. */
export function normalizeSchedule(raw, legacyCron) {
  const base = raw && typeof raw === 'object' ? raw : {}
  const mode = SCHEDULE_MODES.includes(base.mode) ? base.mode : 'cron'
  const fallbackCron =
    (typeof base.cron === 'string' && parseCron(base.cron) && base.cron.trim()) ||
    (typeof legacyCron === 'string' && parseCron(legacyCron) && legacyCron.trim()) ||
    '0 9 * * 1-5'
  const from = parseTime(base.from) ?? parseTime('09:00')
  const to = parseTime(base.to) ?? parseTime('16:00')
  return {
    mode,
    cron: fallbackCron,
    everyMin: Math.max(1, Math.min(720, Number(base.everyMin) || 10)),
    from: formatTime(from),
    to: formatTime(to > from ? to : from + 60),
    times: normalizeTimes(base.times),
    days: normalizeDays(base.days),
  }
}

/** Validate a schedule coming from the API and return its normalized form. */
export function buildSchedule(raw, legacyCron) {
  const base = raw && typeof raw === 'object' ? raw : {}
  const mode = SCHEDULE_MODES.includes(base.mode) ? base.mode : 'cron'
  if (mode === 'cron' && typeof base.cron === 'string' && base.cron.trim() && !parseCron(base.cron.trim())) {
    throw new Error('cron 表达式无效，请使用五段格式，例如 */10 9-11,13-14 * * 1-5')
  }
  if (typeof base.from === 'string' && base.from.trim() && parseTime(base.from) === null) {
    throw new Error('间隔执行的开始时间需为 HH:MM')
  }
  if (typeof base.to === 'string' && base.to.trim() && parseTime(base.to) === null) {
    throw new Error('间隔执行的结束时间需为 HH:MM')
  }
  if (mode === 'interval') {
    const from = parseTime(base.from ?? '09:00')
    const to = parseTime(base.to ?? '16:00')
    if (from !== null && to !== null && to <= from) throw new Error('间隔执行的结束时间必须晚于开始时间')
  }
  const schedule = normalizeSchedule(raw, legacyCron)
  if (schedule.mode === 'cron' && !parseCron(schedule.cron)) {
    throw new Error('cron 表达式无效，请使用五段格式，例如 */10 9-11,13-14 * * 1-5')
  }
  if (schedule.mode === 'interval' && parseTime(schedule.to) <= parseTime(schedule.from)) {
    throw new Error('间隔执行的结束时间必须晚于开始时间')
  }
  if (schedule.mode === 'times' && schedule.times.length === 0) {
    throw new Error('请至少填写一个执行时点')
  }
  return schedule
}

function dayAllowed(scope, date) {
  if (scope === 'all') return true
  if (scope === 'weekday') {
    const day = date.getDay()
    return day !== 0 && day !== 6
  }
  return isTradingDay(date)
}

/** Does the schedule fire at this exact minute? */
export function scheduleMatches(schedule, date = new Date()) {
  const value = normalizeSchedule(schedule)
  if (!dayAllowed(value.days, date)) return false
  if (value.mode === 'cron') {
    const parsed = parseCron(value.cron)
    return Boolean(parsed && cronMatches(parsed, date))
  }
  const minutes = date.getHours() * 60 + date.getMinutes()
  if (value.mode === 'interval') {
    const from = parseTime(value.from)
    const to = parseTime(value.to)
    if (minutes < from || minutes >= to) return false
    return (minutes - from) % value.everyMin === 0
  }
  return value.times.includes(formatTime(minutes))
}

/**
 * Next firing timestamp, or null when the schedule can never fire inside the
 * eight-day lookahead (a cron restricted to a past month, for example).
 */
export function nextRunAt(schedule, from = Date.now()) {
  const value = normalizeSchedule(schedule)
  const date = new Date(from)
  date.setSeconds(0, 0)
  date.setMinutes(date.getMinutes() + 1)
  for (let i = 0; i < 8 * 24 * 60; i += 1) {
    if (dayAllowed(value.days, date) && scheduleMatches(value, date)) return date.getTime()
    date.setMinutes(date.getMinutes() + 1)
  }
  return null
}

const MODE_LABEL = { cron: 'cron', interval: '间隔', times: '每日时点' }
const DAY_LABEL = { all: '每天', weekday: '工作日', trading: '交易日' }

/** One-line summary used by the task list and API consumers. */
export function describeSchedule(schedule) {
  const value = normalizeSchedule(schedule)
  let core
  if (value.mode === 'cron') core = `cron ${value.cron}`
  else if (value.mode === 'interval') core = `每 ${value.everyMin} 分钟（${value.from}–${value.to}）`
  else core = `${value.times.join('、')}`
  return `${MODE_LABEL[value.mode]} · ${core} · ${DAY_LABEL[value.days]}`
}
