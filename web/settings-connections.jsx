import { useState } from 'react'
import {
  ArrowUpRight,
  ExternalLink,
  FileText,
  Github,
  KeyRound,
  LoaderCircle,
  Mail,
  Puzzle,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react'
import { clock, dateText, useApp } from './ui'
import { Switch } from './settings-shared'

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

export function ConnectionsPane() {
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
