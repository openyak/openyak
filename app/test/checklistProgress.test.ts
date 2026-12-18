import assert from 'node:assert/strict'
import test from 'node:test'
import type { Goal } from '../src/shared/team.ts'
import { checklistScope, readCheck, saveCheck } from '../src/renderer/src/teams/checklistProgress.ts'

const text = '- [ ] 联系搬家公司\n- [x] 确认新地址'
const goal = Object.freeze({ id: 'goal', version: 1, status: 'delivered', result: text }) as Goal

test('only final, text-only delivery checklists receive a local storage scope', () => {
  assert.ok(checklistScope('project', goal, text))
  assert.equal(checklistScope(undefined, goal, text), undefined)
  assert.equal(checklistScope('project', undefined, text), undefined)
  assert.equal(checklistScope('project', goal, 'review'), undefined)
  assert.equal(checklistScope('project', { ...goal, status: 'running' }, text), undefined)
  assert.equal(checklistScope('project', { ...goal, artifacts: ['搬家清单.xlsx'] }, text), undefined)
})

test('progress persists by project, goal, version and item with no stored task text', ctx => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  ctx.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })
  const store = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true, value: { getItem: store.get.bind(store), setItem: store.set.bind(store) },
  })
  const key = checklistScope('project', goal, text) + '.0'
  const second = checklistScope('project', goal, text) + '.15'
  assert.deepEqual(readCheck(key, false), { checked: false, failed: false })
  saveCheck(key, true)
  assert.equal(readCheck(key, false).checked, true)
  assert.equal(readCheck(second, false).checked, false)
  assert.equal(readCheck(second, true).checked, true)
  saveCheck(second, false)
  assert.equal(readCheck(second, true).checked, false)
  for (const scope of [
    checklistScope('other', goal, text),
    checklistScope('project', { ...goal, id: 'other' }, text),
    checklistScope('project', { ...goal, version: 2 }, text),
  ]) assert.equal(readCheck(scope + '.0', false).checked, false)
  assert.deepEqual([...store.values()], ['1', '0'])
  assert.doesNotMatch(JSON.stringify([...store]), /搬家|新地址/)
  assert.equal(goal.result, text)

  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('denied') } })
  assert.deepEqual(readCheck(key, false), { checked: false, failed: true })
  assert.deepEqual(saveCheck(key, true), { checked: true, failed: true })
})
