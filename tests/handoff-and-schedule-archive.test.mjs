import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tempData = mkdtempSync(join(tmpdir(), 'openlife-handoff-sched-'))
process.env.OPENLIFE_DATA = tempData

const store = await import('../lib/store.mjs')
const extMod = await import('../lib/extensions.mjs')
const featMod = await import('../lib/features.mjs')
const toolsMod = await import('../lib/tools.mjs')
const convMod = await import('../lib/conversation.mjs')
const agentMod = await import('../lib/agent.mjs')

const { put, get, db } = store
const { createTools } = toolsMod
const { toolsSignature } = convMod
const { loadExtensions } = extMod
const { findScheduleResultBinding, applyExtensionDirect } = featMod
const { promptFor, scheduleResultFor } = agentMod

after(() => {
  try {
    db.close()
  } catch {}
  rmSync(tempData, { recursive: true, force: true })
})

put('settings', {
  id: 'main',
  allowSelfEdit: true,
  inheritEngineTools: false,
})

const chief = put('bots', {
  id: 'assistant',
  name: 'chef',
  role: '主助手',
  engine: 'antigravity',
})

const newsBot = put('bots', {
  id: 'news-bot-id',
  name: 'news',
  role: '每日 AI 简报',
  engine: 'antigravity',
})

const codingBot = put('bots', {
  id: 'coding-bot-id',
  name: 'Coding',
  role: '开发助手',
  engine: 'antigravity',
  canDevelop: true,
})

const newsJob = put('jobs', {
  id: 'job-news-daily',
  bot: newsBot.id,
  title: '每日 AI 简报',
  prompt: '生成今日 AI 简报',
  repeat: 'daily',
  day: '2027-01-02',
  time: '08:30',
  background: true,
  enabled: true,
})

// Install a test extension declaring agent.scheduleResult
const extDir = join(tempData, 'extensions', 'news_briefing_test')
mkdirSync(extDir, { recursive: true })
writeFileSync(
  join(extDir, 'manifest.json'),
  JSON.stringify({
    id: 'news_briefing_test',
    title: '每日 AI 简报',
    route: 'ext/news_briefing_test',
    bot: newsBot.id,
    icon: 'book',
  }),
)
writeFileSync(
  join(extDir, 'backend.mjs'),
  `const KIND = 'ext_news_briefing_test_entries'
export const actions = {
  saveBrief(input, { store }) {
    const { check, get, put } = store
    check(input && typeof input === 'object', '参数无效')
    const { day, title, body } = input
    check(typeof day === 'string' && /^\\d{4}-\\d{2}-\\d{2}$/.test(day), '日期无效')
    check(typeof title === 'string' && title.trim(), '标题无效')
    check(typeof body === 'string' && body.trim(), '正文无效')
    const id = KIND + '/' + day
    const prev = get(KIND, id)
    put(KIND, { ...prev, id, day, title, body })
    return '已归档 ' + day + ' 的简报'
  },
  removeBrief(input, { store }) {
    const { check, drop, get } = store
    const id = KIND + '/' + String(input?.day || '')
    check(get(KIND, id), '找不到对应简报')
    drop(KIND, id)
    return '已删除 ' + input.day + ' 的简报'
  },
}
export function view({ store }) {
  return { briefs: store.all(KIND) }
}
export const agent = {
  directActions: ['saveBrief'],
  scheduleResult: {
    jobId: '${newsJob.id}',
    action: 'saveBrief',
    timeZone: 'Asia/Shanghai',
    instructions: '返回完整 Markdown 简报。',
  },
  context({ store }) {
    return { count: store.all(KIND).length }
  },
  actions: {
    saveBrief: '保存每日简报',
    removeBrief: '删除每日简报',
  },
}
`,
)

await loadExtensions()

const makeCard = (botId, extra = {}) =>
  put('cards', {
    bot: botId,
    state: 'running',
    trigger: 'owner',
    request: '测试请求',
    route: [botId],
    files: [],
    photo: '',
    ...extra,
  })

test('1. openlife_feature normalizes params alias and emits diagnostic error for unknown keys', async () => {
  const ac = new AbortController()
  const card = makeCard(newsBot.id)
  const tools = createTools(newsBot, card, ac.signal)

  const res = await tools.call('openlife_feature', {
    op: 'invoke',
    module: 'news_briefing_test',
    action: 'saveBrief',
    params: { day: '2027-01-02', title: '测试标题', body: '测试正文' },
  })
  assert.equal(res.ok, true)
  assert.equal(res.direct, true)
  assert.equal(get('ext_news_briefing_test_entries', 'ext_news_briefing_test_entries/2027-01-02')?.title, '测试标题')

  await assert.rejects(
    () =>
      tools.call('openlife_feature', {
        op: 'invoke',
        module: 'news_briefing_test',
        action: 'saveBrief',
        foo: 1,
      }),
    (err) => {
      assert.match(err.message, /不支持的工具或参数/)
      assert.match(err.message, /foo/)
      assert.match(err.message, /input/)
      return true
    },
  )
})

test('2. openlife_team normalizes recipient/message aliases, resolves bot name, and emits diagnostic errors', async () => {
  const ac = new AbortController()
  const card = makeCard(newsBot.id)
  const tools = createTools(newsBot, card, ac.signal)

  const res = await tools.call('openlife_team', {
    op: 'message',
    recipient: 'Coding',
    message: '请排查归档问题',
  })
  assert.equal(res.ok, true)
  assert.equal(res.queued, true)
  assert.deepEqual(res.bots, [codingBot.id])
  assert.deepEqual(res.names, ['Coding'])
  assert.equal(tools.dispatches.length, 1)
  assert.equal(tools.dispatches[0].task, '请排查归档问题')

  // Case-insensitive name matching also works
  const res2 = await tools.call('openlife_team', {
    op: 'message',
    bots: ['coding', 'CHEF'],
    task: '协作通知',
  })
  assert.deepEqual(res2.bots, [codingBot.id, chief.id])

  // Unknown bot name still fails clearly
  await assert.rejects(
    () => tools.call('openlife_team', { op: 'message', bot: 'nonexistent-bot-xyz', task: 'hi' }),
    /找不到对应记录/,
  )

  // Completely unknown key lists valid parameters including bot & task
  await assert.rejects(
    () => tools.call('openlife_team', { op: 'message', unknownField: 'x', task: 'hi' }),
    (err) => {
      assert.match(err.message, /不支持的工具或参数/)
      assert.match(err.message, /unknownField/)
      assert.match(err.message, /\bbot\b/)
      assert.match(err.message, /\btask\b/)
      return true
    },
  )
})

test('3. toolsSignature stays identical across all modes for the same bot to preserve prefix cache, changing only on role permission changes', async () => {
  const ac = new AbortController()
  const ownerTools = createTools(newsBot, makeCard(newsBot.id, { trigger: 'owner' }), ac.signal)
  const schedTools = createTools(newsBot, makeCard(newsBot.id, { trigger: 'schedule' }), ac.signal)
  const delegatedTools = createTools(
    newsBot,
    makeCard(newsBot.id, { trigger: 'handoff', delegated: true }),
    ac.signal,
  )
  const parent = makeCard(chief.id, { trigger: 'owner' })
  const reportTools = createTools(
    newsBot,
    makeCard(newsBot.id, { trigger: 'handoff', reportTo: parent.id, readOnly: true }),
    ac.signal,
  )
  const preworkTools = createTools(
    newsBot,
    makeCard(newsBot.id, { trigger: 'review', prework: true }),
    ac.signal,
  )

  const sig = toolsSignature(ownerTools)
  assert.equal(toolsSignature(schedTools), sig)
  assert.equal(toolsSignature(delegatedTools), sig)
  assert.equal(toolsSignature(reportTools), sig)
  assert.equal(toolsSignature(preworkTools), sig)

  // Server still enforces read-only blocking in report mode even with the fixed menu
  await assert.rejects(
    () =>
      reportTools.call('openlife_memory', {
        op: 'upsert',
        scope: 'bot',
        topic: 'readonly-test',
        text: '不允许写入',
      }),
    /无权执行操作/,
  )

  // Only an actual role permission change (e.g. granting GitHub) changes toolsSignature
  const withGhTools = createTools(
    { ...newsBot, github: true },
    makeCard(newsBot.id, { trigger: 'owner' }),
    ac.signal,
  )
  assert.notEqual(toolsSignature(withGhTools), sig)
})

test('4. agent.scheduleResult loads, injects prompt guidance, allows direct saveBrief in schedule mode while blocking cross-bot/gating destructive actions', async () => {
  const binding = findScheduleResultBinding(newsBot.id, newsJob.id)
  assert.ok(binding)
  assert.equal(binding.module, 'news_briefing_test')
  assert.equal(binding.binding.action, 'saveBrief')
  assert.equal(binding.binding.timeZone, 'Asia/Shanghai')

  // 2027-01-02T00:30:00Z -> 2027-01-02 08:30 Asia/Shanghai
  // 2027-01-01T16:30:00Z -> 2027-01-02 00:30 Asia/Shanghai
  const schedCard = makeCard(newsBot.id, {
    trigger: 'schedule',
    jobId: newsJob.id,
    scheduledAt: Date.parse('2027-01-01T16:30:00Z'),
  })
  const sr = scheduleResultFor(schedCard)
  assert.ok(sr)
  assert.equal(sr.day, '2027-01-02')

  const prompt = promptFor(schedCard, newsBot, [], {
    mem: { sharedText: '', botText: '' },
    injectMem: false,
  })
  assert.match(prompt, /2027-01-02/)
  assert.match(prompt, /Asia\/Shanghai/)
  assert.match(prompt, /自动将同一份标题与正文归档/)
  assert.ok(!prompt.includes('只读模式'))
  assert.ok(prompt.includes('定时日程任务'))

  // Schedule mode allows newsBot to directly archive via its own directAction saveBrief
  const ac = new AbortController()
  const schedTools = createTools(newsBot, schedCard, ac.signal)
  const saved = await schedTools.call('openlife_feature', {
    op: 'invoke',
    module: 'news_briefing_test',
    action: 'saveBrief',
    input: { day: '2027-01-04', title: '日程直归档', body: '正文内容' },
  })
  assert.equal(saved.ok, true)
  assert.equal(saved.direct, true)
  assert.equal(
    get('ext_news_briefing_test_entries', 'ext_news_briefing_test_entries/2027-01-04')?.title,
    '日程直归档',
  )

  // Destructive action (not in directActions) still stages a Gate card instead of executing directly
  const gatedDelete = await schedTools.call('openlife_feature', {
    op: 'invoke',
    module: 'news_briefing_test',
    action: 'removeBrief',
    input: { day: '2027-01-04' },
  })
  assert.equal(gatedDelete.staged, true)
  assert.equal(gatedDelete.type, 'local')
  assert.ok(get('ext_news_briefing_test_entries', 'ext_news_briefing_test_entries/2027-01-04'))

  // Cross-bot module invocation remains blocked in schedule mode
  const codingSchedTools = createTools(codingBot, makeCard(codingBot.id, { trigger: 'schedule' }), ac.signal)
  await assert.rejects(
    () =>
      codingSchedTools.call('openlife_feature', {
        op: 'invoke',
        module: 'news_briefing_test',
        action: 'saveBrief',
        input: { day: '2027-01-05', title: '越权归档', body: '不应成功' },
      }),
    /未授权|无权|负责/,
  )

  // Direct archive helper saves record under Asia/Shanghai target day
  const archived = applyExtensionDirect(newsBot.id, {
    module: sr.module,
    action: sr.binding.action,
    input: { day: '2027-01-03', title: '自动归档测试', body: '完整内容' },
  })
  assert.match(archived.result, /已归档 2027-01-03/)
  assert.equal(
    get('ext_news_briefing_test_entries', 'ext_news_briefing_test_entries/2027-01-03')?.body,
    '完整内容',
  )

  // Retry cards retain scheduleResult binding
  const retryCard = makeCard(newsBot.id, {
    trigger: 'retry',
    jobId: newsJob.id,
    scheduledAt: Date.parse('2027-01-03T00:30:00Z'),
  })
  assert.equal(scheduleResultFor(retryCard)?.day, '2027-01-03')
})

test('5. promptFor enforces plain-language defaults (user-overridable) and project-repo summary style; openlife_self describes plain-language approval cards', () => {
  const mem = { sharedText: '', botText: '' }
  const newsCard = makeCard(newsBot.id, { trigger: 'owner' })
  const newsPrompt = promptFor(newsCard, newsBot, [], { mem, injectMem: false })
  assert.match(newsPrompt, /以用户为准/)
  assert.match(newsPrompt, /本次实现了什么/)
  assert.match(newsPrompt, /和原来的区别/)
  assert.match(newsPrompt, /禁止在正文或审批卡说明中直接暴露内部工具名、参数名/)

  const codingCard = makeCard(codingBot.id, { trigger: 'owner' })
  const codingPrompt = promptFor(codingCard, codingBot, [], { mem, injectMem: false })
  assert.match(codingPrompt, /以用户为准/)
  assert.match(codingPrompt, /用人话写清实现了什么、和原来的区别/)
  assert.match(codingPrompt, /禁止在正文或审批卡说明中直接暴露内部工具名、参数名/)

  const projectBot = { ...codingBot, id: 'project-dev-bot', projectPath: tempData }
  const projectCard = makeCard(codingBot.id, { trigger: 'owner' })
  const projectPrompt = promptFor(projectCard, projectBot, [], { mem, injectMem: false })
  assert.match(projectPrompt, /以用户为准/)
  assert.match(projectPrompt, /先说人话结论，再给简明技术摘要/)
  assert.match(projectPrompt, /关键修改文件\/模块/)

  const selfDef = toolsMod.definitions.find((d) => d.name === 'openlife_self')
  assert.ok(selfDef)
  assert.match(selfDef.description, /通俗中文写清本次实现了什么、和原来的区别/)
})
