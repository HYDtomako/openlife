import { initExtensionHost, loadExtensionModule } from './host'
import { reconnect, SourceReview } from './source'
import { Sidebar, Topbar } from './navigation'
import { Component, useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Search, ChevronRight, ArrowRight, AlertTriangle, RefreshCw, Wrench, LoaderCircle } from 'lucide-react'
import {
  AppContext,
  useApp,
  Avatar,
  Empty,
  Actions,
  Modal,
  request,
  isOpen,
  isActive,
  clock,
  dateText,
  relative,
  token,
} from './ui'
import { Feed, Article } from './cards'
import { JobForm, GoalForm, Goals, formValues } from './pages'
import { Settings, BotForm } from './settings'
import './style.css'
import './life.css'
import { Calendar } from './calendar'
import './calendar.css'
import './settings.css'

initExtensionHost({
  useApp,
  Article,
  Empty,
  Avatar,
  clock,
  dateText,
  relative,
  token,
})

class ExtensionErrorBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }
  static getDerivedStateFromError(error) {
    return { error }
  }
  componentDidUpdate(prevProps) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null })
    }
  }
  render() {
    if (this.state.error) {
      return this.props.fallback(this.state.error, () => this.setState({ error: null }))
    }
    return this.props.children
  }
}

function ExtensionErrorPanel({ ext, error, onRetry }) {
  const { act, go, botMap, defaultBot, toast } = useApp()
  const [sending, setSending] = useState(false)
  const title = ext?.title || ext?.id || '自定义扩展'
  const message = String(error?.message || error || '页面加载或渲染时出现未知错误')
  const targetBot =
    ext?.bot && botMap[ext.bot] && !botMap[ext.bot].paused
      ? ext.bot
      : botMap.assistant && !botMap.assistant.paused
        ? 'assistant'
        : defaultBot

  async function requestFix() {
    if (sending) return
    setSending(true)
    const prompt = [
      `扩展页面「${title}」（id: ${ext?.id || 'unknown'}）发生错误，请帮忙排查并修复 extensions/${ext?.id || ''}/ 下的代码：`,
      '',
      '错误信息：',
      message.slice(0, 1500),
    ].join('\n')
    const res = await act('send', { bot: targetBot, text: prompt })
    setSending(false)
    if (res) {
      toast('已通知助手修复「' + title + '」')
      go('bot/' + targetBot)
    }
  }

  return (
    <div className="scroll">
      <section className="extRecovery">
        <div className="extRecoveryHead">
          <span className="extRecoveryIcon">
            <AlertTriangle size={20} />
          </span>
          <div>
            <h2>扩展页面「{title}」暂时无法显示</h2>
            <p>
              该扩展的错误已被安全隔离，不会影响 OpenLife 其他功能的正常使用。你可以让助手自动排查并修复此页面。
            </p>
          </div>
        </div>
        <pre className="extRecoveryError">{message}</pre>
        <div className="extRecoveryActions">
          <button type="button" className="primary" disabled={sending} onClick={requestFix}>
            {sending ? <LoaderCircle size={14} className="spin" /> : <Wrench size={14} />}
            让助手修复此页面
          </button>
          {onRetry && (
            <button type="button" className="outline" onClick={onRetry}>
              <RefreshCw size={14} />
              重试加载
            </button>
          )}
          <button type="button" className="ghost" onClick={() => go('bot/' + defaultBot)}>
            返回会话
          </button>
        </div>
      </section>
    </div>
  )
}

function ExtensionView({ ext }) {
  const [loaded, setLoaded] = useState({ key: '', Comp: null, error: null })
  const [retryTick, setRetryTick] = useState(0)
  const loadKey = `${ext.id}:${ext.version || ''}:${ext.hasCss ? '1' : '0'}:${retryTick}`

  useEffect(() => {
    if (ext.loadError) return
    let active = true
    loadExtensionModule(ext)
      .then((Comp) => {
        if (active) setLoaded({ key: loadKey, Comp, error: null })
      })
      .catch((error) => {
        if (active) setLoaded({ key: loadKey, Comp: null, error })
      })
    return () => {
      active = false
    }
  }, [ext.id, ext.version, ext.hasCss, ext.loadError, loadKey])

  if (ext.loadError) {
    return <ExtensionErrorPanel ext={ext} error={ext.loadError} />
  }

  if (loaded.key !== loadKey) {
    return (
      <div className="empty">
        <LoaderCircle size={22} className="spin" />
        <span>正在加载「{ext.title || ext.id}」…</span>
      </div>
    )
  }

  if (loaded.error || !loaded.Comp) {
    return (
      <ExtensionErrorPanel
        ext={ext}
        error={loaded.error || new Error('未能加载扩展页面组件')}
        onRetry={() => setRetryTick((n) => n + 1)}
      />
    )
  }

  const Comp = loaded.Comp
  return (
    <ExtensionErrorBoundary
      resetKey={loadKey}
      fallback={(error, reset) => (
        <ExtensionErrorPanel
          ext={ext}
          error={error}
          onRetry={() => {
            reset()
            setRetryTick((n) => n + 1)
          }}
        />
      )}
    >
      <div className="extPageHost" data-ext-id={ext.id}>
        <Comp ext={ext} />
      </div>
    </ExtensionErrorBoundary>
  )
}

const modalTitles = {
  rollback: '撤销源码改动',
  source: '检查工作台改动',
  bot: '编辑助手',
  job: '新建定时任务',
  goal: '新建目标',
  delete: '确认删除',
  scheduleInfo: '定时任务',
  search: '搜索',
  trace: '上下文',
  feedback: '记录效果',
}
function ArchiveSearch({ close }) {
  const { state, botMap, show } = useApp()
  const [query, search] = useState('')
  const rows = state.cards
    .filter((c) => !c.quiet)
    .filter((c) =>
      [c.title, c.body, c.request, c.answer, botMap[c.bot].name]
        .join(' ')
        .toLowerCase()
        .includes(query.toLowerCase().trim()),
    )
    .reverse()
  return (
    <div className="searchBox">
      <input
        autoFocus
        value={query}
        placeholder="按助手、任务或内容搜索"
        onChange={(e) => search(e.target.value)}
      />
      {!rows.length && <Empty icon={Search}>没有找到相关卡片</Empty>}
      {rows.map((c) => (
        <button key={c.id} onClick={() => show('trace', c)}>
          <Avatar bot={botMap[c.bot]} />
          <span>{c.title}</span>
          <ArrowRight className="end" />
        </button>
      ))}
    </div>
  )
}
function Trace({ card }) {
  const { state, botMap, show } = useApp()
  const chain = []
  let c = card
  while (c && chain.length < 100) {
    chain.unshift(c)
    c = state.cards.find((t) => t.id === c.parent)
  }
  return (
    <div className="trace">
      {chain.map((c) => (
        <section key={c.id}>
          {c.request && <p className="request">{c.request}</p>}
          <div className="row">
            <Avatar bot={botMap[c.bot]} />
            <b>{botMap[c.bot].name}</b>
            <span className="sub">{c.title}</span>
          </div>
          <Article body={c.body} />
          {c.result && <div className="sub">{c.result}</div>}
        </section>
      ))}
      {card.child && (
        <button
          className="outline"
          onClick={() =>
            show(
              'trace',
              state.cards.find((c) => c.id === card.child),
            )
          }
        >
          查看后续
          <ChevronRight />
        </button>
      )}
    </div>
  )
}
function Overlay({ modal, close }) {
  const { state, act } = useApp()
  let { kind, data } = modal
  if (kind === 'job' && data.reviewGoal) {
    const goal = state.goals.find((g) => g.id === data.goalId)
    if (goal) {
      kind = 'goal'
      data = goal
    }
  }
  let title = modalTitles[kind]
  if (data.id && ['bot', 'job', 'goal'].includes(kind))
    title = { bot: '编辑助手', job: '编辑定时任务', goal: '编辑目标' }[kind]
  const components = {
    source: <SourceReview card={data} close={close} />,
    rollback: (
      <div className="fields">
        <p>恢复「{state.release}」之前的源码？涉及后端时会重启服务。对话和已写入的业务数据会保留。</p>
        <footer className="actions">
          <button className="ghost" onClick={close}>
            取消
          </button>
          <button
            className="primary"
            onClick={async () => {
              await act('undoSource', {})
            }}
          >
            确认撤销
          </button>
        </footer>
      </div>
    ),
    bot: <BotForm bot={data} close={close} />,
    job: <JobForm job={data} close={close} />,
    goal: <GoalForm goal={data} close={close} />,
    search: <ArchiveSearch close={close} />,
    trace: <Trace card={state.cards.find((c) => c.id === data.id) || data} />,
    scheduleInfo: (
      <div className="fields">
        <h3>{data.action?.title}</h3>
        <p>{data.action?.prompt}</p>
        <p className="sub">按本机时间执行，有结果时会在助手会话里显示。</p>
      </div>
    ),
    delete: (
      <div className="fields">
        <p>确定删除「{data.title}」吗？删除后无法恢复。</p>
        <footer className="actions">
          <button className="ghost" onClick={close}>
            取消
          </button>
          <button
            className="destructive"
            onClick={async () => {
              if (await act('delete', data)) close()
            }}
          >
            确认删除
          </button>
        </footer>
      </div>
    ),
    feedback: (
      <form
        className="fields"
        onSubmit={async (e) => {
          e.preventDefault()
          if (await act('card', { id: data.id, op: 'feedback', ...formValues(e) })) close()
        }}
      >
        <label>
          这条建议效果如何？
          <select name="outcome" defaultValue={data.outcome || '尚不确定'}>
            {['有效', '部分有效', '无效', '尚不确定'].map((item) => (
              <option key={item}>{item}</option>
            ))}
          </select>
        </label>
        {data.expected && <p className="sub">预期效果 · {data.expected}</p>}
        <label>
          实际变化
          <textarea name="text" defaultValue={data.feedback} maxLength={1200} rows={4} required />
        </label>
        <Actions cancel={close} />
      </form>
    ),
  }
  return (
    <Modal title={title} close={close} wide={['source', 'trace'].includes(kind)}>
      {components[kind]}
    </Modal>
  )
}
function App() {
  const [state, update] = useState(null)
  const [path, navigate] = useState(location.hash.slice(2) || 'inbox')
  const [modal, setModal] = useState(null)
  const [notice, tell] = useState('')
  const [online, connect] = useState(true)
  const [collapsed, collapse] = useState(window.innerWidth < 840)
  const deploying = useRef(false)
  const runningRequests = useRef(false)
  const pendingCards = useRef(new Set())
  const sequence = useRef(0),
    last = useRef(0),
    timer = useRef()
  const toast = useCallback((message) => {
    tell(message)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => tell(''), 4200)
  }, [])
  const show = useCallback((kind, data = {}) => {
    tell('')
    setModal({ kind, data })
  }, [])
  const go = useCallback((next) => {
    if (next.startsWith('bot/')) sessionStorage.setItem('lastBot', next)
    location.hash = '/' + next
    navigate(next)
    setModal(null)
    if (window.innerWidth < 840) collapse(true)
  }, [])
  const [focused, focus] = useState(null)
  function focusCard(card) {
    go(card.state === 'suggested' ? 'suggestions' : 'bot/' + card.bot)
    focus({ id: card.id })
  }
  useEffect(() => {
    if (!focused) return
    const el = document.getElementById('card-' + focused.id)
    el?.scrollIntoView({ block: 'center' })
    el?.focus({ preventScroll: true })
  }, [focused])
  const act = useCallback(
    async (type, data) => {
      const deploy = ['applySource', 'undoSource'].includes(type)
      if (deploying.current) {
        if (type) toast('正在应用源码改动，请稍等')
        return
      }
      if (deploy) deploying.current = true
      const serial = ++sequence.current
      try {
        const value = await request(type, data)
        if (deploy && value?.result?.reload) {
          await reconnect(value.result)
          return value.result
        }
        if (!value) {
          connect(true)
          return
        }
        if (serial >= last.current) {
          last.current = serial
          const cards = (type ? value.state : value).cards
          const saved = cards.find(
            (c) =>
              pendingCards.current.has(c.id) &&
              c.trigger === 'owner' &&
              c.applied &&
              c.state === 'done' &&
              c.type === 'result',
          )
          if (saved) toast(saved.result + ' · ' + saved.title.slice(0, 35))
          pendingCards.current = new Set(cards.filter(isActive).map((c) => c.id))
          runningRequests.current = pendingCards.current.size > 0
          update(type ? value.state : value)
          connect(true)
        }
        return value.result
      } catch (err) {
        if (type) toast(err.message)
        else connect(false)
      } finally {
        if (deploy) deploying.current = false
      }
    },
    [toast],
  )
  useEffect(() => {
    const message = sessionStorage.getItem('openlife-update')
    if (message) {
      toast(message)
      sessionStorage.removeItem('openlife-update')
    }
    act()
    let count = 0
    const refresh = setInterval(() => {
      if (runningRequests.current || ++count >= 4) {
        count = 0
        act()
      }
    }, 500)
    const hash = () => {
      navigate(location.hash.slice(2) || 'inbox')
      setModal(null)
    }
    function keys(e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        show('search')
      }
      if (e.key === 'Escape' && window.innerWidth < 840) collapse(true)
    }
    window.addEventListener('hashchange', hash)
    window.addEventListener('keydown', keys)
    return () => {
      clearInterval(refresh)
      window.removeEventListener('hashchange', hash)
      window.removeEventListener('keydown', keys)
    }
  }, [])
  if (!state)
    return (
      <div className="empty">
        {online ? (
          '正在连接 OpenLife…'
        ) : (
          <button className="outline" onClick={() => location.reload()}>
            连接失败，点击刷新
          </button>
        )}
      </div>
    )
  const botMap = Object.fromEntries(state.bots.map((b) => [b.id, b]))
  const activeBots = state.bots.filter((b) => !b.paused)
  const waitingBot = activeBots.find((b) => state.cards.some((c) => c.bot === b.id && isOpen(c)))
  const lastBotId = sessionStorage.getItem('lastBot')?.replace(/^bot\//, '')
  const fallbackBot =
    (lastBotId && botMap[lastBotId] && !botMap[lastBotId].paused ? lastBotId : null) ||
    (botMap.assistant && !botMap.assistant.paused ? 'assistant' : activeBots[0]?.id || 'assistant')
  const defaultBot = waitingBot?.id || fallbackBot
  const [route, id] = path.split('/')
  const session = route === 'inbox' || route === 'bot'
  const active = route === 'bot' ? botMap[id]?.id || defaultBot : defaultBot
  const feed = ['history', 'later', 'suggestions'].includes(route) || session
  const extensions = state.extensions || []
  const matchedExt =
    (route === 'ext' && id && extensions.find((e) => e.id === id)) ||
    extensions.find((e) => {
      const r = typeof e.route === 'string' ? e.route.replace(/^\/+/, '') : ''
      return r && (path === r || route === r)
    })
  const view =
    route === 'calendar' ? (
      <Calendar day={id} />
    ) : feed ? (
      <Feed
        key={session ? 'bot/' + active : route}
        route={session ? 'bot' : route}
        id={session ? active : id}
      />
    ) : route === 'settings' ? (
      <Settings initialSection={id} />
    ) : route === 'goals' ? (
      <div className="scroll">
        <Goals />
      </div>
    ) : matchedExt ? (
      matchedExt.hasPage || matchedExt.loadError ? (
        <ExtensionView key={matchedExt.id} ext={matchedExt} />
      ) : (
        <div className="scroll">
          <Empty>该扩展暂未提供独立页面</Empty>
        </div>
      )
    ) : (
      <div className="scroll">
        <Empty>页面不存在</Empty>
      </div>
    )
  return (
    <AppContext.Provider
      value={{
        state,
        botMap,
        defaultBot,
        go,
        path,
        act,
        toast,
        show,
        online,
        notice,
        focusCard,
      }}
    >
      <div
        style={{
          '--brand': '#1553ec',
          '--reading': '14px',
        }}
        className="life"
      >
        <Topbar session={session} toggle={() => collapse(!collapsed)} />
        <div className={'app ' + (!session || collapsed ? 'collapsed' : '')}>
          {session && <Sidebar active={active} />}
          {session && !collapsed && <div className="shade" onClick={() => collapse(true)} />}
          <main>
            {!online && (
              <div className="offlineBanner">
                本机连接已断开 <button onClick={() => location.reload()}>刷新</button>
              </div>
            )}
            <div className="view" key={path + (focused?.id || '')}>
              {view}
            </div>
          </main>
        </div>
        {modal && <Overlay key={modal.kind + modal.data.id} modal={modal} close={() => setModal(null)} />}
        {notice && !modal && (
          <div role="status" className="toast" onClick={() => tell('')}>
            {notice}
          </div>
        )}
      </div>
    </AppContext.Provider>
  )
}
createRoot(document.getElementById('root')).render(<App />)
