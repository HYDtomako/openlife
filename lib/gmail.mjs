import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { check } from './store.mjs'
import { getSecret, setSecret, deleteSecret, redactSecrets } from './secrets.mjs'

const SECRET_KEY = 'gmail'
const OAUTH_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token'
const GMAIL_API_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me'
const SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.compose',
]
const AUTH_TTL_MS = 10 * 60000
const MAX_BODY_CHARS = 24000
const DEFAULT_SYNC_QUERY = 'in:inbox is:unread (is:important OR category:primary) newer_than:2d'
const EMAIL_RE = /^[^\s@<>(),;:"\\[\]]+@[^\s@<>(),;:"\\[\]]+\.[^\s@<>(),;:"\\[\]]+$/

let authState = {
  status: 'idle',
  state: '',
  verifier: '',
  redirectUri: '',
  authUrl: '',
  createdAt: 0,
  error: '',
}

function resetAuthState(status = 'idle', error = '') {
  authState = {
    status,
    state: '',
    verifier: '',
    redirectUri: '',
    authUrl: '',
    createdAt: 0,
    error: error ? redactSecrets(String(error)).slice(0, 240) : '',
  }
}

function maskClientId(clientId) {
  const s = String(clientId || '').trim()
  if (!s) return ''
  if (s.length <= 16) return s.slice(0, 4) + '…'
  const suffixIdx = s.indexOf('.apps.googleusercontent.com')
  if (suffixIdx > 6) return s.slice(0, 6) + '…' + s.slice(suffixIdx)
  return s.slice(0, 6) + '…' + s.slice(-8)
}

export function credentialsSummary() {
  const c = getSecret(SECRET_KEY)
  const configured = Boolean(c?.clientId && c?.clientSecret)
  return {
    configured,
    clientIdHint: configured ? maskClientId(c.clientId) : '',
  }
}

export function saveCredentials({ clientId, clientSecret, rawJson } = {}) {
  let cid = typeof clientId === 'string' ? clientId.trim() : ''
  let csec = typeof clientSecret === 'string' ? clientSecret.trim() : ''

  if (typeof rawJson === 'string' && rawJson.trim()) {
    let parsed
    try {
      parsed = JSON.parse(rawJson.trim())
    } catch {
      throw new Error('OAuth 凭据 JSON 格式无效，请粘贴 Google Cloud 下载的完整 JSON')
    }
    const block = parsed?.installed || parsed?.web || parsed
    cid = String(block?.client_id || block?.clientId || '').trim()
    csec = String(block?.client_secret || block?.clientSecret || '').trim()
  }

  check(cid && cid.length <= 200 && !/[\r\n]/.test(cid), '请提供有效的 Google OAuth Client ID')
  check(csec && csec.length <= 200 && !/[\r\n]/.test(csec), '请提供有效的 Google OAuth Client Secret')

  const existing = getSecret(SECRET_KEY) || {}
  const sameClient = existing.clientId === cid && existing.clientSecret === csec
  setSecret(SECRET_KEY, {
    ...(sameClient ? existing : {}),
    clientId: cid,
    clientSecret: csec,
  })
  if (!sameClient) resetAuthState('idle', '')
  return credentialsSummary()
}

export function disconnect() {
  const existing = getSecret(SECRET_KEY)
  resetAuthState('idle', '')
  if (!existing) return
  if (existing.clientId && existing.clientSecret) {
    setSecret(SECRET_KEY, {
      clientId: existing.clientId,
      clientSecret: existing.clientSecret,
    })
  } else {
    deleteSecret(SECRET_KEY)
  }
}

export function clearCredentials() {
  resetAuthState('idle', '')
  deleteSecret(SECRET_KEY)
}

export function authStatus() {
  if (authState.status === 'waiting' && Date.now() - authState.createdAt >= AUTH_TTL_MS) {
    resetAuthState('error', 'Gmail 授权已超时，请重新点击连接')
  }
  return {
    status: authState.status,
    error: authState.error,
  }
}

export function startAuth(redirectUri) {
  const creds = getSecret(SECRET_KEY)
  check(creds?.clientId && creds?.clientSecret, '请先保存 Google Cloud 桌面端 OAuth 凭据')
  const uri = String(redirectUri || '').trim()
  check(/^http:\/\/(?:127\.0\.0\.1|localhost):\d+\/oauth\/gmail\/callback$/.test(uri), '回调地址格式无效')

  const state = randomBytes(24).toString('hex')
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')

  const params = new URLSearchParams({
    client_id: creds.clientId,
    redirect_uri: uri,
    response_type: 'code',
    scope: SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  })
  const authUrl = `${OAUTH_AUTH_URL}?${params.toString()}`
  authState = {
    status: 'waiting',
    state,
    verifier,
    redirectUri: uri,
    authUrl,
    createdAt: Date.now(),
    error: '',
  }
  return { authUrl }
}

function statesMatch(expected, actual) {
  if (typeof expected !== 'string' || typeof actual !== 'string' || !expected || !actual) return false
  const a = Buffer.from(expected, 'utf8')
  const b = Buffer.from(actual, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

export async function completeAuth({ code, state, error } = {}, fetcher = fetch) {
  if (authState.status !== 'waiting' || Date.now() - authState.createdAt >= AUTH_TTL_MS) {
    resetAuthState('error', 'Gmail 授权会话不存在或已过期，请重新发起连接')
    throw new Error('Gmail 授权会话不存在或已过期，请重新发起连接')
  }
  if (!statesMatch(authState.state, String(state || ''))) {
    resetAuthState('error', 'Gmail 授权校验失败（state 不匹配）')
    throw new Error('Gmail 授权校验失败（state 不匹配）')
  }
  if (error) {
    const msg = 'Google 授权未完成：' + redactSecrets(String(error)).slice(0, 120)
    resetAuthState('error', msg)
    throw new Error(msg)
  }
  const authCode = String(code || '').trim()
  if (!authCode) {
    resetAuthState('error', '未收到 Google 授权码')
    throw new Error('未收到 Google 授权码')
  }

  const creds = getSecret(SECRET_KEY)
  check(creds?.clientId && creds?.clientSecret, '缺少 Google OAuth 凭据')
  const { verifier, redirectUri } = authState

  let tokenData
  try {
    const form = new URLSearchParams({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      code: authCode,
      code_verifier: verifier,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    })
    const tokenRes = await fetcher(OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    })
    const rawText = await tokenRes.text()
    try {
      tokenData = JSON.parse(rawText)
    } catch {
      tokenData = {}
    }
    if (!tokenRes.ok || !tokenData.access_token) {
      const detail = tokenData.error_description || tokenData.error || `HTTP ${tokenRes.status}`
      throw new Error('换取 Gmail 访问令牌失败：' + redactSecrets(detail))
    }

    const profileRes = await fetcher(`${GMAIL_API_BASE}/profile`, {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + tokenData.access_token },
    })
    const profileText = await profileRes.text()
    let profile
    try {
      profile = JSON.parse(profileText)
    } catch {
      profile = {}
    }
    if (!profileRes.ok || !profile.emailAddress) {
      const detail = profile?.error?.message || `HTTP ${profileRes.status}`
      throw new Error('读取 Gmail 账号信息失败：' + redactSecrets(detail))
    }

    const expiresIn = Math.max(60, Number(tokenData.expires_in || 3600))
    setSecret(SECRET_KEY, {
      ...creds,
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token || creds.refreshToken || '',
      expiresAt: Date.now() + expiresIn * 1000,
      email: profile.emailAddress,
    })
    resetAuthState('idle', '')
    return { email: profile.emailAddress }
  } catch (err) {
    const msg = redactSecrets(String(err?.message || err || 'Gmail 授权失败')).slice(0, 240)
    resetAuthState('error', msg)
    throw new Error(msg)
  }
}

export async function getAccessToken(fetcher = fetch, { forceRefresh = false } = {}) {
  const creds = getSecret(SECRET_KEY)
  check(creds?.clientId && creds?.clientSecret, 'Gmail 未配置 OAuth 凭据，请先在配置中连接 Gmail')
  if (!forceRefresh && creds.accessToken && Number(creds.expiresAt || 0) - 60000 > Date.now()) {
    return creds.accessToken
  }
  check(creds.refreshToken, 'Gmail 授权已失效，请在配置中重新连接 Gmail')

  const form = new URLSearchParams({
    client_id: creds.clientId,
    client_secret: creds.clientSecret,
    refresh_token: creds.refreshToken,
    grant_type: 'refresh_token',
  })
  const res = await fetcher(OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  })
  const raw = await res.text()
  let data
  try {
    data = JSON.parse(raw)
  } catch {
    data = {}
  }
  if (!res.ok || !data.access_token) {
    if (res.status === 400 || res.status === 401 || data.error === 'invalid_grant') {
      throw new Error('Gmail 授权已失效，请在配置中重新连接 Gmail')
    }
    throw new Error('刷新 Gmail 令牌失败：' + redactSecrets(data.error_description || data.error || `HTTP ${res.status}`))
  }
  const expiresIn = Math.max(60, Number(data.expires_in || 3600))
  setSecret(SECRET_KEY, {
    ...creds,
    accessToken: data.access_token,
    refreshToken: data.refresh_token || creds.refreshToken,
    expiresAt: Date.now() + expiresIn * 1000,
  })
  return data.access_token
}

export async function gmailFetch(path, { method = 'GET', body, signal, fetcher = fetch } = {}) {
  const url = `${GMAIL_API_BASE}/${String(path || '').replace(/^\/+/, '')}`
  const execute = async (forceRefresh) => {
    const token = await getAccessToken(fetcher, { forceRefresh })
    const headers = {
      Authorization: 'Bearer ' + token,
      Accept: 'application/json',
    }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    return fetcher(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    })
  }

  let res = await execute(false)
  if (res.status === 401) {
    res = await execute(true)
  }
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
    if (res.status === 401) throw new Error('Gmail 授权已失效，请在配置中重新连接 Gmail')
    const detail = parsed?.error?.message || text || `HTTP ${res.status}`
    throw new Error('Gmail API 调用失败：' + redactSecrets(String(detail).slice(0, 260)))
  }
  return parsed ?? {}
}

export function decodeBase64Url(value) {
  if (!value || typeof value !== 'string') return ''
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '')
  if (!normalized) return ''
  const pad = normalized.length % 4
  const padded = pad ? normalized + '='.repeat(4 - pad) : normalized
  return Buffer.from(padded, 'base64').toString('utf8')
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/?(?:p|div|section|article|main|br|hr|li|tr|h[1-6]|blockquote|pre)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function extractEmailBody(payload) {
  if (!payload || typeof payload !== 'object') return ''
  const plainParts = []
  const htmlParts = []

  const walk = (node) => {
    if (!node || typeof node !== 'object') return
    const mime = String(node.mimeType || '').toLowerCase()
    const data = node.body?.data
    if (data && !node.filename) {
      if (mime === 'text/plain') plainParts.push(decodeBase64Url(data))
      else if (mime === 'text/html') htmlParts.push(decodeBase64Url(data))
    }
    if (Array.isArray(node.parts)) {
      for (const child of node.parts) walk(child)
    }
  }

  walk(payload)
  const raw = plainParts.length
    ? plainParts.join('\n\n').trim()
    : htmlParts.length
      ? stripHtml(htmlParts.join('\n\n'))
      : payload.body?.data
        ? decodeBase64Url(payload.body.data).trim()
        : ''
  return raw.slice(0, MAX_BODY_CHARS)
}

export function headerValue(headers, name) {
  if (!Array.isArray(headers) || !name) return ''
  const target = String(name).toLowerCase()
  const found = headers.find((h) => String(h?.name || '').toLowerCase() === target)
  return found ? String(found.value || '') : ''
}

function rejectHeaderNewlines(value, label) {
  const s = String(value ?? '')
  check(!/[\r\n]/.test(s), `${label} 不能包含换行符`)
  return s
}

export function encodeHeaderValue(value) {
  const clean = String(value ?? '').replace(/[\r\n]+/g, ' ').trim()
  if (!clean) return ''
  if (/^[\x20-\x7e]*$/.test(clean)) return clean
  return '=?UTF-8?B?' + Buffer.from(clean, 'utf8').toString('base64') + '?='
}

function parseAddressList(value, label) {
  const clean = rejectHeaderNewlines(value, label).trim()
  if (!clean) return []
  const parts = clean.split(',').map((p) => p.trim()).filter(Boolean)
  for (const part of parts) {
    const angle = part.match(/<([^>]+)>/)
    const addr = (angle ? angle[1] : part).trim()
    check(EMAIL_RE.test(addr), `${label} 邮箱格式无效：${part.slice(0, 60)}`)
  }
  return parts
}

function formatAddressHeader(part) {
  const angle = part.match(/^(.*?)<([^>]+)>$/)
  if (!angle) return part.trim()
  const display = angle[1].trim().replace(/^["']|["']$/g, '')
  const addr = angle[2].trim()
  if (!display) return addr
  return `${encodeHeaderValue(display)} <${addr}>`
}

export function buildRawMime({ to, cc, subject, body, inReplyTo, references } = {}) {
  const lines = []
  if (to) {
    const toList = parseAddressList(to, '收件人')
    if (toList.length) lines.push('To: ' + toList.map(formatAddressHeader).join(', '))
  }
  if (cc) {
    const ccList = parseAddressList(cc, '抄送')
    if (ccList.length) lines.push('Cc: ' + ccList.map(formatAddressHeader).join(', '))
  }
  const cleanSubject = rejectHeaderNewlines(subject ?? '', '主题').trim()
  lines.push('Subject: ' + encodeHeaderValue(cleanSubject))
  if (inReplyTo) {
    const cleanReply = rejectHeaderNewlines(inReplyTo, 'In-Reply-To').trim()
    if (cleanReply) lines.push('In-Reply-To: ' + cleanReply)
  }
  if (references) {
    const cleanRefs = rejectHeaderNewlines(references, 'References').trim()
    if (cleanRefs) lines.push('References: ' + cleanRefs)
  }
  lines.push('MIME-Version: 1.0')
  lines.push('Content-Type: text/plain; charset="UTF-8"')
  lines.push('Content-Transfer-Encoding: base64')
  lines.push('')
  const bodyB64 = Buffer.from(String(body ?? ''), 'utf8').toString('base64')
  const wrapped = bodyB64.match(/.{1,76}/g)?.join('\r\n') || ''
  lines.push(wrapped)
  return Buffer.from(lines.join('\r\n'), 'utf8').toString('base64url')
}

const messageUrl = (id) => (id ? `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(id)}` : 'https://mail.google.com/mail/u/0/#inbox')

function summarizeMetadata(msg) {
  const headers = msg?.payload?.headers || []
  const labelIds = Array.isArray(msg?.labelIds) ? msg.labelIds : []
  const internalDate = Number(msg?.internalDate || 0)
  return {
    id: String(msg?.id || ''),
    threadId: String(msg?.threadId || ''),
    messageIdHeader: headerValue(headers, 'Message-ID'),
    subject: headerValue(headers, 'Subject') || '(无主题)',
    from: headerValue(headers, 'From'),
    to: headerValue(headers, 'To'),
    date: headerValue(headers, 'Date'),
    internalDate: Number.isFinite(internalDate) && internalDate > 0 ? internalDate : 0,
    snippet: String(msg?.snippet || ''),
    labelIds,
    unread: labelIds.includes('UNREAD'),
    url: messageUrl(msg?.id),
  }
}

export async function searchMessages(query = '', { maxResults = 10, signal, fetcher = fetch } = {}) {
  const q = String(query || '').trim().slice(0, 400)
  const cap = Math.max(1, Math.min(20, Number.isInteger(maxResults) ? maxResults : 10))
  const params = new URLSearchParams({ maxResults: String(cap) })
  if (q) params.set('q', q)
  const list = await gmailFetch(`messages?${params.toString()}`, { signal, fetcher })
  const refs = Array.isArray(list?.messages) ? list.messages.slice(0, cap) : []
  const metaParams =
    'format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Date&metadataHeaders=Message-ID'
  const items = []
  for (const ref of refs) {
    if (!ref?.id) continue
    const detail = await gmailFetch(`messages/${encodeURIComponent(ref.id)}?${metaParams}`, { signal, fetcher })
    items.push(summarizeMetadata(detail))
  }
  return { query: q, items, untrusted: true }
}

export async function readMessage(id, { signal, fetcher = fetch } = {}) {
  const mid = String(id || '').trim()
  check(mid && mid.length <= 200, '请提供有效的邮件 ID')
  const msg = await gmailFetch(`messages/${encodeURIComponent(mid)}?format=full`, { signal, fetcher })
  const headers = msg?.payload?.headers || []
  const labelIds = Array.isArray(msg?.labelIds) ? msg.labelIds : []
  return {
    id: String(msg?.id || mid),
    threadId: String(msg?.threadId || ''),
    messageIdHeader: headerValue(headers, 'Message-ID'),
    subject: headerValue(headers, 'Subject') || '(无主题)',
    from: headerValue(headers, 'From'),
    to: headerValue(headers, 'To'),
    cc: headerValue(headers, 'Cc'),
    date: headerValue(headers, 'Date'),
    labelIds,
    snippet: String(msg?.snippet || ''),
    body: extractEmailBody(msg?.payload),
    url: messageUrl(msg?.id || mid),
    untrusted: true,
  }
}

export async function readThread(threadId, { signal, fetcher = fetch } = {}) {
  const tid = String(threadId || '').trim()
  check(tid && tid.length <= 200, '请提供有效的会话 ID')
  const thread = await gmailFetch(`threads/${encodeURIComponent(tid)}?format=full`, { signal, fetcher })
  const rawMsgs = Array.isArray(thread?.messages) ? thread.messages.slice(-15) : []
  const perMsgLimit = Math.max(1200, Math.floor(MAX_BODY_CHARS / Math.max(1, rawMsgs.length)))
  const messages = rawMsgs.map((msg) => {
    const headers = msg?.payload?.headers || []
    return {
      id: String(msg?.id || ''),
      messageIdHeader: headerValue(headers, 'Message-ID'),
      subject: headerValue(headers, 'Subject') || '(无主题)',
      from: headerValue(headers, 'From'),
      to: headerValue(headers, 'To'),
      date: headerValue(headers, 'Date'),
      snippet: String(msg?.snippet || ''),
      body: extractEmailBody(msg?.payload).slice(0, perMsgLimit),
      url: messageUrl(msg?.id),
    }
  })
  return { id: String(thread?.id || tid), messages, untrusted: true }
}

export async function listLabels({ signal, fetcher = fetch } = {}) {
  const res = await gmailFetch('labels', { signal, fetcher })
  const items = (Array.isArray(res?.labels) ? res.labels : []).map((l) => ({
    id: String(l?.id || ''),
    name: String(l?.name || ''),
    type: String(l?.type || ''),
  }))
  return { items }
}

export async function syncRecent({ query, maxResults = 12, signal, fetcher = fetch } = {}) {
  const q = typeof query === 'string' && query.trim() ? query.trim() : DEFAULT_SYNC_QUERY
  const res = await searchMessages(q, { maxResults, signal, fetcher })
  return res.items.map((item) => ({
    id: item.id,
    threadId: item.threadId,
    subject: item.subject,
    from: item.from,
    date: item.date,
    internalDate: item.internalDate,
    snippet: item.snippet,
    url: item.url,
  }))
}

export function validateWrite(action) {
  check(action && typeof action === 'object', '邮件操作参数无效')
  const operation = action.operation || 'send'
  check(['send', 'reply', 'draft'].includes(operation), '暂不支持该 Gmail 操作')

  const to = action.to === undefined ? '' : rejectHeaderNewlines(action.to, '收件人').trim()
  const cc = action.cc === undefined ? '' : rejectHeaderNewlines(action.cc, '抄送').trim()
  const subject = action.subject === undefined ? '' : rejectHeaderNewlines(action.subject, '主题').trim()
  const inReplyTo = action.inReplyTo === undefined ? '' : rejectHeaderNewlines(action.inReplyTo, 'In-Reply-To').trim()
  const threadId = action.threadId === undefined ? '' : String(action.threadId).trim()
  const body = typeof action.body === 'string' ? action.body : ''

  if (operation === 'send') {
    check(to, '发送邮件需要填写收件人')
  }
  if (operation === 'reply') {
    check(to || threadId, '回复邮件需要提供收件人或 threadId')
  }
  if (to) parseAddressList(to, '收件人')
  if (cc) parseAddressList(cc, '抄送')
  check(subject && subject.length <= 300, '请填写邮件主题（300 字以内）')
  check(body.trim() && body.length <= 20000, '请填写邮件正文（20000 字以内）')
  if (threadId) check(threadId.length <= 200 && !/[\r\n]/.test(threadId), '会话 ID 格式无效')

  return { operation, to, cc, subject, body, threadId, inReplyTo }
}

export async function publish(action, { fetcher = fetch } = {}) {
  const clean = validateWrite(action)
  const raw = buildRawMime({
    to: clean.to,
    cc: clean.cc,
    subject: clean.subject,
    body: clean.body,
    inReplyTo: clean.inReplyTo,
    references: clean.inReplyTo,
  })
  const message = {
    raw,
    ...(clean.threadId ? { threadId: clean.threadId } : {}),
  }
  if (clean.operation === 'draft') {
    await gmailFetch('drafts', {
      method: 'POST',
      body: { message },
      fetcher,
    })
    return 'https://mail.google.com/mail/u/0/#drafts'
  }
  const sent = await gmailFetch('messages/send', {
    method: 'POST',
    body: message,
    fetcher,
  })
  return sent?.id
    ? `https://mail.google.com/mail/u/0/#sent/${encodeURIComponent(sent.id)}`
    : 'https://mail.google.com/mail/u/0/#sent'
}
