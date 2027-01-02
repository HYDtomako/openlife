import { useState } from 'react'
import { LoaderCircle, Pencil, Plus, Trash2 } from 'lucide-react'
import { relative, useApp } from './ui'

export const ENGINE_LABELS = {
  codex: 'Codex',
  claude: 'Claude Code',
  antigravity: 'Antigravity',
}

export const EFFORT_LABELS = {
  '': '自动',
  low: '低',
  medium: '中',
  high: '高',
}

export const ENGINE_CHECK_KEYS = ['antigravity', 'codex', 'claude', 'gh']

export function getInstalled(state) {
  return state?.installed || state?.engines || {}
}

export const HOURS = Array.from({ length: 24 }, (_, h) => ({
  value: h,
  label: String(h).padStart(2, '0') + ':00',
}))

export const CHECKIN_CADENCES = [
  { value: '2d', label: '每 2 天（推荐）' },
  { value: 'daily', label: '每天' },
  { value: 'weekly', label: '每周' },
  { value: 'off', label: '关闭周期复盘' },
]

export function formatTokens(n) {
  const num = Number(n || 0)
  if (num >= 1000000) return (num / 1000000).toFixed(2).replace(/\.00$/, '') + 'M'
  if (num >= 1000) return (num / 1000).toFixed(1).replace(/\.0$/, '') + 'K'
  return String(num)
}

export function formatResetTime(iso, expired = false) {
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
export function pacingRemainingPct(resetAt, windowMinutes) {
  if (!resetAt || !windowMinutes) return null
  const resetMs = new Date(resetAt).getTime()
  if (Number.isNaN(resetMs)) return null
  const leftMs = resetMs - Date.now()
  const totalMs = windowMinutes * 60000
  if (leftMs <= 0 || leftMs >= totalMs) return null
  return Math.round((leftMs / totalMs) * 100)
}

export function Switch({ checked, disabled, onChange, label }) {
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

export function MemoryList({ scope, botId, items = [] }) {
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
export function normalizePluginList(list) {
  return [...new Set((Array.isArray(list) ? list : []).map((x) => String(x || '').trim()).filter(Boolean))].sort()
}

export function guessIcon(name = '', role = '') {
  const hay = `${name || ''} ${role || ''}`.trim()
  if (hay) {
    for (const [key, re] of BOT_ICON_PREVIEW_RULES) {
      if (re.test(hay)) return key
    }
  }
  return 'sparkles'
}
