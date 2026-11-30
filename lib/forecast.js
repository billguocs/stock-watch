/**
 * Price forecast and key-level playbook for one symbol.
 *
 * Inputs are the same objects the advice model already uses (daily bars, live
 * quote, trend summary, sector boards, news). Output is deliberately plain
 * numbers + Chinese labels so the client can render it without extra math.
 *
 * Everything here is a mechanical extrapolation, not investment advice.
 */

function round(value, digits = 2) {
  if (!Number.isFinite(value)) return null
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function signed(value, digits = 2) {
  if (!Number.isFinite(value)) return null
  const rounded = round(value, digits)
  return `${rounded > 0 ? '+' : ''}${rounded}`
}

function lastBar(bars) {
  const rows = Array.isArray(bars) ? bars : []
  return rows.length ? rows[rows.length - 1] : null
}

/** Average true range in percent of price over the last `period` bars. */
function atrPct(bars, price) {
  const rows = (Array.isArray(bars) ? bars : []).slice(-14)
  if (!rows.length || !Number.isFinite(price) || price <= 0) return 2
  let sum = 0
  let count = 0
  for (const bar of rows) {
    const high = bar.high ?? bar.close
    const low = bar.low ?? bar.close
    if (!Number.isFinite(high) || !Number.isFinite(low)) continue
    sum += ((high - low) / price) * 100
    count += 1
  }
  return count ? clamp(sum / count, 0.6, 12) : 2
}

/**
 * Swing highs/lows over the last `lookback` bars, plus the classic moving
 * averages and 20-day extremes. Each pivot is later labelled support or
 * resistance against the current price and given a plain-language play.
 */
function collectLevels(bars, trend, price) {
  const rows = (Array.isArray(bars) ? bars : []).slice(-90)
  const pivots = []
  const push = (value, tag) => {
    if (!Number.isFinite(value) || value <= 0) return
    pivots.push({ value, tag })
  }
  for (let index = 2; index < rows.length - 2; index += 1) {
    const bar = rows[index]
    const high = bar.high ?? bar.close
    const low = bar.low ?? bar.close
    const window = rows.slice(index - 2, index + 3)
    const isHigh = window.every((item) => (item.high ?? item.close) <= high)
    const isLow = window.every((item) => (item.low ?? item.close) >= low)
    if (isHigh) push(high, 'swingHigh')
    if (isLow) push(low, 'swingLow')
  }
  if (trend) {
    push(trend.ma5, 'ma5')
    push(trend.ma10, 'ma10')
    push(trend.ma20, 'ma20')
    push(trend.ma60, 'ma60')
    push(trend.high20, 'high20')
    push(trend.low20, 'low20')
  }

  // Merge pivots that sit within 0.4% of each other; the strongest tag wins.
  const merged = []
  for (const pivot of pivots.sort((a, b) => a.value - b.value)) {
    const previous = merged[merged.length - 1]
    if (previous && Math.abs(pivot.value - previous.value) / price < 0.004) {
      previous.hits += 1
      continue
    }
    merged.push({ value: pivot.value, tag: pivot.tag, hits: 1 })
  }

  const levels = merged.map((item) => {
    const distancePct = round(((item.value - price) / price) * 100, 2)
    const above = item.value >= price
    const strength = item.hits >= 3 ? 'strong' : item.hits === 2 ? 'medium' : 'weak'
    const action = above
      ? item.value > price * 1.02
        ? '突破后跟进，站不稳则减仓'
        : '接近压力位先减一半，放量突破再加回'
      : distancePct > -2
        ? '跌破即止损，不接飞刀'
        : '回踩不破可低吸，跌破则空仓'
    return {
      price: round(item.value, 3),
      kind: above ? 'resistance' : 'support',
      distancePct,
      strength,
      action,
      tag: item.tag,
    }
  })

  // Keep the six closest levels on each side of the price, nearest first.
  const above = levels.filter((level) => level.kind === 'resistance').slice(0, 3)
  const below = levels.filter((level) => level.kind === 'support').slice(-3).reverse()
  return [...above, ...below].sort((a, b) => Math.abs(a.distancePct) - Math.abs(b.distancePct)).slice(0, 6)
}

/** Intraday breakout / breakdown plan around today's pivot and range. */
function intradayPlan(quote, trend, price, atr) {
  const bar = lastBar([])
  void bar
  const high = quote?.high ?? trend?.high20 ?? price
  const low = quote?.low ?? trend?.low20 ?? price
  const prevClose = quote?.prevClose ?? price
  const round2 = (value) => round(value, 3)
  const tick = Math.max(price * 0.001, 0.001)
  const pivot = round2((high + low + price) / 3)
  const r1 = round2(2 * pivot - low)
  const s1 = round2(2 * pivot - high)
  const state = quote?.state || 'live'

  const longTrigger = round2(Math.max(high, price) + tick)
  const shortTrigger = round2(Math.min(low, price) - tick)
  const buffer = (price * clamp(atr, 0.6, 12)) / 100
  const longTarget = round2(Math.max(r1, price + buffer * 0.8))
  const shortTarget = round2(Math.min(s1, price - buffer * 0.8))
  const stop = round2(Math.max(shortTarget, price - buffer * 1.2))

  let note = '区间震荡，等突破方向再动手，别在中间追单。'
  if (price > pivot) note = `站上中枢 ${pivot}，回踩不破偏多；跌破 ${pivot} 视为假突破。`
  else note = `位于中枢 ${pivot} 下方，反抽不过先减；站回 ${pivot} 再转多。`
  if (state === 'preopen') note = `未开盘，按昨收 ${round2(prevClose)} 测算；开盘 15 分钟内的量能决定方向。`
  if (state === 'suspended') note = '停牌中，复牌首日波动通常放大，先看集合竞价再决定。'

  return {
    pivot,
    longTrigger,
    longTarget,
    shortTrigger,
    shortTarget,
    stop,
    note,
    range: { low: round2(low), high: round2(high) },
  }
}

function reasonList({ price, trend, boards, news, market, score, atr, plan }) {
  const bull = []
  const bear = []
  const pushBull = (title, detail) => bull.push({ title, detail })
  const pushBear = (title, detail) => bear.push({ title, detail })

  if (trend) {
    if (trend.ma20 !== null && price >= trend.ma20) {
      pushBull('站上 20 日线', `现价 ${round(price, 3)} 高于 20 日线 ${trend.ma20}，中期结构仍在多方手里（偏离 ${signed(((price - trend.ma20) / trend.ma20) * 100)}%）。`)
    } else if (trend.ma20 !== null) {
      pushBear('跌破 20 日线', `现价 ${round(price, 3)} 低于 20 日线 ${trend.ma20}，反抽该线容易遇压（偏离 ${signed(((price - trend.ma20) / trend.ma20) * 100)}%）。`)
    }
    if (trend.ma5 !== null && trend.ma10 !== null && trend.ma20 !== null) {
      if (trend.ma5 > trend.ma10 && trend.ma10 > trend.ma20) {
        pushBull('均线多头排列', `5/10/20 日线依次向上（${trend.ma5} > ${trend.ma10} > ${trend.ma20}），回踩 5 日线是主要买点。`)
      } else if (trend.ma5 < trend.ma10 && trend.ma10 < trend.ma20) {
        pushBear('均线空头排列', `5/10/20 日线依次向下（${trend.ma5} < ${trend.ma10} < ${trend.ma20}），反弹到 10 日线附近先减压。`)
      }
    }
    if (trend.ma20Slope !== null) {
      if (trend.ma20Slope > 0.3) pushBull('20 日线抬升', `20 日线较 5 个交易日前抬升 ${signed(trend.ma20Slope)}%，趋势重心上移。`)
      else if (trend.ma20Slope < -0.3) pushBear('20 日线下压', `20 日线较 5 个交易日前下移 ${signed(trend.ma20Slope)}%，中期重心下移。`)
    }
    if (trend.rsi14 !== null) {
      if (trend.rsi14 >= 70) pushBear('RSI 过热', `RSI14 为 ${trend.rsi14}，短线追高容易吃回撤，等回踩再介入。`)
      else if (trend.rsi14 <= 30) pushBull('RSI 超卖', `RSI14 为 ${trend.rsi14}，超卖区出现止跌信号时反弹弹性大。`)
      else if (trend.rsi14 >= 50) pushBull('RSI 偏强', `RSI14 为 ${trend.rsi14}，动能站在多方一侧但未过热。`)
      else pushBear('RSI 偏弱', `RSI14 为 ${trend.rsi14}，动能不足，反弹级别有限。`)
    }
    if (trend.volRatio !== null) {
      if (trend.volRatio >= 1.5) pushBull('量能放大', `今日成交量是近 5 日均量的 ${trend.volRatio} 倍，上涨有量配合。`)
      else if (trend.volRatio <= 0.7) pushBear('量能萎缩', `今日成交量只有近 5 日均量的 ${trend.volRatio} 倍，突破缺少承接。`)
    }
    if (trend.fiveDayPct !== null) {
      if (trend.fiveDayPct > 0) pushBull('五日动能向上', `近 5 个交易日累计 ${signed(trend.fiveDayPct)}%，短线趋势向上。`)
      else if (trend.fiveDayPct < 0) pushBear('五日动能向下', `近 5 个交易日累计 ${signed(trend.fiveDayPct)}%，短线趋势向下。`)
    }
  }

  const boardList = Array.isArray(boards) ? boards.filter((board) => Number.isFinite(board.changePct)) : []
  if (boardList.length) {
    const average = boardList.reduce((sum, board) => sum + board.changePct, 0) / boardList.length
    const best = boardList.slice().sort((a, b) => b.changePct - a.changePct)[0]
    const worst = boardList.slice().sort((a, b) => a.changePct - b.changePct)[0]
    if (average > 0.5) {
      pushBull('所属板块走强', `相关板块平均 ${signed(average)}%，最强「${best.name}」${signed(best.changePct)}%，板块效应提供顺风。`)
    } else if (average < -0.5) {
      pushBear('所属板块走弱', `相关板块平均 ${signed(average)}%，最弱「${worst.name}」${signed(worst.changePct)}%，个股很难独善其身。`)
    }
  }

  if (news && Number.isFinite(news.score) && news.score !== 0) {
    const first = news.items?.[0]
    if (news.score > 0) pushBull('资讯偏正面', `${news.items?.length || 0} 条资讯整体偏多${first ? `，如「${first.title}」` : ''}。`)
    else pushBear('资讯偏负面', `${news.items?.length || 0} 条资讯整体偏空${first ? `，如「${first.title}」` : ''}。`)
  }

  if (market) {
    const regime = market.regime || market.trend
    if (regime === 'bull' || regime === 'strong') pushBull('大盘环境偏暖', `大盘处于${regime === 'strong' ? '强势' : '偏强'}区间，个股做多容错率更高。`)
    else if (regime === 'bear' || regime === 'weak') pushBear('大盘环境偏冷', `大盘处于${regime === 'bear' ? '偏弱' : '弱势'}区间，个股冲高回落概率增加。`)
  }

  if (score >= 40 && bull.length < 3) pushBull('综合评分靠前', `规则评分 ${score} 分，多项指标同向，趋势延续概率较高。`)
  if (score <= -40 && bear.length < 3) pushBear('综合评分靠后', `规则评分 ${score} 分，多项指标转弱，防守优先。`)

  if (!bull.length) {
    bull.push({
      title: '超跌修复空间',
      detail: `多项指标已处低位，若在 ${plan.shortTrigger} 附近止跌并放量，存在技术性反弹空间。`,
    })
  }
  if (!bear.length) {
    bear.push({
      title: '短线波动风险',
      detail: `日均波幅约 ${atr}%，追高容易吃回撤；跌破 ${plan.stop} 需先离场。`,
    })
  }
  return { bull: bull.slice(0, 5), bear: bear.slice(0, 5) }
}

/**
 * @param {{ bars?: Array, quote?: object|null, trend?: object|null, boards?: Array, news?: object|null, market?: object|null, advice?: object|null }} input
 */
export function computeForecast(input = {}) {
  const bars = Array.isArray(input.bars) ? input.bars : []
  const quote = input.quote || null
  const trend = input.trend || null
  const bar = lastBar(bars)
  const price = Number.isFinite(quote?.price) ? quote.price : Number.isFinite(bar?.close) ? bar.close : null
  if (!price || price <= 0) return null

  const score = clamp(Math.round(Number(input.advice?.score ?? 0)), -100, 100)
  const atr = atrPct(bars, price)
  const plan = intradayPlan(quote, trend, price, atr)
  const levels = collectLevels(bars, trend, price)

  const mom5 = Number.isFinite(trend?.fiveDayPct) ? trend.fiveDayPct : 0
  const mom20 = Number.isFinite(trend?.twentyDayPct) ? trend.twentyDayPct : 0
  const slope = Number.isFinite(trend?.ma20Slope) ? trend.ma20Slope : 0
  const expected5 = clamp(0.35 * mom5 + 0.15 * mom20 + 0.08 * slope + 0.10 * score, -15, 15)
  const expected30 = clamp(0.12 * mom5 + 0.45 * mom20 + 0.35 * slope + 0.18 * score, -35, 35)
  const vol5 = clamp(atr * Math.sqrt(5), 1.5, 18)
  const vol30 = clamp(atr * Math.sqrt(30), 4, 45)

  const horizon = (days, expected, volatility, method) => {
    const target = round(price * (1 + expected / 100), 3)
    const low = round(price * (1 + (expected - volatility) / 100), 3)
    const high = round(price * (1 + (expected + volatility) / 100), 3)
    const edge = Math.abs(expected) / Math.max(volatility, 0.1)
    const confidence = days >= 30
      ? edge >= 0.45 && bars.length >= 60 ? 'medium' : 'low'
      : edge >= 0.5 && bars.length >= 40 ? 'high' : edge >= 0.25 ? 'medium' : 'low'
    return {
      days,
      pct: round(expected, 2),
      target,
      low,
      high,
      volatility: round(volatility, 2),
      confidence,
      method,
    }
  }

  const horizons = [
    horizon(5, expected5, vol5, `以 5 日动能 ${signed(mom5)}%、20 日线斜率 ${signed(slope)}%、评分 ${score} 加权，波动按日 ATR ${round(atr, 2)}% 放大 √5 倍`),
    horizon(30, expected30, vol30, `以 20 日动能 ${signed(mom20)}%、斜率 ${signed(slope)}%、评分 ${score} 加权，波动按 √30 倍放大；周期越长误差越大，仅作区间参考`),
  ]

  const { bull, bear } = reasonList({
    price,
    trend,
    boards: input.boards,
    news: input.news,
    market: input.market,
    score,
    atr: round(atr, 2),
    plan,
  })

  const bias = score >= 20 ? 'long' : score <= -20 ? 'short' : 'neutral'
  const biasText = bias === 'long' ? '偏多' : bias === 'short' ? '偏空' : '中性'
  const summary = bias === 'long'
    ? `评分 ${score} 分（${biasText}）：优先等 ${plan.longTrigger} 放量突破再开多，目标 ${plan.longTarget}，跌破 ${plan.stop} 离场。`
    : bias === 'short'
      ? `评分 ${score} 分（${biasText}）：反抽 ${plan.shortTrigger} 不过可试空/减仓，目标 ${plan.shortTarget}，站回 ${plan.pivot} 止损。`
      : `评分 ${score} 分（${biasText}）：在 ${plan.shortTrigger}–${plan.longTrigger} 区间高抛低吸，突破任一侧再顺势。`

  return {
    at: Date.now(),
    price: round(price, 3),
    score,
    bias,
    biasText,
    atrPct: round(atr, 2),
    summary,
    intraday: plan,
    levels,
    horizons,
    reasons: { bull, bear },
  }
}
