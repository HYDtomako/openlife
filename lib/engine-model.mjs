import { execFile } from 'node:child_process'
import { promisify, stripVTControlCharacters } from 'node:util'
import {
  clearCodexModelCache,
  probeCodexModels,
  resolveCodexModel,
  selectCodexModel,
} from './codex-model.mjs'

const exec = promisify(execFile)
const agyKey = (name) => name.toLowerCase().replace(/[\s()（）-]+/g, '')
const cacheMs = 5 * 60_000
let agyCache

export const CLAUDE_PRESET_MODELS = Object.freeze([
  { id: 'sonnet', displayName: 'Claude Sonnet（均衡默认）', isDefault: true },
  { id: 'opus', displayName: 'Claude Opus（深度推理）' },
  { id: 'haiku', displayName: 'Claude Haiku（极速轻量）' },
])

const agyCacheKey = (binary, env) =>
  JSON.stringify([binary, env?.HOME, env?.USERPROFILE, env?.LOCALAPPDATA])

export function clearAgyModelCache() {
  agyCache = undefined
}

export function getCachedAgyModels({ binary, env } = {}) {
  if (!agyCache || !Array.isArray(agyCache.models)) return null
  if (Date.now() >= agyCache.expires) {
    if (!agyCache.promise) agyCache = undefined
    return null
  }
  if (binary && agyCache.key !== agyCacheKey(binary, env)) return null
  return agyCache.models
}

// Pure in-memory lookup with zero subprocess overhead for runtime hot paths.
export function tryResolveCachedAgyModel(requested, context = {}) {
  const name = String(requested ?? '').trim()
  if (!name) return null
  const cached = getCachedAgyModels(context)
  if (!cached?.length) return null
  try {
    return resolveAgyModel(name, cached)
  } catch {
    return null
  }
}

export function parseAgyModels(stdout) {
  const models = []
  for (const line of stripVTControlCharacters(stdout).split(/\r?\n/)) {
    const [id, displayName] = line.split('\t').map((part) => part.trim())
    if (!id || !displayName || /\s/.test(id) || /^id$/i.test(id)) continue
    models.push({ id, displayName })
  }
  return models
}

export function resolveAgyModel(requested, models) {
  const name = requested.trim()
  const key = agyKey(name)
  const match =
    models.find((m) => m.id === name) ||
    models.find((m) => m.displayName === name) ||
    (key && models.find((m) => agyKey(m.id) === key || agyKey(m.displayName) === key))
  if (match) return match.id
  throw Error(`无法识别 Antigravity 模型「${name}」。可用的模型 ID：${models.map((m) => m.id).join('、')}`)
}

async function loadAgyModels([program, ...pre], env, cwd) {
  let result
  try {
    result = await exec(program, [...pre, 'models'], { env, cwd, windowsHide: true, timeout: 20_000 })
  } catch (error) {
    if (error.killed) throw Error('读取 Antigravity 模型列表超时，请稍后重试')
    throw Error('无法读取 Antigravity 模型列表，请检查网络和登录状态后重试')
  }
  const models = parseAgyModels(result.stdout)
  if (!models.length) throw Error('未能从 agy models 读取有效的模型列表')
  return models
}

async function agyModels({ binary, env, cwd, signal, refresh = false }) {
  if (!binary) throw Error('请安装并登录 Antigravity CLI (agy)')
  if (signal?.aborted) throw Error('已取消')
  const key = agyCacheKey(binary, env)
  if (refresh && agyCache?.key === key) agyCache = undefined
  if (agyCache?.key !== key || Date.now() >= agyCache.expires) {
    const entry = { key, models: null, expires: Infinity, promise: null }
    entry.promise = loadAgyModels(binary, env, cwd).then(
      (models) => {
        entry.models = models
        entry.promise = null
        entry.expires = Date.now() + cacheMs
        return models
      },
      (error) => {
        if (agyCache === entry) agyCache = undefined
        throw error
      },
    )
    agyCache = entry
  }
  if (agyCache.models && !agyCache.promise) return agyCache.models
  // A cancelled turn must not cancel the lookup other bots are waiting on.
  if (!signal) return agyCache.promise
  const cancelled = Promise.withResolvers()
  const cancel = () => cancelled.reject(Error('已取消'))
  signal.addEventListener('abort', cancel, { once: true })
  try {
    return await Promise.race([agyCache.promise, cancelled.promise])
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

export async function selectEngineModel(bot, context = {}) {
  // App-server selects its account default for an empty request, as before.
  if (bot.engine === 'codex') return selectCodexModel(bot.model, context.rpc)
  if (!String(bot.model ?? '').trim()) return undefined
  if (bot.engine === 'antigravity') return resolveAgyModel(bot.model, await agyModels(context))
  // Claude Code has an interactive /model picker and Agent SDK supportedModels(),
  // but no CLI list subcommand. Aliases and provider-specific IDs must pass through.
  return bot.model
}

async function resolveRuntimeContext(engine, { binary, env, cwd } = {}) {
  if (binary && env && cwd) return { binary, env, cwd }
  const [{ engineRuntime }, { workDir }] = await Promise.all([
    import('./engines.mjs'),
    import('./store.mjs'),
  ])
  const runtime = engineRuntime(engine)
  return {
    binary: binary ?? runtime.binary,
    env: env ?? runtime.env,
    cwd: cwd ?? workDir,
  }
}

export async function listEngineModels(engine, { refresh = false, binary, env, cwd, signal } = {}) {
  if (engine === 'claude') {
    return {
      engine: 'claude',
      models: CLAUDE_PRESET_MODELS.map((m) => ({ ...m })),
      source: 'preset',
    }
  }

  if (engine === 'antigravity') {
    const ctx = await resolveRuntimeContext('antigravity', { binary, env, cwd })
    if (!ctx.binary) {
      return {
        engine: 'antigravity',
        models: [],
        source: 'unavailable',
        error: '未检测到 Antigravity CLI (agy)',
      }
    }
    try {
      const models = await agyModels({ ...ctx, signal, refresh })
      return {
        engine: 'antigravity',
        models: models.map((m) => ({ id: m.id, displayName: m.displayName || m.id })),
        source: 'live',
      }
    } catch (error) {
      return {
        engine: 'antigravity',
        models: [],
        source: 'unavailable',
        error: error?.message || '无法读取 Antigravity 模型列表',
      }
    }
  }

  if (engine === 'codex') {
    const ctx = await resolveRuntimeContext('codex', { binary, env, cwd })
    if (!ctx.binary) {
      return {
        engine: 'codex',
        models: [],
        source: 'unavailable',
        error: '未检测到 Codex CLI',
      }
    }
    try {
      const raw = await probeCodexModels({ ...ctx, signal, refresh })
      const models = raw
        .filter((m) => typeof m?.model === 'string' && m.model.trim())
        .map((m) => ({
          id: m.model.trim(),
          displayName: String(m.displayName || m.model).trim(),
          ...(m.isDefault ? { isDefault: true } : {}),
        }))
      if (!models.length) {
        return {
          engine: 'codex',
          models: [],
          source: 'unavailable',
          error: '未从当前 Codex 账号读取到可用模型',
        }
      }
      return { engine: 'codex', models, source: 'live' }
    } catch (error) {
      return {
        engine: 'codex',
        models: [],
        source: 'unavailable',
        error: error?.message || '无法读取当前账号的 Codex 模型列表',
      }
    }
  }

  return {
    engine: String(engine || ''),
    models: [],
    source: 'unavailable',
    error: '不支持的引擎：' + engine,
  }
}

export async function validateEngineModel(engine, requested, { refresh = false, binary, env, cwd, signal } = {}) {
  const trimmed = String(requested ?? '').trim()
  if (!trimmed) return { ok: true, model: '' }

  if (engine === 'claude') {
    if (/\s/.test(trimmed) || /^-/.test(trimmed) || /[\r\n\0]/.test(trimmed)) {
      return {
        ok: false,
        error: 'Claude 模型 ID 不能包含空白字符或以 - 开头',
        models: CLAUDE_PRESET_MODELS.map((m) => ({ ...m })),
      }
    }
    return { ok: true, model: trimmed }
  }

  if (engine === 'codex' || engine === 'antigravity') {
    if (/^-/.test(trimmed) || /[\r\n\0]/.test(trimmed)) {
      return { ok: false, error: '模型名称格式有误' }
    }
    const list = await listEngineModels(engine, { refresh, binary, env, cwd, signal })
    if (list.source === 'unavailable' || !list.models.length) {
      return {
        ok: true,
        model: trimmed,
        warning: list.error
          ? `暂未能在线校验模型（${list.error}），已保留手填值`
          : '暂未能在线校验模型，已保留手填值',
        models: [],
      }
    }

    try {
      const canonical =
        engine === 'codex'
          ? resolveCodexModel(
              trimmed,
              list.models.map((m) => ({
                model: m.id,
                id: m.id,
                displayName: m.displayName,
                isDefault: m.isDefault,
              })),
            )
          : resolveAgyModel(trimmed, list.models)
      return { ok: true, model: canonical, models: list.models }
    } catch {
      const ids = list.models.map((m) => m.id).join('、')
      return {
        ok: false,
        error: `当前账号不支持模型「${trimmed}」。可用模型：${ids}`,
        models: list.models,
      }
    }
  }

  return { ok: false, error: '不支持的引擎：' + engine }
}

export const isAgyModelError = (text) =>
  /invalid model selection|Available models:|unknown model|model .{0,60}not (?:found|available|supported)/i.test(text)

export const isCodexModelError = (text) =>
  /\b(?:unsupported|unknown|invalid|deprecated)\s+model\b|model\s+['"`]?[^\s'"`]+['"`]?\s+(?:is\s+)?(?:not\s+(?:found|supported|available)|does\s+not\s+exist|unavailable|deprecated)|does\s+not\s+have\s+access\s+to\s+model/i.test(
    text,
  )

export const isClaudeModelError = (text) =>
  /not_found_error[\s\S]{0,120}model|there'?s an issue with the selected model|model\s+['"`]?[^\s'"`]+['"`]?\s+(?:is\s+)?(?:not\s+(?:found|available|supported)|invalid)/i.test(
    text,
  )

export function cleanEngineError(engine, message) {
  const text = String(message ?? '')
  if (engine === 'claude') {
    const cleaned = stripVTControlCharacters(text)
      .replace(/^[ \t]*\[claude-code:unrecognized_model\].*$/gm, '')
      .trim()
    if (cleaned && isClaudeModelError(cleaned)) {
      return 'Claude 拒绝了当前配置的模型，请前往「设置 → 助手」重新选择可用模型'
    }
    return cleaned
  }
  if (engine === 'antigravity' && isAgyModelError(text)) {
    agyCache = undefined
    return 'Antigravity 拒绝了当前配置的模型，请前往「设置 → 助手」重新选择可用模型'
  }
  if (engine === 'codex' && isCodexModelError(text)) {
    clearCodexModelCache()
    return 'Codex 拒绝了当前配置的模型（可能套餐变化或模型已下线），请前往「设置 → 助手」重新选择可用模型'
  }
  return text.trim()
}
