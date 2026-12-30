// Stand-in for the three CLIs. Echo the model actually received as the reply.
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const [engine, log, mode, ...args] = process.argv.slice(2)
const model = args.includes('--model') ? args[args.indexOf('--model') + 1] : 'default'
const send = (packet) => console.log(JSON.stringify(packet))

if (args[0] === 'models') {
  appendFileSync(log, 'lookup\n')
  if (mode === 'offline') {
    console.error('private diagnostic')
    process.exitCode = 1
  } else if (mode !== 'empty-list') {
    console.log('gemini-4-neon-high\tGemini Neon (High)')
    console.log('claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)')
  }
} else if (args[0] === 'app-server') {
  if (mode === 'flags') appendFileSync(log, JSON.stringify(args) + '\n')
  let selected
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line)
    if (method === 'initialize') send({ id, result: {} })
    if (method === 'model/list')
      send({ id, result: { data: [{ model: 'codex-id', displayName: 'Demo Model', isDefault: true }] } })
    if (method === 'thread/start' || method === 'thread/resume') {
      selected = params.model
      send({ id, result: { thread: { id: 'thread' } } })
    }
    if (method === 'turn/start') {
      const turn = { id: 't', status: 'completed' }
      send({ id, result: { turn } })
      send({ method: 'item/completed', params: { threadId: 'thread', item: { type: 'agentMessage', text: selected } } })
      send({ method: 'turn/completed', params: { threadId: 'thread', turn } })
    }
  }
} else {
  if (mode === 'flags' && engine === 'codex') appendFileSync(log, JSON.stringify(args) + '\n')
  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue
    if (engine === 'antigravity') {
      if (mode === 'stale') {
        console.error('error: invalid model selection (--model "x")\nAvailable models:\n' + 'raw list\n'.repeat(400))
        process.exitCode = 1
        break
      }
      if (mode === 'flags') appendFileSync(log, JSON.stringify(args) + '\n')
      if (mode === 'denied') {
        send({
          event: 'result',
          result: {
            conversation_id: 'agy',
            status: 'SUCCESS',
            response: '',
            denied_actions: [{ action: 'mcp', display_name: 'McpTool' }],
          },
        })
        continue
      }
      const delta = (step_type, text_delta) => send({ event: 'step_update', step_update: { step_type, text_delta } })
      delta('tool', 'ignore tool output')
      if (mode !== 'empty') {
        delta('agent_response', model.slice(0, 2))
        delta('agent_response', model.slice(2))
      }
      const response = mode === 'final' ? 'final answer' : ' \n'
      send({ event: 'result', result: { conversation_id: 'agy', status: 'SUCCESS', response } })
    } else if (engine === 'claude') {
      process.stderr.write('[claude-code:unrecognized_')
      console.error('model] {"detail":"warning only"}')
      if (mode === 'error') {
        console.error('real failure')
        process.exitCode = 1
        break
      }
      if (mode === 'json-error') {
        send({ type: 'result', is_error: true, result: 'real failure' })
        process.exitCode = 1
        break
      }
      send({ type: 'result', session_id: 'claude', subtype: 'success', result: model })
    } else {
      send({ type: 'item.completed', item: { type: 'agent_message', text: model } })
    }
  }
  // A failing CLI exits even if its resident caller keeps stdin open.
  process.stdin.destroy()
}
