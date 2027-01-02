import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { all, check, dataDir, drop, get, migrate, put, requireItem, touch } from './store.mjs'
import { getSecret, redactSecrets, setSecret } from './secrets.mjs'
import { connectorStatus, getSyncHealth, recordSyncFailure, recordSyncSuccess } from './syncruns.mjs'
import { runCommand } from './engines.mjs'

export const EXT_ID_RE = /^[a-z][a-z0-9_-]{0,40}$/
const SECRET_KEY_RE = /^[a-zA-Z][\w.-]{0,63}$/
const ACTION_KEY_RE = /^[a-zA-Z][\w-]*$/
const ROUTE_RE = /^[a-zA-Z0-9/_-]+$/
const ICON_RE = /^[a-zA-Z0-9_-]{1,40}$/
const COMPILER_REV = 'v1'

const HOST_MODULES = {
  react: 'module.exports = window.__OPENLIFE_HOST__.React;',
  'react/jsx-runtime': 'module.exports = window.__OPENLIFE_HOST__.jsxRuntime;',
  'react/jsx-dev-runtime': 'module.exports = window.__OPENLIFE_HOST__.jsxRuntime;',
  'lucide-react': 'module.exports = window.__OPENLIFE_HOST__.Lucide;',
  'openlife/ui': 'module.exports = window.__OPENLIFE_HOST__.ui;',
}

const registry = new Map()
const syncingExts = new Set()
const lastSyncAttempts = new Map()

const digest = (value) => createHash('sha256').update(value).digest('hex')

export function isValidExtensionId(id) {
  return typeof id === 'string' && EXT_ID_RE.test(id)
}

export function extensionsDir() {
  return join(dataDir, 'extensions')
}

function writeAtomic(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true })
  const temp = filePath + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(temp, content, { flag: 'wx', encoding: 'utf8' })
    renameSync(temp, filePath)
  } finally {
    rmSync(temp, { force: true })
  }
}

function normalizeSecretsDecl(raw) {
  if (raw == null) return []
  check(Array.isArray(raw) && raw.length <= 20, 'manifest.secrets 须为不超过 20 项的数组')
  const seen = new Set()
  const out = []
  for (const item of raw) {
    check(item && typeof item === 'object' && !Array.isArray(item), '凭据声明格式无效')
    const key = typeof item.key === 'string' ? item.key.trim() : ''
    check(SECRET_KEY_RE.test(key) && !seen.has(key), '凭据键名无效或重复：' + key)
    seen.add(key)
    const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim().slice(0, 80) : key
    const hint = typeof item.hint === 'string' ? item.hint.trim().slice(0, 200) : ''
    const secret = item.secret !== false
    const kind = ['password', 'text', 'textarea'].includes(item.kind)
      ? item.kind
      : secret
        ? 'password'
        : 'text'
    out.push({ key, label, hint, secret, kind, required: item.required !== false })
  }
  return out
}

function parseManifest(extDir, id) {
  const manifestPath = join(extDir, 'manifest.json')
  check(existsSync(manifestPath), '缺少 manifest.json')
  let raw
  try {
    raw = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch {
    throw new Error('manifest.json 不是有效的 JSON')
  }
  check(raw && typeof raw === 'object' && !Array.isArray(raw), 'manifest.json 须为对象')
  if (raw.id !== undefined) check(raw.id === id, 'manifest.id 须与目录名一致')
  const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : id
  check(title.length <= 60, 'manifest.title 长度不能超过 60')
  let route = 'ext/' + id
  if (raw.route !== undefined && raw.route !== '') {
    check(typeof raw.route === 'string', 'manifest.route 格式有误')
    const cleanRoute = raw.route.trim().replace(/^\/+/, '')
    check(cleanRoute && cleanRoute.length <= 80 && ROUTE_RE.test(cleanRoute), 'manifest.route 格式有误')
    route = cleanRoute
  }
  const bot = typeof raw.bot === 'string' && raw.bot.trim() ? raw.bot.trim() : 'assistant'
  check(bot.length <= 60, 'manifest.bot 格式有误')
  let icon = 'blocks'
  if (raw.icon !== undefined && raw.icon !== '') {
    check(typeof raw.icon === 'string' && ICON_RE.test(raw.icon.trim()), 'manifest.icon 格式有误')
    icon = raw.icon.trim()
  }
  const defaultPin = Boolean(raw.pin)
  let syncIntervalMinutes = 0
  if (raw.syncIntervalMinutes !== undefined && raw.syncIntervalMinutes !== null && raw.syncIntervalMinutes !== '') {
    const mins = Number(raw.syncIntervalMinutes)
    check(Number.isFinite(mins) && mins >= 0, 'manifest.syncIntervalMinutes 须为非负数字')
    syncIntervalMinutes = mins > 0 ? Math.max(1, Math.min(1440, mins)) : 0
  }
  const secrets = normalizeSecretsDecl(raw.secrets)
  return { id, title, route, bot, icon, defaultPin, syncIntervalMinutes, secrets }
}

const scopedStore = Object.freeze({ all, get, put, drop, migrate, check, requireItem })

const GH_REPO_RE = /^[a-z\d][a-z\d-]*\/[\w.-]+$/i
function isValidGhRepo(repo) {
  return (
    typeof repo === 'string' &&
    GH_REPO_RE.test(repo) &&
    !repo.endsWith('/..') &&
    !repo.endsWith('/.')
  )
}
function clampLimit(value, fallback, max = 100) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(1, Math.min(max, Math.floor(n)))
}
function createExtensionGithub(botId) {
  const account = () => {
    const login = get('settings', 'main')?.github
    if (!login || typeof login !== 'string') return null
    const bot = get('bots', botId)
    if (!bot?.github) return null
    return login
  }
  const connected = () => Boolean(account())
  const ghGet = async (endpoint) => {
    const text = await runCommand(
      'gh',
      ['api', '--hostname', 'github.com', '--method', 'GET', endpoint],
      '',
      { timeout: 25000 },
    )
    return JSON.parse(text)
  }
  const disconnected = () => ({
    ok: false,
    items: [],
    error: 'GitHub 未连接或当前助手未开启 GitHub 权限',
  })
  const fail = (err) => ({
    ok: false,
    items: [],
    error: redactSecrets(String(err?.message || err || 'GitHub 读取失败')).slice(0, 300),
  })
  return Object.freeze({
    connected,
    account,
    async listRepos(limit = 20) {
      if (!connected()) return disconnected()
      try {
        const perPage = clampLimit(limit, 20, 100)
        const rows = await ghGet(`user/repos?per_page=${perPage}&sort=updated`)
        if (!Array.isArray(rows)) return { ok: false, items: [], error: '无法读取仓库列表' }
        const items = rows.map((r) => ({
          full_name: r.full_name,
          name: r.name,
          owner: r.owner?.login || '',
          private: Boolean(r.private),
          description: r.description || '',
          language: r.language || '',
          stars: Number(r.stargazers_count || 0),
          updated_at: r.updated_at || r.pushed_at || '',
          html_url: r.html_url || '',
        }))
        return { ok: true, items }
      } catch (err) {
        return fail(err)
      }
    },
    async listPulls(repo, { state = 'open', limit = 15 } = {}) {
      if (!connected()) return disconnected()
      if (!isValidGhRepo(repo)) return { ok: false, items: [], error: '仓库名称应为 owner/repo' }
      const normalizedState = ['open', 'closed', 'all', 'merged'].includes(state) ? state : 'open'
      const apiState = normalizedState === 'merged' ? 'closed' : normalizedState
      try {
        const perPage = clampLimit(limit, 15, 100)
        const rows = await ghGet(
          `repos/${repo}/pulls?state=${apiState}&sort=updated&direction=desc&per_page=${perPage}`,
        )
        if (!Array.isArray(rows)) return { ok: false, items: [], error: '无法读取拉取请求列表' }
        const filtered = normalizedState === 'merged' ? rows.filter((p) => Boolean(p.merged_at)) : rows
        const items = filtered.map((p) => ({
          number: p.number,
          title: p.title || '',
          state: p.merged_at ? 'merged' : p.state || '',
          draft: Boolean(p.draft),
          author: p.user?.login || '',
          updated_at: p.updated_at || '',
          html_url: p.html_url || '',
          branch: p.base?.ref || '',
        }))
        return { ok: true, items }
      } catch (err) {
        return fail(err)
      }
    },
    async listIssues(repo, { state = 'open', limit = 15 } = {}) {
      if (!connected()) return disconnected()
      if (!isValidGhRepo(repo)) return { ok: false, items: [], error: '仓库名称应为 owner/repo' }
      const apiState = ['open', 'closed', 'all'].includes(state) ? state : 'open'
      try {
        const perPage = clampLimit(limit, 15, 100)
        const rows = await ghGet(
          `repos/${repo}/issues?state=${apiState}&sort=updated&direction=desc&per_page=${perPage}`,
        )
        if (!Array.isArray(rows)) return { ok: false, items: [], error: '无法读取 Issue 列表' }
        const items = rows
          .filter((item) => !item.pull_request)
          .map((item) => ({
            number: item.number,
            title: item.title || '',
            state: item.state || '',
            author: item.user?.login || '',
            labels: Array.isArray(item.labels)
              ? item.labels.map((l) => (typeof l === 'string' ? l : l?.name)).filter(Boolean)
              : [],
            updated_at: item.updated_at || '',
            html_url: item.html_url || '',
          }))
        return { ok: true, items }
      } catch (err) {
        return fail(err)
      }
    },
  })
}

export function createExtensionContext(record, { onPush } = {}) {
  const extId = record.id
  const secretNamespace = 'ext:' + extId

  const getExtSecret = (key) => {
    if (typeof key !== 'string' || !SECRET_KEY_RE.test(key)) return undefined
    const bag = getSecret(secretNamespace)
    if (!bag || typeof bag !== 'object' || Array.isArray(bag)) return undefined
    const value = bag[key]
    return typeof value === 'string' ? value : undefined
  }

  const hasExtSecret = (key) => {
    const val = getExtSecret(key)
    return typeof val === 'string' && val.trim().length > 0
  }

  const pushCard = ({ key, title, body, url, origin, proactiveNotice, sourceTime } = {}) => {
    const cleanKey = String(key ?? '').trim().replace(/[\x00-\x1f\x7f]/g, '')
    check(cleanKey && cleanKey.length <= 120, 'pushCard 需要提供有效的 key')
    const cardId = 'ext/' + extId + '/' + cleanKey
    const cleanTitle = redactSecrets(String(title || record.title || extId))
      .trim()
      .slice(0, 240)
    const cleanBody = redactSecrets(String(body || ''))
      .trim()
      .slice(0, 12000)
    const cleanUrl =
      typeof url === 'string' && /^https?:\/\//i.test(url.trim()) ? url.trim().slice(0, 1000) : ''
    const cleanOrigin = String(origin || record.title + ' · 同步')
      .trim()
      .slice(0, 80)

    const prev = get('cards', cardId)
    if (prev) {
      const sameTime =
        sourceTime !== undefined && prev.sourceTime != null && String(prev.sourceTime) === String(sourceTime)
      const sameContent =
        prev.title === cleanTitle && prev.body === cleanBody && (prev.url || '') === cleanUrl
      if ((sourceTime !== undefined && sameTime && sameContent) || (sourceTime === undefined && sameContent)) {
        return false
      }
      put('cards', {
        ...prev,
        id: cardId,
        created: prev.created,
        type: 'source',
        sourceKind: 'ext:' + extId,
        bot: record.bot,
        state: 'open',
        title: cleanTitle,
        origin: cleanOrigin,
        body: cleanBody,
        ...(cleanUrl ? { url: cleanUrl } : {}),
        sourceTime: sourceTime ?? Date.now(),
        ...(proactiveNotice ? { proactiveNotice: true } : {}),
      })
      onPush?.()
      return true
    }

    put('cards', {
      id: cardId,
      type: 'source',
      sourceKind: 'ext:' + extId,
      bot: record.bot,
      state: 'open',
      title: cleanTitle,
      origin: cleanOrigin,
      body: cleanBody,
      ...(cleanUrl ? { url: cleanUrl } : {}),
      sourceTime: sourceTime ?? Date.now(),
      ...(proactiveNotice ? { proactiveNotice: true } : {}),
    })
    onPush?.()
    return true
  }

  return Object.freeze({
    id: extId,
    bot: record.bot,
    getSecret: getExtSecret,
    hasSecret: hasExtSecret,
    pushCard,
    store: scopedStore,
    fetch: globalThis.fetch,
    github: createExtensionGithub(record.bot),
  })
}

export async function compileExtensionUi(extDir, id, options = {}) {
  check(isValidExtensionId(id), '扩展编号无效：' + id)
  const write = options.write !== undefined ? Boolean(options.write) : Boolean(extDir)
  const jsxSource =
    typeof options.jsx === 'string'
      ? options.jsx
      : extDir && existsSync(join(extDir, 'page.jsx'))
        ? readFileSync(join(extDir, 'page.jsx'), 'utf8')
        : null
  const cssSource =
    typeof options.css === 'string'
      ? options.css
      : extDir && existsSync(join(extDir, 'page.css'))
        ? readFileSync(join(extDir, 'page.css'), 'utf8')
        : null

  if (jsxSource == null) {
    return { id, hasPage: false, hasCss: false, version: '', js: '', css: '', jsPath: '', cssPath: '' }
  }

  const version = digest(JSON.stringify([COMPILER_REV, id, jsxSource, cssSource ?? ''])).slice(0, 16)
  const distDir = extDir ? join(extDir, 'dist') : ''
  const jsPath = distDir ? join(distDir, 'page.js') : ''
  const cssPath = distDir ? join(distDir, 'page.css') : ''
  const metaPath = distDir ? join(distDir, '.meta.json') : ''

  if (write && distDir && existsSync(metaPath) && existsSync(jsPath)) {
    try {
      const meta = JSON.parse(readFileSync(metaPath, 'utf8'))
      if (meta?.version === version && (!meta.hasCss || existsSync(cssPath))) {
        const cachedJs = readFileSync(jsPath, 'utf8')
        const cachedCss = meta.hasCss ? readFileSync(cssPath, 'utf8') : ''
        return {
          id,
          hasPage: true,
          hasCss: Boolean(meta.hasCss),
          version,
          js: cachedJs,
          css: cachedCss,
          jsPath,
          cssPath: meta.hasCss ? cssPath : '',
        }
      }
    } catch {}
  }

  const { build, transform } = await import('esbuild')
  let importedCss = false

  const built = await build({
    entryPoints: ['page.jsx'],
    outdir: 'dist',
    bundle: true,
    write: false,
    format: 'iife',
    globalName: '__openlife_ext_mod__',
    jsx: 'automatic',
    minify: true,
    target: ['chrome116', 'edge116'],
    logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [
      {
        name: 'openlife-ext-host',
        setup(api) {
          api.onResolve({ filter: /.*/ }, (args) => {
            if (!args.importer) return { path: 'page.jsx', namespace: 'openlife-ext' }
            if (Object.hasOwn(HOST_MODULES, args.path)) {
              return { path: args.path, namespace: 'openlife-host' }
            }
            if ((args.path === './page.css' || args.path === 'page.css') && cssSource != null) {
              importedCss = true
              return { path: 'page.css', namespace: 'openlife-ext' }
            }
            throw new Error('扩展页面不支持导入模块：' + args.path)
          })
          api.onLoad({ filter: /.*/, namespace: 'openlife-host' }, (args) => ({
            contents: HOST_MODULES[args.path],
            loader: 'js',
          }))
          api.onLoad({ filter: /.*/, namespace: 'openlife-ext' }, (args) => {
            if (args.path === 'page.css') {
              return { contents: cssSource ?? '', loader: 'css' }
            }
            return { contents: jsxSource, loader: 'jsx' }
          })
        },
      },
    ],
  })

  const outMap = Object.fromEntries(
    built.outputFiles.map((f) => [f.path.replace(/\\/g, '/').split('/').pop(), f.text]),
  )
  const rawJs = outMap['page.js']
  check(typeof rawJs === 'string' && rawJs.trim(), '扩展页面编译结果为空')

  const js =
    `;(function(){\n${rawJs}\n` +
    `if(typeof window!=="undefined"&&typeof window.__OPENLIFE_REGISTER_EXT__==="function"){` +
    `window.__OPENLIFE_REGISTER_EXT__(${JSON.stringify(id)},__openlife_ext_mod__);}\n` +
    `})();\n`

  let css = outMap['page.css'] || ''
  if (cssSource != null && cssSource.trim() && !importedCss) {
    const transformed = await transform(cssSource, {
      loader: 'css',
      minify: true,
      logLevel: 'silent',
    })
    css = css ? css + '\n' + transformed.code : transformed.code
  }
  const hasCss = Boolean(css.trim())

  if (write && distDir) {
    mkdirSync(distDir, { recursive: true })
    writeAtomic(jsPath, js)
    if (hasCss) writeAtomic(cssPath, css)
    else rmSync(cssPath, { force: true })
    writeAtomic(metaPath, JSON.stringify({ id, version, hasCss }))
  }

  return {
    id,
    hasPage: true,
    hasCss,
    version,
    js,
    css,
    jsPath: write && distDir ? jsPath : '',
    cssPath: write && distDir && hasCss ? cssPath : '',
  }
}

function validateAgent(mod, manifest, backendVersion) {
  if (!mod.agent) return null
  const {
    bot = manifest.bot,
    context,
    actions: descriptions = {},
    title,
    route,
    watchKinds = [],
    summarize,
    directActions = [],
    asyncActions = [],
    scheduleResult,
  } = mod.agent

  check(
    typeof bot === 'string' && !!bot.trim() && typeof context === 'function',
    '扩展 agent 须声明负责助手和同步 context() 方法',
  )
  const cleanBot = bot.trim()
  for (const [key, hint] of Object.entries(descriptions)) {
    check(
      Object.hasOwn(mod.actions || {}, key) &&
        typeof hint === 'string' &&
        hint.trim() &&
        hint.length <= 500 &&
        typeof mod.actions[key] === 'function',
      '扩展助手操作需要函数实现和说明：' + key,
    )
  }
  if (title !== undefined) {
    check(typeof title === 'string' && title.trim() && title.length <= 60, '扩展名称格式有误')
  }
  if (route !== undefined) {
    check(typeof route === 'string' && (!route || ROUTE_RE.test(route.trim().replace(/^\/+/, ''))), '扩展路由格式有误')
  }
  check(
    Array.isArray(watchKinds) && watchKinds.every((k) => typeof k === 'string' && k.trim()),
    'watchKinds 须为非空字符串数组',
  )
  if (summarize !== undefined) {
    check(summarize?.constructor?.name === 'Function', 'summarize 须为同步函数')
  }
  check(
    Array.isArray(directActions) &&
      directActions.every((a) => typeof a === 'string' && Object.hasOwn(descriptions, a)),
    'directActions 须为已声明的助手操作',
  )
  check(
    Array.isArray(asyncActions) &&
      asyncActions.every((a) => typeof a === 'string' && Object.hasOwn(descriptions, a)),
    'asyncActions 须为已声明的助手操作',
  )

  const asyncSet = new Set(asyncActions)
  for (const [key, fn] of Object.entries(mod.actions || {})) {
    if (fn?.constructor?.name === 'AsyncFunction') asyncSet.add(key)
  }
  const cleanDirectActions = [...new Set(directActions.filter((a) => !asyncSet.has(a)))]

  let cleanScheduleResult = null
  if (scheduleResult !== undefined && scheduleResult !== null) {
    check(
      scheduleResult && typeof scheduleResult === 'object' && !Array.isArray(scheduleResult),
      'scheduleResult 须为对象',
    )
    const { jobId, action, timeZone = '', instructions = '' } = scheduleResult
    check(typeof jobId === 'string' && jobId.trim() && jobId.trim().length <= 100, 'scheduleResult.jobId 无效')
    check(
      typeof action === 'string' &&
        Object.hasOwn(descriptions, action) &&
        cleanDirectActions.includes(action) &&
        !asyncSet.has(action) &&
        !/^(remove|delete|drop|clear|purge)/i.test(action),
      'scheduleResult.action 须为已声明的非破坏性同步直接操作',
    )
    check(typeof timeZone === 'string' && timeZone.length <= 100, 'scheduleResult.timeZone 无效')
    const cleanTimeZone = timeZone.trim()
    if (cleanTimeZone) {
      try {
        new Intl.DateTimeFormat('en-CA', { timeZone: cleanTimeZone })
      } catch {
        check(false, 'scheduleResult.timeZone 不是有效的 IANA 时区')
      }
    }
    check(typeof instructions === 'string' && instructions.length <= 1000, 'scheduleResult.instructions 过长')
    cleanScheduleResult = {
      jobId: jobId.trim(),
      action,
      timeZone: cleanTimeZone,
      instructions: instructions.trim(),
    }
  }

  return {
    ...mod.agent,
    bot: cleanBot,
    title: typeof title === 'string' && title.trim() ? title.trim() : manifest.title,
    route:
      typeof route === 'string' && route.trim()
        ? route.trim().replace(/^\/+/, '')
        : manifest.route,
    watchKinds: [...new Set(watchKinds.map((k) => k.trim()))],
    directActions: cleanDirectActions,
    asyncActions: [...asyncSet],
    scheduleResult: cleanScheduleResult,
    summarize: summarize || null,
    descriptions: { ...descriptions },
    version: backendVersion,
  }
}

export async function loadExtensions() {
  registry.clear()
  const rootDir = extensionsDir()
  if (!existsSync(rootDir)) {
    touch()
    return []
  }

  const entries = readdirSync(rootDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    if (entry.name.startsWith('.') || !entry.isDirectory()) continue
    const id = entry.name
    if (!isValidExtensionId(id)) continue

    const extDir = join(rootDir, id)
    const hasJsx = existsSync(join(extDir, 'page.jsx'))
    const hasCssFile = existsSync(join(extDir, 'page.css'))

    const record = {
      id,
      dir: extDir,
      title: id,
      route: 'ext/' + id,
      bot: 'assistant',
      icon: 'blocks',
      defaultPin: false,
      syncIntervalMinutes: 0,
      secrets: [],
      hasPage: hasJsx,
      hasCss: false,
      hasSync: false,
      version: '',
      js: '',
      css: '',
      jsPath: '',
      cssPath: '',
      loadError: '',
      mod: null,
      agent: null,
      actions: {},
      ctx: null,
    }

    const errors = []
    let manifestOk = false
    try {
      const manifest = parseManifest(extDir, id)
      Object.assign(record, manifest)
      manifestOk = true
    } catch (err) {
      errors.push(redactSecrets(String(err?.message || err || 'manifest 加载失败')))
    }

    record.ctx = createExtensionContext(record)

    if (manifestOk) {
      const backendPath = join(extDir, 'backend.mjs')
      if (existsSync(backendPath)) {
        try {
          const backendBytes = readFileSync(backendPath)
          const backendHash = digest(backendBytes)
          const mod = await import(pathToFileURL(backendPath).href + '?v=' + backendHash)
          await mod.setup?.(record.ctx)
          const actionMap = {}
          for (const [key, fn] of Object.entries(mod.actions || {})) {
            check(ACTION_KEY_RE.test(key) && typeof fn === 'function', '无效的扩展操作：' + key)
            actionMap[key] = fn
          }
          if (mod.sync !== undefined) {
            check(typeof mod.sync === 'function', 'sync 须为函数')
          }
          const agent = validateAgent(mod, record, backendHash)
          record.mod = mod
          record.actions = actionMap
          record.agent = agent
          record.hasSync = typeof mod.sync === 'function'
        } catch (err) {
          errors.push(redactSecrets(String(err?.message || err || 'backend.mjs 加载失败')))
        }
      }

      if (hasJsx) {
        try {
          if (process.env.OPENLIFE_REHEARSAL === '1') {
            const distJs = join(extDir, 'dist', 'page.js')
            const distCss = join(extDir, 'dist', 'page.css')
            const jsxText = readFileSync(join(extDir, 'page.jsx'), 'utf8')
            const cssText = hasCssFile ? readFileSync(join(extDir, 'page.css'), 'utf8') : ''
            record.version = digest(JSON.stringify([COMPILER_REV, id, jsxText, cssText])).slice(0, 16)
            record.js = existsSync(distJs) ? readFileSync(distJs, 'utf8') : ''
            record.css = existsSync(distCss) ? readFileSync(distCss, 'utf8') : ''
            record.hasPage = true
            record.hasCss = Boolean(record.css.trim()) || hasCssFile
            record.jsPath = existsSync(distJs) ? distJs : ''
            record.cssPath = existsSync(distCss) ? distCss : ''
          } else {
            const compiled = await compileExtensionUi(extDir, id)
            record.hasPage = compiled.hasPage
            record.hasCss = compiled.hasCss
            record.version = compiled.version
            record.js = compiled.js
            record.css = compiled.css
            record.jsPath = compiled.jsPath
            record.cssPath = compiled.cssPath
          }
        } catch (err) {
          record.hasPage = true
          errors.push(redactSecrets(String(err?.message || err || 'page.jsx 编译失败')))
        }
      }
    }

    if (errors.length) {
      record.loadError = errors.join('；').slice(0, 400)
    }

    registry.set(id, record)
  }

  touch()
  return extensionSnapshot()
}

export function getExtensionRecords() {
  return [...registry.values()]
}

export function getExtensionRecord(id) {
  return registry.get(id) || null
}

function isPinned(record) {
  const pref = get('extPrefs', record.id)
  if (pref && typeof pref.pin === 'boolean') return pref.pin
  return Boolean(record.defaultPin)
}

function secretStatuses(record) {
  const bag = getSecret('ext:' + record.id)
  const stored = bag && typeof bag === 'object' && !Array.isArray(bag) ? bag : {}
  return record.secrets.map((s) => ({
    key: s.key,
    label: s.label,
    hint: s.hint,
    kind: s.kind,
    secret: s.secret,
    configured: typeof stored[s.key] === 'string' && stored[s.key].trim().length > 0,
  }))
}

function hasRequiredSecrets(record) {
  const statuses = secretStatuses(record)
  for (let i = 0; i < record.secrets.length; i++) {
    if (record.secrets[i].required && !statuses[i]?.configured) return false
  }
  return true
}

export function extensionSnapshot() {
  return [...registry.values()].map((rec) => {
    const secrets = secretStatuses(rec)
    const secretsReady = hasRequiredSecrets(rec)
    const sync = connectorStatus('ext:' + rec.id, !rec.loadError && rec.hasSync && secretsReady)
    return {
      id: rec.id,
      title: rec.title,
      route: rec.route,
      bot: rec.bot,
      icon: rec.icon,
      pin: isPinned(rec),
      hasPage: rec.hasPage,
      hasCss: rec.hasCss,
      hasSync: rec.hasSync,
      syncIntervalMinutes: rec.syncIntervalMinutes,
      version: rec.version,
      loadError: rec.loadError,
      secrets,
      sync,
    }
  })
}

export function extensionAsset(id, kind) {
  if (!isValidExtensionId(id)) return null
  if (kind !== 'js' && kind !== 'css') return null
  const rec = registry.get(id)
  if (!rec || rec.loadError) return null
  if (kind === 'js') {
    if (!rec.js) return null
    return {
      body: rec.js,
      contentType: 'text/javascript; charset=utf-8',
      version: rec.version,
    }
  }
  if (!rec.hasCss || !rec.css) return null
  return {
    body: rec.css,
    contentType: 'text/css; charset=utf-8',
    version: rec.version,
  }
}

export async function syncExtension(id) {
  check(isValidExtensionId(id), '扩展编号无效')
  const rec = registry.get(id)
  check(rec, '找不到扩展 ' + id)
  check(!rec.loadError, '扩展当前处于异常状态，无法同步')
  check(rec.hasSync && typeof rec.mod?.sync === 'function', '该扩展未提供同步能力')
  check(!syncingExts.has(id), '扩展正在同步，请稍后再试')

  syncingExts.add(id)
  lastSyncAttempts.set(id, Date.now())
  let pushedCount = 0
  const syncCtx = createExtensionContext(rec, {
    onPush: () => {
      pushedCount++
    },
  })

  try {
    const raw = await rec.mod.sync(syncCtx)
    const count =
      typeof raw === 'number' && Number.isFinite(raw)
        ? Math.max(0, Math.floor(raw))
        : raw && typeof raw === 'object' && typeof raw.count === 'number' && Number.isFinite(raw.count)
          ? Math.max(0, Math.floor(raw.count))
          : pushedCount
    recordSyncSuccess('ext:' + id, count)
    return { id, count }
  } catch (err) {
    recordSyncFailure('ext:' + id, err)
    throw new Error(redactSecrets(String(err?.message || err || '同步失败')).slice(0, 300))
  } finally {
    syncingExts.delete(id)
  }
}

export async function syncDueExtensions(now = Date.now()) {
  const results = []
  for (const rec of registry.values()) {
    if (rec.loadError || !rec.hasSync || !rec.syncIntervalMinutes || rec.syncIntervalMinutes <= 0) continue
    if (syncingExts.has(rec.id)) continue
    if (!hasRequiredSecrets(rec)) continue
    const health = getSyncHealth('ext:' + rec.id)
    const lastTime = Math.max(lastSyncAttempts.get(rec.id) || 0, health.lastRun || 0)
    if (now - lastTime < rec.syncIntervalMinutes * 60000) continue
    try {
      results.push(await syncExtension(rec.id))
    } catch {
      // Errors are recorded via recordSyncFailure; never crash tick().
    }
  }
  return results
}

export function grantExtensionSecrets(id, values) {
  check(isValidExtensionId(id), '扩展编号无效')
  check(
    registry.has(id) || existsSync(join(extensionsDir(), id)),
    '找不到目标扩展 ' + id,
  )
  check(values && typeof values === 'object' && !Array.isArray(values), '请提供有效的凭据内容')

  const existing = getSecret('ext:' + id)
  const next = existing && typeof existing === 'object' && !Array.isArray(existing) ? { ...existing } : {}
  let savedCount = 0
  for (const [key, value] of Object.entries(values)) {
    if (typeof key !== 'string' || !SECRET_KEY_RE.test(key)) continue
    if (typeof value !== 'string') continue
    const trimmed = value.trim()
    if (!trimmed) continue
    check(trimmed.length <= 16000, '凭据内容过长')
    next[key] = trimmed
    savedCount++
  }
  check(savedCount > 0, '请至少填写一项有效凭据')
  setSecret('ext:' + id, next)
  touch()
  return { id, configured: Object.keys(next).length }
}

export function setExtensionPin(id, pin) {
  check(isValidExtensionId(id), '扩展编号无效')
  check(registry.has(id), '找不到扩展 ' + id)
  const pinned = Boolean(pin)
  put('extPrefs', { id, pin: pinned })
  return { id, pin: pinned }
}
