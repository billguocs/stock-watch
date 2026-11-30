/**
 * Outbound push channels. Tasks, alerts and manual tests all funnel through
 * `sendPush`, so every channel supports the same message shape.
 *
 * Supported: DingTalk robot (optional HMAC sign), WeCom robot, Feishu robot
 * (optional sign), Bark, ServerChan, PushPlus, Telegram bot, generic webhook.
 */

import crypto from 'node:crypto'

const TIMEOUT_MS = 12_000

export const PUSH_CHANNELS = ['dingtalk', 'wecom', 'feishu', 'bark', 'serverchan', 'pushplus', 'telegram', 'webhook']

export const CHANNEL_LABEL = {
  dingtalk: '钉钉',
  wecom: '企业微信',
  feishu: '飞书',
  bark: 'Bark（iOS）',
  serverchan: 'Server酱',
  pushplus: 'PushPlus',
  telegram: 'Telegram',
  webhook: '通用 Webhook',
}

async function postJSON(url, body) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    let response
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
    } catch (error) {
      const reason =
        error?.cause?.code ||
        error?.cause?.errors?.[0]?.code ||
        error?.cause?.message ||
        (error.name === 'AbortError' ? '超时' : error.message)
      throw new Error(`无法连接推送服务：${reason}`)
    }
    const text = await response.text()
    return { status: response.status, ok: response.ok, text }
  } finally {
    clearTimeout(timer)
  }
}

function signedDingTalkUrl(webhook, secret) {
  if (!secret) return webhook
  const timestamp = Date.now()
  const sign = crypto.createHmac('sha256', secret).update(`${timestamp}\n${secret}`).digest('base64')
  const joiner = webhook.includes('?') ? '&' : '?'
  return `${webhook}${joiner}timestamp=${timestamp}&sign=${encodeURIComponent(sign)}`
}

function feishuSign(secret) {
  const timestamp = String(Math.floor(Date.now() / 1000))
  const stringToSign = `${timestamp}\n${secret}`
  const sign = crypto.createHmac('sha256', stringToSign).update('').digest('base64')
  return { timestamp, sign }
}

function channelConfig(push, channel) {
  const nested = push?.channels?.[channel]
  if (nested && typeof nested === 'object') return nested
  // Legacy v2 layout: one webhook/secret pair stored at the top level.
  return { webhook: push?.webhook, secret: push?.secret, url: push?.webhook }
}

function requireValue(value, label) {
  const text = String(value || '').trim()
  if (!text) throw new Error(`未配置${label}`)
  return text
}

function requireHttp(value, label) {
  const text = requireValue(value, label)
  if (!/^https?:\/\/\S+$/i.test(text)) throw new Error(`${label}不是有效的 http(s) 地址`)
  return text
}

function parse(text) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/**
 * Send one message.
 *
 * @param {object} push settings.push
 * @param {{title:string, text:string}} message
 * @param {string} [override] channel id, used by the task editor and tests
 */
export async function sendPush(push, message, override = '') {
  if (!push || push.enabled !== true) throw new Error('推送未启用')
  const channel = PUSH_CHANNELS.includes(override)
    ? override
    : PUSH_CHANNELS.includes(push.channel)
      ? push.channel
      : 'dingtalk'
  const config = channelConfig(push, channel)
  const title = String(message?.title || '个股雷达').slice(0, 80)
  const text = String(message?.text || '').slice(0, 4000)
  const at = new Date().toISOString()

  let result
  if (channel === 'dingtalk') {
    const webhook = requireHttp(config.webhook, '钉钉 webhook')
    result = await postJSON(signedDingTalkUrl(webhook, config.secret || ''), {
      msgtype: 'markdown',
      markdown: { title, text },
    })
  } else if (channel === 'wecom') {
    const webhook = requireHttp(config.webhook, '企业微信 webhook')
    result = await postJSON(webhook, { msgtype: 'markdown', markdown: { content: text } })
  } else if (channel === 'feishu') {
    const webhook = requireHttp(config.webhook, '飞书 webhook')
    const body = { msg_type: 'text', content: { text: `${title}\n${text}` } }
    if (config.secret) Object.assign(body, feishuSign(config.secret))
    result = await postJSON(webhook, body)
  } else if (channel === 'bark') {
    const endpoint = requireHttp(config.endpoint || 'https://api.day.app', 'Bark 服务器地址').replace(/\/+$/, '')
    const key = requireValue(config.key, 'Bark key')
    result = await postJSON(`${endpoint}/${encodeURIComponent(key)}`, { title, body: text, group: 'stock-watch' })
  } else if (channel === 'serverchan') {
    const key = requireValue(config.key, 'Server酱 SendKey')
    result = await postJSON(`https://sctapi.ftqq.com/${encodeURIComponent(key)}.send`, { title, desp: text })
  } else if (channel === 'pushplus') {
    const token = requireValue(config.token, 'PushPlus token')
    result = await postJSON('https://www.pushplus.plus/send', {
      token,
      title,
      content: text,
      template: 'markdown',
    })
  } else if (channel === 'telegram') {
    const botToken = requireValue(config.botToken, 'Telegram bot token')
    const chatId = requireValue(config.chatId, 'Telegram chat id')
    result = await postJSON(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      chat_id: chatId,
      text: `${title}\n\n${text}`,
      parse_mode: 'Markdown',
      disable_web_page_preview: true,
    })
  } else {
    const url = requireHttp(config.url || config.webhook, 'Webhook 地址')
    result = await postJSON(url, { source: 'stock-watch', title, text, at })
  }

  if (!result.ok) throw new Error(`HTTP ${result.status}：${result.text.slice(0, 160) || '无响应内容'}`)

  const payload = parse(result.text)
  if (payload && typeof payload === 'object') {
    const code =
      channel === 'bark' || channel === 'pushplus'
        ? payload.code
        : (payload.errcode ?? payload.code ?? payload.StatusCode)
    const okCodes = channel === 'bark' || channel === 'pushplus' ? [200] : [0]
    if (typeof code === 'number' && !okCodes.includes(code)) {
      const detail = payload.errmsg || payload.message || payload.msg || payload.description || ''
      throw new Error(`推送被拒绝：code ${code}${detail ? ` ${detail}` : ''}`)
    }
    if (channel === 'telegram' && payload.ok === false) {
      throw new Error(`推送被拒绝：${payload.description || 'telegram 返回失败'}`)
    }
  }

  return { ok: true, channel, status: result.status }
}

/** Whether the selected channel has enough configuration to send. */
export function channelReady(push, channel) {
  const config = channelConfig(push, channel)
  if (channel === 'bark') return Boolean(config.key)
  if (channel === 'serverchan') return Boolean(config.key)
  if (channel === 'pushplus') return Boolean(config.token)
  if (channel === 'telegram') return Boolean(config.botToken && config.chatId)
  const url = config.url || config.webhook
  return Boolean(url && /^https?:\/\//i.test(String(url)))
}
