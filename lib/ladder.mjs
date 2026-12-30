export const DEFAULT_STEP_DOWN = Object.freeze([85, 95])
export const LIMIT_COOLDOWN_MS = 3600_000

const EFFORTS = new Set(['low', 'medium', 'high'])
const limitCooldowns = new Map()

const LIMIT_PATTERNS = [
  /(?<![a-z0-9])(?:rate[_\s-]?limit(?:ed|s|ing)?|ratelimit|too many requests|usage[_\s-]?limit(?:ed)?|usage[_\s-]?cap|plan[_\s-]?limit|quota[_\s-]?(?:exceeded|limit|exhausted|reached)|out of quota|insufficient[_\s-]?quota|exceeded (?:your )?(?:current )?quota|credit balance is too low|hit (?:your |the )?(?:\w+\s+)?limit|limit[_\s-]?reached|spending[_\s-]?limit|budget[_\s-]?exceeded|capacity[_\s-]?limit|overloaded[_\s-]?error|5-?hour limit|weekly limit|daily limit)(?![a-z0-9])/i,
  /(?:status(?:\s+code)?|http|error|code)[:\s=]+(?:429|529)\b|\b429\s+too\s+many/i,
  /(?:配额已?用尽|配额不足|额度不足|额度已?用完|额度已?满|达到(?:使用|频率|额度)?上限|触发限流|请求过于频繁|频率限制)/,
]

function limitKey(engine, model = '') {
  return String(engine || '').trim().toLowerCase() + '::' + String(model || '').trim().toLowerCase()
}

export function isLimitError(text) {
  const value = String(text ?? '').trim()
  if (!value) return false
  return LIMIT_PATTERNS.some((re) => re.test(value))
}

export function markEngineLimited(engine, model = '', { ttlMs = LIMIT_COOLDOWN_MS, now = Date.now() } = {}) {
  const eng = String(engine || '').trim().toLowerCase()
  if (!eng) return
  const ttl = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : LIMIT_COOLDOWN_MS
  limitCooldowns.set(limitKey(eng, model), now + ttl)
}

export function isEngineLimited(engine, model = '', { now = Date.now() } = {}) {
  const eng = String(engine || '').trim().toLowerCase()
  if (!eng) return false
  const keys = model ? [limitKey(eng, model), limitKey(eng, '')] : [limitKey(eng, '')]
  for (const key of keys) {
    const expiresAt = limitCooldowns.get(key)
    if (expiresAt === undefined) continue
    if (now >= expiresAt) {
      limitCooldowns.delete(key)
      continue
    }
    return true
  }
  return false
}

export function clearEngineLimits(engine) {
  if (engine === undefined) {
    limitCooldowns.clear()
    return
  }
  const prefix = String(engine || '').trim().toLowerCase() + '::'
  for (const key of [...limitCooldowns.keys()]) {
    if (key.startsWith(prefix)) limitCooldowns.delete(key)
  }
}

export function getEngineLimitStatus({ now = Date.now() } = {}) {
  const active = []
  for (const [key, expiresAt] of [...limitCooldowns.entries()]) {
    if (now >= expiresAt) {
      limitCooldowns.delete(key)
      continue
    }
    const [engine, model] = key.split('::')
    active.push({ engine, model, expiresAt, remainingMs: expiresAt - now })
  }
  return active
}

export function stepDownEffort(effort, level = DEFAULT_STEP_DOWN[0]) {
  const current = EFFORTS.has(effort) ? effort : ''
  if (level >= DEFAULT_STEP_DOWN[1]) return 'low'
  if (current === 'high') return 'medium'
  return 'low'
}

export function stepDownModel(engine, model = '') {
  const current = String(model ?? '').trim()
  if (!current) return ''
  if (String(engine || '').toLowerCase() === 'claude') {
    if (/opus/i.test(current)) return 'sonnet'
    if (/sonnet/i.test(current)) return 'haiku'
  }
  return current
}

export function applyQuotaLadder({
  engine,
  model = '',
  effort = '',
  quotaPercent = null,
  autoStepDown = true,
  thresholds = DEFAULT_STEP_DOWN,
  now = Date.now(),
} = {}) {
  const normEffort = EFFORTS.has(effort) ? effort : ''
  const normModel = String(model ?? '')
  if (!autoStepDown) {
    return { model: normModel, effort: normEffort, steppedDown: false, level: 0, reason: '' }
  }

  const [warnAt, critAt] =
    Array.isArray(thresholds) && thresholds.length >= 2 ? thresholds : DEFAULT_STEP_DOWN
  const reactive = isEngineLimited(engine, normModel, { now })
  const pct = typeof quotaPercent === 'number' && Number.isFinite(quotaPercent) ? quotaPercent : null

  if (reactive || (pct !== null && pct >= critAt)) {
    const nextEffort = 'low'
    const nextModel = stepDownModel(engine, normModel)
    const modelChanged = nextModel !== normModel.trim()
    const reason = reactive
      ? modelChanged
        ? `近期触发额度限制，已自动降级为低思考 + ${nextModel}`
        : '近期触发额度限制，已自动降级至低思考模式'
      : modelChanged
        ? `当前额度已用 ${Math.round(pct)}%（≥${critAt}%），已自动降级为低思考 + ${nextModel}`
        : `当前额度已用 ${Math.round(pct)}%（≥${critAt}%），已自动降级至低思考模式`
    return { model: nextModel, effort: nextEffort, steppedDown: true, level: critAt, reason }
  }

  if (pct !== null && pct >= warnAt) {
    const nextEffort = stepDownEffort(normEffort, warnAt)
    const reason = `当前额度已用 ${Math.round(pct)}%（≥${warnAt}%），已自动降低一档思考强度（${nextEffort}）`
    return { model: normModel, effort: nextEffort, steppedDown: true, level: warnAt, reason }
  }

  return { model: normModel, effort: normEffort, steppedDown: false, level: 0, reason: '' }
}
