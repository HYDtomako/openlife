import { useState } from 'react'
import { useApp, token } from './ui'

const filePath = (file) => (file.includes('/') || file === 'server.mjs' ? file : 'web/' + file)
const scope = (action) => (action.backend ? (action.frontend ? '前端与后端' : '后端服务') : '前端界面')
const actionFiles = (action) =>
  action?.files ? Object.keys(action.files) : [...new Set((action?.edits || []).map((e) => e.file))]
const statusLabel = { added: '新增', modified: '修改', deleted: '删除' }

function UnifiedDiff({ diff }) {
  const lines = String(diff || '').split('\n')
  return (
    <pre className="diffBlock">
      {lines.map((line, i) => {
        const cls = line.startsWith('@@')
          ? 'diffHunk'
          : line.startsWith('+++') || line.startsWith('---')
            ? 'diffMeta'
            : line.startsWith('+')
              ? 'plus'
              : line.startsWith('-')
                ? 'minus'
                : 'diffCtx'
        return (
          <span key={i} className={'diffLine ' + cls}>
            {line}
          </span>
        )
      })}
    </pre>
  )
}

export async function reconnect(result) {
  if (!result.restarting) return location.reload()
  for (let i = 0; i < 115; i++) {
    await new Promise((resolve) => setTimeout(resolve, 350))
    try {
      const health = await (
        await fetch('/health', { cache: 'no-store', signal: AbortSignal.timeout(1500) })
      ).json()
      if (health.app !== 'openlife' || !health.ready || health.instance === result.instance) continue
      sessionStorage.setItem(
        'openlife-update',
        health.rollback === result.restarting
          ? '新版启动检查失败，已经恢复原来的源码和数据库。'
          : '工作台已更新，服务已重新连接。',
      )
      return location.reload()
    } catch {}
  }
  throw Error('等待服务重启超时，请稍候刷新或重新打开 OpenLife 查看状态。')
}
export function SourceSummary({ card, readonly }) {
  const files = actionFiles(card.action)
  const checks = card.action.checks
  const badge =
    card.action.mode === 'worktree'
      ? [
          'Worktree 隔离开发',
          checks?.rehearsed ? '沙箱试运行通过' : card.action.backend ? '静态检查通过' : '界面已构建',
          checks?.tested ? '回归测试通过' : '',
        ]
          .filter(Boolean)
          .join(' · ')
      : card.action.backend
        ? '静态检查通过 · 确认后试运行并重启'
        : '界面已构建 · 可预览'
  return (
    <div className="proposal">
      <b>OpenLife · {scope(card.action)}</b>
      <p>{files.map(filePath).join('、')}</p>
      {card.state === 'open' && <small>{badge}</small>}
    </div>
  )
}
export function SourceReview({ card, close }) {
  const { act } = useApp()
  const [busy, setBusy] = useState(false)
  const { backend, frontend = true, packages = [], diffs, edits = [], checks, mode } = card.action
  const inPreview = token === 'preview'
  const items = diffs?.length ? diffs : edits
  return (
    <div className="sourceReview">
      <p>{card.body}</p>
      {mode === 'worktree' && (
        <div className="diffBadges">
          <span>Git Worktree 隔离开发</span>
          {checks?.compiled && <span>前端构建通过</span>}
          {checks?.backendValidated && <span>后端静态检查通过</span>}
          {checks?.rehearsed && <span>双启动试运行通过</span>}
          {checks?.tested && <span>工作区测试通过</span>}
        </div>
      )}
      {backend && (
        <div className="reviewNote">
          <strong>{scope(card.action)} · 需要重启本机服务</strong>
          <p>
            {checks?.rehearsed
              ? '已在隔离沙箱完成双启动试运行。确认后将备份数据库、写入主目录、创建 Git 提交并重启探针验活；启动失败会自动恢复。'
              : '已通过静态检查。确认后，先用独立测试库启动两次，运行随附的模块自测，再备份数据库并切换版本。新版启动检查失败会自动恢复。'}
          </p>
          {packages.length > 0 && <p>将从 npm 安装 {packages.join('、')}，安装脚本已禁用。</p>}
        </div>
      )}
      {frontend &&
        (inPreview ? (
          <p className="sub">当前已在只读预览中，不嵌套打开预览窗口。</p>
        ) : (
          <>
            <p className="sub">
              {backend
                ? '界面预览使用当前工作台的真实只读数据，不会保存修改；新增或改动的后端数据与接口将在应用并重启后生效。'
                : '界面预览使用当前工作台的真实只读数据，不会保存修改。'}
            </p>
            <iframe
              sandbox="allow-scripts"
              title="独立预览"
              src={'/preview/' + card.action.key}
            />
          </>
        ))}
      <details open={backend || undefined}>
        <summary>查看 {items.length} {diffs?.length ? '个文件的 Diff 改动' : '处源码修改'}</summary>
        {diffs?.length
          ? diffs.map((item, i) => (
              <section key={i}>
                <h3 className="diffHead">
                  <span>{item.path || filePath(item.file)}</span>
                  {item.status && <em className={'diffTag ' + item.status}>{statusLabel[item.status] || item.status}</em>}
                </h3>
                <UnifiedDiff diff={item.diff} />
              </section>
            ))
          : edits.map((e, i) => (
              <section key={i}>
                <h3>{filePath(e.file)}</h3>
                {e.find && <pre className="minus">{e.find}</pre>}
                <pre className="plus">{e.replace}</pre>
              </section>
            ))}
      </details>
      <footer className="actions">
        <button className="ghost" onClick={close}>
          返回
        </button>
        <button
          className="primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            const r = await act('applySource', { id: card.id, key: card.action.key })
            if (!r?.reload) setBusy(false)
          }}
        >
          {busy ? (backend ? '正在验证并更新…' : '正在应用…') : backend ? '应用并重启' : '应用改动'}
        </button>
      </footer>
    </div>
  )
}
