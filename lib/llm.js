/**
 * Thin wrapper around the Host `llm` service.
 *
 * The plugin never stores API keys: it asks the running Harness which
 * providers/models are configured and streams through the same adapter the
 * chat UI uses, so keys, retries and proxies stay in one place.
 */

const MODEL_TTL_MS = 5 * 60_000
const CALL_TIMEOUT_MS = 120_000

export function createLlmRunner(ctx) {
  let cached = null

  function service() {
    const llm = ctx.get('llm')
    if (!llm || typeof llm.stream !== 'function') {
      throw new Error('当前环境未提供大模型服务（llm），请确认 DSH 版本或登录状态')
    }
    return llm
  }

  function defaultSelection() {
    try {
      const selector = ctx.get('agentDefaultModel')
      const selection = selector?.currentSelection?.()
      if (selection && (selection.provider || selection.providerId) && (selection.model || selection.modelId)) {
        return {
          provider: String(selection.provider || selection.providerId),
          model: String(selection.model || selection.modelId),
        }
      }
    } catch {
      // The selector is optional; a missing default simply leaves the task unconfigured.
    }
    return null
  }

  async function listModels(force = false) {
    if (!force && cached && Date.now() - cached.at < MODEL_TTL_MS) return cached.value
    const llm = service()
    const providers = llm.listProviders() || []
    const value = { providers: [], default: defaultSelection(), fetchedAt: Date.now() }
    for (const provider of providers) {
      try {
        const models = await llm.listModels(provider.id)
        value.providers.push({
          id: provider.id,
          name: provider.name || provider.id,
          models: (models || []).map((model) => ({
            id: model.id,
            name: model.name || model.id,
            description: model.description || '',
          })),
        })
      } catch (error) {
        value.providers.push({
          id: provider.id,
          name: provider.name || provider.id,
          models: [],
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    cached = { at: Date.now(), value }
    return value
  }

  async function complete({ provider, model, system, prompt, maxTokens = 1600, temperature = 0.4 }) {
    if (!provider || !model) throw new Error('尚未选择大模型，请在任务配置里选择模型')
    const llm = service()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), CALL_TIMEOUT_MS)
    let text = ''
    let failure = null
    try {
      const stream = llm.stream({
        provider,
        model,
        system,
        messages: [{ role: 'user', content: [{ type: 'text', text: String(prompt || '') }] }],
        temperature,
        maxTokens,
        signal: controller.signal,
      })
      for await (const chunk of stream) {
        if (!chunk || typeof chunk !== 'object') continue
        if (chunk.type === 'text-delta') text += String(chunk.text || '')
        else if (chunk.type === 'finish') {
          const reason = chunk.reason || {}
          if (reason.kind === 'error' || reason.kind === 'aborted') {
            failure = reason.failure?.message || (reason.kind === 'aborted' ? '调用已取消' : '模型调用失败')
          }
        }
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new Error(`模型调用失败：${reason}`)
    } finally {
      clearTimeout(timer)
    }
    if (failure) throw new Error(`模型调用失败：${failure}`)
    const output = text.trim()
    if (!output) throw new Error('模型没有返回内容')
    return output
  }

  return { listModels, complete, defaultSelection, available: () => Boolean(ctx.get('llm')) }
}
