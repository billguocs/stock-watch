/**
 * Prompt audit: turn a scored review into a reviewable prompt patch.
 *
 * The patch is deterministic (numbers in, rules out) and is always applied as an
 * append, so the diff is stable and the user can compare before/after before
 * confirming. Nothing here writes state — the caller validates the "before"
 * snapshot and persists the result.
 */

const HEADER = '## 审计反馈（自动追加，可删除）'

const LINE_MAP = {
  方向判断偏弱:
    '首行固定输出大盘方向（偏强 / 偏弱 / 震荡），并给出依据：指数涨跌、涨跌家数、成交额。',
  个股结论跑不赢基准:
    '每只个股先写相对基准（上证指数 / 恒生科技）的超额强弱，再给动作；跑不赢基准时不得给加仓。',
  报告缺少触发价:
    '每只个股固定输出一行「代码 名称 触发价 动作」，没有触发价时写现价并标注「现价」。',
  缺少明确的大盘方向结论:
    '报告第一行必须是方向结论（偏强 / 偏弱 / 震荡），不允许省略或只写「震荡偏强」之类模糊词。',
  '加仓 / 持有信号胜率不足':
    '加仓或持有必须同时满足：成交量放大、所属板块同步走强；两者缺一就降级为观望。',
  '减仓 / 回避偏早':
    '减仓分两批执行，并给出 2% 的缓冲位；未跌破缓冲位不改判断，避免被日内波动洗出。',
}

const INVALIDATION_LINE = '每条动作后附一行失效条件：跌破某价 / 涨回某价 / T+2 未兑现即离场。'

function asRate(value) {
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

/** Rules worth adding, derived from the audit numbers and suggestion titles. */
export function auditLines(analysis = {}) {
  const audit = analysis.audit || {}
  const titles = new Set((analysis.suggestions || []).map((item) => item.title))
  const out = []
  const add = (key, text) => {
    if (!text || out.some((item) => item.key === key)) return
    out.push({ key, text })
  }

  const directionRate = asRate(audit.direction?.rate)
  const stockRate = asRate(audit.stock?.rate)
  if (titles.has('方向判断偏弱') || (directionRate !== null && directionRate < 50)) add('direction', LINE_MAP['方向判断偏弱'])
  if (titles.has('个股结论跑不赢基准') || (stockRate !== null && stockRate < 50)) add('stock', LINE_MAP['个股结论跑不赢基准'])
  if (titles.has('报告缺少触发价')) add('price', LINE_MAP['报告缺少触发价'])
  if (titles.has('缺少明确的大盘方向结论')) add('call', LINE_MAP['缺少明确的大盘方向结论'])
  if (titles.has('加仓 / 持有信号胜率不足')) add('add', LINE_MAP['加仓 / 持有信号胜率不足'])
  if (titles.has('减仓 / 回避偏早')) add('trim', LINE_MAP['减仓 / 回避偏早'])

  const score = asRate(audit.score)
  if (score !== null && score < 75) add('invalid', INVALIDATION_LINE)
  // "方向" and "大盘结论" describe the same fix; keep the version with evidence.
  if (out.some((item) => item.key === 'direction') && out.some((item) => item.key === 'call')) {
    return out.filter((item) => item.key !== 'call')
  }
  return out
}

/** Simple line diff (LCS) so the client can show added / removed lines. */
export function diffLines(before, after) {
  const a = String(before || '').split('\n')
  const b = String(after || '').split('\n')
  const n = a.length
  const m = b.length
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  const out = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ type: 'same', text: a[i] })
      i += 1
      j += 1
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ type: 'del', text: a[i] })
      i += 1
    } else {
      out.push({ type: 'add', text: b[j] })
      j += 1
    }
  }
  while (i < n) {
    out.push({ type: 'del', text: a[i] })
    i += 1
  }
  while (j < m) {
    out.push({ type: 'add', text: b[j] })
    j += 1
  }
  return out
}

function composePatch(prompt, lines) {
  const hasHeader = String(prompt || '').includes(HEADER)
  const body = lines.map((item) => `- ${item.text}`).join('\n')
  return hasHeader ? body : `${HEADER}\n${body}`
}

/**
 * Build a prompt patch for one audited run.
 *
 * @param {object} args `{ run, task, agent, analysis }`
 * @returns {object} `{ supported, unchanged?, reason, target, before, after, addedLines, diff, history }`
 */
export function buildProposal({ run, task, agent, analysis } = {}) {
  const target = agent
    ? { kind: 'agent', id: agent.id, name: agent.name || agent.id }
    : task && (task.prompt || task.system)
      ? { kind: 'task', id: task.id, name: task.name || task.id }
      : null
  if (!target) {
    return {
      supported: false,
      hint: '该任务走规则判断，没有提示词可改。规则类优化请在「智能体 / 规则集」里调整，或把任务切换到大模型模式。',
    }
  }
  const audit = analysis?.audit || {}
  const beforePromptRaw = String((agent || task)?.prompt || '')
  const lines = auditLines(analysis).filter((item) => !beforePromptRaw.includes(item.text))
  if (!lines.length) {
    return {
      supported: true,
      unchanged: true,
      hint: '当前报告没有新增的可执行约束（或这些约束已写进提示词），先积累到 T+1 判定后再试。',
      target,
      score: audit.score ?? null,
      grade: audit.grade || 'pending',
    }
  }
  const system = String((agent || task)?.system || '')
  const beforePrompt = String((agent || task)?.prompt || '')
  const patch = composePatch(beforePrompt, lines)
  const afterPrompt = beforePrompt.trim() ? `${beforePrompt.replace(/\s+$/, '')}\n\n${patch}` : patch
  if (afterPrompt.length > 8000) {
    return {
      supported: false,
      hint: '提示词已接近 8000 字上限，请先在智能体编辑器里精简旧规则，再回来应用审计建议。',
      target,
    }
  }
  const reason =
    `评分 ${audit.score ?? '—'}${audit.grade && audit.grade !== 'pending' ? `（${audit.grade}）` : ''}` +
    ` · 方向 ${audit.direction?.rate ?? '—'}% · 个股 ${audit.stock?.rate ?? '—'}%` +
    ` · 追加 ${lines.length} 条约束`
  const history = ((agent || task)?.promptHistory || []).slice(0, 5).map((entry) => ({
    at: Number(entry.at) || 0,
    note: String(entry.note || ''),
    score: entry.score ?? null,
  }))
  return {
    supported: true,
    runId: run?.id || '',
    taskId: task?.id || '',
    taskName: task?.name || '',
    runAt: run?.at || null,
    score: audit.score ?? null,
    grade: audit.grade || 'pending',
    target,
    before: { system, prompt: beforePrompt },
    after: { system, prompt: afterPrompt },
    addedLines: lines.map((item) => item.text),
    reason,
    diff: diffLines(beforePrompt, afterPrompt),
    history,
  }
}

export { HEADER as AUDIT_HEADER }
