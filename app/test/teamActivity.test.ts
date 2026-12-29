import assert from 'node:assert/strict'
import test from 'node:test'
import type { Part } from '../src/shared/protocol.ts'
import type { Goal, TeamSnapshot, WorkActivity } from '../src/shared/team.ts'
import { CodexDriver } from '../src/main/runtime/codex.ts'
import { TeamTurn } from '../src/main/runtime/team.ts'
import { teamNotifications } from '../src/main/runtime/team-activity.ts'
import type { ObjectValue, RuntimeSink } from '../src/main/runtime/protocol.ts'
import { chatActivity, goalSummary, recordActivity, workActivity } from '../src/renderer/src/teams/model.ts'

test('Codex work events reach the desktop as categories, without command, commentary or action text', async () => {
  const notify = teamNotifications()
  const activity: WorkActivity[] = []
  const indices = new Map<string, number>()
  let next = 0
  const forward = (part: Part, part_index: number) => {
    const event = notify('chat.update', { task_id: 'team-task', part_index, part })
    if (!event) return
    assert.equal(event.method, 'team.activity')
    activity.push(event.params as WorkActivity)
  }
  // Mirror Core's part indexes. A command output delta replaces the tool
  // at the same index while a runtime event appends a new part.
  const sink: RuntimeSink = {
    part(key, part) {
      if (!indices.has(key)) indices.set(key, next++)
      forward(part, indices.get(key)!)
    },
    output() {},
    event(kind, data) {
      if (kind !== 'provider.raw') forward({ type: 'event', kind, data }, next++)
    },
    request: async (_, params) => ({ ok: (params as { action: string }).action === 'deliver' }),
    config() {},
  }
  const team = new TeamTurn({ tools: true, write: true }, sink)
  const driver = new CodexDriver(sink)
  Object.assign(driver, {
    team, threadId: 'owner',
    rpc: { request: async () => ({ turn: { id: 'running' } }) },
  })
  const receive = (method: string, params: ObjectValue) =>
    (driver as unknown as { receive(m: ObjectValue): void }).receive({ method, params: { threadId: 'owner', ...params } })
  const result = driver.prompt([{ type: 'text', text: 'secret prompt' }])
  receive('turn/started', { turn: { id: 'running' } })
  receive('turn/plan/updated', { plan: [{ step: 'secret step' }] })
  receive('item/started', { item: { id: 'note', type: 'agentMessage', phase: 'commentary', text: 'secret' } })
  receive('item/reasoning/summaryTextDelta', { itemId: 'thought', delta: 'secret' })
  receive('item/started', { threadId: 'child', item: { id: 'foreign', type: 'fileChange' } })
  receive('item/started', { item: { id: 'read', type: 'commandExecution', commandActions: [{ type: 'listFiles', path: '/secret' }] } })
  receive('item/completed', { item: { id: 'edit', type: 'fileChange', changes: [{ path: '/secret', diff: '+secret' }] } })
  const check = { id: 'test', type: 'commandExecution', command: "/bin/zsh -lc 'npm test secret'" }
  receive('item/started', { item: check })
  receive('item/started', { item: { id: 'other', type: 'commandExecution', command: 'echo npm test secret' } })
  receive('item/commandExecution/outputDelta', { itemId: 'test', delta: 'secret' })
  receive('item/completed', { item: { ...check, status: 'failed', aggregatedOutput: 'secret' } })
  receive('item/started', { item: { id: 'next', type: 'reasoning', summary: ['secret'] } })
  assert.equal((await team.stage({ action: 'report', text: 'secret' })).ok, false)
  assert.equal((await team.stage({ action: 'deliver', text: 'secret', evidence: ['secret'] })).ok, true)
  receive('item/started', { item: { id: 'final', type: 'agentMessage', text: 'secret' } })
  receive('turn/completed', { turn: { id: 'running', status: 'completed' } })
  await result
  assert.deepEqual(activity.map(item => item.kind), [
    'start', 'plan', 'working', 'read', 'edit', 'check', 'command', 'check', 'working', 'deliver',
  ])
  assert.equal(activity[4].status, 'completed')
  assert.equal(activity[7].status, 'failed')
  assert.equal(activity[5].part_index, activity[7].part_index)
  assert.doesNotMatch(JSON.stringify(activity), /secret/)
  assert.ok(activity.every(item => item.task_id === 'team-task' && item.at > 0))
})

test('private events stay in diagnostics and dialog captions remain scoped to their own tasks', () => {
  const send = teamNotifications()
  const text = { type: 'text', text: 'caption' }
  const input = { part_index: 0, part: text, task_id: 'normal-chat' }
  assert.deepEqual(send('chat.update', input), { method: 'chat.update', params: input })
  const part = (task_id: string, item: unknown) => send('chat.update', { task_id, part_index: 0, part: item })
  assert.equal(part('team-unknown', text), undefined)
  part('team-dialog', { type: 'event', kind: 'team.dialog.started' })
  assert.equal(part('team-dialog', text)?.method, 'chat.update')
  assert.equal(part('team-dialog', { type: 'thought', text: 'private' }), undefined)
  assert.equal(part('team-unknown', text), undefined)
  assert.equal(send('chat.event', { task_id: 'team-dialog', data: 'private' }), undefined)
  assert.equal(send('team.reply', { task_id: 'team-dialog', text: 'public' })?.method, 'team.reply')
})

test('live work follows the exact running attempt through new snapshots, retries and parallel tasks', () => {
  const goal = { id: 'launch', status: 'running', owner_id: 'lead', summary: '', result: '' } as Goal
  const entry: WorkActivity = { task_id: 'team-active', part_index: 1, status: 'in_progress', kind: 'read', at: 1 }
  const events = [
    entry, { ...entry, task_id: 'team-elsewhere' },
    { ...entry, status: 'completed' as const, at: 2 },
    { ...entry, part_index: 2, kind: 'edit' as const, at: 3 },
    { ...entry, part_index: 3, kind: 'edit' as const, at: 4 },
  ].reduce(recordActivity, [] as WorkActivity[])
  const attempt = { goal_id: 'launch', task_id: 'team-active', status: 'running', kind: 'work', bot_id: 'developer' }
  const data = {
    goals: [goal], work: [], decisions: [], activity: events, bots: [{ id: 'developer', name: '小林' }],
    attempts: [attempt, { ...attempt, goal_id: 'elsewhere', task_id: 'team-elsewhere' }],
  } as unknown as TeamSnapshot
  assert.deepEqual(workActivity(data, goal).map(item => [item.phase, item.at]), [
    ['小林查看了项目文件', 2], ['小林正在修改文件', 4],
  ])
  assert.equal(chatActivity(data, 'lead', '')?.phase, '小林正在修改文件')
  assert.equal(goalSummary(data, goal), '小林正在修改文件')
  const failed = { ...data, activity: [{ ...entry, kind: 'command' as const, status: 'failed' as const }] }
  assert.equal(chatActivity(failed, 'lead', '')?.phase, '小林有一步没成功，任务仍在进行')
  const resumed = { ...data, activity: recordActivity(failed.activity, { ...entry, kind: 'working', part_index: 2 }) }
  assert.equal(goalSummary(resumed, goal), '小林正在处理下一步')
  assert.equal(workActivity(resumed, goal)[0].phase, '小林有一步没成功')
  for (const patch of [{ status: 'done' }, { kind: 'dialog' }, { task_id: 'team-retry' }]) {
    const updated = { ...data, attempts: [{ ...attempt, ...patch }] } as TeamSnapshot
    assert.deepEqual(workActivity(updated, goal), [])
    assert.doesNotMatch(goalSummary(updated, goal), /修改文件/)
  }
  assert.deepEqual(workActivity(data, { ...goal, status: 'paused' }), [])
})
