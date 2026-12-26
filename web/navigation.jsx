import { useApp, isOpen, isActive, isVisibleActive, IconButton, relative, clock, dateText } from './ui'
import { PanelLeft, History, Clock3, Search } from 'lucide-react'
export const tone = (c) =>
  c.state === 'done' || c.state === 'cancelled'
    ? 'muted'
    : isActive(c)
      ? 'working'
      : c.action && !['error', 'uncertain'].includes(c.state)
        ? 'attention'
        : c.type === 'ask' || ['error', 'uncertain'].includes(c.state)
          ? 'question'
          : c.type === 'suggestion'
            ? 'rec'
            : 'read'
export function Topbar({ session, toggle }) {
  const { state, path, defaultBot, show, go, online } = useApp()
  const route = path.split('/')[0]
  const cards = state.cards.filter((c) => !state.bots.find((b) => b.id === c.bot)?.paused)
  const count = cards.filter(isOpen).length
  const rec = cards.filter((c) => c.state === 'suggested' && !(c.until > Date.now())).length
  const home = 'bot/' + defaultBot
  const tabs = [
    ['sessions', '会话', count, home],
    ['suggestions', '建议', rec],
    ['calendar', '日历'],
    ['settings', '配置'],
  ]
  const selected =
    session || ['later', 'history'].includes(route) ? 'sessions' : route === 'goals' ? 'settings' : route
  const current = tabs.some(([id]) => id === path) ? path : selected
  return (
    <header className="topbar row">
      <button className="wordmark" aria-label="OpenLife 主页" onClick={() => go(home)}>
        <img width="26" height="26" src="/mark.svg" alt="" />
        <span>OpenLife</span>
      </button>
      <div className="tabs row">
        {tabs.map(([id, title, n, target]) => (
          <button
            key={id}
            className={current === id ? 'selected' : ''}
            aria-current={current === id ? 'page' : undefined}
            onClick={() => go(target || id)}
          >
            {title}
            {!!n && <span>{n}</span>}
          </button>
        ))}
      </div>
      <div className="end row topTools">
        {session && (
          <IconButton className="rail-toggle" label="切换侧栏" onClick={toggle}>
            <PanelLeft />
          </IconButton>
        )}

        <IconButton label="搜索 Ctrl + K" onClick={() => show('search')}>
          <Search />
        </IconButton>
        <IconButton label="稍后" className={path === 'later' ? 'on' : ''} onClick={() => go('later')}>
          <Clock3 />
        </IconButton>
        <IconButton label="已处理" className={path === 'history' ? 'on' : ''} onClick={() => go('history')}>
          <History />
        </IconButton>
        <i className={'online ' + (online ? '' : 'off')} title={online ? '本机已连接' : '本机连接已断开'} />
      </div>
    </header>
  )
}
export function excerpt(value) {
  return (value || '')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[#*_>|~`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 145)
}
export function roleLabel(bot) {
  return (bot.role || '')
    .split(/[。，！；\n]/)[0]
    .replace(/^(你是|负责)/, '')
    .trim()
}
export function Sidebar({ active }) {
  const { state, go, focusCard, show } = useApp()
  const groups = state.bots
    .filter((b) => !b.paused)
    .map((b) => {
      const cards = state.cards.filter((c) => c.bot === b.id).reverse()
      const pending = cards
        .filter(isOpen)
        .sort(
          (a, b) =>
            Number(!!b.pinned) - Number(!!a.pinned) ||
            (a.group && a.group === b.group ? a.position - b.position : 0),
        )
      const running = cards.filter(isVisibleActive)
      const recs = cards.filter((c) => c.state === 'suggested' && !(c.until > Date.now()))
      const color = pending.some((c) => tone(c) === 'attention')
        ? 'attention'
        : pending.some((c) => tone(c) === 'question')
          ? 'question'
          : running.length
            ? 'working'
            : pending.length
              ? 'read'
              : recs.length
                ? 'rec'
                : 'muted'
      return {
        b,
        recent: cards
          .filter((c) => c.state === 'done' && !c.starter && !c.child && !c.quiet)
          .sort((a, b) => b.updated - a.updated),
        next: state.jobs
          .filter((j) => !j.background && j.enabled && j.next && j.bot === b.id)
          .sort((a, b) => a.next - b.next)[0],
        items: [...pending, ...running, ...recs],
        color,
        working: !!running.length,
        pending: pending.length,
      }
    })
  function session(g) {
    const { b, items, color, working, recent, next } = g
    const subjects = items.slice(0, 4)
    const previous = subjects.length || next ? [] : recent.slice(0, 1)
    const engine = b.engine === 'antigravity' ? 'Antigravity' : b.engine === 'codex' ? 'Codex' : 'Claude Code'
    return (
      <div key={b.id} className={'sessionRow ' + color + (b.id === active ? ' chosen' : '')}>
        <button className="sessionTitle" onClick={() => go('bot/' + b.id)}>
          <strong>{b.name}</strong>
          <small title={b.role}>{roleLabel(b) || engine}</small>
          <span className={'flag ' + color}>
            {
              {
                attention: '待确认',
                question: '待回复',
                working: '工作中',
                read: '待阅读',
                muted: '空闲',
                rec: '新建议',
              }[color]
            }
          </span>
        </button>
        {subjects.map((c) => (
          <button className={'subject ' + tone(c)} key={c.id} onClick={() => focusCard(c)}>
            <i />
            <span>{c.title}</span>
          </button>
        ))}
        {!subjects.length && next && (
          <button className="subject upcoming" onClick={() => show('job', next)}>
            <i />
            <span>{next.title}</span>
            <time>
              {dateText(next.next)} {clock(next.next)}
            </time>
          </button>
        )}
        {previous.map((c) => (
          <button
            key={c.id}
            className="subject past"
            onClick={() => show('trace', c)}
            title="查看最近处理的事项"
          >
            <i />
            <span>{c.title}</span>
            <time>{relative(c.updated || c.created)}</time>
          </button>
        ))}
        {!previous.length && !next && !subjects.length && (
          <button className="subject past" onClick={() => go('bot/' + b.id)}>
            <i />
            <span>{b.id === 'assistant' ? '告诉我你想做什么' : '直接向我交代事情'}</span>
          </button>
        )}
        {working && (
          <div className="waitingBar">
            <span />
          </div>
        )}
        {items.length > 4 && (
          <button className="moreItems" onClick={() => go('bot/' + b.id)}>
            还有 {items.length - 4} 项
          </button>
        )}
      </div>
    )
  }
  const waiting = groups.filter((g) => g.pending)
  const busy = groups.filter((g) => !g.pending && g.working)
  const rest = groups
    .filter((g) => !g.pending && !g.working)
    .toSorted((a, b) => b.items.length - a.items.length)
  function section(title, list) {
    if (!list.length) return null
    return (
      <>
        <div className="sectionTitle">
          {title}
          <span>{list.length}</span>
        </div>
        {list.map(session)}
      </>
    )
  }
  return (
    <aside className="sessionBar">
      {section('轮到你', waiting)}
      {section('正在工作', busy)}
      {section(busy.length || waiting.length ? '其他助手' : '全部助手', rest)}
    </aside>
  )
}
