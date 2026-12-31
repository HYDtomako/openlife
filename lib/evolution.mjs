// A proposed change is data until explicitly approved. Build against a virtual
// snapshot so even a failed compile never touches the working tree.
import { build } from 'esbuild'
import { createHash, randomUUID } from 'node:crypto'
import { join, basename, relative } from 'node:path'
import { readFileSync, existsSync, readdirSync, lstatSync } from 'node:fs'
import { check, put, get, all, drop, requireItem, transaction, db } from './store.mjs'
import * as engines from './engines.mjs'
import {
  namePattern,
  root,
  site,
  dataDir,
  target,
  editable,
  isExtensionFile,
  isExtensionUiFile,
  version,
  replace,
  prepare,
  complete,
  manifest,
} from './deployment.mjs'
import { validateBackend, rehearse, runWorkspaceTests, ensureManaged } from './trial.mjs'
import * as features from './features.mjs'
import { compileExtensionUi, loadExtensions, extensionSnapshot } from './extensions.mjs'
import { memorySnapshot } from './memory.mjs'
import { packages } from './packages.mjs'
import {
  ensureDevWorkspace as gitEnsureDevWorkspace,
  hasDevWorkspace as gitHasDevWorkspace,
  headCommit,
  inspectWorkspace,
  repoPath,
  resetDevWorkspace as gitResetDevWorkspace,
  unifiedDiff,
} from './git.mjs'
import { sources as coreSources, remember, listVersions, versionSource } from './versions.mjs'
export { site }

function readExtensionSources() {
  const extRoot = join(dataDir, 'extensions')
  const out = {}
  if (!existsSync(extRoot)) return out
  for (const entry of readdirSync(extRoot, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (!entry.isDirectory()) continue
    const dir = join(extRoot, entry.name)
    for (const name of ['manifest.json', 'backend.mjs', 'page.jsx', 'page.css']) {
      const logical = `extensions/${entry.name}/${name}`
      if (!isExtensionFile(logical)) continue
      const full = join(dir, name)
      if (!existsSync(full)) continue
      try {
        if (!lstatSync(full).isFile()) continue
        out[logical] = readFileSync(full, 'utf8')
      } catch {}
    }
  }
  return out
}

export function sources(allowMissing = false) {
  return {
    ...coreSources(allowMissing),
    ...readExtensionSources(),
  }
}

function extensionOnly(files) {
  return Object.fromEntries(Object.entries(files).filter(([k]) => isExtensionFile(k)))
}

function extensionIdsIn(files) {
  const ids = new Set()
  for (const file of Object.keys(files)) {
    if (isExtensionFile(file)) ids.add(file.split('/')[1])
  }
  return [...ids].sort()
}

async function compileCandidateExtensions(files, onlyIds = null) {
  const filter = onlyIds ? new Set(onlyIds) : null
  const result = {}
  for (const id of extensionIdsIn(files)) {
    if (filter && !filter.has(id)) continue
    const manifestKey = `extensions/${id}/manifest.json`
    const jsxKey = `extensions/${id}/page.jsx`
    const cssKey = `extensions/${id}/page.css`
    let manifestObj = null
    if (Object.hasOwn(files, manifestKey)) {
      try {
        manifestObj = JSON.parse(files[manifestKey])
      } catch {
        throw Error(manifestKey + ' 不是合法的 JSON')
      }
      check(
        manifestObj && typeof manifestObj === 'object' && !Array.isArray(manifestObj),
        manifestKey + ' 必须为 JSON 对象',
      )
      check(!manifestObj.id || manifestObj.id === id, `${manifestKey} 中的 id 与目录名 ${id} 不一致`)
      check(typeof manifestObj.title === 'string' && manifestObj.title.trim(), manifestKey + ' 缺少有效的 title 字段')
      check(typeof manifestObj.bot === 'string' && manifestObj.bot.trim(), manifestKey + ' 缺少有效的 bot 字段')
    }
    const hasJsx = Object.hasOwn(files, jsxKey) && Boolean(files[jsxKey].trim())
    const hasCss = Object.hasOwn(files, cssKey) && Boolean(files[cssKey].trim())
    let compiled = { id, hasPage: false, hasCss: false, js: '', css: '', version: 'preview' }
    if (hasJsx) {
      compiled = await compileExtensionUi(null, id, {
        jsx: files[jsxKey],
        css: hasCss ? files[cssKey] : null,
        write: false,
      })
    }
    result[id] = {
      id,
      manifest: manifestObj,
      hasPage: Boolean(compiled.hasPage),
      hasCss: Boolean(compiled.hasCss),
      js: compiled.js || '',
      css: compiled.css || '',
      version: compiled.version || 'preview',
    }
  }
  return result
}

function assertSelfEditAllowed() {
  check(get('settings', 'main')?.allowSelfEdit !== false, '当前已在配置中关闭工作台源码自进化，请在配置中开启后再试')
}

export function actionFiles(action) {
  if (!action) return []
  if (action.files && typeof action.files === 'object') return Object.keys(action.files)
  return [...new Set((action.edits || []).map((e) => e.file))]
}

function applyEdits(original, edits) {
  check(Array.isArray(edits) && edits.length && edits.length <= 30, '需返回 1 到 30 个源码片段')
  const result = { ...original }
  for (const { file, find, replace } of edits) {
    check(editable(file), '请使用前端裸文件名、现有服务模块的相对路径、backend/小写名称.mjs 或 extensions/<id>/*')
    if (!namePattern.test(file) && !isExtensionUiFile(file)) check(original['server.mjs'], '当前预览没有后端源码')
    if (!Object.hasOwn(original, file)) check(!existsSync(target(file)), '文件已存在')
    check(
      typeof replace === 'string' && typeof find === 'string' && replace.length < 70000 && replace !== find,
      '无有效替换内容',
    )
    if (!(file in result)) {
      check(
        !find && replace.trim() && !Object.keys(result).some((n) => n.toLowerCase() === file.toLowerCase()),
        '新文件请将 find 留空',
      )
      result[file] = replace
    } else {
      const contents = result[file].replaceAll('\r\n', '\n'),
        needle = find.replaceAll('\r\n', '\n')
      check(
        needle && contents.indexOf(needle) >= 0 && contents.indexOf(needle) === contents.lastIndexOf(needle),
        file + ' 中的定位片段没有唯一匹配，请使用原文及缩进。' + needle.slice(0, 120),
      )
      result[file] = contents.replace(needle, () => replace)
    }
  }
  check(version(result) !== version(original), '修改前后相同')
  return result
}
async function compile(files) {
  const built = await build({
    absWorkingDir: root,
    entryPoints: ['./app.jsx'],
    outdir: 'dist',
    bundle: true,
    write: false,
    minify: true,
    jsx: 'automatic',
    target: ['chrome116', 'edge116'],
    logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [
      {
        name: 'workspace',
        setup(api) {
          api.onResolve({ filter: /.*/ }, (args) => {
            if (args.importer && args.namespace !== 'workspace') return
            const spec = args.path
            if (
              [
                'react',
                'react-dom/client',
                'react/jsx-runtime',
                'lucide-react',
                'react-markdown',
                'remark-gfm',
              ].includes(spec)
            )
              return
            const name = spec.replace(/^\.\//, '')
            const path = files[name] ? name : files[name + '.jsx'] ? name + '.jsx' : name + '.js'
            check(
              spec.startsWith('./') && namePattern.test(path) && Object.hasOwn(files, path),
              '不支持的导入 ' + spec,
            )
            return { path, namespace: 'workspace' }
          })
          api.onLoad({ filter: /.*/, namespace: 'workspace' }, (args) => ({
            contents: files[args.path],
            loader: args.path.endsWith('.css') ? 'css' : args.path.endsWith('.js') ? 'js' : 'jsx',
            resolveDir: root,
          }))
        },
      },
    ],
  })
  const output = Object.fromEntries(built.outputFiles.map((f) => [basename(f.path), f.text]))
  check(output['app.js'] && output['app.css'], '缺少页面脚本或样式')
  return output
}
export async function prepareChange(edits, original = sources()) {
  assertSelfEditAllowed()
  const next = applyEdits(original, edits)
  const backend = edits.some((e) => !namePattern.test(e.file) && !isExtensionUiFile(e.file))
  const frontend = edits.some((e) => namePattern.test(e.file) || isExtensionUiFile(e.file))
  const touchedExtIds = [...new Set(edits.filter((e) => isExtensionFile(e.file)).map((e) => e.file.split('/')[1]))]
  const deps = packages(next[manifest])
  const old = packages(original[manifest])
  const changed = Object.entries(deps)
    .filter(([key, v]) => old[key] !== v)
    .map(([name, v]) => name + '@' + v)
  check(
    Object.keys(old).every((name) => Object.hasOwn(deps, name)),
    '请保留已有的后端依赖',
  )
  if (backend) await validateBackend(next)
  if (touchedExtIds.length) await compileCandidateExtensions(next, touchedExtIds)
  await compile(next)
  const diffs = [...new Set(edits.map((e) => e.file))].map((file) => {
    const before = Object.hasOwn(original, file) ? original[file] : null
    const after = Object.hasOwn(next, file) ? next[file] : null
    return {
      file,
      path: repoPath(file),
      status: before === null ? 'added' : after === null ? 'deleted' : 'modified',
      diff: unifiedDiff(repoPath(file), before, after),
    }
  })
  return {
    edits,
    diffs,
    backend,
    frontend,
    packages: changed,
    base: version(original),
    after: version(next),
    key: randomUUID(),
  }
}

const workspaceIgnoredDirs = new Set([
  '.git',
  '.agents',
  'node_modules',
  'dist',
  '.openlife-deps',
  '.openlife-worktrees',
])
const workspaceIgnoredPrefix = (name) =>
  name.startsWith('.openlife-trial-') || name.startsWith('.openlife-test-')

function collectWorkspaceHashes(baseDir, current = baseDir, entries = []) {
  if (!existsSync(current)) return entries
  for (const entry of readdirSync(current)) {
    if (current === baseDir && (workspaceIgnoredDirs.has(entry) || workspaceIgnoredPrefix(entry))) continue
    if (entry === '.git') continue
    const full = join(current, entry)
    const stat = lstatSync(full)
    const rel = relative(baseDir, full).replaceAll('\\', '/')
    if (stat.isSymbolicLink()) {
      entries.push([rel, 'symlink'])
      continue
    }
    if (stat.isDirectory()) {
      collectWorkspaceHashes(baseDir, full, entries)
    } else if (stat.isFile()) {
      const digest = createHash('sha256').update(readFileSync(full)).digest('hex')
      entries.push([rel, digest])
    }
  }
  return entries
}

export function workspaceFingerprint(workspace) {
  const dir = typeof workspace === 'string' ? workspace : workspace?.dir
  const head = workspace?.git ? headCommit(dir) || '' : ''
  const entries = collectWorkspaceHashes(dir).sort((a, b) => a[0].localeCompare(b[0]))
  const hash = createHash('sha256')
  hash.update('head:' + head + '\n')
  for (const [rel, digest] of entries) hash.update(rel + '\0' + digest + '\n')
  return hash.digest('hex')
}

function emitProgress(onProgress, stage, label, detail = '', tool = '') {
  if (typeof onProgress !== 'function') return
  try {
    onProgress({
      stage,
      label: String(label || '').slice(0, 80),
      detail: String(detail || '').replace(/\s+/g, ' ').trim().slice(0, 120),
      tool,
      at: Date.now(),
    })
  } catch {}
}

export function ensureDevWorkspace(botId) {
  return gitEnsureDevWorkspace(botId, sources())
}

export function resetDevWorkspace(botId) {
  return gitResetDevWorkspace(botId)
}

export function hasDevWorkspace(botId) {
  return gitHasDevWorkspace(botId)
}

async function verifyWorkspaceState(
  workspace,
  original,
  { surface = 'full', runTests = false, onProgress } = {},
) {
  emitProgress(onProgress, 'checking', '正在检查源码改动范围…', '', 'openlife_check')
  const inspected = inspectWorkspace(workspace, original, { surface })
  const { next, files, diffs, changed } = inspected
  const backend = changed.some((file) => !namePattern.test(file) && !isExtensionUiFile(file))
  const frontend = changed.some((file) => namePattern.test(file) || isExtensionUiFile(file))
  const touchedExtIds = [...new Set(changed.filter(isExtensionFile).map((file) => file.split('/')[1]))]
  const isExtOnly = changed.length > 0 && changed.every(isExtensionFile)
  const deps = packages(next[manifest])
  const old = packages(original[manifest])
  const changedPackages = Object.entries(deps)
    .filter(([key, v]) => old[key] !== v)
    .map(([name, v]) => name + '@' + v)
  check(
    Object.keys(old).every((name) => Object.hasOwn(deps, name)),
    '请保留已有的后端依赖',
  )

  if (isExtOnly) {
    if (backend) {
      emitProgress(
        onProgress,
        'checking',
        '正在快速校验扩展后端与清单…',
        touchedExtIds.join('、'),
        'openlife_check',
      )
      const touchedSet = new Set(touchedExtIds)
      const extValidationFiles = Object.fromEntries(
        Object.entries(next).filter(
          ([file]) => isExtensionFile(file) && touchedSet.has(file.split('/')[1]),
        ),
      )
      await validateBackend(extValidationFiles)
    }
    if (touchedExtIds.length) {
      emitProgress(
        onProgress,
        'checking',
        '正在编译扩展界面…',
        touchedExtIds.join('、'),
        'openlife_check',
      )
      await compileCandidateExtensions(next, touchedExtIds)
    }
    let testResult = null
    if (runTests) {
      emitProgress(onProgress, 'checking', '正在运行回归测试…', '', 'openlife_check')
      testResult = await runWorkspaceTests(workspace.dir)
    }
    return {
      next,
      files,
      diffs,
      changed,
      backend,
      frontend,
      packages: changedPackages,
      rehearsed: false,
      fastPath: true,
      testResult,
    }
  }

  if (backend) {
    emitProgress(
      onProgress,
      'checking',
      '正在静态校验后端模块…',
      changed.slice(0, 4).join('、'),
      'openlife_check',
    )
    await validateBackend(next)
  }
  if (touchedExtIds.length) {
    emitProgress(
      onProgress,
      'checking',
      '正在编译扩展界面…',
      touchedExtIds.join('、'),
      'openlife_check',
    )
    await compileCandidateExtensions(next, touchedExtIds)
  }
  emitProgress(onProgress, 'checking', '正在构建前端产物…', changed.length + ' 个文件', 'openlife_check')
  const output = await compile(next)
  let rehearsed = false
  if (backend && !changedPackages.length) {
    emitProgress(onProgress, 'checking', '正在沙箱试运行验证…', '', 'openlife_check')
    await rehearse(next, output, { requireManaged: false, installDeps: false })
    rehearsed = true
  }
  let testResult = null
  if (runTests) {
    emitProgress(onProgress, 'checking', '正在运行回归测试…', '', 'openlife_check')
    testResult = await runWorkspaceTests(workspace.dir)
  }
  return {
    next,
    files,
    diffs,
    changed,
    backend,
    frontend,
    packages: changedPackages,
    rehearsed,
    fastPath: false,
    testResult,
  }
}

export async function checkDevWorkspace(bot, { surface = 'full', runTests = false, onProgress } = {}) {
  assertSelfEditAllowed()
  const botId = typeof bot === 'string' ? bot : bot?.id
  const workspace = ensureDevWorkspace(botId)
  const original = sources()
  try {
    const res = await verifyWorkspaceState(workspace, original, {
      surface,
      runTests,
      onProgress,
    })
    return {
      ok: res.testResult ? Boolean(res.testResult.passed) : true,
      dir: workspace.dir,
      files: res.changed,
      backend: res.backend,
      frontend: res.frontend,
      rehearsed: res.rehearsed,
      fastPath: Boolean(res.fastPath),
      packages: res.packages,
      ...(res.testResult
        ? {
            tested: Boolean(res.testResult.passed),
            testSummary: res.testResult.summary,
            testOutput: res.testResult.output,
          }
        : {}),
    }
  } catch (error) {
    return {
      ok: false,
      dir: workspace.dir,
      error: error.message,
    }
  }
}

export async function proposeDevWorkspace(
  bot,
  { title, body, surface = 'full', onProgress } = {},
) {
  assertSelfEditAllowed()
  check(typeof title === 'string' && title.trim(), '需要中文标题')
  check(typeof body === 'string' && body.trim(), '需要改动说明')
  const botId = typeof bot === 'string' ? bot : bot?.id
  const workspace = ensureDevWorkspace(botId)
  const original = sources()
  const verified = await verifyWorkspaceState(workspace, original, {
    surface,
    runTests: false,
    onProgress,
  })
  return {
    type: 'app_edit',
    title: title.trim().slice(0, 180),
    body: body.trim().slice(0, 5000),
    action: {
      mode: 'worktree',
      files: verified.files,
      diffs: verified.diffs,
      checks: {
        compiled: true,
        backendValidated: verified.backend,
        rehearsed: verified.rehearsed,
        tested: false,
        fastPath: Boolean(verified.fastPath),
      },
      backend: verified.backend,
      frontend: verified.frontend,
      packages: verified.packages,
      base: version(original),
      after: version(verified.next),
      key: randomUUID(),
    },
  }
}

export async function proposeRestore(id) {
  assertSelfEditAllowed()
  const row = listVersions().find((v) => v.id === id)
  check(row, '未找到这个版本')
  const original = sources(),
    next = { ...extensionOnly(original), ...versionSource(id) }
  const edits = [...new Set([...Object.keys(original), ...Object.keys(next)])]
    .filter((file) => original[file] !== next[file])
    .map((file) => ({ file, find: original[file] || '', replace: next[file] || '' }))
  check(edits.length, '当前已是该版本')
  await compile(next)
  const backend = edits.some((e) => !namePattern.test(e.file) && !isExtensionUiFile(e.file))
  if (backend) await validateBackend(next)
  const deps = packages(next[manifest]),
    old = packages(original[manifest])
  return {
    title: '恢复 · ' + row.title.slice(0, 100),
    body:
      '切换到 ' +
      new Date(row.time).toLocaleString('zh-CN') +
      ' 保存的完整程序版本。此后的程序修改会一并撤销，工作台记录保留。',
    type: 'app_edit',
    action: {
      edits,
      backend,
      frontend: edits.some((e) => namePattern.test(e.file) || isExtensionUiFile(e.file)),
      restoreId: id,
      packages: Object.entries(deps)
        .filter(([k, v]) => old[k] !== v)
        .map(([k, v]) => k + '@' + v),
      base: version(original),
      after: version(next),
      key: randomUUID(),
    },
  }
}
function applyActionTo(base, action) {
  let next
  if (action.restoreId) {
    next = { ...extensionOnly(base), ...versionSource(action.restoreId) }
  } else if (action.files && typeof action.files === 'object') {
    next = { ...base }
    for (const [file, content] of Object.entries(action.files)) {
      check(editable(file), '不可写入 ' + file)
      if (content === null) delete next[file]
      else {
        check(typeof content === 'string', '无效的文件内容')
        next[file] = content
      }
    }
  } else {
    next = applyEdits(base, action.edits)
  }
  return next
}
function reconstructDisjointBase(original, action) {
  if (!action || action.restoreId) return null
  const touched = actionFiles(action)
  if (!touched.length || !touched.every(isExtensionFile)) return null
  const touchedExtIds = new Set(touched.map((file) => file.split('/')[1]))
  const byVersion = new Map()
  for (const rel of all('releases')) {
    if (rel?.version && rel?.from && rel.patch && typeof rel.patch === 'object') {
      byVersion.set(rel.version, rel)
    }
  }
  let curr = { ...original }
  const seen = new Set()
  for (let hop = 0; hop < 20; hop++) {
    const ver = version(curr)
    if (ver === action.base) return curr
    if (seen.has(ver)) return null
    seen.add(ver)
    const rel = byVersion.get(ver)
    if (!rel) return null
    const patchFiles = Object.keys(rel.patch)
    if (
      !patchFiles.length ||
      !patchFiles.every(isExtensionFile) ||
      patchFiles.some((file) => touchedExtIds.has(file.split('/')[1]))
    ) {
      return null
    }
    for (const [file, prev] of Object.entries(rel.patch)) {
      if (prev === null || prev === undefined) delete curr[file]
      else curr[file] = prev
    }
    if (version(curr) !== rel.from) return null
  }
  return version(curr) === action.base ? curr : null
}
function candidate(card) {
  const original = sources()
  check(card.type === 'app_edit' && card.state === 'open', '项目已变化，请基于新版重新生成改动')
  if (card.action?.base === version(original)) {
    const next = applyActionTo(original, card.action)
    check(version(next) === card.action.after, '候选版本校验失败')
    return { original, next, rebased: false }
  }
  const reconstructedBase = reconstructDisjointBase(original, card.action)
  check(reconstructedBase, '项目已变化，请基于新版重新生成改动')
  check(version(applyActionTo(reconstructedBase, card.action)) === card.action.after, '候选版本校验失败')
  const next = applyActionTo(original, card.action)
  return { original, next, rebased: true }
}
function safeInlineJson(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}
export function buildPreviewState(liveState) {
  const source = liveState || {
    bots: all('bots'),
    cards: all('cards').map(({ files, photo, ...c }) => ({
      ...c,
      attachments: files?.map((f) => f.name),
    })),
    jobs: all('jobs'),
    goals: all('goals'),
    memory: memorySnapshot(),
    conversations: {},
    watches: [],
    features: features.featureState?.() || {},
    featureMeta: features.featureCatalog?.() || [],
    extensions: extensionSnapshot?.() || [],
    release: all('releases').at(-1)?.title,
    settings: get('settings', 'main') || {},
    engines: engines.installed || {},
    installed: engines.installed || {},
    preferredEngine: engines.preferredEngine?.() || 'codex',
    agy: engines.agySnapshot?.() || {},
    usage: engines.usageSummary?.() || {},
    login: {},
  }
  const cards = (source.cards || []).map((c) => {
    if (c.type !== 'app_edit' || !c.action) return c
    const { files, edits, diffs, ...rest } = c.action
    return {
      ...c,
      action: {
        ...rest,
        ...(files && typeof files === 'object'
          ? { files: Object.fromEntries(Object.keys(files).map((f) => [f, ''])) }
          : {}),
        ...(Array.isArray(edits) ? { edits: edits.map((e) => ({ file: e.file })) } : {}),
      },
    }
  })
  const { mailError: _staleMailError, ...cleanSource } = source
  return {
    ...cleanSource,
    memory: source.memory || memorySnapshot(),
    features: source.features || {},
    featureMeta: source.featureMeta || features.featureCatalog?.() || [],
    cards,
  }
}
export async function preview(key, res, liveState) {
  const card = all('cards').find((c) => c.type === 'app_edit' && c.action?.key === key)
  check(card, '预览已过期')
  const { original, next } = candidate(card)
  const output = await compile(next)
  const compiledExts = await compileCandidateExtensions(next)
  const nonce = randomUUID()
  const previewState = buildPreviewState(liveState)
  const origExtIds = new Set(extensionIdsIn(original))
  const nextExtIds = new Set(extensionIdsIn(next))
  const existingExts = Array.isArray(previewState.extensions)
    ? previewState.extensions
    : extensionSnapshot() || []
  const extById = new Map(
    existingExts.filter((e) => e && (!origExtIds.has(e.id) || nextExtIds.has(e.id))).map((e) => [e.id, e]),
  )
  for (const [id, ext] of Object.entries(compiledExts)) {
    const prev = extById.get(id) || {}
    const m = ext.manifest || {}
    extById.set(id, {
      ...prev,
      id,
      title: m.title || prev.title || id,
      route: m.route || prev.route || 'ext/' + id,
      bot: m.bot || prev.bot || 'assistant',
      icon: m.icon || prev.icon || 'star',
      pin: m.pin !== undefined ? Boolean(m.pin) : Boolean(prev.pin),
      hasPage: ext.hasPage,
      hasCss: ext.hasCss,
      hasSync: Boolean(next[`extensions/${id}/backend.mjs`]?.includes('sync') || prev.hasSync),
      version: 'preview',
      loadError: null,
    })
  }
  previewState.extensions = [...extById.values()]
  const previewExtMap = Object.fromEntries(
    Object.entries(compiledExts)
      .filter(([, ext]) => ext.hasPage || ext.hasCss)
      .map(([id, ext]) => [id, { css: ext.css || '', loaded: true, inlined: true }]),
  )
  const extInlineCss = Object.values(compiledExts)
    .map((ext) => ext.css)
    .filter(Boolean)
    .join('\n')
  const extInlineJs = Object.values(compiledExts)
    .filter((ext) => ext.hasPage && ext.js)
    .map((ext) => `;try{${ext.js}}catch(e){console.error(e)};`)
    .join('\n')
  const shim =
    `(()=>{const state=${safeInlineJson(previewState)};` +
    `window.__OPENLIFE_PREVIEW_EXTS__=${safeInlineJson(previewExtMap)};` +
    `window.fetch=async(url,init)=>{` +
    `const method=(init?.method||"GET").toUpperCase();` +
    `if(method!=="GET")return new Response(JSON.stringify({error:"预览模式只读，不会保存修改"}),{status:400,headers:{"Content-Type":"application/json; charset=utf-8"}});` +
    `const h=init?.headers;const tag=h instanceof Headers?h.get("if-none-match"):h?.["If-None-Match"]||h?.["if-none-match"];` +
    `if(tag==='"preview"')return new Response(null,{status:304});` +
    `return new Response(JSON.stringify(state),{status:200,headers:{"Content-Type":"application/json; charset=utf-8","ETag":'"preview"'}});` +
    `};` +
    `for(const name of ["localStorage","sessionStorage"]){const map=new Map();Object.defineProperty(window,name,{value:{getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,String(v)),removeItem:k=>map.delete(k)}})};` +
    `window.onerror=()=>{const r=document.getElementById("root");if(r&&!r.children.length)r.textContent="预览失败，请返回卡片要求助手修复。"};` +
    `})();`
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy':
      "sandbox allow-scripts; default-src 'none'; frame-ancestors 'self'; script-src 'nonce-" +
      nonce +
      "'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'",
  })
  const markPath = existsSync(join(site, 'web/mark.svg')) ? join(site, 'web/mark.svg') : join(root, 'web/mark.svg')
  const markUri = existsSync(markPath)
    ? 'data:image/svg+xml;base64,' + readFileSync(markPath).toString('base64')
    : ''
  let previewJs = output['app.js']
  let previewCss = output['app.css'] + (extInlineCss ? '\n' + extInlineCss : '')
  if (markUri) {
    previewJs = previewJs
      .replaceAll('"/mark.svg"', JSON.stringify(markUri))
      .replaceAll("'/mark.svg'", JSON.stringify(markUri))
    previewCss = previewCss
      .replaceAll('"/mark.svg"', JSON.stringify(markUri))
      .replaceAll("'/mark.svg'", JSON.stringify(markUri))
      .replaceAll('url(/mark.svg)', `url(${JSON.stringify(markUri)})`)
  }
  res.end(
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="openlife" content="preview"><style>' +
      previewCss.replace(/<\/style/gi, '<\\/style') +
      '</style><div id="root"></div><script nonce="' +
      nonce +
      '">' +
      shim +
      previewJs.replace(/<\/script/gi, '<\\/script') +
      extInlineJs.replace(/<\/script/gi, '<\\/script') +
      '</script></html>',
  )
}
async function install(before, after, cardId, commit, { skipRehearsal = false } = {}) {
  const writes = []
  for (const file of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (before[file] !== after[file]) writes.push([file, after[file], before[file]])
  }
  let coreFrontend = false
  let coreBackend = false
  let extBackendOrManifest = false
  const touchedExtIds = new Set()
  for (const [name] of writes) {
    if (isExtensionUiFile(name)) {
      touchedExtIds.add(name.split('/')[1])
    } else if (isExtensionFile(name)) {
      extBackendOrManifest = true
      touchedExtIds.add(name.split('/')[1])
    } else if (namePattern.test(name)) {
      coreFrontend = true
    } else {
      coreBackend = true
    }
  }
  const needsRestart = coreBackend || extBackendOrManifest
  if (touchedExtIds.size) await compileCandidateExtensions(after, touchedExtIds)
  const output = coreFrontend || needsRestart ? await compile(after) : null
  const manifestUnchanged = (before[manifest] ?? '') === (after[manifest] ?? '')
  if (needsRestart) {
    if (skipRehearsal && manifestUnchanged) {
      ensureManaged()
    } else {
      await validateBackend(after)
      await rehearse(after, output)
    }
  }
  check(version(sources()) === version(before), '源码发生变化，请重新生成')
  if (output && (coreFrontend || coreBackend)) {
    for (const file of ['dist/app.js', 'dist/app.css']) {
      const path = target(file)
      writes.push([file, output[basename(file)], existsSync(path) ? readFileSync(path, 'utf8') : null])
    }
  }
  const touched = writes.map(([name]) => name).filter(editable)
  remember()
  const restarting = needsRestart ? prepare(writes, db, cardId, { files: touched }) : undefined
  const applied = []
  let txResult
  try {
    txResult = transaction(() => {
      for (const write of writes) {
        replace(target(write[0]), write[1])
        applied.push(write)
      }
      const result = commit()
      if (!restarting) remember(get('cards', cardId)?.title, cardId, undefined, touched)
      return { ...result, restarting }
    })
  } catch (error) {
    for (const [file, , old] of applied.reverse()) replace(target(file), old)
    if (restarting) complete(restarting)
    throw error
  }
  if (!restarting && touchedExtIds.size) {
    await loadExtensions()
  }
  return txResult
}
export async function approveChange(id, key) {
  assertSelfEditAllowed()
  const card = requireItem('cards', id)
  check(key && card.action?.key === key, '请查看改动并明确确认应用')
  const { original, next, rebased } = candidate(card)
  const skipRehearsal =
    !rebased &&
    card.action.mode === 'worktree' &&
    card.action.checks?.rehearsed === true &&
    card.action.checks?.backendValidated === true &&
    !(card.action.packages?.length) &&
    (original[manifest] ?? '') === (next[manifest] ?? '')
  return install(
    original,
    next,
    id,
    () => {
      check(requireItem('cards', id).state === 'open', '卡片已处理')
      const patch = Object.fromEntries(actionFiles(card.action).map((f) => [f, original[f] ?? null]))
      put('releases', { patch, title: card.title, version: version(next), from: version(original), card: id })
      put('cards', { ...card, state: 'done', applied: true, result: '已应用到 OpenLife', pinned: false })
      return { reload: true }
    },
    { skipRehearsal },
  )
}
export async function undoChange() {
  const latest = all('releases').at(-1)
  check(latest, '目前没有已应用的源码修改')
  const before = sources()
  check(latest.version === version(before), '此后源码已由其他方式改动，为避免覆盖，需要先检查差异')
  const next = { ...before }
  for (const [name, body] of Object.entries(latest.patch)) {
    if (body === null) delete next[name]
    else next[name] = body
  }
  check(version(next) === latest.from, '无法确认原始版本')
  return install(before, next, latest.card, () => {
    const card = requireItem('cards', latest.card)
    put('cards', { ...card, result: '已撤销此次源码修改' })
    drop('releases', latest.id)
    return { reload: true }
  })
}
