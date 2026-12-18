import { useLayoutEffect, useRef, type RefObject } from 'react'

export type VoiceMeter = RefObject<((rms: number) => void) | null>

// Audio samples arrive every 25 ms. Keep the meter outside React's render
// loop so a long chat doesn't re-render for each microphone measurement.
export function VoiceWaveform({ meterRef }: { meterRef: VoiceMeter }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const node = canvas.current!
    const ctx = node.getContext('2d')
    if (!ctx) return
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const history: number[] = []
    let width = 0, height = 0, count = 0
    let envelope = 0, frame = 0
    const draw = () => {
      frame = 0
      ctx.clearRect(0, 0, width, height)
      ctx.fillStyle = getComputedStyle(node).color
      ctx.beginPath()
      for (let i = 0; i < count; i++) {
        const level = motion.matches
          ? Math.max(0, Math.min(1, (envelope - Math.abs((2 * i + 1) / count - 1)) * 8))
          : history[history.length - count + i] ?? 0
        const bar = 2 + level * Math.min(19, height - 2)
        ctx.roundRect(Math.floor((width - (count - 1) * 5) / 2) - 1 + i * 5, (height - bar) / 2, 2, bar, 1)
      }
      ctx.fill()
    }
    const resize = () => {
      const scale = window.devicePixelRatio || 1
      width = node.clientWidth
      height = node.clientHeight
      count = Math.floor(width / 5)
      node.width = Math.round(width * scale)
      node.height = Math.round(height * scale)
      ctx.setTransform(scale, 0, 0, scale, 0, 0)
      draw()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(node)
    let lastPaint = 0
    meterRef.current = (rms) => {
      // Keep pauses flat. Compress loud peaks and let them decay over a few samples.
      const level = Math.min(1, Math.sqrt(Math.max(0, rms - 0.003) * 6))
      envelope = Math.max(level, envelope * 0.7)
      history.push(envelope)
      if (history.length > count) history.splice(0, history.length - count)
      const now = performance.now()
      if (frame || (motion.matches && now - lastPaint < 120)) return
      lastPaint = now
      frame = requestAnimationFrame(draw)
    }
    return () => {
      observer.disconnect()
      meterRef.current = null
      cancelAnimationFrame(frame)
    }
  }, [meterRef])
  return <canvas ref={canvas} aria-hidden="true" />
}
