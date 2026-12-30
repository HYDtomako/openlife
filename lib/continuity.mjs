import { get, put, requireItem } from './store.mjs'
import { runAgent } from './engines.mjs'
import { closeConversation, isResident, runStateless } from './conversation.mjs'

const key = (bot) => 'thread/' + bot.id
const resolveBot = (botOrId) =>
  typeof botOrId === 'string' ? requireItem('bots', botOrId) : botOrId
const isContextOverflow = (text) =>
  /prompt is too long|context length|maximum context|token limit/i.test(String(text || ''))

const binding = (bot) =>
  JSON.stringify([
    bot.engine,
    bot.model || '',
    bot.github ? get('settings', 'main')?.github || '' : '',
    ...(bot.projectPath ? [bot.projectPath] : []),
  ])

export function sessionFor(bot) {
  const target = resolveBot(bot)
  const prev = get('threads', key(target))
  const scope = binding(target)
  if (prev?.scope === scope) {
    return {
      providerId: null,
      turns: 0,
      since: 0,
      contextTokens: 0,
      lastUsage: null,
      memoryStamp: null,
      ...prev,
    }
  }
  // Preserve the handover only when changing engine/model without changing data access.
  const grants = (s) => JSON.stringify(JSON.parse(s).slice(2))
  const memo = prev?.scope?.startsWith('[') && grants(scope) === grants(prev.scope) ? prev.memo : undefined
  return {
    id: key(target),
    bot: target.id,
    scope,
    providerId: null,
    turns: 0,
    since: prev?.since || 0,
    memo,
    contextTokens: 0,
    lastUsage: null,
    memoryStamp: null,
  }
}

export function sessionView(bot) {
  const target = resolveBot(bot)
  const session = sessionFor(target)
  return {
    turns: session.turns,
    active: !!session.providerId,
    online: !!session.providerId && isResident(target),
    recovered: session.recovered,
    last: session.last,
    memo: session.memo,
    since: session.since,
    contextTokens: session.contextTokens || 0,
  }
}

export function resetSession(botId, { keepMemo = false } = {}) {
  const bot = typeof botId === 'string' ? requireItem('bots', botId) : requireItem('bots', botId?.id)
  closeConversation(bot.id)
  const current = sessionFor(bot)
  put('threads', {
    ...current,
    providerId: null,
    turns: 0,
    contextTokens: 0,
    lastUsage: null,
    memoryStamp: null,
    memo: keepMemo ? current.memo : undefined,
    since: Date.now(),
  })
  return sessionView(bot)
}

export function markMemoryInjected(bot, sharedHash = '', botHash = '') {
  const target = resolveBot(bot)
  const current = sessionFor(target)
  const memoryStamp = {
    sharedHash: String(sharedHash || ''),
    botHash: String(botHash || ''),
  }
  return put('threads', { ...current, memoryStamp })
}

export function needsMemoryInjection(bot, sharedHash = '', botHash = '') {
  const target = resolveBot(bot)
  const session = sessionFor(target)
  if (!session.providerId) return true
  const stamp = session.memoryStamp
  if (!stamp) return true
  return stamp.sharedHash !== String(sharedHash || '') || stamp.botHash !== String(botHash || '')
}

// The CLI's session ID is private. Only IDs issued by the local engine are resumed.
export async function chat(
  bot,
  makePrompt,
  signal,
  photo,
  tools,
  { stateless = false, kind = 'owner', effort, cwd, onProgress } = {},
) {
  if (stateless) {
    return runStateless(bot, makePrompt(), signal, { kind, effort, onProgress })
  }
  let session = sessionFor(bot)
  const stillCurrent = () => !signal?.aborted && binding(requireItem('bots', bot.id)) === session.scope

  if (session.providerId && (session.turns >= 40 || (session.contextTokens || 0) >= 140000)) {
    closeConversation(bot.id)
    const rotated = {
      ...session,
      providerId: null,
      turns: 0,
      contextTokens: 0,
      lastUsage: null,
      memoryStamp: null,
      recovered: Date.now(),
    }
    session = stillCurrent() ? put('threads', rotated) : rotated
  }

  for (let attempt = 0; ; attempt++) {
    const resuming = !!session.providerId
    try {
      const text = await runAgent(bot, makePrompt(), signal, photo, session, tools, {
        kind,
        effort,
        ...(cwd ? { cwd } : {}),
        onProgress,
      })
      if (stillCurrent()) {
        const latest = get('threads', key(bot))
        const keepLatest = latest?.scope === session.scope
        put('threads', {
          ...session,
          memo: keepLatest && latest.memo !== undefined ? latest.memo : session.memo,
          memoryStamp: keepLatest && latest.memoryStamp ? latest.memoryStamp : session.memoryStamp || null,
          turns: (session.turns || 0) + 1,
          last: Date.now(),
        })
      }
      return text
    } catch (error) {
      const overflow = isContextOverflow(error?.message)
      // Rebuild the full local context if the original archive was lost or context overflowed.
      if (attempt || !resuming || (!error.sessionLost && !overflow) || !stillCurrent()) throw error
      closeConversation(bot.id)
      session = put('threads', {
        ...session,
        providerId: null,
        recovered: Date.now(),
        turns: 0,
        contextTokens: 0,
        lastUsage: null,
        memoryStamp: null,
      })
    }
  }
}

export function saveMemo(bot, value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 900) return
  const current = sessionFor(bot)
  if (current.providerId) put('threads', { ...current, memo: value.trim() })
}
