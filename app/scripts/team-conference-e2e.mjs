// Real Codex Live sessions, using the current login and plan. No physical microphone or recording.
// OPENYAK_TEST_PCM=/path/to/question.pcm [OPENYAK_TEST_RATE=24000] node app/scripts/team-conference-e2e.mjs
// Synthetic mono s16le: 开发，怎么避免重复下单？先说一句，再点名请一位同事补充，用问句收尾。
// Optional OPENYAK_TEST_ROUND_PCM at the same rate: 大家轮流说说，怎么减少重复下单？每人一句。
// After that round, OPENYAK_TEST_INTERRUPT_PCM: 等一下，QA，请只说一个最重要的测试。
// OPENYAK_TEST_STRICT_LATENCY=1 fails after cleanup on overlap or latency >= 1s.
// OPENYAK_TEST_HANGUP=1 ends the call in the middle of a reply and checks the transcript.
// OPENYAK_TEST_SILENT_AUDIO=1 separately drops one real downlink turn and tests retry.
/* global window */
import assert from 'node:assert/strict'
import console from 'node:console'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath, URL } from 'node:url'
import { _electron } from 'playwright'

const rate = Number(process.env.OPENYAK_TEST_RATE ?? 16000)
assert.ok(Number.isInteger(rate) && rate >= 8000 && rate <= 96000, 'Invalid OPENYAK_TEST_RATE')
assert.ok(process.env.OPENYAK_TEST_PCM, 'Set OPENYAK_TEST_PCM to a synthetic s16le mono question')
async function fixture(path) {
  const pcm = await readFile(path)
  assert.ok(pcm.length && !(pcm.length % 2) && pcm.length <= rate * 120, 'Expected up to 60s of s16le mono')
  let end = pcm.length / 2
  while (end && Math.abs(pcm.readInt16LE((end - 1) * 2)) < 164) end--
  assert.ok(end, 'Silent PCM fixture')
  let onset = 0
  while (Math.abs(pcm.readInt16LE(onset * 2)) < 164) onset++
  return { base64: pcm.toString('base64'), rate, onset, end }
}
const question = await fixture(process.env.OPENYAK_TEST_PCM)
const round = process.env.OPENYAK_TEST_ROUND_PCM && await fixture(process.env.OPENYAK_TEST_ROUND_PCM)
const interrupt = process.env.OPENYAK_TEST_INTERRUPT_PCM && await fixture(process.env.OPENYAK_TEST_INTERRUPT_PCM)
assert.ok(!interrupt || round, 'Set OPENYAK_TEST_ROUND_PCM to verify every speaker before the interruption')

// Run in the renderer. Only the microphone source is replaced. Observe real
// SDP answers, receive tracks and the one post-gate mix feeding the speakers.
function installProbe() {
  const w = window
  const answers = new Map()
  const seats = new Map()
  const sources = new WeakMap()
  const postGate = new WeakMap()
  const tails = []
  let take = 0
  let manualStop = false
  w.document.addEventListener('click', (e) => {
    if (e.target.closest('.room-stop')) manualStop = true
  }, true)
  let ctx, input, meter, timer, start, questionEnd, barge, onSpeech
  let lastEnergy = -1
  const periods = []
  const samples = new w.Float32Array(2048)
  const online = () => [...seats.values()].filter((s) => s.pc.connectionState === 'connected' && s.gate)
  w.openyak.onLive((event) => {
    if (event.type === 'answer') answers.set(event.sdp, event.id)
    const seat = seats.get(event.id)
    if (!seat || event.type !== 'transcript' || !start || ctx.currentTime < start) return
    // A pause can split one question into several Live items. Stop taking
    // input once peer audio could be mistaken for another host utterance.
    if (event.role === 'user' && !periods.length) {
      if (event.done) {
        seat.host += event.text || seat.partial
        seat.partial = ''
      } else seat.partial += event.text
    }
    if (event.role === 'assistant') {
      if (event.done) seat.answers.push({ at: ctx.currentTime, text: event.text.trim() || seat.draft, deltas: seat.draft })
      else seat.tokens.push({ at: ctx.currentTime, text: event.text })
      seat.draft = event.done ? '' : seat.draft + event.text
    }
  })
  const remote = w.RTCPeerConnection.prototype.setRemoteDescription
  w.RTCPeerConnection.prototype.setRemoteDescription = function (answer) {
    const id = answers.get(answer.sdp)
    if (!id) throw new Error('Unmatched Codex Live SDP answer')
    answers.delete(answer.sdp)
    seats.set(id, { id, pc: this, host: '', partial: '', draft: '', answers: [], tokens: [], tracks: this.getSenders().map((s) => s.track) })
    return remote.call(this, answer)
  }

  function measure() {
    meter.getFloatTimeDomainData(samples)
    const now = ctx.currentTime
    const seat = online().find((s) => s.gate.gain.value > 0)
    if (barge && barge.closedAt === undefined && now >= barge.at && seat?.id !== periods[0].id)
      barge.closedAt = now
    if (barge?.closedAt !== undefined && seat?.id === periods[0].id) barge.resumed = true
    const first = samples.findIndex((s) => Math.abs(s) > 0.005)
    if (first < 0) return
    lastEnergy = now
    const last = samples.findLastIndex((s) => Math.abs(s) > 0.005)
    const until = now - (samples.length - last - 1) / ctx.sampleRate
    if (!seat) {
      // The last samples on the mix can reach this meter after the gate closes.
      if (barge && periods.length === 1) periods[0].last = Math.max(periods[0].last, until)
      return
    }
    const at = now - (samples.length - first) / ctx.sampleRate
    if (periods.at(-1)?.id !== seat.id)
      periods.push({ id: seat.id, at, frames: 0, delay: seat.delay.delayTime.value })
    const period = periods.at(-1)
    period.frames++
    period.last = until
    if (onSpeech && periods.length === 1 && until - period.at >= 0.6 && now - until < 0.015) {
      onSpeech()
      onSpeech = undefined
    }
  }
  const connect = w.AudioNode.prototype.connect
  // cut() resets the production delay as soon as it closes a speaker.
  // Keep an inaudible copy at the original delay to measure what would
  // have played next, even for a reply prepared several seconds earlier.
  function watchTail(seat, source) {
    const before = ctx.createAnalyser()
    const after = ctx.createAnalyser()
    before.fftSize = after.fftSize = 32768
    const shadow = ctx.createDelay(seat.delay.delayTime.maxValue)
    connect.call(source, shadow)
    connect.call(shadow, before)
    connect.call(seat.gate, after)
    postGate.set(seat.gate, after)
    const param = seat.gate.gain
    const value = w.Object.getOwnPropertyDescriptor(w.AudioParam.prototype, 'value')
    let opened
    w.Object.defineProperty(param, 'value', {
      get() { return value.get.call(this) },
      set(level) {
        value.set.call(this, level)
        if (level > 0) {
          manualStop = false
          opened = ctx.currentTime
          shadow.delayTime.value = seat.delay.delayTime.value
          return
        }
        if (opened === undefined) return
        const at = ctx.currentTime
        const cut = {
          take, id: seat.id, openedAt: opened, closedAt: at, delayMs: Math.round(shadow.delayTime.value * 1000),
          status: manualStop ? 'manual interruption' : 'pending',
        }
        opened = undefined
        if (barge && periods[0]?.id === seat.id && at >= barge.at && at < barge.end)
          cut.status = 'host interruption'
        tails.push(cut)
        if (cut.status !== 'pending') return
        w.setTimeout(() => {
          if (opened !== undefined && opened - at < 0.21) {
            cut.status = 'lane reopened'
            return
          }
          const pre = new w.Float32Array(before.fftSize)
          const post = new w.Float32Array(after.fftSize)
          const now = ctx.currentTime
          before.getFloatTimeDomainData(pre)
          after.getFloatTimeDomainData(post)
          const index = (ms) => pre.length + Math.round((at - now + ms / 1000) * ctx.sampleRate)
          if (index(-60) < 0 || index(210) > pre.length) {
            cut.status = 'incomplete sample window'
            return
          }
          // Use disjoint 10 ms RMS windows. Ignore the switching quantum,
          // clicks and activity that also reached the public track.
          function active(data, ms) {
            const lo = index(ms), hi = index(ms + 10)
            let energy = 0
            for (let i = lo; i < hi; i++) energy += data[i] ** 2
            return energy / (hi - lo) > 0.0035 ** 2
          }
          let run = 0
          cut.precedingMs = cut.residualMs = cut.contiguousMs = 0
          for (let t = -60; t < 0; t += 10) if (active(post, t)) cut.precedingMs += 10
          for (let t = 10; t < 210; t += 10) {
            if (active(pre, t) && !active(post, t)) {
              cut.residualMs += 10
              run += 10
              if (t - run <= 30) cut.contiguousMs = Math.max(cut.contiguousMs, run)
            } else run = 0
          }
          cut.status = cut.precedingMs >= 20 && cut.contiguousMs >= 30 ? 'possible clipped tail' : 'measured'
        }, 225)
      },
    })
  }
  w.AudioNode.prototype.connect = function (to, ...args) {
    if (this instanceof w.GainNode && to === this.context.destination) {
      ctx = this.context
      input = ctx.createMediaStreamDestination()
      input.channelCount = 1
      meter = ctx.createAnalyser()
      meter.fftSize = samples.length
      connect.call(this, meter)
      timer = w.setInterval(measure, 12)
    }
    // Identify a gated speaker by its actual remote track, never by the
    // order of network responses or by energy on an uplink.
    // The room disconnects and reconnects its gain nodes at each handoff.
    if (postGate.has(this) && to instanceof w.GainNode) connect.call(this, postGate.get(this))
    if (this instanceof w.MediaStreamAudioSourceNode && to instanceof w.DelayNode)
      sources.set(to, this)
    if (sources.has(this) && to instanceof w.GainNode) {
      const source = sources.get(this)
      const track = source.mediaStream.getAudioTracks()[0]
      const seat = [...seats.values()].find((s) => s.pc.getReceivers().some((r) => r.track === track))
      if (seat) {
        seat.gate = to
        seat.delay = this
        watchTail(seat, source)
      }
    }
    return connect.call(this, to, ...args)
  }
  w.navigator.mediaDevices.getUserMedia = async () => input.stream
  w.silenceDownlinks = (silent) => {
    for (const { pc } of online()) {
      for (const { track } of pc.getReceivers()) track.enabled = !silent
    }
  }
  function prepare({ base64, rate }) {
    const pcm = new w.Int16Array(w.Uint8Array.from(w.atob(base64), (c) => c.charCodeAt(0)).buffer)
    const source = ctx.createBufferSource()
    source.buffer = ctx.createBuffer(1, pcm.length, rate)
    source.buffer.copyToChannel(w.Float32Array.from(pcm, (v) => v / 32768), 0)
    source.connect(input)
    return source
  }
  w.playHost = (prompt, interruption) => {
    take++
    periods.length = 0
    barge = onSpeech = undefined
    for (const seat of seats.values()) {
      seat.host = seat.partial = seat.draft = ''
      seat.answers = []
      seat.tokens = []
    }
    if (interruption) {
      // Keep the first answer, its transcript and its audio clock intact.
      const next = prepare(interruption)
      onSpeech = () => {
        const at = ctx.currentTime + 0.01
        barge = {
          at: at + interruption.onset / interruption.rate,
          end: at + interruption.end / interruption.rate,
        }
        next.start(at)
      }
    }
    const source = prepare(prompt)
    start = ctx.currentTime + 0.4
    questionEnd = start + prompt.end / prompt.rate
    source.start(start)
  }
  w.probe = () => ({
    // Check elapsed silence only while the test expects a further
    // speaker. A long, uninterrupted contribution is not a stall.
    stalled: ctx && questionEnd && ctx.currentTime - Math.max(questionEnd, barge?.end ?? 0, lastEnergy) >= 10,
    missed: w.document.querySelector('.room-notices [role=alert] button')?.textContent === '重试',
    online: online().length,
    peers: [...seats.values()].map(({ id, host, partial, answers, tokens, pc }) => ({
      id, host: host + partial, answers, tokens, state: pc.connectionState,
    })),
    periods, questionEnd, barge,
    time: ctx?.currentTime,
    quiet: ctx && ctx.currentTime - lastEnergy > 0.18,
    idle: ctx && ctx.currentTime - lastEnergy > 0.65 && !online().some((s) => s.gate.gain.value > 0) &&
      !w.document.querySelector('.room-stop, .room-tile.is-talking'),
    released: ctx?.state === 'closed' && input.stream.getTracks().every((t) => t.readyState === 'ended') &&
      [...seats.values()].every((s) => s.pc.connectionState === 'closed' && s.tracks.every((t) => t.readyState === 'ended')),
  })
  w.tailChecks = () => tails
  w.stopProbe = () => {
    w.clearInterval(timer)
    return tails
  }
}

const normalize = (s) => s.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase()
const filler = /^(?:嗯+|啊+|哦+|好[的啊]?|可以|是的?|对的?|同意|没问题|收到|明白了?|没错|ok(?:ay)?|yeah|yes|sure|right|uhhuh|agreed)+$/
const lanes = new Map()
const voiceIds = new Set()
const timings = new Map()
function latency(label, seconds) {
  if (!timings.has(label)) timings.set(label, [])
  timings.get(label).push(seconds)
  const flag = seconds >= 1 ? ' [>= 1s]' : seconds < 0 ? ' [overlap]' : ''
  console.log(label + ' (ms):', Math.round(1000 * seconds) + flag)
  assert.ok(seconds < 10, label + ' exceeded the 10 second stall limit')
}

// Keep functional and timing results separate. Print slow or overlapping
// samples even when the room passed all its routing and cleanup assertions.
function reportLatency() {
  let misses = 0
  for (const [label, samples] of timings) {
    const ok = samples.filter((s) => s >= 0 && s < 1).length
    misses += samples.length - ok
    console.log(label, 'within [0, 1s):', ok + '/' + samples.length)
  }
  if (process.env.OPENYAK_TEST_STRICT_LATENCY === '1')
    assert.equal(misses, 0, 'Latency target missed or voices overlapped')
}
function verify({ peers, periods, questionEnd, barge }, lines, group = false) {
  const [host, first] = lines
  assert.ok(host && !host.bot_id, 'Expected a host question first')
  assert.equal(lines.filter((l) => !l.bot_id).length, barge ? 2 : 1, 'Unexpected number of host turns')
  const replies = barge ? [first, lines[3]] : group || round ? lines.slice(1) : lines.slice(1, 3)
  const second = replies[1]
  assert.ok(first && second, 'Missing voice replies')
  if (!group) assert.equal(first.name, '陈栩')
  assert.ok(host.voice_id && host.voice_id === first.voice_id, 'First reply did not use direct Codex Live')
  assert.ok(second.voice_id && first.voice_id !== second.voice_id, 'Missing unique peer voice_id')
  assert.notEqual(first.bot_id, second.bot_id, 'No change of speaker')
  const question = normalize(host.text)
  assert.ok(question.length >= 6, 'Host transcription too short for comparison')
  const pairs = Array.from({ length: question.length - 1 }, (_, i) => question.slice(i, i + 2))
  const heard = peers.filter(({ host }) => pairs.filter((s) => normalize(host).includes(s)).length >= pairs.length * 0.6)
  assert.equal(heard.length, 4, 'Four distinct Live sessions must hear the same host question before peer audio')
  if (round) {
    for (const s of heard)
      assert.match(normalize(s.host), /下[单單]|[订訂][单單]/u, 'Missing order topic on one of the four inputs')
  }
  assert.ok(periods.length >= 2 && periods[0].id !== periods[1].id, 'Missing two independent audible connections')
  if (barge) {
    const correction = lines[2]
    assert.equal(lines.length, 4, 'Unexpected extra turns after interruption')
    assert.ok(!correction.bot_id && correction.voice_id === second.voice_id, 'Missing direct voice interruption')
    assert.match(normalize(correction.text), /测试|測試|test/, 'Missing QA instruction in the interruption')
    assert.equal(second.name, '叶青', 'Interruption was routed to the wrong participant')
    assert.ok(first.interrupted && !second.interrupted, 'Expected only the developer to be interrupted')
    assert.ok(periods[0].at < barge.at && periods[0].last >= barge.at, 'No speech overlapped the interruption')
    assert.ok(barge.closedAt < barge.end, 'The interrupted speaker did not yield during host speech')
    assert.ok(!barge.resumed, 'Interrupted audio lane reopened after yielding')
    assert.ok(periods[0].last < barge.end && periods[1].at >= barge.end, 'Speech resumed before the host finished')
  }
  if (group) {
    assert.equal(replies.length, 4, 'Expected one reply from every member')
    assert.equal(new Set(replies.map((l) => l.bot_id)).size, 4, 'A member spoke twice in the round')
    assert.equal(new Set(periods.map((p) => p.id)).size, 4, 'Expected four independent audible lanes')
  }
  if (round) assert.equal(periods.length, replies.length, 'Mismatch between audible and saved turns')
  for (const [i, line] of replies.entries()) {
    const period = periods[i]
    const peer = heard.find((s) => s.id === period.id)
    assert.ok(line.bot_id && (barge || !line.interrupted) && line.text.trim(), 'Incomplete voice turn')
    assert.ok(line.voice_id && !voiceIds.has(line.voice_id), 'Missing or reused voice_id for ' + line.name)
    voiceIds.add(line.voice_id)
    if (!barge && !lanes.has(line.bot_id)) lanes.set(line.bot_id, period.id)
    assert.equal(lanes.get(line.bot_id), period.id, 'Speaker switched audio lane: ' + line.name)
    // A Live item can begin while another member has the floor. The
    // public line is the exact audible suffix, sometimes over two items.
    const expected = normalize(line.text)
    if (group || (barge && i === 1))
      assert.doesNotMatch(expected, filler, 'Only an acknowledgement: ' + line.name + ' ' + line.text)
    // Compare the original Live events to their actual playout interval,
    // including a contribution prepared during a previous speaker's turn.
    const onset = period.at - period.delay
    const end = period.last - period.delay
    const answers = peer?.answers.filter((a) => a.at >= onset - 1.5 && a.at <= end + 3) ?? []
    const matches = answers.some((_, index) => ['text', 'deltas'].some((key) =>
      normalize(answers.slice(0, index + 1).map(a => a[key]).join('')).endsWith(expected)))
    // The public turn can close on a named question before a remote
    // item is finalized. Check the exact sequence up to its last delta,
    // even when the provider adds a later muted sentence to that item.
    let spoken = ''
    const streamed = peer?.tokens.some(({ at, text }) => {
      if (at < onset - 1.5 || at > end + 0.8) return false
      spoken += normalize(text)
      return spoken.endsWith(expected)
    })
    assert.ok(expected && (matches || streamed), 'Audio lane and saved speaker disagree: ' + JSON.stringify({period, answers, expected}))
    assert.ok(period.frames >= 6 && period.last - period.at > 0.09, 'Insufficient post-gate audio for ' + line.name)
  }
  console.log('Four WebRTC inputs verified. Audible speakers:', replies.map((l) => l.name).join(barge ? ' → host → ' : ' → '))
  latency('Host end to first audio', periods[0].at - questionEnd)
  if (barge) {
    latency('Host interruption onset to last developer audio', periods[0].last - barge.at)
    latency('Host interruption onset to developer gate closed', barge.closedAt - barge.at)
    latency('Host interruption end to first QA audio', periods[1].at - barge.end)
    return
  }
  for (let i = 1; i < replies.length; i++)
    latency('Speaker handoff gap', periods[i].at - periods[i - 1].last)
}

const root = fileURLToPath(new URL('../../', import.meta.url))
const app = process.env.OPENYAK_TEST_APP
const profile = await mkdtemp(join(tmpdir(), 'openyak-conference-'))
const env = { ...process.env }
for (const key of Object.keys(env)) if (key.startsWith('OPENYAK_')) delete env[key]
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
env.OPENYAK_DATA_DIR = profile
env.OPENYAK_LANGUAGE = 'zh-CN'
if (!app) env.OPENYAK_CORE_BIN = join(root, 'core/target/release/openyak-core')
let desktop, page, project
const errors = []
const button = (name) => page.getByRole('button', { name, exact: true })
const snapshot = () => page.evaluate(async (project_id) => {
  const data = await window.openyak.request('team.snapshot', { project_id })
  const call = data.calls.at(-1)
  return {
    status: call?.status, lines: call?.lines ?? [],
    attempts: data.attempts.filter((a) => a.call).map((a) => [a.call.mode, a.status]),
  }
}, project)
try {
  desktop = await _electron.launch({
    executablePath: app
      ? resolve(app.endsWith('.app') ? join(app, 'Contents/MacOS/OpenYak') : app)
      : createRequire(import.meta.url)('electron'),
    args: app ? [] : [join(root, 'app')],
    env,
  })
  page = await desktop.firstWindow()
  page.setDefaultTimeout(12000)
  page.on('pageerror', (e) => errors.push(e.message))
  await desktop.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.webContents.session.setPermissionRequestHandler((_contents, _permission, reply) => reply(false))
    win.webContents.setAudioMuted(true)
    win.webContents.setBackgroundThrottling(false)
    win.setOpacity(0)
    win.setFocusable(false)
    win.setIgnoreMouseEvents(true)
    if (process.platform === 'darwin')
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    win.showInactive()
  })
  assert.ok(await page.evaluate(() => window.openyak.codexConnected()), 'Sign in to Codex before testing')
  project = await page.evaluate(async () => {
    const { request } = window.openyak
    const { id } = await request('project.managed', { name: '下单体验评审' })
    await request('team.template', { project_id: id, engine: 'codex', template: 'engineering' })
    return id
  })
  await page.reload()
  await button('快速通话').click()
  await button('参会人 (2)').click()
  await button('邀请成员').click()
  for (const input of await page.locator('.live-picker input').all()) await input.check()
  await button('加入通话').click()
  await button('参会人 (5)').waitFor()
  await page.locator('button.room-tile').filter({ hasText: '陈栩' }).click()
  await button('聊天').click()
  await page.evaluate(installProbe)
  await button('打开麦克风').click()
  await page.waitForFunction(() => {
    const probe = window.probe()
    if (probe.released) throw new Error('All Live sessions closed before the room was ready')
    return probe.online === 4 && window.document.querySelector('.room-clock')?.textContent.includes('4/4')
  }, null, { timeout: 60000 })
  if (process.env.OPENYAK_TEST_SILENT_AUDIO === '1') await checkRetry()
  else await checkConversation()
  if (process.env.OPENYAK_TEST_HIDE === '1') {
    await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide())
    await page.waitForFunction(() => window.probe().released, null, { polling: 50, timeout: 5000 })
    await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive())
    await button('打开麦克风').waitFor()
    await page.waitForTimeout(1600)
    assert.ok((await page.evaluate(() => window.probe())).released, 'Capture restarted after hide')
    console.log('Hidden room released every track and stayed disconnected after restore.')
  }
  // Hang up while the first speaker is still talking. The question and the
  // part that was heard must reach the transcript before the call closes.
  const spoken = process.env.OPENYAK_TEST_HANGUP === '1' && (await snapshot()).lines.length
  if (spoken !== false) {
    await page.evaluate((args) => window.playHost(args), question)
    await page.waitForFunction(() => {
      const first = window.probe().periods[0]
      return first && first.last - first.at > 1
    }, null, { polling: 50, timeout: 45000 })
  }
  await button('挂断').click()
  await page.waitForFunction(() => window.probe().released)
  await page.waitForFunction(() => !window.document.querySelector('.room-stop'))
  let ended = await snapshot()
  for (let i = 0; i < 30 && ended.status !== 'ended'; i++) {
    await page.waitForTimeout(100)
    ended = await snapshot()
  }
  assert.equal(ended.status, 'ended')
  if (spoken !== false) {
    const [asked, answered] = ended.lines.slice(spoken)
    assert.ok(asked?.text && answered?.text, 'Hanging up lost the last turn')
    assert.equal(answered.interrupted, true)
    console.log('Hangup mid-reply saved the question and the part that was heard.')
  }
  assert.deepEqual(errors, [])
  console.log('Conference ended. Capture, uplinks, peers and audio context released.')
} catch (e) {
  console.error('Conference failed', errors, JSON.stringify(await page?.evaluate(() => ({
    probe: window.probe?.(), alert: window.document.querySelector('.meeting [role=alert]')?.textContent,
  })).catch(() => null)), project && await snapshot().catch(() => null))
  throw e
} finally {
  try {
    if (page && !page.isClosed()) {
      if (await button('挂断').isVisible().catch(() => false))
        await button('挂断').click({ timeout: 2000 }).catch(() => {})
      const tails = await page.evaluate(() => window.stopProbe?.()).catch(() => null)
      console.log('Per-lane tail checks (audio clock seconds, residual window 200 ms):', JSON.stringify(tails))
    }
    await desktop?.close()
  } finally {
    await rm(profile, { recursive: true, force: true })
  }
}
reportLatency()

async function checkConversation() {
  await page.evaluate((args) => window.playHost(args), question)
  await page.waitForFunction(() => {
    const probe = window.probe()
    if (probe.missed) throw new Error('Live response deadline during the first question')
    if (probe.released) throw new Error('All Live sessions closed during the first question')
    const second = probe.periods[1]
    if (!second && probe.stalled) throw new Error('Ten seconds without the expected peer response')
    return second && second.frames >= 6 && second.last - second.at > 0.09
  }, null, { timeout: 75000 })
  const deadline = Date.now() + 30000
  let state = await snapshot()
  while (state.lines.length < 3 && Date.now() < deadline) {
    await page.waitForTimeout(150)
    state = await snapshot()
  }
  assert.ok(state.lines.length >= 3, 'Two voice replies were not committed')
  if (round) {
    // Allow a named handoff back to the original speaker to finish before
    // resetting the probe, including the tail of the public audio track.
    await page.waitForFunction(() => window.probe().idle, null, { timeout: 60000 })
    state = await snapshot()
  }
  verify(await page.evaluate(() => window.probe()), state.lines)
  if (round) {
    const offset = state.lines.length
    await page.evaluate((args) => window.playHost(args), round)
    await page.waitForFunction(() => {
      const probe = window.probe()
      if (probe.missed) throw new Error('Live response deadline during the round')
      if (probe.released) throw new Error('All Live sessions closed during the group round')
      if (probe.periods.length < 4 && probe.stalled) throw new Error('Ten seconds of silence in the group round')
      return probe.periods.length >= 4 && probe.idle
    }, null, { timeout: 90000 })
    const group = await snapshot()
    verify(await page.evaluate(() => window.probe()), group.lines.slice(offset), true)
    assert.equal(group.attempts.length, 0, 'Voice answers fell back to a text worker')
  }
  if (interrupt) {
    const offset = (await snapshot()).lines.length
    await page.evaluate(([prompt, correction]) => window.playHost(prompt, correction), [question, interrupt])
    await page.waitForFunction(() => {
      const probe = window.probe()
      if (probe.missed) throw new Error('Live response deadline during the interruption')
      if (probe.released) throw new Error('All Live sessions closed during the interruption')
      if (probe.periods.length < 2 && probe.stalled) throw new Error('Ten seconds of silence in the interruption test')
      if (probe.periods.length >= 2 && !probe.barge) throw new Error('Missed the first speaker')
      return probe.barge && probe.periods.length >= 2 && probe.idle
    }, null, { timeout: 60000 })
    // Leave time for an incorrectly resumed queue to surface after QA finishes.
    await page.waitForTimeout(1800)
    const final = await snapshot()
    const probe = await page.evaluate(() => window.probe())
    assert.ok(probe.idle && probe.online === 4, 'Old floor resumed or a participant disconnected')
    assert.equal(final.attempts.length, 0, 'Interruption fell back to a text worker')
    verify(probe, final.lines.slice(offset))
  } else if (await button('打断').isVisible()) {
    await button('打断').click()
    await button('打断').waitFor({ state: 'hidden' })
  }
  await page.waitForFunction(() => window.probe().quiet)
  if (round) {
    // Each check needs 225 ms of audio after the speaker's lane closes.
    await page.waitForFunction(() => window.tailChecks().every((c) => c.status !== 'pending'), null, { timeout: 5000 })
    const checks = await page.evaluate(() => window.tailChecks())
    const normal = checks.filter((c) => c.status !== 'host interruption')
    assert.ok(normal.length >= (interrupt ? 7 : 6), 'Missing per-speaker tail observations')
    assert.ok(normal.every((c) => c.status === 'measured'), 'Unverified or clipped speaker tail')
  }
}

async function checkRetry() {
  const offset = (await snapshot()).lines.length
  await page.evaluate((prompt) => {
    window.silenceDownlinks(true)
    window.playHost(prompt)
  }, question)
  await page.waitForFunction(() => window.probe().missed, null, { timeout: 16000 })
  const stalled = await page.evaluate(() => window.probe())
  const elapsed = stalled.time - stalled.questionEnd
  console.log('Silent downlinks, host end to retry notice (ms):', Math.round(elapsed * 1000))
  assert.ok(elapsed > 0 && elapsed < 8, 'No bounded recovery when Live audio stalls')
  assert.equal(stalled.periods.length, 0)
  assert.equal((await snapshot()).lines.length, offset, 'Committed an inaudible reply')
  assert.equal((await snapshot()).attempts.length, 0, 'Timeout started a slow text worker')
  await page.evaluate(() => window.silenceDownlinks(false))
  await page.waitForTimeout(500)
  assert.equal((await page.evaluate(() => window.probe())).periods.length, 0, 'Late audio reopened the room')
  await button('重试').click()
  await page.waitForFunction(() => {
    const probe = window.probe()
    return probe.periods.length && probe.idle
  }, null, { timeout: 45000 })
  const retry = await snapshot()
  assert.equal(retry.attempts.length, 0)
  assert.equal(retry.lines.slice(offset).filter((l) => !l.bot_id).length, 1)
  assert.ok(retry.lines[offset + 1]?.voice_id, 'Retry did not produce a new Live answer')
  console.log('Recovered on the warm Live session with one host question.')
}
