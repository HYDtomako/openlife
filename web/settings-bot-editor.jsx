import { useEffect, useId, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowLeft,
  LoaderCircle,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  RotateCcw,
} from 'lucide-react'
import { Avatar, icons, iconLabels, token, useApp } from './ui'
import {
  CHECKIN_CADENCES,
  EFFORT_LABELS,
  ENGINE_LABELS,
  MemoryList,
  Switch,
  getInstalled,
  guessIcon,
  normalizePluginList,
} from './settings-shared'

export function BotEditor({ bot, creating = false, onBack, embedded = true }) {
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
