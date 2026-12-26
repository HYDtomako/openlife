// Local calendar dates use local noon, including the days around a DST change.
const pad = (n) => String(n).padStart(2, '0')
export const dayKey = (d = new Date()) => [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-')
export const dateFrom = (key) => new Date(key + 'T12:00:00')
export const clockAt = (t) => pad(t.getHours()) + ':' + pad(t.getMinutes())
export function shift(d, days) {
  const out = new Date(d)
  out.setDate(out.getDate() + days)
  return out
}
export function weekOf(date) {
  const sunday = shift(date, -date.getDay())
  return Array.from({ length: 7 }, (_, i) => shift(sunday, i))
}
export function monthOf(date) {
  const first = new Date(date.getFullYear(), date.getMonth(), 1, 12)
  const start = shift(first, -first.getDay())
  return Array.from({ length: 42 }, (_, i) => shift(start, i))
}
export const minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5))
export function weekTitle(week) {
  const a = week[0],
    b = week[6]
  return (
    a.getFullYear() +
    '年' +
    (a.getMonth() + 1) +
    '月' +
    a.getDate() +
    '日 – ' +
    (a.getFullYear() === b.getFullYear() ? '' : b.getFullYear() + '年') +
    (a.getMonth() === b.getMonth() ? '' : b.getMonth() + 1 + '月') +
    b.getDate() +
    '日'
  )
}
export const categories = {
  once: '单次任务',
  repeat: '周期任务',
  follow: '助手跟进',
  later: '稍后处理',
}
export function itemsFor(state, botMap) {
  const items = [],
    runs = new Map()
  for (const c of state.cards) {
    const runDay = c.targetDay || (c.scheduledAt ? dayKey(new Date(c.scheduledAt)) : null)
    if (c.jobId && runDay) {
      const key = c.jobId + '/' + runDay
      const prev = runs.get(key)
      if (!prev || (!c.quiet && (prev.quiet || c.created >= prev.created))) runs.set(key, c)
    }
    if (!c.until || !['open', 'suggested'].includes(c.state) || botMap[c.bot]?.paused) continue
    const date = new Date(c.until)
    items.push({
      id: 'later/' + c.id,
      card: c,
      kind: 'later',
      day: dayKey(date),
      time: clockAt(date),
      title: c.title,
      bot: c.bot,
      enabled: true,
    })
  }
  for (const job of state.jobs) {
    const active = job.enabled && !botMap[job.bot]?.paused
    const done = job.repeat === 'once' && !!job.lastRun && !job.enabled
    items.push({
      id: 'job/' + job.id,
      job,
      kind: job.repeat === 'once' ? 'once' : 'repeat',
      day: job.day,
      time: job.time,
      title: job.title,
      bot: job.bot,
      enabled: active,
      done,
      hidden: !!job.background || !!botMap[job.bot]?.paused,
      runOn: (key) => runs.get(job.id + '/' + key),
    })
  }
  for (const bot of state.bots) {
    const review = state.conversations?.[bot.id]?.review
    for (const follow of review?.pending ?? []) {
      const date = new Date(follow.at)
      items.push({
        id: 'follow/' + follow.id,
        kind: 'follow',
        day: dayKey(date),
        time: clockAt(date),
        title: follow.reason || bot.name + '跟进',
        bot: bot.id,
        follow,
        enabled: !!review.enabled && !bot.paused,
      })
    }
  }
  return items
}
export function onDate(items, date) {
  const key = dayKey(date)
  return items
    .flatMap((item) => {
      if (item.hidden) return []
      const run = item.runOn?.(key)
      const fired = !!run || (!!item.job?.lastRun && dayKey(new Date(item.job.lastRun)) === key)
      if (!run) {
        if (!item.enabled && !fired && !item.done) return []
        if (item.kind !== 'repeat' && key !== item.day) return []
        if (item.kind === 'repeat') {
          if (key < item.day) return []
          if (
            item.job.repeat === 'monthly' &&
            date.getDate() !==
              Math.min(item.job.monthDay, new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate())
          )
            return []
          if (
            item.job.repeat === 'interval' &&
            ((Date.parse(key) - Date.parse(item.day)) / 86400000) % item.job.interval !== 0
          )
            return []
          if (item.job.repeat === 'weekly' && dateFrom(item.day).getDay() !== date.getDay()) return []
        }
      }
      return [
        {
          ...item,
          day: key,
          run,
          done: fired || item.done,
          time: run?.scheduledAt ? clockAt(new Date(run.scheduledAt)) : item.time,
        },
      ]
    })
    .sort((a, b) => a.time.localeCompare(b.time) || a.title.localeCompare(b.title, 'zh-CN'))
}
// A timer represents a point in time. Pack nearby labels into columns without
// implying that the job runs for the height of its label.
export function pack(items, height, bar) {
  const clusters = []
  for (const item of items) {
    const top = Math.min((minutes(item.time) / 60) * height, 24 * height - bar)
    let group = clusters.at(-1)
    if (!group || group.bottom <= top) {
      group = { rows: [], ends: [], bottom: 0 }
      clusters.push(group)
    }
    let lane = group.ends.findIndex((y) => y <= top)
    if (lane === -1) lane = group.ends.length
    group.rows.push({ ...item, lane, top })
    group.bottom = group.ends[lane] = top + bar
  }
  return clusters.flatMap((group) => group.rows.map((i) => ({ ...i, lanes: group.ends.length })))
}
