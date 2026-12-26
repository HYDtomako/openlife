import { all, get, put, drop, check, requireItem, stamp, db, transaction } from './store.mjs'
import { str, parseDate, dayKey, schedule } from './domain.mjs'
import { featureCatalog, readFeature } from './features.mjs'

const bounded = (n, lo, hi) => {
  check(Number.isInteger(n) && n >= lo && n <= hi, '回顾日期或间隔无效')
  return n
}
export const timed = (mode) => ['daily', 'weekly', 'monthly', 'interval'].includes(mode)
export function cadence(input = { mode: 'auto' }) {
  const mode = input?.mode
  if (mode === 'auto' || mode === 'off') return { mode }
  check(timed(mode), '请设置回顾方式')
  const time = input.time
  parseDate('2026-01-01', time || '')
  const result = { mode, time }
  if (mode === 'weekly') result.weekday = bounded(input.weekday, 0, 6)
  if (mode === 'monthly') result.monthDay = bounded(input.monthDay, 1, 31)
  if (mode === 'interval') {
    result.interval = bounded(input.interval, 1, 365)
    parseDate(input.start)
    result.start = input.start
  }
  return result
}
export function goalProposal(a) {
  const old = a.id ? requireItem('goals', a.id) : null
  const deadline = str(a.deadline ?? old?.deadline, 10, true)
  if (deadline) parseDate(deadline)
  return {
    ...(old ? { id: old.id, version: stamp(old), owner: old.bot } : {}),
    title: str(a.title ?? old?.title, 80),
    detail: str(a.detail ?? old?.detail, 1200, true),
    deadline,
    sourceFeature: str(a.sourceFeature ?? old?.sourceFeature, 100, true),
    review: cadence(a.review ?? old?.review),
    addition: str(a.addition, 1200, true),
  }
}
export function progressProposal(a) {
  const g = requireItem('goals', a.goalId)
  check(!g.done, '该目标已完成')
  return { goalId: g.id, name: g.title, owner: g.bot, addition: str(a.addition, 1200) }
}
function progressFields(old, text) {
  if (!text) return {}
  return { progress: text, history: [...(old.history || []), { at: Date.now(), text }] }
}
export function addProgress(bot, a) {
  const g = requireItem('goals', a.goalId)
  check(g.bot === bot && !g.done && g.title === a.name, '目标或负责人已变化')
  return put('goals', { ...g, ...progressFields(g, a.addition) })
}
function firstDay(rule) {
  const now = new Date()
  if (rule.mode === 'interval') return rule.start
  if (rule.mode === 'weekly') now.setDate(now.getDate() + ((rule.weekday - now.getDay() + 7) % 7))
  if (rule.mode === 'monthly') {
    now.setDate(1)
    now.setDate(Math.min(rule.monthDay, new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()))
  }
  return dayKey(now)
}
export const reviewJob = (id) => all('jobs').find((j) => j.reviewGoal && j.goalId === id)
export function saveGoal(a, bot, done, expected) {
  requireItem('bots', bot)
  const old = a.id ? requireItem('goals', a.id) : {}
  if (expected) check(stamp(old) === expected && old.bot === bot, '目标已变化，请重新确认')
  const sourceFeature = a.sourceFeature || ''
  if (sourceFeature) {
    const feat = featureCatalog().find((f) => f.module === sourceFeature)
    check(feat && feat.bot === bot, '关联功能模块需要存在且与目标由同一助手负责')
  }
  const { sourcePage: _legacySourcePage, ...restOld } = old
  const goal = put('goals', {
    ...restOld,
    bot,
    sourceFeature,
    done: done ?? old.done ?? false,
    title: a.title,
    detail: a.detail,
    deadline: a.deadline,
    review: a.review,
    ...progressFields(old, a.addition),
  })
  if (old.bot && old.bot !== bot) {
    for (const j of all('jobs').filter((j) => j.goalId === goal.id && !j.reviewGoal))
      put('jobs', { ...j, goalId: undefined })
  }
  if (goal.done || goal.review.mode === 'off' || (old.bot && old.bot !== bot)) removeOutcomeChecks(goal.id)
  const rule = goal.review
  const job = reviewJob(goal.id)
  if (!timed(rule.mode) || goal.done) {
    if (job) drop('jobs', job.id)
    return goal
  }
  const unchanged = job && JSON.stringify(old.review) === JSON.stringify(rule)
  if (unchanged && old.title === goal.title && old.bot === bot) return goal
  const plan = schedule({
    title: goal.title + ' · 回顾',
    prompt: '检查「' + goal.title + '」的进展，验证采纳的建议，仅在需要时提出调整。',
    goalId: goal.id,
    time: rule.time,
    repeat: rule.mode,
    day: unchanged ? job.day : firstDay(rule),
    monthDay: rule.monthDay,
    interval: rule.interval,
  })
  put('jobs', {
    ...plan,
    ...(job ? { id: job.id, created: job.created, lastRun: job.lastRun } : {}),
    bot,
    reviewGoal: true,
    enabled: unchanged ? job.enabled : true,
    next: unchanged ? job.next : plan.next,
  })
  return goal
}
function removeOutcomeChecks(id) {
  for (const w of all('followups').filter((w) => w.goalId === id)) drop('followups', w.id)
}
export function removeGoalLinks(id) {
  removeOutcomeChecks(id)
  drop('goalReviews', id + '/review')
  for (const j of all('jobs').filter((j) => j.goalId === id)) {
    if (j.reviewGoal) drop('jobs', j.id)
    else put('jobs', { ...j, goalId: undefined })
  }
}
function runAtomic(fn) {
  return db.isTransaction ? fn() : transaction(fn)
}
export function completeGoal(id) {
  return runAtomic(() => {
    const before = requireItem('goals', id)
    check(!before.done, '该目标已完成')
    const goal = put('goals', { ...before, done: true })
    removeOutcomeChecks(id)
    const oldJob = reviewJob(id) || null
    let newJob = null
    if (oldJob && oldJob.enabled) {
      newJob = put('jobs', { ...oldJob, enabled: false })
    }
    const goalItem = { table: 'goals', id: goal.id, before, afterHash: stamp(goal) }
    const items = newJob
      ? [goalItem, { table: 'jobs', id: newJob.id, before: oldJob, afterHash: stamp(newJob) }]
      : [goalItem]
    const undo = {
      kind: 'item',
      ...goalItem,
      ...(items.length > 1 ? { items } : {}),
      label: '已撤销完成目标',
    }
    return { goal, before, undo }
  })
}
export function reopenGoal(id) {
  return runAtomic(() => {
    const before = requireItem('goals', id)
    check(before.done, '该目标仍在进行中')
    const goal = put('goals', { ...before, done: false })
    const oldJob = reviewJob(id) || null
    let newJob = null
    if (oldJob && !oldJob.enabled) {
      newJob = put('jobs', { ...oldJob, ...schedule(oldJob), bot: goal.bot, reviewGoal: true })
    } else if (!oldJob && timed(goal.review?.mode)) {
      const rule = goal.review
      const plan = schedule({
        title: goal.title + ' · 回顾',
        prompt: '检查「' + goal.title + '」的进展，验证采纳的建议，仅在需要时提出调整。',
        goalId: goal.id,
        time: rule.time,
        repeat: rule.mode,
        day: firstDay(rule),
        monthDay: rule.monthDay,
        interval: rule.interval,
      })
      newJob = put('jobs', { ...plan, bot: goal.bot, reviewGoal: true, enabled: true })
    }
    const goalItem = { table: 'goals', id: goal.id, before, afterHash: stamp(goal) }
    const items = newJob
      ? [goalItem, { table: 'jobs', id: newJob.id, before: oldJob, afterHash: stamp(newJob) }]
      : [goalItem]
    const undo = {
      kind: 'item',
      ...goalItem,
      ...(items.length > 1 ? { items } : {}),
      label: '已撤销重新打开目标',
    }
    return { goal, before, undo }
  })
}
export function deleteGoal(id) {
  return runAtomic(() => {
    const before = requireItem('goals', id)
    const linkedJobs = all('jobs').filter((j) => j.goalId === id)
    removeGoalLinks(id)
    drop('goals', id)
    const goalItem = { table: 'goals', id, before, afterHash: stamp(null) }
    const jobItems = linkedJobs.map((oldJob) =>
      oldJob.reviewGoal
        ? { table: 'jobs', id: oldJob.id, before: oldJob, afterHash: stamp(null) }
        : { table: 'jobs', id: oldJob.id, before: oldJob, afterHash: stamp(get('jobs', oldJob.id)) },
    )
    const items = [goalItem, ...jobItems]
    const undo = {
      kind: 'item',
      ...goalItem,
      ...(items.length > 1 ? { items } : {}),
      label: '已恢复已删除目标',
    }
    return { removed: id, before, undo }
  })
}
export function removeProgress(goalId, index) {
  return runAtomic(() => {
    const before = requireItem('goals', goalId)
    const history = Array.isArray(before.history) ? before.history : []
    check(history.length > 0, '该目标暂无进展记录')
    check(Number.isInteger(index), '进展索引无效')
    const pos = index < 0 ? history.length + index : index
    check(pos >= 0 && pos < history.length, '进展索引超出范围')
    const nextHistory = history.filter((_, i) => i !== pos)
    const progress = nextHistory.length ? nextHistory[nextHistory.length - 1].text : ''
    const goal = put('goals', { ...before, history: nextHistory, progress })
    const undo = {
      kind: 'item',
      table: 'goals',
      id: goal.id,
      before,
      afterHash: stamp(goal),
      label: '已恢复进展记录',
    }
    return { goal, before, undo }
  })
}
function records(g) {
  if (!g.sourceFeature) return
  try {
    const feat = readFeature(g.sourceFeature)
    if (!feat || feat.bot !== g.bot) return
    return {
      module: feat.module,
      title: feat.title,
      route: feat.route,
      data: feat.data,
    }
  } catch {
    return
  }
}
export function goalContext(g) {
  if (!g) return
  const review = get('goalReviews', g.id + '/review')
  return {
    ...g,
    records: records(g),
    history: g.history?.slice(-8),
    digest: review?.digest,
    checked: review?.checked,
    suggestions: all('cards')
      .filter((c) => c.goalId === g.id && c.bot === g.bot && c.type === 'suggestion')
      .slice(-8)
      .map((c) => ({
        id: c.id,
        title: c.title,
        because: c.because,
        body: c.body?.slice(0, 350),
        expected: c.expected,
        decision: c.result,
        reviewOn: c.reviewOn,
        outcome: c.outcome,
        feedback: c.feedback,
      })),
    jobs: all('jobs')
      .filter((j) => j.goalId === g.id && j.bot === g.bot)
      .slice(-20)
      .map((j) => [j.id, j.title, j.enabled, j.time, j.repeat]),
  }
}
export function logReview(goal, reply, source, checked = Date.now()) {
  const id = goal.id + '/review'
  const prev = get('goalReviews', id)
  const digest = typeof reply?.digest === 'string' ? reply.digest.trim().slice(0, 800) : ''
  const line = {
    at: checked,
    source,
    text: digest || (reply?.type === 'suggestion' ? '已提出调整建议' : '已检查，暂无需提醒'),
  }
  put('goalReviews', {
    id,
    bot: goal.bot,
    checked,
    digest: digest || prev?.digest,
    history: [...(prev?.history || []).slice(-49), line],
  })
}
export function suggestionFields(input, bot, fallback) {
  const goalId = input.goalId || fallback
  if (goalId) check(get('goals', goalId)?.bot === bot, '只能关联自己负责的目标')
  const reviewOn = str(input.reviewOn, 10, true)
  if (reviewOn) parseDate(reviewOn)
  return {
    goalId,
    expected: str(input.expected, 600, true),
    reviewOn,
    because: str(input.because, 600, true),
  }
}
