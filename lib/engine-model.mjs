import { execFile } from 'node:child_process'
import { promisify, stripVTControlCharacters } from 'node:util'
import { selectCodexModel } from './codex-model.mjs'

const exec = promisify(execFile)
const agyKey = (name) => name.toLowerCase().replace(/[\s()（）-]+/g, '')
const cacheMs = 5 * 60_000
let agyCache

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

async function agyModels({ binary, env, cwd, signal }) {
  if (!binary) throw Error('请安装并登录 Antigravity CLI (agy)')
  if (signal?.aborted) throw Error('已取消')
  const key = JSON.stringify([binary, env?.HOME, env?.USERPROFILE, env?.LOCALAPPDATA])
  if (agyCache?.key !== key || Date.now() >= agyCache.expires) {
    const entry = { key, expires: Infinity }
    entry.promise = loadAgyModels(binary, env, cwd).then(
      (models) => {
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

export const isAgyModelError = (text) => /invalid model selection|Available models:/i.test(text)

export function cleanEngineError(engine, message) {
  const text = String(message ?? '')
  if (engine === 'claude')
    return stripVTControlCharacters(text).replace(/^[ \t]*\[claude-code:unrecognized_model\].*$/gm, '').trim()
  if (engine === 'antigravity' && isAgyModelError(text)) {
    agyCache = undefined
    return 'Antigravity 拒绝了所选模型，请检查模型 ID 后重试'
  }
  return text.trim()
}
