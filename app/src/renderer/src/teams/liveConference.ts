import { LivePlayout } from './livePlayout'
import { LiveBuffer, peerBoundary, VoiceInterrupt } from './liveBuffer'
import { isInterruptionOnly } from './callRouting'
import type { Bot } from '../../../shared/team'
import { t } from '../locale'
import { LiveEndpoint } from './liveEndpoint'
import { liveFollowUp } from './liveRoom'
import type { liveRound } from './liveRoom'
import { cleanTranscript, HostSuffix, LiveInput, Readback, transcriptGrace } from './liveTranscript'

const unavailable = () => t(
  'Codex Live disconnected. Check your Codex login, Live access and connection, then retry.',
  'Codex Live 未连接。请检查 Codex 登录、Live 权限和网络后重试。',
)
const mismatch = () => t(
  'Codex Live could not read the reply faithfully. See the transcript.',
  'Codex Live 未能准确播报，请以文字答复为准。',
)

export type Exchange = {
  bot: Bot
  question: string
  prompt: string
  round?: ReturnType<typeof liveRound>
  namesPeer(line: string, speaker: Bot): boolean
  nominee?(line: string): string | undefined
  finish(reply: string, interrupted: boolean, question: string): void
}
export type Preview = Pick<Exchange, 'bot' | 'question'> & { reply: string }
export type Seat = { member: string; room: string }
type Callbacks = {
  ready(): void
  participants(ids: string[]): void
  close(error?: string): void
  partial(text: string): void
  receive(text: string): Exchange | undefined
  preview(value: Preview | null): void
  speaking(active: boolean): void
  playing(active: boolean): void
  warning(message: string): void
  retryable(available: boolean): void
}
type Lane = {
  endpoint: LiveEndpoint
  heard: number
  buffer: LiveBuffer
}
type Turn = {
  lane: Lane
  opened: number
  exchange?: Exchange
  read?: Readback
  lag?: number
  playout: LivePlayout
  namedAt?: number
  handoff?: { prompt: string; question: string; at: number }
  hostEnd?: number
  prefix?: string
  requested: boolean
  sealed?: boolean
  started: boolean
  reply: string
}

// The one endpoint that cannot hear the current speaker is the speaker's
// own. It is the only authority for new host turns. The other input streams
// include the same host plus peer audio and must never enqueue host turns.
export function connect(seats: Seat[], initiallyMuted: boolean, callbacks: Callbacks) {
  const context = new AudioContext()
  const mix = context.createGain()
  mix.connect(context.destination)
  const lanes = new Map<string, Lane>()
  let ear: Lane | undefined
  let turn: Turn | undefined
  let input = new LiveInput()
  let capture: MediaStream | undefined
  let mic: MediaStreamAudioSourceNode
  let paused = initiallyMuted
  let closed = false
  let announced = false
  let heardSince = 0
  let localSpeech = -1
  const barge = new VoiceInterrupt()
  let interruptedAt = -1
  let pendingSuffix: { lane: Lane; suffix: HostSuffix } | undefined
  let levelTimer: number | undefined
  let suppressBefore = -1
  let timer: number | undefined
  let silence: number | undefined
  let boundary: number | undefined
  let missed: Exchange | undefined
  let lastRelease = -1
  let outgoing: LiveEndpoint | undefined
  let prepared: { lane: Lane; at: number; prompt: string; hostEnd?: number; direct?: string } | undefined
  let roundWindow: { since: number; until: number } | undefined
  let readyTimer: number | undefined
  const retries = new Set<number>()
  const captions = new Set<number>()
  const ready = () => Array.from(lanes.values()).filter((l) => l.endpoint.ready)

  function cut() {
    if (outgoing) {
      outgoing.output.gain.value = 0
      outgoing.rewind(0)
      outgoing.output.disconnect()
      outgoing.output.connect(outgoing.meter)
      outgoing.output.connect(mix)
      outgoing = undefined
    }
  }
  function admit(current: Turn) {
    // The previous turn owns its output until complete() drains it.
    // Only a real interruption can revoke that ownership early.
    const { lane } = current
    ear = lane
    input = new LiveInput()
    window.clearTimeout(silence)
    // A response cannot belong to this voice until the audio has crossed
    // the local delay and the remote input buffer.
    suppressBefore = performance.now()
    heardSince = suppressBefore + 550
    outgoing = lane.endpoint
    // Fan out only the admitted voice. Muting the host stops its microphone
    // track, not the peer uplinks, so the rest of the discussion continues.
    for (const other of ready()) {
      if (other !== lane) outgoing.output.connect(other.endpoint.uplink)
    }
    outgoing.rewind(current.lag ?? 0)
    outgoing.output.gain.value = 1
    current.started = true
    callbacks.playing(true)
  }
  function reset() {
    window.clearTimeout(timer)
    pendingSuffix = undefined
    turn = undefined
    for (const id of captions) window.clearTimeout(id)
    captions.clear()
    callbacks.preview(null)
    callbacks.speaking(false)
    callbacks.playing(false)
  }
  function interrupt() {
    window.clearTimeout(boundary)
    boundary = undefined
    prepared = undefined
    roundWindow = undefined
    for (const lane of lanes.values()) lane.buffer.clearRound()
    const current = turn
    if (missed) {
      const previous = missed
      missed = undefined
      callbacks.retryable(false)
      callbacks.warning('')
      previous.finish('', true, previous.question)
    }
    lastRelease = -1
    cut()
    reset()
    current?.exchange?.finish(cleanTranscript(current.reply), true, current.exchange.question)
  }
  function complete() {
    const current = turn
    if (!current) return
    lastRelease = current.playout.lastVoice ?? performance.now()
    cut()
    reset()
    current.exchange?.finish(cleanTranscript(current.reply), false, current.exchange.question)
  }
  function timeout(current: Turn) {
    if (turn !== current || current.playout.lastVoice !== undefined) return
    cut()
    reset()
    prepared = undefined
    roundWindow = undefined
    for (const lane of lanes.values()) lane.buffer.clearRound()
    lastRelease = -1
    if (!current.exchange) return callbacks.warning(mismatch())
    // Never queue a text worker plus another readback behind a timed-out
    // Live answer. Keep the original operation retryable until new input.
    missed = current.exchange
    callbacks.warning(missed.bot.name + t(' did not respond in time. You can keep talking.', ' 未及时接话。可以继续说。'))
    callbacks.retryable(true)
  }
  function retry() {
    if (!missed || closed || turn) return
    if (!lanes.get(missed.bot.id)?.endpoint.ready) {
      callbacks.warning(missed.bot.name + t(' is still offline. Try again when connected.', ' 仍未连上，请在恢复连接后重试。'))
      return
    }
    const exchange = missed
    missed = undefined
    callbacks.retryable(false)
    heardSince = performance.now()
    begin(exchange, true)
  }
  function arm(fn: () => void, ms: number) {
    window.clearTimeout(timer)
    timer = window.setTimeout(fn, ms)
  }

  // Audio can already be arriving while the preceding member's final line
  // is being persisted. Reuse it only if it belongs to the current input.
  // A silent seat gets one targeted prompt on its own warm Live session.
  function request(current: Turn, quote?: string) {
    if (turn !== current || current.started || current.requested) return
    const now = performance.now()
    const elapsed = now - current.opened
    if (current.lane.buffer.tokens.length) {
      // Do not spend a second full timeout waiting for a muted draft.
      const busy = current.lane.buffer.blockingHandoff(heardSince, now)
      const wait = quote ? 1200 : current.handoff && busy ? 1350 : current.exchange?.question ? 550 : 220
      if (elapsed < wait) return arm(() => request(current, quote), 60)
      if (quote) return timeout(current)
    }
    current.requested = true
    const id = current.lane.endpoint.id
    const result = current.exchange
      ? window.openyak.promptLive(id, current.handoff?.prompt ?? current.exchange.round?.prompt ?? current.exchange.prompt)
      : window.openyak.readLive(id, quote!)
    void result.catch(() => {
      if (!current.started) timeout(current)
    })
  }

  // The next member can prepare during playout. This never changes the
  // floor or writes a public line. The committed route must still agree.
  function prepare(current: Turn) {
    const exchange = current.exchange
    if (!exchange || prepared) return
    const line = current.reply.trim()
    const direct = !exchange.round && /[?？]$/u.test(line) && exchange.nominee?.(line)
    const next = direct
      ? { member: direct, prompt: liveFollowUp(exchange.bot.name, line) }
      : exchange.round?.next
    if (!next) return
    // Start the next independent contribution during a longer sentence,
    // but wait for the full question when the answer depends on a peer.
    const inRound = exchange.round?.singleSentence && line.length >= 10
    if (!inRound && !/[。！？.!?]$/u.test(line)) return
    const lane = lanes.get(next.member)
    if (!lane?.endpoint.ready || lane === current.lane) return
    if (!direct && roundWindow && lane.buffer.roundDraft(performance.now())) return
    const attempt = { lane, at: performance.now(), prompt: next.prompt, direct: direct ? line : undefined }
    if (lane.buffer.tokens.length) {
      // Already answering the same owner question. Only the immediately
      // following seat can use this draft and only if the route holds.
      if (current.hostEnd !== undefined && lane.buffer.start >= current.hostEnd)
        prepared = { ...attempt, hostEnd: current.hostEnd }
      if (!direct || lane.buffer.start >= heardSince) return
    }
    prepared = attempt
    void window.openyak.promptLive(lane.endpoint.id, next.prompt).catch(() => {
      if (prepared === attempt) prepared = undefined
    })
  }

  function promote(current: Turn, since: number, heard: number, hostEnd?: number) {
    const { lane, exchange } = current
    const mode = exchange?.round ? 'round' : exchange?.question ? 'direct' : 'peer'
    if (current.handoff && heard >= since)
      lane.buffer.splitHandoff(current.handoff.question, since, current.handoff.at)
    const lag = lane.buffer.delay(performance.now(), since, heard, mode, hostEnd)
    if (lag === undefined) return false
    current.lag = lag
    for (const token of lane.buffer.tokens) speak(current, token.text, false, token.at - lane.buffer.start)
    return true
  }
  function begin(exchange: Exchange, retrying = false) {
    const lane = lanes.get(exchange.bot.id)
    const plan = prepared
    prepared = undefined
    if (closed || turn || missed) return false
    const opened = performance.now()
    const staged = !!plan && plan.lane === lane && opened - plan.at < 6500 &&
      (plan.direct ? !exchange.question && !exchange.round : plan.prompt === exchange.round?.prompt)
    const since = retrying ? opened : exchange.question ? localSpeech : lastRelease
    const playout = new LivePlayout(since < 0 ? opened : Math.max(since, opened - 2400))
    if (!lane?.endpoint.ready) {
      missed = exchange
      callbacks.warning(exchange.bot.name + t(' is reconnecting. You can keep talking.', ' 的语音暂不可用。可以继续说。'))
      callbacks.retryable(true)
      return true
    }
    const current: Turn = {
      lane,
      exchange,
      playout,
      opened,
      handoff: staged && plan.direct ? { prompt: plan.prompt, question: plan.direct, at: plan.at } : undefined,
      hostEnd:
        exchange.question && exchange.round ? Math.max(localSpeech, opened - 2200, heardSince) : undefined,
      requested: false,
      started: false,
      reply: '',
    }
    turn = current
    callbacks.warning('')
    callbacks.preview({
      bot: exchange.bot,
      question: exchange.question,
      reply: '',
    })
    callbacks.speaking(true)
    if (retrying) {
      request(current)
      return true
    }
    if (current.hostEnd !== undefined && exchange.round?.singleSentence)
      roundWindow = { since: current.hostEnd, until: opened + 1450 }
    const draft = current.handoff
      ? lane.buffer.takeHandoff(opened, current.handoff.at)
      : !exchange.question && exchange.round?.singleSentence && roundWindow && lane.buffer.roundDraft(opened)
    if (draft) {
      lane.buffer.clearRound()
      const start = draft.tokens[0].at
      current.lag = opened - start
      for (const token of draft.tokens) speak(current, token.text, false, token.at - start)
      speak(current, draft.content, true, draft.end - start)
      return true
    }
    const prompted = staged && plan.hostEnd === undefined
    if (prompted) lane.heard = Math.max(lane.heard, plan.at)
    if (!promote(current, heardSince, lane.heard, staged ? plan.hostEnd : undefined)) {
      const wait = prompted ? Math.max(0, 1500 - (opened - plan.at)) : exchange.question ? 380 : 70
      arm(() => request(current), wait)
    }
    return true
  }
  function speak(current: Turn, text: string, done: boolean, after = current.lag ?? 0) {
    if (turn !== current || current.sealed) return
    // A listener may already be generating its NEXT private item while
    // we're replaying a completed answer several seconds behind real time.
    if (done && /[.!?。！？]$/u.test(text.trim())) current.sealed = true
    if (!done && !current.started && !current.read && text.trim()) admit(current)
    if (after > 0) {
      const id = window.setTimeout(() => {
        captions.delete(id)
        if (turn === current) present(current, text, done)
      }, after)
      captions.add(id)
    } else present(current, text, done)
  }
  function present(current: Turn, text: string, done: boolean) {
    if (current.playout.ended) {
      if (!current.playout.canContinue || done || current.read) return
      current.prefix = current.reply
    }
    if (current.read) {
      if (!current.requested) return
      const action = current.read.update(text, done)
      if (action === 'wait') return
      if (action === 'mismatch') {
        interrupt()
        return callbacks.warning(mismatch())
      }
    }
    if (done) {
      if (!current.started) return
      const prefix = current.prefix ?? ''
      if (text.trim()) current.reply = text.startsWith(prefix) ? text : prefix + text
      current.playout.caption(performance.now(), current.reply, true, false)
      prepare(current)
      return
    }
    if (!current.started && !text.trim()) return
    if (!current.started) admit(current)
    current.reply += text
    if (current.read) current.playout.caption(performance.now(), current.reply, false, false)
    if (current.exchange) {
      const { round, namesPeer } = current.exchange
      const line = current.reply.trim()
      const ending = round?.singleSentence && round.next && /[.!。！]$/u.test(line)
      if (current.namedAt === undefined && namesPeer(line, current.exchange.bot))
        current.namedAt = performance.now()
      const addressed = /[?？]$/u.test(line) && current.namedAt !== undefined
      const now = performance.now()
      current.playout.caption(now, line, false, !!ending || addressed)
      if (addressed && !round) heardSince = peerBoundary(heardSince, now, current.namedAt)
      prepare(current)
      callbacks.preview({
        bot: current.exchange.bot,
        question: current.exchange.question,
        reply: cleanTranscript(current.reply),
      })
    }
  }
  function read(member: string, text: string) {
    const preferred = lanes.get(member)
    const lane = preferred?.endpoint.ready ? preferred : ready()[0]
    if (closed || !lane?.endpoint.ready) return
    interrupt()
    const current = {
      lane,
      opened: performance.now(),
      read: new Readback(text),
      playout: new LivePlayout(performance.now()),
      requested: false,
      started: false,
      reply: '',
    }
    turn = current
    callbacks.warning('')
    callbacks.speaking(true)
    request(current, text)
  }
  function submit(text: string) {
    window.clearTimeout(silence)
    if (text && !paused && input.waitForQuiet(performance.now(), localSpeech, interruptedAt >= 0)) {
      input.partial = text
      silence = window.setTimeout(handoff, 60)
      return
    }
    callbacks.partial('')
    if (!text || paused) return
    suppressBefore = performance.now()
    interrupt()
    if (isInterruptionOnly(text)) {
      suppressBefore = -1
      input = new LiveInput()
      return
    }
    if (interruptedAt >= 0) {
      heardSince = Math.max(heardSince, localSpeech - 180)
      interruptedAt = -1
    }
    const exchange = callbacks.receive(text)
    if (exchange) {
      if (ear) pendingSuffix = { lane: ear, suffix: new HostSuffix(text) }
      begin(exchange)
    }
  }
  function handoff() {
    if (input.partial.trim()) submit(input.handoff())
  }
  function answerSignal(lane: Lane) {
    if (!ear || !input.partial || lane.heard < heardSince || paused) return
    // After a barge-in, even the host-only lane can be finishing its old
    // reply. That reply must never submit a half-transcribed new name.
    // The mic lane's own final event or its silence timer will submit.
    if (interruptedAt >= 0) return
    const grace = transcriptGrace(ear.heard, lane.heard)
    if (!grace) return handoff()
    boundary ??= window.setTimeout(() => {
      boundary = undefined
      if (performance.now() - localSpeech > 230) handoff()
    }, grace)
  }
  function receive(lane: Lane, e: Parameters<LiveEndpoint['receive']>[0]) {
    if (closed) return
    if (e.type === 'handoff') {
      if (lane === ear || performance.now() - localSpeech > 230) answerSignal(lane)
      return
    }
    if (e.type !== 'transcript') return
    if (e.role === 'user') {
      if (!e.done && e.text.trim()) lane.heard = performance.now()
      if (
        pendingSuffix?.lane === lane && turn?.exchange?.question && !input.partial && !paused &&
        localSpeech <= suppressBefore && performance.now() - turn.opened < 2300
      ) {
        if (e.done) {
          turn.exchange.question = pendingSuffix.suffix.reconcile(e.text)
          pendingSuffix = undefined
        } else if (lane === ear || turn.playout.lastVoice === undefined) {
          pendingSuffix.suffix.append(e.text)
        }
      }
      if (lane !== ear || paused) return
      // A transcript can finish after the response has started. Do not
      // treat a late suffix (or speech just mixed in from a peer) as a
      // fresh interruption without new activity on the *local* mic.
      if (!input.partial && suppressBefore >= 0 && localSpeech <= suppressBefore) return
      if (interruptedAt >= 0 && performance.now() - interruptedAt < 280) return
      if (e.done) {
        // A delayed done for a peer utterance can arrive after that peer's
        // listener has taken the floor. Only fresh host deltas open a turn.
        if (input.partial.trim()) {
          if (input.matchesFinal(e.text)) submit(input.done(e.text))
        } else input = new LiveInput()
        return
      }
      if (!input.partial && !/[\p{L}\p{N}]/u.test(e.text)) return
      if (!input.partial) {
        // A fresh mic segment just after a pause can arrive before the
        // provisional speaker opens. Re-route the full question without
        // persisting the first half as a separate interrupted exchange.
        if (turn?.exchange?.question && !turn.started && localSpeech > suppressBefore &&
          performance.now() - turn.opened < 2300) {
          input.resume(turn.exchange.question)
          turn.exchange = undefined
        }
        interrupt()
        // Another endpoint's speech detector may have fired slightly earlier.
        heardSince = Math.max(interruptedAt, performance.now() - 800)
      }
      input.append(e.text)
      callbacks.partial(cleanTranscript(input.partial))
      window.clearTimeout(silence)
      silence = window.setTimeout(() => {
        if (interruptedAt >= 0 || performance.now() - localSpeech >= 1100) handoff()
        else silence = window.setTimeout(handoff, 1850)
      }, 750)
      return
    }
    // Another seat can already be answering the same host while the
    // former speaker's transcript is waiting for a final event. Only the
    // host-only lane supplies words. The nomination still controls audio.
    const atStart = !lane.buffer.tokens.length
    const now = performance.now()
    if (!e.done && atStart && now - localSpeech > 230) answerSignal(lane)
    let text = e.text
    if (e.done) {
      text = lane.buffer.finish(now, e.text)
      if (roundWindow && lane !== turn?.lane && lane.heard >= roundWindow.since)
        lane.buffer.retainRound(roundWindow.since, roundWindow.until)
    } else if (!lane.buffer.append(now, e.text, turn?.lane === lane && turn.started ? 0 : heardSince)) return
    const current = turn
    if (!current || current.lane !== lane) return
    if (!current.started && current.exchange) {
      if (e.done) {
        if (!current.requested) request(current)
        return
      }
      // A direct text prompt is itself input, even if the server did not
      // transcribe the previous speaker on this lane.
      if (current.requested) promote(current, current.handoff ? heardSince : current.opened, now)
      else promote(current, heardSince, lane.heard)
      return
    }
    if (!current.started && !current.requested && (lane.buffer.start < heardSince || lane.heard < heardSince))
      return
    if (!current.started && !atStart && lane.buffer.start !== now) return
    speak(current, text, e.done)
  }
  function close(error?: string) {
    if (closed) return
    closed = true
    unsubscribe()
    window.clearTimeout(readyTimer)
    window.clearInterval(levelTimer)
    window.clearTimeout(silence)
    for (const id of retries) window.clearTimeout(id)
    interrupt()
    capture?.getTracks().forEach((track) => track.stop())
    for (const lane of lanes.values()) lane.endpoint.dispose()
    lanes.clear()
    void context.close()
    callbacks.participants([])
    callbacks.close(error)
  }
  function announce() {
    const online = ready()
    callbacks.participants(online.map((l) => l.endpoint.member).filter(Boolean))
    ear ??= online[0]
    if (announced || !online.length) return
    announced = true
    callbacks.ready()
  }
  function join(seat: Seat, retry = 0) {
    const changed = (ok: boolean) => {
      if (closed) return
      if (ok) {
        if (outgoing && outgoing !== endpoint) outgoing.output.connect(endpoint.uplink)
        if (announced || ready().length === seats.length) announce()
        else if (readyTimer === undefined)
          readyTimer = window.setTimeout(() => {
            readyTimer = undefined
            announce()
          }, 1300)
        return
      }
      if (turn?.lane === lane) {
        if (turn.playout.lastVoice !== undefined) interrupt()
        else timeout(turn)
      }
      if (outgoing === endpoint) cut()
      endpoint.dispose()
      lanes.delete(seat.member)
      if (ear === lane) {
        ear = ready()[0]
        input = new LiveInput()
        window.clearTimeout(silence)
        callbacks.partial('')
      }
      if (seat.member && retry < 2) {
        const timer = window.setTimeout(
          () => {
            retries.delete(timer)
            if (!closed) join(seat, retry + 1)
          },
          500 * (retry + 1),
        )
        retries.add(timer)
      }
      if (!lanes.size && !retries.size) close(unavailable())
      else if (announced) announce()
    }
    const endpoint = new LiveEndpoint(seat.member, mic, context, seat.room, changed, (event) =>
      receive(lane, event),
    )
    const lane: Lane = { endpoint, buffer: new LiveBuffer(), heard: -1 }
    endpoint.output.gain.value = 0
    endpoint.output.connect(mix)
    lanes.set(seat.member, lane)
  }
  const unsubscribe = window.openyak.onLive((event) => {
    for (const lane of lanes.values()) {
      if (event.id !== lane.endpoint.id) continue
      // The desktop explicitly closes the room when its window is hidden.
      // A local stop must never reopen the microphone as a network retry.
      if (event.type === 'closed') return close()
      return lane.endpoint.dispatch(event)
    }
  })
  async function start() {
    await context.resume()
    if (closed) return
    capture = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    })
    if (closed) {
      capture.getTracks().forEach((track) => track.stop())
      return
    }
    const [track] = capture.getAudioTracks()
    track.enabled = !paused
    track.onended = () => close(unavailable())
    mic = context.createMediaStreamSource(capture)
    const meter = context.createAnalyser()
    meter.fftSize = 2048
    mic.connect(meter)
    const samples = new Float32Array(meter.fftSize)
    levelTimer = window.setInterval(() => {
      const now = performance.now()
      if (!paused) {
        meter.getFloatTimeDomainData(samples)
        if (samples.some((s) => Math.abs(s) > 0.009)) localSpeech = now
        if (barge.update(samples, now, !!outgoing && now - suppressBefore > 180)) {
          interruptedAt = now - 140
          heardSince = interruptedAt
          suppressBefore = -1
          interrupt()
        }
      }
      if (turn) {
        const state = turn.playout.poll(now, !!outgoing?.audible(), captions.size > 0, localSpeech)
        if (state === 'timeout') timeout(turn)
        else if (state === 'drained') complete()
      }
    }, 32)
    for (const seat of seats) join(seat)
  }
  void start().catch(() =>
    close(
      capture
        ? unavailable()
        : t('Check microphone permissions and audio input.', '请检查麦克风权限和输入设备。'),
    ),
  )
  function pause(value: boolean) {
    if (closed) return
    paused = value
    if (capture) for (const track of capture.getAudioTracks()) track.enabled = !paused
    if (paused) {
      window.clearTimeout(silence)
      window.clearTimeout(boundary)
      boundary = undefined
      callbacks.partial('')
      input = new LiveInput()
    }
  }
  return { close, interrupt, read, pause, begin, retry }
}
