import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { CodexLive } from '../src/main/codex-live.ts'
import type { LiveEvent } from '../src/shared/team.ts'

test('a Live offer must contain audio and cannot request video', async () => {
  const relay = new CodexLive()
  for (const offer of ['', 'v=0\nm=video', 'v=0\nm=audio\nm=video', 'v=0\nm=audio' + 'a'.repeat(64000)]) {
    await assert.rejects(
      relay.start(randomUUID(), offer, () => {}),
      /Invalid voice offer/,
    )
  }
})

test(
  'voice relay isolates turns and rejects stale commands',
  { skip: process.platform === 'win32' },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'openyak-test-'))
    const cli = join(dir, 'fixture')
    const previous = process.env.OPENYAK_CODEX_BIN
    const relay = new CodexLive()
    const id = randomUUID()
    const events: LiveEvent[] = []
    try {
      await writeFile(
        cli,
        `#!/usr/bin/env node
const assert = require('node:assert/strict')
const send = msg => console.log(JSON.stringify(msg))
const emit = (method, params) => send({method, params:{threadId:'active', ...params}})
let cancelled = false
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const {id,method,params:p} = JSON.parse(line)
  let result = {}
  if (method === 'initialize') assert.equal(p.capabilities.experimentalApi,true)
  if (method === 'thread/start') {
    assert.equal(p.ephemeral,true)
    assert.deepEqual(p.environments, [])
    assert.equal(p.config['features.shell_tool'],false)
    assert.equal(p.dynamicTools,undefined)
    result = {thread:{id:'active'},activePermissionProfile:{id:p.permissions},
      sandbox:{networkAccess:false,type:'readOnly'},approvalPolicy:'never'}
  }
  if (method === 'mcpServerStatus/list') result = {data:[]}
  if (method === 'thread/realtime/start') {
    assert.equal(p.transport.type,'webrtc')
    assert.equal(p.version,'v3')
    assert.equal(p.includeStartupContext,false)
    assert.equal(p.delegationAckFiller,false)
    if (p.initialItems) {
      assert.equal(p.initialItems.length,1)
      assert.equal(p.initialItems[0].role,'developer')
      assert.match(p.initialItems[0].text,/Refund/)
    } else {
      assert.match(p.prompt,/Only transcribe/)
      emit('thread/realtime/transcript/delta',{role:'assistant',delta:'never send this'})
    }
    assert.equal(p.realtimeStartInstructions,p.prompt)
    emit('thread/realtime/sdp',{sdp:'answer'})
    emit('thread/realtime/transcript/done',{threadId:'foreign',role:'user',text:'ignore'})
    emit('thread/realtime/transcript/delta',{role:'user',delta:'PM'})
    const boundary = (speech, role='user', text=speech) => emit('thread/realtime/itemAdded', {
      item:{type:'handoff_request',input_transcript:speech,active_transcript:[{role,text}]}
    })
    boundary('other')
    boundary('PM','assistant')
    boundary('PM','user','other')
    boundary('PM')
    if (!p.initialItems) {
      emit('thread/realtime/transcript/delta',{role:'user',delta:' 你好'})
      boundary('PM')
      boundary('PM 你好')
      emit('thread/realtime/transcript/done',{role:'user',text:'PM 你好。'})
      boundary('PM 你好')
    }
    emit('turn/started',{turn:{id:'delegation'}})
  }
  if (method === 'turn/interrupt') cancelled = p.turnId === 'delegation'
  if (method === 'thread/realtime/appendText') {
    assert.equal(cancelled,true)
    assert.match(p.text,/Hello/)
    emit('thread/realtime/transcript/done',{role:'assistant',text:'Hello'})
  }
  if (id !== undefined) send({id,result})
})
`,
        { mode: 0o700 },
      )
      process.env.OPENYAK_CODEX_BIN = cli
      await relay.start(id, 'v=0\nm=audio', (e) => events.push(e), JSON.stringify({ topic: 'Refund' }))
      assert.deepEqual(events, [
        { id, type: 'answer', sdp: 'answer' },
        { id, type: 'transcript', role: 'user', text: 'PM', done: false },
        { id, type: 'handoff' },
      ])
      const privateId = randomUUID()
      const dictate = () => relay.start(privateId, 'v=0\nm=audio', (e) => events.push(e), null)
      await assert.rejects(dictate(), /Live is in use/)
      const stale = randomUUID()
      relay.stop(stale)
      await assert.rejects(relay.read(stale, 'Hello'))
      await assert.rejects(relay.prompt(id, 'Answer directly'))
      await relay.read(id, 'Hello')
      assert.deepEqual(events.at(-1), { id, type: 'transcript', role: 'assistant', text: 'Hello', done: true })
      relay.stop(id)
      assert.deepEqual(events.at(-1), { id, type: 'closed' })
      await assert.rejects(relay.read(id, 'Hello'))
      events.length = 0
      await dictate()
      assert.deepEqual(events, [
        { id: privateId, type: 'answer', sdp: 'answer' },
        { id: privateId, type: 'transcript', role: 'user', text: 'PM', done: false },
        { id: privateId, type: 'dictationBoundary' },
        { id: privateId, type: 'transcript', role: 'user', text: ' 你好', done: false },
        { id: privateId, type: 'dictationBoundary' },
        { id: privateId, type: 'transcript', role: 'user', text: 'PM 你好。', done: true },
      ])
      await assert.rejects(relay.read(privateId, 'Hello'))
      await assert.rejects(relay.prompt(privateId, 'Answer directly'))
    } finally {
      relay.stop()
      if (previous === undefined) delete process.env.OPENYAK_CODEX_BIN
      else process.env.OPENYAK_CODEX_BIN = previous
      await rm(dir, { recursive: true, force: true })
    }
  },
)

test(
  'Live routes parallel participants independently and releases their seats',
  {
    skip: process.platform === 'win32',
  },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'openyak-live-members-'))
    const cli = join(dir, 'fixture')
    const previous = process.env.OPENYAK_CODEX_BIN
    const relay = new CodexLive()
    const events: LiveEvent[] = []
    const start = (id: string, room: string | null) =>
      relay.start(id, 'v=0\nm=audio', (event) => events.push(event), room)
    const room = (name: string, callId = 'meeting-a') =>
      JSON.stringify({
        callId,
        topic: 'Checkout',
        selected: 'Old selection',
        discussion: [],
        participants: [
          ['乔安', '产品'],
          ['林岚', '开发'],
        ],
        liveMember: { id: name, name, role: name === '乔安' ? '产品' : '开发' },
      })
    try {
      // Every independent process deliberately reuses the same thread ID.
      await writeFile(
        cli,
        `#!/usr/bin/env node
const assert = require('node:assert/strict')
const send = msg => console.log(JSON.stringify(msg))
const threadId = 'local'
let name
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const {id,method,params:p} = JSON.parse(line)
  let result = {}
  if (method === 'thread/start') {
    assert.ok(p.ephemeral && !p.config['features.shell_tool'])
    result = {thread:{id:threadId},activePermissionProfile:{id:p.permissions},
      sandbox:{networkAccess:false,type:'readOnly'},approvalPolicy:'never'}
  }
  if (method === 'mcpServerStatus/list') result = {data:[]}
  if (method === 'thread/realtime/start') {
    const context = p.initialItems?.[0].text
    if (context) {
      assert.doesNotMatch(context,/Old selection/)
      const {liveMember} = JSON.parse(context.split('Meeting data: ').at(-1))
      name = liveMember.name
      assert.ok(p.prompt.includes(name) && p.prompt.includes(liveMember.role))
    }
    send({method:'thread/realtime/sdp',params:{threadId,sdp:name || 'single'}})
  }
  if (method === 'thread/realtime/appendText') {
    assert.equal(p.threadId,threadId)
    assert.equal(p.role,'user')
    if (p.text==='fail') return send({id,error:{code:-1,message:'fixture failure'}})
    send({method:'thread/realtime/transcript/done',params:{threadId,role:'assistant',text:name+' '+p.text}})
  }
  if (id !== undefined) send({id,result})
})
`,
        { mode: 0o700 },
      )
      process.env.OPENYAK_CODEX_BIN = cli
      const pm = randomUUID()
      const dev = randomUUID()
      const pending = Promise.all([start(pm, room('乔安')), start(dev, room('林岚'))])
      await assert.rejects(start(pm, room('林岚')), /Duplicate voice session/)
      await assert.rejects(start(randomUUID(), room('乔安')), /Duplicate voice participant/)
      await assert.rejects(start(randomUUID(), room('乔安', '')), /Invalid voice participant/)
      await assert.rejects(start(randomUUID(), null), /Live is in use/)
      await pending
      assert.equal(events.length, 2)
      await Promise.all([relay.prompt(pm, '需求呢？'), relay.prompt(dev, '你呢？')])
      for (const [id, name, message] of [
        [pm, '乔安', '需求呢？'],
        [dev, '林岚', '你呢？'],
      ]) {
        assert.deepEqual(
          events.filter((e) => e.id === id),
          [
            { id, type: 'answer', sdp: name },
            { id, type: 'transcript', role: 'assistant', text: name + ' ' + message, done: true },
          ],
        )
      }
      await assert.rejects(relay.prompt(pm, ' '))
      await assert.rejects(relay.prompt(pm, 'x'.repeat(16001)))
      await assert.rejects(relay.prompt(pm, 'fail'), /Voice request failed/)
      assert.deepEqual(events.at(-1), { id: pm, type: 'error' })
      await assert.rejects(relay.prompt(pm, 'stale'))
      await relay.prompt(dev, '继续')
      assert.equal(events.at(-1)?.id, dev)
      const replacement = randomUUID()
      await start(replacement, room('乔安'))
      relay.stop(dev)
      relay.stop(dev)
      assert.equal(events.filter((e) => e.id === dev && e.type === 'closed').length, 1)
      await relay.prompt(replacement, '继续')

      // Change meetings, return to a legacy single call, then close all peers.
      await start(dev, room('林岚', 'meeting-b'))
      await assert.rejects(relay.prompt(replacement, 'stale'))
      const legacy = randomUUID()
      await start(legacy, '')
      await assert.rejects(relay.prompt(dev, 'stale'))
      const last = Promise.all([start(pm, room('乔安')), start(dev, room('林岚'))])
      const before = events.length
      relay.stop()
      relay.stop()
      await last
      assert.deepEqual(events.slice(before), [
        { id: pm, type: 'closed' },
        { id: dev, type: 'closed' },
      ])
      await start(randomUUID(), null)
      assert.equal(events.at(-1)?.type, 'answer')
    } finally {
      relay.stop()
      if (previous === undefined) delete process.env.OPENYAK_CODEX_BIN
      else process.env.OPENYAK_CODEX_BIN = previous
      await rm(dir, { recursive: true, force: true })
    }
  },
)
