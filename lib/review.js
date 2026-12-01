/**
 * Recommendation review: T+N excess return against a benchmark.
 *
 * A record is `{ at, date, code, secid, name, kind, action, price, bench }`.
 * Returns are measured from the recorded price to the T+N close, minus the
 * benchmark's return over the same window (SSE Composite for A-share/ETF,
 * HSTECH for Hong Kong, NASDAQ Composite for US). A ±0.3% band keeps noise out.
 */

export const NOISE_BAND = 0.3

export function localDate(date = new Date()) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function judgeAction(action, excess) {
  if (action === 'add' || action === 'hold') return excess > NOISE_BAND
  if (action === 'trim' || action === 'avoid') return excess < -NOISE_BAND
  return Math.abs(excess) <= NOISE_BAND
}

function round(value, digits = 2) {
  if (!Number.isFinite(value)) return null
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function indexOnOrAfter(bars, date) {
  for (let index = 0; index < bars.length; index += 1) {
    if (String(bars[index].date) >= date) return index
  }
  return -1
}

/**
 * @param {object} input
 * @param {Array} input.records
 * @param {Map<string, Array>} input.barsByCode keyed by secid
 * @param {{astock: Array, hk: Array}} input.bench
 * @param {number[]} [input.windows]
 */
export function reviewRecords({ records, barsByCode, bench, windows = [1, 3, 5] }) {
  const evaluated = []
  for (const record of records) {
    const bars = barsByCode.get(record.secid) || []
    if (bars.length === 0 || !record.price || !record.bench) continue
    const entryDate = record.date || localDate(new Date(record.at))
    const stockStart = indexOnOrAfter(bars, entryDate)
    if (stockStart < 0) continue
    const benchBars = (record.kind === 'us' ? bench.us : record.kind === 'hk' ? bench.hk : bench.astock) || []
    const benchStart = indexOnOrAfter(benchBars, entryDate)

    const outcomes = {}
    for (const window of windows) {
      const stockClose = bars[stockStart + window]?.close
      const benchClose = benchStart >= 0 ? benchBars[benchStart + window]?.close : null
      if (!stockClose || !benchClose) {
        outcomes[window] = null
        continue
      }
      const stockReturn = (stockClose / record.price - 1) * 100
      const benchReturn = (benchClose / record.bench - 1) * 100
      const excess = stockReturn - benchReturn
      outcomes[window] = {
        stockReturn: round(stockReturn),
        benchReturn: round(benchReturn),
        excess: round(excess),
        correct: judgeAction(record.action, excess),
      }
    }
    evaluated.push({ ...record, outcomes })
  }

  const windowStats = {}
  for (const window of windows) {
    const judged = evaluated.filter((record) => record.outcomes[window])
    const hit = judged.filter((record) => record.outcomes[window].correct).length
    const excessSum = judged.reduce((sum, record) => sum + record.outcomes[window].excess, 0)
    windowStats[window] = {
      judged: judged.length,
      hit,
      rate: judged.length ? Math.round((hit / judged.length) * 100) : 0,
      avgExcess: judged.length ? round(excessSum / judged.length) : null,
    }
  }

  const actionStats = {}
  for (const record of evaluated) {
    const outcome = record.outcomes[1]
    if (!outcome) continue
    const bucket = actionStats[record.action] || { judged: 0, hit: 0, excessSum: 0 }
    bucket.judged += 1
    bucket.excessSum += outcome.excess
    if (outcome.correct) bucket.hit += 1
    actionStats[record.action] = bucket
  }
  for (const [action, bucket] of Object.entries(actionStats)) {
    bucket.rate = bucket.judged ? Math.round((bucket.hit / bucket.judged) * 100) : 0
    bucket.avgExcess = bucket.judged ? round(bucket.excessSum / bucket.judged) : null
    delete bucket.excessSum
    bucket.action = action
  }

  return {
    total: evaluated.length,
    windows: windowStats,
    actions: actionStats,
    records: evaluated
      .slice()
      .sort((a, b) => b.at - a.at)
      .slice(0, 50)
      .map((record) => ({
        at: record.at,
        code: record.code,
        name: record.name,
        kind: record.kind,
        action: record.action,
        score: record.score,
        price: record.price,
        outcomes: record.outcomes,
      })),
  }
}
