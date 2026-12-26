import { useState } from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  BarChart3,
  Blocks,
  Bot,
  ChevronRight,
  Cpu,
  ExternalLink,
  FolderOpen,
  Github,
  LoaderCircle,
  PauseCircle,
  Pencil,
  PlayCircle,
  Plus,
  RefreshCw,
  RotateCcw,
  ScrollText,
  SlidersHorizontal,
  Sparkles,
  Target,
  Terminal,
  Trash2,
} from 'lucide-react'
import { Avatar, icons, useApp, clock, dateText, relative } from './ui'

const ENGINE_LABELS = {
  codex: 'Codex',
  claude: 'Claude Code',
  antigravity: 'Antigravity',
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

function BotEditor({ bot, creating = false, onBack, embedded = true }) {
  const { act, state, toast } = useApp()
  const installed = getInstalled(state)
  const defaultEngine =
    bot?.engine ||
    (installed.antigravity ? 'antigravity' : installed.codex ? 'codex' : installed.claude ? 'claude' : 'codex')

  const [icon, setIcon] = useState(bot?.icon || 'star')
  const [name, setName] = useState(bot?.name || '')
  const [role, setRole] = useState(bot?.role || '')
  const [engine, setEngine] = useState(defaultEngine)
  const [model, setModel] = useState(bot?.model || '')
  const [historyProject, setHistoryProject] = useState(bot?.historyProject || '')
  const [github, setGithub] = useState(!!bot?.github)
  const [proactive, setProactive] = useState(bot ? bot.proactive !== false : true)
  const [checkinCadence, setCheckinCadence] = useState(bot?.checkinCadence || '2d')
  const [saving, setSaving] = useState(false)

  const botMemories = bot?.id ? state.memory?.bots?.[bot.id] || [] : []

  const dirty = creating
    ? Boolean(name.trim() || role.trim())
    : icon !== (bot.icon || 'leaf') ||
      name !== (bot.name || '') ||
      role !== (bot.role || '') ||
      engine !== (bot.engine || 'codex') ||
      model !== (bot.model || '') ||
      historyProject !== (bot.historyProject || '') ||
      github !== !!bot.github ||
      proactive !== (bot.proactive !== false) ||
      checkinCadence !== (bot.checkinCadence || '2d')

  function switchEngine(nextEngine) {
    if (nextEngine === engine) return
    setEngine(nextEngine)
    setModel(!creating && bot?.engine === nextEngine ? bot.model || '' : '')
  }

  async function save(e) {
    e?.preventDefault()
    if (!name.trim() || !role.trim()) return toast('请填写助手名称和职责')
    setSaving(true)
    const result = await act('bot', {
      ...(bot?.id ? { id: bot.id } : {}),
      icon,
      name: name.trim(),
      role: role.trim(),
      engine,
      model: model.trim(),
      historyProject: historyProject.trim(),
      github,
      proactive,
      checkinCadence,
    })
    setSaving(false)
    if (result) {
      toast(creating ? '已创建助手「' + name.trim() + '」' : '已保存 ' + name.trim())
      if (creating || !embedded) onBack?.()
    }
  }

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
            <div className="sAvatarStrip">
              {Object.keys(icons).map((key) => (
                <button
                  type="button"
                  key={key}
                  className={'sAvatarChoice ' + (key === icon ? 'on' : '')}
                  onClick={() => setIcon(key)}
                  aria-label={'头像 ' + key}
                >
                  <Avatar bot={{ icon: key }} size={30} />
                </button>
              ))}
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
          <span className="sGroupTitle">推理引擎</span>
        </div>
        <div className="sCard">
          <div className="sRow">
            <div className="sRowMain">
              <div className="sRowTitle">底层引擎</div>
              <div className="sRowDesc">默认使用该引擎推荐模型，切换后近期摘要自动接续</div>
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
              <span className="sGroupHint">选填 · 留空使用引擎默认模型</span>
            </div>
            <input
              id="bot-model"
              className="sInput"
              value={model}
              maxLength={120}
              placeholder="直接输入该引擎支持的模型名称，留空则自动默认"
              onChange={(e) => setModel(e.target.value)}
            />
          </div>

          {!installed[engine] && (
            <div className="sWarnBanner">
              本机尚未检测到 {ENGINE_LABELS[engine]} CLI，安装并登录后在「本机与恢复」点击重新检测引擎即可连通。
            </div>
          )}
        </div>
      </div>

      <div className="sGroup">
        <div className="sGroupBar">
          <span className="sGroupTitle">能力与数据权限</span>
        </div>
        <div className="sCard">
          <div className="sRow">
            <div className="sRowMain">
              <div className="sRowTitle">允许主动跟进</div>
              <div className="sRowDesc">有新进展或到期约定时自动复查并发出建议</div>
            </div>
            <Switch checked={proactive} onChange={setProactive} label="允许主动跟进" />
          </div>
          {proactive && (
            <div className="sRow">
              <div className="sRowMain">
                <label className="sRowTitle" htmlFor="bot-checkin-cadence">
                  后台周期复盘
                </label>
                <div className="sRowDesc">仅在有新记录或新动态时后台静默复盘，有发现才出卡，不占用日历。</div>
              </div>
              <div className="sRowEnd">
                <select
                  id="bot-checkin-cadence"
                  className="sSelect"
                  style={{ width: 'auto', minWidth: 148, padding: '6px 10px', fontSize: 13, borderRadius: 8 }}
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
              </div>
            </div>
          )}
          <div className="sRow">
            <div className="sRowMain">
              <div className="sRowTitle">GitHub 权限</div>
              <div className="sRowDesc">查询已连仓库，并可提交议题/评论/PR 审批提案</div>
            </div>
            <Switch checked={github} onChange={setGithub} label="GitHub 权限" />
          </div>
        </div>
      </div>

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

      <div className="sGroup">
        <div className="sGroupBar">
          <span className="sGroupTitle">外部会话检索（可选）</span>
          <span className="sGroupHint">
            {state.settings?.obeliskEnabled === false
              ? '已在通用设置中关闭'
              : state.historyStatus?.available === false
                ? '可选组件未就绪'
                : 'Obelisk'}
          </span>
        </div>
        <div className="sCard">
          <div className="sField">
            <div className="sFieldHead">
              <label className="sFieldLabel" htmlFor="bot-history">
                Obelisk 项目目录
              </label>
              <span className="sGroupHint">选填 · 可填多个目录（每行一个或逗号分隔），自动包含子目录</span>
            </div>
            <div className="sInlineRow sInlineTop">
              <textarea
                id="bot-history"
                className="sTextarea sHistoryInput"
                rows={2}
                value={historyProject}
                maxLength={2000}
                placeholder="填写一个或多个项目绝对路径（每行一个或用逗号分隔），自动包含子目录；留空关闭"
                onChange={(e) => setHistoryProject(e.target.value)}
              />
              {bot?.historyProject && state.settings?.obeliskEnabled !== false && state.historyStatus?.available !== false && (
                <button
                  type="button"
                  className="sBtn"
                  disabled={state.historyStatus?.busy}
                  onClick={() => act('refreshHistory', {})}
                >
                  {state.historyStatus?.busy && <LoaderCircle size={13} className="spin" />}
                  {state.historyStatus?.indexed ? '刷新索引' : '建立索引'}
                </button>
              )}
            </div>
            {state.settings?.obeliskEnabled === false && (
              <div className="sFieldSub">
                跨工具历史对话检索当前处于关闭状态（可选功能），在「通用与偏好」开启后此处目录将生效。
              </div>
            )}
            {state.settings?.obeliskEnabled !== false && state.historyStatus?.available === false && (
              <div className="sFieldSub">
                当前环境暂未检测到本地 Obelisk 检索组件（可选功能），不影响助手的正常对话与记忆。
              </div>
            )}
          </div>
        </div>
      </div>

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

function GeneralPane() {
  const { state, act, toast } = useApp()
  const [toggling, setToggling] = useState('')

  const sharedMemories = state.memory?.shared || []
  const quietStart = Number.isInteger(state.settings.quietStart) ? state.settings.quietStart : 2
  const quietEnd = Number.isInteger(state.settings.quietEnd) ? state.settings.quietEnd : 8
  const allowSelfEdit = state.settings?.allowSelfEdit !== false
  const obeliskEnabled = state.settings?.obeliskEnabled !== false
  const obeliskUnavailable = state.historyStatus?.available === false

  async function saveSettings(key, patch, message) {
    setToggling(key)
    const ok = await act('settings', {
      shared: state.settings.shared || '',
      notify: !!state.settings.notify,
      proactive: state.settings.proactive !== false,
      quietStart,
      quietEnd,
      allowSelfEdit,
      obeliskEnabled,
      ...patch,
    })
    setToggling('')
    if (ok && message) toast(message)
  }

  function togglePref(key, value) {
    const labels = {
      notify: value ? '已开启系统通知' : '已关闭系统通知',
      proactive: value ? '已开启主动跟进' : '已关闭主动跟进',
      allowSelfEdit: value ? '已开启工作台自进化能力' : '已关闭工作台自进化能力',
      obeliskEnabled: value ? '已开启跨工具历史对话检索（Obelisk）' : '已关闭跨工具历史对话检索（Obelisk）',
    }
    return saveSettings(key, { [key]: value }, labels[key])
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
          <p className="settingsPaneSub">管理所有助手共享的背景偏好，以及系统提醒、自进化与可选功能。</p>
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
              <div className="sRowTitle">系统通知</div>
              <div className="sRowDesc">待审批事项、任务异常或关注仓库有新 PR 时推送提醒</div>
            </div>
            <Switch
              checked={!!state.settings.notify}
              disabled={toggling === 'notify'}
              onChange={(v) => togglePref('notify', v)}
              label="系统通知"
            />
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
          <span className="sGroupTitle">工作台能力与可选功能</span>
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
          <div className="sRow">
            <div className="sRowMain">
              <div className="sRowTitle">
                跨工具历史对话检索（Obelisk）
                <span className="sMetaTag">可选功能</span>
                {!obeliskEnabled ? (
                  <span className="sPill off">已关闭</span>
                ) : obeliskUnavailable ? (
                  <span className="sPill off">未安装组件</span>
                ) : state.historyStatus?.indexed ? (
                  <span className="sPill ok">索引就绪</span>
                ) : null}
              </div>
              <div className="sRowDesc">
                {!obeliskEnabled
                  ? '可选功能，当前已关闭。开启后可在助手配置中按项目目录检索本机 Codex、Claude Code 与 Antigravity 的历史对话'
                  : obeliskUnavailable
                    ? '可选功能；当前环境暂未检测到本地 Obelisk 检索组件，不影响正常对话与记忆'
                    : '可选功能；开启后可在助手配置中授权项目目录，按关键词检索本机多引擎的历史对话'}
              </div>
            </div>
            <Switch
              checked={obeliskEnabled}
              disabled={toggling === 'obeliskEnabled'}
              onChange={(v) => togglePref('obeliskEnabled', v)}
              label="跨工具历史对话检索（Obelisk）"
            />
          </div>
        </div>
      </div>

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
                  {b.proactive === false && <span className="sMetaTag">静默</span>}
                </div>
                <div className="sRowDesc single">{b.role}</div>
              </div>
              <div className="sRowEnd">
                <span className="sMetaTag">
                  {ENGINE_LABELS[b.engine] || b.engine}
                  {b.model ? ' · ' + b.model : ''}
                </span>
                {b.github && (
                  <span className="sGroupHint" title="已授权：GitHub">
                    GitHub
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

function ConnectionsPane() {
  const { state, act, toast } = useApp()
  const [ghBusy, setGhBusy] = useState(false)
  const [watchBusy, setWatchBusy] = useState('')

  const { github, lastSync, syncError } = state.settings
  const { login } = state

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

  return (
    <div className="settingsPane">
      <div className="settingsPaneHead">
        <div>
          <h1>数据连接</h1>
          <p className="settingsPaneSub">管理 GitHub 账号与仓库关注；其余外部工具由各推理引擎原生继承。</p>
        </div>
      </div>

      <div className="sGroup">
        <div className="sGroupBar">
          <span className="sGroupTitle">代码与协作</span>
        </div>
        <div className="sCard">
          <div className="sRow">
            <span className="sIconBox github">
              <Github size={18} />
            </span>
            <div className="sRowMain">
              <div className="sRowTitle">
                GitHub
                {github ? (
                  <span className="sPill ok">@{github}</span>
                ) : (
                  <span className="sPill off">未连接</span>
                )}
              </div>
              <div className="sRowDesc">
                {github
                  ? lastSync
                    ? '每 30 分钟自动同步 · 最近于 ' + dateText(lastSync) + ' ' + clock(lastSync)
                    : '已绑定本机 GitHub CLI，可立即同步待审 PR 与议题'
                  : '复用本机 GitHub CLI 账号，支持查询仓库与审批后发布'}
              </div>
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

          {((github && syncError) || (!github && login.status === 'error')) && (
            <div className="sWarnBanner">{github ? syncError : login.error}</div>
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
        </div>
      </div>

      <div className="sGroup">
        <div className="sGroupBar">
          <span className="sGroupTitle">原生外部工具与 MCP</span>
          <span className="sGroupHint">自动继承</span>
        </div>
        <div className="sCard">
          <div className="sRow">
            <span className="sIconBox blue">
              <Blocks size={18} />
            </span>
            <div className="sRowMain">
              <div className="sRowTitle">继承本机引擎的 MCP、Skills 与 Apps</div>
              <div className="sRowDesc">
                OpenLife 会自动继承你在 Antigravity、Codex 和 Claude Code 环境中已配置的所有 MCP 服务器、Skills 与 Apps，无需在 OpenLife 内重复配置或代理授权。
              </div>
            </div>
            <span className="sPill info">原生可用</span>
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

export function Settings() {
  const { state, go } = useApp()
  const [section, setSection] = useState('general')
  const [selectedBotId, setSelectedBotId] = useState(null)

  const activeBotCount = state.bots.filter((b) => !b.paused).length
  const activeGoalCount = state.goals.filter((g) => !g.done).length
  const installed = getInstalled(state)
  const readyChecks = ENGINE_CHECK_KEYS.filter((k) => installed[k]).length

  const quotaItems = state.agy?.quota?.items || []
  const minQuota = quotaItems.length ? Math.min(...quotaItems.map((q) => q.remaining)) : null
  const usageBadge = minQuota !== null ? minQuota + '%' : state.usage?.today?.turns ? String(state.usage.today.turns) : ''

  const navItems = [
    { id: 'general', label: '通用与偏好', Icon: SlidersHorizontal },
    { id: 'assistants', label: '助手团队', Icon: Bot, badge: String(activeBotCount) },
    { id: 'usage', label: '用量与额度', Icon: BarChart3, badge: usageBadge },
    { id: 'connections', label: '数据连接', Icon: Blocks, badge: state.settings.github ? '已连' : '' },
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
