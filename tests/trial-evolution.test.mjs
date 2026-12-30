import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { core, root } from '../lib/deployment.mjs'
import { supportFiles, validateBackend, rehearse, rehearsalReadGrants } from '../lib/trial.mjs'
import { sources } from '../lib/versions.mjs'

test('supportFiles discovers non-core lib modules with no overlap with core', () => {
  const discovered = supportFiles()
  assert.ok(discovered.includes('lib/deployment.mjs'))
  assert.ok(discovered.includes('lib/trial.mjs'))
  const expectedTopLevel = readdirSync(join(root, 'lib'))
    .filter((n) => n.endsWith('.mjs') && !n.endsWith('.test.mjs') && !n.startsWith('.'))
    .map((n) => 'lib/' + n)
    .filter((f) => !core.includes(f))
    .sort()
  for (const file of expectedTopLevel) {
    assert.ok(discovered.includes(file), `Expected top-level support file discovered: ${file}`)
  }
  for (const file of discovered) {
    assert.ok(file.startsWith('lib/'), `Expected POSIX lib/ prefix: ${file}`)
    assert.ok(file.endsWith('.mjs'), `Expected .mjs extension: ${file}`)
    assert.ok(!file.endsWith('.test.mjs'), `Expected test file excluded: ${file}`)
    assert.ok(!core.includes(file), `Expected no overlap with core: ${file}`)
  }
})

test('supportFiles and validateBackend dynamically discover new helpers and reject missing modules', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'openlife-support-test-'))
  try {
    mkdirSync(join(tempDir, 'lib', 'nested'), { recursive: true })
    writeFileSync(join(tempDir, 'lib', 'brand-new-helper.mjs'), 'export const ok = true\n')
    writeFileSync(join(tempDir, 'lib', 'nested', 'util.mjs'), 'export const util = 1\n')
    writeFileSync(join(tempDir, 'lib', '.ignored.mjs'), 'export const hidden = true\n')
    writeFileSync(join(tempDir, 'lib', 'foo.test.mjs'), 'export const skipped = true\n')
    writeFileSync(join(tempDir, 'lib', 'agent.mjs'), 'export const coreFile = true\n')

    const discovered = supportFiles(tempDir)
    assert.deepEqual(discovered, ['lib/brand-new-helper.mjs', 'lib/nested/util.mjs'])

    await validateBackend(
      {
        'lib/entry.mjs': "import { ok } from './brand-new-helper.mjs'\nexport const v = ok\n",
      },
      { base: tempDir },
    )

    await assert.rejects(
      validateBackend(
        {
          'lib/entry.mjs': "import { missing } from './nonexistent-mod.mjs'\nexport const v = missing\n",
        },
        { base: tempDir },
      ),
      /找不到模块/,
    )

    assert.deepEqual(supportFiles(join(tempDir, 'missing-root')), [])
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})

test('validateBackend accepts the real codebase sources', async () => {
  const realSources = sources()
  await validateBackend(realSources)
})

test('rehearsalReadGrants includes root and site node_modules junctions without duplicates', () => {
  const base = join(root, '.openlife-trial-demo')
  const bundled = join(tmpdir(), 'openlife-bundled', 'node_modules')
  const siteDir = join(tmpdir(), 'openlife-site')
  const extras = join(siteDir, '.openlife-deps')
  const grants = rehearsalReadGrants({
    base,
    libraries: bundled,
    realLibraries: bundled,
    rootDir: root,
    siteDir,
    extras,
  })
  for (const required of [
    '--allow-fs-read=' + base,
    '--allow-fs-read=' + bundled,
    '--allow-fs-read=' + join(root, 'node_modules'),
    '--allow-fs-read=' + join(siteDir, 'node_modules'),
    '--allow-fs-read=' + extras,
  ]) {
    assert.ok(grants.includes(required), 'missing grant: ' + required)
  }
  assert.equal(new Set(grants).size, grants.length, 'grants must not contain duplicates')

  const outer = mkdtempSync(join(tmpdir(), 'openlife-wt-ancestor-'))
  try {
    const outerModules = join(outer, 'node_modules')
    const ws1 = join(outer, '.openlife-worktrees', 'ws1')
    mkdirSync(outerModules, { recursive: true })
    mkdirSync(ws1, { recursive: true })
    const wsGrants = rehearsalReadGrants({
      base: join(ws1, '.openlife-trial-1'),
      libraries: bundled,
      realLibraries: bundled,
      rootDir: ws1,
      siteDir: ws1,
      extras,
    })
    assert.ok(
      wsGrants.includes('--allow-fs-read=' + outerModules),
      'worktree rehearsal grants must include ancestor node_modules',
    )
  } finally {
    rmSync(outer, { recursive: true, force: true })
  }
})

test('rehearse runs real codebase sources cleanly under --permission', async () => {
  const realSources = sources()
  await rehearse(
    realSources,
    { 'app.js': 'console.log("ok")', 'app.css': 'body{}' },
    { requireManaged: false, installDeps: false },
  )
})
