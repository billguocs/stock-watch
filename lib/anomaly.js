/**
 * Anomaly monitoring for the watchlist.
 *
 * One check compares fresh quotes with the previous observation and raises
 * rule hits (jump, volume, 20-day high/low, limit up/down, market move).
 * Persistent levels (volume, high/low, sealed limit) are deduplicated daily;
 * limit seals alert on the seal/open/re-seal transitions so a stock that stays
 * at the limit does not repeat every cooldown. Jump and market rules keep the
 * configurable cooldown. Hits are pushed in one batch.
 */

import { isUsMarketOpen } from './calendar.js'

const RULE_LABEL = {
  jump: '急涨急跌',
  volume: '放量',
  high: '20 日新高',
  low: '20 日新低',
  limitUp: '涨停',
  limitDown: '跌停',
  limitOpen: '打开涨停',
  limitDownOpen: '打开跌停',
  market: '大盘异动',
}

function localDay(now) {
  const date = new Date(now)
  return `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`
}

function seenToday(state, now, key) {
  const memory = state.anomalyMemory
  return Boolean(memory && memory.day === localDay(now) && memory.keys && memory.keys[key] === true)
}

function markToday(state, now, key) {
  const day = localDay(now)
  if (!state.anomalyMemory || state.anomalyMemory.day !== day) state.anomalyMemory = { day, keys: {} }
  state.anomalyMemory.keys[key] = true
}

function forgetToday(state, now, key) {
  const memory = state.anomalyMemory
  if (memory && memory.day === localDay(now) && memory.keys) delete memory.keys[key]
}

const DAILY_RULES = new Set(['volume', 'high', 'low', 'limitUp', 'limitDown'])

/** Rebuild today's dedupe memory from the alert log (survives reloads/restarts). */
function seedToday(state, now) {
  const day = localDay(now)
  if (state.anomalyMemory && state.anomalyMemory.day === day) return
  state.anomalyMemory = { day, keys: {} }
  for (const alert of state.alerts || []) {
    if (!alert || !DAILY_RULES.has(alert.rule) || !alert.code) continue
    if (localDay(alert.at) !== day) continue
    markToday(state, now, `${alert.code}:${alert.rule}`)
  }
}

function inAsiaSession(date) {
  const day = date.getDay()
  if (day === 0 || day === 6) return false
  const minutes = date.getHours() * 60 + date.getMinutes()
  return minutes >= 9 * 60 && minutes <= 16 * 60 + 15
}

function inSession(date, stocks = []) {
  if (inAsiaSession(date)) return true
  return stocks.some((stock) => stock.kind === 'us') && isUsMarketOpen(date, { bufferMinutes: 15 })
}

function limitThreshold(kind, name, code) {
  if (kind === 'hk' || kind === 'us') return null
  if (/ST/i.test(name || '')) return 4.8
  if (/^(30|68)/.test(String(code || ''))) return 19.8
  return 9.8
}

function formatPct(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return '—'
  return `${n > 0 ? '+' : ''}${n.toFixed(2)}%`
}

export function createAnomalyMonitor({ getState, persist, sources, deliver }) {
  let lastQuotes = new Map()
  let lastIndex = null
  // Per-symbol limit state for the current day: {day, state:'up'|'down'|'', upSealed, downSealed}
  let lastLimit = new Map()
  let busy = false
  let lastCheckAt = 0

  function cooldownUntil(key) {
    const state = getState()
    return (state.anomalyCooldowns && state.anomalyCooldowns[key]) || 0
  }

  function markCooldown(key, minutes, now) {
    const state = getState()
    if (!state.anomalyCooldowns) state.anomalyCooldowns = {}
    state.anomalyCooldowns[key] = now + Math.max(1, minutes) * 60_000
  }

  /** Rules that describe a persistent level fire at most once per trading day. */
  function raiseOnce(alerts, cfg, now, ignoreCooldown, stock, rule, detail, quote) {
    const key = `${stock.code}:${rule}`
    if (seenToday(getState(), now, key)) return false
    const raised = raise(alerts, cfg, now, ignoreCooldown, stock, rule, detail, quote)
    if (raised) markToday(getState(), now, key)
    return raised
  }

  function pruneCooldowns(now) {
    const state = getState()
    const map = state.anomalyCooldowns || {}
    for (const [key, until] of Object.entries(map)) {
      if (until < now - 86_400_000) delete map[key]
    }
  }

  function raise(alerts, cfg, now, ignoreCooldown, stock, rule, detail, quote, cooldownMinutes) {
    const key = `${stock.code}:${rule}`
    if (!ignoreCooldown && cooldownUntil(key) > now) return false
    markCooldown(key, cooldownMinutes ?? cfg.cooldownMin, now)
    alerts.push({
      id: `alert-${now}-${stock.code}-${rule}`,
      at: now,
      code: stock.code,
      name: stock.name,
      kind: stock.kind,
      rule,
      label: RULE_LABEL[rule] || rule,
      detail,
      price: quote?.price ?? null,
      changePct: quote?.changePct ?? null,
    })
    return true
  }

  function renderAlerts(alerts) {
    return alerts
      .map(
        (alert) =>
          `- **${alert.name} ${alert.code}** · ${alert.label}：${alert.detail}（现价 ${alert.price ?? '—'}，${formatPct(alert.changePct)}）`,
      )
      .join('\n')
  }

  async function check(options = {}) {
    const state = getState()
    const cfg = state.settings.anomaly || {}
    const manual = options.manual === true
    const bypassCooldown = options.force === true
    const nowDate = new Date()
    const allStocks = state.stocks || []
    if (!manual && cfg.enabled === false) return { ok: true, skipped: 'disabled', alerts: [] }
    if (!manual && !inSession(nowDate, allStocks)) return { ok: true, skipped: 'closed', alerts: [] }
    if (busy) return { ok: false, error: '检查进行中', alerts: [] }
    busy = true
    try {
      const asiaOpen = inAsiaSession(nowDate)
      const usOpen = isUsMarketOpen(nowDate, { bufferMinutes: 15 })
      const stocks = manual
        ? allStocks
        : allStocks.filter((stock) => (stock.kind === 'us' ? usOpen : asiaOpen))
      const now = Date.now()
      seedToday(state, now)
      const alerts = []

      if (stocks.length > 0) {
        const result = await sources.quotes(stocks)
        for (const stock of stocks) {
          const quote = result.quotes.get(stock.code)
          if (!quote || quote.price === null) continue
          const snapshot = state.snapshots[stock.code] || {}
          const trend = snapshot.trend || {}
          const previous = lastQuotes.get(stock.code)

          if (previous && now - previous.at <= 15 * 60_000) {
            const delta = (quote.changePct ?? 0) - (previous.changePct ?? 0)
            if (Math.abs(delta) >= cfg.jumpPct) {
              raise(
                alerts,
                cfg,
                now,
                bypassCooldown,
                stock,
                'jump',
                `${delta > 0 ? '拉升' : '跳水'} ${Math.abs(delta).toFixed(2)} 个百分点`,
                quote,
              )
            }
          }

          if (trend.volRatio !== null && trend.volRatio !== undefined && trend.volRatio >= cfg.volumeRatio) {
            raiseOnce(alerts, cfg, now, bypassCooldown, stock, 'volume', `量比 ${trend.volRatio}`, quote)
          }
          if (trend.high20 !== null && trend.high20 !== undefined && quote.price > trend.high20) {
            raiseOnce(alerts, cfg, now, bypassCooldown, stock, 'high', `突破 20 日高点 ${trend.high20}`, quote)
          }
          if (trend.low20 !== null && trend.low20 !== undefined && quote.price < trend.low20) {
            raiseOnce(alerts, cfg, now, bypassCooldown, stock, 'low', `跌破 20 日低点 ${trend.low20}`, quote)
          }

          const limit = limitThreshold(stock.kind, stock.name, stock.code)
          if (limit !== null && quote.changePct !== null) {
            const day = localDay(now)
            const next = quote.changePct >= limit ? 'up' : quote.changePct <= -limit ? 'down' : ''
            const previousLimit = lastLimit.get(stock.code)
            const sameDay = Boolean(previousLimit && previousLimit.day === day)
            const prev = sameDay ? previousLimit.state : ''
            if (next !== prev) {
              if (next === 'up') {
                const key = `${stock.code}:limitUp`
                if (!seenToday(getState(), now, key)) {
                  const reseal = sameDay && previousLimit.upSealed
                  const raised = raise(
                    alerts,
                    cfg,
                    now,
                    bypassCooldown,
                    stock,
                    'limitUp',
                    `涨幅 ${formatPct(quote.changePct)}${reseal ? '（回封）' : ''}`,
                    quote,
                    3,
                  )
                  if (raised) markToday(getState(), now, key)
                }
              } else if (next === 'down') {
                const key = `${stock.code}:limitDown`
                if (!seenToday(getState(), now, key)) {
                  const reseal = sameDay && previousLimit.downSealed
                  const raised = raise(
                    alerts,
                    cfg,
                    now,
                    bypassCooldown,
                    stock,
                    'limitDown',
                    `跌幅 ${formatPct(quote.changePct)}${reseal ? '（回封）' : ''}`,
                    quote,
                    3,
                  )
                  if (raised) markToday(getState(), now, key)
                }
              } else if (prev === 'up') {
                forgetToday(getState(), now, `${stock.code}:limitUp`)
                raise(alerts, cfg, now, bypassCooldown, stock, 'limitOpen', `涨停打开，现涨幅 ${formatPct(quote.changePct)}`, quote, 3)
              } else if (prev === 'down') {
                forgetToday(getState(), now, `${stock.code}:limitDown`)
                raise(
                  alerts,
                  cfg,
                  now,
                  bypassCooldown,
                  stock,
                  'limitDownOpen',
                  `跌停打开，现跌幅 ${formatPct(quote.changePct)}`,
                  quote,
                  3,
                )
              }
              lastLimit.set(stock.code, {
                day,
                state: next,
                upSealed: Boolean(next === 'up' || (sameDay && previousLimit.upSealed)),
                downSealed: Boolean(next === 'down' || (sameDay && previousLimit.downSealed)),
              })
            }
          }

          lastQuotes.set(stock.code, { changePct: quote.changePct, price: quote.price, at: now })
        }
      }

      if (cfg.includeMarket !== false && state.market) {
        const index = (state.market.indices || []).find((entry) => entry.secid === '1.000001')
        if (index && lastIndex && now - lastIndex.at <= 15 * 60_000) {
          const delta = (index.changePct ?? 0) - (lastIndex.changePct ?? 0)
          if (Math.abs(delta) >= 1) {
            const key = 'market:jump'
            if (bypassCooldown || cooldownUntil(key) <= now) {
              markCooldown(key, cfg.cooldownMin, now)
              alerts.push({
                id: `alert-${now}-market-jump`,
                at: now,
                code: '000001',
                name: '上证指数',
                kind: 'index',
                rule: 'market',
                label: RULE_LABEL.market,
                detail: `${delta > 0 ? '拉升' : '回落'} ${Math.abs(delta).toFixed(2)} 个百分点`,
                price: index.price,
                changePct: index.changePct,
              })
            }
          }
        }
        if (index) lastIndex = { changePct: index.changePct, at: now }
      }

      pruneCooldowns(now)
      if (alerts.length > 0) {
        state.alerts = [...alerts, ...(state.alerts || [])].slice(0, 100)
        persist()
        if (cfg.push !== false && state.settings.push?.enabled === true) {
          await deliver({ title: '个股雷达 · 异动提醒', text: renderAlerts(alerts) })
        }
      }
      lastCheckAt = now
      return { ok: true, alerts, checkedAt: now }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error), alerts: [] }
    } finally {
      busy = false
    }
  }

  return { check, lastCheckAt: () => lastCheckAt }
}
