/**
 * Symbol discovery: resolve a code or a name into one tradable symbol.
 *
 * Accepts A-share stocks, exchange-traded funds (ETF/LOF) and Hong Kong
 * stocks. Over-the-counter funds and bonds are rejected on purpose: they have
 * no intraday quote we can track.
 */

import { cleanName } from './sources.js'

const SUGGEST =
  'https://searchapi.eastmoney.com/api/suggest/get?type=14&token=D43BF722C8E33BDC906FB84D85E326E8&count=10&input='

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Referer: 'https://quote.eastmoney.com/',
}

export const KINDS = {
  astock: { id: 'astock', label: 'A股', t0: false },
  etf: { id: 'etf', label: 'ETF/LOF', t0: false },
  hk: { id: 'hk', label: '港股', t0: true },
}

function kindOf(row, market) {
  const classify = String(row.Classify || '')
  if (classify === 'HK' || market === '116') return 'hk'
  if (classify === 'Fund' && (market === '0' || market === '1')) return 'etf'
  if (classify === 'AStock' && (market === '0' || market === '1')) return 'astock'
  return null
}

function mapRow(row) {
  const quoteId = String(row.QuoteID || '')
  const [market, code] = quoteId.split('.')
  if (!market || !code) return null
  const kind = kindOf(row, market)
  if (!kind) return null
  return {
    code: String(row.Code || code),
    name: cleanName(row.Name),
    secid: quoteId,
    market: Number(market),
    kind,
    type: String(row.SecurityTypeName || ''),
  }
}

async function suggest(query) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8000)
  try {
    const response = await fetch(SUGGEST + encodeURIComponent(query), { headers: HEADERS, signal: controller.signal })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const body = await response.json()
    const rows = body?.QuotationCodeTable?.Data
    if (!Array.isArray(rows)) return []
    const seen = new Set()
    const items = []
    for (const row of rows) {
      const mapped = mapRow(row)
      if (!mapped) continue
      const key = `${mapped.market}.${mapped.code}`
      if (seen.has(key)) continue
      seen.add(key)
      items.push(mapped)
    }
    return items
  } finally {
    clearTimeout(timer)
  }
}

/** Suggestions for the add-symbol picker (A-share, ETF/LOF, Hong Kong). */
export async function searchStocks(query) {
  const text = String(query || '').trim()
  if (!text) return []
  return suggest(text)
}

export async function resolveStock(query) {
  const text = String(query || '').trim()
  if (!text) throw new Error('请输入股票代码或名称')
  const items = await suggest(text)
  if (items.length === 0) throw new Error(`未找到与「${text}」匹配的 A股 / ETF / 港股`)
  const exact = items.find((item) => item.code === text || `${item.market}.${item.code}` === text)
  return exact || items[0]
}

/** Restore the display kind of a symbol stored before kinds existed. */
export function inferKind(stock) {
  if (stock && (stock.kind === 'astock' || stock.kind === 'etf' || stock.kind === 'hk')) return stock.kind
  const secid = String(stock?.secid || '')
  const [market, code] = secid.split('.')
  if (market === '116') return 'hk'
  if ((market === '0' || market === '1') && /^(5[0-9]|1[5-9])/.test(String(code || ''))) return 'etf'
  return 'astock'
}
