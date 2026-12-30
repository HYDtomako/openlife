import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  cleanEngineError,
  clearAgyModelCache,
  parseAgyModels,
  resolveAgyModel,
  selectEngineModel,
  validateEngineModel,
} from '../lib/engine-model.mjs'
import { clearCodexModelCache } from '../lib/codex-model.mjs'

const dir = mkdtempSync(join(tmpdir(), 'openlife-model-test-'))
process.env.OPENLIFE_DATA = dir
process.env.CODEX_HOME = join(dir, 'fake-codex')
const { db } = await import('../lib/store.mjs')
const { closeConversations, cliModelArgs } = await import('../lib/conversation.mjs')
const { refreshEngines, runAgent, runCoder } = await import('../lib/engines.mjs')
const fixture = fileURLToPath(new URL('./fixtures/model-cli.mjs', import.meta.url))
const binary = (engine, mode = 'ok') => [process.execPath, fixture, engine, join(dir, mode + '.log'), mode]
const configure = (engine, mode) => refreshEngines(() => ({ [engine]: binary(engine, mode) }))
const lookups = (mode) => readFileSync(join(dir, mode + '.log'), 'utf8').trim().split('\n').length

after(() => {
  closeConversations()
  db.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

const models = [
  { id: 'gemini-4-neon-high', displayName: 'Gemini Neon (High)' },
  { id: 'claude-opus-5-5-medium', displayName: 'Claude Opus 5.5 (Medium)' },
  { id: 'gemini-pro-orchestrator-neon', displayName: 'Orchestrator (Neon)' },
]
const agy = { id: 'agy', engine: 'antigravity', model: 'Gemini Neon High' }
const claude = { id: 'claude', engine: 'claude', model: 'Claude Opus 5.5 (Medium)' }

test('agy models parses tab-separated rows and skips headers, noise and incomplete rows', () => {
  const rows = models.map(({ id, displayName }) => '  ' + id + '\t' + displayName + ' ')
  const raw = ['ID\tName', 'notice', '', '\tNo ID', 'missing-name\t', ...rows].join('\r\n')
  assert.deepEqual(parseAgyModels(raw), models)
  assert.deepEqual(parseAgyModels('\x1b[32mfoo\x1b[0m\tBar'), [{ id: 'foo', displayName: 'Bar' }])
})

test('Antigravity prefers ID, then exact display name, then normalized ID or display name', () => {
  for (const { id, displayName } of models) {
    assert.equal(resolveAgyModel(id, models), id)
    assert.equal(resolveAgyModel(displayName, models), id)
  }
  assert.equal(resolveAgyModel('Gemini Neon High', models), models[0].id)
  assert.equal(resolveAgyModel(' GEMINI 4--NEON high ', models), models[0].id)
  assert.equal(resolveAgyModel('claude opus 5.5 medium', models), models[1].id)
  assert.equal(resolveAgyModel('claude opus5.5（Medium）', models), models[1].id)
  const collisions = [{ id: 'a', displayName: 'demo-v2' }, { id: 'b', displayName: 'Demo V2' }]
  assert.equal(resolveAgyModel('Demo V2', collisions), 'b')
  assert.equal(resolveAgyModel('demo-v2', [...collisions, { id: 'demo-v2', displayName: 'c' }]), 'demo-v2')
  assert.throws(() => resolveAgyModel('typo', models), /typo.*可用.*gemini-4-neon-high.*claude-opus.*orchestrator/)
})

test('agy caches successful concurrent lookups for five minutes and isolates caller cancellation', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const context = { binary: binary(agy.engine, 'cache'), cwd: dir }
  const controller = new AbortController()
  const pending = selectEngineModel(agy, { ...context, signal: controller.signal })
  const second = selectEngineModel({ ...agy, model: claude.model }, context)
  controller.abort()
  await assert.rejects(pending, /已取消/)
  assert.equal(await second, models[1].id)
  assert.equal(await selectEngineModel(agy, context), models[0].id)
  assert.equal(lookups('cache'), 1)
  t.mock.timers.tick(300_000)
  await selectEngineModel(agy, context)
  assert.equal(lookups('cache'), 2)
})

test('agy retries failed and malformed lookups without exposing raw CLI errors', async () => {
  for (const mode of ['offline', 'empty-list']) {
    for (let i = 0; i < 2; i++) {
      await assert.rejects(selectEngineModel(agy, { binary: binary(agy.engine, mode) }), (error) => {
        assert.match(error.message, /模型列表/)
        assert.doesNotMatch(error.message, /private diagnostic/)
        return true
      })
    }
    assert.equal(lookups(mode), 2)
  }
})

test('blank models omit --model and Claude passes even unknown names through unchanged', async () => {
  for (const engine of ['codex', 'claude', 'antigravity']) {
    for (const model of [undefined, '', '   ']) assert.deepEqual(await cliModelArgs({ engine, model }), [])
  }
  for (const model of ['opus', 'sonnet', 'fable', 'claude-opus-5-5', claude.model, ' Custom Deployment '])
    assert.deepEqual(await cliModelArgs({ ...claude, model }), ['--model', model])
  assert.equal(cleanEngineError('claude', '[claude-code:unrecognized_model] {}\r\nreal failure'), 'real failure')
})

test('an unconfigured agy model uses the CLI default without starting a lookup', async () => {
  configure(agy.engine, 'default')
  const bot = { ...agy, model: ' ' }
  assert.equal(await runAgent(bot, 'ask'), 'default')
  assert.equal(await runAgent(bot, 'ask', null, null, {}), 'default')
  closeConversations()
  assert.equal(existsSync(join(dir, 'default.log')), false)
})

for (const [bot, expected] of [
  [{ id: 'agy', engine: 'antigravity', model: models[0].id }, models[0].id],
  [claude, claude.model],
  [{ id: 'codex', engine: 'codex', model: 'codex-id' }, 'codex-id'],
]) {
  test(bot.engine + ' passes the configured model directly with zero runtime probes across all turn paths', async () => {
    clearAgyModelCache()
    clearCodexModelCache()
    configure(bot.engine, 'paths')
    assert.equal(await runAgent(bot, 'text'), expected)
    assert.equal(await runAgent(bot, 'photo', null, 'data:image/jpeg;base64,AA=='), expected)
    assert.equal(await runAgent(bot, 'review', null, null, null, null, { stateless: true }), expected)
    assert.equal(await runCoder(bot, 'code', { cwd: dir }), expected)
    const session = {}
    try {
      assert.equal(await runAgent(bot, 'first', null, null, session), expected)
      assert.equal(await runAgent(bot, 'next', null, null, session), expected)
    } finally {
      closeConversations()
    }
    // Zero runtime pre-flight `agy models` probes during chat/stateless/coder turns.
    if (bot.engine === 'antigravity') assert.equal(existsSync(join(dir, 'paths.log')), false)
  })
}

test('agy rejects unknown IDs at save-time validation and suppresses stale runtime diagnostics with zero runtime probes', async () => {
  clearAgyModelCache()
  configure(agy.engine, 'stale')
  const invalid = await validateEngineModel('antigravity', 'typo', { binary: binary(agy.engine, 'stale'), cwd: dir })
  assert.equal(invalid.ok, false)
  assert.match(invalid.error, /typo.*可用.*gemini-4-neon-high/)
  assert.equal(lookups('stale'), 1)

  const normalized = await validateEngineModel('antigravity', agy.model, { binary: binary(agy.engine, 'stale'), cwd: dir })
  assert.equal(normalized.ok, true)
  assert.equal(normalized.model, models[0].id)
  assert.equal(lookups('stale'), 1)

  for (const session of [null, {}]) {
    await assert.rejects(runAgent({ ...agy, model: models[0].id }, 'ask', null, null, session), (error) => {
      assert.match(error.message, /Antigravity 拒绝/)
      assert.doesNotMatch(error.message, /invalid model|raw list/)
      return true
    })
  }
  // Runtime rejections must NOT trigger extra `agy models` lookups.
  assert.equal(lookups('stale'), 1)
})

test('agy prefers final text and reports an empty SUCCESS without exposing tool output', async () => {
  configure(agy.engine, 'final')
  assert.equal(await runAgent(agy, 'ask'), 'final answer')
  configure(agy.engine, 'empty')
  await assert.rejects(runAgent(agy, 'ask', null, null, {}), /Antigravity.*正文/)
  await assert.rejects(runAgent(agy, 'ask'), /Antigravity.*正文/)
  assert.equal(await runAgent(agy, 'ask', null, null, {}, { cards: [{}] }), '')
  closeConversations()
})

test('agy passes --dangerously-skip-permissions for interactive and coder turns, keeps --sandbox for stateless', async () => {
  configure(agy.engine, 'flags')
  await runAgent(agy, 'text')
  await runAgent(agy, 'photo', null, 'data:image/jpeg;base64,AA==')
  await runAgent(agy, 'review', null, null, null, null, { stateless: true })
  await runCoder(agy, 'code', { cwd: dir })
  const session = {}
  try {
    await runAgent(agy, 'first', null, null, session)
  } finally {
    closeConversations()
  }
  const calls = readFileSync(join(dir, 'flags.log'), 'utf8')
    .trim()
    .split('\n')
    .filter((line) => line.startsWith('['))
    .map((line) => JSON.parse(line))
  assert.equal(calls.length, 5)
  const [textArgs, photoArgs, statelessArgs, coderArgs, residentArgs] = calls
  for (const args of [textArgs, photoArgs, coderArgs, residentArgs]) {
    assert.ok(args.includes('--dangerously-skip-permissions'))
    assert.ok(!args.includes('--sandbox'))
  }
  assert.ok(statelessArgs.includes('--sandbox'))
  assert.ok(!statelessArgs.includes('--dangerously-skip-permissions'))
})

test('agy surfaces denied_actions permission error instead of empty reply message', async () => {
  configure(agy.engine, 'denied')
  const checkDenied = (error) => {
    assert.match(error.message, /权限被拦截.*McpTool/)
    assert.doesNotMatch(error.message, /未返回可用的回复正文/)
    return true
  }
  await assert.rejects(runAgent(agy, 'ask'), checkDenied)
  await assert.rejects(runAgent(agy, 'ask', null, null, {}), checkDenied)
  await assert.rejects(runAgent(agy, 'ask', null, null, null, null, { stateless: true }), checkDenied)
  await assert.rejects(runCoder(agy, 'ask', { cwd: dir }), checkDenied)
  closeConversations()
})

test('codex sets MCP tool_timeout_sec=540 and honors per-bot reasoning effort inside OpenLife', async () => {
  const { saveBot } = await import('../lib/domain.mjs')
  const saved = saveBot({
    name: 'Codex Low Effort',
    role: '测试轻量思考强度',
    engine: 'codex',
    model: 'Demo Model',
    effort: 'low',
  })
  assert.equal(saved.effort, 'low')

  const codex = { id: 'codex-flags', engine: 'codex', model: 'Demo Model' }
  configure(codex.engine, 'flags')
  await runAgent(codex, 'text')
  await runAgent(codex, 'review', null, null, null, null, { stateless: true })
  await runCoder(codex, 'code', { cwd: dir, tools: { definitions: [] } })
  const session = {}
  try {
    await runAgent(codex, 'first', null, null, session)
  } finally {
    closeConversations()
  }

  const lowBot = { id: 'codex-low', engine: 'codex', model: 'Demo Model', effort: 'low' }
  await runAgent(lowBot, 'text')
  await runCoder(lowBot, 'code', { cwd: dir, tools: { definitions: [] } })
  try {
    await runAgent(lowBot, 'first', null, null, {})
  } finally {
    closeConversations()
  }

  const calls = readFileSync(join(dir, 'flags.log'), 'utf8')
    .trim()
    .split('\n')
    .filter((line) => line.startsWith('['))
    .map((line) => JSON.parse(line))
  const execCalls = calls.filter((args) => args[0] === 'exec')
  assert.equal(execCalls.length, 3)
  assert.ok(execCalls[0].includes('model_reasoning_effort="medium"'))
  assert.ok(execCalls[1].includes('model_reasoning_effort="low"'))
  assert.ok(execCalls[2].includes('model_reasoning_effort="low"'))
  const mcpAppServers = calls.filter(
    (args) => args[0] === 'app-server' && args.some((a) => a.includes('mcp_servers.openlife=')),
  )
  assert.equal(mcpAppServers.length, 4)
  for (const args of mcpAppServers) {
    assert.ok(args.some((a) => a.includes('tool_timeout_sec=540')))
    assert.ok(args.includes('--disable') && args.includes('apps') && args.includes('plugins'))
  }
  assert.ok(mcpAppServers[0].includes('model_reasoning_effort="medium"'))
  assert.ok(mcpAppServers[1].includes('model_reasoning_effort="medium"'))
  assert.ok(mcpAppServers[2].includes('model_reasoning_effort="medium"'))
  assert.ok(mcpAppServers[3].includes('model_reasoning_effort="low"'))
})

test('Claude warnings never replace stderr or structured errors', async () => {
  for (const mode of ['error', 'json-error']) {
    configure(claude.engine, mode)
    const realError = (error) => {
      assert.match(error.message, /real failure/)
      assert.doesNotMatch(error.message, /unrecognized_model|warning only/)
      return true
    }
    await assert.rejects(runAgent(claude, 'ask'), realError)
    await assert.rejects(runAgent(claude, 'ask', null, null, {}), realError)
    await assert.rejects(runAgent(claude, 'ask', null, null, null, null, { stateless: true }), realError)
    await assert.rejects(runCoder(claude, 'ask', { cwd: dir }), realError)
  }
})
