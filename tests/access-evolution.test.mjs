import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const tempData = mkdtempSync(join(tmpdir(), 'openlife-access-evo-test-'))
const tempStage = join(tempData, 'stage')
mkdirSync(tempStage, { recursive: true })

// Seed a standalone user extension inside OPENLIFE_DATA/extensions/demo_ext/
const extDir = join(tempData, 'extensions', 'demo_ext')
mkdirSync(extDir, { recursive: true })
writeFileSync(
  join(extDir, 'manifest.json'),
  JSON.stringify(
    {
      id: 'demo_ext',
      title: '演示数据源',
      route: 'ext/demo_ext',
      bot: 'assistant',
      icon: 'star',
      pin: false,
      syncIntervalMinutes: 30,
      secrets: [{ key: 'apiKey', label: 'API Key', kind: 'password', secret: true }],
    },
    null,
    2,
  ),
  'utf8',
)
writeFileSync(
  join(extDir, 'backend.mjs'),
  `import { createHash } from 'node:crypto'
const KIND = 'ext_demo_items'
export function setup(ctx) {
  ctx.store.migrate('demo_ext.v1', () => {})
}
export const actions = {
  save(input = {}, ctx) {
    const title = String(input.title || '').trim()
    const hash = createHash('sha256').update(title).digest('hex').slice(0, 8)
    return ctx.store.put(KIND, { title, hash })
  },
  async publishRemote(input = {}, ctx) {
    return 'pushed:' + String(input.title || '')
  },
}
export function view(ctx) {
  return { items: ctx.store.all(KIND) }
}
export async function sync(ctx) {
  return 0
}
export const agent = {
  bot: 'assistant',
  title: '演示数据源',
  route: 'ext/demo_ext',
  watchKinds: [KIND],
  directActions: ['save'],
  context(ctx) {
    return { count: ctx.store.all(KIND).length }
  },
  actions: {
    save: '保存一条记录 { title }',
    publishRemote: '异步发布到外部服务（需审批）',
  },
}
`,
  'utf8',
)
writeFileSync(
  join(extDir, 'page.jsx'),
  `import { useApp } from 'openlife/ui'
export default function DemoPage() {
  const { state } = useApp()
  return <div>{state?.features?.demo_ext?.items?.length || 0}</div>
}
`,
  'utf8',
)
writeFileSync(join(extDir, 'page.css'), `.demo-ext { padding: 8px; }\n`, 'utf8')

process.env.OPENLIFE_DATA = tempData
process.env.OPENLIFE_STAGE = tempStage

const {
  dataDir,
  site,
  namePattern,
  isExtensionFile,
  isExtensionUiFile,
  editable,
  target,
} = await import('../lib/deployment.mjs')
const { validateBackend } = await import('../lib/trial.mjs')
const { createWorkspace, inspectWorkspace } = await import('../lib/git.mjs')
const { all, get, put, db, seed } = await import('../lib/store.mjs')
const { loadFeatures, isAsyncExtensionAction } = await import('../lib/features.mjs')
const { propose, manage } = await import('../lib/domain.mjs')
const { createTools } = await import('../lib/tools.mjs')
const { promptFor, recover } = await import('../lib/agent.mjs')
const { startMonitoring, reviewTick } = await import('../lib/checkins.mjs')
const { memoryPromptBundle } = await import('../lib/memory.mjs')

seed()
await loadFeatures()
startMonitoring()

function makeCard(botId, extra = {}) {
  return put('cards', {
    bot: botId,
    state: 'running',
    trigger: 'owner',
    request: '测试请求',
    route: [botId],
    files: [],
    photo: '',
    title: '测试任务',
    type: 'result',
    body: '',
    ...extra,
  })
}

test('1. deployment.mjs: isExtensionFile, editable, namePattern(.js), and target() site vs trial path resolution', () => {
  // Valid extension files
  for (const file of [
    'extensions/demo_ext/manifest.json',
    'extensions/demo_ext/backend.mjs',
    'extensions/demo_ext/page.jsx',
    'extensions/demo_ext/page.css',
    'extensions/rss-2/page.jsx',
  ]) {
    assert.equal(isExtensionFile(file), true, `should recognize extension file: ${file}`)
    assert.equal(editable(file), true, `extension file should be editable: ${file}`)
  }

  assert.equal(isExtensionUiFile('extensions/demo_ext/page.jsx'), true)
  assert.equal(isExtensionUiFile('extensions/demo_ext/page.css'), true)
  assert.equal(isExtensionUiFile('extensions/demo_ext/backend.mjs'), false)
  assert.equal(isExtensionUiFile('extensions/demo_ext/manifest.json'), false)

  // Invalid extension files rejected
  for (const bad of [
    'extensions/BadUpper/page.jsx',
    'extensions/1starts-digit/page.jsx',
    'extensions/demo_ext/dist/page.js',
    'extensions/demo_ext/other.js',
    'extensions/../lib/agent.mjs',
    'extensions/con/page.jsx',
    'extensions/nul/manifest.json',
  ]) {
    assert.equal(isExtensionFile(bad), false, `should reject invalid extension path: ${bad}`)
    assert.equal(editable(bad), false, `should not be editable: ${bad}`)
  }

  // namePattern allows web/*.js (e.g. web/host.js)
  assert.equal(namePattern.test('host.js'), true)
  assert.equal(editable('host.js'), true)
  assert.equal(target('host.js'), join(site, 'web', 'host.js'))

  // Real site target resolves extension files into dataDir/extensions/...
  assert.equal(
    resolve(target('extensions/demo_ext/page.jsx')),
    resolve(join(dataDir, 'extensions/demo_ext/page.jsx')),
  )
  assert.equal(
    resolve(target('extensions/demo_ext/backend.mjs', site)),
    resolve(join(dataDir, 'extensions/demo_ext/backend.mjs')),
  )

  // Isolated trial base resolves extension files into <base>/data/extensions/...
  const trialBase = join(tempData, 'trial-sandbox-1')
  assert.equal(
    resolve(target('extensions/demo_ext/backend.mjs', trialBase)),
    resolve(join(trialBase, 'data', 'extensions/demo_ext/backend.mjs')),
  )
})

test('2. trial.mjs validateBackend accepts extension backend.mjs with Node builtins and rejects relative imports or bad manifest', async () => {
  await validateBackend({
    'extensions/demo_ext/manifest.json': JSON.stringify({
      id: 'demo_ext',
      title: '演示扩展',
      bot: 'assistant',
    }),
    'extensions/demo_ext/backend.mjs': `import { createHash } from 'node:crypto'
export function setup(ctx) { ctx.store.migrate('demo.v1', () => {}) }
export const actions = { ping(input, ctx) { return createHash('sha256').update('ok').digest('hex') } }
`,
  })

  // Relative import inside extension backend.mjs must fail cleanly
  await assert.rejects(
    validateBackend({
      'extensions/demo_ext/backend.mjs': `import { put } from '../../lib/store.mjs'\nexport const x = put\n`,
    }),
    /禁止相对路径导入/,
  )

  // Mismatched manifest id rejected
  await assert.rejects(
    validateBackend({
      'extensions/demo_ext/manifest.json': JSON.stringify({
        id: 'other_id',
        title: '错误 ID',
        bot: 'assistant',
      }),
    }),
    /id 与目录名/,
  )
})

test('3. git.mjs createWorkspace mirrors dataDir/extensions and inspectWorkspace tracks add/modify/delete & surface', () => {
  const baseFiles = {
    'extensions/demo_ext/manifest.json': readFileSync(join(extDir, 'manifest.json'), 'utf8'),
    'extensions/demo_ext/backend.mjs': readFileSync(join(extDir, 'backend.mjs'), 'utf8'),
    'extensions/demo_ext/page.jsx': readFileSync(join(extDir, 'page.jsx'), 'utf8'),
    'extensions/demo_ext/page.css': readFileSync(join(extDir, 'page.css'), 'utf8'),
  }
  const ws = createWorkspace(baseFiles, { dir: tempStage, rootDir: tempData })
  try {
    assert.ok(existsSync(join(ws.dir, 'extensions', 'demo_ext', 'page.jsx')))

    // Modify existing extension page, add new extension manifest+page, delete css
    writeFileSync(
      join(ws.dir, 'extensions', 'demo_ext', 'page.jsx'),
      `import { useApp } from 'openlife/ui'\nexport default function DemoPage() { return <div>Updated</div> }\n`,
      'utf8',
    )
    rmSync(join(ws.dir, 'extensions', 'demo_ext', 'page.css'))
    mkdirSync(join(ws.dir, 'extensions', 'rss_feed'), { recursive: true })
    writeFileSync(
      join(ws.dir, 'extensions', 'rss_feed', 'manifest.json'),
      JSON.stringify({ id: 'rss_feed', title: 'RSS', bot: 'assistant' }),
      'utf8',
    )

    const inspected = inspectWorkspace(ws, baseFiles, { surface: 'full' })
    const byFile = Object.fromEntries(inspected.diffs.map((d) => [d.file, d.status]))
    assert.equal(byFile['extensions/demo_ext/page.jsx'], 'modified')
    assert.equal(byFile['extensions/demo_ext/page.css'], 'deleted')
    assert.equal(byFile['extensions/rss_feed/manifest.json'], 'added')

    // backendOnly rejects extension page.jsx edits
    assert.throws(
      () => inspectWorkspace(ws, baseFiles, { surface: 'data' }),
      /本次仅限后端，不能改变界面/,
    )
  } finally {
    ws.cleanup()
  }
})

test('4. openlife_access stages type="access" card with afterTask in owner/delegated modes and is blocked in read-only modes', async () => {
  const assistant = get('bots', 'assistant')
  const ac = new AbortController()

  // domain.propose('access') validation
  const validProp = propose('access', {
    targetType: 'extension',
    targetId: 'demo_ext',
    steps: ['打开开发者后台 https://example.com/keys', '复制 API Key'],
    fields: [{ key: 'apiKey', label: 'API Key', placeholder: 'sk-...', secret: true }],
  })
  assert.equal(validProp.targetType, 'extension')
  assert.equal(validProp.targetId, 'demo_ext')
  assert.equal(validProp.fields[0].kind, 'password')
  assert.equal(validProp.fields[0].secret, true)

  assert.throws(
    () => propose('access', { targetType: 'extension', targetId: 'INVALID_ID', steps: [], fields: [] }),
    /扩展标识格式无效/,
  )
  assert.throws(
    () =>
      propose('access', {
        targetType: 'extension',
        targetId: 'demo_ext',
        fields: [
          { key: 'dup', label: 'A' },
          { key: 'dup', label: 'B' },
        ],
      }),
    /重复/,
  )

  // Owner mode: stages access card with afterTask
  const ownerCard = makeCard('assistant')
  const ownerTools = createTools(assistant, ownerCard, ac.signal)
  assert.ok(ownerTools.definitions.some((d) => d.name === 'openlife_access'))
  const staged = await ownerTools.call('openlife_access', {
    op: 'request',
    targetType: 'extension',
    targetId: 'demo_ext',
    title: '配置演示数据源 API Key',
    body: '保存后我会立刻测试连接并同步最新数据。',
    steps: ['访问控制台创建 API Key', '在下方输入框中粘贴并点击安全保存'],
    fields: [{ key: 'apiKey', label: 'API Key', secret: true, kind: 'password' }],
    afterTask: '测试 demo_ext 连接并汇报结果',
  })
  assert.equal(staged.staged, true)
  assert.equal(staged.type, 'access')
  assert.equal(ownerTools.proposal.type, 'access')
  assert.equal(ownerTools.proposal.action.targetType, 'extension')
  assert.equal(ownerTools.proposal.action.targetId, 'demo_ext')
  assert.deepEqual(ownerTools.proposal.after, {
    bot: 'assistant',
    self: true,
    task: '测试 demo_ext 连接并汇报结果',
  })

  // Delegated mode: allowed
  const delegatedCard = makeCard('assistant', { trigger: 'handoff', delegated: true })
  const delegatedTools = createTools(assistant, delegatedCard, ac.signal)
  assert.ok(delegatedTools.definitions.some((d) => d.name === 'openlife_access'))

  // Schedule mode: openlife_access IS allowed, and strictly stages a Gate approval card (never writes secrets directly)
  const schedCard = makeCard('assistant', { trigger: 'schedule' })
  const schedTools = createTools(assistant, schedCard, ac.signal)
  assert.ok(schedTools.definitions.some((d) => d.name === 'openlife_access'))
  const schedAccess = await schedTools.call('openlife_access', {
    op: 'request',
    targetType: 'extension',
    targetId: 'demo_ext',
    title: '定时任务检测到缺少密钥',
    body: '请安全配置 API Key。',
    fields: [{ key: 'apiKey', label: 'API Key', secret: true, kind: 'password' }],
  })
  assert.equal(schedAccess.staged, true)
  assert.equal(schedAccess.type, 'access')
  assert.equal(schedTools.proposal.type, 'access')
  assert.equal(schedTools.directOps.length, 0)

  // Report (readOnly:true) and prework modes keep fixed menu for prefix cache, but server strictly rejects calls
  for (const extra of [
    { trigger: 'handoff', reportTo: ownerCard.id, readOnly: true },
    { trigger: 'review', prework: true },
  ]) {
    const roCard = makeCard('assistant', extra)
    const roTools = createTools(assistant, roCard, ac.signal)
    assert.equal(
      roTools.definitions.some((d) => d.name === 'openlife_access'),
      true,
      `openlife_access stays in fixed menu in ${roTools.mode} mode to preserve prefix cache`,
    )
    await assert.rejects(
      () =>
        roTools.call('openlife_access', {
          op: 'request',
          targetType: 'notion',
          title: '禁止在只读模式请求授权',
        }),
      /无权执行操作|安全授权卡片/,
    )
    assert.equal(roTools.cards.length, 0)
  }

  // promptFor mentions openlife_access and forbids pasting secrets in chat
  const mem = memoryPromptBundle('assistant')
  const prompt = promptFor(ownerCard, assistant, [], { mem, injectMem: true })
  assert.ok(prompt.includes('openlife_access'), 'promptFor should document openlife_access')
  assert.ok(prompt.includes('绝对不要让用户在聊天中直接粘贴密钥'))
})

test('5. openlife_feature(invoke) stages type="ext_action" Gate card for async extension actions and recover() handles ext_action sending state', async () => {
  const assistant = get('bots', 'assistant')
  const ac = new AbortController()
  assert.equal(isAsyncExtensionAction('demo_ext', 'publishRemote'), true)
  assert.equal(isAsyncExtensionAction('demo_ext', 'save'), false)

  const card = makeCard('assistant')
  const tools = createTools(assistant, card, ac.signal)

  // Sync direct action executes immediately
  const direct = await tools.call('openlife_feature', {
    op: 'invoke',
    module: 'demo_ext',
    action: 'save',
    input: { title: '本地记录' },
  })
  assert.equal(direct.ok, true)
  assert.equal(direct.direct, true)

  // Async action MUST stage type="ext_action" Gate approval card (never execute directly)
  const gated = await tools.call('openlife_feature', {
    op: 'invoke',
    module: 'demo_ext',
    action: 'publishRemote',
    title: '同步到远端服务',
    body: '确认后向外部 API 发送数据',
    input: { title: '需要审批的外部写入' },
  })
  assert.equal(gated.staged, true)
  assert.equal(gated.type, 'ext_action')
  assert.equal(tools.proposal.type, 'ext_action')
  assert.equal(tools.proposal.action.module, 'demo_ext')
  assert.equal(tools.proposal.action.action, 'publishRemote')

  // recover() marks interrupted ext_action sending card as uncertain with extension name
  // Clear prior running/queued test cards so recover() does not spawn pump() on dummy cards
  for (const c of all('cards')) {
    if (['queued', 'running'].includes(c.state)) put('cards', { ...c, state: 'done' })
  }
  const sendingCard = put('cards', {
    bot: 'assistant',
    type: 'ext_action',
    state: 'sending',
    title: '中断的扩展写入',
    body: '',
    action: { module: 'demo_ext', action: 'publishRemote', input: {} },
  })
  recover()
  const recovered = get('cards', sendingCard.id)
  assert.equal(recovered.state, 'uncertain')
  assert.ok(recovered.result.includes('demo_ext'))
})

test('6. checkins routes ext:* source cards into proactive inbox and reviewTick', () => {
  // Disable quiet hours so reviewTick processes immediately
  manage('settings', { shared: '', notify: true, proactive: true, quietStart: 6, quietEnd: 6 })
  const assistant = get('bots', 'assistant')
  // Ensure no active cards block reviewTick
  for (const c of all('cards')) {
    if (c.bot === assistant.id && ['queued', 'running', 'sending'].includes(c.state)) {
      put('cards', { ...c, state: 'done' })
    }
  }
  put('reviews', { id: 'review/' + assistant.id, checked: 0, autoCount: 0, lastAutoAt: 0 })

  const now = Date.now()
  const srcCard = put('cards', {
    id: 'ext/demo_ext/item-1',
    type: 'source',
    sourceKind: 'ext:demo_ext',
    sourceTime: now,
    bot: assistant.id,
    state: 'open',
    title: '新扩展同步条目',
    origin: '演示数据源',
    body: '有一条来自自定义扩展的新更新',
    url: 'https://example.com/item-1',
  })

  const inboxRows = db
    .prepare("SELECT * FROM openlife_inbox WHERE bot = ? AND kind = 'ext:demo_ext' AND ref = ?")
    .all(assistant.id, srcCard.id)
  assert.equal(inboxRows.length, 1, 'ext:* source card mutation should post to openlife_inbox')

  const queued = []
  const fakeEnqueue = (payload) => {
    const c = put('cards', { ...payload, state: 'queued', type: 'result', body: '', title: '复查' })
    queued.push(c)
    return c
  }

  reviewTick(fakeEnqueue, now + 10_000, true)
  const extReview = queued.find((c) => c.review?.event === 'ext:demo_ext')
  assert.ok(extReview, 'reviewTick should validate and queue ext:* source card review')
  assert.ok(extReview.request.includes('演示数据源'), 'review reason should label extension title')
})

test('7. evolution.mjs preview() inlines candidate extension JS/CSS and populates __OPENLIFE_PREVIEW_EXTS__', async () => {
  const { prepareChange, preview, sources } = await import('../lib/evolution.mjs')
  // Build a minimal real-web-based sources snapshot with our extension included
  const { readdirSync } = await import('node:fs')
  const realWebDir = join(process.cwd(), 'web')
  const base = {}
  for (const f of readdirSync(realWebDir)) {
    if (namePattern.test(f)) base[f] = readFileSync(join(realWebDir, f), 'utf8')
  }
  base['extensions/demo_ext/manifest.json'] = readFileSync(join(extDir, 'manifest.json'), 'utf8')
  base['extensions/demo_ext/page.jsx'] = readFileSync(join(extDir, 'page.jsx'), 'utf8')
  base['extensions/demo_ext/page.css'] = readFileSync(join(extDir, 'page.css'), 'utf8')

  const action = await prepareChange(
    [
      {
        file: 'extensions/demo_ext/page.jsx',
        find: 'return <div>{state?.features?.demo_ext?.items?.length || 0}</div>',
        replace: 'return <div className="demo-ext-preview">PreviewOK</div>',
      },
    ],
    base,
  )
  assert.equal(action.backend, false)
  assert.equal(action.frontend, true)

  // Copy real web files into tempStage/web so evolution.mjs candidate()/sources() matches base
  mkdirSync(join(tempStage, 'web'), { recursive: true })
  for (const [k, v] of Object.entries(base)) {
    if (namePattern.test(k)) writeFileSync(join(tempStage, 'web', k), v, 'utf8')
  }
  // Recompute action against live sources() from tempStage + tempData
  const live = sources(true)
  const liveAction = await prepareChange(
    [
      {
        file: 'extensions/demo_ext/page.jsx',
        find: 'return <div>{state?.features?.demo_ext?.items?.length || 0}</div>',
        replace: 'return <div className="demo-ext-preview">PreviewOK</div>',
      },
    ],
    live,
  )
  put('cards', {
    id: 'ext-preview-card-1',
    type: 'app_edit',
    state: 'open',
    title: '预览扩展页面改动',
    body: '说明',
    bot: 'assistant',
    action: liveAction,
  })

  let statusCode = 0
  let html = ''
  const res = {
    writeHead(code) {
      statusCode = code
    },
    end(body) {
      html = String(body || '')
    },
  }
  await preview(liveAction.key, res, {
    bots: all('bots'),
    cards: [],
    jobs: [],
    goals: [],
    conversations: {},
    features: {},
    featureMeta: [],
    extensions: [],
    settings: { id: 'main', quietStart: 2, quietEnd: 8 },
    engines: {},
    installed: {},
    login: {},
  })
  assert.equal(statusCode, 200)
  assert.ok(html.includes('__OPENLIFE_PREVIEW_EXTS__'), 'preview HTML should inject __OPENLIFE_PREVIEW_EXTS__')
  assert.ok(html.includes('"inlined":true'), 'preview extension entry should mark inlined: true')
  assert.ok(html.includes('__OPENLIFE_REGISTER_EXT__'), 'preview HTML should inline compiled extension IIFE')
  assert.ok(html.includes('PreviewOK'), 'preview HTML should contain updated extension JSX output')
  assert.ok(html.includes('.demo-ext'), 'preview HTML should inline extension CSS')
})

test('8. failed Notion read probe does not pollute pendingErrors and openlife_access clears stale connector write errors', async () => {
  const prevSettings = get('settings', 'main')
  const prevBot = get('bots', 'assistant')
  put('settings', { ...prevSettings, notion: null })
  put('bots', { ...prevBot, notion: true })

  try {
    const ac = new AbortController()

    // Scenario A: read probe fails -> must NOT populate pendingErrors -> access card stages cleanly
    const tRead = createTools(get('bots', 'assistant'), makeCard('assistant'), ac.signal)
    await assert.rejects(
      () => tRead.call('openlife_notion', { op: 'search', query: '测试' }),
      /Notion 未连接/,
    )
    assert.equal(tRead.pendingErrors.size, 0, 'read-only connector error must not enter pendingErrors')
    const stagedA = await tRead.call('openlife_access', {
      op: 'request',
      targetType: 'notion',
      title: '连接 Notion',
      steps: ['创建 Integration 并复制 Token'],
    })
    assert.equal(stagedA.staged, true)
    assert.equal(tRead.pendingErrors.size, 0)

    // Scenario B: write attempt fails -> records pendingError -> recovering with openlife_access clears it
    const tWrite = createTools(get('bots', 'assistant'), makeCard('assistant'), ac.signal)
    await assert.rejects(
      () =>
        tWrite.call('openlife_notion', {
          op: 'propose_write',
          operation: 'append',
          pageId: '12345678-1234-1234-1234-1234567890ab',
          body: '内容',
        }),
      /Notion 未连接/,
    )
    assert.equal(tWrite.pendingErrors.has('openlife_notion:propose_write'), true)
    const stagedB = await tWrite.call('openlife_access', {
      op: 'request',
      targetType: 'notion',
      title: '连接 Notion',
      steps: ['创建 Integration 并复制 Token'],
    })
    assert.equal(stagedB.staged, true)
    assert.equal(tWrite.pendingErrors.size, 0, 'openlife_access must clear matching stale connector errors')
  } finally {
    put('settings', prevSettings)
    put('bots', prevBot)
  }
})

test('9. disjoint independent extension cards rebase cleanly for preview/approve while overlapping or core changes still reject', async () => {
  const { approveChange, prepareChange, preview, sources } = await import('../lib/evolution.mjs')
  const { version } = await import('../lib/deployment.mjs')

  const makeMockRes = () => {
    const out = { statusCode: 0, html: '' }
    return {
      out,
      res: {
        writeHead(code) {
          out.statusCode = code
        },
        end(body) {
          out.html = String(body || '')
        },
      },
    }
  }
  const mockState = {
    bots: all('bots'),
    cards: [],
    jobs: [],
    goals: [],
    conversations: {},
    features: {},
    featureMeta: [],
    extensions: [],
    settings: { id: 'main', quietStart: 2, quietEnd: 8 },
    engines: {},
    installed: {},
    login: {},
  }

  const prevAllow = get('settings', 'main')
  put('settings', { ...prevAllow, allowSelfEdit: true })
  const alphaDir = join(tempData, 'extensions', 'alpha')
  const betaDir = join(tempData, 'extensions', 'beta')
  try {
    mkdirSync(alphaDir, { recursive: true })
    mkdirSync(betaDir, { recursive: true })
    const alphaManifest = JSON.stringify({ id: 'alpha', title: 'Alpha', route: 'ext/alpha', bot: 'assistant', icon: 'star' })
    const alphaJsx = 'export default function Alpha(){ return <div>AlphaInit</div> }'
    const betaManifest = JSON.stringify({ id: 'beta', title: 'Beta', route: 'ext/beta', bot: 'assistant', icon: 'star' })
    const betaJsx = 'export default function Beta(){ return <div>BetaInit</div> }'
    writeFileSync(join(alphaDir, 'manifest.json'), alphaManifest, 'utf8')
    writeFileSync(join(alphaDir, 'page.jsx'), alphaJsx, 'utf8')
    writeFileSync(join(betaDir, 'manifest.json'), betaManifest, 'utf8')
    writeFileSync(join(betaDir, 'page.jsx'), betaJsx, 'utf8')

    const baseV0 = sources(true)
    const alphaAction = await prepareChange(
      [
        { file: 'extensions/alpha/page.jsx', find: 'AlphaInit', replace: 'AlphaPage' },
      ],
      baseV0,
    )
    const alphaConflictAction = await prepareChange(
      [
        { file: 'extensions/alpha/page.jsx', find: 'AlphaInit', replace: 'AlphaConflict' },
      ],
      baseV0,
    )
    const betaAction = await prepareChange(
      [
        { file: 'extensions/beta/page.jsx', find: 'BetaInit', replace: 'BetaPage' },
      ],
      baseV0,
    )

    const alphaCard = put('cards', {
      id: 'ext-rebase-alpha',
      type: 'app_edit',
      state: 'open',
      title: '添加 Alpha',
      body: 'Alpha',
      bot: 'assistant',
      action: alphaAction,
    })
    const alphaConflictCard = put('cards', {
      id: 'ext-rebase-alpha-conflict',
      type: 'app_edit',
      state: 'open',
      title: '冲突 Alpha',
      body: 'Conflict',
      bot: 'assistant',
      action: alphaConflictAction,
    })
    put('cards', {
      id: 'ext-rebase-beta',
      type: 'app_edit',
      state: 'open',
      title: '添加 Beta',
      body: 'Beta',
      bot: 'assistant',
      action: betaAction,
    })

    // 1) Approve alpha (V0 -> V1)
    await approveChange(alphaCard.id, alphaAction.key)
    assert.equal(get('cards', alphaCard.id).state, 'done')

    // 2) Preview beta (created from V0) should rebase cleanly onto V1 and include both alpha & beta
    const betaPreview = makeMockRes()
    await preview(betaAction.key, betaPreview.res, mockState)
    assert.equal(betaPreview.out.statusCode, 200)
    assert.ok(betaPreview.out.html.includes('BetaPage'))
    assert.ok(betaPreview.out.html.includes('AlphaPage'))

    // 3) Conflicting card touching the same extension ID (alpha) must still be rejected
    await assert.rejects(
      () => preview(alphaConflictAction.key, makeMockRes().res, mockState),
      /项目已变化/,
    )
    assert.equal(get('cards', alphaConflictCard.id).state, 'open')

    // 4) An intervening core-file release (app.jsx) must reject older extension cards
    const v1 = sources(true)
    const appJsxPath = join(tempStage, 'web', 'app.jsx')
    const prevAppJsx = readFileSync(appJsxPath, 'utf8')
    try {
      const nextAppJsx = prevAppJsx + '\n// core change\n'
      writeFileSync(appJsxPath, nextAppJsx, 'utf8')
      const v2 = sources(true)
      const rel = put('releases', {
        title: '核心改动',
        patch: { 'app.jsx': prevAppJsx },
        from: version(v1),
        version: version(v2),
        card: 'fake-core-card',
      })
      try {
        await assert.rejects(
          () => preview(betaAction.key, makeMockRes().res, mockState),
          /项目已变化/,
        )
      } finally {
        const { drop } = await import('../lib/store.mjs')
        drop('releases', rel.id)
      }
    } finally {
      writeFileSync(appJsxPath, prevAppJsx, 'utf8')
    }
  } finally {
    put('settings', prevAllow)
    rmSync(alphaDir, { recursive: true, force: true })
    rmSync(betaDir, { recursive: true, force: true })
  }
})

test.after(() => {
  try {
    db.close()
  } catch {}
  rmSync(tempData, { recursive: true, force: true })
})
