import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tempData = mkdtempSync(join(tmpdir(), 'openlife-upgrade-test-'))
const tempStage = join(tempData, 'stage')
const HABIT_BOT_ID = 'habit-coach-01'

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

const { all, get, put, db, seed, stamp, inbox } = await import('../lib/store.mjs')
const {
  loadFeatures,
  featureCatalog,
  readFeature,
  featureWatchFor,
  isDirectExtensionAction,
  applyExtensionDirect,
  undoExtension,
} = await import('../lib/features.mjs')
const { applyLocal, manage, propose, saveBot, setWatchAnalyze, undoAction, watchDirect } = await import(
  '../lib/domain.mjs'
)
const {
  inQuietHours,
  startMonitoring,
  planReview,
  queueReview,
  reviewTick,
  settleReview,
  checkinView,
  isPreworkPlan,
  preworkPrompt,
} = await import('../lib/checkins.mjs')
const { saveGoal, goalProposal, goalContext } = await import('../lib/goals.mjs')
const { createTools } = await import('../lib/tools.mjs')
const { listVersions } = await import('../lib/versions.mjs')
const { pending } = await import('../lib/deployment.mjs')

const HEALTH_BOT_ID = HABIT_BOT_ID

seed()
put('bots', {
  id: HEALTH_BOT_ID,
  name: '健康管家',
  icon: 'apple',
  role: '管理饮食与睡眠',
  engine: 'codex',
  model: '',
  memory: '',
  github: false,
  proactive: true,
})
await loadFeatures()
startMonitoring()

test('1. featureCatalog, readFeature(habit_log), and featureWatchFor(habit_log_records)', () => {
  const catalog = featureCatalog()
  const hl = catalog.find((f) => f.module === 'habit_log')
  assert.ok(hl, 'habit_log should be present in featureCatalog')
  assert.equal(hl.title, '习惯记录')
  assert.equal(hl.route, 'habit-log')
  assert.equal(hl.bot, HEALTH_BOT_ID)
  assert.deepEqual(hl.directActions, ['save'])
  assert.deepEqual(hl.watchKinds, ['habit_log_records'])

  const read = readFeature('habit_log')
  assert.equal(read.module, 'habit_log')
  assert.equal(read.title, '习惯记录')
  assert.equal(read.bot, HEALTH_BOT_ID)
  assert.ok(read.data && typeof read.data.summary === 'object')
  assert.ok(read.actions.save && read.actions.remove)

  const watch = featureWatchFor('habit_log_records')
  assert.ok(watch, 'habit_log_records should be watched')
  assert.equal(watch.module, 'habit_log')
  assert.equal(watch.bot, HEALTH_BOT_ID)
  assert.equal(watch.title, '习惯记录')
  assert.equal(typeof watch.summarize, 'function')
  assert.equal(featureWatchFor('nonexistent_table'), null)
})

test('2. applyExtensionDirect + undoExtension/undoAction cleanly writes and reverts habit_log_records and rejects remove', () => {
  assert.equal(isDirectExtensionAction('habit_log', 'save'), true)
  assert.equal(isDirectExtensionAction('habit_log', 'remove'), false)
  assert.throws(
    () =>
      applyExtensionDirect(HEALTH_BOT_ID, {
        module: 'habit_log',
        action: 'remove',
        input: { id: 'fake-id' },
      }),
    /未授权直接执行此扩展操作/,
  )

  const testDay = '2026-12-18'
  const saved = applyExtensionDirect(HEALTH_BOT_ID, {
    module: 'habit_log',
    action: 'save',
    input: {
      day: testDay,
      breakfast: '燕麦牛奶',
      lunch: '番茄鸡蛋面',
      dinner: '清炒西兰花',
      cost: 32,
      bedtime: '23:30',
      waketime: '07:30',
      sleepQuality: '好',
      notes: '测试写入',
    },
  })
  assert.ok(saved.result.includes(testDay))
  assert.ok(saved.undo && saved.undo.changes.length === 1)
  const recordId = saved.undo.changes[0].id
  const stored = get('habit_log_records', recordId)
  assert.ok(stored)
  assert.equal(stored.cost, 32)
  assert.equal(stored.sleepHours, 8)

  // Update same day, then undo via undoAction({ undo: { kind: 'extension', data } })
  const updated = applyExtensionDirect(HEALTH_BOT_ID, {
    module: 'habit_log',
    action: 'save',
    input: {
      day: testDay,
      breakfast: '燕麦牛奶',
      lunch: '牛肉饭',
      dinner: '沙拉',
      cost: 48,
      bedtime: '00:30',
      waketime: '07:30',
      sleepQuality: '一般',
      notes: '更新后',
    },
  })
  assert.equal(get('habit_log_records', recordId).cost, 48)

  const revertUpdate = undoAction({ undo: { kind: 'extension', data: updated.undo } })
  assert.ok(revertUpdate.result)
  assert.equal(get('habit_log_records', recordId).cost, 32)
  assert.equal(get('habit_log_records', recordId).notes, '测试写入')

  // Undo the original insert via undoExtension (wait: afterHash changed on put, so test fresh insert -> undoExtension)
  const day2 = '2026-12-17'
  const inserted = applyExtensionDirect(HEALTH_BOT_ID, {
    module: 'habit_log',
    action: 'save',
    input: { day: day2, cost: 20, bedtime: '23:00', waketime: '07:00', sleepQuality: '好' },
  })
  const id2 = inserted.undo.changes[0].id
  assert.ok(get('habit_log_records', id2))
  undoExtension(inserted.undo)
  assert.equal(get('habit_log_records', id2), null)

  // Also test undoAction for 'item' kind (note create + undo)
  const note = put('notes', { bot: HEALTH_BOT_ID, text: '可撤销测试笔记' })
  undoAction({
    undo: { kind: 'item', table: 'notes', id: note.id, before: null, afterHash: stamp(note) },
  })
  assert.equal(get('notes', note.id), null)
})

test('3. noisy 6s feature mutation trigger and 70-char conversation trigger are removed while notes trigger remains', () => {
  const selfSaved = applyExtensionDirect(HEALTH_BOT_ID, {
    module: 'habit_log',
    action: 'save',
    input: {
      day: '2026-12-25',
      breakfast: '豆浆',
      lunch: '拌面',
      dinner: '粥',
      cost: 28,
      bedtime: '23:30',
      waketime: '07:30',
      sleepQuality: '好',
    },
  })
  const selfId = selfSaved.undo.changes[0].id
  const selfEvents = db
    .prepare("SELECT * FROM openlife_inbox WHERE bot = ? AND kind = 'feature' AND ref = ?")
    .all(HEALTH_BOT_ID, `habit_log:habit_log_records:${selfId}`)
  assert.equal(selfEvents.length, 0, 'bot direct write should NOT post feature inbox event')

  const row = put('habit_log_records', {
    day: '2026-12-19',
    breakfast: '豆浆',
    lunch: '盖浇饭',
    dinner: '馄饨',
    cost: 42,
    bedtime: '01:00',
    waketime: '07:30',
    sleepHours: 6.5,
    sleepQuality: '较差',
    notes: '直接写库不再触发 6 秒即时复查',
  })
  const featureEvents = db
    .prepare("SELECT * FROM openlife_inbox WHERE bot = ? AND kind = 'feature' AND ref = ?")
    .all(HEALTH_BOT_ID, `habit_log:habit_log_records:${row.id}`)
  assert.equal(featureEvents.length, 0, '6s feature mutation trigger must be removed')

  const longCard = put('cards', {
    bot: HEALTH_BOT_ID,
    state: 'open',
    type: 'result',
    trigger: 'owner',
    request: '这是一段超过七十个字的长对话内容，用来验证旧版七十字对话自动触发后台复查的规则已经被彻底移除，不会再产生任何 conversation 类型的收件箱事件。',
    title: '长对话回复',
    body: '正常答复内容',
  })
  const convEvents = db
    .prepare("SELECT * FROM openlife_inbox WHERE bot = ? AND kind = 'conversation' AND ref = ?")
    .all(HEALTH_BOT_ID, longCard.id)
  assert.equal(convEvents.length, 0, '70-char conversation trigger must be removed')

  const note = put('notes', { bot: HEALTH_BOT_ID, text: '仍然保留的笔记变化触发' })
  const noteEvents = db
    .prepare("SELECT * FROM openlife_inbox WHERE bot = ? AND kind = 'notes' AND ref = ?")
    .all(HEALTH_BOT_ID, note.id)
  assert.equal(noteEvents.length, 1, 'notes mutation trigger should still post into openlife_inbox')
})

test('4. inQuietHours (default 02:00-08:00, wrap-around, disabled when start===end) and checkin failure refund', () => {
  // Default quiet hours: 02:00-08:00
  assert.equal(inQuietHours(new Date('2026-12-20T01:59:00')), false)
  assert.equal(inQuietHours(new Date('2026-12-20T02:00:00')), true)
  assert.equal(inQuietHours(new Date('2026-12-20T07:59:00')), true)
  assert.equal(inQuietHours(new Date('2026-12-20T08:00:00')), false)
  assert.equal(inQuietHours(new Date('2026-12-20T23:30:00')), false)

  // Custom wrap-around quiet hours via manage('settings'): 23:00-07:00
  const savedWrap = manage('settings', { shared: '', notify: true, proactive: true, quietStart: 23, quietEnd: 7 })
  assert.equal(savedWrap.quietStart, 23)
  assert.equal(savedWrap.quietEnd, 7)
  assert.equal(inQuietHours(new Date('2026-12-20T22:59:00')), false)
  assert.equal(inQuietHours(new Date('2026-12-20T23:00:00')), true)
  assert.equal(inQuietHours(new Date('2026-12-20T03:00:00')), true)
  assert.equal(inQuietHours(new Date('2026-12-20T06:59:00')), true)
  assert.equal(inQuietHours(new Date('2026-12-20T07:00:00')), false)

  // Disabled when start === end
  manage('settings', { shared: '', notify: true, proactive: true, quietStart: 6, quietEnd: 6 })
  assert.equal(inQuietHours(new Date('2026-12-20T06:00:00')), false)
  assert.equal(inQuietHours(new Date('2026-12-20T03:00:00')), false)

  // Invalid quiet hours rejected
  assert.throws(
    () => manage('settings', { shared: '', notify: true, proactive: true, quietStart: 24, quietEnd: 8 }),
    /免打扰时间/,
  )

  // Restore default 2-8
  manage('settings', { shared: '', notify: true, proactive: true, quietStart: 2, quietEnd: 8 })

  // Check-in failure refunds autoCount and lastAutoAt
  const bot = get('bots', HEALTH_BOT_ID)
  const now = new Date('2026-12-20T14:00:00').getTime()
  const fakeEvent = { id: 'evt-refund-1', bot: HEALTH_BOT_ID, kind: 'notes', ref: 'n1' }
  const plan = planReview(bot, now, false, [fakeEvent])
  assert.ok(plan, 'planReview should return a plan outside quiet hours')
  const reviewCard = queueReview(
    bot,
    plan,
    (payload) => put('cards', { ...payload, state: 'running', type: 'result', body: '', title: '复查' }),
    [],
  )
  const afterQueue = get('reviews', 'review/' + HEALTH_BOT_ID)
  assert.equal(afterQueue.autoCount, 1)
  assert.equal(afterQueue.lastAutoAt, now)

  // Simulate check-in failure -> should refund count & cooldown, while applying retryAfter backoff
  settleReview(reviewCard, null, '检查失败 · 模拟网络错误')
  const afterFail = get('reviews', 'review/' + HEALTH_BOT_ID)
  assert.equal(afterFail.autoCount, 0, 'failed check-in must refund daily autoCount')
  assert.equal(afterFail.lastAutoAt, null, 'failed check-in must refund lastAutoAt cooldown')
  assert.ok(afterFail.retryAfter > Date.now(), 'failed check-in must set retryAfter backoff')
  manage('settings', { shared: '', notify: true, proactive: true, quietStart: 6, quietEnd: 6 })
  assert.equal(
    planReview(bot, afterFail.retryAfter - 60000, false, [fakeEvent]),
    undefined,
    'planReview must respect retryAfter backoff after failure',
  )
  assert.ok(
    planReview(bot, afterFail.retryAfter + 1000, false, [fakeEvent]),
    'planReview should resume once retryAfter backoff expires',
  )
  manage('settings', { shared: '', notify: true, proactive: true, quietStart: 2, quietEnd: 8 })
})

test('5. goal with sourceFeature=habit_log and openlife_feature(list/read) for assistant', async () => {
  const prop = goalProposal({
    title: '规律作息与控餐费',
    detail: '每天 0 点前入睡，日均饮食开销低于 40 元',
    sourceFeature: 'habit_log',
    review: { mode: 'auto' },
  })
  assert.equal(prop.sourceFeature, 'habit_log')

  const goal = saveGoal(prop, HEALTH_BOT_ID)
  assert.equal(goal.sourceFeature, 'habit_log')
  const ctx = goalContext(goal)
  assert.ok(ctx.records, 'goalContext should include feature records')
  assert.equal(ctx.records.module, 'habit_log')
  assert.equal(ctx.records.title, '习惯记录')
  assert.ok(ctx.records.data.summary.totalDays >= 1)

  // Another bot cannot bind habit_log as sourceFeature
  assert.throws(() => saveGoal(prop, 'assistant'), /关联功能模块/)

  // Verify assistant can read features catalog and habit_log via openlife_feature tool
  const assistant = get('bots', 'assistant')
  const card = put('cards', {
    bot: 'assistant',
    state: 'running',
    trigger: 'owner',
    request: '看看我的习惯记录',
    route: ['assistant'],
    files: [],
    photo: '',
    title: '查询',
    type: 'result',
    body: '',
  })
  const ac = new AbortController()
  const tools = createTools(assistant, card, ac.signal)
  const listRes = await tools.call('openlife_feature', { op: 'list' })
  assert.ok(listRes.items.some((f) => f.module === 'habit_log'))
  const detailRes = await tools.call('openlife_feature', { op: 'read', module: 'habit_log' })
  assert.equal(detailRes.module, 'habit_log')
  assert.ok(detailRes.data.summary.totalDays >= 1)
})

test('6. multi-agent delegation: reportBack without readOnly grants full domain tools, readOnly stays read-only, high-risk stays Gate', async () => {
  const assistant = get('bots', 'assistant')
  const healthBot = get('bots', HEALTH_BOT_ID)
  const ac = new AbortController()

  // Parent calls openlife_team(message, reportBack: true) with and without readOnly
  const parentCard = put('cards', {
    bot: 'assistant',
    state: 'running',
    trigger: 'owner',
    request: '让健康管家记录今天的饮食并回报，同时做一次只读排查',
    route: ['assistant'],
    files: [],
    photo: '',
    title: '协同派发',
    type: 'result',
    body: '',
  })
  const parentTools = createTools(assistant, parentCard, ac.signal)
  const d1 = await parentTools.call('openlife_team', {
    op: 'message',
    bot: HEALTH_BOT_ID,
    title: '记录饮食睡眠并回报',
    task: '记录今天 2026-12-20 午饭 25 元，睡眠 7.5 小时，并向 chef 回报',
    reportBack: true,
  })
  assert.equal(d1.ok, true)
  assert.equal(d1.reportBack, true)
  assert.equal(d1.readOnly, false)

  const d2 = await parentTools.call('openlife_team', {
    op: 'message',
    bot: HEALTH_BOT_ID,
    title: '只读核查',
    task: '仅查询近三天记录并回报',
    reportBack: true,
    readOnly: true,
  })
  assert.equal(d2.ok, true)
  assert.equal(d2.reportBack, true)
  assert.equal(d2.readOnly, true)
  assert.equal(parentTools.dispatches.length, 2)
  assert.equal(parentTools.dispatches[0].readOnly, false)
  assert.equal(parentTools.dispatches[1].readOnly, true)

  // Delegated + reportBack (without readOnly) -> full domain tools with direct reversible writes & Gate for high-risk
  const delegatedCard = put('cards', {
    bot: HEALTH_BOT_ID,
    state: 'running',
    trigger: 'handoff',
    delegated: true,
    reportTo: parentCard.id,
    request: '记录今天 2026-12-20 午饭 25 元，睡眠 7.5 小时',
    route: ['assistant', HEALTH_BOT_ID],
    files: [],
    photo: '',
    title: '转交记录饮食睡眠',
    type: 'result',
    body: '',
  })
  const tools = createTools(healthBot, delegatedCard, ac.signal)
  assert.equal(tools.mode, 'delegated')
  assert.equal(tools.reportOnly, false)

  const defNames = tools.definitions.map((d) => d.name)
  assert.ok(
    !defNames.includes('openlife_watch'),
    'delegated turn without bot.github keeps fixed role menu without openlife_watch',
  )
  assert.ok(
    !defNames.includes('openlife_self'),
    'non-developer delegated turn must NOT expose openlife_self',
  )
  assert.ok(
    tools.definitions.find((d) => d.name === 'openlife_team').inputSchema.properties.op.enum.includes('continue_task'),
    'delegated turn must expose openlife_team(continue_task)',
  )

  // Reversible direct extension write executes immediately with undo
  const directSave = await tools.call('openlife_feature', {
    op: 'invoke',
    module: 'habit_log',
    action: 'save',
    input: { day: '2026-12-20', lunch: '卤肉饭', cost: 25, sleepHours: 7.5, sleepQuality: '好' },
  })
  assert.equal(directSave.ok, true)
  assert.equal(directSave.direct, true)
  assert.equal(directSave.undoable, true)
  const saveOp = tools.directOps.at(-1)
  assert.ok(saveOp?.undo)
  const savedRowId = saveOp.undo.data.changes[0].id
  assert.equal(get('habit_log_records', savedRowId)?.cost, 25)
  undoAction({ undo: saveOp.undo })
  assert.equal(get('habit_log_records', savedRowId), null, 'delegated direct write must be cleanly undoable')

  // Delegated reversible schedule upsert/pause/resume/delete all work directly with 1-click undo
  const sched = await tools.call('openlife_schedule', {
    op: 'upsert',
    title: '委派提醒',
    prompt: '喝水',
    day: '2099-02-01',
    time: '10:00',
    repeat: 'once',
  })
  assert.equal(sched.ok, true)
  assert.equal(sched.direct, true)
  const paused = await tools.call('openlife_schedule', { op: 'pause', id: sched.job.id })
  assert.equal(paused.job.enabled, false)
  const resumed = await tools.call('openlife_schedule', { op: 'resume', id: sched.job.id })
  assert.equal(resumed.job.enabled, true)
  const deleted = await tools.call('openlife_schedule', { op: 'delete', id: sched.job.id })
  assert.equal(deleted.ok, true)
  assert.equal(deleted.direct, true)
  assert.equal(deleted.removed, sched.job.id)
  assert.equal(get('jobs', sched.job.id), null, 'delegated schedule delete must remove job')
  const deleteUndo = tools.directOps.at(-1).undo
  undoAction({ undo: deleteUndo })
  assert.equal(get('jobs', sched.job.id)?.id, sched.job.id, 'delegated schedule delete must be undoable')

  // Delegated openlife_watch(list) is permitted; non-developer bot cannot call openlife_self
  await assert.rejects(
    () => tools.call('openlife_watch', { op: 'list' }),
    /不支持的工具或参数/,
  )
  await assert.rejects(
    () => tools.call('openlife_self', { op: 'list_versions' }),
    /不支持的工具或参数|不是开发助手/,
  )
  // Fallback developer bot (assistant when no canDevelop bot exists) retains delegated openlife_self(list_versions)
  const devDelegatedCard = put('cards', {
    bot: 'assistant',
    state: 'running',
    trigger: 'handoff',
    delegated: true,
    reportTo: parentCard.id,
    request: '查询版本列表',
    route: ['assistant'],
    files: [],
    photo: '',
    title: '版本查询',
    type: 'result',
    body: '',
  })
  const devTools = createTools(assistant, devDelegatedCard, ac.signal)
  assert.ok(
    devTools.definitions.map((d) => d.name).includes('openlife_self'),
    'fallback developer delegated turn must expose openlife_self',
  )
  const versions = await devTools.call('openlife_self', { op: 'list_versions' })
  assert.ok(Array.isArray(versions))

  // Delegated openlife_team(continue_task) works (stages continue)
  const contCard = put('cards', {
    bot: HEALTH_BOT_ID,
    state: 'running',
    trigger: 'handoff',
    delegated: true,
    reportTo: parentCard.id,
    request: '分步整理健康周报',
    route: ['assistant', HEALTH_BOT_ID],
    files: [],
    photo: '',
    title: '健康周报',
    type: 'result',
    body: '',
  })
  const contTools = createTools(healthBot, contCard, ac.signal)
  const contRes = await contTools.call('openlife_team', {
    op: 'continue_task',
    progress: '已完成第一步统计',
    next: '汇总本周睡眠波动并回报',
  })
  assert.equal(contRes.staged, true)
  assert.equal(contTools.proposal.type, 'continue')

  // High-risk destructive extension remove STILL stages Gate approval card
  const stagedRemove = await tools.call('openlife_feature', {
    op: 'invoke',
    module: 'habit_log',
    action: 'remove',
    title: '删除错误习惯记录',
    body: '确认后删除该条记录',
    input: { id: 'nonexistent-id' },
  })
  assert.equal(stagedRemove.staged, true)
  assert.equal(stagedRemove.type, 'local')
  assert.equal(tools.proposal.type, 'local')
  assert.equal(tools.proposal.action.action, 'remove')

  // Delegated openlife_watch(start/stop) with github enabled executes directly with undo
  put('settings', { ...get('settings', 'main'), github: 'octocat' })
  const ghBot = saveBot({
    ...get('bots', HEALTH_BOT_ID),
    github: true,
  })
  const ghDelegatedCard = put('cards', {
    bot: HEALTH_BOT_ID,
    state: 'running',
    trigger: 'handoff',
    delegated: true,
    reportTo: parentCard.id,
    request: '关注 octocat/demo 仓库',
    route: ['assistant', HEALTH_BOT_ID],
    files: [],
    photo: '',
    title: '关注仓库',
    type: 'result',
    body: '',
  })
  const ghTools = createTools(ghBot, ghDelegatedCard, ac.signal)
  const watched = await ghTools.call('openlife_watch', { op: 'start', repo: 'octocat/demo' })
  assert.equal(watched.ok, true)
  assert.equal(watched.direct, true)
  assert.equal(watched.undoable, true)
  undoAction({ undo: ghTools.directOps.at(-1).undo })
  assert.equal(all('watches').length, 0)
  put('settings', { ...get('settings', 'main'), github: null })
  saveBot({ ...get('bots', HEALTH_BOT_ID), github: false })

  // readOnly: true stays strictly read-only even if delegated were somehow true
  const readOnlyCard = put('cards', {
    bot: HEALTH_BOT_ID,
    state: 'running',
    trigger: 'handoff',
    delegated: false,
    reportTo: parentCard.id,
    readOnly: true,
    request: '只读核查近期记录',
    route: ['assistant', HEALTH_BOT_ID],
    files: [],
    photo: '',
    title: '只读核查',
    type: 'result',
    body: '',
  })
  const roTools = createTools(get('bots', HEALTH_BOT_ID), readOnlyCard, ac.signal)
  assert.equal(roTools.mode, 'report')
  assert.equal(roTools.reportOnly, true)
  assert.ok(!roTools.definitions.some((d) => d.name === 'openlife_watch'))
  assert.ok(!roTools.definitions.some((d) => d.name === 'openlife_self'))
  const roRead = await roTools.call('openlife_feature', { op: 'read', module: 'habit_log' })
  assert.equal(roRead.module, 'habit_log')
  await assert.rejects(
    () =>
      roTools.call('openlife_feature', {
        op: 'invoke',
        module: 'habit_log',
        action: 'save',
        input: { day: '2026-12-20', cost: 10 },
      }),
    /无权执行操作/,
  )
  await assert.rejects(
    () => roTools.call('openlife_memory', { op: 'upsert', scope: 'bot', topic: 'k', text: 'v' }),
    /无权执行操作/,
  )
})

test('7. saveBot persists and validates checkinCadence (off/daily/2d/weekly, default 2d) and preserves on bot_edit', () => {
  const created = saveBot({
    name: '默认频率助手',
    role: '测试默认复盘频率',
    engine: 'codex',
    model: '',
    icon: 'star',
  })
  assert.equal(created.checkinCadence, '2d')

  for (const cadence of ['off', 'daily', '2d', 'weekly']) {
    const updated = saveBot({
      id: created.id,
      name: created.name,
      role: created.role,
      engine: created.engine,
      model: '',
      icon: created.icon,
      checkinCadence: cadence,
    })
    assert.equal(updated.checkinCadence, cadence)
    assert.equal(get('bots', created.id).checkinCadence, cadence)
  }

  // Omitting checkinCadence on subsequent edit preserves existing value ('weekly')
  const preserved = saveBot({
    id: created.id,
    name: created.name,
    role: '更新后的职责',
    engine: created.engine,
    model: '',
    icon: created.icon,
  })
  assert.equal(preserved.checkinCadence, 'weekly')

  // bot_edit proposal + applyLocal preserves existing checkinCadence
  const editProp = propose('bot_edit', { bot: created.id, role: '再次更新职责' })
  assert.equal(editProp.checkinCadence, 'weekly')
  applyLocal({ type: 'bot_edit', bot: 'assistant', action: editProp })
  assert.equal(get('bots', created.id).checkinCadence, 'weekly')

  // Invalid cadence rejected
  assert.throws(
    () =>
      saveBot({
        id: created.id,
        name: created.name,
        role: created.role,
        engine: created.engine,
        model: '',
        icon: created.icon,
        checkinCadence: 'hourly',
      }),
    /周期复盘频率/,
  )
})

test('8. goal-independent periodic check-in triggers after cadence only when new activity exists and works with 0 goals', () => {
  const DAY = 24 * 3600000
  // Disable quiet hours for deterministic timestamp tests
  manage('settings', { shared: '', notify: true, proactive: true, quietStart: 6, quietEnd: 6 })

  const bot = saveBot({
    name: '零目标周期助手',
    role: '测试零目标阶段复盘',
    engine: 'codex',
    model: '',
    icon: 'leaf',
    proactive: true,
    checkinCadence: '2d',
  })
  assert.equal(
    all('goals').filter((g) => g.bot === bot.id).length,
    0,
    'test bot should have 0 goals',
  )

  const baseNow = bot.created
  // Set baseline checked timestamp explicitly
  put('reviews', { id: 'review/' + bot.id, checked: baseNow, periodicChecked: baseNow })

  const queuedCards = []
  const fakeEnqueue = (payload) => {
    const c = put('cards', { ...payload, state: 'queued', type: 'result', body: '', title: '复查' })
    queuedCards.push(c)
    return c
  }

  // 1) After 3 days with ZERO new activity -> must skip
  reviewTick(fakeEnqueue, baseNow + 3 * DAY)
  assert.equal(
    queuedCards.filter((c) => c.bot === bot.id).length,
    0,
    'periodic check-in must skip when there is zero new activity since last check',
  )

  // 2) Add new activity (a normal non-review card) after baseNow
  put('cards', {
    bot: bot.id,
    state: 'done',
    type: 'result',
    trigger: 'owner',
    request: '记录一次状态',
    title: '状态记录',
    body: '完成',
    created: baseNow + 1000,
    updated: baseNow + 1000,
  })
  // Note: put() stamps updated=Date.now(); ensure baseNow is strictly before updated
  const latestAct = all('cards').find((c) => c.bot === bot.id && c.title === '状态记录').updated
  put('reviews', { id: 'review/' + bot.id, checked: latestAct - 5000, periodicChecked: latestAct - 5000 })

  // Before 2d cadence elapses -> does not trigger yet
  reviewTick(fakeEnqueue, latestAct + 1 * DAY)
  assert.equal(queuedCards.filter((c) => c.bot === bot.id).length, 0, 'must not trigger before 2d cadence')

  // After 2d cadence elapses with new activity -> triggers periodic review even with 0 goals!
  const triggerTime = latestAct + 2 * DAY + 1000
  reviewTick(fakeEnqueue, triggerTime)
  const periodicCards = queuedCards.filter((c) => c.bot === bot.id)
  assert.equal(periodicCards.length, 1, 'periodic check-in should trigger after 2d with new activity')
  assert.equal(periodicCards[0].review.event, 'periodic')

  // Settle as silent -> updates periodicChecked, and next 3d with zero new activity skips!
  settleReview(periodicCards[0], { type: 'silent' })
  const view = checkinView(get('bots', bot.id))
  assert.equal(view.cadence, '2d')
  assert.ok(view.periodicChecked >= triggerTime)

  reviewTick(fakeEnqueue, triggerTime + 3 * DAY)
  assert.equal(
    queuedCards.filter((c) => c.bot === bot.id).length,
    1,
    'must skip subsequent periodic check-in when no new activity occurred since periodicChecked',
  )

  // 3) cadence 'off' never triggers even with new activity
  const offBot = saveBot({
    name: '关闭周期助手',
    role: '测试关闭周期复盘',
    engine: 'codex',
    model: '',
    icon: 'cloud',
    proactive: true,
    checkinCadence: 'off',
  })
  const offCard = put('cards', {
    bot: offBot.id,
    state: 'done',
    type: 'result',
    trigger: 'owner',
    request: '新活动',
    title: '新活动',
    body: 'ok',
  })
  put('reviews', { id: 'review/' + offBot.id, checked: offCard.updated - 5000, periodicChecked: offCard.updated - 5000 })
  reviewTick(fakeEnqueue, offCard.updated + 10 * DAY)
  assert.equal(
    queuedCards.filter((c) => c.bot === offBot.id).length,
    0,
    'cadence off must never trigger periodic check-in',
  )

  // Restore default quiet hours
  manage('settings', { shared: '', notify: true, proactive: true, quietStart: 2, quietEnd: 8 })
})

test('9. tiered delivery: important & follow create open proactiveNotice result cards (alerted:false), normal creates suggested card (alerted:true)', () => {
  manage('settings', { shared: '', notify: true, proactive: true, quietStart: 6, quietEnd: 6 })
  const bot = saveBot({
    name: '分层触达助手',
    role: '测试重要通知与常规建议分层',
    engine: 'codex',
    model: '',
    icon: 'star',
    proactive: true,
    checkinCadence: 'daily',
  })

  const enqueueCard = (payload) =>
    put('cards', { ...payload, state: 'running', type: 'result', body: '', title: '复查' })

  // A) urgency: 'important' -> open result card, proactiveNotice: true, alerted: false, preserves because
  const now1 = Date.now()
  const cardImp = queueReview(bot, planReview(bot, now1, true, []), enqueueCard, [])
  settleReview(cardImp, {
    type: 'suggestion',
    urgency: 'important',
    topic: '连续熬夜风险',
    title: '连续三天凌晨两点后入睡，今晚建议提前收尾',
    body: '近三天入睡时间持续后移，建议 23:30 前放下手机。',
    because: '近三天入睡时间分别为 02:10、02:35、02:20',
  })
  const savedImp = get('cards', cardImp.id)
  assert.ok(savedImp)
  assert.equal(savedImp.state, 'open')
  assert.equal(savedImp.type, 'result')
  assert.equal(savedImp.origin, '主动跟进')
  assert.equal(savedImp.proactiveNotice, true)
  assert.equal(savedImp.alerted, false)
  assert.equal(savedImp.because, '近三天入睡时间分别为 02:10、02:35、02:20')
  assert.equal(savedImp.review.urgency, 'important')

  // Duplicate important notice with same topic within 7 days is deduplicated (dropped)
  const cardDup = queueReview(bot, planReview(bot, now1 + 60000, true, []), enqueueCard, [])
  settleReview(cardDup, {
    type: 'suggestion',
    urgency: 'important',
    topic: '连续熬夜风险',
    title: '再次提醒熬夜',
    body: '重复提醒内容',
  })
  assert.equal(get('cards', cardDup.id), null, 'duplicate proactiveNotice with same topic must be skipped')

  // B) follow-up due -> promoted to important proactiveNotice even if urgency is normal/omitted
  const fuAt = now1 - 1000
  const fu = put('followups', {
    id: 'follow/test-fu-1',
    card: 'orig-card-1',
    bot: bot.id,
    at: fuAt,
    reason: '核实今晚是否按时早睡',
  })
  const fuEvent = { id: 'evt-fu', bot: bot.id, kind: 'follow', ref: fu.id }
  const planFu = planReview(bot, now1 + 120000, true, [fuEvent])
  assert.equal(planFu.follow, fu.id)
  const cardFu = queueReview(bot, planFu, enqueueCard, [])
  settleReview(cardFu, {
    type: 'suggestion',
    urgency: 'normal',
    topic: '早睡承诺核实',
    title: '核实一下昨晚是否顺利早睡',
    body: '昨天约定 23:30 入睡，方便的话补充一下实际作息。',
    because: '约定到期跟进',
  })
  const savedFu = get('cards', cardFu.id)
  assert.ok(savedFu)
  assert.equal(savedFu.state, 'open')
  assert.equal(savedFu.type, 'result')
  assert.equal(savedFu.proactiveNotice, true)
  assert.equal(savedFu.alerted, false)
  assert.equal(savedFu.review.urgency, 'important')
  assert.equal(get('followups', fu.id), null, 'completed follow-up must be dropped')

  // C) urgency: 'normal' without follow -> quiet suggested card, alerted: true
  const cardNorm = queueReview(bot, planReview(bot, now1 + 180000, true, []), enqueueCard, [])
  settleReview(cardNorm, {
    type: 'suggestion',
    urgency: 'normal',
    topic: '午后饮水微调',
    title: '下午三点前后可以补一杯温水',
    body: '最近午后容易犯困，适度补水有助于保持专注。',
    because: '近一周下午饮水偏少',
  })
  const savedNorm = get('cards', cardNorm.id)
  assert.ok(savedNorm)
  assert.equal(savedNorm.state, 'suggested')
  assert.equal(savedNorm.type, 'suggestion')
  assert.equal(savedNorm.origin, '主动跟进')
  assert.equal(savedNorm.alerted, true)
  assert.equal(savedNorm.proactiveNotice, undefined)
  assert.equal(savedNorm.review.urgency, 'normal')

  manage('settings', { shared: '', notify: true, proactive: true, quietStart: 2, quietEnd: 8 })
})

test('10. watch defaults to analyze: true and setWatchAnalyze toggles cleanly', () => {
  put('settings', { ...get('settings', 'main'), github: 'octocat' })
  const ghBot = saveBot({
    name: '代码审查官',
    role: '关注仓库并自动预审新 PR',
    engine: 'codex',
    model: '',
    icon: 'code',
    github: true,
    proactive: true,
  })

  // propose('watch') defaults analyze to true unless explicitly false
  const pDefault = propose('watch', { op: 'start', repo: 'octocat/alpha' })
  assert.equal(pDefault.analyze, true)
  const pFalse = propose('watch', { op: 'start', repo: 'octocat/alpha', analyze: false })
  assert.equal(pFalse.analyze, false)

  // watchDirect defaults analyze to true
  const created = watchDirect(ghBot.id, { op: 'start', repo: 'octocat/beta' })
  assert.equal(created.watch.analyze, true)
  assert.equal(get('watches', created.watch.id).analyze, true)

  // setWatchAnalyze toggles false -> true
  const disabled = setWatchAnalyze(created.watch.id, false)
  assert.equal(disabled.analyze, false)
  assert.equal(get('watches', created.watch.id).analyze, false)

  const reenabled = setWatchAnalyze(created.watch.id, true)
  assert.equal(reenabled.analyze, true)
  assert.equal(get('watches', created.watch.id).analyze, true)

  // Missing watch id rejected
  assert.throws(() => setWatchAnalyze('missing-watch-id', false), /找不到对应记录/)

  // Clean up
  watchDirect(ghBot.id, { op: 'stop', repo: 'octocat/beta' })
  put('settings', { ...get('settings', 'main'), github: null })
})

test('11. isPreworkPlan routing and settleReview L3 delivery (github Gate card vs upcoming prep card)', () => {
  // isPreworkPlan checks
  assert.equal(isPreworkPlan({ event: 'github' }, []), true)
  assert.equal(isPreworkPlan({ event: 'upcoming' }, []), true)
  assert.equal(isPreworkPlan({ event: 'notes' }, [{ kind: 'github' }]), true)
  assert.equal(isPreworkPlan({ event: 'notes' }, [{ kind: 'upcoming' }]), true)
  assert.equal(isPreworkPlan({ event: 'github', deferred: true }, [{ kind: 'github' }]), false)
  for (const kind of ['periodic', 'notes', 'goals', 'progress', 'decision', 'goalReview', 'follow']) {
    assert.equal(isPreworkPlan({ event: kind }, [{ kind }]), false, `${kind} should stay on L2 stateless`)
  }

  manage('settings', { shared: '', notify: true, proactive: true, quietStart: 6, quietEnd: 6 })
  put('settings', { ...get('settings', 'main'), github: 'octocat' })
  const bot = saveBot({
    name: 'L3 预执行助手',
    role: 'PR 自动预审与临近日程准备',
    engine: 'codex',
    model: '',
    icon: 'code',
    github: true,
    proactive: true,
  })
  const enqueueCard = (payload) =>
    put('cards', { ...payload, state: 'running', type: 'result', body: '', title: 'L3 预执行' })
  const now = Date.now()

  // A) L3 GitHub PR pre-work with stagedProposal (type: 'github') -> combined open Gate approval card
  const prPlan = { manual: true, reason: 'GitHub 更新', event: 'github', day: '2026-12-26', now }
  const prCard = queueReview(bot, prPlan, enqueueCard, [])
  const promptWithPr = preworkPrompt(bot, prCard, {
    prBundles: [{ repo: 'octocat/demo', number: 42, title: 'Fix race', files: [], checks: [] }],
  })
  assert.ok(promptWithPr.includes('PR代码差异详情'))
  assert.ok(promptWithPr.includes('octocat/demo'))

  const stagedProposal = {
    type: 'github',
    title: 'PR #42 审阅评论 · octocat/demo',
    body: '建议在 catch 中释放锁，避免死锁。',
    action: {
      account: 'octocat',
      repo: 'octocat/demo',
      operation: 'comment',
      number: 42,
      body: '建议在 `lib/lock.mjs` 的异常路径中释放锁，否则后续请求会永久阻塞。',
    },
  }
  settleReview(
    prCard,
    {
      type: 'result',
      urgency: 'important',
      topic: 'pr-octocat-demo-42',
      title: 'PR #42 审阅报告：发现异常处理漏释放锁',
      body: '在 `lib/lock.mjs` 发现异常分支未调用 `unlock()`，已草拟 PR 评论等待你一键确认发布。',
      because: 'octocat/demo #42 代码差异检查',
    },
    '',
    { stagedProposal },
  )
  const savedPr = get('cards', prCard.id)
  assert.ok(savedPr)
  assert.equal(savedPr.type, 'github')
  assert.equal(savedPr.state, 'open')
  assert.equal(savedPr.proactiveNotice, true)
  assert.equal(savedPr.alerted, false)
  assert.equal(savedPr.origin, '主动预审')
  assert.equal(savedPr.because, 'octocat/demo #42 代码差异检查')
  assert.equal(savedPr.review.l3, true)
  assert.equal(savedPr.review.urgency, 'important')
  assert.deepEqual(savedPr.action, stagedProposal.action)

  // Duplicate L3 PR Gate card with same topic is skipped
  const prDup = queueReview(bot, { ...prPlan, now: now + 1000 }, enqueueCard, [])
  settleReview(
    prDup,
    {
      type: 'result',
      topic: 'pr-octocat-demo-42',
      title: 'PR #42 审阅报告（重复）',
      body: '重复内容',
    },
    '',
    { stagedProposal },
  )
  assert.equal(get('cards', prDup.id), null, 'duplicate L3 github card must be skipped')

  // B) L3 GitHub PR pre-work without stagedProposal -> open result card with origin '主动预审'
  const prReadOnly = queueReview(bot, { ...prPlan, now: now + 2000 }, enqueueCard, [])
  settleReview(
    prReadOnly,
    {
      type: 'result',
      urgency: 'important',
      topic: 'pr-octocat-demo-43',
      title: 'PR #43 审阅报告：配置改动风险较低',
      body: '仅更新文档与测试脚本，CI 全绿，可直接合入。',
      because: 'octocat/demo #43',
    },
    '',
    { stagedProposal: null },
  )
  const savedPrRo = get('cards', prReadOnly.id)
  assert.equal(savedPrRo.type, 'result')
  assert.equal(savedPrRo.state, 'open')
  assert.equal(savedPrRo.proactiveNotice, true)
  assert.equal(savedPrRo.alerted, false)
  assert.equal(savedPrRo.origin, '主动预审')
  assert.equal(savedPrRo.review.l3, true)

  // C) L3 upcoming event pre-work without stagedProposal -> open result prep card with origin '主动准备'
  const upPlan = { manual: true, reason: '临近日程', event: 'upcoming', day: '2026-12-26', now: now + 3000 }
  const upCard = queueReview(bot, upPlan, enqueueCard, [])
  settleReview(
    upCard,
    {
      type: 'result',
      urgency: 'important',
      topic: 'flight-sha-pek-prep',
      title: '明日上海飞北京行前准备简报',
      body: '北京明日气温 -2°C~6°C，建议带羽绒服；虹桥 T2 提前 90 分钟值机。',
      because: '临近日程 · 明日 09:00 航班',
    },
    '',
    { stagedProposal: null },
  )
  const savedUp = get('cards', upCard.id)
  assert.ok(savedUp)
  assert.equal(savedUp.type, 'result')
  assert.equal(savedUp.state, 'open')
  assert.equal(savedUp.proactiveNotice, true)
  assert.equal(savedUp.alerted, false)
  assert.equal(savedUp.origin, '主动准备')
  assert.equal(savedUp.review.l3, true)
  assert.equal(savedUp.because, '临近日程 · 明日 09:00 航班')

  put('settings', { ...get('settings', 'main'), github: null })
  manage('settings', { shared: '', notify: true, proactive: true, quietStart: 2, quietEnd: 8 })
})

test('12. versions history & pending marker handle incompatible site paths gracefully without throwing', () => {
  mkdirSync(join(tempData, 'versions'), { recursive: true })
  writeFileSync(
    join(tempData, 'versions', 'history.json'),
    JSON.stringify({ site: join(tempData, 'another-workbench'), rows: [{ id: '00000000-0000-0000-0000-000000000001' }] }),
    'utf8',
  )
  assert.deepEqual(listVersions(), [])

  mkdirSync(join(tempData, 'updates'), { recursive: true })
  writeFileSync(
    join(tempData, 'updates', 'pending.json'),
    JSON.stringify({
      id: '00000000-0000-0000-0000-000000000002',
      site: join(tempData, 'another-workbench'),
    }),
    'utf8',
  )
  assert.equal(pending(), null)
})

test.after(() => {
  try {
    db.close()
  } catch {}
  rmSync(tempData, { recursive: true, force: true })
})
