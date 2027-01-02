import { useEffect, useState } from 'react'
import {
  ArrowUpRight,
  BarChart3,
  Blocks,
  Bot,
  Cpu,
  SlidersHorizontal,
  Target,
} from 'lucide-react'
import { useApp } from './ui'
import { ENGINE_CHECK_KEYS, getInstalled } from './settings-shared'
import { GeneralPane } from './settings-general'
import { AssistantsPane } from './settings-assistants'
import { UsagePane } from './settings-usage'
import { ConnectionsPane } from './settings-connections'
import { SystemPane } from './settings-system'

export { BotForm } from './settings-bot-editor'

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
