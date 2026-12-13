interface QuitHooks {
  dispose: () => Promise<void>
  releaseLock: () => void
  quit: () => void
  exit: () => void
}

// Electron resets its native quitting flag only after a cancelled before-quit
// event returns. A microtask calling app.quit() in that event can be ignored.
// Drain the child processes first, then request a normal quit on a fresh turn.
export function desktopQuit(hooks: QuitHooks, timeoutMs = 4000) {
  let phase: 'active' | 'draining' | 'ready' = 'active'
  return (event: { preventDefault(): void }) => {
    if (phase === 'ready') return
    event.preventDefault()
    if (phase === 'draining') return
    phase = 'draining'
    // A stuck worker or a cancelled native close must not leave a process
    // holding the singleton lock after the tray and Core have gone away.
    setTimeout(() => {
      if (phase !== 'ready') hooks.releaseLock()
      phase = 'ready'
      hooks.exit()
    }, timeoutMs).unref()
    void hooks.dispose().catch(error => console.error('[main] shutdown failed', error)).finally(() => {
      setImmediate(() => {
        if (phase === 'ready') return
        phase = 'ready'
        hooks.releaseLock()
        hooks.quit()
      })
    })
  }
}
