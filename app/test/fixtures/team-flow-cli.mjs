#!/usr/bin/env node
// Deterministic Codex app-server double. Long answers wait for a real
// steer/interrupt RPC. Only the short queued answer completes on its own.
import assert from 'node:assert/strict'
import console from 'node:console'
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'
import { setTimeout as wait } from 'node:timers/promises'

const send = (msg) => console.log(JSON.stringify(msg))
const threadId = 'flow-thread'
const turnId = 'flow-turn'
const notify = (method, extra) => send({ method, params: { threadId, turnId, ...extra } })
const end = (status) => notify('turn/completed', { turn: { id: turnId, status } })
const trace = (text) => appendFileSync(join(process.env.CODEX_HOME, 'trace'), text + '\n')
const mock = {
  'account/read': { account: { type: 'chatgpt' }, requiresOpenaiAuth: true },
  initialize: {},
  'model/list': { data: [{ model: 'fixture', isDefault: true }] },
  'config/read': { config: {} },
  'mcpServerStatus/list': { data: [] },
}
let schema
let sequence = 0
async function stream(words, complete) {
  const itemId = 'response-' + ++sequence
  const item = { id: itemId, type: 'agentMessage', phase: 'final_answer' }
  notify('item/started', { item: { ...item, text: '' } })
  const text = words.join('')
  const full = schema ? JSON.stringify({ answer: text, next_prompt: '换个方案好吗？' }) : text
  const offset = full.indexOf(text)
  const chunks = [full.slice(0, offset), ...words, full.slice(offset + text.length)]
  for (const delta of chunks) {
    if (delta) notify('item/agentMessage/delta', { itemId, delta })
    await wait(135)
  }
  if (!complete) return
  notify('item/completed', { item: { ...item, text: full } })
  end('completed')
}

for await (const line of createInterface({ input: process.stdin })) {
  const { method, id, params } = JSON.parse(line)
  if (method === 'initialized') continue
  if (method === 'thread/start') {
    assert.equal(params.config['features.shell_tool'], false)
    assert.deepEqual(params.environments, [])
    send({
      id,
      result: {
        thread: { id: threadId },
        activePermissionProfile: { id: params.permissions },
        sandbox: { type: 'readOnly', networkAccess: false },
        approvalPolicy: 'never',
      },
    })
  } else if (method === 'turn/start') {
    schema = params.outputSchema
    const { question } = JSON.parse(params.input[0].text.split('\n').at(-1))
    trace('start ' + question)
    send({ id, result: { turn: { id: turnId } } })
    notify('turn/started', { turn: { id: turnId } })
    notify('item/completed', {
      item: { id: 'intro', type: 'agentMessage', phase: 'commentary', text: 'DO_NOT_DISPLAY' },
    })
    notify('item/reasoning/textDelta', { itemId: 'thought', delta: 'PRIVATE_REASONING' })
    if (question === '再列出会后的三件事')
      await stream(['发会议纪要，', '确认每项工作的负责人，', '约好下次验收时间。'], true)
    else await stream(['这次例会', '先确认本周的交付进展，', '然后一起讨论验收时发现的问题。'], false)
  } else if (method === 'turn/steer') {
    assert.equal(params.expectedTurnId, turnId)
    assert.equal(params.threadId, threadId)
    const text = params.input[0].text
    trace('steer ' + text)
    send({ id, result: { turnId } })
    if (text === '改成一句话，重点说验收') await stream(['今天只讨论', '验收中发现的问题', '和解决办法。'], true)
    else await stream(['已按补充处理', '，', text, '。'], true)
  } else if (method === 'turn/interrupt') {
    assert.equal(params.turnId, turnId)
    trace('stop')
    send({ id, result: {} })
    end('interrupted')
  } else {
    assert.ok(Object.hasOwn(mock, method), method)
    send({ id, result: mock[method] })
  }
}
