import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { setImmediate } from 'node:timers/promises'

const dir = mkdtempSync(join(tmpdir(), 'openlife-team-batch-'))
process.env.OPENLIFE_DATA = dir
process.env.CODEX_HOME = join(dir, 'fake-codex')
process.env.OPENLIFE_REHEARSAL = '1'

// Substitute only the model response. Exercise the real queue, tool calls and SQLite transaction.
const engine = 'data:text/javascript,export const mock = {}; export const runAgent = (...args) => mock.reply(...args)'
const { mock } = await import(engine)
const server = new URL('../server.mjs', import.meta.url).href
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === './engines.mjs' && context.parentURL.endsWith('/lib/continuity.mjs'))
      return { url: engine, shortCircuit: true }
    return next(specifier, context)
  },
  load(url, context, next) {
    const loaded = next(url, context)
    // Expose the real card handler in this test process only. Rehearsal mode skips listen().
    if (url === server) return { ...loaded, source: loaded.source + '\nexport { changeCard }' }
    return loaded
  },
})
const { enqueue } = await import('../lib/agent.mjs')
const { changeCard } = await import(server)
hooks.deregister()
const { all, db, get, put, seed, transaction } = await import('../lib/store.mjs')
const { createTools, prepareCards } = await import('../lib/tools.mjs')
const { applyLocal, saveBot } = await import('../lib/domain.mjs')
seed()
const chief = get('bots', 'assistant')
const helper = saveBot({ name: '协作者', role: '处理委托', engine: 'codex' })
const result = { type: 'result', title: '分工', body: '两项工作分别确认' }
const create = (name) => ({ op: 'propose_agent', agentOp: 'create', title: '创建' + name, name, role: name + '顾问' })
const rawCreate = (name) => ({ type: 'bot_create', title: name, action: create(name) })
const change = (card, op) => transaction(() => changeCard({ id: card.id, op }))
const sendResult = (tools) => tools.call('openlife_card', { op: 'create', kind: 'result', title: result.title, body: result.body })

after(async () => {
  await setImmediate()
  db.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

async function turn(t, respond, options = {}) {
  mock.reply = async (bot, prompt, signal, photo, session, tools) =>
    JSON.stringify(await respond(tools, bot, prompt))
  const card = enqueue({ bot: chief.id, request: '请处理多个独立要求', ...options })
  await t.waitFor(() => assert.ok(!['queued', 'running'].includes(get('cards', card.id).state)))
  const saved = get('cards', card.id)
  assert.notEqual(saved.state, 'error', saved.body)
  return saved
}

function group(first, types) {
  const cards = all('cards').filter((c) => c.group === first.id)
  assert.deepEqual(cards.map((c) => c.type), types)
  assert.equal(new Set(cards.map((c) => c.id)).size, types.length)
  cards.forEach((c, i) => {
    assert.equal(c.position, i + 1)
    assert.equal(c.total, types.length)
  })
  return cards
}

test('two propose_agent calls produce separate open cards, approved and undone in either order', async (t) => {
  const first = await turn(t, async (tools, bot, prompt) => {
    assert.match(prompt, /多个独立要求.*逐张确认/)
    const a = await tools.call('openlife_team', create('旅行'))
    const b = await tools.call('openlife_team', create('阅读'))
    assert.deepEqual([a.count, b.count, tools.pendingErrors.size], [1, 2, 0])
    return result
  })
  const [a, b] = group(first, ['bot_create', 'bot_create'])
  assert.deepEqual([a, b].map((c) => [c.state, c.action.name, c.action.role, !!c.applied]), [
    ['open', '旅行', '旅行顾问', false],
    ['open', '阅读', '阅读顾问', false],
  ])
  assert.equal(all('bots').length, 2)
  const second = change(b, 'approve')
  assert.equal(second.state, 'done')
  assert.throws(() => change(b, 'approve'), /已处理/)
  assert.equal(get('cards', a.id).state, 'open')
  assert.equal(all('bots').at(-1).name, '阅读')
  const one = change(a, 'approve')
  assert.ok(one.undoable && second.undoable)
  change(second, 'undo')
  assert.ok(!get('cards', a.id).undone)
  assert.equal(all('bots').at(-1).name, '旅行')
  change(one, 'undo')
  assert.equal(all('bots').length, 2)
})

test('result and bot_create mix without granting approval or sharing undo', async (t) => {
  const first = await turn(t, async (tools) => {
    await sendResult(tools)
    await tools.call('openlife_team', create('跑步'))
    await tools.call('openlife_memory', { op: 'add_note', text: '明早出发' })
    return result
  })
  const [text, proposal] = group(first, ['result', 'bot_create'])
  assert.equal(text.state, 'open')
  assert.equal(text.action, undefined)
  assert.equal(proposal.action.name, '跑步')
  assert.equal(proposal.state, 'open')
  assert.ok(!proposal.applied && !proposal.undo)
  const saved = change(proposal, 'approve')
  change(text, 'undo')
  assert.equal(all('notes').length, 0)
  assert.equal(get('bots', saved.undo.id).name, '跑步')
  put('notes', { bot: saved.undo.id, text: '已有资料' })
  assert.throws(() => change(saved, 'undo'), /已有工作或资料/)
})

test('direct writes get a separate undo when a batch contains only approvals', async (t) => {
  const first = await turn(t, async (tools) => {
    await tools.call('openlife_team', create('登山'))
    await tools.call('openlife_memory', { op: 'add_note', text: '带上登山杖' })
    await tools.call('openlife_team', create('露营'))
    return result
  })
  const approvals = group(first, ['bot_create', 'bot_create'])
  assert.ok(approvals.every((c) => !c.applied && !c.undoable && !c.undo))
  const note = all('notes').find((n) => n.text === '带上登山杖')
  const receipt = all('cards').find((c) => c.undo?.id === note.id)
  assert.equal(receipt.state, 'done')
  change(receipt, 'undo')
  assert.equal(get('notes', note.id), null)
  assert.ok(approvals.every((c) => get('cards', c.id).state === 'open'))
})

test('all four team actions keep their targets, transfers and version checks independent', async (t) => {
  const edit = saveBot({ name: '编辑', role: '初稿', engine: 'codex' })
  const pause = saveBot({ name: '休息', role: '待交接', engine: 'codex' })
  const resume = put('bots', { name: '复工', role: '待恢复', engine: 'codex', paused: true })
  const job = put('jobs', { title: '待交接任务', bot: pause.id })
  const first = await turn(t, async (tools) => {
    await tools.call('openlife_team', create('写作'))
    for (const [agentOp, bot, extra] of [
      ['edit', edit, { role: '定稿' }],
      ['pause', pause, { successor: helper.id }],
      ['resume', resume, {}],
    ]) {
      await tools.call('openlife_team', { op: 'propose_agent', title: bot.name, agentOp, bot: bot.id, ...extra })
    }
    return result
  })
  const cards = group(first, ['bot_create', 'bot_edit', 'bot_pause', 'bot_resume'])
  assert.ok(cards.every((c) => c.state === 'open' && !c.applied))
  const [, edited, paused, resumed] = cards.map((c, i) => change(c, i ? 'approve' : 'dismiss'))
  assert.equal(get('bots', edit.id).role, '定稿')
  assert.equal(get('jobs', job.id).bot, helper.id)
  assert.equal(get('bots', resume.id).paused, false)
  change(paused, 'undo')
  assert.equal(get('jobs', job.id).bot, pause.id)
  assert.ok(!get('bots', pause.id).paused)
  assert.equal(get('bots', resume.id).paused, false)
  change(resumed, 'undo')
  assert.equal(get('bots', resume.id).paused, true)
  put('bots', { ...get('bots', edit.id), role: '后续修改' })
  assert.throws(() => change(edited, 'undo'), /助手此后已修改/)
  assert.equal(get('cards', first.id).result, '已拒绝')
  assert.ok(!all('bots').some((b) => b.name === '写作'))
})

test('a changed transfer blocks undo without partially restoring the paused bot or its other jobs', async (t) => {
  const bot = saveBot({ name: '备班', role: '交接', engine: 'codex' })
  const jobs = ['早班', '晚班'].map((title) => put('jobs', { title, bot: bot.id }))
  const first = await turn(t, () => ({ cards: [
    { type: 'bot_pause', title: '交接', action: { bot: bot.id, successor: helper.id } },
  ] }))
  const paused = change(first, 'approve')
  put('jobs', { ...get('jobs', jobs[1].id), title: '后续调整' })
  assert.throws(() => change(paused, 'undo'), /已有新的修改/)
  assert.equal(get('bots', bot.id).paused, true)
  assert.equal(get('jobs', jobs[0].id).bot, helper.id)
  assert.equal(get('jobs', jobs[1].id).title, '后续调整')
})

test('goal and schedule apply immediately and undo independently beside a pending proposal', async (t) => {
  const first = await turn(t, () => ({ cards: [
    rawCreate('备考'),
    { type: 'goal', title: '学习', action: { title: '学习' } },
    { type: 'schedule', title: '复习', action: { title: '复习', prompt: '阅读', repeat: 'once', time: '' } },
  ] }))
  const [proposal, goal, job] = group(first, ['bot_create', 'result', 'result'])
  assert.equal(goal.state, 'done')
  assert.equal(job.state, 'done')
  change(job, 'undo')
  assert.equal(get('jobs', job.job), null)
  assert.equal(get('goals', goal.goalId).title, '学习')
  change(goal, 'undo')
  assert.equal(get('cards', proposal.id).state, 'open')
})

test('fallback cards preserve text, suggestions and independent team approvals', async (t) => {
  const first = await turn(t, () => ({ cards: [
    rawCreate('数学'), { ...result, type: 'ask' }, { ...result, type: 'suggestion' }, rawCreate('历史'),
  ] }))
  const cards = group(first, ['bot_create', 'ask', 'suggestion', 'bot_create'])
  assert.deepEqual(cards.map((c) => c.state), ['open', 'open', 'suggested', 'open'])
  assert.deepEqual(cards.map((c) => c.action?.name), ['数学', undefined, undefined, '历史'])
})

test('a non-chief mixed reply is handed to the chief once, never stored as its own approval', async (t) => {
  const first = await turn(t, (tools, bot) => bot.id === chief.id ? result : {
    cards: [result, rawCreate('校对'), rawCreate('翻译')],
  }, { bot: helper.id })
  assert.equal(first.type, 'handoff')
  assert.equal(first.state, 'done')
  assert.equal(get('cards', first.child).bot, chief.id)
  assert.equal(get('cards', first.child).request, first.request)
  assert.ok(!all('cards').some((c) => c.group === first.id))
  assert.throws(() => applyLocal({ ...rawCreate('越权'), bot: helper.id }), /只有主助手/)
})

test('report, review, read-only, exclusive operations and after cannot bypass batch validation', async () => {
  const card = { bot: chief.id, trigger: 'owner', state: 'running', route: [chief.id] }
  const mixed = [result, rawCreate('助手')]
  for (const [context, reason] of [
    [{ reportTo: 'source', delegated: true }, /协作回报/],
    [{ review: {} }, /后台复查/],
    [{ trigger: 'report' }, /协作汇总/],
    [{ trigger: 'schedule' }, /定时检查/],
    [{ readOnly: true }, /只读调查/],
  ]) assert.throws(() => prepareCards(mixed, { ...card, ...context }), reason)
  for (const [type, reason] of [['github', /GitHub/], ['app_edit', /源码/], ['local', /功能模块/], ['continue', /续办/]])
    assert.throws(() => prepareCards([...mixed, { type }], card), reason)
  assert.throws(() => prepareCards([{ ...mixed[1], after: {} }, ...mixed], card), /批准后/)
  assert.throws(() => prepareCards(Array(41).fill(result), card), /40/)
  const tools = createTools(chief, put('cards', card))
  await tools.call('openlife_team', create('续办'))
  await tools.call('openlife_team', { op: 'continue_task', next: '检查' })
  await assert.rejects(sendResult(tools), /批准后/)
  await assert.rejects(tools.call('openlife_team', create('续办')), /批准后/)
  assert.equal(tools.cards.length, 1)
  assert.equal(tools.proposal.after.task, '检查')
  const readOnly = createTools(chief, put('cards', { ...card, trigger: 'handoff', reportTo: 'source', readOnly: true }))
  await assert.rejects(readOnly.call('openlife_team', create('只读')), /无权/)
  const delegated = createTools(chief, put('cards', { ...card, trigger: 'handoff', reportTo: 'source', delegated: true }))
  await delegated.call('openlife_team', create('单项回报'))
  await assert.rejects(sendResult(delegated), /协作回报/)
  assert.equal(delegated.cards.length, 1)
  const otherGoal = put('goals', { bot: helper.id, title: '他人目标' })
  assert.throws(() => prepareCards([
    ...mixed, { type: 'goal', title: '修改', action: { id: otherGoal.id } },
  ], card), /只能调整自己的目标/)
})
