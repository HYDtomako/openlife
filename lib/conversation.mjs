// One serialized CLI conversation per assistant. Its provider ID outlives the child.
import { spawn, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { workDir, check, put, all, drop, get } from './store.mjs'
import { startBridge } from './mcp.mjs'
import { cleanEngineError, isAgyModelError, selectEngineModel } from './engine-model.mjs'
import { redactSecrets } from './secrets.mjs'

const pool = new Map()
const idleMs = 15 * 60000
const inheritToolsEnabled = () => get('settings', 'main')?.inheritEngineTools !== false
export const codexEffort = (bot) => (['low', 'medium', 'high'].includes(bot?.effort) ? bot.effort : 'medium')
const signature = (bot) => JSON.stringify([bot.engine, bot.model || '', bot.effort || '', inheritToolsEnabled()])
let lastUsagePrune = 0
let cachedBaseDefinitions = null

async function getBaseDefinitions() {
  if (cachedBaseDefinitions) return cachedBaseDefinitions
  try {
    const mod = await import('./tools.mjs')
    if (Array.isArray(mod.definitions)) cachedBaseDefinitions = mod.definitions
  } catch {}
  return cachedBaseDefinitions || []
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

// Only steer the exact in-flight turn. The caller requeues the amended card
// if the engine already finished, or cannot accept mid-turn input.
export async function steerConversation(id, text, tools) {
  const c = pool.get(id)
  if (
    !c?.turnId ||
    !c.turn ||
    c.bot.engine !== 'codex' ||
    !tools ||
    c.bridge?.current !== tools ||
    tools.proposal
  )
    return false
  const turn = c.turn
  try {
    await c.rpc('turn/steer', {
      threadId: c.id,
      expectedTurnId: c.turnId,
      input: [{ type: 'text', text: '主人刚刚补充了本轮要求，优先遵守。保留原卡片输出格式。\n' + text }],
    })
    return c.turn === turn && !tools.proposal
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
function captureStderr(child, engine) {
  let text = ''
  let invalidModel = false
  createInterface({ input: child.stderr, crlfDelay: Infinity }).on('line', (line) => {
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
    this.signature = signature(bot)
    this.id = session.providerId || null
    this.cwd = cwd || join(workDir, 'sessions', createHash('sha256').update(bot.id).digest('hex').slice(0, 24))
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
    this.turnUsage = null
    this.turnKind = 'owner'
    const [program, ...pre] = binary
    const inheritTools = inheritToolsEnabled()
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
              ...(this.claudeMcpFile
                ? [...(inheritTools ? [] : ['--strict-mcp-config']), '--mcp-config', this.claudeMcpFile]
                : []),
              ...modelArgs,
              ...(this.id ? ['--resume', this.id] : ['--session-id', randomUUID()]),
            ]
          : [
              'app-server',
              '--stdio',
              ...(inheritTools ? [] : ['--disable', 'apps', '--disable', 'plugins']),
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
        return
      }
      if (this.turn) this.answer += agyTextDelta(p)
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
      if (p.error) pending?.reject(Error(p.error.message))
      else pending?.resolve(p.result)
      return
    }
    const { threadId, turnId, item, turn, tokenUsage } = p.params || {}
    if (!this.turn || threadId !== this.id) return
    if (this.turnId && (turnId || turn?.id) && this.turnId !== (turnId || turn.id)) return
    if (p.method === 'thread/tokenUsage/updated' && tokenUsage?.last) {
      const last = tokenUsage.last
      this.turnUsage = {
        input: Number(last.inputTokens || 0),
        output: Number(last.outputTokens || 0),
        thinking: Number(last.reasoningOutputTokens || 0),
        cacheRead: Number(last.cachedInputTokens || 0),
        total: Number(last.totalTokens || 0),
      }
    }
    if (p.method === 'item/completed' && item?.type === 'agentMessage' && item.phase !== 'commentary')
      this.answer = item.text
    if (p.method === 'turn/completed') {
      if (turn?.status !== 'completed') throw Error(turn?.error?.message || 'Codex 会话被中断')
      const u = turn?.usage || this.turnUsage || {}
      const input = Number(u.input || u.inputTokens || u.input_tokens || 0)
      const output = Number(u.output || u.outputTokens || u.output_tokens || 0)
      const thinking = Number(u.thinking || u.reasoningOutputTokens || 0)
      const cacheRead = Number(u.cacheRead || u.cachedInputTokens || 0)
      const total = Number(u.total || u.totalTokens || u.total_tokens || input + output)
      const curr = { input, output, thinking, cacheRead, total }
      this.lastSessionUsage = { providerId: this.id, ...curr }
      this.lastContextTokens = input + cacheRead
      recordUsage(this.bot, curr, this.turnKind)
      this.turnUsage = null
      this.turn.resolve(this.answer)
    }
  }
  async initCodexModel() {
    await this.rpc('initialize', {
      clientInfo: { name: 'openlife', title: 'OpenLife', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    })
    this.write({ method: 'initialized' })
    return selectEngineModel(this.bot, { rpc: this.rpc.bind(this) })
  }
  async init() {
    if (this.initialized || this.bot.engine === 'claude' || this.bot.engine === 'antigravity') return
    const model = await this.initCodexModel()
    const args = {
      cwd: this.cwd,
      approvalPolicy: 'never',
      sandbox: 'danger-full-access',
      model,
    }
    const start = this.id
      ? await this.rpc('thread/resume', { ...args, threadId: this.id, excludeTurns: true })
      : await this.rpc('thread/start', { ...args, ephemeral: false })
    check(start.thread?.id && (!this.id || this.id === start.thread.id), 'Codex 会话编号不匹配')
    this.id = start.thread.id
    this.initialized = true
  }
  async send(prompt, photo, signal, tools, { kind = 'owner' } = {}) {
    check(!this.busy, '该助手正在处理其他请求')
    check(!signal?.aborted, '已取消')
    if (this.bridge) this.bridge.current = tools || null
    this.turnKind = kind || 'owner'
    this.busy = true
    clearTimeout(this.idle)
    const cancel = () => this.close('已取消', { force: true })
    signal?.addEventListener('abort', cancel, { once: true })
    const timeout = setTimeout(() => this.close('等待响应超时，请重试', { force: true }), tools ? 660000 : 180000)
    let tempPhoto = ''
    try {
      await this.init()
      check(!signal?.aborted && !this.closed, '会话已中断')
      this.answer = ''
      this.turnId = null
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
        this.rpc('turn/start', { threadId: this.id, input }).then(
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
    this.bridge?.close()
    cleanupAgyConfig(this.agyConfig)
    cleanupFile(this.claudeMcpFile)
    clearTimeout(this.idle)
    if (pool.get(this.bot.id) === this) pool.delete(this.bot.id)
    const error = Error(
      safeMessage(this.bridge ? String(message).replaceAll(this.bridge.token, '[隐藏]') : message),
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

export async function converse(bot, binary, env, prompt, signal, photo, session, tools, { kind = 'owner' } = {}) {
  check(binary, '请安装并登录 ' + bot.engine)
  let worker = pool.get(bot.id)
  if (worker && (worker.signature !== signature(bot) || worker.id !== (session.providerId || null))) {
    worker.close('会话配置已变更', { force: true })
    worker = null
  }
  if (!worker) {
    const modelArgs = await cliModelArgs(bot, { binary, env, signal, appServer: true })
    const baseDefs = await getBaseDefinitions()
    const bridge = await startBridge(baseDefs.length ? baseDefs : tools?.definitions || [])
    try {
      worker = new Conversation(bot, binary, env, session, bridge, { modelArgs })
    } catch (e) {
      bridge?.close()
      throw e
    }
    pool.set(bot.id, worker)
  }
  try {
    const answer = await worker.send(prompt, photo, signal, tools, { kind })
    session.providerId = worker.id
    if (worker.lastSessionUsage) session.lastUsage = worker.lastSessionUsage
    if (typeof worker.lastContextTokens === 'number') session.contextTokens = worker.lastContextTokens
    return answer
  } catch (error) {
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

export async function cliModelArgs(bot, { binary, env, cwd, signal, appServer = false } = {}) {
  check(!signal?.aborted, '已取消')
  if (bot.engine !== 'codex') {
    // A shared lookup can outlive a cancelled turn and its temporary directory.
    const model = await selectEngineModel(bot, { binary, env, cwd: workDir, signal })
    return model ? ['--model', model] : []
  }
  // Resident and coder sessions use their own app-server RPC after startup.
  if (appServer || !String(bot.model ?? '').trim()) return []
  // codex exec has no model/list RPC. Query the same account without opening a thread.
  check(binary, '请安装并登录 Codex')
  const probe = new Conversation(bot, binary, env, {}, null, { cwd })
  const exited = new Promise((resolve) => probe.child.once('close', resolve))
  const cancel = () => probe.close('已取消', { force: true })
  signal?.addEventListener('abort', cancel, { once: true })
  const timeout = setTimeout(() => probe.close('读取 Codex 模型列表超时', { force: true }), 30000)
  try {
    return ['--model', await probe.initCodexModel()]
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', cancel)
    probe.close()
    // Windows keeps the stateless working directory locked until the child exits.
    await exited
  }
}

// Stateless, truly read-only one-shot execution for background reviews / checks.
// Never touches the resident pool, never writes MCP config, never mutates sessions.
export async function runStateless(bot, prompt, signal, { kind = 'review', binary, env } = {}) {
  check(!signal?.aborted, '已取消')
  let resolvedBinary = binary
  let resolvedEnv = env ? { ...env } : null
  const envFromRuntime = !resolvedEnv
  if (!resolvedBinary || !resolvedEnv) {
    const { engineRuntime } = await import('./engines.mjs')
    const runtime = engineRuntime(bot.engine, { stateless: true })
    resolvedBinary ||= runtime.binary
    resolvedEnv ||= runtime.env
  }
  if (bot.engine === 'codex' && !envFromRuntime && !resolvedEnv.CODEX_HOME) {
    const { prepareStatelessCodexHome } = await import('./engines.mjs')
    resolvedEnv.CODEX_HOME = prepareStatelessCodexHome()
  }
  check(resolvedBinary, '请安装并登录 ' + bot.engine)
  const [program, ...pre] = resolvedBinary
  const tempCwd = mkdtempSync(join(tmpdir(), 'openlife-stateless-'))
  let child = null
  let closed = false
  const wait = deferred()

  const finish = (err) => {
    if (closed) return
    closed = true
    wait.reject(Error(safeMessage(cleanEngineError(bot.engine, err))))
    try {
      child?.stdin?.end()
    } catch {}
    killProcess(child)
  }
  const cancel = () => finish('已取消')
  signal?.addEventListener('abort', cancel, { once: true })
  const timeout = setTimeout(() => finish('后台复查超时，请稍后重试'), 180000)

  try {
    const modelArgs = await Promise.race([
      cliModelArgs(bot, { binary: resolvedBinary, env: resolvedEnv, cwd: tempCwd, signal }),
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
        answer += agyTextDelta(packet)
        if (packet.event === 'result') {
          const res = packet.result || {}
          if (res.status !== 'SUCCESS') return finish(res.error || 'Antigravity 复查失败')
          const u = res.usage || {}
          recordUsage(
            bot,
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
          recordUsage(bot, extractClaudeUsage(packet.usage), kind)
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
      'model_reasoning_effort="low"',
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
      if (parsed.usage) recordUsage(bot, parsed.usage, kind)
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
export async function runWorktreeCoder(bot, binary, env, prompt, { cwd, signal, tools } = {}) {
  check(binary, '请安装并登录 ' + bot.engine)
  check(cwd, '缺少隔离工作区目录')
  check(!signal?.aborted, '已取消')
  const modelArgs = await cliModelArgs(bot, { binary, env, signal, appServer: true })
  check(!signal?.aborted, '已取消')
  const bridge = tools ? await startBridge(tools.definitions) : null
  if (bridge) {
    bridge.current = tools
    env.OPENLIFE_TOOL_TOKEN = bridge.token
  }
  const [program, ...pre] = binary
  let child,
    agyCfg = null,
    claudeMcpFile = null,
    closed = false
  const pending = new Map()
  const wait = deferred()
  let serial = 0,
    answer = '',
    threadId = '',
    turnUsage = null

  const finish = (err) => {
    if (closed) return
    closed = true
    if (bridge) {
      bridge.current = null
      bridge.close()
    }
    const message = cleanEngineError(bot.engine, err)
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
  const timeout = setTimeout(() => finish('源码开发超时，请缩小改动范围后重试'), 480000)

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
        ...modelArgs,
      ]
      child = spawn(program, [...pre, ...args], { cwd, env, windowsHide: true })
      const stderr = captureStderr(child, bot.engine)
      createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => {
        if (closed || !line.trim()) return
        let packet
        try {
          packet = JSON.parse(line)
        } catch {
          return
        }
        answer += agyTextDelta(packet)
        if (packet.event === 'result') {
          const res = packet.result || {}
          if (res.status !== 'SUCCESS') return finish(res.error || 'Antigravity 开发失败')
          const u = res.usage || {}
          recordUsage(
            bot,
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
    const inheritTools = inheritToolsEnabled()
    if (bot.engine === 'claude') {
      // Place Claude MCP config outside the git worktree so inspectWorkspace never flags it.
      claudeMcpFile = bridge ? writeClaudeMcpConfig(workDir, bridge, 'claude-coder-mcp-' + randomUUID() + '.json') : null
      const args = [
        '-p',
        '--output-format',
        'json',
        '--no-session-persistence',
        '--permission-mode',
        'bypassPermissions',
        ...(claudeMcpFile
          ? [...(inheritTools ? [] : ['--strict-mcp-config']), '--mcp-config', claudeMcpFile]
          : []),
        ...modelArgs,
      ]
      child = spawn(program, [...pre, ...args], { cwd, env, windowsHide: true })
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
        if (code !== 0) return finish(stderr() || (packet ? claudeFailure(packet) : out) || 'Claude Code 开发失败')
        if (packet) {
          if (packet.is_error || (packet.subtype && packet.subtype !== 'success')) {
            return finish(claudeFailure(packet, 'Claude Code 开发失败'))
          }
          recordUsage(bot, extractClaudeUsage(packet.usage), 'coder')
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
      ...(inheritTools ? [] : ['--disable', 'apps', '--disable', 'plugins']),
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
    const stderr = captureStderr(child, bot.engine)
    child.on('error', (e) => finish(e.message))
    child.stdin.on('error', (e) => finish(e.message))
    child.on('close', () => finish(stderr() || 'Codex 开发进程已退出'))
    createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => {
      if (closed || !line.trim()) return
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
        if (p.error) req?.reject(Error(p.error.message))
        else req?.resolve(p.result)
        return
      }
      const { threadId: tid, item, turn, tokenUsage } = p.params || {}
      if (threadId && tid !== threadId) return
      if (p.method === 'thread/tokenUsage/updated' && tokenUsage?.last) {
        const last = tokenUsage.last
        turnUsage = {
          input: Number(last.inputTokens || 0),
          output: Number(last.outputTokens || 0),
          thinking: Number(last.reasoningOutputTokens || 0),
          cacheRead: Number(last.cachedInputTokens || 0),
          total: Number(last.totalTokens || 0),
        }
      }
      if (p.method === 'item/completed' && item?.type === 'agentMessage' && item.phase !== 'commentary')
        answer = item.text
      if (p.method === 'turn/completed') {
        if (turn?.status !== 'completed') return finish(turn?.error?.message || 'Codex 开发被中断')
        const u = turn?.usage || turnUsage || {}
        const input = Number(u.input || u.inputTokens || u.input_tokens || 0)
        const output = Number(u.output || u.outputTokens || u.output_tokens || 0)
        const thinking = Number(u.thinking || u.reasoningOutputTokens || 0)
        const cacheRead = Number(u.cacheRead || u.cachedInputTokens || 0)
        const total = Number(u.total || u.totalTokens || u.total_tokens || input + output)
        recordUsage(bot, { input, output, thinking, cacheRead, total }, 'coder')
        closed = true
        wait.resolve(answer.trim())
      }
    })

    await rpc('initialize', {
      clientInfo: { name: 'openlife-coder', title: 'OpenLife Coder', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    })
    write({ method: 'initialized' })
    const model = await selectEngineModel(bot, { rpc })
    const start = await rpc('thread/start', {
      cwd,
      ephemeral: true,
      approvalPolicy: 'never',
      sandbox: 'danger-full-access',
      model,
    })
    check(start.thread?.id, 'Codex 启动开发会话失败')
    threadId = start.thread.id
    await rpc('turn/start', { threadId, input: [{ type: 'text', text: prompt }] })
    return await wait.promise
  } finally {
    closed = true
    clearTimeout(timeout)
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
