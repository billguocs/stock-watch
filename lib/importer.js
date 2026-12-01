/**
 * Watchlist import: text, JSON and OCR evidence → a deduplicated preview.
 *
 * A preview is the only place that resolves symbols; applying it later just
 * inserts the already-resolved rows, so a confirmation cannot drift.
 */

import { resolveStock, searchStocks } from './discovery.js'

const MAX_ENTRIES = 80

const CODE_PATTERN = /(?<![\dA-Za-z])(\d{6})(?![\dA-Za-z])/g
const HK_PATTERN = /(?<![\dA-Za-z])(0\d{4})(?![\dA-Za-z])/g
const US_PATTERN = /(?<![\dA-Za-z._])([A-Z]{2,5}(?:[._][A-Z])?)(?![\dA-Za-z])/g
const US_STOP_WORDS = new Set([
  'ETF', 'LOF', 'USD', 'HKD', 'CNY', 'RMB', 'PE', 'PB', 'RSI', 'MA', 'BOLL',
  'MACD', 'KDJ', 'VOL', 'AMT', 'OPEN', 'HIGH', 'LOW', 'CLOSE', 'BUY', 'SELL',
  'HOLD', 'AM', 'PM', 'ST', 'HK', 'US', 'SH', 'SZ', 'BJ', 'UTC', 'GMT', 'EST',
  'EDT', 'VIP', 'APP', 'PDF', 'PNG', 'JPG', 'JSON', 'HTTP', 'HTTPS', 'HTML',
  'NASDAQ', 'NYSE', 'AMEX',
])

/** Split pasted text on separators commonly used by broker apps and chats. */
export function splitTokens(text) {
  return String(text || '')
    .split(/[\s,，、;；|/]+/)
    .map((token) => token.trim())
    .filter(Boolean)
    .slice(0, MAX_ENTRIES)
}

/** Pull A-share/ETF codes, Hong Kong codes and US tickers out of OCR text. */
export function extractCodes(text) {
  const source = String(text || '')
  const codes = new Set()
  for (const match of source.matchAll(CODE_PATTERN)) codes.add(match[1])
  for (const match of source.matchAll(HK_PATTERN)) codes.add(match[1])
  for (const match of source.matchAll(US_PATTERN)) {
    if (!US_STOP_WORDS.has(match[1])) codes.add(match[1])
  }
  return [...codes]
}

/** Chinese name candidates for screenshots that show names but no codes. */
export function extractNames(lines) {
  const names = []
  const seen = new Set()
  for (const line of lines || []) {
    const text = String(line || '').trim()
    if (!text) continue
    for (const match of text.matchAll(/[\u4e00-\u9fa5]{2,8}/g)) {
      const name = match[0]
      if (seen.has(name)) continue
      if (/^(我的自选|自选股|股票名称|最新价|涨跌幅|截图|时间|代码)$/.test(name)) continue
      seen.add(name)
      names.push(name)
      if (names.length >= 20) return names
    }
  }
  return names
}

/** Accept the WorkBuddy shape, a plain array, or `{ stocks: [...] }`. */
export function normalizeJson(input) {
  if (Array.isArray(input)) {
    return input
      .map((entry) => (typeof entry === 'string' ? entry : entry?.code || entry?.secid || entry?.name))
      .filter(Boolean)
  }
  if (input && typeof input === 'object') {
    if (input.watchlist && typeof input.watchlist === 'object') return Object.keys(input.watchlist)
    if (Array.isArray(input.stocks)) {
      return input.stocks
        .map((entry) => (typeof entry === 'string' ? entry : entry?.code || entry?.secid || entry?.name))
        .filter(Boolean)
    }
    if (Array.isArray(input.codes)) return input.codes.filter((code) => typeof code === 'string')
  }
  return []
}

async function resolveEntry(text, strict) {
  if (/^\d{5,6}$/.test(text)) return resolveStock(text)
  if (/^[A-Za-z]{1,5}([._][A-Za-z])?$/.test(text)) {
    const upper = text.toUpperCase()
    const upperUnderscore = upper.replace('.', '_')
    const candidates = await searchStocks(text)
    const exact = candidates.find((item) => {
      const code = item.code.toUpperCase()
      return code === upper || code === upperUnderscore
    })
    return exact || (strict ? null : candidates[0] || null)
  }
  const candidates = await searchStocks(text)
  if (!candidates.length) return null
  if (strict) {
    return (
      candidates.find((item) => item.name === text) ||
      candidates.find((item) => text.length >= 2 && item.name.startsWith(text)) ||
      null
    )
  }
  return candidates[0]
}

/**
 * @param {string[]} entries raw codes or names
 * @param {Set<string>} existingCodes
 * @param {{strict?: boolean}} options strict = require an exact name match (OCR noise)
 */
export async function previewEntries(entries, existingCodes, options = {}) {
  const strict = options.strict === true
  const items = []
  const seen = new Set()
  for (const raw of entries.slice(0, MAX_ENTRIES)) {
    const text = String(raw || '').trim()
    if (!text) continue
    let resolved = null
    try {
      resolved = await resolveEntry(text, strict)
    } catch {
      resolved = null
    }
    if (!resolved) {
      if (!strict) items.push({ raw: text, status: 'invalid', reason: '未找到匹配的标的' })
      continue
    }
    if (seen.has(resolved.code)) {
      items.push({ raw: text, code: resolved.code, name: resolved.name, kind: resolved.kind, status: 'duplicate' })
      continue
    }
    seen.add(resolved.code)
    items.push({
      raw: text,
      code: resolved.code,
      name: resolved.name,
      secid: resolved.secid,
      kind: resolved.kind,
      status: existingCodes.has(resolved.code) ? 'exists' : 'new',
    })
  }
  const summary = {
    total: items.length,
    new: items.filter((item) => item.status === 'new').length,
    exists: items.filter((item) => item.status === 'exists').length,
    duplicate: items.filter((item) => item.status === 'duplicate').length,
    invalid: items.filter((item) => item.status === 'invalid').length,
  }
  return { items, summary }
}
