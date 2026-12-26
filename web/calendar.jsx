import { useState, useEffect, useLayoutEffect, useRef } from 'react'
import {
  ArrowUpRight,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock3,
  List,
  Pause,
  Pencil,
  Play,
  Plus,
  Repeat2,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react'
import { useApp, Avatar, Empty, IconButton, Modal, repeatLabels } from './ui'
import {
  categories,
  dayKey,
  clockAt,
  dateFrom,
  shift,
  monthOf,
  weekOf,
  weekTitle,
  itemsFor,
  onDate,
  pack,
  minutes,
} from './agenda'

const weekdays = '日一二三四五六'
const hours = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0') + ':00')
const shortDay = (day) => Number(day.slice(5, 7)) + '月' + Number(day.slice(8)) + '日'
const fullDay = (day) => shortDay(day) + ' 周' + weekdays[dateFrom(day).getDay()]
const displayTime = (item) => item.time || '待定'
const dateTitle = (d) => d.getFullYear() + '年' + (d.getMonth() + 1) + '月'
const barSize = 34

function Month({ date, week, today, select, items }) {
  const [month, move] = useState(date)
  useEffect(() => move(dateFrom(dayKey(date))), [dayKey(date)])
  const jump = (n) => move(new Date(month.getFullYear(), month.getMonth() + n, 1, 12))
  return (
    <div className="cal-mini">
      <div className="row">
        <strong>{dateTitle(month)}</strong>
        <IconButton className="end" label="上个月" onClick={() => jump(-1)}>
          <ChevronLeft />
        </IconButton>
        <IconButton label="下个月" onClick={() => jump(1)}>
          <ChevronRight />
        </IconButton>
      </div>
      <div className="cal-month">
        {[...weekdays].map((w) => (
          <span key={w}>{w}</span>
        ))}
        {monthOf(month).map((d, i) => {
          const key = dayKey(d)
          const inWeek = key >= dayKey(week[0]) && key <= dayKey(week[6])
          const dot = onDate(items, d).some((item) => item.kind !== 'repeat')
          return (
            <button
              key={key}
              className={[
                inWeek ? 'in-week' : '',
                d.getMonth() !== month.getMonth() ? 'faded' : '',
                today === key ? 'today' : '',
                dot ? 'has-dot' : '',
              ].join(' ')}
              aria-pressed={dayKey(date) === key}
              aria-label={key}
              onClick={() => select(key)}
            >
              <span>{d.getDate()}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
function Sidebar({ date, week, today, items, hidden, toggle, select, open, showAll }) {
  const shown = items.filter((x) => !hidden.includes(x.kind))
  const selected = onDate(shown, date)
  const overdue = shown.filter((i) => !i.time && i.day < today && i.enabled && !i.hidden)
  function rows(list) {
    return list.map((item) => (
      <button key={item.id} className={'cal-line ' + item.kind} onClick={() => open(item, item.day)}>
        <i />
        <span>{item.title}</span>
        <time>{item.day === dayKey(date) ? displayTime(item) : shortDay(item.day)}</time>
      </button>
    ))
  }
  return (
    <>
      <Month {...{ date, week, today, select }} items={shown} />
      <div className="cal-filter">
        <h3>显示</h3>
        {Object.entries(categories).map(([id, title]) => (
          <label key={id} className={id}>
            <input type="checkbox" checked={!hidden.includes(id)} onChange={() => toggle(id)} />
            {title}
          </label>
        ))}
      </div>
      <section className="cal-side-list">
        <h3>
          {dayKey(date) === today ? '今天' : fullDay(dayKey(date))}
          <span>{selected.length}</span>
        </h3>
        {selected.length ? rows(selected) : <p>当天没有安排</p>}
      </section>
      {!!overdue.length && (
        <section className="cal-side-list">
          <h3>
            已过期待定事项<span>{overdue.length}</span>
          </h3>
          {rows(overdue)}
        </section>
      )}
      <button className="cal-all" onClick={showAll}>
        <List />
        全部任务
        <ChevronRight className="end" />
      </button>
    </>
  )
}
function Detail({ item, close }) {
  const { act, botMap, show, toast, go, focusCard } = useApp()
  const { job, follow, card, run, day, done } = item
  const bot = botMap[item.bot]
  const [busy, setBusy] = useState(false)
  function edit() {
    close()
    show('job', job)
  }
  async function perform(op) {
    if (busy) return
    setBusy(true)
    const r = await act(op, op === 'run' ? { id: job.id, day } : { id: job?.id || follow.id })
    setBusy(false)
    if (!r) return
    close()
    if (op === 'run') {
      go('bot/' + bot.id)
      toast('已将 ' + shortDay(day) + ' 任务发送给' + bot.name)
    } else toast(follow ? '已取消跟进' : job.enabled ? '已暂停任务' : '已恢复任务')
  }
  const source = card || run
  return (
    <div className={'cal-info ' + item.kind}>
      <h3>{item.title}</h3>
      <p className="row">
        <Clock3 />
        {day.slice(0, 4)}年{fullDay(day)}　{item.time || '时间待定'}
        {follow ? ' 后' : ''}
      </p>
      {job && (
        <p className="row">
          <Repeat2 />
          {repeatLabels[job.repeat]}
          {job.background ? ' · 仅后台运行' : ''}
          {done ? ' · 已触发' : !item.enabled ? ' · 已暂停' : job.time ? '' : ' · 尚未设置提醒'}
        </p>
      )}
      <p className="row">
        <Avatar bot={bot} size={20} />
        {bot.name}
        {bot.paused ? '（已停用）' : ''}
      </p>
      {job && <div className="cal-prompt">{job.prompt}</div>}
      {follow && (
        <div className="cal-prompt">
          {item.enabled ? '助手会按最新情况判断，有新进展才提醒。' : '主动跟进已暂停。'}
        </div>
      )}
      {job && job.repeat !== 'once' && <p className="sub">编辑、暂停或删除会影响整个重复任务。</p>}
      {source && (
        <button
          className="link"
          onClick={() => {
            close()
            if (source.until > Date.now()) go('later')
            else if (['done', 'cancelled'].includes(source.state)) show('trace', source)
            else focusCard(source)
          }}
        >
          {card ? '查看原卡片' : '查看执行结果'}
          <ArrowUpRight />
        </button>
      )}
      <div className="cal-ops row wrap">
        {follow && (
          <button className="outline" onClick={() => perform('cancelFollowup')} disabled={busy}>
            取消跟进
          </button>
        )}
        {job && (
          <>
            <IconButton
              label="删除任务"
              disabled={busy}
              onClick={() => {
                close()
                show('delete', { kind: 'jobs', ...job })
              }}
            >
              <Trash2 />
            </IconButton>
            {job.time &&
              !bot.paused &&
              !(job.repeat === 'once' && (job.lastRun || job.next < Date.now())) && (
                <button className="ghost" onClick={() => perform('pause')} disabled={busy}>
                  {job.enabled ? <Pause /> : <Play />}
                  {job.enabled ? '暂停' : '恢复'}
                </button>
              )}
            <button className="outline end" disabled={busy} onClick={edit}>
              <Pencil />
              {job.time ? '编辑' : '补充时间'}
            </button>
            {job.time && !bot.paused && (
              <button className="primary" onClick={() => perform('run')} disabled={busy}>
                <Play />
                立即运行
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}
function AllTasks({ items, open }) {
  const { botMap } = useApp()
  return (
    <div className="cal-tasklist">
      {!items.length && <Empty icon={CalendarDays}>没有任务</Empty>}
      {items.map((item) => {
        const { job, bot, enabled, done } = item
        const day = enabled && job?.next ? dayKey(new Date(job.next)) : item.day
        return (
          <button key={item.id} className={'cal-task ' + item.kind} onClick={() => open(item, day)}>
            <i />
            <span>
              <b>{item.title}</b>
              <small>
                {botMap[bot].name} · {job ? repeatLabels[job.repeat] : categories[item.kind]}
                {job?.background ? ' · 后台' : ''}
              </small>
            </span>
            <time>
              {shortDay(day)} {displayTime(item)}
              {done ? ' · 已触发' : !enabled ? ' · 已暂停' : ''}
            </time>
            <ChevronRight />
          </button>
        )
      })}
    </div>
  )
}
function Label({ item, open, style, compact }) {
  const { botMap } = useApp()
  const title = [item.time, item.title, botMap[item.bot]?.name, item.done ? '已触发' : '']
    .filter(Boolean)
    .join(' · ')
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      className={
        'cal-event ' + item.kind + (item.done ? ' ran' : '') + (item.title.length > 6 ? ' long-title' : '')
      }
      style={style}
      onClick={() => open(item, item.day)}
    >
      {item.done && <Check />}
      {!compact && item.time && <time>{item.time}</time>}
      <span>{item.title}</span>
    </button>
  )
}
function TimeGrid({ date, week, items, now, narrow, select, open, create }) {
  const scroll = useRef(null),
    head = useRef(null)
  const positions = useRef(new Map())
  const today = dayKey(now),
    selected = dayKey(date)
  const days = narrow ? [date] : week
  const [space, resize] = useState(0)
  const height = Math.max(38, Math.min(66, Math.floor(space / 15)))
  const columns = days.map((d) => ({ d, key: dayKey(d), list: onDate(items, d) }))
  const range = columns[0].key + (narrow ? '/day' : '/week')
  useLayoutEffect(() => {
    const view = scroll.current
    const update = () => {
      const visible = view.clientHeight - head.current.offsetHeight
      resize(visible)
    }
    const observer = new ResizeObserver(update)
    observer.observe(view)
    observer.observe(head.current)
    update()
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    const view = scroll.current
    if (!space) return
    const key = range + '/' + space
    const main = columns.flatMap((col) => col.list).filter((i) => i.time)
    let anchor = 12
    const span = space / height
    // Keep noon central, shifting slightly to reveal the first or last event.
    if (main.length) {
      const times = main.map((i) => minutes(i.time) / 60)
      const start = Math.min(...times),
        end = Math.max(...times) + (barSize + 6) / height + 0.8
      if (end - start < span) anchor = Math.max(end - span / 2, Math.min(12, start + span / 2))
    }
    view.scrollTop = positions.current.has(key)
      ? positions.current.get(key) * height
      : anchor * height - space / 2
    const remember = () => positions.current.set(key, view.scrollTop / height)
    view.addEventListener('scroll', remember)
    return () => view.removeEventListener('scroll', remember)
  }, [range, height, space])
  const choose = (key, list) => {
    select(key)
    const first = list.find((x) => x.time)
    if (first) {
      const view = scroll.current
      const y = (minutes(first.time) / 60) * height
      const visible = view.clientHeight - head.current.offsetHeight
      if (y < view.scrollTop || y + barSize > view.scrollTop + visible) view.scrollTop = y - visible / 3
    }
  }
  const time = clockAt(now)
  return (
    <div
      className="cal-scroll"
      ref={scroll}
      style={{ '--num': days.length, '--hour': height + 'px', '--bar': barSize - 3 + 'px' }}
    >
      <div className="cal-fixed" ref={head}>
        <div className="cal-ruler">
          <div className="cal-zone">本地</div>
          {columns.map(({ d, key, list }) => (
            <button
              key={key}
              aria-pressed={selected === key}
              aria-label={fullDay(key)}
              className={key === today ? 'today' : ''}
              onClick={() => choose(key, list)}
            >
              周{weekdays[d.getDay()]}
              <strong>{d.getDate()}</strong>
            </button>
          ))}
        </div>
        <div className="cal-band">
          <span>全天</span>
          {columns.map(({ key, list }) => (
            <div key={key}>
              <button
                className="cal-hot"
                aria-label={shortDay(key) + '添加待定任务'}
                onClick={() => create(key, '')}
              />
              {list
                .filter((x) => !x.time)
                .map((item) => (
                  <Label {...{ item, open }} key={item.id} />
                ))}
            </div>
          ))}
        </div>
      </div>
      <div className="cal-hours">
        <div className="cal-scale">
          {hours.map((hour, i) => (
            <div key={i}>{i > 0 && <span>{hour}</span>}</div>
          ))}
        </div>
        {columns.map(({ key, list }) => {
          const timed = pack(
            list.filter((x) => x.time),
            height,
            barSize,
          )
          return (
            <div
              className={'cal-day' + (key === today ? ' today' : '') + (selected === key ? ' selected' : '')}
              key={key}
            >
              {hours.map((hour) => (
                <button
                  className="cal-hour"
                  key={hour}
                  tabIndex={-1}
                  aria-label={key + ' ' + hour + ' 新建任务'}
                  title={shortDay(key) + ' ' + hour + ' 新建任务'}
                  onClick={() => create(key, hour)}
                />
              ))}
              {timed.map((item) => (
                <Label
                  key={item.id}
                  {...{ item, open }}
                  compact={item.lanes > 1}
                  style={{
                    top: item.top + 1,
                    left: 'calc(' + (100 * item.lane) / item.lanes + '% + 2px)',
                    width: 'calc(' + 100 / item.lanes + '% - 4px)',
                  }}
                />
              ))}
              {today === key && (
                <div className="cal-now" title={time} style={{ top: (minutes(time) / 60) * height }} />
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
export function Calendar({ day }) {
  const { state, botMap, show } = useApp()
  const [now, setNow] = useState(() => new Date())
  const today = dayKey(now)
  const [selected, select] = useState(() => (day && dayKey(dateFrom(day)) === day ? day : today))
  const lastToday = useRef(today)
  useEffect(() => {
    if (lastToday.current === selected && today !== lastToday.current) select(today)
    lastToday.current = today
  }, [today, selected])
  const [hidden, hide] = useState(() => {
    try {
      const kept = JSON.parse(localStorage.getItem('openlife.calendar.hidden'))
      return Array.isArray(kept) ? kept : []
    } catch {
      return []
    }
  })
  const [panel, setPanel] = useState(null)
  const [reset, resetView] = useState(0)
  const [narrow, setNarrow] = useState(() => window.innerWidth < 840)
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30000)
    const size = () => setNarrow(window.innerWidth < 840)
    window.addEventListener('resize', size)
    return () => {
      window.removeEventListener('resize', size)
      clearInterval(timer)
    }
  }, [])
  function toggle(id) {
    const next = hidden.includes(id) ? hidden.filter((x) => x !== id) : [...hidden, id]
    hide(next)
    try {
      localStorage.setItem('openlife.calendar.hidden', JSON.stringify(next))
    } catch {}
  }
  const date = dateFrom(selected),
    week = weekOf(date)
  const items = itemsFor(state, botMap)
  const close = () => setPanel(null)
  const open = (item, key) => setPanel({ id: item.id, key })
  const showAll = () => setPanel({ all: true })
  const shown = items.filter((i) => !hidden.includes(i.kind))
  const current =
    panel?.id &&
    (onDate(items, dateFrom(panel.key)).find((i) => i.id === panel.id) ??
      items.find((i) => i.id === panel.id))
  const jump = (n) => select(dayKey(shift(date, n * 7)))
  const create = (key, time) => show('job', { day: key, time })
  const side = (
    <Sidebar
      key={reset}
      {...{ date, week, today, hidden, items, toggle, open, showAll }}
      select={(key) => {
        select(key)
        close()
      }}
    />
  )
  return (
    <div className="calendarPage">
      {!narrow && <div className="cal-sidebar">{side}</div>}
      <div className="cal-main">
        <header className="cal-toolbar row">
          {narrow && (
            <IconButton label="日期与筛选" onClick={() => setPanel({ side: true })}>
              <SlidersHorizontal />
            </IconButton>
          )}
          <div className="cal-nav row">
            <IconButton label="上周" onClick={() => jump(-1)}>
              <ChevronLeft />
            </IconButton>
            <IconButton label="下周" onClick={() => jump(1)}>
              <ChevronRight />
            </IconButton>
          </div>
          <h1>{narrow ? shortDay(selected) : weekTitle(week)}</h1>
          <button
            className="outline"
            onClick={() => {
              select(today)
              resetView((x) => x + 1)
            }}
          >
            今天
          </button>
          <button className="primary end" onClick={() => create(selected)} aria-label="新建任务">
            <Plus />
            <span>新建任务</span>
          </button>
        </header>
        {narrow && (
          <div className="cal-pick">
            {week.map((d) => (
              <button key={dayKey(d)} aria-pressed={dayKey(d) === selected} onClick={() => select(dayKey(d))}>
                {weekdays[d.getDay()]}
                <b>{d.getDate()}</b>
              </button>
            ))}
          </div>
        )}
        <TimeGrid key={reset} {...{ date, week, now, narrow, select, open, create }} items={shown} />
      </div>
      {panel && (
        <Modal
          key={panel.id || panel.all || 'side'}
          close={close}
          title={panel.side ? '日期与筛选' : panel.all ? '全部任务' : categories[current?.kind] || '任务详情'}
        >
          {panel.side ? (
            side
          ) : panel.all ? (
            <AllTasks {...{ items, open }} />
          ) : current ? (
            <Detail item={current} close={close} />
          ) : (
            <p>这项安排已结束或移除。</p>
          )}
        </Modal>
      )}
    </div>
  )
}
