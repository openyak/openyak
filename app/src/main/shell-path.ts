import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'

/** PATH as the user's login shell sees it. An app opened from Finder gets a bare
 * one. Startup files can print banners, so read only what is between markers. */
export function shellPath(shell = process.env.SHELL || '/bin/zsh', timeout = 5000): Promise<string | null> {
  if (process.platform === 'win32') return Promise.resolve(null)
  const mark = randomUUID()
  return new Promise(resolve => {
    // Core waits for this. An interactive shell ignores SIGTERM, and a program
    // it started can keep the pipe open even after the shell is gone.
    const timer = setTimeout(resolve, timeout + 500, null)
    const child = execFile(shell, ['-ilc', `printf '%s%s%s' '${mark}' "$PATH" '${mark}'`],
      { encoding: 'utf8', timeout, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 },
      (_error, stdout) => {
        clearTimeout(timer)
        resolve(stdout.split(mark)[1]?.trim() || null)
      })
    // An interactive shell must not wait for input.
    child.stdin?.on('error', () => {})
    child.stdin?.end()
  })
}
