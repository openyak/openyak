import { roundHistoryMs } from './liveBuffer'
import type { LiveEvent } from '../../../shared/team'

// All participants share one local capture and one audio clock. Only the
// current floor holder is connected to the speakers and to other uplinks.
// Never connect a participant back to its own input.
export class LiveEndpoint {
  readonly id = crypto.randomUUID()
  readonly pc = new RTCPeerConnection()
  readonly channel = this.pc.createDataChannel('oai-events')
  readonly player = new Audio()
  readonly uplink: MediaStreamAudioDestinationNode
  readonly output: GainNode
  readonly meter: AnalyserNode
  ready = false
  disposed = false
  private timeout?: number
  private startup?: number
  private disconnectTimer?: number
  private remote?: MediaStreamAudioSourceNode
  private delay: DelayNode
  private samples = new Float32Array(2048)

  constructor(
    readonly member: string,
    private mic: MediaStreamAudioSourceNode,
    context: AudioContext,
    private room: string,
    private changed: (ready: boolean) => void,
    readonly receive: (
      e: Extract<LiveEvent, { type: 'transcript' | 'handoff' | 'closed' | 'error' }>,
    ) => void,
  ) {
    this.uplink = context.createMediaStreamDestination()
    this.uplink.channelCount = 1
    this.mic.connect(this.uplink)
    this.output = context.createGain()
    this.delay = context.createDelay(1 + roundHistoryMs / 1000)
    this.rewind(0)
    this.meter = context.createAnalyser()
    this.meter.fftSize = this.samples.length
    this.output.connect(this.meter)
    this.player.muted = true
    const fail = () => {
      if (!this.disposed) changed(false)
    }
    this.pc.ontrack = ({ track, receiver }) => {
      if (this.disposed || track.kind !== 'audio') return
      // Use WebRTC's adaptive minimum. We already keep a separate local
      // history for gated playback and do not need extra playout padding.
      if ('jitterBufferTarget' in receiver) receiver.jitterBufferTarget = 0
      const incoming = new MediaStream([track])
      this.player.srcObject = incoming
      void this.player.play().catch(fail)
      this.remote = context.createMediaStreamSource(incoming)
      this.remote.connect(this.delay).connect(this.output)
    }
    const connected = () => {
      if (this.disposed || this.ready || this.channel.readyState !== 'open') return
      window.clearTimeout(this.timeout)
      window.clearTimeout(this.startup)
      this.ready = true
      changed(true)
    }
    // SCTP can open before Live accepts speech. The V3 session event is
    // advisory so older servers without it still connect after a short grace.
    this.channel.onopen = () => {
      this.startup = window.setTimeout(connected, 1200)
    }
    this.channel.onmessage = ({ data }) => {
      if (this.ready || typeof data !== 'string') return
      try {
        if (JSON.parse(data)?.type === 'session.started') connected()
      } catch {
        // Transcript delivery and normal operation use the app-server RPC.
      }
    }
    this.channel.onclose = fail
    this.pc.onconnectionstatechange = () => {
      window.clearTimeout(this.disconnectTimer)
      if (this.pc.connectionState === 'disconnected') this.disconnectTimer = window.setTimeout(fail, 3000)
      if (['failed', 'closed'].includes(this.pc.connectionState)) fail()
    }
    const [track] = this.uplink.stream.getAudioTracks()
    this.pc.addTrack(track, this.uplink.stream)
    this.timeout = window.setTimeout(fail, 25000)
    void this.start().catch(fail)
  }

  private async start() {
    await this.pc.setLocalDescription(await this.pc.createOffer())
    if (!this.disposed) await window.openyak.startLive(this.id, this.pc.localDescription!.sdp, this.room)
  }

  dispatch(event: LiveEvent) {
    if (this.disposed) return
    if (event.type === 'answer') {
      void this.pc.setRemoteDescription({ type: 'answer', sdp: event.sdp }).catch(() => {
        if (!this.disposed) this.changed(false)
      })
    } else if (event.type === 'closed' || event.type === 'error') this.changed(false)
    else if (event.type !== 'dictationBoundary') this.receive(event)
  }

  rewind(ms: number) {
    this.delay.delayTime.value = (this.member ? 0.06 : 0.45) + ms / 1000
  }

  audible() {
    this.meter.getFloatTimeDomainData(this.samples)
    return this.samples.some((sample) => Math.abs(sample) > 0.003)
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.ready = false
    window.clearTimeout(this.timeout)
    window.clearTimeout(this.startup)
    window.clearTimeout(this.disconnectTimer)
    this.player.srcObject = null
    this.mic.disconnect(this.uplink)
    this.remote?.disconnect()
    this.output.disconnect()
    this.uplink.stream.getTracks().forEach((track) => track.stop())
    this.pc.close()
    window.openyak.stopLive(this.id)
  }
}
