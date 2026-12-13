import assert from 'node:assert/strict'
import test from 'node:test'
import type { Bot } from '../src/shared/team.ts'
import { reportingTree } from '../src/renderer/src/teams/model.ts'

function bot(id: string, manager_id: string | null, extra: Partial<Bot> = {}): Bot {
  return {
    id,
    name: id,
    role: id,
    manager_id,
    engine: 'codex',
    model: '',
    brief: '',
    memory: '',
    paused: false,
    archived: false,
    write: false,
    max_turns: 20,
    revision: 1,
    delegates: [],
    ...extra,
  }
}

test('reporting follows managers independently of creation order and delegation grants', () => {
  const tree = reportingTree([
    bot('dev', 'pm', { delegates: ['qa'] }),
    bot('cto', null),
    bot('qa', 'pm', { paused: true }),
    bot('pm', 'cto'),
    bot('design', 'cto'),
    bot('archived', 'pm', { archived: true }),
    bot('finance', null),
  ])
  assert.deepEqual(
    tree.map((node) => node.bot.id),
    ['cto', 'finance'],
  )
  assert.deepEqual(
    tree[0].reports.map((node) => node.bot.id),
    ['pm', 'design'],
  )
  assert.deepEqual(
    tree[0].reports[0].reports.map((node) => node.bot.id),
    ['dev', 'qa'],
  )
  assert.equal(tree[0].columns, 3)
  assert.equal(tree[1].columns, 1)
})

test('a reassignment moves the whole branch without duplicating it or changing the previous tree', () => {
  const team = [bot('cto', null), bot('pm', 'cto'), bot('qa', 'pm')]
  const before = reportingTree(team)
  const after = reportingTree(team.map((b) => (b.id === 'pm' ? { ...b, manager_id: null } : b)))
  assert.equal(before[0].reports[0].bot.id, 'pm')
  assert.equal(after[0].reports.length, 0)
  assert.equal(after[1].reports[0].bot.id, 'qa')
  assert.deepEqual(reportingTree([]), [])
})
