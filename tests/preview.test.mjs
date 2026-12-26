import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tempData = mkdtempSync(join(tmpdir(), 'openlife-preview-test-'))
process.env.OPENLIFE_DATA = tempData

const { put, db } = await import('../lib/store.mjs')
const { preview, buildPreviewState, prepareChange, sources } = await import('../lib/evolution.mjs')

test('buildPreviewState preserves real workbench state and slims app_edit blobs', () => {
  const realSnapshot = {
    bots: [{ id: 'health', name: '健康管家', engine: 'antigravity', icon: 'apple', role: '管理饮食与睡眠' }],
    cards: [
      { id: 'c1', title: '今日健康记录', body: '睡了 8 小时', bot: 'health', type: 'result', state: 'open' },
      {
        id: 'c2',
        title: '新增页面',
        body: '说明',
        bot: 'health',
        type: 'app_edit',
        state: 'open',
        action: {
          mode: 'worktree',
          backend: true,
          frontend: true,
          files: { 'navigation.jsx': 'VERY_LARGE_SOURCE_CODE' },
          diffs: [{ file: 'navigation.jsx', diff: 'VERY_LARGE_DIFF' }],
          edits: [{ file: 'navigation.jsx', find: 'a', replace: 'b' }],
          checks: { compiled: true },
        },
      },
    ],
    settings: { id: 'main', quietStart: 2, quietEnd: 8 },
    features: { habit_log: { records: [], summary: { totalDays: 0 } } },
    featureMeta: [
      { module: 'habit_log', title: '习惯记录', route: 'habit-log', bot: 'health', directActions: ['save'] },
    ],
  }

  const out = buildPreviewState({ ...realSnapshot, mailError: 'stale' })
  assert.equal(out.bots[0].name, '健康管家')
  assert.equal(out.cards[0].title, '今日健康记录')
  assert.deepEqual(out.features, realSnapshot.features)
  assert.deepEqual(out.featureMeta, realSnapshot.featureMeta)
  assert.ok(out.memory && Array.isArray(out.memory.shared))
  assert.equal(out.mailError, undefined)
  assert.equal(out.speechReady, undefined)
  assert.equal(out.pages, undefined)
  assert.equal(out.entries, undefined)
  assert.deepEqual(out.cards[1].action.files, { 'navigation.jsx': '' })
  assert.equal(out.cards[1].action.diffs, undefined)
  assert.deepEqual(out.cards[1].action.edits, [{ file: 'navigation.jsx' }])

  const fallback = buildPreviewState()
  assert.equal(fallback.speechReady, undefined)
  assert.ok(fallback.installed && typeof fallback.installed === 'object')
  assert.ok(typeof fallback.preferredEngine === 'string')
})

test('preview renders real workbench snapshot, escapes script tags, and inlines mark.svg', async () => {
  const original = sources()
  const nav = original['navigation.jsx']
  assert.ok(nav, 'navigation.jsx should exist in sources')
  const action = await prepareChange(
    [
      {
        file: 'navigation.jsx',
        find: 'aria-label="OpenLife 主页"',
        replace: 'aria-label="OpenLife 主页预览"',
      },
    ],
    original,
  )
  put('cards', {
    id: 'preview-card-1',
    type: 'app_edit',
    state: 'open',
    title: '测试预览卡片',
    body: '说明',
    bot: 'assistant',
    action,
  })

  let statusCode = 0
  let headers = {}
  let html = ''
  const res = {
    writeHead(code, hdrs) {
      statusCode = code
      headers = hdrs
    },
    end(body) {
      html = String(body || '')
    },
  }

  const realSnapshot = {
    bots: [{ id: 'health-1', name: '健康管家', engine: 'antigravity', icon: 'apple', role: '饮食与睡眠管理' }],
    cards: [
      {
        id: 'real-card',
        title: '真实卡片 </script><script>alert(1)</script>',
        body: '真实内容',
        bot: 'health-1',
        type: 'result',
        state: 'open',
        created: Date.now(),
      },
    ],
    jobs: [],
    goals: [],
    conversations: {},
    features: { habit_log: { records: [], summary: { totalDays: 3 } } },
    featureMeta: [
      { module: 'habit_log', title: '习惯记录', route: 'habit-log', bot: 'health-1', directActions: ['save'] },
    ],
    settings: { id: 'main', quietStart: 2, quietEnd: 8 },
    engines: { antigravity: true },
    installed: { antigravity: true },
    login: {},
  }

  await preview(action.key, res, realSnapshot)

  assert.equal(statusCode, 200)
  assert.match(headers['Content-Security-Policy'], /img-src data:/)
  assert.ok(html.includes('健康管家'), 'preview should include real bot name')
  assert.ok(html.includes('习惯记录'), 'preview should include real featureMeta title')
  assert.ok(html.includes('habit-log'), 'preview should include real featureMeta route')
  assert.ok(!html.includes('本周阅读回顾'), 'preview must not include hardcoded fake card')
  assert.ok(!html.includes('读书记录'), 'preview must not include hardcoded fake page')
  assert.ok(!html.includes('真实卡片 </script>'), 'raw </script> must be escaped inside inline JSON')
  assert.ok(html.includes('真实卡片 \\u003c/script\\u003e'), 'script tag should be unicode-escaped')
  assert.ok(html.includes('data:image/svg+xml;base64,'), 'mark.svg should be inlined as data URI')
  assert.ok(!html.includes('"/mark.svg"'), 'raw /mark.svg path should be replaced')
})

test.after(() => {
  try {
    db.close()
  } catch {}
  rmSync(tempData, { recursive: true, force: true })
})
