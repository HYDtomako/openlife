import { createInterface } from 'node:readline/promises'
import { version, dataDir as data } from './lib/deployment.mjs'
import { listVersions, versionSource, sources } from './lib/versions.mjs'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, openSync, closeSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'

const root = fileURLToPath(new URL('.', import.meta.url))
const port = Number(process.env.OPENLIFE_PORT || 4317)
const url = 'http://127.0.0.1:' + port

async function ready() {
  try {
    const res = await fetch(url + '/health', { signal: AbortSignal.timeout(1500), redirect: 'error' })
    const health = await res.json()
    return res.ok && health.app === 'openlife' && health.ready !== false && health
  } catch {
    return false
  }
}

async function start(restore) {
  if (!(await ready())) {
    mkdirSync(data, { recursive: true })
    const log = resolve(data, 'server.log')
    const fd = openSync(log, 'a')
    const child = spawn(process.execPath, ['supervisor.mjs', ...(restore ? ['--restore', restore] : [])], {
      cwd: root,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', fd, fd],
    })
    closeSync(fd)
    child.unref()
    for (let i = 0; i < 160; i++) {
      await wait(150)
      if (await ready()) break
      if (child.exitCode !== null) break
    }
    if (!(await ready()))
      throw new Error('OpenLife 启动失败，请确认本机端口 ' + port + ' 未被其他程序占用后重试')
  }
  console.log('OpenLife  ' + url)
  if (process.platform === 'win32' && !process.argv.includes('--no-open')) {
    const result = spawnSync('rundll32.exe', ['url.dll,FileProtocolHandler', url], { windowsHide: true })
    if (result.status !== 0) throw new Error('请在浏览器中打开 ' + url)
  }
}

async function stop(undo = false) {
  if (!(await ready())) return console.log('OpenLife 未运行')
  const html = await (await fetch(url)).text()
  const token = html.match(/name="openlife" content="([^"]+)"/)?.[1]
  if (!token) throw new Error('未能识别本机服务')
  const res = await fetch(url + '/api', {
    method: 'POST',
    headers: { 'x-openlife': token, 'content-type': 'application/json' },
    body: JSON.stringify({ type: undo ? 'undoSource' : 'shutdown' }),
  })
  const value = await res.json()
  if (undo) {
    if (!value.result?.reload) throw new Error(value.error || '无法撤销')
    if (value.result.restarting) {
      for (let i = 0; i < 120; i++) {
        await wait(300)
        const health = await ready()
        if (!health || health.instance === value.result.instance) continue
        if (health.rollback === value.result.restarting)
          throw Error('撤销后启动检查失败，已恢复撤销前的版本。')
        return console.log('源码已撤销，服务已重启，请刷新网页。')
      }
      throw Error('服务重启耗时较长，请稍候刷新页面或重新打开 OpenLife')
    }
    console.log('已撤销上次源码修改，请刷新网页。')
    return
  }
  if (!value.stopping) throw new Error(value.error || '无法停止服务')
  for (let i = 0; i < 120; i++) {
    await wait(150)
    if (!existsSync(resolve(data, 'supervisor.pid')) && !(await ready()))
      return console.log('OpenLife 已停止')
  }
  throw new Error('服务仍在处理请求，请稍后再试')
}
function choices() {
  const versions = listVersions()
  versions.forEach((v, i) =>
    console.log(
      i +
        1 +
        '  ' +
        new Date(v.time).toLocaleString('zh-CN') +
        '  ' +
        v.title +
        (v.failed ? '（曾启动异常）' : i === 0 ? '（最近启动通过）' : '') +
        (v.commit ? '  [' + v.commit + ']' : '') +
        '  ' +
        v.id,
    ),
  )
  return versions
}
async function recover(id) {
  const versions = listVersions()
  const dest = id
    ? versions.find((v) => v.id === id)
    : versions.find((v) => !v.failed && v.source !== version(sources(true)))
  if (!dest) throw Error('未找到可恢复的版本')
  versionSource(dest.id)
  const running = await ready()
  if (running) await stop()
  process.argv.push('--no-open')
  try {
    await start(dest.id)
    if (version(sources(true)) !== dest.source) throw Error('该版本启动失败，已退回切换前的程序')
    console.log('已恢复 ' + dest.title + '，请刷新网页。')
  } catch (error) {
    if (running && !(await ready())) await start()
    throw error
  }
}
async function choose() {
  const rows = choices()
  if (!rows.length) throw Error('尚未保存版本')
  const input = createInterface({ input: process.stdin, output: process.stdout })
  try {
    const answer = (
      await input.question('输入要恢复的版本序号，直接回车取消。只切换程序，保留个人数据。\n> ')
    ).trim()
    if (!answer) return
    const row = rows[Number(answer) - 1]
    if (!row) throw Error('无效的序号')
    if ((await input.question('恢复「' + row.title + '」？输入 Y 确认。\n> ')).trim().toLowerCase() === 'y')
      await recover(row.id)
  } finally {
    input.close()
  }
}
try {
  if (process.argv[2] === '--versions') choices()
  else if (process.argv[2] === '--choose') await choose()
  else if (process.argv[2] === '--restore' && process.argv[3]) await recover(process.argv[3])
  else if (process.argv.includes('--undo')) {
    if (await ready()) await stop(true)
    else await recover()
  } else if (process.argv.includes('--stop')) await stop()
  else await start()
} catch (e) {
  console.error(e.message)
  process.exitCode = 1
}
