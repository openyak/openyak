import test from 'node:test'
import assert from 'node:assert/strict'
import type { Bot, TeamCall } from '../src/shared/team.ts'
import { roomContext, conversationalSpeaker } from '../src/renderer/src/teams/liveRoom.ts'
import { addressed, isInterruptionOnly, localMinute } from '../src/renderer/src/teams/callRouting.ts'
import { floor } from '../src/renderer/src/teams/discussion.ts'

import {
  cleanTranscript,
  completeHostPhrase,
  HostSuffix,
  transcriptGrace,
  LiveInput,
  Readback,
  ReadbackQueue,
} from '../src/renderer/src/teams/liveTranscript.ts'

const bots = [
  { name: '乔安', role: 'PM' },
  { name: '陈栩', role: '开发' },
  { name: 'Lee', role: 'Developer' },
] as Bot[]

test('route by an opening name or role, leaving ambiguous names to the owner', () => {
  assert.deepEqual(addressed('乔安，开发进展如何？', bots), [bots[0]])
  assert.deepEqual(addressed('P M, what changed?', bots), [bots[0]])
  assert.deepEqual(addressed('@lee please follow up', bots), [bots[2]])
  assert.deepEqual(addressed('开发，需要多久？', bots), bots.slice(1))
  assert.deepEqual(addressed('What did Lee say?', bots), [])
  assert.deepEqual(addressed('leeway', bots), [])
})

test('an interruption can redirect a pinned Live speaker without changing the public words', () => {
  const qa = { id: 'qa', name: '叶青', role: '测试', engine: 'codex' } as Bot
  const dev = { ...qa, id: 'dev', name: '陈栩', role: '开发' }
  const members = [dev, qa]
  const single = '等一下，叶青，只说一个最重要的测试。'
  assert.deepEqual(floor(single, members, dev), { first: qa, next: null, ambiguous: false, native: true })
  assert.equal(conversationalSpeaker(single, members, dev), qa)
  for (const phrase of [
    '等一下叶青',
    '先停一下。请叶青先说',
    '等等，等一下，@叶青',
    '打断一下，测试，怎么覆盖？',
    'Wait, Ye Qing, which case matters most?',
    'Hold on — please @QA, one risk?',
  ]) {
    assert.equal(isInterruptionOnly(phrase), false)
    assert.deepEqual(floor(phrase, members, dev), { first: qa, next: [], ambiguous: false, native: true })
    assert.equal(conversationalSpeaker(phrase, members, dev), qa)
  }
  assert.equal(floor('等一下，开发，只说一个最重要的风险。', members, qa).first, dev)
})

test('a pause alone, a name fragment and a reference do not nominate a speaker', () => {
  for (const text of ['等一下', '等等！', '稍等一下。', 'Wait a moment…', 'Please stop.', 'Hold on']) {
    assert.equal(isInterruptionOnly(text), true)
    assert.deepEqual(addressed(text, bots), [])
  }
  for (const text of ['', '等一下，乔', '等一下，乔安的意见是什么？', 'Wait, Lee’s report?', 'Waiting for Lee', 'Wait, where is Lee?']) {
    assert.equal(isInterruptionOnly(text), false)
    assert.deepEqual(addressed(text, bots), [])
  }
  const others = [{ ...bots[1], name: '陈旭', id: 'other' }, bots[1]]
  assert.deepEqual(addressed('等一下，Chen Xu', others), others)
  assert.equal(floor('等一下，Chen Xu', others, bots[1]).ambiguous, true)
  assert.deepEqual(addressed('等一下，陈栩', others), [bots[1]])
})

test('late final transcription repairs a host suffix without appending a peer', () => {
  const original = '等一下，QA，请只说一个最重要的'
  assert.equal(completeHostPhrase(original, '等一下, QA, 请只说一个最重要的测试'), '等一下, QA, 请只说一个最重要的测试')
  assert.equal(completeHostPhrase(original, '上一个回答。' + original), original)
  assert.equal(completeHostPhrase(original, '等一下，QA'), original)
})

test('a faster listener cannot cut off the last word of the host transcript', () => {
  assert.equal(transcriptGrace(27960, 28650), 220)
  assert.equal(transcriptGrace(28790, 28650), 0)
  assert.equal(transcriptGrace(28790, 28810), 0)
})

test('the meeting editor displays the actual local wall time', () => {
  const date = new Date(2027, 4, 4, 9, 5, 0)
  assert.equal(localMinute(date), '2027-05-04T09:05')
})

test('Live transcript keeps word boundaries and rejoins Mandarin names for routing', () => {
  const transcript = cleanTranscript(' 乔 安 ，明 天 review beta 2 ')
  assert.equal(transcript, '乔安 ，明天 review beta 2')
  assert.deepEqual(addressed(transcript, bots), [bots[0]])
  assert.deepEqual(addressed(cleanTranscript('P M，跟 进 一 下'), bots), [bots[0]])
})

test('Live playback waits for matching words and stops on an invented continuation', () => {
  const reply = new Readback('周五只验收，不发布。')
  assert.equal(reply.update('“', false), 'wait')
  assert.equal(reply.update('周 五只验收,', false), 'play')
  assert.equal(reply.update('不发布。', false), 'play')
  assert.equal(reply.update('然后', false), 'mismatch')
  assert.equal(new Readback('下午发布').update('嗯。', false), 'mismatch')
  assert.equal(new Readback('不发布').update('发布', true), 'mismatch')
})

test('Live playback checks final content even if partial text looked correct', () => {
  const answer = new Readback('CTO已答复')
  assert.equal(answer.update('C T O', false), 'play')
  assert.equal(answer.update('“CTO 已答复。”', true), 'complete')
  assert.equal(new Readback('Ship 20 units').update('Ship 2', true), 'mismatch')
})

test('an early Live boundary waits for local speech to end, with a noise limit', () => {
  const input = new LiveInput()
  assert.equal(input.waitForQuiet(950, 500), false)
  assert.equal(input.waitForQuiet(1000, 980), true)
  assert.equal(input.waitForQuiet(1220, 1140), true)
  assert.equal(input.waitForQuiet(1320, 1140), false)
  assert.equal(input.waitForQuiet(2000, 1980), true)
  assert.equal(input.waitForQuiet(2900, 2890), false)
})

test('v3 handoff, silence and late turn.done deliver the same question only once', () => {
  const input = new LiveInput()
  input.append('开 ')
  input.append('发，进度如何')
  assert.equal(input.handoff(), '开发，进度如何')
  assert.equal(input.handoff(), '')
  assert.equal(input.done('开发，进度如何？'), '')
  input.append('QA')
  assert.equal(input.done('QA？'), 'QA？')
  assert.equal(input.handoff(), '')
})

test('late words from the original microphone stay in the committed question', () => {
  const suffix = new HostSuffix('等一下，QA 请只')
  suffix.append('说一个')
  suffix.append('最重要的测试')
  assert.equal(suffix.reconcile('同一结果。'), '等一下，QA 请只')
  assert.equal(suffix.reconcile('说一个最重要的测试'), '等一下，QA 请只说一个最重要的测试')
  assert.equal(suffix.reconcile('等一下，QA 请只说一个最重要的测试'), '等一下，QA 请只说一个最重要的测试')
})

test('a delayed peer transcript cannot replace the host or submit an early correction', () => {
  const input = new LiveInput()
  input.append('等一下')
  assert.equal(input.matchesFinal('同一结果'), false)
  input.append('，QA，请只说一个最重要的测试')
  assert.equal(input.matchesFinal('同一结果。等一下，QA，请只说一个最重要的测试'), true)
  assert.equal(input.done('同一结果。等一下，QA，请只说一个最重要的测试'), '等一下，QA，请只说一个最重要的测试')
})

test('an interrupted developer cannot reclaim the floor while the QA address is coming in', () => {
  const input = new LiveInput()
  input.append('等一下,Q')
  assert.equal(input.waitForQuiet(1350, 1100, true), true)
  input.append('  A 请只说一个最重要的测试')
  assert.equal(input.waitForQuiet(2020, 1500, true), false)
  const question = input.handoff()
  assert.equal(question, '等一下,Q  A 请只说一个最重要的测试')
  const qa = { id: 'qa', name: '叶青', role: 'QA' } as Bot
  assert.equal(floor(question, [...bots, qa], bots[1]).first, qa)
})

test('a resumed mic segment preserves group routing across a mid-question pause', () => {
  const input = new LiveInput()
  input.append('大家轮流说说怎么减少')
  input.resume(input.handoff())
  input.append('重复下单，每人一')
  assert.equal(input.matchesFinal('大家轮流说说怎么减少'), false)
  assert.equal(input.matchesFinal('重复下单，每人一句'), true)
  const text = input.done('重复下单，每人一句')
  assert.equal(text, '大家轮流说说怎么减少重复下单，每人一句')
  const team = bots.map((bot, index) => ({ ...bot, id: String(index) }))
  assert.deepEqual(floor(text, team, team[0]).next, ['1', '2'])
  input.append('QA')
  assert.equal(input.done('QA？'), 'QA？')
})

test('a muted Live turn cannot consume or prefix the requested member reply', () => {
  const queue = new ReadbackQueue()
  assert.equal(queue.request('first'), 'first')
  assert.equal(queue.assistant(false), '')
  assert.equal(queue.request('member'), '')
  assert.equal(queue.assistant(false), '')
  assert.equal(queue.assistant(true), 'member')
  assert.equal(queue.assistant(true), '')
  queue.assistant(false)
  queue.request('cancelled')
  queue.cancel()
  assert.equal(queue.assistant(true), '')
  assert.equal(queue.request('next'), 'next')
})

test('native speech follows the opening address and the current participant for follow-ups', () => {
  const [pm, dev, other] = bots.map((b) => ({ ...b, engine: 'codex' as const, model: '' }))
  assert.equal(conversationalSpeaker('开发，如何避免重复付款？', [pm, dev], pm), dev)
  assert.equal(conversationalSpeaker('那要怎么提示？', [pm, dev], pm), pm)
  assert.equal(conversationalSpeaker('开发，如何避免重复付款？', [pm, dev, other], pm), undefined)
  for (const text of ['乔安，汇报进度', '请安排明天的会', 'Check the repo', '本周验收还缺什么？'])
    assert.equal(conversationalSpeaker(text, [pm], pm), undefined)
  const secretary = { ...pm, system_role: 'secretary' } as Bot
  assert.equal(conversationalSpeaker('乔安，怎么提示？', [secretary], secretary), secretary)
  assert.equal(conversationalSpeaker('乔安，安排明天的会议', [secretary], secretary), undefined)
  for (const patch of [{ model: 'pinned' }, { engine: 'custom' }, { paused: true }, { archived: true }]) {
    const member = { ...pm, ...patch } as Bot
    assert.equal(conversationalSpeaker('乔安，怎么提示？', [member], member), undefined)
  }
})

test('rejoining Live uses only common recent speech, participant names and roles', () => {
  const pm = { ...bots[0], brief: 'private' }
  const call = {
    topic: 'Refund',
    members: [{ from: 0 }, { from: 1 }],
    lines: [
      { name: 'Owner', text: 'before' },
      { name: 'PM', text: 'after' },
    ],
  } as TeamCall
  assert.deepEqual(JSON.parse(roomContext(call, [pm], pm)), {
    topic: 'Refund',
    participants: [['乔安', 'PM']],
    selected: '乔安',
    discussion: [['PM', 'after']],
  })
})

test('opening Mandarin names accept complete spoken pinyin without matching fragments', () => {
  const ye = { ...bots[0], name: '叶青' }
  const shan = { ...bots[2], name: '单伟' }
  const members = [ye, bots[1], shan]
  for (const text of ['Ye Qing, can you confirm?', 'YEQING，你先说。', '@ Ye-Qing 怎么看？'])
    assert.deepEqual(addressed(text, members), [ye])
  assert.deepEqual(addressed('Chen Xu，进度呢？', members), [bots[1]])
  assert.deepEqual(addressed('Shan Wei, your turn.', members), [shan])
  for (const text of ['Ye，继续。', 'Ye Qingdao', 'Chen Xuan', '听听 Chen Xu 的想法？'])
    assert.deepEqual(addressed(text, members), [])
})

test('homophones remain ambiguous in speech while exact written names still work', () => {
  const chen = { ...bots[1], engine: 'codex', model: '' } as Bot
  const other = { ...chen, name: '陈旭' }
  const members = [chen, other]
  assert.deepEqual(addressed('Chen Xu, 你呢？', members), members)
  assert.deepEqual(addressed('陈栩，谈谈看', members), [chen])
  assert.equal(conversationalSpeaker('Chen Xu, what do you think?', members, chen), undefined)
})
