// Optional OpenAI-compatible Helper API client (DeepSeek, local Ollama, or custom endpoint).
// Pure Node fetch client; never stores or leaks plaintext API keys outside lib/secrets.mjs.
import { settings } from './domain.mjs'
import { getSecret, redactSecrets } from './secrets.mjs'

const SUMMARY_CACHE_MAX = 64
const SUMMARY_CACHE_TTL_MS = 5 * 60_000
const MAX_INFLIGHT_SUMMARIES = 3
const summaryCache = new Map()
let inFlightSummaries = 0

export function isLocalBaseUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || '').trim())
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
    return host === 'localhost' || host === '127.0.0.1' || host === '::1'
  } catch {
    return false
  }
}

function buildCompletionsUrl(rawBaseUrl) {
  const cleaned = String(rawBaseUrl || '').trim().replace(/\/+$/, '')
  if (!cleaned) return null
  let parsed
  try {
    parsed = new URL(cleaned)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (/\/chat\/completions$/i.test(cleaned)) return cleaned
  return cleaned + '/chat/completions'
}

function scrubSecret(text, rawKey = '') {
  let out = redactSecrets(String(text ?? ''))
  const key = String(rawKey || '').trim()
  if (key.length >= 6) {
    out = out.split(key).join('[已隐藏]')
  }
  return out
}

function extractMessageText(payload) {
  const content = payload?.choices?.[0]?.message?.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : ''))
      .join('')
  }
  return ''
}

function stripReasoningTags(text) {
  return String(text || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim()
}

function resolveConfig(overrides = {}) {
  const cfg = settings()?.helperApi || {}
  const baseUrl = String(overrides.baseUrl ?? cfg.baseUrl ?? '').trim()
  const model = String(overrides.model ?? cfg.model ?? '').trim()
  const providedKey = typeof overrides.apiKey === 'string' ? overrides.apiKey.trim() : ''
  const storedKey = String(getSecret('helperApiKey') || '').trim()
  const apiKey = providedKey || storedKey
  const enabled = Boolean(cfg.enabled)
  return { enabled, baseUrl, model, apiKey }
}

export function isHelperApiReady() {
  const { enabled, baseUrl, model, apiKey } = resolveConfig()
  if (!enabled || !model) return false
  if (!buildCompletionsUrl(baseUrl)) return false
  return Boolean(apiKey || isLocalBaseUrl(baseUrl))
}

async function callChatCompletion({ baseUrl, apiKey, model, messages, maxTokens = 64, temperature = 0, timeoutMs = 10_000 }) {
  const endpoint = buildCompletionsUrl(baseUrl)
  if (!endpoint) throw new Error('Base URL 格式无效，请填写 http:// 或 https:// 地址')
  if (!model) throw new Error('请填写模型 ID')
  if (!apiKey && !isLocalBaseUrl(baseUrl)) {
    throw new Error('远程接口需要填写 API Key（本地 localhost / 127.0.0.1 可留空）')
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()

  try {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    }
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`

    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        messages,
        max_tokens: maxTokens,
        temperature,
        stream: false,
      }),
      signal: controller.signal,
    })

    const rawText = await res.text()
    let data = null
    try {
      data = rawText ? JSON.parse(rawText) : null
    } catch {}

    if (!res.ok) {
      const apiMsg =
        data?.error?.message ||
        (typeof data?.error === 'string' ? data.error : '') ||
        data?.message ||
        rawText.slice(0, 200)
      const detail = scrubSecret(apiMsg, apiKey).trim()
      throw new Error(`HTTP ${res.status}${detail ? ' · ' + detail : ''}`)
    }

    const content = scrubSecret(stripReasoningTags(extractMessageText(data)), apiKey)
    return {
      model: String(data?.model || model),
      content,
    }
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw new Error(`请求超时（>${Math.round(timeoutMs / 1000)}s）`)
    }
    throw new Error(scrubSecret(error?.message || '连接辅助 API 失败', apiKey))
  } finally {
    clearTimeout(timer)
  }
}

export async function testHelperApi({ baseUrl, apiKey, model } = {}) {
  const cfg = resolveConfig({ baseUrl, apiKey, model })
  const startedAt = Date.now()
  try {
    const res = await callChatCompletion({
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
      model: cfg.model,
      messages: [
        { role: 'system', content: 'Reply briefly with OK.' },
        { role: 'user', content: 'ping' },
      ],
      maxTokens: 16,
      temperature: 0,
      timeoutMs: 10_000,
    })
    return {
      ok: true,
      latencyMs: Date.now() - startedAt,
      model: res.model,
      reply: res.content.slice(0, 80) || 'OK',
    }
  } catch (error) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      model: cfg.model,
      error: scrubSecret(error?.message || '连接失败', cfg.apiKey).slice(0, 240),
    }
  }
}

function isNoisyProgress({ label = '', detail = '', tool = '' } = {}) {
  const cleanLabel = String(label || '').trim()
  const cleanDetail = String(detail || '').trim()
  const cleanTool = String(tool || '').trim()
  if (!cleanLabel && !cleanDetail) return false

  const hasCjk = (s) => /[\u4e00-\u9fff]/.test(s)
  const looksOpaque = (s) =>
    /[\\/]|--|\b(?:npm|node|git|rg|grep|cat|sed|awk|ls|dir|cd|bash|powershell|cmd|curl|esbuild|vitest|mocha|jest|pytest|python|pip)\b|[{[\]}]|=>|\.(?:m?jsx?|tsx?|css|json|sh|ps1)\b|mcp__|openlife_/i.test(
      s,
    )

  // Already a concise, readable Chinese label with no noisy detail -> skip.
  if (!cleanDetail && hasCjk(cleanLabel) && cleanLabel.length <= 24 && !looksOpaque(cleanLabel)) {
    return false
  }
  if (cleanLabel && (!hasCjk(cleanLabel) || looksOpaque(cleanLabel))) return true
  if (cleanDetail && (looksOpaque(cleanDetail) || (cleanDetail.length >= 18 && !hasCjk(cleanDetail)))) {
    return true
  }
  if (
    cleanTool &&
    /^(?:exec|bash|shell|command|run_command|terminal|edit|write|read|grep|glob|apply_patch|patch|tool)$/i.test(
      cleanTool,
    ) &&
    cleanDetail.length >= 8
  ) {
    return true
  }
  return false
}

function pruneSummaryCache(now) {
  for (const [k, entry] of summaryCache) {
    if (now >= entry.expires) summaryCache.delete(k)
  }
  while (summaryCache.size > SUMMARY_CACHE_MAX) {
    const oldestKey = summaryCache.keys().next().value
    if (oldestKey === undefined) break
    summaryCache.delete(oldestKey)
  }
}

export async function summarizeProgressAsync({ stage = '', label = '', detail = '', tool = '' } = {}) {
  if (!isHelperApiReady()) return null
  if (!isNoisyProgress({ stage, label, detail, tool })) return null

  const cacheKey = `${stage}|${tool}|${String(label).slice(0, 60)}|${String(detail).slice(0, 100)}`
  const now = Date.now()
  const cached = summaryCache.get(cacheKey)
  if (cached && now < cached.expires) return cached.value

  if (inFlightSummaries >= MAX_INFLIGHT_SUMMARIES) return null
  const cfg = resolveConfig()
  inFlightSummaries++
  try {
    const payload = {
      stage: String(stage || '').slice(0, 24),
      tool: String(tool || '').slice(0, 40),
      label: String(label || '').slice(0, 80),
      detail: String(detail || '').slice(0, 160),
    }
    const res = await callChatCompletion({
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
      model: cfg.model,
      messages: [
        {
          role: 'system',
          content:
            '把以下开发或工具执行日志改写成一句极简中文进度短语，严格不超过20个字，不要引号、编号、换行或多余标点。',
        },
        { role: 'user', content: JSON.stringify(payload) },
      ],
      maxTokens: 48,
      temperature: 0.1,
      timeoutMs: 4_000,
    })
    const line = String(res.content || '')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean)
    const cleaned = String(line || '')
      .replace(/^["'「『【*#\-\d.\s]+|["'」』】]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 24)
    if (!cleaned) return null
    pruneSummaryCache(Date.now())
    summaryCache.set(cacheKey, { value: cleaned, expires: Date.now() + SUMMARY_CACHE_TTL_MS })
    return cleaned
  } catch {
    return null
  } finally {
    inFlightSummaries--
  }
}

export async function routeRequestFast(text, bots = []) {
  if (!isHelperApiReady()) return null
  const message = String(text || '').trim().slice(0, 1200)
  if (!message) return null
  const candidates = (Array.isArray(bots) ? bots : []).filter((b) => b && !b.paused && typeof b.id === 'string' && b.id)
  if (!candidates.length) return null

  const cfg = resolveConfig()
  const roster = candidates.map((b) => ({
    id: b.id,
    name: String(b.name || b.id).slice(0, 30),
    covers: String(b.covers || '').slice(0, 120),
    role: String(b.role || '').slice(0, 160),
  }))

  try {
    const res = await callChatCompletion({
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
      model: cfg.model,
      messages: [
        {
          role: 'system',
          content:
            '你是 OpenLife 任务分诊器。根据用户请求从 bots 列表中选择最合适的一位助手，仅返回 JSON：{"botId":"所选id","reason":"15字内中文理由"}。不要输出任何其他文字。',
        },
        { role: 'user', content: JSON.stringify({ message, bots: roster }) },
      ],
      maxTokens: 96,
      temperature: 0,
      timeoutMs: 6_000,
    })
    const stripped = String(res.content || '')
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '')
    let parsed = null
    try {
      parsed = JSON.parse(stripped)
    } catch {
      const match = stripped.match(/\{[\s\S]*\}/)
      if (match) {
        try {
          parsed = JSON.parse(match[0])
        } catch {}
      }
    }
    if (!parsed || typeof parsed !== 'object') return null
    const botId = String(parsed.botId || '').trim()
    if (!candidates.some((b) => b.id === botId)) return null
    const reason = scrubSecret(String(parsed.reason || '').replace(/\s+/g, ' ').trim(), cfg.apiKey).slice(0, 100)
    return { botId, reason }
  } catch {
    return null
  }
}
