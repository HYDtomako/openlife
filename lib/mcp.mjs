// Private loopback endpoint per CLI. The transport lives as long as the process,
// authority only lasts for the current turn and is gated dynamically per turn.
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'

export async function startBridge(_definitions = []) {
  const token = randomBytes(32).toString('hex')
  const bridge = { token, current: null }
  const http = createServer({ requestTimeout: 30000, headersTimeout: 15000 }, async (req, res) => {
    const stop = (code) => {
      res.writeHead(code)
      res.end()
    }
    if (
      req.headers.host !== address ||
      req.headers.origin ||
      req.url !== '/mcp' ||
      req.headers.authorization !== 'Bearer ' + token
    )
      return stop(403)
    if (req.method !== 'POST') return stop(405)
    if (!req.headers['content-type']?.startsWith('application/json')) return stop(415)
    const turn = bridge.current
    let id = null
    const send = (data) => {
      if (res.destroyed || res.writableEnded) return
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id, ...data }))
    }
    try {
      let body = ''
      req.setEncoding('utf8')
      for await (const chunk of req) {
        body += chunk
        if (body.length > 300000) return stop(413)
      }
      const p = JSON.parse(body)
      if (p.jsonrpc !== '2.0' || typeof p.method !== 'string') return stop(400)
      if (p.id == null) return stop(202)
      id = p.id
      if (p.method === 'initialize')
        return send({
          result: {
            protocolVersion: ['2025-03-26', '2025-06-18', '2025-11-25'].includes(p.params?.protocolVersion)
              ? p.params.protocolVersion
              : '2025-03-26',
            capabilities: { tools: {} },
            serverInfo: { name: 'openlife', version: '1.0.0' },
          },
        })
      if (p.method === 'ping') return send({ result: {} })
      if (p.method === 'tools/list') {
        const list =
          bridge.current && Array.isArray(bridge.current.definitions)
            ? bridge.current.definitions
            : []
        return send({ result: { tools: list } })
      }
      if (p.method !== 'tools/call') return send({ error: { code: -32601, message: 'Unknown method' } })
      const result = (text, isError = false) =>
        send({ result: { content: [{ type: 'text', text }], isError } })
      try {
        if (!turn) throw Error('本轮为只读模式，不可调用写工具')
        if (turn !== bridge.current) throw Error('本次授权已结束')
        const name = p.params?.name
        if (Array.isArray(turn.definitions) && !turn.definitions.some((d) => d.name === name)) {
          throw Error('本轮未授权调用该工具：' + String(name || ''))
        }
        const answer = await turn.call(name, p.params?.arguments ?? {})
        if (turn !== bridge.current) throw Error('本次授权已结束')
        result(JSON.stringify(answer))
      } catch (e) {
        result(String(e.message).slice(0, 700), true)
      }
    } catch {
      send({ error: { code: -32700, message: 'Invalid JSON' } })
    }
  })
  http.setTimeout(0)
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  const address = '127.0.0.1:' + http.address().port
  http.unref()
  bridge.url = 'http://' + address + '/mcp'
  bridge.close = () => {
    bridge.current = null
    http.close()
    http.closeAllConnections()
  }
  return bridge
}
