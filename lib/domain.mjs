import { existsSync, statSync } from 'node:fs'
import { isAbsolute, normalize } from 'node:path'
import { check, all, get, put, drop, requireItem, stamp, db, transaction } from './store.mjs'
import { validateWrite, resolveRepo } from './github.mjs'
import * as gmail from './gmail.mjs'
import * as notion from './notion.mjs'
import {
  goalProposal,
  progressProposal,
  saveGoal,
  addProgress,
  removeGoalLinks,
  reviewJob,
  completeGoal,
  reopenGoal,
  deleteGoal,
  removeProgress,
} from './goals.mjs'
import { listMemory, upsertMemory, removeMemory, undoMemory } from './memory.mjs'
import { featureCatalog, undoExtension } from './features.mjs'
import { getSecret, setSecret, deleteSecret } from './secrets.mjs'

function sanitizeHelperApi(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  return {
    enabled: Boolean(src.enabled),
    baseUrl: String(src.baseUrl || '').trim(),
    model: String(src.model || '').trim(),
    hasApiKey: Boolean(getSecret('helperApiKey')),
  }
}

export function setHelperApiKey(apiKey) {
  const trimmed = typeof apiKey === 'string' ? apiKey.trim() : ''
  if (!trimmed) deleteSecret('helperApiKey')
  else setSecret('helperApiKey', trimmed)
  return Boolean(trimmed)
}

export function clearHelperApiKey() {
  deleteSecret('helperApiKey')
}

export const settings = () => {
  const row = get('settings', 'main')
  if (!row) return row
  return {
    ...row,
    allowSelfEdit: row.allowSelfEdit !== false,
    inheritEngineTools: row.inheritEngineTools === true,
    coderEffort: ['low', 'medium', 'high'].includes(row.coderEffort) ? row.coderEffort : 'medium',
    autoStepDown: row.autoStepDown !== false,
    helperApi: sanitizeHelperApi(row.helperApi),
  }
}
export function str(value, max = 12000, optional = false) {
  const text = typeof value === 'string' ? value.trim() : ''
  check(optional || text, '请填写必填内容')
  check(text.length <= max, '内容过长，请缩短到 ' + max + ' 字以内')
  return text
}
export function dayKey(d = new Date()) {
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-')
}
export function parseDate(day, time = '12:00') {
  const date = new Date(day + 'T' + time + ':00')
  check(
    /^\d{4}-\d{2}-\d{2}$/.test(day) && /^([01]\d|2[0-3]):[0-5]\d$/.test(time) && dayKey(date) === day,
    '请检查日期和时间',
  )
  return date
}
export function nextRun(job, now = new Date()) {
  let at = parseDate(job.day || dayKey(now), job.time)
  if (job.repeat === 'once') return at.getTime()
  if (job.repeat === 'monthly') {
    const base = new Date(Math.max(+at, +now))
    for (let i = 0; i < 3; i++) {
      const day = Math.min(job.monthDay, new Date(base.getFullYear(), base.getMonth() + i + 1, 0).getDate())
      const candidate = parseDate(dayKey(new Date(base.getFullYear(), base.getMonth() + i, day)), job.time)
      if (candidate >= at && candidate > now) return +candidate
    }
    throw Error('月度安排日期无效')
  }
  if (job.repeat === 'interval') {
    const dayNumber = (d) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000
    const delta = Math.max(0, dayNumber(now) - dayNumber(at))
    at.setDate(at.getDate() + Math.floor(delta / job.interval) * job.interval)
    if (at <= now) at.setDate(at.getDate() + job.interval)
    return +at
  }
  if (at <= now) {
    at = parseDate(dayKey(now), job.time)
    if (at <= now) at.setDate(at.getDate() + 1)
    if (job.repeat === 'weekly') {
      const diff = (parseDate(job.day).getDay() - at.getDay() + 7) % 7
      at.setDate(at.getDate() + diff)
    }
  }
  return at.getTime()
}
export function schedule(a) {
  const job = {
    title: str(a.title, 100),
    ...(a.goalId ? { goalId: str(a.goalId, 100) } : {}),
    prompt: str(a.prompt, 4000),
    repeat: a.repeat,
    day: a.day || dayKey(),
    time: a.time,
    ...(a.background === true ? { background: true } : {}),
  }
  check(['once', 'daily', 'weekly', 'monthly', 'interval'].includes(job.repeat), '请选择重复方式')
  if (job.repeat === 'monthly') {
    job.monthDay = Number(a.monthDay ?? parseDate(job.day).getDate())
    check(Number.isInteger(job.monthDay) && job.monthDay >= 1 && job.monthDay <= 31, '每月日期无效')
  }
  if (job.repeat === 'interval') {
    job.interval = Number(a.interval)
    check(Number.isInteger(job.interval) && job.interval >= 1 && job.interval <= 365, '间隔应为 1 至 365 天')
  }
  if (!job.time && job.repeat === 'once') {
    parseDate(job.day)
    return { ...job, time: '', enabled: true, next: null }
  }
  const next = nextRun(job)
  check(next > Date.now(), '请选未来的时间')
  return { ...job, next, enabled: true }
}
export function photoData(value) {
  if (!value) return ''
  check(
    typeof value === 'string' &&
      value.length < 1600000 &&
      /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(value),
    '请选择较小的 JPEG 照片',
  )
  return value
}
export const BOT_ICONS = [
  'leaf',
  'code',
  'health',
  'book',
  'mail',
  'news',
  'wallet',
  'calendar',
  'sparkles',
  'compass',
  'coffee',
  'apple',
  'cloud',
  'music',
  'star',
]

const BOT_ICON_ROTATION = [
  'sparkles',
  'compass',
  'coffee',
  'cloud',
  'book',
  'code',
  'health',
  'news',
  'music',
  'wallet',
]

const BOT_ICON_RULES = [
  ['code', /coding|code|dev|program|git|pr|bug|代码|编程|开发|工程|仓库|技术|程序员|脚本|架构/i],
  ['health', /health|sleep|diet|fitness|workout|sport|medical|健康|睡眠|饮食|健身|运动|体重|医疗|作息/i],
  ['mail', /mail|email|gmail|inbox|outlook|letter|邮件|邮箱|收件|发信/i],
  ['news', /news|brief|digest|rss|report|新闻|简报|早报|晚报|资讯|热点|日报|动态|推送/i],
  ['wallet', /wallet|money|cost|finance|budget|pay|subscri|expense|订阅|开销|财务|预算|支出|记账|费用|消费|账本|账单|省钱/i],
  ['book', /study|learn|read|book|exam|course|review|note|学习|复习|阅读|读书|考试|课程|笔记|知识|论文|备考|英语/i],
  ['calendar', /calendar|schedule|plan|todo|remind|日程|日历|计划|安排|提醒|待办|行程|会议/i],
  ['leaf', /chef|life|home|garden|plant|总助|管家|统筹|生活|日常|厨房|植/i],
  ['music', /music|audio|song|podcast|音乐|音频|播客|歌单|声音/i],
  ['cloud', /cloud|weather|sync|server|deploy|云|天气|同步|服务器|部署|运维/i],
  ['compass', /travel|trip|guide|explore|research|search|旅行|出行|攻略|探索|调研|搜索|导航/i],
  ['coffee', /coffee|chat|casual|relax|咖啡|闲聊|陪伴|随笔|摸鱼/i],
]

export function inferBotIcon(name = '', role = '', existingBots = []) {
  const hay = `${name || ''} ${role || ''}`.trim()
  if (hay) {
    for (const [icon, re] of BOT_ICON_RULES) {
      if (re.test(hay)) return icon
    }
  }
  const used = new Set(
    (Array.isArray(existingBots) ? existingBots : [])
      .filter((b) => b && !b.paused && b.icon)
      .map((b) => b.icon),
  )
  const unused = BOT_ICON_ROTATION.find((icon) => !used.has(icon))
  if (unused) return unused
  let hash = 0
  for (const ch of String(name || 'bot')) hash = (hash * 31 + ch.codePointAt(0)) >>> 0
  return BOT_ICON_ROTATION[hash % BOT_ICON_ROTATION.length]
}

export function normalizeBotIcon(icon, name = '', role = '', existingBots = []) {
  if (typeof icon === 'string') {
    const trimmed = icon.trim()
    if (BOT_ICONS.includes(trimmed)) return trimmed
  }
  return inferBotIcon(name, role, existingBots)
}

const SAFE_PLUGIN_RE = /^[a-zA-Z0-9._-]+$/

function normalizeProjectPath(value) {
  if (value === undefined) return undefined
  const trimmed = str(value, 500, true)
  if (!trimmed) return ''
  check(isAbsolute(trimmed), '本地项目目录须为绝对路径')
  check(existsSync(trimmed) && statSync(trimmed).isDirectory(), '本地项目目录不存在或不是文件夹')
  return normalize(trimmed)
}

function normalizeAllowedPlugins(value) {
  if (value === undefined) return undefined
  check(Array.isArray(value), '放行插件列表格式有误')
  const out = []
  const seen = new Set()
  for (const item of value) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed || !SAFE_PLUGIN_RE.test(trimmed)) continue
    const key = trimmed.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(trimmed)
    if (out.length >= 20) break
  }
  return out
}

export function developerBots(bots = all('bots')) {
  return (Array.isArray(bots) ? bots : []).filter((b) => b && !b.paused && b.canDevelop === true)
}

export function botCanDevelop(bot, bots = all('bots')) {
  if (!bot) return false
  const devs = developerBots(bots)
  if (devs.length > 0) return bot.canDevelop === true
  return bot.id === 'assistant'
}

export function saveBot(b) {
  const old = b.id ? requireItem('bots', b.id) : {}
  const { historyProject: _legacyHistoryProject, ...cleanOld } = old
  const name = str(b.name, 20)
  check(!all('bots').some((bot) => bot.name === name && bot.id !== old.id), '这个名字已经在使用')
  if (!b.id) check(all('bots').length < 24, '最多创建 24 位助手')
  check(['codex', 'claude', 'antigravity'].includes(b.engine), '请选择引擎')
  const model = str(b.model, 120, true)
  check(!model || /^[^\s-][^\r\n\0]*$/.test(model), '模型名称格式有误')
  const effort = b.effort === undefined ? old.effort || '' : str(b.effort, 20, true)
  check(['', 'low', 'medium', 'high'].includes(effort), '请选择有效的思考强度')
  const coderEffort = b.coderEffort === undefined ? old.coderEffort || '' : str(b.coderEffort, 20, true)
  check(['', 'low', 'medium', 'high'].includes(coderEffort), '请选择有效的源码开发思考强度')
  const inheritEngineTools =
    b.inheritEngineTools === undefined ? Boolean(old.inheritEngineTools) : !!b.inheritEngineTools
  const canDevelop = b.canDevelop === undefined ? Boolean(old.canDevelop) : Boolean(b.canDevelop)
  const projectPath =
    b.projectPath === undefined ? old.projectPath || '' : normalizeProjectPath(b.projectPath)
  const allowedPlugins =
    b.allowedPlugins === undefined
      ? Array.isArray(old.allowedPlugins)
        ? normalizeAllowedPlugins(old.allowedPlugins)
        : []
      : normalizeAllowedPlugins(b.allowedPlugins)
  const checkinCadence = b.checkinCadence === undefined ? old.checkinCadence ?? '2d' : b.checkinCadence
  check(['off', 'daily', '2d', 'weekly'].includes(checkinCadence), '请选择有效的周期复盘频率')
  return put('bots', {
    ...cleanOld,
    name,
    role: str(b.role, 2400),
    covers: b.covers === undefined ? old.covers || '' : str(b.covers, 300, true),
    engine: b.engine,
    model,
    effort,
    coderEffort,
    inheritEngineTools,
    canDevelop,
    projectPath,
    allowedPlugins,
    memory: b.memory === undefined ? old.memory || '' : str(b.memory, 6000, true),
    github: !!b.github,
    gmail: b.gmail === undefined ? !!old.gmail : !!b.gmail,
    notion: b.notion === undefined ? !!old.notion : !!b.notion,
    proactive: b.proactive === undefined ? old.proactive !== false : !!b.proactive,
    checkinCadence,
    icon: normalizeBotIcon(
      b.icon,
      name,
      b.role,
      all('bots').filter((x) => x.id !== old.id),
    ),
  })
}
function handoffSnapshot(id, to) {
  const next = requireItem('bots', to)
  check(to !== id && !next.paused, '请选择其他在用助手')
  const owned = (kind) => all(kind).filter((x) => x.bot === id)
  const jobs = owned('jobs'),
    goals = owned('goals').filter((g) => !g.done)
  return {
    to,
    name: next.name,
    version: stamp([next.updated, jobs, goals]),
    summary:
      '交给「' +
      next.name +
      '」负责 ' +
      jobs.length +
      ' 项任务和 ' +
      goals.length +
      ' 个进行中目标。私人笔记、会话和权限不转移。',
  }
}
export function propose(type, a = {}) {
  if (type === 'bot_pause' || type === 'bot_resume') {
    const bot = requireItem('bots', a.bot)
    check(bot.id !== 'assistant', `${bot.name || 'chef'} 需要保留`)
    check(!!bot.paused === (type === 'bot_resume'), '助手已处于该状态')
    return {
      bot: bot.id,
      version: bot.updated,
      ...(type === 'bot_pause' && a.successor ? { transfer: handoffSnapshot(bot.id, a.successor) } : {}),
      name: bot.name,
      role:
        type === 'bot_pause'
          ? '暂停接收任务、日程和主动跟进，保留历史与个人资料。'
          : '恢复接收任务、日程和主动跟进。',
    }
  }
  if (type === 'bot_create' || type === 'bot_edit') {
    const old = type === 'bot_edit' ? requireItem('bots', a.bot) : null
    const engine = a.engine !== undefined && a.engine !== '' ? str(a.engine, 30) : old?.engine || undefined
    if (engine) check(['codex', 'claude', 'antigravity'].includes(engine), '请选择有效引擎')
    let model
    if (a.model !== undefined) {
      model = str(a.model, 120, true)
      check(!model || /^[^\s-][^\r\n\0]*$/.test(model), '模型名称格式有误')
    } else if (old) {
      model = engine && engine !== old.engine ? '' : old.model || ''
    }
    const checkinCadence = a.checkinCadence !== undefined ? a.checkinCadence : old?.checkinCadence
    if (checkinCadence !== undefined)
      check(['off', 'daily', '2d', 'weekly'].includes(checkinCadence), '请选择有效的周期复盘频率')
    const effort = a.effort !== undefined ? str(a.effort, 20, true) : undefined
    if (effort !== undefined) check(['', 'low', 'medium', 'high'].includes(effort), '请选择有效的思考强度')
    const coderEffort = a.coderEffort !== undefined ? str(a.coderEffort, 20, true) : undefined
    if (coderEffort !== undefined)
      check(['', 'low', 'medium', 'high'].includes(coderEffort), '请选择有效的源码开发思考强度')
    const inheritEngineTools = a.inheritEngineTools !== undefined ? !!a.inheritEngineTools : undefined
    const canDevelop = a.canDevelop !== undefined ? Boolean(a.canDevelop) : undefined
    const projectPath = a.projectPath !== undefined ? normalizeProjectPath(a.projectPath) : undefined
    const allowedPlugins = a.allowedPlugins !== undefined ? normalizeAllowedPlugins(a.allowedPlugins) : undefined
    const botName = str(a.name || old?.name, 20)
    const botRole = str(a.role || old?.role, 2400)
    const botIcon =
      type === 'bot_edit'
        ? a.icon !== undefined
          ? normalizeBotIcon(a.icon, botName, botRole, all('bots').filter((x) => x.id !== old.id))
          : old.icon || inferBotIcon(botName, botRole, all('bots').filter((x) => x.id !== old.id))
        : normalizeBotIcon(a.icon, botName, botRole, all('bots'))
    return {
      bot: old?.id,
      original: old?.name,
      version: old?.updated,
      name: botName,
      role: botRole,
      icon: botIcon,
      ...(engine ? { engine } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(effort !== undefined ? { effort } : {}),
      ...(coderEffort !== undefined ? { coderEffort } : {}),
      ...(inheritEngineTools !== undefined ? { inheritEngineTools } : {}),
      ...(canDevelop !== undefined ? { canDevelop } : {}),
      ...(projectPath !== undefined ? { projectPath } : {}),
      ...(allowedPlugins !== undefined ? { allowedPlugins } : {}),
      ...(checkinCadence !== undefined ? { checkinCadence } : {}),
    }
  }
  switch (type) {
    case 'schedule': {
      const old = a.id ? requireItem('jobs', a.id) : null
      check(!old?.reviewGoal, '请在目标中修改回顾周期')
      const plan = schedule({ ...old, ...a })
      return old ? { ...plan, id: old.id, version: stamp(old), owner: old.bot } : plan
    }
    case 'github': {
      validateWrite(a)
      const { repo, operation, body, title, number, head, base } = a
      return { repo, operation, body, title, number, head, base, account: settings().github }
    }
    case 'gmail': {
      const account = settings().gmail?.email
      check(account, '请先连接 Gmail')
      const clean = gmail.validateWrite(a)
      return { ...clean, account }
    }
    case 'notion': {
      const workspace = settings().notion?.botId
      check(workspace, '请先连接 Notion')
      const clean = notion.validateWrite(a)
      return {
        ...clean,
        workspace,
        workspaceName: settings().notion?.workspaceName || 'Notion 工作区',
      }
    }
    case 'goal':
      return goalProposal(a)
    case 'progress':
      return progressProposal(a)
    case 'watch': {
      const account = settings().github
      check(account, '请先连接 GitHub')
      check(['start', 'stop'].includes(a.op), '请选择开始或停止关注')
      return { account, repo: resolveRepo(account, a.repo), op: a.op, analyze: a.analyze !== false }
    }
    case 'access': {
      const targetType = str(a.targetType, 40)
      check(['extension', 'github', 'gmail', 'notion'].includes(targetType), '不支持的授权目标类型')
      let targetId
      if (targetType === 'extension') {
        targetId = str(a.targetId, 60)
        check(/^[a-z][a-z0-9_-]{0,40}$/.test(targetId), '扩展标识格式无效')
      } else if (a.targetId !== undefined && a.targetId !== '') {
        targetId = str(a.targetId, 60)
      }
      const rawSteps = Array.isArray(a.steps) ? a.steps : []
      check(rawSteps.length <= 12, '引导步骤最多 12 条')
      const steps = rawSteps.map((s) => str(s, 400))
      const rawFields = Array.isArray(a.fields) ? a.fields : []
      check(rawFields.length <= 12, '凭据字段最多 12 个')
      const seenKeys = new Set()
      const fields = rawFields.map((f) => {
        check(f && typeof f === 'object' && !Array.isArray(f), '凭据字段格式无效')
        const key = str(f.key, 60)
        check(/^[a-zA-Z][a-zA-Z0-9_.-]{0,59}$/.test(key), '凭据字段 key 格式无效：' + key)
        check(!seenKeys.has(key), '凭据字段 key 重复：' + key)
        seenKeys.add(key)
        const label = str(f.label, 80)
        const kind =
          f.kind === undefined || f.kind === ''
            ? f.secret === false
              ? 'text'
              : 'password'
            : str(f.kind, 20)
        check(['password', 'text', 'textarea'].includes(kind), '凭据字段类型须为 password、text 或 textarea')
        const secret = f.secret === undefined ? kind === 'password' : Boolean(f.secret)
        const placeholder = f.placeholder !== undefined ? str(f.placeholder, 160, true) : ''
        const hint = f.hint !== undefined ? str(f.hint, 300, true) : ''
        return {
          key,
          label,
          kind,
          secret,
          ...(placeholder ? { placeholder } : {}),
          ...(hint ? { hint } : {}),
        }
      })
      return {
        targetType,
        ...(targetId ? { targetId } : {}),
        steps,
        fields,
      }
    }
  }
}
function botUndo(card, before, saved, transfers = []) {
  // A follow-up may already be running, and an old card can carry a separate direct write.
  if (card.after || card.undo || card.undone) return {}
  // Keep only the fields changed by this approval, not the assistant's private context.
  const previous = before && Object.keys(saved)
    .filter((key) => key !== 'updated' && saved[key] !== before[key])
    .map((key) => ({ key, value: before[key] }))
  return {
    undoable: true,
    undo: { kind: 'bot', id: saved.id, previous, afterHash: stamp(saved), transfers },
  }
}

export function applyLocal(card, changes = {}) {
  let { type, action: a, bot } = card
  if (type === 'bot_pause' || type === 'bot_resume') {
    const prev = requireItem('bots', a.bot)
    check(bot === 'assistant' && prev.id !== 'assistant' && prev.updated === a.version, '助手已变化')
    check(
      !all('cards').some((c) => c.bot === prev.id && ['queued', 'running', 'sending'].includes(c.state)),
      '请等待该助手完成当前工作',
    )
    const paused = type === 'bot_pause'
    const transfers = []
    if (paused && a.transfer) {
      const { to, version } = a.transfer
      check(handoffSnapshot(prev.id, to).version === version, '交接内容已变化，请重新确认')
      for (const kind of ['jobs', 'goals'])
        for (const row of all(kind))
          if (row.bot === prev.id && !(kind === 'goals' && row.done)) {
            const moved = put(kind, { ...row, bot: to })
            transfers.push({ table: kind, id: row.id, afterHash: stamp(moved) })
          }
    }
    const saved = put('bots', { ...prev, paused })
    return { result: paused ? '已停用，保留历史' : '已恢复助手', ...botUndo(card, prev, saved, transfers) }
  }
  if (type === 'bot_create' || type === 'bot_edit') {
    check(bot === 'assistant', '只有主助手可以提交助手变更提案')
    const old = type === 'bot_edit' ? requireItem('bots', a.bot) : null
    check(!old || old.updated === a.version, '该助手已被修改，请重新生成')
    const fallbackEngine = old?.engine || requireItem('bots', bot).engine
    const engine = a.engine || fallbackEngine
    const model =
      a.model !== undefined
        ? a.model
        : old
          ? engine !== old.engine
            ? ''
            : old.model || ''
          : ''
    const saved = saveBot({
      ...old,
      engine,
      model,
      name: a.name,
      role: a.role,
      icon: a.icon,
      ...(a.effort !== undefined ? { effort: a.effort } : {}),
      ...(a.coderEffort !== undefined ? { coderEffort: a.coderEffort } : {}),
      ...(a.inheritEngineTools !== undefined ? { inheritEngineTools: a.inheritEngineTools } : {}),
      ...(a.canDevelop !== undefined ? { canDevelop: a.canDevelop } : {}),
      ...(a.projectPath !== undefined ? { projectPath: a.projectPath } : {}),
      ...(a.allowedPlugins !== undefined ? { allowedPlugins: a.allowedPlugins } : {}),
      ...(a.checkinCadence !== undefined ? { checkinCadence: a.checkinCadence } : {}),
    })
    return {
      result: old ? '已修改助手' : '已添加助手',
      target: 'bot/' + saved.id,
      ...botUndo(card, old, saved),
    }
  }
  if (type === 'schedule') {
    const old = a.id ? requireItem('jobs', a.id) : null
    if (old) check(stamp(old) === a.version && (old.bot === bot || bot === 'assistant'), '任务已变化或不属于该助手')
    const ownerBot = old ? old.bot : bot
    const data = schedule({ ...a, time: changes.time || a.time })
    if (data.goalId) check(get('goals', data.goalId)?.bot === ownerBot, '请关联自己的目标')
    const job = put('jobs', { ...old, ...data, background: !!data.background, bot: ownerBot })
    return {
      result: job.background ? '已安排助手后台任务' : old ? '已更新日历' : '已加入日历',
      target: job.background ? undefined : 'calendar/' + (job.time ? dayKey(new Date(job.next)) : job.day),
      job: job.id,
      action: { ...a, time: job.time, day: job.day },
    }
  }
  if (type === 'goal') {
    const old = a.id ? requireItem('goals', a.id) : null
    const ownerBot = old && bot === 'assistant' ? old.bot : bot
    const g = saveGoal(goalProposal(a), ownerBot, undefined, a.version)
    return { result: a.id ? '已更新目标' : '已添加目标', target: 'goals', goalId: g.id }
  }
  if (type === 'progress') {
    const g = requireItem('goals', a.goalId)
    const ownerBot = bot === 'assistant' ? g.bot : bot
    addProgress(ownerBot, a)
    return { result: '已追加进展', target: 'goals', goalId: a.goalId }
  }
  if (type === 'watch') {
    check(a.account === settings().github && requireItem('bots', bot).github, 'GitHub 权限已变化')
    const old = all('watches').find(
      (w) => w.account === a.account && w.repo.toLowerCase() === a.repo.toLowerCase(),
    )
    if (a.op === 'stop') {
      check(old && (bot === 'assistant' || old.bot === bot), '没有找到该助手的关注')
      drop('watches', old.id)
      return { result: '已停止关注' }
    }
    check(!old, '已在关注此仓库')
    check(all('watches').length < 20, '最多关注 20 个仓库')
    put('watches', { account: a.account, repo: a.repo, bot, analyze: a.analyze !== false, checked: 0 })
    return { result: '已关注新 PR' }
  }
  throw new Error('此卡片没有可执行的操作')
}

function runAtomic(fn) {
  return db.isTransaction ? fn() : transaction(fn)
}

export function upsertJobDirect(botId, a) {
  return runAtomic(() => {
    const old = a.id ? requireItem('jobs', a.id) : null
    if (old) {
      check(!old.reviewGoal, '请在目标中修改回顾周期')
      check(botId === 'assistant' || old.bot === botId, '只能调整自己的任务')
    }
    let ownerBot = old ? old.bot : botId
    if (!old && typeof a.bot === 'string' && a.bot.trim()) {
      const requested = a.bot.trim()
      check(botId === 'assistant' || requested === botId, '仅主助手可代其他助手安排日程')
      const targetBot = requireItem('bots', requested)
      check(!targetBot.paused, '目标助手已停用')
      ownerBot = targetBot.id
    }
    const { bot: _ignoredBot, ...jobInput } = a
    const data = schedule({ ...old, ...jobInput })
    if (data.goalId) check(get('goals', data.goalId)?.bot === ownerBot, '请关联自己的目标')
    const job = put('jobs', { ...old, ...data, background: !!data.background, bot: ownerBot })
    return {
      job,
      result: job.background ? '已安排助手后台任务' : old ? '已更新日历' : '已加入日历',
      target: job.background ? undefined : 'calendar/' + (job.time ? dayKey(new Date(job.next)) : job.day),
      undo: {
        kind: 'item',
        table: 'jobs',
        id: job.id,
        before: old,
        afterHash: stamp(job),
        label: old ? '已恢复原日程' : '已撤销日程',
      },
    }
  })
}

export function pauseJob(id, botId) {
  return runAtomic(() => {
    const old = requireItem('jobs', id)
    if (botId) check(botId === 'assistant' || old.bot === botId, '只能操作自己的日程')
    check(old.enabled, '该日程已暂停')
    const job = put('jobs', { ...old, enabled: false })
    return {
      job,
      result: '已暂停日程「' + job.title + '」',
      undo: {
        kind: 'item',
        table: 'jobs',
        id: job.id,
        before: old,
        afterHash: stamp(job),
        label: '已恢复日程状态',
      },
    }
  })
}

export function resumeJob(id, botId) {
  return runAtomic(() => {
    const old = requireItem('jobs', id)
    if (botId) check(botId === 'assistant' || old.bot === botId, '只能操作自己的日程')
    check(!old.enabled, '该日程已在运行中')
    const plan = schedule(old)
    const job = put('jobs', {
      ...old,
      ...plan,
      bot: old.bot,
      goalId: old.goalId,
      reviewGoal: old.reviewGoal,
    })
    return {
      job,
      result: '已恢复日程「' + job.title + '」',
      undo: {
        kind: 'item',
        table: 'jobs',
        id: job.id,
        before: old,
        afterHash: stamp(job),
        label: '已恢复暂停状态',
      },
    }
  })
}

export function deleteJob(id, botId) {
  return runAtomic(() => {
    const old = requireItem('jobs', id)
    if (botId) check(botId === 'assistant' || old.bot === botId, '只能删除自己的日程')
    let goalItem = null
    if (old.reviewGoal && old.goalId) {
      const oldGoal = get('goals', old.goalId)
      if (oldGoal) {
        const newGoal = put('goals', { ...oldGoal, review: { mode: 'off' } })
        goalItem = { table: 'goals', id: newGoal.id, before: oldGoal, afterHash: stamp(newGoal) }
      }
    }
    drop('jobs', old.id)
    const jobItem = { table: 'jobs', id: old.id, before: old, afterHash: stamp(null) }
    const undo = {
      kind: 'item',
      ...jobItem,
      ...(goalItem ? { items: [jobItem, goalItem] } : {}),
      label: '已恢复已删除日程',
    }
    return {
      removed: old.id,
      before: old,
      result: '已删除日程「' + old.title + '」',
      undo,
    }
  })
}

export function upsertGoalDirect(botId, a) {
  return runAtomic(() => {
    const old = a.id ? requireItem('goals', a.id) : null
    if (old) check(botId === 'assistant' || old.bot === botId, '只能调整自己的目标')
    let ownerBot = old ? old.bot : botId
    if (!old && typeof a.bot === 'string' && a.bot.trim()) {
      const requested = a.bot.trim()
      check(botId === 'assistant' || requested === botId, '仅主助手可代其他助手创建目标')
      const targetBot = requireItem('bots', requested)
      check(!targetBot.paused, '目标助手已停用')
      ownerBot = targetBot.id
    }
    const { bot: _ignoredBot, ...goalInput } = a
    const oldReview = old ? reviewJob(old.id) || null : null
    const prop = goalProposal(goalInput)
    const goal = saveGoal(prop, ownerBot, undefined, old ? stamp(old) : undefined)
    const newReview = reviewJob(goal.id) || null
    const goalItem = { table: 'goals', id: goal.id, before: old, afterHash: stamp(goal) }
    let jobItem = null
    if (oldReview && !newReview) {
      jobItem = { table: 'jobs', id: oldReview.id, before: oldReview, afterHash: stamp(null) }
    } else if (!oldReview && newReview) {
      jobItem = { table: 'jobs', id: newReview.id, before: null, afterHash: stamp(newReview) }
    } else if (oldReview && newReview && stamp(oldReview) !== stamp(newReview)) {
      jobItem = { table: 'jobs', id: newReview.id, before: oldReview, afterHash: stamp(newReview) }
    }
    return {
      goal,
      result: old ? '已更新目标「' + goal.title + '」' : '已添加目标「' + goal.title + '」',
      target: 'goals',
      undo: {
        kind: 'item',
        ...goalItem,
        ...(jobItem ? { items: [goalItem, jobItem] } : {}),
        label: old ? '已恢复原目标' : '已撤销目标',
      },
    }
  })
}

export function addProgressDirect(botId, a) {
  return runAtomic(() => {
    const old = requireItem('goals', a.goalId)
    check(botId === 'assistant' || old.bot === botId, '请交给负责该目标的助手')
    const prop = progressProposal(a)
    const goal = addProgress(old.bot, prop)
    return {
      goal,
      result: '已追加进展',
      target: 'goals',
      undo: {
        kind: 'item',
        table: 'goals',
        id: goal.id,
        before: old,
        afterHash: stamp(goal),
        label: '已撤销进展',
      },
    }
  })
}

export function completeGoalDirect(id, botId) {
  const old = requireItem('goals', id)
  if (botId) check(botId === 'assistant' || old.bot === botId, '只能操作自己的目标')
  const { goal, undo } = completeGoal(id)
  return { goal, result: '已完成目标「' + goal.title + '」', target: 'goals', undo }
}

export function reopenGoalDirect(id, botId) {
  const old = requireItem('goals', id)
  if (botId) check(botId === 'assistant' || old.bot === botId, '只能操作自己的目标')
  const { goal, undo } = reopenGoal(id)
  return { goal, result: '已重新开启目标「' + goal.title + '」', target: 'goals', undo }
}

export function deleteGoalDirect(id, botId) {
  const old = requireItem('goals', id)
  if (botId) check(botId === 'assistant' || old.bot === botId, '只能删除自己的目标')
  const { removed, before, undo } = deleteGoal(id)
  return { removed, before, result: '已删除目标「' + before.title + '」', target: 'goals', undo }
}

export function removeProgressDirect(goalId, index, botId) {
  const old = requireItem('goals', goalId)
  if (botId) check(botId === 'assistant' || old.bot === botId, '只能操作自己的目标')
  const { goal, undo } = removeProgress(goalId, index)
  return { goal, result: '已删除目标进展', target: 'goals', undo }
}

export function upsertMemoryDirect({ scope, botId, topic, text, sourceBot = 'owner', sourceName = '用户' } = {}) {
  const saved = upsertMemory({ scope, botId, topic, text, sourceBot, sourceName })
  return {
    ...saved,
    result: saved.replaced ? '已更新记忆「' + saved.topic + '」' : '已记住「' + saved.topic + '」',
    undo: {
      ...saved.undo,
      label: saved.replaced ? '已恢复原记忆' : '已撤销记忆',
    },
  }
}

export function removeMemoryDirect({ scope, botId, topic } = {}) {
  const removed = removeMemory({ scope, botId, topic })
  return {
    ...removed,
    result: '已删除记忆「' + removed.topic + '」',
    undo: {
      ...removed.undo,
      label: '已恢复记忆',
    },
  }
}

export function watchDirect(botId, { op, repo, analyze = true } = {}) {
  return runAtomic(() => {
    const account = settings().github
    check(account && requireItem('bots', botId).github, 'GitHub 未连接或权限已变更')
    check(['start', 'stop'].includes(op), '请选择开始或停止关注')
    const resolved = resolveRepo(account, repo)
    const old =
      all('watches').find((w) => w.account === account && w.repo.toLowerCase() === resolved.toLowerCase()) ||
      null
    if (op === 'stop') {
      check(old && (botId === 'assistant' || old.bot === botId), '没有找到该助手的关注')
      drop('watches', old.id)
      return {
        repo: resolved,
        op,
        result: '已停止关注 ' + resolved,
        undo: {
          kind: 'item',
          table: 'watches',
          id: old.id,
          before: old,
          afterHash: stamp(null),
          label: '已恢复仓库关注',
        },
      }
    }
    check(!old, '已在关注此仓库')
    check(all('watches').length < 20, '最多关注 20 个仓库')
    const created = put('watches', { account, repo: resolved, bot: botId, analyze: analyze !== false, checked: 0 })
    return {
      watch: created,
      repo: resolved,
      op,
      result: '已开始关注 ' + resolved,
      undo: {
        kind: 'item',
        table: 'watches',
        id: created.id,
        before: null,
        afterHash: stamp(created),
        label: '已撤销仓库关注',
      },
    }
  })
}

export function setWatchAnalyze(id, analyze) {
  const watch = requireItem('watches', id)
  return put('watches', { ...watch, analyze: Boolean(analyze) })
}

const undoTables = new Set(['jobs', 'goals', 'notes', 'watches'])
export function undoAction(card) {
  const undo = card?.undo
  check(undo && typeof undo === 'object', '该操作无法撤销')
  if (undo.kind === 'bot') {
    const run = () => {
      const { id, previous, afterHash, transfers } = undo
      const current = requireItem('bots', id)
      check(stamp(current) === afterHash, '助手此后已修改，无法自动撤销')
      const cards = all('cards').filter((c) => c.bot === id)
      check(!cards.some((c) => ['queued', 'running', 'sending'].includes(c.state)), '请等待该助手完成当前工作')
      if (previous === null) {
        check(
          id !== 'assistant' &&
            !cards.length &&
            !['jobs', 'goals', 'notes', 'watches', 'threads', 'followups'].some((kind) =>
              all(kind).some((row) => row.bot === id),
            ) &&
            !featureCatalog().some((f) => f.bot === id) &&
            !listMemory('bot', id).raw,
          '这位助手已有工作或资料，不能撤销创建，请改为停用',
        )
        drop('bots', id)
        return { result: '已撤销创建助手' }
      }
      for (const { key, value } of previous) current[key] = value
      check(!all('bots').some((b) => b.id !== id && b.name === current.name), '原助手名称已被占用，无法撤销')
      if (transfers.length) {
        // Only ownership changed. The item undo verifies every hash before writing any rows.
        const items = transfers.map((item) => ({
          ...item,
          before: { ...get(item.table, item.id), bot: id },
        }))
        undoAction({ undo: { kind: 'item', items } })
      }
      put('bots', current)
      return { result: '已恢复助手原有设置' }
    }
    return db.isTransaction ? run() : transaction(run)
  }
  if (undo.kind === 'extension') return undoExtension(undo.data)
  if (undo.kind === 'memory') {
    const res = undoMemory(undo)
    return {
      result: undo.label || (res.restored ? '已恢复记忆「' + res.topic + '」' : '已撤销记忆「' + res.topic + '」'),
    }
  }
  if (undo.kind === 'batch') {
    const steps = Array.isArray(undo.steps) ? undo.steps : []
    check(steps.length > 0, '没有可撤销的改动')
    const messages = []
    for (let i = steps.length - 1; i >= 0; i--) {
      const r = undoAction({ undo: steps[i] })
      if (r?.result) messages.push(r.result)
    }
    return { result: undo.label || messages[0] || '已撤销操作' }
  }
  if (undo.kind === 'item') {
    const items = Array.isArray(undo.items)
      ? undo.items
      : [{ table: undo.table, id: undo.id, before: undo.before ?? null, afterHash: undo.afterHash }]
    check(items.length > 0, '没有可撤销的改动')
    const run = () => {
      for (const item of items) {
        check(
          item &&
            typeof item.table === 'string' &&
            undoTables.has(item.table) &&
            typeof item.id === 'string' &&
            item.id,
          '撤销记录格式无效',
        )
        const current = get(item.table, item.id)
        check(stamp(current) === item.afterHash, '此后记录已有新的修改，无法自动撤销')
      }
      for (const item of items) {
        if (item.before == null) drop(item.table, item.id)
        else put(item.table, item.before)
      }
      return { result: undo.label || '已撤销操作' }
    }
    return db.isTransaction ? run() : transaction(run)
  }
  throw new Error('不支持撤销此操作')
}
function validHour(value, fallback) {
  if (value === undefined) return Number.isInteger(fallback) && fallback >= 0 && fallback <= 23 ? fallback : 0
  const n = Number(value)
  check(Number.isInteger(n) && n >= 0 && n <= 23, '免打扰时间须为 0 至 23 的整数')
  return n
}
export function manage(type, data) {
  const { id } = data
  switch (type) {
    case 'bot':
      return saveBot(data)
    case 'toggleBot': {
      const bot = requireItem('bots', id)
      check(bot.id !== 'assistant', `${bot.name || 'chef'} 需要保留`)
      return put('bots', { ...bot, paused: !!data.paused })
    }
    case 'settings': {
      const prev = settings()
      const { sources: _legacySources, watchMail: _legacyWatchMail, obeliskEnabled: _legacyObeliskEnabled, ...cleanPrev } = prev || {}
      const coderEffort =
        data.coderEffort === undefined
          ? ['low', 'medium', 'high'].includes(cleanPrev.coderEffort)
            ? cleanPrev.coderEffort
            : 'medium'
          : str(data.coderEffort, 20)
      check(['low', 'medium', 'high'].includes(coderEffort), '请选择有效的源码开发思考强度')
      const prevHelper = cleanPrev.helperApi && typeof cleanPrev.helperApi === 'object' ? cleanPrev.helperApi : {}
      let nextHelper = {
        enabled: Boolean(prevHelper.enabled),
        baseUrl: String(prevHelper.baseUrl || ''),
        model: String(prevHelper.model || ''),
      }
      if (data.helperApi !== undefined) {
        check(
          data.helperApi && typeof data.helperApi === 'object' && !Array.isArray(data.helperApi),
          '辅助 API 配置格式有误',
        )
        const baseUrl =
          data.helperApi.baseUrl === undefined
            ? nextHelper.baseUrl
            : str(data.helperApi.baseUrl, 500, true).replace(/\/+$/, '')
        if (baseUrl) {
          check(/^https?:\/\/.+/i.test(baseUrl), '辅助 API 地址须以 http:// 或 https:// 开头')
        }
        const model =
          data.helperApi.model === undefined ? nextHelper.model : str(data.helperApi.model, 160, true)
        const enabled =
          data.helperApi.enabled === undefined ? nextHelper.enabled : Boolean(data.helperApi.enabled)
        if (data.helperApi.clearApiKey === true) {
          deleteSecret('helperApiKey')
        } else if (typeof data.helperApi.apiKey === 'string') {
          const key = data.helperApi.apiKey.trim()
          if (key) setSecret('helperApiKey', key)
        }
        nextHelper = { enabled, baseUrl, model }
      }
      put('settings', {
        ...cleanPrev,
        shared: data.shared === undefined ? cleanPrev.shared || '' : str(data.shared, 6000, true),
        notify: data.notify === undefined ? cleanPrev.notify !== false : !!data.notify,
        proactive: data.proactive === undefined ? cleanPrev.proactive !== false : !!data.proactive,
        allowSelfEdit:
          data.allowSelfEdit === undefined ? cleanPrev.allowSelfEdit !== false : !!data.allowSelfEdit,
        inheritEngineTools:
          data.inheritEngineTools === undefined
            ? cleanPrev.inheritEngineTools === true
            : !!data.inheritEngineTools,
        coderEffort,
        autoStepDown:
          data.autoStepDown === undefined ? cleanPrev.autoStepDown !== false : !!data.autoStepDown,
        helperApi: nextHelper,
        quietStart: validHour(data.quietStart, cleanPrev.quietStart ?? 2),
        quietEnd: validHour(data.quietEnd, cleanPrev.quietEnd ?? 8),
      })
      return settings()
    }
    case 'memory': {
      check(['upsert', 'remove'].includes(data.op), '无效的记忆操作')
      if (data.scope === 'bot') requireItem('bots', data.botId)
      if (data.op === 'upsert') {
        return upsertMemory({
          scope: data.scope,
          botId: data.botId,
          topic: data.topic,
          text: data.text,
          sourceBot: 'owner',
          sourceName: '用户',
        })
      }
      return removeMemory({
        scope: data.scope,
        botId: data.botId,
        topic: data.topic,
      })
    }
    case 'schedule': {
      const old = id ? requireItem('jobs', id) : {}
      requireItem('bots', data.bot)
      check(!old.reviewGoal, '请在目标中编辑回顾')
      const goalId = data.goalId ?? old.goalId
      if (goalId) check(get('goals', goalId)?.bot === data.bot, '请选择该目标的负责助手，或取消关联')
      return put('jobs', { ...old, ...schedule(data), goalId: goalId || undefined, bot: data.bot })
    }
    case 'pause': {
      const job = requireItem('jobs', id)
      if (!job.enabled) return put('jobs', { ...job, ...schedule(job) })
      return put('jobs', { ...job, enabled: false })
    }
    case 'goal': {
      const old = data.id && requireItem('goals', data.id)
      if (old && data.updated) check(old.updated === data.updated, '目标有新进展，请重新打开')
      return saveGoal(goalProposal(data), data.bot, !!data.done)
    }
    case 'delete': {
      check(['jobs', 'goals'].includes(data.kind))
      requireItem(data.kind, id)
      if (data.kind === 'goals') removeGoalLinks(id)
      if (data.kind === 'jobs') {
        const j = get('jobs', id)
        if (j.reviewGoal) {
          const g = requireItem('goals', j.goalId)
          put('goals', { ...g, review: { mode: 'off' } })
        }
      }
      drop(data.kind, id)
      return { id }
    }
  }
}
