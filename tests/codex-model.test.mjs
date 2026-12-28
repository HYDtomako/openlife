import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveCodexModel, selectCodexModel } from '../lib/codex-model.mjs'

const models = [
  { model: 'gpt-6.2-sol', displayName: 'GPT-6.2 Sol' },
  { model: 'gpt-6.3-astra', displayName: 'GPT-6.3 Astra', isDefault: true },
]

test('Codex accepts display names and variations of case, spaces and hyphens', () => {
  assert.equal(resolveCodexModel('GPT-6.2 Sol', models), 'gpt-6.2-sol')
  for (const input of ['GPT-6.3 Astra', 'gpt-6.3 astra', '  GPT 6.3--ASTRA  ']) {
    assert.equal(resolveCodexModel(input, models), 'gpt-6.3-astra')
  }
  const aliases = [{ model: 'internal-v1', displayName: 'Demo Model' }]
  assert.equal(resolveCodexModel('demo-model', aliases), 'internal-v1')
  assert.equal(resolveCodexModel('Internal V1', aliases), 'internal-v1')
})

test('Codex prefers an exact model or id over a normalized display name', () => {
  const entries = [
    { model: 'first', displayName: 'Demo V2' },
    { model: 'demo-v2', id: 'second' },
  ]
  assert.equal(resolveCodexModel('demo-v2', entries), 'demo-v2')
  assert.equal(resolveCodexModel('second', entries), 'demo-v2')
})

test('Codex rejects unknown models with the requested name and available IDs', () => {
  assert.throws(() => resolveCodexModel('GPT-63 Astra', models), /GPT-63 Astra.*可用.*gpt-6\.2-sol.*gpt-6\.3-astra/)
  assert.throws(() => resolveCodexModel('---', [{ model: 'first' }]), /可用.*first/)
})

test('Codex uses the account default for blank input and falls back to the first model', () => {
  for (const input of ['', '   ', undefined]) {
    assert.equal(resolveCodexModel(input, models), 'gpt-6.3-astra')
  }
  assert.equal(resolveCodexModel('', [models[0], { model: 'second' }]), 'gpt-6.2-sol')
  assert.throws(() => resolveCodexModel('', []), /无法找到当前账号可用的 Codex 模型/)
})

test('Codex checks later model/list pages before matching a display name', async () => {
  const rpc = async (method, params) => {
    assert.equal(method, 'model/list')
    if (!params.cursor) return { data: [{ model: 'first', displayName: 'Demo V2' }], nextCursor: 'next' }
    assert.equal(params.cursor, 'next')
    return { data: [{ model: 'demo-v2' }] }
  }
  assert.equal(await selectCodexModel('demo-v2', rpc), 'demo-v2')
})
