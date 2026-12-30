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
import { join, normalize, resolve } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'openlife-single-dev-'))
const fakeCodexHome = join(dir, 'fake-codex-home')
const fakeProjectDir = join(dir, 'my-project')
const fakeBinDir = join(dir, 'fake-bin')
mkdirSync(fakeCodexHome, { recursive: true })
mkdirSync(fakeProjectDir, { recursive: true })
mkdirSync(fakeBinDir, { recursive: true })

// Seed a realistic host Codex config.toml containing heavy + normal MCP servers and plugins
writeFileSync(
  join(fakeCodexHome, 'config.toml'),
  [
    'model = "gpt-5"',
    'notify = ["say", "done"]',
    'mcp_servers.root_extra.url = "http://127.0.0.1:9002"',
    'plugins.root_plugin.enabled = true',
    '',
    '[model_providers.custom]',
    'base_url = "https://example.invalid/v1"',
    '',
    '[mcp_servers.gmail]',
    'url = "http://127.0.0.1:9001"',
    '',
    '[mcp_servers.obelisk]',
    'command = "obelisk"',
    '',
    '[mcp_servers.browser]',
    'command = "browser-mcp"',
    '',
    '[plugins.node_repl]',
    'enabled = true',
    '',
    '[plugins.computer-use]',
    'enabled = true',
    '',
    '[plugins.unified-computer-use]',
    'enabled = true',
    '',
    '[plugins.notion-helper]',
    'enabled = true',
    '',
    '[features]',
    'apps = true',
    'undo = true',
    '',
  ].join('\n'),
  'utf8',
)

// Create a fake codex CLI script for testing runWorktreeCoder, converse cwd, steer, and developChange
const fakeCodexJs = join(fakeBinDir, 'fake-codex.mjs')
const codexLogFile = join(dir, 'codex-calls.log')
writeFileSync(
  fakeCodexJs,
  `import { appendFileSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const args = process.argv.slice(2)
const mode = process.env.FAKE_CODEX_MODE || 'normal'
const logPath = ${JSON.stringify(codexLogFile)}
appendFileSync(logPath, JSON.stringify({
  args,
  cwd: process.cwd(),
  codexHome: process.env.CODEX_HOME || '',
  mode,
}) + '\\n')

const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n')

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
let threadId = 'thr-' + Math.random().toString(36).slice(2, 8)
let turnId = 'turn-1'

rl.on('line', (line) => {
  if (!line.trim()) return
  let msg
  try { msg = JSON.parse(line) } catch { return }
  const { id, method, params } = msg
  if (method === 'initialize') {
    emit({ id, result: { capabilities: {} } })
    return
  }
  if (method === 'thread/start' || method === 'thread/resume') {
    if (params?.threadId) threadId = params.threadId
    emit({ id, result: { thread: { id: threadId } } })
    return
  }
  if (method === 'turn/steer') {
    appendFileSync(logPath, JSON.stringify({ steer: params }) + '\\n')
    emit({ id, result: { ok: true } })
    return
  }
  if (method === 'turn/start') {
    turnId = 'turn-' + Date.now()
    emit({ id, result: { turn: { id: turnId } } })
    if (mode === 'idle-hang') {
      // Emit one partial token update then go completely silent to trigger idle watchdog
      emit({
        method: 'thread/tokenUsage/updated',
        params: {
          threadId,
          turnId,
          tokenUsage: {
            last: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
            total: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
          },
        },
      })
      return
    }
    if (mode === 'wip-fail') {
      const marker = join(process.cwd(), 'wip-draft.txt')
      writeFileSync(marker, 'partial work\\n', 'utf8')
      emit({
        method: 'turn/completed',
        params: {
          threadId,
          turn: { id: turnId, status: 'failed', error: { message: 'simulated failure after edit' } },
        },
      })
      return
    }
    if (mode === 'wip-resume-check') {
      const marker = join(process.cwd(), 'wip-draft.txt')
      const kept = existsSync(marker) ? readFileSync(marker, 'utf8').trim() : 'MISSING'
      emit({
        method: 'item/completed',
        params: {
          threadId,
          turnId,
          item: { type: 'agentMessage', text: JSON.stringify({ reason: 'saw:' + kept }) },
        },
      })
      emit({
        method: 'turn/completed',
        params: { threadId, turn: { id: turnId, status: 'completed' } },
      })
      return
    }
    if (mode === 'keepalive') {
      let step = 0
      const timer = setInterval(() => {
        step++
        emit({
          method: 'item/started',
          params: {
            threadId,
            turnId,
            item: { type: 'functionCall', name: step === 1 ? 'code_mode.exec' : 'code_mode.wait', input: { cmd: 'echo ' + step } },
          },
        })
        if (step >= 9) {
          clearInterval(timer)
          emit({
            method: 'thread/tokenUsage/updated',
            params: {
              threadId,
              turnId,
              tokenUsage: {
                last: { inputTokens: 40, outputTokens: 20, totalTokens: 60 },
                total: { inputTokens: 250, outputTokens: 130, totalTokens: 380 },
              },
            },
          })
          emit({
            method: 'item/completed',
            params: { threadId, turnId, item: { type: 'agentMessage', text: 'kept-alive' } },
          })
          emit({
            method: 'turn/completed',
            params: { threadId, turnId, turn: { id: turnId, status: 'completed' } },
          })
        }
      }, 150)
      return
    }
    emit({
      method: 'item/completed',
      params: { threadId, turnId, item: { type: 'agentMessage', text: JSON.stringify({ cwd: process.cwd() }) } },
    })
    emit({
      method: 'turn/completed',
      params: { threadId, turn: { id: turnId, status: 'completed' } },
    })
    return
  }
  if (id !== undefined) emit({ id, result: {} })
})
`,
  'utf8',
)

// Fake gh CLI for testing read-only ctx.github connected behavior
const fakeGhLog = join(dir, 'gh-calls.log')
const fakeGhShim = join(fakeBinDir, process.platform === 'win32' ? 'gh.cmd' : 'gh')
const fakeGhScript = join(fakeBinDir, 'fake-gh.mjs')
writeFileSync(
  fakeGhScript,
  `import { appendFileSync } from 'node:fs'
const args = process.argv.slice(2)
appendFileSync(${JSON.stringify(fakeGhLog)}, JSON.stringify(args) + '\\n')
const endpoint = args.at(-1) || ''
if (endpoint.startsWith('user/repos')) {
  console.log(JSON.stringify([{
    full_name: 'octo/demo',
    name: 'demo',
    owner: { login: 'octo' },
    private: false,
    description: 'Demo repo',
    language: 'JavaScript',
    stargazers_count: 7,
    updated_at: '2026-12-01T00:00:00Z',
    html_url: 'https://github.com/octo/demo',
  }]))
} else if (endpoint.includes('/pulls?')) {
  console.log(JSON.stringify([{
    number: 42,
    title: 'Add single layer dev',
    state: 'open',
    draft: false,
    user: { login: 'octo' },
    updated_at: '2026-12-02T00:00:00Z',
    html_url: 'https://github.com/octo/demo/pull/42',
    base: { ref: 'main' },
  }]))
} else if (endpoint.includes('/issues?')) {
  console.log(JSON.stringify([
    { number: 10, title: 'Real issue', state: 'open', user: { login: 'octo' }, labels: [{ name: 'bug' }], updated_at: '2026-12-03T00:00:00Z', html_url: 'https://github.com/octo/demo/issues/10' },
    { number: 11, title: 'PR disguised as issue', state: 'open', pull_request: {}, user: { login: 'octo' } },
  ]))
} else {
  console.error('unexpected endpoint: ' + endpoint)
  process.exit(1)
}
`,
  'utf8',
)
if (process.platform === 'win32') {
  writeFileSync(fakeGhShim, `@echo off\r\n"${process.execPath}" "${fakeGhScript}" %*\r\n`, 'utf8')
} else {
  writeFileSync(fakeGhShim, `#!/bin/sh\nexec "${process.execPath}" "${fakeGhScript}" "$@"\n`, {
    encoding: 'utf8',
    mode: 0o755,
  })
}

process.env.OPENLIFE_DATA = dir
process.env.CODEX_HOME = fakeCodexHome
process.env.PATH = fakeBinDir + (process.platform === 'win32' ? ';' : ':') + (process.env.PATH || '')

const { db, seed, put, get, all } = await import('../lib/store.mjs')
const {
  settings,
  saveBot,
  propose,
  developerBots,
  botCanDevelop,
} = await import('../lib/domain.mjs')
const {
  sanitizeCodexConfig,
  listHostPlugins,
  prepareCodexHome,
  refreshEngines,
  DEFAULT_CODER_EFFORT,
} = await import('../lib/engines.mjs')
const {
  converse,
  runWorktreeCoder,
  closeConversations,
  steerConversation,
  DEFAULT_CODER_EFFORT: CONV_DEFAULT_CODER_EFFORT,
} = await import('../lib/conversation.mjs')
const {
  ensureDevWorkspace,
  resetDevWorkspace,
  hasDevWorkspace,
  checkDevWorkspace,
  proposeDevWorkspace,
  developChange,
} = await import('../lib/evolution.mjs')
const { createTools } = await import('../lib/tools.mjs')
const { createExtensionContext } = await import('../lib/extensions.mjs')
const { dispatchAsyncDevelop, steerCard, promptFor } = await import('../lib/agent.mjs')
const { chat } = await import('../lib/continuity.mjs')

const readLogs = (file) =>
  existsSync(file)
    ? readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : []

function clearLog(file) {
  if (existsSync(file)) unlinkSync(file)
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createServer()
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      srv.close(() => resolvePort(addr.port))
    })
    srv.on('error', reject)
  })
}

after(() => {
  closeConversations()
  try {
    resetDevWorkspace('assistant')
    for (const b of all('bots')) resetDevWorkspace(b.id)
  } catch {}
  db.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

test('1. botCanDevelop / developerBots fallback to chef until a developer bot exists, and saveBot validates fields', () => {
  seed('codex')
  assert.equal(DEFAULT_CODER_EFFORT, 'medium')
  assert.equal(CONV_DEFAULT_CODER_EFFORT, 'medium')
  assert.equal(settings().coderEffort, 'medium')

  const chef = get('bots', 'assistant')
  const helper = saveBot({
    name: '健康管家',
    role: '记录饮食与睡眠',
    engine: 'codex',
    model: '',
  })

  // No canDevelop bot yet -> chef falls back as the developer bot; others cannot develop
  assert.deepEqual(developerBots(), [])
  assert.equal(botCanDevelop(chef), true)
  assert.equal(botCanDevelop(helper), false)

  // Save a developer bot with projectPath and allowedPlugins (dedup, safe filter, cap 20)
  const devBot = saveBot({
    name: '研发助手',
    role: '维护 OpenLife 与本地项目',
    engine: 'codex',
    model: '',
    canDevelop: true,
    projectPath: fakeProjectDir,
    allowedPlugins: [
      'gmail',
      'Gmail',
      'bad plugin name!',
      '../escape',
      ...Array.from({ length: 25 }, (_, i) => `p${i}`),
    ],
  })
  assert.equal(devBot.canDevelop, true)
  assert.equal(devBot.projectPath, normalize(fakeProjectDir))
  assert.equal(devBot.allowedPlugins[0], 'gmail')
  assert.equal(devBot.allowedPlugins.length, 20)
  assert.ok(!devBot.allowedPlugins.some((x) => x.includes(' ') || x.includes('/')))

  // Invalid projectPath rejected
  assert.throws(
    () =>
      saveBot({
        id: devBot.id,
        name: devBot.name,
        role: devBot.role,
        engine: 'codex',
        model: '',
        projectPath: 'relative/path',
      }),
    /绝对路径/,
  )
  assert.throws(
    () =>
      saveBot({
        id: devBot.id,
        name: devBot.name,
        role: devBot.role,
        engine: 'codex',
        model: '',
        projectPath: join(dir, 'does-not-exist'),
      }),
    /不存在/,
  )

  // Editing without specifying canDevelop / projectPath / allowedPlugins preserves them
  const edited = saveBot({
    id: devBot.id,
    name: '研发助手',
    role: '维护 OpenLife 与本地项目（更新）',
    engine: 'codex',
    model: '',
  })
  assert.equal(edited.canDevelop, true)
  assert.equal(edited.projectPath, normalize(fakeProjectDir))
  assert.equal(edited.allowedPlugins.length, 20)

  // Once an active canDevelop bot exists -> STRICT separation (chef is no longer dev!)
  assert.equal(developerBots().length, 1)
  assert.equal(developerBots()[0].id, devBot.id)
  assert.equal(botCanDevelop(devBot), true)
  assert.equal(botCanDevelop(chef), false)
  assert.equal(botCanDevelop(helper), false)

  // propose(bot_create) forwards canDevelop, projectPath, allowedPlugins
  const draft = propose('bot_create', {
    name: '前端开发',
    role: '构建扩展页面',
    engine: 'codex',
    canDevelop: true,
    projectPath: fakeProjectDir,
    allowedPlugins: ['obelisk'],
  })
  assert.equal(draft.canDevelop, true)
  assert.equal(draft.projectPath, normalize(fakeProjectDir))
  assert.deepEqual(draft.allowedPlugins, ['obelisk'])

  // Paused developer bot is ignored -> chef regains fallback
  put('bots', { ...edited, paused: true })
  assert.deepEqual(developerBots(), [])
  assert.equal(botCanDevelop(get('bots', 'assistant')), true)

  // Restore active state for subsequent checks or leave clean for next tests
  put('bots', { ...edited, paused: false })
  assert.equal(botCanDevelop(get('bots', 'assistant')), false)
})

test('2. non-developer bots cannot see or invoke openlife_self and get handoff guidance in prompts', async () => {
  const chef = get('bots', 'assistant')
  const ac = new AbortController()
  const card = put('cards', {
    bot: chef.id,
    state: 'running',
    trigger: 'owner',
    request: '帮我新建一个记账页面',
    route: [chef.id],
    files: [],
    photo: '',
    title: '建页面',
    type: 'result',
    body: '',
  })

  // Currently there is an active canDevelop bot from test 1, so chef is non-developer
  const chefTools = createTools(chef, card, ac.signal)
  assert.ok(!chefTools.definitions.some((d) => d.name === 'openlife_self'))
  await assert.rejects(
    () => chefTools.call('openlife_self', { op: 'list_versions' }),
    /不支持的工具或参数|不是开发助手/,
  )
  await assert.rejects(
    () => chefTools.call('openlife_self', { op: 'check' }),
    /不支持的工具或参数|不是开发助手/,
  )

  const prompt = promptFor(card, chef, [], { mem: {}, injectMem: false })
  assert.match(prompt, /非开发助手/)
  assert.match(prompt, /openlife_team\(op:"message"\)/)
  assert.match(prompt, /研发助手/)

  // Delegated mode also strips openlife_self from non-dev bots
  const { id: _cardId, ...cardBase } = card
  const delegatedCard = put('cards', {
    ...cardBase,
    trigger: 'handoff',
    delegated: true,
    reportTo: '',
  })
  const delegatedTools = createTools(chef, delegatedCard, ac.signal)
  assert.ok(!delegatedTools.definitions.some((d) => d.name === 'openlife_self'))
})

test('3. sanitizeCodexConfig strips plugins/mcp_servers, blocks heavy items, and allowlists precisely; listHostPlugins tags heavy items', () => {
  const raw = readFileSync(join(fakeCodexHome, 'config.toml'), 'utf8')

  // Default pure mode: strips all plugins & mcp_servers, strips notify, preserves model_providers, forces apps=false
  const pure = sanitizeCodexConfig(raw)
  assert.ok(pure.includes('[model_providers.custom]'))
  assert.ok(!pure.includes('notify ='))
  assert.ok(!pure.includes('[mcp_servers.'))
  assert.ok(!pure.includes('[plugins.'))
  assert.ok(!pure.includes('mcp_servers.root_extra'))
  assert.ok(!pure.includes('plugins.root_plugin'))
  assert.ok(pure.includes('apps = false'))
  assert.ok(pure.includes('undo = true'))

  // Precision allowlist: keeps ONLY case-insensitive exact match
  const allowGmail = sanitizeCodexConfig(raw, {
    inheritEngineTools: false,
    allowedPlugins: ['GMAIL', 'notion-helper'],
  })
  assert.ok(allowGmail.includes('[mcp_servers.gmail]'))
  assert.ok(allowGmail.includes('[plugins.notion-helper]'))
  assert.ok(!allowGmail.includes('[mcp_servers.obelisk]'))
  assert.ok(!allowGmail.includes('[mcp_servers.browser]'))
  assert.ok(!allowGmail.includes('[plugins.node_repl]'))
  assert.ok(!allowGmail.includes('[plugins.computer-use]'))
  assert.ok(!allowGmail.includes('[plugins.unified-computer-use]'))
  assert.ok(allowGmail.includes('apps = false'))

  // Inherit mode still blocks heavy items (including @suffix bundled plugins) unless explicitly listed
  const inherited = sanitizeCodexConfig(raw, { inheritEngineTools: true })
  assert.ok(inherited.includes('[mcp_servers.gmail]'))
  assert.ok(inherited.includes('[mcp_servers.obelisk]'))
  assert.ok(!inherited.includes('[mcp_servers.browser]'))
  assert.ok(!inherited.includes('[plugins.node_repl]'))
  assert.ok(!inherited.includes('[plugins.computer-use]'))
  assert.ok(!inherited.includes('[plugins.unified-computer-use]'))

  const suffixedRaw = [
    '[plugins."browser@openai-bundled"]',
    'enabled = true',
    '[plugins."computer-use@openai-bundled"]',
    'enabled = true',
    '[plugins."documents@openai-primary-runtime"]',
    'enabled = true',
  ].join('\n')
  const suffixedSanitized = sanitizeCodexConfig(suffixedRaw, { inheritEngineTools: true })
  assert.ok(!suffixedSanitized.includes('browser@openai-bundled'))
  assert.ok(!suffixedSanitized.includes('computer-use@openai-bundled'))
  assert.ok(suffixedSanitized.includes('documents@openai-primary-runtime'))

  const prevCfg = process.env.CODEX_HOME
  const sufDir = mkdtempSync(join(dir, 'codex-suf-'))
  writeFileSync(join(sufDir, 'config.toml'), suffixedRaw, 'utf8')
  try {
    process.env.CODEX_HOME = sufDir
    const sufList = listHostPlugins('codex')
    const sufMap = Object.fromEntries(sufList.items.map((x) => [x.name, x]))
    assert.equal(sufMap['browser@openai-bundled']?.heavy, true)
    assert.equal(sufMap['computer-use@openai-bundled']?.heavy, true)
    assert.equal(sufMap['documents@openai-primary-runtime']?.heavy, false)
  } finally {
    process.env.CODEX_HOME = prevCfg
  }

  // Explicitly allowlisting a heavy plugin permits ONLY that one
  const allowBrowser = sanitizeCodexConfig(raw, {
    inheritEngineTools: false,
    allowedPlugins: ['browser'],
  })
  assert.ok(allowBrowser.includes('[mcp_servers.browser]'))
  assert.ok(!allowBrowser.includes('[plugins.computer-use]'))
  assert.ok(!allowBrowser.includes('[mcp_servers.gmail]'))

  // prepareCodexHome forwards allowedPlugins
  const targetHome = join(dir, 'custom-codex-home')
  prepareCodexHome({ sourceHome: fakeCodexHome, targetHome, allowedPlugins: ['obelisk'] })
  const written = readFileSync(join(targetHome, 'config.toml'), 'utf8')
  assert.ok(written.includes('[mcp_servers.obelisk]'))
  assert.ok(!written.includes('[mcp_servers.gmail]'))

  // listHostPlugins tags heavy items and handles missing/non-codex gracefully
  const listed = listHostPlugins('codex')
  assert.equal(listed.engine, 'codex')
  const byName = Object.fromEntries(listed.items.map((x) => [x.name, x]))
  assert.equal(byName.gmail?.kind, 'mcp')
  assert.equal(byName.gmail?.heavy, false)
  assert.equal(byName['notion-helper']?.kind, 'plugin')
  assert.equal(byName['notion-helper']?.heavy, false)
  assert.equal(byName.browser?.heavy, true)
  assert.equal(byName.node_repl?.heavy, true)
  assert.equal(byName['computer-use']?.heavy, true)
  assert.equal(byName['unified-computer-use']?.heavy, true)
  assert.equal(byName.root_extra?.kind, 'mcp')
  assert.equal(byName.root_plugin?.kind, 'plugin')

  assert.deepEqual(listHostPlugins('claude'), { engine: 'claude', items: [] })

  const prevCodexHome = process.env.CODEX_HOME
  try {
    process.env.CODEX_HOME = join(dir, 'nonexistent-codex-home')
    assert.deepEqual(listHostPlugins('codex'), { engine: 'codex', items: [] })
  } finally {
    process.env.CODEX_HOME = prevCodexHome
  }
})

test('4. persistent dev workspace lifecycle, fast extension-only check/propose, and resident cwd forwarding', async () => {
  const devBot = all('bots').find((b) => b.canDevelop)
  assert.ok(devBot)
  const ws = ensureDevWorkspace(devBot.id)
  assert.equal(ws.persistent, true)
  assert.equal(hasDevWorkspace(devBot.id), true)
  assert.ok(existsSync(ws.dir))

  // Creating a pure extension inside the persistent workspace triggers the fast path (rehearsed: false)
  const extDir = join(ws.dir, 'extensions', 'quick_probe')
  mkdirSync(extDir, { recursive: true })
  writeFileSync(
    join(extDir, 'manifest.json'),
    JSON.stringify({
      id: 'quick_probe',
      bot: devBot.id,
      title: '快速测试扩展',
      summary: '验证极速校验路径',
      version: '1.0.0',
      ui: { entry: 'page.jsx', navLabel: '测试' },
    }),
    'utf8',
  )
  writeFileSync(
    join(extDir, 'page.jsx'),
    'export default function QuickProbePage() { return <div>ok</div> }\n',
    'utf8',
  )

  const checkRes = await checkDevWorkspace(devBot, { surface: 'full' })
  assert.equal(checkRes.ok, true, checkRes.error)
  assert.equal(checkRes.fastPath, true)
  assert.equal(checkRes.rehearsed, false)
  assert.ok(checkRes.files.some((f) => f.startsWith('extensions/quick_probe/')))

  const draft = await proposeDevWorkspace(devBot, {
    title: '新增快速测试扩展',
    body: '验证单层开发直接提案',
  })
  assert.equal(draft.type, 'app_edit')
  assert.equal(draft.action.checks.fastPath, true)
  assert.equal(draft.action.checks.rehearsed, false)
  assert.equal(hasDevWorkspace(devBot.id), true, 'propose must keep persistent workspace')

  // openlife_self(op: 'check' | 'propose') works for the developer bot
  const ac = new AbortController()
  const card = put('cards', {
    bot: devBot.id,
    state: 'running',
    trigger: 'owner',
    request: '检查并提交扩展',
    route: [devBot.id],
    files: [],
    photo: '',
    title: '开发任务',
    type: 'result',
    body: '',
  })
  const devTools = createTools(devBot, card, ac.signal)
  const toolDef = devTools.definitions.find((d) => d.name === 'openlife_self')
  assert.ok(toolDef)
  assert.ok(toolDef.inputSchema.properties.op.enum.includes('check'))
  assert.ok(toolDef.inputSchema.properties.op.enum.includes('propose'))
  const toolCheck = await devTools.call('openlife_self', { op: 'check', surface: 'full' })
  assert.equal(toolCheck.ok, true)
  assert.equal(toolCheck.fastPath, true)
  const toolPropose = await devTools.call('openlife_self', {
    op: 'propose',
    title: '工具提交快速测试扩展',
    body: '单层提交流程',
  })
  assert.equal(toolPropose.staged, true)
  assert.equal(devTools.proposal?.type, 'app_edit')

  // resetDevWorkspace removes persistent directory cleanly
  const resetRes = resetDevWorkspace(devBot.id)
  assert.equal(resetRes.ok, true)
  assert.equal(resetRes.existed, true)
  assert.equal(hasDevWorkspace(devBot.id), false)
  assert.equal(existsSync(ws.dir), false)

  // Resident converse() and chat() forward custom cwd and recreate pool worker when cwd changes
  clearLog(codexLogFile)
  const cwdA = join(dir, 'cwd-a')
  const cwdB = join(dir, 'cwd-b')
  mkdirSync(cwdA, { recursive: true })
  mkdirSync(cwdB, { recursive: true })
  const binary = [process.execPath, fakeCodexJs]
  const session = {}
  const env = { ...process.env, FAKE_CODEX_MODE: 'normal' }
  try {
    const r1 = await converse(devBot, binary, env, 'hello a', null, null, session, null, { cwd: cwdA })
    assert.equal(resolve(JSON.parse(r1).cwd), resolve(cwdA))
    const r2 = await converse(devBot, binary, env, 'hello b', null, null, session, null, { cwd: cwdB })
    assert.equal(resolve(JSON.parse(r2).cwd), resolve(cwdB))
    const calls = readLogs(codexLogFile).filter((x) => Array.isArray(x.args))
    assert.equal(calls.length, 2, 'changing cwd must recreate pooled resident conversation')
    assert.equal(resolve(calls[0].cwd), resolve(cwdA))
    assert.equal(resolve(calls[1].cwd), resolve(cwdB))
  } finally {
    closeConversations()
  }

  // Safe steerConversation returns false when no active turn exists
  assert.equal(await steerConversation(devBot.id, 'change direction'), false)
  const { id: _devCardId, ...devCardBase } = card
  await assert.rejects(() => steerCard(put('cards', { ...devCardBase, state: 'done' }), 'hi'), /不在运行中/)

  // chat() passes cwd through to runAgent -> converse (using fake codex via PATH? verify via direct runAgent fallback if codex bin available)
  await refreshEngines()
  assert.equal(typeof chat, 'function')
})

test('5. runWorktreeCoder forces isolated mode (no plugins/apps) and enforces inactivity watchdog with usage flush', async () => {
  clearLog(codexLogFile)
  const coderBot = {
    id: 'coder-isolated',
    engine: 'codex',
    model: '',
    inheritEngineTools: true,
    allowedPlugins: ['gmail', 'browser'],
  }
  const binary = [process.execPath, fakeCodexJs]
  const coderCwd = join(dir, 'coder-ws')
  mkdirSync(coderCwd, { recursive: true })

  // Keepalive mode: emits progress every 150ms for ~1.35s, staying alive well past 800ms idleTimeoutMs
  const progressEvents = []
  const keepaliveOut = await runWorktreeCoder(
    coderBot,
    binary,
    { ...process.env, FAKE_CODEX_MODE: 'keepalive' },
    'run keepalive',
    {
      cwd: coderCwd,
      idleTimeoutMs: 800,
      maxTimeoutMs: 6000,
      onProgress: (evt) => progressEvents.push(evt),
    },
  )
  assert.equal(keepaliveOut, 'kept-alive')
  assert.ok(
    progressEvents.some((e) => e.label === '正在执行命令'),
    'code_mode.exec should map to readable Chinese label',
  )
  assert.ok(
    progressEvents.some((e) => e.label === '正在等待命令输出'),
    'code_mode.wait should map to readable Chinese label',
  )
  const keepaliveLog = readLogs(codexLogFile).find((x) => Array.isArray(x.args))
  assert.ok(keepaliveLog.args.includes('--disable'))
  assert.ok(keepaliveLog.args.includes('apps'))
  assert.ok(keepaliveLog.args.includes('plugins'))

  // Idle watchdog: stops when silent past idleTimeoutMs and flushes partial usage
  const beforeUsage = all('usage').reduce((sum, u) => sum + Number(u.total || 0), 0)
  await assert.rejects(
    () =>
      runWorktreeCoder(
        coderBot,
        binary,
        { ...process.env, FAKE_CODEX_MODE: 'idle-hang' },
        'hang forever',
        { cwd: coderCwd, idleTimeoutMs: 400, maxTimeoutMs: 5000 },
      ),
    /无响应.*已保留当前工作区/,
  )
  const afterUsage = all('usage').reduce((sum, u) => sum + Number(u.total || 0), 0)
  assert.ok(afterUsage - beforeUsage >= 120, 'partial usage must be flushed on idle timeout')
})

test('6. developChange preserves wipDir on error and resumes via resumeDir; dispatchAsyncDevelop records wipDir', async () => {
  const devBot = all('bots').find((b) => b.canDevelop)
  const prevMode = process.env.FAKE_CODEX_MODE
  try {
    refreshEngines(() => ({
      codex: [process.execPath, fakeCodexJs],
      gh: [process.execPath, fakeGhScript],
    }))

    const devCard = put('cards', {
      bot: devBot.id,
      state: 'running',
      trigger: 'owner',
      request: '测试失败保留半成品',
      route: [devBot.id],
      files: [],
      photo: '',
      title: 'WIP 测试',
      type: 'result',
      body: '',
    })
    process.env.FAKE_CODEX_MODE = 'wip-fail'
    let capturedErr = null
    try {
      await developChange(devCard, devBot, '测试失败保留半成品', new AbortController().signal, 'full')
    } catch (err) {
      capturedErr = err
    }
    assert.ok(capturedErr, 'expected developChange to throw on simulated failure')
    assert.ok(
      capturedErr.wipDir,
      'error must carry wipDir when workspace has changes; got error: ' + capturedErr.message,
    )
    assert.ok(existsSync(join(capturedErr.wipDir, 'wip-draft.txt')), 'wip draft file must be preserved')

    // Resume via resumeDir sees the preserved wip-draft.txt
    process.env.FAKE_CODEX_MODE = 'wip-resume-check'
    const resumed = await developChange(
      devCard,
      devBot,
      '继续上次的半成品',
      new AbortController().signal,
      'full',
      { resumeDir: capturedErr.wipDir },
    )
    assert.equal(resumed.type, 'result')
    assert.match(resumed.body, /saw:partial work/)

    // Clean up preserved temp wipDir
    rmSync(capturedErr.wipDir, { recursive: true, force: true, maxRetries: 4 })
    rmSync(capturedErr.wipDir + '.baseline.json', { force: true })

    // dispatchAsyncDevelop stores wipDir and appends retry hint on failure
    const parentCard = put('cards', {
      bot: devBot.id,
      state: 'done',
      trigger: 'owner',
      request: '异步开发测试',
      route: [devBot.id],
      files: [],
      photo: '',
      title: '异步测试',
      type: 'result',
      body: '',
    })
    const fakeWip = join(dir, 'fake-wip-dir')
    mkdirSync(fakeWip, { recursive: true })
    let seenResumeDir = ''
    const dispatched = dispatchAsyncDevelop(devBot, parentCard, {
      task: '模拟异步失败保留工作区',
      resumeDir: fakeWip,
      _developFn: async (_card, _bot, _task, _sig, _surface, opts) => {
        seenResumeDir = opts?.resumeDir || ''
        const err = new Error('模拟中断')
        err.wipDir = fakeWip
        throw err
      },
    })
    await dispatched.promise
    assert.equal(seenResumeDir, fakeWip)
    const bgCard = get('cards', dispatched.cardId)
    assert.equal(bgCard.state, 'error')
    assert.equal(bgCard.wipDir, fakeWip)
    assert.match(bgCard.body, /已保留半成品工作区/)
  } finally {
    process.env.FAKE_CODEX_MODE = prevMode
    refreshEngines()
  }
})

test('7. createExtensionContext exposes read-only ctx.github with connected and disconnected graceful handling', async () => {
  clearLog(fakeGhLog)
  const devBot = all('bots').find((b) => b.canDevelop)
  const ctx = createExtensionContext({ id: 'ext_gh_test', bot: devBot.id })
  assert.ok(ctx.github)
  assert.equal(Object.isFrozen(ctx.github), true)
  // Strictly read-only: no write/delete/mutate methods exposed
  assert.equal(ctx.github.createIssue, undefined)
  assert.equal(ctx.github.createPull, undefined)
  assert.equal(ctx.github.push, undefined)

  // Disconnected by default
  assert.equal(ctx.github.connected(), false)
  assert.equal(ctx.github.account(), null)
  const discRepos = await ctx.github.listRepos(5)
  assert.equal(discRepos.ok, false)
  assert.deepEqual(discRepos.items, [])
  assert.match(discRepos.error, /未连接|未开启/)

  // Connected + bot.github = true -> validates repo & uses strictly GET via gh api
  const prevSettings = get('settings', 'main') || { id: 'main' }
  put('settings', { ...prevSettings, github: 'octo' })
  put('bots', { ...get('bots', devBot.id), github: true })
  refreshEngines(() => ({
    codex: [process.execPath, fakeCodexJs],
    gh: [process.execPath, fakeGhScript],
  }))
  try {
    assert.equal(ctx.github.connected(), true)
    assert.equal(ctx.github.account(), 'octo')

    const badRepo = await ctx.github.listPulls('not-a-repo')
    assert.equal(badRepo.ok, false)
    assert.match(badRepo.error, /owner\/repo/)

    const repos = await ctx.github.listRepos(5)
    assert.equal(repos.ok, true)
    assert.equal(repos.items[0].full_name, 'octo/demo')

    const pulls = await ctx.github.listPulls('octo/demo', { state: 'open', limit: 5 })
    assert.equal(pulls.ok, true)
    assert.equal(pulls.items[0].number, 42)

    const issues = await ctx.github.listIssues('octo/demo', { state: 'open', limit: 5 })
    assert.equal(issues.ok, true)
    assert.equal(issues.items.length, 1, 'PR items must be filtered out of listIssues')
    assert.equal(issues.items[0].number, 10)

    const ghCalls = readLogs(fakeGhLog)
    assert.ok(ghCalls.length >= 3)
    for (const args of ghCalls) {
      assert.ok(args.includes('--method') && args[args.indexOf('--method') + 1] === 'GET')
    }
  } finally {
    put('settings', prevSettings)
    put('bots', { ...get('bots', devBot.id), github: false })
    refreshEngines()
  }
})

test('8. server.mjs exposes GET /api/host-plugins, POST /api steer & resetDevWorkspace, and bot dev fields in snapshot', async () => {
  const httpData = mkdtempSync(join(dir, 'http-dev-'))
  const port = await freePort()
  const baseUrl = `http://127.0.0.1:${port}`
  const childEnv = {
    ...process.env,
    OPENLIFE_DATA: httpData,
    OPENLIFE_PORT: String(port),
    CODEX_HOME: fakeCodexHome,
    PATH: '',
  }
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

    // GET /api/host-plugins rejects missing auth and returns tagged plugins when authenticated
    const unauth = await fetch(baseUrl + '/api/host-plugins?engine=codex')
    assert.equal(unauth.status, 400)
    const pluginsRes = await fetch(baseUrl + '/api/host-plugins?engine=codex', {
      headers: { 'x-openlife': csrf },
    })
    assert.equal(pluginsRes.status, 200)
    const pluginsJson = await pluginsRes.json()
    assert.equal(pluginsJson.engine, 'codex')
    assert.ok(pluginsJson.items.some((x) => x.name === 'gmail' && x.heavy === false))
    assert.ok(pluginsJson.items.some((x) => x.name === 'browser' && x.heavy === true))

    // snapshot() exposes canDevelop, projectPath, allowedPlugins, hasDevWorkspace on bots
    const stateRes = await fetch(baseUrl + '/api/state', { headers: { 'x-openlife': csrf } })
    const stateJson = await stateRes.json()
    const bot0 = stateJson.bots[0]
    assert.equal(typeof bot0.canDevelop, 'boolean')
    assert.equal(typeof bot0.projectPath, 'string')
    assert.ok(Array.isArray(bot0.allowedPlugins))
    assert.equal(typeof bot0.hasDevWorkspace, 'boolean')

    // POST /api type: 'resetDevWorkspace' succeeds gracefully
    const resetRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-openlife': csrf },
      body: JSON.stringify({ type: 'resetDevWorkspace', data: { botId: bot0.id } }),
    })
    assert.equal(resetRes.status, 200)
    const resetJson = await resetRes.json()
    assert.equal(resetJson.result.ok, true)

    // POST /api type: 'card', op: 'steer' returns error cleanly on non-running card
    const existingCard = stateJson.cards[0]
    const steerRes = await fetch(baseUrl + '/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-openlife': csrf },
      body: JSON.stringify({
        type: 'card',
        data: { id: existingCard?.id || 'missing-id', op: 'steer', text: '改成蓝色主题' },
      }),
    })
    assert.ok([400, 404].includes(steerRes.status))
  } finally {
    child.kill()
    await new Promise((r) => child.once('exit', r))
    rmSync(httpData, { recursive: true, force: true, maxRetries: 5 })
  }
})
