// Isolated Git worktree workspaces, strict boundary diffing, and managed commits.
// Kept outside the editable core so self-edits cannot weaken workspace checks.
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { core, dataDir, editable, isExtensionFile, isExtensionUiFile, namePattern, site } from './deployment.mjs'

const ignoredDirs = new Set(['.git', '.agents', 'node_modules', 'dist', '.openlife-deps', '.openlife-worktrees'])
const ignoredPrefix = (name) => name.startsWith('.openlife-trial-') || name.startsWith('.openlife-test-')
const normalize = (text) => String(text ?? '').replaceAll('\r\n', '\n')
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')

export const repoPath = (file) => (namePattern.test(file) ? 'web/' + file : file)
export const logicalName = (rel) => {
  const posix = rel.replaceAll('\\', '/').replace(/^\.\//, '')
  if (posix.startsWith('web/')) {
    const bare = posix.slice(4)
    if (namePattern.test(bare)) return bare
  }
  return posix
}

function runGit(args, { cwd = site, env = process.env, allowFail = false } = {}) {
  try {
    return execFileSync('git', args, {
      cwd,
      env,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 20000,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  } catch (error) {
    if (allowFail) return null
    throw new Error('Git 操作失败：' + (error.stderr || error.message || '').toString().trim().slice(0, 300))
  }
}

export function isGitRepo(dir = site) {
  if (!existsSync(join(dir, '.git'))) return false
  const inside = runGit(['rev-parse', '--is-inside-work-tree'], { cwd: dir, allowFail: true })
  if (inside !== 'true') return false
  return !!runGit(['rev-parse', '--verify', 'HEAD'], { cwd: dir, allowFail: true })
}

export function headCommit(dir = site) {
  if (!isGitRepo(dir)) return null
  return runGit(['rev-parse', '--short', 'HEAD'], { cwd: dir, allowFail: true })
}

function walkFiles(baseDir, current = baseDir, result = new Map(), rejectSymlink = false) {
  if (!existsSync(current)) return result
  for (const entry of readdirSync(current)) {
    if (current === baseDir && (ignoredDirs.has(entry) || ignoredPrefix(entry))) continue
    if (entry === '.git') continue
    const full = join(current, entry)
    const stat = lstatSync(full)
    if (stat.isSymbolicLink()) {
      if (rejectSymlink) throw new Error('禁止在源码改动中创建符号链接：' + relative(baseDir, full))
      continue
    }
    if (stat.isDirectory()) {
      walkFiles(baseDir, full, result, rejectSymlink)
    } else if (stat.isFile()) {
      const rel = relative(baseDir, full).replaceAll('\\', '/')
      result.set(rel, { full, size: stat.size })
    }
  }
  return result
}

function hashDirectory(baseDir) {
  const files = walkFiles(baseDir)
  const hashes = new Map()
  for (const [rel, info] of files) hashes.set(rel, sha256(readFileSync(info.full)))
  return hashes
}

function overlayEditable(wsDir, baseFiles) {
  // Ensure every editable file in the workspace matches the live baseFiles snapshot exactly.
  const current = walkFiles(wsDir)
  for (const [rel, info] of current) {
    const logical = logicalName(rel)
    if (editable(logical) && !Object.hasOwn(baseFiles, logical)) rmSync(info.full, { force: true })
  }
  for (const [logical, contents] of Object.entries(baseFiles)) {
    if (!editable(logical)) continue
    const dest = join(wsDir, repoPath(logical))
    mkdirSync(dirname(dest), { recursive: true })
    writeFileSync(dest, contents, 'utf8')
  }
}

function mirrorExtensions(wsDir, baseFiles) {
  const extRoot = join(dataDir, 'extensions')
  if (!existsSync(extRoot)) return
  let rootStat
  try {
    rootStat = lstatSync(extRoot)
  } catch {
    return
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return
  for (const id of readdirSync(extRoot)) {
    const extDir = join(extRoot, id)
    let dirStat
    try {
      dirStat = lstatSync(extDir)
    } catch {
      continue
    }
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) continue
    for (const name of ['manifest.json', 'backend.mjs', 'page.jsx', 'page.css']) {
      const logical = `extensions/${id}/${name}`
      if (!isExtensionFile(logical) || Object.hasOwn(baseFiles, logical)) continue
      const src = join(extDir, name)
      if (!existsSync(src)) continue
      let fileStat
      try {
        fileStat = lstatSync(src)
      } catch {
        continue
      }
      if (fileStat.isSymbolicLink() || !fileStat.isFile()) continue
      const dest = join(wsDir, 'extensions', id, name)
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSync(dest, readFileSync(src, 'utf8'), 'utf8')
    }
  }
}

export function createWorkspace(baseFiles, { dir = site, rootDir } = {}) {
  const worktreesDir = rootDir ? join(rootDir, 'worktrees') : join(dir, '.openlife-worktrees')
  mkdirSync(worktreesDir, { recursive: true })
  const wsDir = join(worktreesDir, randomUUID())
  const usedGit = isGitRepo(dir)
  const links = []

  try {
    if (usedGit) {
      runGit(['-c', 'core.autocrlf=false', 'worktree', 'add', '--detach', '--no-checkout', wsDir, 'HEAD'], {
        cwd: dir,
      })
      runGit(['-c', 'core.autocrlf=false', 'checkout', '--force', 'HEAD'], { cwd: wsDir })
    } else {
      mkdirSync(wsDir, { recursive: true })
      for (const name of ['lib', 'web', 'backend', 'tests', 'server.mjs', 'package.json', 'build.mjs']) {
        const src = join(dir, name)
        if (existsSync(src)) cpSync(src, join(wsDir, name), { recursive: true })
      }
    }

    overlayEditable(wsDir, baseFiles)
    mirrorExtensions(wsDir, baseFiles)

    // When created outside the repo root, try linking node_modules (ignore EPERM on cross-drive/sandboxed Windows).
    if (rootDir) {
      for (const folder of ['node_modules', '.openlife-deps']) {
        const src = join(dir, folder)
        const dest = join(wsDir, folder)
        if (existsSync(src) && !existsSync(dest)) {
          try {
            symlinkSync(resolve(src), dest, process.platform === 'win32' ? 'junction' : 'dir')
            links.push(dest)
          } catch {}
        }
      }
    }

    const baseline = hashDirectory(wsDir)
    let cleaned = false

    const cleanup = () => {
      if (cleaned) return
      cleaned = true
      try {
        rmSync(join(wsDir, '.agents'), { recursive: true, force: true, maxRetries: 3 })
      } catch {}
      for (const link of links) {
        try {
          if (existsSync(link)) unlinkSync(link)
        } catch {
          try {
            rmSync(link, { force: true })
          } catch {}
        }
      }
      if (usedGit) {
        runGit(['worktree', 'remove', '--force', wsDir], { cwd: dir, allowFail: true })
        runGit(['worktree', 'prune'], { cwd: dir, allowFail: true })
      }
      try {
        rmSync(wsDir, { recursive: true, force: true, maxRetries: 4 })
      } catch {}
      try {
        rmSync(baselineSidecar(wsDir), { force: true })
      } catch {}
    }

    return { dir: wsDir, git: usedGit, baseline, persistent: false, cleanup }
  } catch (error) {
    for (const link of links) {
      try {
        unlinkSync(link)
      } catch {}
    }
    if (usedGit) {
      runGit(['worktree', 'remove', '--force', wsDir], { cwd: dir, allowFail: true })
      runGit(['worktree', 'prune'], { cwd: dir, allowFail: true })
    }
    try {
      rmSync(wsDir, { recursive: true, force: true, maxRetries: 3 })
    } catch {}
    try {
      rmSync(baselineSidecar(wsDir), { force: true })
    } catch {}
    throw error
  }
}

const baselineSidecar = (wsDir) => resolve(wsDir) + '.baseline.json'

function unlinkJunctions(wsDir) {
  for (const folder of ['node_modules', '.openlife-deps']) {
    const link = join(wsDir, folder)
    try {
      if (lstatSync(link).isSymbolicLink()) {
        try {
          unlinkSync(link)
        } catch {
          rmSync(link, { force: true })
        }
      }
    } catch {}
  }
}

function linkNodeDeps(wsDir, dir = site) {
  for (const folder of ['node_modules', '.openlife-deps']) {
    const src = join(dir, folder)
    const dest = join(wsDir, folder)
    if (existsSync(src) && !existsSync(dest)) {
      try {
        symlinkSync(resolve(src), dest, process.platform === 'win32' ? 'junction' : 'dir')
      } catch {}
    }
  }
}

function populateWorkspaceDir(wsDir, baseFiles, dir = site) {
  const usedGit = isGitRepo(dir)
  if (usedGit) {
    runGit(['worktree', 'prune'], { cwd: dir, allowFail: true })
    runGit(['-c', 'core.autocrlf=false', 'worktree', 'add', '--detach', '--no-checkout', wsDir, 'HEAD'], {
      cwd: dir,
    })
    runGit(['-c', 'core.autocrlf=false', 'checkout', '--force', 'HEAD'], { cwd: wsDir })
  } else {
    mkdirSync(wsDir, { recursive: true })
    for (const name of ['lib', 'web', 'backend', 'tests', 'server.mjs', 'package.json', 'build.mjs']) {
      const src = join(dir, name)
      if (existsSync(src)) cpSync(src, join(wsDir, name), { recursive: true })
    }
  }
  if (baseFiles && typeof baseFiles === 'object' && Object.keys(baseFiles).length) {
    overlayEditable(wsDir, baseFiles)
  }
  mirrorExtensions(wsDir, baseFiles && typeof baseFiles === 'object' ? baseFiles : {})
  linkNodeDeps(wsDir, dir)
  return usedGit
}

export function devWorkspacePath(botId) {
  const hash = sha256(String(botId || 'assistant')).slice(0, 12)
  return join(dataDir, 'work', 'dev-' + hash)
}

export function isDevWorkspacePath(wsDir) {
  if (!wsDir || typeof wsDir !== 'string') return false
  const workRoot = resolve(dataDir, 'work')
  const resolved = resolve(wsDir)
  const rel = relative(workRoot, resolved).replaceAll('\\', '/')
  return /^dev-[0-9a-f]{12}$/.test(rel)
}

export function hasDevWorkspace(botId) {
  return existsSync(devWorkspacePath(botId))
}

export function saveWorkspaceBaseline(workspace) {
  if (!workspace?.dir || !(workspace.baseline instanceof Map)) return
  mkdirSync(dirname(resolve(workspace.dir)), { recursive: true })
  const payload = {
    git: Boolean(workspace.git),
    baseline: Object.fromEntries(workspace.baseline.entries()),
  }
  writeFileSync(baselineSidecar(workspace.dir), JSON.stringify(payload), 'utf8')
}

export function hasWorkspaceChanges(workspace) {
  if (!workspace?.dir || !existsSync(workspace.dir)) return false
  try {
    const current = walkFiles(workspace.dir)
    if (workspace.baseline instanceof Map) {
      for (const [rel, info] of current) {
        const hash = sha256(readFileSync(info.full))
        if (workspace.baseline.get(rel) !== hash) return true
      }
      for (const rel of workspace.baseline.keys()) {
        if (!current.has(rel)) return true
      }
      return false
    }
    if (isGitRepo(workspace.dir)) {
      const status = runGit(['status', '--porcelain'], { cwd: workspace.dir, allowFail: true })
      return Boolean(status && status.trim())
    }
    return false
  } catch {
    return false
  }
}

export function removeWorkspaceDir(wsDir, { dir = site } = {}) {
  const resolved = resolve(wsDir)
  try {
    rmSync(join(resolved, '.agents'), { recursive: true, force: true, maxRetries: 3 })
  } catch {}
  unlinkJunctions(resolved)
  if (isGitRepo(dir)) {
    runGit(['worktree', 'remove', '--force', resolved], { cwd: dir, allowFail: true })
    runGit(['worktree', 'prune'], { cwd: dir, allowFail: true })
  }
  try {
    rmSync(resolved, { recursive: true, force: true, maxRetries: 4 })
  } catch {}
  try {
    rmSync(baselineSidecar(resolved), { force: true })
  } catch {}
}

export function loadWorkspace(wsDir, baseFiles = null, { dir = site } = {}) {
  const resolved = resolve(wsDir)
  if (!existsSync(resolved)) return null
  const persistent = isDevWorkspacePath(resolved)
  const sidecar = baselineSidecar(resolved)
  let git = false
  let baseline = null
  if (existsSync(sidecar)) {
    try {
      const parsed = JSON.parse(readFileSync(sidecar, 'utf8'))
      git = Boolean(parsed?.git)
      if (parsed?.baseline && typeof parsed.baseline === 'object') {
        baseline = new Map(Object.entries(parsed.baseline))
      }
    } catch {}
  }
  if (!baseline) {
    git = existsSync(join(resolved, '.git'))
    baseline = new Map()
    if (baseFiles && typeof baseFiles === 'object') {
      for (const [logical, contents] of Object.entries(baseFiles)) {
        baseline.set(repoPath(logical), sha256(Buffer.from(String(contents ?? ''), 'utf8')))
      }
    }
  }
  let cleaned = false
  return {
    dir: resolved,
    git,
    baseline,
    persistent,
    reused: true,
    cleanup() {
      if (persistent || cleaned) return
      cleaned = true
      removeWorkspaceDir(resolved, { dir })
    },
  }
}

export function ensureDevWorkspace(botId, baseFiles = null, { dir = site } = {}) {
  const wsDir = devWorkspacePath(botId)
  const workRoot = dirname(wsDir)
  mkdirSync(workRoot, { recursive: true })
  if (existsSync(wsDir)) {
    linkNodeDeps(wsDir, dir)
    const existing = loadWorkspace(wsDir, baseFiles, { dir })
    if (!existsSync(baselineSidecar(wsDir)) && existing?.baseline instanceof Map) {
      try {
        saveWorkspaceBaseline(existing)
      } catch {}
    }
    return existing
  }
  try {
    const usedGit = populateWorkspaceDir(wsDir, baseFiles, dir)
    const baseline = hashDirectory(wsDir)
    const workspace = {
      dir: wsDir,
      git: usedGit,
      baseline,
      persistent: true,
      reused: false,
      cleanup() {},
    }
    saveWorkspaceBaseline(workspace)
    return workspace
  } catch (error) {
    removeWorkspaceDir(wsDir, { dir })
    throw error
  }
}

export function resetDevWorkspace(botId, { dir = site } = {}) {
  const wsDir = devWorkspacePath(botId)
  const existed = existsSync(wsDir) || existsSync(baselineSidecar(wsDir))
  removeWorkspaceDir(wsDir, { dir })
  return { ok: true, dir: wsDir, existed }
}

export function unifiedDiff(path, beforeText, afterText) {
  const before = beforeText == null ? [] : normalize(beforeText).split('\n')
  const after = afterText == null ? [] : normalize(afterText).split('\n')
  const header = [
    '--- ' + (beforeText == null ? '/dev/null' : 'a/' + path),
    '+++ ' + (afterText == null ? '/dev/null' : 'b/' + path),
  ]

  if (beforeText == null) {
    return [...header, `@@ -0,0 +1,${after.length} @@`, ...after.map((l) => '+' + l)].join('\n')
  }
  if (afterText == null) {
    return [...header, `@@ -1,${before.length} +0,0 @@`, ...before.map((l) => '-' + l)].join('\n')
  }

  // Trim identical prefix/suffix first to keep LCS tiny and fast.
  let start = 0
  while (start < before.length && start < after.length && before[start] === after[start]) start++
  let endB = before.length
  let endA = after.length
  while (endB > start && endA > start && before[endB - 1] === after[endA - 1]) {
    endB--
    endA--
  }

  const midB = before.slice(start, endB)
  const midA = after.slice(start, endA)
  const ops = []

  for (let i = 0; i < start; i++) ops.push([' ', before[i]])

  if (midB.length * midA.length <= 2_500_000) {
    const m = midB.length
    const n = midA.length
    const dp = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1))
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] = midB[i] === midA[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
      }
    }
    let i = 0,
      j = 0
    while (i < m && j < n) {
      if (midB[i] === midA[j]) {
        ops.push([' ', midB[i]])
        i++
        j++
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push(['-', midB[i++]])
      } else {
        ops.push(['+', midA[j++]])
      }
    }
    while (i < m) ops.push(['-', midB[i++]])
    while (j < n) ops.push(['+', midA[j++]])
  } else {
    for (const line of midB) ops.push(['-', line])
    for (const line of midA) ops.push(['+', line])
  }

  for (let i = endB; i < before.length; i++) ops.push([' ', before[i]])

  // Group into unified hunks with 3 lines of context.
  const context = 3
  const changedIdx = []
  ops.forEach(([t], idx) => {
    if (t !== ' ') changedIdx.push(idx)
  })
  if (!changedIdx.length) return ''

  const ranges = []
  for (const idx of changedIdx) {
    const s = Math.max(0, idx - context)
    const e = Math.min(ops.length - 1, idx + context)
    if (ranges.length && s <= ranges.at(-1)[1] + 1) ranges.at(-1)[1] = e
    else ranges.push([s, e])
  }

  const out = [...header]
  for (const [s, e] of ranges) {
    let oldStart = 1,
      newStart = 1
    for (let i = 0; i < s; i++) {
      if (ops[i][0] !== '+') oldStart++
      if (ops[i][0] !== '-') newStart++
    }
    let oldCount = 0,
      newCount = 0
    const body = []
    for (let i = s; i <= e; i++) {
      const [t, line] = ops[i]
      if (t !== '+') oldCount++
      if (t !== '-') newCount++
      body.push(t + line)
    }
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`)
    out.push(...body)
  }
  return out.join('\n')
}

export function inspectWorkspace(workspace, baseFiles, { surface = 'full' } = {}) {
  const current = walkFiles(workspace.dir, workspace.dir, new Map(), true)
  const touched = new Set()

  for (const [rel, info] of current) {
    const hash = sha256(readFileSync(info.full))
    if (workspace.baseline.get(rel) !== hash) touched.add(rel)
  }
  for (const rel of workspace.baseline.keys()) {
    if (!current.has(rel)) touched.add(rel)
  }

  if (!touched.size) throw new Error('尚未检测到任何源码修改')
  if (touched.size > 40) throw new Error('单次改动文件过多（最多 40 个文件）')

  const backendOnly = surface === 'backend' || surface === 'data'
  const uiOnly = surface === 'ui'
  const forbidden = []
  const disallowedUi = []
  const disallowedBackend = []
  const protectedDeletes = []
  const next = { ...baseFiles }
  const files = {}
  const diffs = []

  for (const rel of [...touched].sort()) {
    const logical = logicalName(rel)
    if (!editable(logical)) {
      forbidden.push(rel)
      continue
    }
    const isUiFile = namePattern.test(logical) || isExtensionUiFile(logical)
    const isUiAllowed = isUiFile || (isExtensionFile(logical) && logical.endsWith('/manifest.json'))
    if (backendOnly && isUiFile) {
      disallowedUi.push(rel)
      continue
    }
    if (uiOnly && !isUiAllowed) {
      disallowedBackend.push(rel)
      continue
    }
    const info = current.get(rel)
    const before = Object.hasOwn(baseFiles, logical) ? baseFiles[logical] : null
    if (!info) {
      if (core.includes(logical) || logical === 'app.jsx') {
        protectedDeletes.push(rel)
        continue
      }
      delete next[logical]
      files[logical] = null
      diffs.push({ file: logical, path: rel, status: 'deleted', diff: unifiedDiff(rel, before, null) })
    } else {
      if (info.size > 200000) throw new Error(rel + ' 超过单文件大小上限（200 KB）')
      const buf = readFileSync(info.full)
      if (buf.includes(0)) throw new Error('不支持写入二进制文件：' + rel)
      const after = normalize(buf.toString('utf8'))
      if (before !== null && normalize(before) === after) continue
      next[logical] = after
      files[logical] = after
      diffs.push({
        file: logical,
        path: rel,
        status: before === null ? 'added' : 'modified',
        diff: unifiedDiff(rel, before, after),
      })
    }
  }

  if (forbidden.length)
    throw new Error('禁止修改受保护文件：' + forbidden.join('、') + '。请还原这些文件后重试。')
  if (protectedDeletes.length)
    throw new Error('禁止删除核心源码文件：' + protectedDeletes.join('、'))
  if (disallowedUi.length)
    throw new Error('本次仅限后端，不能改变界面：' + disallowedUi.join('、'))
  if (disallowedBackend.length)
    throw new Error('本次仅限界面，不能修改后端文件：' + disallowedBackend.join('、'))
  if (!diffs.length) throw new Error('修改前后内容相同')

  return { next, files, diffs, changed: diffs.map((d) => d.file) }
}

export function commitRelease(changedFiles, title, dir = site) {
  if (!isGitRepo(dir) || !Array.isArray(changedFiles) || !changedFiles.length) return null
  const paths = [...new Set(changedFiles.filter((f) => editable(f) && !isExtensionFile(f)).map(repoPath))]
  if (!paths.length) return null
  try {
    runGit(['add', '-A', '--', ...paths], { cwd: dir })
    const unchanged = runGit(['diff', '--cached', '--quiet', '--', ...paths], { cwd: dir, allowFail: true })
    if (unchanged !== null) return headCommit(dir)
    const msg =
      'openlife: ' +
      String(title || '工作台更新')
        .replace(/[\r\n]+/g, ' ')
        .slice(0, 120)
    const env = { ...process.env }
    if (!runGit(['config', 'user.name'], { cwd: dir, allowFail: true })) env.GIT_AUTHOR_NAME = env.GIT_COMMITTER_NAME = 'OpenLife'
    if (!runGit(['config', 'user.email'], { cwd: dir, allowFail: true }))
      env.GIT_AUTHOR_EMAIL = env.GIT_COMMITTER_EMAIL = 'openlife@local'
    runGit(['commit', '-m', msg, '--', ...paths], { cwd: dir, env })
    return headCommit(dir)
  } catch {
    return null
  }
}
