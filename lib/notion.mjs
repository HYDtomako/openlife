import { check } from './store.mjs'
import { getSecret, setSecret, deleteSecret, redactSecrets } from './secrets.mjs'

const SECRET_KEY = 'notion'
const NOTION_API_BASE = 'https://api.notion.com/v1'
const NOTION_VERSION = '2022-06-28'
const MAX_MARKDOWN_CHARS = 24000
const NOTION_ID_RE = /^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i

function cleanNotionId(raw, label = 'Notion ID') {
  const id = String(raw || '').trim()
  check(NOTION_ID_RE.test(id), `${label} 格式无效`)
  return id
}

export async function notionFetch(path, { method = 'GET', body, signal, fetcher = fetch, tokenOverride } = {}) {
  const token = tokenOverride ?? getSecret(SECRET_KEY)?.token
  check(token, 'Notion 未连接，请先在配置中输入 Integration Token')
  const url = `${NOTION_API_BASE}/${String(path || '').replace(/^\/+/, '')}`
  const headers = {
    Authorization: 'Bearer ' + token,
    'Notion-Version': NOTION_VERSION,
    Accept: 'application/json',
  }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const res = await fetcher(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  })
  const text = await res.text()
  let parsed = null
  if (text) {
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = null
    }
  }
  if (!res.ok) {
    if (res.status === 401) throw new Error('Notion Token 无效或已失效，请在配置中重新连接')
    const detail = parsed?.message || text || `HTTP ${res.status}`
    throw new Error('Notion API 调用失败：' + redactSecrets(String(detail).slice(0, 260)))
  }
  return parsed ?? {}
}

export async function connect(rawToken, fetcher = fetch) {
  const token = typeof rawToken === 'string' ? rawToken.trim() : ''
  check(token && token.length <= 300 && !/[\r\n]/.test(token), '请提供有效的 Notion Integration Token')
  const me = await notionFetch('users/me', { fetcher, tokenOverride: token })
  check(me?.id, '无法验证 Notion Integration 身份，请检查 Token 是否正确')
  const info = {
    botId: String(me.id),
    name: String(me.name || 'Notion Integration'),
    workspaceName: String(me.bot?.workspace_name || 'Notion 工作区'),
  }
  setSecret(SECRET_KEY, { token })
  return info
}

export function disconnect() {
  deleteSecret(SECRET_KEY)
}

export function plainText(richTextArr) {
  if (!Array.isArray(richTextArr)) return ''
  return richTextArr
    .map((item) => (typeof item?.plain_text === 'string' ? item.plain_text : item?.text?.content || ''))
    .join('')
}

export function extractTitle(obj) {
  if (!obj || typeof obj !== 'object') return '无标题'
  if (Array.isArray(obj.title)) {
    const t = plainText(obj.title).trim()
    if (t) return t
  }
  if (obj.properties && typeof obj.properties === 'object') {
    for (const prop of Object.values(obj.properties)) {
      if (prop?.type === 'title' && Array.isArray(prop.title)) {
        const t = plainText(prop.title).trim()
        if (t) return t
      }
    }
  }
  return '无标题'
}

export function simplifyProperties(properties) {
  if (!properties || typeof properties !== 'object') return {}
  const out = {}
  for (const [key, prop] of Object.entries(properties)) {
    if (!prop || typeof prop !== 'object') continue
    switch (prop.type) {
      case 'title':
        out[key] = plainText(prop.title)
        break
      case 'rich_text':
        out[key] = plainText(prop.rich_text)
        break
      case 'select':
        out[key] = prop.select?.name || ''
        break
      case 'multi_select':
        out[key] = Array.isArray(prop.multi_select) ? prop.multi_select.map((x) => x.name).filter(Boolean) : []
        break
      case 'status':
        out[key] = prop.status?.name || ''
        break
      case 'date':
        out[key] = prop.date?.start ? (prop.date.end ? `${prop.date.start} → ${prop.date.end}` : prop.date.start) : ''
        break
      case 'checkbox':
        out[key] = Boolean(prop.checkbox)
        break
      case 'number':
        out[key] = prop.number ?? null
        break
      case 'url':
        out[key] = prop.url || ''
        break
      case 'email':
        out[key] = prop.email || ''
        break
      case 'phone_number':
        out[key] = prop.phone_number || ''
        break
      case 'people':
        out[key] = Array.isArray(prop.people) ? prop.people.map((p) => p?.name || p?.id).filter(Boolean) : []
        break
      case 'relation':
        out[key] = Array.isArray(prop.relation) ? prop.relation.map((r) => r?.id).filter(Boolean) : []
        break
      default:
        break
    }
  }
  return out
}

export function blocksToMarkdown(blocks, depth = 0) {
  if (!Array.isArray(blocks) || !blocks.length) return ''
  const indent = '  '.repeat(Math.min(4, depth))
  const lines = []
  let total = 0

  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue
    const type = block.type
    const data = block[type] || {}
    let line = ''
    switch (type) {
      case 'paragraph':
        line = plainText(data.rich_text)
        break
      case 'heading_1':
        line = '# ' + plainText(data.rich_text)
        break
      case 'heading_2':
        line = '## ' + plainText(data.rich_text)
        break
      case 'heading_3':
        line = '### ' + plainText(data.rich_text)
        break
      case 'bulleted_list_item':
        line = indent + '- ' + plainText(data.rich_text)
        break
      case 'numbered_list_item':
        line = indent + '1. ' + plainText(data.rich_text)
        break
      case 'to_do':
        line = `${indent}- [${data.checked ? 'x' : ' '}] ${plainText(data.rich_text)}`
        break
      case 'quote':
        line = indent + '> ' + plainText(data.rich_text)
        break
      case 'callout': {
        const icon = data.icon?.emoji ? data.icon.emoji + ' ' : ''
        line = `${indent}> ${icon}${plainText(data.rich_text)}`
        break
      }
      case 'code': {
        const lang = data.language && data.language !== 'plain text' ? data.language : ''
        line = `\`\`\`${lang}\n${plainText(data.rich_text)}\n\`\`\``
        break
      }
      case 'divider':
        line = '---'
        break
      case 'toggle':
        line = `${indent}- ▸ ${plainText(data.rich_text)}`
        break
      case 'child_page':
        line = `${indent}[子页面: ${data.title || '无标题'}]`
        break
      case 'child_database':
        line = `${indent}[子数据库: ${data.title || '无标题'}]`
        break
      default:
        if (Array.isArray(data.rich_text)) {
          const text = plainText(data.rich_text)
          if (text) line = indent + text
        }
        break
    }

    if (line !== '') {
      lines.push(line)
      total += line.length + 1
    }
    if (Array.isArray(block.children) && block.children.length && total < MAX_MARKDOWN_CHARS) {
      const childMd = blocksToMarkdown(block.children, depth + 1)
      if (childMd) {
        lines.push(childMd)
        total += childMd.length + 1
      }
    }
    if (total >= MAX_MARKDOWN_CHARS) break
  }

  return lines.join('\n').slice(0, MAX_MARKDOWN_CHARS)
}

function chunkRichText(text, maxLen = 1900) {
  const s = String(text ?? '')
  if (!s) return []
  const chunks = []
  for (let i = 0; i < s.length; i += maxLen) {
    chunks.push({ type: 'text', text: { content: s.slice(i, i + maxLen) } })
  }
  return chunks
}

export function markdownToBlocks(markdown) {
  const lines = String(markdown ?? '').replace(/\r\n/g, '\n').split('\n')
  const blocks = []
  let i = 0
  while (i < lines.length && blocks.length < 80) {
    const line = lines[i]
    if (line.trim().startsWith('```')) {
      const lang = line.trim().slice(3).trim() || 'plain text'
      const codeLines = []
      i++
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i])
        i++
      }
      if (i < lines.length) i++
      blocks.push({
        object: 'block',
        type: 'code',
        code: {
          language: lang,
          rich_text: chunkRichText(codeLines.join('\n')),
        },
      })
      continue
    }
    const trimmed = line.trim()
    if (!trimmed) {
      i++
      continue
    }
    if (/^---+$/.test(trimmed)) {
      blocks.push({ object: 'block', type: 'divider', divider: {} })
    } else if (trimmed.startsWith('### ')) {
      blocks.push({ object: 'block', type: 'heading_3', heading_3: { rich_text: chunkRichText(trimmed.slice(4)) } })
    } else if (trimmed.startsWith('## ')) {
      blocks.push({ object: 'block', type: 'heading_2', heading_2: { rich_text: chunkRichText(trimmed.slice(3)) } })
    } else if (trimmed.startsWith('# ')) {
      blocks.push({ object: 'block', type: 'heading_1', heading_1: { rich_text: chunkRichText(trimmed.slice(2)) } })
    } else if (/^-\s+\[([ xX])\]\s+/.test(trimmed)) {
      const match = trimmed.match(/^-\s+\[([ xX])\]\s+(.*)$/)
      blocks.push({
        object: 'block',
        type: 'to_do',
        to_do: {
          checked: match[1].toLowerCase() === 'x',
          rich_text: chunkRichText(match[2]),
        },
      })
    } else if (/^[-*]\s+/.test(trimmed)) {
      blocks.push({
        object: 'block',
        type: 'bulleted_list_item',
        bulleted_list_item: { rich_text: chunkRichText(trimmed.replace(/^[-*]\s+/, '')) },
      })
    } else if (/^\d+\.\s+/.test(trimmed)) {
      blocks.push({
        object: 'block',
        type: 'numbered_list_item',
        numbered_list_item: { rich_text: chunkRichText(trimmed.replace(/^\d+\.\s+/, '')) },
      })
    } else if (trimmed.startsWith('> ')) {
      blocks.push({
        object: 'block',
        type: 'quote',
        quote: { rich_text: chunkRichText(trimmed.slice(2)) },
      })
    } else {
      blocks.push({
        object: 'block',
        type: 'paragraph',
        paragraph: { rich_text: chunkRichText(trimmed) },
      })
    }
    i++
  }
  return blocks
}

export async function search(query = '', { filter, limit = 10, signal, fetcher = fetch } = {}) {
  const q = String(query || '').trim().slice(0, 200)
  const cap = Math.max(1, Math.min(20, Number.isInteger(limit) ? limit : 10))
  const body = {
    page_size: cap,
    sort: { direction: 'descending', timestamp: 'last_edited_time' },
  }
  if (q) body.query = q
  if (filter === 'page' || filter === 'database') {
    body.filter = { property: 'object', value: filter }
  }
  const res = await notionFetch('search', { method: 'POST', body, signal, fetcher })
  const items = (Array.isArray(res?.results) ? res.results : []).map((row) => ({
    id: String(row?.id || ''),
    object: String(row?.object || ''),
    title: extractTitle(row),
    url: String(row?.url || ''),
    lastEditedTime: String(row?.last_edited_time || ''),
    parentType: String(row?.parent?.type || ''),
  }))
  return { query: q, items, untrusted: true }
}

export async function readPage(pageId, { signal, fetcher = fetch } = {}) {
  const id = cleanNotionId(pageId, '页面 ID')
  const page = await notionFetch(`pages/${encodeURIComponent(id)}`, { signal, fetcher })
  const blockRes = await notionFetch(`blocks/${encodeURIComponent(id)}/children?page_size=100`, { signal, fetcher })
  const blocks = Array.isArray(blockRes?.results) ? blockRes.results : []

  let childFetches = 0
  for (const block of blocks) {
    if (childFetches >= 15) break
    if (
      block?.has_children &&
      ['toggle', 'bulleted_list_item', 'numbered_list_item', 'to_do', 'callout', 'quote'].includes(block.type)
    ) {
      childFetches++
      try {
        const sub = await notionFetch(`blocks/${encodeURIComponent(block.id)}/children?page_size=50`, {
          signal,
          fetcher,
        })
        if (Array.isArray(sub?.results)) block.children = sub.results
      } catch {}
    }
  }

  return {
    id: String(page?.id || id),
    title: extractTitle(page),
    url: String(page?.url || ''),
    lastEditedTime: String(page?.last_edited_time || ''),
    properties: simplifyProperties(page?.properties),
    markdown: blocksToMarkdown(blocks),
    untrusted: true,
  }
}

export async function queryDatabase(databaseId, { limit = 20, signal, fetcher = fetch } = {}) {
  const id = cleanNotionId(databaseId, '数据库 ID')
  const cap = Math.max(1, Math.min(30, Number.isInteger(limit) ? limit : 20))
  const db = await notionFetch(`databases/${encodeURIComponent(id)}`, { signal, fetcher })
  const res = await notionFetch(`databases/${encodeURIComponent(id)}/query`, {
    method: 'POST',
    body: { page_size: cap },
    signal,
    fetcher,
  })
  const items = (Array.isArray(res?.results) ? res.results : []).map((row) => ({
    id: String(row?.id || ''),
    title: extractTitle(row),
    url: String(row?.url || ''),
    lastEditedTime: String(row?.last_edited_time || ''),
    properties: simplifyProperties(row?.properties),
  }))
  return {
    id: String(db?.id || id),
    title: extractTitle(db),
    url: String(db?.url || ''),
    items,
    hasMore: Boolean(res?.has_more),
    untrusted: true,
  }
}

export async function syncRecent({ sinceMs = 0, limit = 15, signal, fetcher = fetch } = {}) {
  const res = await search('', { limit, signal, fetcher })
  const cutoff = Number(sinceMs || 0)
  return res.items.filter((item) => {
    const ts = Date.parse(item.lastEditedTime || '')
    return Number.isFinite(ts) && ts > cutoff
  })
}

export function validateWrite(action) {
  check(action && typeof action === 'object', 'Notion 写入参数无效')
  const operation = action.operation || 'append'
  check(['append', 'create_page', 'comment'].includes(operation), '暂不支持该 Notion 操作')

  if (operation === 'create_page') {
    const parentId = cleanNotionId(action.parentId, '父级页面/数据库 ID')
    const parentType = action.parentType || 'page'
    check(['page', 'database'].includes(parentType), 'parentType 须为 page 或 database')
    const title = typeof action.title === 'string' ? action.title.trim() : ''
    check(title && title.length <= 200, '新建页面需要标题（200 字以内）')
    const body = typeof action.body === 'string' ? action.body : ''
    check(body.length <= 20000, '页面正文不能超过 20000 字')
    return { operation, parentId, parentType, title, body }
  }

  const pageId = cleanNotionId(action.pageId, '页面 ID')
  const body = typeof action.body === 'string' ? action.body : ''
  const maxBody = operation === 'comment' ? 2000 : 20000
  check(body.trim() && body.length <= maxBody, `请填写内容（${maxBody} 字以内）`)
  return { operation, pageId, body }
}

export async function publish(action, { fetcher = fetch } = {}) {
  const clean = validateWrite(action)
  if (clean.operation === 'append') {
    const children = markdownToBlocks(clean.body)
    check(children.length > 0, '没有可追加的内容块')
    await notionFetch(`blocks/${encodeURIComponent(clean.pageId)}/children`, {
      method: 'PATCH',
      body: { children },
      fetcher,
    })
    try {
      const page = await notionFetch(`pages/${encodeURIComponent(clean.pageId)}`, { fetcher })
      if (page?.url) return String(page.url)
    } catch {}
    return `https://www.notion.so/${clean.pageId.replace(/-/g, '')}`
  }

  if (clean.operation === 'comment') {
    await notionFetch('comments', {
      method: 'POST',
      body: {
        parent: { page_id: clean.pageId },
        rich_text: chunkRichText(clean.body, 1900),
      },
      fetcher,
    })
    try {
      const page = await notionFetch(`pages/${encodeURIComponent(clean.pageId)}`, { fetcher })
      if (page?.url) return String(page.url)
    } catch {}
    return `https://www.notion.so/${clean.pageId.replace(/-/g, '')}`
  }

  // create_page
  let titleKey = 'title'
  if (clean.parentType === 'database') {
    const db = await notionFetch(`databases/${encodeURIComponent(clean.parentId)}`, { fetcher })
    const found = Object.entries(db?.properties || {}).find(([, prop]) => prop?.type === 'title')
    titleKey = found ? found[0] : 'Name'
  }
  const payload = {
    parent: clean.parentType === 'database' ? { database_id: clean.parentId } : { page_id: clean.parentId },
    properties: {
      [titleKey]: {
        title: [{ type: 'text', text: { content: clean.title } }],
      },
    },
    ...(clean.body.trim() ? { children: markdownToBlocks(clean.body) } : {}),
  }
  const created = await notionFetch('pages', {
    method: 'POST',
    body: payload,
    fetcher,
  })
  return String(created?.url || (created?.id ? `https://www.notion.so/${String(created.id).replace(/-/g, '')}` : 'https://www.notion.so'))
}
