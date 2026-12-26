import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, basename } from 'node:path'
import { pathToFileURL } from 'node:url'
import { site, editable, target } from './deployment.mjs'
import { all, check, db, drop, get, put, stamp, touch, transaction } from './store.mjs'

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
  if (!existsSync(directory)) return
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
function readContext(ext) {
  const value = ext.context()
  check(!value?.then, '助手资料必须同步读取')
  const json = JSON.stringify(value ?? null)
  check(json.length <= 12000, '助手资料摘要过长')
  return JSON.parse(json)
}
export function featureCatalog() {
  return [...extensions.entries()].map(([name, ext]) => ({
    module: name,
    title: ext.title,
    route: ext.route,
    bot: ext.bot,
    actions: { ...ext.descriptions },
    directActions: ext.directActions.filter((a) => !destructiveAction.test(a)),
    watchKinds: [...ext.watchKinds],
  }))
}
export function readFeature(name) {
  const ext = extensions.get(name)
  check(ext, '找不到功能模块 ' + name)
  return {
    module: name,
    title: ext.title,
    route: ext.route,
    bot: ext.bot,
    data: readContext(ext),
    actions: { ...ext.descriptions },
  }
}
export function featureWatchFor(kind) {
  return watchedKinds.get(kind) || null
}
export function isDirectExtensionAction(module, action) {
  const ext = extensions.get(module)
  if (!ext || typeof action !== 'string') return false
  if (destructiveAction.test(action)) return false
  return ext.directActions.includes(action) && Object.hasOwn(ext.descriptions, action)
}
export function agentData(bot, readOnly = false) {
  const result = []
  for (const [name, ext] of extensions) {
    if (ext.bot !== bot) continue
    try {
      result.push({
        module: name,
        title: ext.title,
        route: ext.route,
        data: readContext(ext),
        actions: readOnly ? undefined : ext.descriptions,
        directActions: readOnly ? undefined : ext.directActions.filter((a) => !destructiveAction.test(a)),
      })
    } catch {
      // A broken extension must not prevent the owner asking the assistant to fix it.
      result.push({ module: name, title: ext.title, error: '读取失败' })
    }
  }
  return result
}
export function prepareLocal(bot, { module, action, input }) {
  const ext = extensions.get(module)
  check(
    ext?.bot === bot && typeof action === 'string' && Object.hasOwn(ext.descriptions, action),
    '未授权此助手执行该操作',
  )
  check(
    input && typeof input === 'object' && !Array.isArray(input) && JSON.stringify(input).length <= 8000,
    '请提供简短的操作参数',
  )
  const version = digest(JSON.stringify([ext.version, readContext(ext)]))
  return { module, action, input, hint: ext.descriptions[action], version }
}
// Called only from the owner's approve transaction, exactly once per card.
export function applyExtension(bot, plan) {
  check(prepareLocal(bot, plan).version === plan.version, '资料或操作已变化，请让助手重新核对')
  const result = withMutedFeatureWatch(bot, () =>
    actions.get('feature.' + plan.module + '.' + plan.action)(structuredClone(plan.input)),
  )
  check(!result?.then, '本地助手操作必须同步完成')
  return { result: typeof result === 'string' && result ? result.slice(0, 900) : '已完成' }
}
export function applyExtensionDirect(bot, { module, action, input }) {
  const ext = extensions.get(module)
  check(ext?.bot === bot && isDirectExtensionAction(module, action), '未授权直接执行此扩展操作')
  check(
    input && typeof input === 'object' && !Array.isArray(input) && JSON.stringify(input).length <= 8000,
    '请提供简短的操作参数',
  )
  const fn = actions.get('feature.' + module + '.' + action)
  check(typeof fn === 'function', '未找到后端操作 ' + module + '.' + action)
  return runInTx(() =>
    withMutedFeatureWatch(bot, () => {
      const beforeByKind = new Map()
      for (const kind of ext.watchKinds) {
        beforeByKind.set(kind, new Map(all(kind).map((row) => [row.id, row])))
      }
      const raw = fn(structuredClone(input))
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
  return Object.fromEntries(
    [...features]
      .filter(([, mod]) => mod.view)
      .map(([name, mod]) => {
        const value = mod.view()
        check(!value?.then, 'view() 必须同步返回数据')
        return [name, value]
      }),
  )
}
export async function featureAction(type, data) {
  check(actions.has(type), '未找到后端操作 ' + type)
  const result = await actions.get(type)(data)
  touch()
  return result ?? {}
}
export async function verifyFeatures() {
  for (const mod of features.values()) await mod.verify?.()
  for (const ext of extensions.values()) readContext(ext)
}
