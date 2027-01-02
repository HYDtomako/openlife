import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tempData = mkdtempSync(join(tmpdir(), 'openlife-connectors-test-'))
process.env.OPENLIFE_DATA = tempData

const { db, get, put, seed, inbox, dataDir } = await import('../lib/store.mjs')
const { readSecrets, getSecret, setSecret, deleteSecret, redactSecrets } = await import('../lib/secrets.mjs')
const { recordSyncSuccess, recordSyncFailure, resetSyncHealth, connectorStatus } = await import('../lib/syncruns.mjs')
const gmail = await import('../lib/gmail.mjs')
const notion = await import('../lib/notion.mjs')
const { manage, propose } = await import('../lib/domain.mjs')
const { createTools } = await import('../lib/tools.mjs')
const { startMonitoring } = await import('../lib/checkins.mjs')
const { prepareCodexHome } = await import('../lib/engines.mjs')

seed('codex')
startMonitoring()

after(() => {
  try {
    db.close()
  } catch {}
  try {
    rmSync(tempData, { recursive: true, force: true })
  } catch {}
})

const jsonResponse = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

test('1. secrets store reads/writes/deletes atomically in dataDir and redacts tokens', () => {
  assert.equal(dataDir, tempData)
  assert.deepEqual(readSecrets(), {})
  setSecret('gmail', { clientId: 'abc', clientSecret: 'GOCSPX-secretvalue12345' })
  assert.equal(existsSync(join(tempData, 'secrets.json')), true)
  const fetched = getSecret('gmail')
  assert.equal(fetched.clientId, 'abc')
  fetched.clientId = 'mutated'
  assert.equal(getSecret('gmail').clientId, 'abc')

  deleteSecret('gmail')
  assert.equal(getSecret('gmail'), undefined)

  const sample =
    'err ntn_1234567890abcdef secret_abcdef1234567890 ya29.a0AfH6SMBx123456 GOCSPX-xyz123456789 ghp_1234567890abcdef Bearer eyJhbGciOiJIUzI1NiJ9.foo'
  const clean = redactSecrets(sample)
  assert.ok(!clean.includes('ntn_123456'))
  assert.ok(!clean.includes('secret_abcdef'))
  assert.ok(!clean.includes('ya29.a0AfH6'))
  assert.ok(!clean.includes('GOCSPX-xyz'))
  assert.ok(!clean.includes('ghp_123456'))
  assert.ok(!clean.includes('eyJhbGciOiJIUzI1NiJ9'))
})

test('2. syncruns tracks connector status, failure streaks, failingSince, and reset', () => {
  assert.equal(connectorStatus('gmail', false).status, 'disconnected')
  assert.equal(connectorStatus('gmail', true).status, 'ready')

  recordSyncSuccess('gmail', 3, 1000)
  const ok1 = connectorStatus('gmail', true)
  assert.equal(ok1.status, 'connected')
  assert.equal(ok1.lastOk, 1000)
  assert.equal(ok1.lastCount, 3)
  assert.equal(ok1.fails, 0)

  recordSyncFailure('gmail', new Error('token ya29.secretvalue12345 failed'), 2000)
  const f1 = connectorStatus('gmail', true)
  assert.equal(f1.status, 'failing')
  assert.equal(f1.fails, 1)
  assert.equal(f1.failingSince, 2000)
  assert.equal(f1.lastOk, 1000)
  assert.ok(!f1.error.includes('ya29.secretvalue'))

  recordSyncFailure('gmail', 'timeout', 3000)
  const f2 = connectorStatus('gmail', true)
  assert.equal(f2.fails, 2)
  assert.equal(f2.failingSince, 2000)
  assert.equal(f2.error, 'timeout')

  recordSyncSuccess('gmail', 1, 4000)
  const ok2 = connectorStatus('gmail', true)
  assert.equal(ok2.status, 'connected')
  assert.equal(ok2.fails, 0)
  assert.equal(ok2.failingSince, 0)
  assert.equal(ok2.error, '')

  resetSyncHealth('gmail')
  assert.equal(connectorStatus('gmail', true).status, 'ready')
})

test('3. Gmail OAuth PKCE flow, MIME helpers, search/read, token refresh, and publish', async () => {
  const rawJson = JSON.stringify({
    installed: {
      client_id: '1234567890-abcdef.apps.googleusercontent.com',
      client_secret: 'GOCSPX-testsecret123456',
    },
  })
  const summary = gmail.saveCredentials({ rawJson })
  assert.equal(summary.configured, true)
  assert.ok(summary.clientIdHint.includes('.apps.googleusercontent.com'))
  assert.ok(!summary.clientIdHint.includes('abcdef'))

  const { authUrl } = gmail.startAuth('http://127.0.0.1:4317/oauth/gmail/callback')
  const parsedUrl = new URL(authUrl)
  assert.equal(parsedUrl.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(parsedUrl.searchParams.get('access_type'), 'offline')
  const state = parsedUrl.searchParams.get('state')
  assert.ok(state)

  // State mismatch fails
  await assert.rejects(
    () => gmail.completeAuth({ code: 'bad', state: 'wrong' }),
    /state 不匹配/,
  )

  // Re-start and complete with mock fetch
  const { authUrl: authUrl2 } = gmail.startAuth('http://127.0.0.1:4317/oauth/gmail/callback')
  const state2 = new URL(authUrl2).searchParams.get('state')
  const oauthCalls = []
  const mockOAuthFetch = async (url, init) => {
    oauthCalls.push({ url, init })
    if (url === 'https://oauth2.googleapis.com/token') {
      return jsonResponse({
        access_token: 'ya29.initial-token',
        refresh_token: '1//refresh-token',
        expires_in: 3600,
      })
    }
    if (url.endsWith('/profile')) {
      return jsonResponse({ emailAddress: 'owner@example.com' })
    }
    return jsonResponse({}, 404)
  }
  const done = await gmail.completeAuth({ code: 'auth-code-123', state: state2 }, mockOAuthFetch)
  assert.equal(done.email, 'owner@example.com')
  assert.equal(gmail.authStatus().status, 'idle')

  // MIME decode / encode / CR-LF rejection
  const plainB64 = Buffer.from('你好，OpenLife！', 'utf8').toString('base64url')
  const htmlB64 = Buffer.from('<p>HTML body</p>', 'utf8').toString('base64url')
  assert.equal(
    gmail.extractEmailBody({
      mimeType: 'multipart/alternative',
      parts: [
        { mimeType: 'text/html', body: { data: htmlB64 } },
        { mimeType: 'text/plain', body: { data: plainB64 } },
      ],
    }),
    '你好，OpenLife！',
  )
  assert.ok(gmail.encodeHeaderValue('测试主题').startsWith('=?UTF-8?B?'))
  assert.throws(
    () => gmail.validateWrite({ operation: 'send', to: 'a@b.com\r\nBcc:evil@c.com', subject: 'hi', body: 'ok' }),
    /不能包含换行符/,
  )
  assert.throws(
    () => gmail.validateWrite({ operation: 'send', to: 'a@b.com', subject: 'hi\nInjected: 1', body: 'ok' }),
    /不能包含换行符/,
  )
  const rawMime = gmail.buildRawMime({
    to: 'friend@example.com',
    subject: '周报',
    body: '内容一切正常',
  })
  const decodedMime = Buffer.from(rawMime, 'base64url').toString('utf8')
  assert.ok(decodedMime.includes('To: friend@example.com'))
  assert.ok(decodedMime.includes('Subject: =?UTF-8?B?'))

  // Force expired token and verify refresh + search + publish
  setSecret('gmail', { ...getSecret('gmail'), expiresAt: 0 })
  const apiCalls = []
  const mockApiFetch = async (url, init) => {
    apiCalls.push({ url, method: init?.method || 'GET', body: init?.body })
    if (url === 'https://oauth2.googleapis.com/token') {
      return jsonResponse({ access_token: 'ya29.refreshed-token', expires_in: 3600 })
    }
    if (url.includes('/messages?')) {
      return jsonResponse({ messages: [{ id: 'msg1' }] })
    }
    if (url.includes('/messages/msg1?format=metadata')) {
      return jsonResponse({
        id: 'msg1',
        threadId: 'th1',
        labelIds: ['INBOX', 'UNREAD'],
        snippet: '请查看本周计划',
        internalDate: '1766990000000',
        payload: {
          headers: [
            { name: 'Subject', value: '项目进度' },
            { name: 'From', value: 'Alice <alice@example.com>' },
            { name: 'To', value: 'owner@example.com' },
            { name: 'Date', value: 'Mon, 29 Dec 2026 10:00:00 +0800' },
          ],
        },
      })
    }
    if (url.endsWith('/messages/send')) {
      return jsonResponse({ id: 'sent-99' })
    }
    if (url.endsWith('/drafts')) {
      return jsonResponse({ id: 'draft-1' })
    }
    return jsonResponse({}, 404)
  }

  const found = await gmail.searchMessages('项目', { fetcher: mockApiFetch })
  assert.equal(found.items.length, 1)
  assert.equal(found.items[0].subject, '项目进度')
  assert.equal(found.items[0].unread, true)
  assert.equal(found.untrusted, true)

  const sentUrl = await gmail.publish(
    { operation: 'send', to: 'alice@example.com', subject: '回复进度', body: '已收到，今天处理。' },
    { fetcher: mockApiFetch },
  )
  assert.ok(sentUrl.includes('sent-99'))

  const draftUrl = await gmail.publish(
    { operation: 'draft', subject: '草稿标题', body: '待补充正文' },
    { fetcher: mockApiFetch },
  )
  assert.ok(draftUrl.includes('#drafts'))
  assert.ok(apiCalls.some((c) => c.url === 'https://oauth2.googleapis.com/token'))

  gmail.disconnect()
  assert.equal(gmail.credentialsSummary().configured, true)
  gmail.clearCredentials()
  assert.equal(gmail.credentialsSummary().configured, false)
})

test('4. Notion token connect, Markdown conversion, read/query, and publish', async () => {
  const PAGE_ID = '12345678-1234-1234-1234-1234567890ab'
  const DB_ID = 'abcdef12-1234-1234-1234-1234567890ab'

  const blocks = notion.markdownToBlocks('# 标题\n- 条目A\n- [x] 完成\n> 引用\n```\nconst x = 1\n```\n正文')
  assert.equal(blocks[0].type, 'heading_1')
  assert.equal(blocks[1].type, 'bulleted_list_item')
  assert.equal(blocks[2].type, 'to_do')
  assert.equal(blocks[2].to_do.checked, true)
  assert.equal(blocks[3].type, 'quote')
  assert.equal(blocks[4].type, 'code')
  assert.equal(blocks[5].type, 'paragraph')

  const md = notion.blocksToMarkdown(blocks)
  assert.ok(md.includes('# 标题'))
  assert.ok(md.includes('- [x] 完成'))
  assert.ok(md.includes('const x = 1'))

  const calls = []
  const mockNotion = async (url, init) => {
    calls.push({ url, method: init?.method || 'GET', body: init?.body ? JSON.parse(init.body) : null })
    if (url.endsWith('/users/me')) {
      return jsonResponse({ id: 'bot-1', name: 'OpenLife Bot', bot: { workspace_name: '我的工作区' } })
    }
    if (url.endsWith('/search')) {
      return jsonResponse({
        results: [
          {
            id: PAGE_ID,
            object: 'page',
            url: 'https://www.notion.so/page1',
            last_edited_time: '2026-12-29T03:00:00.000Z',
            parent: { type: 'workspace' },
            properties: { Name: { type: 'title', title: [{ plain_text: '产品规划' }] } },
          },
        ],
      })
    }
    if (url.endsWith('/pages/' + PAGE_ID)) {
      return jsonResponse({
        id: PAGE_ID,
        url: 'https://www.notion.so/page1',
        last_edited_time: '2026-12-29T03:00:00.000Z',
        properties: {
          Name: { type: 'title', title: [{ plain_text: '产品规划' }] },
          Status: { type: 'status', status: { name: '进行中' } },
        },
      })
    }
    if (url.includes(`/blocks/${PAGE_ID}/children`) && (init?.method || 'GET') === 'GET') {
      return jsonResponse({
        results: [
          { id: 'b1', type: 'paragraph', has_children: false, paragraph: { rich_text: [{ plain_text: '第一段' }] } },
        ],
      })
    }
    if (url.includes(`/blocks/${PAGE_ID}/children`) && init?.method === 'PATCH') {
      return jsonResponse({ results: [] })
    }
    if (url.endsWith('/databases/' + DB_ID)) {
      return jsonResponse({
        id: DB_ID,
        title: [{ plain_text: '任务库' }],
        url: 'https://www.notion.so/db1',
        properties: {
          任务名: { type: 'title' },
          状态: { type: 'select' },
        },
      })
    }
    if (url.endsWith(`/databases/${DB_ID}/query`)) {
      return jsonResponse({
        has_more: false,
        results: [
          {
            id: PAGE_ID,
            url: 'https://www.notion.so/task1',
            last_edited_time: '2026-12-29T02:00:00.000Z',
            properties: { 任务名: { type: 'title', title: [{ plain_text: '接回 Notion' }] } },
          },
        ],
      })
    }
    if (url.endsWith('/pages') && init?.method === 'POST') {
      return jsonResponse({ id: 'new-page', url: 'https://www.notion.so/new-page' })
    }
    if (url.endsWith('/comments') && init?.method === 'POST') {
      return jsonResponse({ id: 'comment-1' })
    }
    return jsonResponse({}, 404)
  }

  const info = await notion.connect('ntn_testtoken1234567890', mockNotion)
  assert.equal(info.workspaceName, '我的工作区')

  const sr = await notion.search('规划', { fetcher: mockNotion })
  assert.equal(sr.items[0].title, '产品规划')
  assert.equal(sr.untrusted, true)

  const page = await notion.readPage(PAGE_ID, { fetcher: mockNotion })
  assert.equal(page.markdown, '第一段')
  assert.equal(page.properties.Status, '进行中')

  const dbRes = await notion.queryDatabase(DB_ID, { fetcher: mockNotion })
  assert.equal(dbRes.items[0].title, '接回 Notion')

  const createdUrl = await notion.publish(
    { operation: 'create_page', parentType: 'database', parentId: DB_ID, title: '新任务', body: '详情内容' },
    { fetcher: mockNotion },
  )
  assert.equal(createdUrl, 'https://www.notion.so/new-page')
  const createCall = calls.find((c) => c.url.endsWith('/pages') && c.method === 'POST')
  assert.ok(createCall.body.properties['任务名'], 'should detect database title property key dynamically')

  await notion.publish({ operation: 'append', pageId: PAGE_ID, body: '追加一行' }, { fetcher: mockNotion })
  await notion.publish({ operation: 'comment', pageId: PAGE_ID, body: '看起来不错' }, { fetcher: mockNotion })

  assert.throws(() => notion.validateWrite({ operation: 'append', pageId: 'bad-id', body: 'x' }), /格式无效/)
  notion.disconnect()
})

test('5. Connector tools enforce bot permissions, read-only modes, and approval gates', async () => {
  const PAGE_ID = '12345678-1234-1234-1234-1234567890ab'
  const botNoPerms = manage('bot', {
    name: '纯写作助手',
    role: '协助润色文章',
    engine: 'codex',
    github: false,
    gmail: false,
    notion: false,
  })
  const botWithPerms = manage('bot', {
    name: '全能助理',
    role: '协助处理邮件和文档',
    engine: 'codex',
    github: true,
    gmail: true,
    notion: true,
  })

  put('settings', {
    ...get('settings', 'main'),
    github: 'octocat',
    gmail: { email: 'owner@example.com', watch: true },
    notion: { botId: 'bot-1', workspaceName: '我的工作区', watch: true },
  })

  const makeCard = (botId, extra = {}) =>
    put('cards', {
      bot: botId,
      request: 'test',
      title: 'test',
      type: 'result',
      state: 'running',
      trigger: 'owner',
      route: [botId],
      ...extra,
    })

  const ac = new AbortController()
  const tNo = createTools(botNoPerms, makeCard(botNoPerms.id), ac.signal)
  const noNames = tNo.definitions.map((d) => d.name)
  assert.ok(!noNames.includes('openlife_github'))
  assert.ok(!noNames.includes('openlife_gmail'))
  assert.ok(!noNames.includes('openlife_notion'))

  // Read-only report mode keeps the fixed role menu for prefix cache, but server strictly blocks propose_*
  const parentCard = makeCard(botWithPerms.id)
  const tReport = createTools(
    botWithPerms,
    makeCard(botWithPerms.id, { trigger: 'handoff', reportTo: parentCard.id, readOnly: true }),
    ac.signal,
  )
  assert.ok(tReport.definitions.find((d) => d.name === 'openlife_gmail').inputSchema.properties.op.enum.includes('propose_send'))
  assert.ok(tReport.definitions.find((d) => d.name === 'openlife_notion').inputSchema.properties.op.enum.includes('propose_write'))
  assert.ok(tReport.definitions.find((d) => d.name === 'openlife_github').inputSchema.properties.op.enum.includes('propose_write'))
  await assert.rejects(
    () =>
      tReport.call('openlife_gmail', {
        op: 'propose_send',
        operation: 'send',
        to: 'alice@example.com',
        subject: '禁止发送',
        body: '只读调查',
      }),
    /当前轮次无权生成/,
  )
  await assert.rejects(
    () =>
      tReport.call('openlife_notion', {
        op: 'propose_write',
        operation: 'comment',
        pageId: '11111111-1111-1111-1111-111111111111',
        body: '只读调查',
      }),
    /当前轮次无权生成/,
  )
  await assert.rejects(
    () =>
      tReport.call('openlife_github', {
        op: 'propose_write',
        operation: 'comment',
        repo: 'owner/repo',
        number: 1,
        body: '只读调查',
      }),
    /当前轮次无权生成/,
  )
  assert.equal(tReport.cards.length, 0)

  // Schedule mode without perms still omits connectors
  const tNoSched = createTools(botNoPerms, makeCard(botNoPerms.id, { trigger: 'schedule' }), ac.signal)
  const noSchedNames = tNoSched.definitions.map((d) => d.name)
  assert.ok(!noSchedNames.includes('openlife_github'))
  assert.ok(!noSchedNames.includes('openlife_gmail'))
  assert.ok(!noSchedNames.includes('openlife_notion'))

  // Schedule mode on permitted bot exposes propose_* and strictly stages Gate cards (never auto-sends)
  const tSched = createTools(botWithPerms, makeCard(botWithPerms.id, { trigger: 'schedule' }), ac.signal)
  assert.ok(tSched.definitions.find((d) => d.name === 'openlife_gmail').inputSchema.properties.op.enum.includes('propose_send'))
  assert.ok(tSched.definitions.find((d) => d.name === 'openlife_notion').inputSchema.properties.op.enum.includes('propose_write'))
  assert.ok(tSched.definitions.find((d) => d.name === 'openlife_github').inputSchema.properties.op.enum.includes('propose_write'))

  const schedMail = await tSched.call('openlife_gmail', {
    op: 'propose_send',
    operation: 'send',
    to: 'bob@example.com',
    subject: '定时草稿',
    body: '需审批后发送',
  })
  assert.equal(schedMail.staged, true)
  assert.equal(tSched.proposal.type, 'gmail')
  assert.equal(tSched.directOps.length, 0)

  const tSchedNotion = createTools(botWithPerms, makeCard(botWithPerms.id, { trigger: 'schedule' }), ac.signal)
  const schedNotion = await tSchedNotion.call('openlife_notion', {
    op: 'propose_write',
    operation: 'append',
    pageId: PAGE_ID,
    body: '定时追加需审批',
  })
  assert.equal(schedNotion.staged, true)
  assert.equal(tSchedNotion.proposal.type, 'notion')
  assert.equal(tSchedNotion.directOps.length, 0)

  const tSchedGh = createTools(botWithPerms, makeCard(botWithPerms.id, { trigger: 'schedule' }), ac.signal)
  const schedGh = await tSchedGh.call('openlife_github', {
    op: 'propose_write',
    operation: 'comment',
    repo: 'octocat/demo',
    number: 1,
    body: '定时评论需审批',
  })
  assert.equal(schedGh.staged, true)
  assert.equal(tSchedGh.proposal.type, 'github')
  assert.equal(tSchedGh.directOps.length, 0)

  // Owner mode stages approval cards (never executes writes directly)
  const tOwnerMail = createTools(botWithPerms, makeCard(botWithPerms.id), ac.signal)
  const stagedMail = await tOwnerMail.call('openlife_gmail', {
    op: 'propose_send',
    operation: 'send',
    to: 'alice@example.com',
    subject: '你好',
    body: '测试邮件正文',
  })
  assert.equal(stagedMail.staged, true)
  assert.equal(tOwnerMail.proposal.type, 'gmail')
  assert.equal(tOwnerMail.proposal.action.account, 'owner@example.com')

  const tOwnerNotion = createTools(botWithPerms, makeCard(botWithPerms.id), ac.signal)
  const stagedNotion = await tOwnerNotion.call('openlife_notion', {
    op: 'propose_write',
    operation: 'append',
    pageId: PAGE_ID,
    body: '追加会议纪要',
  })
  assert.equal(stagedNotion.staged, true)
  assert.equal(tOwnerNotion.proposal.type, 'notion')
  assert.equal(tOwnerNotion.proposal.action.workspace, 'bot-1')

  // Disconnected connector rejects propose()
  put('settings', { ...get('settings', 'main'), gmail: null, notion: null })
  assert.throws(() => propose('gmail', { operation: 'send', to: 'a@b.com', subject: 's', body: 'b' }), /Gmail/)
  assert.throws(() => propose('notion', { operation: 'append', pageId: PAGE_ID, body: 'b' }), /Notion/)
})

test('6. checkins routes gmail and notion source cards and revokes on permission removal', () => {
  const bot = manage('bot', {
    name: '消息助手',
    role: '处理消息',
    engine: 'codex',
    gmail: true,
    notion: true,
    proactive: true,
  })
  put('settings', {
    ...get('settings', 'main'),
    gmail: { email: 'user@example.com', watch: true },
    notion: { botId: 'nbot-1', workspaceName: 'WS', watch: true },
  })

  const mailCard = put('cards', {
    id: 'gmail/user@example.com/m1',
    type: 'source',
    sourceKind: 'gmail',
    bot: bot.id,
    state: 'open',
    title: '重要邮件',
    body: '摘要',
    sourceTime: 1766990100000,
  })
  const notionCard = put('cards', {
    id: 'notion/nbot-1/p1',
    type: 'source',
    sourceKind: 'notion',
    bot: bot.id,
    state: 'open',
    title: '更新页面',
    body: '内容',
    sourceTime: '2026-12-29T03:10:00.000Z',
  })

  const events = db
    .prepare('SELECT bot, kind, ref, status FROM openlife_inbox WHERE bot=?')
    .all(bot.id)
  assert.ok(events.some((e) => e.kind === 'gmail' && e.ref === mailCard.id && e.status === 'pending'))
  assert.ok(events.some((e) => e.kind === 'notion' && e.ref === notionCard.id && e.status === 'pending'))

  // Removing gmail permission revokes only gmail event
  manage('bot', { ...bot, gmail: false })
  const afterPerm = db
    .prepare('SELECT kind, status FROM openlife_inbox WHERE bot=?')
    .all(bot.id)
  assert.equal(afterPerm.find((e) => e.kind === 'gmail')?.status, 'cancelled')
  assert.equal(afterPerm.find((e) => e.kind === 'notion')?.status, 'pending')

  // Disconnecting notion revokes notion event
  put('settings', { ...get('settings', 'main'), notion: null })
  const afterDisconnect = db
    .prepare('SELECT kind, status FROM openlife_inbox WHERE bot=?')
    .all(bot.id)
  assert.equal(afterDisconnect.find((e) => e.kind === 'notion')?.status, 'cancelled')
  assert.ok(inbox)
})

test('7. prepareCodexHome strips external mcp_servers tables and forces apps = false', () => {
  const src = join(tempData, 'codex-src-isolate')
  const dst = join(tempData, 'codex-dst-isolate')
  mkdirSync(src, { recursive: true })
  writeFileSync(join(src, 'auth.json'), '{}', 'utf8')
  writeFileSync(
    join(src, 'config.toml'),
    [
      'model = "gpt-5"',
      'notify = ["x"]',
      'mcp_servers.inline.url = "http://127.0.0.1:8888"',
      '[mcp_servers.notion]',
      'url = "https://mcp.notion.com/mcp"',
      '[mcp_servers.gmail.env]',
      'TOKEN = "abc"',
      '[features]',
      'apps = true',
      'other_flag = true',
      '[model_providers.myapi]',
      'base_url = "https://example.invalid"',
    ].join('\n'),
    'utf8',
  )
  prepareCodexHome({ sourceHome: src, targetHome: dst })
  const cfg = readFileSync(join(dst, 'config.toml'), 'utf8')
  assert.ok(!cfg.includes('notify ='))
  assert.ok(!cfg.includes('mcp_servers'))
  assert.ok(!cfg.includes('mcp.notion.com'))
  assert.ok(!cfg.includes('apps = true'))
  assert.ok(cfg.includes('apps = false'))
  assert.ok(cfg.includes('other_flag = true'))
  assert.ok(cfg.includes('[model_providers.myapi]'))

  // Hybrid mode (inheritEngineTools: true) preserves external mcp_servers and apps while still stripping notify hook
  const dstHybrid = join(tempData, 'codex-dst-hybrid')
  prepareCodexHome({ sourceHome: src, targetHome: dstHybrid, inheritEngineTools: true })
  const hybridCfg = readFileSync(join(dstHybrid, 'config.toml'), 'utf8')
  assert.ok(!hybridCfg.includes('notify ='))
  assert.ok(hybridCfg.includes('[mcp_servers.notion]'))
  assert.ok(hybridCfg.includes('apps = true'))
  assert.ok(hybridCfg.includes('[model_providers.myapi]'))

  // settings.inheritEngineTools defaults to true and persists false/true cleanly
  assert.equal(get('settings', 'main').inheritEngineTools ?? true, true)
  const off = manage('settings', { inheritEngineTools: false })
  assert.equal(off.inheritEngineTools, false)
  const on = manage('settings', { inheritEngineTools: true })
  assert.equal(on.inheritEngineTools, true)
})
