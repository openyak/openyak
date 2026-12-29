import assert from 'node:assert/strict'
import test from 'node:test'
import { spokenTurns } from '../src/renderer/src/teams/spokenTurns.ts'
import type { TeamSnapshot } from '../src/shared/team.ts'

/** Keeps the offset rule of the real call: a turn must follow the last line. */
function room() {
  const lines: string[] = []
  const state = { busy: 0, status: 'live' }
  const snapshot = () => ({ calls: [{ id: 'room', status: state.status, lines: lines.map(text => ({ text })) }] }) as unknown as TeamSnapshot
  const request = async (method: string, params: unknown) => {
    await new Promise(resolve => setTimeout(resolve, Math.random() * 3))
    if (method === 'team.snapshot') return snapshot()
    const turn = params as { offset: number; text?: string; reply: string }
    if (state.busy-- > 0 || state.status !== 'live' || turn.offset !== lines.length) throw new Error('Call changed')
    if (turn.text) lines.push(turn.text)
    lines.push(turn.reply)
    return snapshot()
  }
  return { lines, state, request }
}
const turn = (text: string, offset = 0) => ({
  project_id: 'p', op: 'voice' as const, call_id: 'room', client_id: text, bot_id: 'b', revision: 1, offset, text, reply: 're: ' + text,
})

test('turns spoken in quick succession are all saved in order', async () => {
  const { lines, state, request } = room()
  const save = spokenTurns(request, () => assert.fail('nothing may be lost'), [1, 1, 1])
  // The screen has not caught up, so every turn still has the first offset.
  void save(turn('one'))
  void save(turn('two'))
  state.busy = 2
  await save(turn('three'))
  assert.deepEqual(lines, ['one', 're: one', 'two', 're: two', 'three', 're: three'])
})

test('a turn that cannot be saved is handed back, not dropped', async () => {
  const { state, request } = room()
  const lost: string[] = []
  const save = spokenTurns(request, item => lost.push(item.text!), [1, 1])
  state.status = 'ended'
  await save(turn('too late'))
  state.status = 'live'
  state.busy = 9
  await save(turn('always busy'))
  assert.deepEqual(lost, ['too late', 'always busy'])
})

test('hanging up right after a reply still saves it', async () => {
  const { lines, state, request } = room()
  const sent: string[] = []
  const save = spokenTurns((method, params) => {
    sent.push(method)
    return request(method, params)
  }, () => assert.fail('nothing may be lost'), [1, 1, 1])
  void save(turn('last words'))
  assert.deepEqual(sent, ['team.call'], 'sent before the hangup can be')
  void save(turn('and one more'))
  await save.settled()
  state.status = 'ended'
  assert.deepEqual(lines, ['last words', 're: last words', 'and one more', 're: and one more'])
})

test('a turn that cannot be saved does not keep the call open', async () => {
  const save = spokenTurns(() => new Promise(() => {}), () => {}, [])
  await save.settled()
  void save(turn('stuck'))
  await save.settled(5)
})
