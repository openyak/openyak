import test from 'node:test'
import assert from 'node:assert/strict'
import type { Bot, TeamCall } from '../src/shared/team.ts'
import { livePrompt, liveSeats, liveRound } from '../src/renderer/src/teams/liveRoom.ts'
import { LiveBuffer, historyMs, peerBoundary, VoiceInterrupt } from '../src/renderer/src/teams/liveBuffer.ts'

import { canYield, LivePlayout, responseBudgetMs } from '../src/renderer/src/teams/livePlayout.ts'

const lead = {
  id: 'a',
  name: '小林',
  role: '开发',
  engine: 'codex',
  brief: 'PRIVATE',
} as Bot
const assistant = {
  ...lead,
  name: '小郑',
  role: '秘书',
  system_role: 'secretary',
  id: 'b',
} as Bot
const call = {
  id: 'room',
  topic: '订单',
  members: [
    { bot_id: 'a', from: 0 },
    { bot_id: 'b', from: 1 },
  ],
  lines: [
    { name: '老板', text: 'EARLIER' },
    { name: '老板', text: '公开提问' },
  ],
} as TeamCall

test('Live connects distinct default Codex members, with no pre-invitation or private data', () => {
  const members = [lead, assistant, { ...lead, id: 'c', model: 'custom' }, { ...lead, id: 'd', paused: true }]
  const seats = liveSeats(call, members, true, assistant)
  assert.deepEqual(
    seats.map((s) => s.member),
    ['b', 'a'],
  )
  for (const { room, member } of seats) {
    assert.equal(JSON.parse(room).liveMember.id, member)
    assert.equal(JSON.parse(room).callId, call.id)
    assert.match(room, /公开提问/)
    assert.doesNotMatch(room, /PRIVATE|EARLIER/)
  }
  const prompt = livePrompt(call, assistant)
  assert.match(prompt, /公开提问/)
  assert.doesNotMatch(prompt, /PRIVATE|EARLIER/)
  assert.deepEqual(liveSeats(call, members, false), [{ member: '', room: '' }])
})

test('only a still-streaming candidate from the current speaker may replay its opening', () => {
  const buffer = new LiveBuffer()
  assert.equal(buffer.append(100, ' '), false)
  assert.equal(buffer.delay(100, 0, 10), undefined)
  buffer.append(600, '我会')
  buffer.append(860, '测试')
  assert.equal(buffer.delay(900, 400, 510), 300)
  assert.equal(buffer.delay(900, 400, 210), undefined)
  assert.equal(buffer.delay(900, 700, 750), undefined)
  assert.equal(buffer.delay(601 + historyMs, 0, 390), undefined)
  assert.equal(buffer.finish(1000, '我会测试。'), '我会测试。')
  assert.equal(buffer.delay(1001, 0, 990), undefined)
  buffer.append(1300, '另一个问题')
  assert.equal(buffer.start, 1300)
})

test('adjacent partial speech items preserve the onset without joining different answers', () => {
  const buffer = new LiveBuffer()
  buffer.append(150, '幂等')
  buffer.finish(500, '幂等')
  buffer.append(650, '键')
  assert.equal(buffer.start, 150)
  assert.equal(buffer.finish(900, '键'), '幂等键')
  buffer.append(2000, '我们')
  assert.equal(buffer.start, 2000)
  assert.equal(buffer.finish(3000, '我们再看一下。'), '我们再看一下。')
})

test('a listener never plays its stale opening to the previous host question', () => {
  const buffer = new LiveBuffer()
  buffer.append(50, '不应播出。')
  assert.equal(buffer.delay(500, 300, 410), undefined)
  buffer.append(930, '边界条件', 300)
  assert.equal(buffer.delay(1030, 300, 900), 100)
  assert.equal(buffer.finish(1300, '不应播出。边界条件'), '边界条件')
})

test('a named handoff reserves its retry until the previous muted answer stops', () => {
  const b = new LiveBuffer()
  b.append(10610, '关键')
  b.append(19670, '校验')
  assert.equal(b.blockingHandoff(13440, 19680), true)
  b.append(19840, '。')
  assert.equal(b.blockingHandoff(13440, 20000), true)
  assert.equal(b.blockingHandoff(13440, 20200), false)
  assert.equal(b.delay(20200, 13440, 17160, 'peer'), undefined)
  b.finish(20300, '关键是校验。')
  assert.equal(b.blockingHandoff(13440, 20305), false)
  b.append(20400, '并发')
  assert.equal(b.blockingHandoff(13440, 20500), false)
})

test('only the exact handoff echo can release an adjacent answer from a muted draft', () => {
  const b = new LiveBuffer()
  b.append(15500, '说实现？不重复落单，乔安，需求上还有什么边界要补充吗?')
  b.append(21200, '加重试窗口')
  b.splitHandoff('乔安，需求上还有什么情况要核实吗？', 16400, 18400)
  b.splitHandoff('要补充吗？', 16400, 18400)
  b.splitHandoff('乔安需求上还有什么边界要补充吗？', 22000, 18400)
  assert.equal(b.start, 15500)
  b.splitHandoff('乔安需求上还有什么边界要补充吗？', 16400, 18400)
  assert.equal(b.delay(21240, 16400, 19900, 'peer'), 40)
  b.append(21700, '和过期规则。')
  assert.equal(b.finish(22800, '原来的转写。'), '加重试窗口和过期规则。')
})

test('a targeted prompt can split a newly answered clause from an older muted turn', () => {
  for (const [end, at, punctuation] of [[14900, 15400, '?'], [15580, 15930, '。']] as const) {
    const b = new LiveBuffer()
    b.append(9980, '上个问题')
    b.append(end, punctuation)
    b.append(at, '测并发')
    b.splitHandoff('叶青，测试怎么覆盖？', 13200, end + 20)
    assert.equal(b.start, 9980)
    b.splitHandoff('叶青，测试怎么覆盖？', 13200, 14200)
    assert.equal(b.delay(at + 20, 13200, 14500, 'peer'), 20)
    assert.equal(b.finish(at + 700, '旧回答。测并发'), '测并发')
  }
})

test('a pending handoff starts at the answer after a detached acknowledgement', () => {
  const b = new LiveBuffer()
  for (const [at, text] of [
    [14773, '嗯'],
    [16203, ','],
    [16235, '可以'],
    [16731, '。'],
    [18459, '补'],
    [18651, '充并'],
    [19040, '发'],
  ] as const)
    b.append(at, text)
  assert.equal(b.delay(19200, 11700, 19000, 'peer'), 741)
  assert.equal(b.tokens[0].text, '补')
  b.append(19350, '回放')
  assert.equal(b.finish(20200, '嗯，可以。补充并发回放'), '补充并发回放')
})

test('only an explicit contribution round withholds a bare acknowledgement', () => {
  const b = new LiveBuffer()
  b.append(100, '嗯')
  b.append(200, '，可以。')
  assert.equal(b.delay(450, 0, 20, 'round'), undefined)
  assert.equal(b.delay(450, 0, 20, 'peer'), 350)
  assert.equal(b.delay(450, 0, 20), 350)
  b.append(540, '但需要测试。')
  assert.equal(b.delay(600, 0, 20, 'round'), 500)
  assert.equal(b.finish(800, '嗯，可以。但需要测试。'), '嗯，可以。但需要测试。')
  b.append(1100, '不可以。')
  b.append(2000, '要先审核。')
  assert.equal(b.delay(2100, 0, 20, 'peer'), 1000)
})

test('stage only the next eligible seat in an explicit contribution round', () => {
  const c = {
    ...call,
    lines: [
      ...call.lines.slice(0, 1),
      {
        name: '主持人',
        bot_id: null,
        text: '大家轮流说说怎么做，每人一句',
        at: '',
      },
    ],
  }
  const all = [lead, assistant]
  const plan = liveRound(c, all, ['b'], lead)
  assert.equal(plan?.next?.member, 'b')
  assert.match(plan!.next!.prompt, /大家轮流说说/)
  assert.doesNotMatch(plan!.next!.prompt, /PRIVATE|EARLIER/)
  assert.equal(liveRound(c, all, ['b'], lead, '大家都能听到吗？'), undefined)
  assert.equal(liveRound(c, all, [], lead, '可以吗？'), undefined)
  assert.equal(liveRound(c, all, ['b'], assistant)?.next, undefined)
  assert.equal(
    liveRound({ ...c, members: [...c.members, { bot_id: 'c', from: 2 }] }, all, ['b'], lead),
    undefined,
  )
})

test('a late transcript completion does not hold a finished handoff open', () => {
  assert.equal(canYield(18120, 17340, 17780), true)
  assert.equal(canYield(18120, 17340, 17995), false, 'trailing syllable')
  assert.equal(canYield(18120, 17950, 17780), false, 'new caption')
  assert.equal(canYield(18120, 17340, undefined), false, 'audio has not arrived')
  assert.equal(canYield(18120, 17340, 15200), false, 'silence before a new sentence')
})

test('barge-in depends on sustained local sound during playback, not a click or old mic history', () => {
  const detector = new VoiceInterrupt()
  const quiet = new Float32Array(2048).fill(0.002)
  const speech = new Float32Array(2048).fill(0.025)
  for (let i = 0; i < 10; i++) assert.equal(detector.update(speech, i * 32, false), false)
  assert.equal(detector.update(speech, 320, true), false)
  assert.equal(detector.update(speech, 352, true), false)
  assert.equal(detector.update(quiet, 384, true), false)
  assert.equal(detector.update(speech, 416, true), false)
  assert.equal(detector.update(speech, 448, true), false)
  assert.equal(detector.update(speech, 480, true), false)
  assert.equal(detector.update(speech, 512, true), true)
  assert.equal(detector.update(speech, 720, true), false)
  assert.equal(detector.update(speech, 1000, true), false)
})

test('the next seat can use its in-flight response to the same round, never an older question', () => {
  const b = new LiveBuffer()
  b.append(39610, '压测并发和重试，')
  b.finish(41240, '压测并发和重试，')
  b.append(41380, '验证无重复单。')
  assert.equal(b.delay(43500, 39700, 43210, 'peer'), undefined)
  assert.equal(b.delay(43500, 39700, 43210, 'round', 37500), 3890)
  assert.equal(b.delay(43500, 41000, 43210, 'round', 40000), undefined)
  assert.equal(b.delay(43500, 39700, 37100, 'round', 37500), undefined)
})

test('a response to the host waiting in a peer lane cannot pre-empt a later named question', () => {
  const b = new LiveBuffer()
  b.append(12800, '陈栩，')
  b.append(15080, '你怎么设计？')
  const afterName = peerBoundary(11000, 14000)
  assert.equal(b.delay(15160, afterName, 14900, 'peer'), undefined)
  b.append(17100, '压测并发', afterName)
  assert.equal(b.delay(17150, afterName, 16400, 'peer'), 50)
  assert.equal(b.finish(18200, '陈栩，你怎么设计？压测并发'), '压测并发')
})

test('a completed single-sentence contribution survives other speakers but cannot leak across rounds', () => {
  const b = new LiveBuffer()
  function answer(start: number, text: string) {
    b.append(start, text)
    b.finish(start + 500, text)
    b.retainRound(1000, 2800)
  }
  answer(80, '上个话题。')
  answer(1100, '好的。')
  answer(1850, '你觉得呢？')
  assert.equal(b.roundDraft(2500), undefined)
  answer(2600, '校验唯一索引。')
  answer(4400, '另一个人的回答。')
  assert.equal(b.roundDraft(19000)?.content, '校验唯一索引。')
  assert.equal(b.roundDraft(34000), undefined)
  b.clearRound()
  assert.equal(b.roundDraft(19000), undefined)
})

test('a delayed nomination cannot revive a sentence that started before the host correction', () => {
  const b = new LiveBuffer()
  b.append(64590, '陈栩，')
  b.append(65780, '你看呢？')
  b.append(67850, '并发下单。')
  assert.equal(b.delay(68000, 66340, 67000), 150)
  assert.equal(b.finish(69200, '陈栩，你看呢？并发下单。'), '并发下单。')
  b.append(70000, '不应该播出。')
  b.append(70500, '乔安，你说呢？', 70200)
  assert.equal(b.delay(71000, 70200, 70950, 'peer'), undefined)
})

test('a longer question can be answered as soon as the speaker has named the listener', () => {
  const b = new LiveBuffer()
  b.append(15320, '哦，覆盖并发和回滚用')
  b.finish(16780, '哦，覆盖并发和回滚用')
  b.append(16950, '例')
  const since = peerBoundary(9950, 16210, 12230)
  assert.equal(b.delay(17100, since, 16800, 'peer'), 1780)
  assert.equal(b.delay(17100, peerBoundary(9950, 16210, 15500), 16800, 'peer'), undefined)
  assert.ok(peerBoundary(11000, 13660, 12100) > 12800)
})

test('delayed WebRTC playout retains the last syllables after transcript completion', () => {
  // A8: QA replay at +6091 ms. Live finished its transcript at 44.662 s,
  // but 幂等 was still audible until about 45.19 s.
  const p = new LivePlayout(41600)
  assert.equal(p.poll(42150, true), 'wait')
  p.caption(44507, '验证幂等。', false, true)
  p.caption(44662, '验证幂等。', true, false)
  assert.equal(p.poll(44725, true), 'wait')
  assert.equal(p.poll(44932, false), 'wait')
  assert.equal(p.poll(45190, true), 'wait')
  assert.equal(p.poll(45380, false), 'wait')
  assert.equal(p.poll(45460, false), 'drained')
})

test('no caption or prompt can reset the first audio deadline', () => {
  const p = new LivePlayout(1200)
  p.caption(1280, '你', false, false)
  p.caption(1800, '你好。', true, false)
  assert.equal(p.poll(5000, false), 'wait')
  p.caption(6300, '迟到的回答', false, false)
  assert.equal(p.poll(1200 + responseBudgetMs, false, true), 'timeout')
  assert.ok(responseBudgetMs < 6000)
})

test('a part boundary in the middle of a sentence does not release the floor', () => {
  const p = new LivePlayout(10000)
  p.poll(10400, true)
  p.caption(10710, '接口做幂等，唯一', true, false)
  assert.ok(p.canContinue)
  assert.equal(p.poll(11500, false), 'wait')
  p.caption(11600, '接口做幂等，唯一键', false, false)
  assert.equal(p.canContinue, false)
  assert.equal(p.poll(12100, true), 'wait')
  p.caption(12200, '接口做幂等，唯一键挡重复。', true, false)
  assert.equal(p.poll(12800, false, true), 'wait')
  assert.equal(p.poll(12800, false), 'drained')
})

test('sporadic mic peaks cannot keep a silent speaker on the floor indefinitely', () => {
  const p = new LivePlayout(0)
  p.poll(600, true)
  p.caption(650, '说完了。', true, false)
  assert.equal(p.poll(1150, false, false, 1100), 'wait')
  assert.equal(p.poll(1510, false, false, 1500), 'drained')
})

test('a lost final signal has bounded recovery and cannot suppress sustained speech', () => {
  const p = new LivePlayout(0)
  p.caption(140, '正在发言', false, false)
  for (let at = 500; at <= 15000; at += 500) assert.equal(p.poll(at, true), 'wait')
  assert.equal(p.poll(16500, false), 'drained')
})

test('a named handoff keeps one completed reply through the preceding speaker’s drain', () => {
  const b = new LiveBuffer()
  b.append(2000, '旧问题。')
  b.finish(2150, '旧问题。')
  assert.equal(b.takeHandoff(2300, 2100), undefined)
  b.append(2400, '你怎么测？')
  b.finish(2600, '你怎么测？')
  assert.equal(b.takeHandoff(2800, 2100), undefined)
  b.append(3000, '并发重试。')
  b.finish(3250, '并发重试。')
  assert.equal(b.takeHandoff(3300, 2100)?.content, '并发重试。')
  assert.equal(b.takeHandoff(3400, 2100), undefined)
})
