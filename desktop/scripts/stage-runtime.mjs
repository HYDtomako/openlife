import { createHash } from 'node:crypto'
import {
  cpSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const desktopDir = resolve(scriptDir, '..')
const projectRoot = resolve(desktopDir, '..')
const stageDir = join(desktopDir, 'stage')
const runtimeDir = join(stageDir, 'runtime')
const templateDir = join(runtimeDir, 'template')
const nodeDir = join(runtimeDir, 'node')
const nodeModulesDest = join(runtimeDir, 'node_modules')
const assetsDir = join(desktopDir, 'assets')

const requiredFiles = [
  'package.json',
  'server.mjs',
  'supervisor.mjs',
  'launcher.mjs',
  'build.mjs',
  'dist/app.js',
  'dist/app.css',
]

for (const rel of requiredFiles) {
  if (!existsSync(join(projectRoot, rel))) {
    throw new Error(`缺少必需文件 ${rel}，请先在根目录运行 node build.mjs`)
  }
}

mkdirSync(assetsDir, { recursive: true })
for (const [src, dest] of [
  [join(projectRoot, 'OpenLife.ico'), join(assetsDir, 'OpenLife.ico')],
  [join(projectRoot, 'web', 'mark.svg'), join(assetsDir, 'mark.svg')],
]) {
  if (existsSync(src)) copyFileSync(src, dest)
}

rmSync(stageDir, { recursive: true, force: true })
mkdirSync(templateDir, { recursive: true })
mkdirSync(nodeDir, { recursive: true })

const nodeBinaryName = process.platform === 'win32' ? 'node.exe' : 'node'
copyFileSync(process.execPath, join(nodeDir, nodeBinaryName))

const rootFiles = [
  'package.json',
  'server.mjs',
  'supervisor.mjs',
  'launcher.mjs',
  'build.mjs',
]
for (const file of rootFiles) {
  copyFileSync(join(projectRoot, file), join(templateDir, file))
}

for (const dir of ['lib', 'web', 'dist']) {
  cpSync(join(projectRoot, dir), join(templateDir, dir), { recursive: true })
}

if (existsSync(join(projectRoot, 'tests'))) {
  cpSync(join(projectRoot, 'tests'), join(templateDir, 'tests'), {
    recursive: true,
    filter: (src) => basename(src) !== 'desktop-runtime.test.mjs',
  })
}

mkdirSync(join(templateDir, 'backend'), { recursive: true })

const hash = createHash('sha256')
function walkHash(dir, prefix = '') {
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name)
    const rel = prefix ? `${prefix}/${name}` : name
    const st = statSync(full)
    if (st.isDirectory()) walkHash(full, rel)
    else {
      hash.update(rel)
      hash.update('\0')
      hash.update(readFileSync(full))
      hash.update('\0')
    }
  }
}
walkHash(templateDir)

const pkg = JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8'))
writeFileSync(
  join(templateDir, '.template-manifest.json'),
  JSON.stringify(
    {
      version: pkg.version,
      nodeVersion: process.version,
      hash: hash.digest('hex'),
      builtAt: new Date().toISOString(),
    },
    null,
    2,
  ),
)

cpSync(join(projectRoot, 'node_modules'), nodeModulesDest, {
  recursive: true,
  filter: (src) => !src.includes(`${join('node_modules', '.cache')}`),
})

console.log(`OpenLife 桌面运行时已准备就绪: ${runtimeDir}`)
console.log(`内置 Node 版本: ${process.version}`)
