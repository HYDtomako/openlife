import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tempData = mkdtempSync(join(tmpdir(), 'openlife-rebuild-test-'))
const tempStage = join(tempData, 'stage')
const HABIT_BOT_ID = 'habit-coach-01'
const WORK_BOT_ID = 'work-helper-01'

const storeModuleUrl = new URL('../lib/store.mjs', import.meta.url).href
mkdirSync(join(tempStage, 'backend'), { recursive: true })
writeFileSync(
  join(tempStage, 'backend', 'habit_log.mjs'),
  `import { all, check, drop, migrate, put, requireItem } from ${JSON.stringify(storeModuleUrl)}
const KIND = 'habit_log_records'
export function setup() {
  migrate('habit_log.v1', () => {})
}
function calcHours(bedtime, waketime) {
  if (!/^\\d{2}:\\d{2}$/.test(bedtime || '') || !/^\\d{2}:\\d{2}$/.test(waketime || '')) return null
  const [bh, bm] = bedtime.split(':').map(Number)
  const [wh, wm] = waketime.split(':').map(Number)
  let mins = wh * 60 + wm - (bh * 60 + bm)
  if (mins <= 0) mins += 24 * 60
  return Math.round((mins / 60) * 10) / 10
}
export const actions = {
  save(data = {}) {
    const day = String(data.day || '').trim()
    check(/^\\d{4}-\\d{2}-\\d{2}$/.test(day), '日期格式须为 YYYY-MM-DD')
    const cost = data.cost === '' || data.cost == null ? 0 : Number(data.cost)
    const bedtime = String(data.bedtime || '').trim()
    const waketime = String(data.waketime || '').trim()
    const sleepHours =
      data.sleepHours != null && data.sleepHours !== '' ? Number(data.sleepHours) : calcHours(bedtime, waketime)
    const clean = {
      day,
      breakfast: String(data.breakfast || '').trim(),
      lunch: String(data.lunch || '').trim(),
      dinner: String(data.dinner || '').trim(),
      cost,
      bedtime,
      waketime,
      sleepHours,
      sleepQuality: String(data.sleepQuality || '一般').trim(),
      notes: String(data.notes || '').trim(),
    }
    const existing = data.id ? requireItem(KIND, data.id) : all(KIND).find((r) => r.day === day)
    return existing ? put(KIND, { ...existing, ...clean, id: existing.id, created: existing.created }) : put(KIND, clean)
  },
  remove({ id } = {}) {
    const item = requireItem(KIND, id)
    drop(KIND, item.id)
    return { removed: item.id }
  },
}
export function view() {
  const records = all(KIND).sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : b.updated - a.updated))
  return { records, summary: { totalDays: records.length, latestDay: records[0]?.day || null } }
}
export const agent = {
  bot: ${JSON.stringify(HABIT_BOT_ID)},
  title: '习惯记录',
  route: 'habit-log',
  watchKinds: [KIND],
  directActions: ['save'],
  summarize(row) {
    return row ? \`\${row.day} 开销¥\${row.cost ?? 0}\` : '记录已删除'
  },
  context() {
    const data = view()
    return { summary: data.summary, recentRecords: data.records.slice(0, 7) }
  },
  actions: { save: '保存习惯记录', remove: '删除习惯记录' },
}
`,
  'utf8',
)

process.env.OPENLIFE_DATA = tempData
process.env.OPENLIFE_STAGE = tempStage

const { all, get, put, drop, db, seed } = await import('../lib/store.mjs')
const {
  memoryDir,
  migrateLegacyMemory,
  listMemory,
  memorySnapshot,
  memoryPromptBundle,
  upsertMemory,
  removeMemory,
  undoMemory,
} = await import('../lib/memory.mjs')
const { loadFeatures } = await import('../lib/features.mjs')
const { applyLocal, manage, settings, undoAction } = await import('../lib/domain.mjs')
const { createTools, definitions, parseSearchHtml, validatePublicUrl, webSearch } = await import(
  '../lib/tools.mjs'
)
const { pullDetails, summarizePullFiles } = await import('../lib/github.mjs')
const {
  sessionFor,
  resetSession,
  needsMemoryInjection,
  markMemoryInjected,
} = await import('../lib/continuity.mjs')
const { promptFor } = await import('../lib/agent.mjs')
const {
  compareSemver,
  pickNewestBinary,
  parseSemver,
  prepareCodexHome,
  prepareStatelessCodexHome,
  installed,
  refreshEngines,
  preferredEngine,
} = await import('../lib/engines.mjs')
const { isLost } = await import('../lib/conversation.mjs')
const { startBridge } = await import('../lib/mcp.mjs')
const { createWorkspace, inspectWorkspace } = await import('../lib/git.mjs')
const { prepareChange } = await import('../lib/evolution.mjs')

const HEALTH_BOT_ID = HABIT_BOT_ID

seed()
put('settings', {
  ...get('settings', 'main'),
  shared: '用户习惯中文简洁回复，住在上海。',
})
put('bots', {
  ...get('bots', 'assistant'),
  memory: 'chef 历史备注：优先给出可执行结论。',
})
put('bots', {
  id: HEALTH_BOT_ID,
  name: '健康管家',
  icon: 'apple',
  role: '管理饮食与睡眠',
  engine: 'codex',
  model: 'gpt-5.4-mini',
  memory: '平时早餐爱喝黑咖啡',
  github: false,
  proactive: true,
})
put('bots', {
  id: WORK_BOT_ID,
  name: '效率教练',
  icon: 'code',
  role: '协助日程与项目推进',
  engine: 'claude',
  model: 'sonnet',
  memory: '',
  github: false,
  proactive: true,
})
await loadFeatures()

function makeRunningCard(botId, extra = {}) {
  return put('cards', {
    bot: botId,
    state: 'running',
    trigger: 'owner',
    request: '测试请求',
    route: [botId],
    files: [],
    photo: '',
    title: '测试任务',
    type: 'result',
    body: '',
    ...extra,
  })
}

test('1. Markdown living memory: migrateLegacyMemory, upsert, overwrite, soft caps, remove, undo, snapshot & bundle', () => {
  const migrated = migrateLegacyMemory()
  assert.equal(migrated.shared, true)
  assert.ok(migrated.bots.includes('assistant'))
  assert.ok(migrated.bots.includes(HEALTH_BOT_ID))
  assert.ok(existsSync(join(memoryDir, 'shared.md')))
  assert.ok(existsSync(join(memoryDir, 'bots', `${HEALTH_BOT_ID}.md`)))

  // Idempotent on second call
  const second = migrateLegacyMemory()
  assert.equal(second.shared, false)
  assert.deepEqual(second.bots, [])

  // Create + overwrite by topic (case-insensitive)
  const created = upsertMemory({
    scope: 'shared',
    topic: 'Diet Preference',
    text: '不吃香菜，喜欢清淡饮食',
    sourceBot: HEALTH_BOT_ID,
    sourceName: '健康管家',
  })
  assert.equal(created.replaced, false)
  assert.equal(created.undo.kind, 'memory')

  const updated = upsertMemory({
    scope: 'shared',
    topic: 'diet preference',
    text: '不吃香菜和折耳根，偏爱高蛋白',
    sourceBot: 'assistant',
    sourceName: 'chef',
  })
  assert.equal(updated.replaced, true)
  assert.equal(listMemory('shared').items.filter((i) => i.topic.toLowerCase() === 'diet preference').length, 1)

  // Undo overwrite restores previous text via domain.undoAction
  const undoneUpdate = undoAction({ undo: updated.undo })
  assert.ok(undoneUpdate.result)
  const restored = listMemory('shared').items.find((i) => i.topic.toLowerCase() === 'diet preference')
  assert.equal(restored.text, '不吃香菜，喜欢清淡饮食')

  // Remove + undoMemory
  const removed = removeMemory({ scope: 'shared', topic: 'Diet Preference' })
  assert.equal(removed.removed, true)
  assert.equal(
    listMemory('shared').items.find((i) => i.topic.toLowerCase() === 'diet preference'),
    undefined,
  )
  undoMemory(removed.undo)
  assert.ok(listMemory('shared').items.find((i) => i.topic.toLowerCase() === 'diet preference'))

  // Frontend manage('memory') contract
  manage('memory', { op: 'upsert', scope: 'bot', botId: WORK_BOT_ID, topic: '工作时段', text: '上午做深度工作' })
  assert.ok(listMemory('bot', WORK_BOT_ID).items.some((i) => i.topic === '工作时段'))
  manage('memory', { op: 'remove', scope: 'bot', botId: WORK_BOT_ID, topic: '工作时段' })
  assert.equal(listMemory('bot', WORK_BOT_ID).items.length, 0)

  // Soft cap on bot memory (20 items)
  for (let i = 1; i <= 20; i++) {
    upsertMemory({ scope: 'bot', botId: WORK_BOT_ID, topic: `主题${i}`, text: `短内容${i}` })
  }
  assert.throws(
    () => upsertMemory({ scope: 'bot', botId: WORK_BOT_ID, topic: '主题21', text: '超出上限' }),
    /条数已达上限/,
  )
  for (let i = 1; i <= 20; i++) {
    removeMemory({ scope: 'bot', botId: WORK_BOT_ID, topic: `主题${i}` })
  }

  // Snapshot & prompt bundle
  const snap = memorySnapshot()
  assert.ok(Array.isArray(snap.shared) && snap.shared.length >= 2)
  assert.ok(Array.isArray(snap.bots[HEALTH_BOT_ID]) && snap.bots[HEALTH_BOT_ID].length >= 1)
  const bundle = memoryPromptBundle(HEALTH_BOT_ID)
  assert.ok(bundle.sharedText.includes('上海'))
  assert.ok(bundle.botText.includes('黑咖啡'))
  assert.ok(bundle.sharedHash && bundle.botHash)
})

test('2. Full domain CRUD tools via createTools (schedule, goal, memory, feature, card, team)', async () => {
  assert.deepEqual(
    definitions.map((d) => d.name),
    [
      'openlife_card',
      'openlife_schedule',
      'openlife_goal',
      'openlife_memory',
      'openlife_feature',
      'openlife_team',
      'openlife_self',
      'openlife_watch',
      'openlife_github',
      'openlife_gmail',
      'openlife_notion',
      'openlife_web_fetch',
      'openlife_web_search',
      'openlife_access',
    ],
  )

  const assistant = get('bots', 'assistant')
  const healthBot = get('bots', HEALTH_BOT_ID)
  const ac = new AbortController()

  // --- openlife_schedule CRUD + undo ---
  const card1 = makeRunningCard('assistant')
  const t1 = createTools(assistant, card1, ac.signal)
  const createdJob = await t1.call('openlife_schedule', {
    op: 'upsert',
    title: '晚间复盘',
    prompt: '回顾今日进展',
    time: '21:30',
    day: '2099-01-01',
    repeat: 'daily',
  })
  assert.equal(createdJob.ok, true)
  assert.equal(createdJob.direct, true)
  const jobId = createdJob.job.id

  const listedJobs = await t1.call('openlife_schedule', { op: 'list' })
  assert.ok(listedJobs.items.some((j) => j.id === jobId))

  const pausedJob = await t1.call('openlife_schedule', { op: 'pause', id: jobId })
  assert.equal(pausedJob.job.enabled, false)

  const resumedJob = await t1.call('openlife_schedule', { op: 'resume', id: jobId })
  assert.equal(resumedJob.job.enabled, true)

  const deletedJob = await t1.call('openlife_schedule', { op: 'delete', id: jobId })
  assert.equal(deletedJob.removed, jobId)
  assert.equal(get('jobs', jobId), null)

  // Undo delete restores the job cleanly
  const deleteOp = t1.directOps.at(-1)
  undoAction({ undo: deleteOp.undo })
  assert.ok(get('jobs', jobId), 'undoing schedule delete should restore job')

  // --- openlife_goal CRUD + undo ---
  const card2 = makeRunningCard('assistant')
  const t2 = createTools(assistant, card2, ac.signal)
  const createdGoal = await t2.call('openlife_goal', {
    op: 'upsert',
    title: '每周跑步 3 次',
    detail: '每次 5 公里以上',
    review: { mode: 'auto' },
  })
  assert.equal(createdGoal.ok, true)
  const goalId = createdGoal.goal.id

  const listedGoals = await t2.call('openlife_goal', { op: 'list' })
  assert.ok(listedGoals.items.some((g) => g.id === goalId))

  const prog1 = await t2.call('openlife_goal', {
    op: 'add_progress',
    goalId,
    addition: '周二跑了 5.2 公里',
  })
  assert.equal(prog1.goal.history.length, 1)

  const prog2 = await t2.call('openlife_goal', {
    op: 'add_progress',
    goalId,
    addition: '误记一条进展',
  })
  assert.equal(prog2.goal.history.length, 2)

  const removedProg = await t2.call('openlife_goal', {
    op: 'remove_progress',
    goalId,
    index: -1,
  })
  assert.equal(removedProg.goal.history.length, 1)
  assert.equal(removedProg.goal.progress, '周二跑了 5.2 公里')

  const completedGoal = await t2.call('openlife_goal', { op: 'complete', id: goalId })
  assert.equal(completedGoal.goal.done, true)

  const reopenedGoal = await t2.call('openlife_goal', { op: 'reopen', id: goalId })
  assert.equal(reopenedGoal.goal.done, false)

  const deletedGoal = await t2.call('openlife_goal', { op: 'delete', id: goalId })
  assert.equal(deletedGoal.removed, goalId)
  assert.equal(get('goals', goalId), null)
  undoAction({ undo: t2.directOps.at(-1).undo })
  assert.ok(get('goals', goalId), 'undoing goal delete should restore goal')

  // --- openlife_memory + notes ---
  const card3 = makeRunningCard(HEALTH_BOT_ID)
  const t3 = createTools(healthBot, card3, ac.signal)
  const memWrite = await t3.call('openlife_memory', {
    op: 'upsert',
    scope: 'shared',
    topic: '作息目标',
    text: '工作日尽量 23:30 前入睡',
  })
  assert.equal(memWrite.ok, true)
  assert.equal(t3.cards.length, 0, 'memory upsert must NOT stage an approval or noise card')
  const sharedRead = await t3.call('openlife_memory', { op: 'read', scope: 'shared', query: '23:30' })
  assert.equal(sharedRead.items.length, 1)
  assert.equal(sharedRead.items[0].sourceBot, HEALTH_BOT_ID)
  assert.equal(sharedRead.items[0].sourceName, '健康管家')

  const addedNote = await t3.call('openlife_memory', { op: 'add_note', text: '今天喝了 2L 水' })
  assert.equal(addedNote.ok, true)
  const notesRead = await t3.call('openlife_memory', { op: 'read', scope: 'notes', query: '2L' })
  assert.equal(notesRead.items.length, 1)

  const deletedNote = await t3.call('openlife_memory', { op: 'delete_note', id: addedNote.id })
  assert.equal(deletedNote.removed, addedNote.id)
  assert.equal(get('notes', addedNote.id), null)

  const removedMem = await t3.call('openlife_memory', { op: 'remove', scope: 'shared', topic: '作息目标' })
  assert.equal(removedMem.removed, true)
  undoAction({ undo: t3.directOps.at(-1).undo })
  assert.ok(listMemory('shared').items.some((i) => i.topic === '作息目标'))

  // --- openlife_feature direct save vs Gate remove ---
  const directSave = await t3.call('openlife_feature', {
    op: 'invoke',
    module: 'habit_log',
    action: 'save',
    input: {
      day: '2026-12-22',
      breakfast: '鸡蛋豆浆',
      lunch: '牛肉面',
      dinner: '鸡胸沙拉',
      cost: 38,
      bedtime: '23:20',
      waketime: '07:20',
      sleepQuality: '好',
    },
  })
  assert.equal(directSave.ok, true)
  assert.equal(directSave.direct, true)
  assert.equal(directSave.undoable, true)

  const gateRemove = await t3.call('openlife_feature', {
    op: 'invoke',
    module: 'habit_log',
    action: 'remove',
    title: '删除记录',
    body: '确认删除这条习惯记录',
    input: { id: 'nonexistent' },
  })
  assert.equal(gateRemove.staged, true)
  assert.equal(gateRemove.type, 'local')

  // --- openlife_team: list_models, multi-bot broadcast, reportTo read-only, propose_agent with engine/model ---
  const card4 = makeRunningCard('assistant')
  const t4 = createTools(assistant, card4, ac.signal)
  const models = await t4.call('openlife_team', { op: 'list_models' })
  assert.ok(models.installed && typeof models.installed === 'object')
  assert.equal(models.presets, undefined)

  // Custom model names (including spaces/slashes like "gpt-6.2 sol/astra") are allowed; CLI flags (leading "-") are blocked
  const customModelBot = manage('bot', {
    id: WORK_BOT_ID,
    name: '效率教练',
    role: '协助日程与项目推进',
    engine: 'codex',
    model: 'gpt-6.2 sol/astra',
    icon: 'code',
  })
  assert.equal(customModelBot.model, 'gpt-6.2 sol/astra')
  assert.throws(
    () =>
      manage('bot', {
        id: WORK_BOT_ID,
        name: '效率教练',
        role: '协助日程与项目推进',
        engine: 'codex',
        model: '--dangerously-bypass',
        icon: 'code',
      }),
    /模型名称格式有误/,
  )
  manage('bot', {
    id: WORK_BOT_ID,
    name: '效率教练',
    role: '协助日程与项目推进',
    engine: 'claude',
    model: 'sonnet',
    icon: 'code',
  })

  // Mix memory write + broadcast to 'all' + card creation in the SAME turn!
  const memMix = await t4.call('openlife_memory', {
    op: 'upsert',
    scope: 'bot',
    topic: '汇报风格',
    text: '先给结论再展开',
  })
  assert.equal(memMix.ok, true)

  const broadcast = await t4.call('openlife_team', {
    op: 'message',
    bot: 'all',
    title: '同步年度安排',
    task: '请检查各自分管的事项并同步进度',
  })
  assert.equal(broadcast.ok, true)
  assert.ok(broadcast.bots.includes(HEALTH_BOT_ID))
  assert.ok(broadcast.bots.includes(WORK_BOT_ID))
  assert.equal(t4.dispatches.length, 1)

  const cardCreated = await t4.call('openlife_card', {
    op: 'create',
    kind: 'result',
    title: '已通知团队',
    body: '已向健康管家和效率教练同步任务。',
  })
  assert.equal(cardCreated.staged, true)

  // propose_agent with explicit engine & model -> applyLocal honors both
  const card5 = makeRunningCard('assistant')
  const t5 = createTools(assistant, card5, ac.signal)
  const proposedBot = await t5.call('openlife_team', {
    op: 'propose_agent',
    agentOp: 'create',
    title: '创建阅读顾问',
    body: '使用 Claude Opus 负责深度书评与读书计划。',
    name: '阅读顾问',
    role: '深度阅读与知识整理顾问。负责书单规划与读后感提炼。',
    engine: 'claude',
    model: 'opus',
    icon: 'book',
  })
  assert.equal(proposedBot.staged, true)
  assert.equal(t5.proposal.action.engine, 'claude')
  assert.equal(t5.proposal.action.model, 'opus')

  const appliedBot = applyLocal({ type: 'bot_create', bot: 'assistant', action: t5.proposal.action })
  assert.ok(appliedBot.target.startsWith('bot/'))
  const newBotId = appliedBot.target.slice(4)
  const savedNewBot = get('bots', newBotId)
  assert.equal(savedNewBot.engine, 'claude')
  assert.equal(savedNewBot.model, 'opus')
  assert.equal(savedNewBot.gmail, false)
  assert.equal(savedNewBot.notion, false)

  // reportTo investigation turn gets read-only subset and blocks writes
  const reportCard = makeRunningCard(HEALTH_BOT_ID, {
    trigger: 'handoff',
    reportTo: card4.id,
    route: ['assistant', HEALTH_BOT_ID],
  })
  const tReport = createTools(healthBot, reportCard, ac.signal)
  const reportNames = tReport.definitions.map((d) => d.name)
  assert.ok(reportNames.includes('openlife_card'))
  assert.ok(reportNames.includes('openlife_schedule'))
  assert.ok(reportNames.includes('openlife_goal'))
  assert.ok(reportNames.includes('openlife_memory'))
  assert.ok(reportNames.includes('openlife_feature'))
  assert.ok(reportNames.includes('openlife_team'))
  assert.ok(reportNames.includes('openlife_web_fetch'))
  assert.ok(!reportNames.includes('openlife_self'))
  assert.ok(!reportNames.includes('openlife_watch'))

  const readMem = await tReport.call('openlife_memory', { op: 'read', scope: 'all' })
  assert.ok(Array.isArray(readMem.shared))
  const readFeat = await tReport.call('openlife_feature', { op: 'read', module: 'habit_log' })
  assert.equal(readFeat.module, 'habit_log')
  const listAgents = await tReport.call('openlife_team', { op: 'list_agents' })
  assert.ok(listAgents.items.length >= 3)

  await assert.rejects(
    () => tReport.call('openlife_memory', { op: 'upsert', scope: 'bot', topic: 'x', text: 'y' }),
    /无权执行操作/,
  )
  await assert.rejects(
    () => tReport.call('openlife_card', { op: 'create', kind: 'result', title: 'x', body: 'y' }),
    /无权执行操作/,
  )
})

test('3. openlife_web_fetch SSRF protection blocks loopback, localhost, file://, and private IPs', async () => {
  const blocked = [
    'http://127.0.0.1/',
    'http://127.0.0.1:4317/api',
    'http://localhost:4317/',
    'http://sub.localhost/test',
    'http://[::1]:4317/',
    'http://[::ffff:127.0.0.1]/',
    'http://0.0.0.0/',
    'http://10.0.0.1/secret',
    'http://172.16.0.1/admin',
    'http://192.168.1.1/router',
    'http://169.254.169.254/latest/meta-data/',
    'file:///C:/Windows/System32/drivers/etc/hosts',
    'file:///etc/passwd',
    'ftp://example.com/file.txt',
  ]
  for (const url of blocked) {
    await assert.rejects(() => validatePublicUrl(url), /仅支持 http 或 https|禁止访问本机或内网地址/)
  }

  const assistant = get('bots', 'assistant')
  const card = makeRunningCard('assistant')
  const ac = new AbortController()
  const tools = createTools(assistant, card, ac.signal)
  await assert.rejects(
    () => tools.call('openlife_web_fetch', { url: 'http://127.0.0.1:4317/health' }),
    /禁止访问本机或内网地址/,
  )
  await assert.rejects(
    () => tools.call('openlife_web_fetch', { url: 'file:///etc/passwd' }),
    /仅支持 http 或 https/,
  )
})

test('4. Session continuity: needsMemoryInjection, markMemoryInjected, and resetSession preserves memory/*.md', () => {
  const bot = get('bots', HEALTH_BOT_ID)
  const bundle1 = memoryPromptBundle(bot.id)

  // Cold start (no providerId yet) -> must inject memory
  assert.equal(needsMemoryInjection(bot, bundle1.sharedHash, bundle1.botHash), true)

  // Simulate active native session + stamp memory
  const current = sessionFor(bot)
  put('threads', {
    ...current,
    providerId: 'native-thread-123',
    turns: 5,
    contextTokens: 12000,
    lastUsage: { providerId: 'native-thread-123', input: 5000, output: 1200, total: 6200 },
    memo: '保留的跨轮摘要',
  })
  markMemoryInjected(bot, bundle1.sharedHash, bundle1.botHash)
  assert.equal(needsMemoryInjection(bot, bundle1.sharedHash, bundle1.botHash), false)

  // Mutating shared or bot memory flips needsMemoryInjection back to true
  upsertMemory({
    scope: 'bot',
    botId: bot.id,
    topic: '运动习惯',
    text: '晚饭后散步 30 分钟',
    sourceBot: bot.id,
    sourceName: bot.name,
  })
  const bundle2 = memoryPromptBundle(bot.id)
  assert.notEqual(bundle2.botHash, bundle1.botHash)
  assert.equal(needsMemoryInjection(bot, bundle2.sharedHash, bundle2.botHash), true)

  // resetSession clears providerId, turns, contextTokens, lastUsage, memoryStamp, while preserving memory/*.md
  const view = resetSession(bot.id)
  assert.equal(view.active, false)
  assert.equal(view.turns, 0)
  assert.equal(view.contextTokens, 0)
  assert.equal(view.memo, undefined)

  const afterReset = sessionFor(bot)
  assert.equal(afterReset.providerId, null)
  assert.equal(afterReset.turns, 0)
  assert.equal(afterReset.lastUsage, null)
  assert.equal(afterReset.memoryStamp, null)
  assert.equal(needsMemoryInjection(bot, bundle2.sharedHash, bundle2.botHash), true)

  // Memory files on disk remain completely intact
  const stillThere = listMemory('bot', bot.id).items.find((i) => i.topic === '运动习惯')
  assert.ok(stillThere && stillThere.text.includes('散步'))
  assert.ok(existsSync(join(memoryDir, 'shared.md')))
  assert.ok(existsSync(join(memoryDir, 'bots', `${bot.id}.md`)))

  // Also test keepMemo: true
  put('threads', { ...sessionFor(bot), providerId: 'native-thread-456', turns: 2, memo: '重要背景' })
  const viewKeep = resetSession(bot.id, { keepMemo: true })
  assert.equal(viewKeep.active, false)
  assert.equal(viewKeep.memo, '重要背景')
})

test('5. Manual calendar run passes targetDay and forbids silent reply in promptFor', () => {
  const bot = get('bots', HEALTH_BOT_ID)
  const mem = memoryPromptBundle(bot.id)
  const manualCard = makeRunningCard(HEALTH_BOT_ID, {
    trigger: 'owner',
    manual: true,
    targetDay: '2026-12-21',
    jobId: 'job-diet-1',
    origin: '每日饮食与睡眠打卡提醒（2026-12-21）',
    request: '请主动向用户询问今天的作息和饮食情况。',
  })

  const prompt = promptFor(manualCard, bot, [], { mem, injectMem: true })
  assert.ok(prompt.includes('"目标日期":"2026-12-21"'), 'prompt should include targetDay')
  assert.ok(prompt.includes('"手动触发日程":true'), 'prompt should mark manual calendar trigger')
  assert.ok(prompt.includes('严格针对 2026-12-21 这一天处理'), 'prompt should instruct bot to handle targetDay')
  assert.ok(prompt.includes('禁止返回 {"type":"silent"}'), 'prompt should forbid silent response on manual run')
})

test('6. Codex binary selection compares semver and picks highest version across CLI and Desktop', () => {
  assert.ok(compareSemver('codex-cli 0.180.0-alpha.5', 'codex-cli 0.162.1') > 0)
  assert.ok(compareSemver('codex-cli 0.180.0', 'codex-cli 0.180.0-alpha.5') > 0)
  assert.ok(compareSemver('codex-cli 0.180.0-alpha.12', 'codex-cli 0.180.0-alpha.5') > 0)
  assert.equal(compareSemver('codex-cli 0.162.1', 'codex-cli 0.162.1'), 0)

  const cli = ['node', 'npm/codex.js']
  const desktop = ['C:\\Program Files\\WindowsApps\\OpenAI.Codex\\app\\resources\\codex.exe']
  const pickedDesktop = pickNewestBinary([cli, desktop], (cmd) =>
    parseSemver(cmd === desktop ? 'codex-cli 0.180.0-alpha.5' : 'codex-cli 0.162.1'),
  )
  assert.deepEqual(pickedDesktop, desktop)

  const pickedCli = pickNewestBinary([desktop, cli], (cmd) =>
    parseSemver(cmd === desktop ? 'codex-cli 0.180.0-alpha.5' : 'codex-cli 0.180.0'),
  )
  assert.deepEqual(pickedCli, cli)
})

test('7. Isolated CODEX_HOME syncs auth/config without Desktop locks or notify hook, and isLost catches active writer', () => {
  const src = join(tempData, 'fake-user-codex')
  const dst = join(tempData, 'isolated-codex-home')
  mkdirSync(join(src, 'sessions'), { recursive: true })
  mkdirSync(join(src, 'thread-writer-locks'), { recursive: true })
  writeFileSync(join(src, 'auth.json'), '{"access_token":"demo"}', 'utf8')
  writeFileSync(
    join(src, 'config.toml'),
    'notify = ["C:\\\\Program Files\\\\WindowsApps\\\\OpenAI.Codex\\\\codex-computer-use.exe", "turn-ended"]\nmodel = "gpt-6.3-astra"\nmodel_reasoning_effort = "high"\nmodel_provider = "custom"\n\n[model_providers.custom]\nbase_url = "https://example.invalid"\n\n[mcp_servers.noisy]\nurl = "http://127.0.0.1:9999"\n\n[features]\napps = true\n',
    'utf8',
  )
  writeFileSync(join(src, 'sessions', 'desktop-only.jsonl'), '{}', 'utf8')
  writeFileSync(join(src, 'thread-writer-locks', 'lock-1'), '1', 'utf8')

  const out = prepareCodexHome({ sourceHome: src, targetHome: dst })
  assert.equal(out, dst)
  assert.equal(readFileSync(join(dst, 'auth.json'), 'utf8'), '{"access_token":"demo"}')
  const cfg = readFileSync(join(dst, 'config.toml'), 'utf8')
  assert.ok(!cfg.includes('notify ='), 'Desktop notify hook must be stripped from isolated config.toml')
  assert.ok(!cfg.includes('mcp_servers'), 'External mcp_servers must be stripped from isolated config.toml')
  assert.ok(cfg.includes('apps = false'), 'Codex apps must be forced off in isolated config.toml')
  assert.ok(cfg.includes('model_reasoning_effort = "high"'), 'Other config.toml settings must be preserved')
  assert.ok(cfg.includes('[model_providers.custom]'), 'Custom model_providers must be preserved')
  assert.equal(existsSync(join(dst, 'sessions', 'desktop-only.jsonl')), false, 'Desktop sessions must not be copied')
  assert.equal(existsSync(join(dst, 'thread-writer-locks', 'lock-1')), false, 'Desktop writer locks must not be copied')

  assert.equal(
    isLost('thread 01a2ad12-87d0-7d70-b0d1-b306c06a57e6 already has an active writer'),
    true,
    'isLost must recognize Codex active writer lock conflict',
  )
})

test('8. prepareStatelessCodexHome creates minimal config.toml (approval_policy=never, apps=false, no mcp_servers) and syncs auth.json without skills', () => {
  const src = join(tempData, 'fake-stateless-src-codex')
  const dst = join(tempData, 'fake-stateless-dst-codex')
  mkdirSync(join(src, 'skills', 'demo-skill'), { recursive: true })
  writeFileSync(join(src, 'auth.json'), '{"access_token":"stateless-tok"}', 'utf8')
  writeFileSync(join(src, '.env'), 'FOO=bar\n', 'utf8')
  writeFileSync(
    join(src, 'config.toml'),
    'model = "gpt-5"\n[mcp_servers.noisy]\nurl = "http://127.0.0.1:9999"\n[features]\napps = true\n',
    'utf8',
  )
  writeFileSync(join(src, 'skills', 'demo-skill', 'SKILL.md'), '# skill', 'utf8')

  const out = prepareStatelessCodexHome({ sourceHome: src, targetHome: dst })
  assert.equal(out, dst)
  assert.equal(readFileSync(join(dst, 'auth.json'), 'utf8'), '{"access_token":"stateless-tok"}')
  assert.equal(readFileSync(join(dst, '.env'), 'utf8'), 'FOO=bar\n')
  const cfg = readFileSync(join(dst, 'config.toml'), 'utf8')
  assert.ok(cfg.includes('approval_policy = "never"'), 'stateless config.toml must set approval_policy = "never"')
  assert.ok(cfg.includes('apps = false'), 'stateless config.toml must disable apps feature')
  assert.ok(!cfg.includes('mcp_servers'), 'stateless config.toml must not contain any mcp_servers')
  assert.equal(existsSync(join(dst, 'skills')), false, 'stateless CODEX_HOME must not copy or link skills/')
})

test('9. mcp.mjs tools/list returns [] with no active turn and strictly matches bridge.current.definitions during a turn', async () => {
  const bridge = await startBridge(definitions)
  const rpc = async (method, params = {}) => {
    const res = await fetch(bridge.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + bridge.token,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
    assert.equal(res.status, 200)
    return res.json()
  }

  try {
    // 1) No active turn -> tools/list must return [] (not fallback baseDefinitions) and tools/call must error
    const emptyList = await rpc('tools/list')
    assert.deepEqual(emptyList.result.tools, [])
    const rejectedCall = await rpc('tools/call', { name: 'openlife_card', arguments: { op: 'list' } })
    assert.equal(rejectedCall.result.isError, true)

    // 2) Active turn with subset definitions -> tools/list strictly matches bridge.current.definitions
    const subset = definitions.filter((d) => d.name === 'openlife_feature')
    bridge.current = {
      definitions: subset,
      async call(name, args) {
        return { called: name, args }
      },
    }
    const activeList = await rpc('tools/list')
    assert.deepEqual(
      activeList.result.tools.map((t) => t.name),
      ['openlife_feature'],
    )

    const okCall = await rpc('tools/call', { name: 'openlife_feature', arguments: { op: 'list' } })
    assert.equal(okCall.result.isError, false)
    assert.deepEqual(JSON.parse(okCall.result.content[0].text), {
      called: 'openlife_feature',
      args: { op: 'list' },
    })

    const unauthCall = await rpc('tools/call', { name: 'openlife_self', arguments: { op: 'list_versions' } })
    assert.equal(unauthCall.result.isError, true)

    // 3) After turn clears -> tools/list returns [] again
    bridge.current = null
    const clearedList = await rpc('tools/list')
    assert.deepEqual(clearedList.result.tools, [])
  } finally {
    bridge.close()
  }
})

test('10. schedule mode matches owner role-scoped tools, allows reversible direct writes with undo, keeps Gate/isolation, and updates promptFor', async () => {
  const healthBot = get('bots', HEALTH_BOT_ID)
  const assistant = get('bots', 'assistant')
  const ac = new AbortController()

  // Bot without github / without canDevelop -> schedule toolset matches owner toolset exactly
  const schedCard = makeRunningCard(HEALTH_BOT_ID, {
    trigger: 'schedule',
    origin: '每日饮食检查',
    request: '检查今日饮食记录',
  })
  const ownerCard = makeRunningCard(HEALTH_BOT_ID, { request: '今晚我打算 11 点半前睡觉' })
  const tSched = createTools(healthBot, schedCard, ac.signal)
  const tOwner = createTools(healthBot, ownerCard, ac.signal)
  assert.equal(tSched.mode, 'schedule')
  assert.equal(tSched.reportOnly, false)
  const names = tSched.definitions.map((d) => d.name)
  assert.deepEqual(names, tOwner.definitions.map((d) => d.name))
  assert.ok(names.includes('openlife_feature'))
  assert.ok(names.includes('openlife_memory'))
  assert.ok(names.includes('openlife_schedule'))
  assert.ok(names.includes('openlife_goal'))
  assert.ok(names.includes('openlife_card'))
  assert.ok(names.includes('openlife_team'))
  assert.ok(names.includes('openlife_web_fetch'))
  assert.ok(!names.includes('openlife_self'))
  assert.ok(!names.includes('openlife_watch'), 'schedule mode without bot.github must omit openlife_watch')
  assert.ok(!names.includes('openlife_github'), 'schedule mode without bot.github must omit openlife_github')

  // Unauthorized tool call without github is still rejected
  await assert.rejects(
    () => tSched.call('openlife_watch', { op: 'list' }),
    /不支持的工具或参数/,
  )

  // Reads are allowed
  const feat = await tSched.call('openlife_feature', { op: 'read', module: 'habit_log' })
  assert.equal(feat.module, 'habit_log')
  const mem = await tSched.call('openlife_memory', { op: 'read', scope: 'all' })
  assert.ok(Array.isArray(mem.shared))
  const jobs = await tSched.call('openlife_schedule', { op: 'list' })
  assert.ok(Array.isArray(jobs.items))

  // Safe reversible direct writes in the bot's own space succeed and are undoable
  const savedFeat = await tSched.call('openlife_feature', {
    op: 'invoke',
    module: 'habit_log',
    action: 'save',
    input: { day: '2026-12-23', cost: 20 },
  })
  assert.equal(savedFeat.ok, true)
  assert.equal(savedFeat.direct, true)
  assert.equal(savedFeat.undoable, true)
  const featOp = tSched.directOps.at(-1)
  const savedRow = all('habit_log_records').find((r) => r.day === '2026-12-23')
  assert.ok(savedRow)

  // Destructive extension action (not in directActions) still stages a Gate card
  const gatedRemove = await tSched.call('openlife_feature', {
    op: 'invoke',
    module: 'habit_log',
    action: 'remove',
    input: { id: savedRow.id },
  })
  assert.equal(gatedRemove.staged, true)
  assert.equal(gatedRemove.type, 'local')
  assert.ok(all('habit_log_records').find((r) => r.id === savedRow.id), 'remove must not execute directly')

  // Undo the direct feature write
  undoAction({ undo: featOp.undo })
  assert.equal(all('habit_log_records').find((r) => r.day === '2026-12-23'), undefined)

  // Memory upsert direct + undo
  const savedMem = await tSched.call('openlife_memory', {
    op: 'upsert',
    scope: 'bot',
    topic: 'sched-test',
    text: 'v',
  })
  assert.equal(savedMem.ok, true)
  assert.equal(savedMem.direct, true)
  assert.equal(savedMem.undoable, true)
  assert.ok(listMemory('bot', HEALTH_BOT_ID).items.some((i) => i.topic === 'sched-test'))
  undoAction({ undo: tSched.directOps.at(-1).undo })
  assert.ok(!listMemory('bot', HEALTH_BOT_ID).items.some((i) => i.topic === 'sched-test'))

  // Schedule upsert direct + undo
  const savedJob = await tSched.call('openlife_schedule', {
    op: 'upsert',
    title: '写测试',
    prompt: 'p',
    day: '2099-01-01',
    time: '10:00',
    repeat: 'once',
  })
  assert.equal(savedJob.ok, true)
  assert.equal(savedJob.direct, true)
  assert.equal(savedJob.undoable, true)
  assert.ok(get('jobs', savedJob.job.id))
  undoAction({ undo: tSched.directOps.at(-1).undo })
  assert.equal(get('jobs', savedJob.job.id), null)

  // Team message is allowed in schedule mode
  const teamMsg = await tSched.call('openlife_team', { op: 'message', bot: 'assistant', task: 'hi' })
  assert.equal(teamMsg.ok, true)
  assert.equal(teamMsg.queued, true)

  // Bot WITH github gets full openlife_watch in schedule mode (matching owner)
  const assistantSchedCard = makeRunningCard('assistant', {
    trigger: 'schedule',
    origin: '每日汇总',
    request: '检查关注仓库',
  })
  const assistantOwnerCard = makeRunningCard('assistant', { request: '检查关注仓库' })
  const tAssistantSched = createTools(assistant, assistantSchedCard, ac.signal)
  const tAssistantOwner = createTools(assistant, assistantOwnerCard, ac.signal)
  const watchDef = tAssistantSched.definitions.find((d) => d.name === 'openlife_watch')
  const ownerWatchDef = tAssistantOwner.definitions.find((d) => d.name === 'openlife_watch')
  assert.ok(watchDef, 'schedule mode with bot.github should expose openlife_watch')
  assert.deepEqual(watchDef.inputSchema.properties.op.enum, ownerWatchDef.inputSchema.properties.op.enum)
  assert.ok(watchDef.inputSchema.properties.op.enum.includes('start'))
  assert.ok(watchDef.inputSchema.properties.op.enum.includes('stop'))
  const watchList = await tAssistantSched.call('openlife_watch', { op: 'list' })
  assert.equal(watchList.connected, false)

  // With github connected, start/stop run directly with undo in schedule mode
  const prevSettings = get('settings', 'main')
  const prevWatches = new Set(all('watches').map((w) => w.id))
  try {
    put('settings', { ...prevSettings, github: 'octocat' })
    const tWatchConnected = createTools(assistant, assistantSchedCard, ac.signal)
    const started = await tWatchConnected.call('openlife_watch', { op: 'start', repo: 'octocat/demo' })
    assert.equal(started.ok, true)
    assert.equal(started.direct, true)
    assert.equal(started.undoable, true)
    assert.ok(all('watches').some((w) => w.repo === 'octocat/demo'))
    const stopped = await tWatchConnected.call('openlife_watch', { op: 'stop', repo: 'octocat/demo' })
    assert.equal(stopped.ok, true)
    assert.equal(stopped.direct, true)
    assert.equal(stopped.undoable, true)
    assert.ok(!all('watches').some((w) => w.repo === 'octocat/demo'))
    undoAction({ undo: tWatchConnected.directOps.at(-1).undo })
    assert.ok(all('watches').some((w) => w.repo === 'octocat/demo'))
  } finally {
    for (const w of all('watches')) {
      if (!prevWatches.has(w.id)) drop('watches', w.id)
    }
    put('settings', prevSettings)
  }

  // promptFor checks: schedule no longer says 只读模式, clearly explains role capabilities & Gate approval
  const memBundle = memoryPromptBundle(healthBot.id)
  const schedPrompt = promptFor(schedCard, healthBot, [], { mem: memBundle, injectMem: true })
  assert.ok(!schedPrompt.includes('只读模式'))
  assert.ok(schedPrompt.includes('定时日程任务'))
  assert.ok(schedPrompt.includes('本领域工具能力'))
  assert.ok(schedPrompt.includes('审批卡'))
  const ownerPrompt = promptFor(ownerCard, healthBot, [], { mem: memBundle, injectMem: true })
  assert.ok(ownerPrompt.includes('followUp:'))
})

test('11. summarizePullFiles and pullDetails return bounded PR metadata, diffs, checks, and survive check-runs errors', async () => {
  // summarizePullFiles enforces maxFiles and maxPatchChars caps with truncated flag
  const manyFiles = Array.from({ length: 25 }, (_, i) => ({
    filename: `src/file-${i}.js`,
    status: 'modified',
    additions: 10,
    deletions: 2,
    patch: 'x'.repeat(1000),
  }))
  const byCount = summarizePullFiles(manyFiles, 20, 50000)
  assert.equal(byCount.files.length, 20)
  assert.equal(byCount.truncated, true)

  const byPatch = summarizePullFiles(manyFiles.slice(0, 5), 20, 2500)
  assert.equal(byPatch.files.length, 5)
  assert.equal(byPatch.truncated, true)
  const totalPatchLen = byPatch.files.reduce((sum, f) => sum + f.patch.length, 0)
  assert.equal(totalPatchLen, 2500)

  const exactFit = summarizePullFiles(
    [{ filename: 'README.md', status: 'modified', additions: 1, deletions: 0, patch: '+hi' }],
    20,
    16000,
  )
  assert.equal(exactFit.truncated, false)
  assert.equal(exactFit.files[0].patch, '+hi')

  // pullDetails with mocked request returning PR metadata, files, and checks
  const longBody = 'A'.repeat(3000)
  const mockRequest = async (endpoint) => {
    if (endpoint === 'repos/octocat/demo/pulls/12') {
      return {
        html_url: 'https://github.com/octocat/demo/pull/12',
        title: 'Harden auth middleware',
        state: 'open',
        draft: false,
        user: { login: 'alice' },
        base: { ref: 'main' },
        head: { ref: 'fix/auth', sha: 'deadbeef1234' },
        mergeable_state: 'clean',
        additions: 42,
        deletions: 7,
        changed_files: 2,
        body: longBody,
      }
    }
    if (endpoint === 'repos/octocat/demo/pulls/12/files?per_page=100') {
      return [
        { filename: 'lib/auth.mjs', status: 'modified', additions: 40, deletions: 7, patch: '@@ -1 +1 @@\n+check()' },
        { filename: 'assets/logo.png', status: 'added', additions: 2, deletions: 0 },
      ]
    }
    if (endpoint === 'repos/octocat/demo/commits/deadbeef1234/check-runs?per_page=30') {
      return {
        check_runs: [
          { name: 'unit-tests', status: 'completed', conclusion: 'success' },
          { name: 'lint', status: 'completed', conclusion: 'failure' },
        ],
      }
    }
    throw new Error('unexpected endpoint: ' + endpoint)
  }

  const details = await pullDetails('octocat', 'demo', 12, mockRequest)
  assert.equal(details.repo, 'octocat/demo')
  assert.equal(details.number, 12)
  assert.equal(details.author, 'alice')
  assert.equal(details.base, 'main')
  assert.equal(details.head, 'fix/auth')
  assert.equal(details.additions, 42)
  assert.equal(details.deletions, 7)
  assert.equal(details.changedFiles, 2)
  assert.equal(details.body.length, 2500, 'PR body must be trimmed to 2500 chars')
  assert.equal(details.truncated, false)
  assert.equal(details.files.length, 2)
  assert.equal(details.files[1].patch, '')
  assert.deepEqual(details.checks, [
    { name: 'unit-tests', status: 'completed', conclusion: 'success' },
    { name: 'lint', status: 'completed', conclusion: 'failure' },
  ])

  // Graceful fallback when check-runs API throws (e.g. 403 missing checks:read)
  const detailsNoChecks = await pullDetails('octocat', 'octocat/demo', 12, async (endpoint) => {
    if (endpoint.includes('/check-runs')) throw new Error('HTTP 403 Forbidden')
    return mockRequest(endpoint)
  })
  assert.deepEqual(detailsNoChecks.checks, [])
  assert.equal(detailsNoChecks.title, 'Harden auth middleware')

  // Invalid PR number rejected
  await assert.rejects(() => pullDetails('octocat', 'demo', 0, mockRequest), /PR 编号/)
})

test('12. parseSearchHtml decodes DuckDuckGo uddg redirects, strips tags/entities, caps limit, and webSearch handles abort gracefully', async () => {
  const sampleHtml = `
    <div class="results">
      <div class="result">
        <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fweather.example.com%2Fbeijing%3Fd%3D1&amp;rut=abc">Beijing <b>Weather</b> &amp; Forecast</a>
        <a class="result__snippet">Tomorrow: <b>-2&deg;C</b> to 6&deg;C, sunny &amp; breezy.</a>
      </div>
      <div class="result">
        <a class="result__a" href="https://airport.example.com/hongqiao">Hongqiao T2 Guide</a>
        <div class="result__snippet">Arrive 90 minutes before departure.</div>
      </div>
      <div class="result">
        <a class="result__a" href="https://airport.example.com/hongqiao">Duplicate URL should be skipped</a>
        <div class="result__snippet">Dup</div>
      </div>
      <div class="result">
        <a class="result__a" href="https://extra.example.com/third">Third Result</a>
        <span class="result__snippet">Extra snippet</span>
      </div>
    </div>
  `
  const parsed = parseSearchHtml(sampleHtml, 2)
  assert.equal(parsed.length, 2)
  assert.equal(parsed[0].title, 'Beijing Weather & Forecast')
  assert.equal(parsed[0].url, 'https://weather.example.com/beijing?d=1')
  assert.ok(parsed[0].snippet.includes('Tomorrow:'))
  assert.ok(parsed[0].snippet.includes('sunny & breezy.'))
  assert.equal(parsed[1].title, 'Hongqiao T2 Guide')
  assert.equal(parsed[1].url, 'https://airport.example.com/hongqiao')

  // Full list without duplicate
  const parsedAll = parseSearchHtml(sampleHtml, 6)
  assert.equal(parsedAll.length, 3)
  assert.equal(parsedAll[2].url, 'https://extra.example.com/third')

  // Graceful non-throwing error on aborted signal
  const ac = new AbortController()
  ac.abort()
  const abortedRes = await webSearch('北京天气', 6, ac.signal)
  assert.equal(abortedRes.query, '北京天气')
  assert.deepEqual(abortedRes.results, [])
  assert.ok(abortedRes.error)
})

test('13. prework tool mode allows read-only research + github Gate comment staging while rejecting all direct writes', async () => {
  put('settings', { ...get('settings', 'main'), github: 'octocat' })
  const assistant = get('bots', 'assistant')
  const healthBot = get('bots', HEALTH_BOT_ID)
  const ac = new AbortController()

  // Bot WITH github in prework mode
  const preworkCard = makeRunningCard('assistant', {
    trigger: 'review',
    prework: true,
    origin: '主动跟进',
    request: 'GitHub 更新',
  })
  const tPre = createTools(assistant, preworkCard, ac.signal)
  assert.equal(tPre.mode, 'prework')
  const preNames = tPre.definitions.map((d) => d.name)
  assert.ok(preNames.includes('openlife_web_search'))
  assert.ok(preNames.includes('openlife_web_fetch'))
  assert.ok(preNames.includes('openlife_watch'))
  assert.ok(preNames.includes('openlife_card'))
  assert.ok(preNames.includes('openlife_feature'))
  assert.ok(preNames.includes('openlife_memory'))
  assert.ok(preNames.includes('openlife_goal'))
  assert.ok(preNames.includes('openlife_schedule'))
  assert.ok(preNames.includes('openlife_team'))
  assert.ok(!preNames.includes('openlife_self'), 'prework must never expose openlife_self')

  assert.deepEqual(
    tPre.definitions.find((d) => d.name === 'openlife_watch').inputSchema.properties.op.enum,
    ['list', 'inspect_pr'],
  )

  // Read-only research calls succeed
  const feat = await tPre.call('openlife_feature', { op: 'read', module: 'habit_log' })
  assert.equal(feat.module, 'habit_log')
  const mem = await tPre.call('openlife_memory', { op: 'read', scope: 'shared' })
  assert.ok(Array.isArray(mem.items))
  const watches = await tPre.call('openlife_watch', { op: 'list' })
  assert.equal(watches.connected, true)

  // Staging a github comment Gate approval card succeeds
  const staged = await tPre.call('openlife_card', {
    op: 'create',
    kind: 'github',
    operation: 'comment',
    repo: 'octocat/demo',
    number: 99,
    title: 'PR #99 审阅评论',
    body: '建议处理空指针边界。',
  })
  assert.equal(staged.staged, true)
  assert.equal(staged.type, 'github')
  assert.equal(tPre.proposal.type, 'github')
  assert.equal(tPre.proposal.action.operation, 'comment')
  assert.equal(tPre.proposal.action.repo, 'octocat/demo')
  assert.equal(tPre.proposal.action.number, 99)

  // Reject non-comment github operation & non-github card creation in prework
  await assert.rejects(
    () =>
      tPre.call('openlife_card', {
        op: 'create',
        kind: 'github',
        operation: 'issue',
        repo: 'octocat/demo',
        title: '新建 issue',
        body: '不允许',
      }),
    /仅允许生成 PR 评论审批卡/,
  )
  await assert.rejects(
    () =>
      tPre.call('openlife_card', {
        op: 'create',
        kind: 'result',
        title: '普通卡',
        body: '不允许',
      }),
    /只读轮次仅允许查询/,
  )

  // Strictly reject ALL direct writes in prework mode
  await assert.rejects(
    () =>
      tPre.call('openlife_feature', {
        op: 'invoke',
        module: 'habit_log',
        action: 'save',
        input: { day: '2026-12-26', cost: 20 },
      }),
    /无权执行操作/,
  )
  await assert.rejects(
    () =>
      tPre.call('openlife_schedule', {
        op: 'upsert',
        title: '禁止写入',
        prompt: 'p',
        day: '2099-01-01',
        time: '10:00',
        repeat: 'once',
      }),
    /无权执行操作/,
  )
  await assert.rejects(
    () => tPre.call('openlife_memory', { op: 'upsert', scope: 'bot', topic: 'k', text: 'v' }),
    /无权执行操作/,
  )
  await assert.rejects(
    () => tPre.call('openlife_watch', { op: 'start', repo: 'octocat/demo' }),
    /无权执行操作/,
  )
  await assert.rejects(
    () => tPre.call('openlife_self', { op: 'develop', task: '改源码' }),
    /不支持的工具或参数/,
  )

  // Bot WITHOUT github in prework mode omits openlife_watch and openlife_card(create)
  const noGhCard = makeRunningCard(HEALTH_BOT_ID, {
    trigger: 'review',
    prework: true,
    origin: '主动跟进',
    request: '临近日程',
  })
  const tPreNoGh = createTools(healthBot, noGhCard, ac.signal)
  assert.equal(tPreNoGh.mode, 'prework')
  assert.ok(!tPreNoGh.definitions.some((d) => d.name === 'openlife_watch'))
  assert.deepEqual(
    tPreNoGh.definitions.find((d) => d.name === 'openlife_card').inputSchema.properties.op.enum,
    ['list', 'search'],
  )
  await assert.rejects(
    () =>
      tPreNoGh.call('openlife_card', {
        op: 'create',
        kind: 'github',
        operation: 'comment',
        repo: 'octocat/demo',
        number: 1,
        body: 'nope',
      }),
    /无权执行操作/,
  )

  put('settings', { ...get('settings', 'main'), github: null })
})

test('14. allowSelfEdit defaults to true and toggling false hides/blocks openlife_self & prompts & evolution', async () => {
  assert.equal(settings().allowSelfEdit, true)
  const assistant = get('bots', 'assistant')
  const ac = new AbortController()
  const ownerCard = makeRunningCard('assistant')
  const mem = memoryPromptBundle('assistant')

  // Default ON: openlife_self is exposed and mentioned in prompt
  const tOn = createTools(assistant, ownerCard, ac.signal)
  assert.ok(tOn.definitions.some((d) => d.name === 'openlife_self'))
  assert.ok(promptFor(ownerCard, assistant, [], { mem, injectMem: true }).includes('openlife_self'))

  // Toggle OFF: hidden from definitions, blocked on invoke, omitted from prompts, rejected by prepareChange
  const savedOff = manage('settings', { allowSelfEdit: false })
  assert.equal(savedOff.allowSelfEdit, false)
  assert.equal(settings().allowSelfEdit, false)

  const tOff = createTools(assistant, ownerCard, ac.signal)
  assert.ok(!tOff.definitions.some((d) => d.name === 'openlife_self'))
  await assert.rejects(
    () => tOff.call('openlife_self', { op: 'list_versions' }),
    /不支持的工具或参数|关闭工作台源码自进化/,
  )
  // Even a tools handle created while ON blocks invoke once toggled OFF
  await assert.rejects(
    () => tOn.call('openlife_self', { op: 'list_versions' }),
    /关闭工作台源码自进化/,
  )

  const delegatedCard = makeRunningCard('assistant', {
    trigger: 'handoff',
    delegated: true,
    route: [WORK_BOT_ID, 'assistant'],
  })
  const tDelOff = createTools(assistant, delegatedCard, ac.signal)
  assert.ok(!tDelOff.definitions.some((d) => d.name === 'openlife_self'))
  assert.ok(!promptFor(ownerCard, assistant, [], { mem, injectMem: true }).includes('openlife_self'))
  assert.ok(!promptFor(delegatedCard, assistant, [], { mem, injectMem: true }).includes('openlife_self'))

  await assert.rejects(
    () => prepareChange([{ file: 'app.jsx', find: 'a', replace: 'b' }], { 'app.jsx': 'a' }),
    /关闭工作台源码自进化/,
  )

  // Toggle back ON
  const savedOn = manage('settings', { allowSelfEdit: true })
  assert.equal(savedOn.allowSelfEdit, true)
  assert.ok(createTools(assistant, ownerCard, ac.signal).definitions.some((d) => d.name === 'openlife_self'))
})

test('15. inspectWorkspace ignores .agents/mcp_config.json and enforces surface=ui', () => {
  const wsSrc = join(tempData, 'ws-src-fixture')
  const wsRoot = join(tempData, 'ws-root-fixture')
  mkdirSync(join(wsSrc, 'web'), { recursive: true })
  mkdirSync(join(wsSrc, 'lib'), { recursive: true })
  writeFileSync(join(wsSrc, 'web', 'app.jsx'), 'export const app = 1\n', 'utf8')
  writeFileSync(join(wsSrc, 'lib', 'domain.mjs'), 'export const d = 1\n', 'utf8')

  const baseFiles = {
    'app.jsx': 'export const app = 1\n',
    'lib/domain.mjs': 'export const d = 1\n',
  }
  const ws = createWorkspace(baseFiles, { dir: wsSrc, rootDir: wsRoot })
  try {
    // Antigravity writes .agents/mcp_config.json inside the worktree
    mkdirSync(join(ws.dir, '.agents'), { recursive: true })
    writeFileSync(join(ws.dir, '.agents', 'mcp_config.json'), '{"mcpServers":{}}', 'utf8')
    writeFileSync(join(ws.dir, 'web', 'app.jsx'), 'export const app = 2\n', 'utf8')

    const inspected = inspectWorkspace(ws, baseFiles, { surface: 'ui' })
    assert.deepEqual(inspected.changed, ['app.jsx'])

    // Editing a backend file under surface='ui' must be rejected
    writeFileSync(join(ws.dir, 'lib', 'domain.mjs'), 'export const d = 2\n', 'utf8')
    assert.throws(() => inspectWorkspace(ws, baseFiles, { surface: 'ui' }), /本次仅限界面，不能修改后端文件/)
  } finally {
    ws.cleanup()
  }
  assert.equal(existsSync(ws.dir), false, 'workspace cleanup should remove dir including .agents')
})

test('16. refreshEngines mutates installed live, preferredEngine follows priority, and seed honors defaultEngine', () => {
  const savedSnapshot = { ...installed }
  try {
    // Only claude & antigravity -> preferred is claude
    refreshEngines(() => ({
      codex: undefined,
      claude: ['claude'],
      antigravity: ['agy'],
      gh: undefined,
    }))
    assert.equal(installed.codex, false)
    assert.equal(installed.claude, true)
    assert.equal(installed.antigravity, true)
    assert.equal(installed.gh, false)
    assert.equal(preferredEngine(), 'claude')

    // Only antigravity -> preferred is antigravity
    refreshEngines(() => ({
      codex: undefined,
      claude: undefined,
      antigravity: ['agy'],
      gh: ['gh'],
    }))
    assert.equal(installed.antigravity, true)
    assert.equal(installed.gh, true)
    assert.equal(preferredEngine(), 'antigravity')

    // None installed -> fallback codex
    refreshEngines(() => ({
      codex: undefined,
      claude: undefined,
      antigravity: undefined,
      gh: undefined,
    }))
    assert.equal(preferredEngine(), 'codex')

    // Verify seed(defaultEngine) uses passed engine and defaults allowSelfEdit to true
    const prevSettings = get('settings', 'main')
    const prevAssistant = get('bots', 'assistant')
    drop('settings', 'main')
    drop('bots', 'assistant')
    seed('antigravity')
    assert.equal(get('bots', 'assistant').name, 'chef')
    assert.equal(get('bots', 'assistant').engine, 'antigravity')
    assert.equal(get('settings', 'main').allowSelfEdit, true)
    // Restore original test records
    put('settings', prevSettings)
    put('bots', prevAssistant)
  } finally {
    refreshEngines(() => ({
      codex: savedSnapshot.codex ? ['codex'] : undefined,
      claude: savedSnapshot.claude ? ['claude'] : undefined,
      antigravity: savedSnapshot.antigravity ? ['agy'] : undefined,
      gh: savedSnapshot.gh ? ['gh'] : undefined,
    }))
  }
})

test('17. Bot avatars support 15 gradient icons and auto-inference without colliding on star', async () => {
  const { BOT_ICONS, inferBotIcon, normalizeBotIcon, saveBot, propose } = await import('../lib/domain.mjs')
  assert.equal(BOT_ICONS.length, 15)

  assert.equal(inferBotIcon('Coding', '负责代码审查与PR'), 'code')
  assert.equal(inferBotIcon('Health', '负责记录饮食与睡眠'), 'health')
  assert.equal(inferBotIcon('study', '负责期末复习规划'), 'book')
  assert.equal(inferBotIcon('mail', '负责整理重要邮件'), 'mail')
  assert.equal(inferBotIcon('news', '负责每日推送AI前沿资讯'), 'news')

  // Unknown role rotates away from used icons instead of collapsing to 'star'
  const rotated1 = inferBotIcon('Alpha', '神秘助手', [{ icon: 'sparkles', paused: false }])
  assert.notEqual(rotated1, 'star')
  assert.notEqual(rotated1, 'sparkles')

  // Explicit built-in icons are preserved; unsupported values (including emoji/HTML) fall back to inferred icon
  assert.equal(normalizeBotIcon('star', 'Coding', '代码开发'), 'star')
  assert.equal(normalizeBotIcon('🦊', 'news', '简报'), 'news')
  assert.equal(normalizeBotIcon('<script>', 'news', '简报'), 'news')

  const walletBot = saveBot({
    name: '订阅管家测试',
    role: '负责追踪订阅与开销',
    engine: 'codex',
  })
  assert.equal(walletBot.icon, 'wallet')

  const proposed = propose('bot_create', {
    name: '账单小管家',
    role: '负责追踪订阅与开销预算',
    engine: 'codex',
  })
  assert.equal(proposed.icon, 'wallet')
  drop('bots', walletBot.id)
})

test.after(() => {
  try {
    db.close()
  } catch {}
  rmSync(tempData, { recursive: true, force: true })
})
