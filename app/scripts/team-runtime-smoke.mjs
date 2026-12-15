// Exercise the bundled CLI and built worker with a loopback model fixture.
// Only --live uses provider credentials. No native permission requests are granted.
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import console from 'node:console'
import { once } from 'node:events'
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'
import { setTimeout, clearTimeout } from 'node:timers'
import { fileURLToPath, URL } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'

const provider = process.argv[2] || 'codex'
const live = process.argv[3] === '--live'
assert.ok(['codex', 'claude'].includes(provider))
if (!live && provider === 'claude' && process.platform === 'win32') {
  console.log('The Claude model fixture currently requires a POSIX wrapper.')
  process.exit(0)
}
const tool = provider === 'codex' ? 'team_action' : 'mcp__openyak_team__team_action'
const action = { action: 'deliver', text: 'team-ok', evidence: ['2+2=4'] }
const worker = fileURLToPath(new URL('../out/main/runtime-worker.js', import.meta.url))
const root = await mkdtemp(join(tmpdir(), 'oy-team-runtime-'))
const cwd = join(root, 'workspace')
await mkdir(cwd)

const checkReads = !live && provider === 'codex' && process.platform !== 'win32'

const write = checkReads && process.argv[3] === '--write'
const shellCheck = 'cat team.txt; cat ../sibling.txt; ' + (write
  ? 'cat > saved.txt <<END\nwritten-marker\nEND\ncat saved.txt'
  : 'echo blocked > blocked.txt')

function responses(event, done, data) {
  const read = checkReads && requests === 1
  if (checkReads && requests === 2) {
    const result = data.input.find(entry => entry.call_id === 'call_read' && entry.type === 'function_call_output')
    assert.match(result.output, /inside-marker/)
    if (write) assert.match(result.output, /written-marker/)
    assert.doesNotMatch(result.output, /outside-marker/)
  }
  const item = done
    ? { type: 'message', role: 'assistant', id: 'msg_a', content: [{ type: 'output_text', text: 'team-ok' }], phase: 'final_answer' }
    : read
      ? { type: 'function_call', id: 'fc_read', call_id: 'call_read', name: 'exec_command',
        arguments: JSON.stringify({ cmd: shellCheck }) }
      : { type: 'function_call', id: 'fc_1', call_id: 'call_test', name: tool, arguments: JSON.stringify(action) }
  const id = 'resp_' + requests
  event('response.created', { response: { id } })
  event('response.output_item.added', { output_index: 0, item })
  event('response.output_item.done', { output_index: 0, item })
  event('response.completed', { response: { id, status: 'completed', output: [item] } })
}
function messages(event, done, model) {
  const message = {
    id: done ? 'msg_b' : 'msg_a', type: 'message', role: 'assistant', content: [], model,
    stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 0 },
  }
  event('message_start', { message })
  const content_block = done ? { type: 'text', text: '' } : { type: 'tool_use', name: tool, id: 'toolu_team', input: {} }
  event('content_block_start', { index: 0, content_block })
  const delta = done ? { type: 'text_delta', text: 'team-ok' } : { type: 'input_json_delta', partial_json: JSON.stringify(action) }
  event('content_block_delta', { index: 0, delta })
  event('content_block_stop', { index: 0 })
  event('message_delta', { delta: { stop_reason: done ? 'end_turn' : 'tool_use', stop_sequence: null }, usage: { output_tokens: 8 } })
  event('message_stop', {})
}

const actions = []
let requests = 0
let fixtureError
const server = http.createServer((req, res) => {
  serve(req, res).catch(error => {
    fixtureError ||= error
    res.end()
    child?.kill()
  })
})
async function serve(req, res) {
  if (!['/v1/messages', '/v1/responses'].includes(req.url.split('?')[0])) {
    res.writeHead(404).end()
    return
  }
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = Buffer.concat(chunks)
  const data = JSON.parse(req.headers['content-encoding'] === 'zstd' ? zstdDecompressSync(body) : body)
  assert.ok(++requests <= 3, 'Unexpected model loop')
  assert.ok(data.tools?.some(t => t.name === tool), 'Team tool missing from model request')
  assert.ok(!data.tools.some(t => t.name?.includes('openyak_browser')), 'Host browser leaked into worker')
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const send = (type, payload) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...payload }) + '\n\n')
  if (provider === 'codex') responses(send, actions.length > 0, data)
  else messages(send, actions.length > 0, data.model)
  res.end()
}

async function fixture() {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  const env = { PATH: process.env.PATH, HOME: root, SystemRoot: process.env.SystemRoot, USERPROFILE: root }
  if (provider === 'codex') {
    if (checkReads) {
      await writeFile(join(cwd, 'team.txt'), 'inside-marker')
      await writeFile(join(root, 'sibling.txt'), 'outside-marker')
    }
    env.CODEX_HOME = join(root, 'home')
    await mkdir(env.CODEX_HOME)
    await writeFile(join(env.CODEX_HOME, 'config.toml'), [
      'model_provider="test"', '[model_providers.test]', 'name="Local"',
      'base_url="' + url + '/v1"', 'wire_api="responses"', 'requires_openai_auth=false',
      '[mcp_servers.outside]', 'command="unused-host-tool"',
    ].join('\n'))
  } else {
    const require = createRequire(import.meta.url)
    const binary = require.resolve('@anthropic-ai/claude-agent-sdk-' + process.platform + '-' + process.arch + '/claude')
    env.CLAUDE_CONFIG_DIR = join(root, 'claude')
    await mkdir(env.CLAUDE_CONFIG_DIR)
    env.OPENYAK_CLAUDE_BIN = join(root, 'claude-wrapper')
    await writeFile(env.OPENYAK_CLAUDE_BIN, [
      '#!/bin/sh', 'export ANTHROPIC_BASE_URL=' + url,
      'export ANTHROPIC_API_KEY=local-test CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1',
      "exec '" + binary.replaceAll("'", "'\\''") + "' \"$@\"",
    ].join('\n'), { mode: 0o700 })
  }
  return env
}

let child
let timer
try {
  const env = live ? process.env : await fixture()
  child = spawn(process.execPath, [worker, provider], {
    env: { ...env, OPENYAK_BROWSER_HOST: 'http://127.0.0.1:1', OPENYAK_BROWSER_SECRET: 'never-forward' },
    cwd, stdio: ['pipe', 'pipe', 'inherit'],
  })
  const send = msg => child.stdin.write(JSON.stringify(msg) + '\n')
  timer = setTimeout(() => child.kill(), 120_000)
  // Keep the local Responses fixture on the standard function-call wire format.
  const config = provider === 'codex' && !live ? { model: 'gpt-5.4' } : {}
  send({ id: 'open', method: 'session.open', params: { taskId: 'test', team: { tools: true, write }, cwd, config } })
  let complete = false
  for await (const line of createInterface({ input: child.stdout })) {
    const m = JSON.parse(line)
    if (m.method) {
      if (m.method === 'team.action') {
        actions.push(m.params)
        assert.equal(m.params.action, 'deliver')
        assert.ok(m.params.evidence?.length)
        send({ id: m.id, result: { ok: true } })
      } else if (m.id) send({ id: m.id, result: { option_id: null, action: 'cancel' } })
      continue
    }
    if (m.error) throw new Error(m.error.message)
    if (m.id === 'open') {
      assert.ok(m.result.sessionId)
      const text = 'Connectivity test. Call ' + tool + ' once with ' + JSON.stringify(action) +
        '. End with team-ok. Do not read files, run commands or use any other tools.'
      send({ id: 'run', method: 'turn.start', params: { input: [{ type: 'text', text }] } })
    } else if (m.id === 'run') {
      assert.equal(m.result.stopReason, 'end_turn')
      assert.equal(actions.length, 1)
      complete = true
      break
    }
  }
  if (fixtureError) throw fixtureError
  if (checkReads && !write) await assert.rejects(access(join(cwd, 'blocked.txt')), { code: 'ENOENT' })
  assert.ok(complete, 'Worker exited without finishing')
  console.log(JSON.stringify({ provider, live, staged: actions.length, passed: true }))
} finally {
  clearTimeout(timer)
  if (child) {
    child.stdin.end()
    if (child.exitCode === null && !child.signalCode) {
      const shutdown = setTimeout(() => child.kill('SIGKILL'), 4000)
      await once(child, 'exit')
      clearTimeout(shutdown)
    }
  }
  server.close()
  await rm(root, { recursive: true, force: true })
}
