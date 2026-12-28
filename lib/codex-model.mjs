const modelKey = (value) => String(value ?? '').toLowerCase().replace(/[\s-]+/g, '')

export function resolveCodexModel(requested, models) {
  const available = models.filter((m) => typeof m?.model === 'string' && m.model.trim())
  if (!available.length) throw new Error('无法找到当前账号可用的 Codex 模型')

  const name = String(requested ?? '').trim()
  if (!name) return (available.find((m) => m.isDefault) || available[0]).model

  const exact = available.find((m) => m.model === name) || available.find((m) => m.id === name)
  if (exact) return exact.model

  const key = modelKey(name)
  const match = key && available.find((m) => modelKey(m.model) === key || modelKey(m.displayName) === key)
  if (match) return match.model

  const ids = available.map((m) => m.model).join('、')
  throw new Error(`当前账号不支持 Codex 模型「${name}」。可用的模型 ID：${ids}`)
}

export async function selectCodexModel(requested, rpc) {
  const models = []
  let cursor
  do {
    const page = await rpc('model/list', cursor ? { cursor } : {})
    if (!Array.isArray(page?.data)) throw new Error('无法读取当前账号的 Codex 模型列表')
    models.push(...page.data)
    cursor = page.nextCursor
  } while (cursor)
  return resolveCodexModel(requested, models)
}
