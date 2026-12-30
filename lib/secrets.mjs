import { existsSync, readFileSync, writeFileSync, renameSync, rmSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { dataDir } from './store.mjs'

const secretsPath = () => join(dataDir, 'secrets.json')

const SECRET_PATTERNS = [
  /(?:sk-|gh[pousr]_|github_pat_|ntn_|secret_|ya29\.|GOCSPX-)[\w./+=-]{8,}/gi,
  /Bearer\s+[\w./+=-]{10,}/gi,
]

export function redactSecrets(value) {
  let text = String(value ?? '')
  for (const pattern of SECRET_PATTERNS) {
    text = text.replace(pattern, (match) => (match.toLowerCase().startsWith('bearer ') ? 'Bearer [已隐藏]' : '[已隐藏]'))
  }
  return text
}

export function readSecrets() {
  const file = secretsPath()
  if (!existsSync(file)) return {}
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function writeSecrets(data) {
  const file = secretsPath()
  mkdirSync(dirname(file), { recursive: true })
  const temp = file + '.' + randomUUID() + '.tmp'
  const payload = JSON.stringify(data, null, 2)
  const opts = process.platform === 'win32' ? { flag: 'wx', encoding: 'utf8' } : { flag: 'wx', encoding: 'utf8', mode: 0o600 }
  try {
    writeFileSync(temp, payload, opts)
    renameSync(temp, file)
  } finally {
    rmSync(temp, { force: true })
  }
}

export function getSecret(key) {
  const all = readSecrets()
  const value = all[key]
  if (value === undefined) return undefined
  if (value && typeof value === 'object') return structuredClone(value)
  return value
}

export function setSecret(key, value) {
  const all = readSecrets()
  all[key] = value
  writeSecrets(all)
}

export function deleteSecret(key) {
  const all = readSecrets()
  if (!Object.hasOwn(all, key)) return
  delete all[key]
  writeSecrets(all)
}
