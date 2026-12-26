import { historyStatus, refreshHistory } from './lib/history.mjs'
import { closeConversations } from './lib/conversation.mjs'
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
  loadFeatures,
  featureAction,
  featureState,
  featureCatalog,
  verifyFeatures,
} from './lib/features.mjs'
import { preview, approveChange, undoChange, site, actionFiles } from './lib/evolution.mjs'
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
} from './lib/engines.mjs'
import { onActivity, inbox } from './lib/store.mjs'
import { enqueue, stopCard, recover, supplement } from './lib/agent.mjs'
import * as github from './lib/github.mjs'

process.once('exit', closeConversations)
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
  data.conversations = Object.fromEntries(
    data.bots.map((bot) => [bot.id, { ...sessionView(bot), review: checkinView(bot) }]),
  )
  data.goals = data.goals.map((g) => {
    const report = get('goalReviews', g.id + '/review')
    return { ...g, lastReview: report?.checked, digest: report?.digest, reviews: report?.history }
  })
  data.historyStatus = historyStatus()
  data.watches = all('watches').filter((w) => w.account === settings().github)
  data.features = featureState()
  data.featureMeta = featureCatalog()
  data.memory = memorySnapshot()
  data.release = all('releases').at(-1)?.title
  data.cards = data.cards.map(({ files, photo, ...c }) => ({
    ...c,
    attachments: files?.map((f) => f.name),
  }))
  return {
    ...data,
    settings: settings(),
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
    const child = enqueue({
      bot: c.bot,
      request: c.request,
      files: c.files,
      photo: c.photo,
      trigger: c.trigger || (c.origin ? 'retry' : 'owner'),
      delegated: c.delegated,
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
  if (op === 'approve' && c.action && !['github', 'app_edit'].includes(c.type)) {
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
    check(
      c.state === 'open' &&
        c.type === 'github' &&
        c.action?.account === settings().github &&
        requireItem('bots', c.bot).github,
      '请检查 GitHub 连接和助手权限',
    )
    return put('cards', { ...c, state: 'sending' })
  })
  try {
    const url = await github.publish(card.action.account, card.action)
    return put('cards', { ...card, state: 'done', applied: true, url, result: '已发布' })
  } catch (error) {
    return put('cards', {
      ...card,
      state: 'uncertain',
      result: '无法确认发布结果，请在 GitHub 核实。' + error.message,
    })
  }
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
    })
    return { count: updates.length + newCount }
  } catch (error) {
    if (settings().github === account)
      put('settings', { ...settings(), syncError: '同步失败，请检查网络或账号授权' })
    throw error
  } finally {
    syncing = false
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
  if (type === 'refreshHistory') {
    check(settings().obeliskEnabled !== false, '已关闭跨工具历史对话检索，如需更新索引请先在配置中开启')
    check(
      all('bots').some((b) => !b.paused && b.historyProject),
      '请先在助手配置中授权项目',
    )
    const status = await refreshHistory()
    return { indexed: !!status?.indexed, ...status }
  }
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
    })
    return {}
  }
  if (type === 'applySource') return approveChange(data.id, data.key)
  if (type === 'undoSource') return undoChange()
  if (type === 'sync') return syncGithub()
  if (type === 'publish') return publishCard(data.id)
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
    const result = manage(type, data)
    check(result, '操作不可用')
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
  const sending = all('cards').find((c) => c.state === 'sending')
  check(!sending, '正在向 GitHub 发布内容，请等待完成后再试。')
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
    if (req.method === 'GET' && req.url === '/health')
      return json(res, { app: 'openlife', instance, ready, rollback })
    check(req.headers['x-openlife'] === token, '服务已重新启动，请刷新页面')
    if (req.method === 'GET' && req.url === '/api') {
      const login = github.loginStatus()
      const agy = agySnapshot()
      const tag =
        '"' +
        [
          revision,
          login.status,
          Boolean(login.code),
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
            server.close(() => process.exit(75))
            setTimeout(() => process.exit(75), 1500).unref()
          }
          res.once('close', shutdown)
          if (res.destroyed) shutdown()
          return json(res, { result: { ...result, instance } })
        }
        return json(res, { result, state: snapshot() })
      } finally {
        if (!restart) updating = false
      }
    }
    const result = await act(payload)
    json(res, { result, state: snapshot() })
  } catch (error) {
    json(res, { error: error.message }, 400)
  } finally {
    if (write) requests--
  }
})

let lastReview = 0,
  lastPrune = 0
let lastSyncAttempt = 0,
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
  const timersDue = +now - lastReview > 59000
  if (timersDue) {
    lastReview = +now
    void pollWatches().catch(() => {})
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
