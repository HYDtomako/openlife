// Independent restart monitor. Never import the editable server or its database here.
import { remember, switchOffline } from './lib/versions.mjs'
import { fork } from 'node:child_process'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pending, restore, complete, root, dataDir } from './lib/deployment.mjs'

const base = 'http://127.0.0.1:' + (process.env.OPENLIFE_PORT || 4317)
mkdirSync(dataDir, { recursive: true })
const lock = join(dataDir, 'supervisor.pid')
function claim() {
  try {
    writeFileSync(lock, String(process.pid), { flag: 'wx' })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    const pid = Number(readFileSync(lock, 'utf8'))
    try {
      process.kill(pid, 0)
    } catch (e) {
      if (e.code !== 'ESRCH') throw e
      rmSync(lock)
      writeFileSync(lock, String(process.pid), { flag: 'wx' })
      return
    }
    throw Error('同一个数据目录已由另一个 OpenLife 服务使用')
  }
}
claim()
process.on('exit', () => {
  try {
    if (readFileSync(lock, 'utf8') === String(process.pid)) rmSync(lock)
  } catch {}
})
async function probe(instance) {
  const read = async (url, headers) => {
    const response = await fetch(base + url, {
      headers,
      signal: AbortSignal.timeout(4000),
      redirect: 'error',
    })
    if (!response.ok) throw Error('启动检查失败 ' + url)
    return response
  }
  const health = await (await read('/health')).json()
  if (health.instance !== instance) throw Error('服务进程校验失败')
  const token = (await (await read('/')).text()).match(/name="openlife" content="([^"]+)"/)?.[1]
  if (!token) throw Error('无法访问工作台')
  const state = await (await read('/api', { 'x-openlife': token })).json()
  for (const key of ['bots', 'cards', 'jobs', 'goals']) {
    if (!Array.isArray(state[key])) throw Error('工作台数据不完整 ' + key)
  }
  if (!state.settings || !state.bots.length) throw Error('缺少工作台配置')
  for (const name of ['/app.js', '/app.css'])
    if (!(await (await read(name)).text()).length) throw Error('界面资源为空')
}
// Another service using the port is not evidence of a broken release.
async function checkPort() {
  const probe = createServer()
  probe.listen(Number(process.env.OPENLIFE_PORT || 4317), '127.0.0.1')
  await once(probe, 'listening')
  await new Promise((resolve) => probe.close(resolve))
}
await checkPort()
let rollback = pending()
if (rollback) restore(rollback)
if (process.argv[2] === '--restore') {
  const version = switchOffline(process.argv[3])
  console.log('正在验证恢复版本 ' + version.title)
}
let recovered = false
function fallback() {
  if (recovered || rollback) return false
  recovered = true
  const previous = switchOffline(undefined, true)
  if (previous) console.error('启动异常，尝试恢复上个版本 · ' + previous.title)
  return !!previous
}
for (;;) {
  const update = pending()
  const worker = fork(join(root, 'server.mjs'), [], {
    cwd: root,
    windowsHide: true,
    env: { ...process.env, OPENLIFE_MANAGED: '1' },
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  })
  const exited = once(worker, 'exit')
  const timeout = setTimeout(() => worker.kill('SIGKILL'), 20000)
  try {
    const ready = await Promise.race([once(worker, 'message'), exited.then(() => [])])
    if (ready[0]?.type !== 'ready') throw Error('未能启动 OpenLife')
    await probe(ready[0].instance)
    if (!worker.connected) throw Error('服务启动中断')
    const started = once(worker, 'message')
    worker.send({ type: 'activate', rollback })
    const active = await Promise.race([started, exited.then(() => [])])
    if (active[0]?.type !== 'started' || !worker.connected) throw Error('任务服务未能启动')
    if (update) remember(update.title, update.card, update.failedSource, update.files)
    else
      try {
        remember()
      } catch (err) {
        console.error('无法写入版本记录，已有工作台仍可使用。', err.message)
      }
    if (update) complete(update.id)
    clearTimeout(timeout)
    worker.send({ type: 'commit' })
    rollback = null
  } catch (error) {
    console.error(error.message)
    clearTimeout(timeout)
    worker.kill('SIGKILL')
    await exited
    if (!update || !pending()) {
      if (fallback()) continue
      throw error
    }
    restore(update)
    rollback = update
    continue
  }
  const [code] = await exited
  const journal = pending()
  if (journal && code === 75) continue
  if (journal) {
    restore(journal)
    rollback = journal
    continue
  }
  if (code !== null && code !== 0 && fallback()) continue
  process.exitCode = code ?? 1
  break
}
