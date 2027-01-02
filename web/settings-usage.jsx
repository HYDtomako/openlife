import { useState } from 'react'
import { RefreshCw, Sparkles } from 'lucide-react'
import { Avatar, clock, useApp } from './ui'
import {
  ENGINE_LABELS,
  formatResetTime,
  formatTokens,
  getInstalled,
  pacingRemainingPct,
} from './settings-shared'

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

export function UsagePane() {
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
