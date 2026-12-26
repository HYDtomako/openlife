import { createInbox } from './inbox.mjs'
import { DatabaseSync } from 'node:sqlite'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { homedir } from 'node:os'

export const dataDir = resolve(
  process.env.OPENLIFE_DATA ||
    (process.platform === 'darwin'
      ? resolve(homedir(), 'Library', 'Application Support', 'OpenLife', 'data')
      : process.platform === 'win32'
        ? resolve(process.env.LOCALAPPDATA || homedir(), 'OpenLife', 'data')
        : resolve(process.env.XDG_DATA_HOME || resolve(homedir(), '.local', 'share'), 'openlife', 'data')),
)
mkdirSync(dataDir, { recursive: true })
export const workDir = resolve(dataDir, 'work')
mkdirSync(workDir, { recursive: true })

export const db = new DatabaseSync(resolve(dataDir, 'openlife.sqlite'))
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS items(
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, payload TEXT NOT NULL, created INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS by_kind ON items(kind,created);
`)
const upsert = db.prepare(
  'INSERT INTO items VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload',
)
const select = db.prepare('SELECT payload FROM items WHERE id=? AND kind=?')
const list = db.prepare('SELECT payload FROM items WHERE kind=? ORDER BY created, rowid')
const remove = db.prepare('DELETE FROM items WHERE id=? AND kind=?')
export const all = (kind) => list.all(kind).map((row) => JSON.parse(row.payload))
export const get = (kind, id) => JSON.parse(select.get(id, kind)?.payload || 'null')
// Only this process writes to the local database. Skip idle inbox snapshots.
export let revision = 0
export const inbox = createInbox(db)
let observer,
  watch,
  notified = false
export function onActivity(fn) {
  observer = fn
}
export function onMutation(fn) {
  watch = fn
}
// The transaction holds both writes. The wake-up is only a hint: if the
// write rolls back, the next tick cannot find an event to deliver.
function changed(kind, current, old) {
  if (kind === 'cards') {
    if (current) inbox.track(current, old)
    else if (old) inbox.finish(old.id, 'done')
  }
  if (!watch?.(kind, current, old) || !observer || notified) return
  notified = true
  setImmediate(() => {
    notified = false
    observer?.()
  })
}
export function drop(kind, id) {
  if (!db.isTransaction) return transaction(() => drop(kind, id))
  const old = get(kind, id)
  remove.run(id, kind)
  if (old) changed(kind, null, old)
  revision++
}
export function put(kind, data) {
  if (!db.isTransaction) return transaction(() => put(kind, data))
  const item = { id: randomUUID(), created: Date.now(), ...data, updated: Date.now() }
  const old = data.id ? get(kind, data.id) : null
  upsert.run(item.id, kind, JSON.stringify(item), item.created)
  changed(kind, item, old)
  revision++
  return item
}
export function transaction(fn) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
export function check(condition, message = '输入内容有误') {
  if (!condition) throw new Error(message)
}
export function requireItem(kind, id) {
  check(typeof id === 'string' && id, '缺少目标记录编号（' + kind + '）')
  const item = get(kind, id)
  check(item, '找不到对应记录，请刷新页面')
  return item
}

// Additive, one-time schema changes. Rolling back code must keep later user records.
export function migrate(id, change) {
  check(typeof id === 'string' && /^[a-z][\w.-]{1,99}$/.test(id), '请提供唯一的迁移名称')
  transaction(() => {
    db.exec('CREATE TABLE IF NOT EXISTS openlife_migrations(id TEXT PRIMARY KEY)')
    if (db.prepare('SELECT id FROM openlife_migrations WHERE id=?').get(id)) return
    const result = change(db)
    check(!result?.then, '数据库迁移必须同步完成')
    db.prepare('INSERT INTO openlife_migrations VALUES(?)').run(id)
  })
}
export function touch() {
  revision++
}
export const stamp = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

export function seed(defaultEngine = 'codex') {
  const engine = ['codex', 'claude', 'antigravity'].includes(defaultEngine) ? defaultEngine : 'codex'
  transaction(() => {
    if (get('settings', 'main')) return
    put('settings', {
      id: 'main',
      shared: '',
      notify: true,
      github: null,
      allowSelfEdit: true,
      obeliskEnabled: true,
    })
    put('bots', {
      id: 'assistant',
      name: 'chef',
      icon: 'leaf',
      role: '统筹目标、日程与团队。直接听取你的需求，协调分工，跟进结果并向你汇报。',
      engine,
      model: '',
      memory: '',
      github: true,
    })
  })
}
