import { existsSync, readFileSync, mkdirSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { isBuiltin } from 'node:module'
import { manifest, site, version } from './deployment.mjs'

export function packages(raw = '{}') {
  const deps = JSON.parse(raw)
  if (!deps || typeof deps !== 'object' || Array.isArray(deps) || Object.keys(deps).length > 40)
    throw Error('依赖声明无效')
  for (const [name, v] of Object.entries(deps)) {
    if (
      !/^(?:@[a-z0-9][a-z0-9_-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name) ||
      isBuiltin(name) ||
      name.length > 150 ||
      typeof v !== 'string' ||
      !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(v)
    )
      throw Error('请使用 npm 包名和确切的稳定版本号')
  }
  return Object.fromEntries(Object.entries(deps).sort(([a], [b]) => a.localeCompare(b)))
}
function directory(deps) {
  return join(process.env.OPENLIFE_PACKAGES || join(site, '.openlife-deps'), version(deps))
}
export async function dependency(name) {
  const deps = packages(readFileSync(join(site, manifest), 'utf8'))
  if (!Object.hasOwn(deps, name)) throw Error('未声明依赖 ' + name)
  const loader = await import(pathToFileURL(join(directory(deps), 'load.mjs')).href)
  return loader.load(name)
}
// Reusable per-version installs, never mutate the application's own dependency tree.
export async function installPackages(raw) {
  const deps = packages(raw)
  if (!Object.keys(deps).length) return
  const dest = directory(deps)
  if (existsSync(join(dest, 'load.mjs'))) return
  const npm = [
    join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'),
    resolve(dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js'),
  ].find((p) => existsSync(p))
  if (!npm) throw Error('找不到 npm，未应用修改')
  const dir = dest + '-' + randomUUID()
  mkdirSync(dir, { recursive: true })
  try {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ private: true, dependencies: deps }))
    writeFileSync(join(dir, 'empty.npmrc'), '')
    await promisify(execFile)(
      process.execPath,
      [
        npm,
        'install',
        '--prefix',
        dir,
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--fetch-retries=1',
        '--registry=https://registry.npmjs.org',
        '--userconfig=' + join(dir, 'empty.npmrc'),
      ],
      {
        timeout: 90000,
        windowsHide: true,
        cwd: dir,
        env: {
          SystemRoot: process.env.SystemRoot,
          PATH: dirname(process.execPath),
          HOME: dir,
          USERPROFILE: dir,
          TEMP: dir,
          TMP: dir,
        },
      },
    )
    for (const [name, v] of Object.entries(deps)) {
      if (JSON.parse(readFileSync(join(dir, 'node_modules', name, 'package.json'), 'utf8')).version !== v)
        throw Error('依赖版本不匹配')
    }
    writeFileSync(join(dir, 'load.mjs'), 'export const load = name => import(name)\n')
    renameSync(dir, dest)
  } catch (error) {
    rmSync(dir, { recursive: true, force: true })
    throw Error('安装后端依赖失败，未切换版本。' + error.message.slice(-320))
  }
}
