import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer as createHttpServer } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'openlife-phase2-test-'))
process.env.OPENLIFE_DATA = dir
process.env.CODEX_HOME = join(dir, 'fake-codex')
mkdirSync(process.env.CODEX_HOME, { recursive: true })
writeFileSync(join(process.env.CODEX_HOME, 'config.toml'), 'model = "gpt-5"\n', 'utf8')

const { db, seed, get, put, all } = await import('../lib/store.mjs')
const { settings, manage, saveBot, dayKey } = await import('../lib/domain.mjs')
const { getSecret, setSecret, deleteSecret } = await import('../lib/secrets.mjs')
const { clearCodexModelCache } = await import('../lib/codex-model.mjs')
const {
  clearAgyModelCache,
  listEngineModels,
  validateEngineModel,
  cleanEngineError,
} = await import('../lib/engine-model.mjs')
const {
  DEFAULT_STEP_DOWN,
  LIMIT_COOLDOWN_MS,
  isLimitError,
  markEngineLimited,
  isEngineLimited,
  clearEngineLimits,
  applyQuotaLadder,
} = await import('../lib/ladder.mjs')
const {
  closeConversations,
  converse,
  runStateless,
  runWorktreeCoder,
} = await import('../lib/conversation.mjs')
const { refreshEngines, cachedQuotaUsedPercent, runAgent, runCoder } = await import('../lib/engines.mjs')
const {
  isLocalBaseUrl,
  isHelperApiReady,
  testHelperApi,
  summarizeProgressAsync,
  routeRequestFast,
} = await import('../lib/helper-api.mjs')
const {
  deterministicFastReply,
  dispatchAsyncDevelop,
  stopCard,
  getLiveProgress,
  onLiveProgress,
} = await import('../lib/agent.mjs')
const { createTools } = await import('../lib/tools.mjs')

// Mock CLI supporting Codex app-server/exec, Claude stream-json/json, and Antigravity models/stream-json
const mockCliPath = join(dir, 'phase2-mock-cli.mjs')
writeFileSync(
  mockCliPath,
  `import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const [engine, logFile, mode, ...args] = process.argv.slice(2)
const send = (obj) => console.log(JSON.stringify(obj))
const record = (entry) => {
  if (logFile && logFile !== '-') appendFileSync(logFile, JSON.stringify(entry) + '\\n')
}

const modelArg = args.includes('--model') ? args[args.indexOf('--model') + 1] : ''
const effortArg = args.includes('--effort') ? args[args.indexOf('--effort') + 1] : ''
record({ kind: 'spawn', engine, mode, args, modelArg, effortArg })

if (engine === 'codex' && args[0] === 'app-server') {
  let threadModel = ''
  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue
    const { id, method, params } = JSON.parse(line)
    if (method === 'initialize') {
      send({ id, result: {} })
    } else if (method === 'model/list') {
      record({ kind: 'codex-model-list' })
      if (mode === 'offline') {
        send({ id, error: { code: -32000, message: 'network unavailable' } })
      } else {
        send({
          id,
          result: {
            data: [
              { model: 'gpt-6.2-sol', displayName: 'GPT-6.2 Sol', isDefault: true },
              { model: 'gpt-6.3-astra', displayName: 'GPT-6.3 Astra' },
            ],
          },
        })
      }
    } else if (method === 'thread/start' || method === 'thread/resume') {
      threadModel = params?.model || ''
      record({ kind: 'codex-thread', model: threadModel })
      send({ id, result: { thread: { id: 'thr-p2' } } })
    } else if (method === 'turn/start') {
      record({ kind: 'codex-turn', model: threadModel, effort: params?.effort || '' })
      const turn = { id: 'turn-' + Math.random().toString(36).slice(2, 6), status: 'completed' }
      send({ id, result: { turn } })
      if (mode === 'limit-error') {
        send({
          method: 'turn/completed',
          params: {
            threadId: 'thr-p2',
            turn: { id: turn.id, status: 'failed', error: { message: 'HTTP 429 Too Many Requests: 5-hour limit reached' } },
          },
        })
      } else if (mode === 'empty-text') {
        send({ method: 'item/completed', params: { threadId: 'thr-p2', item: { type: 'agentMessage', text: '' } } })
        send({ method: 'turn/completed', params: { threadId: 'thr-p2', turn } })
      } else {
        send({
          method: 'item/completed',
          params: {
            threadId: 'thr-p2',
            item: { type: 'agentMessage', text: JSON.stringify({ model: threadModel, effort: params?.effort || '' }) },
          },
        })
        send({ method: 'turn/completed', params: { threadId: 'thr-p2', turn } })
      }
    }
  }
} else if (engine === 'codex') {
  for await (const _ of createInterface({ input: process.stdin })) {}
  send({ type: 'item.completed', item: { type: 'agent_message', text: modelArg || 'codex-default' } })
} else if (engine === 'claude') {
  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue
    if (mode === 'limit-error') {
      send({ type: 'result', session_id: 'claude-p2', is_error: true, result: 'You have hit your usage limit (HTTP 429)' })
      process.exitCode = 1
      break
    }
    const text = mode === 'empty-text' ? '' : JSON.stringify({ model: modelArg, effort: effortArg })
    send({ type: 'result', session_id: 'claude-p2', subtype: 'success', result: text })
    if (!args.includes('--input-format')) break
  }
  process.stdin.destroy()
} else if (engine === 'antigravity') {
  if (args[0] === 'models') {
    record({ kind: 'agy-models-probe' })
    if (mode === 'offline') {
      console.error('connection refused')
      process.exitCode = 1
    } else {
      console.log('ID\\tName')
      console.log('gemini-4-neon-high\\tGemini Neon (High)')
      console.log('claude-opus-5-5-medium\\tClaude Opus 5.5 (Medium)')
    }
  } else {
    for await (const line of createInterface({ input: process.stdin })) {
      if (!line.trim()) continue
      send({
        event: 'result',
        result: {
          conversation_id: 'agy-p2',
          status: 'SUCCESS',
          response: JSON.stringify({ model: modelArg, effort: effortArg }),
        },
      })
    }
  }
}
`,
  'utf8',
)

const mockBin = (engine, logName, mode = 'ok') => [
  process.execPath,
  mockCliPath,
  engine,
  join(dir, logName + '.jsonl'),
  mode,
]
const readLog = (logName) => {
  const path = join(dir, logName + '.jsonl')
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createNetServer()
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close(() => resolve(port))
    })
    srv.on('error', reject)
  })
}

async function startMockOpenAiServer(handler) {
  const requests = []
  const srv = createHttpServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    let json = null
    try {
      json = body ? JSON.parse(body) : null
    } catch {}
    const entry = { method: req.method, url: req.url, headers: req.headers, body: json }
    requests.push(entry)
    await handler(entry, res)
  })
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve))
  const { port } = srv.address()
  return {
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () => new Promise((resolve) => srv.close(() => resolve())),
  }
}

after(() => {
  closeConversations()
  clearCodexModelCache()
  clearAgyModelCache()
  clearEngineLimits()
  deleteSecret('helperApiKey')
  db.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

test('1. Model listing, save-time validation/normalization, and zero runtime probes', async () => {
  seed('codex')
  clearCodexModelCache()
  clearAgyModelCache()

  // Claude returns preset list without spawning any subprocess
  const claudeList = await listEngineModels('claude')
  assert.equal(claudeList.source, 'preset')
  assert.deepEqual(
    claudeList.models.map((m) => m.id),
    ['sonnet', 'opus', 'haiku'],
  )
  assert.equal((await validateEngineModel('claude', '  ')).ok, true)
  assert.equal((await validateEngineModel('claude', 'opus')).model, 'opus')
  const badClaude = await validateEngineModel('claude', '--bad model')
  assert.equal(badClaude.ok, false)
  assert.match(badClaude.error, /Claude 模型 ID/)

  // Codex live listing + cache + refresh + displayName normalization + unsupported rejection
  const codexCtx = { binary: mockBin('codex', 'codex-list'), env: { ...process.env }, cwd: dir }
  const firstCodex = await listEngineModels('codex', codexCtx)
  assert.equal(firstCodex.source, 'live')
  assert.deepEqual(
    firstCodex.models.map((m) => m.id),
    ['gpt-6.2-sol', 'gpt-6.3-astra'],
  )
  assert.equal(readLog('codex-list').filter((e) => e.kind === 'codex-model-list').length, 1)

  // Cached hit does not spawn a second probe
  const secondCodex = await listEngineModels('codex', codexCtx)
  assert.equal(secondCodex.models.length, 2)
  assert.equal(readLog('codex-list').filter((e) => e.kind === 'codex-model-list').length, 1)

  // refresh: true busts cache
  await listEngineModels('codex', { ...codexCtx, refresh: true })
  assert.equal(readLog('codex-list').filter((e) => e.kind === 'codex-model-list').length, 2)

  // validateEngineModel normalizes display name -> canonical ID and rejects invalid models
  const okCodex = await validateEngineModel('codex', 'GPT-6.3 Astra', codexCtx)
  assert.equal(okCodex.ok, true)
  assert.equal(okCodex.model, 'gpt-6.3-astra')

  const badCodex = await validateEngineModel('codex', 'gpt-nonexistent', codexCtx)
  assert.equal(badCodex.ok, false)
  assert.match(badCodex.error, /不支持模型.*gpt-nonexistent.*gpt-6\.2-sol/)
  assert.equal(badCodex.models.length, 2)

  // Offline codex degrades gracefully with warning instead of blocking config
  const offlineCodex = await validateEngineModel('codex', 'custom-offline-model', {
    binary: mockBin('codex', 'codex-offline', 'offline'),
    env: { ...process.env, CODEX_HOME: join(dir, 'offline-codex') },
    cwd: dir,
  })
  assert.equal(offlineCodex.ok, true)
  assert.equal(offlineCodex.model, 'custom-offline-model')
  assert.match(offlineCodex.warning, /暂未能在线校验/)

  // Antigravity live listing + displayName normalization + unsupported rejection
  const agyCtx = { binary: mockBin('antigravity', 'agy-list'), env: { ...process.env }, cwd: dir }
  const agyList = await listEngineModels('antigravity', agyCtx)
  assert.equal(agyList.source, 'live')
  assert.equal(agyList.models[0].id, 'gemini-4-neon-high')
  const okAgy = await validateEngineModel('antigravity', 'Gemini Neon High', agyCtx)
  assert.equal(okAgy.ok, true)
  assert.equal(okAgy.model, 'gemini-4-neon-high')
  const badAgy = await validateEngineModel('antigravity', 'unknown-agy', agyCtx)
  assert.equal(badAgy.ok, false)
  assert.match(badAgy.error, /不支持模型.*unknown-agy/)

  // Runtime hot paths perform ZERO model/list or `agy models` probes
  clearCodexModelCache()
  clearAgyModelCache()
  refreshEngines(() => ({
    codex: mockBin('codex', 'runtime-zero-codex'),
    antigravity: mockBin('antigravity', 'runtime-zero-agy'),
  }))
  const codexBot = { id: 'p2-rt-codex', engine: 'codex', model: 'gpt-6.3-astra', effort: 'high' }
  const agyBot = { id: 'p2-rt-agy', engine: 'antigravity', model: 'gemini-4-neon-high', effort: 'medium' }

  try {
    const c1 = JSON.parse(await runAgent(codexBot, 'hello', null, null, {}))
    assert.equal(c1.model, 'gpt-6.3-astra')
    await runAgent(codexBot, 'stateless', null, null, null, null, { stateless: true })
    await runCoder(codexBot, 'code', { cwd: dir })

    const a1 = JSON.parse(await runAgent(agyBot, 'hello', null, null, {}))
    assert.equal(a1.model, 'gemini-4-neon-high')
    await runAgent(agyBot, 'stateless', null, null, null, null, { stateless: true })
    await runCoder(agyBot, 'code', { cwd: dir })
  } finally {
    closeConversations()
  }

  assert.equal(readLog('runtime-zero-codex').filter((e) => e.kind === 'codex-model-list').length, 0)
  assert.equal(readLog('runtime-zero-agy').filter((e) => e.kind === 'agy-models-probe').length, 0)

  // Runtime model errors are cleaned nicely for Codex & Claude
  assert.match(
    cleanEngineError('codex', 'unsupported model: gpt-legacy'),
    /Codex 拒绝了当前配置的模型.*重新选择/,
  )
  assert.match(
    cleanEngineError('claude', "There's an issue with the selected model (claude-ghost)"),
    /Claude 拒绝了当前配置的模型.*重新选择/,
  )
})

test('2. Quota Auto Step-Down Ladder (85%/95%, reactive cooldown, autoStepDown toggle, conversation integration)', async () => {
  clearEngineLimits()
  assert.deepEqual(DEFAULT_STEP_DOWN, [85, 95])
  assert.equal(LIMIT_COOLDOWN_MS, 3600_000)

  // isLimitError detection across engines & languages
  for (const msg of [
    'HTTP 429 Too Many Requests',
    'error: 529 overloaded_error',
    'You have hit your 5-hour limit',
    'rate_limit_exceeded on codex',
    'rate_limit_error from claude',
    'usage_limit_reached',
    'quota exceeded for current plan',
    '当前账号配额已用尽，请稍后再试',
    '触发限流，请稍后重试',
  ]) {
    assert.equal(isLimitError(msg), true, 'expected limit error: ' + msg)
  }
  for (const msg of ['', 'ENOENT: file not found', 'SyntaxError: unexpected token', '模型名称格式有误']) {
    assert.equal(isLimitError(msg), false, 'unexpected limit match: ' + msg)
  }

  // Unit ladder behavior
  assert.equal(
    applyQuotaLadder({ engine: 'codex', model: 'gpt-6.3', effort: 'high', quotaPercent: 80 }).steppedDown,
    false,
  )
  const step85 = applyQuotaLadder({ engine: 'codex', model: 'gpt-6.3', effort: 'high', quotaPercent: 85 })
  assert.equal(step85.steppedDown, true)
  assert.equal(step85.level, 85)
  assert.equal(step85.effort, 'medium')
  assert.equal(step85.model, 'gpt-6.3')

  const step95Claude = applyQuotaLadder({ engine: 'claude', model: 'opus', effort: 'high', quotaPercent: 95 })
  assert.equal(step95Claude.steppedDown, true)
  assert.equal(step95Claude.level, 95)
  assert.equal(step95Claude.effort, 'low')
  assert.equal(step95Claude.model, 'sonnet')

  const step95Sonnet = applyQuotaLadder({ engine: 'claude', model: 'sonnet', effort: 'medium', quotaPercent: 96 })
  assert.equal(step95Sonnet.model, 'haiku')
  assert.equal(step95Sonnet.effort, 'low')

  // autoStepDown: false disables both percentage and reactive step-down
  markEngineLimited('claude', 'opus', { ttlMs: 60_000, now: 1000 })
  assert.equal(isEngineLimited('claude', 'opus', { now: 2000 }), true)
  assert.equal(isEngineLimited('claude', 'opus', { now: 62_000 }), false)

  markEngineLimited('claude', 'opus', { ttlMs: 60_000, now: 1000 })
  const disabled = applyQuotaLadder({
    engine: 'claude',
    model: 'opus',
    effort: 'high',
    quotaPercent: 99,
    autoStepDown: false,
    now: 2000,
  })
  assert.equal(disabled.steppedDown, false)
  assert.equal(disabled.model, 'opus')
  assert.equal(disabled.effort, 'high')
  clearEngineLimits()

  // cachedQuotaUsedPercent non-blocking calculation
  assert.equal(
    cachedQuotaUsedPercent('codex', {
      items: [
        { remaining: 12, expired: false }, // 88% used
        { remaining: 5, expired: true }, // expired -> 0% used
      ],
    }),
    88,
  )
  assert.equal(
    cachedQuotaUsedPercent('antigravity', {
      fetchedAt: Date.now(),
      items: [
        { remaining: 40 }, // 60% used
        { remaining: 4 }, // 96% used
      ],
    }),
    96,
  )
  assert.equal(cachedQuotaUsedPercent('claude'), null)

  // Integration with Conversation (converse) & settings.autoStepDown
  assert.equal(settings().autoStepDown, true)
  const codexBot = { id: 'p2-ladder-codex', engine: 'codex', model: 'gpt-6.3-astra', effort: 'high' }
  const claudeBot = { id: 'p2-ladder-claude', engine: 'claude', model: 'opus', effort: 'high' }
  const codexEnv = { ...process.env }
  const claudeEnv = { ...process.env }

  const progressEvents = []
  const codexSession = {}
  try {
    // 88% quota -> Codex steps effort high -> medium on turn/start and emits status notice
    const r88 = JSON.parse(
      await converse(codexBot, mockBin('codex', 'ladder-codex'), codexEnv, 'hi', null, '', codexSession, null, {
        quotaPercent: 88,
        onProgress: (evt) => progressEvents.push(evt),
      }),
    )
    assert.equal(r88.effort, 'medium')
    assert.ok(progressEvents.some((e) => e.stage === 'status' && e.label.includes('88%')))

    // Disable autoStepDown in settings -> same bot at 98% keeps effort: 'high' without respawning app-server
    manage('settings', { autoStepDown: false })
    assert.equal(settings().autoStepDown, false)
    const rOff = JSON.parse(
      await converse(codexBot, mockBin('codex', 'ladder-codex'), codexEnv, 'hi2', null, '', codexSession, null, {
        quotaPercent: 98,
      }),
    )
    assert.equal(rOff.effort, 'high')
    // Only 1 codex app-server spawn for both turns (per-turn effort via turn/start)
    assert.equal(readLog('ladder-codex').filter((e) => e.kind === 'spawn').length, 1)

    // Re-enable autoStepDown -> Claude at 96% steps opus -> sonnet and effort -> low
    manage('settings', { autoStepDown: true })
    const claudeRes = JSON.parse(
      await converse(claudeBot, mockBin('claude', 'ladder-claude'), claudeEnv, 'hi', null, '', {}, null, {
        quotaPercent: 96,
      }),
    )
    assert.equal(claudeRes.model, 'sonnet')
    assert.equal(claudeRes.effort, 'low')

    // Reactive limit marking when turn fails with 429
    clearEngineLimits()
    await assert.rejects(
      converse(codexBot, mockBin('codex', 'ladder-limit', 'limit-error'), codexEnv, 'boom', null, '', {}, null, {
        quotaPercent: 10,
      }),
      /429/,
    )
    assert.equal(isEngineLimited('codex', 'gpt-6.3-astra'), true)
    // Subsequent turn steps down to 'low' even when quotaPercent is 10%
    const reactiveRes = JSON.parse(
      await converse(codexBot, mockBin('codex', 'ladder-reactive'), codexEnv, 'after', null, '', {}, null, {
        quotaPercent: 10,
      }),
    )
    assert.equal(reactiveRes.effort, 'low')
  } finally {
    closeConversations()
    clearEngineLimits()
  }
})

test('3. Helper API secret hygiene, Ollama no-key support, testHelperApi, summarizeProgressAsync, and routeRequestFast', async () => {
  deleteSecret('helperApiKey')
  manage('settings', { helperApi: { enabled: false, baseUrl: '', model: '', clearApiKey: true } })
  assert.equal(isHelperApiReady(), false)
  assert.equal(await summarizeProgressAsync({ stage: 'tool', label: 'bash', detail: 'npm run build' }), null)
  assert.equal(await routeRequestFast('帮我写代码', [{ id: 'assistant', name: 'chef' }]), null)

  // Local Ollama URL works with empty apiKey; remote URL requires apiKey
  assert.equal(isLocalBaseUrl('http://127.0.0.1:11434/v1'), true)
  assert.equal(isLocalBaseUrl('http://localhost:11434/v1/'), true)
  assert.equal(isLocalBaseUrl('https://api.deepseek.com/v1'), false)

  manage('settings', {
    helperApi: { enabled: true, baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  })
  assert.equal(isHelperApiReady(), false)

  // Secret saved ONLY in secrets.json, NEVER in SQLite or settings()
  const secretKey = 'sk-openlife-phase2-topsecret-987654321'
  const savedSettings = manage('settings', {
    helperApi: {
      enabled: true,
      baseUrl: 'https://api.deepseek.com/v1/',
      model: 'deepseek-chat',
      apiKey: secretKey,
    },
  })
  assert.equal(savedSettings.helperApi.baseUrl, 'https://api.deepseek.com/v1')
  assert.equal(savedSettings.helperApi.hasApiKey, true)
  assert.equal('apiKey' in savedSettings.helperApi, false)
  const rawDbRow = get('settings', 'main')
  assert.equal('apiKey' in (rawDbRow.helperApi || {}), false)
  assert.equal(JSON.stringify(rawDbRow).includes(secretKey), false)
  assert.equal(getSecret('helperApiKey'), secretKey)
  assert.equal(isHelperApiReady(), true)

  // Blank apiKey preserves existing secret; clearApiKey: true removes it
  manage('settings', { helperApi: { enabled: true, apiKey: '' } })
  assert.equal(getSecret('helperApiKey'), secretKey)
  assert.equal(settings().helperApi.hasApiKey, true)

  manage('settings', { helperApi: { clearApiKey: true } })
  assert.equal(getSecret('helperApiKey'), undefined)
  assert.equal(settings().helperApi.hasApiKey, false)

  // Spin up local mock OpenAI-compatible server (Ollama-style no-key + DeepSeek-style auth/error/think)
  let serverMode = 'ok'
  const mockApi = await startMockOpenAiServer(async (req, res) => {
    if (serverMode === 'error-echo-secret') {
      res.writeHead(401, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ error: { message: 'Invalid key ' + secretKey } }))
    }
    if (serverMode === 'bad-json') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ choices: [{ message: { content: 'not json at all' } }] }))
    }
    const sys = req.body?.messages?.[0]?.content || ''
    res.writeHead(200, { 'Content-Type': 'application/json' })
    if (sys.includes('分诊器')) {
      return res.end(
        JSON.stringify({
          model: req.body?.model,
          choices: [{ message: { content: '<think>routing</think>{"botId":"coder-bot","reason":"前端源码开发"}' } }],
        }),
      )
    }
    if (sys.includes('进度短语')) {
      return res.end(
        JSON.stringify({
          model: req.body?.model,
          choices: [{ message: { content: '<think>ok</think>正在构建前端页面资源' } }],
        }),
      )
    }
    return res.end(
      JSON.stringify({
        model: req.body?.model || 'qwen3:8b',
        choices: [{ message: { content: 'OK' } }],
      }),
    )
  })

  try {
    // Local Ollama-style: enabled without apiKey works!
    manage('settings', { helperApi: { enabled: true, baseUrl: mockApi.url, model: 'qwen3:8b', clearApiKey: true } })
    assert.equal(isHelperApiReady(), true)

    const ping = await testHelperApi({ baseUrl: mockApi.url, model: 'qwen3:8b' })
    assert.equal(ping.ok, true)
    assert.equal(ping.model, 'qwen3:8b')
    assert.equal(ping.reply, 'OK')
    assert.equal(typeof ping.latencyMs, 'number')
    assert.equal(mockApi.requests.at(-1).headers.authorization, undefined)

    // Secret redaction on error response
    serverMode = 'error-echo-secret'
    const failPing = await testHelperApi({ baseUrl: mockApi.url, apiKey: secretKey, model: 'deepseek-chat' })
    assert.equal(failPing.ok, false)
    assert.equal(failPing.error.includes(secretKey), false)
    assert.match(failPing.error, /HTTP 401/)
    serverMode = 'ok'

    // summarizeProgressAsync skips clean Chinese label, translates noisy shell command, and caches
    const reqCountBefore = mockApi.requests.length
    const skipped = await summarizeProgressAsync({ stage: 'thinking', label: '正在思考…', detail: '' })
    assert.equal(skipped, null)
    assert.equal(mockApi.requests.length, reqCountBefore)

    const translated = await summarizeProgressAsync({
      stage: 'coding',
      tool: 'bash',
      label: '正在执行命令',
      detail: 'npm run build && esbuild web/app.jsx',
    })
    assert.equal(translated, '正在构建前端页面资源')
    assert.ok(translated.length <= 24)
    const reqCountAfter = mockApi.requests.length
    assert.equal(reqCountAfter, reqCountBefore + 1)

    // Second identical call hits cache
    const cachedSummary = await summarizeProgressAsync({
      stage: 'coding',
      tool: 'bash',
      label: '正在执行命令',
      detail: 'npm run build && esbuild web/app.jsx',
    })
    assert.equal(cachedSummary, '正在构建前端页面资源')
    assert.equal(mockApi.requests.length, reqCountAfter)

    // routeRequestFast parses JSON (stripping <think>) and validates candidate botId
    const bots = [
      { id: 'assistant', name: 'chef', role: '总管', paused: false },
      { id: 'coder-bot', name: '代码搭档', role: '前后端源码开发', paused: false },
    ]
    const routed = await routeRequestFast('帮我改一下侧栏样式', bots)
    assert.deepEqual(routed, { botId: 'coder-bot', reason: '前端源码开发' })

    // Paused bot or invalid JSON returns null gracefully
    assert.equal(
      await routeRequestFast('帮我改一下侧栏样式', [{ id: 'assistant', name: 'chef', paused: false }]),
      null,
    )
    serverMode = 'bad-json'
    assert.equal(await routeRequestFast('测试乱码响应', bots), null)
  } finally {
    await mockApi.close()
    manage('settings', { helperApi: { enabled: false, baseUrl: '', model: '', clearApiKey: true } })
  }
})

test('4. Async openlife_self(develop) runs non-blocking, streams progress, supports stopCard, and completes to open app_edit card', async () => {
  const bot = get('bots', 'assistant')
  assert.ok(bot)
  const parentCard = put('cards', {
    bot: bot.id,
    type: 'ask',
    state: 'running',
    trigger: 'owner',
    request: '帮我给顶栏加个小圆点',
    title: '正在处理',
    route: [bot.id],
    files: [],
    photo: '',
  })

  // 4a. openlife_self(op: 'develop') returns IMMEDIATELY while background coder is still running
  let releaseCoder
  const coderGate = new Promise((resolve) => {
    releaseCoder = resolve
  })
  let bgPromise = null
  const seenEvents = []
  const unsub = onLiveProgress((evt) => seenEvents.push(evt))

  try {
    const tools = createTools(bot, parentCard, null, {
      onAsyncDevelop: (params) => {
        const res = dispatchAsyncDevelop(bot, parentCard, {
          ...params,
          _developFn: async (_card, _bot, _task, signal, _surface, { onProgress }) => {
            onProgress?.({ stage: 'coding', label: '正在隔离工作区修改源码…', detail: 'web/navigation.jsx' })
            await coderGate
            if (signal.aborted) throw new Error('已取消')
            return {
              type: 'app_edit',
              title: '顶栏新增状态圆点',
              body: '已更新顶栏组件并通过构建检查。',
              action: {
                key: 'k-async-1',
                files: { 'navigation.jsx': '// mock' },
                diffs: [{ file: 'navigation.jsx', path: 'web/navigation.jsx', status: 'modified', diff: '+dot' }],
                frontend: true,
                backend: false,
              },
            }
          },
        })
        bgPromise = res.promise
        return res
      },
    })

    const t0 = Date.now()
    const toolRes = await tools.call('openlife_self', {
      op: 'develop',
      surface: 'ui',
      task: '给顶栏加一个状态圆点',
      title: '顶栏状态圆点',
    })
    assert.ok(Date.now() - t0 < 500, 'openlife_self(develop) must return immediately without awaiting coder')
    assert.equal(toolRes.ok, true)
    assert.equal(toolRes.async, true)
    assert.ok(toolRes.cardId)
    assert.equal(tools.asyncCodingCards.length, 1)
    assert.equal(tools.asyncCodingCards[0].cardId, toolRes.cardId)

    // Verify background card is running and streaming live progress
    const runningCard = get('cards', toolRes.cardId)
    assert.equal(runningCard.type, 'app_edit')
    assert.equal(runningCard.state, 'running')
    assert.equal(runningCard.asyncCoding, true)
    assert.equal(runningCard.parent, parentCard.id)
    await new Promise((r) => setTimeout(r, 20))
    const live = getLiveProgress(toolRes.cardId)
    assert.ok(live)
    assert.equal(live.stage, 'coding')
    assert.ok(seenEvents.some((e) => e.type === 'progress' && e.cardId === toolRes.cardId))

    // Complete background coding -> updates in-place to open app_edit approval card & clears live progress
    releaseCoder()
    await bgPromise
    const doneCard = get('cards', toolRes.cardId)
    assert.equal(doneCard.type, 'app_edit')
    assert.equal(doneCard.state, 'open')
    assert.equal(doneCard.title, '顶栏状态圆点')
    assert.equal(doneCard.action?.key, 'k-async-1')
    assert.equal(doneCard.action?.diffs?.length, 1)
    assert.equal(getLiveProgress(toolRes.cardId), null)

    // 4b. stopCard cancels an active async coding card cleanly and aborts its AbortController
    let aborted = false
    const cancelDispatch = dispatchAsyncDevelop(bot, parentCard, {
      task: '一个长时间编译任务',
      surface: 'full',
      _developFn: async (_card, _bot, _task, signal) => {
        await new Promise((resolve) => {
          signal.addEventListener(
            'abort',
            () => {
              aborted = true
              resolve()
            },
            { once: true },
          )
        })
        throw new Error('已取消')
      },
    })
    const stopped = stopCard(cancelDispatch.cardId)
    assert.equal(stopped.state, 'cancelled')
    await cancelDispatch.promise
    assert.equal(aborted, true)
    assert.equal(get('cards', cancelDispatch.cardId).state, 'cancelled')
    assert.equal(getLiveProgress(cancelDispatch.cardId), null)

    // 4c. Failure transitions background card cleanly to state: 'error'
    const errDispatch = dispatchAsyncDevelop(bot, parentCard, {
      task: '触发失败测试',
      surface: 'ui',
      _developFn: async () => {
        throw new Error('模拟构建失败')
      },
    })
    await errDispatch.promise
    const errCard = get('cards', errDispatch.cardId)
    assert.equal(errCard.state, 'error')
    assert.match(errCard.body, /模拟构建失败/)

    // 4d. Conversation.send does NOT throw empty-reply error when tools.asyncCodingCards is populated
    const emptyTools = {
      definitions: [],
      cards: [],
      directOps: [],
      dispatches: [],
      asyncCodingCards: [{ cardId: toolRes.cardId, title: '顶栏状态圆点' }],
      pendingErrors: new Map(),
    }
    const emptyReply = await converse(
      { id: 'p2-empty-async', engine: 'codex', model: 'gpt-6.2-sol', effort: 'low' },
      mockBin('codex', 'async-empty-text', 'empty-text'),
      { ...process.env },
      'dispatch coding',
      null,
      '',
      {},
      emptyTools,
    )
    assert.equal(emptyReply, '')
    closeConversations()
  } finally {
    unsub()
  }
})

test('5. deterministicFastReply handles read-only schedule/goal/bot queries in <50ms without misfiring on mutations', () => {
  const chief = get('bots', 'assistant')
  const spec = saveBot({
    name: '专项测试助手',
    role: '负责专项任务',
    covers: '只看专项内容',
    engine: 'claude',
    model: 'sonnet',
  })

  const today = dayKey()
  const now = Date.now()
  put('jobs', {
    bot: chief.id,
    title: '今日晨会提醒',
    prompt: '汇总晨会',
    repeat: 'daily',
    day: today,
    time: '09:00',
    enabled: true,
    next: now + 3600_000,
  })
  put('jobs', {
    bot: spec.id,
    title: '专项周报',
    prompt: '整理周报',
    repeat: 'weekly',
    day: today,
    time: '18:00',
    enabled: true,
    next: now + 5 * 86400_000,
  })
  put('goals', {
    bot: chief.id,
    title: '每周跑三次步',
    detail: '保持体能',
    progress: '本周已完成 2 次 5km',
    done: false,
  })

  const makeCard = (request, extra = {}) => ({
    trigger: 'owner',
    manual: false,
    parent: undefined,
    photo: '',
    files: [],
    request,
    ...extra,
  })

  // Positive read-only queries execute in <50ms
  const t0 = performance.now()
  const todaySched = deterministicFastReply(makeCard('帮我看看今天有什么日程'), chief)
  const allSched = deterministicFastReply(makeCard('列出我所有定时任务'), chief)
  const goalsRes = deterministicFastReply(makeCard('查看我当前的目标进度'), chief)
  const botsRes = deterministicFastReply(makeCard('我有哪些助手？'), chief)
  const specGoals = deterministicFastReply(makeCard('看看我的目标'), spec)
  const elapsed = performance.now() - t0

  assert.ok(elapsed < 50, `expected <50ms, took ${elapsed.toFixed(2)}ms`)
  assert.equal(todaySched.type, 'result')
  assert.match(todaySched.title, /今日日程/)
  assert.match(todaySched.body, /今日晨会提醒/)
  assert.equal(allSched.type, 'result')
  assert.match(allSched.body, /专项周报/)
  assert.equal(goalsRes.type, 'result')
  assert.match(goalsRes.body, /每周跑三次步/)
  assert.match(goalsRes.body, /本周已完成 2 次 5km/)
  assert.equal(botsRes.type, 'result')
  assert.match(botsRes.body, /专项测试助手/)
  // Specialist bot scoping: only sees own goals (0 here)
  assert.match(specGoals.title, /暂无进行中的长期目标/)

  // Negative cases MUST return null so LLM handles mutations, planning, analysis, or non-owner cards
  const mustIgnore = [
    '帮我添加一个明天的日程',
    '修改今天的日程时间到10点',
    '删除这个目标',
    '暂停定时任务',
    '分析一下我的目标进度',
    '帮我规划下周的日程安排',
    '我完成了哪些目标？',
    '为什么我的目标没推进？',
    '帮我新建一个英语助手',
    '列出我的定时任务\n并顺便发邮件',
  ]
  for (const prompt of mustIgnore) {
    assert.equal(deterministicFastReply(makeCard(prompt), chief), null, 'must not misfire on: ' + prompt)
  }
  assert.equal(deterministicFastReply(makeCard('今天有什么日程', { manual: true }), chief), null)
  assert.equal(deterministicFastReply(makeCard('今天有什么日程', { trigger: 'schedule' }), chief), null)
  assert.equal(deterministicFastReply(makeCard('今天有什么日程', { parent: 'card-1' }), chief), null)
  assert.equal(deterministicFastReply(makeCard('今天有什么日程', { photo: 'data:image/jpeg;base64,AA==' }), chief), null)
  assert.equal(deterministicFastReply(makeCard('今天有什么日程', { files: [{ name: 'a.txt' }] }), chief), null)
})

test('6. server.mjs HTTP integration: GET /api/models, save-time bot model validation (400/200), helperApi secret isolation, testHelperApi & route', async () => {
  const httpData = mkdtempSync(join(dir, 'http-phase2-'))
  const fakeBinDir = join(dir, 'fake-bin')
  const fakeCodexJs = join(fakeBinDir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
  mkdirSync(join(fakeBinDir, 'node_modules', '@openai', 'codex', 'bin'), { recursive: true })
  writeFileSync(
    fakeCodexJs,
    `if (process.argv.includes('--version')) {
  console.log('codex-cli 99.0.0')
  process.exit(0)
}
const { spawnSync } = await import('node:child_process')
const res = spawnSync(process.execPath, [${JSON.stringify(mockCliPath)}, 'codex', '-', 'ok', ...process.argv.slice(2)], {
  stdio: 'inherit',
  windowsHide: true,
})
process.exit(res.status ?? 0)
`,
    'utf8',
  )
  writeFileSync(
    join(fakeBinDir, 'node_modules', '@openai', 'codex', 'package.json'),
    '{"type":"module"}\n',
    'utf8',
  )

  const mockOpenAi = await startMockOpenAiServer(async (req, res) => {
    const sys = req.body?.messages?.[0]?.content || ''
    res.writeHead(200, { 'Content-Type': 'application/json' })
    if (sys.includes('分诊器')) {
      return res.end(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ botId: 'assistant', reason: '主助手处理' }) } }],
        }),
      )
    }
    return res.end(JSON.stringify({ model: req.body?.model, choices: [{ message: { content: 'PONG' } }] }))
  })

  const port = await freePort()
  const baseUrl = `http://127.0.0.1:${port}`
  const childEnv = {
    ...process.env,
    OPENLIFE_DATA: httpData,
    OPENLIFE_PORT: String(port),
    APPDATA: fakeBinDir,
    LOCALAPPDATA: fakeBinDir,
    PATH: fakeBinDir,
  }
  delete childEnv.OPENLIFE_STAGE
  delete childEnv.Path
  if (process.platform === 'win32') childEnv.Path = fakeBinDir

  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: new URL('..', import.meta.url),
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let stderr = ''
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString()
  })

  try {
    let healthy = false
    for (let i = 0; i < 60; i++) {
      try {
        const res = await fetch(baseUrl + '/health')
        if (res.ok && (await res.json()).ready) {
          healthy = true
          break
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 100))
    }
    assert.equal(healthy, true, 'server failed to become ready: ' + stderr)

    const html = await (await fetch(baseUrl + '/')).text()
    const csrf = html.match(/name="openlife" content="([^"]+)"/)?.[1]
    assert.ok(csrf)

    // GET /api/models for claude (preset), codex (live), antigravity (live), and invalid engine (400)
    const mClaude = await (await fetch(baseUrl + '/api/models?engine=claude', { headers: { 'x-openlife': csrf } })).json()
    assert.equal(mClaude.source, 'preset')
    assert.equal(mClaude.models.length, 3)

    const mCodex = await (await fetch(baseUrl + '/api/models?engine=codex', { headers: { 'x-openlife': csrf } })).json()
    assert.equal(mCodex.source, 'live')
    assert.deepEqual(
      mCodex.models.map((m) => m.id),
      ['gpt-6.2-sol', 'gpt-6.3-astra'],
    )

    const mAgy = await (
      await fetch(baseUrl + '/api/models?engine=antigravity&refresh=1', { headers: { 'x-openlife': csrf } })
    ).json()
    assert.equal(mAgy.engine, 'antigravity')
    assert.equal(mAgy.source, 'unavailable')

    // Offline/unavailable engine allows saving custom model with a warning
    const offlineAgyBot = await (
      await fetch(baseUrl + '/api', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-openlife': csrf },
        body: JSON.stringify({
          type: 'bot',
          data: { name: '离线自定义助手', role: '测试离线保留', engine: 'antigravity', model: 'custom-agy-model' },
        }),
      })
    ).json()
    assert.equal(offlineAgyBot.result.model, 'custom-agy-model')
    assert.match(offlineAgyBot.warning, /暂未能在线校验/)

    const mBad = await fetch(baseUrl + '/api/models?engine=unknown', { headers: { 'x-openlife': csrf } })
    assert.equal(mBad.status, 400)

    // POST /api type: 'bot' rejects invalid model with HTTP 400 + models list
    const badBotRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-openlife': csrf },
      body: JSON.stringify({
        type: 'bot',
        data: { name: '非法模型助手', role: '测试', engine: 'codex', model: 'gpt-invalid-999' },
      }),
    })
    assert.equal(badBotRes.status, 400)
    const badBotBody = await badBotRes.json()
    assert.match(badBotBody.error, /不支持模型.*gpt-invalid-999/)
    assert.equal(badBotBody.models.length, 2)

    // POST /api type: 'bot' normalizes displayName -> canonical ID on save
    const okBotRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-openlife': csrf },
      body: JSON.stringify({
        type: 'bot',
        data: { name: '规范化助手', role: '测试显示名转换', engine: 'codex', model: 'GPT-6.3 Astra' },
      }),
    })
    assert.equal(okBotRes.status, 200)
    const okBotBody = await okBotRes.json()
    assert.equal(okBotBody.result.model, 'gpt-6.3-astra')

    // POST /api type: 'settings' stores helperApiKey ONLY in secrets.json, NEVER leaked in /api snapshot
    const apiSecret = 'sk-http-secret-never-leak-777'
    const setRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-openlife': csrf },
      body: JSON.stringify({
        type: 'settings',
        data: {
          autoStepDown: false,
          helperApi: { enabled: true, baseUrl: mockOpenAi.url, model: 'deepseek-chat', apiKey: apiSecret },
        },
      }),
    })
    assert.equal(setRes.status, 200)
    const setRaw = await setRes.text()
    assert.equal(setRaw.includes(apiSecret), false, 'plaintext helperApiKey must NEVER appear in /api response')
    const setJson = JSON.parse(setRaw)
    assert.equal(setJson.state.settings.autoStepDown, false)
    assert.equal(setJson.state.settings.helperApi.hasApiKey, true)
    assert.equal('apiKey' in setJson.state.settings.helperApi, false)

    // GET /api snapshot also never leaks apiKey
    const snapText = await (await fetch(baseUrl + '/api', { headers: { 'x-openlife': csrf } })).text()
    assert.equal(snapText.includes(apiSecret), false)

    // POST /api type: 'testHelperApi' and type: 'route'
    const testRes = await (
      await fetch(baseUrl + '/api', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-openlife': csrf },
        body: JSON.stringify({ type: 'testHelperApi', data: {} }),
      })
    ).json()
    assert.equal(testRes.result.ok, true)
    assert.equal(testRes.result.reply, 'PONG')

    const routeRes = await (
      await fetch(baseUrl + '/api', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-openlife': csrf },
        body: JSON.stringify({ type: 'route', data: { text: '帮我规划下周工作' } }),
      })
    ).json()
    assert.deepEqual(routeRes.result, { botId: 'assistant', reason: '主助手处理' })

    await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-openlife': csrf },
      body: JSON.stringify({ type: 'shutdown', data: {} }),
    }).catch(() => {})
  } finally {
    await mockOpenAi.close()
    const exited = new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode) return resolve()
      child.once('exit', resolve)
      setTimeout(resolve, 2500)
    })
    await exited
    if (child.exitCode === null && !child.signalCode) {
      try {
        child.kill()
      } catch {}
      await new Promise((r) => setTimeout(r, 300))
    }
    rmSync(httpData, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

test('7. Async coding resilience: survives outer timeout, delivers approval card, and prevents duplicate launches on retry', async () => {
  const bot = get('bots', 'assistant')
  assert.ok(bot)

  // 7a. Outer conversation timeout/error does not cancel background coding; approval card delivers cleanly
  const parentTimeout = put('cards', {
    bot: bot.id,
    type: 'result',
    state: 'running',
    trigger: 'owner',
    request: '开发回归测试专用学习模块页面',
    title: '正在处理',
    route: [bot.id],
    files: [],
    photo: '',
  })
  let releaseBg1
  const gate1 = new Promise((resolve) => {
    releaseBg1 = resolve
  })
  let devRuns = 0
  const developMock = async () => {
    devRuns++
    await gate1
    return {
      type: 'app_edit',
      title: '上线回归测试学习模块',
      body: '开发完成，请预览确认',
      action: { key: 'k-dedup-1', files: { 'study-reg.jsx': '// mock' } },
    }
  }

  const d1 = dispatchAsyncDevelop(bot, parentTimeout, {
    task: '开发回归测试专用学习模块页面',
    surface: 'full',
    _developFn: developMock,
  })
  assert.equal(d1.reused, false)
  assert.equal(d1.state, 'running')

  // Simulate outer chat card timing out into error state
  put('cards', { ...get('cards', parentTimeout.id), state: 'error', body: '等待响应超时，请重试' })
  assert.equal(get('cards', d1.cardId).state, 'running')

  // 7b. While running, re-dispatching same task (different whitespace/case) from a new chat turn reuses existing card
  const secondChatCard = put('cards', {
    bot: bot.id,
    type: 'result',
    state: 'running',
    trigger: 'owner',
    request: '再帮我开发一次同样的学习模块页面',
    title: '正在处理',
    route: [bot.id],
    files: [],
    photo: '',
  })
  const tools = createTools(bot, secondChatCard, null, {
    onAsyncDevelop: (params) => dispatchAsyncDevelop(bot, secondChatCard, { ...params, _developFn: developMock }),
  })
  const dupToolRes = await tools.call('openlife_self', {
    op: 'develop',
    surface: 'full',
    task: '  开发回归测试专用学习模块页面  \n',
  })
  assert.equal(dupToolRes.ok, true)
  assert.equal(dupToolRes.async, true)
  assert.equal(dupToolRes.reused, true)
  assert.equal(dupToolRes.cardId, d1.cardId)
  assert.match(dupToolRes.note, /正在运行中/)
  assert.equal(tools.asyncCodingCards[0]?.reused, true)
  assert.equal(devRuns, 1, 'duplicate dispatch while running must NOT invoke coder a second time')

  // Complete background task -> becomes open approval card
  releaseBg1()
  await d1.promise
  const doneCard = get('cards', d1.cardId)
  assert.equal(doneCard.type, 'app_edit')
  assert.equal(doneCard.state, 'open')
  assert.equal(doneCard.action?.key, 'k-dedup-1')

  // 7c. While approval card is still open, dispatching same task again reuses the open approval card
  const dupOpenRes = await tools.call('openlife_self', {
    op: 'develop',
    surface: 'full',
    task: '开发回归测试专用学习模块页面',
  })
  assert.equal(dupOpenRes.reused, true)
  assert.equal(dupOpenRes.cardId, d1.cardId)
  assert.match(dupOpenRes.note, /审批卡已生成/)
  assert.equal(devRuns, 1, 'duplicate dispatch while approval card is open must NOT re-run coder')

  // 7d. Failed/cancelled async coding card CAN be cleanly restarted (reused: false)
  const failedDispatch = dispatchAsyncDevelop(bot, parentTimeout, {
    task: '可重试的失败源码任务',
    surface: 'ui',
    _developFn: async () => {
      throw new Error('模拟首次失败')
    },
  })
  await failedDispatch.promise
  assert.equal(get('cards', failedDispatch.cardId).state, 'error')

  const restarted = dispatchAsyncDevelop(bot, parentTimeout, {
    task: '可重试的失败源码任务',
    surface: 'ui',
    _developFn: async () => ({
      type: 'app_edit',
      title: '重试成功审批卡',
      body: '已通过',
      action: { key: 'k-retry-ok', files: {} },
    }),
  })
  assert.equal(restarted.reused, false)
  assert.notEqual(restarted.cardId, failedDispatch.cardId)
  await restarted.promise
  assert.equal(get('cards', restarted.cardId).state, 'open')

  // 7e. HTTP POST /api (op: 'retry') prevents duplicate launches for both running and open child coding cards
  const httpData = mkdtempSync(join(dir, 'http-dedup-'))
  const port = await freePort()
  const baseUrl = `http://127.0.0.1:${port}`
  const childEnv = {
    ...process.env,
    OPENLIFE_DATA: httpData,
    OPENLIFE_PORT: String(port),
  }
  delete childEnv.OPENLIFE_STAGE
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: new URL('..', import.meta.url),
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  const { DatabaseSync } = await import('node:sqlite')
  try {
    let healthy = false
    for (let i = 0; i < 60; i++) {
      try {
        const res = await fetch(baseUrl + '/health')
        if (res.ok && (await res.json()).ready) {
          healthy = true
          break
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 150))
    }
    assert.equal(healthy, true, 'server.mjs should become healthy for retry dedup test')
    const html = await (await fetch(baseUrl + '/')).text()
    const csrf = html.match(/name="openlife" content="([^"]+)"/)?.[1]
    assert.ok(csrf)

    const liveDb = new DatabaseSync(join(httpData, 'openlife.sqlite'))
    try {
      const now = Date.now()
      const insertCard = (card) => {
        liveDb
          .prepare('INSERT OR REPLACE INTO items (id, kind, payload, created) VALUES (?, ?, ?, ?)')
          .run(card.id, 'cards', JSON.stringify(card), card.created || now)
      }

      // Case A: Outer card timed out while its child async coding card is still running
      insertCard({
        id: 'outer-running-1',
        created: now,
        bot: 'assistant',
        type: 'result',
        state: 'error',
        trigger: 'owner',
        request: '开发学习计划防重页面A',
        title: '等待响应超时',
        child: 'bg-running-1',
        files: [],
        photo: '',
      })
      insertCard({
        id: 'bg-running-1',
        created: now + 1,
        bot: 'assistant',
        type: 'app_edit',
        state: 'running',
        trigger: 'async_coding',
        asyncCoding: true,
        parent: 'outer-running-1',
        request: '开发学习计划防重页面A',
        title: '后台源码开发 · A',
        files: [],
        photo: '',
      })

      // Case B: Outer card timed out and its child async coding card already finished into an open approval card
      insertCard({
        id: 'outer-open-1',
        created: now + 2,
        bot: 'assistant',
        type: 'result',
        state: 'error',
        trigger: 'owner',
        request: '开发学习计划防重页面B',
        title: '等待响应超时',
        child: 'bg-open-1',
        files: [],
        photo: '',
      })
      insertCard({
        id: 'bg-open-1',
        created: now + 3,
        bot: 'assistant',
        type: 'app_edit',
        state: 'open',
        trigger: 'async_coding',
        asyncCoding: true,
        parent: 'outer-open-1',
        request: '开发学习计划防重页面B',
        title: '上线学习计划防重页面B',
        action: { key: 'k-open-b', files: {} },
        files: [],
        photo: '',
      })
    } finally {
      liveDb.close()
    }

    const rA = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-openlife': csrf },
      body: JSON.stringify({ type: 'card', data: { id: 'outer-running-1', op: 'retry' } }),
    })
    assert.equal(rA.status, 200)
    const jA = await rA.json()
    assert.equal(jA.result.child, 'bg-running-1')
    assert.equal(jA.result.state, 'done')
    assert.match(jA.result.result, /仍在进行中/)

    const rB = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-openlife': csrf },
      body: JSON.stringify({ type: 'card', data: { id: 'outer-open-1', op: 'retry' } }),
    })
    assert.equal(rB.status, 200)
    const jB = await rB.json()
    assert.equal(jB.result.child, 'bg-open-1')
    assert.equal(jB.result.state, 'done')
    assert.match(jB.result.result, /审批卡/)

    // Confirm no extra cards were enqueued
    const snap = await (await fetch(baseUrl + '/api', { headers: { 'x-openlife': csrf } })).json()
    const createdForAOrB = (snap.cards || []).filter(
      (c) =>
        (c.request?.includes('防重页面A') || c.request?.includes('防重页面B')) &&
        !['outer-running-1', 'bg-running-1', 'outer-open-1', 'bg-open-1'].includes(c.id),
    )
    assert.equal(createdForAOrB.length, 0, 'retry must NOT spawn duplicate cards when coding task is active/open')
  } finally {
    if (child.exitCode === null && !child.signalCode) {
      const exited = new Promise((resolve) => child.once('exit', resolve))
      try {
        child.kill('SIGKILL')
      } catch {}
      await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))])
    }
    await new Promise((r) => setTimeout(r, 150))
    rmSync(httpData, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  }
})
