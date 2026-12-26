import { runCommand } from './engines.mjs'
import { check } from './store.mjs'

const repoPattern = /^[a-z\d][a-z\d-]*\/[\w.-]+$/i
function checkRepo(repo) {
  check(
    typeof repo === 'string' && repoPattern.test(repo) && !repo.endsWith('/..') && !repo.endsWith('/.'),
    '仓库名称应为 用户名/仓库名',
  )
}
const gh = async (endpoint, post) => {
  const args = ['api', '--hostname', 'github.com', endpoint]
  if (post) args.push('--method', 'POST', '--input', '-')
  const text = await runCommand('gh', args, post ? JSON.stringify(post) : '', { timeout: 35000 })
  return JSON.parse(text)
}
export async function identity() {
  const { login } = await gh('user')
  check(login, '请登录 GitHub')
  return login
}
let login = { status: 'idle' }
export function loginStatus() {
  return login
}
export async function startLogin() {
  if (login.status === 'waiting') return
  login = { status: 'waiting' }
  try {
    await runCommand(
      'gh',
      ['auth', 'login', '--hostname', 'github.com', '--web', '--git-protocol', 'https', '--skip-ssh-key'],
      '',
      {
        timeout: 900000,
        onData: (line) => {
          const code = line.match(/\b[A-Z0-9]{4}-[A-Z0-9]{4}\b/)
          if (code) login.code = code[0]
        },
      },
    )
    login = { status: 'ready' }
  } catch {
    login = { status: 'error', error: '未完成 GitHub 授权。可在终端运行 gh auth login 后重新连接。' }
  }
}
export async function assertAccount(account) {
  check(account && (await identity()) === account, 'GitHub 账号已变化，请重新连接')
}
export async function githubUpdates(account) {
  await assertAccount(account)
  const search = async (q, kind) => {
    const result = await gh(
      'search/issues?per_page=25&sort=updated&q=' + encodeURIComponent('is:open ' + q + account),
    )
    return result.items.map((item) => ({
      url: item.html_url,
      title: item.title,
      kind,
      repo: item.repository_url.split('/').slice(-2).join('/'),
      number: item.number,
      updated: item.updated_at,
      author: item.user.login,
    }))
  }
  const reviews = await search('is:pr review-requested:', '等待评审')
  const issues = await search('is:issue assignee:', '分配给我')
  const failures = await search('is:pr status:failure author:', '检查失败')
  return [...reviews, ...issues, ...failures]
}
// New PRs include ones merged or closed between polls. Re-read a short overlap
// for indexing lag; card identities, not timestamps, suppress repeat delivery.
export async function newPulls(watch, request = gh) {
  checkRepo(watch.repo)
  const since = Math.max(watch.created, (watch.checked || 0) - 120000)
  const items = new Map()
  for (let page = 1; page <= 10; page++) {
    const rows = await request(
      'repos/' + watch.repo + '/pulls?state=all&sort=created&direction=desc&per_page=100&page=' + page,
    )
    check(Array.isArray(rows), '无法读取拉取请求')
    for (const pr of rows) {
      if (Date.parse(pr.created_at) < Math.floor(since / 1000) * 1000) return [...items.values()]
      check(Number.isSafeInteger(pr.number) && Number.isFinite(Date.parse(pr.created_at)), '无效的拉取请求')
      items.set(pr.number, {
        repo: watch.repo,
        number: pr.number,
        title: String(pr.title).slice(0, 240),
        kind: '新 PR',
        url: 'https://github.com/' + watch.repo + '/pull/' + pr.number,
        updated: pr.updated_at,
        author: pr.user?.login || '未知',
        description: String(pr.body || '').slice(0, 1500),
        state: pr.state,
        branch: pr.base?.ref,
      })
    }
    if (rows.length < 100) return [...items.values()]
  }
  throw Error('积压超过 1000 项，请检查仓库')
}
export function summarizePullFiles(files, maxFiles = 20, maxPatchChars = 16000) {
  const list = Array.isArray(files) ? files : []
  const fileCap = Math.max(0, Number.isFinite(Number(maxFiles)) ? Math.floor(Number(maxFiles)) : 20)
  const patchCap = Math.max(0, Number.isFinite(Number(maxPatchChars)) ? Math.floor(Number(maxPatchChars)) : 16000)
  let truncated = list.length > fileCap
  let remaining = patchCap
  const summarized = []
  for (const f of list.slice(0, fileCap)) {
    const rawPatch = typeof f?.patch === 'string' ? f.patch : ''
    let patch = ''
    if (rawPatch) {
      if (remaining <= 0) {
        truncated = true
      } else if (rawPatch.length > remaining) {
        patch = rawPatch.slice(0, remaining)
        remaining = 0
        truncated = true
      } else {
        patch = rawPatch
        remaining -= rawPatch.length
      }
    }
    summarized.push({
      filename: String(f?.filename || ''),
      status: String(f?.status || ''),
      additions: Number(f?.additions || 0),
      deletions: Number(f?.deletions || 0),
      patch,
    })
  }
  return { files: summarized, truncated }
}
export async function pullDetails(account, repo, number, request = gh) {
  const fullRepo = resolveRepo(account, repo)
  const prNumber = typeof number === 'string' && /^\d+$/.test(number.trim()) ? Number(number.trim()) : number
  check(Number.isSafeInteger(prNumber) && prNumber > 0, '请提供有效的 PR 编号')
  const pr = await request('repos/' + fullRepo + '/pulls/' + prNumber)
  check(pr && typeof pr === 'object', '无法读取 PR 详情')
  const rawFiles = await request('repos/' + fullRepo + '/pulls/' + prNumber + '/files?per_page=100')
  const { files, truncated } = summarizePullFiles(Array.isArray(rawFiles) ? rawFiles : [])
  const headSha = pr.head?.sha || ''
  let checks = []
  if (headSha) {
    try {
      const checkRes = await request(
        'repos/' + fullRepo + '/commits/' + encodeURIComponent(headSha) + '/check-runs?per_page=30',
      )
      const runs = Array.isArray(checkRes?.check_runs) ? checkRes.check_runs : []
      checks = runs.map((c) => ({
        name: String(c?.name || ''),
        status: String(c?.status || ''),
        conclusion: c?.conclusion ?? null,
      }))
    } catch {}
  }
  return {
    repo: fullRepo,
    number: prNumber,
    url: pr.html_url || 'https://github.com/' + fullRepo + '/pull/' + prNumber,
    title: String(pr.title || ''),
    state: pr.merged_at || pr.merged ? 'merged' : String(pr.state || ''),
    draft: Boolean(pr.draft),
    author: pr.user?.login || '未知',
    base: pr.base?.ref || '',
    head: pr.head?.ref || '',
    ...(headSha ? { headSha } : {}),
    ...(pr.mergeable_state ? { mergeableState: pr.mergeable_state } : {}),
    additions: Number(pr.additions || 0),
    deletions: Number(pr.deletions || 0),
    changedFiles: Number(pr.changed_files ?? files.length),
    body: String(pr.body || '').trim().slice(0, 2500),
    files,
    truncated,
    checks,
  }
}
export function resolveRepo(account, repo) {
  check(typeof repo === 'string', '请提供仓库名称')
  const name = repo
    .trim()
    .replace(/^https:\/\/github\.com\//i, '')
    .replace(/\/$/, '')
  const full = name.includes('/') ? name : account + '/' + name
  checkRepo(full)
  return full
}
const sameUser = (a, b) => !!a && a.toLowerCase() === b.toLowerCase()
function issueDetails(x, account) {
  return {
    number: x.number,
    title: x.title,
    author: x.user?.login,
    isMine: sameUser(x.user?.login, account),
    state: x.pull_request?.merged_at || x.merged_at ? 'merged' : x.state,
    url: x.html_url,
    description: (x.body || '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .trim()
      .slice(0, 650),
  }
}

export async function listPulls(account, { repo, state = 'open', author }) {
  await assertAccount(account)
  const scope = repo ? resolveRepo(account, repo) : null
  const login = ['me', '@me', '我', true].includes(author) ? account : author
  check(scope || login, '请选择仓库或作者')
  check(!login || (typeof login === 'string' && /^[\w-]+$/.test(login)), '无效的作者')
  check(['open', 'all', 'closed', 'merged'].includes(state), '请指定 PR 的状态')
  const q = ['is:pr', scope && 'repo:' + scope, login && 'author:' + login, state !== 'all' && 'is:' + state]
    .filter(Boolean)
    .join(' ')
  const result = await gh('search/issues?per_page=100&sort=created&order=desc&q=' + encodeURIComponent(q))
  const items = result.items
    .map((x) => issueDetails(x, account))
    .filter((x) => !login || sameUser(x.author, login))
  return {
    account,
    repo: scope,
    state,
    author: login,
    total: result.total_count,
    partial: !!result.incomplete_results || items.length < result.total_count,
    items,
  }
}

// For a direct personal PR listing, never infer authorship from an LLM summary.
export function personalQuery(text, previous = '', knownRepo) {
  const mine = /(我|本人|自己|my\b|@me).{0,10}(提|发|开|创|PR|拉取请求|写)|我自己的|\bmy\s+pull/i
  const prs = /\bprs?\b|拉取请求|合并请求|提交请求/i
  if (
    !prs.test(text) &&
    !(prs.test(previous) && /(我|自己|本人|这些|每个|哪几|还有|全部|关闭|合并的)/.test(text))
  )
    return
  if (
    !mine.test(text) &&
    !(mine.test(previous) && /(这些|每个|哪几|还有|全部|关闭|合并的|简单说明)/.test(text))
  )
    return
  if (
    /关注|监控|每当|以后|监听|提醒|订阅|创建|新建|发起一个|帮我提|请提|提交一个|发布|帮我合并|帮我关闭|代码审查|review|diff|评论|#\d+/i.test(
      text,
    )
  )
    return
  function extract(input) {
    return (
      input.match(/(?:github\.com\/)?([\w.-]+\/[\w.-]+)/i)?.[1] ||
      input.match(
        /([\w.]+(?:-[\w.]+)+|[\w.]+)\s*(?:这个)?(?:项目|仓库|库里|里|中|上|的\s*(?:pr|拉取请求))/i,
      )?.[1] ||
      input.match(/(?:仓库|项目|在|看一下|看看)\s*([\w.-]+)/i)?.[1] ||
      input.match(/\b([\w.]+(?:-[\w.]+)+)\b/)?.[1]
    )
  }
  const repo = extract(text) || knownRepo || extract(previous)
  if (repo && /^(pr|github|prs)$/i.test(repo) && !/所有仓库|跨仓库/.test(text)) return
  const state = /开放|未关|未合并|打开的/.test(text)
    ? 'open'
    : /全部|所有|历史|包括已|一共|总共/.test(text.replace(/所有仓库/g, ''))
      ? 'all'
      : /已合并/.test(text)
        ? 'merged'
        : /已关闭/.test(text)
          ? 'closed'
          : 'open'
  return { repo: /所有仓库|跨仓库/.test(text) ? undefined : repo, author: 'me', state }
}
export async function personalReport(account, query) {
  const data = await listPulls(account, query)
  const scope = data.repo || '全部仓库'
  const status = { open: '仍开放', closed: '已关闭（含已合并）', merged: '已合并', all: '全部状态' }[
    data.state
  ]
  const caption = scope + ' · @' + account + ' 提交 · ' + status
  const lines = data.items.map((x) => {
    const detail = x.description
      .split('\n')
      .map((l) => l.replace(/^\s*[-#*>\s]+/, ''))
      .find((l) => l.length > 8 && !/^https?:/.test(l))
    const label = (data.repo ? '' : x.url.split('/').slice(3, 5).join('/') + ' ') + '#' + x.number
    const safe = (s) => s.replace(/[\[\]<>*_`]/g, '')
    return (
      '- [' +
      label +
      '](' +
      x.url +
      ') ' +
      safe(x.title) +
      (data.state === 'open'
        ? ''
        : ' · ' + ({ open: '开放', closed: '已关闭', merged: '已合并' }[x.state] || x.state)) +
      (detail ? '\n  ' + safe(detail.slice(0, 130)) : '')
    )
  })
  return {
    type: 'result',
    title: '你提交的 PR · ' + data.items.length + ' 条',
    body: [
      caption,
      ...lines,
      data.partial
        ? '仅列出本次查到并核实作者的结果，最多 100 条。'
        : !lines.length
          ? '当前范围内没有找到你提交的 PR。'
          : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
    repo: data.repo,
  }
}

export async function readRepo(account, { repo, resource, path = '', number, author, state }) {
  if (resource === 'pulls') return listPulls(account, { repo, state, author })
  await assertAccount(account)
  if (resource === 'repos') return (await gh('user/repos?per_page=100&sort=updated')).map((x) => x.full_name)
  repo = resolveRepo(account, repo)
  const root = 'repos/' + repo
  if (resource === 'file') {
    check(
      typeof path === 'string' && !path.split('/').some((x) => !x || x === '.' || x === '..'),
      '文件路径有误',
    )
    const file = await gh(root + '/contents/' + path.split('/').map(encodeURIComponent).join('/'))
    check(file.encoding === 'base64' && file.size <= 250000, '文件过大或不是文本文件')
    return Buffer.from(file.content, 'base64').toString('utf8').slice(0, 30000)
  }
  if (resource === 'issue') {
    check(Number.isSafeInteger(number) && number > 0, '请提供有效的 Issue 或 PR 编号')
    const item = await gh(root + '/issues/' + number)
    return { ...issueDetails(item, account), body: item.body?.slice(0, 10000) }
  }
  if (resource === 'issues')
    return (await gh(root + '/issues?per_page=50'))
      .filter((x) => !x.pull_request)
      .map((x) => issueDetails(x, account))
  if (resource === 'tree') {
    const items = await gh(root + '/git/trees/HEAD?recursive=1')
    return items.tree.slice(0, 500).map((x) => x.path)
  }
  const info = await gh(root)
  return {
    repo,
    description: info.description,
    language: info.language,
    stars: info.stargazers_count,
    defaultBranch: info.default_branch,
    updated: info.pushed_at,
    url: info.html_url,
  }
}
export function validateWrite(action) {
  checkRepo(action.repo)
  check(['comment', 'pull', 'issue'].includes(action.operation), '暂不支持该 GitHub 操作')
  check(
    typeof action.body === 'string' && action.body.trim() && action.body.length <= 20000,
    '请提供 GitHub 正文',
  )
  if (action.operation === 'comment')
    check(Number.isSafeInteger(action.number) && action.number > 0, '需要有效的编号')
  else check(typeof action.title === 'string' && action.title.trim(), '需要标题')
  if (action.operation === 'pull')
    check(
      [action.head, action.base].every((s) => typeof s === 'string' && s.trim()),
      '请指定已有的源分支与目标分支',
    )
}
export async function publish(account, action) {
  validateWrite(action)
  await assertAccount(account)
  const { operation, repo, body, title, number, head, base } = action
  const root = 'repos/' + repo
  const result =
    operation === 'comment'
      ? await gh(root + '/issues/' + number + '/comments', { body })
      : operation === 'pull'
        ? await gh(root + '/pulls', { title, head, base, body })
        : await gh(root + '/issues', { title, body })
  return result.html_url
}
