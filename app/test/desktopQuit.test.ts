import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as nextTurn, setTimeout as wait } from 'node:timers/promises'
import { desktopQuit } from '../src/main/desktop-quit.ts'

test('quit drains once and defers the native request to the next event-loop turn', async () => {
  const order: string[] = []
  const event = { preventDefault: () => order.push('prevent') }
  const close = desktopQuit({
    dispose: async () => { order.push('dispose') },
    releaseLock: () => order.push('unlock'),
    quit: () => { order.push('quit'); close(event) },
    exit: () => order.push('forced'),
  })
  close(event)
  close(event)
  await Promise.resolve()
  assert.deepEqual(order, ['prevent', 'dispose', 'prevent'])
  await nextTurn()
  await nextTurn()
  assert.deepEqual(order, ['prevent', 'dispose', 'prevent', 'unlock', 'quit'])
})

test('a hanging service cannot indefinitely retain the singleton lock', async () => {
  const order: string[] = []
  let finish!: () => void
  const close = desktopQuit({
    dispose: () => new Promise(resolve => { finish = resolve }),
    releaseLock: () => order.push('unlock'),
    quit: () => order.push('quit'),
    exit: () => order.push('forced'),
  }, 10)
  close({ preventDefault: () => {} })
  await wait(30)
  finish()
  await nextTurn()
  await nextTurn()
  assert.deepEqual(order, ['unlock', 'forced'])
})
