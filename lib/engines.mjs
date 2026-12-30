import {
  agyDeniedError, agyResponse, agyTextDelta, claudeFailure, cliModelArgs, codexEffort, converse,
  DEFAULT_CODER_EFFORT, effortArgs, extractClaudeUsage, inheritToolsEnabled, parseClaudeJsonOutput,
  recordUsage, requireReply, resolveEffort, runStateless, runWorktreeCoder,
} from './conversation.mjs'
import { cleanEngineError, listEngineModels, validateEngineModel } from './engine-model.mjs'
import { applyQuotaLadder, isLimitError, markEngineLimited } from './ladder.mjs'
export { listEngineModels, validateEngineModel, DEFAULT_CODER_EFFORT }
import { spawn, spawnSync } from 'node:child_process'
import { join, delimiter } from 'node:path'
import { homedir } from 'node:os'
import { createHash, randomUUID } from 'node:crypto'
import { writeFile, rm, readdir, stat, readFile } from 'node:fs/promises'
import { existsSync, readFileSync, mkdirSync, copyFileSync, statSync, writeFileSync, symlinkSync } from 'node:fs'
import { dataDir, workDir, all, get } from './store.mjs'
import { redactSecrets } from './secrets.mjs'

const win = process.platform === 'win32'
function locateAll(name, npmPath, extraPaths = []) {
  const dirs = (process.env.PATH || '').split(delimiter)
  if (process.env.APPDATA) dirs.push(join(process.env.APPDATA, 'npm'))
  const seen = new Set()
  const results = []
  const push = (cmd) => {
    const key = cmd.map((p) => (win ? p.toLowerCase() : p)).join('\0')
    if (seen.has(key)) return
    seen.add(key)
    results.push(cmd)
  }
  for (const candidate of extraPaths) {
    if (candidate && existsSync(candidate)) push([candidate])
  }
  for (const dir of dirs.filter(Boolean)) {
    const path = join(dir, name + (win ? '.exe' : ''))
    if (existsSync(path)) push([path])
    if (npmPath.length) {
      const bin = join(dir, 'node_modules', ...npmPath)
      if (existsSync(bin)) push(bin.endsWith('.js') ? [process.execPath, bin] : [bin])
    }
  }
  return results
}
function locate(name, npmPath, extraPaths = []) {
  return locateAll(name, npmPath, extraPaths)[0]
}
export function parseSemver(text) {
  const match = String(text || '').match(/(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/)
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] ? match[4].split('.') : [],
  }
}
export function compareSemver(a, b) {
  const pa = typeof a === 'string' ? parseSemver(a) : a
  const pb = typeof b === 'string' ? parseSemver(b) : b
  if (!pa && !pb) return 0
  if (!pa) return -1
  if (!pb) return 1
  if (pa.major !== pb.major) return pa.major - pb.major
  if (pa.minor !== pb.minor) return pa.minor - pb.minor
  if (pa.patch !== pb.patch) return pa.patch - pb.patch
  if (!pa.pre.length && !pb.pre.length) return 0
  if (!pa.pre.length) return 1
  if (!pb.pre.length) return -1
  const len = Math.max(pa.pre.length, pb.pre.length)
  for (let i = 0; i < len; i++) {
    const x = pa.pre[i]
    const y = pb.pre[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const xn = /^\d+$/.test(x)
    const yn = /^\d+$/.test(y)
    if (xn && yn) {
      if (Number(x) !== Number(y)) return Number(x) - Number(y)
    } else if (xn !== yn) {
      return xn ? -1 : 1
    } else if (x !== y) {
      return x < y ? -1 : 1
    }
  }
  return 0
}
function codexDesktopPaths() {
  const paths = []
  if (win) {
    const roots = new Set()
    try {
      const baseKey =
        'HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages'
      const list = spawnSync('reg.exe', ['query', baseKey, '/k', '/f', 'OpenAI.Codex'], {
        encoding: 'utf8',
        timeout: 2500,
        windowsHide: true,
      })
      for (const line of String(list.stdout || '').split(/\r?\n/)) {
        const key = line.trim()
        if (!key.startsWith('HKEY_')) continue
        const detail = spawnSync('reg.exe', ['query', key, '/v', 'PackageRootFolder'], {
          encoding: 'utf8',
          timeout: 2000,
          windowsHide: true,
        })
        const match = String(detail.stdout || '').match(/PackageRootFolder\s+REG_\w+\s+(.+)/i)
        if (match?.[1]) roots.add(match[1].trim())
      }
    } catch {}
    try {
      const cfg = readFileSync(join(homedir(), '.codex', 'config.toml'), 'utf8')
      for (const match of cfg.matchAll(/([A-Za-z]:\\+Program Files\\+WindowsApps\\+OpenAI\.Codex_[^\\/"'\s]+)/gi)) {
        roots.add(match[1].replace(/\\\\/g, '\\'))
      }
    } catch {}
    for (const root of roots) {
      paths.push(join(root, 'app', 'resources', 'codex.exe'))
      paths.push(join(root, 'resources', 'codex.exe'))
    }
    if (process.env.LOCALAPPDATA) {
      paths.push(join(process.env.LOCALAPPDATA, 'Programs', 'Codex', 'resources', 'codex.exe'))
    }
  } else if (process.platform === 'darwin') {
    paths.push('/Applications/Codex.app/Contents/Resources/codex')
    paths.push(join(homedir(), 'Applications', 'Codex.app', 'Contents', 'Resources', 'codex'))
  }
  return paths
}
function probeBinaryVersion(cmd) {
  try {
    const [program, ...pre] = cmd
    const res = spawnSync(program, [...pre, '--version'], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
    })
    return parseSemver((res.stdout || '') + '\n' + (res.stderr || ''))
  } catch {
    return null
  }
}
export function pickNewestBinary(candidates, probe = probeBinaryVersion) {
  if (!Array.isArray(candidates) || !candidates.length) return undefined
  if (candidates.length === 1) return candidates[0]
  let best = candidates[0]
  let bestVer = probe(best)
  for (const cmd of candidates.slice(1)) {
    const ver = probe(cmd)
    if (compareSemver(ver, bestVer) > 0) {
      best = cmd
      bestVer = ver
    }
  }
  return best
}
function scanBinaries() {
  return {
    codex: pickNewestBinary(locateAll('codex', ['@openai', 'codex', 'bin', 'codex.js'], codexDesktopPaths())),
    claude:
      locate('claude', ['@anthropic-ai', 'claude-code', 'bin', 'claude.exe']) ||
      locate('claude', ['@anthropic-ai', 'claude-code', 'cli.js']),
    antigravity: locate('agy', [], [
      win && process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe') : '',
      !win ? join(homedir(), '.local', 'bin', 'agy') : '',
    ]),
    gh: locate('gh', ['@github', 'cli', 'bin', 'gh.exe']),
  }
}
const binaries = scanBinaries()
export const installed = Object.fromEntries(Object.entries(binaries).map(([k, v]) => [k, !!v]))

export function refreshEngines(scanner = scanBinaries) {
  const next = scanner()
  for (const key of ['codex', 'claude', 'antigravity', 'gh']) {
    binaries[key] = next?.[key]
    installed[key] = !!next?.[key]
  }
  return { ...installed }
}

export function preferredEngine(status = installed) {
  for (const name of ['codex', 'claude', 'antigravity']) {
    if (status?.[name]) return name
  }
  return 'codex'
}

let cachedAgyUsage = { items: [], fetchedAt: 0, error: '' }
let cachedCodexQuota = { items: [], plan: '', updatedAt: 0 }
let codexQuotaFetchedAt = 0
let usageInFlight = null
let codexQuotaInFlight = null
const CODEX_QUOTA_TTL_MS = 45000

function parseAgyUsage(text) {
  const rows = []
  for (const line of String(text || '').split(/\r?\n/)) {
    const parts = line.trim().split('\t')
    if (parts.length < 3) continue
    const group = parts[0].trim()
    const metric = parts[1].trim()
    const pctMatch = parts[2].trim().match(/(\d+(?:\.\d+)?)%/)
    if (!group || !pctMatch) continue
    const remaining = Math.max(0, Math.min(100, Number(pctMatch[1])))
    const resetAt = parts[3]?.trim() || ''
    const window = /five\s*hour|5\s*h/i.test(metric)
      ? '5小时额度'
      : /week/i.test(metric)
        ? '每周额度'
        : metric
    rows.push({ group, metric, window, remaining, resetAt })
  }
  return rows
}

export async function refreshAgyUsage(force = false) {
  if (!installed.antigravity) return cachedAgyUsage
  if (!force && cachedAgyUsage.items.length && Date.now() - cachedAgyUsage.fetchedAt < 60000) {
    return cachedAgyUsage
  }
  if (usageInFlight) return usageInFlight
  usageInFlight = runCommand('antigravity', ['usage'], '', { timeout: 25000 })
    .then((out) => {
      const items = parseAgyUsage(out)
      cachedAgyUsage = { items, fetchedAt: Date.now(), error: '' }
      return cachedAgyUsage
    })
    .catch((err) => {
      cachedAgyUsage = { ...cachedAgyUsage, error: err.message, fetchedAt: Date.now() }
      return cachedAgyUsage
    })
    .finally(() => {
      usageInFlight = null
    })
  return usageInFlight
}

const HEAVY_PLUGINS = new Set(['computer-use', 'unified-computer-use', 'browser', 'node_repl'])

function isHeavyPlugin(name) {
  const lower = String(name || '').trim().toLowerCase()
  if (!lower) return false
  return HEAVY_PLUGINS.has(lower) || HEAVY_PLUGINS.has(lower.split('@')[0])
}

function normalizeAllowedPlugins(list) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  const out = []
  for (const item of list) {
    const name = String(item || '').trim().toLowerCase()
    if (!name || seen.has(name)) continue
    seen.add(name)
    out.push(name)
  }
  return out
}

function parseCodexPluginSegment(rest) {
  const s = String(rest || '').trim()
  if (!s) return ''
  if (s[0] === '"' || s[0] === "'") {
    const q = s[0]
    const end = s.indexOf(q, 1)
    return end > 1 ? s.slice(1, end).trim() : s.slice(1).trim()
  }
  const dot = s.indexOf('.')
  return (dot === -1 ? s : s.slice(0, dot)).trim()
}

function parseCodexPluginTarget(keyPath) {
  const m = String(keyPath || '').trim().match(/^(mcp_servers|plugins)\.(.+)$/i)
  if (!m) return null
  const kind = m[1].toLowerCase() === 'mcp_servers' ? 'mcp' : 'plugin'
  const name = parseCodexPluginSegment(m[2])
  return name ? { kind, name } : null
}

function shouldKeepPlugin(name, { inheritEngineTools = false, allowedSet = new Set() } = {}) {
  const lower = String(name || '').trim().toLowerCase()
  if (!lower) return false
  if (allowedSet.has(lower) || allowedSet.has(lower.split('@')[0])) return true
  if (isHeavyPlugin(lower)) return false
  return Boolean(inheritEngineTools)
}

export function sanitizeCodexConfig(text, { inheritEngineTools = false, allowedPlugins = [] } = {}) {
  const allowedSet = new Set(normalizeAllowedPlugins(allowedPlugins))
  const lines = String(text || '').split(/\r?\n/)
  const out = []
  let section = ''
  let skipSection = false
  let inFeatures = false
  let inBarePluginSection = false
  let sawFeatures = false
  let sawApps = false

  for (const line of lines) {
    const trimmed = line.trim()
    const headerMatch = trimmed.match(/^\[([^\]]+)\]\s*(?:#.*)?$/)
    if (headerMatch) {
      if (!inheritEngineTools && inFeatures && !sawApps) out.push('apps = false')
      section = headerMatch[1].trim()
      inFeatures = section === 'features'
      inBarePluginSection = /^(mcp_servers|plugins)$/i.test(section)
      skipSection = false
      if (inFeatures) {
        sawFeatures = true
        sawApps = false
      }
      const target = parseCodexPluginTarget(section)
      if (target) {
        if (!shouldKeepPlugin(target.name, { inheritEngineTools, allowedSet })) {
          skipSection = true
          continue
        }
      } else if (inBarePluginSection && !inheritEngineTools && allowedSet.size === 0) {
        skipSection = true
        continue
      }
      out.push(line)
      continue
    }

    if (skipSection) continue
    if (!section && /^\s*notify\s*=/.test(line)) continue
    if (!section) {
      const assignMatch = trimmed.match(/^([A-Za-z0-9_."'@-]+)\s*=/)
      if (assignMatch) {
        const keyPath = assignMatch[1]
        const target = parseCodexPluginTarget(keyPath)
        if (target) {
          if (!shouldKeepPlugin(target.name, { inheritEngineTools, allowedSet })) continue
        } else if (/^(mcp_servers|plugins)$/i.test(keyPath) && !inheritEngineTools) {
          continue
        }
      }
    } else if (inBarePluginSection) {
      const assignMatch = trimmed.match(/^("[^"]+"|'[^']+'|[A-Za-z0-9_@-]+)(?:\.[^=\s]+)?\s*=/)
      if (assignMatch) {
        const name = parseCodexPluginSegment(assignMatch[1])
        if (name && !shouldKeepPlugin(name, { inheritEngineTools, allowedSet })) continue
      }
    }
    if (!inheritEngineTools && inFeatures && /^\s*apps\s*=/.test(line)) {
      if (!sawApps) {
        out.push('apps = false')
        sawApps = true
      }
      continue
    }
    out.push(line)
  }

  if (!inheritEngineTools && inFeatures && !sawApps) out.push('apps = false')
  if (!inheritEngineTools && !sawFeatures) {
    if (out.length && out.at(-1).trim() !== '') out.push('')
    out.push('[features]', 'apps = false')
  }
  return out.join('\n')
}

export function listHostPlugins(engine = 'codex') {
  const eng = String(engine || 'codex').trim().toLowerCase() || 'codex'
  if (eng !== 'codex') return { engine: eng, items: [] }
  const cfgPath = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml')
  let text = ''
  try {
    text = readFileSync(cfgPath, 'utf8')
  } catch {
    return { engine: eng, items: [] }
  }
  const seen = new Map()
  const add = (name, kind) => {
    const clean = String(name || '').trim()
    if (!clean) return
    const key = kind + ':' + clean.toLowerCase()
    if (seen.has(key)) return
    seen.set(key, { name: clean, kind, heavy: isHeavyPlugin(clean) })
  }
  let section = ''
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const headerMatch = trimmed.match(/^\[([^\]]+)\]\s*(?:#.*)?$/)
    if (headerMatch) {
      section = headerMatch[1].trim()
      const target = parseCodexPluginTarget(section)
      if (target) add(target.name, target.kind)
      continue
    }
    if (!section) {
      const assignMatch = trimmed.match(/^((?:mcp_servers|plugins)\.[^=\s]+)\s*=/i)
      if (assignMatch) {
        const target = parseCodexPluginTarget(assignMatch[1])
        if (target) add(target.name, target.kind)
      }
    } else if (/^(mcp_servers|plugins)$/i.test(section)) {
      const assignMatch = trimmed.match(/^("[^"]+"|'[^']+'|[A-Za-z0-9_@-]+)(?:\.[^=\s]+)?\s*=/)
      if (assignMatch) {
        const name = parseCodexPluginSegment(assignMatch[1])
        add(name, section.toLowerCase() === 'mcp_servers' ? 'mcp' : 'plugin')
      }
    }
  }
  const items = [...seen.values()].sort((a, b) => {
    if (a.heavy !== b.heavy) return a.heavy ? 1 : -1
    return a.name.localeCompare(b.name)
  })
  return { engine: eng, items }
}
function syncNewerFile(src, dst) {
  if (!existsSync(src)) return
  try {
    const srcStat = statSync(src)
    let shouldCopy = true
    if (existsSync(dst)) {
      const dstStat = statSync(dst)
      shouldCopy = srcStat.mtimeMs > dstStat.mtimeMs && (srcStat.size !== dstStat.size || srcStat.mtimeMs - dstStat.mtimeMs > 1000)
    }
    if (shouldCopy) copyFileSync(src, dst)
  } catch {}
}
const STATELESS_CODEX_CONFIG = 'approval_policy = "never"\n[features]\napps = false\n'

export function prepareStatelessCodexHome({
  sourceHome = process.env.CODEX_HOME || join(homedir(), '.codex'),
  targetHome = join(dataDir, 'codex-stateless-home'),
} = {}) {
  const same = (win ? sourceHome.toLowerCase() : sourceHome) === (win ? targetHome.toLowerCase() : targetHome)
  mkdirSync(targetHome, { recursive: true })
  if (same) return targetHome
  syncNewerFile(join(sourceHome, 'auth.json'), join(targetHome, 'auth.json'))
  syncNewerFile(join(sourceHome, '.env'), join(targetHome, '.env'))
  const dstConfig = join(targetHome, 'config.toml')
  try {
    const current = existsSync(dstConfig) ? readFileSync(dstConfig, 'utf8') : null
    if (current !== STATELESS_CODEX_CONFIG) writeFileSync(dstConfig, STATELESS_CODEX_CONFIG, 'utf8')
  } catch {}
  return targetHome
}

export function prepareCodexHome({
  sourceHome = process.env.CODEX_HOME || join(homedir(), '.codex'),
  targetHome = join(dataDir, 'codex-home'),
  inheritEngineTools = false,
  allowedPlugins = [],
} = {}) {
  const same = (win ? sourceHome.toLowerCase() : sourceHome) === (win ? targetHome.toLowerCase() : targetHome)
  mkdirSync(targetHome, { recursive: true })
  if (same) return targetHome
  syncNewerFile(join(sourceHome, 'auth.json'), join(targetHome, 'auth.json'))
  syncNewerFile(join(sourceHome, '.env'), join(targetHome, '.env'))
  const srcConfig = join(sourceHome, 'config.toml')
  const dstConfig = join(targetHome, 'config.toml')
  if (existsSync(srcConfig)) {
    try {
      const cleaned = sanitizeCodexConfig(readFileSync(srcConfig, 'utf8'), { inheritEngineTools, allowedPlugins })
      const current = existsSync(dstConfig) ? readFileSync(dstConfig, 'utf8') : null
      if (current !== cleaned) writeFileSync(dstConfig, cleaned, 'utf8')
    } catch {}
  } else if (!inheritEngineTools) {
    try {
      const fallback = '[features]\napps = false\n'
      const current = existsSync(dstConfig) ? readFileSync(dstConfig, 'utf8') : null
      if (current !== fallback) writeFileSync(dstConfig, fallback, 'utf8')
    } catch {}
  }
  const srcSkills = join(sourceHome, 'skills')
  const dstSkills = join(targetHome, 'skills')
  if (existsSync(srcSkills) && !existsSync(dstSkills)) {
    try {
      symlinkSync(srcSkills, dstSkills, win ? 'junction' : 'dir')
    } catch {}
  }
  return targetHome
}

async function readCodexQuotaAsync() {
  const userHome = process.env.CODEX_HOME || join(homedir(), '.codex')
  const bases = [
    ...new Set([
      join(userHome, 'sessions'),
      join(dataDir, 'codex-home', 'sessions'),
      join(dataDir, 'codex-home-inherit', 'sessions'),
    ]),
  ]
  const files = []
  const walk = async (dir, depth = 0) => {
    if (depth > 4) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const full = join(dir, e.name)
      if (e.isDirectory()) {
        await walk(full, depth + 1)
      } else if (e.name.endsWith('.jsonl')) {
        try {
          const st = await stat(full)
          files.push({ full, mtime: st.mtimeMs })
        } catch {}
      }
    }
  }
  for (const base of bases) await walk(base)
  files.sort((a, b) => b.mtime - a.mtime)

  for (const file of files.slice(0, 8)) {
    let lines
    try {
      lines = (await readFile(file.full, 'utf8')).split(/\r?\n/)
    } catch {
      continue
    }
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]
      if (!line || !line.includes('rate_limits')) continue
      try {
        const packet = JSON.parse(line)
        const rl = packet.payload?.rate_limits
        if (!rl || (!rl.primary && !rl.secondary)) continue
        const now = Date.now()
        const items = []
        for (const [key, slot] of [
          ['primary', rl.primary],
          ['secondary', rl.secondary],
        ]) {
          if (!slot || typeof slot.used_percent !== 'number') continue
          const mins = Number(slot.window_minutes || (key === 'primary' ? 300 : 10080))
          const resetMs = slot.resets_at ? Number(slot.resets_at) * 1000 : 0
          const expired = resetMs > 0 && resetMs <= now
          const remaining = expired ? 100 : Math.max(0, Math.min(100, Math.round(100 - slot.used_percent)))
          items.push({
            key,
            window: mins <= 360 ? '5小时额度' : mins >= 9000 ? '每周额度' : Math.round(mins / 60) + '小时额度',
            windowMinutes: mins,
            remaining,
            resetAt: resetMs ? new Date(resetMs).toISOString() : '',
            expired,
          })
        }
        return { items, plan: rl.plan_type || '', updatedAt: Math.round(file.mtime) }
      } catch {}
    }
  }
  return { items: [], plan: '', updatedAt: 0 }
}

export async function refreshCodexQuota(force = false) {
  if (!installed.codex) return { items: [], plan: '', updatedAt: 0 }
  if (!force && codexQuotaFetchedAt && Date.now() - codexQuotaFetchedAt < CODEX_QUOTA_TTL_MS) {
    return cachedCodexQuota
  }
  if (codexQuotaInFlight) return codexQuotaInFlight
  codexQuotaInFlight = readCodexQuotaAsync()
    .then((result) => {
      cachedCodexQuota = result
      codexQuotaFetchedAt = Date.now()
      return cachedCodexQuota
    })
    .catch(() => {
      codexQuotaFetchedAt = Date.now()
      return cachedCodexQuota
    })
    .finally(() => {
      codexQuotaInFlight = null
    })
  return codexQuotaInFlight
}

export function agySnapshot() {
  if (installed.codex && (!codexQuotaFetchedAt || Date.now() - codexQuotaFetchedAt >= CODEX_QUOTA_TTL_MS)) {
    void refreshCodexQuota().catch(() => {})
  }
  return {
    quota: cachedAgyUsage,
    codexQuota: installed.codex ? cachedCodexQuota : { items: [], plan: '', updatedAt: 0 },
  }
}

const AGY_QUOTA_FRESH_MS = 10 * 60_000

// Non-blocking cached quota max-used-percentage helper (0..100 or null when unavailable).
export function cachedQuotaUsedPercent(engine, snapshot = null) {
  if (engine === 'codex') {
    const quota = snapshot ?? cachedCodexQuota
    if (
      !snapshot &&
      installed.codex &&
      (!codexQuotaFetchedAt || Date.now() - codexQuotaFetchedAt >= CODEX_QUOTA_TTL_MS)
    ) {
      void refreshCodexQuota().catch(() => {})
    }
    const items = Array.isArray(quota?.items) ? quota.items : []
    if (!items.length) return null
    let maxUsed = 0
    let sawValid = false
    for (const item of items) {
      if (item?.expired) {
        sawValid = true
        continue
      }
      const remaining = Number(item?.remaining)
      if (!Number.isFinite(remaining)) continue
      sawValid = true
      const used = Math.max(0, Math.min(100, 100 - remaining))
      if (used > maxUsed) maxUsed = used
    }
    return sawValid ? maxUsed : null
  }
  if (engine === 'antigravity') {
    const quota = snapshot ?? cachedAgyUsage
    const items = Array.isArray(quota?.items) ? quota.items : []
    if (!items.length) return null
    if (!snapshot && quota.fetchedAt && Date.now() - quota.fetchedAt > AGY_QUOTA_FRESH_MS) return null
    let maxUsed = 0
    let sawValid = false
    for (const item of items) {
      const remaining = Number(item?.remaining)
      if (!Number.isFinite(remaining)) continue
      sawValid = true
      const used = Math.max(0, Math.min(100, 100 - remaining))
      if (used > maxUsed) maxUsed = used
    }
    return sawValid ? maxUsed : null
  }
  return null
}

export function usageSummary() {
  const now = new Date()
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const weekStart = Date.now() - 7 * 86400000
  const rows = all('usage').filter((r) => (r.at || r.created || 0) >= weekStart)

  const sum = (list) =>
    list.reduce(
      (acc, r) => {
        acc.turns += r.turns || 1
        acc.input += r.input || 0
        acc.output += r.output || 0
        acc.thinking += r.thinking || 0
        acc.cacheRead += r.cacheRead || 0
        acc.total += r.total || (r.input || 0) + (r.output || 0)
        return acc
      },
      { turns: 0, input: 0, output: 0, thinking: 0, cacheRead: 0, total: 0 },
    )

  const todayRows = rows.filter((r) => (r.at || r.created || 0) >= dayStart)
  const byBotMap = new Map()
  const byEngineMap = new Map()
  const byKindMap = new Map()
  for (const r of rows) {
    const botKey = r.bot || 'assistant'
    const prevBot = byBotMap.get(botKey) || { bot: botKey, turns: 0, total: 0, input: 0, output: 0, lastAt: 0 }
    prevBot.turns += r.turns || 1
    prevBot.input += r.input || 0
    prevBot.output += r.output || 0
    prevBot.total += r.total || (r.input || 0) + (r.output || 0)
    prevBot.lastAt = Math.max(prevBot.lastAt, r.at || r.created || 0)
    byBotMap.set(botKey, prevBot)

    const engKey = r.engine || 'codex'
    const prevEng = byEngineMap.get(engKey) || { engine: engKey, turns: 0, total: 0 }
    prevEng.turns += r.turns || 1
    prevEng.total += r.total || (r.input || 0) + (r.output || 0)
    byEngineMap.set(engKey, prevEng)

    const kindKey = r.kind || 'owner'
    const prevKind = byKindMap.get(kindKey) || { kind: kindKey, turns: 0, total: 0 }
    prevKind.turns += r.turns || 1
    prevKind.total += r.total || (r.input || 0) + (r.output || 0)
    byKindMap.set(kindKey, prevKind)
  }

  return {
    today: sum(todayRows),
    week: sum(rows),
    byBot: [...byBotMap.values()].sort((a, b) => b.total - a.total || b.turns - a.turns),
    byEngine: [...byEngineMap.values()].sort((a, b) => b.total - a.total || b.turns - a.turns),
    byKind: [...byKindMap.values()].sort((a, b) => b.total - a.total || b.turns - a.turns),
  }
}

function environment(engine, { stateless = false, bot = null, isolate = false } = {}) {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^(OPENLIFE_|CLAUDECODE$|CODEX_THREAD_ID$|CODEX_INTERNAL_|CODEX_SHELL)/i.test(key)) delete env[key]
  }
  if (engine === 'codex') {
    const allowedPlugins = isolate ? [] : normalizeAllowedPlugins(bot?.allowedPlugins).sort()
    const inherit = isolate ? false : inheritToolsEnabled(bot)
    if (stateless) {
      env.CODEX_HOME = prepareStatelessCodexHome()
    } else if (inherit) {
      env.CODEX_HOME = prepareCodexHome({
        inheritEngineTools: true,
        targetHome: join(dataDir, 'codex-home-inherit'),
      })
    } else if (allowedPlugins.length) {
      const hash = createHash('sha256')
        .update((bot?.id || 'default') + '|' + allowedPlugins.join(','))
        .digest('hex')
        .slice(0, 12)
      env.CODEX_HOME = prepareCodexHome({
        inheritEngineTools: false,
        allowedPlugins,
        targetHome: join(dataDir, 'codex-home-bot-' + hash),
      })
    } else {
      env.CODEX_HOME = prepareCodexHome({
        inheritEngineTools: false,
        allowedPlugins: [],
      })
    }
  }
  return env
}

export const engineRuntime = (engine, options = {}) => ({ binary: binaries[engine], env: environment(engine, options) })
export const codexRuntime = () => engineRuntime('codex')

export function runCommand(engine, args, input = '', { signal, timeout = 180000, onData, env } = {}) {
  return new Promise((resolve, reject) => {
    const binary = binaries[engine]
    if (!binary)
      return reject(
        new Error(
          '请先安装 ' +
            { codex: 'Codex CLI', claude: 'Claude Code', antigravity: 'Antigravity CLI (agy)', gh: 'GitHub CLI' }[
              engine
            ] +
            '，然后重启 OpenLife',
        ),
      )
    const [command, ...pre] = binary
    const child = spawn(command, [...pre, ...args], { cwd: workDir, windowsHide: true, env: env || environment(engine) })
    let out = '',
      err = '',
      reason = ''
    function stop(message) {
      if (reason) return
      reason = message
      if (win && child.pid)
        spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          timeout: 4000,
        })
      else child.kill('SIGKILL')
    }
    const cancel = () => stop('已取消')
    const timer = setTimeout(() => stop('等待响应超时，请稍后重试'), timeout)
    signal?.addEventListener('abort', cancel, { once: true })
    if (signal?.aborted) cancel()
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8')
      stream.on('data', (chunk) => {
        if (stream === child.stdout) out += chunk
        else err += chunk
        if (out.length + err.length > 8000000) stop('输出过大，请缩小查询范围')
        onData?.(chunk)
      })
    }
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    child.on('error', () => {
      reason = '无法启动 ' + engine + '，请检查安装路径'
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      if (reason) return reject(new Error(reason))
      if (code !== 0) {
        const stderr = cleanEngineError(engine, err)
        const packet = !stderr && engine === 'claude' && parseClaudeJsonOutput(out)
        const summary = redactSecrets(stderr || (packet ? claudeFailure(packet) : cleanEngineError(engine, out)))
          .trim()
          .slice(-350)
        return reject(new Error(engine + ' 调用失败。' + summary))
      }
      resolve(out.trim())
    })
  })
}

export async function runAgent(bot, prompt, signal, photo, session, tools, options = {}) {
  const { kind = 'owner', stateless = false, effort, onProgress, autoStepDown, cwd } = options || {}
  const quotaPercent =
    options?.quotaPercent !== undefined ? options.quotaPercent : cachedQuotaUsedPercent(bot.engine)
  if (stateless) {
    return runStateless(bot, prompt, signal, {
      kind,
      effort,
      onProgress,
      quotaPercent,
      autoStepDown,
      binary: binaries[bot.engine],
      env: environment(bot.engine, { stateless: true, bot }),
    })
  }
  if (session)
    return converse(bot, binaries[bot.engine], environment(bot.engine, { bot }), prompt, signal, photo, session, tools, {
      kind,
      effort,
      onProgress,
      quotaPercent,
      autoStepDown,
      cwd,
    })
  if (!photo)
    return runText(bot, prompt, signal, null, null, { kind, effort, onProgress, quotaPercent, autoStepDown })
  const file = join(workDir, randomUUID() + '.jpg')
  try {
    await writeFile(file, Buffer.from(photo.split(',')[1], 'base64'), { flag: 'wx' })
    return await runText(bot, prompt, signal, file, photo, {
      kind,
      effort,
      onProgress,
      quotaPercent,
      autoStepDown,
    })
  } finally {
    await rm(file, { force: true })
  }
}

export async function runCoder(bot, prompt, options = {}) {
  const quotaPercent =
    options?.quotaPercent !== undefined ? options.quotaPercent : cachedQuotaUsedPercent(bot.engine)
  const isolatedBot = { ...bot, inheritEngineTools: false, allowedPlugins: [] }
  return runWorktreeCoder(
    isolatedBot,
    binaries[bot.engine],
    environment(bot.engine, { bot: isolatedBot, isolate: true }),
    prompt,
    {
      ...options,
      quotaPercent,
    },
  )
}

async function runText(
  bot,
  prompt,
  signal,
  file,
  photo,
  { kind = 'owner', effort, onProgress, quotaPercent = null, autoStepDown } = {},
) {
  const baseEffort = bot.engine === 'codex' ? codexEffort(bot, effort) : resolveEffort(bot, { effort })
  const ladder = applyQuotaLadder({
    engine: bot.engine,
    model: bot.model || '',
    effort: baseEffort,
    quotaPercent,
    autoStepDown: autoStepDown === undefined ? get('settings', 'main')?.autoStepDown !== false : Boolean(autoStepDown),
  })
  const effectiveBot = ladder.steppedDown ? { ...bot, model: ladder.model, effort: ladder.effort } : bot
  const effectiveEffort = ladder.steppedDown ? ladder.effort : baseEffort
  if (ladder.steppedDown && typeof onProgress === 'function') {
    try {
      onProgress({ stage: 'status', label: ladder.reason, at: Date.now() })
    } catch {}
  }
  const runtime = engineRuntime(effectiveBot.engine, { bot: effectiveBot })
  const model = await cliModelArgs(effectiveBot, { ...runtime, cwd: workDir, signal })
  const inheritTools = inheritToolsEnabled(effectiveBot)
  const options = { signal, env: runtime.env }
  try {
    if (effectiveBot.engine === 'antigravity') {
      const content = file
        ? prompt + '\n\n[用户附带了一张本地图片，请先调用 read_file 查看 ' + file + '，再结合图片内容完成回复。]'
        : prompt
      const output = await runCommand(
        'antigravity',
        [
          '--input-format',
          'stream-json',
          '--output-format',
          'stream-json',
          '--mode',
          'auto',
          '--dangerously-skip-permissions',
          ...(inheritTools ? [] : ['--disable-slash-commands']),
          ...effortArgs('antigravity', effectiveEffort),
          ...model,
        ],
        JSON.stringify({ event: 'user', message: { content } }) + '\n',
        options,
      )
      let deltas = ''
      let result
      for (const line of output.split(/\r?\n/)) {
        try {
          const packet = JSON.parse(line)
          deltas += agyTextDelta(packet)
          if (packet.event === 'result') result = packet.result
        } catch {}
      }
      if (result?.status !== 'SUCCESS')
        throw Error(cleanEngineError(effectiveBot.engine, result?.error) || 'Antigravity 未返回有效内容')
      const u = result.usage || {}
      recordUsage(
        effectiveBot,
        {
          input: Number(u.input_tokens || 0),
          output: Number(u.output_tokens || 0),
          thinking: Number(u.thinking_tokens || 0),
          cacheRead: Number(u.cache_read_tokens || 0),
          total: Number(u.total_tokens || 0),
        },
        kind,
      )
      const reply = agyResponse(result, deltas)
      if (!reply) {
        const denied = agyDeniedError(result)
        if (denied) throw Error(denied)
      }
      return requireReply(effectiveBot.engine, reply)
    }
    if (effectiveBot.engine === 'claude') {
      const claudeEffort = effortArgs('claude', effectiveEffort)
      const claudeSlim = inheritTools ? [] : ['--strict-mcp-config', '--disable-slash-commands']
      let output
      if (photo) {
        output = await runCommand(
          'claude',
          [
            '-p',
            '--verbose',
            '--input-format',
            'stream-json',
            '--output-format',
            'stream-json',
            '--no-session-persistence',
            '--permission-mode',
            'bypassPermissions',
            ...claudeSlim,
            ...claudeEffort,
            ...model,
          ],
          JSON.stringify({
            type: 'user',
            message: {
              role: 'user',
              content: [
                { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: photo.split(',')[1] } },
                { type: 'text', text: prompt },
              ],
            },
            parent_tool_use_id: null,
          }) + '\n',
          options,
        )
      } else {
        output = await runCommand(
          'claude',
          [
            '-p',
            '--output-format',
            'json',
            '--no-session-persistence',
            '--permission-mode',
            'bypassPermissions',
            ...claudeSlim,
            ...claudeEffort,
            ...model,
          ],
          prompt,
          options,
        )
      }
      const packet = parseClaudeJsonOutput(output)
      if (!packet && !photo) return requireReply(effectiveBot.engine, output)
      if (!packet || (photo && packet.type !== 'result')) throw Error('Claude Code 未返回有效内容')
      if (packet.is_error || (packet.subtype && packet.subtype !== 'success')) throw Error(claudeFailure(packet))
      recordUsage(effectiveBot, extractClaudeUsage(packet.usage), kind)
      return requireReply(effectiveBot.engine, packet.result)
    }
    const output = await runCommand(
      'codex',
      [
        'exec',
        '--skip-git-repo-check',
        '--ephemeral',
        '--sandbox',
        'read-only',
        '-c',
        'model_reasoning_effort="' + codexEffort(effectiveBot, effectiveEffort) + '"',
        '--json',
        ...(file ? ['--image', file] : []),
        '--color',
        'never',
        ...model,
        '-',
      ],
      prompt,
      options,
    )
    let answer = ''
    let usage = null
    let parsedAny = false
    for (const line of output.split(/\r?\n/)) {
      if (!line.trim()) continue
      let p
      try {
        p = JSON.parse(line)
        parsedAny = true
      } catch {
        continue
      }
      if (p.type === 'item.completed' && p.item) {
        if ((p.item.type === 'agent_message' || p.item.type === 'agentMessage') && typeof p.item.text === 'string') {
          answer = p.item.text
        }
      }
      if (p.type === 'turn.completed' && p.usage) {
        const u = p.usage
        const input = Number(u.input_tokens || u.inputTokens || 0)
        const outputTokens = Number(u.output_tokens || u.outputTokens || 0)
        const thinking = Number(u.reasoning_output_tokens || u.reasoningOutputTokens || 0)
        const cacheRead = Number(u.cached_input_tokens || u.cachedInputTokens || 0)
        const total = Number(u.total_tokens || u.totalTokens || input + outputTokens)
        usage = { input, output: outputTokens, thinking, cacheRead, total }
      }
    }
    if (usage) recordUsage(effectiveBot, usage, kind)
    return (parsedAny ? answer : output).trim()
  } catch (error) {
    if (isLimitError(error?.message)) {
      markEngineLimited(effectiveBot.engine, effectiveBot.model || '')
      if (effectiveBot.model !== bot.model) markEngineLimited(bot.engine, bot.model || '')
    }
    throw error
  }
}
