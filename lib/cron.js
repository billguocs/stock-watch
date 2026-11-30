/**
 * Minimal five-field Vixie cron matcher.
 * Supports `*`, `a`, `a-b`, `* /n`, `a-b/n` and comma lists in every field.
 * Day-of-month and day-of-week use Vixie OR semantics when both are restricted.
 */

const FIELDS = [
  { min: 0, max: 59 },
  { min: 0, max: 23 },
  { min: 1, max: 31 },
  { min: 1, max: 12 },
  { min: 0, max: 7 },
]

function expandPart(part, min, max) {
  const out = []
  const [range, stepRaw] = part.split('/')
  const step = stepRaw === undefined ? 1 : Number(stepRaw)
  if (!Number.isInteger(step) || step < 1) return null
  let from
  let to
  if (range === '*') {
    from = min
    to = max
  } else if (range.includes('-')) {
    const [a, b] = range.split('-')
    from = Number(a)
    to = Number(b)
  } else {
    from = Number(range)
    to = from
  }
  if (!Number.isInteger(from) || !Number.isInteger(to)) return null
  if (from < min || to > max || from > to) return null
  for (let v = from; v <= to; v += step) out.push(v)
  return out
}

export function parseCron(expression) {
  if (typeof expression !== 'string') return null
  const parts = expression.trim().split(/\s+/)
  if (parts.length !== 5) return null
  const sets = []
  for (let i = 0; i < 5; i += 1) {
    const { min, max } = FIELDS[i]
    const set = new Set()
    for (const part of parts[i].split(',')) {
      const values = expandPart(part, min, max)
      if (!values) return null
      for (const value of values) set.add(i === 4 && value === 7 ? 0 : value)
    }
    if (set.size === 0) return null
    sets.push(set)
  }
  return {
    minutes: sets[0],
    hours: sets[1],
    days: sets[2],
    months: sets[3],
    weekdays: sets[4],
    domRestricted: parts[2] !== '*',
    dowRestricted: parts[4] !== '*',
  }
}

export function cronMatches(parsed, date) {
  if (!parsed) return false
  if (!parsed.minutes.has(date.getMinutes())) return false
  if (!parsed.hours.has(date.getHours())) return false
  if (!parsed.months.has(date.getMonth() + 1)) return false
  const dayMatch = parsed.days.has(date.getDate())
  const weekMatch = parsed.weekdays.has(date.getDay())
  if (parsed.domRestricted && parsed.dowRestricted) return dayMatch || weekMatch
  return dayMatch && weekMatch
}

/** `YYYYMMDDHHmm` in local time, used to fire at most once per matched minute. */
export function minuteKey(date) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}${pad(date.getHours())}${pad(date.getMinutes())}`
}
