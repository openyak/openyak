import { t } from '../locale'
import { DictationText } from './dictation'

const disconnected = () => t(
  'Codex Live unavailable. Check sign-in and connection.',
  'Codex Live 未连接，请检查登录状态和网络。',
)
const micError = () => t('Check microphone access and try again.', '请检查麦克风权限和设备后重试。')
const noSpeech = () => t('No speech detected. Try again.', '没有听到语音，请重试。')
const incomplete = () => t('Check the unfinished transcript before sending.', '转写未完成，请核对后发送。')

export function captureVoice(callbacks: {
  ready(): void
  level(rms: number): void
  finishing(send: boolean): void
  preview(text: string): void
  finish(text: string, send: boolean, error?: string): void
}) {
  const id = crypto.randomUUID()
  const pc = new RTCPeerConnection()
  const channel = pc.createDataChannel('oai-events')
  const ctx = new AudioContext()
  const transcript = new DictationText()
  let stream: MediaStream | undefined
  let closed = false
  let stopping = false
  let send = false
  let connected = false
  let buffered = 0
  let lastSpeech = -Infinity
  let lastFinal = -Infinity
  let lastUpdate = -Infinity
  let stoppedAt = 0
  let timer: number
  let meter: number
  let limit: number
  let flush: number
  const stopMic = () => {
    window.clearInterval(meter)
    stream?.getTracks().forEach((track) => track.stop())
  }
  function close() {
    if (closed) return
    closed = true
    unsubscribe()
    stopMic()
    window.clearTimeout(timer)
    window.clearTimeout(flush)
    window.clearTimeout(limit)
    pc.close()
    void ctx.close()
    window.openyak.stopLive(id)
  }
  function finish(error?: string) {
    if (closed) return
    close()
    const text = transcript.value
    callbacks.finish(text, send && !!text && !error, error || (!text ? noSpeech() : undefined))
  }
  function fail() {
    finish(disconnected())
  }
  function settle() {
    if (!stopping || !connected || closed) return
    // Wait for all buffered samples and for a final transcript covering
    // the last speech. Silence or a timed-out partial must never send.
    window.clearTimeout(flush)
    const remaining = lastSpeech + buffered + 0.35 - ctx.currentTime
    if (remaining > 0) {
      flush = window.setTimeout(settle, Math.ceil(remaining * 1000))
    } else if (transcript.value && Number.isFinite(lastFinal) && lastFinal >= lastSpeech + buffered) {
      finish()
    } else {
      // Once the audio has drained, give late tokens and their boundary a
      // grace period. An unconfirmed preview only returns to the editor.
      const wait = Math.max(stoppedAt + buffered + 2.5, lastUpdate + 1.9) - ctx.currentTime
      if (wait > 0) flush = window.setTimeout(settle, Math.ceil(wait * 1000))
      else finish(transcript.value ? incomplete() : noSpeech())
    }
  }
  function stop(submit: boolean) {
    if (closed) return
    if (stopping) {
      if (!submit && send) {
        send = false
        callbacks.finishing(false)
      }
      return
    }
    stopping = true
    stoppedAt = ctx.currentTime
    send = submit
    stopMic()
    callbacks.finishing(send)
    if (!stream) return finish()
    const silent = !transcript.value && !Number.isFinite(lastSpeech) && connected
    timerReset(silent ? (buffered + 2) * 1000 : 8000, () => finish(transcript.value ? incomplete() : noSpeech()))
    settle()
  }
  function timerReset(ms: number, handler: () => void) {
    window.clearTimeout(timer)
    timer = window.setTimeout(handler, ms)
  }
  const unsubscribe = window.openyak.onLive((event) => {
    if (event.id !== id || closed) return
    if (event.type === 'answer') void pc.setRemoteDescription({ type: 'answer', sdp: event.sdp }).catch(fail)
    if (event.type === 'closed' || event.type === 'error') return fail()
    if (event.type === 'dictationBoundary') {
      lastFinal = ctx.currentTime
      return settle()
    }
    if (event.type !== 'transcript' || event.role !== 'user') return
    lastUpdate = ctx.currentTime
    lastFinal = event.done ? lastUpdate : -Infinity
    const value = transcript.update(event.text, event.done)
    callbacks.preview(value)
    if (value.length >= 16000) return finish(incomplete())
    settle()
  })
  pc.onconnectionstatechange = () => {
    if (['failed', 'disconnected'].includes(pc.connectionState)) fail()
  }
  channel.onclose = fail
  async function start() {
    await ctx.resume()
    if (closed) return
    const capture = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    })
    stream = capture
    if (closed) return stopMic()
    capture.getAudioTracks()[0].onended = () => finish(micError())
    // Keep speech from the WebRTC handshake in a bounded, in-memory delay
    // line. Stopping the physical microphone still lets the tail drain.
    const source = ctx.createMediaStreamSource(capture)
    const delay = ctx.createDelay(16)
    const gate = ctx.createGain()
    gate.gain.value = 0
    const output = ctx.createMediaStreamDestination()
    const analyser = ctx.createAnalyser()
    const samples = new Float32Array(analyser.fftSize)
    const startTime = ctx.currentTime
    source.connect(analyser).connect(delay).connect(gate).connect(output)
    meter = window.setInterval(() => {
      analyser.getFloatTimeDomainData(samples)
      let energy = 0, peak = 0
      for (const sample of samples) {
        energy += sample * sample
        peak = Math.max(peak, Math.abs(sample))
      }
      // Only the existing peak threshold controls the end of speech. The
      // display gets one energy measurement, never a copy of the audio.
      if (peak > 0.014) lastSpeech = ctx.currentTime
      callbacks.level(Math.sqrt(energy / samples.length))
    }, 25)
    callbacks.ready()
    limit = window.setTimeout(() => stop(false), 180000)
    timerReset(15000, fail)
    channel.onopen = () => {
      if (closed) return
      buffered = ctx.currentTime - startTime + 0.12
      if (buffered >= 16) return fail()
      delay.delayTime.value = buffered
      gate.gain.value = 1
      connected = true
      if (!stopping) window.clearTimeout(timer)
      settle()
    }
    pc.addTrack(output.stream.getAudioTracks()[0], output.stream)
    await pc.setLocalDescription(await pc.createOffer())
    if (!closed) await window.openyak.startLive(id, pc.localDescription!.sdp, null)
  }
  void start().catch(() => finish(stream ? disconnected() : micError()))
  return { close, stop }
}
