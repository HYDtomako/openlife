import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tempData = mkdtempSync(join(tmpdir(), 'openlife-perm-matrix-'))
process.env.OPENLIFE_DATA = tempData

const store = await import('../lib/store.mjs')
const domain = await import('../lib/domain.mjs')
const toolsMod = await import('../lib/tools.mjs')
const agentMod = await import('../lib/agent.mjs')
const features = await import('../lib/features.mjs')

const { put, get, all, db } = store
const { undoAction, settings } = domain
const { createTools, isOwnerTrigger } = toolsMod

after(() => {
  try {
    db.close()
  } catch {}
  rmSync(tempData, { recursive: true, force: true })
})

// Seed chief assistant + specialist bot "news" + another specialist "writer"
put('settings', {
  id: 'main',
  allowSelfEdit: true,
  inheritEngineTools: false,
  github: 'owner-acct',
  gmail: { email: 'me@example.com' },
  notion: { botId: 'notion-bot-1' },
})

const chief = put('bots', {
  id: 'assistant',
  name: '主助手',
  role: '统筹团队与日程',
  engine: 'codex',
  github: true,
  gmail: true,
  notion: true,
})

const newsBot = put('bots', {
  id: 'news-bot-01',
  name: 'news',
  role: '每日 AI 新闻与热门项目简报',
  engine: 'codex',
  github: false,
  gmail: false,
  notion: false,
})

const writerBot = put('bots', {
  id: 'writer-bot-01',
  name: 'writer',
  role: '写作助手',
  engine: 'claude',
  github: false,
})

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

test('1. accepted, retry, owner+manual, and owner triggers all receive full owner tools', async () => {
  const cases = [
    { label: 'owner', extra: { trigger: 'owner' } },
    { label: 'accepted', extra: { trigger: 'accepted', origin: '采纳建议' } },
    { label: 'retry', extra: { trigger: 'retry', origin: '重试' } },
    { label: 'owner+manual', extra: { trigger: 'owner', manual: true, targetDay: '2099-03-01' } },
  ]
  const ac = new AbortController()
  for (const c of cases) {
    const card = makeCard(chief.id, c.extra)
    assert.equal(isOwnerTrigger(card), true, `${c.label} should satisfy isOwnerTrigger`)
    const t = createTools(chief, card, ac.signal)
    assert.equal(t.mode, 'owner', `${c.label} should get mode="owner"`)
    assert.equal(t.reportOnly, false, `${c.label} should not be reportOnly`)
    const names = t.definitions.map((d) => d.name)
    for (const required of [
      'openlife_card',
      'openlife_schedule',
      'openlife_goal',
      'openlife_memory',
      'openlife_feature',
      'openlife_team',
      'openlife_self',
      'openlife_access',
    ]) {
      assert.ok(names.includes(required), `${c.label} must expose ${required}`)
    }
    const schedList = await t.call('openlife_schedule', { op: 'list' })
    assert.ok(Array.isArray(schedList.items), `${c.label} can list schedules`)

    const created = await t.call('openlife_schedule', {
      op: 'upsert',
      title: `日程-${c.label}`,
      prompt: '检查状态',
      day: '2099-05-01',
      time: '08:30',
      repeat: 'daily',
    })
    assert.equal(created.ok, true)
    assert.equal(created.direct, true)

    const deleted = await t.call('openlife_schedule', { op: 'delete', id: created.job.id })
    assert.equal(deleted.ok, true)
    assert.equal(get('jobs', created.job.id), null)
    undoAction({ undo: t.directOps.at(-1).undo })
    assert.ok(get('jobs', created.job.id), `${c.label} delete must be undoable`)
    await t.call('openlife_schedule', { op: 'delete', id: created.job.id })
  }

  // Verify promptFor for accepted card uses owner tool guide (not read-only)
  const acceptedCard = makeCard(chief.id, { trigger: 'accepted', origin: '采纳建议', request: '采纳这条建议，请跟进。' })
  const prompt = agentMod.promptFor(acceptedCard, chief, [], { mem: { sharedText: '', botText: '' }, injectMem: false })
  assert.ok(prompt.includes('openlife_schedule'))
  assert.ok(!prompt.includes('只读模式'))
})

test('2. chief assistant creates/updates/pauses/resumes/deletes schedules & goals for another bot; non-chief blocked', async () => {
  const ac = new AbortController()
  const chiefCard = makeCard(chief.id, { trigger: 'accepted', origin: '采纳建议' })
  const chiefTools = createTools(chief, chiefCard, ac.signal)

  // Resolve target bot by NAME ("news") for schedule
  const byName = await chiefTools.call('openlife_schedule', {
    op: 'upsert',
    bot: 'news',
    title: 'news 每日推送',
    prompt: '推送 AI 前沿简报',
    day: '2099-06-01',
    time: '08:30',
    repeat: 'daily',
  })
  assert.equal(byName.ok, true)
  assert.equal(byName.job.bot, newsBot.id)

  // Resolve target bot by ID for goal
  const goalCreated = await chiefTools.call('openlife_goal', {
    op: 'upsert',
    bot: newsBot.id,
    title: 'AI 简报稳定性',
    detail: '每日 08:30 准时推送',
  })
  assert.equal(goalCreated.ok, true)
  assert.equal(goalCreated.goal.bot, newsBot.id)

  // Chief can list, update, pause, resume, delete news's schedule & goal
  const list = await chiefTools.call('openlife_schedule', { op: 'list' })
  assert.ok(list.items.some((j) => j.id === byName.job.id))
  const updated = await chiefTools.call('openlife_schedule', {
    op: 'upsert',
    id: byName.job.id,
    title: 'news 每日早报',
  })
  assert.equal(updated.job.title, 'news 每日早报')
  assert.equal(updated.job.bot, newsBot.id)
  const paused = await chiefTools.call('openlife_schedule', { op: 'pause', id: byName.job.id })
  assert.equal(paused.job.enabled, false)
  const resumed = await chiefTools.call('openlife_schedule', { op: 'resume', id: byName.job.id })
  assert.equal(resumed.job.enabled, true)
  const deletedJob = await chiefTools.call('openlife_schedule', { op: 'delete', id: byName.job.id })
  assert.equal(deletedJob.ok, true)
  assert.equal(get('jobs', byName.job.id), null)

  const deletedGoal = await chiefTools.call('openlife_goal', { op: 'delete', id: goalCreated.goal.id })
  assert.equal(deletedGoal.ok, true)
  assert.equal(get('goals', goalCreated.goal.id), null)

  // Non-chief bot ("writer") MUST be blocked from creating or mutating "news" schedules/goals
  const writerCard = makeCard(writerBot.id, { trigger: 'owner' })
  const writerTools = createTools(writerBot, writerCard, ac.signal)
  await assert.rejects(
    () =>
      writerTools.call('openlife_schedule', {
        op: 'upsert',
        bot: 'news',
        title: '越权日程',
        prompt: '不应成功',
        day: '2099-06-02',
        time: '09:00',
        repeat: 'once',
      }),
    /仅主助手可代其他助手操作/,
  )
  await assert.rejects(
    () =>
      writerTools.call('openlife_goal', {
        op: 'upsert',
        bot: newsBot.id,
        title: '越权目标',
      }),
    /仅主助手可代其他助手操作/,
  )
  assert.throws(
    () =>
      domain.upsertJobDirect(writerBot.id, {
        bot: newsBot.id,
        title: '越权日程直写',
        prompt: '不应成功',
        day: '2099-06-02',
        time: '09:00',
        repeat: 'once',
      }),
    /仅主助手可代其他助手安排日程/,
  )
  assert.throws(
    () => domain.upsertGoalDirect(writerBot.id, { bot: newsBot.id, title: '越权目标直写' }),
    /仅主助手可代其他助手创建目标/,
  )
})

test('3. delegated handoff (with & without reportTo) allows reversible internal writes/deletes with 1-click undo; readOnly stays strictly read-only', async () => {
  const ac = new AbortController()
  const parent = makeCard(chief.id, { trigger: 'owner' })

  for (const extra of [
    { trigger: 'handoff', delegated: true },
    { trigger: 'handoff', delegated: true, reportTo: parent.id },
  ]) {
    const card = makeCard(newsBot.id, extra)
    const t = createTools(newsBot, card, ac.signal)
    assert.equal(t.mode, 'delegated')
    assert.equal(t.reportOnly, false)

    // Schedule upsert + delete + undo
    const s = await t.call('openlife_schedule', {
      op: 'upsert',
      title: '委派任务',
      prompt: '检查',
      day: '2099-07-01',
      time: '10:00',
      repeat: 'once',
    })
    assert.equal(s.direct, true)
    const sd = await t.call('openlife_schedule', { op: 'delete', id: s.job.id })
    assert.equal(sd.removed, s.job.id)
    assert.equal(get('jobs', s.job.id), null)
    undoAction({ undo: t.directOps.at(-1).undo })
    assert.ok(get('jobs', s.job.id))
    await t.call('openlife_schedule', { op: 'delete', id: s.job.id })

    // Goal upsert + complete + delete + undo
    const g = await t.call('openlife_goal', { op: 'upsert', title: '委派目标', detail: '测试' })
    const gc = await t.call('openlife_goal', { op: 'complete', id: g.goal.id })
    assert.equal(gc.goal.done, true)
    const gd = await t.call('openlife_goal', { op: 'delete', id: g.goal.id })
    assert.equal(gd.removed, g.goal.id)
    assert.equal(get('goals', g.goal.id), null)
    undoAction({ undo: t.directOps.at(-1).undo })
    assert.ok(get('goals', g.goal.id))
    await t.call('openlife_goal', { op: 'delete', id: g.goal.id })

    // Memory upsert + remove + undo
    const m = await t.call('openlife_memory', { op: 'upsert', scope: 'bot', topic: 'test-topic', text: '内容' })
    assert.equal(m.direct, true)
    const mr = await t.call('openlife_memory', { op: 'remove', scope: 'bot', topic: 'test-topic' })
    assert.equal(mr.removed, true)
    undoAction({ undo: t.directOps.at(-1).undo })

    // Note add + delete + undo
    const n = await t.call('openlife_memory', { op: 'add_note', text: '临时笔记' })
    const nd = await t.call('openlife_memory', { op: 'delete_note', id: n.id })
    assert.equal(nd.removed, n.id)
    assert.equal(get('notes', n.id), null)
    undoAction({ undo: t.directOps.at(-1).undo })
    assert.ok(get('notes', n.id))
    await t.call('openlife_memory', { op: 'delete_note', id: n.id })
  }

  // readOnly: true stays strictly read-only
  const roCard = makeCard(newsBot.id, { trigger: 'handoff', delegated: false, readOnly: true, reportTo: parent.id })
  const roTools = createTools(newsBot, roCard, ac.signal)
  assert.equal(roTools.mode, 'report')
  assert.equal(roTools.reportOnly, true)
  const roList = await roTools.call('openlife_schedule', { op: 'list' })
  assert.ok(Array.isArray(roList.items))
  await assert.rejects(
    () => roTools.call('openlife_schedule', { op: 'upsert', title: 'x', prompt: 'y', day: '2099-07-01', time: '10:00', repeat: 'once' }),
    /无权执行操作/,
  )
})

test('4. report summary and prework remain read-only while schedule allows reversible writes with undo and gates external writes', async () => {
  const ac = new AbortController()
  // report summary (trigger: 'report', no reportTo)
  const reportSummary = makeCard(chief.id, { trigger: 'report', report: { from: 'news', title: '已处理', body: 'ok' } })
  assert.equal(isOwnerTrigger(reportSummary), false)
  const rt = createTools(chief, reportSummary, ac.signal)
  assert.equal(rt.mode, 'report')
  assert.ok(Array.isArray((await rt.call('openlife_schedule', { op: 'list' })).items))
  assert.ok(Array.isArray((await rt.call('openlife_goal', { op: 'list' })).items))
  await assert.rejects(
    () => rt.call('openlife_schedule', { op: 'upsert', title: 'a', prompt: 'b', day: '2099-08-01', time: '09:00', repeat: 'once' }),
    /无权执行操作/,
  )
  const rPrompt = agentMod.promptFor(reportSummary, chief, [], { mem: { sharedText: '', botText: '' }, injectMem: false })
  assert.ok(rPrompt.includes('协作回报汇总（只读模式）'))

  // schedule mode: reversible internal writes succeed with 1-click undo; external writes still stage Gate cards
  const schedCard = makeCard(chief.id, { trigger: 'schedule' })
  const st = createTools(chief, schedCard, ac.signal)
  assert.equal(st.mode, 'schedule')
  assert.equal(st.reportOnly, false)
  assert.ok(Array.isArray((await st.call('openlife_schedule', { op: 'list' })).items))

  const sm = await st.call('openlife_memory', { op: 'upsert', scope: 'bot', topic: 'sched-k', text: 'v' })
  assert.equal(sm.ok, true)
  assert.equal(sm.direct, true)
  assert.equal(sm.undoable, true)
  undoAction({ undo: st.directOps.at(-1).undo })

  const sj = await st.call('openlife_schedule', {
    op: 'upsert',
    title: '日程直写测试',
    prompt: 'check',
    day: '2099-08-02',
    time: '09:00',
    repeat: 'once',
  })
  assert.equal(sj.ok, true)
  assert.equal(sj.direct, true)
  assert.equal(sj.undoable, true)
  assert.ok(get('jobs', sj.job.id))
  undoAction({ undo: st.directOps.at(-1).undo })
  assert.equal(get('jobs', sj.job.id), null)

  const gatedGh = await st.call('openlife_github', {
    op: 'propose_write',
    operation: 'comment',
    repo: 'owner/repo',
    number: 2,
    body: 'scheduled comment draft',
  })
  assert.equal(gatedGh.staged, true)
  assert.equal(gatedGh.type, 'github')

  const stMail = createTools(chief, makeCard(chief.id, { trigger: 'schedule' }), ac.signal)
  const gatedMail = await stMail.call('openlife_gmail', {
    op: 'propose_send',
    operation: 'send',
    to: 'friend@example.com',
    subject: 'Scheduled',
    body: 'Draft body',
  })
  assert.equal(gatedMail.staged, true)
  assert.equal(gatedMail.type, 'gmail')
  assert.equal(stMail.directOps.length, 0)

  // prework mode
  const preworkCard = makeCard(chief.id, { trigger: 'review', prework: true })
  const pt = createTools(chief, preworkCard, ac.signal)
  assert.equal(pt.mode, 'prework')
  assert.ok(Array.isArray((await pt.call('openlife_goal', { op: 'list' })).items))
  await assert.rejects(
    () => pt.call('openlife_goal', { op: 'upsert', title: 'no' }),
    /无权执行操作/,
  )
})

test('5. external writes (github, gmail, notion) still stage approval cards and never auto-send', async () => {
  const ac = new AbortController()
  const stagedTypes = []

  const ghCard = makeCard(chief.id, { trigger: 'accepted', origin: '采纳建议' })
  const ghTools = createTools(chief, ghCard, ac.signal)
  const gh = await ghTools.call('openlife_github', {
    op: 'propose_write',
    operation: 'comment',
    repo: 'owner/repo',
    number: 1,
    body: 'looks good',
  })
  assert.equal(gh.staged, true)
  assert.equal(gh.type, 'github')
  assert.equal(ghTools.directOps.length, 0)
  stagedTypes.push(...ghTools.cards.map((c) => c.type))

  const gmCard = makeCard(chief.id, { trigger: 'accepted', origin: '采纳建议' })
  const gmTools = createTools(chief, gmCard, ac.signal)
  const gm = await gmTools.call('openlife_gmail', {
    op: 'propose_send',
    operation: 'send',
    to: 'friend@example.com',
    subject: 'Hi',
    body: 'Hello',
  })
  assert.equal(gm.staged, true)
  assert.equal(gm.type, 'gmail')
  assert.equal(gmTools.directOps.length, 0)
  stagedTypes.push(...gmTools.cards.map((c) => c.type))

  const ntCard = makeCard(chief.id, { trigger: 'accepted', origin: '采纳建议' })
  const ntTools = createTools(chief, ntCard, ac.signal)
  const nt = await ntTools.call('openlife_notion', {
    op: 'propose_write',
    operation: 'comment',
    pageId: '11111111-1111-1111-1111-111111111111',
    body: 'Note',
  })
  assert.equal(nt.staged, true)
  assert.equal(nt.type, 'notion')
  assert.equal(ntTools.directOps.length, 0)
  stagedTypes.push(...ntTools.cards.map((c) => c.type))

  assert.equal(settings().github, 'owner-acct')
  assert.deepEqual(stagedTypes.sort(), ['github', 'gmail', 'notion'])
  assert.ok(all('jobs').every((j) => !j.title?.startsWith('越权')))
})
