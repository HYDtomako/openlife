import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, basename } from 'node:path'
import { pathToFileURL } from 'node:url'
import { site, editable, target } from './deployment.mjs'
import { all, check, db, drop, get, put, stamp, touch, transaction } from './store.mjs'
import { redactSecrets } from './secrets.mjs'
import {
  loadExtensions,
  getExtensionRecords,
  getExtensionRecord,
} from './extensions.mjs'

const features = new Map()
const actions = new Map()
// Only an installed module that explicitly names its owner can participate in
// chat. Regular HTTP actions are never made callable by the model implicitly.
const extensions = new Map()
const watchedKinds = new Map()
const mutedFeatureBots = new Map()
const destructiveAction = /^(remove|delete|drop|clear|purge)/i
const digest = (x) => createHash('sha256').update(x).digest('hex')
const runInTx = (fn) => (db.isTransaction ? fn() : transaction(fn))

function allFeatureModules() {
  const merged = new Map()
  for (const [name, mod] of features) merged.set(name, { mod, ctx: null })
  for (const rec of getExtensionRecords()) {
    if (!rec.loadError && rec.mod) merged.set(rec.id, { mod: rec.mod, ctx: rec.ctx })
  }
  return merged
}

function allAgentEntries() {
  const merged = new Map()
  for (const [name, ext] of extensions) merged.set(name, { ext, ctx: null, actions: null })
  for (const rec of getExtensionRecords()) {
    if (!rec.loadError && rec.agent) {
      merged.set(rec.id, { ext: rec.agent, ctx: rec.ctx, actions: rec.actions })
    }
  }
  return merged
}

function lookupAgentEntry(name) {
  const rec = getExtensionRecord(name)
  if (rec && !rec.loadError && rec.agent) {
    return { ext: rec.agent, ctx: rec.ctx, actions: rec.actions }
  }
  const ext = extensions.get(name)
  return ext ? { ext, ctx: null, actions: null } : null
}

function lookupActionHandler(moduleName, actionName) {
  const rec = getExtensionRecord(moduleName)
  if (rec && !rec.loadError && Object.hasOwn(rec.actions, actionName)) {
    return { fn: rec.actions[actionName], ctx: rec.ctx }
  }
  const key = 'feature.' + moduleName + '.' + actionName
  if (actions.has(key)) return { fn: actions.get(key), ctx: null }
  return null
}

export function isFeatureWatchMuted(botId) {
  return (mutedFeatureBots.get(botId) || 0) > 0
}
function withMutedFeatureWatch(botId, fn) {
  if (!botId) return fn()
  mutedFeatureBots.set(botId, (mutedFeatureBots.get(botId) || 0) + 1)
  try {
    return fn()
  } finally {
    const left = (mutedFeatureBots.get(botId) || 1) - 1
    if (left <= 0) mutedFeatureBots.delete(botId)
    else mutedFeatureBots.set(botId, left)
  }
}

export async function loadFeatures() {
  const directory = join(site, 'backend')
  if (existsSync(directory)) {
    for (const file of readdirSync(directory).sort()) {
      if (!file.endsWith('.mjs') || !editable('backend/' + file)) continue
      const name = basename(file, '.mjs')
      const mod = await import(pathToFileURL(target('backend/' + file)).href)
      features.set(name, mod)
      await mod.setup?.()
      if (mod.agent) {
        const {
          bot,
          context,
          actions: descriptions = {},
          title,
          route,
          watchKinds = [],
          summarize,
          directActions = [],
        } = mod.agent
        check(
          typeof bot === 'string' && !!bot && typeof context === 'function',
          '请声明负责助手和读取上下文的方法',
        )
        for (const [key, hint] of Object.entries(descriptions)) {
          check(
            Object.hasOwn(mod.actions || {}, key) &&
              typeof hint === 'string' &&
              hint.trim() &&
              hint.length <= 500 &&
              mod.actions[key]?.constructor?.name === 'Function',
            '助手操作需要同步函数和说明',
          )
        }
        if (title !== undefined) check(typeof title === 'string' && title.trim() && title.length <= 60, '功能名称格式有误')
        if (route !== undefined)
          check(typeof route === 'string' && (!route || /^[a-zA-Z0-9/_-]+$/.test(route.trim())), '功能路由格式有误')
        check(
          Array.isArray(watchKinds) && watchKinds.every((k) => typeof k === 'string' && k.trim()),
          'watchKinds 须为非空字符串数组',
        )
        if (summarize !== undefined)
          check(summarize?.constructor?.name === 'Function', 'summarize 须为同步函数')
        check(
          Array.isArray(directActions) &&
            directActions.every((a) => typeof a === 'string' && Object.hasOwn(descriptions, a)),
          'directActions 须为已声明的助手操作',
        )
        const cleanTitle = typeof title === 'string' && title.trim() ? title.trim() : name
        const cleanRoute = typeof route === 'string' ? route.trim() : ''
        const cleanWatchKinds = [...new Set(watchKinds.map((k) => k.trim()))]
        const cleanDirectActions = [...new Set(directActions)]
        extensions.set(name, {
          ...mod.agent,
          title: cleanTitle,
          route: cleanRoute,
          watchKinds: cleanWatchKinds,
          directActions: cleanDirectActions,
          asyncActions: [],
          summarize: summarize || null,
          descriptions,
          version: digest(readFileSync(target('backend/' + file))),
        })
        for (const kind of cleanWatchKinds) {
          watchedKinds.set(kind, {
            module: name,
            bot,
            title: cleanTitle,
            summarize: summarize || null,
          })
        }
      }
      for (const [key, fn] of Object.entries(mod.actions || {})) {
        check(/^[a-zA-Z][\w-]*$/.test(key) && typeof fn === 'function', '无效的后端操作 ' + key)
        actions.set('feature.' + name + '.' + key, fn)
      }
    }
  }
  await loadExtensions()
}
function readContext(ext, ctx = null) {
  const value = ctx ? ext.context(ctx) : ext.context()
  check(!value?.then, '助手资料必须同步读取')
  const json = JSON.stringify(value ?? null)
  check(json.length <= 12000, '助手资料摘要过长')
  return JSON.parse(json)
}
export function isAsyncExtensionAction(moduleName, actionName) {
  if (typeof moduleName !== 'string' || typeof actionName !== 'string') return false
  const entry = lookupAgentEntry(moduleName)
  if (!entry || !Object.hasOwn(entry.ext.descriptions || {}, actionName)) return false
  if (Array.isArray(entry.ext.asyncActions) && entry.ext.asyncActions.includes(actionName)) return true
  const handler = lookupActionHandler(moduleName, actionName)
  return handler?.fn?.constructor?.name === 'AsyncFunction'
}
export function featureCatalog() {
  return [...allAgentEntries().entries()].map(([name, { ext }]) => ({
    module: name,
    title: ext.title,
    route: ext.route,
    bot: ext.bot,
    actions: { ...ext.descriptions },
    directActions: ext.directActions.filter(
      (a) => !destructiveAction.test(a) && !isAsyncExtensionAction(name, a),
    ),
    asyncActions: Object.keys(ext.descriptions).filter((a) => isAsyncExtensionAction(name, a)),
    watchKinds: [...ext.watchKinds],
  }))
}
export function readFeature(name) {
  const entry = lookupAgentEntry(name)
  check(entry, '找不到功能模块 ' + name)
  const { ext, ctx } = entry
  return {
    module: name,
    title: ext.title,
    route: ext.route,
    bot: ext.bot,
    data: readContext(ext, ctx),
    actions: { ...ext.descriptions },
  }
}
export function featureWatchFor(kind) {
  for (const rec of getExtensionRecords()) {
    if (!rec.loadError && rec.agent?.watchKinds?.includes(kind)) {
      return {
        module: rec.id,
        bot: rec.agent.bot,
        title: rec.agent.title,
        summarize: rec.agent.summarize || null,
      }
    }
  }
  return watchedKinds.get(kind) || null
}
export function isDirectExtensionAction(module, action) {
  const entry = lookupAgentEntry(module)
  if (!entry || typeof action !== 'string') return false
  if (destructiveAction.test(action)) return false
  if (isAsyncExtensionAction(module, action)) return false
  return entry.ext.directActions.includes(action) && Object.hasOwn(entry.ext.descriptions, action)
}
export function findScheduleResultBinding(botId, jobId) {
  if (!botId || !jobId) return null
  for (const rec of getExtensionRecords()) {
    const binding = rec.agent?.scheduleResult
    if (
      rec.loadError ||
      rec.bot !== botId ||
      rec.agent?.bot !== botId ||
      binding?.jobId !== jobId ||
      !Object.hasOwn(rec.actions, binding.action) ||
      !isDirectExtensionAction(rec.id, binding.action)
    ) {
      continue
    }
    return {
      module: rec.id,
      title: rec.agent.title,
      route: rec.agent.route,
      binding,
    }
  }
  return null
}
export function agentData(bot, readOnly = false) {
  const result = []
  for (const [name, { ext, ctx }] of allAgentEntries()) {
    if (ext.bot !== bot) continue
    try {
      result.push({
        module: name,
        title: ext.title,
        route: ext.route,
        data: readContext(ext, ctx),
        actions: readOnly ? undefined : ext.descriptions,
        directActions: readOnly
          ? undefined
          : ext.directActions.filter((a) => !destructiveAction.test(a) && !isAsyncExtensionAction(name, a)),
        asyncActions: readOnly
          ? undefined
          : Object.keys(ext.descriptions).filter((a) => isAsyncExtensionAction(name, a)),
      })
    } catch {
      // A broken extension must not prevent the owner asking the assistant to fix it.
      result.push({ module: name, title: ext.title, error: '读取失败' })
    }
  }
  return result
}
export function prepareLocal(bot, { module, action, input }) {
  const entry = lookupAgentEntry(module)
  const ext = entry?.ext
  check(
    ext?.bot === bot && typeof action === 'string' && Object.hasOwn(ext.descriptions, action),
    '未授权此助手执行该操作',
  )
  check(
    input && typeof input === 'object' && !Array.isArray(input) && JSON.stringify(input).length <= 8000,
    '请提供简短的操作参数',
  )
  const version = digest(JSON.stringify([ext.version, readContext(ext, entry.ctx)]))
  return { module, action, input, hint: ext.descriptions[action], version }
}
// Called only from the owner's approve transaction, exactly once per card.
export function applyExtension(bot, plan) {
  check(!isAsyncExtensionAction(plan?.module, plan?.action), '异步扩展操作需要通过发布确认执行')
  check(prepareLocal(bot, plan).version === plan.version, '资料或操作已变化，请让助手重新核对')
  const handler = lookupActionHandler(plan.module, plan.action)
  check(typeof handler?.fn === 'function', '未找到后端操作 ' + plan.module + '.' + plan.action)
  const result = withMutedFeatureWatch(bot, () =>
    handler.ctx
      ? handler.fn(structuredClone(plan.input), handler.ctx)
      : handler.fn(structuredClone(plan.input)),
  )
  check(!result?.then, '本地助手操作必须同步完成')
  return { result: typeof result === 'string' && result ? result.slice(0, 900) : '已完成' }
}
export async function applyExtensionAsync(botId, plan) {
  check(plan && typeof plan === 'object', '扩展操作参数无效')
  const { module: moduleName, action: actionName, input } = plan
  const entry = lookupAgentEntry(moduleName)
  const ext = entry?.ext
  check(
    ext?.bot === botId && typeof actionName === 'string' && Object.hasOwn(ext.descriptions, actionName),
    '未授权此助手执行该操作',
  )
  check(
    input && typeof input === 'object' && !Array.isArray(input) && JSON.stringify(input).length <= 8000,
    '请提供简短的操作参数',
  )
  const handler = lookupActionHandler(moduleName, actionName)
  check(typeof handler?.fn === 'function', '未找到后端操作 ' + moduleName + '.' + actionName)
  const raw = handler.ctx
    ? await handler.fn(structuredClone(input), handler.ctx)
    : await handler.fn(structuredClone(input))
  touch()
  const text =
    typeof raw === 'string' && raw.trim()
      ? redactSecrets(raw.trim()).slice(0, 900)
      : raw && typeof raw === 'object' && typeof raw.result === 'string' && raw.result.trim()
        ? redactSecrets(raw.result.trim()).slice(0, 900)
        : '已完成'
  const url =
    raw && typeof raw === 'object' && typeof raw.url === 'string' && /^https?:\/\//i.test(raw.url.trim())
      ? raw.url.trim().slice(0, 1000)
      : ''
  return url ? { result: text, url } : { result: text }
}
export function applyExtensionDirect(bot, { module, action, input }) {
  const entry = lookupAgentEntry(module)
  const ext = entry?.ext
  check(ext?.bot === bot && isDirectExtensionAction(module, action), '未授权直接执行此扩展操作')
  check(
    input && typeof input === 'object' && !Array.isArray(input) && JSON.stringify(input).length <= 8000,
    '请提供简短的操作参数',
  )
  const handler = lookupActionHandler(module, action)
  check(typeof handler?.fn === 'function', '未找到后端操作 ' + module + '.' + action)
  return runInTx(() =>
    withMutedFeatureWatch(bot, () => {
      const beforeByKind = new Map()
      for (const kind of ext.watchKinds) {
        beforeByKind.set(kind, new Map(all(kind).map((row) => [row.id, row])))
      }
      const raw = handler.ctx
        ? handler.fn(structuredClone(input), handler.ctx)
        : handler.fn(structuredClone(input))
      check(!raw?.then, '本地助手操作必须同步完成')
      const changes = []
      for (const kind of ext.watchKinds) {
        const beforeMap = beforeByKind.get(kind)
        const afterMap = new Map(all(kind).map((row) => [row.id, row]))
        for (const id of new Set([...beforeMap.keys(), ...afterMap.keys()])) {
          const prev = beforeMap.get(id) ?? null
          const curr = afterMap.get(id) ?? null
          if (stamp(prev) !== stamp(curr)) {
            changes.push({ kind, id, before: prev, afterHash: stamp(curr) })
          }
        }
      }
      let summary = ''
      if (typeof raw === 'string' && raw.trim()) {
        summary = raw.trim().slice(0, 900)
      } else if (raw && typeof raw === 'object' && ext.summarize) {
        try {
          const text = ext.summarize(raw, changes.length === 1 ? changes[0].before : null)
          if (typeof text === 'string' && text.trim()) summary = text.trim().slice(0, 900)
        } catch {}
      }
      return {
        result: summary || '已完成',
        undo: changes.length ? { module, action, bot, changes } : null,
      }
    }),
  )
}
export function undoExtension(undo) {
  check(
    undo && typeof undo === 'object' && Array.isArray(undo.changes) && undo.changes.length > 0,
    '没有可撤销的扩展改动',
  )
  return runInTx(() =>
    withMutedFeatureWatch(undo.bot, () => {
      for (const change of undo.changes) {
        check(
          change && typeof change.kind === 'string' && change.kind && typeof change.id === 'string' && change.id,
          '撤销记录格式无效',
        )
        const current = get(change.kind, change.id)
        check(stamp(current) === change.afterHash, '此后记录已有新的修改，无法自动撤销')
      }
      for (const change of undo.changes) {
        if (change.before == null) drop(change.kind, change.id)
        else put(change.kind, change.before)
      }
      return { result: '已撤销操作' }
    }),
  )
}
export function featureState() {
  const result = {}
  for (const [name, { mod, ctx }] of allFeatureModules()) {
    if (!mod.view) continue
    try {
      const value = ctx ? mod.view(ctx) : mod.view()
      check(!value?.then, 'view() 必须同步返回数据')
      result[name] = value
    } catch {
      if (!ctx) throw new Error('功能视图读取失败：' + name)
      result[name] = { error: '视图读取失败' }
    }
  }
  return result
}
export async function featureAction(type, data) {
  const parts = typeof type === 'string' ? type.split('.') : []
  if (parts.length === 3 && parts[0] === 'feature') {
    const handler = lookupActionHandler(parts[1], parts[2])
    if (handler) {
      const result = handler.ctx ? await handler.fn(data, handler.ctx) : await handler.fn(data)
      touch()
      return result ?? {}
    }
  }
  check(actions.has(type), '未找到后端操作 ' + type)
  const result = await actions.get(type)(data)
  touch()
  return result ?? {}
}
export async function verifyFeatures() {
  for (const [name, { mod, ctx }] of allFeatureModules()) {
    if (ctx) {
      try {
        await mod.verify?.(ctx)
      } catch {}
    } else {
      await mod.verify?.()
    }
  }
  for (const [, { ext, ctx }] of allAgentEntries()) {
    if (ctx) {
      try {
        readContext(ext, ctx)
      } catch {}
    } else {
      readContext(ext)
    }
  }
}
