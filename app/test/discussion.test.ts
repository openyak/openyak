import test from 'node:test'
import assert from 'node:assert/strict'
import type { Bot, TeamCall } from '../src/shared/team.ts'
import { floor, nextParticipant } from '../src/renderer/src/teams/discussion.ts'

const members = [
  { id: 'qa', name: '许宁', role: 'QA', manager_id: 'lead' },
  { id: 'lead', name: 'Maya', role: 'PM', system_role: 'lead' },
  { id: 'dev', name: '陈屿', role: '开发', manager_id: 'lead' },
  { id: 'rec', name: 'Alex', role: '秘书', system_role: 'secretary' },
] as Bot[]
const [qa, lead, dev] = members

function meeting(text: string) {
  return {
    members: members.map(({ id }) => ({ bot_id: id, from: 0 })),
    lines: [{ text: '请问项目风险' }, { text, bot_id: qa.id }],
  } as TeamCall
}
test('room questions are not locked to the first guest and rotate contributions', () => {
  const open = floor('对这个方案有什么建议？', members)
  assert.equal(open.first, lead)
  assert.deepEqual(open.next, ['dev'])
  assert.deepEqual(floor('还有呢？', members, undefined, 1).next, ['qa'])
  assert.equal(floor('谢谢大家', members).next, null)
  assert.equal(floor('下午怎么安排？', members, qa).first, qa)
  assert.equal(floor('下午怎么安排？', members, qa).next?.length, 0)
})
test('a room-wide question reaches everyone once, including a secretary and a pinned member', () => {
  const route = floor('大家轮流说说，每人一句。', members, qa)
  assert.equal(route.first, qa)
  assert.deepEqual(route.next, ['lead', 'dev', 'rec'])
  const call = meeting('陈屿，你先说说？')
  const order = route.next!
  assert.equal(nextParticipant(call, members, order), dev)
  for (const id of ['dev', 'lead', 'rec']) call.lines.push({ ...call.lines[1], bot_id: id })
  assert.equal(nextParticipant(call, members, order), undefined)
})
test('the host can directly invite a pair or ask one person to speak', () => {
  const pair = floor('许宁，你去找 Maya 对齐一下', members)
  assert.equal(pair.first, qa)
  assert.deepEqual(pair.next, ['lead'])
  assert.deepEqual(floor('开发和 PM 讨论一下', members).next, ['lead'])
  assert.equal(floor('我想问一下陈屿，怎么看？', members).first, dev)
  assert.equal(floor('许宁，只有你回答，其他人不要发言。', members).next, null)
  assert.equal(floor('开发，这次怎么做？', [...members, { ...dev, id: 'D2' }]).ambiguous, true)
})
test('a participant can address a peer, but cannot loop, replay, or pull a late joiner into earlier discussion', () => {
  const call = meeting('我看是库存问题。Maya，能否确认？')
  assert.equal(nextParticipant(call, members, []), lead)
  call.members[1].from = 2
  assert.equal(nextParticipant(call, members, ['lead']), undefined)
  call.lines[1].interrupted = true
  assert.equal(nextParticipant(call, members, ['dev']), undefined)
  assert.equal(nextParticipant(meeting('我想听听自己的建议。'), members, ['qa']), undefined)
})

test('delegating a task does not give the assignee the floor', () => {
  const call = meeting('修好之后交给陈屿做弱网复测。')
  assert.equal(nextParticipant(call, members, []), undefined)
  assert.equal(nextParticipant(call, members, ['lead']), lead)
  call.lines[1].text = '修好之后交给陈屿做弱网复测。Maya，你觉得呢？'
  assert.equal(nextParticipant(call, members, []), lead)
  call.lines[1].text = '接下来把话筒交给陈屿。'
  assert.equal(nextParticipant(call, members, []), dev)
})

test('spoken roles find custom job titles, and a round for developers stays with developers', () => {
  const team = [{ ...qa, role: '独立测试员' }, lead, dev, { ...dev, role: '游戏开发工程师', id: 'dev2' }]
  assert.equal(floor('测试，你来确认', team).first, team[0])
  assert.equal(floor('负责人，交付呢？', team).first, lead)
  assert.equal(floor('开发，这次怎么做？', team, lead).ambiguous, true)
  assert.deepEqual(floor('开发，轮流说说', team).next, ['dev2'])
})

test('pinyin nominations work throughout a sentence and never select a homophone by roster order', () => {
  const ye = { ...qa, name: '叶青' }
  const chen = { ...dev, name: '陈栩' }
  const team = [lead, ye, chen, { ...dev, id: 'qing', name: 'Qing' }]
  const route = floor('请 Ye Qing 和 Chen Xu 对齐一下。', team)
  assert.equal(route.first, ye)
  assert.deepEqual(route.next, ['dev'])
  const same = { ...chen, id: 'same', name: '陈旭' }
  const ambiguous = [...team, same]
  for (const question of ['Chen Xu，怎么做？', '现在请 Chen Xu 说说。', '叶青，和 Chen Xu 讨论一下。']) {
    const result = floor(question, ambiguous)
    assert.equal(result.ambiguous, true)
    assert.equal(result.first, undefined)
    assert.equal(result.next, null)
  }
  const call = meeting('这个问题请 Chen Xu 确认一下。')
  call.members.push({ bot_id: 'same', from: 0 })
  assert.equal(nextParticipant(call, ambiguous, []), undefined)
  assert.equal(nextParticipant(call, team, []), chen)
})

test('asking for one peer does not start a chain of follow-up questions', () => {
  const call = meeting('Maya，能否确认一下？')
  call.lines[0].text = '先说一句，再点名请一位同事补充。'
  assert.equal(nextParticipant(call, members, []), lead)
  call.lines.push({ ...call.lines[1], bot_id: lead.id, text: '陈屿，怎么验证？' })
  assert.equal(nextParticipant(call, members, []), undefined)
  call.lines[0].text = 'Please invite one teammate to add a point.'
  assert.equal(nextParticipant(call, members, []), undefined)
  call.lines[0].text = '开发先说一句，再点名前一位同事补充，用问句收尾'
  assert.equal(nextParticipant(call, members, []), undefined)
  call.lines[0].text = '请一位同事先开始，然后大家轮流讨论。'
  assert.equal(nextParticipant(call, members, [dev.id]), dev)
})

test('one answer after barge-in is different from a single contribution per person', () => {
  const interruption = floor('等一下，QA，请只说一个最重要的测试。', members, dev)
  assert.equal(interruption.first, qa)
  assert.equal(interruption.next, null)
  assert.equal(floor('大家每人只说一句。', members, dev).next?.length, 3)
})

test('a direct question may return to a previous speaker, never a third time', () => {
  const call = meeting('Maya，能否确认一下？')
  assert.equal(nextParticipant(call, members, []), lead)
  const line = (bot: Bot, text: string) => ({ ...call.lines[1], bot_id: bot.id, text })
  call.lines.push(line(lead, '可以。Xu Ning，你还有补充吗？'))
  assert.equal(nextParticipant(call, members, []), qa)
  call.lines.push(line(qa, 'Maya, could you check our deadline?'))
  assert.equal(nextParticipant(call, members, []), lead)
  call.lines.push(line(lead, '许宁，能否确认？'))
  assert.equal(nextParticipant(call, members, []), undefined)
  // The caller can still hear the next unspoken participant.
  assert.equal(nextParticipant(call, members, ['dev']), dev)
  call.lines.push(line(dev, 'Alex, please respond.'), line(members[3], '陈屿，你呢？'))
  assert.equal(nextParticipant(call, members, []), undefined)
  call.lines.push({ ...call.lines[0] }, line(qa, 'Maya，能否确认？'))
  assert.equal(nextParticipant(call, members, []), lead)
})

test('round-robin, interruptions, late arrivals and casual mentions do not restart an answer', () => {
  const call = meeting('Maya，能否确认？')
  const reply = (text: string) => ({ ...call.lines[1], bot_id: lead.id, text })
  for (const text of [
    '许宁的想法不错，你觉得呢？',
    'What did Xu Ning say?',
    '请参考许宁的记录。',
    'Maya, can you respond?',
    'QA，能否确认？',
  ]) {
    call.lines[2] = reply(text)
    assert.equal(nextParticipant(call, members, []), undefined, text)
  }
  call.lines[2] = reply('许宁，请补充一下。')
  call.lines[0].text = '大家轮流说说。'
  assert.equal(nextParticipant(call, members, ['lead', 'dev']), dev)
  call.lines[0].text = '请互相讨论。'
  assert.equal(nextParticipant(call, members, []), qa)
  call.members[0].from = 1
  assert.equal(nextParticipant(call, members, []), undefined)
  call.members[0].from = 0
  assert.equal(nextParticipant(call, members.slice(1), []), undefined)
  call.lines[2].interrupted = true
  assert.equal(nextParticipant(call, members, ['dev']), undefined)
})

test('a two-person exchange permits a named follow-up but never overruns the shared budget', () => {
  const ye = { ...qa, name: '叶青' }
  const chen = { ...dev, name: '陈栩' }
  const team = [ye, chen]
  const question = '请问 Ye Qing 和 Chen Xu，能不能互相讨论一下？'
  const route = floor(question, team)
  assert.equal(route.first, ye)
  assert.deepEqual(route.next, [chen.id])
  const call = meeting('Chen Xu，你怎么看？')
  call.lines[0].text = question
  call.members = team.map((b) => ({ bot_id: b.id, from: 0 }))
  assert.equal(nextParticipant(call, team, route.next!), chen)
  call.lines.push({ ...call.lines[1], bot_id: chen.id, text: '我建议周一。Ye  Qing，你是否同意？' })
  assert.equal(nextParticipant(call, team, route.next!), ye)
  call.lines[0].text = '请大家轮流发言。'
  assert.equal(nextParticipant(call, team, route.next!), undefined)
  call.lines[0].text = question
  call.lines.push({ ...call.lines[1] }, { ...call.lines[2] })
  assert.equal(nextParticipant(call, team, route.next!), undefined)
})

test('repeating the same name in two questions still addresses just one colleague', () => {
  const call = meeting('Maya，测试要覆盖哪些边界？')
  call.lines.push({ ...call.lines[1], bot_id: lead.id, text: '许宁，怎么测？还有超时重试。许宁你们测了吗？' })
  assert.equal(nextParticipant(call, members, []), qa)
  call.lines[2].text = '许宁，怎么测？Alex，你能补充吗？'
  assert.notEqual(nextParticipant(call, members, []), qa)
})
