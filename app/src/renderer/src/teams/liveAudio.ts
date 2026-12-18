import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { TeamCall } from '../../../shared/team'
import { t } from '../locale'
import { connect, type Exchange, type Preview, type Seat } from './liveConference'

type Mic = 'off' | 'starting' | 'on' | 'muted'

export function useCallAudio(
  call: TeamCall,
  roomKey: string,
  context: () => Seat[],
  onText: (text: string, sound: boolean) => Exchange | undefined,
) {
  const [preview, setPreview] = useState<Preview | null>(null)
  const seed = useEffectEvent(context)
  const isMuted = useEffectEvent(() => mic === 'muted')
  const [sound, setSound] = useState(true)
  const [retryable, setRetryable] = useState(false)
  const [speaking, setSpeaking] = useState(false)
  const [participants, setParticipants] = useState<string[]>([])
  const [playing, setPlaying] = useState(false)
  const [partial, setPartial] = useState('')
  const [problem, setProblem] = useState('')
  const [mic, setMic] = useState<Mic>('off')
  const [request, setRequest] = useState(false)
  const count = useRef(call.lines.length)
  const [readingIndex, setReadingIndex] = useState(-1)
  const session = useRef<ReturnType<typeof connect> | null>(null)
  const live = call.status === 'live'
  const receive = useEffectEvent((text: string) => onText(text, sound))

  function interrupt() {
    // Drop any waiting readback as well as the voice that is playing.
    count.current = call.lines.length
    session.current?.interrupt()
  }
  function mute() {
    session.current?.close()
    setRequest(false)
    setMic('off')
    setPartial('')
  }
  function listen() {
    setProblem('')
    setMic('starting')
    setRequest(true)
  }
  useEffect(() => {
    if (!request || !live) return
    let disposed = false
    function close(error?: string) {
      if (disposed) {
        setPartial('')
        setMic((current) => (current === 'on' ? 'starting' : current))
        return
      }
      setRequest(false)
      setMic('off')
      setPartial('')
      if (error) setProblem(error)
    }
    try {
      const muted = isMuted()
      session.current = connect(seed(), muted, {
        participants: setParticipants,
        ready: () => setMic((current) => (current === 'muted' ? 'muted' : 'on')),
        preview: setPreview,
        close,
        partial: setPartial,
        receive: (text) => receive(text),
        speaking: setSpeaking,
        playing: setPlaying,
        warning: setProblem,
        retryable: setRetryable,
      })
    } catch {
      close(t('Could not start Codex Live.', '无法启动 Codex Live。'))
    }
    // macOS can report document.hidden when another window covers the
    // meeting. The main process handles actual window hiding and closing.
    function leave() {
      session.current?.close()
    }
    window.addEventListener('pagehide', leave)
    return () => {
      disposed = true
      window.removeEventListener('pagehide', leave)
      session.current?.close()
      session.current = null
    }
  }, [live, request, roomKey])
  useEffect(() => {
    const line = call.lines.at(-1)
    const unread =
      count.current < call.lines.length &&
      live &&
      sound &&
      (mic === 'on' || mic === 'muted') &&
      !partial &&
      line?.bot_id &&
      !line.voice_id
    // A worker can finish the next sentence while the previous speaker is
    // still audible. Keep the current caption and volume gate until it ends.
    if (unread && speaking) return
    count.current = call.lines.length
    if (unread && line.bot_id) {
      setReadingIndex(call.lines.length - 1)
      session.current?.read(line.bot_id, line.text)
    }
  }, [call, live, sound, mic, speaking, partial])

  return {
    participants,
    reply(exchange: Exchange) {
      return sound && (mic === 'on' || mic === 'muted') && session.current?.begin(exchange)
    },
    reading: speaking && !preview ? call.lines[readingIndex] : undefined,
    preview,
    problem,
    retry: retryable ? () => session.current?.retry() : undefined,
    speaking,
    playing,
    toggleMic() {
      if (mic === 'off') return listen()
      if (mic === 'starting') return mute()
      session.current?.pause(mic === 'on')
      setMic(mic === 'on' ? 'muted' : 'on')
    },
    sound,
    mic,
    partial,
    mute,
    listen,
    interrupt,
    toggleSound: () => {
      interrupt()
      setSound(!sound)
    },
  }
}
