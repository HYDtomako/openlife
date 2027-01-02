import { ChevronRight, Plus } from 'lucide-react'
import { Avatar, useApp } from './ui'
import { ENGINE_LABELS } from './settings-shared'
import { BotEditor } from './settings-bot-editor'

export function AssistantsPane({ selectedId, onSelect }) {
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
