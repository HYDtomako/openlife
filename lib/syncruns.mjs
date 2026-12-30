import { get, put, drop } from './store.mjs'
import { redactSecrets } from './secrets.mjs'

const KIND = 'syncHealth'

const emptyHealth = (name) => ({
  id: name,
  lastRun: 0,
  lastOk: 0,
  error: '',
  failingSince: 0,
  fails: 0,
  lastCount: 0,
})

export function getSyncHealth(name) {
  const row = get(KIND, name)
  if (!row) return emptyHealth(name)
  return {
    id: name,
    lastRun: Number(row.lastRun || 0),
    lastOk: Number(row.lastOk || 0),
    error: String(row.error || ''),
    failingSince: Number(row.failingSince || 0),
    fails: Number(row.fails || 0),
    lastCount: Number(row.lastCount || 0),
  }
}

export function recordSyncSuccess(name, count = 0, now = Date.now()) {
  const next = {
    id: name,
    lastRun: now,
    lastOk: now,
    error: '',
    failingSince: 0,
    fails: 0,
    lastCount: Math.max(0, Number(count || 0)),
  }
  put(KIND, next)
  return getSyncHealth(name)
}

export function recordSyncFailure(name, err, now = Date.now()) {
  const prev = getSyncHealth(name)
  const msg = redactSecrets(String(err?.message || err || '同步失败')).trim().slice(0, 300)
  const next = {
    id: name,
    lastRun: now,
    lastOk: prev.lastOk || 0,
    error: msg || '同步失败',
    failingSince: prev.fails > 0 && prev.failingSince ? prev.failingSince : now,
    fails: (prev.fails || 0) + 1,
    lastCount: prev.lastCount || 0,
  }
  put(KIND, next)
  return getSyncHealth(name)
}

export function resetSyncHealth(name) {
  drop(KIND, name)
}

export function connectorStatus(name, connected) {
  const h = getSyncHealth(name)
  const status = !connected
    ? 'disconnected'
    : h.fails > 0
      ? 'failing'
      : h.lastOk > 0
        ? 'connected'
        : 'ready'
  return {
    status,
    ...h,
  }
}
