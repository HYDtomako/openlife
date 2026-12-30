import { build, transform } from 'esbuild'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { isBuiltin } from 'node:module'
import { fileURLToPath } from 'node:url'
import { join, dirname, posix, resolve } from 'node:path'
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
} from 'node:fs'
import { core, site, root, target, manifest, isExtensionFile } from './deployment.mjs'
import { packages, installPackages } from './packages.mjs'

export function supportFiles(base = root) {
  const libDir = join(base, 'lib')
  if (!existsSync(libDir)) return []
  const result = []
  const walk = (dir, prefix) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue
      const rel = posix.join(prefix, entry.name)
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full, rel)
      else if (
        entry.isFile() &&
        entry.name.endsWith('.mjs') &&
        !entry.name.endsWith('.test.mjs') &&
        !core.includes(rel)
      )
        result.push(rel)
    }
  }
  walk(libDir, 'lib')
  return result.sort()
}
const sources = (files) => Object.keys(files).filter((file) => file.endsWith('.mjs'))
// Parse and link only, before approval. No proposed JavaScript runs here.
export async function validateBackend(files, { base = root } = {}) {
  const support = new Set(supportFiles(base))
  packages(files[manifest])
  for (const [file, content] of Object.entries(files)) {
    if (!isExtensionFile(file) || !file.endsWith('/manifest.json')) continue
    let parsed
    try {
      parsed = JSON.parse(content)
    } catch {
      throw Error(file + ' 不是合法的 JSON')
    }
    const extId = file.split('/')[1]
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw Error(file + ' 必须为 JSON 对象')
    }
    if (parsed.id && parsed.id !== extId) {
      throw Error(file + ' 中的 id 与目录名 ' + extId + ' 不一致')
    }
    if (typeof parsed.title !== 'string' || !parsed.title.trim()) {
      throw Error(file + ' 缺少有效的 title 字段')
    }
    if (typeof parsed.bot !== 'string' || !parsed.bot.trim()) {
      throw Error(file + ' 缺少有效的 bot 字段')
    }
  }
  const modules = sources(files)
  if (!modules.length) return
  for (const file of modules)
    await transform(files[file], {
      sourcefile: file,
      loader: 'js',
      format: 'esm',
      target: 'node24',
      logLevel: 'silent',
    })
  await build({
    entryPoints: modules,
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    outdir: 'dist',
    logLevel: 'silent',
    plugins: [
      {
        name: 'backend',
        setup(api) {
          api.onResolve({ filter: /.*/ }, (args) => {
            const spec = args.path
            if (isBuiltin(spec)) return { path: spec, external: true }
            if (args.importer && isExtensionFile(args.importer)) {
              if (spec.startsWith('.')) {
                throw Error(
                  '扩展 backend.mjs 位于独立数据目录，禁止相对路径导入（' +
                    spec +
                    '），请仅使用 Node 内置模块或通过 ctx.store / ctx.getSecret / ctx.pushCard 访问宿主能力',
                )
              }
              throw Error('外部依赖请使用 dependency() 加载 ' + spec)
            }
            const path = args.importer
              ? posix.join(posix.dirname(args.importer), spec)
              : posix.normalize(spec)
            if (args.importer && !spec.startsWith('.'))
              throw Error('外部依赖请使用 dependency() 加载 ' + spec)
            if (support.has(path)) return { path, external: true }
            if (!modules.includes(path)) throw Error('找不到模块 ' + path)
            return { path, namespace: 'backend' }
          })
          api.onLoad({ filter: /.*/, namespace: 'backend' }, (args) => ({
            contents: files[args.path],
            loader: 'js',
          }))
        },
      },
    ],
  })
}
export function ensureManaged() {
  if (site !== root || !process.send || process.env.OPENLIFE_MANAGED !== '1')
    throw Error('当前运行模式不支持在线应用后端更新，请通过 OpenLife 应用正常启动后再试')
}
function ancestorNodeModules(startDir) {
  const found = []
  if (!startDir) return found
  let curr = resolve(startDir)
  for (let depth = 0; depth < 8; depth++) {
    const candidate = join(curr, 'node_modules')
    if (existsSync(candidate)) found.push(candidate)
    const parent = dirname(curr)
    if (parent === curr) break
    curr = parent
  }
  return found
}
export function rehearsalReadGrants({
  base,
  libraries,
  realLibraries,
  rootDir = root,
  siteDir = site,
  extras,
}) {
  const dirs = [
    base,
    libraries,
    realLibraries,
    rootDir ? join(rootDir, 'node_modules') : null,
    siteDir ? join(siteDir, 'node_modules') : null,
    ...ancestorNodeModules(rootDir),
    ...ancestorNodeModules(siteDir),
    extras,
  ].filter(Boolean)
  return [...new Set(dirs)].map((dir) => '--allow-fs-read=' + dir)
}
export async function rehearse(files, output, { requireManaged = true, installDeps = true } = {}) {
  if (requireManaged) ensureManaged()
  if (installDeps) await installPackages(files[manifest])
  const base = mkdtempSync(join(root, '.openlife-trial-'))
  try {
    const data = join(base, 'data')
    mkdirSync(data)
    const save = (file, value) => {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, value)
    }
    for (const [file, value] of Object.entries(files)) save(target(file, base), value)
    const support = supportFiles(root)
    for (const file of [
      ...support.filter((file) => !Object.hasOwn(files, file)),
      'web/index.html',
      'web/mark.svg',
      'package.json',
    ])
      save(join(base, file), readFileSync(join(root, file)))
    for (const [name, value] of Object.entries(output)) save(join(base, 'dist', name), value)
    const libraries = resolve(dirname(fileURLToPath(import.meta.resolve('esbuild'))), '../..')
    const realLibraries = (() => {
      try {
        return realpathSync(libraries)
      } catch {
        return libraries
      }
    })()
    const extras = join(site, '.openlife-deps')
    const env = {
      SystemRoot: process.env.SystemRoot,
      PATH: '',
      HOME: data,
      USERPROFILE: data,
      TEMP: data,
      TMP: data,
      OPENLIFE_DATA: data,
      OPENLIFE_PACKAGES: extras,
      OPENLIFE_REHEARSAL: '1',
      ESBUILD_WORKER_THREADS: '0',
    }
    save(
      join(base, 'trial.mjs'),
      "import { simulate } from './server.mjs'\nawait simulate()\nconsole.log('OPENLIFE_CHECK_OK')\n",
    )
    // A second fresh process on the same disposable DB catches migrations that cannot be replayed.
    const readGrants = rehearsalReadGrants({ base, libraries, realLibraries, extras })
    for (let i = 0; i < 2; i++) {
      const { stdout } = await promisify(execFile)(
        process.execPath,
        ['--permission', ...readGrants, '--allow-fs-write=' + data, 'trial.mjs'],
        { cwd: base, env, windowsHide: true, timeout: 15000, killSignal: 'SIGKILL', maxBuffer: 256000 },
      )
      if (!stdout.includes('OPENLIFE_CHECK_OK')) throw Error('没有收到自检结果')
    }
  } catch (error) {
    throw Error('试运行失败，当前版本未变。' + (error.stderr || error.message).slice(0, 650))
  } finally {
    rmSync(base, { recursive: true, force: true, maxRetries: 3 })
  }
}

export async function runWorkspaceTests(wsDir) {
  const testDir = join(wsDir, 'tests')
  const candidates = existsSync(testDir)
    ? readdirSync(testDir)
        .filter((file) => file.endsWith('.test.mjs'))
        .sort()
        .map((file) => 'tests/' + file)
    : []
  if (!candidates.length) {
    return { passed: true, summary: '无可用测试文件', output: '' }
  }
  const data = mkdtempSync(join(wsDir, '.openlife-test-'))
  try {
    const env = {
      SystemRoot: process.env.SystemRoot,
      PATH: process.env.PATH,
      HOME: data,
      USERPROFILE: data,
      TEMP: data,
      TMP: data,
      OPENLIFE_DATA: data,
      ESBUILD_WORKER_THREADS: '0',
    }
    const { stdout, stderr } = await promisify(execFile)(
      process.execPath,
      ['--test', ...candidates],
      { cwd: wsDir, env, windowsHide: true, timeout: 30000, killSignal: 'SIGKILL', maxBuffer: 512000 },
    )
    const text = (stdout || stderr || '').trim()
    const summary =
      text
        .split('\n')
        .filter((l) => /pass|fail|tests /i.test(l))
        .slice(-4)
        .join(' · ') || '基础测试通过'
    return { passed: true, summary, output: text.slice(-2000) }
  } catch (error) {
    const output = String(error.stdout || error.stderr || error.message || '').trim()
    return { passed: false, summary: '工作区测试未通过', output: output.slice(-2500) }
  } finally {
    rmSync(data, { recursive: true, force: true, maxRetries: 3 })
  }
}
