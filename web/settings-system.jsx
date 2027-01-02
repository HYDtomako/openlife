import { useState } from 'react'
import {
  ChevronRight,
  FolderOpen,
  Github,
  RefreshCw,
  RotateCcw,
  ScrollText,
  Sparkles,
  Terminal,
} from 'lucide-react'
import { useApp } from './ui'
import { ENGINE_CHECK_KEYS, getInstalled } from './settings-shared'

export function SystemPane() {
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
