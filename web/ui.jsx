import { Photo, encodePhotoFile } from './media'
import { createContext, useContext, useEffect, useRef, useState } from 'react'
import {
  Sprout,
  CodeXml,
  HeartPulse,
  BookOpen,
  Mail,
  Newspaper,
  Wallet,
  Calendar,
  Sparkles,
  Compass,
  Coffee,
  Apple,
  Cloud,
  Music2,
  Star,
  Check,
  X,
  ChevronDown,
  ArrowUp,
  Paperclip,
  FolderOpen,
  FileText,
  LoaderCircle,
} from 'lucide-react'

export const AppContext = createContext()
export const useApp = () => useContext(AppContext)
export const token = document.querySelector('meta[name=openlife]').content
let snapshotTag
export async function request(type, data) {
  const headers = { 'Content-Type': 'application/json', 'X-OpenLife': token }
  if (!type && snapshotTag) headers['If-None-Match'] = snapshotTag
  const res = await fetch('/api', {
    method: type ? 'POST' : 'GET',
    headers,
    body: type ? JSON.stringify({ type, data }) : undefined,
  })
  if (res.status === 304) return
  const value = await res.json()
  if (!res.ok) throw new Error(value.error)
  snapshotTag = res.headers.get('etag')
  return value
}
export const icons = {
  leaf: Sprout,
  code: CodeXml,
  health: HeartPulse,
  book: BookOpen,
  mail: Mail,
  news: Newspaper,
  wallet: Wallet,
  calendar: Calendar,
  sparkles: Sparkles,
  compass: Compass,
  coffee: Coffee,
  apple: Apple,
  cloud: Cloud,
  music: Music2,
  star: Star,
}
export const iconLabels = {
  leaf: '统筹 / 生活',
  code: '代码 / 开发',
  health: '健康 / 运动',
  book: '学习 / 阅读',
  mail: '邮件 / 收件',
  news: '新闻 / 简报',
  wallet: '订阅 / 财务',
  calendar: '日程 / 计划',
  sparkles: '灵感 / 综合',
  compass: '探索 / 调研',
  coffee: '轻松 / 陪伴',
  apple: '饮食 / 营养',
  cloud: '云端 / 运维',
  music: '音乐 / 播客',
  star: '星标',
}
export const isActive = (c) => ['queued', 'running', 'sending'].includes(c.state)
export const isBackgroundReview = (c) =>
  c.trigger === 'review' && !c.review?.manual && ['queued', 'running'].includes(c.state)
export const isVisibleActive = (c) => isActive(c) && !isBackgroundReview(c)
export const isOpen = (c) => ['open', 'error', 'uncertain'].includes(c.state) && !(c.until > Date.now())
export const repeatLabels = {
  once: '仅一次',
  daily: '每天',
  weekly: '每周',
  monthly: '每月',
  interval: '自定义间隔',
}
export function reviewLabel(rule) {
  if (!rule || rule.mode === 'auto') return '按进展自动回顾'
  if (rule.mode === 'off') return '已关闭回顾'
  const when = {
    daily: '每天',
    weekly: '每周' + '日一二三四五六'[rule.weekday],
    monthly: '每月 ' + rule.monthDay + ' 日',
    interval: '从 ' + rule.start + ' 起每 ' + rule.interval + ' 天',
  }
  return when[rule.mode] + ' ' + rule.time
}
import { dayKey } from './agenda'
export { dayKey }
export const clock = (stamp) =>
  new Date(stamp).toLocaleTimeString('zh-CN', { hourCycle: 'h23', hour: '2-digit', minute: '2-digit' })
export const dateText = (stamp) =>
  new Date(stamp)
    .toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' })
    .replace('周', '　周')
export const relative = (stamp) => {
  const d = new Date(stamp)
  if (dayKey(d) !== dayKey()) return d.getMonth() + 1 + '月' + d.getDate() + '日'
  const minutes = Math.floor((Date.now() - stamp) / 60000)
  return minutes < 1 ? '刚刚' : minutes < 60 ? minutes + ' 分钟前' : clock(stamp)
}
export function Avatar({ bot, size = 30 }) {
  const key = typeof bot?.icon === 'string' ? bot.icon.trim() : ''
  const Icon = icons[key]
  if (Icon) {
    return (
      <span className={'avatar ' + key} style={{ width: size, height: size }}>
        <Icon size={Math.round(size * 0.54)} strokeWidth={2} />
      </span>
    )
  }
  return (
    <span className="avatar sparkles" style={{ width: size, height: size }}>
      <Sparkles size={Math.round(size * 0.54)} strokeWidth={2} />
    </span>
  )
}
export function IconButton({ label, children, className = '', ...props }) {
  return (
    <button type="button" className={'icon ' + className} title={label} aria-label={label} {...props}>
      {children}
    </button>
  )
}
export function Empty({ icon: Icon = Check, children }) {
  return (
    <div className="empty">
      <Icon size={30} strokeWidth={1.5} />
      {children}
    </div>
  )
}
export function Modal({ title, children, close, wide = false }) {
  const { notice } = useApp()
  const dialog = useRef(null)
  useEffect(() => {
    const el = dialog.current
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={dialog}
      aria-label={title}
      className={wide ? 'wide' : ''}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div className="modalInner">
        <div className="modalTitle">
          <h2>{title}</h2>
          <IconButton label="关闭" onClick={close}>
            <X />
          </IconButton>
        </div>
        {children}
        {notice && (
          <div className="warn" role="status">
            {notice}
          </div>
        )}
      </div>
    </dialog>
  )
}
export function Menu({ button, children, align = '', label }) {
  const ref = useRef()
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return
    function outside(e) {
      if (!ref.current?.contains(e.target) || e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('pointerdown', outside)
    window.addEventListener('keydown', outside)
    return () => {
      window.removeEventListener('pointerdown', outside)
      window.removeEventListener('keydown', outside)
    }
  }, [open])
  return (
    <div className={'menu ' + align} ref={ref}>
      <button
        type="button"
        title={label}
        aria-label={label}
        aria-expanded={open}
        className={label ? 'icon' : 'ghost'}
        onClick={() => setOpen(!open)}
      >
        {button}
      </button>
      {open && (
        <div className="dropdown" onClick={() => setOpen(false)}>
          {children}
        </div>
      )}
    </div>
  )
}
export function BotPicker({ value, onChange, allLabel, up = false }) {
  const { state, botMap } = useApp()
  const bot = botMap[value]
  return (
    <Menu
      align={up ? 'up left' : ''}
      button={
        <>
          {bot && <Avatar bot={bot} size={21} />}
          {bot?.name || allLabel}
          <ChevronDown size={14} />
        </>
      }
    >
      {allLabel && (
        <button type="button" onClick={() => onChange('')}>
          {allLabel}
        </button>
      )}
      {state.bots
        .filter((b) => !b.paused)
        .map((b) => (
          <button type="button" key={b.id} onClick={() => onChange(b.id)}>
            <Avatar bot={b} size={23} />
            {b.name}
            {b.id === value && <Check className="end" />}
          </button>
        ))}
    </Menu>
  )
}
export function Actions({ submit = '保存', children, busy = false, cancel }) {
  return (
    <footer className="actions">
      {children}
      {cancel && (
        <button type="button" className="ghost" onClick={cancel}>
          取消
        </button>
      )}
      <button type="submit" className="primary" disabled={busy}>
        {busy && <LoaderCircle className="spin" />}
        {submit}
      </button>
    </footer>
  )
}
export function BotField({ id, onChange }) {
  const { state } = useApp()
  return (
    <label>
      负责助手
      <select name="bot" defaultValue={id || 'assistant'} onChange={onChange}>
        {state.bots
          .filter((b) => !b.paused)
          .map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
      </select>
    </label>
  )
}

// Keep unsent text while switching views in the current tab only.
const drafts = new Map()
export function Composer({ fixed, reply, continuation, onSent, placeholder }) {
  const { act, toast, botMap, state } = useApp()
  const key = reply || fixed || 'assistant'
  const [photo, setPhoto] = useState('')
  const [dragging, setDragging] = useState(false)
  const [bot, pick] = useState(fixed || drafts.get(key)?.bot || 'assistant')
  const [files, attach] = useState([])
  const [text, setText] = useState(drafts.get(key)?.text || '')
  const [busy, setBusy] = useState(false)
  const input = useRef()
  const fileInput = useRef()
  const dirInput = useRef()
  const working =
    !reply &&
    !continuation &&
    !files.length &&
    !photo &&
    state.cards.find(
      (c) => c.bot === bot && ['running', 'queued'].includes(c.state) && c.trigger === 'owner',
    )
  const [separate, setSeparate] = useState('')
  useEffect(() => {
    if (reply || continuation) return
    const targetId = fixed || 'assistant'
    const fill = ({ detail }) => {
      if (detail.id !== targetId) return
      setText((old) => (old ? old + '\n' + detail.text : detail.text))
      input.current?.focus()
    }
    window.addEventListener('openlife-draft', fill)
    return () => window.removeEventListener('openlife-draft', fill)
  }, [fixed, reply, continuation])
  const steering = working && separate !== working.id
  useEffect(() => {
    if (text) drafts.set(key, { text, bot })
    else drafts.delete(key)
  }, [text, bot, key])
  useEffect(() => {
    const el = input.current
    el.style.height = 'auto'
    el.style.height = Math.min(164, el.scrollHeight) + 'px'
  }, [text])
  async function readFiles(e) {
    const list = Array.from(e.target.files)
    e.target.value = ''
    if (!list.length) return
    const eligible = list.filter(
      (f) =>
        !/(^|\/)\.|(node_modules|dist|build)\//.test(f.webkitRelativePath || f.name) &&
        /\.(txt|csv|md|json|log|yaml|yml|html|css|js|jsx|ts|tsx|go|c|cpp|java|rs|py|sql|toml|vue|mjs)$/i.test(
          f.name,
        ) &&
        f.size <= 180000,
    )
    if (!eligible.length) return toast('请选择小于 180 KB 的文本或代码文件')
    let left = 60000 - files.reduce((n, f) => n + f.text.length, 0)
    const extra = []
    try {
      for (const f of eligible) {
        if (files.length + extra.length >= 40) break
        const value = await f.text()
        if (value.length > left) continue
        left -= value.length
        extra.push({ name: f.webkitRelativePath || f.name, text: value })
      }
      attach([...files, ...extra])
      if (extra.length < list.length)
        toast('已加入 ' + extra.length + ' 份文本，跳过不支持或超出 6 万字的文件')
    } catch {
      toast('无法读取文件')
    }
  }
  async function attachImage(file) {
    if (!file) return
    try {
      const encoded = await encodePhotoFile(file)
      if (encoded) setPhoto(encoded)
    } catch (err) {
      toast(err?.message || '图片无法读取')
    }
  }
  async function handlePaste(e) {
    const items = Array.from(e.clipboardData?.items || [])
    const imgItem = items.find((item) => item.kind === 'file' && item.type.startsWith('image/'))
    const file =
      imgItem?.getAsFile() ||
      Array.from(e.clipboardData?.files || []).find((f) => f.type.startsWith('image/'))
    if (!file) return
    e.preventDefault()
    await attachImage(file)
  }
  async function handleDrop(e) {
    const dropped = Array.from(e.dataTransfer?.files || [])
    if (!dropped.length) return
    e.preventDefault()
    setDragging(false)
    const imgFile = dropped.find((f) => f.type.startsWith('image/'))
    if (imgFile) await attachImage(imgFile)
  }
  async function send(event) {
    event.preventDefault()
    if (busy || (!text.trim() && !photo)) return
    const body = { text: text.trim() || '请帮我分析这张图片', files, photo }
    setBusy(true)
    const value = await act(
      reply || continuation ? 'card' : steering ? 'supplement' : 'send',
      reply || continuation
        ? { id: reply || continuation, op: reply ? 'reply' : 'continue', ...body }
        : { bot, ...(steering ? { id: working.id } : {}), ...body },
    )
    setBusy(false)
    if (value) {
      setSeparate('')
      drafts.delete(key)
      setText('')
      attach([])
      setPhoto('')
      onSent?.(value)
    }
  }
  return (
    <form
      className={'composer' + (reply ? ' replyBox' : '') + (dragging ? ' dragging' : '')}
      onSubmit={send}
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer?.types || []).includes('Files')) {
          e.preventDefault()
          if (!dragging) setDragging(true)
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setDragging(false)
      }}
      onDrop={handleDrop}
    >
      {(files.length > 0 || photo) && (
        <div className="attachments">
          {photo && (
            <div className="photoThumb">
              <img src={photo} alt="已选图片" />
              <button
                type="button"
                className="photoRemove"
                aria-label="移除图片"
                title="移除图片"
                onClick={() => setPhoto('')}
              >
                <X size={12} />
              </button>
            </div>
          )}
          {files.map((file, i) => (
            <button
              type="button"
              key={i}
              onClick={() => attach(files.filter((_, j) => j !== i))}
              title={file.name}
            >
              <FileText />
              {file.name.split('/').pop()}
              <X />
            </button>
          ))}
        </div>
      )}
      <textarea
        ref={input}
        rows="1"
        placeholder={
          (steering ? '补充或纠正当前任务…' : null) ||
          placeholder ||
          (reply || continuation
            ? '补充信息或提出修改…'
            : '发消息给' + (botMap[bot]?.name || '助手') + '…')
        }
        value={text}
        autoFocus={!!reply}
        maxLength={16000}
        onPaste={handlePaste}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            send(e)
          }
        }}
      />
      <div className="row composeBar">
        {!fixed && <BotPicker value={bot} onChange={pick} up />}
        <input hidden ref={fileInput} type="file" multiple onChange={readFiles} />
        <input hidden ref={dirInput} type="file" webkitdirectory="" multiple onChange={readFiles} />
        <Menu align="up left" label="添加附件" button={<Paperclip />}>
          <button type="button" onClick={() => fileInput.current.click()}>
            <FileText />
            选择文本或代码
          </button>
          <button type="button" onClick={() => dirInput.current.click()}>
            <FolderOpen />
            选择文件夹
          </button>
        </Menu>
        <Photo compact value={photo} onChange={setPhoto} />
        <span className="end muted micro">
          {working ? (
            <button type="button" className="link" onClick={() => setSeparate(steering ? working.id : '')}>
              {steering ? '另开任务' : '补充当前任务'}
            </button>
          ) : text.trim() ? (
            'Shift + Enter 换行'
          ) : botMap[bot]?.engine === 'antigravity' ? (
            'Antigravity'
          ) : botMap[bot]?.engine === 'codex' ? (
            'Codex'
          ) : (
            'Claude Code'
          )}
        </span>
        <button
          type="submit"
          className="send"
          disabled={(!text.trim() && !photo) || busy}
          aria-label={steering ? '补充' : '发送'}
          title={steering ? '补充当前任务' : '发送'}
        >
          {busy ? (
            <LoaderCircle className="spin" />
          ) : (
            <>
              {steering ? '补充' : '发送'}
              <ArrowUp />
            </>
          )}
        </button>
      </div>
    </form>
  )
}
