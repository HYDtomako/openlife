import { spawn, spawnSync } from 'node:child_process'
import { createInterface } from 'node:readline'

const modelKey = (value) => String(value ?? '').toLowerCase().replace(/[\s-]+/g, '')
const CODEX_MODEL_CACHE_TTL_MS = 10 * 60_000
const modelCache = new Map()

export const isLikelyCodexModelId = (value) => /^[a-z0-9][a-z0-9._:/-]*$/.test(String(value ?? '').trim())

export function codexModelCacheKey(binary, env) {
  return JSON.stringify([
    Array.isArray(binary) ? binary : String(binary || ''),
    env?.CODEX_HOME || process.env.CODEX_HOME || '',
  ])
}

export function clearCodexModelCache(cacheKey) {
  if (cacheKey === undefined) modelCache.clear()
  else modelCache.delete(cacheKey)
}

export function getCachedCodexModels(cacheKey) {
  if (!cacheKey) return null
  const entry = modelCache.get(cacheKey)
  if (!entry || !entry.models || Date.now() >= entry.expires) {
    if (entry && !entry.promise && Date.now() >= entry.expires) modelCache.delete(cacheKey)
    return null
  }
  return entry.models
}

export function cacheCodexModels(cacheKey, models) {
  if (!cacheKey || !Array.isArray(models) || !models.length) return
  modelCache.set(cacheKey, { models, expires: Date.now() + CODEX_MODEL_CACHE_TTL_MS })
}

export function resolveCodexModel(requested, models) {
  const available = models.filter((m) => typeof m?.model === 'string' && m.model.trim())
  if (!available.length) throw new Error('无法找到当前账号可用的 Codex 模型')

  const name = String(requested ?? '').trim()
  if (!name) return (available.find((m) => m.isDefault) || available[0]).model

  const exact = available.find((m) => m.model === name) || available.find((m) => m.id === name)
  if (exact) return exact.model

  const key = modelKey(name)
  const match = key && available.find((m) => modelKey(m.model) === key || modelKey(m.displayName) === key)
  if (match) return match.model

  const ids = available.map((m) => m.model).join('、')
  throw new Error(`当前账号不支持 Codex 模型「${name}」。可用的模型 ID：${ids}`)
}

// Pure in-memory lookup with zero RPC/subprocess overhead for runtime hot paths.
export function tryResolveCachedCodexModel(requested, cacheKey) {
  const name = String(requested ?? '').trim()
  if (!name || !cacheKey) return null
  const cached = getCachedCodexModels(cacheKey)
  if (!cached) return null
  try {
    return resolveCodexModel(name, cached)
  } catch {
    return null
  }
}

async function fetchCodexModels(rpc) {
  const models = []
  let cursor
  do {
    const page = await rpc('model/list', cursor ? { cursor } : {})
    if (!Array.isArray(page?.data)) throw new Error('无法读取当前账号的 Codex 模型列表')
    models.push(...page.data)
    cursor = page.nextCursor
  } while (cursor)
  return models
}

export async function selectCodexModel(requested, rpc, options = {}) {
  const name = String(requested ?? '').trim()
  if (!name) return undefined

  const cacheKey = options?.cacheKey || rpc?.cacheKey || ''
  if (cacheKey) {
    const cached = getCachedCodexModels(cacheKey)
    if (cached) return resolveCodexModel(name, cached)
    const inflight = modelCache.get(cacheKey)?.promise
    if (inflight) return resolveCodexModel(name, await inflight)

    const entry = { models: null, expires: Infinity, promise: null }
    entry.promise = fetchCodexModels(rpc).then(
      (models) => {
        entry.models = models
        entry.promise = null
        entry.expires = Date.now() + CODEX_MODEL_CACHE_TTL_MS
        return models
      },
      (error) => {
        if (modelCache.get(cacheKey) === entry) modelCache.delete(cacheKey)
        throw error
      },
    )
    modelCache.set(cacheKey, entry)
    return resolveCodexModel(name, await entry.promise)
  }

  const models = await fetchCodexModels(rpc)
  return resolveCodexModel(name, models)
}

function killProbeChild(child) {
  if (!child || child.exitCode !== null || child.signalCode || !child.pid) return
  if (process.platform === 'win32') {
    spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
      windowsHide: true,
      timeout: 3500,
      stdio: 'ignore',
    })
  } else {
    child.kill('SIGKILL')
  }
}

async function runCodexModelListProbe({ binary, env, cwd, timeoutMs = 20_000 }) {
  const [program, ...pre] = binary
  const args = [
    'app-server',
    '--stdio',
    '--disable',
    'apps',
    '--disable',
    'plugins',
    '-c',
    'approval_policy="never"',
  ]
  const child = spawn(program, [...pre, ...args], { cwd, env, windowsHide: true })
  const pending = new Map()
  let serial = 0
  let closed = false

  const closeAll = (message) => {
    if (closed) return
    closed = true
    const err = new Error(message || 'Codex 模型列表进程已退出')
    for (const req of pending.values()) req.reject(err)
    pending.clear()
    try {
      child.stdin.end()
    } catch {}
    killProbeChild(child)
  }

  const write = (packet) => {
    if (closed) throw new Error('Codex 连接已关闭')
    child.stdin.write(JSON.stringify(packet) + '\n')
  }

  const rpc = (method, params) => {
    const id = ++serial
    const { promise, resolve, reject } = Promise.withResolvers()
    pending.set(id, { resolve, reject })
    try {
      write({ id, method, params })
    } catch (error) {
      pending.delete(id)
      reject(error)
    }
    return promise
  }

  const exited = new Promise((resolve) => child.once('close', resolve))
  child.on('error', (error) => closeAll(error.message))
  child.stdin.on('error', (error) => closeAll(error.message))
  child.on('close', () => closeAll('无法读取当前账号的 Codex 模型列表'))
  createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => {
    if (closed || !line.trim()) return
    let packet
    try {
      packet = JSON.parse(line)
    } catch {
      return
    }
    if (packet.id != null) {
      if (packet.method) {
        try {
          write({ id: packet.id, error: { code: -32601, message: 'Method not supported' } })
        } catch {}
        return
      }
      const req = pending.get(packet.id)
      pending.delete(packet.id)
      if (packet.error) req?.reject(new Error(packet.error.message || 'Codex RPC 失败'))
      else req?.resolve(packet.result)
    }
  })

  const timer = setTimeout(() => closeAll('读取 Codex 模型列表超时，请稍后重试'), timeoutMs)
  try {
    await rpc('initialize', {
      clientInfo: { name: 'openlife', title: 'OpenLife', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    })
    write({ method: 'initialized' })
    const models = await fetchCodexModels(rpc)
    return models
  } finally {
    clearTimeout(timer)
    closeAll('probe complete')
    await exited
  }
}

// Explicit save-time / Settings-time model listing only (10-min cache). Never call in chat hot paths.
export async function probeCodexModels({
  binary,
  env,
  cwd,
  signal,
  refresh = false,
  timeoutMs = 20_000,
} = {}) {
  if (!binary) throw new Error('未检测到 Codex CLI')
  if (signal?.aborted) throw new Error('已取消')

  const key = codexModelCacheKey(binary, env)
  if (refresh) clearCodexModelCache(key)

  const cached = getCachedCodexModels(key)
  if (cached) return cached

  let entry = modelCache.get(key)
  if (!entry || !entry.promise) {
    entry = { models: null, expires: Infinity, promise: null }
    entry.promise = runCodexModelListProbe({ binary, env, cwd, timeoutMs }).then(
      (models) => {
        entry.models = models
        entry.promise = null
        entry.expires = Date.now() + CODEX_MODEL_CACHE_TTL_MS
        return models
      },
      (error) => {
        if (modelCache.get(key) === entry) modelCache.delete(key)
        throw error
      },
    )
    modelCache.set(key, entry)
  }

  if (!signal) return entry.promise
  const cancelled = Promise.withResolvers()
  const cancel = () => cancelled.reject(new Error('已取消'))
  signal.addEventListener('abort', cancel, { once: true })
  try {
    return await Promise.race([entry.promise, cancelled.promise])
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}
