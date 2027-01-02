// One serialized CLI conversation per assistant. Its provider ID outlives the child.
import { spawn, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { workDir, check, put, all, drop, get } from './store.mjs'
import { startBridge } from './mcp.mjs'
import { cleanEngineError, isAgyModelError, tryResolveCachedAgyModel } from './engine-model.mjs'
import { codexModelCacheKey, tryResolveCachedCodexModel } from './codex-model.mjs'
import { applyQuotaLadder, isLimitError, markEngineLimited } from './ladder.mjs'
import { redactSecrets } from './secrets.mjs'

const pool = new Map()
const idleMs = 15 * 60000
const EFFORTS = new Set(['low', 'medium', 'high'])
export const DEFAULT_CODER_EFFORT = 'medium'
export const normalizeEffort = (value) => (EFFORTS.has(value) ? value : '')
const normalizedAllowedPlugins = (bot) =>
  Array.isArray(bot?.allowedPlugins)
    ? [...new Set(bot.allowedPlugins.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean))].sort()
    : []
export const inheritToolsEnabled = (bot) => {
  if (bot?.inheritEngineTools) return true
  if (normalizedAllowedPlugins(bot).length > 0) return false
  return get('settings', 'main')?.inheritEngineTools === true
}
export const codexEffort = (bot, override) =>
  normalizeEffort(override) || normalizeEffort(bot?.effort) || 'medium'
export const resolveEffort = (bot, { effort, fallback = '' } = {}) =>
  normalizeEffort(effort) || normalizeEffort(bot?.effort) || normalizeEffort(fallback)
export const resolveCoderEffort = (bot, override) =>
  normalizeEffort(override) ||
  normalizeEffort(bot?.coderEffort) ||
  normalizeEffort(get('settings', 'main')?.coderEffort) ||
  DEFAULT_CODER_EFFORT
export function effortArgs(engine, effort) {
  const level = normalizeEffort(effort)
  if (!level) return []
  if (engine === 'claude' || engine === 'antigravity') return ['--effort', level]
  if (engine === 'codex') return ['-c', 'model_reasoning_effort="' + level + '"']
  return []
}
const codexCacheKey = codexModelCacheKey
const signature = (bot) =>
  JSON.stringify([bot.engine, bot.model || '', bot.effort || '', inheritToolsEnabled(bot), normalizedAllowedPlugins(bot)])
export const toolsSignature = (tools) =>
  tools && Array.isArray(tools.definitions)
    ? tools.definitions
        .map(
          (d) =>
            `${d.name}:${Array.isArray(d.inputSchema?.properties?.op?.enum) ? d.inputSchema.properties.op.enum.join(',') : '*'}`,
        )
        .sort()
        .join('|')
    : ''
const defaultSessionCwd = (botId) =>
  join(workDir, 'sessions', createHash('sha256').update(String(botId || '')).digest('hex').slice(0, 24))
const normalizeCwd = (dir) => {
  if (!dir) return ''
  const resolved = resolve(String(dir))
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function resolveRuntimeModel(bot, { binary, env } = {}) {
  const raw = bot?.model
  const trimmed = String(raw ?? '').trim()
  if (!trimmed) return ''
  if (bot.engine === 'claude') return String(raw)
  if (bot.engine === 'codex') {
    return tryResolveCachedCodexModel(trimmed, codexCacheKey(binary, env)) || trimmed
  }
  if (bot.engine === 'antigravity') {
    return tryResolveCachedAgyModel(trimmed, { binary, env }) || trimmed
  }
  return trimmed
}

function autoStepDownEnabled(override) {
  return override === undefined ? get('settings', 'main')?.autoStepDown !== false : Boolean(override)
}

function recordLimitIfMatched(errorText, effectiveBot, originalBot) {
  if (!isLimitError(errorText)) return
  markEngineLimited(effectiveBot.engine, effectiveBot.model || '')
  if (originalBot && originalBot.model !== effectiveBot.model) {
    markEngineLimited(originalBot.engine, originalBot.model || '')
  }
}
let lastUsagePrune = 0

function cleanToolName(name) {
  return String(name || '')
    .trim()
    .replace(/^mcp__openlife__/i, '')
    .replace(/^mcp__[^_]+__/i, '')
    .replace(/^(?:functions|code_mode|container)\./i, '')
}

const TOOL_LABELS = {
  openlife_schedule: '正在查看或调整日程',
  openlife_goal: '正在查看或更新目标',
  openlife_memory: '正在读写记忆',
  openlife_feature: '正在访问功能模块',
  openlife_card: '正在检索历史卡片',
  openlife_team: '正在协调团队助手',
  openlife_self: '正在准备源码自进化',
  openlife_check: '正在构建与校验代码',
  openlife_github: '正在查询 GitHub',
  openlife_watch: '正在查看仓库关注',
  openlife_gmail: '正在查询 Gmail',
  openlife_notion: '正在查询 Notion',
  openlife_web_search: '正在搜索网页',
  openlife_web_fetch: '正在抓取网页内容',
  openlife_access: '正在准备授权卡片',
  read: '正在阅读源码',
  read_file: '正在阅读源码',
  view_file: '正在阅读源码',
  edit: '正在修改源码',
  edit_file: '正在修改源码',
  write: '正在写入文件',
  write_file: '正在写入文件',
  file_change: '正在修改文件',
  bash: '正在执行命令',
  shell: '正在执行命令',
  exec: '正在执行命令',
  exec_command: '正在执行命令',
  wait: '正在等待命令输出',
  apply_patch: '正在应用代码补丁',
  write_stdin: '正在交互输入',
  run_command: '正在执行命令',
  grep: '正在检索代码',
  grep_search: '正在检索代码',
  glob: '正在查找文件',
  find_by_name: '正在查找文件',
  web_search: '正在搜索网页',
  websearch: '正在搜索网页',
  web_fetch: '正在读取网页',
  webfetch: '正在读取网页',
}

function friendlyToolLabel(rawName) {
  const clean = cleanToolName(rawName)
  if (!clean) return '正在调用工具'
  const lower = clean.toLowerCase()
  if (TOOL_LABELS[lower]) return TOOL_LABELS[lower]
  return '正在调用工具 · ' + clean.slice(0, 40)
}

function extractToolDetail(input) {
  if (!input) return ''
  if (typeof input === 'string') {
    const patchFile = input.match(/\*\*\* (?:Update|Add|Delete) File:\s*([^\r\n]+)/)
    return patchFile ? patchFile[1].trim() : input
  }
  if (typeof input !== 'object') return ''
  for (const key of ['file_path', 'path', 'command', 'cmd', 'query', 'pattern', 'url', 'module', 'repo', 'title', 'op']) {
    const val = input[key]
    if (typeof val === 'string' && val.trim()) return val.trim()
  }
  if (typeof input.input === 'string' && input.input.trim()) {
    const patchFile = input.input.match(/\*\*\* (?:Update|Add|Delete) File:\s*([^\r\n]+)/)
    if (patchFile) return patchFile[1].trim()
  }
  return ''
}

function sanitizeDetail(detail) {
  if (!detail) return ''
  return redactSecrets(String(detail)).replace(/\s+/g, ' ').trim().slice(0, 120)
}

function createProgressEmitter(onProgress) {
  if (typeof onProgress !== 'function') return () => {}
  let lastStage = ''
  let lastLabel = ''
  let lastTool = ''
  let lastDetail = ''
  let lastAt = 0
  return (event) => {
    if (!event || typeof event !== 'object') return
    const stage = ['thinking', 'tool', 'text', 'status'].includes(event.stage) ? event.stage : 'status'
    const label = String(event.label || '').trim()
    if (!label) return
    const tool = cleanToolName(event.tool)
    const detail = sanitizeDetail(event.detail)
    const now = Date.now()
    const changed = stage !== lastStage || label !== lastLabel || tool !== lastTool
    if (!changed) {
      if (detail === lastDetail && now - lastAt < 3000) return
      if (now - lastAt < 1500) return
    }
    lastStage = stage
    lastLabel = label
    lastTool = tool
    lastDetail = detail
    lastAt = now
    try {
      onProgress({
        stage,
        label,
        ...(detail ? { detail } : {}),
        ...(tool ? { tool } : {}),
        at: now,
      })
    } catch {}
  }
}

function emitCodexProgress(emit, p) {
  if (!p || typeof p !== 'object') return
  const method = p.method
  const params = p.params || {}
  if (method === 'turn/started') {
    emit({ stage: 'status', label: '开始处理请求' })
    return
  }
  if (method === 'thread/compacted') {
    emit({ stage: 'status', label: '已压缩会话上下文' })
    return
  }
  if (method === 'turn/plan/updated') {
    emit({ stage: 'thinking', label: '正在更新执行计划' })
    return
  }
  if (method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') {
    emit({ stage: 'thinking', label: '正在思考…' })
    return
  }
  if (method === 'item/agentMessage/delta') {
    emit({ stage: 'text', label: '正在生成回复…' })
    return
  }
  if (method === 'item/mcpToolCall/progress') {
    const rawName = params.tool || params.name || params.toolName || ''
    emit({
      stage: 'tool',
      label: rawName ? friendlyToolLabel(rawName) : '正在执行工具…',
      ...(rawName ? { tool: rawName } : {}),
      detail: params.message || params.progress || '',
    })
    return
  }
  if (method === 'item/started' && params.item && typeof params.item === 'object') {
    const item = params.item
    const type = item.type
    if (type === 'reasoning') {
      emit({ stage: 'thinking', label: '正在思考…' })
    } else if (type === 'plan') {
      emit({ stage: 'thinking', label: '正在规划步骤…' })
    } else if (type === 'agentMessage') {
      emit({ stage: 'text', label: '正在整理回复…' })
    } else if (type === 'commandExecution' || type === 'localShellCall') {
      const cmd = Array.isArray(item.command) ? item.command.join(' ') : item.command || item.cmd || ''
      emit({ stage: 'tool', label: '正在执行命令', tool: 'shell', detail: cmd })
    } else if (type === 'fileChange') {
      const changes = Array.isArray(item.changes) ? item.changes : []
      const firstPath = changes[0]?.path || item.path || ''
      emit({ stage: 'tool', label: '正在修改文件', tool: 'file_change', detail: firstPath })
    } else if (
      type === 'mcpToolCall' ||
      type === 'dynamicToolCall' ||
      type === 'collabAgentToolCall' ||
      type === 'functionCall' ||
      type === 'customToolCall'
    ) {
      const rawName = item.tool || item.name || item.toolName || type
      emit({
        stage: 'tool',
        label: friendlyToolLabel(rawName),
        tool: rawName,
        detail: extractToolDetail(item.arguments || item.input || item.command || item.patch),
      })
    } else if (type === 'webSearch') {
      emit({ stage: 'tool', label: '正在搜索网页', tool: 'web_search', detail: item.query || '' })
    } else if (type === 'imageView') {
      emit({ stage: 'tool', label: '正在查看图片', tool: 'image_view' })
    } else if (type === 'contextCompaction') {
      emit({ stage: 'status', label: '正在整理会话上下文…' })
    }
  }
}

function emitClaudeProgress(emit, p) {
  if (!p || typeof p !== 'object') return
  if (p.type === 'system' && p.subtype === 'init') {
    emit({ stage: 'status', label: '已连接 Claude 会话' })
    return
  }
  if (p.type === 'tool_progress') {
    const rawName = p.tool_name || p.name || ''
    emit({ stage: 'tool', label: friendlyToolLabel(rawName), tool: rawName })
    return
  }
  if (p.type === 'assistant' && Array.isArray(p.message?.content)) {
    for (const block of p.message.content) {
      if (!block || typeof block !== 'object') continue
      if (block.type === 'thinking') {
        emit({ stage: 'thinking', label: '正在思考…' })
      } else if (block.type === 'tool_use') {
        const rawName = block.name || ''
        emit({
          stage: 'tool',
          label: friendlyToolLabel(rawName),
          tool: rawName,
          detail: extractToolDetail(block.input),
        })
      } else if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
        emit({ stage: 'text', label: '正在整理回复…' })
      }
    }
    return
  }
  if (p.type === 'stream_event' && p.event && typeof p.event === 'object') {
    const ev = p.event
    if (ev.type === 'content_block_start' && ev.content_block) {
      const cb = ev.content_block
      if (cb.type === 'thinking') emit({ stage: 'thinking', label: '正在思考…' })
      else if (cb.type === 'tool_use') emit({ stage: 'tool', label: friendlyToolLabel(cb.name), tool: cb.name })
      else if (cb.type === 'text') emit({ stage: 'text', label: '正在生成回复…' })
    } else if (ev.type === 'content_block_delta' && ev.delta) {
      if (ev.delta.type === 'thinking_delta') emit({ stage: 'thinking', label: '正在思考…' })
      else if (ev.delta.type === 'text_delta') emit({ stage: 'text', label: '正在生成回复…' })
    }
  }
}

function emitAgyProgress(emit, p) {
  if (!p || typeof p !== 'object') return
  if (p.event === 'init') {
    emit({ stage: 'status', label: '已连接 Antigravity 会话' })
    return
  }
  if (p.event === 'step_update' && p.step_update && typeof p.step_update === 'object') {
    const step = p.step_update
    const stepType = String(step.step_type || '').toLowerCase()
    if (stepType === 'agent_response' || stepType === 'text') {
      if (typeof step.text_delta === 'string' && step.text_delta) {
        emit({ stage: 'text', label: '正在生成回复…' })
      }
      return
    }
    if (stepType.includes('think') || stepType.includes('reason') || stepType.includes('plan')) {
      emit({ stage: 'thinking', label: '正在思考…' })
      return
    }
    if (
      stepType.includes('tool') ||
      stepType.includes('mcp') ||
      stepType.includes('command') ||
      stepType.includes('file') ||
      stepType.includes('search') ||
      step.tool_name ||
      step.tool
    ) {
      const rawName = step.tool_name || step.tool || step.name || step.display_name || stepType
      const detail =
        step.detail ||
        step.summary ||
        step.command ||
        step.path ||
        step.title ||
        extractToolDetail(step.arguments || step.input)
      emit({ stage: 'tool', label: friendlyToolLabel(rawName), tool: rawName, detail })
      return
    }
    if (step.status || step.title) {
      emit({ stage: 'status', label: String(step.title || step.status).slice(0, 60) })
    }
    return
  }
  if (p.event === 'thinking') {
    emit({ stage: 'thinking', label: '正在思考…' })
  } else if (p.event === 'tool_use' || p.event === 'tool_call') {
    const rawName = p.tool || p.tool_name || p.name || ''
    emit({ stage: 'tool', label: friendlyToolLabel(rawName), tool: rawName, detail: extractToolDetail(p.input || p.arguments) })
  } else if (p.event === 'status' && (p.label || p.message)) {
    emit({ stage: 'status', label: String(p.label || p.message).slice(0, 60) })
  }
}

function extractCodexUsageSnapshot(u) {
  if (!u || typeof u !== 'object') return null
  const input = Math.max(0, Number(u.input ?? u.inputTokens ?? u.input_tokens ?? 0))
  const output = Math.max(0, Number(u.output ?? u.outputTokens ?? u.output_tokens ?? 0))
  const thinking = Math.max(0, Number(u.thinking ?? u.reasoningOutputTokens ?? u.reasoning_output_tokens ?? 0))
  const cacheRead = Math.max(0, Number(u.cacheRead ?? u.cachedInputTokens ?? u.cached_input_tokens ?? 0))
  const total = Math.max(0, Number(u.total ?? u.totalTokens ?? u.total_tokens ?? input + output))
  return { input, output, thinking, cacheRead, total }
}

function sumUsage(acc, add) {
  if (!add) return acc
  if (!acc) return { ...add }
  return {
    input: acc.input + add.input,
    output: acc.output + add.output,
    thinking: acc.thinking + add.thinking,
    cacheRead: acc.cacheRead + add.cacheRead,
    total: acc.total + add.total,
  }
}

function diffUsage(curr, base) {
  if (!curr) return null
  if (!base) return { ...curr }
  return {
    input: Math.max(0, curr.input - base.input),
    output: Math.max(0, curr.output - base.output),
    thinking: Math.max(0, curr.thinking - base.thinking),
    cacheRead: Math.max(0, curr.cacheRead - base.cacheRead),
    total: Math.max(0, curr.total - base.total),
  }
}

function hasRecordedTokens(u) {
  return Boolean(u && (u.total > 0 || u.input > 0 || u.output > 0))
}

export function recordUsage(bot, usage = {}, kind = 'owner') {
  try {
    const input = Math.max(0, Number(usage.input || 0))
    const output = Math.max(0, Number(usage.output || 0))
    const thinking = Math.max(0, Number(usage.thinking || 0))
    const cacheRead = Math.max(0, Number(usage.cacheRead || 0))
    const total = Math.max(0, Number(usage.total || input + output))
    put('usage', {
      bot: bot.id,
      engine: bot.engine,
      model: bot.model || '',
      kind: kind || 'owner',
      turns: 1,
      input,
      output,
      thinking,
      cacheRead,
      total,
      at: Date.now(),
    })
    if (Date.now() - lastUsagePrune > 3600000) {
      lastUsagePrune = Date.now()
      const cutoff = Date.now() - 30 * 86400000
      for (const row of all('usage')) {
        if ((row.at || row.created || 0) < cutoff) drop('usage', row.id)
      }
    }
  } catch {}
}

function writeAgyMcpConfig(dir, bridge) {
  const mcpDir = join(dir, '.agents')
  const mcpFile = join(mcpDir, 'mcp_config.json')
  const legacySettings = join(mcpDir, 'session-settings.json')
  try {
    rmSync(legacySettings, { force: true })
  } catch {}
  if (!bridge) {
    try {
      rmSync(mcpFile, { force: true })
    } catch {}
    return null
  }
  mkdirSync(mcpDir, { recursive: true })
  writeFileSync(
    mcpFile,
    JSON.stringify(
      {
        mcpServers: {
          openlife: {
            serverUrl: bridge.url,
            headers: { Authorization: 'Bearer ' + bridge.token },
            timeoutSeconds: 540,
          },
        },
      },
      null,
      2,
    ),
  )
  return { mcpFile }
}

function cleanupAgyConfig(cfg) {
  if (!cfg) return
  try {
    if (cfg.mcpFile) rmSync(cfg.mcpFile, { force: true })
  } catch {}
}

function writeClaudeMcpConfig(dir, bridge, filename = '.openlife-claude-mcp.json') {
  if (!bridge) return null
  mkdirSync(dir, { recursive: true })
  const mcpFile = join(dir, filename)
  writeFileSync(
    mcpFile,
    JSON.stringify(
      {
        mcpServers: {
          openlife: {
            type: 'http',
            url: bridge.url,
            headers: { Authorization: 'Bearer ${OPENLIFE_TOOL_TOKEN}' },
          },
        },
      },
      null,
      2,
    ),
  )
  return mcpFile
}

function cleanupFile(file) {
  if (!file) return
  try {
    rmSync(file, { force: true })
  } catch {}
}

export function extractClaudeUsage(u = {}) {
  const input = Number(u.input_tokens || 0)
  const output = Number(u.output_tokens || 0)
  const thinking = Number(u.thinking_tokens || 0)
  const cacheRead = Number(u.cache_read_input_tokens || 0)
  const cacheCreation = Number(u.cache_creation_input_tokens || 0)
  const total = input + output + cacheRead + cacheCreation
  return { input, output, thinking, cacheRead, cacheCreation, total }
}

export function claudeFailure(packet, fallback = 'Claude Code 调用失败') {
  const errors = Array.isArray(packet?.errors) ? packet.errors.join('\n') : packet?.errors
  return cleanEngineError('claude', packet?.result) || cleanEngineError('claude', errors) || fallback
}

export function parseClaudeJsonOutput(raw) {
  const trimmed = String(raw || '').trim()
  if (!trimmed) return null
  try {
    const parsed = JSON.parse(trimmed)
    if (Array.isArray(parsed)) {
      return [...parsed].reverse().find((p) => p && typeof p === 'object' && p.type === 'result') || parsed.at(-1)
    }
    if (parsed && typeof parsed === 'object') return parsed
  } catch {}
  for (const line of trimmed.split(/\r?\n/).reverse()) {
    if (!line.trim()) continue
    try {
      const p = JSON.parse(line)
      if (p && typeof p === 'object' && p.type === 'result') return p
    } catch {}
  }
  return null
}

function parseCodexExecJsonl(raw) {
  let answer = ''
  let usage = null
  let error = ''
  let parsedAny = false
  for (const line of String(raw || '').split(/\r?\n/)) {
    if (!line.trim()) continue
    let p
    try {
      p = JSON.parse(line)
      parsedAny = true
    } catch {
      continue
    }
    if (p.type === 'item.completed' && p.item) {
      const item = p.item
      if ((item.type === 'agent_message' || item.type === 'agentMessage') && typeof item.text === 'string') {
        answer = item.text
      } else if (item.type === 'message' && Array.isArray(item.content)) {
        const text = item.content
          .filter((c) => c && typeof c.text === 'string')
          .map((c) => c.text)
          .join('')
        if (text) answer = text
      }
    }
    if (p.type === 'turn.completed' && p.usage) {
      const u = p.usage
      const input = Number(u.input_tokens || u.inputTokens || 0)
      const output = Number(u.output_tokens || u.outputTokens || 0)
      const thinking = Number(u.reasoning_output_tokens || u.reasoningOutputTokens || 0)
      const cacheRead = Number(u.cached_input_tokens || u.cachedInputTokens || 0)
      const total = Number(u.total_tokens || u.totalTokens || input + output)
      usage = { input, output, thinking, cacheRead, total }
    }
    if (p.type === 'turn.failed' || p.type === 'error') {
      error = p.error?.message || p.message || error
    }
  }
  return { answer: answer.trim(), usage, error, parsedAny }
}

export function closeConversation(id) {
  pool.get(id)?.close('会话已关闭', { force: true })
}

export function closeConversations() {
  for (const c of pool.values()) c.close('服务已停止', { force: true })
}

// Only steer the exact in-flight turn. Returns true if delivered to the active
// turn, false otherwise (never throws if missing or unsupported).
export async function steerConversation(id, text, tools) {
  const botId = typeof id === 'string' ? id : id?.id
  const message = String(text || '').trim()
  if (!botId || !message) return false
  const c = pool.get(botId)
  if (!c || c.closed || !c.turnId || !c.turn || c.bot.engine !== 'codex') return false
  if (tools !== undefined) {
    if (!tools || c.bridge?.current !== tools || tools.proposal) return false
  } else if (c.bridge?.current?.proposal) {
    return false
  }
  const turn = c.turn
  try {
    await c.rpc('turn/steer', {
      threadId: c.id,
      expectedTurnId: c.turnId,
      input: [{ type: 'text', text: '主人刚刚补充了本轮要求，优先遵守。保留原卡片输出格式。\n' + message }],
    })
    if (tools !== undefined) return c.turn === turn && !tools.proposal
    return c.turn === turn && !c.bridge?.current?.proposal
  } catch {
    return false
  }
}

export function isResident(bot) {
  return pool.get(bot.id)?.signature === signature(bot)
}

const safeMessage = (value) =>
  redactSecrets(String(value || '引擎未返回原因')).slice(-380)

// Filter whole lines before truncating so a split warning cannot hide the real error.
function captureStderr(child, engine, onData) {
  let text = ''
  let invalidModel = false
  createInterface({ input: child.stderr, crlfDelay: Infinity }).on('line', (line) => {
    onData?.(line)
    if (invalidModel) return
    const message = cleanEngineError(engine, line)
    if (!message) return
    if (engine === 'antigravity' && isAgyModelError(line)) {
      invalidModel = true
      text = message
    } else text = (text + '\n' + message).trim().slice(-1800)
  })
  return () => text
}

export function agyTextDelta(packet) {
  const step = packet.event === 'step_update' && packet.step_update
  return step?.step_type === 'agent_response' && typeof step.text_delta === 'string' ? step.text_delta : ''
}

export function agyResponse(result, deltas) {
  return (typeof result.response === 'string' && result.response.trim()) || deltas.trim()
}

export function agyDeniedError(result) {
  const denied = Array.isArray(result?.denied_actions) ? result.denied_actions : []
  if (!denied.length) return ''
  const names = [...new Set(denied.map((d) => String(d?.display_name || d?.action || '').trim()).filter(Boolean))]
  return 'Antigravity 工具权限被拦截' + (names.length ? '（' + names.join('、') + '）' : '') + '，请重试或检查 CLI 权限配置'
}

export function requireReply(engine, text) {
  const name = { antigravity: 'Antigravity', claude: 'Claude Code', codex: 'Codex' }[engine]
  check(typeof text === 'string' && text.trim(), name + ' 未返回可用的回复正文，请重试')
  return text.trim()
}

export const isLost = (text) =>
  /(no rollout found|no conversation found|no session found|session (?:id )?.{0,80}not found|thread .{0,80}not found|failed to load rollout|missing rollout|unknown session|conversation .{0,80}does not exist|already has an active writer)/i.test(
    text,
  )

function deferred() {
  const { promise, resolve, reject } = Promise.withResolvers()
  return { promise, resolve, reject }
}

function killProcess(child) {
  if (!child || child.exitCode !== null || child.signalCode || !child.pid) return
  if (process.platform === 'win32')
    spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
      windowsHide: true,
      timeout: 3500,
      stdio: 'ignore',
    })
  else child.kill('SIGKILL')
}

class Conversation {
  constructor(bot, binary, env, session, bridge, { cwd, modelArgs = [] } = {}) {
    this.bridge = bridge
    if (bridge) env.OPENLIFE_TOOL_TOKEN = bridge.token
    this.bot = bot
    this.binary = binary
    this.env = env
    this.signature = signature(bot)
    this.toolsSignature = null
    this.id = session.providerId || null
    this.resumedThread = Boolean(this.id)
    this.cwd = cwd ? resolve(String(cwd)) : defaultSessionCwd(bot.id)
    mkdirSync(this.cwd, { recursive: true })
    this.agyConfig = bot.engine === 'antigravity' ? writeAgyMcpConfig(this.cwd, bridge) : null
    this.claudeMcpFile = bot.engine === 'claude' ? writeClaudeMcpConfig(this.cwd, bridge) : null
    const saved = session.lastUsage
    this.lastAgyUsage =
      this.id && saved?.providerId === this.id
        ? {
            input: Number(saved.input || 0),
            output: Number(saved.output || 0),
            thinking: Number(saved.thinking || 0),
            cacheRead: Number(saved.cacheRead || 0),
            total: Number(saved.total || 0),
          }
        : { input: 0, output: 0, thinking: 0, cacheRead: 0, total: 0 }
    this.lastSessionUsage = saved || null
    this.lastContextTokens = Number(session.contextTokens || 0)
    this.lastCodexTotalUsage = null
    this.turnTotalBase = null
    this.turnUsageAccum = null
    this.turnUsage = null
    this.turnUsageFlushed = false
    this.turnKind = 'owner'
    this.emitProgress = () => {}
    const [program, ...pre] = binary
    const inheritTools = inheritToolsEnabled(bot)
    const hasAllowlist = normalizedAllowedPlugins(bot).length > 0
    const codexDisableArgs = inheritTools
      ? []
      : hasAllowlist
        ? ['--disable', 'apps']
        : ['--disable', 'apps', '--disable', 'plugins']
    const sessionEffort = resolveEffort(bot)
    const args =
      bot.engine === 'antigravity'
        ? [
            '--input-format',
            'stream-json',
            '--output-format',
            'stream-json',
            '--mode',
            'auto',
            '--dangerously-skip-permissions',
            ...(inheritTools ? [] : ['--disable-slash-commands']),
            ...effortArgs('antigravity', sessionEffort),
            ...modelArgs,
            ...(this.id ? ['--resume', this.id] : []),
          ]
        : bot.engine === 'claude'
          ? [
              '-p',
              '--verbose',
              '--input-format',
              'stream-json',
              '--output-format',
              'stream-json',
              '--permission-mode',
              'bypassPermissions',
              ...(inheritTools ? [] : ['--disable-slash-commands']),
              ...(this.claudeMcpFile
                ? [...(inheritTools ? [] : ['--strict-mcp-config']), '--mcp-config', this.claudeMcpFile]
                : inheritTools
                  ? []
                  : ['--strict-mcp-config']),
              ...effortArgs('claude', sessionEffort),
              ...modelArgs,
              ...(this.id ? ['--resume', this.id] : ['--session-id', randomUUID()]),
            ]
          : [
              'app-server',
              '--stdio',
              ...codexDisableArgs,
              ...(bridge
                ? [
                    '-c',
                    'mcp_servers.openlife={url="' +
                      bridge.url +
                      '",bearer_token_env_var="OPENLIFE_TOOL_TOKEN",required=true,default_tools_approval_mode="approve",tool_timeout_sec=540}',
                  ]
                : []),
              '-c',
              'approval_policy="never"',
              '-c',
              'model_reasoning_effort="' + codexEffort(bot) + '"',
            ]
    this.pending = new Map()
    this.serial = 0
    this.child = spawn(program, [...pre, ...args], { cwd: this.cwd, env, windowsHide: true })
    const stderr = captureStderr(this.child, bot.engine)
    this.child.on('error', (error) => this.close(error.message))
    this.child.stdin.on('error', (error) => this.close(error.message))
    this.child.on('close', () => this.close(stderr() || '引擎退出，会在下次对话恢复'))
    createInterface({ input: this.child.stdout, crlfDelay: Infinity }).on('line', (line) => {
      if (this.closed || !line.trim()) return
      let packet
      try {
        packet = JSON.parse(line)
      } catch {
        return
      }
      try {
        this.receive(packet)
      } catch (error) {
        this.close(error.message)
      }
    })
  }
  write(packet) {
    check(!this.closed, '引擎连接已退出')
    this.child.stdin.write(JSON.stringify(packet) + '\n')
  }
  rpc(method, params) {
    const id = ++this.serial
    const wait = deferred()
    this.pending.set(id, wait)
    try {
      this.write({ id, method, params })
    } catch (error) {
      this.pending.delete(id)
      wait.reject(error)
    }
    return wait.promise
  }
  receive(p) {
    if (this.bot.engine === 'antigravity') {
      if (p.event === 'init' && p.conversation_id) {
        this.id = p.conversation_id
        this.initialized = true
      }
      if (this.turn) {
        emitAgyProgress(this.emitProgress, p)
        this.answer += agyTextDelta(p)
      }
      if (p.event !== 'result' || !this.turn) return
      const res = p.result || {}
      if (res.status !== 'SUCCESS') throw Error(cleanEngineError(this.bot.engine, res.error) || 'Antigravity 会话失败')
      if (res.conversation_id) this.id = res.conversation_id
      this.initialized = true
      const u = res.usage || {}
      const curr = {
        input: Number(u.input_tokens || 0),
        output: Number(u.output_tokens || 0),
        thinking: Number(u.thinking_tokens || 0),
        cacheRead: Number(u.cache_read_tokens || 0),
        total: Number(u.total_tokens || 0),
      }
      const delta = {
        input: Math.max(0, curr.input - this.lastAgyUsage.input),
        output: Math.max(0, curr.output - this.lastAgyUsage.output),
        thinking: Math.max(0, curr.thinking - this.lastAgyUsage.thinking),
        cacheRead: Math.max(0, curr.cacheRead - this.lastAgyUsage.cacheRead),
        total: Math.max(0, curr.total - this.lastAgyUsage.total),
      }
      this.lastAgyUsage = curr
      this.lastSessionUsage = { providerId: this.id, ...curr }
      this.lastContextTokens = delta.input + delta.cacheRead
      recordUsage(this.bot, delta, this.turnKind)
      const reply = agyResponse(res, this.answer)
      if (!reply) {
        const denied = agyDeniedError(res)
        if (denied) throw Error(denied)
      }
      this.turn.resolve(reply)
      return
    }
    if (this.bot.engine === 'claude') {
      if (this.turn && p.type !== 'result') emitClaudeProgress(this.emitProgress, p)
      if (p.type !== 'result' || !this.turn) return
      if (p.is_error || p.subtype !== 'success')
        throw Error(claudeFailure(p, 'Claude Code 会话失败'))
      check(p.session_id && (!this.id || this.id === p.session_id), 'Claude Code 会话编号不匹配')
      this.id = p.session_id
      this.initialized = true
      const curr = extractClaudeUsage(p.usage)
      this.lastSessionUsage = {
        providerId: this.id,
        input: curr.input,
        output: curr.output,
        thinking: curr.thinking,
        cacheRead: curr.cacheRead,
        total: curr.total,
      }
      this.lastContextTokens = curr.input + curr.cacheRead + curr.cacheCreation
      recordUsage(this.bot, curr, this.turnKind)
      this.turn.resolve(p.result)
      return
    }
    if (p.id != null) {
      if (p.method) {
        this.write({ id: p.id, error: { code: -32601, message: 'Method not supported' } })
        return
      }
      const pending = this.pending.get(p.id)
      this.pending.delete(p.id)
      if (p.error) pending?.reject(Error(cleanEngineError(this.bot.engine, p.error.message)))
      else pending?.resolve(p.result)
      return
    }
    const { threadId, turnId, item, turn, tokenUsage } = p.params || {}
    if (!this.turn || threadId !== this.id) return
    if (this.turnId && (turnId || turn?.id) && this.turnId !== (turnId || turn.id)) return
    emitCodexProgress(this.emitProgress, p)
    if (p.method === 'thread/tokenUsage/updated' && tokenUsage) {
      const lastSnap = extractCodexUsageSnapshot(tokenUsage.last)
      const totalSnap = extractCodexUsageSnapshot(tokenUsage.total)
      if (lastSnap) {
        this.lastContextTokens = lastSnap.input + lastSnap.cacheRead
        this.turnUsageAccum = sumUsage(this.turnUsageAccum, lastSnap)
      }
      if (totalSnap) {
        this.lastCodexTotalUsage = totalSnap
        if (this.turnTotalBase) {
          this.turnUsage = diffUsage(totalSnap, this.turnTotalBase)
        } else if (!this.resumedThread) {
          this.turnUsage = totalSnap
        } else {
          this.turnUsage = this.turnUsageAccum
        }
      } else if (this.turnUsageAccum) {
        this.turnUsage = this.turnUsageAccum
      }
    }
    if (p.method === 'item/completed' && item?.type === 'agentMessage' && item.phase !== 'commentary')
      this.answer = item.text
    if (p.method === 'turn/completed') {
      if (turn?.status !== 'completed')
        throw Error(cleanEngineError(this.bot.engine, turn?.error?.message) || 'Codex 会话被中断')
      const turnSnap = extractCodexUsageSnapshot(turn?.usage)
      const curr =
        (hasRecordedTokens(turnSnap) ? turnSnap : null) ||
        (hasRecordedTokens(this.turnUsage) ? this.turnUsage : null) ||
        this.turnUsageAccum || { input: 0, output: 0, thinking: 0, cacheRead: 0, total: 0 }
      this.lastSessionUsage = { providerId: this.id, ...curr }
      if (!this.lastContextTokens && (curr.input || curr.cacheRead)) {
        this.lastContextTokens = curr.input + curr.cacheRead
      }
      this.turnUsageFlushed = true
      recordUsage(this.bot, curr, this.turnKind)
      this.turnUsage = null
      this.turnUsageAccum = null
      this.turnTotalBase = this.lastCodexTotalUsage
      this.turn.resolve(this.answer)
    }
  }
  flushTurnUsage() {
    if (this.turnUsageFlushed) return
    const pending = hasRecordedTokens(this.turnUsage) ? this.turnUsage : this.turnUsageAccum
    if (!hasRecordedTokens(pending)) return
    this.turnUsageFlushed = true
    this.lastSessionUsage = { providerId: this.id, ...pending }
    recordUsage(this.bot, pending, this.turnKind)
    this.turnUsage = null
    this.turnUsageAccum = null
  }
  async initCodexModel() {
    await this.rpc('initialize', {
      clientInfo: { name: 'openlife', title: 'OpenLife', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    })
    this.write({ method: 'initialized' })
    return resolveRuntimeModel(this.bot, { binary: this.binary, env: this.env }) || undefined
  }
  async init() {
    if (this.initialized || this.bot.engine === 'claude' || this.bot.engine === 'antigravity') return
    const model = await this.initCodexModel()
    const args = {
      cwd: this.cwd,
      approvalPolicy: 'never',
      sandbox: 'danger-full-access',
      ...(model ? { model } : {}),
    }
    const start = this.id
      ? await this.rpc('thread/resume', { ...args, threadId: this.id, excludeTurns: true })
      : await this.rpc('thread/start', { ...args, ephemeral: false })
    check(start.thread?.id && (!this.id || this.id === start.thread.id), 'Codex 会话编号不匹配')
    this.id = start.thread.id
    this.initialized = true
  }
  ask(...args) {
    return this.send(...args)
  }
  async send(prompt, photo, signal, tools, { kind = 'owner', effort, onProgress } = {}) {
    check(!this.busy, '该助手正在处理其他请求')
    check(!signal?.aborted, '已取消')
    if (this.bridge) this.bridge.current = tools || null
    if (this.toolsSignature === null) this.toolsSignature = toolsSignature(tools)
    this.turnKind = kind || 'owner'
    this.emitProgress = createProgressEmitter(onProgress)
    this.busy = true
    clearTimeout(this.idle)
    const cancel = () => this.close('已取消', { force: true })
    signal?.addEventListener('abort', cancel, { once: true })
    const timeout = setTimeout(() => this.close('等待响应超时，请重试', { force: true }), tools ? 660000 : 180000)
    let tempPhoto = ''
    try {
      this.emitProgress({
        stage: 'status',
        label: this.initialized ? '已发送请求，等待响应…' : '正在启动会话…',
      })
      await this.init()
      check(!signal?.aborted && !this.closed, '会话已中断')
      this.answer = ''
      this.turnId = null
      this.turnTotalBase = this.lastCodexTotalUsage
      this.turnUsageAccum = null
      this.turnUsage = null
      this.turnUsageFlushed = false
      const turn = (this.turn = deferred())
      if (this.bot.engine === 'antigravity') {
        let content = prompt
        if (photo) {
          tempPhoto = join(this.cwd, 'photo-' + randomUUID() + '.jpg')
          writeFileSync(tempPhoto, Buffer.from(photo.split(',')[1], 'base64'), { flag: 'wx' })
          content =
            prompt +
            '\n\n[用户附带了一张本地图片，请先调用 read_file 查看 ' +
            tempPhoto +
            '，再结合图片内容完成回复。]'
        }
        this.write({ event: 'user', message: { content } })
      } else if (this.bot.engine === 'claude') {
        const content = photo
          ? [
              {
                type: 'image',
                source: { type: 'base64', media_type: 'image/jpeg', data: photo.split(',')[1] },
              },
              { type: 'text', text: prompt },
            ]
          : prompt
        this.write({
          type: 'user',
          message: { role: 'user', content },
          parent_tool_use_id: null,
          session_id: this.id || '',
        })
      } else {
        const input = [{ type: 'text', text: prompt }]
        if (photo) input.push({ type: 'image', url: photo })
        const turnEffort = codexEffort(this.bot, effort)
        this.rpc('turn/start', { threadId: this.id, input, effort: turnEffort }).then(
          (r) => {
            if (this.turn === turn) this.turnId = r.turn.id
          },
          (e) => turn.reject(e),
        )
      }
      const text = await turn.promise
      if (
        tools &&
        (tools.proposal ||
          tools.cards?.length ||
          tools.pendingErrors?.size ||
          tools.directOps?.some((d) => !d.silent) ||
          tools.dispatches?.length)
      ) {
        return typeof text === 'string' ? text.trim() : ''
      }
      return requireReply(this.bot.engine, text)
    } finally {
      if (tempPhoto) cleanupFile(tempPhoto)
      if (this.bridge) this.bridge.current = null
      this.emitProgress = () => {}
      this.busy = false
      this.turn = null
      clearTimeout(timeout)
      signal?.removeEventListener('abort', cancel)
      if (!this.closed) this.idle = setTimeout(() => this.close(), idleMs).unref()
    }
  }
  close(message = '空闲会话已释放', { force = false } = {}) {
    if (this.closed) return
    this.closed = true
    if (this.turn) this.flushTurnUsage()
    this.bridge?.close()
    cleanupAgyConfig(this.agyConfig)
    cleanupFile(this.claudeMcpFile)
    clearTimeout(this.idle)
    if (pool.get(this.bot.id) === this) pool.delete(this.bot.id)
    const cleaned = cleanEngineError(this.bot.engine, message) || message
    const error = Error(
      safeMessage(this.bridge ? String(cleaned).replaceAll(this.bridge.token, '[隐藏]') : cleaned),
    )
    this.turn?.reject(error)
    for (const call of this.pending.values()) call.reject(error)
    this.pending.clear()
    try {
      this.child.stdin.end()
    } catch {}
    if (force) {
      killProcess(this.child)
    } else {
      setTimeout(() => killProcess(this.child), 800).unref()
    }
  }
}

export async function converse(
  bot,
  binary,
  env,
  prompt,
  signal,
  photo,
  session,
  tools,
  { kind = 'owner', effort, onProgress, quotaPercent = null, autoStepDown, cwd } = {},
) {
  check(binary, '请安装并登录 ' + bot.engine)
  const baseEffort = bot.engine === 'codex' ? codexEffort(bot, effort) : resolveEffort(bot, { effort })
  const ladder = applyQuotaLadder({
    engine: bot.engine,
    model: bot.model || '',
    effort: baseEffort,
    quotaPercent,
    autoStepDown: autoStepDownEnabled(autoStepDown),
  })
  const effectiveBot = ladder.steppedDown ? { ...bot, model: ladder.model, effort: ladder.effort } : bot
  const effectiveEffort = ladder.steppedDown ? ladder.effort : effort
  // Codex supports per-turn effort on turn/start without respawning the warm app-server unless model changed.
  const workerBot =
    effectiveBot.engine === 'codex' && effectiveBot.model === (bot.model || '') ? bot : effectiveBot
  if (ladder.steppedDown && typeof onProgress === 'function') {
    try {
      onProgress({ stage: 'status', label: ladder.reason, at: Date.now() })
    } catch {}
  }
  const desiredCwd = cwd ? resolve(String(cwd)) : defaultSessionCwd(bot.id)
  const desiredToolsSig = toolsSignature(tools)
  let worker = pool.get(bot.id)
  if (
    worker &&
    (worker.signature !== signature(workerBot) ||
      worker.id !== (session.providerId || null) ||
      normalizeCwd(worker.cwd) !== normalizeCwd(desiredCwd))
  ) {
    worker.close('会话配置已变更', { force: true })
    worker = null
  } else if (worker && worker.toolsSignature !== null && worker.toolsSignature !== desiredToolsSig) {
    worker.close('工具权限已切换', { force: true })
    worker = null
  }
  if (!worker) {
    const modelArgs = await cliModelArgs(workerBot, { binary, env, signal, appServer: true })
    const bridge = await startBridge()
    try {
      worker = new Conversation(workerBot, binary, env, session, bridge, { modelArgs, cwd: cwd || undefined })
    } catch (e) {
      bridge?.close()
      throw e
    }
    pool.set(bot.id, worker)
  }
  try {
    const answer = await worker.send(prompt, photo, signal, tools, {
      kind,
      effort: effectiveEffort,
      onProgress,
    })
    session.providerId = worker.id
    if (worker.lastSessionUsage) session.lastUsage = worker.lastSessionUsage
    if (typeof worker.lastContextTokens === 'number') session.contextTokens = worker.lastContextTokens
    return answer
  } catch (error) {
    recordLimitIfMatched(error?.message, effectiveBot, bot)
    worker.close('会话出错已释放', { force: true })
    if (
      session.providerId &&
      (!worker.initialized || /already has an active writer/i.test(error.message)) &&
      isLost(error.message)
    )
      error.sessionLost = true
    throw error
  }
}

// Zero runtime probes: passes configured model directly (using in-memory cache only if already populated).
export async function cliModelArgs(bot, { binary, env, signal, appServer = false } = {}) {
  check(!signal?.aborted, '已取消')
  if (bot.engine === 'codex' && appServer) return []
  const model = resolveRuntimeModel(bot, { binary, env })
  return model ? ['--model', model] : []
}

// Stateless, truly read-only one-shot execution for background reviews / checks.
// Never touches the resident pool, never writes MCP config, never mutates sessions.
export async function runStateless(
  bot,
  prompt,
  signal,
  { kind = 'review', binary, env, effort, onProgress, quotaPercent = null, autoStepDown } = {},
) {
  check(!signal?.aborted, '已取消')
  const emit = createProgressEmitter(onProgress)
  const baseEffort = normalizeEffort(effort) || 'low'
  const ladder = applyQuotaLadder({
    engine: bot.engine,
    model: bot.model || '',
    effort: baseEffort,
    quotaPercent,
    autoStepDown: autoStepDownEnabled(autoStepDown),
  })
  const effectiveBot = ladder.steppedDown ? { ...bot, model: ladder.model, effort: ladder.effort } : bot
  const statelessEffort = ladder.steppedDown ? ladder.effort : baseEffort
  if (ladder.steppedDown) emit({ stage: 'status', label: ladder.reason })
  let resolvedBinary = binary
  let resolvedEnv = env ? { ...env } : null
  const envFromRuntime = !resolvedEnv
  if (!resolvedBinary || !resolvedEnv) {
    const { engineRuntime } = await import('./engines.mjs')
    const runtime = engineRuntime(effectiveBot.engine, { stateless: true, bot: effectiveBot })
    resolvedBinary ||= runtime.binary
    resolvedEnv ||= runtime.env
  }
  if (effectiveBot.engine === 'codex' && !envFromRuntime && !resolvedEnv.CODEX_HOME) {
    const { prepareStatelessCodexHome } = await import('./engines.mjs')
    resolvedEnv.CODEX_HOME = prepareStatelessCodexHome()
  }
  check(resolvedBinary, '请安装并登录 ' + effectiveBot.engine)
  const [program, ...pre] = resolvedBinary
  const tempCwd = mkdtempSync(join(tmpdir(), 'openlife-stateless-'))
  let child = null
  let closed = false
  const wait = deferred()

  const finish = (err) => {
    if (closed) return
    closed = true
    const cleaned = cleanEngineError(effectiveBot.engine, err)
    recordLimitIfMatched(cleaned || err, effectiveBot, bot)
    wait.reject(Error(safeMessage(cleaned)))
    try {
      child?.stdin?.end()
    } catch {}
    killProcess(child)
  }
  const cancel = () => finish('已取消')
  signal?.addEventListener('abort', cancel, { once: true })
  const timeout = setTimeout(() => finish('后台复查超时，请稍后重试'), 180000)

  try {
    emit({ stage: 'status', label: '正在准备只读复查…' })
    const modelArgs = await Promise.race([
      cliModelArgs(effectiveBot, { binary: resolvedBinary, env: resolvedEnv, cwd: tempCwd, signal, stateless: true }),
      wait.promise,
    ])
    if (bot.engine === 'antigravity') {
      const args = [
        '--input-format',
        'stream-json',
        '--output-format',
        'stream-json',
        '--disable-slash-commands',
        '--sandbox',
        '--mode',
        'auto',
        ...effortArgs('antigravity', statelessEffort),
        ...modelArgs,
      ]
      child = spawn(program, [...pre, ...args], { cwd: tempCwd, env: resolvedEnv, windowsHide: true })
      let answer = ''
      const stderr = captureStderr(child, bot.engine)
      createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => {
        if (closed || !line.trim()) return
        let packet
        try {
          packet = JSON.parse(line)
        } catch {
          return
        }
        emitAgyProgress(emit, packet)
        answer += agyTextDelta(packet)
        if (packet.event === 'result') {
          const res = packet.result || {}
          if (res.status !== 'SUCCESS') return finish(res.error || 'Antigravity 复查失败')
          const u = res.usage || {}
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
          const reply = agyResponse(res, answer)
          if (!reply) {
            const denied = agyDeniedError(res)
            if (denied) return finish(denied)
          }
          closed = true
          wait.resolve(reply)
        }
      })
      child.stdin.on('error', () => {})
      child.stdin.end(JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n')
      child.on('error', (e) => finish(e.message))
      child.on('close', (code) => {
        if (closed) return
        if (code !== 0) return finish(stderr() || 'Antigravity 复查失败')
        closed = true
        wait.resolve(answer.trim())
      })
      return requireReply(bot.engine, await wait.promise)
    }

    if (bot.engine === 'claude') {
      const args = [
        '-p',
        '--output-format',
        'json',
        '--no-session-persistence',
        '--tools',
        '',
        '--strict-mcp-config',
        '--disable-slash-commands',
        '--permission-mode',
        'dontAsk',
        ...effortArgs('claude', statelessEffort),
        ...modelArgs,
      ]
      child = spawn(program, [...pre, ...args], { cwd: tempCwd, env: resolvedEnv, windowsHide: true })
      let out = ''
      child.stdout.setEncoding('utf8').on('data', (chunk) => {
        out += chunk
        if (out.length > 4000000) finish('输出过大')
      })
      const stderr = captureStderr(child, bot.engine)
      child.stdin.on('error', () => {})
      child.stdin.end(prompt)
      child.on('error', (e) => finish(e.message))
      child.on('close', (code) => {
        if (closed) return
        const packet = parseClaudeJsonOutput(out)
        if (code !== 0) return finish(stderr() || (packet ? claudeFailure(packet) : out) || 'Claude Code 复查失败')
        if (packet) {
          if (packet.is_error || (packet.subtype && packet.subtype !== 'success')) {
            return finish(claudeFailure(packet, 'Claude Code 复查失败'))
          }
          recordUsage(effectiveBot, extractClaudeUsage(packet.usage), kind)
          closed = true
          wait.resolve(String(packet.result || '').trim())
          return
        }
        closed = true
        wait.resolve(out.trim())
      })
      return requireReply(bot.engine, await wait.promise)
    }

    const args = [
      'exec',
      '--skip-git-repo-check',
      '--ephemeral',
      '--sandbox',
      'read-only',
      '--json',
      '-c',
      'approval_policy="never"',
      '-c',
      'model_reasoning_effort="' + statelessEffort + '"',
      '--color',
      'never',
      ...modelArgs,
      '-',
    ]
    child = spawn(program, [...pre, ...args], { cwd: tempCwd, env: resolvedEnv, windowsHide: true })
    let out = ''
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      out += chunk
      if (out.length > 4000000) finish('输出过大')
    })
    const stderr = captureStderr(child, bot.engine)
    child.stdin.on('error', () => {})
    child.stdin.end(prompt)
    child.on('error', (e) => finish(e.message))
    child.on('close', (code) => {
      if (closed) return
      if (code !== 0) return finish(stderr() || out || 'Codex 复查失败')
      const parsed = parseCodexExecJsonl(out)
      if (parsed.error && !parsed.answer) return finish(parsed.error)
      if (parsed.usage) recordUsage(effectiveBot, parsed.usage, kind)
      closed = true
      wait.resolve((parsed.parsedAny ? parsed.answer : out).trim())
    })
    return requireReply(bot.engine, await wait.promise)
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', cancel)
    try {
      child?.stdin?.end()
    } catch {}
    killProcess(child)
    try {
      rmSync(tempCwd, { recursive: true, force: true })
    } catch {}
  }
}

// Ephemeral native coding session scoped to an isolated worktree directory.
// Always runs pure/isolated without inheriting external host plugins or apps.
export async function runWorktreeCoder(
  bot,
  binary,
  env,
  prompt,
  {
    cwd,
    signal,
    tools,
    effort,
    onProgress,
    quotaPercent = null,
    autoStepDown,
    idleTimeoutMs = 180000,
    maxTimeoutMs = 1200000,
  } = {},
) {
  check(binary, '请安装并登录 ' + bot.engine)
  check(cwd, '缺少隔离工作区目录')
  check(!signal?.aborted, '已取消')
  const rawEmit = createProgressEmitter(onProgress)
  const baseEffort = resolveCoderEffort(bot, effort)
  const ladder = applyQuotaLadder({
    engine: bot.engine,
    model: bot.model || '',
    effort: baseEffort,
    quotaPercent,
    autoStepDown: autoStepDownEnabled(autoStepDown),
  })
  const effectiveBot = ladder.steppedDown ? { ...bot, model: ladder.model, effort: ladder.effort } : bot
  const coderEffort = ladder.steppedDown ? ladder.effort : baseEffort
  const idleLimit = Number.isFinite(Number(idleTimeoutMs)) && Number(idleTimeoutMs) > 0 ? Number(idleTimeoutMs) : 180000
  const maxLimit = Number.isFinite(Number(maxTimeoutMs)) && Number(maxTimeoutMs) > 0 ? Number(maxTimeoutMs) : 1200000
  const formatDur = (ms) => (ms >= 1000 ? Math.round(ms / 1000) + ' 秒' : Math.round(ms) + ' 毫秒')
  let closed = false
  let idleTimer = null
  let maxTimer = null
  let turnUsage = null
  let turnUsageAccum = null
  let turnUsageFlushed = false
  const flushTurnUsage = () => {
    if (turnUsageFlushed) return
    const pending = hasRecordedTokens(turnUsage) ? turnUsage : turnUsageAccum
    if (!hasRecordedTokens(pending)) return
    turnUsageFlushed = true
    recordUsage(effectiveBot, pending, 'coder')
    turnUsage = null
    turnUsageAccum = null
  }
  let finish = () => {}
  const touchActivity = () => {
    if (closed) return
    clearTimeout(idleTimer)
    idleTimer = setTimeout(
      () => finish(`源码开发超过 ${formatDur(idleLimit)} 无响应，已保留当前工作区，可重试继续`),
      idleLimit,
    )
  }
  const emit = (event) => {
    touchActivity()
    rawEmit(event)
  }
  if (ladder.steppedDown) emit({ stage: 'status', label: ladder.reason })
  emit({ stage: 'status', label: '正在启动源码开发会话…' })
  const modelArgs = await cliModelArgs(effectiveBot, { binary, env, signal, appServer: true })
  check(!signal?.aborted, '已取消')
  const bridge = tools ? await startBridge() : null
  if (bridge) {
    bridge.current = tools
    env.OPENLIFE_TOOL_TOKEN = bridge.token
  }
  const [program, ...pre] = binary
  let child,
    agyCfg = null,
    claudeMcpFile = null
  const pending = new Map()
  const wait = deferred()
  let serial = 0,
    answer = '',
    threadId = ''

  finish = (err) => {
    if (closed) return
    closed = true
    clearTimeout(idleTimer)
    clearTimeout(maxTimer)
    flushTurnUsage()
    if (bridge) {
      bridge.current = null
      bridge.close()
    }
    const message = cleanEngineError(effectiveBot.engine, err)
    recordLimitIfMatched(message || err, effectiveBot, bot)
    const msg = safeMessage(bridge ? message.replaceAll(bridge.token, '[隐藏]') : message)
    const failure = Error(msg)
    for (const p of pending.values()) p.reject(failure)
    pending.clear()
    wait.reject(failure)
    try {
      child?.stdin?.end()
    } catch {}
    killProcess(child)
  }
  const cancel = () => finish('已取消')
  signal?.addEventListener('abort', cancel, { once: true })
  touchActivity()
  maxTimer = setTimeout(() => finish('源码开发达到最长运行上限，已保留当前工作区，可重试继续'), maxLimit)

  try {
    if (bot.engine === 'antigravity') {
      agyCfg = writeAgyMcpConfig(cwd, bridge)
      const args = [
        '--input-format',
        'stream-json',
        '--output-format',
        'stream-json',
        '--mode',
        'auto',
        '--dangerously-skip-permissions',
        '--disable-slash-commands',
        ...effortArgs('antigravity', coderEffort),
        ...modelArgs,
      ]
      child = spawn(program, [...pre, ...args], { cwd, env, windowsHide: true })
      const stderr = captureStderr(child, bot.engine, touchActivity)
      createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => {
        if (closed) return
        touchActivity()
        if (!line.trim()) return
        let packet
        try {
          packet = JSON.parse(line)
        } catch {
          return
        }
        emitAgyProgress(emit, packet)
        answer += agyTextDelta(packet)
        if (packet.event === 'result') {
          const res = packet.result || {}
          if (res.status !== 'SUCCESS') return finish(res.error || 'Antigravity 开发失败')
          const u = res.usage || {}
          turnUsageFlushed = true
          recordUsage(
            effectiveBot,
            {
              input: Number(u.input_tokens || 0),
              output: Number(u.output_tokens || 0),
              thinking: Number(u.thinking_tokens || 0),
              cacheRead: Number(u.cache_read_tokens || 0),
              total: Number(u.total_tokens || 0),
            },
            'coder',
          )
          const reply = agyResponse(res, answer)
          if (!reply) {
            const denied = agyDeniedError(res)
            if (denied) {
              cleanupAgyConfig(agyCfg)
              return finish(denied)
            }
          }
          closed = true
          cleanupAgyConfig(agyCfg)
          wait.resolve(reply)
        }
      })
      child.stdin.on('error', () => {})
      child.stdin.end(JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n')
      child.on('error', (e) => {
        cleanupAgyConfig(agyCfg)
        finish(e.message)
      })
      child.on('close', (code) => {
        cleanupAgyConfig(agyCfg)
        if (closed) return
        if (code !== 0) return finish(stderr() || 'Antigravity 开发失败')
        closed = true
        wait.resolve(answer.trim())
      })
      return await wait.promise
    }
    if (bot.engine === 'claude') {
      // Place Claude MCP config outside the git worktree so inspectWorkspace never flags it.
      claudeMcpFile = bridge ? writeClaudeMcpConfig(workDir, bridge, 'claude-coder-mcp-' + randomUUID() + '.json') : null
      const args = [
        '-p',
        '--verbose',
        '--output-format',
        'stream-json',
        '--no-session-persistence',
        '--permission-mode',
        'bypassPermissions',
        '--disable-slash-commands',
        '--strict-mcp-config',
        ...(claudeMcpFile ? ['--mcp-config', claudeMcpFile] : []),
        ...effortArgs('claude', coderEffort),
        ...modelArgs,
      ]
      child = spawn(program, [...pre, ...args], { cwd, env, windowsHide: true })
      let out = ''
      let lastResult = null
      createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => {
        if (closed) return
        touchActivity()
        if (out.length + line.length + 1 > 4000000) return finish('输出过大')
        out += line + '\n'
        if (!line.trim()) return
        let packet
        try {
          packet = JSON.parse(line)
        } catch {
          return
        }
        if (packet && typeof packet === 'object') {
          if (packet.type === 'result') {
            lastResult = packet
            if (packet.usage) turnUsage = extractClaudeUsage(packet.usage)
          } else {
            emitClaudeProgress(emit, packet)
          }
        }
      })
      const stderr = captureStderr(child, bot.engine, touchActivity)
      child.stdin.on('error', () => {})
      child.stdin.end(prompt)
      child.on('error', (e) => finish(e.message))
      child.on('close', (code) => {
        if (closed) return
        const packet = lastResult || parseClaudeJsonOutput(out)
        if (code !== 0) return finish(stderr() || (packet ? claudeFailure(packet) : out) || 'Claude Code 开发失败')
        if (packet) {
          if (packet.is_error || (packet.subtype && packet.subtype !== 'success')) {
            return finish(claudeFailure(packet, 'Claude Code 开发失败'))
          }
          turnUsageFlushed = true
          recordUsage(effectiveBot, extractClaudeUsage(packet.usage), 'coder')
          closed = true
          wait.resolve(String(packet.result || '').trim())
          return
        }
        closed = true
        wait.resolve(out.trim())
      })
      return await wait.promise
    }

    const codexArgs = [
      'app-server',
      '--stdio',
      '--disable',
      'apps',
      '--disable',
      'plugins',
      ...(bridge
        ? [
            '-c',
            'mcp_servers.openlife={url="' +
              bridge.url +
              '",bearer_token_env_var="OPENLIFE_TOOL_TOKEN",required=true,default_tools_approval_mode="approve",tool_timeout_sec=540}',
          ]
        : []),
      '-c',
      'approval_policy="never"',
      '-c',
      'model_reasoning_effort="' + coderEffort + '"',
    ]
    child = spawn(program, [...pre, ...codexArgs], { cwd, env, windowsHide: true })
    const write = (packet) => {
      check(!closed, '引擎连接已退出')
      child.stdin.write(JSON.stringify(packet) + '\n')
    }
    const rpc = (method, params) => {
      const id = ++serial
      const p = deferred()
      pending.set(id, p)
      try {
        write({ id, method, params })
      } catch (e) {
        pending.delete(id)
        p.reject(e)
      }
      return p.promise
    }
    const stderr = captureStderr(child, bot.engine, touchActivity)
    child.on('error', (e) => finish(e.message))
    child.stdin.on('error', (e) => finish(e.message))
    child.on('close', () => finish(stderr() || 'Codex 开发进程已退出'))
    createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => {
      if (closed) return
      touchActivity()
      if (!line.trim()) return
      let p
      try {
        p = JSON.parse(line)
      } catch {
        return
      }
      if (p.id != null) {
        if (p.method) {
          write({ id: p.id, error: { code: -32601, message: 'Method not supported' } })
          return
        }
        const req = pending.get(p.id)
        pending.delete(p.id)
        if (p.error) {
          const msg = cleanEngineError(effectiveBot.engine, p.error.message)
          recordLimitIfMatched(msg || p.error.message, effectiveBot, bot)
          req?.reject(Error(msg))
        } else req?.resolve(p.result)
        return
      }
      const { threadId: tid, item, turn, tokenUsage } = p.params || {}
      if (threadId && tid !== threadId) return
      emitCodexProgress(emit, p)
      if (p.method === 'thread/tokenUsage/updated' && tokenUsage) {
        const lastSnap = extractCodexUsageSnapshot(tokenUsage.last)
        const totalSnap = extractCodexUsageSnapshot(tokenUsage.total)
        if (lastSnap) turnUsageAccum = sumUsage(turnUsageAccum, lastSnap)
        if (totalSnap) turnUsage = totalSnap
        else if (turnUsageAccum) turnUsage = turnUsageAccum
      }
      if (p.method === 'item/completed' && item?.type === 'agentMessage' && item.phase !== 'commentary')
        answer = item.text
      if (p.method === 'turn/completed') {
        if (turn?.status !== 'completed') return finish(turn?.error?.message || 'Codex 开发被中断')
        const turnSnap = extractCodexUsageSnapshot(turn?.usage)
        const curr =
          (hasRecordedTokens(turnSnap) ? turnSnap : null) ||
          (hasRecordedTokens(turnUsage) ? turnUsage : null) ||
          turnUsageAccum || { input: 0, output: 0, thinking: 0, cacheRead: 0, total: 0 }
        turnUsageFlushed = true
        recordUsage(effectiveBot, curr, 'coder')
        closed = true
        wait.resolve(answer.trim())
      }
    })

    await rpc('initialize', {
      clientInfo: { name: 'openlife-coder', title: 'OpenLife Coder', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    })
    write({ method: 'initialized' })
    const model = resolveRuntimeModel(effectiveBot, { binary, env }) || undefined
    const start = await rpc('thread/start', {
      cwd,
      ephemeral: true,
      approvalPolicy: 'never',
      sandbox: 'danger-full-access',
      ...(model ? { model } : {}),
    })
    check(start.thread?.id, 'Codex 启动开发会话失败')
    threadId = start.thread.id
    await rpc('turn/start', { threadId, input: [{ type: 'text', text: prompt }], effort: coderEffort })
    return await wait.promise
  } finally {
    closed = true
    clearTimeout(idleTimer)
    clearTimeout(maxTimer)
    signal?.removeEventListener('abort', cancel)
    cleanupAgyConfig(agyCfg)
    cleanupFile(claudeMcpFile)
    if (bridge) {
      bridge.current = null
      bridge.close()
    }
    try {
      child?.stdin?.end()
    } catch {}
    killProcess(child)
  }
}
