import { SourceSummary } from './source'
import { tone, excerpt, roleLabel } from './navigation'
import { useEffect, useState } from 'react'
import Markdown from 'react-markdown'
import gfm from 'remark-gfm'
import {
  Check,
  ChevronDown,
  ChevronRight,
  Pin,
  PinOff,
  Clock3,
  MoreHorizontal,
  Reply,
  X,
  CalendarDays,
  Square,
  ExternalLink,
  RotateCw,
  Undo2,
  LoaderCircle,
  ArrowRight,
  ListChecks,
  ChevronUp,
  Terminal,
  RefreshCw,
  SlidersHorizontal,
  Eye,
  EyeOff,
  KeyRound,
  ShieldCheck,
} from 'lucide-react'
import {
  useApp,
  Avatar,
  BotPicker,
  Menu,
  Composer,
  relative,
  repeatLabels,
  reviewLabel,
  clock,
  dateText,
  isActive,
  isBackgroundReview,
  isVisibleActive,
  isOpen,
  Empty,
} from './ui'

const opNames = {
  bot_create: '创建助手',
  bot_edit: '修改助手',
  bot_pause: '停用助手',
  bot_resume: '恢复助手',
}
const engineNames = {
  antigravity: 'Antigravity',
  codex: 'Codex',
  claude: 'Claude Code',
}
const ENGINE_LIST = [
  { id: 'codex', label: 'Codex CLI', hint: 'OpenAI Codex 命令行工具' },
  { id: 'claude', label: 'Claude Code CLI', hint: 'Anthropic Claude Code 命令行工具' },
  { id: 'antigravity', label: 'Antigravity CLI', hint: 'Google Antigravity (agy) 命令行工具' },
]
function getInstalled(state) {
  return state?.installed || state?.engines || {}
}
function hasMissingEngine(state, bot) {
  const installed = getInstalled(state)
  const anyInstalled = Boolean(installed.codex || installed.claude || installed.antigravity)
  return !anyInstalled || (bot?.engine ? !installed[bot.engine] : false)
}
function EngineOnboarding({ bot, inline = false }) {
  const { state, act, go, toast } = useApp()
  const [checking, setChecking] = useState(false)
  const installed = getInstalled(state)
  const readyEngines = ENGINE_LIST.filter((item) => installed[item.id])
  const anyInstalled = readyEngines.length > 0
  const currentEngineName = engineNames[bot?.engine] || bot?.engine || '默认引擎'

  async function refresh() {
    if (checking) return
    setChecking(true)
    const res = await act('refreshEngines', {})
    setChecking(false)
    if (res) {
      const next = res.installed || {}
      const count = ENGINE_LIST.filter((item) => next[item.id]).length
      toast(
        count > 0
          ? `检测完成：已发现 ${count} 个可用引擎`
          : '暂未检测到可用的本机 AI CLI，请确认安装并登录后重试',
      )
    }
  }

  return (
    <section className={'engineOnboarding' + (inline ? ' inline' : '')}>
      <div className="engineOnboardingHead">
        <span className="engineOnboardingIcon">
          <Terminal size={18} />
        </span>
        <div>
          <h2>{anyInstalled ? `当前助手引擎「${currentEngineName}」尚未就绪` : '先连接一个本机 AI 引擎'}</h2>
          <p>
            {anyInstalled
              ? `「${bot.name}」当前使用 ${currentEngineName}，但本机尚未检测到该 CLI。你可以在配置中切换到已就绪的引擎，或安装并登录 ${currentEngineName} 后重新检测。`
              : 'OpenLife 需要本机至少安装并登录一个 AI 命令行工具（Codex、Claude Code 或 Antigravity），才能驱动助手对话、整理记忆与执行任务。'}
          </p>
        </div>
      </div>

      <div className="engineStatusList">
        {ENGINE_LIST.map((item) => {
          const ok = Boolean(installed[item.id])
          const isSelected = bot?.engine === item.id
          return (
            <div key={item.id} className={'engineStatusItem' + (isSelected ? ' selected' : '')}>
              <div className="engineStatusInfo">
                <strong>
                  {item.label}
                  {isSelected && <span className="engineStatusTag">当前助手</span>}
                </strong>
                <span>{item.hint}</span>
              </div>
              <span className={'engineStatusPill ' + (ok ? 'ok' : 'missing')}>
                {ok ? '已检测到' : '未检测到'}
              </span>
            </div>
          )
        })}
      </div>

      <div className="engineOnboardingActions">
        <button type="button" className="primary" disabled={checking} onClick={refresh}>
          <RefreshCw size={14} className={checking ? 'spin' : ''} />
          {checking ? '正在检测…' : '重新检测引擎'}
        </button>
        <button type="button" className="outline" onClick={() => go('settings')}>
          <SlidersHorizontal size={14} />
          前往配置切换引擎
        </button>
      </div>
    </section>
  )
}
function formatEngineModel(engine, model) {
  const engineLabel = engine ? engineNames[engine] || engine : ''
  return [engineLabel, model || ''].filter(Boolean).join(' / ')
}
const riskyAction = (c) =>
  ['github', 'gmail', 'notion', 'app_edit', 'local', 'bot_pause', 'ext_action'].includes(c.type)
const labels = {
  result: '待阅读',
  source: '待查看',
  app_edit: '源码改动',
  schedule: '定时任务',
  github: '发布审批',
  gmail: '邮件审批',
  notion: 'Notion 审批',
  access: '需要授权',
  ext_action: '扩展操作审批',
  ask: '等你回复',
  goal: '目标确认',
  progress: '补充进展',
  watch: '仓库关注',
  memory: '记忆更新',
  feature: '功能更新',
  suggestion: '建议',
  handoff: '已转交',
}
const confirms = {
  app_edit: '审阅修改',
  local: '确认执行',
  ext_action: '确认执行',
  schedule: '开启简报',
  github: '确认发布',
  gmail: '确认发送',
  notion: '确认写入',
  goal: '保存目标',
  progress: '保存进展',
  watch: '确认关注',
  memory: '保存记忆',
}
const status = {
  running: '处理中',
  sending: '发布中',
  queued: '排队中',
  error: '需要处理',
  uncertain: '待核实',
  cancelled: '已停止',
  done: '已处理',
}
const chooses = [
  ['一小时后', () => Date.now() + 3600000],
  [
    '明天上午',
    () => {
      const next = new Date()
      next.setDate(next.getDate() + 1)
      next.setHours(9, 0, 0, 0)
      return next.getTime()
    },
  ],
]
export function Article({ body }) {
  return (
    <div className="prose">
      <Markdown
        remarkPlugins={[gfm]}
        components={{
          img: ({ alt }) => <span>{alt}</span>,
          a: ({ href, children }) =>
            /^https?:\/\//.test(href) ? (
              <a href={href} target="_blank" rel="noreferrer">
                {children}
              </a>
            ) : (
              <span>{children}</span>
            ),
        }}
      >
        {body}
      </Markdown>
    </div>
  )
}
function renderStepText(text) {
  const str = String(text || '')
  const regex = /https:\/\/[^\s<>()[\]"'，。；、]+/g
  const nodes = []
  let lastIndex = 0
  let match
  while ((match = regex.exec(str)) !== null) {
    if (match.index > lastIndex) nodes.push(str.slice(lastIndex, match.index))
    let url = match[0]
    let trail = ''
    while (/[.,;:!?)]$/.test(url)) {
      trail = url.slice(-1) + trail
      url = url.slice(0, -1)
    }
    if (url.startsWith('https://') && url.length > 8) {
      nodes.push(
        <a key={match.index} href={url} target="_blank" rel="noreferrer">
          {url}
        </a>,
      )
    } else {
      nodes.push(match[0])
      trail = ''
    }
    if (trail) nodes.push(trail)
    lastIndex = match.index + match[0].length
  }
  if (lastIndex < str.length) nodes.push(str.slice(lastIndex))
  return nodes
}
function AccessCardForm({ card, values, setValues, readonly, onSubmit }) {
  const { state, act, go, toast } = useApp()
  const [revealed, setRevealed] = useState({})
  const [shortcutBusy, setShortcutBusy] = useState(false)
  const a = card.action || {}
  const steps = Array.isArray(a.steps) ? a.steps : []
  const fields = Array.isArray(a.fields) ? a.fields : []
  const targetType = a.targetType || ''
  const targetLabel =
    targetType === 'github'
      ? 'GitHub'
      : targetType === 'gmail'
        ? 'Gmail'
        : targetType === 'notion'
          ? 'Notion'
          : a.targetId || '自定义扩展'

  async function triggerGithubConnect() {
    if (shortcutBusy) return
    setShortcutBusy(true)
    const res = await act('connect', {})
    setShortcutBusy(false)
    if (res?.account) toast('已连接 GitHub @' + res.account)
  }

  async function triggerGmailAuth() {
    if (shortcutBusy) return
    setShortcutBusy(true)
    const res = await act('gmailStartAuth', {})
    setShortcutBusy(false)
    if (res?.authUrl) {
      window.open(res.authUrl, '_blank', 'noopener,noreferrer')
      toast('已打开 Google 授权页面，完成后回到此处点击继续')
    }
  }

  return (
    <div className="proposal accessBox">
      <div className="accessHead">
        <KeyRound size={15} />
        <b>授权目标 · {targetLabel}</b>
      </div>
      {steps.length > 0 && (
        <ol className="accessSteps">
          {steps.map((step, idx) => (
            <li key={idx}>{renderStepText(step)}</li>
          ))}
        </ol>
      )}
      {!readonly && fields.length > 0 && (
        <form
          className="accessFields"
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault()
            onSubmit?.()
          }}
        >
          {fields.map((field) => {
            const key = field.key
            const kind = field.kind || (field.secret === false ? 'text' : 'password')
            const isPassword = kind === 'password'
            const val = values[key] ?? ''
            const shown = !!revealed[key]
            return (
              <div key={key} className="accessField">
                <label htmlFor={`access-${card.id}-${key}`}>
                  <span>{field.label || key}</span>
                  {field.hint && <small>{field.hint}</small>}
                </label>
                {kind === 'textarea' ? (
                  <textarea
                    id={`access-${card.id}-${key}`}
                    rows={3}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={field.placeholder || ''}
                    value={val}
                    onChange={(e) => setValues((prev) => ({ ...prev, [key]: e.target.value }))}
                  />
                ) : (
                  <div className="accessInputWrap">
                    <input
                      id={`access-${card.id}-${key}`}
                      type={isPassword && !shown ? 'password' : 'text'}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={field.placeholder || ''}
                      value={val}
                      onChange={(e) => setValues((prev) => ({ ...prev, [key]: e.target.value }))}
                    />
                    {isPassword && (
                      <button
                        type="button"
                        className="accessToggleEye"
                        aria-label={shown ? '隐藏内容' : '显示内容'}
                        title={shown ? '隐藏内容' : '显示内容'}
                        onClick={() => setRevealed((prev) => ({ ...prev, [key]: !prev[key] }))}
                      >
                        {shown ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </form>
      )}
      {!readonly && fields.length === 0 && (targetType === 'github' || targetType === 'gmail') && (
        <div className="accessShortcuts">
          {targetType === 'github' && !state.settings?.github && (
            <button
              type="button"
              className="outline"
              disabled={shortcutBusy || state.login?.status === 'waiting'}
              onClick={triggerGithubConnect}
            >
              {shortcutBusy && <LoaderCircle size={13} className="spin" />}
              {state.login?.status === 'waiting'
                ? '等待 GitHub 设备授权'
                : state.login?.status === 'ready'
                  ? '完成 GitHub 连接'
                  : '一键连接 GitHub'}
            </button>
          )}
          {targetType === 'github' && !state.settings?.github && state.login?.status === 'waiting' && state.login?.code && (
            <div className="accessDeviceCode">
              <span>验证码：<code>{state.login.code}</code></span>
              <a href="https://github.com/login/device" target="_blank" rel="noreferrer">
                打开授权页 <ExternalLink size={12} />
              </a>
            </div>
          )}
          {targetType === 'gmail' && !state.connectors?.gmail?.connected && state.connectors?.gmail?.credentials?.configured && (
            <button type="button" className="outline" disabled={shortcutBusy} onClick={triggerGmailAuth}>
              {shortcutBusy && <LoaderCircle size={13} className="spin" />}
              发起 Gmail OAuth 授权
            </button>
          )}
          <button type="button" className="outline" onClick={() => go('settings/connections')}>
            前往配置 → 数据连接
            <ArrowRight size={13} />
          </button>
        </div>
      )}
      {!readonly && (
        <div className="accessNote">
          <ShieldCheck size={13} />
          <span>凭据仅安全保存在本机 secrets.json，不会写入对话记录或模型上下文。</span>
        </div>
      )}
    </div>
  )
}
function CardProposal({ card, time, setTime, readonly }) {
  const { state } = useApp()
  const a = card.action
  if (!a) return null
  if (card.type === 'access') return null
  if (card.type === 'app_edit') return <SourceSummary card={card} readonly={readonly} />
  if (card.type === 'local' || card.type === 'ext_action') {
    const entries = a.input && typeof a.input === 'object' ? Object.entries(a.input) : []
    return (
      <div className="proposal">
        <b>
          {card.type === 'ext_action'
            ? [a.module, a.action].filter(Boolean).join(' · ') || '扩展操作'
            : a.hint}
        </b>
        {card.type === 'ext_action' && a.hint && <p>{a.hint}</p>}
        {entries.map(([name, value]) => (
          <div key={name}>
            {name}　{typeof value === 'string' ? value : JSON.stringify(value)}
          </div>
        ))}
      </div>
    )
  }
  if (card.type.startsWith('bot_'))
    return (
      <div className="proposal">
        <b>
          {a.original && a.original + ' → '}
          {a.name}
        </b>
        <p>{a.role}</p>
        {(a.engine || a.model) && (
          <p className="proposalMeta">
            引擎 · {formatEngineModel(a.engine, a.model)}
          </p>
        )}
        {a.transfer && <p>{a.transfer.summary}</p>}
      </div>
    )
  if (card.type === 'memory')
    return (
      <div className="proposal">
        <b>
          {a.op === 'remove' ? '删除记忆' : '更新记忆'} · {a.topic}
        </b>
        {a.text && <p>{a.text}</p>}
      </div>
    )
  if (card.type === 'schedule')
    return (
      <>
        {!card.starter && (
          <p className="proposal">
            {a.title} · {a.prompt}
            {a.background ? ' · 后台执行，不显示在每日视图' : a.id ? ' · 显示在日历' : ''}
          </p>
        )}
        {!a.time && !time && <p className="sub">时间待定 · 暂不提醒，可在日历补充时间</p>}
        <div className="scheduleLine">
          <CalendarDays />
          {a.repeat === 'daily' ? '每天' : a.day + ' · ' + repeatLabels[a.repeat]}
          <i />
          {readonly ? (
            <span>{a.time}</span>
          ) : (
            <input aria-label="任务时间" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          )}
        </div>
      </>
    )
  if (card.type === 'github') {
    const opText = { comment: '评论 #' + a.number, pull: '创建拉取请求', issue: '发布议题' }[a.operation]
    const isPrework = Boolean(card.proactiveNotice || card.origin === '主动预审')
    const meta = [a.account, a.repo, opText].filter(Boolean).join(' · ')
    return (
      <div className="proposal">
        <b>{isPrework && a.operation === 'comment' ? '拟发布评论 · ' + meta : meta}</b>
        {a.operation === 'pull' && (
          <p>
            {a.head} → {a.base}
          </p>
        )}
        {a.title && a.title !== card.title && <p>{a.title}</p>}
        {a.body && <div className="raw">{a.body}</div>}
      </div>
    )
  }
  if (card.type === 'gmail') {
    const opText = { send: '发送邮件', reply: '回复邮件', draft: '保存草稿' }[a.operation] || '发送邮件'
    return (
      <div className="proposal">
        <b>{[opText, a.account].filter(Boolean).join(' · ')}</b>
        {a.to && <p>收件人 · {a.to}</p>}
        {a.cc && <p>抄送 · {a.cc}</p>}
        {a.subject && <p>主题 · {a.subject}</p>}
        {a.body && <div className="raw">{a.body}</div>}
      </div>
    )
  }
  if (card.type === 'notion') {
    const opText =
      { append: '追加内容', create_page: '新建页面', comment: '发表评论' }[a.operation] || '写入 Notion'
    const targetId = a.operation === 'create_page' ? a.parentId : a.pageId
    return (
      <div className="proposal">
        <b>{[opText, a.workspaceName].filter(Boolean).join(' · ')}</b>
        {targetId && (
          <p>
            目标{a.operation === 'create_page' && a.parentType === 'database' ? '数据库' : '页面'} · {targetId}
          </p>
        )}
        {a.title && <p>标题 · {a.title}</p>}
        {a.body && <div className="raw">{a.body}</div>}
      </div>
    )
  }
  if (card.type === 'watch')
    return (
      <div className="proposal">
        <b>
          {a.op === 'stop' ? '停止关注' : '关注'} · {a.repo}
        </b>
        <p>
          @{a.account}{' '}
          {a.op === 'start' && '· 每 5 分钟检查新 PR' + (a.analyze ? '，自动读取代码差异并生成预审报告' : '')}
        </p>
      </div>
    )
  if (card.type === 'progress')
    return (
      <div className="proposal">
        <b>{a.name}</b>
        <p>{a.addition}</p>
      </div>
    )
  if (card.type === 'goal') {
    const featureTitle =
      a.sourceFeature &&
      (state.featureMeta || []).find((f) => f.module === a.sourceFeature)?.title
    return (
      <div className="proposal">
        <b>
          {a.id ? '更新' : '新建'} · {a.title}
        </b>
        {a.detail && <p>{a.detail}</p>}
        {a.sourceFeature && <p>关联模块 · {featureTitle || a.sourceFeature}</p>}
        {a.addition && <p>进展 · {a.addition}</p>}
        <p>
          {a.deadline && '截止 ' + a.deadline + ' · '}
          {reviewLabel(a.review)}
        </p>
        {a.review && !['auto', 'off'].includes(a.review.mode) && <small>确认后同步到日历</small>}
      </div>
    )
  }
}
function resolveCardLive(card, liveMap) {
  const fromSse = liveMap?.[card.id]
  const fromCard = card.live
  if (fromSse && fromCard) {
    return (fromSse.updatedAt || 0) >= (fromCard.updatedAt || 0) ? fromSse : fromCard
  }
  return fromSse || fromCard || null
}
function formatElapsed(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000))
  if (totalSec < 60) return `${totalSec}s`
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  if (mins < 60) return `${mins}m ${secs}s`
  const hrs = Math.floor(mins / 60)
  return `${hrs}h ${mins % 60}m`
}
function LiveProgressBlock({ card, live }) {
  const [now, setNow] = useState(() => Date.now())
  const [collapsed, setCollapsed] = useState(false)
  const [showAll, setShowAll] = useState(false)

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])

  const isQueued = card.state === 'queued'
  const isSending = card.state === 'sending'
  const isAppEdit = card.type === 'app_edit'
  const startedAt = live?.startedAt || card.updated || card.created || now
  const elapsedMs = Math.max(0, now - startedAt)
  const fallbackLabel = isQueued
    ? '排队等待助手空闲…'
    : isSending
      ? '正在执行外部操作…'
      : isAppEdit
        ? '正在开发与验证源码…'
        : card.round
          ? `正在继续处理（第 ${card.round + 1} 轮）…`
          : '正在思考…'
  const activeLabel = live?.label || fallbackLabel
  const activeDetail = live?.detail && live.detail !== activeLabel ? live.detail : ''
  const stage = live?.stage || (isQueued ? 'queued' : isAppEdit ? 'coding' : 'thinking')
  const rawSteps = Array.isArray(live?.steps) ? live.steps.filter((s) => s && s.label) : []
  const hasTrail = rawSteps.length >= 2 || (rawSteps.length === 1 && rawSteps[0].label !== activeLabel)
  const visibleSteps = showAll ? rawSteps : rawSteps.slice(-6)
  const hiddenCount = Math.max(0, rawSteps.length - visibleSteps.length)

  return (
    <div className={'liveProgress ' + (isQueued ? 'queued' : stage)}>
      <div className="liveProgressHead">
        <span className={'liveDot ' + (isQueued ? 'queued' : 'active')} aria-hidden="true" />
        <div className="liveStageText">
          <strong className="liveLabel">{activeLabel}</strong>
          {activeDetail && (
            <span className="liveDetail" title={activeDetail}>
              {activeDetail}
            </span>
          )}
        </div>
        <div className="liveHeadEnd">
          <span className="liveElapsed" aria-label="已用时间">
            {formatElapsed(elapsedMs)}
          </span>
          {hasTrail && (
            <button
              type="button"
              className="liveTrailToggle"
              aria-expanded={!collapsed}
              onClick={() => setCollapsed((v) => !v)}
            >
              {collapsed ? `步骤 (${rawSteps.length})` : '收起'}
              {collapsed ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
            </button>
          )}
        </div>
      </div>
      <div className="waitingBar liveBar" aria-hidden="true">
        <span />
      </div>
      {hasTrail && !collapsed && (
        <div className="liveTrail">
          {hiddenCount > 0 && (
            <button type="button" className="liveMoreBtn" onClick={() => setShowAll(true)}>
              展开更早的 {hiddenCount} 步
            </button>
          )}
          <ol className="liveSteps">
            {visibleSteps.map((step, idx) => {
              const isLatest = idx === visibleSteps.length - 1
              const offsetSec =
                typeof step.at === 'number' && step.at >= startedAt
                  ? Math.max(0, Math.round((step.at - startedAt) / 1000))
                  : null
              const timeLabel =
                offsetSec !== null && offsetSec < 3600
                  ? `+${offsetSec}s`
                  : typeof step.at === 'number'
                    ? clock(step.at)
                    : ''
              return (
                <li
                  key={`${step.at || idx}-${idx}`}
                  className={'liveStep' + (isLatest ? ' current' : '')}
                >
                  <span className="liveStepMark" aria-hidden="true">
                    {isLatest ? <i /> : <Check size={11} />}
                  </span>
                  <span className="liveStepText">
                    <span>{step.label}</span>
                    {step.detail && step.detail !== step.label && (
                      <small className="liveStepDetail" title={step.detail}>
                        {step.detail}
                      </small>
                    )}
                  </span>
                  {timeLabel && <time className="liveStepTime">{timeLabel}</time>}
                </li>
              )
            })}
          </ol>
          {showAll && rawSteps.length > 6 && (
            <button type="button" className="liveMoreBtn" onClick={() => setShowAll(false)}>
              仅看最近 6 步
            </button>
          )}
        </div>
      )}
    </div>
  )
}
function CardSteerBar({ card }) {
  const { act, toast } = useApp()
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')

  async function submit(e) {
    e?.preventDefault()
    const trimmed = text.trim()
    if (!trimmed || sending) return
    setSending(true)
    setError('')
    let errMsg = ''
    const res = await act(
      'card',
      { id: card.id, op: 'steer', text: trimmed },
      {
        silent: true,
        onError: (err) => {
          errMsg = err?.message || '发送失败，请稍后重试'
        },
      },
    )
    setSending(false)
    if (res && res.ok === false) {
      const msg = res.reason || res.error || '当前步骤暂不支持中途插话，可稍后再试'
      setError(msg)
      toast(msg)
      return
    }
    if (!res && errMsg) {
      setError(errMsg)
      toast(errMsg)
      return
    }
    setText('')
    toast('已发送插话纠偏')
  }

  return (
    <form className="cardSteerForm" onSubmit={submit}>
      <div className="cardSteerRow">
        <input
          type="text"
          className="cardSteerInput"
          value={text}
          maxLength={1000}
          disabled={sending}
          placeholder="中途插话或纠偏…"
          aria-label="中途插话或纠偏"
          onChange={(e) => {
            setText(e.target.value)
            if (error) setError('')
          }}
        />
        <button type="submit" className="cardSteerBtn" disabled={sending || !text.trim()}>
          {sending && <LoaderCircle size={12} className="spin" />}
          发送
        </button>
      </div>
      {error && (
        <p className="cardSteerError" role="alert">
          {error}
        </p>
      )}
    </form>
  )
}
export function TaskCard({ card, details = false }) {
  const { act, botMap, go, show, toast, state, liveMap, focusCard } = useApp()
  const bot = botMap[card.bot]
  const [reply, setReply] = useState(false)
  const [editedTime, setTime] = useState()
  const [accessValues, setAccessValues] = useState({})
  const time = editedTime ?? card.action?.time ?? ''
  const [busy, setBusy] = useState(false)
  const [long, setLong] = useState(false)
  const snoozed = card.until > Date.now()
  const waiting = isActive(card)
  const isAppEditRunning = waiting && card.type === 'app_edit'
  const liveProgress = waiting ? resolveCardLive(card, liveMap) : null
  const closed = card.state === 'done'
  const live = !closed && !waiting
  const normal = ['open', 'suggested'].includes(card.state)
  const manageable = normal && !snoozed
  const isAccessCard = card.type === 'access'
  const accessFields = Array.isArray(card.action?.fields) ? card.action.fields : []
  const accessMissingRequired =
    isAccessCard &&
    accessFields.some((f) => f.required !== false && !String(accessValues[f.key] || '').trim())
  const legacyAnswer =
    !card.version && !!card.request && !card.action && ['ask', 'result'].includes(card.type)
  const label = snoozed ? '稍后处理' : status[card.state] || labels[card.type]
  const planned = card.type === 'schedule'
  const actionLabel =
    isAccessCard
      ? '安全保存并继续'
      : planned && !card.starter
      ? card.action.id
        ? '更新任务'
        : card.action.background
          ? '安排任务'
          : '加入日历'
      : card.type === 'watch' && card.action?.op === 'stop'
        ? '停止关注'
        : card.type === 'gmail' && card.action?.operation === 'draft'
          ? '保存草稿'
          : opNames[card.type] || confirms[card.type]
  async function submitAccess() {
    if (busy || accessMissingRequired) return
    const payload = {}
    for (const f of accessFields) {
      const raw = accessValues[f.key]
      if (raw !== undefined) payload[f.key] = String(raw).trim()
    }
    setBusy(true)
    const res = await act('grantAccess', { cardId: card.id, values: payload })
    setBusy(false)
    if (res) {
      setAccessValues({})
      toast('已安全保存，正在继续处理')
    }
  }
  async function change(op, extra = {}) {
    if (busy) return
    setBusy(true)
    const result = await act(op === 'publish' ? 'publish' : 'card', { id: card.id, op, time, ...extra })
    setBusy(false)
    if (result) {
      if (op === 'approve' && result.target && !card.group) {
        toast(result.result)
        go(result.target)
      } else if (op === 'approve') toast(result.result)
      else if (op === 'undo') toast(result?.result || '已撤销')
      else if (op === 'dismiss') toast(card.action ? (riskyAction(card) ? '已拒绝' : '已取消') : '已移至已处理')
      else if (op === 'accept' || op === 'retry' || op === 'refreshAnswer') {
        toast('已交给' + bot.name)
        go('bot/' + bot.id)
      } else if (op === 'snooze') {
        if (!extra.until) go(card.type === 'suggestion' ? 'suggestions' : 'bot/' + card.bot)
        toast(extra.until ? '已安排稍后提醒' : '已恢复显示')
      } else if (op === 'reassign') {
        toast('已改派给「' + (botMap[extra.bot]?.name || extra.bot) + '」')
      }
    }
  }
  const otherBots = state.bots.filter((b) => !b.paused && b.id !== card.bot)
  const canReassign =
    !!card.request &&
    card.type !== 'app_edit' &&
    otherBots.length > 0 &&
    ['queued', 'running', 'open', 'suggested', 'error', 'cancelled'].includes(card.state)
  const bodyText = card.body || ''
  const showSnippet = !details && !long && bodyText.length > 650
  return (
    <article
      id={'card-' + card.id}
      tabIndex={-1}
      className={
        'taskCard ' +
        tone(card) +
        ' ' +
        (closed ? outcome(card) + ' ' : '') +
        (waiting ? 'working ' : '') +
        (card.pinned ? 'pinned' : '')
      }
    >
      <header className="row taskHead">
        <b className="purpose">
          {card.undone
            ? '已撤销'
            : closed
              ? card.result?.startsWith('已拒绝')
                ? '已拒绝'
                : card.result?.startsWith('已取消')
                  ? '已取消'
                  : '已处理'
              : isAppEditRunning
                ? '源码开发中'
                : waiting
                  ? label
                  : isAccessCard
                    ? '需要授权'
                    : card.action
                      ? opNames[card.type] || (riskyAction(card) ? '待批准' : '待确认')
                      : card.type === 'ask'
                        ? '待回复'
                        : label}
        </b>
        <button type="button" className="author" onClick={() => go('bot/' + bot.id)}>
          <Avatar bot={bot} size={27} />
          {bot.name}
        </button>
        <span className="sep">·</span>
        <span className="sub">
          {card.origin || (card.starter ? '初次设置' : relative(card.created))}
        </span>
        {card.group && (
          <span className="sub">
            {card.position} / {card.total}
          </span>
        )}
        {legacyAnswer && <span className="sub">旧版答复</span>}
        <div className="end row">
          {card.pinned && <Pin size={13} />}
          <span
            className={
              'status ' +
              (waiting
                ? 'active'
                : card.state === 'error'
                  ? 'danger'
                  : normal && card.action
                    ? 'pending'
                    : '')
            }
          >
            {waiting ? <LoaderCircle className="spin" /> : <i />}
            {normal && card.action && !snoozed
              ? isAccessCard
                ? '需要授权'
                : riskyAction(card)
                  ? '待批准'
                  : '待确认'
              : label}
          </span>
          {normal && (
            <Menu label="更多操作" button={<MoreHorizontal />}>
              <button onClick={() => change('pin')}>
                {card.pinned ? <PinOff /> : <Pin />}
                {card.pinned ? '取消置顶' : '置顶'}
              </button>
              {!snoozed &&
                chooses.map(([title, when]) => (
                  <button key={title} onClick={() => change('snooze', { until: when() })}>
                    <Clock3 />
                    {title}提醒
                  </button>
                ))}
              {card.request && (
                <button onClick={() => show('trace', card)}>
                  <Reply />
                  查看上下文
                </button>
              )}
              {canReassign &&
                otherBots.map((other) => (
                  <button key={other.id} onClick={() => change('reassign', { bot: other.id })}>
                    <ArrowRight />
                    改派给 {other.name}
                  </button>
                ))}
              <button onClick={() => change('dismiss')}>
                <X />
                {card.action ? (riskyAction(card) ? '拒绝并归档' : '取消并归档') : '归档'}
              </button>
            </Menu>
          )}
        </div>
      </header>
      {details && card.request && <div className="request">{card.request}</div>}
      <h3>{card.title}</h3>
      {bodyText && <Article body={showSnippet ? bodyText.slice(0, 590) + '…' : bodyText} />}
      {bodyText.length > 650 && !details && (
        <button className="link" onClick={() => setLong(!long)}>
          {long ? '收起' : '查看完整内容'}
          {long ? <ChevronUp /> : <ChevronDown />}
        </button>
      )}
      {isAccessCard ? (
        <AccessCardForm
          card={card}
          values={accessValues}
          setValues={setAccessValues}
          readonly={!manageable}
          onSubmit={submitAccess}
        />
      ) : (
        <CardProposal card={card} time={time} setTime={setTime} readonly={!manageable} />
      )}
      {waiting && <LiveProgressBlock card={card} live={liveProgress} />}
      {card.state === 'running' && !isBackgroundReview(card) && <CardSteerBar card={card} />}
      {snoozed && (
        <p className="sub">
          将在 {dateText(card.until)} {clock(card.until)} 提醒
        </p>
      )}
      {card.after && normal && (
        <p className="sub">
          {isAccessCard ? '授权' : riskyAction(card) ? '批准' : '确认'}后由{botMap[card.after.bot]?.name}继续 ·{' '}
          {card.after.task}
        </p>
      )}
      {card.result && <div className="result">{card.result}</div>}
      {card.type === 'suggestion' && (card.because || card.expected || card.reviewOn) && (
        <div className="proposal">
          {card.because && <p>依据 · {card.because}</p>}
          {card.expected && <p>预期 · {card.expected}</p>}
          {card.reviewOn && <p>建议回顾日期 · {card.reviewOn}</p>}
        </div>
      )}
      {card.type !== 'suggestion' &&
        card.proactiveNotice &&
        card.because &&
        (card.action ? (
          <p className="sub">依据 · {card.because}</p>
        ) : (
          <div className="proposal">
            <p>依据 · {card.because}</p>
          </div>
        ))}
      {card.feedback && (
        <p className="sub">
          {card.outcome || '回顾'} · {card.feedback}
        </p>
      )}
      {card.type === 'suggestion' &&
        card.state === 'suggested' &&
        Array.isArray(card.replies) &&
        card.replies.length > 0 &&
        (() => {
          const latest = card.replies[card.replies.length - 1]
          const preview = String(latest?.text || '')
          const childCard = latest?.child ? state.cards.find((x) => x.id === latest.child) : null
          return (
            <p className="sub">
              已补充追问（{card.replies.length} 条）· 最新：
              {preview.length > 80 ? preview.slice(0, 80) + '…' : preview}
              {childCard && (
                <>
                  {' '}
                  <button
                    type="button"
                    className="link"
                    onClick={() =>
                      isActive(childCard) || ['open', 'suggested'].includes(childCard.state)
                        ? focusCard(childCard)
                        : show('trace', childCard)
                    }
                  >
                    查看追问回复
                  </button>
                </>
              )}
            </p>
          )
        })()}
      {reply && (
        <Composer
          fixed={bot.id}
          reply={card.id}
          onSent={() => {
            setReply(false)
            go('bot/' + bot.id)
          }}
        />
      )}
      <footer className="row taskActions">
        {legacyAnswer && manageable && (
          <button className="outline" disabled={busy} onClick={() => change('refreshAnswer')}>
            <RotateCw />
            用新版重试
          </button>
        )}
        {card.url && (
          <a className="link" href={card.url} target="_blank" rel="noreferrer">
            {card.sourceKind === 'gmail' || card.type === 'gmail'
              ? '在 Gmail 查看'
              : card.sourceKind === 'notion' || card.type === 'notion'
                ? '在 Notion 查看'
                : card.url.includes('github.com')
                  ? '在 GitHub 查看'
                  : '查看原链接'}
            <ExternalLink />
          </a>
        )}
        {normal && planned && (
          <button className="link" onClick={() => show('scheduleInfo', card)}>
            <ListChecks />
            查看任务
          </button>
        )}
        {waiting && (
          <span className="sub">
            {card.round
              ? '继续处理 · 第 ' + (card.round + 1) + ' 轮'
              : card.supplements
                ? '已收到补充'
                : card.state === 'queued'
                  ? '等待助手空闲'
                  : card.engine === 'antigravity'
                    ? 'Antigravity'
                    : card.engine === 'claude'
                      ? 'Claude Code'
                      : card.state === 'sending'
                        ? card.type === 'gmail'
                          ? 'Gmail'
                          : card.type === 'notion'
                            ? 'Notion'
                            : card.type === 'ext_action'
                              ? card.action?.module || '扩展操作'
                              : 'GitHub'
                        : 'Codex'}
          </span>
        )}
        {card.state === 'uncertain' && card.type === 'github' && card.action?.repo && (
          <a
            className="link"
            href={'https://github.com/' + card.action.repo}
            target="_blank"
            rel="noreferrer"
          >
            查看仓库
            <ExternalLink />
          </a>
        )}
        <span className="end" />
        {waiting && card.state !== 'sending' && canReassign && (
          <Menu align="up left" button={<>改派<ChevronDown size={14} /></>}>
            {otherBots.map((other) => (
              <button key={other.id} onClick={() => change('reassign', { bot: other.id })}>
                <Avatar bot={other} size={20} />
                改派给 {other.name}
              </button>
            ))}
          </Menu>
        )}
        {waiting && card.state !== 'sending' && (
          <button
            className={'outline' + (isAppEditRunning ? ' stopCodingBtn' : '')}
            disabled={busy}
            onClick={() => change('stop')}
          >
            <Square />
            {isAppEditRunning ? '停止开发' : '停止'}
          </button>
        )}
        {(closed || card.applied) && !card.undone && card.target && !card.target.startsWith('page/') && (
          <button className="link" onClick={() => go(card.target)}>
            打开
            <ArrowRight />
          </button>
        )}
        {closed && card.child && (
          <button
            className="link"
            onClick={() =>
              show(
                'trace',
                state.cards.find((c) => c.id === card.child),
              )
            }
          >
            查看后续
            <ArrowRight />
          </button>
        )}
        {(closed || card.applied) && card.undoable && !card.undone && (
          <button className="outline" disabled={busy} onClick={() => change('undo')}>
            {busy ? <LoaderCircle className="spin" /> : <Undo2 />}
            撤销
          </button>
        )}
        {closed && card.type === 'suggestion' && (
          <button className="outline" onClick={() => show('feedback', card)}>
            记录效果
          </button>
        )}
        {closed && !card.child && !card.applied && !card.undoable && (
          <button className="outline" onClick={() => change('reopen')}>
            <Undo2 />
            重新打开
          </button>
        )}
        {live && !normal && (
          <button className="ghost" onClick={() => change('dismiss')}>
            归档
          </button>
        )}
        {['error', 'cancelled'].includes(card.state) && (
          <button className="outline" onClick={() => change('retry')}>
            <RotateCw />
            重试
          </button>
        )}
        {snoozed && normal && (
          <button className="outline" onClick={() => change('snooze', { until: null })}>
            现在处理
          </button>
        )}
        {manageable && (
          <>
            <button className="ghost" onClick={() => setReply(!reply)}>
              {reply ? (
                '取消回复'
              ) : (
                <>
                  <Reply />
                  回复
                </>
              )}
            </button>
            {card.action && (
              <>
                <button className="outline" onClick={() => change('dismiss')}>
                  {card.starter
                    ? '暂不需要'
                    : isAccessCard
                      ? '拒绝 / 取消'
                      : riskyAction(card)
                        ? '拒绝'
                        : '取消'}
                </button>
                <button
                  className="primary"
                  disabled={
                    busy ||
                    !!state.cards.find((c) => c.id === card.clarification && isActive(c)) ||
                    (planned && !time && !!card.action.time) ||
                    accessMissingRequired
                  }
                  onClick={() =>
                    isAccessCard
                      ? submitAccess()
                      : card.type === 'app_edit'
                        ? show('source', card)
                        : change(
                            ['github', 'gmail', 'notion', 'ext_action'].includes(card.type)
                              ? 'publish'
                              : 'approve',
                          )
                  }
                >
                  {busy && <LoaderCircle className="spin" />}
                  {actionLabel}
                </button>
              </>
            )}
            {!card.action && card.type === 'suggestion' && (
              <>
                <button className="outline" onClick={() => change('dismiss')}>
                  谢绝
                </button>
                <button className="primary" onClick={() => change('accept')}>
                  采纳并跟进
                </button>
              </>
            )}
            {!card.action && card.type !== 'suggestion' && (
              <button className="outline" onClick={() => change('dismiss')}>
                <Check />
                {card.type === 'ask' ? '已处理' : '已读'}
              </button>
            )}
          </>
        )}
      </footer>
    </article>
  )
}
export function CardList({ cards }) {
  const sorted = cards.toSorted(
    (a, b) =>
      Number(!!b.pinned) - Number(!!a.pinned) ||
      (a.group && a.group === b.group
        ? a.position - b.position
        : a.starter && b.starter
          ? a.created - b.created
          : b.created - a.created),
  )
  return (
    <div className="stack">
      {sorted.map((c) => (
        <TaskCard key={c.id} card={c} />
      ))}
    </div>
  )
}
function outcome(c) {
  if (/^已(拒绝|谢绝|取消)/.test(c.result)) return 'declined'
  if (c.applied && !c.undone && !/^已(撤销|归档)/.test(c.result)) return 'approved'
  return ''
}
function QuietSession({ bot, past, onContinue }) {
  const { act, go, show, toast, state } = useApp()
  const [undoing, setUndoing] = useState('')
  const engineMissing = hasMissingEngine(state, bot)
  const recent = past
    .filter((c) => c.state === 'done' && !c.starter && !c.child && !c.quiet)
    .sort((a, b) => b.updated - a.updated)
    .slice(0, 1)
  const jobs = state.jobs
    .filter((j) => j.bot === bot.id && !j.background && j.enabled && j.next)
    .sort((a, b) => a.next - b.next)
  async function undoCard(c) {
    if (undoing) return
    setUndoing(c.id)
    const res = await act('card', { id: c.id, op: 'undo' })
    setUndoing('')
    if (res) toast(res.result || '已撤销')
  }
  return (
    <section className="quietSession">
      {engineMissing && <EngineOnboarding bot={bot} />}
      {!!jobs.length && (
        <div className="upNext">
          <h3>接下来</h3>
          {jobs.slice(0, 2).map((j) => (
            <button key={j.id} onClick={() => show('job', j)}>
              <CalendarDays />
              <strong>{j.title}</strong>
              <time>
                {dateText(j.next)} {clock(j.next)}
              </time>
              <ChevronRight />
            </button>
          ))}
        </div>
      )}
      {recent.length ? (
        <>
          <h3>上次处理</h3>
          {recent.map((c) => (
            <article className={'recentWork ' + outcome(c)} key={c.id}>
              <header>
                <time>{relative(c.updated || c.created)}</time>
                <span>{c.result || '已处理'}</span>
              </header>
              <button className="recentTitle" onClick={() => show('trace', c)}>
                <strong>{c.title}</strong>
                {c.body && <span>{excerpt(c.body)}</span>}
              </button>
              <div className="row">
                <button onClick={() => onContinue(c)}>
                  <Reply />
                  接着聊
                </button>
                {c.undoable && !c.undone && (
                  <button
                    className="recentUndo"
                    disabled={undoing === c.id}
                    onClick={() => undoCard(c)}
                  >
                    {undoing === c.id ? <LoaderCircle className="spin" /> : <Undo2 />}
                    撤销
                  </button>
                )}
                {!c.undone && c.target && !c.target.startsWith('page/') && (
                  <button onClick={() => go(c.target)}>
                    打开
                    <ArrowRight />
                  </button>
                )}
                <button onClick={() => show('trace', c)}>
                  查看上下文
                  <ChevronRight />
                </button>
              </div>
            </article>
          ))}
        </>
      ) : engineMissing ? null : bot.id === 'assistant' && !past.length && !jobs.length ? (
        <section className="startHere">
          <h2>今天想推进哪件事？</h2>
          <p>告诉我你的目标，我会安排分工、跟进进展，把需要你决定的事放在这里。</p>
          {[
            ['制定学习计划', '帮我把高数从 62 分提高到 90 分，每周日晚上八点回顾，根据新成绩调整计划。'],
            ['安排助手分工', '请帮我找一位学习助手，负责制定复习计划、记录模拟考成绩，并向你汇报。'],
            ['关注仓库动态', '帮我关注 owner/repo 的新 PR，发现后告诉我，并根据标题和描述分析可能的影响。'],
          ].map(([title, text]) => (
            <button
              key={title}
              onClick={() =>
                window.dispatchEvent(new CustomEvent('openlife-draft', { detail: { id: bot.id, text } }))
              }
            >
              <strong>{title}</strong>
              <span>{text}</span>
              <ChevronRight />
            </button>
          ))}
        </section>
      ) : (
        <div className="recentWork intro">
          <h3>{bot.name}</h3>
          <p>{bot.role}</p>
        </div>
      )}
    </section>
  )
}
export function Feed({ route, id }) {
  const { state, botMap, act, toast } = useApp()
  const [filter, setFilter] = useState('')
  const [history, setHistory] = useState(!!botMap[id]?.paused)
  const [continuing, setContinuing] = useState(null)
  const [resetting, setResetting] = useState(false)
  const bot = route === 'bot' ? botMap[id] : null
  const cards = state.cards.filter((c) =>
    bot ? c.bot === bot.id : route === 'history' || !botMap[c.bot]?.paused,
  )
  const open = cards.filter(isOpen)
  const active = cards.filter(isVisibleActive)
  const later = cards.filter((c) => c.until > Date.now() && ['open', 'suggested'].includes(c.state))
  const suggested = cards.filter((c) => c.state === 'suggested' && !(c.until > Date.now()))
  const past = cards.filter((c) => !c.quiet && ['done', 'cancelled'].includes(c.state))
  const titles = { later: '稍后处理', history: '已处理', suggestions: '建议' }
  const list =
    route === 'suggestions'
      ? suggested
      : route === 'later'
        ? later
        : route === 'history' || history
          ? past
          : [...active, ...open, ...(bot ? suggested : [])]
  const shown = list.filter((c) => !filter || c.bot === filter)
  return (
    <>
      {bot && (
        <div className="threadHeader row">
          <strong>{bot.name}</strong>
          <span className="sub threadRole" title={bot.role}>
            {roleLabel(bot)}
          </span>
          <div className="row end">
            {active.length > 0 && <span className="flag working">工作中</span>}
            {open.filter((c) => tone(c) === 'attention').length > 0 && (
              <span className="flag attention">
                {open.filter((c) => tone(c) === 'attention').length} 项待决定
              </span>
            )}
            {open.some((c) => tone(c) === 'question') && (
              <span className="flag question">
                {open.filter((c) => tone(c) === 'question').length} 项待回应
              </span>
            )}
            {open.filter((c) => tone(c) === 'read').length > 0 && (
              <span className="flag read">{open.filter((c) => tone(c) === 'read').length} 项待阅读</span>
            )}
            {!bot.paused && (
              <button
                className="ghost"
                disabled={resetting}
                title="清空当前对话上下文，重新开始会话（保留长期记忆与历史卡片）"
                onClick={async () => {
                  setResetting(true)
                  const r = await act('resetSession', { bot: bot.id })
                  setResetting(false)
                  if (r) {
                    setContinuing(null)
                    toast('已开启新会话，长期记忆和历史卡片均已保留')
                  }
                }}
              >
                新开会话
              </button>
            )}
            <button className="ghost" onClick={() => setHistory(!history)}>
              {history ? '当前事项' : '历史记录'}
            </button>
          </div>
        </div>
      )}
      <div className={'scroll ' + (bot ? 'thread' : '')}>
        <div className="column">
          {!bot && (
            <div className="pageHead row">
              <h1>{titles[route]}</h1>
              <span className="count">{shown.length}</span>
              <div className="end">
                <BotPicker value={filter} onChange={setFilter} allLabel="全部助手" />
              </div>
            </div>
          )}
          {bot &&
            !history &&
            cards
              .filter((c) => c.request && !c.origin && isActive(c))
              .slice(-1)
              .map((c) => (
                <div className="sent" key={c.id}>
                  <span>{c.request.length > 170 ? c.request.slice(0, 160) + '…' : c.request}</span>
                </div>
              ))}
          {shown.length ? (
            <>
              {bot && !history && hasMissingEngine(state, bot) && <EngineOnboarding bot={bot} inline />}
              <CardList cards={shown} />
            </>
          ) : bot && !history ? (
            <QuietSession
              bot={bot}
              past={past}
              onContinue={(card) => {
                setContinuing(card)
                document.querySelector('.dock textarea')?.focus()
              }}
            />
          ) : (
            <Empty>{history ? '暂无历史记录' : '这里还没有事项'}</Empty>
          )}
        </div>
      </div>
      {bot && (
        <div className="dock">
          <div className="column">
            {continuing && (
              <div className="replyContext row">
                <Reply />
                <span>{continuing.title}</span>
                <button className="icon" aria-label="取消接着聊" onClick={() => setContinuing(null)}>
                  <X />
                </button>
              </div>
            )}
            {bot.paused ? (
              <p className="sub">已停用，历史记录仍保留。需要继续时，告诉 {botMap.assistant?.name || 'chef'} 恢复「{bot.name}」。</p>
            ) : (
              <Composer
                continuation={continuing?.id}
                fixed={bot.id}
                onSent={() => {
                  setContinuing(null)
                  setFilter('')
                  setHistory(false)
                  document.querySelector('.scroll')?.scrollTo(0, 0)
                }}
              />
            )}
          </div>
        </div>
      )}
    </>
  )
}
