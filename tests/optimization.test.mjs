import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'openlife-opt-test-'))
process.env.OPENLIFE_DATA = dir
process.env.CODEX_HOME = join(dir, 'fake-codex')
mkdirSync(process.env.CODEX_HOME, { recursive: true })
writeFileSync(
  join(process.env.CODEX_HOME, 'config.toml'),
  'model = "gpt-5"\n[mcp_servers.third_party]\nurl = "http://127.0.0.1:9999"\n[features]\napps = true\n',
  'utf8',
)

const { db, seed, put } = await import('../lib/store.mjs')
const { settings, manage, saveBot } = await import('../lib/domain.mjs')
const {
  clearCodexModelCache,
  getCachedCodexModels,
  cacheCodexModels,
  selectCodexModel,
} = await import('../lib/codex-model.mjs')
const {
  closeConversations,
  cliModelArgs,
  converse,
  runStateless,
  runWorktreeCoder,
  inheritToolsEnabled,
  effortArgs,
  resolveCoderEffort,
} = await import('../lib/conversation.mjs')
const { refreshEngines, engineRuntime, runCoder } = await import('../lib/engines.mjs')
const { effortFor } = await import('../lib/agent.mjs')
const { describeToolProgress } = await import('../lib/tools.mjs')
const { workspaceFingerprint } = await import('../lib/evolution.mjs')

// Dedicated mock CLI fixture that records full argv, turn/start params, MCP files, and emits progress streams.
const mockCliPath = join(dir, 'opt-mock-cli.mjs')
writeFileSync(
  mockCliPath,
  `import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const [engine, logFile, mode, ...args] = process.argv.slice(2)
const send = (obj) => console.log(JSON.stringify(obj))
const record = (entry) => appendFileSync(logFile, JSON.stringify(entry) + '\\n')

const mcpConfigIdx = args.indexOf('--mcp-config')
const claudeMcpContent =
  mcpConfigIdx >= 0 && args[mcpConfigIdx + 1] && existsSync(args[mcpConfigIdx + 1])
    ? readFileSync(args[mcpConfigIdx + 1], 'utf8')
    : null
const agyMcpPath = join(process.cwd(), '.agents', 'mcp_config.json')
const agyMcpContent = existsSync(agyMcpPath) ? readFileSync(agyMcpPath, 'utf8') : null

record({ kind: 'spawn', engine, mode, args, claudeMcpContent, agyMcpContent })

if (engine === 'codex' && args[0] === 'app-server') {
  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue
    const msg = JSON.parse(line)
    const { id, method, params } = msg
    if (method === 'initialize') send({ id, result: {} })
    else if (method === 'model/list') {
      record({ kind: 'codex-model-list' })
      send({ id, result: { data: [{ model: 'codex-real', displayName: 'Demo Model', isDefault: true }] } })
    } else if (method === 'thread/start' || method === 'thread/resume') {
      send({ id, result: { thread: { id: 'thr-1' } } })
    } else if (method === 'turn/start') {
      record({ kind: 'codex-turn', effort: params?.effort || null })
      const turn = { id: 'turn-' + Math.random().toString(36).slice(2, 6), status: 'completed' }
      send({ id, result: { turn } })
      if (mode === 'progress') {
        send({ method: 'item/started', params: { threadId: 'thr-1', item: { type: 'reasoning' } } })
        send({
          method: 'item/started',
          params: {
            threadId: 'thr-1',
            item: { type: 'mcpToolCall', tool: 'mcp__openlife__openlife_schedule', arguments: { title: '晨会' } },
          },
        })
        send({ method: 'item/agentMessage/delta', params: { threadId: 'thr-1', delta: 'ok' } })
      }
      send({ method: 'item/completed', params: { threadId: 'thr-1', item: { type: 'agentMessage', text: 'codex-ok' } } })
      send({ method: 'turn/completed', params: { threadId: 'thr-1', turn } })
    }
  }
} else if (engine === 'codex') {
  for await (const _ of createInterface({ input: process.stdin })) {}
  send({ type: 'item.completed', item: { type: 'agent_message', text: 'codex-exec-ok' } })
} else if (engine === 'claude') {
  const streamMode = args.includes('stream-json')
  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue
    if (mode === 'progress' || streamMode) {
      send({ type: 'system', subtype: 'init' })
      send({
        type: 'assistant',
        message: {
          content: [
            { type: 'thinking', thinking: 'hmm' },
            { type: 'tool_use', name: 'mcp__openlife__openlife_goal', input: { title: '跑步' } },
            { type: 'text', text: 'claude-ok' },
          ],
        },
      })
    }
    send({ type: 'result', session_id: 'claude-s1', subtype: 'success', result: 'claude-ok' })
    if (!args.includes('--input-format')) break
  }
  process.stdin.destroy()
} else if (engine === 'antigravity') {
  if (args[0] === 'models') {
    console.log('agy-m1\\tAgy Model 1')
  } else {
    for await (const line of createInterface({ input: process.stdin })) {
      if (!line.trim()) continue
      if (mode === 'progress') {
        send({ event: 'init', conversation_id: 'agy-c1' })
        send({ event: 'step_update', step_update: { step_type: 'thinking' } })
        send({
          event: 'step_update',
          step_update: { step_type: 'tool_call', tool_name: 'openlife_memory', detail: '偏好' },
        })
        send({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'agy-ok' } })
      }
      send({ event: 'result', result: { conversation_id: 'agy-c1', status: 'SUCCESS', response: 'agy-ok' } })
    }
  }
} else if (engine === 'coder-check') {
  // Mock coder for evolution.mjs tests: modifies web/life.css, calls openlife_check via MCP, optionally dirties workspace after.
  for await (const _ of createInterface({ input: process.stdin })) {}
  const targetFile = join(process.cwd(), 'web', 'life.css')
  const prev = readFileSync(targetFile, 'utf8')
  writeFileSync(targetFile, prev + '\\n/* opt-test-edit-1 */\\n', 'utf8')
  const mcpUrlMatch = args.find((a) => a.includes('mcp_servers.openlife='))?.match(/url="([^"]+)"/)
  const mcpUrl = mcpUrlMatch?.[1]
  const token = process.env.OPENLIFE_TOOL_TOKEN || ''
  if (mcpUrl && mode !== 'skip-check') {
    const res = await fetch(mcpUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'openlife_check', arguments: { mode: 'validate' } } }),
    })
    record({ kind: 'mcp-check', status: res.status, body: await res.json() })
  }
  if (mode === 'dirty-after-check') {
    writeFileSync(targetFile, prev + '\\n/* opt-test-edit-2 */\\n', 'utf8')
  }
  send({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify({ title: '测试样式改动', body: '已更新样式' }) } })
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
    const srv = createServer()
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close(() => resolve(port))
    })
    srv.on('error', reject)
  })
}

after(() => {
  closeConversations()
  clearCodexModelCache()
  db.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

test('1. inheritEngineTools defaults to false, supports per-bot opt-in, and never disables openlife MCP bridge', async () => {
  seed('codex')
  assert.equal(settings().inheritEngineTools, false)
  assert.equal(settings().coderEffort, 'medium')

  const defaultBot = saveBot({
    name: 'Default Bot',
    role: '测试默认配置',
    engine: 'codex',
    model: '',
  })
  assert.equal(defaultBot.inheritEngineTools, false)
  assert.equal(defaultBot.coderEffort, '')
  assert.equal(inheritToolsEnabled(defaultBot), false)

  const optInBot = saveBot({
    name: 'OptIn Bot',
    role: '测试单助手继承',
    engine: 'claude',
    model: '',
    effort: 'medium',
    coderEffort: 'low',
    inheritEngineTools: true,
  })
  assert.equal(optInBot.inheritEngineTools, true)
  assert.equal(optInBot.effort, 'medium')
  assert.equal(optInBot.coderEffort, 'low')
  assert.equal(inheritToolsEnabled(optInBot), true)

  // CODEX_HOME isolation: default bot strips third-party MCPs into codex-home, opt-in uses codex-home-inherit
  const defaultCodexEnv = engineRuntime('codex', { bot: defaultBot }).env
  assert.ok(defaultCodexEnv.CODEX_HOME.endsWith('codex-home'))
  const strippedCfg = readFileSync(join(defaultCodexEnv.CODEX_HOME, 'config.toml'), 'utf8')
  assert.ok(!strippedCfg.includes('third_party'))
  assert.ok(strippedCfg.includes('apps = false'))

  const optInCodexBot = { ...defaultBot, id: 'codex-optin', inheritEngineTools: true }
  const inheritCodexEnv = engineRuntime('codex', { bot: optInCodexBot }).env
  assert.ok(inheritCodexEnv.CODEX_HOME.endsWith('codex-home-inherit'))
  const keptCfg = readFileSync(join(inheritCodexEnv.CODEX_HOME, 'config.toml'), 'utf8')
  assert.ok(keptCfg.includes('third_party'))

  // Verify openlife MCP bridge stays enabled across all 3 engines when inheritEngineTools is false
  const dummyTools = { definitions: [{ name: 'openlife_schedule' }], call: async () => ({ ok: true }) }

  // Codex default (inherit=false) vs opt-in (inherit=true)
  await converse(defaultBot, mockBin('codex', 'mcp-codex'), defaultCodexEnv, 'hi', null, '', {}, dummyTools)
  closeConversations()
  await converse(optInCodexBot, mockBin('codex', 'mcp-codex'), inheritCodexEnv, 'hi', null, '', {}, dummyTools)
  closeConversations()
  const codexSpawns = readLog('mcp-codex').filter((e) => e.kind === 'spawn')
  assert.equal(codexSpawns.length, 2)
  assert.ok(codexSpawns[0].args.includes('--disable') && codexSpawns[0].args.includes('apps') && codexSpawns[0].args.includes('plugins'))
  assert.ok(codexSpawns[0].args.some((a) => a.includes('mcp_servers.openlife=')))
  assert.ok(!codexSpawns[1].args.includes('--disable'))
  assert.ok(codexSpawns[1].args.some((a) => a.includes('mcp_servers.openlife=')))

  // Claude default (inherit=false) vs opt-in (inherit=true)
  const claudeDefault = { id: 'cl-def', engine: 'claude', model: '', inheritEngineTools: false }
  const claudeOptIn = { id: 'cl-opt', engine: 'claude', model: '', inheritEngineTools: true }
  await converse(claudeDefault, mockBin('claude', 'mcp-claude'), { ...process.env }, 'hi', null, '', {}, dummyTools)
  closeConversations()
  await converse(claudeOptIn, mockBin('claude', 'mcp-claude'), { ...process.env }, 'hi', null, '', {}, dummyTools)
  closeConversations()
  const claudeSpawns = readLog('mcp-claude').filter((e) => e.kind === 'spawn')
  assert.equal(claudeSpawns.length, 2)
  assert.ok(claudeSpawns[0].args.includes('--strict-mcp-config'))
  assert.ok(claudeSpawns[0].args.includes('--disable-slash-commands'))
  assert.ok(claudeSpawns[0].args.includes('--mcp-config'))
  assert.ok(claudeSpawns[0].claudeMcpContent?.includes('"openlife"'))
  assert.ok(!claudeSpawns[1].args.includes('--strict-mcp-config'))
  assert.ok(!claudeSpawns[1].args.includes('--disable-slash-commands'))
  assert.ok(claudeSpawns[1].claudeMcpContent?.includes('"openlife"'))

  // Antigravity default (inherit=false) vs opt-in (inherit=true)
  const agyDefault = { id: 'agy-def', engine: 'antigravity', model: '', inheritEngineTools: false }
  const agyOptIn = { id: 'agy-opt', engine: 'antigravity', model: '', inheritEngineTools: true }
  await converse(agyDefault, mockBin('antigravity', 'mcp-agy'), { ...process.env }, 'hi', null, '', {}, dummyTools)
  closeConversations()
  await converse(agyOptIn, mockBin('antigravity', 'mcp-agy'), { ...process.env }, 'hi', null, '', {}, dummyTools)
  closeConversations()
  const agySpawns = readLog('mcp-agy').filter((e) => e.kind === 'spawn')
  assert.equal(agySpawns.length, 2)
  assert.ok(agySpawns[0].args.includes('--disable-slash-commands'))
  assert.ok(agySpawns[0].agyMcpContent?.includes('"openlife"'))
  assert.ok(!agySpawns[1].args.includes('--disable-slash-commands'))
  assert.ok(agySpawns[1].agyMcpContent?.includes('"openlife"'))

  // Global toggle turns on inheritance for default bots too
  manage('settings', { inheritEngineTools: true })
  assert.equal(settings().inheritEngineTools, true)
  assert.equal(inheritToolsEnabled(defaultBot), true)
  manage('settings', { inheritEngineTools: false })
  assert.equal(settings().inheritEngineTools, false)
})

test('2. Multi-engine effort args, coderEffort precedence, effortFor routing, and dynamic Codex turn effort', async () => {
  assert.deepEqual(effortArgs('claude', 'high'), ['--effort', 'high'])
  assert.deepEqual(effortArgs('antigravity', 'low'), ['--effort', 'low'])
  assert.deepEqual(effortArgs('codex', 'medium'), ['-c', 'model_reasoning_effort="medium"'])
  assert.deepEqual(effortArgs('claude', ''), [])

  // effortFor routing (unattended schedule/review/background vs owner/manual)
  const autoBot = { id: 'b-auto', effort: '' }
  const highBot = { id: 'b-high', effort: 'high' }
  const lowBot = { id: 'b-low', effort: 'low' }
  assert.equal(effortFor(autoBot, { trigger: 'owner' }), 'medium')
  assert.equal(effortFor(highBot, { trigger: 'owner' }), 'high')
  assert.equal(effortFor(lowBot, { trigger: 'owner' }), 'low')
  assert.equal(effortFor(autoBot, { trigger: 'schedule' }), 'low')
  assert.equal(effortFor(highBot, { trigger: 'schedule' }), 'medium')
  assert.equal(effortFor(highBot, { trigger: 'schedule', manual: true }), 'high')
  assert.equal(effortFor(autoBot, { trigger: 'review' }), 'low')
  assert.equal(effortFor(highBot, { reviewGoal: true }), 'medium')

  const bgJob = put('jobs', { bot: 'assistant', title: 'bg', prompt: 'x', repeat: 'daily', time: '09:00', background: true, enabled: true })
  assert.equal(effortFor(autoBot, { trigger: 'owner', jobId: bgJob.id }), 'low')
  assert.equal(effortFor(highBot, { trigger: 'owner', jobId: bgJob.id, manual: true }), 'high')

  // coderEffort precedence: explicit override > bot.coderEffort > settings.coderEffort > 'high'
  manage('settings', { coderEffort: 'medium' })
  assert.equal(resolveCoderEffort({ id: 'x' }), 'medium')
  assert.equal(resolveCoderEffort({ id: 'x', coderEffort: 'low' }), 'low')
  assert.equal(resolveCoderEffort({ id: 'x', coderEffort: 'low' }, 'high'), 'high')
  manage('settings', { coderEffort: 'high' })
  assert.equal(resolveCoderEffort({ id: 'x' }), 'high')

  // Codex resident session dynamically changes effort on turn/start WITHOUT spawning a second process
  const codexBot = { id: 'codex-dyn', engine: 'codex', model: '', effort: '' }
  const session = {}
  const bin = mockBin('codex', 'codex-dyn')
  await converse(codexBot, bin, { ...process.env }, 'turn 1', null, '', session, null, { effort: 'low' })
  await converse(codexBot, bin, { ...process.env }, 'turn 2', null, '', session, null, { effort: 'high' })
  closeConversations()
  const dynLog = readLog('codex-dyn')
  assert.equal(dynLog.filter((e) => e.kind === 'spawn').length, 1, 'must reuse resident Codex process across effort changes')
  assert.deepEqual(
    dynLog.filter((e) => e.kind === 'codex-turn').map((e) => e.effort),
    ['low', 'high'],
  )

  // Claude & Antigravity stateless (default low) and coder (default high / bot override)
  await runStateless({ id: 'cl-st', engine: 'claude', model: '' }, 'review', null, {
    binary: mockBin('claude', 'effort-cl'),
    env: { ...process.env },
  })
  await runWorktreeCoder({ id: 'cl-co', engine: 'claude', model: '' }, mockBin('claude', 'effort-cl'), { ...process.env }, 'code', {
    cwd: dir,
  })
  await runWorktreeCoder(
    { id: 'cl-co2', engine: 'claude', model: '', coderEffort: 'medium' },
    mockBin('claude', 'effort-cl'),
    { ...process.env },
    'code',
    { cwd: dir },
  )
  const clEff = readLog('effort-cl').filter((e) => e.kind === 'spawn')
  assert.equal(clEff.length, 3)
  assert.equal(clEff[0].args[clEff[0].args.indexOf('--effort') + 1], 'low')
  assert.equal(clEff[1].args[clEff[1].args.indexOf('--effort') + 1], 'high')
  assert.equal(clEff[2].args[clEff[2].args.indexOf('--effort') + 1], 'medium')
  assert.ok(clEff[1].args.includes('stream-json'), 'Claude coder uses stream-json for live progress')

  await runStateless({ id: 'agy-st', engine: 'antigravity', model: '' }, 'review', null, {
    binary: mockBin('antigravity', 'effort-agy'),
    env: { ...process.env },
  })
  await runWorktreeCoder({ id: 'agy-co', engine: 'antigravity', model: '' }, mockBin('antigravity', 'effort-agy'), { ...process.env }, 'code', {
    cwd: dir,
  })
  const agyEff = readLog('effort-agy').filter((e) => e.kind === 'spawn')
  assert.equal(agyEff.length, 2)
  assert.equal(agyEff[0].args[agyEff[0].args.indexOf('--effort') + 1], 'low')
  assert.equal(agyEff[1].args[agyEff[1].args.indexOf('--effort') + 1], 'high')
})

test('3. Codex model cache skips blank lookups, deduplicates concurrent RPCs, and eliminates stateless double cold-start', async () => {
  clearCodexModelCache()
  let rpcCount = 0
  const rpc = async (method) => {
    assert.equal(method, 'model/list')
    rpcCount++
    await new Promise((r) => setTimeout(r, 20))
    return { data: [{ model: 'gpt-5.4-codex', displayName: 'GPT 5.4 Codex', isDefault: true }] }
  }

  // Blank model skips model/list completely
  assert.equal(await selectCodexModel('', rpc, { cacheKey: 'k1' }), undefined)
  assert.equal(await selectCodexModel('   ', rpc, { cacheKey: 'k1' }), undefined)
  assert.equal(rpcCount, 0)

  // Concurrent lookups share a single in-flight RPC and populate cache
  const [m1, m2] = await Promise.all([
    selectCodexModel('GPT 5.4 Codex', rpc, { cacheKey: 'k1' }),
    selectCodexModel('gpt-5.4-codex', rpc, { cacheKey: 'k1' }),
  ])
  assert.equal(m1, 'gpt-5.4-codex')
  assert.equal(m2, 'gpt-5.4-codex')
  assert.equal(rpcCount, 1)
  assert.ok(Array.isArray(getCachedCodexModels('k1')))

  // Subsequent lookup hits cache
  assert.equal(await selectCodexModel('GPT 5.4 Codex', rpc, { cacheKey: 'k1' }), 'gpt-5.4-codex')
  assert.equal(rpcCount, 1)

  // Stateless run with a direct slug does NOT spawn temporary codex app-server
  const bin = mockBin('codex', 'stateless-nocold')
  const env = { ...process.env, CODEX_HOME: join(dir, 'stateless-home-test') }
  const slugArgs = await cliModelArgs({ engine: 'codex', model: 'gpt-5.4-mini' }, { binary: bin, env, stateless: true })
  assert.deepEqual(slugArgs, ['--model', 'gpt-5.4-mini'])
  assert.equal(readLog('stateless-nocold').length, 0, 'slug model in stateless mode must not spawn codex app-server')

  // Cached model list resolves display name in stateless mode without spawning app-server
  const key = JSON.stringify([bin, env.CODEX_HOME])
  cacheCodexModels(key, [{ model: 'gpt-5.4-codex', displayName: 'GPT 5.4 Codex' }])
  const cachedArgs = await cliModelArgs({ engine: 'codex', model: 'GPT 5.4 Codex' }, { binary: bin, env, stateless: true })
  assert.deepEqual(cachedArgs, ['--model', 'gpt-5.4-codex'])
  assert.equal(readLog('stateless-nocold').length, 0)
})

test('4. Live progress events flow across all 3 engines and describeToolProgress maps openlife_* tools', async () => {
  const schedInfo = describeToolProgress('mcp__openlife__openlife_schedule', { op: 'list', title: '日程' })
  assert.equal(schedInfo.stage, 'tool')
  assert.equal(schedInfo.tool, 'openlife_schedule')
  assert.match(schedInfo.label, /日程/)

  const checkInfo = describeToolProgress('openlife_check', { mode: 'test' })
  assert.equal(checkInfo.stage, 'checking')
  assert.match(checkInfo.label, /回归测试/)

  for (const engine of ['codex', 'claude', 'antigravity']) {
    const events = []
    await converse(
      { id: 'prog-' + engine, engine, model: '' },
      mockBin(engine, 'prog-' + engine, 'progress'),
      { ...process.env },
      'hello',
      null,
      '',
      {},
      null,
      { onProgress: (evt) => events.push(evt) },
    )
    closeConversations()
    assert.ok(events.some((e) => e.stage === 'thinking'), engine + ' should emit thinking stage')
    assert.ok(events.some((e) => e.stage === 'tool'), engine + ' should emit tool stage')
    assert.ok(events.every((e) => typeof e.label === 'string' && e.label.length > 0 && typeof e.at === 'number'))
  }
})

test('5. evolution.mjs workspaceFingerprint detects edits and ignores metadata dirs', () => {
  const fpDir = mkdtempSync(join(dir, 'fp-'))
  writeFileSync(join(fpDir, 'a.txt'), 'v1', 'utf8')
  mkdirSync(join(fpDir, '.agents'), { recursive: true })
  writeFileSync(join(fpDir, '.agents', 'mcp_config.json'), '{}', 'utf8')
  const fp1 = workspaceFingerprint(fpDir)
  // Ignored dir changes must NOT change fingerprint
  writeFileSync(join(fpDir, '.agents', 'mcp_config.json'), '{"changed":true}', 'utf8')
  assert.equal(workspaceFingerprint(fpDir), fp1)
  // Real file modification MUST change fingerprint
  writeFileSync(join(fpDir, 'a.txt'), 'v2', 'utf8')
  const fp2 = workspaceFingerprint(fpDir)
  assert.notEqual(fp2, fp1)
  // File deletion MUST change fingerprint
  unlinkSync(join(fpDir, 'a.txt'))
  assert.notEqual(workspaceFingerprint(fpDir), fp2)
})

test('6. server.mjs exposes GET /api/state, SSE GET /api/events with ready/state events, and persists new settings & bot fields', async () => {
  const httpData = mkdtempSync(join(dir, 'http-sse-'))
  const port = await freePort()
  const baseUrl = `http://127.0.0.1:${port}`
  const childEnv = { ...process.env, OPENLIFE_DATA: httpData, OPENLIFE_PORT: String(port), PATH: '' }
  delete childEnv.OPENLIFE_STAGE
  delete childEnv.Path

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

    // GET /api/state alias matches GET /api and supports ETag 304
    const stateRes = await fetch(baseUrl + '/api/state', { headers: { 'x-openlife': csrf } })
    assert.equal(stateRes.status, 200)
    const etag = stateRes.headers.get('etag')
    assert.ok(etag)
    const stateJson = await stateRes.json()
    assert.equal(stateJson.settings.inheritEngineTools, false)
    assert.equal(stateJson.settings.coderEffort, 'medium')

    const notMod = await fetch(baseUrl + '/api/state', {
      headers: { 'x-openlife': csrf, 'if-none-match': etag },
    })
    assert.equal(notMod.status, 304)

    // Invalid SSE token rejected
    const badSse = await fetch(baseUrl + '/api/events?token=wrong')
    assert.equal(badSse.status, 400)

    // Valid SSE connection receives initial `ready` event and live `state` event on mutation
    const sseAbort = new AbortController()
    const sseRes = await fetch(baseUrl + '/api/events?token=' + encodeURIComponent(csrf), {
      signal: sseAbort.signal,
    })
    assert.equal(sseRes.status, 200)
    assert.ok(sseRes.headers.get('content-type')?.includes('text/event-stream'))

    const reader = sseRes.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    const nextEvent = async () => {
      while (!buffer.includes('\n\n')) {
        const { value, done } = await reader.read()
        if (done) throw new Error('SSE stream ended unexpectedly')
        buffer += decoder.decode(value, { stream: true })
      }
      const idx = buffer.indexOf('\n\n')
      const block = buffer.slice(0, idx)
      buffer = buffer.slice(idx + 2)
      const event = block.match(/^event:\s*(.+)$/m)?.[1]?.trim() || ''
      const dataStr = block.match(/^data:\s*(.+)$/m)?.[1]?.trim() || '{}'
      return { event, data: JSON.parse(dataStr) }
    }

    const readyEvt = await nextEvent()
    assert.equal(readyEvt.event, 'ready')
    assert.equal(typeof readyEvt.data.revision, 'number')
    assert.equal(typeof readyEvt.data.live, 'object')

    // Persist new settings fields via POST /api -> should push SSE `state` event
    const settingsRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-openlife': csrf },
      body: JSON.stringify({ type: 'settings', data: { coderEffort: 'medium', inheritEngineTools: true } }),
    })
    assert.equal(settingsRes.status, 200)
    const settingsPayload = await settingsRes.json()
    assert.equal(settingsPayload.state.settings.coderEffort, 'medium')
    assert.equal(settingsPayload.state.settings.inheritEngineTools, true)

    const stateEvt = await nextEvent()
    assert.equal(stateEvt.event, 'state')
    assert.ok(stateEvt.data.revision > readyEvt.data.revision)

    // Persist per-bot effort, coderEffort, inheritEngineTools
    const botRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-openlife': csrf },
      body: JSON.stringify({
        type: 'bot',
        data: {
          name: 'SSE 测试助手',
          role: '验证配置持久化',
          engine: 'antigravity',
          effort: 'high',
          coderEffort: 'low',
          inheritEngineTools: true,
        },
      }),
    })
    assert.equal(botRes.status, 200)
    const createdBot = (await botRes.json()).result
    assert.equal(createdBot.effort, 'high')
    assert.equal(createdBot.coderEffort, 'low')
    assert.equal(createdBot.inheritEngineTools, true)

    sseAbort.abort()
    await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-openlife': csrf },
      body: JSON.stringify({ type: 'shutdown', data: {} }),
    }).catch(() => {})
  } finally {
    try {
      child.kill()
    } catch {}
    await new Promise((r) => setTimeout(r, 150))
    rmSync(httpData, { recursive: true, force: true, maxRetries: 5 })
  }
})
