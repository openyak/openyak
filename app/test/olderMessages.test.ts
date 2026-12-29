import assert from 'node:assert/strict'
import test from 'node:test'
import { mergeOlder } from '../src/renderer/src/teams/useOlderMessages.ts'
import type { TeamMessage } from '../src/shared/team.ts'

const page = (from: number, to: number, before: number | null) => ({
  messages: Array.from({ length: to - from }, (_, i): TeamMessage => ({
    id: 'm' + (from + i), bot_id: 'b', goal_id: null, role: 'user', text: String(from + i),
    created_at: `2026-01-01T00:00:${String(from + i).padStart(2, '0')}.000Z`,
  })),
  proposals: [], before,
})
const start = { messages: [], proposals: [], before: undefined }

test('older pages go above the ones already shown', () => {
  const first = mergeOlder(start, page(20, 30, 7), false)
  const second = mergeOlder(first, page(10, 20, null), false)
  assert.deepEqual(second.messages.map(m => Number(m.text)), Array.from({ length: 20 }, (_, i) => i + 10))
  assert.equal(second.before, null)
})

test('messages archived while the chat is open fill the gap without losing the position', () => {
  const shown = mergeOlder(start, page(10, 20, 7), false)
  const next = mergeOlder(shown, page(15, 25, 12), true)
  assert.deepEqual(next.messages.map(m => Number(m.text)), Array.from({ length: 15 }, (_, i) => i + 10))
  assert.equal(next.before, 7)
})
