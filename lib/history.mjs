// Obelisk is a separate local CLI. Only this module can choose the paths or query the index.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve, isAbsolute, join, sep } from 'node:path'
import { createRequire } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import { all, get, dataDir, check } from './store.mjs'

const index = join(dataDir, 'obelisk')
const file = join(index, 'obelisk.sqlite')
const require = createRequire(import.meta.url)
let pending
export function projectPaths(raw) {
  if (!raw?.trim()) return []
  const parts = String(raw)
    .split(/[\r\n;,]+/)
    .map((s) => s.trim())
    .filter(Boolean)
  check(parts.length <= 20, '最多授权 20 个项目目录')
  const seen = new Set()
  const result = []
  const privatePrefix = dataDir.toLowerCase() + sep
  for (const part of parts) {
    check(part.length <= 500 && isAbsolute(part), '请提供项目的绝对路径')
    const value = resolve(part)
    const key = value.toLowerCase() + sep
    check(!key.startsWith(privatePrefix), '不能授权 OpenLife 私人工作目录')
    const dedupeKey = process.platform === 'win32' ? value.toLowerCase() : value
    if (!seen.has(dedupeKey)) {
      seen.add(dedupeKey)
      result.push(value)
    }
  }
  return result
}
export function projectPath(raw) {
  return projectPaths(raw).join('\n')
}
export function isObeliskEnabled() {
  return get('settings', 'main')?.obeliskEnabled !== false
}
function resolveObeliskCli() {
  try {
    const cli = require.resolve('@obelisk-apps/cli/dist/cli/src/obelisk.js')
    return existsSync(cli) ? cli : null
  } catch {
    return null
  }
}
export function historyStatus() {
  const enabled = isObeliskEnabled()
  if (!enabled) {
    return {
      enabled: false,
      available: false,
      indexed: false,
      busy: false,
      reason: '已关闭跨工具历史对话检索（可在配置中按需开启）',
    }
  }
  const available = !!resolveObeliskCli()
  if (!available) {
    return {
      enabled: true,
      available: false,
      indexed: existsSync(file),
      busy: false,
      reason: '当前环境未启用跨工具历史检索组件，不影响正常对话与协作',
    }
  }
  return { enabled: true, available: true, indexed: existsSync(file), busy: !!pending, reason: '' }
}
async function refresh(cli) {
  const home = join(index, 'private-home')
  mkdirSync(home, { recursive: true })
  const gemini = join(homedir(), '.gemini')
  const providerRoots = {
    codex: process.env.CODEX_HOME || join(homedir(), '.codex'),
    claude: process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'),
    antigravity: join(gemini, 'antigravity'),
    'antigravity-cli': join(gemini, 'antigravity-cli'),
  }
  writeFileSync(join(index, 'settings.json'), JSON.stringify({ providerRoots }))
  const env = {
    HOME: home,
    USERPROFILE: home,
    OBELISK_HOME: index,
    SystemRoot: process.env.SystemRoot,
    APPDATA: home,
    LOCALAPPDATA: home,
    TEMP: home,
    TMP: home,
    PATH: '',
  }
  // --search incrementally refreshes an existing index. Never pass model-generated JS or SQL.
  await promisify(execFile)(process.execPath, [cli, '--search', 'openlifeindexrefresh', '--limit', '1'], {
    env,
    cwd: home,
    windowsHide: true,
    timeout: 120000,
    maxBuffer: 1024 * 1024,
  })
}
export async function refreshHistory() {
  if (!isObeliskEnabled()) {
    return { enabled: false, available: false, indexed: false, skipped: true }
  }
  const cli = resolveObeliskCli()
  if (!cli) {
    return {
      enabled: true,
      available: false,
      indexed: existsSync(file),
      skipped: true,
      reason: '当前环境未启用跨工具历史检索组件，暂无法建立历史索引（不影响正常使用）',
    }
  }
  pending ??= refresh(cli).finally(() => {
    pending = undefined
  })
  try {
    await pending
    return { enabled: true, available: true, indexed: existsSync(file) }
  } catch {
    throw Error('历史对话索引更新失败，请确认本机已使用过本地 AI 工具且会话目录可读后重试')
  }
}
const MAX_RESULTS = 12
const MAX_EXCERPT = 1200
const VALID_PROVIDERS = ['all', 'codex', 'claude', 'antigravity', 'antigravity-cli']

function escapeLike(value) {
  return value.replace(/[!%_]/g, '!$&')
}
function excerpt(text, term) {
  const start = Math.max(0, text.toLowerCase().indexOf(term.toLowerCase()) - 200)
  return text
    .slice(start, start + MAX_EXCERPT)
    .replace(/(?:sk-|gh[pousr]_|github_pat_|Bearer\s+)[\w./+=-]{10,}/gi, '[已隐藏]')
    .replace(/(password|api[_-]?key|secret|token)["']?\s*[:=]\s*["']?[^\s"',}]+/gi, '[已隐藏]')
}
export function indexedMessages(project, term, provider = 'all') {
  const paths = projectPaths(project)
  check(paths.length && term && term.length <= 120, '请选择已授权项目和关键词')
  check(VALID_PROVIDERS.includes(provider), '请选择有效引擎')
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const win = process.platform === 'win32'
    const rawPathExpr = "replace(coalesce(nullif(m.cwd,''),s.project_path),char(92),'/')"
    const normExpr = `CASE WHEN ${rawPathExpr} = '/' THEN '/' ELSE rtrim(${rawPathExpr},'/') END`
    const pathClauses = []
    const params = []
    let providerSql = '1=1'
    if (provider === 'antigravity') {
      providerSql = "m.source IN ('antigravity','antigravity-cli')"
    } else if (provider !== 'all') {
      providerSql = 'm.source = ?'
      params.push(provider)
    }
    for (const dir of paths) {
      const norm = dir.replaceAll('\\', '/').replace(/\/+$/, '') || '/'
      const prefix = norm === '/' ? '/' : norm + '/'
      if (win) {
        pathClauses.push(`(${normExpr} = ? COLLATE NOCASE OR lower(${normExpr}) LIKE lower(?) ESCAPE '!')`)
        params.push(norm, escapeLike(prefix) + '%')
      } else {
        pathClauses.push(`(${normExpr} = ? COLLATE BINARY OR substr(${normExpr}, 1, ?) = ? COLLATE BINARY)`)
        params.push(norm, prefix.length, prefix)
      }
    }
    params.push(term, MAX_RESULTS)
    const rows = db
      .prepare(
        'SELECT m.source,m.role,m.timestamp,m.text,s.id FROM messages m JOIN sessions s ON s.id=m.session_id ' +
          `WHERE ${providerSql} AND m.role IN ('user','assistant') ` +
          "AND m.visibility='visible' AND m.is_meta=0 AND m.is_sidechain=0 AND m.content_type IN ('text','plain') " +
          `AND (${pathClauses.join(' OR ')}) ` +
          'AND instr(lower(m.text),lower(?))>0 ORDER BY m.timestamp DESC LIMIT ?',
      )
      .all(...params)
    return rows.map((r) => ({
      provider: r.source,
      role: r.role,
      at: r.timestamp,
      session: r.id.slice(-12),
      text: excerpt(r.text, term),
    }))
  } finally {
    db.close()
  }
}
export async function recall(bot, { query, source = 'cards', provider = 'all' }, signal) {
  const q = typeof query === 'string' && query.trim()
  check(q && q.length <= 120 && VALID_PROVIDERS.includes(provider), '请提供 1 至 120 字的关键词和有效引擎')
  if (source === 'cards')
    return all('cards')
      .reverse()
      .filter(
        (c) =>
          c.bot === bot.id &&
          !c.quiet &&
          ['open', 'suggested', 'done'].includes(c.state) &&
          (provider === 'all' ||
            c.engine === provider ||
            (provider === 'antigravity-cli' && c.engine === 'antigravity')),
      )
      .flatMap((c) => {
        const text = [c.request, c.title, c.body, c.answer, c.feedback].filter(Boolean).join('\n')
        return text.toLowerCase().includes(q.toLowerCase())
          ? [{ id: c.id, at: c.created, provider: c.engine, text: excerpt(text, q) }]
          : []
      })
      .slice(0, MAX_RESULTS)
  check(source === 'obelisk' && bot.historyProject, '请先在该助手配置中授权项目目录')
  check(isObeliskEnabled(), '已关闭跨工具历史对话检索，如需检索请先在配置中开启')
  const status = await refreshHistory()
  if (!status?.available && !existsSync(file)) return []
  signal?.throwIfAborted()
  return indexedMessages(bot.historyProject, q, provider)
}
