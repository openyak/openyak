import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { MicrophoneIcon } from '@phosphor-icons/react/dist/csr/Microphone'
import { StopIcon } from '@phosphor-icons/react/dist/csr/Stop'
import { SpinnerGapIcon } from '@phosphor-icons/react/dist/csr/SpinnerGap'
import { XIcon } from '@phosphor-icons/react/dist/csr/X'
import { IconArrowUp } from '../icons'
import { t } from '../locale'
import { joinSpeech } from './dictation'
import { captureVoice } from './voiceCapture'
import { VoiceWaveform, type VoiceMeter } from './VoiceWaveform'

const mac = navigator.platform.startsWith('Mac')
const shortcut = mac ? 'Meta+Shift+D' : 'Control+Shift+D'
type Phase = 'idle' | 'starting' | 'recording' | 'finishing' | 'sending'

export function useVoiceInput(
  input: RefObject<HTMLTextAreaElement | null>,
  draft: string,
  disabled: boolean,
  change: (value: string) => void,
  send: (value: string) => void,
) {
  const session = useRef<ReturnType<typeof captureVoice> | null>(null)
  const meter: VoiceMeter = useRef(null)
  const controls = useRef<HTMLDivElement>(null)
  const transcript = useRef('')
  const restore = useRef(false)
  const leftForm = useRef(false)
  const [phase, setPhase] = useState<Phase>('idle')
  const [preview, setPreview] = useState<string | null>(null)
  const [error, setError] = useState<{ message: string; draft: string; retry: boolean } | null>(null)
  if (error && error.draft !== draft) setError(null)
  const active = phase !== 'idle'
  const recording = phase === 'recording'
  const finishing = phase === 'finishing' || phase === 'sending'
  const expanded = preview !== null
  const latest = useRef({ disabled, draft, send, change })
  useLayoutEffect(() => {
    latest.current = { disabled, draft, send, change }
  })
  const label = t('Dictate with Codex Live', '使用 Codex Live 语音输入')
  const stopLabel = t('Stop and edit', '停止并编辑')
  const cancelLabel = finishing ? t('Cancel transcription', '取消转写') : t('Cancel dictation', '取消语音输入')
  const toggleLabel = expanded ? t('Hide live transcription', '隐藏实时转写') : t('Show live transcription', '显示实时转写')
  const sendLabel = t('Transcribe and send', '转写并发送')
  const status = {
    idle: '',
    starting: t('Opening mic…', '正在打开麦克风…'),
    recording: t('Listening…', '正在听…'),
    finishing: t('Transcribing…', '正在转写…'),
    sending: t('Transcribing to send · Esc to edit', '转写后发送 · 按 Esc 改为编辑'),
  }[phase]

  function reset(refocus: boolean) {
    session.current?.close()
    session.current = null
    transcript.current = ''
    restore.current = refocus
    setPhase('idle')
    setPreview(null)
  }

  useLayoutEffect(() => {
    const box = input.current
    if (active) controls.current?.focus({ preventScroll: true })
    else if (restore.current && box) {
      restore.current = false
      box.focus({ preventScroll: true })
      box.setSelectionRange(box.value.length, box.value.length)
    }
    if (!active) return
    return () => {
      session.current?.close()
      session.current = null
    }
  }, [active, input])

  useLayoutEffect(() => {
    if (expanded && input.current) input.current.scrollTo(0, input.current.scrollHeight)
  }, [expanded, input, preview])

  if (disabled && active) {
    setPhase('idle')
    setPreview(null)
  }
  useEffect(() => {
    if (!active) return
    function stopForReview() {
      leftForm.current = true
      session.current?.stop(false)
    }
    function hide() {
      if (document.hidden) stopForReview()
    }
    function leave(e: Event) {
      if (e.target instanceof Element && !input.current?.form?.contains(e.target)) stopForReview()
    }
    document.addEventListener('visibilitychange', hide)
    document.addEventListener('focusin', leave)
    return () => {
      document.removeEventListener('visibilitychange', hide)
      document.removeEventListener('focusin', leave)
    }
  }, [active, input])

  function start() {
    if (disabled || session.current) return
    setError(null)
    leftForm.current = false
    transcript.current = ''
    setPhase('starting')
    try {
      session.current = captureVoice({
        ready: () => setPhase('recording'),
        level: (rms) => meter.current?.(rms),
        finishing(submit) {
          setPhase(submit ? 'sending' : 'finishing')
          // Stop-and-edit should show the words already available while the
          // final audio drains, even if the live preview was collapsed.
          if (!submit) setPreview(transcript.current)
        },
        preview(text) {
          transcript.current = text
          setPreview((visible) => visible === null ? null : text)
        },
        finish(heard, submit, problem) {
          const box = input.current
          const valid = !!box?.isConnected && !latest.current.disabled && latest.current.draft === draft
          reset(valid && !leftForm.current)
          if (!valid) return
          const value = joinSpeech(draft, heard)
          if (value.length > 16000) {
            setError({ message: t('Message too long. Try a shorter recording.', '消息过长，请缩短语音后重试。'), draft, retry: true })
            return
          }
          if (problem) setError({ message: problem, draft: value, retry: !heard })
          if (heard) latest.current.change(value)
          if (submit && heard && !problem) latest.current.send(value)
        },
      })
    } catch {
      reset(true)
      setError({ message: t('Could not open Codex Live.', '无法启动 Codex Live。'), draft, retry: true })
    }
  }

  const keydown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || disabled) return
    const form = input.current?.form
    if (!form || document.querySelector('dialog[open]')) return
    const target = event.target
    if (target !== document.body && !(target instanceof Element && form.contains(target))) return
    const toggle = event.code === 'KeyD' && event.shiftKey && !event.altKey &&
      (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
    const plain = !event.shiftKey && !event.metaKey && !event.altKey && !event.ctrlKey
    const escape = event.key === 'Escape'
    const inBar = target === controls.current
    if (!toggle && !(active && plain && (escape || (inBar && (event.key === ' ' || event.key === 'Enter'))))) return
    event.preventDefault()
    event.stopPropagation()
    if (event.repeat) return
    if (finishing) {
      if (escape) session.current?.stop(false)
      return
    }
    if (recording) session.current?.stop(event.key === 'Enter')
    else if (active) reset(true)
    else start()
  })
  useEffect(() => {
    const handle = (event: KeyboardEvent) => keydown(event)
    document.addEventListener('keydown', handle)
    return () => document.removeEventListener('keydown', handle)
  }, [])

  return {
    active,
    value: expanded ? joinSpeech(draft, preview) : draft,
    placeholder: active ? (expanded && recording ? status : '') : undefined,
    canSubmit: !disabled && !!draft.trim(),
    submit() {
      if (recording) session.current?.stop(true)
      else if (!active) send(draft)
    },
    notice: error && (
      <div className="tm-voice-notice" role="alert">
        {error.message}
        {error.retry && <button type="button" className="tm-link" onClick={start} disabled={disabled}>{t('Retry', '重试')}</button>}
      </div>
    ),
    control: active ? (
      <div className="tm-dictating" ref={controls} tabIndex={-1} role="group" aria-label={label}
        data-compact={!expanded && !draft || undefined} data-phase={phase}>
        <button className="tm-voice" type="button" aria-label={cancelLabel} title={cancelLabel} onClick={() => reset(true)}>
          <XIcon size={18} />
        </button>
        <span className={recording ? 'sr-only' : 'tm-voice-status'} role="status">{status}</span>
        {recording && (
          <button type="button" className="tm-wave" aria-label={toggleLabel} aria-pressed={expanded}
            title={toggleLabel} onClick={() => {
              setPreview(expanded ? null : transcript.current)
              controls.current?.focus({ preventScroll: true })
            }}>
            <VoiceWaveform meterRef={meter} />
          </button>
        )}
        {recording && (
          <button type="button" className="tm-voice tm-voice-stop" aria-label={stopLabel}
            title={stopLabel + ' (Esc)'} aria-keyshortcuts="Escape" onClick={() => session.current?.stop(false)}>
            <StopIcon size={17} weight="fill" />
          </button>
        )}
        <button type="submit" className="tm-send" disabled={!recording} aria-label={sendLabel}
          aria-busy={finishing} title={recording ? sendLabel : undefined}>
          {recording ? <IconArrowUp size={22} /> : <SpinnerGapIcon size={18} />}
        </button>
      </div>
    ) : (
      <button type="button" disabled={disabled} className="tm-voice" aria-label={label}
        aria-keyshortcuts={shortcut} title={label + (mac ? ' (⌘⇧D)' : ' (Ctrl+Shift+D)')} onClick={start}>
        <MicrophoneIcon size={21} />
      </button>
    ),
  }
}
