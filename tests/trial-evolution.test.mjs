import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { core, root } from '../lib/deployment.mjs'
import { supportFiles, validateBackend, rehearse } from '../lib/trial.mjs'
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

test('rehearse runs real codebase sources cleanly under --permission', async () => {
  const realSources = sources()
  await rehearse(
    realSources,
    { 'app.js': 'console.log("ok")', 'app.css': 'body{}' },
    { requireManaged: false, installDeps: false },
  )
})
