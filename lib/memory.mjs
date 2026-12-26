import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { all, check, dataDir, get, touch } from './store.mjs'

export const memoryDir = join(dataDir, 'memory')
mkdirSync(memoryDir, { recursive: true })

const LIMITS = {
  shared: { maxItems: 25, maxChars: 3000, label: '共享记忆' },
  bot: { maxItems: 20, maxChars: 2600, label: '助手个人记忆' },
}

const SAFE_BOT_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,80}$/
const RESERVED_WIN_NAME = /^(?:con|prn|aux|nul|com\d|lpt\d)$/i
const META_COMMENT = /^<!--\s*openlife:\s*(\{.*\})\s*-->$/
const H2_HEADING = /^##[ \t]+(.+)$/

function isSafeBotId(botId) {
  return typeof botId === 'string' && SAFE_BOT_ID.test(botId) && !RESERVED_WIN_NAME.test(botId)
}

function resolveTarget(scope, botId) {
  check(scope === 'shared' || scope === 'bot', '记忆范围必须是 shared 或 bot')
  if (scope === 'shared') {
    return { scope: 'shared', botId: null, file: join(memoryDir, 'shared.md') }
  }
  check(isSafeBotId(botId), '助手编号无效，无法读写个人记忆')
  return { scope: 'bot', botId, file: join(memoryDir, 'bots', `${botId}.md`) }
}

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function writeAtomic(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true })
  const temp = `${filePath}.${process.pid}.${randomUUID()}.tmp`
  try {
    writeFileSync(temp, content, { encoding: 'utf8', flag: 'wx' })
    renameSync(temp, filePath)
  } finally {
    rmSync(temp, { force: true })
  }
}

function normalizeBodyText(raw) {
  if (typeof raw !== 'string') return ''
  const lines = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim().split('\n')
  let fence = null
  const out = lines.map((line) => {
    const trimmed = line.trimStart()
    if (!fence) {
      const open = trimmed.match(/^(`{3,}|~{3,})/)
      if (open) {
        fence = open[1][0]
        return line
      }
      if (/^##[ \t]+/.test(line)) return '#' + line
      return line
    }
    if (trimmed.startsWith(fence.repeat(3)) && new RegExp(`^${fence}{3,}\\s*$`).test(trimmed)) {
      fence = null
    }
    return line
  })
  return out.join('\n').trim()
}

function cleanTopicValue(topic) {
  const value = typeof topic === 'string' ? topic.trim() : ''
  check(value.length >= 1 && value.length <= 60, '记忆主题需为 1 至 60 个字符')
  check(!/[\r\n]/.test(value), '记忆主题必须为单行内容')
  check(!value.startsWith('#'), '记忆主题不能以 # 开头')
  return value
}

function cleanMetaValue(value, fallback) {
  const text = typeof value === 'string' ? value.trim() : ''
  return text ? text.slice(0, 60) : fallback
}

function itemsCharCount(items) {
  let total = 0
  for (const item of items) total += item.topic.length + item.text.length
  return total
}

function renderCleanMarkdown(items) {
  return items.map((item) => `## ${item.topic}\n${item.text}`).join('\n\n')
}

function formatMemory(items) {
  if (!items.length) return ''
  return (
    items
      .map((item) => {
        const meta = JSON.stringify({
          sourceBot: cleanMetaValue(item.sourceBot, 'owner'),
          sourceName: cleanMetaValue(item.sourceName, '用户'),
          updatedAt: Number.isFinite(item.updatedAt) ? item.updatedAt : Date.now(),
        }).replace(/-->/g, '--\\u003e')
        return `## ${item.topic}\n<!-- openlife: ${meta} -->\n${item.text}`
      })
      .join('\n\n') + '\n'
  )
}

function parseMemory(raw, fallbackTime = 0) {
  if (!raw || !raw.trim()) return []
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  const sections = []
  let current = null
  let fence = null

  for (const line of lines) {
    const trimmed = line.trimStart()
    if (!fence) {
      const open = trimmed.match(/^(`{3,}|~{3,})/)
      if (open) {
        fence = open[1][0]
        if (current) current.lines.push(line)
        continue
      }
      const heading = line.match(H2_HEADING)
      if (heading) {
        if (current) sections.push(current)
        current = { topic: heading[1].trim(), lines: [] }
        continue
      }
      if (current) current.lines.push(line)
    } else {
      if (current) current.lines.push(line)
      if (trimmed.startsWith(fence.repeat(3)) && new RegExp(`^${fence}{3,}\\s*$`).test(trimmed)) {
        fence = null
      }
    }
  }
  if (current) sections.push(current)

  if (!sections.length) {
    const plain = normalized
      .split('\n')
      .filter((line) => !/^#\s+/.test(line))
      .join('\n')
      .trim()
    if (!plain) return []
    return [
      {
        topic: '备注',
        text: plain,
        sourceBot: 'owner',
        sourceName: '用户',
        updatedAt: Math.round(fallbackTime) || 0,
      },
    ]
  }

  const items = []
  for (const section of sections) {
    if (!section.topic) continue
    let sourceBot = 'owner'
    let sourceName = '用户'
    let updatedAt = Math.round(fallbackTime) || 0
    const bodyLines = [...section.lines]

    while (bodyLines.length && bodyLines[0].trim() === '') bodyLines.shift()
    if (bodyLines.length) {
      const metaMatch = bodyLines[0].trim().match(META_COMMENT)
      if (metaMatch) {
        try {
          const parsed = JSON.parse(metaMatch[1])
          if (parsed && typeof parsed === 'object') {
            sourceBot = cleanMetaValue(parsed.sourceBot, sourceBot)
            sourceName = cleanMetaValue(parsed.sourceName, sourceName)
            if (Number.isFinite(parsed.updatedAt)) updatedAt = parsed.updatedAt
          }
        } catch {
          // Ignore malformed metadata comment and fall back to defaults.
        }
        bodyLines.shift()
      }
    }

    const text = bodyLines.join('\n').trim()
    if (!text) continue
    items.push({
      topic: section.topic,
      text,
      sourceBot,
      sourceName,
      updatedAt,
    })
  }
  return items
}

function readMemoryFile(file) {
  if (!existsSync(file)) return { raw: '', mtimeMs: 0, items: [] }
  const raw = readFileSync(file, 'utf8')
  const mtimeMs = statSync(file).mtimeMs
  const items = parseMemory(raw, mtimeMs)
  return { raw, mtimeMs, items }
}

export function migrateLegacyMemory() {
  let shared = false
  const bots = []

  const sharedFile = join(memoryDir, 'shared.md')
  if (!existsSync(sharedFile)) {
    const settings = get('settings', 'main')
    const legacyShared = normalizeBodyText(settings?.shared)
    if (legacyShared) {
      writeAtomic(
        sharedFile,
        formatMemory([
          {
            topic: '既有共享记忆',
            text: legacyShared,
            sourceBot: 'owner',
            sourceName: '用户',
            updatedAt: Number.isFinite(settings?.updated) ? settings.updated : Date.now(),
          },
        ]),
      )
      shared = true
    }
  }

  for (const bot of all('bots')) {
    if (!isSafeBotId(bot?.id)) continue
    const botFile = join(memoryDir, 'bots', `${bot.id}.md`)
    if (existsSync(botFile)) continue
    const legacyBot = normalizeBodyText(bot.memory)
    if (!legacyBot) continue
    writeAtomic(
      botFile,
      formatMemory([
        {
          topic: '既有记忆',
          text: legacyBot,
          sourceBot: bot.id,
          sourceName: cleanMetaValue(bot.name, '用户'),
          updatedAt: Number.isFinite(bot.updated) ? bot.updated : Date.now(),
        },
      ]),
    )
    bots.push(bot.id)
  }

  if (shared || bots.length) touch()
  return { shared, bots }
}

export function listMemory(scope, botId) {
  const target = resolveTarget(scope, botId)
  const { raw, mtimeMs, items } = readMemoryFile(target.file)
  const totalChars = itemsCharCount(items)
  const clean = renderCleanMarkdown(items)
  return {
    scope: target.scope,
    botId: target.botId,
    items,
    totalChars,
    mtimeMs,
    hash: sha256(clean),
    raw,
  }
}

export function memorySnapshot() {
  return {
    shared: listMemory('shared').items,
    bots: Object.fromEntries(
      all('bots')
        .filter((b) => isSafeBotId(b?.id))
        .map((b) => [b.id, listMemory('bot', b.id).items]),
    ),
  }
}

export function memoryPromptBundle(botId) {
  const shared = listMemory('shared')
  const sharedText = renderCleanMarkdown(shared.items)

  if (!botId) {
    return {
      sharedText,
      botText: '',
      sharedHash: shared.hash,
      botHash: sha256(''),
      sharedCount: shared.items.length,
      botCount: 0,
    }
  }

  const bot = listMemory('bot', botId)
  const botText = renderCleanMarkdown(bot.items)
  return {
    sharedText,
    botText,
    sharedHash: shared.hash,
    botHash: bot.hash,
    sharedCount: shared.items.length,
    botCount: bot.items.length,
  }
}

export function upsertMemory({ scope, botId, topic, text, sourceBot = 'owner', sourceName = '用户' } = {}) {
  const target = resolveTarget(scope, botId)
  const cleanTopic = cleanTopicValue(topic)
  const cleanText = normalizeBodyText(text)
  check(cleanText.length >= 1 && cleanText.length <= 900, '记忆内容需为 1 至 900 个字符')

  const { items } = readMemoryFile(target.file)
  const key = cleanTopic.toLowerCase()
  const idx = items.findIndex((item) => item.topic.trim().toLowerCase() === key)
  const before = idx >= 0 ? { ...items[idx] } : null
  const updatedAt = Date.now()
  const entry = {
    topic: cleanTopic,
    text: cleanText,
    sourceBot: cleanMetaValue(sourceBot, 'owner'),
    sourceName: cleanMetaValue(sourceName, '用户'),
    updatedAt,
  }

  const nextItems = idx >= 0 ? items.map((item, i) => (i === idx ? entry : item)) : [...items, entry]
  const limit = LIMITS[target.scope]
  const currentChars = itemsCharCount(items)
  const nextChars = itemsCharCount(nextItems)

  if (idx < 0 && nextItems.length > limit.maxItems) {
    throw new Error(`${limit.label}条数已达上限（最多 ${limit.maxItems} 条），请先合并或删除过时的主题后再写入。`)
  }
  if (nextChars > limit.maxChars && !(idx >= 0 && nextChars <= currentChars)) {
    throw new Error(
      `${limit.label}总字数超出上限（${nextChars}/${limit.maxChars} 字），请精简内容或先合并、删除过时的主题后再写入。`,
    )
  }

  writeAtomic(target.file, formatMemory(nextItems))
  touch()

  return {
    scope: target.scope,
    botId: target.botId,
    topic: cleanTopic,
    text: cleanText,
    updatedAt,
    replaced: !!before,
    undo: {
      kind: 'memory',
      scope: target.scope,
      botId: target.botId,
      topic: cleanTopic,
      before: before || null,
      afterText: cleanText,
    },
  }
}

export function removeMemory({ scope, botId, topic } = {}) {
  const target = resolveTarget(scope, botId)
  const cleanTopic = typeof topic === 'string' ? topic.trim() : ''
  check(cleanTopic.length > 0, '请指定要删除的记忆主题')

  const { items } = readMemoryFile(target.file)
  const key = cleanTopic.toLowerCase()
  const idx = items.findIndex((item) => item.topic.trim().toLowerCase() === key)
  check(idx >= 0, `找不到记忆主题「${cleanTopic}」`)

  const before = { ...items[idx] }
  const nextItems = items.filter((_, i) => i !== idx)
  writeAtomic(target.file, formatMemory(nextItems))
  touch()

  return {
    scope: target.scope,
    botId: target.botId,
    topic: before.topic,
    removed: true,
    undo: {
      kind: 'memory',
      scope: target.scope,
      botId: target.botId,
      topic: before.topic,
      before,
      afterText: null,
    },
  }
}

export function undoMemory(undo) {
  check(undo && undo.kind === 'memory', '无效的记忆撤销记录')
  const target = resolveTarget(undo.scope, undo.botId)
  const { items } = readMemoryFile(target.file)
  const nextItems = [...items]

  if (undo.before) {
    const restoreItem = {
      topic: undo.before.topic,
      text: undo.before.text,
      sourceBot: cleanMetaValue(undo.before.sourceBot, 'owner'),
      sourceName: cleanMetaValue(undo.before.sourceName, '用户'),
      updatedAt: Number.isFinite(undo.before.updatedAt) ? undo.before.updatedAt : Date.now(),
    }
    const targetKey = (undo.topic || restoreItem.topic).trim().toLowerCase()
    const beforeKey = restoreItem.topic.trim().toLowerCase()
    let idx = nextItems.findIndex((item) => item.topic.trim().toLowerCase() === targetKey)
    if (idx < 0 && beforeKey !== targetKey) {
      idx = nextItems.findIndex((item) => item.topic.trim().toLowerCase() === beforeKey)
    }
    if (idx >= 0) nextItems[idx] = restoreItem
    else nextItems.push(restoreItem)

    writeAtomic(target.file, formatMemory(nextItems))
    touch()
    return {
      scope: target.scope,
      botId: target.botId,
      topic: restoreItem.topic,
      restored: true,
    }
  }

  const removeKey = typeof undo.topic === 'string' ? undo.topic.trim().toLowerCase() : ''
  const filtered = removeKey ? nextItems.filter((item) => item.topic.trim().toLowerCase() !== removeKey) : nextItems
  writeAtomic(target.file, formatMemory(filtered))
  touch()
  return {
    scope: target.scope,
    botId: target.botId,
    topic: undo.topic,
    removed: true,
  }
}
