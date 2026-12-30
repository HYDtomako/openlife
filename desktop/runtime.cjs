const { spawn } = require('node:child_process')
const { createServer } = require('node:net')
const {
  cpSync,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} = require('node:fs')
const { homedir } = require('node:os')
const { delimiter, dirname, join, resolve } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')

function getAppPaths() {
  let dataDir
  if (process.env.OPENLIFE_DATA) {
    dataDir = resolve(process.env.OPENLIFE_DATA)
  } else if (process.platform === 'darwin') {
    dataDir = resolve(homedir(), 'Library', 'Application Support', 'OpenLife', 'data')
  } else if (process.platform === 'win32') {
    dataDir = resolve(process.env.LOCALAPPDATA || homedir(), 'OpenLife', 'data')
  } else {
    dataDir = resolve(process.env.XDG_DATA_HOME || resolve(homedir(), '.local', 'share'), 'openlife', 'data')
  }
  const appRoot = resolve(dataDir, '..')
  return {
    appRoot,
    dataDir,
    runtimeDir: join(appRoot, 'runtime'),
    logPath: join(dataDir, 'server.log'),
    windowStatePath: join(dataDir, 'desktop-window.json'),
    prefsPath: join(dataDir, 'desktop-prefs.json'),
  }
}

function readJsonSafe(file, fallback = null) {
  try {
    if (!existsSync(file)) return fallback
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

function writeJsonSafe(file, data) {
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(data, null, 2), 'utf8')
  } catch {}
}

function linkNodeModules(targetNodeModules, runtimeNodeModules) {
  if (existsSync(runtimeNodeModules)) {
    try {
      const st = lstatSync(runtimeNodeModules)
      if (st.isSymbolicLink()) {
        rmSync(runtimeNodeModules, { force: true })
      } else {
        rmSync(runtimeNodeModules, { recursive: true, force: true })
      }
    } catch {}
  }
  try {
    symlinkSync(targetNodeModules, runtimeNodeModules, process.platform === 'win32' ? 'junction' : 'dir')
  } catch (error) {
    if (error.code !== 'EPERM' && error.code !== 'EACCES') throw error
    cpSync(targetNodeModules, runtimeNodeModules, { recursive: true })
  }
}

function copyTemplateToRuntime(templateDir, runtimeDir, bundledNodeModules) {
  mkdirSync(runtimeDir, { recursive: true })
  const managedEntries = [
    'package.json',
    'server.mjs',
    'supervisor.mjs',
    'launcher.mjs',
    'build.mjs',
    '.template-manifest.json',
    'lib',
    'web',
    'dist',
    'tests',
  ]
  for (const entry of managedEntries) {
    const src = join(templateDir, entry)
    const dst = join(runtimeDir, entry)
    if (!existsSync(src)) continue
    rmSync(dst, { recursive: true, force: true })
    cpSync(src, dst, { recursive: true })
  }
  if (!existsSync(join(runtimeDir, 'backend'))) {
    mkdirSync(join(runtimeDir, 'backend'), { recursive: true })
  }
  linkNodeModules(bundledNodeModules, join(runtimeDir, 'node_modules'))
}

function ensureRuntime({ isPackaged, resourcesPath, devRoot }) {
  const paths = getAppPaths()
  mkdirSync(paths.dataDir, { recursive: true })

  if (!isPackaged) {
    return {
      ...paths,
      isDev: true,
      nodeExec: process.env.OPENLIFE_NODE || (process.platform === 'win32' ? 'node.exe' : 'node'),
      runtimeDir: devRoot,
      templateDir: null,
      bundledNodeModules: null,
    }
  }

  const bundledRoot = join(resourcesPath, 'runtime')
  const nodeExec = join(bundledRoot, 'node', process.platform === 'win32' ? 'node.exe' : 'node')
  const templateDir = join(bundledRoot, 'template')
  const bundledNodeModules = join(bundledRoot, 'node_modules')

  if (!existsSync(nodeExec)) throw new Error('找不到内置 Node 运行时: ' + nodeExec)
  if (!existsSync(join(templateDir, 'supervisor.mjs'))) throw new Error('找不到 OpenLife 运行模板: ' + templateDir)

  const templateManifest = readJsonSafe(join(templateDir, '.template-manifest.json'), {})
  const installedManifest = readJsonSafe(join(paths.runtimeDir, '.template-manifest.json'), null)
  const needsInit = !existsSync(join(paths.runtimeDir, 'supervisor.mjs'))
  const needsUpgrade = !needsInit && templateManifest.hash && installedManifest?.hash !== templateManifest.hash

  if (needsInit) {
    copyTemplateToRuntime(templateDir, paths.runtimeDir, bundledNodeModules)
  } else if (needsUpgrade) {
    const backupDir = join(paths.appRoot, 'runtime-backups', new Date().toISOString().replace(/[:.]/g, '-'))
    try {
      mkdirSync(backupDir, { recursive: true })
      for (const entry of ['server.mjs', 'lib', 'web', 'dist', 'backend', '.template-manifest.json']) {
        const src = join(paths.runtimeDir, entry)
        if (existsSync(src)) cpSync(src, join(backupDir, entry), { recursive: true })
      }
    } catch {}
    copyTemplateToRuntime(templateDir, paths.runtimeDir, bundledNodeModules)
  } else {
    const runtimeMods = join(paths.runtimeDir, 'node_modules')
    let shouldRelink = !existsSync(runtimeMods)
    if (!shouldRelink) {
      try {
        shouldRelink = lstatSync(runtimeMods).isSymbolicLink()
      } catch {
        shouldRelink = true
      }
    }
    if (shouldRelink) linkNodeModules(bundledNodeModules, runtimeMods)
  }

  return {
    ...paths,
    isDev: false,
    nodeExec,
    templateDir,
    bundledNodeModules,
  }
}

function resetRuntimeToBaseline(runtimeInfo) {
  if (runtimeInfo.isDev || !runtimeInfo.templateDir) {
    throw new Error('开发模式下不执行出厂基线重置')
  }
  for (const dir of ['backend', '.openlife-deps', '.openlife-worktrees']) {
    rmSync(join(runtimeInfo.runtimeDir, dir), { recursive: true, force: true })
  }
  copyTemplateToRuntime(runtimeInfo.templateDir, runtimeInfo.runtimeDir, runtimeInfo.bundledNodeModules)
}

function buildNodePath(nodeExec, baseEnv = process.env) {
  const nodeDir = dirname(nodeExec)
  const existingPath = baseEnv.PATH || baseEnv.Path || ''
  if (!nodeDir || nodeDir === '.') return existingPath
  const parts = existingPath.split(delimiter).filter(Boolean)
  const already = parts.some((p) =>
    process.platform === 'win32' ? p.toLowerCase() === nodeDir.toLowerCase() : p === nodeDir,
  )
  return already ? existingPath : [nodeDir, ...parts].join(delimiter)
}

function buildChildEnv({ nodeExec, dataDir, port, baseEnv = process.env }) {
  const env = { ...baseEnv }
  const nextPath = buildNodePath(nodeExec, baseEnv)
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === 'path' && key !== 'PATH') delete env[key]
  }
  if (nextPath) env.PATH = nextPath
  env.OPENLIFE_PORT = String(port)
  env.OPENLIFE_DATA = dataDir
  env.OPENLIFE_DESKTOP = '1'
  return env
}

function hasPendingUpdate(dataDir) {
  return Boolean(dataDir && existsSync(join(dataDir, 'updates', 'pending.json')))
}

function hasRollbackTarget(runtimeInfo) {
  if (!runtimeInfo?.dataDir || !runtimeInfo?.runtimeDir) return false
  if (hasPendingUpdate(runtimeInfo.dataDir)) return true
  const archiveDir = join(runtimeInfo.dataDir, 'versions')
  const record = readJsonSafe(join(archiveDir, 'history.json'), null)
  if (!record || !Array.isArray(record.rows) || !record.rows.length) return false
  if (record.site && resolve(record.site) !== resolve(runtimeInfo.runtimeDir)) return false
  const installedHash = String(
    readJsonSafe(join(runtimeInfo.runtimeDir, '.template-manifest.json'), null)?.hash || '',
  ).trim()
  const recordedHash = typeof record.templateHash === 'string' ? record.templateHash.trim() : ''
  if ((recordedHash || installedHash) && recordedHash !== installedHash) return false
  const validRows = record.rows.filter(
    (row) => row && !row.failed && typeof row.id === 'string' && existsSync(join(archiveDir, row.id + '.json')),
  )
  if (!validRows.length) return false
  if (validRows.length >= 2) return true

  const snap = readJsonSafe(join(archiveDir, validRows[0].id + '.json'), null)
  if (!snap || typeof snap !== 'object') return false
  const webName = /^[a-zA-Z][\w-]*\.(?:jsx?|css)$/
  for (const [name, saved] of Object.entries(snap)) {
    if (name === 'dist/app.js' || name === 'dist/app.css' || typeof saved !== 'string') continue
    const filePath = name.startsWith('extensions/')
      ? join(runtimeInfo.dataDir, name)
      : webName.test(name)
        ? join(runtimeInfo.runtimeDir, 'web', name)
        : join(runtimeInfo.runtimeDir, name)
    if (!existsSync(filePath)) return true
    try {
      if (readFileSync(filePath, 'utf8') !== saved) return true
    } catch {
      return true
    }
  }
  return false
}

async function checkHealth(port, timeoutMs = 1500) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    })
    if (!res.ok) return null
    const data = await res.json()
    return data && data.app === 'openlife' ? data : null
  } catch {
    return null
  }
}

function isSupervisorAlive(dataDir) {
  const lock = join(dataDir, 'supervisor.pid')
  if (!existsSync(lock)) return false
  try {
    const pid = Number(readFileSync(lock, 'utf8').trim())
    if (!Number.isInteger(pid) || pid <= 0) return false
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function tryBindPort(port) {
  return new Promise((resolvePort) => {
    const srv = createServer()
    srv.unref()
    srv.once('error', () => resolvePort(0))
    srv.listen(port, '127.0.0.1', () => {
      const actual = srv.address().port
      srv.close(() => resolvePort(actual))
    })
  })
}

async function resolvePort(dataDir, preferred = Number(process.env.OPENLIFE_PORT || 4317)) {
  const health = await checkHealth(preferred, 1200)
  if (health && health.ready !== false) {
    return { port: preferred, existing: true, health }
  }
  if (isSupervisorAlive(dataDir)) {
    for (let i = 0; i < 20; i++) {
      await delay(200)
      const h = await checkHealth(preferred, 1000)
      if (h && h.ready !== false) return { port: preferred, existing: true, health: h }
    }
  }
  const boundPreferred = await tryBindPort(preferred)
  if (boundPreferred) return { port: boundPreferred, existing: false }
  const fallback = await tryBindPort(0)
  if (!fallback) throw new Error('无法为本机服务分配可用端口')
  return { port: fallback, existing: false }
}

async function startSupervisor({ nodeExec, runtimeDir, dataDir, port, logPath, restore = false, onNotify, onExit }) {
  mkdirSync(dataDir, { recursive: true })
  const logStream = createWriteStream(logPath, { flags: 'a' })
  logStream.write(
    `\n--- OpenLife Desktop Launch ${new Date().toISOString()} (port ${port}${restore ? ', restore' : ''}) ---\n`,
  )

  const args = ['supervisor.mjs']
  if (typeof restore === 'string' && restore) {
    args.push('--restore', restore)
  } else if (restore === true) {
    args.push('--restore')
  }

  const child = spawn(nodeExec, args, {
    cwd: runtimeDir,
    windowsHide: true,
    env: buildChildEnv({ nodeExec, dataDir, port }),
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  let stdoutBuf = ''
  let lastStderr = ''

  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    logStream.write(chunk)
    stdoutBuf += chunk
    const lines = stdoutBuf.split(/\r?\n/)
    stdoutBuf = lines.pop() || ''
    for (const line of lines) {
      const marker = '[openlife:notify] '
      if (line.startsWith(marker)) {
        try {
          const payload = JSON.parse(line.slice(marker.length))
          onNotify?.(payload)
        } catch {}
      }
    }
  })

  child.stderr.setEncoding('utf8').on('data', (chunk) => {
    logStream.write(chunk)
    lastStderr = (lastStderr + chunk).slice(-2000)
  })

  let exited = false
  let exitCode = null
  child.once('exit', (code, signal) => {
    exited = true
    exitCode = code
    logStream.end()
    onExit?.({ code, signal, stderr: lastStderr })
  })

  for (let i = 0; i < 180; i++) {
    if (exited) {
      const detail = lastStderr.trim()
      throw new Error(
        detail ? `OpenLife 本地服务启动失败：\n${detail}` : `OpenLife 本地服务意外退出（状态码 ${exitCode ?? '未知'}）`,
      )
    }
    const health = await checkHealth(port, 1200)
    if (health && health.ready !== false) {
      return { child, health }
    }
    await delay(150)
  }

  try {
    child.kill()
  } catch {}
  throw new Error('等待 OpenLife 服务就绪超时，请查看运行日志。')
}

async function requestShutdown(port) {
  const url = `http://127.0.0.1:${port}`
  const htmlRes = await fetch(url, { signal: AbortSignal.timeout(2500), redirect: 'error' })
  const html = await htmlRes.text()
  const token = html.match(/name="openlife" content="([^"]+)"/)?.[1]
  if (!token) throw new Error('未能识别本机服务令牌')
  const res = await fetch(url + '/api', {
    method: 'POST',
    headers: { 'x-openlife': token, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'shutdown' }),
    signal: AbortSignal.timeout(4000),
  })
  const data = await res.json()
  if (data.stopping) return { stopping: true }
  return { stopping: false, busy: true, error: data.error || '服务仍在处理任务' }
}

async function waitForExit(child, timeoutMs = 10000) {
  if (!child || child.exitCode !== null) return true
  return await new Promise((resolveExit) => {
    const timer = setTimeout(() => resolveExit(false), timeoutMs)
    child.once('exit', () => {
      clearTimeout(timer)
      resolveExit(true)
    })
  })
}

function runNodeScript({ nodeExec, runtimeDir, script, args = [], dataDir, port }) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(nodeExec, [script, ...args], {
      cwd: runtimeDir,
      windowsHide: true,
      env: buildChildEnv({ nodeExec, dataDir, port }),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    let err = ''
    child.stdout.setEncoding('utf8').on('data', (c) => (out += c))
    child.stderr.setEncoding('utf8').on('data', (c) => (err += c))
    child.once('error', rejectRun)
    child.once('exit', (code) => {
      if (code === 0) resolveRun({ out: out.trim(), err: err.trim() })
      else rejectRun(new Error((err || out || `退出码 ${code}`).trim()))
    })
  })
}

module.exports = {
  getAppPaths,
  readJsonSafe,
  writeJsonSafe,
  buildNodePath,
  buildChildEnv,
  hasPendingUpdate,
  hasRollbackTarget,
  ensureRuntime,
  resetRuntimeToBaseline,
  checkHealth,
  resolvePort,
  startSupervisor,
  requestShutdown,
  waitForExit,
  runNodeScript,
}
