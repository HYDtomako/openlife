import { useState } from 'react'
import { ChevronLeft, Check, Circle, Pencil, Plus, Trash2, Target } from 'lucide-react'
import {
  useApp,
  Avatar,
  Actions,
  IconButton,
  BotField,
  Empty,
  dayKey,
  repeatLabels,
  clock,
  reviewLabel,
} from './ui'

export const formValues = (e) => Object.fromEntries(new FormData(e.currentTarget))
export function JobForm({ job, close }) {
  const { act, go, state } = useApp()
  const [repeat, setRepeat] = useState(job.repeat || 'once')
  const then = new Date(Date.now() + 3600000)
  async function save(e) {
    e.preventDefault()
    const saved = await act('schedule', { ...formValues(e), id: job.id })
    if (saved) {
      close()
      go('calendar/' + (saved.time ? dayKey(new Date(saved.next)) : saved.day))
    }
  }
  return (
    <form className="fields" onSubmit={save}>
      <label>
        名称
        <input
          name="title"
          required
          maxLength={100}
          defaultValue={job.title}
          placeholder="例如，每周项目回顾"
        />
      </label>
      <BotField id={job.bot} />
      {!!state.goals.length && (
        <label>
          关联目标
          <select name="goalId" defaultValue={job.goalId || ''}>
            <option value="">无</option>
            {state.goals.map((g) => (
              <option key={g.id} value={g.id}>
                {g.title} · {state.bots.find((b) => b.id === g.bot)?.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        任务内容
        <textarea
          name="prompt"
          required
          rows="4"
          maxLength={4000}
          defaultValue={job.prompt}
          placeholder="到时间时，让助手做什么？"
        />
      </label>
      <div className="row wrap">
        <label>
          开始日期
          <input name="day" required type="date" defaultValue={job.day || dayKey(then)} />
        </label>
        <label>
          时间
          <input name="time" type="time" defaultValue={job.time ?? clock(then)} />
        </label>
        <label>
          重复
          <select name="repeat" value={repeat} onChange={(e) => setRepeat(e.target.value)}>
            {Object.entries(repeatLabels).map(([r, label]) => (
              <option key={r} value={r}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {repeat === 'interval' && (
        <label>
          间隔天数
          <input type="number" min="1" max="365" name="interval" defaultValue={job.interval || 7} required />
        </label>
      )}
      {repeat === 'monthly' && <p className="sub">按开始日期的日号重复，当月没有这一天时改在月末执行。</p>}
      <p className="sub">单次日程可留空时间，稍后再补充。时间未定时只记入日历，不触发提醒。</p>
      <Actions cancel={close} />
    </form>
  )
}
export function Goals() {
  const { state, act, botMap, show, go } = useApp()
  const features = state.featureMeta || []
  return (
    <div className="column">
      <button className="link" onClick={() => go('settings')}>
        <ChevronLeft />
        配置
      </button>
      <div className="pageHead row">
        <h1>目标</h1>
        <button className="primary end" onClick={() => show('goal', {})}>
          <Plus />
          新建目标
        </button>
      </div>
      {!state.goals.length && (
        <Empty icon={Target}>
          还没有目标。可以直接跟 {botMap.assistant?.name || 'chef'} 说「帮我把高数提高到 90 分，每周日晚上八点回顾」。
        </Empty>
      )}
      {state.goals
        .toSorted((a, b) => Number(a.done) - Number(b.done))
        .map((g) => (
          <section className="block listItem" key={g.id}>
            <div className="row">
              <IconButton
                label={g.done ? '恢复目标' : '标为完成'}
                onClick={() =>
                  act('goal', {
                    id: g.id,
                    updated: g.updated,
                    bot: g.bot,
                    sourceFeature: features.find((f) => f.module === g.sourceFeature && f.bot === g.bot)?.module || '',
                    done: !g.done,
                  })
                }
              >
                {g.done ? <Check /> : <Circle />}
              </IconButton>
              <h3 className={g.done ? 'strike' : ''}>{g.title}</h3>
              <IconButton label="编辑" className="end" onClick={() => show('goal', g)}>
                <Pencil />
              </IconButton>
              <IconButton label="删除" onClick={() => show('delete', { kind: 'goals', ...g })}>
                <Trash2 />
              </IconButton>
            </div>
            <p>{g.detail}</p>
            <p className="sub">
              {g.deadline && '截止 ' + g.deadline + ' · '}
              {g.lastReview ? '上次自动复查 ' + new Date(g.lastReview).toLocaleString() : '尚无自动复查记录'}
            </p>
            {g.progress && <p>最近进展　{g.progress}</p>}
            {g.sourceFeature &&
              (() => {
                const meta = features.find((f) => f.module === g.sourceFeature)
                return meta ? (
                  <p>
                    {meta.route ? (
                      <button className="link" onClick={() => go(meta.route)}>
                        关联模块 · {meta.title}
                      </button>
                    ) : (
                      <span className="sub">关联模块 · {meta.title}</span>
                    )}
                  </p>
                ) : (
                  <p className="sub">原关联模块已移除，请重新选择。</p>
                )
              })()}
            {g.digest && <p className="proposal">回顾摘要　{g.digest}</p>}
            {!g.done && (
              <p>
                <button className="link" onClick={() => show('goal', g)}>
                  {reviewLabel(g.review)}
                </button>
                {state.jobs
                  .filter((j) => j.reviewGoal && j.goalId === g.id)
                  .map((j) => (
                    <span className="sub" key={j.id}>
                      {j.enabled ? '　下次 ' + new Date(j.next).toLocaleString() : '　已暂停'}
                    </span>
                  ))}
              </p>
            )}
            <details className="goalTrail">
              <summary>进展、回顾与相关事项</summary>
              {g.reviews
                ?.slice()
                .reverse()
                .map((r, i) => (
                  <p key={i}>
                    {new Date(r.at).toLocaleString()} · {r.source}　{r.text}
                  </p>
                ))}
              {g.history
                ?.slice()
                .reverse()
                .map((h, i) => (
                  <p key={i}>
                    {new Date(h.at).toLocaleDateString()}　{h.text}
                  </p>
                ))}
              {state.jobs
                .filter((j) => j.goalId === g.id)
                .map((j) => (
                  <p key={j.id}>
                    <button className="link" onClick={() => show('job', j)}>
                      {j.title} · {j.enabled ? repeatLabels[j.repeat] : '已暂停'} {j.time}
                    </button>
                  </p>
                ))}
              {state.cards
                .filter((c) => c.goalId === g.id && !c.quiet)
                .reverse()
                .slice(0, 12)
                .map((c) => (
                  <p key={c.id}>
                    <button className="link" onClick={() => show('trace', c)}>
                      {c.title}
                    </button>{' '}
                    {c.result} {c.expected && ' · 预期 ' + c.expected} {c.outcome} {c.feedback}
                    {c.result === '已采纳' && (
                      <button className="link" onClick={() => show('feedback', c)}>
                        记录效果
                      </button>
                    )}
                  </p>
                ))}
              <p className="sub">编辑目标可补充进展。在日历任务里选择此目标，即可在这里查看安排。</p>
            </details>
            <div className="row">
              <Avatar bot={botMap[g.bot]} size={22} />
              {botMap[g.bot].name}
              <button className="link end" onClick={() => show('goal', g)}>
                记录进展
              </button>
              <button
                className="outline"
                onClick={async () => {
                  if (
                    await act('send', {
                      bot: g.bot,
                      goalId: g.id,
                      text: '请结合当前进展，为目标「' + g.title + '」安排下一步。',
                    })
                  )
                    go('bot/' + g.bot)
                }}
              >
                请助手规划
              </button>
            </div>
          </section>
        ))}
    </div>
  )
}
export function GoalForm({ goal, close }) {
  const { act, state } = useApp()
  const features = state.featureMeta || []
  const [owner, setOwner] = useState(goal.bot || 'assistant')
  const rule = goal.review || { mode: 'auto' }
  const [mode, setMode] = useState(rule.mode)
  const timed = !['auto', 'off'].includes(mode)
  const job = state.jobs.find((j) => j.reviewGoal && j.goalId === goal.id)
  async function save(e) {
    e.preventDefault()
    const { time, weekday, monthDay, interval, start, ...fields } = formValues(e)
    const review = {
      mode,
      time,
      weekday: weekday && Number(weekday),
      monthDay: monthDay && Number(monthDay),
      interval: interval && Number(interval),
      start,
    }
    if (await act('goal', { id: goal.id, updated: goal.updated, done: goal.done, ...fields, review })) close()
  }
  return (
    <form className="fields" onSubmit={save}>
      <label>
        目标名称
        <input
          name="title"
          required
          maxLength={80}
          placeholder="高数期末考到 90 分"
          defaultValue={goal.title}
        />
      </label>
      <label>
        如何判断达成
        <textarea name="detail" rows={2} maxLength={1200} defaultValue={goal.detail} />
      </label>
      <div className="row wrap">
        <BotField id={goal.bot} onChange={(e) => setOwner(e.target.value)} />
        <label>
          截止日期（可选）
          <input type="date" name="deadline" defaultValue={goal.deadline || ''} />
        </label>
      </div>
      {features.length > 0 || goal.sourceFeature ? (
        <label>
          关联模块（可选）
          <select
            key={owner}
            name="sourceFeature"
            defaultValue={owner === goal.bot ? goal.sourceFeature || '' : ''}
          >
            <option value="">不关联</option>
            {features
              .filter((f) => f.bot === owner)
              .map((f) => (
                <option key={f.module} value={f.module}>
                  {f.title}
                </option>
              ))}
          </select>
          <small className="sub">回顾时参考同一助手名下该模块的最新数据。</small>
        </label>
      ) : null}
      <label>
        {goal.id ? '追加进展' : '当前进展'}
        <textarea name="addition" rows={2} maxLength={1200} placeholder="模拟考 62 分，积分题失分较多" />
      </label>
      <div className="row wrap">
        <label>
          回顾方式
          <select value={mode} onChange={(e) => setMode(e.target.value)}>
            <option value="auto">按进展自动回顾</option>
            <option value="daily">每天</option>
            <option value="weekly">每周</option>
            <option value="monthly">每月</option>
            <option value="interval">每隔几天</option>
            <option value="off">关闭回顾</option>
          </select>
        </label>
        {mode === 'weekly' && (
          <label>
            星期
            <select name="weekday" defaultValue={rule.weekday ?? 0}>
              {[...'日一二三四五六'].map((d, i) => (
                <option value={i} key={d}>
                  周{d}
                </option>
              ))}
            </select>
          </label>
        )}
        {mode === 'monthly' && (
          <label>
            每月几号
            <input
              type="number"
              name="monthDay"
              min="1"
              max="31"
              required
              defaultValue={rule.monthDay || 1}
            />
          </label>
        )}
        {mode === 'interval' && (
          <>
            <label>
              间隔天数
              <input
                name="interval"
                type="number"
                min="1"
                max="365"
                required
                defaultValue={rule.interval || 7}
              />
            </label>
            <label>
              开始日期
              <input type="date" name="start" required defaultValue={rule.start || dayKey(new Date())} />
            </label>
          </>
        )}
        {timed && (
          <label>
            回顾时间
            <input name="time" type="time" required defaultValue={rule.time || '20:00'} />
          </label>
        )}
      </div>
      <p className="sub">
        {goal.done
          ? '恢复目标后才会继续回顾。'
          : timed
            ? '保存后同步到日历，到点检查并记录摘要，只有需要调整时才发建议卡。'
            : 'auto' === mode
              ? '开启主动跟进后，助手会结合新进展和长期未回顾的目标判断是否需要提醒。'
              : '停止该目标的定时回顾与进展触发。'}
        {mode === 'monthly' && ' 当月没有这一天时，改在月末回顾。'}
        {job && !job.enabled && mode === rule.mode && ' 原定任务已暂停，保持原时间将延续暂停状态。'}
      </p>
      <Actions cancel={close} />
    </form>
  )
}
