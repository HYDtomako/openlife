import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { spawn } from 'node:child_process'
import vm from 'node:vm'

const tempData = mkdtempSync(join(tmpdir(), 'openlife-ext-test-'))
const tempStage = join(tempData, 'stage')
mkdirSync(tempStage, { recursive: true })
writeFileSync(join(tempStage, '.template-manifest.json'), JSON.stringify({ version: '0.1.0', hash: 'tpl-hash-v1' }))

process.env.OPENLIFE_DATA = tempData
process.env.OPENLIFE_STAGE = tempStage

const { db, get, put, all, seed } = await import('../lib/store.mjs')
const { setSecret, getSecret } = await import('../lib/secrets.mjs')
const { getSyncHealth } = await import('../lib/syncruns.mjs')
const {
  compileExtensionUi,
  extensionAsset,
  extensionSnapshot,
  extensionsDir,
  grantExtensionSecrets,
  isValidExtensionId,
  loadExtensions,
  setExtensionPin,
  syncDueExtensions,
  syncExtension,
} = await import('../lib/extensions.mjs')
const {
  agentData,
  applyExtension,
  applyExtensionAsync,
  applyExtensionDirect,
  featureAction,
  featureCatalog,
  featureState,
  featureWatchFor,
  isAsyncExtensionAction,
  isDirectExtensionAction,
  loadFeatures,
  prepareLocal,
  readFeature,
  undoExtension,
} = await import('../lib/features.mjs')
const { listVersions, templateHash } = await import('../lib/versions.mjs')

seed('codex')

after(() => {
  try {
    db.close()
  } catch {}
  try {
    rmSync(tempData, { recursive: true, force: true })
  } catch {}
})

function writeExt(id, files) {
  const dir = join(extensionsDir(), id)
  mkdirSync(dir, { recursive: true })
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), typeof content === 'string' ? content : JSON.stringify(content, null, 2), 'utf8')
  }
  return dir
}

test('1. valid extension IDs and loading data/extensions/demo with sync/async actions, sync(ctx), and UI compilation', async () => {
  assert.equal(isValidExtensionId('demo'), true)
  assert.equal(isValidExtensionId('my_ext-01'), true)
  assert.equal(isValidExtensionId('1bad'), false)
  assert.equal(isValidExtensionId('../evil'), false)
  assert.equal(isValidExtensionId('UpperCase'), false)

  const demoDir = writeExt('demo', {
    'manifest.json': {
      id: 'demo',
      title: '演示扩展',
      route: 'ext/demo',
      bot: 'assistant',
      icon: 'sparkles',
      pin: false,
      syncIntervalMinutes: 15,
      secrets: [{ key: 'apiKey', label: 'Demo API Key', hint: '以 sk- 开头', kind: 'password', secret: true }],
    },
    'backend.mjs': `
const KIND = 'demo_items'
export function setup(ctx) {
  ctx.store.migrate('demo.v1', () => {})
}
export const actions = {
  addItem(input = {}, ctx) {
    const title = String(input.title || '').trim()
    ctx.store.check(title, '标题不能为空')
    return ctx.store.put(KIND, { title, note: String(input.note || '') })
  },
  removeItem({ id } = {}, ctx) {
    const item = ctx.store.requireItem(KIND, id)
    ctx.store.drop(KIND, item.id)
    return '已删除 ' + item.title
  },
  async pushRemote(input = {}, ctx) {
    const key = ctx.getSecret('apiKey')
    ctx.store.check(key, '缺少 apiKey')
    await Promise.resolve()
    return { result: '已推送 ' + String(input.msg || '') + ' (keylen=' + key.length + ')', url: 'https://example.com/pushed/1' }
  },
}
export function view(ctx) {
  return { items: ctx.store.all(KIND), hasKey: ctx.hasSecret('apiKey') }
}
export async function sync(ctx) {
  const key = ctx.getSecret('apiKey')
  if (!key) throw new Error('missing key sk-leaked-1234567890')
  const created1 = ctx.pushCard({
    key: 'item-1',
    title: '同步条目 1',
    body: '来源内容 A',
    url: 'https://example.com/items/1',
    origin: '演示扩展 · 新动态',
    proactiveNotice: true,
    sourceTime: 1000,
  })
  const created2 = ctx.pushCard({
    key: 'item-2',
    title: '同步条目 2',
    body: '来源内容 B',
    sourceTime: 2000,
  })
  return { count: (created1 ? 1 : 0) + (created2 ? 1 : 0) }
}
export const agent = {
  bot: 'assistant',
  title: '演示扩展',
  route: 'ext/demo',
  watchKinds: [KIND],
  directActions: ['addItem', 'pushRemote'],
  summarize(row) {
    return row ? '新增演示条目：' + row.title : '已删除'
  },
  context(ctx) {
    return { count: ctx.store.all(KIND).length, configured: ctx.hasSecret('apiKey') }
  },
  actions: {
    addItem: '添加一条演示记录',
    removeItem: '删除一条演示记录',
    pushRemote: '异步推送到远端演示服务',
  },
}
`,
    'page.jsx': `
import React, { useState } from 'react'
import { Sparkles } from 'lucide-react'
import { useApp, Article } from 'openlife/ui'
import './page.css'

export default function DemoPage() {
  const [count] = useState(1)
  const app = useApp()
  return (
    <div className="demo-page">
      <Sparkles size={16} />
      <Article text={app.label + ':' + count} />
    </div>
  )
}
`,
    'page.css': `.demo-page { color: #181e2a; padding: 12px; }`,
  })

  await loadFeatures()

  // Snapshot shape & compiled UI assets
  const snap = extensionSnapshot()
  const demo = snap.find((e) => e.id === 'demo')
  assert.ok(demo, 'demo extension should be loaded')
  assert.equal(demo.title, '演示扩展')
  assert.equal(demo.route, 'ext/demo')
  assert.equal(demo.bot, 'assistant')
  assert.equal(demo.pin, false)
  assert.equal(demo.hasPage, true)
  assert.equal(demo.hasCss, true)
  assert.equal(demo.hasSync, true)
  assert.equal(demo.loadError, '')
  assert.equal(demo.secrets.length, 1)
  assert.equal(demo.secrets[0].key, 'apiKey')
  assert.equal(demo.secrets[0].configured, false)
  assert.equal(demo.sync.status, 'disconnected')

  const jsAsset = extensionAsset('demo', 'js')
  const cssAsset = extensionAsset('demo', 'css')
  assert.ok(jsAsset && jsAsset.contentType.includes('javascript'))
  assert.ok(cssAsset && cssAsset.contentType.includes('css'))
  assert.ok(jsAsset.body.includes('window.__OPENLIFE_HOST__'))
  assert.ok(jsAsset.body.includes('window.__OPENLIFE_REGISTER_EXT__'))
  assert.ok(cssAsset.body.includes('.demo-page'))
  assert.equal(existsSync(join(demoDir, 'dist', 'page.js')), true)
  assert.equal(existsSync(join(demoDir, 'dist', 'page.css')), true)
  assert.equal(extensionAsset('../demo', 'js'), null)
  assert.equal(extensionAsset('missing', 'js'), null)

  // Execute compiled IIFE inside a sandboxed VM with mock __OPENLIFE_HOST__
  let registeredId = null
  let registeredMod = null
  const mockWindow = {
    __OPENLIFE_HOST__: {
      React: { useState: (v) => [v, () => {}] },
      jsxRuntime: {
        jsx: (type, props) => ({ type, props }),
        jsxs: (type, props) => ({ type, props }),
        Fragment: 'Fragment',
      },
      Lucide: { Sparkles: () => 'icon' },
      ui: { useApp: () => ({ label: 'ok' }), Article: () => 'article' },
    },
    __OPENLIFE_REGISTER_EXT__(id, mod) {
      registeredId = id
      registeredMod = mod
    },
  }
  vm.runInNewContext(jsAsset.body, { window: mockWindow })
  assert.equal(registeredId, 'demo')
  assert.equal(typeof registeredMod?.default, 'function')
  const rendered = registeredMod.default()
  assert.equal(rendered.type, 'div')
  assert.equal(rendered.props.className, 'demo-page')

  // In-memory UI compile (for preview) works without writing to disk
  const inMem = await compileExtensionUi(null, 'demo', {
    write: false,
    jsx: `import React from 'react'; export default function P() { return <section>preview</section> }`,
    css: `section { margin: 4px; }`,
  })
  assert.equal(inMem.hasPage, true)
  assert.equal(inMem.hasCss, true)
  assert.ok(inMem.js.includes('window.__OPENLIFE_REGISTER_EXT__("demo"'))
  assert.ok(inMem.css.includes('section'))

  // Cache rebuilds when source hash changes
  const v1 = demo.version
  writeFileSync(
    join(demoDir, 'page.css'),
    `.demo-page { color: #1a2b3c; padding: 16px; }`,
    'utf8',
  )
  const recompiled = await compileExtensionUi(demoDir, 'demo')
  assert.notEqual(recompiled.version, v1)
  assert.ok(recompiled.css.includes('#1a2b3c'))

  // Feature catalog / readFeature / agentData / featureState / featureWatchFor / actions
  const cat = featureCatalog().find((f) => f.module === 'demo')
  assert.ok(cat)
  assert.deepEqual(cat.directActions, ['addItem'])
  assert.deepEqual(cat.asyncActions, ['pushRemote'])
  assert.equal(isDirectExtensionAction('demo', 'addItem'), true)
  assert.equal(isDirectExtensionAction('demo', 'removeItem'), false)
  assert.equal(isDirectExtensionAction('demo', 'pushRemote'), false, 'async action must never be direct')
  assert.equal(isAsyncExtensionAction('demo', 'pushRemote'), true)
  assert.equal(isAsyncExtensionAction('demo', 'addItem'), false)
  assert.equal(featureWatchFor('demo_items')?.module, 'demo')

  const rf = readFeature('demo')
  assert.equal(rf.data.count, 0)
  assert.equal(rf.data.configured, false)
  assert.ok(agentData('assistant').some((a) => a.module === 'demo'))
  assert.equal(featureState().demo.hasKey, false)

  // Direct sync action + undo
  const added = applyExtensionDirect('assistant', {
    module: 'demo',
    action: 'addItem',
    input: { title: '第一条', note: 'hello' },
  })
  assert.ok(added.result.includes('第一条'))
  assert.equal(added.undo.changes.length, 1)
  const itemId = added.undo.changes[0].id
  assert.equal(get('demo_items', itemId)?.title, '第一条')
  undoExtension(added.undo)
  assert.equal(get('demo_items', itemId), null)

  // Sync action via HTTP featureAction + prepareLocal/applyExtension
  const createdViaHttp = await featureAction('feature.demo.addItem', { title: '待删项' })
  assert.ok(createdViaHttp.id)
  const rmPlan = prepareLocal('assistant', {
    module: 'demo',
    action: 'removeItem',
    input: { id: createdViaHttp.id },
  })
  const rmRes = applyExtension('assistant', rmPlan)
  assert.ok(rmRes.result.includes('待删项'))
  assert.equal(get('demo_items', createdViaHttp.id), null)

  // Async action rejected by sync applyExtension, succeeds via applyExtensionAsync after secret grant
  const asyncPlan = prepareLocal('assistant', {
    module: 'demo',
    action: 'pushRemote',
    input: { msg: 'hello' },
  })
  assert.throws(() => applyExtension('assistant', asyncPlan), /异步扩展操作/)

  // Sync fails when secret missing and redacts leaked token in syncHealth
  await assert.rejects(() => syncExtension('demo'), /\[已隐藏\]/)
  const failedHealth = getSyncHealth('ext:demo')
  assert.equal(failedHealth.fails, 1)
  assert.ok(!failedHealth.error.includes('sk-leaked-1234567890'))

  // Grant secret -> sync succeeds & pushes cards idempotently
  grantExtensionSecrets('demo', { apiKey: 'sk-demo-secret-987654321' })
  const snapAfterGrant = extensionSnapshot()
  assert.ok(!JSON.stringify(snapAfterGrant).includes('sk-demo-secret-987654321'))
  assert.equal(snapAfterGrant.find((e) => e.id === 'demo').secrets[0].configured, true)

  const asyncRes = await applyExtensionAsync('assistant', asyncPlan)
  assert.ok(asyncRes.result.includes('已推送 hello'))
  assert.equal(asyncRes.url, 'https://example.com/pushed/1')

  const sync1 = await syncExtension('demo')
  assert.equal(sync1.count, 2)
  const card1 = get('cards', 'ext/demo/item-1')
  assert.ok(card1)
  assert.equal(card1.type, 'source')
  assert.equal(card1.sourceKind, 'ext:demo')
  assert.equal(card1.bot, 'assistant')
  assert.equal(card1.state, 'open')
  assert.equal(card1.proactiveNotice, true)
  assert.equal(getSyncHealth('ext:demo').lastCount, 2)
  assert.equal(getSyncHealth('ext:demo').fails, 0)

  // Re-syncing identical items is idempotent (0 new/updated cards)
  const sync2 = await syncExtension('demo')
  assert.equal(sync2.count, 0)

  // syncDueExtensions skips before interval, runs when due
  const dueSoon = await syncDueExtensions(Date.now() + 5 * 60000)
  assert.equal(dueSoon.length, 0)
  const dueLater = await syncDueExtensions(Date.now() + 20 * 60000)
  assert.equal(dueLater.length, 1)
  assert.equal(dueLater[0].id, 'demo')

  // Pin toggle persists without modifying manifest.json
  const manifestBefore = readFileSync(join(demoDir, 'manifest.json'), 'utf8')
  setExtensionPin('demo', true)
  assert.equal(extensionSnapshot().find((e) => e.id === 'demo').pin, true)
  setExtensionPin('demo', false)
  assert.equal(extensionSnapshot().find((e) => e.id === 'demo').pin, false)
  assert.equal(readFileSync(join(demoDir, 'manifest.json'), 'utf8'), manifestBefore)
})

test('2. broken extension fault isolation records loadError without crashing startup', async () => {
  writeExt('broken-manifest', {
    'manifest.json': '{not valid json',
  })
  writeExt('broken-backend', {
    'manifest.json': { id: 'broken-backend', title: '损坏后端', bot: 'assistant' },
    'backend.mjs': `export function setup() { throw new Error('boom secret sk-abc1234567890') }`,
  })
  writeExt('broken-ui', {
    'manifest.json': { id: 'broken-ui', title: '损坏界面', bot: 'assistant' },
    'page.jsx': `import fs from 'node:fs'\nexport default function Bad() { return <div /> }`,
  })

  // Must not throw!
  const list = await loadExtensions()
  assert.ok(list.find((e) => e.id === 'demo' && !e.loadError), 'healthy demo extension stays loaded')

  const bm = list.find((e) => e.id === 'broken-manifest')
  assert.ok(bm && bm.loadError)

  const bb = list.find((e) => e.id === 'broken-backend')
  assert.ok(bb && bb.loadError)
  assert.ok(!bb.loadError.includes('sk-abc1234567890'), 'loadError must redact secrets')

  const bu = list.find((e) => e.id === 'broken-ui')
  assert.ok(bu && bu.loadError)
  assert.equal(bu.hasPage, true, 'broken page keeps hasPage=true so UI can render recovery panel')
  assert.equal(extensionAsset('broken-ui', 'js'), null)
})

test('3. secret namespace isolation prevents cross-extension or connector secret access', async () => {
  setSecret('gmail', { clientId: 'g-cid', clientSecret: 'GOCSPX-gmail-secret-0001' })
  setSecret('notion', { token: 'ntn_notion-secret-0002' })

  writeExt('ext-a', {
    'manifest.json': {
      id: 'ext-a',
      title: '扩展 A',
      bot: 'assistant',
      secrets: [{ key: 'token', label: 'A Token' }],
    },
    'backend.mjs': `
export const actions = {
  probe(input = {}, ctx) {
    return {
      own: ctx.getSecret('token') || null,
      other: ctx.getSecret(input.key || 'clientSecret') || null,
      hasOwn: ctx.hasSecret('token'),
    }
  },
}
export const agent = {
  bot: 'assistant',
  context(ctx) { return { hasOwn: ctx.hasSecret('token') } },
  actions: { probe: '读取自身凭据测试' },
}
`,
  })

  writeExt('ext-b', {
    'manifest.json': {
      id: 'ext-b',
      title: '扩展 B',
      bot: 'assistant',
      secrets: [{ key: 'token', label: 'B Token' }],
    },
    'backend.mjs': `
export const actions = {
  probe(input = {}, ctx) {
    return { own: ctx.getSecret('token') || null }
  },
}
export const agent = {
  bot: 'assistant',
  context(ctx) { return { hasOwn: ctx.hasSecret('token') } },
  actions: { probe: '读取自身凭据测试' },
}
`,
  })

  await loadExtensions()
  grantExtensionSecrets('ext-a', { token: 'sk-ext-a-only-111111' })
  grantExtensionSecrets('ext-b', { token: 'sk-ext-b-only-222222' })

  assert.equal(getSecret('ext:ext-a').token, 'sk-ext-a-only-111111')
  assert.equal(getSecret('ext:ext-b').token, 'sk-ext-b-only-222222')

  const resA = await featureAction('feature.ext-a.probe', { key: 'clientSecret' })
  assert.equal(resA.own, 'sk-ext-a-only-111111')
  assert.equal(resA.other, null)
  assert.equal(resA.hasOwn, true)

  const resB = await featureAction('feature.ext-b.probe', {})
  assert.equal(resB.own, 'sk-ext-b-only-222222')
  assert.notEqual(resB.own, resA.own)

  // Snapshot must never expose any raw secret
  const serialized = JSON.stringify(extensionSnapshot())
  assert.ok(!serialized.includes('sk-ext-a-only-111111'))
  assert.ok(!serialized.includes('sk-ext-b-only-222222'))
  assert.ok(!serialized.includes('GOCSPX-gmail-secret-0001'))
  assert.ok(!serialized.includes('ntn_notion-secret-0002'))
})

test('4. versions.mjs isolates history when .template-manifest.json hash changes', () => {
  assert.equal(templateHash(tempStage), 'tpl-hash-v1')

  const versionsDir = join(tempData, 'versions')
  mkdirSync(versionsDir, { recursive: true })
  const rowId = '11111111-1111-4111-8111-111111111111'

  // Matching site + matching templateHash -> visible
  writeFileSync(
    join(versionsDir, 'history.json'),
    JSON.stringify({
      site: tempStage,
      templateHash: 'tpl-hash-v1',
      rows: [{ id: rowId, time: Date.now(), title: 'v1 release', source: 'src-1' }],
    }),
    'utf8',
  )
  assert.equal(listVersions().length, 1)
  assert.equal(listVersions()[0].id, rowId)

  // Simulate .exe upgrade updating .template-manifest.json hash -> old history isolated (empty)
  writeFileSync(
    join(tempStage, '.template-manifest.json'),
    JSON.stringify({ version: '0.2.0', hash: 'tpl-hash-v2' }),
    'utf8',
  )
  assert.equal(templateHash(tempStage), 'tpl-hash-v2')
  assert.deepEqual(listVersions(), [])

  // Legacy history.json without templateHash also resets cleanly when templateHash is present
  writeFileSync(
    join(versionsDir, 'history.json'),
    JSON.stringify({
      site: tempStage,
      rows: [{ id: rowId, time: Date.now(), title: 'legacy release', source: 'src-0' }],
    }),
    'utf8',
  )
  assert.deepEqual(listVersions(), [])
})

async function freePort() {
  return await new Promise((resolve, reject) => {
    const srv = createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close(() => resolve(port))
    })
  })
}

test('5. server.mjs serves /ext/<id>/page.{js,css}, snapshot().extensions, extPin, extSync, grantAccess, and publish(ext_action)', async () => {
  const httpData = mkdtempSync(join(tmpdir(), 'openlife-ext-http-'))
  const extDir = join(httpData, 'extensions', 'demo')
  mkdirSync(extDir, { recursive: true })
  writeFileSync(
    join(extDir, 'manifest.json'),
    JSON.stringify({
      id: 'demo',
      title: 'HTTP 扩展',
      route: 'ext/demo',
      bot: 'assistant',
      icon: 'sparkles',
      pin: false,
      syncIntervalMinutes: 30,
      secrets: [{ key: 'apiKey', label: 'API Key', kind: 'password', secret: true }],
    }),
    'utf8',
  )
  writeFileSync(
    join(extDir, 'backend.mjs'),
    `
export const actions = {
  async sendRemote(input = {}, ctx) {
    const key = ctx.getSecret('apiKey')
    ctx.store.check(key, '请先配置 apiKey')
    return { result: '已远程执行：' + String(input.msg || ''), url: 'https://example.com/ok' }
  },
}
export async function sync(ctx) {
  ctx.store.check(ctx.hasSecret('apiKey'), '缺少凭据')
  const created = ctx.pushCard({ key: 'k1', title: 'HTTP 同步卡片', body: '同步成功', sourceTime: 1 })
  return { count: created ? 1 : 0 }
}
export const agent = {
  bot: 'assistant',
  title: 'HTTP 扩展',
  route: 'ext/demo',
  context(ctx) { return { configured: ctx.hasSecret('apiKey') } },
  actions: { sendRemote: '异步远程执行' },
}
`,
    'utf8',
  )
  writeFileSync(
    join(extDir, 'page.jsx'),
    `import React from 'react'\nimport './page.css'\nexport default function Page() { return <div className="http-ext">ok</div> }\n`,
    'utf8',
  )
  writeFileSync(join(extDir, 'page.css'), `.http-ext { color: #2a3b4c; }\n`, 'utf8')

  const port = await freePort()
  const baseUrl = `http://127.0.0.1:${port}`
  const childEnv = { ...process.env, OPENLIFE_DATA: httpData, OPENLIFE_PORT: String(port), PATH: '' }
  delete childEnv.OPENLIFE_STAGE
  delete childEnv.Path
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: new URL('..', import.meta.url),
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let stderr = ''
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString()
  })

  try {
    let healthy = false
    for (let i = 0; i < 60; i++) {
      try {
        const res = await fetch(baseUrl + '/health')
        if (res.ok) {
          const data = await res.json()
          if (data.ready) {
            healthy = true
            break
          }
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 100))
    }
    assert.equal(healthy, true, 'server failed to become ready: ' + stderr)

    const html = await (await fetch(baseUrl + '/')).text()
    const csrf = html.match(/name="openlife" content="([^"]+)"/)?.[1]
    assert.ok(csrf, 'should extract CSRF token from index.html')

    const api = async (type, data = {}) => {
      const res = await fetch(baseUrl + '/api', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-openlife': csrf },
        body: JSON.stringify({ type, data }),
      })
      return { status: res.status, json: await res.json() }
    }

    // Asset routes
    const jsRes = await fetch(baseUrl + '/ext/demo/page.js?v=123')
    assert.equal(jsRes.status, 200)
    assert.ok(jsRes.headers.get('content-type').includes('javascript'))
    assert.ok((await jsRes.text()).includes('window.__OPENLIFE_REGISTER_EXT__'))

    const cssRes = await fetch(baseUrl + '/ext/demo/page.css?v=123')
    assert.equal(cssRes.status, 200)
    assert.ok(cssRes.headers.get('content-type').includes('css'))
    assert.ok((await cssRes.text()).includes('.http-ext'))

    assert.equal((await fetch(baseUrl + '/ext/missing/page.js')).status, 404)
    assert.equal((await fetch(baseUrl + '/ext/BAD_ID/page.js')).status, 404)

    // Snapshot includes extensions
    const snapRes = await fetch(baseUrl + '/api', { headers: { 'x-openlife': csrf } })
    assert.equal(snapRes.status, 200)
    const snap = await snapRes.json()
    assert.ok(Array.isArray(snap.extensions))
    assert.equal(snap.extensions.find((e) => e.id === 'demo')?.hasPage, true)

    // extPin toggles cleanly
    const pinRes = await api('extPin', { id: 'demo', pin: true })
    assert.equal(pinRes.status, 200)
    assert.equal(pinRes.json.state.extensions.find((e) => e.id === 'demo').pin, true)

    // Seed an access card and an ext_action card directly in the isolated DB to verify grantAccess & publish
    const { DatabaseSync } = await import('node:sqlite')
    const isolatedDb = new DatabaseSync(join(httpData, 'openlife.sqlite'))
    try {
      const now = Date.now()
      const accessCard = {
        id: 'card-access-1',
        type: 'access',
        bot: 'assistant',
        state: 'open',
        title: '配置 HTTP 扩展凭据',
        body: '请填写 API Key',
        route: ['assistant'],
        action: {
          targetType: 'extension',
          targetId: 'demo',
          steps: ['输入 API Key'],
          fields: [{ key: 'apiKey', label: 'API Key', secret: true, kind: 'password' }],
        },
        after: { bot: 'assistant', self: true, task: '验证凭据并完成同步' },
        created: now,
        updated: now,
      }
      const extActionCard = {
        id: 'card-ext-action-1',
        type: 'ext_action',
        bot: 'assistant',
        state: 'open',
        title: '执行远程推送',
        body: '确认执行',
        route: ['assistant'],
        action: { module: 'demo', action: 'sendRemote', input: { msg: 'hi' } },
        created: now,
        updated: now,
      }
      isolatedDb
        .prepare('INSERT INTO items VALUES(?,?,?,?)')
        .run(accessCard.id, 'cards', JSON.stringify(accessCard), now)
      isolatedDb
        .prepare('INSERT INTO items VALUES(?,?,?,?)')
        .run(extActionCard.id, 'cards', JSON.stringify(extActionCard), now)
    } finally {
      isolatedDb.close()
    }

    // Local approve must reject both 'access' and 'ext_action'
    const badApprove1 = await api('card', { id: 'card-access-1', op: 'approve' })
    assert.equal(badApprove1.status, 400)
    const badApprove2 = await api('card', { id: 'card-ext-action-1', op: 'approve' })
    assert.equal(badApprove2.status, 400)

    // grantAccess saves secret ONLY to secrets.json (never in SQLite cards/snapshot) and enqueues after handoff
    const secretVal = 'sk-super-secret-http-999888'
    const granted = await api('grantAccess', { cardId: 'card-access-1', values: { apiKey: secretVal } })
    assert.equal(granted.status, 200)
    assert.equal(granted.json.result.card.state, 'done')
    assert.equal(granted.json.result.card.applied, true)
    assert.equal(granted.json.result.card.result, '已安全保存凭据')
    assert.ok(granted.json.result.child, 'should enqueue continuation card from card.after')

    const childCard = granted.json.state.cards.find((c) => c.id === granted.json.result.child)
    assert.ok(childCard)
    assert.equal(childCard.trigger, 'handoff')
    assert.equal(childCard.delegated, true)
    assert.equal(childCard.parent, 'card-access-1')
    assert.equal(childCard.origin, '授权完成，继续执行')

    assert.ok(!JSON.stringify(granted.json.state).includes(secretVal), 'secret must NEVER appear in snapshot')
    const secretsFile = JSON.parse(readFileSync(join(httpData, 'secrets.json'), 'utf8'))
    assert.equal(secretsFile['ext:demo'].apiKey, secretVal)

    // extSync succeeds now that secret is granted
    const synced = await api('extSync', { id: 'demo' })
    assert.equal(synced.status, 200)
    assert.equal(synced.json.result.count, 1)
    assert.ok(synced.json.state.cards.some((c) => c.id === 'ext/demo/k1' && c.sourceKind === 'ext:demo'))

    // publish(ext_action) runs applyExtensionAsync -> done
    const published = await api('publish', { id: 'card-ext-action-1' })
    assert.equal(published.status, 200)
    assert.equal(published.json.result.state, 'done')
    assert.equal(published.json.result.applied, true)
    assert.equal(published.json.result.url, 'https://example.com/ok')
    assert.ok(published.json.result.result.includes('已远程执行：hi'))

    // Shutdown cleanly
    await api('shutdown')
  } finally {
    try {
      child.kill()
    } catch {}
    await new Promise((r) => setTimeout(r, 150))
    try {
      rmSync(httpData, { recursive: true, force: true })
    } catch {}
  }
})
