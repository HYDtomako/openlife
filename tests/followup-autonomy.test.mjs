import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tempData = mkdtempSync(join(tmpdir(), 'openlife-followup-autonomy-'))
process.env.OPENLIFE_DATA = tempData

const { all, get, put, drop, db, seed } = await import('../lib/store.mjs')
const { scheduleOutcome, scheduleReview, reviewPrompt, listFollowups, upsertFollowup, cancelFollowupForBot } =
  await import('../lib/checkins.mjs')
const { createTools, definitions } = await import('../lib/tools.mjs')
const { promptFor } = await import('../lib/agent.mjs')

const HOUR = 3600000
const BOT_ID = 'coach-01'

function resetFollowups() {
  for (const f of all('followups')) drop('followups', f.id)
}

function makeBot(overrides = {}) {
  return put('bots', {
    id: BOT_ID,
    name: '习惯教练',
    icon: 'sparkles',
    role: '关注作息与日常习惯',
    engine: 'codex',
    proactive: true,
    paused: false,
    ...overrides,
  })
}

seed()
makeBot()

test('1. scheduleOutcome without reviewOn writes no followups entry', () => {
  resetFollowups()
  makeBot({ proactive: true })

  for (const [suffix, reviewOn] of [
    ['omitted', undefined],
    ['empty', ''],
    ['invalid', 'not-a-date'],
  ]) {
    const card = put('cards', {
      id: `sug-no-review-${suffix}`,
      bot: BOT_ID,
      type: 'suggestion',
      state: 'suggested',
      title: `一次性建议-${suffix}`,
      reviewOn,
    })
    scheduleOutcome(card)
    assert.equal(get('followups', `follow/${card.id}`), null, `expected no followup for reviewOn=${String(reviewOn)}`)
  }
  assert.equal(all('followups').length, 0)
})

test('2. scheduleOutcome with reviewOn schedules at T10:00:00 (or now+1h) and respects proactive/goal guards', () => {
  resetFollowups()
  makeBot({ proactive: true })

  // Future reviewOn -> exact T10:00:00
  const futureDate = '2099-05-10'
  const futureCard = put('cards', {
    id: 'sug-future-review',
    bot: BOT_ID,
    type: 'suggestion',
    state: 'suggested',
    title: '未来复查建议',
    reviewOn: futureDate,
  })
  scheduleOutcome(futureCard)
  const futureEntry = get('followups', `follow/${futureCard.id}`)
  assert.ok(futureEntry, 'future reviewOn should create a followup')
  assert.equal(futureEntry.at, +new Date(`${futureDate}T10:00:00`))
  assert.equal(futureEntry.card, futureCard.id)
  assert.equal(futureEntry.bot, BOT_ID)

  // Past reviewOn -> clamped to at least now + 1h
  const beforePast = Date.now()
  const pastCard = put('cards', {
    id: 'sug-past-review',
    bot: BOT_ID,
    type: 'suggestion',
    state: 'suggested',
    title: '过期日期复查建议',
    reviewOn: '2020-01-01',
  })
  scheduleOutcome(pastCard)
  const afterPast = Date.now()
  const pastEntry = get('followups', `follow/${pastCard.id}`)
  assert.ok(pastEntry, 'past reviewOn should still create a followup')
  assert.ok(pastEntry.at >= beforePast + HOUR - 50, 'past reviewOn should be clamped to >= now + 1h')
  assert.ok(pastEntry.at <= afterPast + HOUR + 50, 'past reviewOn should not overshoot now + 1h')

  // Respects bot.proactive === false
  makeBot({ proactive: false })
  const quietCard = put('cards', {
    id: 'sug-bot-off',
    bot: BOT_ID,
    type: 'suggestion',
    state: 'suggested',
    title: '静默助手建议',
    reviewOn: futureDate,
  })
  scheduleOutcome(quietCard)
  assert.equal(get('followups', `follow/${quietCard.id}`), null)

  // Respects goal.review.mode === 'off'
  makeBot({ proactive: true })
  const goal = put('goals', {
    id: 'goal-review-off',
    bot: BOT_ID,
    title: '无复查目标',
    done: false,
    review: { mode: 'off' },
  })
  const goalCard = put('cards', {
    id: 'sug-goal-off',
    bot: BOT_ID,
    type: 'suggestion',
    state: 'suggested',
    title: '目标关闭复查建议',
    goalId: goal.id,
    reviewOn: futureDate,
  })
  scheduleOutcome(goalCard)
  assert.equal(get('followups', `follow/${goalCard.id}`), null)
})

test('3. scheduleReview schedules agent-chosen followUp (including on baseline) for trigger: accepted', () => {
  resetFollowups()
  const bot = makeBot({ proactive: true })
  put('notes', { id: 'note-1', bot: bot.id, text: '这周尝试 23:30 前睡' })

  const parentCard = put('cards', {
    id: 'sug-habit-1',
    bot: bot.id,
    type: 'suggestion',
    state: 'accepted',
    title: '提前半小时睡',
  })
  const acceptedCard = put('cards', {
    id: 'exec-habit-1',
    bot: bot.id,
    trigger: 'accepted',
    parent: parentCard.id,
    type: 'result',
    state: 'done',
    title: '已采纳并安排',
  })

  const before = Date.now()
  scheduleReview(bot, acceptedCard, {
    afterHours: 72,
    reason: '核实连续三天是否做到 23:30 前入睡',
    on: 'notes',
  })
  const after = Date.now()

  const created = get('followups', `follow/${acceptedCard.id}`)
  assert.ok(created, 'accepted card should get an agent-chosen followup')
  assert.equal(created.card, acceptedCard.id)
  assert.equal(created.event, 'notes')
  assert.equal(typeof created.baseline, 'string')
  assert.ok(created.baseline.length > 0)
  assert.equal(created.reason, '核实连续三天是否做到 23:30 前入睡')
  assert.ok(created.at >= before + 72 * HOUR - 50)
  assert.ok(created.at <= after + 72 * HOUR + 50)
})

test('4. scheduleReview on accepted card replaces parent follow-up even at cap=5, and preserves parent on invalid/missing followUp', () => {
  resetFollowups()
  const bot = makeBot({ proactive: true })

  // Seed 4 unrelated pending follow-ups + 1 parent follow-up (total = 5)
  for (let i = 1; i <= 4; i++) {
    put('followups', {
      id: `follow/other-${i}`,
      card: `other-${i}`,
      bot: bot.id,
      at: Date.now() + i * 24 * HOUR,
      reason: `无关跟进事项-${i}`,
    })
  }
  const parentId = 'sug-parent-cap'
  put('followups', {
    id: `follow/${parentId}`,
    card: parentId,
    bot: bot.id,
    at: Date.now() + 48 * HOUR,
    reason: '核对已采纳建议的效果 · 早睡',
  })

  const acceptedCard = put('cards', {
    id: 'exec-parent-cap',
    bot: bot.id,
    trigger: 'accepted',
    parent: parentId,
    type: 'result',
    state: 'done',
    title: '已执行早睡建议',
  })

  // Missing or invalid followUp must NOT drop parent follow-up
  scheduleReview(bot, acceptedCard, undefined)
  assert.ok(get('followups', `follow/${parentId}`), 'missing followUp must preserve parent followup')
  scheduleReview(bot, acceptedCard, { afterHours: 0, reason: '无效小时数' })
  assert.ok(get('followups', `follow/${parentId}`), 'afterHours < 1 must preserve parent followup')
  scheduleReview(bot, acceptedCard, { afterHours: 721, reason: '超过上限' })
  assert.ok(get('followups', `follow/${parentId}`), 'afterHours > 720 must preserve parent followup')
  scheduleReview(bot, acceptedCard, { afterHours: 48, reason: '   ' })
  assert.ok(get('followups', `follow/${parentId}`), 'blank reason must preserve parent followup')

  // Valid followUp replaces parent even though total was 5 and reason matches parent's reason
  scheduleReview(bot, acceptedCard, {
    afterHours: 96,
    reason: '核对已采纳建议的效果 · 早睡',
  })
  assert.equal(get('followups', `follow/${parentId}`), null, 'parent followup should be replaced and dropped')
  const replacement = get('followups', `follow/${acceptedCard.id}`)
  assert.ok(replacement, 'new accepted-card followup should be created')
  assert.equal(all('followups').filter((w) => w.bot === bot.id).length, 5, 'total pending followups should remain 5')

  // When 5 *other* follow-ups already exist, parent must still be preserved
  drop('followups', `follow/${acceptedCard.id}`)
  put('followups', {
    id: `follow/${parentId}`,
    card: parentId,
    bot: bot.id,
    at: Date.now() + 48 * HOUR,
    reason: '父建议原始复查',
  })
  put('followups', {
    id: 'follow/other-5',
    card: 'other-5',
    bot: bot.id,
    at: Date.now() + 5 * 24 * HOUR,
    reason: '第五个无关跟进事项',
  })
  scheduleReview(bot, acceptedCard, {
    afterHours: 96,
    reason: '新的跟进理由',
  })
  assert.ok(get('followups', `follow/${parentId}`), 'parent followup should remain when 5 other followups hit cap')
  assert.equal(get('followups', `follow/${acceptedCard.id}`), null)
})

test('5. promptFor and reviewPrompt reflect openlife_followup, review read-only tools, and retired memo', () => {
  resetFollowups()
  const bot = makeBot({ proactive: true })
  const pending = upsertFollowup(bot, { afterHours: 24, reason: '核实今晚是否早睡' })

  const userCard = put('cards', {
    id: 'chat-prompt-check',
    bot: bot.id,
    trigger: 'owner',
    type: 'result',
    state: 'running',
    request: '我们聊聊这周的作息计划',
    route: [bot.id],
  })
  const coldPrompt = promptFor(userCard, bot, [], {
    mem: { sharedText: '', botText: '' },
    injectMem: true,
  })
  assert.ok(coldPrompt.includes('openlife_followup'), 'promptFor should document openlife_followup')
  assert.ok(coldPrompt.includes('待跟进提醒'), 'promptFor should inject pending follow-ups')
  assert.ok(coldPrompt.includes(pending.reason), 'promptFor should contain pending follow-up reason')
  assert.match(coldPrompt, /讨论方案时不要擅自改写/, 'promptFor should de-conflict plan discussion vs follow-up')
  assert.match(coldPrompt, /多日观察|3[–-]7/, 'promptFor should mention multi-day observation')
  assert.match(coldPrompt, /纯闲聊.*不要预约/, 'promptFor should forbid booking follow-ups for casual chat')
  assert.ok(!coldPrompt.includes('连续会话摘要'), 'promptFor must not inject retired 连续会话摘要')
  assert.ok(!/\bmemo\b/.test(coldPrompt), 'promptFor must not mention retired memo')
  assert.ok(!coldPrompt.includes('followUp:{'), 'promptFor must not keep redundant followUp JSON boilerplate')

  const revCard = put('cards', {
    id: 'rev-prompt-check',
    bot: bot.id,
    trigger: 'review',
    type: 'result',
    state: 'running',
    review: { goalIds: [] },
  })
  const revPrompt = reviewPrompt(bot, revCard)
  assert.ok(revPrompt.includes('openlife_followup(list)'), 'reviewPrompt should mention openlife_followup(list)')
  assert.ok(revPrompt.includes('openlife_schedule(list)'), 'reviewPrompt should mention read-only tools')
  assert.ok(!revPrompt.includes('禁止使用工具'), 'reviewPrompt must no longer ban read-only tools')
  assert.ok(!revPrompt.includes('会话进展'), 'reviewPrompt must not include retired 会话进展')
  assert.match(revPrompt, /可选.*reviewOn/, 'reviewPrompt should mark reviewOn as optional')
  assert.match(revPrompt, /多日观察/, 'reviewPrompt should mention multi-day observation')
  assert.match(revPrompt, /一次性动作.*不要填 reviewOn/, 'reviewPrompt should omit reviewOn for one-off actions')
})

test('6. openlife_followup tool handles list, upsert (afterHours/at), dedup, cap=5, on baseline, cancel, and ownership', async () => {
  resetFollowups()
  const bot = makeBot({ proactive: true })
  const otherBot = put('bots', {
    id: 'other-bot-01',
    name: '另一个助手',
    icon: 'compass',
    role: '测试隔离',
    engine: 'codex',
    proactive: true,
    paused: false,
  })
  put('notes', { id: 'note-fu-1', bot: bot.id, text: '尝试晚饭不吃主食' })

  assert.ok(definitions.some((d) => d.name === 'openlife_followup'))

  const card = put('cards', {
    id: 'owner-fu-tool',
    bot: bot.id,
    trigger: 'owner',
    type: 'result',
    state: 'running',
    request: '帮我跟进作息',
    route: [bot.id],
  })
  const ac = new AbortController()
  const tools = createTools(bot, card, ac.signal)
  assert.ok(tools.definitions.some((d) => d.name === 'openlife_followup'))

  // Upsert with afterHours + on baseline
  const up1 = await tools.call('openlife_followup', {
    op: 'upsert',
    afterHours: 48,
    reason: '核实这两天晚间饮食',
    on: 'notes',
  })
  assert.equal(up1.ok, true)
  assert.equal(up1.event, 'notes')
  assert.ok(up1.id.startsWith('follow/tool-'))
  assert.ok(tools.directOps.some((d) => d.kind === 'followup'))
  const stored1 = get('followups', up1.id)
  assert.equal(typeof stored1.baseline, 'string')
  assert.ok(stored1.baseline.length > 0)

  // Dedup by normalized reason updates in place
  const up1Dup = await tools.call('openlife_followup', {
    op: 'upsert',
    afterHours: 72,
    reason: '核实这两天晚间饮食！',
  })
  assert.equal(up1Dup.id, up1.id, 'matching normalized reason should update existing followup in place')
  assert.equal(listFollowups(bot.id).length, 1)

  // Upsert with concrete future `at` (YYYY-MM-DD HH:MM)
  const targetDate = new Date(Date.now() + 3 * 24 * HOUR)
  const pad = (n) => String(n).padStart(2, '0')
  const atStr = `${targetDate.getFullYear()}-${pad(targetDate.getMonth() + 1)}-${pad(targetDate.getDate())} 14:30`
  const up2 = await tools.call('openlife_followup', {
    op: 'upsert',
    at: atStr,
    reason: '核实周中锻炼情况',
  })
  assert.equal(up2.ok, true)
  assert.ok(up2.id !== up1.id)

  // Explicit id update
  const updated2 = await tools.call('openlife_followup', {
    op: 'upsert',
    id: up2.id,
    afterHours: 12,
    reason: '核实周中锻炼情况（提前）',
  })
  assert.equal(updated2.id, up2.id)
  assert.equal(updated2.reason, '核实周中锻炼情况（提前）')

  // Fill to cap=5, then 6th must reject
  for (let i = 3; i <= 5; i++) {
    await tools.call('openlife_followup', { op: 'upsert', afterHours: 24 * i, reason: `待跟进测试项-${i}` })
  }
  assert.equal(listFollowups(bot.id).length, 5)
  await assert.rejects(
    () => tools.call('openlife_followup', { op: 'upsert', afterHours: 24, reason: '超出上限的第六项' }),
    /上限/,
  )

  // Ownership guard for update & cancel
  const foreign = upsertFollowup(otherBot, { afterHours: 24, reason: '别人的跟进项' })
  await assert.rejects(
    () => tools.call('openlife_followup', { op: 'upsert', id: foreign.id, afterHours: 24, reason: '越权修改' }),
    /只能修改自己的/,
  )
  await assert.rejects(
    () => tools.call('openlife_followup', { op: 'cancel', id: foreign.id }),
    /只能取消自己的/,
  )
  assert.throws(() => cancelFollowupForBot(bot.id, foreign.id), /只能取消自己的/)

  // Cancel own item succeeds
  const listed = await tools.call('openlife_followup', { op: 'list' })
  assert.equal(listed.items.length, 5)
  const cancelled = await tools.call('openlife_followup', { op: 'cancel', id: up1.id })
  assert.equal(cancelled.ok, true)
  assert.equal(get('followups', up1.id), null)
  assert.equal(listFollowups(bot.id).length, 4)

  // Cleanup foreign item
  cancelFollowupForBot(otherBot.id, foreign.id)
})

test('7. review mode allows read-only tools and hard-blocks all writes', async () => {
  resetFollowups()
  const bot = makeBot({ proactive: true, github: true })
  put('settings', { ...get('settings', 'main'), github: 'octocat' })
  const fu = upsertFollowup(bot, { afterHours: 24, reason: '复查读权限测试项' })

  const revCard = put('cards', {
    id: 'rev-mode-tools',
    bot: bot.id,
    trigger: 'review',
    type: 'result',
    state: 'running',
    review: { goalIds: [] },
  })
  const ac = new AbortController()
  const tReview = createTools(bot, revCard, ac.signal)
  assert.equal(tReview.mode, 'review')

  // Read-only tools succeed
  const fuList = await tReview.call('openlife_followup', { op: 'list' })
  assert.equal(fuList.items.length, 1)
  assert.equal(fuList.items[0].id, fu.id)
  const schedList = await tReview.call('openlife_schedule', { op: 'list' })
  assert.ok(Array.isArray(schedList.items))
  const memRead = await tReview.call('openlife_memory', { op: 'read' })
  assert.equal(memRead.scope, 'all')
  const cardList = await tReview.call('openlife_card', { op: 'list' })
  assert.ok(Array.isArray(cardList.items))

  // All writes hard-blocked in review mode
  await assert.rejects(
    () => tReview.call('openlife_followup', { op: 'upsert', afterHours: 24, reason: '禁止写入' }),
    /只读/,
  )
  await assert.rejects(
    () => tReview.call('openlife_followup', { op: 'cancel', id: fu.id }),
    /只读/,
  )
  await assert.rejects(
    () => tReview.call('openlife_card', { op: 'create', kind: 'result', title: '禁止', body: '禁止' }),
    /只读/,
  )
  await assert.rejects(
    () =>
      tReview.call('openlife_card', {
        op: 'create',
        kind: 'github',
        operation: 'comment',
        repo: 'octocat/demo',
        number: 1,
        body: '禁止在普通复查生成审批卡',
      }),
    /无权/,
  )
  await assert.rejects(
    () => tReview.call('openlife_schedule', { op: 'upsert', title: '禁止日程', time: '09:00', repeat: 'daily' }),
    /只读/,
  )
  await assert.rejects(
    () => tReview.call('openlife_memory', { op: 'upsert', scope: 'bot', topic: '禁止记忆', text: '禁止' }),
    /只读/,
  )

  put('settings', { ...get('settings', 'main'), github: null })
})

test.after(() => {
  try {
    db.close()
  } catch {}
  rmSync(tempData, { recursive: true, force: true })
})
