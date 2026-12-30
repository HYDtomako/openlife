// Kept independent of the editable service, even when its imports no longer work.
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, mkdirSync, lstatSync, rmSync, renameSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

export const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
export const site = process.env.OPENLIFE_STAGE ? resolve(process.env.OPENLIFE_STAGE) : root
export function defaultDataDir() {
  if (process.env.OPENLIFE_DATA) return resolve(process.env.OPENLIFE_DATA)
  if (process.platform === 'darwin') return resolve(homedir(), 'Library', 'Application Support', 'OpenLife', 'data')
  if (process.platform === 'win32') return resolve(process.env.LOCALAPPDATA || homedir(), 'OpenLife', 'data')
  return resolve(process.env.XDG_DATA_HOME || resolve(homedir(), '.local', 'share'), 'openlife', 'data')
}
export const dataDir = defaultDataDir()
const updates = join(dataDir, 'updates')
const marker = join(updates, 'pending.json')
export const namePattern = /^[a-zA-Z][\w-]*\.(?:jsx?|css)$/
const reservedDevice = /(?:^|\/)(?:con|nul|prn|aux|(?:com|lpt)\d)(?:[./]|$)/i
export const extensionPattern =
  /^extensions\/([a-z][a-z0-9_-]{0,40})\/(?:manifest\.json|backend\.mjs|page\.jsx|page\.css)$/
export function isExtensionFile(file) {
  return typeof file === 'string' && !reservedDevice.test(file) && extensionPattern.test(file)
}
export function isExtensionUiFile(file) {
  return (
    typeof file === 'string' &&
    !reservedDevice.test(file) &&
    /^extensions\/[a-z][a-z0-9_-]{0,40}\/(?:page\.jsx|page\.css)$/.test(file)
  )
}
export const core = [
  'server.mjs',
  'lib/agent.mjs',
  'lib/domain.mjs',
  'lib/goals.mjs',
  'lib/github.mjs',
  'lib/store.mjs',
  'lib/memory.mjs',
  'lib/engines.mjs',
  'lib/conversation.mjs',
  'lib/continuity.mjs',
  'lib/checkins.mjs',
]
export const manifest = 'backend/dependencies.json'
export function editable(file) {
  if (typeof file !== 'string' || reservedDevice.test(file))
    return false
  return (
    core.includes(file) ||
    namePattern.test(file) ||
    /^backend\/[a-z][\w-]*\.mjs$/.test(file) ||
    file === manifest ||
    isExtensionFile(file)
  )
}
export function target(file, base = site) {
  if (!editable(file) && !['dist/app.js', 'dist/app.css'].includes(file)) throw Error('不可写入 ' + file)
  let path
  if (isExtensionFile(file)) {
    path = sameSite(base, site) ? join(dataDir, file) : join(base, 'data', file)
  } else if (namePattern.test(file)) {
    path = join(base, 'web', file)
  } else {
    path = join(base, file)
  }
  const parent = dirname(path)
  if (isExtensionFile(file)) {
    const extRoot = dirname(parent)
    if (existsSync(extRoot) && !lstatSync(extRoot).isDirectory()) throw Error('源码目录不能是链接')
  }
  if (existsSync(parent) && !lstatSync(parent).isDirectory()) throw Error('源码目录不能是链接')
  if (existsSync(path) && !lstatSync(path).isFile()) throw Error('源码不能是链接或目录')
  return path
}
export function version(files) {
  const h = createHash('sha256')
  for (const name of Object.keys(files).sort()) h.update(JSON.stringify([name, files[name]]))
  return h.digest('hex')
}
export function replace(path, contents) {
  if (contents == null) {
    rmSync(path, { force: true })
    return
  }
  mkdirSync(dirname(path), { recursive: true })
  const temp = path + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(temp, contents, { flag: 'wx' })
    renameSync(temp, path)
  } finally {
    rmSync(temp, { force: true })
  }
}
function sameSite(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const ra = resolve(a)
  const rb = resolve(b)
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb
}
export function pending() {
  if (!existsSync(marker)) return null
  let record
  try {
    record = JSON.parse(readFileSync(marker, 'utf8'))
  } catch {
    throw Error('检测到损坏的更新状态记录，请重新启动 OpenLife 后重试')
  }
  if (!record || typeof record !== 'object' || !/^[0-9a-f-]{36}$/.test(record.id))
    throw Error('检测到无效的更新状态记录，请重新启动 OpenLife 后重试')
  if (!sameSite(record.site, site)) {
    try {
      rmSync(marker, { force: true })
    } catch {}
    return null
  }
  return record
}
export function prepare(writes, db, card, metadata = {}) {
  if (pending()) throw Error('存在未完成的更新')
  const id = randomUUID()
  const dir = join(updates, id)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'before.sqlite')
  db.prepare('VACUUM INTO ?').run(file)
  const restore = writes.map(([name, , old]) => [name, old ?? null])
  replace(join(dir, 'files.json'), JSON.stringify(restore))
  replace(marker, JSON.stringify({ ...metadata, id, site, card }))
  return id
}
export function complete(id) {
  if (pending()?.id !== id) throw Error('更新编号不匹配')
  rmSync(marker)
}
// Called only after the process using the SQLite database has exited.
export function restore(record) {
  const dir = join(updates, record.id)
  const files = JSON.parse(readFileSync(join(dir, 'files.json'), 'utf8'))
  const dbPath = join(dataDir, 'openlife.sqlite')
  const backup = readFileSync(join(dir, 'before.sqlite'))
  for (const [file, contents] of files) {
    if (!editable(file) && !['dist/app.js', 'dist/app.css'].includes(file)) continue
    replace(target(file), contents)
  }
  for (const ext of ['-wal', '-shm', '-journal']) rmSync(dbPath + ext, { force: true })
  replace(dbPath, backup)
  complete(record.id)
}
