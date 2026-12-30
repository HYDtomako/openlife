import { useEffect, useId, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowLeft,
  ArrowUpRight,
  BarChart3,
  Blocks,
  Bot,
  CheckCircle2,
  ChevronRight,
  Cpu,
  ExternalLink,
  FileText,
  FolderOpen,
  Github,
  KeyRound,
  LoaderCircle,
  Mail,
  PauseCircle,
  Pencil,
  PlayCircle,
  Plus,
  Puzzle,
  RefreshCw,
  RotateCcw,
  ScrollText,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Target,
  Terminal,
  Trash2,
  Zap,
} from 'lucide-react'
import { Avatar, icons, iconLabels, useApp, clock, dateText, relative, token } from './ui'

const ENGINE_LABELS = {
  codex: 'Codex',
  claude: 'Claude Code',
  antigravity: 'Antigravity',
}

const EFFORT_LABELS = {
  '': '自动',
  low: '低',
  medium: '中',
  high: '高',
}

const ENGINE_CHECK_KEYS = ['antigravity', 'codex', 'claude', 'gh']

function getInstalled(state) {
  return state?.installed || state?.engines || {}
}

const HOURS = Array.from({ length: 24 }, (_, h) => ({
  value: h,
  label: String(h).padStart(2, '0') + ':00',
}))

const CHECKIN_CADENCES = [
  { value: '2d', label: '每 2 天（推荐）' },
  { value: 'daily', label: '每天' },
  { value: 'weekly', label: '每周' },
  { value: 'off', label: '关闭周期复盘' },
]

function formatTokens(n) {
  const num = Number(n || 0)
  if (num >= 1000000) return (num / 1000000).toFixed(2).replace(/\.00$/, '') + 'M'
  if (num >= 1000) return (num / 1000).toFixed(1).replace(/\.0$/, '') + 'K'
  return String(num)
}

function formatResetTime(iso, expired = false) {
  if (expired) return '已重置'
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const now = new Date()
  const sameDay =
    d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  const hhmm = d.toLocaleTimeString('zh-CN', { hourCycle: 'h23', hour: '2-digit', minute: '2-digit' })
  if (sameDay) return '今天 ' + hhmm + ' 重置'
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hhmm} 重置`
}

// Compute where the remaining quota would sit if consumed evenly across the window (Life pacing tick).
function pacingRemainingPct(resetAt, windowMinutes) {
  if (!resetAt || !windowMinutes) return null
  const resetMs = new Date(resetAt).getTime()
  if (Number.isNaN(resetMs)) return null
  const leftMs = resetMs - Date.now()
  const totalMs = windowMinutes * 60000
  if (leftMs <= 0 || leftMs >= totalMs) return null
  return Math.round((leftMs / totalMs) * 100)
}

function Switch({ checked, disabled, onChange, label }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={'sSwitch ' + (checked ? 'on' : '')}
      onClick={() => onChange(!checked)}
    />
  )
}

function MemoryList({ scope, botId, items = [] }) {
  const { act, botMap, toast } = useApp()
  const [editing, setEditing] = useState(null)
  const [adding, setAdding] = useState(false)
  const [draftTopic, setDraftTopic] = useState('')
  const [draftText, setDraftText] = useState('')
  const [busy, setBusy] = useState(false)

  const target = scope === 'bot' ? { scope: 'bot', botId } : { scope: 'shared' }

  function startAdd() {
    setEditing(null)
    setAdding(true)
    setDraftTopic('')
    setDraftText('')
  }

  function startEdit(item) {
    setAdding(false)
    setEditing(item.topic)
    setDraftTopic(item.topic || '')
    setDraftText(item.text || '')
  }

  function cancel() {
    setEditing(null)
    setAdding(false)
    setDraftTopic('')
    setDraftText('')
  }

  async function saveMemory() {
    const topic = draftTopic.trim()
    const text = draftText.trim()
    if (!topic || !text) return toast('请填写记忆主题和内容')
    setBusy(true)
    const ok = await act('memory', { op: 'upsert', ...target, topic, text })
    if (ok && editing && editing.trim().toLowerCase() !== topic.toLowerCase()) {
      await act('memory', { op: 'remove', ...target, topic: editing })
    }
    setBusy(false)
    if (ok) {
      toast(editing ? '已更新记忆「' + topic + '」' : '已添加记忆「' + topic + '」')
      cancel()
    }
  }

  async function removeItem(topic) {
    if (busy) return
    setBusy(true)
    const ok = await act('memory', { op: 'remove', ...target, topic })
    setBusy(false)
    if (ok) {
      if (editing === topic) cancel()
      toast('已删除记忆「' + topic + '」')
    }
  }

  function renderForm(submitLabel) {
    return (
      <div className="memForm">
        <input
          type="text"
          className="sInput"
          value={draftTopic}
          maxLength={60}
          placeholder="主题，例如：作息偏好、工作习惯"
          onChange={(e) => setDraftTopic(e.target.value)}
        />
        <textarea
          className="sTextarea"
          rows={2}
          maxLength={900}
          value={draftText}
          placeholder="记录希望助手记住的具体内容…"
          onChange={(e) => setDraftText(e.target.value)}
        />
        <div className="memFormActions">
          <button type="button" className="sBtn subtle" disabled={busy} onClick={cancel}>
            取消
          </button>
          <button
            type="button"
            className="sBtn primary"
            disabled={busy || !draftTopic.trim() || !draftText.trim()}
            onClick={saveMemory}
          >
            {busy && <LoaderCircle size={13} className="spin" />}
            {submitLabel}
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="memList">
      {items.length === 0 && !adding && (
        <div className="memEmpty">
          <span>日常聊天会自动积累，不需要你手动填</span>
          <button type="button" className="sBtn subtle" disabled={busy} onClick={startAdd}>
            <Plus size={13} />
            手动补充
          </button>
        </div>
      )}

      {items.map((item) => {
        if (editing === item.topic) {
          return (
            <div key={item.topic} className="memItem editing">
              {renderForm('保存')}
            </div>
          )
        }
        const sourceLabel =
          item.sourceName || (item.sourceBot ? botMap[item.sourceBot]?.name || item.sourceBot : '手动补充')
        const ts = typeof item.updatedAt === 'number' ? item.updatedAt : Date.parse(item.updatedAt)
        const timeLabel = Number.isFinite(ts) && ts > 0 ? relative(ts) : ''
        return (
          <div key={item.topic} className="memItem">
            <div className="memHead">
              <strong className="memTopic">{item.topic}</strong>
              <div className="memActions">
                <button
                  type="button"
                  className="memIconBtn"
                  title="编辑"
                  aria-label={'编辑 ' + item.topic}
                  disabled={busy}
                  onClick={() => startEdit(item)}
                >
                  <Pencil size={13} />
                </button>
                <button
                  type="button"
                  className="memIconBtn danger"
                  title="删除"
                  aria-label={'删除 ' + item.topic}
                  disabled={busy}
                  onClick={() => removeItem(item.topic)}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
            <div className="memText">{item.text}</div>
            <div className="memMeta">
              来源：{sourceLabel}
              {timeLabel ? ' · ' + timeLabel : ''}
            </div>
          </div>
        )
      })}

      {adding && <div className="memItem editing">{renderForm('保存')}</div>}

      {items.length > 0 && !adding && (
        <div className="memFoot">
          <button type="button" className="sBtn subtle" disabled={busy} onClick={startAdd}>
            <Plus size={13} />
            手动补充
          </button>
        </div>
      )}
    </div>
  )
}

const BOT_ICON_PREVIEW_RULES = [
  ['code', /coding|code|dev|program|git|pr|bug|代码|编程|开发|工程|仓库|技术|程序员|脚本|架构/i],
  ['health', /health|sleep|diet|fitness|workout|sport|medical|健康|睡眠|饮食|健身|运动|体重|医疗|作息/i],
  ['mail', /mail|email|gmail|inbox|outlook|letter|邮件|邮箱|收件|发信/i],
  ['news', /news|brief|digest|rss|report|新闻|简报|早报|晚报|资讯|热点|日报|动态|推送/i],
  ['wallet', /wallet|money|cost|finance|budget|pay|subscri|expense|订阅|开销|财务|预算|支出|记账|费用|消费|账本|账单|省钱/i],
  ['book', /study|learn|read|book|exam|course|review|note|学习|复习|阅读|读书|考试|课程|笔记|知识|论文|备考|英语/i],
  ['calendar', /calendar|schedule|plan|todo|remind|日程|日历|计划|安排|提醒|待办|行程|会议/i],
  ['leaf', /chef|life|home|garden|plant|总助|管家|统筹|生活|日常|厨房|植/i],
  ['music', /music|audio|song|podcast|音乐|音频|播客|歌单|声音/i],
  ['cloud', /cloud|weather|sync|server|deploy|云|天气|同步|服务器|部署|运维/i],
  ['compass', /travel|trip|guide|explore|research|search|旅行|出行|攻略|探索|调研|搜索|导航/i],
  ['coffee', /coffee|chat|casual|relax|咖啡|闲聊|陪伴|随笔|摸鱼/i],
]
function normalizePluginList(list) {
  return [...new Set((Array.isArray(list) ? list : []).map((x) => String(x || '').trim()).filter(Boolean))].sort()
}

function guessIcon(name = '', role = '') {
  const hay = `${name || ''} ${role || ''}`.trim()
  if (hay) {
    for (const [key, re] of BOT_ICON_PREVIEW_RULES) {
      if (re.test(hay)) return key
    }
  }
  return 'sparkles'
}

function BotEditor({ bot, creating = false, onBack, embedded = true }) {
  const { act, state, toast } = useApp()
  const installed = getInstalled(state)
  const defaultEngine =
    bot?.engine ||
    (installed.antigravity ? 'antigravity' : installed.codex ? 'codex' : installed.claude ? 'claude' : 'codex')

  const [icon, setIcon] = useState(bot?.icon || 'sparkles')
  const [iconTouched, setIconTouched] = useState(!creating)
  const [name, setName] = useState(bot?.name || '')
  const [role, setRole] = useState(bot?.role || '')
  const [engine, setEngine] = useState(defaultEngine)
  const [model, setModel] = useState(bot?.model || '')
  const [effort, setEffort] = useState(bot?.effort || '')
  const [coderEffort, setCoderEffort] = useState(bot?.coderEffort || '')
  const [canDevelop, setCanDevelop] = useState(Boolean(bot?.canDevelop))
  const [projectPath, setProjectPath] = useState(bot?.projectPath || '')
  const [allowedPlugins] = useState(() => normalizePluginList(bot?.allowedPlugins))
  const [inheritEngineTools, setInheritEngineTools] = useState(!!bot?.inheritEngineTools)
  const [github, setGithub] = useState(!!bot?.github)
  const [gmail, setGmail] = useState(!!bot?.gmail)
  const [notion, setNotion] = useState(!!bot?.notion)
  const [proactive, setProactive] = useState(bot ? bot.proactive !== false : true)
  const [checkinCadence, setCheckinCadence] = useState(bot?.checkinCadence || '2d')
  const [saving, setSaving] = useState(false)
  const [resettingDev, setResettingDev] = useState(false)
  const [modelCatalog, setModelCatalog] = useState({ engine: '', models: [], source: '', error: '' })
  const [modelsLoading, setModelsLoading] = useState(false)
  const [modelError, setModelError] = useState('')
  const modelListId = useId()
  const modelFetchSeq = useRef(0)

  const botMemories = bot?.id ? state.memory?.bots?.[bot.id] || [] : []
  const globalCoderEffort = ['low', 'medium', 'high'].includes(state.settings?.coderEffort)
    ? state.settings.coderEffort
    : 'medium'
  const globalInheritEngineTools = state.settings?.inheritEngineTools === true

  async function fetchEngineModels(targetEngine, refresh = false) {
    if (!targetEngine || token === 'preview') return
    const seq = ++modelFetchSeq.current
    setModelsLoading(true)
    try {
      const url = `/api/models?engine=${encodeURIComponent(targetEngine)}${refresh ? '&refresh=1' : ''}`
      const res = await fetch(url, {
        method: 'GET',
        headers: { 'X-OpenLife': token },
      })
      const raw = await res.json().catch(() => ({}))
      if (seq !== modelFetchSeq.current) return
      if (!res.ok) {
        setModelCatalog({
          engine: targetEngine,
          models: [],
          source: 'unavailable',
          error: raw?.error || '未能获取模型列表',
        })
        return
      }
      const models = Array.isArray(raw?.models) ? raw.models : []
      const source = raw?.source || (models.length ? 'live' : 'unavailable')
      setModelCatalog({
        engine: targetEngine,
        models,
        source,
        error: raw?.error || '',
      })
    } catch (err) {
      if (seq !== modelFetchSeq.current) return
      setModelCatalog({
        engine: targetEngine,
        models: [],
        source: 'unavailable',
        error: err?.message || '未能在线读取模型列表',
      })
    } finally {
      if (seq === modelFetchSeq.current) setModelsLoading(false)
    }
  }

  useEffect(() => {
    void fetchEngineModels(engine, false)
  }, [engine])

  useEffect(() => {
    if (creating && !iconTouched) {
      setIcon(guessIcon(name, role))
    }
  }, [creating, iconTouched, name, role])

  const dirty = creating
    ? Boolean(name.trim() || role.trim())
    : icon !== (bot.icon || 'sparkles') ||
      name !== (bot.name || '') ||
      role !== (bot.role || '') ||
      engine !== (bot.engine || 'codex') ||
      model !== (bot.model || '') ||
      effort !== (bot.effort || '') ||
      coderEffort !== (bot.coderEffort || '') ||
      canDevelop !== Boolean(bot.canDevelop) ||
      projectPath.trim() !== String(bot.projectPath || '').trim() ||
      inheritEngineTools !== !!bot.inheritEngineTools ||
      github !== !!bot.github ||
      gmail !== !!bot.gmail ||
      notion !== !!bot.notion ||
      proactive !== (bot.proactive !== false) ||
      checkinCadence !== (bot.checkinCadence || '2d')

  async function handleResetDevWorkspace() {
    if (!bot?.id || resettingDev) return
    if (!window.confirm('确认重置该助手的开发草稿区？草稿区内未提交的临时修改会被清空。')) return
    setResettingDev(true)
    const ok = await act('resetDevWorkspace', { botId: bot.id })
    setResettingDev(false)
    if (ok) toast('已重置开发草稿区')
  }

  function switchEngine(nextEngine) {
    if (nextEngine === engine) return
    setEngine(nextEngine)
    setModel(!creating && bot?.engine === nextEngine ? bot.model || '' : '')
    setModelError('')
  }

  async function save(e) {
    e?.preventDefault()
    if (!name.trim() || !role.trim()) return toast('请填写助手名称和职责')
    setSaving(true)
    setModelError('')
    let saveErr = ''
    let saveWarn = ''
    const result = await act(
      'bot',
      {
        ...(bot?.id ? { id: bot.id } : {}),
        icon,
        name: name.trim(),
        role: role.trim(),
        engine,
        model: model.trim(),
        effort,
        coderEffort,
        canDevelop,
        projectPath: projectPath.trim(),
        allowedPlugins: normalizePluginList(allowedPlugins),
        inheritEngineTools,
        github,
        gmail,
        notion,
        proactive,
        checkinCadence,
      },
      {
        silent: true,
        onError: (err) => {
          saveErr = err?.message || '保存失败'
        },
        onWarning: (w) => {
          saveWarn = w
        },
      },
    )
    setSaving(false)
    if (!result && saveErr) {
      if (/模型|model|不支持/i.test(saveErr)) {
        setModelError(saveErr)
      } else {
        toast(saveErr)
      }
      return
    }
    if (result) {
      if (result.model !== undefined && result.model !== model) {
        setModel(result.model || '')
      }
      if (saveWarn) {
        toast(saveWarn)
      } else {
        toast(creating ? '已创建助手「' + name.trim() + '」' : '已保存 ' + name.trim())
      }
      if (creating || !embedded) onBack?.()
    }
  }

  const catalogModels = modelCatalog.engine === engine ? modelCatalog.models : []
  const modelStatusHint = modelsLoading
    ? '正在获取可用模型…'
    : modelCatalog.engine === engine && modelCatalog.source === 'live' && catalogModels.length > 0
      ? `已获取 ${catalogModels.length} 个可用模型`
      : modelCatalog.engine === engine && modelCatalog.source === 'preset' && catalogModels.length > 0
        ? `常用预设（${catalogModels.length} 个）`
        : '暂未能在线读取，可手填'

  async function togglePause() {
    if (!bot?.id || bot.id === 'assistant') return
    const nextPaused = !bot.paused
    const res = await act('toggleBot', { id: bot.id, paused: nextPaused })
    if (res) {
      toast(nextPaused ? '已停用 ' + bot.name : '已恢复 ' + bot.name)
      onBack?.()
    }
  }

  return (
    <form className={embedded ? 'settingsPane' : ''} onSubmit={save}>
      {embedded && (
        <div className="sBackBar">
          <button type="button" className="sBackBtn" onClick={onBack}>
            <ArrowLeft size={16} />
            返回助手团队
          </button>
          <div className="sRowEnd">
            {dirty && !creating && (
              <span className="sGroupHint" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <i className="sDirtyDot" /> 未保存
              </span>
            )}
            <button type="submit" className="sBtn primary" disabled={!dirty || saving}>
              {saving && <LoaderCircle size={13} className="spin" />}
              {creating ? '创建助手' : '保存更改'}
            </button>
          </div>
        </div>
      )}

      {embedded && (
        <div className="sBotHero">
          <Avatar bot={{ icon }} size={44} />
          <div>
            <h1>{creating ? name.trim() || '新建助手' : name || bot.name}</h1>
            <p>
              {ENGINE_LABELS[engine] || engine}
              {model ? ' · ' + model : ' · 自动推荐模型'}
            </p>
          </div>
        </div>
      )}

      <div className="sGroup">
        <div className="sGroupBar">
          <span className="sGroupTitle">身份与职责</span>
        </div>
        <div className="sCard">
          <div className="sField">
            <span className="sFieldLabel">图标</span>
            <div className="sAvatarPicker">
              <div className="sAvatarStrip">
                {Object.keys(icons).map((key) => (
                  <button
                    type="button"
                    key={key}
                    className={'sAvatarChoice ' + (key === icon ? 'on' : '')}
                    onClick={() => {
                      setIconTouched(true)
                      setIcon(key)
                    }}
                    title={iconLabels[key] || key}
                    aria-label={'头像 ' + (iconLabels[key] || key)}
                  >
                    <Avatar bot={{ icon: key }} size={34} />
                  </button>
                ))}
              </div>
              {creating && iconTouched && (
                <div>
                  <button
                    type="button"
                    className="sBtn subtle"
                    onClick={() => {
                      setIconTouched(false)
                      setIcon(guessIcon(name, role))
                    }}
                  >
                    恢复自动匹配
                  </button>
                </div>
              )}
            </div>
          </div>
          <div className="sField">
            <label className="sFieldLabel" htmlFor="bot-name">
              助手名称
            </label>
            <input
              id="bot-name"
              className="sInput"
              value={name}
              maxLength={20}
              required
              placeholder="例如：代码搭档、英语陪练、阅读助手"
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="sField">
            <label className="sFieldLabel" htmlFor="bot-role">
              职责与分工
            </label>
            <textarea
              id="bot-role"
              className="sTextarea"
              rows={3}
              maxLength={2400}
              required
              placeholder="描述这位助手主要帮你处理什么事情、回答风格和边界…"
              value={role}
              onChange={(e) => setRole(e.target.value)}
            />
          </div>
        </div>
      </div>

      <div className="sGroup">
        <div className="sGroupBar">
          <span className="sGroupTitle">工作能力</span>
        </div>
        <div className="sCard">
          <div className="sRow">
            <div className="sRowMain">
              <div className="sRowTitle">开发助手</div>
              <div className="sRowDesc">负责建页面、改功能与项目开发，其他助手遇到开发需求会自动转交给它</div>
            </div>
            <Switch checked={canDevelop} onChange={setCanDevelop} label="开发助手" />
          </div>
          {canDevelop && (
            <div className="sField">
              <label className="sFieldLabel" htmlFor="bot-project-path">
                绑定本地项目目录（可选）
              </label>
              <input
                id="bot-project-path"
                className="sInput"
                value={projectPath}
                maxLength={400}
                placeholder="例如：D:\pi-agent（留空则用于维护 OpenLife 扩展与页面）"
                onChange={(e) => setProjectPath(e.target.value)}
              />
            </div>
          )}
          <div className="sRow">
            <div className="sRowMain">
              <div className="sRowTitle">主动跟进</div>
              <div className="sRowDesc">有新进展或到期约定时静默复查，有发现才出卡</div>
            </div>
            <div className="sRowEnd">
              {proactive && (
                <select
                  id="bot-checkin-cadence"
                  className="sSelect"
                  style={{ width: 'auto', minWidth: 112, padding: '5px 8px', fontSize: 12.5, borderRadius: 8 }}
                  aria-label="后台周期复盘"
                  value={checkinCadence}
                  onChange={(e) => setCheckinCadence(e.target.value)}
                >
                  {CHECKIN_CADENCES.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              )}
              <Switch checked={proactive} onChange={setProactive} label="主动跟进" />
            </div>
          </div>
          <div className="sRow">
            <div className="sRowMain">
              <div className="sRowTitle">GitHub</div>
              <div className="sRowDesc">
                {state.connectors?.github?.connected
                  ? '查询已连仓库，并提交议题/评论/PR 审批提案'
                  : '尚未在「数据连接」中连接 GitHub'}
              </div>
            </div>
            <Switch checked={github} onChange={setGithub} label="GitHub 权限" />
          </div>
          <div className="sRow">
            <div className="sRowMain">
              <div className="sRowTitle">Gmail</div>
              <div className="sRowDesc">
                {state.connectors?.gmail?.connected
                  ? '搜索与阅读邮件，并提交发送/回复审批提案'
                  : '尚未在「数据连接」中连接 Gmail'}
              </div>
            </div>
            <Switch checked={gmail} onChange={setGmail} label="Gmail 权限" />
          </div>
          <div className="sRow">
            <div className="sRowMain">
              <div className="sRowTitle">Notion</div>
              <div className="sRowDesc">
                {state.connectors?.notion?.connected
                  ? '搜索与阅读页面/数据库，并提交写入审批提案'
                  : '尚未在「数据连接」中连接 Notion'}
              </div>
            </div>
            <Switch checked={notion} onChange={setNotion} label="Notion 权限" />
          </div>
        </div>
      </div>

      <div className="sGroup">
        <div className="sGroupBar">
          <span className="sGroupTitle">推理引擎</span>
        </div>
        <div className="sCard">
          <div className="sRow">
            <div className="sRowMain">
              <div className="sRowTitle">底层引擎</div>
              <div className="sRowDesc">默认使用推荐模型，切换后近期摘要自动接续</div>
            </div>
            <div className="sSegment" role="radiogroup" aria-label="引擎">
              {['codex', 'claude', 'antigravity'].map((key) => (
                <button
                  key={key}
                  type="button"
                  className={engine === key ? 'on' : ''}
                  onClick={() => switchEngine(key)}
                >
                  {ENGINE_LABELS[key]}
                </button>
              ))}
            </div>
          </div>

          <div className="sField">
            <div className="sFieldHead">
              <label className="sFieldLabel" htmlFor="bot-model">
                指定模型
              </label>
              <div className="sModelHeadTools">
                <span
                  className={
                    'sGroupHint sModelStatus ' +
                    (modelsLoading
                      ? 'loading'
                      : modelCatalog.engine === engine && modelCatalog.source === 'live' && catalogModels.length > 0
                        ? 'live'
                        : '')
                  }
                  title={modelCatalog.error || modelStatusHint}
                >
                  {modelStatusHint}
                </span>
                <button
                  type="button"
                  className="sBtn subtle sModelRefresh"
                  disabled={modelsLoading}
                  onClick={() => fetchEngineModels(engine, true)}
                >
                  <RefreshCw size={12} className={modelsLoading ? 'spin' : ''} />
                  刷新列表
                </button>
              </div>
            </div>
            <input
              id="bot-model"
              className={'sInput' + (modelError ? ' error' : '')}
              list={modelListId}
              value={model}
              maxLength={120}
              aria-invalid={modelError ? 'true' : undefined}
              placeholder="选择下方可用模型或手动输入自定义模型 ID，留空则使用引擎默认"
              onChange={(e) => {
                setModel(e.target.value)
                if (modelError) setModelError('')
              }}
            />
            {catalogModels.length > 0 && (
              <datalist id={modelListId}>
                {catalogModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName && m.displayName !== m.id ? `${m.displayName} (${m.id})` : m.id}
                  </option>
                ))}
              </datalist>
            )}
            <div className="sModelChips" role="group" aria-label="快速选择模型">
              <button
                type="button"
                className={'sModelChip' + (!model.trim() ? ' on' : '')}
                onClick={() => {
                  setModel('')
                  if (modelError) setModelError('')
                }}
              >
                引擎默认
              </button>
              {catalogModels.map((m) => {
                const selected =
                  model.trim() === m.id || (Boolean(m.displayName) && model.trim() === m.displayName)
                return (
                  <button
                    key={m.id}
                    type="button"
                    className={'sModelChip' + (selected ? ' on' : '')}
                    title={m.displayName && m.displayName !== m.id ? `${m.displayName} (${m.id})` : m.id}
                    onClick={() => {
                      setModel(m.id)
                      if (modelError) setModelError('')
                    }}
                  >
                    <span>{m.displayName || m.id}</span>
                    {m.isDefault && <em className="sModelChipBadge">默认</em>}
                  </button>
                )
              })}
            </div>
            {modelError && (
              <div className="sFieldError" role="alert">
                <AlertCircle size={14} />
                <span>{modelError}</span>
              </div>
            )}
          </div>

          {!installed[engine] && (
            <div className="sWarnBanner">
              本机尚未检测到 {ENGINE_LABELS[engine]} CLI，安装并登录后在「本机与恢复」点击重新检测引擎即可连通。
            </div>
          )}
        </div>
      </div>

      <details className="sGroup sAdvanced">
        <summary className="sAdvancedSummary">
          <span>高级选项</span>
          <span className="sGroupHint">思考强度、宿主连接复用{!creating && canDevelop && bot?.hasDevWorkspace ? '、草稿区' : ''}</span>
        </summary>
        <div className="sCard">
          <div className="sRow">
            <div className="sRowMain">
              <div className="sRowTitle">日常思考强度</div>
              <div className="sRowDesc">自动模式下日常对话用均衡强度，后台复盘自动用低强度省配额</div>
            </div>
            <div className="sSegment" role="radiogroup" aria-label="日常思考强度">
              {[
                { value: '', label: '自动' },
                { value: 'low', label: '低' },
                { value: 'medium', label: '中' },
                { value: 'high', label: '高' },
              ].map((opt) => (
                <button
                  key={opt.value || 'auto'}
                  type="button"
                  role="radio"
                  aria-checked={effort === opt.value}
                  className={effort === opt.value ? 'on' : ''}
                  onClick={() => setEffort(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {(canDevelop || bot?.id === 'assistant') && (
            <div className="sRow">
              <div className="sRowMain">
                <div className="sRowTitle">开发思考强度</div>
                <div className="sRowDesc">
                  改代码或建页面时的思考深度（未指定时默认「{EFFORT_LABELS[globalCoderEffort] || '中'}」）
                </div>
              </div>
              <div className="sSegment" role="radiogroup" aria-label="源码开发思考强度">
                {[
                  { value: '', label: '默认（均衡）' },
                  { value: 'low', label: '低' },
                  { value: 'medium', label: '中' },
                  { value: 'high', label: '高' },
                ].map((opt) => (
                  <button
                    key={opt.value || 'global'}
                    type="button"
                    role="radio"
                    aria-checked={coderEffort === opt.value}
                    className={coderEffort === opt.value ? 'on' : ''}
                    onClick={() => setCoderEffort(opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="sRow">
            <div className="sRowMain">
              <div className="sRowTitle">
                借用宿主已登录外部连接
                {globalInheritEngineTools && <span className="sMetaTag">全局已开启</span>}
              </div>
              <div className="sRowDesc">
                仅在需要复用 Codex / Claude 中已登录账号（如 Gmail）时开启，系统仍会自动屏蔽浏览器、桌面操控等重型插件
              </div>
            </div>
            <Switch
              checked={inheritEngineTools}
              onChange={setInheritEngineTools}
              label="借用宿主已登录外部连接"
            />
          </div>

          {!creating && canDevelop && bot?.hasDevWorkspace && (
            <div className="sRow">
              <div className="sRowMain">
                <div className="sRowTitle">开发草稿区</div>
                <div className="sRowDesc">当前已保留一个独立草稿区；如不再需要未提交的临时修改可手动重置</div>
              </div>
              <button
                type="button"
                className="sBtn subtle sDevResetBtn"
                disabled={resettingDev}
                onClick={handleResetDevWorkspace}
              >
                {resettingDev ? <LoaderCircle size={12} className="spin" /> : <RotateCcw size={12} />}
                重置草稿区
              </button>
            </div>
          )}
        </div>
      </details>

      {!creating && bot?.id && (
        <div className="sGroup">
          <div className="sGroupBar">
            <span className="sGroupTitle">长期记忆</span>
            <span className="sGroupHint">
              仅 {bot.name} 可见{botMemories.length > 0 ? ' · ' + botMemories.length + ' 条' : ''}
            </span>
          </div>
          <div className="sCard">
            <MemoryList scope="bot" botId={bot.id} items={botMemories} />
          </div>
        </div>
      )}

      {!creating && bot?.id && bot.id !== 'assistant' && embedded && (
        <div className="sGroup">
          <div className="sGroupBar">
            <span className="sGroupTitle">状态管理</span>
          </div>
          <div className="sCard">
            <div className="sRow">
              <div className="sRowMain">
                <div className="sRowTitle">{bot.paused ? '恢复此助手' : '停用此助手'}</div>
                <div className="sRowDesc">
                  {bot.paused
                    ? '恢复后将重新出现在会话列表并继续日程任务'
                    : '暂停任务与日程，历史卡片和个人资料完整保留'}
                </div>
              </div>
              <button
                type="button"
                className={bot.paused ? 'sBtn primary' : 'sBtn danger'}
                onClick={togglePause}
              >
                {bot.paused ? <PlayCircle size={14} /> : <PauseCircle size={14} />}
                {bot.paused ? '恢复' : '停用'}
              </button>
            </div>
          </div>
        </div>
      )}

      {!embedded && (
        <div className="sRowEnd" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
          <button type="button" className="sBtn subtle" onClick={onBack}>
            取消
          </button>
          <button type="submit" className="sBtn primary" disabled={!dirty || saving}>
            {creating ? '创建助手' : '保存更改'}
          </button>
        </div>
      )}
    </form>
  )
}

export function BotForm({ bot, close }) {
  return <BotEditor key={bot?.id || 'new'} bot={bot} creating={!bot?.id} onBack={close} embedded={false} />
}

const HELPER_API_PRESETS = [
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { id: 'ollama', label: '本地 Ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen3:8b' },
  { id: 'custom', label: '自定义', baseUrl: '', model: '' },
]

function detectHelperPreset(baseUrl) {
  const url = String(baseUrl || '').trim().toLowerCase()
  if (url.includes('api.deepseek.com')) return 'deepseek'
  if (url.includes('127.0.0.1:11434') || url.includes('localhost:11434')) return 'ollama'
  return 'custom'
}

function isLocalHelperUrl(baseUrl) {
  const url = String(baseUrl || '').trim().toLowerCase()
  return /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/.test(url)
}

function HelperApiSection() {
  const { state, act, toast } = useApp()
  const saved = state.settings?.helperApi || { enabled: false, baseUrl: '', model: '', hasApiKey: false }

  const [enabled, setEnabled] = useState(Boolean(saved.enabled))
  const [baseUrl, setBaseUrl] = useState(saved.baseUrl || '')
  const [model, setModel] = useState(saved.model || '')
  const [apiKey, setApiKey] = useState('')
  const [preset, setPreset] = useState(() => detectHelperPreset(saved.baseUrl))
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [clearingKey, setClearingKey] = useState(false)
  const [testResult, setTestResult] = useState(null)
  const baseUrlInputRef = useRef(null)
  const lastSavedRef = useRef({
    enabled: Boolean(saved.enabled),
    baseUrl: saved.baseUrl || '',
    model: saved.model || '',
  })

  useEffect(() => {
    const prev = lastSavedRef.current
    const changed =
      prev.enabled !== Boolean(saved.enabled) ||
      prev.baseUrl !== (saved.baseUrl || '') ||
      prev.model !== (saved.model || '')
    if (changed) {
      setEnabled(Boolean(saved.enabled))
      setBaseUrl(saved.baseUrl || '')
      setModel(saved.model || '')
      setPreset(detectHelperPreset(saved.baseUrl))
      lastSavedRef.current = {
        enabled: Boolean(saved.enabled),
        baseUrl: saved.baseUrl || '',
        model: saved.model || '',
      }
    }
  }, [saved.enabled, saved.baseUrl, saved.model])

  const hasApiKey = Boolean(saved.hasApiKey)
  const localUrl = isLocalHelperUrl(baseUrl)
  const dirty =
    enabled !== Boolean(saved.enabled) ||
    baseUrl.trim() !== (saved.baseUrl || '') ||
    model.trim() !== (saved.model || '') ||
    apiKey.trim().length > 0

  function applyPreset(item) {
    setPreset(item.id)
    setTestResult(null)
    if (item.id === 'custom') {
      baseUrlInputRef.current?.focus()
      return
    }
    setBaseUrl(item.baseUrl)
    setModel(item.model)
  }

  async function handleToggle(next) {
    setEnabled(next)
    setTestResult(null)
    if (!next) {
      setSaving(true)
      const ok = await act('settings', {
        helperApi: {
          enabled: false,
          baseUrl: baseUrl.trim(),
          model: model.trim(),
        },
      })
      setSaving(false)
      if (ok) toast('已关闭轻量辅助 API')
      else setEnabled(true)
      return
    }
    if (saved.baseUrl && saved.model && (hasApiKey || isLocalHelperUrl(saved.baseUrl)) && !dirty) {
      setSaving(true)
      const ok = await act('settings', {
        helperApi: {
          enabled: true,
          baseUrl: saved.baseUrl,
          model: saved.model,
        },
      })
      setSaving(false)
      if (ok) toast('已开启轻量辅助 API')
      else setEnabled(false)
    }
  }

  async function saveHelperConfig(e) {
    e?.preventDefault()
    if (enabled && (!baseUrl.trim() || !model.trim())) {
      return toast('启用辅助 API 前请填写 Base URL 和模型 ID')
    }
    setSaving(true)
    const payload = {
      enabled,
      baseUrl: baseUrl.trim(),
      model: model.trim(),
      ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
    }
    const ok = await act('settings', { helperApi: payload })
    setSaving(false)
    if (ok) {
      setApiKey('')
      setTestResult(null)
      toast('已保存轻量辅助 API 配置')
    }
  }

  async function clearStoredKey() {
    if (clearingKey) return
    setClearingKey(true)
    const ok = await act('settings', {
      helperApi: {
        enabled,
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        clearApiKey: true,
      },
    })
    setClearingKey(false)
    if (ok) {
      setApiKey('')
      setTestResult(null)
      toast('已清除本机保存的辅助 API 密钥')
    }
  }

  async function runConnectionTest() {
    if (testing) return
    if (!baseUrl.trim() || !model.trim()) {
      setTestResult({ ok: false, error: '请先填写 Base URL 和模型 ID' })
      return
    }
    setTesting(true)
    setTestResult(null)
    let errText = ''
    const res = await act(
      'testHelperApi',
      {
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      },
      {
        silent: true,
        onError: (err) => {
          errText = err?.message || '连接测试失败'
        },
      },
    )
    setTesting(false)
    if (res && typeof res === 'object') {
      setTestResult(res)
    } else {
      setTestResult({ ok: false, error: errText || '连接测试失败' })
    }
  }

  const showConfigFields = enabled || Boolean(saved.baseUrl || saved.model || hasApiKey)

  return (
    <div className="sGroup">
      <div className="sGroupBar">
        <span className="sGroupTitle">轻量辅助 API（可选）</span>
        <span className="sGroupHint">OpenAI 兼容接口 · 密钥仅存本机</span>
      </div>
      <form className="sCard" onSubmit={saveHelperConfig}>
        <div className="sRow">
          <span className={'sIconBox ' + (saved.enabled ? 'blue' : '')}>
            <Zap size={17} />
          </span>
          <div className="sRowMain">
            <div className="sRowTitle">
              启用轻量辅助 API
              {saved.enabled ? <span className="sPill ok">已启用</span> : <span className="sPill off">未启用</span>}
            </div>
            <div className="sRowDesc">
              用于后台工具日志人话翻译与极速分诊（不影响本机 CLI 订阅，不填也可正常使用）
            </div>
          </div>
          <Switch
            checked={enabled}
            disabled={saving}
            onChange={handleToggle}
            label="启用轻量辅助 API"
          />
        </div>

        {showConfigFields && (
          <div className="sSubBlock sHelperForm">
            <div className="sFieldHead">
              <span className="sFieldLabel">快捷预设</span>
              <div className="sPresetRow" role="group" aria-label="快捷预设">
                {HELPER_API_PRESETS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={'sPresetBtn' + (preset === item.id ? ' on' : '')}
                    onClick={() => applyPreset(item)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="sHelperGrid">
              <div className="sHelperField">
                <label className="sFieldLabel" htmlFor="helper-api-base-url">
                  Base URL
                </label>
                <input
                  ref={baseUrlInputRef}
                  id="helper-api-base-url"
                  className="sInput"
                  value={baseUrl}
                  maxLength={240}
                  placeholder="https://api.deepseek.com/v1"
                  onChange={(e) => {
                    const next = e.target.value
                    setBaseUrl(next)
                    setPreset(detectHelperPreset(next))
                    setTestResult(null)
                  }}
                />
              </div>
              <div className="sHelperField">
                <label className="sFieldLabel" htmlFor="helper-api-model">
                  模型 ID
                </label>
                <input
                  id="helper-api-model"
                  className="sInput"
                  value={model}
                  maxLength={120}
                  placeholder="deepseek-chat 或 qwen3:8b"
                  onChange={(e) => {
                    setModel(e.target.value)
                    setTestResult(null)
                  }}
                />
              </div>
            </div>

            <div className="sHelperField">
              <div className="sFieldHead">
                <label className="sFieldLabel" htmlFor="helper-api-key">
                  API Key
                </label>
                {hasApiKey && (
                  <span className="sGroupHint">已安全保存在本机 secrets.json</span>
                )}
              </div>
              <div className="sConnRow">
                <input
                  id="helper-api-key"
                  className="sInput"
                  type="password"
                  autoComplete="new-password"
                  value={apiKey}
                  maxLength={300}
                  placeholder={
                    hasApiKey
                      ? '已安全保存在本机（留空保持不变）'
                      : localUrl
                        ? '本地 Ollama 通常无需填写 API Key'
                        : '输入 API Key（不会写入对话或数据库）'
                  }
                  onChange={(e) => {
                    setApiKey(e.target.value)
                    setTestResult(null)
                  }}
                />
                {hasApiKey && (
                  <button
                    type="button"
                    className="sBtn danger"
                    disabled={clearingKey || saving}
                    onClick={clearStoredKey}
                  >
                    {clearingKey && <LoaderCircle size={12} className="spin" />}
                    清除密钥
                  </button>
                )}
              </div>
            </div>

            <div className="sHelperActions">
              <div className="sHelperTestStatus" aria-live="polite">
                {testResult &&
                  (testResult.ok ? (
                    <span className="sTestResult ok">
                      <CheckCircle2 size={14} />
                      已连通 · {typeof testResult.latencyMs === 'number' ? `${testResult.latencyMs}ms` : '正常'}
                      {testResult.model ? ` · ${testResult.model}` : ''}
                    </span>
                  ) : (
                    <span className="sTestResult error">
                      <AlertCircle size={14} />
                      {testResult.error || '连接失败，请检查地址、模型与密钥'}
                    </span>
                  ))}
              </div>
              <div className="sRowEnd">
                <button
                  type="button"
                  className="sBtn"
                  disabled={testing || saving || !baseUrl.trim() || !model.trim()}
                  onClick={runConnectionTest}
                >
                  {testing && <LoaderCircle size={13} className="spin" />}
                  {testing ? '测试中…' : '测试连接'}
                </button>
                <button
                  type="submit"
                  className="sBtn primary"
                  disabled={saving || !dirty}
                >
                  {saving && <LoaderCircle size={13} className="spin" />}
                  保存配置
                </button>
              </div>
            </div>
          </div>
        )}
      </form>
    </div>
  )
}

function GeneralPane() {
  const { state, act, toast } = useApp()
  const [toggling, setToggling] = useState('')
  const [notifPerm, setNotifPerm] = useState(() =>
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported',
  )

  const sharedMemories = state.memory?.shared || []
  const quietStart = Number.isInteger(state.settings.quietStart) ? state.settings.quietStart : 2
  const quietEnd = Number.isInteger(state.settings.quietEnd) ? state.settings.quietEnd : 8
  const allowSelfEdit = state.settings?.allowSelfEdit !== false
  const autoStepDown = state.settings?.autoStepDown !== false
  const inheritEngineTools = state.settings?.inheritEngineTools === true
  const coderEffort = ['low', 'medium', 'high'].includes(state.settings?.coderEffort)
    ? state.settings.coderEffort
    : 'medium'

  async function saveSettings(key, patch, message) {
    setToggling(key)
    const ok = await act('settings', {
      shared: state.settings.shared || '',
      notify: !!state.settings.notify,
      proactive: state.settings.proactive !== false,
      quietStart,
      quietEnd,
      allowSelfEdit,
      autoStepDown,
      inheritEngineTools,
      coderEffort,
      ...patch,
    })
    setToggling('')
    if (ok && message) toast(message)
  }

  async function requestBrowserNotify() {
    if (typeof Notification === 'undefined') return
    try {
      const next = await Notification.requestPermission()
      setNotifPerm(next)
      if (next === 'granted') toast('已开启浏览器后台完成提醒')
      else if (next === 'denied') toast('浏览器已拒绝通知权限，可在站点设置中重新允许')
    } catch {}
  }

  async function togglePref(key, value) {
    const labels = {
      notify: value ? '已开启系统通知' : '已关闭系统通知',
      proactive: value ? '已开启主动跟进' : '已关闭主动跟进',
      allowSelfEdit: value ? '已开启工作台自进化能力' : '已关闭工作台自进化能力',
      autoStepDown: value ? '已开启配额自动阶梯降级' : '已关闭配额自动阶梯降级',
    }
    if (key === 'notify' && value && notifPerm === 'default') {
      void requestBrowserNotify()
    }
    return saveSettings(key, { [key]: value }, labels[key])
  }

  function saveCoderEffort(nextEffort) {
    if (nextEffort === coderEffort) return
    return saveSettings(
      'coderEffort',
      { coderEffort: nextEffort },
      `源码开发思考强度已设为「${EFFORT_LABELS[nextEffort] || nextEffort}」`,
    )
  }

  function saveQuiet(nextStart, nextEnd) {
    const fmt = (h) => String(h).padStart(2, '0') + ':00'
    return saveSettings(
      'quiet',
      { quietStart: nextStart, quietEnd: nextEnd },
      `免打扰时段已更新为 ${fmt(nextStart)} – ${fmt(nextEnd)}`,
    )
  }

  return (
    <div className="settingsPane">
      <div className="settingsPaneHead">
        <div>
          <h1>通用与偏好</h1>
          <p className="settingsPaneSub">管理所有助手共享的背景偏好，以及系统提醒与自进化设置。</p>
        </div>
      </div>

      <div className="sGroup">
        <div className="sGroupBar">
          <span className="sGroupTitle">共享记忆</span>
          <span className="sGroupHint">
            所有助手可见{sharedMemories.length > 0 ? ' · ' + sharedMemories.length + ' 条' : ''}
          </span>
        </div>
        <div className="sCard">
          <MemoryList scope="shared" items={sharedMemories} />
        </div>
      </div>

      <div className="sGroup">
        <div className="sGroupBar">
          <span className="sGroupTitle">通知与主动跟进</span>
        </div>
        <div className="sCard">
          <div className="sRow">
            <div className="sRowMain">
              <div className="sRowTitle">
                系统通知
                {!!state.settings.notify && notifPerm === 'granted' && (
                  <span className="sPill ok">浏览器已授权</span>
                )}
              </div>
              <div className="sRowDesc">
                {notifPerm === 'denied'
                  ? '页面处于后台时卡片完成会推送提醒（当前浏览器已拦截通知，可在地址栏站点设置中允许）'
                  : '待审批事项、卡片完成、任务异常或关注仓库有新 PR 时推送提醒'}
              </div>
            </div>
            <div className="sRowEnd">
              {!!state.settings.notify && notifPerm === 'default' && (
                <button type="button" className="sBtn subtle" onClick={requestBrowserNotify}>
                  允许浏览器提醒
                </button>
              )}
              <Switch
                checked={!!state.settings.notify}
                disabled={toggling === 'notify'}
                onChange={(v) => togglePref('notify', v)}
                label="系统通知"
              />
            </div>
          </div>
          <div className="sRow">
            <div className="sRowMain">
              <div className="sRowTitle">允许助手主动跟进</div>
              <div className="sRowDesc">在非免打扰时段按进展与约定自动复查；关闭后定时任务仍照常执行</div>
            </div>
            <Switch
              checked={state.settings.proactive !== false}
              disabled={toggling === 'proactive'}
              onChange={(v) => togglePref('proactive', v)}
              label="允许助手主动跟进"
            />
          </div>
          <div className="sRow">
            <div className="sRowMain">
              <div className="sRowTitle">免打扰时段</div>
              <div className="sRowDesc">此时段内暂停主动跟进与非紧急提醒，定时任务不受影响</div>
            </div>
            <div className="sRowEnd sQuietRange">
              <select
                className="sSelect sHourSelect"
                aria-label="免打扰开始时间"
                value={quietStart}
                disabled={toggling === 'quiet'}
                onChange={(e) => saveQuiet(Number(e.target.value), quietEnd)}
              >
                {HOURS.map((h) => (
                  <option key={h.value} value={h.value}>
                    {h.label}
                  </option>
                ))}
              </select>
              <span className="sQuietSep">至</span>
              <select
                className="sSelect sHourSelect"
                aria-label="免打扰结束时间"
                value={quietEnd}
                disabled={toggling === 'quiet'}
                onChange={(e) => saveQuiet(quietStart, Number(e.target.value))}
              >
                {HOURS.map((h) => (
                  <option key={h.value} value={h.value}>
                    {h.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      </div>

      <div className="sGroup">
        <div className="sGroupBar">
          <span className="sGroupTitle">工作台能力</span>
        </div>
        <div className="sCard">
          <div className="sRow">
            <div className="sRowMain">
              <div className="sRowTitle">允许助手修改工作台源码（自进化）</div>
              <div className="sRowDesc">
                默认开启；关闭后助手仅负责对话、记忆、日历与提醒，不再修改工作台界面或源码
              </div>
            </div>
            <Switch
              checked={allowSelfEdit}
              disabled={toggling === 'allowSelfEdit'}
              onChange={(v) => togglePref('allowSelfEdit', v)}
              label="允许助手修改工作台源码（自进化）"
            />
          </div>
          {allowSelfEdit && (
            <div className="sRow">
              <div className="sRowMain">
                <div className="sRowTitle">源码开发思考强度</div>
                <div className="sRowDesc">
                  工作台自进化（编写源码与沙箱验证）默认使用均衡思考强度；日常对话与后台任务保持轻量快速
                </div>
              </div>
              <div className="sSegment" role="radiogroup" aria-label="源码开发思考强度">
                {[
                  { value: 'low', label: '低' },
                  { value: 'medium', label: '中' },
                  { value: 'high', label: '高' },
                ].map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={coderEffort === opt.value}
                    disabled={toggling === 'coderEffort'}
                    className={coderEffort === opt.value ? 'on' : ''}
                    onClick={() => saveCoderEffort(opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="sRow">
            <div className="sRowMain">
              <div className="sRowTitle">配额自动阶梯降级（85% / 95%）</div>
              <div className="sRowDesc">
                5 小时或 7 天账号配额用量达到 85% / 95% 时，自动降低思考强度并按需切至更轻模型，防止常驻卡片和后台任务撞配额墙
              </div>
            </div>
            <Switch
              checked={autoStepDown}
              disabled={toggling === 'autoStepDown'}
              onChange={(v) => togglePref('autoStepDown', v)}
              label="配额自动阶梯降级（85% / 95%）"
            />
          </div>
        </div>
      </div>

      <HelperApiSection />

      <p className="sFootNote">所有记录和数据库均保存在本机，仅在发起任务或自动复查时向对应引擎发送相关上下文。</p>
    </div>
  )
}

function AssistantsPane({ selectedId, onSelect }) {
  const { state, act, toast, go } = useApp()
  const activeBots = state.bots.filter((b) => !b.paused)
  const pausedBots = state.bots.filter((b) => b.paused)

  if (selectedId === '__new__') {
    return <BotEditor key="new" creating onBack={() => onSelect(null)} embedded />
  }

  const selected = selectedId ? state.bots.find((b) => b.id === selectedId) : null
  if (selected) {
    return <BotEditor key={selected.id} bot={selected} onBack={() => onSelect(null)} embedded />
  }

  return (
    <div className="settingsPane">
      <div className="settingsPaneHead">
        <div>
          <h1>助手团队</h1>
          <p className="settingsPaneSub">点选任意助手调整职责、引擎与权限，或直接新建专属助手。</p>
        </div>
        <button type="button" className="sBtn primary" onClick={() => onSelect('__new__')}>
          <Plus size={14} />
          新建助手
        </button>
      </div>

      <div className="sGroup">
        <div className="sGroupBar">
          <span className="sGroupTitle">活跃助手</span>
          <span className="sGroupHint">{activeBots.length} 位</span>
        </div>
        <div className="sCard">
          {activeBots.map((b) => (
            <button key={b.id} type="button" className="sRow" onClick={() => onSelect(b.id)}>
              <Avatar bot={b} size={34} />
              <div className="sRowMain">
                <div className="sRowTitle">
                  {b.name}
                  {b.canDevelop && <span className="sMetaTag">开发</span>}
                  {b.proactive === false && <span className="sMetaTag">静默</span>}
                </div>
                <div className="sRowDesc single">{b.role}</div>
              </div>
              <div className="sRowEnd">
                <span className="sMetaTag">
                  {ENGINE_LABELS[b.engine] || b.engine}
                  {b.model ? ' · ' + b.model : ''}
                </span>
                {(b.github || b.gmail || b.notion) && (
                  <span className="sGroupHint" title="已授权的数据连接">
                    {[b.github && 'GitHub', b.gmail && 'Gmail', b.notion && 'Notion'].filter(Boolean).join(' · ')}
                  </span>
                )}
                <ChevronRight size={16} className="sRowChevron" />
              </div>
            </button>
          ))}
        </div>
      </div>

      {pausedBots.length > 0 && (
        <details className="sPausedToggle">
          <summary>
            <ChevronRight size={14} /> 已停用的助手（{pausedBots.length}）
          </summary>
          <div className="sCard" style={{ marginTop: 6 }}>
            {pausedBots.map((b) => (
              <div key={b.id} className="sRow">
                <Avatar bot={b} size={30} />
                <div className="sRowMain">
                  <div className="sRowTitle">{b.name}</div>
                  <div className="sRowDesc">已暂停任务与日程，历史资料保留</div>
                </div>
                <div className="sRowEnd">
                  <button type="button" className="sBtn subtle" onClick={() => go('bot/' + b.id)}>
                    查看历史
                  </button>
                  <button
                    type="button"
                    className="sBtn"
                    onClick={async () => {
                      if (await act('toggleBot', { id: b.id, paused: false })) toast('已恢复 ' + b.name)
                    }}
                  >
                    恢复
                  </button>
                </div>
              </div>
            ))}
          </div>
        </details>
      )}

      <p className="sFootNote">除了点右上角手动新建，你也可以随时在会话里对 {state.bots.find((b) => b.id === 'assistant')?.name || 'chef'} 说“帮我招个新搭档”，由它代拟职责。</p>
    </div>
  )
}

function QuotaBarRow({ title, tag, remaining, resetAt, windowMinutes, expired }) {
  const tone = remaining <= 15 ? 'low' : remaining <= 40 ? 'warn' : 'ok'
  const tick = expired ? null : pacingRemainingPct(resetAt, windowMinutes)
  return (
    <div className="sQuotaRow">
      <div className="sQuotaHead">
        <div className="sRowTitle">
          {title}
          {tag && <span className="sMetaTag">{tag}</span>}
        </div>
        <div className="sRowEnd">
          {(resetAt || expired) && <span className="sGroupHint">{formatResetTime(resetAt, expired)}</span>}
          <span className="sQuotaPct">剩余 {remaining}%</span>
        </div>
      </div>
      <div className="sBarTrack">
        <div className={'sBarFill ' + tone} style={{ width: remaining + '%' }} />
        {tick !== null && (
          <div
            className="sBarTick"
            style={{ left: tick + '%' }}
            title={`按时间进度参考线（约 ${tick}%）`}
          />
        )}
      </div>
    </div>
  )
}

function UsagePane() {
  const { state, act, toast } = useApp()
  const [refreshing, setRefreshing] = useState(false)
  const installed = getInstalled(state)

  const agyQuota = state.agy?.quota || { items: [], fetchedAt: 0, error: '' }
  const codexQuota = state.agy?.codexQuota || { items: [], plan: '', updatedAt: 0 }
  const usage = state.usage || {
    today: { turns: 0, total: 0, input: 0, output: 0 },
    week: { turns: 0, total: 0, input: 0, output: 0 },
    byBot: [],
    byEngine: [],
  }
  const botMap = Object.fromEntries(state.bots.map((b) => [b.id, b]))
  const maxBotTotal = Math.max(1, ...usage.byBot.map((b) => b.total || b.turns || 0))

  async function refreshQuota() {
    setRefreshing(true)
    await act('refreshAgyUsage', {})
    setRefreshing(false)
    toast('已刷新账号额度')
  }

  return (
    <div className="settingsPane">
      <div className="settingsPaneHead">
        <div>
          <h1>用量与额度</h1>
          <p className="settingsPaneSub">
            汇总 Codex、Antigravity 与 Claude Code 的账号剩余配额与本地消耗（进度条上的竖线为周期时间参考线）。
          </p>
        </div>
        {installed.antigravity && (
          <button type="button" className="sBtn" disabled={refreshing} onClick={refreshQuota}>
            <RefreshCw size={13} className={refreshing ? 'spin' : ''} />
            刷新额度
          </button>
        )}
      </div>

      <div className="sStatsGrid">
        <div className="sStatCard">
          <div className="sStatLabel">今日对话轮次</div>
          <div className="sStatValue">{usage.today.turns}</div>
          <div className="sStatSub">三引擎合计</div>
        </div>
        <div className="sStatCard">
          <div className="sStatLabel">今日消耗 Token</div>
          <div className="sStatValue">{formatTokens(usage.today.total)}</div>
          <div className="sStatSub">
            输入 {formatTokens(usage.today.input)} · 输出 {formatTokens(usage.today.output)}
          </div>
        </div>
        <div className="sStatCard">
          <div className="sStatLabel">近 7 天累计 Token</div>
          <div className="sStatValue">{formatTokens(usage.week.total)}</div>
          <div className="sStatSub">共 {usage.week.turns} 轮调用</div>
        </div>
      </div>

      {installed.codex && (
        <div className="sGroup">
          <div className="sGroupBar">
            <span className="sGroupTitle">
              Codex 账号配额{codexQuota.plan ? ' · ' + codexQuota.plan.toUpperCase() : ''}
            </span>
            <span className="sGroupHint">
              {codexQuota.updatedAt ? '来自本机最近会话 · ' + clock(codexQuota.updatedAt) : '尚无本机记录'}
            </span>
          </div>
          <div className="sCard">
            {codexQuota.items?.length > 0 ? (
              codexQuota.items.map((item) => (
                <QuotaBarRow
                  key={item.key}
                  title="Codex"
                  tag={item.window}
                  remaining={item.remaining}
                  resetAt={item.resetAt}
                  windowMinutes={item.windowMinutes}
                  expired={item.expired}
                />
              ))
            ) : (
              <div className="sRow">
                <div className="sRowMain">
                  <div className="sRowTitle">暂无 Codex 配额记录</div>
                  <div className="sRowDesc">使用 Codex 引擎完成一次对话后，会自动从本机读取 5 小时与每周剩余额度。</div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      <div className="sGroup">
        <div className="sGroupBar">
          <span className="sGroupTitle">Antigravity 账号配额</span>
          <span className="sGroupHint">
            {agyQuota.fetchedAt ? '更新于 ' + clock(agyQuota.fetchedAt) : installed.antigravity ? '等待拉取' : '未安装'}
          </span>
        </div>
        <div className="sCard">
          {!installed.antigravity ? (
            <div className="sRow">
              <span className="sIconBox">
                <Sparkles size={17} />
              </span>
              <div className="sRowMain">
                <div className="sRowTitle">未检测到 Antigravity CLI</div>
                <div className="sRowDesc">安装并登录 agy 后，此处会自动展示实时配额进度条。</div>
              </div>
              <span className="sPill off">未连接</span>
            </div>
          ) : agyQuota.items?.length > 0 ? (
            agyQuota.items.map((item) => {
              const label = /gemini/i.test(item.group)
                ? 'Gemini 系列'
                : /claude|gpt/i.test(item.group)
                  ? 'Claude / GPT 系列'
                  : item.group
              const mins = /5小时/.test(item.window) ? 300 : /每周/.test(item.window) ? 10080 : 0
              return (
                <QuotaBarRow
                  key={item.group + item.metric}
                  title={label}
                  tag={item.window}
                  remaining={item.remaining}
                  resetAt={item.resetAt}
                  windowMinutes={mins}
                />
              )
            })
          ) : (
            <div className="sRow">
              <div className="sRowMain">
                <div className="sRowTitle">{agyQuota.error ? '暂时无法获取配额' : '正在读取账号配额…'}</div>
                <div className="sRowDesc">{agyQuota.error || '点击右上角「刷新额度」立即查询'}</div>
              </div>
            </div>
          )}
        </div>
      </div>

      {installed.claude && (
        <div className="sGroup">
          <div className="sGroupBar">
            <span className="sGroupTitle">Claude Code</span>
            <span className="sGroupHint">按本地会话 Token 计入下方统计</span>
          </div>
          <div className="sCard">
            <div className="sRow">
              <div className="sRowMain">
                <div className="sRowTitle">近 7 天本地消耗</div>
                <div className="sRowDesc">
                  Claude Code 若配置了自定义模型服务商（如第三方 API），无统一订阅百分比，直接按 Token 统计。
                </div>
              </div>
              <span className="sQuotaPct">
                {formatTokens(usage.byEngine?.find((e) => e.engine === 'claude')?.total || 0)}
              </span>
            </div>
          </div>
        </div>
      )}

      <div className="sGroup">
        <div className="sGroupBar">
          <span className="sGroupTitle">各助手近 7 天用量分布</span>
          <span className="sGroupHint">覆盖所有引擎</span>
        </div>
        <div className="sCard">
          {usage.byBot.length > 0 ? (
            usage.byBot.map((row) => {
              const bot = botMap[row.bot]
              const pct = Math.max(6, Math.round(((row.total || row.turns) / maxBotTotal) * 100))
              return (
                <div key={row.bot} className="sRow">
                  <Avatar bot={bot || { icon: 'star' }} size={32} />
                  <div className="sRowMain">
                    <div className="sRowTitle">
                      {bot?.name || row.bot}
                      {bot?.engine && <span className="sMetaTag">{ENGINE_LABELS[bot.engine] || bot.engine}</span>}
                    </div>
                    <div className="sRowDesc">
                      {row.turns} 轮调用 · 输入 {formatTokens(row.input)} / 输出 {formatTokens(row.output)}
                    </div>
                  </div>
                  <div className="sRowEnd">
                    <div className="sUsageMiniTrack">
                      <div className="sUsageMiniFill" style={{ width: pct + '%' }} />
                    </div>
                    <span className="sQuotaPct" style={{ minWidth: 54, textAlign: 'right' }}>
                      {formatTokens(row.total)}
                    </span>
                  </div>
                </div>
              )
            })
          ) : (
            <div className="sRow">
              <div className="sRowMain">
                <div className="sRowTitle">暂无近 7 天用量记录</div>
                <div className="sRowDesc">和任意助手对话或运行定时任务后，这里会自动统计每轮 Token 与消耗排行。</div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function SyncHealthLine({ info }) {
  if (!info || info.status === 'disconnected') return null
  if (info.status === 'failing') {
    return (
      <div className="sConnHealth failing">
        <span>同步异常 · 连续失败 {info.fails || 1} 次</span>
        {info.failingSince > 0 && <span>始于 {dateText(info.failingSince)} {clock(info.failingSince)}</span>}
        <span>{info.lastOk > 0 ? `上次成功 ${dateText(info.lastOk)} ${clock(info.lastOk)}` : '尚未成功同步'}</span>
      </div>
    )
  }
  if (info.lastOk > 0) {
    return (
      <div className="sConnHealth">
        <span>上次成功同步 {dateText(info.lastOk)} {clock(info.lastOk)}</span>
      </div>
    )
  }
  return <div className="sConnHealth"><span>已连接，等待首次同步</span></div>
}

function statusPill(info, labelConnected) {
  if (!info || info.status === 'disconnected') return <span className="sPill off">未连接</span>
  if (info.status === 'failing') return <span className="sPill danger">同步异常</span>
  return <span className="sPill ok">{labelConnected}</span>
}

function ConnectionsPane() {
  const { state, act, toast, go, botMap } = useApp()
  const [ghBusy, setGhBusy] = useState(false)
  const [watchBusy, setWatchBusy] = useState('')
  const [gmailBusy, setGmailBusy] = useState(false)
  const [gmailCredEdit, setGmailCredEdit] = useState(false)
  const [gmailRawJson, setGmailRawJson] = useState('')
  const [gmailClientId, setGmailClientId] = useState('')
  const [gmailClientSecret, setGmailClientSecret] = useState('')
  const [gmailAuthUrl, setGmailAuthUrl] = useState('')
  const [gmailQueryDraft, setGmailQueryDraft] = useState(null)
  const [notionBusy, setNotionBusy] = useState(false)
  const [notionToken, setNotionToken] = useState('')
  const [extBusy, setExtBusy] = useState('')
  const [inheritBusy, setInheritBusy] = useState(false)
  const extensions = state.extensions || []
  const inheritEngineTools = state.settings?.inheritEngineTools === true

  const { github, lastSync, syncError } = state.settings
  const { login } = state
  const ghInfo = state.connectors?.github || { status: github ? 'ready' : 'disconnected' }
  const gmInfo = state.connectors?.gmail || { status: 'disconnected', credentials: { configured: false }, auth: { status: 'idle' } }
  const ntInfo = state.connectors?.notion || { status: 'disconnected' }
  const gmailQueryValue = gmailQueryDraft ?? gmInfo.query ?? ''

  async function toggleWatchAnalyze(w) {
    if (watchBusy) return
    const nextAnalyze = !w.analyze
    setWatchBusy(w.id)
    const result = await act('watch_toggle', { id: w.id, analyze: nextAnalyze })
    setWatchBusy('')
    if (result) toast(nextAnalyze ? '已开启新 PR 自动预审' : '已关闭新 PR 自动预审')
  }

  async function connectGithub() {
    setGhBusy(true)
    const result = await act('connect', {})
    setGhBusy(false)
    if (result?.account) toast('已连接 GitHub @' + result.account)
  }

  async function syncGithub() {
    setGhBusy(true)
    const result = await act('sync', {})
    setGhBusy(false)
    if (result) toast('同步完成，共 ' + result.count + ' 项动态')
  }

  async function saveGmailCredentials() {
    setGmailBusy(true)
    const payload = gmailRawJson.trim()
      ? { rawJson: gmailRawJson.trim() }
      : { clientId: gmailClientId.trim(), clientSecret: gmailClientSecret.trim() }
    const res = await act('gmailSaveCredentials', payload)
    setGmailBusy(false)
    if (res?.configured) {
      setGmailRawJson('')
      setGmailClientId('')
      setGmailClientSecret('')
      setGmailCredEdit(false)
      toast('已保存 Google OAuth 凭据')
    }
  }

  async function startGmailAuth() {
    setGmailBusy(true)
    const res = await act('gmailStartAuth', {})
    setGmailBusy(false)
    if (res?.authUrl) {
      setGmailAuthUrl(res.authUrl)
      window.open(res.authUrl, '_blank', 'noopener,noreferrer')
      toast('已打开 Google 授权页面，完成后返回本页')
    }
  }

  async function syncGmailNow() {
    setGmailBusy(true)
    const res = await act('gmailSync', {})
    setGmailBusy(false)
    if (res) toast('Gmail 同步完成，新增 ' + res.count + ' 封邮件')
  }

  async function saveGmailQuery() {
    setGmailBusy(true)
    const res = await act('gmailWatch', { query: gmailQueryValue })
    setGmailBusy(false)
    if (res) {
      setGmailQueryDraft(null)
      toast('已更新 Gmail 监控筛选条件')
    }
  }

  async function connectNotion() {
    if (!notionToken.trim()) return toast('请输入 Notion Integration Token')
    setNotionBusy(true)
    const res = await act('notionConnect', { token: notionToken.trim() })
    setNotionBusy(false)
    if (res?.workspaceName) {
      setNotionToken('')
      toast('已连接 Notion · ' + res.workspaceName)
    }
  }

  async function syncNotionNow() {
    setNotionBusy(true)
    const res = await act('notionSync', {})
    setNotionBusy(false)
    if (res) toast('Notion 同步完成，更新 ' + res.count + ' 项内容')
  }

  async function syncExtensionNow(ext) {
    if (extBusy) return
    setExtBusy(ext.id)
    const res = await act('extSync', { id: ext.id })
    setExtBusy('')
    if (res) {
      const count = typeof res.count === 'number' ? res.count : null
      toast(
        (ext.title || ext.id) +
          ' 同步完成' +
          (count !== null ? `，更新 ${count} 项内容` : ''),
      )
    }
  }

  return (
    <div className="settingsPane">
      <div className="settingsPaneHead">
        <div>
          <h1>数据连接</h1>
          <p className="settingsPaneSub">
            GitHub、Gmail、Notion、联网搜索与自定义扩展均由 OpenLife 内置连接独立管理；外部宿主 CLI 的第三方 MCP / 插件默认关闭继承以加快启动并节省 Token。
          </p>
        </div>
      </div>

      <div className="sGroup">
        <div className="sGroupBar">
          <span className="sGroupTitle">外部数据源</span>
          <span className="sGroupHint">凭据仅保存在本机 secrets.json</span>
        </div>
        <div className="sCard">
          <div className="sRow">
            <span className="sIconBox github">
              <Github size={18} />
            </span>
            <div className="sRowMain">
              <div className="sRowTitle">
                GitHub
                {statusPill(ghInfo, github ? '@' + github : '已连接')}
              </div>
              <div className="sRowDesc">
                {github
                  ? '每 30 分钟自动同步待审 PR 与议题'
                  : '复用本机 GitHub CLI 账号，支持查询仓库与审批后发布'}
              </div>
              {github && <SyncHealthLine info={ghInfo} />}
            </div>
            <div className="sRowEnd">
              {github ? (
                <>
                  <button type="button" className="sBtn" onClick={syncGithub} disabled={ghBusy}>
                    <RefreshCw size={13} className={ghBusy ? 'spin' : ''} />
                    同步
                  </button>
                  <button type="button" className="sBtn danger" onClick={() => act('disconnect', {})}>
                    断开
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="sBtn primary"
                  onClick={connectGithub}
                  disabled={ghBusy || login.status === 'waiting'}
                >
                  {ghBusy && <LoaderCircle size={13} className="spin" />}
                  {login.status === 'waiting' ? '等待授权' : login.status === 'ready' ? '完成连接' : '连接账号'}
                </button>
              )}
            </div>
          </div>

          {!github && login.status === 'waiting' && (
            <div className="sSubBlock">
              <div className="sCodeBox">
                <div>
                  <div className="sFieldSub">在 GitHub 设备授权页面输入验证码</div>
                  <code>{login.code || '正在获取…'}</code>
                </div>
                {login.code && (
                  <a href="https://github.com/login/device" target="_blank" rel="noreferrer" className="sBtn primary">
                    打开授权页 <ExternalLink size={13} />
                  </a>
                )}
              </div>
            </div>
          )}

          {!github && login.status === 'ready' && (
            <div className="sSubBlock">
              <span className="sFieldSub">授权已完成，请点击右上角「完成连接」绑定账号。</span>
            </div>
          )}

          {((github && (ghInfo.error || syncError)) || (!github && login.status === 'error')) && (
            <div className="sWarnBanner">{github ? (ghInfo.error || syncError) : login.error}</div>
          )}

          {state.watches?.length > 0 && (
            <div className="sSubBlock">
              <div className="sFieldHead">
                <span className="sGroupTitle" style={{ padding: 0 }}>
                  持续关注的仓库（{state.watches.length}）
                </span>
                <span className="sGroupHint">每 5 分钟扫描新 PR</span>
              </div>
              <div className="sFieldSub">
                开启「自动预审新 PR」后，发现新 PR 时会自动读取代码差异并草拟审阅报告与评论审批卡。
              </div>
              {state.watches.map((w) => {
                const ownerBot = state.bots.find((b) => b.id === w.bot)
                const statusText =
                  w.error ||
                  (!ownerBot || ownerBot.paused || !ownerBot.github
                    ? '负责助手已暂停或未授权'
                    : w.checked
                      ? '最近检查 ' + dateText(w.checked) + ' ' + clock(w.checked)
                      : '等待首次检查')
                return (
                  <div key={w.id} className="sWatchRow">
                    <div className="sRowMain">
                      <div className="sRowTitle">
                        {w.repo}
                        <span className="sMetaTag">
                          {ownerBot?.name || w.bot} · {w.analyze ? '自动预审' : '仅通知'}
                        </span>
                      </div>
                      <div className="sRowDesc" style={w.error ? { color: '#b45309' } : undefined}>
                        {statusText}
                      </div>
                    </div>
                    <div className="sRowEnd">
                      <span
                        className="sGroupHint"
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}
                        title="自动读取新 PR 代码差异并草拟审阅报告与评论审批卡"
                      >
                        <span>自动预审新 PR</span>
                        <Switch
                          checked={!!w.analyze}
                          disabled={watchBusy === w.id}
                          onChange={() => toggleWatchAnalyze(w)}
                          label={`自动预审新 PR · ${w.repo}`}
                        />
                      </span>
                      <button type="button" className="sBtn subtle" onClick={() => act('unwatch', { id: w.id })}>
                        停止关注
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          {/* Gmail OAuth */}
          <div className="sRow">
            <span className="sIconBox gmail">
              <Mail size={18} />
            </span>
            <div className="sRowMain">
              <div className="sRowTitle">
                Gmail
                {gmInfo.connected ? (
                  statusPill(gmInfo, gmInfo.email || '已连接')
                ) : inheritEngineTools ? (
                  <span className="sPill info">复用引擎已连</span>
                ) : (
                  statusPill(gmInfo, '已连接')
                )}
              </div>
              <div className="sRowDesc">
                {gmInfo.connected
                  ? '每 10 分钟扫描重要新邮件；发送、回复与草稿均需审批'
                  : inheritEngineTools
                    ? '可直接使用你在 Codex / AGY / Claude 中已登录的 Gmail，免配 Google Cloud'
                    : '使用自建 Google Cloud 桌面端 OAuth 凭据直连 Gmail API'}
              </div>
              {gmInfo.connected && <SyncHealthLine info={gmInfo} />}
            </div>
            <div className="sRowEnd">
              {gmInfo.connected ? (
                <>
                  <button type="button" className="sBtn" onClick={syncGmailNow} disabled={gmailBusy}>
                    <RefreshCw size={13} className={gmailBusy ? 'spin' : ''} />
                    同步
                  </button>
                  <button
                    type="button"
                    className="sBtn danger"
                    onClick={async () => {
                      if (await act('gmailDisconnect', {})) toast('已断开 Gmail 连接')
                    }}
                  >
                    断开
                  </button>
                </>
              ) : gmInfo.credentials?.configured && !gmailCredEdit ? (
                <>
                  <button type="button" className="sBtn subtle" onClick={() => setGmailCredEdit(true)}>
                    <KeyRound size={13} />
                    凭据
                  </button>
                  <button type="button" className="sBtn primary" onClick={startGmailAuth} disabled={gmailBusy}>
                    {gmailBusy && <LoaderCircle size={13} className="spin" />}
                    {gmInfo.auth?.status === 'waiting' ? '重新打开授权' : '授权连接 Gmail'}
                  </button>
                </>
              ) : null}
            </div>
          </div>

          {!gmInfo.connected && (!gmInfo.credentials?.configured || gmailCredEdit) && (
            <div className="sSubBlock">
              <details className="sConnGuide" open={gmailCredEdit ? true : undefined}>
                <summary>
                  {inheritEngineTools
                    ? '高级：改为 OpenLife 独立直连（需自建 Google Cloud OAuth）'
                    : '如何获取 Google Cloud 桌面端 OAuth 凭据？'}
                </summary>
                <ol>
                  <li>打开 Google Cloud Console，启用 <strong>Gmail API</strong>。</li>
                  <li>配置 OAuth 同意屏幕（选择 External / 测试用户添加自己的 Gmail）。</li>
                  <li>在「凭据」中创建 <strong>OAuth 客户端 ID → 桌面应用</strong>，下载 JSON 或复制 Client ID / Secret。</li>
                </ol>
                <div className="sConnForm" style={{ marginTop: 10 }}>
                  <textarea
                    className="sTextarea"
                    rows={2}
                    placeholder="可直接粘贴下载的 OAuth 桌面端 JSON 内容…"
                    value={gmailRawJson}
                    onChange={(e) => setGmailRawJson(e.target.value)}
                  />
                  <div className="sConnRow">
                    <input
                      className="sInput"
                      placeholder="或手动填写 Client ID"
                      value={gmailClientId}
                      onChange={(e) => setGmailClientId(e.target.value)}
                    />
                    <input
                      className="sInput"
                      type="password"
                      placeholder="Client Secret"
                      value={gmailClientSecret}
                      onChange={(e) => setGmailClientSecret(e.target.value)}
                    />
                  </div>
                  <div className="sRowEnd" style={{ justifyContent: 'flex-end' }}>
                    {gmailCredEdit && (
                      <button type="button" className="sBtn subtle" onClick={() => setGmailCredEdit(false)}>
                        取消
                      </button>
                    )}
                    {gmInfo.credentials?.configured && (
                      <button
                        type="button"
                        className="sBtn danger"
                        onClick={async () => {
                          if (await act('gmailClearCredentials', {})) {
                            setGmailCredEdit(false)
                            toast('已清除 Gmail OAuth 凭据')
                          }
                        }}
                      >
                        清除凭据
                      </button>
                    )}
                    <button
                      type="button"
                      className="sBtn primary"
                      disabled={gmailBusy || (!gmailRawJson.trim() && (!gmailClientId.trim() || !gmailClientSecret.trim()))}
                      onClick={saveGmailCredentials}
                    >
                      保存凭据
                    </button>
                  </div>
                </div>
              </details>
            </div>
          )}

          {!gmInfo.connected && gmInfo.credentials?.configured && !gmailCredEdit && (
            <div className="sSubBlock">
              <div className="sFieldSub">
                已配置凭据：{gmInfo.credentials.clientIdHint}
                {gmInfo.auth?.status === 'waiting' && gmailAuthUrl && (
                  <>
                    {' · '}
                    <a href={gmailAuthUrl} target="_blank" rel="noreferrer">
                      再次打开 Google 授权页
                    </a>
                  </>
                )}
              </div>
            </div>
          )}

          {((gmInfo.connected && gmInfo.error) || (!gmInfo.connected && gmInfo.auth?.status === 'error')) && (
            <div className="sWarnBanner">{gmInfo.connected ? gmInfo.error : gmInfo.auth?.error}</div>
          )}

          {gmInfo.connected && (
            <div className="sSubBlock">
              <div className="sRow" style={{ padding: 0 }}>
                <div className="sRowMain">
                  <div className="sRowTitle">后台监控重要新邮件</div>
                  <div className="sRowDesc">自动拉取符合筛选条件的新邮件并生成待查看卡片</div>
                </div>
                <Switch
                  checked={gmInfo.watch !== false}
                  disabled={gmailBusy}
                  onChange={async (v) => {
                    await act('gmailWatch', { watch: v })
                    toast(v ? '已开启 Gmail 后台监控' : '已关闭 Gmail 后台监控')
                  }}
                  label="后台监控重要新邮件"
                />
              </div>
              <div className="sConnRow">
                <input
                  className="sInput"
                  placeholder="默认：in:inbox is:unread (is:important OR category:primary) newer_than:2d"
                  value={gmailQueryValue}
                  onChange={(e) => setGmailQueryDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') saveGmailQuery()
                  }}
                />
                <button
                  type="button"
                  className="sBtn"
                  disabled={gmailBusy || gmailQueryDraft === null}
                  onClick={saveGmailQuery}
                >
                  保存筛选
                </button>
              </div>
            </div>
          )}

          {/* Notion Integration Token */}
          <div className="sRow">
            <span className="sIconBox notion">
              <FileText size={18} />
            </span>
            <div className="sRowMain">
              <div className="sRowTitle">
                Notion
                {statusPill(ntInfo, ntInfo.workspaceName || '已连接')}
              </div>
              <div className="sRowDesc">
                {ntInfo.connected
                  ? `${ntInfo.name || 'Notion Integration'} · 每 15 分钟检查页面更新，写入需审批`
                  : '使用 Notion Internal Integration Token 直连官方 API'}
              </div>
              {ntInfo.connected && <SyncHealthLine info={ntInfo} />}
            </div>
            {ntInfo.connected && (
              <div className="sRowEnd">
                <button type="button" className="sBtn" onClick={syncNotionNow} disabled={notionBusy}>
                  <RefreshCw size={13} className={notionBusy ? 'spin' : ''} />
                  同步
                </button>
                <button
                  type="button"
                  className="sBtn danger"
                  onClick={async () => {
                    if (await act('notionDisconnect', {})) toast('已断开 Notion 连接')
                  }}
                >
                  断开
                </button>
              </div>
            )}
          </div>

          {!ntInfo.connected && (
            <div className="sSubBlock">
              <div className="sConnRow">
                <input
                  className="sInput"
                  type="password"
                  placeholder="输入 Internal Integration Token (ntn_... 或 secret_...)"
                  value={notionToken}
                  onChange={(e) => setNotionToken(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') connectNotion()
                  }}
                />
                <button
                  type="button"
                  className="sBtn primary"
                  disabled={notionBusy || !notionToken.trim()}
                  onClick={connectNotion}
                >
                  {notionBusy && <LoaderCircle size={13} className="spin" />}
                  连接 Notion
                </button>
              </div>
              <div className="sFieldSub">
                连接后，别忘了在需要访问的 Notion 页面右上角「… → Connections」中添加该 Integration。
              </div>
            </div>
          )}

          {ntInfo.connected && ntInfo.error && <div className="sWarnBanner">{ntInfo.error}</div>}

          {ntInfo.connected && (
            <div className="sSubBlock">
              <div className="sRow" style={{ padding: 0 }}>
                <div className="sRowMain">
                  <div className="sRowTitle">后台监控页面更新</div>
                  <div className="sRowDesc">自动发现近期编辑过的授权页面或数据库并生成待查看卡片</div>
                </div>
                <Switch
                  checked={ntInfo.watch !== false}
                  disabled={notionBusy}
                  onChange={async (v) => {
                    await act('notionWatch', { watch: v })
                    toast(v ? '已开启 Notion 后台监控' : '已关闭 Notion 后台监控')
                  }}
                  label="后台监控页面更新"
                />
              </div>
            </div>
          )}
        </div>
      </div>

      {extensions.length > 0 && (
        <div className="sGroup">
          <div className="sGroupBar">
            <span className="sGroupTitle">自定义扩展数据源</span>
            <span className="sGroupHint">{extensions.length} 个已安装扩展 · 凭据独立隔离</span>
          </div>
          <div className="sCard">
            {extensions.map((ext) => {
              const secrets = Array.isArray(ext.secrets) ? ext.secrets : []
              const configuredCount = secrets.filter((s) => s.configured).length
              const missingSecrets = secrets.length > 0 && configuredCount < secrets.length
              const syncInfo = ext.sync || null
              const ownerName = botMap?.[ext.bot]?.name || ext.bot || ''
              const pageTarget =
                typeof ext.route === 'string' && ext.route.trim()
                  ? ext.route.replace(/^\/+/, '')
                  : 'ext/' + ext.id
              const pill = ext.loadError ? (
                <span className="sPill danger">加载异常</span>
              ) : ext.hasSync && syncInfo?.status === 'failing' ? (
                <span className="sPill danger">同步异常</span>
              ) : missingSecrets ? (
                <span className="sPill warn">待配置凭据</span>
              ) : ext.hasSync && syncInfo ? (
                <span className="sPill ok">同步正常</span>
              ) : (
                <span className="sPill ok">已启用</span>
              )
              const descParts = [
                ownerName ? '负责助手 · ' + ownerName : '',
                ext.hasSync
                  ? ext.syncIntervalMinutes
                    ? `每 ${ext.syncIntervalMinutes} 分钟自动同步`
                    : '支持后台同步'
                  : '',
                ext.hasPage ? '含独立页面' : '',
              ].filter(Boolean)
              return (
                <div key={ext.id} className="sExtBlock">
                  <div className="sRow">
                    <span className={'sIconBox ' + (ext.loadError ? '' : 'blue')}>
                      <Puzzle size={17} />
                    </span>
                    <div className="sRowMain">
                      <div className="sRowTitle">
                        {ext.title || ext.id}
                        {pill}
                        {secrets.length > 0 && (
                          <span className="sMetaTag">
                            凭据 {configuredCount}/{secrets.length}
                          </span>
                        )}
                      </div>
                      <div className="sRowDesc">{descParts.join(' · ') || ext.id}</div>
                      {ext.hasSync && syncInfo && <SyncHealthLine info={syncInfo} />}
                    </div>
                    <div className="sRowEnd">
                      {ext.hasSync && (
                        <button
                          type="button"
                          className="sBtn"
                          disabled={extBusy === ext.id || !!ext.loadError}
                          onClick={() => syncExtensionNow(ext)}
                        >
                          <RefreshCw size={13} className={extBusy === ext.id ? 'spin' : ''} />
                          同步
                        </button>
                      )}
                      {ext.hasPage && (
                        <button type="button" className="sBtn subtle" onClick={() => go(pageTarget)}>
                          打开页面
                          <ArrowUpRight size={13} />
                        </button>
                      )}
                    </div>
                  </div>
                  {(ext.loadError || syncInfo?.error) && (
                    <div className="sWarnBanner">{ext.loadError || syncInfo.error}</div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}

      <div className="sGroup">
        <div className="sGroupBar">
          <span className="sGroupTitle">外部 CLI 工具继承</span>
          <span className="sGroupHint">{inheritEngineTools ? '已开启继承（全部助手）' : '默认关闭（启动更快）'}</span>
        </div>
        <div className="sCard">
          <div className="sRow">
            <span className="sIconBox green">
              <ShieldCheck size={18} />
            </span>
            <div className="sRowMain">
              <div className="sRowTitle">继承宿主 CLI 第三方 MCP / 插件</div>
              <div className="sRowDesc">
                {inheritEngineTools
                  ? '已开启：所有助手启动时会额外加载你在本机 Codex / Claude Code / Antigravity 中配置的第三方 MCP 与插件（会增加启动耗时与 Token 消耗）。关闭此项不会影响 OpenLife 内置的 GitHub / Gmail / Notion / 联网搜索连接。'
                  : '默认关闭以加快启动速度并节省 Token。关闭此项不会影响 OpenLife 内置的 GitHub、Gmail、Notion 与联网搜索连接；若仅个别助手需要复用宿主 CLI 第三方 MCP，可在该助手设置中单独开启。'}
              </div>
            </div>
            <Switch
              checked={inheritEngineTools}
              disabled={inheritBusy}
              onChange={async (next) => {
                setInheritBusy(true)
                const ok = await act('settings', { inheritEngineTools: next })
                setInheritBusy(false)
                if (ok) {
                  toast(
                    next
                      ? '已开启继承宿主 CLI 第三方 MCP / 插件（新对话生效）'
                      : '已关闭宿主 CLI 第三方 MCP 继承，OpenLife 内置连接保持可用（新对话生效）',
                  )
                }
              }}
              label="继承宿主 CLI 第三方 MCP / 插件"
            />
          </div>
        </div>
      </div>

      <p className="sFootNote">想持续关注某个仓库的新 PR，在会话里直接告诉助手「关注 owner/repo 的新 PR」即可。</p>
    </div>
  )
}

function SystemPane() {
  const { state, show, act, toast } = useApp()
  const [scanning, setScanning] = useState(false)
  const desktop = typeof window !== 'undefined' ? window.openlifeDesktop : null
  const hasRecovery = Boolean(state.release)
  const installed = getInstalled(state)

  const checks = [
    {
      id: 'antigravity',
      title: 'Antigravity CLI (agy)',
      desc: '驱动 Antigravity CLI 模型与实时账号配额监控',
      ok: !!installed.antigravity,
      Icon: Sparkles,
    },
    {
      id: 'codex',
      title: 'Codex CLI',
      desc: '驱动 Codex 助手与本机 MCP / 工具生态',
      ok: !!installed.codex,
      Icon: Terminal,
    },
    {
      id: 'claude',
      title: 'Claude Code CLI',
      desc: '驱动 Claude Code 助手与独立会话续传',
      ok: !!installed.claude,
      Icon: Terminal,
    },
    {
      id: 'gh',
      title: 'GitHub CLI',
      desc: state.settings.github ? '已绑定 @' + state.settings.github : '用于连接 GitHub 账号与同步 PR/议题',
      ok: !!installed.gh,
      Icon: Github,
    },
  ]

  async function scanEngines() {
    if (scanning) return
    setScanning(true)
    const res = await act('refreshEngines', {})
    setScanning(false)
    if (res) {
      const next = res.installed || {}
      const count = ENGINE_CHECK_KEYS.filter((k) => next[k]).length
      toast(`引擎检测完成：${count}/${ENGINE_CHECK_KEYS.length} 项已就绪`)
    }
  }

  return (
    <div className="settingsPane">
      <div className="settingsPaneHead">
        <div>
          <h1>本机与恢复</h1>
          <p className="settingsPaneSub">查看本机引擎状态，以及版本回滚工具。</p>
        </div>
        <button type="button" className="sBtn" disabled={scanning} onClick={scanEngines}>
          <RefreshCw size={13} className={scanning ? 'spin' : ''} />
          {scanning ? '检测中…' : '重新检测引擎'}
        </button>
      </div>

      <div className="sGroup">
        <div className="sGroupBar">
          <span className="sGroupTitle">运行环境体检</span>
          <span className="sGroupHint">{desktop ? 'OpenLife 桌面客户端' : '本机浏览器模式'}</span>
        </div>
        <div className="sCard">
          {checks.map(({ id, title, desc, ok, Icon }) => (
            <div key={id} className="sRow">
              <span className={'sIconBox ' + (ok ? 'green' : '')}>
                <Icon size={17} />
              </span>
              <div className="sRowMain">
                <div className="sRowTitle">{title}</div>
                <div className="sRowDesc">{desc}</div>
              </div>
              <span className={'sPill ' + (ok ? 'ok' : 'off')}>{ok ? '已就绪' : '未检测到'}</span>
            </div>
          ))}
        </div>
      </div>

      {desktop && (
        <div className="sGroup">
          <div className="sGroupBar">
            <span className="sGroupTitle">本机文件与日志</span>
          </div>
          <div className="sCard">
            <button type="button" className="sRow" onClick={() => desktop.openDataDir()}>
              <span className="sIconBox blue">
                <FolderOpen size={17} />
              </span>
              <div className="sRowMain">
                <div className="sRowTitle">打开数据目录</div>
                <div className="sRowDesc">查看本机数据文件与备份快照</div>
              </div>
              <ChevronRight size={16} className="sRowChevron" />
            </button>
            <button type="button" className="sRow" onClick={() => desktop.openLogs()}>
              <span className="sIconBox">
                <ScrollText size={17} />
              </span>
              <div className="sRowMain">
                <div className="sRowTitle">查看运行日志</div>
                <div className="sRowDesc">排查后台服务与引擎连通问题</div>
              </div>
              <ChevronRight size={16} className="sRowChevron" />
            </button>
          </div>
        </div>
      )}

      <div className="sGroup">
        <div className="sGroupBar">
          <span className="sGroupTitle">历史与恢复</span>
        </div>
        <div className="sCard">
          {hasRecovery ? (
            <>
              {state.release && (
                <button type="button" className="sRow" onClick={() => show('rollback')}>
                  <span className="sIconBox">
                    <RotateCcw size={17} />
                  </span>
                  <div className="sRowMain">
                    <div className="sRowTitle">撤销上次源码改动</div>
                    <div className="sRowDesc">只回退程序源码，个人数据完整保留</div>
                  </div>
                  <div className="sRowEnd">
                    <span className="sMetaTag">{state.release}</span>
                    <ChevronRight size={16} className="sRowChevron" />
                  </div>
                </button>
              )}
            </>
          ) : (
            <div className="sRow">
              <div className="sRowMain">
                <div className="sRowTitle">当前运行在初始版本</div>
                <div className="sRowDesc">当你让助手修改源码后，可在此一键回退到上一版本。</div>
              </div>
              <span className="sPill ok">状态干净</span>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

const VALID_SETTINGS_SECTIONS = ['general', 'assistants', 'usage', 'connections', 'system']

export function Settings({ initialSection } = {}) {
  const { state, go } = useApp()
  const [section, setSection] = useState(() =>
    VALID_SETTINGS_SECTIONS.includes(initialSection) ? initialSection : 'general',
  )
  const [selectedBotId, setSelectedBotId] = useState(null)

  useEffect(() => {
    if (VALID_SETTINGS_SECTIONS.includes(initialSection)) {
      setSection(initialSection)
      if (initialSection !== 'assistants') setSelectedBotId(null)
    }
  }, [initialSection])

  const activeBotCount = state.bots.filter((b) => !b.paused).length
  const activeGoalCount = state.goals.filter((g) => !g.done).length
  const installed = getInstalled(state)
  const readyChecks = ENGINE_CHECK_KEYS.filter((k) => installed[k]).length

  const quotaItems = state.agy?.quota?.items || []
  const minQuota = quotaItems.length ? Math.min(...quotaItems.map((q) => q.remaining)) : null
  const usageBadge = minQuota !== null ? minQuota + '%' : state.usage?.today?.turns ? String(state.usage.today.turns) : ''

  const connectedCount = [
    Boolean(state.connectors?.github?.connected || state.settings.github),
    Boolean(state.connectors?.gmail?.connected || state.settings.gmail?.email),
    Boolean(state.connectors?.notion?.connected || state.settings.notion?.botId),
  ].filter(Boolean).length

  const navItems = [
    { id: 'general', label: '通用与偏好', Icon: SlidersHorizontal },
    { id: 'assistants', label: '助手团队', Icon: Bot, badge: String(activeBotCount) },
    { id: 'usage', label: '用量与额度', Icon: BarChart3, badge: usageBadge },
    { id: 'connections', label: '数据连接', Icon: Blocks, badge: connectedCount ? `${connectedCount}/3` : '' },
    { id: 'system', label: '本机与恢复', Icon: Cpu, badge: `${readyChecks}/${ENGINE_CHECK_KEYS.length}` },
  ]

  return (
    <div className="settingsShell">
      <div className="settingsNav" role="navigation" aria-label="配置分类">
        <div className="settingsNavHead">配置</div>
        {navItems.map(({ id, label, Icon, badge }) => (
          <button
            key={id}
            type="button"
            className={'settingsNavItem ' + (section === id ? 'active' : '')}
            onClick={() => {
              setSection(id)
              if (id !== 'assistants') setSelectedBotId(null)
            }}
          >
            <span className="settingsNavIcon">
              <Icon size={14} />
            </span>
            <span>{label}</span>
            {badge && <span className="settingsNavBadge">{badge}</span>}
          </button>
        ))}

        <div className="settingsNavDivider" />

        <button type="button" className="settingsNavItem" onClick={() => go('goals')}>
          <span className="settingsNavIcon">
            <Target size={14} />
          </span>
          <span>我的目标</span>
          <span className="settingsNavBadge">{activeGoalCount}</span>
          <ArrowUpRight size={13} style={{ color: '#9ca3af' }} />
        </button>

        <div className="settingsNavFoot">
          OpenLife 本地工作台
          <br />
          数据保存在本机，仅按需调用引擎
        </div>
      </div>

      <div className="settingsCanvas">
        {section === 'general' && <GeneralPane />}
        {section === 'assistants' && <AssistantsPane selectedId={selectedBotId} onSelect={setSelectedBotId} />}
        {section === 'usage' && <UsagePane />}
        {section === 'connections' && <ConnectionsPane />}
        {section === 'system' && <SystemPane />}
      </div>
    </div>
  )
}
