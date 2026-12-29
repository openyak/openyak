import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { canPresentRequest, checkRendererMethod, HostRequests } from '../src/main/host-requests.ts'
import { TeamHost } from '../src/main/team-host.ts'
import type { TeamSnapshot } from '../src/shared/team'

const exec = promisify(execFile)
const cli = fileURLToPath(new URL('../scripts/openyak-team.mjs', import.meta.url))
const scope = { project_id: 'p1', bot_id: 'b1', allow_goals: false }

function fixture() {
  const calls: { method: string; params: unknown }[] = []
  const data = {
    project_id: scope.project_id, settings: { enabled: true },
    bots: [{ id: 'b1', paused: false, archived: false, memory: 'private', revision: 3 }],
    goals: [{ id: 'g', owner_id: 'b1', summary: 'private' }],
    messages: [{ bot_id: 'b1', role: 'bot', text: 'private' }],
  } as TeamSnapshot
  const request = async (method: string, params: unknown) => {
    calls.push({ method, params })
    const p = params as Record<string, string>
    if (method === 'goal.create')
      data.goals.push({ owner_id: 'b1', version: 1, client_id: p.client_id, status: 'queued', result: 'private',
        objective: 'private', workspace: 'private' } as TeamSnapshot['goals'][number])
    if (method === 'dialog.send')
      data.messages.push({ role: 'bot', text: 'answer', bot_id: p.bot_id,
        client_id: p.client_id } as TeamSnapshot['messages'][number])
    return data
  }
  return { calls, data, request }
}

test('background settings persist, access is off by default and restricted to one active Bot', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'team-settings-'))
  const { request, data } = fixture()
  const host = new TeamHost(dir, false, request)
  t.after(async () => { host.close(); await rm(dir, { recursive: true, force: true }) })
  assert.deepEqual(host.state, { notifications: false, background: false, custom_cli: false, access: null })
  await assert.rejects(host.set({ background: 'yes' as unknown as boolean }))
  await assert.rejects(host.set({ access: { ...scope, bot_id: 'other' } }))
  await assert.rejects(host.set({ access: { ...scope, project_id: 'other' } }))
  const state = await host.set({ background: true, notifications: true, access: scope })
  assert.ok(state.access)
  const file = state.access.file
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o077, 0)
  const saved = new TeamHost(dir, true, request)
  assert.deepEqual(saved.state, { notifications: true, background: true, custom_cli: true, access: null })
  saved.close()
  host.check('other')
  assert.ok(host.state.access)
  data.bots[0].paused = true
  host.check('p1', data)
  assert.equal(host.state.access, null)
  assert.equal(existsSync(file), false)
  await assert.rejects(host.set({ access: scope }))
})

test('ephemeral CLI scope rejects untrusted input and never exposes other chats or projects', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'team-cli-'))
  const { request, calls, data } = fixture()
  const host = new TeamHost(dir, true, request)
  t.after(async () => { host.close(); await rm(dir, { recursive: true, force: true }) })
  const granted = await host.set({ access: scope })
  const file = granted.access!.file
  const { port, token } = JSON.parse(await readFile(file, 'utf8'))
  assert.ok(!JSON.stringify(granted).includes(token))
  const post = (data: unknown, headers: Record<string, string> = {}) =>
    fetch('http://127.0.0.1:' + port + '/v1/bot', {
      method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', ...headers },
      body: JSON.stringify(data),
    })
  const ask = { action: 'ask', text: 'Hello', request_id: 'one' }
  assert.equal((await post(ask, { authorization: 'Bearer invalid' })).status, 403)
  assert.equal((await post(ask, { origin: 'https://example.test' })).status, 403)
  assert.equal((await post({ ...ask, bot_id: 'b2' })).status, 400)
  assert.equal((await post({ ...ask, goal_id: 'arbitrary' })).status, 400)
  assert.equal((await post({ ...ask, action: 'assign' })).status, 403)
  assert.equal((await post({ ...ask, action: 'decision.resolve' })).status, 400)
  assert.equal((await post({ ...ask, text: 'a'.repeat(32769) })).status, 413)
  assert.equal(calls.length, 1)
  const invoke = async (...args: string[]) =>
    JSON.parse((await exec(process.execPath, [cli, '--access', ...args])).stdout)
  assert.deepEqual(await invoke(file, '--id', 'one', 'ask', '请汇报'), { request_id: 'one' })
  const sent = calls.at(-1)!
  assert.equal(sent.method, 'dialog.send')
  const values = sent.params as Record<string, string>
  assert.match(values.client_id, /^external:[\da-f-]+:one$/)
  assert.deepEqual(values, { project_id: 'p1', bot_id: 'b1', text: '请汇报', source: 'external', client_id: values.client_id, expected_bot_revision: 3 })
  data.messages.push({ ...data.messages.at(-1)!, bot_id: 'other', text: 'private' })
  assert.deepEqual(await invoke(file, 'status'), { replies: [{ request_id: 'one', text: 'answer' }], goals: [] })
  data.bots[0].revision++
  assert.equal((await post(ask)).status, 403)
  const updated = await host.set({ access: { ...scope, allow_goals: true } })
  assert.ok(updated.access)
  assert.equal(existsSync(file), false)
  await assert.rejects(post(ask))
  const next = updated.access.file
  assert.deepEqual(await invoke(next, 'status'), { replies: [], goals: [] })
  await invoke(next, '--id', 'two', 'assign', 'prepare release notes')
  assert.equal(calls.at(-1)!.method, 'goal.create')
  assert.deepEqual(await invoke(next, 'status'), {
    replies: [], goals: [{ request_id: 'two', status: 'queued' }],
  })
  const goal = data.goals.at(-1)!
  goal.status = 'delivered'
  goal.result = 'ok'
  assert.deepEqual((await invoke(next, 'status')).goals, [{ request_id: 'two', status: 'delivered', result: 'ok' }])
  goal.version = 2
  assert.deepEqual((await invoke(next, 'status')).goals, [])
  await host.set({ access: null })
  assert.equal(existsSync(next), false)
})

test('malformed or unbound runtime questions are rejected before entering the inbox', () => {
  const request = { task_id: 'task', request_id: 'one', message: 'Please confirm' }
  const form = { ...request, mode: 'form', requestedSchema: { type: 'object', properties: { a: { type: 'string' } } } }
  assert.equal(canPresentRequest('elicitation', 'one', form), true)
  assert.equal(canPresentRequest('elicitation', 'other', form), false)
  assert.equal(canPresentRequest('elicitation', 'one', { ...request, mode: 'form' }), false)
  assert.equal(canPresentRequest('elicitation', 'one', { ...request, mode: 'url', url: 'file:///private' }), false)
  assert.equal(canPresentRequest('elicitation', 'one', { ...request, mode: 'url', url: 'https://example.org' }), true)
  const approval = { ...request, title: 'Review', options: [{ id: 'allow', label: 'Allow once', kind: 'allow_once' }] }
  assert.equal(canPresentRequest('permission', 'one', approval), true)
  assert.equal(canPresentRequest('permission', 'one', { ...approval, details: { files: [null] } }), false)
})

test('runtime approvals survive reload, never revive after cancellation, accept one bound response', () => {
  const sent: string[] = []
  const results: unknown[] = []
  const relay = new HostRequests((kind, key) => sent.push(kind + ':' + key))
  const args = { params: { task_id: 'task' }, respond: (res: unknown) => results.push(res) }
  relay.push('early', { kind: 'permission', ...args })
  relay.push('other', { kind: 'elicitation', ...args })
  relay.listen('permission')
  relay.listen('permission')
  assert.deepEqual(sent, ['permission:early'])
  relay.answer('elicitation', 'early', { action: 'accept' })
  relay.detach()
  relay.answer('permission', 'early', { option_id: 'allow' })
  relay.cancel('other')
  relay.listen('permission')
  relay.listen('elicitation')
  relay.answer('permission', 'early', { option_id: 'deny' })
  relay.answer('permission', 'early', { option_id: 'allow' })
  relay.answer('elicitation', 'other', { action: 'accept' })
  relay.push('last', { kind: 'elicitation', ...args })
  relay.answer('elicitation', 'last', null)
  assert.deepEqual(sent, ['permission:early', 'permission:early', 'elicitation:last'])
  assert.deepEqual(results, [{ option_id: 'deny' }, { action: 'cancel' }])
})

test('desktop requests cannot impersonate workers or the local access channel', () => {
  for (const method of ['team.snapshot', 'goal.create', 'dialog.send', 'team.history', 'project.managed'])
    assert.doesNotThrow(() => checkRendererMethod(method, {}))
  for (const method of ['permission.respond', 'team.action', 'runtime.request.closed', 'chat.history', 'task.delete', 'agent.set_config'])
    assert.throws(() => checkRendererMethod(method, {}))
  assert.throws(() => checkRendererMethod('dialog.send', { source: 'external' }))
  assert.throws(() => checkRendererMethod('goal.create', { client_id: 'external:xx' }))
  assert.throws(() => checkRendererMethod('goal.create', { client_id: '  external:xx' }))
})
