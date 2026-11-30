/**
 * Image import: persist an uploaded screenshot, then read it through the
 * installed modlens vision bridge (a Host tool) and return its text.
 *
 * The bridge is optional: without it the panel reports a clear message and the
 * text/JSON importers still work.
 */

import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { dataDir, pruneDir } from './store.js'

const MIME_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }
const MAX_BYTES = 8 * 1024 * 1024

export async function saveImage(dataUrl, name) {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl || ''))
  if (!match) throw new Error('仅支持 PNG / JPEG / WebP 截图')
  const buffer = Buffer.from(match[2], 'base64')
  if (buffer.length === 0) throw new Error('图片内容为空')
  if (buffer.length > MAX_BYTES) throw new Error('图片超过 8MB，请压缩后再试')
  const dir = path.join(dataDir(), 'uploads')
  await mkdir(dir, { recursive: true })
  const suffix = Math.random().toString(36).slice(2, 8)
  const file = path.join(dir, `${Date.now()}-${suffix}.${MIME_EXT[match[1]]}`)
  await writeFile(file, buffer)
  await pruneDir(dir, 50)
  return { file, bytes: buffer.length, name: String(name || '') }
}

export function hasVisionBridge(tools) {
  return Boolean(tools && typeof tools.get === 'function' && tools.get('modlens_read_image'))
}

export async function readImageText(tools, filePath) {
  if (!hasVisionBridge(tools)) {
    throw new Error('未检测到视觉桥 modlens，请安装后重试，或改用文本/JSON 导入')
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 150_000)
  try {
    const result = await tools.execute({
      callId: `stock-watch-import-${Date.now()}`,
      name: 'modlens_read_image',
      arguments: { path: filePath, prompt: '逐行读出股票代码、名称、价格与涨跌幅' },
      signal: controller.signal,
    })
    if (result?.isError) {
      throw new Error(result.error?.message || '视觉识别失败')
    }
    const value = result?.value
    const parts = []
    if (value?.ocr?.full_text) parts.push(value.ocr.full_text)
    for (const region of value?.layout?.regions || []) {
      if (region && typeof region.text === 'string' && region.text.trim()) parts.push(region.text)
    }
    if (parts.length === 0) {
      for (const block of result?.content || []) {
        if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
      }
    }
    const text = parts.join('\n').trim()
    if (!text) throw new Error('视觉识别没有返回文字')
    return { text, value }
  } finally {
    clearTimeout(timer)
  }
}
