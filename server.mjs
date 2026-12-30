import { closeConversation, closeConversations } from './lib/conversation.mjs'
import { sessionView, resetSession } from './lib/continuity.mjs'
import { migrateLegacyMemory, memorySnapshot } from './lib/memory.mjs'
import {
  startMonitoring,
  batchDelay,
  reviewTick,
  checkinView,
  planReview,
  queueReview,
  cancelFollowup,
  forgetFollowup,
  scheduleOutcome,
  deferSuggestion,
} from './lib/checkins.mjs'
import {
  applyExtension,
  applyExtensionAsync,
  loadFeatures,
  featureAction,
  featureState,
  featureCatalog,
  verifyFeatures,
} from './lib/features.mjs'
import {
  extensionSnapshot,
  extensionAsset,
  syncExtension,
  syncDueExtensions,
  grantExtensionSecrets,
  setExtensionPin,
} from './lib/extensions.mjs'
import { redactSecrets } from './lib/secrets.mjs'
import {
  preview,
  approveChange,
  undoChange,
  site,
  actionFiles,
  resetDevWorkspace,
  hasDevWorkspace,
} from './lib/evolution.mjs'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { all, get, put, drop, check, seed, requireItem, transaction, revision } from './lib/store.mjs'
import {
  manage,
  applyLocal,
  undoAction,
  nextRun,
  settings,
  str,
  dayKey,
  parseDate,
  setWatchAnalyze,
} from './lib/domain.mjs'
import {
  installed,
  refreshEngines,
  preferredEngine,
  agySnapshot,
  refreshAgyUsage,
  refreshCodexQuota,
  usageSummary,
  listHostPlugins,
} from './lib/engines.mjs'
import { listEngineModels, validateEngineModel } from './lib/engine-model.mjs'
import { testHelperApi, routeRequestFast } from './lib/helper-api.mjs'
import { onActivity, inbox } from './lib/store.mjs'
import {
  enqueue,
  stopCard,
  steerCard,
  recover,
  supplement,
  dispatchAsyncDevelop,
  findActiveAsyncCoding,
  getLiveProgress,
  allLiveProgress,
  getLiveRevision,
  onLiveProgress,
} from './lib/agent.mjs'
import * as github from './lib/github.mjs'
import * as gmail from './lib/gmail.mjs'
import * as notion from './lib/notion.mjs'
import {
  recordSyncSuccess,
  recordSyncFailure,
  resetSyncHealth,
  connectorStatus,
} from './lib/syncruns.mjs'

const sseClients = new Set()
let sseHeartbeatTimer = null
let sseRevisionTimer = null
let lastBroadcastRevision = revision

function writeSse(res, event, data) {
  try {
    if (res.writableEnded || res.destroyed) return false
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    return true
  } catch {
    return false
  }
}

function broadcastSse(event, data) {
  if (!sseClients.size) return
  for (const client of [...sseClients]) {
    if (!writeSse(client, event, data)) {
      sseClients.delete(client)
      try {
        client.end()
      } catch {}
    }
  }
  if (!sseClients.size) stopSseTimers()
}

function broadcastStateIfChanged(force = false) {
  if (!sseClients.size) {
    lastBroadcastRevision = revision
    return
  }
  if (!force && revision === lastBroadcastRevision) return
  lastBroadcastRevision = revision
  broadcastSse('state', { revision, ts: Date.now() })
}

function ensureSseTimers() {
  if (!sseHeartbeatTimer) {
    sseHeartbeatTimer = setInterval(() => {
      if (!sseClients.size) return stopSseTimers()
      const line = `: ping ${Date.now()}\n\n`
      for (const client of [...sseClients]) {
        try {
          if (client.writableEnded || client.destroyed) sseClients.delete(client)
          else client.write(line)
        } catch {
          sseClients.delete(client)
        }
      }
      if (!sseClients.size) stopSseTimers()
    }, 20000)
    sseHeartbeatTimer.unref()
  }
  if (!sseRevisionTimer) {
    sseRevisionTimer = setInterval(() => {
      if (!sseClients.size) return stopSseTimers()
      broadcastStateIfChanged(false)
    }, 250)
    sseRevisionTimer.unref()
  }
}

function stopSseTimers() {
  if (sseHeartbeatTimer) {
    clearInterval(sseHeartbeatTimer)
    sseHeartbeatTimer = null
  }
  if (sseRevisionTimer) {
    clearInterval(sseRevisionTimer)
    sseRevisionTimer = null
  }
}

function closeSseClients() {
  stopSseTimers()
  for (const client of [...sseClients]) {
    try {
      client.end()
    } catch {}
  }
  sseClients.clear()
}

onLiveProgress((evt) => {
  if (!evt || !sseClients.size) return
  if (evt.type === 'progress') {
    broadcastSse('progress', { cardId: evt.cardId, bot: evt.bot, live: evt.live })
  } else if (evt.type === 'state') {
    broadcastStateIfChanged(true)
  }
})

process.once('exit', () => {
  closeSseClients()
  closeConversations()
})
const port = Number(process.env.OPENLIFE_PORT || 4317)
const token = randomUUID()
const instance = randomUUID()
const managed = process.env.OPENLIFE_MANAGED === '1' && !!process.send
let ready = false,
  updating = false,
  requests = 0,
  rollback
if (managed) process.on('disconnect', () => process.exit(1))
const origins = ['127.0.0.1', 'localhost'].map((host) => 'http://' + host + ':' + port)
const basicHeaders = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; connect-src 'self'; frame-src 'self'; font-src 'self'; img-src 'self' data:; frame-ancestors 'none'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'self'",
}
const files = {
  '/': ['web/index.html', 'text/html; charset=utf-8'],
  '/app.js': ['dist/app.js', 'text/javascript; charset=utf-8'],
  '/app.css': ['dist/app.css', 'text/css; charset=utf-8'],
  '/mark.svg': ['web/mark.svg', 'image/svg+xml'],
}
function snapshot() {
  const lists = ['bots', 'cards', 'jobs', 'goals']
  const data = Object.fromEntries(lists.map((k) => [k, all(k)]))
  data.bots = data.bots.map((b) => ({
    ...b,
    canDevelop: Boolean(b.canDevelop),
    projectPath: typeof b.projectPath === 'string' ? b.projectPath : '',
    allowedPlugins: Array.isArray(b.allowedPlugins) ? b.allowedPlugins : [],
    hasDevWorkspace: hasDevWorkspace(b.id),
  }))
  data.conversations = Object.fromEntries(
    data.bots.map((bot) => [bot.id, { ...sessionView(bot), review: checkinView(bot) }]),
  )
  data.goals = data.goals.map((g) => {
    const report = get('goalReviews', g.id + '/review')
    return { ...g, lastReview: report?.checked, digest: report?.digest, reviews: report?.history }
  })
  data.watches = all('watches').filter((w) => w.account === settings().github)
  data.features = featureState()
  data.featureMeta = featureCatalog()
  data.extensions = extensionSnapshot()
  data.memory = memorySnapshot()
  data.release = all('releases').at(-1)?.title
  data.cards = data.cards.map(({ files, photo, ...c }) => {
    const live = c.state === 'running' ? getLiveProgress(c.id) : null
    return {
      ...c,
      attachments: files?.map((f) => f.name),
      ...(live ? { live } : {}),
    }
  })
  const prefs = settings()
  const connectors = {
    github: {
      connected: !!prefs.github,
      account: prefs.github || '',
      ...connectorStatus('github', !!prefs.github),
    },
    gmail: {
      connected: !!prefs.gmail?.email,
      email: prefs.gmail?.email || '',
      watch: prefs.gmail?.watch !== false,
      query: prefs.gmail?.query || '',
      credentials: gmail.credentialsSummary(),
      auth: gmail.authStatus(),
      ...connectorStatus('gmail', !!prefs.gmail?.email),
    },
    notion: {
      connected: !!prefs.notion?.botId,
      workspaceName: prefs.notion?.workspaceName || '',
      name: prefs.notion?.name || '',
      watch: prefs.notion?.watch !== false,
      ...connectorStatus('notion', !!prefs.notion?.botId),
    },
  }
  return {
    ...data,
    settings: prefs,
    connectors,
    engines: installed,
    installed,
    preferredEngine: preferredEngine(),
    agy: agySnapshot(),
    usage: usageSummary(),
    login: github.loginStatus(),
  }
}
function changeCard({ id, op, text, outcome, time, until, files, photo, bot }) {
  const c = requireItem('cards', id)
  const finish = (result, extra = {}) =>
    put('cards', {
      ...c,
      state: 'done',
      result,
      files: [],
      photo: '',
      action: c.action?.photo ? { ...c.action, photo: '' } : c.action,
      pinned: false,
      ...extra,
    })
  if (op === 'undo') {
    check((c.state === 'done' || c.applied) && c.undoable && !c.undone && c.undo, '该操作无法撤销')
    const r = undoAction(c)
    return put('cards', {
      ...c,
      undone: true,
      undoable: false,
      ...(c.state !== 'done' ? { applied: false } : {}),
      result: '已撤销 · ' + (r?.result || '已恢复原状'),
    })
  }
  if (op === 'continue') {
    check(c.state === 'done', '只能继续已处理的事项')
    return enqueue({
      bot: c.bot,
      request: str(text, 16000),
      files,
      photo,
      parent: c.id,
      origin: '追问',
    })
  }
  if (op === 'stop') return stopCard(c)
  if (op === 'steer') return steerCard(c, str(text, 2000))
  if (op === 'reassign') {
    check(
      c.request && ['queued', 'running', 'open', 'suggested', 'error', 'cancelled'].includes(c.state),
      '无法改派这张卡片',
    )
    const target = requireItem('bots', bot)
    check(!target.paused && target.id !== c.bot, '请选择其他启用中的助手')
    const wasActive = ['queued', 'running'].includes(c.state)
    if (wasActive) stopCard(c)
    const fromBot = get('bots', c.bot)
    const child = enqueue({
      bot: target.id,
      request: c.request,
      files: c.files,
      photo: c.photo,
      origin: fromBot ? '从' + fromBot.name + '改派' : '改派任务',
    })
    forgetFollowup(c)
    return finish('已改派给' + target.name, { child: child.id, ...(wasActive ? { quiet: true } : {}) })
  }
  if (op === 'refreshAnswer') {
    check(
      !c.version && c.request && c.state === 'open' && ['ask', 'result'].includes(c.type) && !c.action,
      '这条答复已更新',
    )
    const child = enqueue({ bot: c.bot, request: c.request, parent: c.id, origin: '重试' })
    return finish('已用新版重新处理', { child: child.id })
  }
  if (op === 'retry') {
    check(c.state === 'error' || c.state === 'cancelled', '任务已重新运行')
    if (c.asyncCoding) {
      const botObj = requireItem('bots', c.bot)
      const parentObj = c.parent ? get('cards', c.parent) : c
      const dispatched = dispatchAsyncDevelop(botObj, parentObj, {
        task: c.request,
        request: c.request,
        surface: c.surface || 'full',
        title: c.title,
        ...(c.wipDir ? { resumeDir: c.wipDir } : {}),
      })
      if (dispatched.reused && dispatched.state === 'open') {
        return finish('该任务已生成待确认审批卡，请直接审阅', { child: dispatched.cardId })
      }
      if (dispatched.reused) {
        return finish('相同后台开发任务正在进行中，无需重复启动', { child: dispatched.cardId })
      }
      return finish('已重新启动后台开发', { child: dispatched.cardId })
    }
    const linkedCoding = c.child
      ? (() => {
          const linked = get('cards', c.child)
          return linked?.asyncCoding &&
            (linked.state === 'running' || (linked.state === 'open' && linked.type === 'app_edit'))
            ? linked
            : null
        })()
      : null
    const existingCoding =
      linkedCoding || findActiveAsyncCoding(c.bot, { task: c.request, parentId: c.id })
    if (existingCoding) {
      return finish(
        existingCoding.state === 'open'
          ? '后台开发已完成，请直接审阅审批卡'
          : '后台开发仍在进行中，无需重复启动',
        { child: existingCoding.id },
      )
    }
    const child = enqueue({
      bot: c.bot,
      request: c.request,
      files: c.files,
      photo: c.photo,
      trigger: c.trigger || (c.origin ? 'retry' : 'owner'),
      delegated: c.delegated,
      readOnly: c.readOnly,
      route: c.route?.slice(0, -1),
      report: c.report,
      reportTo: c.reportTo,
      parent: c.parent,
      jobId: c.jobId,
      goalId: c.goalId,
      manual: c.manual,
      targetDay: c.targetDay,
      origin: '重试',
    })
    if (c.reportTo) {
      const source = requireItem('cards', c.reportTo)
      const validChild =
        source.child === c.id || (Array.isArray(source.children) && source.children.includes(c.id))
      check(validChild, '调查已更新')
      const nextChildren = Array.isArray(source.children)
        ? source.children.map((cid) => (cid === c.id ? child.id : cid))
        : undefined
      put('cards', {
        ...source,
        child: source.child === c.id ? child.id : source.child,
        ...(nextChildren ? { children: nextChildren } : {}),
      })
    }
    return finish('已重新运行', { child: child.id })
  }
  if (op === 'reopen') {
    check(c.state === 'done' && !c.applied && !c.child, '无法重新开启该卡片')
    return put('cards', {
      ...c,
      state: c.type === 'suggestion' ? 'suggested' : 'open',
      result: '',
      until: null,
    })
  }
  if (op === 'feedback') {
    check(c.type === 'suggestion' && c.state === 'done')
    check(['有效', '部分有效', '无效', '尚不确定'].includes(outcome || '尚不确定'), '请选择效果')
    forgetFollowup(c)
    return put('cards', {
      ...c,
      outcome: outcome || '尚不确定',
      outcomeAt: Date.now(),
      feedback: str(text, 1200),
    })
  }
  if (op === 'dismiss' && ['uncertain', 'error', 'cancelled'].includes(c.state))
    return finish('已归档', { applied: true })
  check(['open', 'suggested'].includes(c.state), '这张卡片已处理')
  if (op === 'pin') return put('cards', { ...c, pinned: !c.pinned })
  if (op === 'snooze') {
    check(until === null || (Number.isSafeInteger(until) && until > Date.now()), '请选择未来的时间')
    if (c.type === 'suggestion') deferSuggestion(c, until)
    return put('cards', { ...c, until, alerted: !until })
  }
  if (c.clarification && ['approve', 'reply'].includes(op))
    check(!['queued', 'running'].includes(get('cards', c.clarification)?.state), '请等助手回答后再处理这张卡')
  if (op === 'reply' || op === 'accept') {
    if (op === 'accept') check(c.type === 'suggestion')
    forgetFollowup(c)
    if (op === 'accept') scheduleOutcome(c)
    const answer = op === 'accept' ? '采纳这条建议，请跟进。' + str(text, 3000, true) : str(text, 16000)
    const child = enqueue({
      bot: c.bot,
      request: answer,
      files,
      photo,
      parent: c.id,
      trigger: op === 'accept' ? 'accepted' : 'owner',
      origin: op === 'accept' ? '采纳建议' : '追问',
    })
    return finish(op === 'accept' ? '已采纳' : '已回复', { answer, child: child.id })
  }
  if (op === 'dismiss') {
    if (c.type === 'suggestion' || c.type === 'ask') forgetFollowup(c)
    return finish(c.action ? '已拒绝' : c.type === 'suggestion' ? '已谢绝' : '已处理')
  }
  if (op === 'approve' && c.action && !['github', 'gmail', 'notion', 'app_edit', 'ext_action', 'access'].includes(c.type)) {
    const result = c.type === 'local' ? applyExtension(c.bot, c.action) : applyLocal(c, { time })
    if (c.after) {
      const next = c.after
      check(
        next.self ? next.bot === c.bot : !c.route.includes(next.bot) && c.route.length < 3,
        '无法继续转交',
      )
      const child = enqueue({
        bot: next.bot,
        request: next.task,
        trigger: 'handoff',
        parent: c.id,
        route: next.self ? c.route.slice(0, -1) : c.route,
        origin: '批准后继续',
        delegated: true,
      })
      result.child = child.id
    }
    return finish(result.result, { ...result, applied: true })
  }
  throw new Error('操作不可用')
}

async function publishCard(id) {
  const card = transaction(() => {
    const c = requireItem('cards', id)
    check(c.state === 'open', '这张卡片已处理')
    if (c.type === 'github') {
      check(
        c.action?.account === settings().github && requireItem('bots', c.bot).github,
        '请检查 GitHub 连接和助手权限',
      )
    } else if (c.type === 'gmail') {
      check(
        c.action?.account === settings().gmail?.email && requireItem('bots', c.bot).gmail,
        '请检查 Gmail 连接和助手权限',
      )
    } else if (c.type === 'notion') {
      check(
        c.action?.workspace === settings().notion?.botId && requireItem('bots', c.bot).notion,
        '请检查 Notion 连接和助手权限',
      )
    } else if (c.type === 'ext_action') {
      check(c.action?.module && c.action?.action, '扩展操作参数无效')
      requireItem('bots', c.bot)
    } else {
      throw new Error('该卡片不支持外部发布')
    }
    return put('cards', { ...c, state: 'sending' })
  })
  const serviceName =
    card.type === 'gmail'
      ? 'Gmail'
      : card.type === 'notion'
        ? 'Notion'
        : card.type === 'ext_action'
          ? '扩展服务'
          : 'GitHub'
  try {
    let url = ''
    let result = '已发布'
    if (card.type === 'github') {
      url = await github.publish(card.action.account, card.action)
      result = '已发布'
    } else if (card.type === 'gmail') {
      url = await gmail.publish(card.action)
      result = card.action.operation === 'draft' ? '已保存草稿' : '已发送'
    } else if (card.type === 'notion') {
      url = await notion.publish(card.action)
      result = '已写入 Notion'
    } else {
      const extResult = await applyExtensionAsync(card.bot, card.action)
      url = extResult?.url || ''
      result = extResult?.result || '已完成'
    }
    return put('cards', { ...card, state: 'done', applied: true, url, result })
  } catch (error) {
    return put('cards', {
      ...card,
      state: 'uncertain',
      result: `无法确认发布结果，请在 ${serviceName} 核实。` + redactSecrets(error?.message || ''),
    })
  }
}

async function grantAccessCard({ cardId, values = {} } = {}) {
  const c = requireItem('cards', cardId)
  check(c.state === 'open' && c.type === 'access' && c.action, '这张授权卡片已处理或无效')
  const targetType = c.action.targetType
  const vals = values && typeof values === 'object' && !Array.isArray(values) ? values : {}

  if (targetType === 'extension') {
    grantExtensionSecrets(c.action.targetId, vals)
  } else if (targetType === 'notion') {
    const token = typeof vals.token === 'string' ? vals.token : ''
    const info = await notion.connect(token)
    transaction(() => {
      put('settings', {
        ...settings(),
        notion: {
          ...info,
          watch: true,
          connectedAt: Date.now(),
          lastSync: null,
          syncError: '',
        },
      })
      resetSyncHealth('notion')
    })
  } else if (targetType === 'gmail') {
    if (vals.rawJson || vals.clientId || vals.clientSecret) {
      gmail.saveCredentials({
        clientId: vals.clientId,
        clientSecret: vals.clientSecret,
        rawJson: vals.rawJson,
      })
    } else {
      check(
        settings().gmail?.email || gmail.credentialsSummary().configured,
        '请先填写 Google OAuth 凭据或完成 Gmail 授权',
      )
    }
  } else if (targetType === 'github') {
    check(installed.gh, '请先安装 GitHub CLI')
    const account = await github.identity()
    put('settings', { ...settings(), github: account, lastSync: null, syncError: '' })
  } else {
    throw new Error('不支持的授权目标类型')
  }

  return transaction(() => {
    const fresh = requireItem('cards', cardId)
    check(fresh.state === 'open' && fresh.type === 'access', '这张授权卡片已处理')
    let childId
    if (fresh.after) {
      const next = fresh.after
      const route = Array.isArray(fresh.route) ? fresh.route : [fresh.bot]
      check(
        next.self ? next.bot === fresh.bot : !route.includes(next.bot) && route.length < 3,
        '无法继续转交',
      )
      const child = enqueue({
        bot: next.bot,
        request: next.task,
        trigger: 'handoff',
        delegated: true,
        parent: fresh.id,
        route: next.self ? route.slice(0, -1) : route,
        origin: '授权完成，继续执行',
      })
      childId = child.id
    }
    const doneCard = put('cards', {
      ...fresh,
      state: 'done',
      applied: true,
      pinned: false,
      result: '已安全保存凭据',
      ...(childId ? { child: childId } : {}),
    })
    return { card: doneCard, ...(childId ? { child: childId } : {}) }
  })
}

let polling = false
async function pollWatches(force = false) {
  if (polling) return
  const account = settings().github
  if (!account) return
  let count = 0
  polling = true
  try {
    for (const w of all('watches')) {
      const bot = () => get('bots', w.bot)
      const allowed = () =>
        settings().github === account &&
        w.account === account &&
        bot()?.github &&
        !bot().paused &&
        get('watches', w.id)?.updated === w.updated
      const now = Date.now()
      if (!allowed() || (!force && w.attempt && now - w.attempt < 5 * 60000)) continue
      try {
        await github.assertAccount(account)
        const items = await github.newPulls(w)
        await github.assertAccount(account)
        if (!allowed()) continue
        transaction(() => {
          for (const item of items.reverse()) {
            const id = 'gh/' + account + '/' + w.repo + '/' + item.number
            const previous =
              get('cards', id) ||
              all('cards').find((c) => c.type === 'source' && c.id.toLowerCase() === id.toLowerCase())
            if (previous) continue
            count++
            const body =
              w.repo +
              ' #' +
              item.number +
              ' · ' +
              item.author +
              (item.branch ? ' → ' + item.branch : '') +
              '\n\n' +
              item.description
            put('cards', {
              id,
              type: 'source',
              bot: w.bot,
              state: 'open',
              title: item.title,
              origin: 'GitHub · 新 PR',
              body,
              url: item.url,
              repo: w.repo,
              number: item.number,
              sourceRepo: w.repo,
              sourceNumber: item.number,
              sourceTime: item.updated,
              watchId: w.id,
              analyze: !!w.analyze,
            })
          }
          put('watches', { ...w, attempt: now, checked: now, error: '' })
        })
      } catch {
        if (allowed())
          put('watches', { ...w, attempt: now, error: '读取失败，请核对仓库路径和账号权限。稍后会重试。' })
      }
    }
    return count
  } finally {
    polling = false
  }
}
let syncing = false
function githubOwner() {
  const bots = all('bots').filter((b) => b.github && !b.paused)
  return bots.find((b) => b.id === 'developer') || bots[0]
}
async function syncGithub() {
  check(!syncing, '正在同步，请稍后再试')
  const account = settings().github
  const owner = githubOwner()
  check(account && owner, '请先连接 GitHub 并在配置中允许一位助手访问')
  syncing = true
  try {
    const newCount = (await pollWatches(true)) || 0
    const updates = await github.githubUpdates(account)
    if (settings().github !== account || githubOwner()?.id !== owner.id) return
    transaction(() => {
      for (const item of updates) {
        let id = 'gh/' + account + '/' + item.repo + '/' + item.number
        const previous =
          get('cards', id) ||
          all('cards').find((c) => c.type === 'source' && c.id.toLowerCase() === id.toLowerCase())
        if (previous) id = previous.id
        if (previous?.sourceTime >= item.updated) continue
        put('cards', {
          id,
          created: previous?.created || Date.now(),
          type: 'source',
          bot: owner.id,
          state: 'open',
          title: item.title,
          origin: 'GitHub · ' + item.kind,
          body: item.repo + ' #' + item.number + ' · ' + item.author,
          url: item.url,
          repo: item.repo,
          number: item.number,
          sourceRepo: item.repo,
          sourceNumber: item.number,
          sourceTime: item.updated,
        })
      }
      put('settings', { ...settings(), lastSync: Date.now(), syncError: '' })
      recordSyncSuccess('github', updates.length + newCount)
    })
    return { count: updates.length + newCount }
  } catch (error) {
    if (settings().github === account) {
      put('settings', { ...settings(), syncError: '同步失败，请检查网络或账号授权' })
      recordSyncFailure('github', error)
    }
    throw error
  } finally {
    syncing = false
  }
}

let syncingGmail = false
function gmailOwner() {
  const bots = all('bots').filter((b) => b.gmail && !b.paused)
  return bots.find((b) => b.id === 'assistant') || bots[0]
}
async function syncGmail() {
  check(!syncingGmail, 'Gmail 正在同步，请稍后再试')
  const prefs = settings()
  const account = prefs.gmail?.email
  const owner = gmailOwner()
  check(account && owner, '请先连接 Gmail 并在配置中允许一位助手访问')
  syncingGmail = true
  try {
    const items = await gmail.syncRecent({ query: prefs.gmail?.query || '' })
    if (settings().gmail?.email !== account || gmailOwner()?.id !== owner.id) return
    let newCount = 0
    transaction(() => {
      for (const m of items.reverse()) {
        const id = 'gmail/' + account + '/' + m.id
        if (get('cards', id)) continue
        newCount++
        put('cards', {
          id,
          type: 'source',
          sourceKind: 'gmail',
          bot: owner.id,
          state: 'open',
          title: m.subject || '(无主题)',
          origin: 'Gmail · 新邮件',
          body: ['发件人：' + (m.from || '未知'), m.date ? '时间：' + m.date : '', '', m.snippet || '']
            .filter((line, idx) => line || idx === 2)
            .join('\n'),
          url: m.url,
          sourceTime: m.internalDate || m.date || Date.now(),
          proactiveNotice: true,
        })
      }
      const cur = settings()
      if (cur.gmail) put('settings', { ...cur, gmail: { ...cur.gmail, lastSync: Date.now(), syncError: '' } })
      recordSyncSuccess('gmail', newCount)
    })
    return { count: newCount }
  } catch (error) {
    if (settings().gmail?.email === account) {
      const cur = settings()
      if (cur.gmail) {
        put('settings', { ...cur, gmail: { ...cur.gmail, syncError: String(error?.message || '同步失败').slice(0, 200) } })
      }
      recordSyncFailure('gmail', error)
    }
    throw error
  } finally {
    syncingGmail = false
  }
}

let syncingNotion = false
function notionOwner() {
  const bots = all('bots').filter((b) => b.notion && !b.paused)
  return bots.find((b) => b.id === 'assistant') || bots[0]
}
async function syncNotion() {
  check(!syncingNotion, 'Notion 正在同步，请稍后再试')
  const prefs = settings()
  const botId = prefs.notion?.botId
  const owner = notionOwner()
  check(botId && owner, '请先连接 Notion 并在配置中允许一位助手访问')
  syncingNotion = true
  try {
    const sinceMs = Number(prefs.notion?.lastSync || Date.now() - 24 * 3600000)
    const items = await notion.syncRecent({ sinceMs })
    if (settings().notion?.botId !== botId || notionOwner()?.id !== owner.id) return
    let newCount = 0
    transaction(() => {
      for (const item of items.reverse()) {
        const id = 'notion/' + botId + '/' + item.id
        const prev = get('cards', id)
        if (prev?.sourceTime && prev.sourceTime >= item.lastEditedTime) continue
        newCount++
        put('cards', {
          id,
          created: prev?.created || Date.now(),
          type: 'source',
          sourceKind: 'notion',
          bot: owner.id,
          state: 'open',
          title: item.title || '无标题',
          origin: item.object === 'database' ? 'Notion · 数据库更新' : 'Notion · 页面更新',
          body: `${item.object === 'database' ? '数据库' : '页面'}已于 ${item.lastEditedTime || '近期'} 更新`,
          url: item.url,
          sourceTime: item.lastEditedTime || new Date().toISOString(),
        })
      }
      const cur = settings()
      if (cur.notion) put('settings', { ...cur, notion: { ...cur.notion, lastSync: Date.now(), syncError: '' } })
      recordSyncSuccess('notion', newCount)
    })
    return { count: newCount }
  } catch (error) {
    if (settings().notion?.botId === botId) {
      const cur = settings()
      if (cur.notion) {
        put('settings', { ...cur, notion: { ...cur.notion, syncError: String(error?.message || '同步失败').slice(0, 200) } })
      }
      recordSyncFailure('notion', error)
    }
    throw error
  } finally {
    syncingNotion = false
  }
}
async function act({ type, data = {} }) {
  if (typeof type === 'string' && type.startsWith('feature.')) return featureAction(type, data)
  if (type === 'refreshEngines') {
    refreshEngines()
    return { ok: true, installed: { ...installed }, preferred: preferredEngine() }
  }
  if (type === 'refreshAgyUsage') return refreshAgyUsage(true)
  if (type === 'resetSession') return resetSession(data.bot, { keepMemo: !!data.keepMemo })
  if (type === 'connect') {
    check(installed.gh, '请先安装 GitHub CLI')
    let account
    try {
      account = await github.identity()
    } catch {
      void github.startLogin()
      return { waiting: true }
    }
    put('settings', { ...settings(), github: account, lastSync: null, syncError: '' })
    return { account }
  }
  if (type === 'disconnect') {
    transaction(() => {
      for (const w of all('watches')) drop('watches', w.id)
      put('settings', { ...settings(), github: null, lastSync: null, syncError: '' })
      resetSyncHealth('github')
    })
    return {}
  }
  if (type === 'gmailSaveCredentials') {
    return gmail.saveCredentials(data)
  }
  if (type === 'gmailStartAuth') {
    return gmail.startAuth('http://127.0.0.1:' + port + '/oauth/gmail/callback')
  }
  if (type === 'gmailDisconnect') {
    gmail.disconnect()
    transaction(() => {
      put('settings', { ...settings(), gmail: null })
      resetSyncHealth('gmail')
    })
    return { connected: false }
  }
  if (type === 'gmailClearCredentials') {
    gmail.clearCredentials()
    transaction(() => {
      put('settings', { ...settings(), gmail: null })
      resetSyncHealth('gmail')
    })
    return { configured: false }
  }
  if (type === 'gmailSync') return syncGmail()
  if (type === 'gmailWatch') {
    const cur = settings()
    check(cur.gmail?.email, '请先连接 Gmail')
    const nextGmail = {
      ...cur.gmail,
      ...(data.watch !== undefined ? { watch: !!data.watch } : {}),
      ...(data.query !== undefined ? { query: str(String(data.query || ''), 300, true) } : {}),
    }
    put('settings', { ...cur, gmail: nextGmail })
    return { gmail: nextGmail }
  }
  if (type === 'notionConnect') {
    const info = await notion.connect(data.token)
    transaction(() => {
      put('settings', {
        ...settings(),
        notion: {
          ...info,
          watch: true,
          connectedAt: Date.now(),
          lastSync: null,
          syncError: '',
        },
      })
      resetSyncHealth('notion')
    })
    return info
  }
  if (type === 'notionDisconnect') {
    notion.disconnect()
    transaction(() => {
      put('settings', { ...settings(), notion: null })
      resetSyncHealth('notion')
    })
    return { connected: false }
  }
  if (type === 'notionSync') return syncNotion()
  if (type === 'notionWatch') {
    const cur = settings()
    check(cur.notion?.botId, '请先连接 Notion')
    const nextNotion = { ...cur.notion, watch: !!data.watch }
    put('settings', { ...cur, notion: nextNotion })
    return { notion: nextNotion }
  }
  if (type === 'testHelperApi') return testHelperApi(data)
  if (type === 'route') return routeRequestFast(data?.text, all('bots'))
  if (type === 'bot') {
    const payload = data && typeof data === 'object' ? { ...data } : {}
    let warning = ''
    const requestedModel = typeof payload.model === 'string' ? payload.model.trim() : ''
    if (requestedModel && ['codex', 'antigravity', 'claude'].includes(payload.engine)) {
      const valid = await validateEngineModel(payload.engine, requestedModel)
      if (!valid?.ok) {
        const err = new Error(valid?.error || '所选模型不可用，请重新选择')
        err.httpStatus = 400
        err.payload = {
          error: valid?.error || '所选模型不可用，请重新选择',
          models: valid?.models || [],
        }
        throw err
      }
      payload.model = valid.model ?? requestedModel
      if (valid.warning) warning = valid.warning
    }
    const saved = transaction(() => {
      const prevBot = payload?.id ? get('bots', payload.id) : null
      const result = manage('bot', payload)
      check(result, '操作不可用')
      if (
        prevBot &&
        (Boolean(result?.inheritEngineTools) !== Boolean(prevBot.inheritEngineTools) ||
          Boolean(result?.canDevelop) !== Boolean(prevBot.canDevelop) ||
          (result?.projectPath || '') !== (prevBot.projectPath || '') ||
          JSON.stringify(result?.allowedPlugins || []) !== JSON.stringify(prevBot.allowedPlugins || []) ||
          (result?.effort || '') !== (prevBot.effort || '') ||
          (result?.engine || '') !== (prevBot.engine || '') ||
          (result?.model || '') !== (prevBot.model || ''))
      ) {
        closeConversation(result.id)
      }
      return result
    })
    return warning ? { ...saved, warning } : saved
  }
  if (type === 'extSync') return syncExtension(data.id)
  if (type === 'extPin') return setExtensionPin(data.id, !!data.pin)
  if (type === 'resetDevWorkspace') {
    check(data?.botId, '请指定助手 ID')
    requireItem('bots', data.botId)
    closeConversation(data.botId)
    return resetDevWorkspace(data.botId)
  }
  if (type === 'grantAccess') return grantAccessCard(data)
  if (type === 'applySource') return approveChange(data.id, data.key)
  if (type === 'undoSource') return undoChange()
  if (type === 'sync') return syncGithub()
  if (type === 'publish') return publishCard(data.id)
  if (type === 'card' && data?.op === 'steer') {
    const c = requireItem('cards', data.id)
    return steerCard(c, str(data.text, 2000))
  }
  return transaction(() => {
    if (type === 'unwatch') {
      const w = requireItem('watches', data.id)
      check(w.account === settings().github)
      drop('watches', w.id)
      return { stopped: true }
    }
    if (type === 'watch_toggle') {
      const w = requireItem('watches', data.id)
      check(w.account === settings().github, '只能修改当前账号的仓库关注')
      const watch = setWatchAnalyze(w.id, data.analyze)
      return { watch }
    }
    if (type === 'cancelFollowup') return cancelFollowup(data.id)
    if (type === 'memory') return manage('memory', data)
    if (type === 'monitor') {
      check(typeof data.enabled === 'boolean')
      return put('settings', { ...settings(), proactive: data.enabled })
    }
    if (type === 'checkNow') {
      const bot = requireItem('bots', data.bot)
      return queueReview(bot, planReview(bot, Date.now(), true), enqueue)
    }
    if (type === 'supplement') return supplement(data)
    if (type === 'send')
      return enqueue({
        bot: !data.bot || data.bot === 'auto' ? 'assistant' : data.bot,
        request: data.text,
        goalId: data.goalId,
        files: data.files,
        photo: data.photo,
      })
    if (type === 'card') return changeCard(data)
    if (type === 'run') {
      const job = requireItem('jobs', data.id)
      check(!job.reviewGoal || job.enabled, '请先恢复回顾任务')
      const today = dayKey()
      const targetDay =
        typeof data.day === 'string' && data.day.trim() ? dayKey(parseDate(data.day.trim())) : today
      return enqueue({
        trigger: 'owner',
        manual: true,
        targetDay,
        bot: job.bot,
        request: job.prompt,
        origin: targetDay !== today ? `${job.title}（${targetDay}）` : job.title,
        jobId: job.id,
      })
    }
    const prevInherit = type === 'settings' ? settings()?.inheritEngineTools === true : null
    const result = manage(type, data)
    check(result, '操作不可用')
    if (type === 'settings' && (settings()?.inheritEngineTools === true) !== prevInherit) {
      closeConversations()
    }
    return result
  })
}
function json(res, data, status = 200) {
  res.writeHead(status, { ...basicHeaders, 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(data))
}
async function checkIdle() {
  const deadline = Date.now() + 2000
  while (requests > 1 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  check(requests <= 1, '有其他写入请求正在处理，请稍后再试。')
  check(github.loginStatus().status !== 'waiting', '正在等待 GitHub 登录授权，请完成后再试。')
  check(gmail.authStatus().status !== 'waiting', '正在等待 Gmail OAuth 授权，请完成后再试。')
  const sending = all('cards').find((c) => c.state === 'sending')
  check(!sending, '正在向外部服务发布内容，请等待完成后再试。')
  const activeOwner = all('cards').find((c) => c.state === 'running' && c.trigger === 'owner')
  if (activeOwner) {
    const botName = get('bots', activeOwner.bot)?.name || activeOwner.bot
    check(false, `助手「${botName}」正在回复中，请等本轮完成后再试。`)
  }
}
const server = createServer(async (req, res) => {
  const write = req.method !== 'GET'
  if (write) requests++
  try {
    const origin = 'http://' + req.headers.host
    check(
      origins.includes(origin) && (!req.headers.origin || req.headers.origin === origin),
      '只允许本机访问',
    )
    check(
      !['cross-site', 'same-site'].includes(req.headers['sec-fetch-site']) ||
        req.headers['sec-fetch-mode'] === 'navigate',
      '拒绝跨站访问',
    )
    if (write) check(ready && !updating, '正在更新工作台，请稍后再试')
    if (req.method === 'GET' && /^\/preview\/[a-f0-9-]+$/.test(req.url))
      return await preview(req.url.slice(9), res, snapshot())
    if (req.method === 'GET' && Object.hasOwn(files, req.url)) {
      const [path, mime] = files[req.url]
      const bytes = await readFile(join(site, path))
      res.writeHead(200, { ...basicHeaders, 'Content-Type': mime })
      return res.end(req.url === '/' ? bytes.toString().replace('CSRF_TOKEN', token) : bytes)
    }
    if (req.method === 'GET' && req.url.startsWith('/ext/')) {
      const match = req.url.match(/^\/ext\/([a-z][a-z0-9_-]{0,40})\/page\.(js|css)(?:\?[^#]*)?$/)
      const asset = match ? extensionAsset(match[1], match[2]) : null
      if (!asset) {
        res.writeHead(404, { ...basicHeaders, 'Content-Type': 'text/plain; charset=utf-8' })
        return res.end('Not Found')
      }
      res.writeHead(200, { ...basicHeaders, 'Content-Type': asset.contentType })
      return res.end(asset.body)
    }
    if (req.method === 'GET' && req.url === '/health')
      return json(res, { app: 'openlife', instance, ready, rollback })
    if (req.method === 'GET' && req.url.startsWith('/oauth/gmail/callback')) {
      const esc = (s) =>
        String(s ?? '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
      const htmlPage = (title, msg, ok) => {
        res.writeHead(ok ? 200 : 400, { ...basicHeaders, 'Content-Type': 'text/html; charset=utf-8' })
        res.end(
          `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${esc(title)}</title><style>body{font-family:system-ui,sans-serif;max-width:460px;margin:14vh auto;padding:24px;color:#181e2a;background:#f7f8fa}main{background:#fff;border:1px solid #e5e7eb;border-radius:14px;padding:28px;box-shadow:0 4px 20px rgba(0,0,0,.04)}h1{font-size:18px;margin:0 0 10px}p{font-size:14px;color:#4b5563;line-height:1.6;margin:0 0 20px}a{display:inline-block;padding:8px 14px;border-radius:8px;background:#181e2a;color:#fff;text-decoration:none;font-size:13px}</style></head><body><main><h1>${esc(title)}</h1><p>${esc(msg)}</p><a href="/">返回 OpenLife</a></main></body></html>`,
        )
      }
      try {
        const parsed = new URL(req.url, origin)
        const result = await gmail.completeAuth({
          code: parsed.searchParams.get('code') || '',
          state: parsed.searchParams.get('state') || '',
          error: parsed.searchParams.get('error') || '',
        })
        transaction(() => {
          const cur = settings()
          put('settings', {
            ...cur,
            gmail: {
              email: result.email,
              connectedAt: Date.now(),
              watch: cur.gmail?.watch !== false,
              query: cur.gmail?.query || '',
              lastSync: null,
              syncError: '',
            },
          })
          resetSyncHealth('gmail')
        })
        return htmlPage('Gmail 已连接', `已成功绑定 ${result.email}，你可以关闭此标签页并返回 OpenLife。`, true)
      } catch (err) {
        return htmlPage('Gmail 授权未完成', String(err?.message || '请返回 OpenLife 重新发起授权'), false)
      }
    }
    const parsedUrl = new URL(req.url, origin)
    if (req.method === 'GET' && parsedUrl.pathname === '/api/events') {
      const sseToken = req.headers['x-openlife'] || parsedUrl.searchParams.get('token') || ''
      check(sseToken === token, '服务已重新启动，请刷新页面')
      check(sseClients.size < 32, '实时连接数已达上限，请关闭多余标签页')
      req.socket?.setTimeout?.(0)
      res.writeHead(200, {
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer',
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      })
      res.flushHeaders?.()
      sseClients.add(res)
      lastBroadcastRevision = revision
      ensureSseTimers()
      const cleanup = () => {
        if (!sseClients.delete(res)) return
        if (!sseClients.size) stopSseTimers()
      }
      req.on('close', cleanup)
      res.on('close', cleanup)
      res.on('error', cleanup)
      writeSse(res, 'ready', { revision, live: allLiveProgress(), ts: Date.now() })
      return
    }
    check(req.headers['x-openlife'] === token, '服务已重新启动，请刷新页面')
    if (req.method === 'GET' && parsedUrl.pathname === '/api/models') {
      const engine = (parsedUrl.searchParams.get('engine') || '').trim()
      check(['codex', 'antigravity', 'claude'].includes(engine), '请选择有效引擎（codex / antigravity / claude）')
      const refresh =
        parsedUrl.searchParams.get('refresh') === '1' || parsedUrl.searchParams.get('refresh') === 'true'
      const modelsResult = await listEngineModels(engine, { refresh })
      return json(res, modelsResult)
    }
    if (req.method === 'GET' && parsedUrl.pathname === '/api/host-plugins') {
      const engine = (parsedUrl.searchParams.get('engine') || 'codex').trim()
      return json(res, listHostPlugins(engine))
    }
    if (req.method === 'GET' && (parsedUrl.pathname === '/api' || parsedUrl.pathname === '/api/state')) {
      const login = github.loginStatus()
      const gmailAuth = gmail.authStatus()
      const agy = agySnapshot()
      const tag =
        '"' +
        [
          revision,
          getLiveRevision(),
          login.status,
          Boolean(login.code),
          gmailAuth.status,
          Number(!!installed.codex),
          Number(!!installed.claude),
          Number(!!installed.antigravity),
          Number(!!installed.gh),
          agy.quota.fetchedAt,
          agy.codexQuota?.updatedAt || 0,
          Math.floor(Date.now() / 60000),
        ].join('-') +
        '"'
      res.setHeader('ETag', tag)
      if (req.headers['if-none-match'] === tag) {
        res.writeHead(304, basicHeaders)
        return res.end()
      }
      return json(res, snapshot())
    }
    check(
      req.method === 'POST' && req.url === '/api' && req.headers['content-type'] === 'application/json',
      '无效的请求',
    )
    let body = ''
    req.setEncoding('utf8')
    for await (const chunk of req) {
      body += chunk
      check(body.length < 2300000, '提交的内容过大')
    }
    const payload = JSON.parse(body)
    check(!updating && ready, '正在更新工作台，请稍后再试')
    if (payload.type === 'shutdown') {
      await checkIdle()
      ready = false
      clearInterval(interval)
      closeSseClients()
      json(res, { stopping: true })
      server.close(() => process.exit(0))
      return
    }
    if (['applySource', 'undoSource'].includes(payload.type)) {
      const source = payload.type === 'applySource' ? requireItem('cards', payload.data?.id) : null
      const affected = source
        ? actionFiles(source.action)
        : Object.keys(all('releases').at(-1)?.patch || {})
      if (affected?.some((f) => f.includes('/') || f === 'server.mjs')) await checkIdle()
      updating = true
      let restart = false
      try {
        const result = await act(payload)
        if (result.restarting) {
          restart = true
          ready = false
          clearInterval(interval)
          const shutdown = () => {
            closeSseClients()
            server.close(() => process.exit(75))
            setTimeout(() => process.exit(75), 1500).unref()
          }
          res.once('close', shutdown)
          if (res.destroyed) shutdown()
          return json(res, { result: { ...result, instance } })
        }
        broadcastStateIfChanged(false)
        return json(res, { result, state: snapshot() })
      } finally {
        if (!restart) updating = false
      }
    }
    const result = await act(payload)
    broadcastStateIfChanged(false)
    json(res, {
      result,
      ...(result && typeof result === 'object' && result.warning ? { warning: result.warning } : {}),
      state: snapshot(),
    })
  } catch (error) {
    if (error?.payload && typeof error.payload === 'object') {
      json(
        res,
        {
          ...error.payload,
          error: redactSecrets(error.payload.error || error.message || '请求失败'),
        },
        error.httpStatus || 400,
      )
    } else {
      json(res, { error: redactSecrets(error?.message || '请求失败') }, 400)
    }
  } finally {
    if (write) requests--
  }
})

let lastReview = 0,
  lastPrune = 0
let lastSyncAttempt = 0,
  lastGmailSyncAttempt = 0,
  lastNotionSyncAttempt = 0,
  interval
function tick(starting = false) {
  if ((!ready && !starting) || updating) return
  const now = new Date()
  for (const job of all('jobs')) {
    if (get('bots', job.bot)?.paused || !job.enabled || !job.next || job.next > now.getTime()) continue
    transaction(() => {
      const fresh = requireItem('jobs', job.id)
      if (fresh.next !== job.next || !fresh.enabled) return
      if (!inbox.scheduled(job))
        enqueue({
          trigger: 'schedule',
          bot: job.bot,
          request: job.prompt,
          origin: job.title,
          jobId: job.id,
          scheduledAt: job.next,
        })
      const recurring = job.repeat !== 'once'
      put('jobs', {
        ...job,
        lastRun: Date.now(),
        enabled: recurring,
        next: recurring ? nextRun(job, now) : job.next,
      })
    })
  }
  if (
    settings().github &&
    githubOwner() &&
    Date.now() - Math.max(lastSyncAttempt, settings().lastSync || 0) > 1800000
  ) {
    lastSyncAttempt = Date.now()
    syncGithub().catch(() => {})
  }
  if (
    settings().gmail?.email &&
    settings().gmail?.watch !== false &&
    gmailOwner() &&
    Date.now() - Math.max(lastGmailSyncAttempt, settings().gmail?.lastSync || 0) > 600000
  ) {
    lastGmailSyncAttempt = Date.now()
    syncGmail().catch(() => {})
  }
  if (
    settings().notion?.botId &&
    settings().notion?.watch !== false &&
    notionOwner() &&
    Date.now() - Math.max(lastNotionSyncAttempt, settings().notion?.lastSync || 0) > 900000
  ) {
    lastNotionSyncAttempt = Date.now()
    syncNotion().catch(() => {})
  }
  const timersDue = +now - lastReview > 59000
  if (timersDue) {
    lastReview = +now
    void pollWatches().catch(() => {})
    void syncDueExtensions(+now).catch(() => {})
    if (installed.codex) void refreshCodexQuota().catch(() => {})
    reviewTick(enqueue, +now)
  }
  if (+now - lastPrune >= 86400000) {
    inbox.prune(+now)
    lastPrune = +now
  }
  const alerts = all('cards').filter(
    (c) =>
      !c.alerted &&
      !get('bots', c.bot)?.paused &&
      (c.until
        ? c.until <= Date.now() && ['open', 'suggested'].includes(c.state)
        : !c.starter &&
          (['error', 'uncertain'].includes(c.state) ||
            (c.state === 'open' && (c.action || c.type === 'ask' || c.watchId || c.proactiveNotice)))),
  )
  if (!alerts.length) return
  if (settings().notify) {
    if (process.env.OPENLIFE_DESKTOP === '1') {
      const first = alerts[0]
      const body =
        alerts.length === 1 && first?.title
          ? first.title.slice(0, 120)
          : `有 ${alerts.length} 条新的动态或待处理事项，点击打开 OpenLife 查看。`
      console.log('[openlife:notify] ' + JSON.stringify({ title: 'OpenLife', body, count: alerts.length }))
    } else if (process.platform === 'win32') {
      const script = `Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    $notice = New-Object System.Windows.Forms.NotifyIcon
    $notice.Icon = [System.Drawing.SystemIcons]::Information
    $notice.Visible = $true
    $notice.ShowBalloonTip(6000, 'OpenLife', '有新的动态或事项，请打开 OpenLife 查看。', [System.Windows.Forms.ToolTipIcon]::Info)
    Start-Sleep -Seconds 8
    $notice.Dispose()`
      spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
        { windowsHide: true, stdio: 'ignore' },
      ).on('error', () => {})
    }
  }
  for (const card of alerts) put('cards', { ...card, alerted: true })
}
async function initialize() {
  seed(preferredEngine())
  migrateLegacyMemory()
  await loadFeatures()
  JSON.stringify(snapshot())
}
export async function simulate() {
  check(process.env.OPENLIFE_REHEARSAL === '1', '仅允许在试运行中执行')
  await initialize()
  await verifyFeatures()
  const data = JSON.parse(JSON.stringify(snapshot()))
  check(data.bots?.length && data.settings && Array.isArray(data.cards) && data.memory, '快照自检失败')
}
function activate(message) {
  if (message?.rollback) {
    rollback = message.rollback.id
    const card = message.rollback.card && get('cards', message.rollback.card)
    if (card) put('cards', { ...card, result: '启动检查失败，已恢复更新前的源码和数据库。' })
  }
  startMonitoring()
  if (installed.antigravity) {
    void refreshAgyUsage().catch(() => {})
  }
  if (installed.codex) {
    void refreshCodexQuota().catch(() => {})
  }
  // Wake directly after a burst of writes. The slower timer above also
  // picks up work after restarts, quiet hours and busy sessions.
  let wake
  onActivity(() => {
    clearTimeout(wake)
    wake = setTimeout(() => {
      if (ready && !updating) reviewTick(enqueue, Date.now(), true)
    }, batchDelay + 50).unref()
  })
  recover()
  tick(true)
  interval = setInterval(tick, 10000)
  if (managed) {
    process.once('message', (ack) => {
      if (ack.type === 'commit') ready = true
    })
    process.send({ type: 'started' })
  } else ready = true
  console.log('OpenLife  http://127.0.0.1:' + port)
}
if (process.env.OPENLIFE_REHEARSAL !== '1') {
  server.listen(port, '127.0.0.1', async () => {
    await initialize()
    if (managed) {
      process.once('message', (message) => {
        if (message.type === 'activate') activate(message)
      })
      process.send({ type: 'ready', instance })
    } else activate()
  })
}
