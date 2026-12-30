// This module runs even when no part of the editable application loads.
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { commitRelease, headCommit } from './git.mjs'
import {
  core,
  dataDir,
  site,
  root,
  namePattern,
  editable,
  target,
  version,
  replace,
  prepare,
  pending,
  restore,
} from './deployment.mjs'

const archive = join(dataDir, 'versions')
const index = join(archive, 'history.json')
const assets = ['dist/app.js', 'dist/app.css']
const fileFor = (id) => {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw Error('版本编号无效')
  return join(archive, id + '.json')
}
function read(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}
function sameSite(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const ra = resolve(a)
  const rb = resolve(b)
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb
}
export function templateHash(base = site) {
  const file = join(base, '.template-manifest.json')
  if (!existsSync(file)) return ''
  try {
    const parsed = read(file)
    return typeof parsed?.hash === 'string' ? parsed.hash.trim() : ''
  } catch {
    return ''
  }
}
function sameBaseline(record) {
  if (!record || typeof record !== 'object') return false
  if (!sameSite(record.site, site)) return false
  const current = templateHash(site)
  const recorded = typeof record.templateHash === 'string' ? record.templateHash.trim() : ''
  return recorded === current
}
function history() {
  if (!existsSync(index)) return []
  try {
    const record = read(index)
    if (!record || typeof record !== 'object' || !Array.isArray(record.rows)) return []
    if (!sameBaseline(record)) return []
    return record.rows
  } catch {
    return []
  }
}
function save(rows) {
  let staleIds = []
  if (existsSync(index)) {
    try {
      const prev = read(index)
      if (prev && !sameBaseline(prev) && Array.isArray(prev.rows)) {
        staleIds = prev.rows
          .map((r) => r?.id)
          .filter((id) => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id))
      }
    } catch {}
  }
  const kept = rows.slice(0, 6)
  const keptIds = new Set(kept.map((r) => r.id))
  const hash = templateHash(site)
  replace(index, JSON.stringify({ site, ...(hash ? { templateHash: hash } : {}), rows: kept }))
  for (const row of rows.slice(6))
    try {
      rmSync(fileFor(row.id), { force: true })
    } catch {}
  for (const oldId of staleIds) {
    if (keptIds.has(oldId)) continue
    try {
      rmSync(fileFor(oldId), { force: true })
    } catch {}
  }
}
export function listVersions() {
  return history().map(({ id, time, title, source, failed, commit }) => ({
    id,
    time,
    title,
    source,
    failed,
    commit,
  }))
}
export function sources(allowMissing = false) {
  const names = (allowMissing && !existsSync(join(site, 'web')) ? [] : readdirSync(join(site, 'web')))
    .filter((n) => namePattern.test(n))
    .sort()
  if (existsSync(join(site, 'server.mjs')) || allowMissing) {
    names.push(...core)
    if (existsSync(join(site, 'backend')))
      names.push(
        ...readdirSync(join(site, 'backend'))
          .map((n) => 'backend/' + n)
          .filter(editable)
          .sort(),
      )
  }
  return Object.fromEntries(
    names
      .filter((n) => !allowMissing || existsSync(target(n)))
      .map((name) => [name, readFileSync(target(name), 'utf8')]),
  )
}
function contents(partial = false) {
  const files = sources(partial)
  for (const name of assets)
    if (!partial || existsSync(target(name))) files[name] = readFileSync(target(name), 'utf8')
  return files
}
export function remember(title = '本机启动验证通过', labelCard, failedSource, touchedFiles = null) {
  if (site !== root) return
  const files = contents(),
    rows = history()
  const source = version(sources())
  if (rows[0]?.source === source) return
  if (labelCard) {
    const db = new DatabaseSync(join(dataDir, 'openlife.sqlite'), { readOnly: true })
    try {
      const stored = db.prepare("select payload from items where kind='cards' and id=?").get(labelCard)
      const card = stored && JSON.parse(stored.payload)
      if (card?.title)
        title = (card.applied && !card.result?.startsWith('已撤销') ? '' : '撤销 · ') + card.title
    } finally {
      db.close()
    }
  }
  const cleanTitle = String(title)
    .replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')
    .slice(0, 200)
  const commit = touchedFiles?.length ? commitRelease(touchedFiles, cleanTitle, site) : headCommit(site)
  const item = {
    id: randomUUID(),
    time: Date.now(),
    title: cleanTitle,
    source,
    hash: version(files),
    ...(commit ? { commit } : {}),
  }
  replace(fileFor(item.id), JSON.stringify(files))
  if (failedSource) for (const row of rows) if (row.source === failedSource) row.failed = true
  save([item, ...rows])
}
const allowed = (name) => assets.includes(name) || editable(name)
function readVerified(item) {
  const path = fileFor(item.id)
  if (!existsSync(path)) throw Error('找不到该版本的备份文件')
  const raw = read(path)
  if (version(raw) !== item.hash || ![...assets, 'server.mjs'].every((k) => typeof raw[k] === 'string'))
    throw Error('版本副本损坏，未覆盖现有文件')
  const files = {}
  for (const [name, body] of Object.entries(raw)) {
    if (typeof body !== 'string') throw Error('无效版本内容')
    if (!allowed(name)) continue
    target(name)
    files[name] = body
  }
  return { raw, files }
}
export function versionSource(id) {
  const item = history().find((v) => v.id === id)
  if (!item) throw Error('找不到该版本')
  const { raw, files } = readVerified(item)
  const rawSource = { ...raw }
  for (const name of assets) {
    delete rawSource[name]
    delete files[name]
  }
  if (version(rawSource) !== item.source) throw Error('版本校验失败')
  return files
}
// Restore files only. The pre-switch database is only for an interrupted or failed switch.
export function switchOffline(id, automatic = false) {
  if (pending()) throw Error('上次更新仍未完成')
  const rows = history(),
    current = contents(true),
    currentSource = version(sources(true))
  if (automatic && (rows.length < 2 || currentSource !== rows[0].source)) return
  let dest = null
  let next = null
  if (id) {
    dest = rows.find((v) => v.id === id)
    if (!dest) throw Error('没有可恢复的历史版本')
    next = readVerified(dest).files
  } else {
    for (const candidate of rows) {
      if (candidate.failed || candidate.source === currentSource) continue
      try {
        next = readVerified(candidate).files
        dest = candidate
        break
      } catch (err) {
        if (!automatic) throw err
      }
    }
    if (!dest && automatic) return
    if (!dest) throw Error('没有可恢复的历史版本')
  }
  const writes = []
  for (const name of new Set([...Object.keys(current), ...Object.keys(next)]))
    if (current[name] !== next[name]) writes.push([name, next[name] ?? null, current[name] ?? null])
  if (!writes.length) return dest
  const db = new DatabaseSync(join(dataDir, 'openlife.sqlite'))
  try {
    prepare(writes, db, undefined, {
      restoring: dest.id,
      title: '恢复 · ' + dest.title,
      failedSource: automatic ? currentSource : undefined,
      files: writes.map(([name]) => name).filter(editable),
    })
    for (const [name, value] of writes) replace(target(name), value)
    // Invalidate only incompatible source-undo pointers, never user data or later records.
    db.exec('BEGIN IMMEDIATE')
    const releases = db
      .prepare("SELECT id,payload FROM items WHERE kind='releases' ORDER BY created DESC,rowid DESC")
      .all()
    const remove = db.prepare("DELETE FROM items WHERE kind='releases' AND id=?")
    for (const r of releases) {
      if (JSON.parse(r.payload).version === dest.source) break
      remove.run(r.id)
    }
    db.exec('COMMIT')
  } catch (err) {
    db.close()
    if (pending()) restore(pending())
    throw err
  }
  db.close()
  return dest
}
