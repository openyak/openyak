import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { CoreClient } from '../src/main/core-client.ts'
import { CoreSupervisor } from '../src/main/core-supervisor.ts'
import { LogFile } from '../src/main/log.ts'
import { shellPath } from '../src/main/shell-path.ts'
import type { CoreState } from '../src/shared/protocol.ts'

// Answers every request with its own process ID, until told to crash.
const server = `
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method } = JSON.parse(line)
  if (method === 'crash') { console.error('disk is full'); process.exit(3) }
  if (method !== 'silent') console.log(JSON.stringify({ id, result: process.pid }))
})`
const quiet = () => {}
const core = (script = server) => new CoreClient(process.execPath, ['-e', script], process.env, quiet)

function supervise(spawn: () => CoreClient, wait: number[]) {
  const seen: string[] = []
  let lost = 0
  let wake = quiet
  const supervisor = new CoreSupervisor({
    spawn,
    lost: () => { lost++ },
    changed: (state: CoreState, restarted: boolean) => {
      seen.push(state.status + (restarted ? ' again' : ''))
      wake()
    },
  }, { wait })
  const until = async (status: CoreState['status']) => {
    while (supervisor.state.status !== status) await new Promise<void>(resolve => { wake = resolve })
  }
  return { supervisor, seen, until, lost: () => lost }
}

test('a crash restarts Core and holds new requests until it is ready', async () => {
  const { supervisor, seen, until, lost } = supervise(() => core(), [1, 1, 1])
  supervisor.start()
  const first = await supervisor.request('hello')
  const interrupted = assert.rejects(supervisor.request('silent'), /exited/)
  await assert.rejects(supervisor.request('crash'), /exited/)
  await interrupted
  await until('restarting')
  const second = await supervisor.request('hello')
  assert.notEqual(second, first)
  assert.deepEqual(seen, ['running', 'restarting', 'running again'])
  assert.equal(lost(), 1)
  await supervisor.dispose()
  await assert.rejects(supervisor.request('hello'))
  assert.equal(seen.length, 3)
})

test('repeated failures stop with the reason, and the owner can try again', async () => {
  let broken = true
  const { supervisor, seen, until } = supervise(
    () => core(broken ? 'console.error("database is locked"); process.exit(1)' : server), [1, 1])
  supervisor.start()
  const waiting = assert.rejects(supervisor.request('hello'), /database is locked/)
  await until('stopped')
  await waiting
  assert.equal(supervisor.state.detail, 'database is locked')
  assert.deepEqual(seen, ['restarting', 'restarting', 'stopped'])
  broken = false
  supervisor.retry()
  assert.equal(typeof await supervisor.request('hello'), 'number')
  await supervisor.dispose()
})

test('writing to a Core that just died does not end the desktop app', async () => {
  const client = core('process.stdin.destroy(); setTimeout(() => {}, 300)')
  await new Promise(resolve => setTimeout(resolve, 150))
  await assert.rejects(client.request('hello'), /exited/)
})

test('logs rotate, stay private and survive an unavailable folder', () => {
  const dir = mkdtempSync(join(tmpdir(), 'openyak-log-'))
  try {
    const log = new LogFile(join(dir, 'logs'))
    log.write('core', 'first\n\nsecond\n')
    const text = readFileSync(log.file, 'utf8')
    assert.match(text, /\[core\] first\n.*\[core\] second\n$/)
    assert.equal(statSync(log.file).mode & 0o077, 0)
    for (let i = 0; i < 2400; i++) log.write('core', 'x'.repeat(3900))
    assert.equal(readdirSync(log.dir).length, 4)
    assert.ok(readdirSync(log.dir).every(name => statSync(join(log.dir, name)).size <= 2 * 1024 * 1024))
    new LogFile('/dev/null/logs').write('core', 'ignored')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a banner in a shell startup file does not end up in PATH', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'openyak-shell-'))
  try {
    const { writeFileSync } = await import('node:fs')
    const shell = join(dir, 'sh')
    writeFileSync(shell, '#!/bin/sh\necho "Welcome back!"\nPATH=/opt/tools/bin:/usr/bin:/bin\neval "$2"\necho bye\n', { mode: 0o755 })
    assert.equal(await shellPath(shell), '/opt/tools/bin:/usr/bin:/bin')
    writeFileSync(shell, '#!/bin/sh\nexec sleep 5\n', { mode: 0o755 })
    assert.equal(await shellPath(shell, 100), null)
    // Like an interactive zsh: it ignores SIGTERM and its child holds the pipe.
    writeFileSync(shell, "#!/bin/sh\ntrap '' TERM\nsleep 4\n", { mode: 0o755 })
    const start = Date.now()
    assert.equal(await shellPath(shell, 100), null)
    assert.ok(Date.now() - start < 3000)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
