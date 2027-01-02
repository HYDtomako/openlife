import { useEffect, useRef, useState } from 'react'
import { AlertCircle, CheckCircle2, LoaderCircle, Zap } from 'lucide-react'
import { useApp } from './ui'
import { EFFORT_LABELS, HOURS, MemoryList, Switch } from './settings-shared'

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

export function GeneralPane() {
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
