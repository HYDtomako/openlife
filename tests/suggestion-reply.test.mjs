import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { setImmediate } from 'node:timers/promises'

const dir = mkdtempSync(join(tmpdir(), 'openlife-suggestion-reply-'))
process.env.OPENLIFE_DATA = dir
process.env.CODEX_HOME = join(dir, 'fake-codex')
process.env.OPENLIFE_REHEARSAL = '1'

const engine =
  'data:text/javascript,export const mock = {}; export const runAgent = (...args) => mock.reply(...args)'
const { mock } = await import(engine)
mock.reply = async () => JSON.stringify({ type: 'result', title: '跟进答复', body: '好的，已补充说明' })

const server = new URL('../server.mjs', import.meta.url).href
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === './engines.mjs' && context.parentURL.endsWith('/lib/continuity.mjs'))
      return { url: engine, shortCircuit: true }
    return next(specifier, context)
  },
  load(url, context, next) {
    const loaded = next(url, context)
    if (url === server) return { ...loaded, source: loaded.source + '\nexport { changeCard }' }
    return loaded
  },
})

const { changeCard } = await import(server)
hooks.deregister()
const { all, db, get, put, seed, transaction } = await import('../lib/store.mjs')

seed()
const bot = get('bots', 'assistant')
const change = (card, op, extra = {}) => transaction(() => changeCard({ id: card.id, op, ...extra }))

function makeSuggestion(id, extra = {}) {
  return put('cards', {
    id,
    bot: bot.id,
    type: 'suggestion',
    state: 'suggested',
    title: '建议调整晚间作息',
    body: '建议提前 30 分钟放下手机。',
    result: '',
    ...extra,
  })
}

function makeFollowup(card, at = Date.now() + 86400000) {
  return put('followups', {
    id: `follow/${card.id}`,
    card: card.id,
    bot: card.bot,
    at,
    title: card.title,
  })
}

async function waitDone(t, id) {
  await t.waitFor(() => assert.ok(!['queued', 'running'].includes(get('cards', id)?.state)))
  return get('cards', id)
}

after(async () => {
  await setImmediate()
  db.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

test('1 & 2. replying to a suggestion card twice keeps it suggested, preserves followups, tracks replies, and enqueues owner child cards', async (t) => {
  const suggestion = makeSuggestion('sug-reply-keep-open')
  const followupAt = Date.now() + 2 * 86400000
  makeFollowup(suggestion, followupAt)

  const firstText = '我想先问下，周末也要提前吗？'
  const afterFirst = change(suggestion, 'reply', { text: firstText })

  assert.equal(afterFirst.state, 'suggested')
  assert.equal(afterFirst.result, '')
  assert.ok(afterFirst.child, 'first reply should link child card')
  assert.equal(afterFirst.replies.length, 1)
  assert.equal(afterFirst.replies[0].text, firstText)
  assert.equal(afterFirst.replies[0].child, afterFirst.child)
  assert.equal(typeof afterFirst.replies[0].at, 'number')

  const savedFollowup1 = get('followups', `follow/${suggestion.id}`)
  assert.ok(savedFollowup1, 'followup must be preserved after replying to suggestion')
  assert.equal(savedFollowup1.at, followupAt)

  const child1 = get('cards', afterFirst.child)
  assert.ok(child1, 'first child card should exist')
  assert.equal(child1.parent, suggestion.id)
  assert.equal(child1.bot, bot.id)
  assert.equal(child1.trigger, 'owner')
  assert.equal(child1.origin, '追问建议')
  assert.equal(child1.request, firstText)
  await waitDone(t, child1.id)

  const secondText = '另外如果有加班，怎么安排更合理？'
  const afterSecond = change(afterFirst, 'reply', { text: secondText })

  assert.equal(afterSecond.state, 'suggested')
  assert.equal(afterSecond.result, '')
  assert.equal(afterSecond.replies.length, 2)
  assert.equal(afterSecond.replies[0].text, firstText)
  assert.equal(afterSecond.replies[0].child, child1.id)
  assert.equal(afterSecond.replies[1].text, secondText)
  assert.equal(afterSecond.replies[1].child, afterSecond.child)
  assert.notEqual(afterSecond.child, child1.id)

  const savedFollowup2 = get('followups', `follow/${suggestion.id}`)
  assert.ok(savedFollowup2, 'followup must remain preserved after second reply')
  assert.equal(savedFollowup2.at, followupAt)

  const child2 = get('cards', afterSecond.child)
  assert.ok(child2, 'second child card should exist')
  assert.equal(child2.parent, suggestion.id)
  assert.equal(child2.trigger, 'owner')
  assert.equal(child2.origin, '追问建议')
  assert.equal(child2.request, secondText)
  await waitDone(t, child2.id)

  // Verify reply history is capped at 10 entries
  let latestCard = afterSecond
  for (let i = 3; i <= 12; i++) {
    latestCard = change(latestCard, 'reply', { text: `追问第 ${i} 条` })
    assert.equal(latestCard.state, 'suggested')
    await waitDone(t, latestCard.child)
  }
  assert.equal(latestCard.replies.length, 10)
  assert.equal(latestCard.replies[0].text, '追问第 3 条')
  assert.equal(latestCard.replies[9].text, '追问第 12 条')
})

test('3. subsequent accept or dismiss closes the suggestion card cleanly', async (t) => {
  const toAccept = makeSuggestion('sug-then-accept')
  makeFollowup(toAccept)
  const repliedAccept = change(toAccept, 'reply', { text: '细节确认了，那我采纳' })
  assert.equal(repliedAccept.state, 'suggested')
  await waitDone(t, repliedAccept.child)

  const accepted = change(repliedAccept, 'accept', { text: '今晚就开始' })
  assert.equal(accepted.state, 'done')
  assert.equal(accepted.result, '已采纳')
  const afterAcceptFollowup = get('followups', `follow/${toAccept.id}`)
  assert.equal(afterAcceptFollowup?.title, undefined)
  const acceptChild = get('cards', accepted.child)
  assert.ok(acceptChild)
  assert.equal(acceptChild.parent, toAccept.id)
  assert.equal(acceptChild.trigger, 'accepted')
  assert.equal(acceptChild.origin, '采纳建议')
  await waitDone(t, acceptChild.id)

  const toDismiss = makeSuggestion('sug-then-dismiss')
  makeFollowup(toDismiss)
  const repliedDismiss = change(toDismiss, 'reply', { text: '我再想想' })
  assert.equal(repliedDismiss.state, 'suggested')
  await waitDone(t, repliedDismiss.child)

  const dismissed = change(repliedDismiss, 'dismiss')
  assert.equal(dismissed.state, 'done')
  assert.equal(dismissed.result, '已谢绝')
  assert.equal(get('followups', `follow/${toDismiss.id}`), null)
})

test('4. replying to a normal ask or result card still finishes with done and 已回复', async (t) => {
  const askCard = put('cards', {
    id: 'ask-normal-reply',
    bot: bot.id,
    type: 'ask',
    state: 'open',
    title: '确认出发时间',
    body: '请问明天几点出发？',
  })
  makeFollowup(askCard)

  const askDone = change(askCard, 'reply', { text: '明天早上九点' })
  assert.equal(askDone.state, 'done')
  assert.equal(askDone.result, '已回复')
  assert.equal(askDone.answer, '明天早上九点')
  assert.equal(get('followups', `follow/${askCard.id}`), null)
  const askChild = get('cards', askDone.child)
  assert.ok(askChild)
  assert.equal(askChild.origin, '追问')
  assert.equal(askChild.trigger, 'owner')
  await waitDone(t, askChild.id)

  const resultCard = put('cards', {
    id: 'result-normal-reply',
    bot: bot.id,
    type: 'result',
    state: 'open',
    title: '周报草稿',
    body: '已完成初稿。',
  })
  const resultDone = change(resultCard, 'reply', { text: '把第二段再精简一下' })
  assert.equal(resultDone.state, 'done')
  assert.equal(resultDone.result, '已回复')
  assert.equal(resultDone.answer, '把第二段再精简一下')
  const resultChild = get('cards', resultDone.child)
  assert.ok(resultChild)
  assert.equal(resultChild.origin, '追问')
  assert.equal(resultChild.trigger, 'owner')
  await waitDone(t, resultChild.id)

  assert.ok(all('cards').length >= 10)
})
