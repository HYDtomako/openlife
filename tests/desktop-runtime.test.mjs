import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'

const require = createRequire(import.meta.url)
const {
  buildChildEnv,
  buildNodePath,
  ensureRuntime,
  hasRollbackTarget,
  resetRuntimeToBaseline,
  resolvePort,
} = require('../desktop/runtime.cjs')

test('packaged desktop runtime stages writable copy with tests, preserves backend on upgrade, and cleans evolved artifacts on reset', () => {
  const base = mkdtempSync(join(tmpdir(), 'openlife-desktop-test-'))
  const oldData = process.env.OPENLIFE_DATA
  try {
    const appRoot = join(base, 'user-openlife')
    const dataDir = join(appRoot, 'data')
    const resourcesPath = join(base, 'resources')
    const runtimeRes = join(resourcesPath, 'runtime')
    const templateDir = join(runtimeRes, 'template')
    const nodeDir = join(runtimeRes, 'node')
    const modsDir = join(runtimeRes, 'node_modules')

    mkdirSync(join(templateDir, 'lib'), { recursive: true })
    mkdirSync(join(templateDir, 'web'), { recursive: true })
    mkdirSync(join(templateDir, 'dist'), { recursive: true })
    mkdirSync(join(templateDir, 'tests'), { recursive: true })
    mkdirSync(nodeDir, { recursive: true })
    mkdirSync(join(modsDir, 'sample-pkg'), { recursive: true })

    const nodeBin = process.platform === 'win32' ? 'node.exe' : 'node'
    writeFileSync(join(nodeDir, nodeBin), 'stub')
    writeFileSync(join(templateDir, 'package.json'), '{"name":"openlife","version":"0.1.0"}')
    writeFileSync(join(templateDir, 'supervisor.mjs'), '// v1')
    writeFileSync(join(templateDir, 'server.mjs'), '// server v1')
    writeFileSync(join(templateDir, 'dist', 'app.js'), 'console.log(1)')
    writeFileSync(join(templateDir, 'dist', 'app.css'), 'body{}')
    writeFileSync(join(templateDir, 'tests', 'smoke.test.mjs'), '// test v1')
    writeFileSync(join(templateDir, '.template-manifest.json'), JSON.stringify({ version: '0.1.0', hash: 'h1' }))
    writeFileSync(join(modsDir, 'sample-pkg', 'index.js'), 'export default 1')

    process.env.OPENLIFE_DATA = dataDir
    const info1 = ensureRuntime({ isPackaged: true, resourcesPath, devRoot: base })
    assert.equal(info1.isDev, false)
    assert.equal('modelsDir' in info1, false)
    assert.equal(readFileSync(join(info1.runtimeDir, 'server.mjs'), 'utf8'), '// server v1')
    assert.equal(readFileSync(join(info1.runtimeDir, 'tests', 'smoke.test.mjs'), 'utf8'), '// test v1')
    assert.equal(existsSync(join(info1.runtimeDir, 'node_modules', 'sample-pkg', 'index.js')), true)

    // Self-evolved edits persist across restarts on the same template hash.
    writeFileSync(join(info1.runtimeDir, 'server.mjs'), '// evolved')
    writeFileSync(join(info1.runtimeDir, 'backend', 'custom.mjs'), 'export const ok = true\n')
    mkdirSync(join(info1.runtimeDir, '.openlife-deps', 'pkg'), { recursive: true })
    writeFileSync(join(info1.runtimeDir, '.openlife-deps', 'pkg', 'index.js'), 'export default 1\n')
    mkdirSync(join(info1.runtimeDir, '.openlife-worktrees', 'wt1'), { recursive: true })
    writeFileSync(join(info1.runtimeDir, '.openlife-worktrees', 'wt1', 'note.txt'), 'temp')
    writeFileSync(join(dataDir, 'keep.txt'), 'personal-data')

    ensureRuntime({ isPackaged: true, resourcesPath, devRoot: base })
    assert.equal(readFileSync(join(info1.runtimeDir, 'server.mjs'), 'utf8'), '// evolved')

    // Normal version upgrade updates managed template files and tests, while preserving runtime/backend/.
    writeFileSync(join(templateDir, 'server.mjs'), '// server v2')
    writeFileSync(join(templateDir, 'tests', 'smoke.test.mjs'), '// test v2')
    writeFileSync(join(templateDir, '.template-manifest.json'), JSON.stringify({ version: '0.2.0', hash: 'h2' }))
    ensureRuntime({ isPackaged: true, resourcesPath, devRoot: base })
    assert.equal(readFileSync(join(info1.runtimeDir, 'server.mjs'), 'utf8'), '// server v2')
    assert.equal(readFileSync(join(info1.runtimeDir, 'tests', 'smoke.test.mjs'), 'utf8'), '// test v2')
    assert.equal(existsSync(join(appRoot, 'runtime-backups')), true)
    assert.equal(readFileSync(join(info1.runtimeDir, 'backend', 'custom.mjs'), 'utf8'), 'export const ok = true\n')

    // Factory baseline reset clears runtime/backend/, .openlife-deps/, and .openlife-worktrees/ while keeping data/.
    writeFileSync(join(info1.runtimeDir, 'server.mjs'), '// evolved-v2')
    resetRuntimeToBaseline(info1)
    assert.equal(readFileSync(join(info1.runtimeDir, 'server.mjs'), 'utf8'), '// server v2')
    assert.equal(readFileSync(join(info1.runtimeDir, 'tests', 'smoke.test.mjs'), 'utf8'), '// test v2')
    assert.equal(readFileSync(join(dataDir, 'keep.txt'), 'utf8'), 'personal-data')
    assert.equal(existsSync(join(info1.runtimeDir, 'backend')), true)
    assert.equal(existsSync(join(info1.runtimeDir, 'backend', 'custom.mjs')), false)
    assert.equal(existsSync(join(info1.runtimeDir, '.openlife-deps')), false)
    assert.equal(existsSync(join(info1.runtimeDir, '.openlife-worktrees')), false)

    // Dev mode runtime info also omits legacy modelsDir.
    const devInfo = ensureRuntime({ isPackaged: false, resourcesPath, devRoot: base })
    assert.equal(devInfo.isDev, true)
    assert.equal('modelsDir' in devInfo, false)
  } finally {
    if (oldData === undefined) delete process.env.OPENLIFE_DATA
    else process.env.OPENLIFE_DATA = oldData
    rmSync(base, { recursive: true, force: true })
  }
})

test('buildChildEnv prepends bundled node directory to PATH without legacy models env', () => {
  const bundledNode = join(tmpdir(), 'openlife-bundled-node', process.platform === 'win32' ? 'node.exe' : 'node')
  const nodeDir = dirname(bundledNode)
  const existingPath = [join(tmpdir(), 'bin-a'), join(tmpdir(), 'bin-b')].join(delimiter)

  const env = buildChildEnv({
    nodeExec: bundledNode,
    dataDir: join(tmpdir(), 'openlife-data'),
    port: 4317,
    baseEnv: { Path: existingPath, CUSTOM: '1' },
  })

  assert.equal(env.OPENLIFE_DESKTOP, '1')
  assert.equal(env.OPENLIFE_PORT, '4317')
  assert.equal(env.OPENLIFE_MODELS, undefined)
  assert.equal(env.CUSTOM, '1')
  assert.equal(env.Path, undefined)
  assert.equal(env.PATH.split(delimiter)[0], nodeDir)
  assert.equal(env.PATH, [nodeDir, existingPath].join(delimiter))

  // Does not duplicate nodeDir if already present in PATH.
  const deduped = buildNodePath(bundledNode, { PATH: env.PATH })
  assert.equal(deduped, env.PATH)

  // Bare executable name does not prepend ".".
  const bare = buildNodePath('node.exe', { PATH: existingPath })
  assert.equal(bare, existingPath)
})

test('hasRollbackTarget reports true only when an actual rollback version or pending update exists', () => {
  const base = mkdtempSync(join(tmpdir(), 'openlife-rollback-test-'))
  try {
    const runtimeDir = join(base, 'runtime')
    const dataDir = join(base, 'data')
    const versionsDir = join(dataDir, 'versions')
    mkdirSync(runtimeDir, { recursive: true })
    mkdirSync(versionsDir, { recursive: true })

    writeFileSync(join(runtimeDir, 'server.mjs'), '// v1')
    assert.equal(hasRollbackTarget({ runtimeDir, dataDir }), false)

    // Single saved snapshot identical to disk -> nothing to roll back to.
    const id1 = '11111111-1111-4111-8111-111111111111'
    writeFileSync(join(versionsDir, id1 + '.json'), JSON.stringify({ 'server.mjs': '// v1' }))
    writeFileSync(
      join(versionsDir, 'history.json'),
      JSON.stringify({ site: runtimeDir, rows: [{ id: id1, source: 's1', failed: false }] }),
    )
    assert.equal(hasRollbackTarget({ runtimeDir, dataDir }), false)

    // Disk diverges from the saved good snapshot -> rollback target exists.
    writeFileSync(join(runtimeDir, 'server.mjs'), '// broken')
    assert.equal(hasRollbackTarget({ runtimeDir, dataDir }), true)

    // Restore match and add a second valid snapshot -> rollback target exists.
    writeFileSync(join(runtimeDir, 'server.mjs'), '// v1')
    const id2 = '22222222-2222-4222-8222-222222222222'
    writeFileSync(join(versionsDir, id2 + '.json'), JSON.stringify({ 'server.mjs': '// v0' }))
    writeFileSync(
      join(versionsDir, 'history.json'),
      JSON.stringify({
        site: runtimeDir,
        rows: [
          { id: id1, source: 's1', failed: false },
          { id: id2, source: 's0', failed: false },
        ],
      }),
    )
    assert.equal(hasRollbackTarget({ runtimeDir, dataDir }), true)

    // Pending update journal also enables rollback.
    rmSync(versionsDir, { recursive: true, force: true })
    assert.equal(hasRollbackTarget({ runtimeDir, dataDir }), false)
    mkdirSync(join(dataDir, 'updates'), { recursive: true })
    writeFileSync(join(dataDir, 'updates', 'pending.json'), JSON.stringify({ id: id1, site: runtimeDir }))
    assert.equal(hasRollbackTarget({ runtimeDir, dataDir }), true)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('hasRollbackTarget enforces templateHash isolation and resolves web/*.js and data/extensions/* paths', () => {
  const base = mkdtempSync(join(tmpdir(), 'openlife-rollback-ext-test-'))
  try {
    const runtimeDir = join(base, 'runtime')
    const dataDir = join(base, 'data')
    const versionsDir = join(dataDir, 'versions')
    mkdirSync(join(runtimeDir, 'web'), { recursive: true })
    mkdirSync(join(dataDir, 'extensions', 'demo'), { recursive: true })
    mkdirSync(versionsDir, { recursive: true })

    writeFileSync(join(runtimeDir, '.template-manifest.json'), JSON.stringify({ version: '0.1.0', hash: 'h1' }))
    writeFileSync(join(runtimeDir, 'server.mjs'), '// v1')
    writeFileSync(join(runtimeDir, 'web', 'host.js'), 'export const host = 1')
    writeFileSync(join(dataDir, 'extensions', 'demo', 'manifest.json'), '{"id":"demo"}')

    const id1 = '11111111-1111-4111-8111-111111111111'
    const id2 = '22222222-2222-4222-8222-222222222222'
    writeFileSync(
      join(versionsDir, id1 + '.json'),
      JSON.stringify({
        'server.mjs': '// v1',
        'host.js': 'export const host = 1',
        'extensions/demo/manifest.json': '{"id":"demo"}',
      }),
    )
    writeFileSync(join(versionsDir, id2 + '.json'), JSON.stringify({ 'server.mjs': '// v0' }))

    // Matching templateHash + matching web/host.js + matching data/extensions/demo/manifest.json -> false
    writeFileSync(
      join(versionsDir, 'history.json'),
      JSON.stringify({
        site: runtimeDir,
        templateHash: 'h1',
        rows: [{ id: id1, source: 's1', failed: false }],
      }),
    )
    assert.equal(hasRollbackTarget({ runtimeDir, dataDir }), false)

    // Diverged web/host.js -> true
    writeFileSync(join(runtimeDir, 'web', 'host.js'), 'export const host = 2')
    assert.equal(hasRollbackTarget({ runtimeDir, dataDir }), true)
    writeFileSync(join(runtimeDir, 'web', 'host.js'), 'export const host = 1')
    assert.equal(hasRollbackTarget({ runtimeDir, dataDir }), false)

    // Diverged data/extensions/demo/manifest.json -> true
    writeFileSync(join(dataDir, 'extensions', 'demo', 'manifest.json'), '{"id":"demo","title":"v2"}')
    assert.equal(hasRollbackTarget({ runtimeDir, dataDir }), true)
    writeFileSync(join(dataDir, 'extensions', 'demo', 'manifest.json'), '{"id":"demo"}')

    // Mismatched templateHash returns false even with multiple history rows
    writeFileSync(
      join(versionsDir, 'history.json'),
      JSON.stringify({
        site: runtimeDir,
        templateHash: 'h1',
        rows: [
          { id: id1, source: 's1', failed: false },
          { id: id2, source: 's0', failed: false },
        ],
      }),
    )
    assert.equal(hasRollbackTarget({ runtimeDir, dataDir }), true)
    writeFileSync(join(runtimeDir, '.template-manifest.json'), JSON.stringify({ version: '0.2.0', hash: 'h2' }))
    assert.equal(hasRollbackTarget({ runtimeDir, dataDir }), false)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('resolvePort allocates an available loopback port when preferred is unused', async () => {
  const base = mkdtempSync(join(tmpdir(), 'openlife-port-test-'))
  try {
    const res = await resolvePort(base, 0)
    assert.equal(res.existing, false)
    assert.ok(res.port > 0)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})
