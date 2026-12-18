import assert from 'node:assert/strict'
import test from 'node:test'
import type { Goal, TeamMessage, TeamSnapshot } from '../src/shared/team.ts'
import { markdownFileReference } from '../src/renderer/src/fileReferencePresentation.ts'
import {
  chatActivity, deliveryFile, draftKey, elapsedTime, goalSummary, latestFailures,
  reviewExcerpt, reviewFor, reviewLabel, secretaryDeliveries, versions, workStatus,
} from '../src/renderer/src/teams/model.ts'

const first = {
  id: 'first', status: 'delivered', workspace: '/goals/first',
  updated_at: '2026-12-07', summary: '桌面版完成，移动端未测。', result: '详细说明',
  artifacts: ['index.html', 'docs/使用 说明.md'],
} as Goal
const second = {
  ...first, id: 'second', updated_at: '2026-12-08', workspace: '/goals/second',
  artifacts: ['index.html'], base_goal_id: first.id,
}
const data = {
  decisions: [], attempts: [], work: [], bots: [{ id: 'qa', name: '叶青' }],
  goals: [first, second],
} as unknown as TeamSnapshot

test('draft keys isolate both project and Bot, even with delimiters', () => {
  assert.notEqual(draftKey('a', 'lead'), draftKey('b', 'lead'))
  assert.notEqual(draftKey('a', 'secretary'), draftKey('a', 'lead'))
  assert.notEqual(draftKey('a:b', 'lead'), draftKey('a', 'b:lead'))
})

test('a delivery link resolves only within its own manifest', () => {
  const path = markdownFileReference('./docs/使用%20说明.md#L4')!.path
  assert.equal(deliveryFile(first, path), 'docs/使用 说明.md')
  assert.equal(deliveryFile(second, path), undefined)
  assert.equal(deliveryFile(first, '/goals/first/index.html'), 'index.html')
  for (const bad of ['../index.html', '/goals/second/index.html', '/etc/index.html', '使用 说明.md']) {
    assert.equal(deliveryFile(first, bad), undefined)
  }
})

test('only the final secretary notice gets files, including older paired deliveries', () => {
  const done = { ...first, owner_id: 'lead', client_id: 'initial' }
  const notice = { id: 'ready', bot_id: 'sec', goal_id: done.id, role: 'bot', client_id: 'secretary:delivery:123' } as TeamMessage
  const legacy = { ...notice, id: 'legacy', client_id: 'secretary:123' }
  const owner = { ...notice, id: 'result', bot_id: done.owner_id, client_id: done.client_id }
  const notices = (messages: TeamMessage[]) => [...secretaryDeliveries({ ...data, goals: [done], messages })]
  assert.deepEqual(notices([legacy, owner, notice]), ['ready'])
  assert.deepEqual(notices([owner, legacy]), ['legacy'])
  assert.deepEqual(notices([owner, { ...legacy, goal_id: 'other' }]), [])
  assert.deepEqual(notices([{ ...notice, role: 'user' }]), [])
  assert.equal(secretaryDeliveries({ ...data, goals: [{ ...done, status: 'running' }], messages: [notice] }).size, 0)
})

test('iteration choices include older versions but skip foreign workspaces, external and unfinished work', () => {
  const choices = versions({
    ...data, managed: true,
    goals: [
      first, { ...first, id: 'old-folder', source_revision: 1 },
      { ...first, id: 'external', client_id: 'external:abc' },
      { ...first, id: 'cancelled', status: 'cancelled' }, second,
      { ...first, id: 'review', read_only: true },
      { ...first, id: 'report', client_id: 'schedule:abc' },
      { ...first, id: 'empty', artifacts: [], delivery_hash: 'hash' },
      { ...first, id: 'legacy', artifacts: [], updated_at: '2026-12-06' },
    ],
  })
  assert.deepEqual(choices.map((g) => g.id), ['second', 'first', 'legacy'])
  assert.equal(first.base_goal_id, undefined)
  const imported = { ...first, artifacts: [], delivery_hash: 'hash' }
  assert.deepEqual(versions({ ...data, managed: false, goals: [imported] }), [imported])
})

test('a published checklist is selectable without turning missing attachments into a text version', () => {
  const checklist = { ...first, artifacts: [], result: '- [ ] Pack books',
    delivery_hash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' }
  assert.deepEqual(versions({ ...data, managed: true, goals: [
    checklist, { ...checklist, result: '  ' }, { ...checklist, delivery_hash: 'different' },
    { ...checklist, artifact_hashes: { 'missing.txt': 'hash' } },
    { ...checklist, source_revision: 2 }, { ...checklist, read_only: true },
    { ...checklist, client_id: 'external:123' },
  ] }), [checklist])
})

test('concise owner summary wins, while active reviews and decisions take precedence', () => {
  assert.equal(goalSummary(data, first), first.summary)
  const reviewing = {
    ...data, attempts: [{ kind: 'review', status: 'running', goal_id: first.id, bot_id: 'qa' }],
  } as TeamSnapshot
  const running = { ...first, status: 'running' as const }
  assert.equal(goalSummary(reviewing, running), '叶青正在复核')
  assert.equal(goalSummary({
    ...reviewing, decisions: [{ goal_id: first.id, status: 'open', question: '支持哪些平台？' }],
  } as TeamSnapshot, running), '支持哪些平台？')
})

test('subtask review is distinct from independent final review', () => {
  const reviewed = { goal_id: first.id, reviewer_id: 'qa', status: 'accepted', review_note: '移动端未测' }
  assert.equal(workStatus.accepted, '已完成')
  const child = { ...data, work: [{ ...reviewed, parent_id: 'parent' }] } as TeamSnapshot
  const root = { ...data, work: [reviewed] } as TeamSnapshot
  assert.equal(reviewFor(child, first), undefined)
  assert.match(reviewLabel(child, first), /叶青复核子任务/)
  assert.equal(reviewFor(root, first)?.review_note, '移动端未测')
  assert.equal(reviewLabel(root, first), '叶青独立复核通过')
})

test('review excerpt prioritizes the exact untested scope over earlier successful checks', () => {
  const checks = '通过了桌面版测试。'.repeat(40)
  assert.equal(reviewExcerpt(checks + '手机端尚未验证。'), '手机端尚未验证。')
  const caveat = '环境无可用浏览器，未实测两版在真实浏览器中断网打开。'
  assert.equal(reviewExcerpt('独立复核通过。' + checks + caveat), caveat)
  assert.equal(reviewExcerpt(checks + '未测项\n移动端浏览器。'), '未测项 移动端浏览器。')
})

const progress = {
  ...data,
  bots: [{ id: 'lead', name: '林岚' }, { id: 'dev', name: '陈栩' }, ...data.bots],
  goals: [
    { ...first, status: 'queued', owner_id: 'lead', priority: 3 },
    { ...second, status: 'running', owner_id: 'lead', priority: 1 },
  ],
  work: [
    { goal_id: second.id, id: 'sub', bot_id: 'dev', reviewer_id: 'qa', parent_id: 'main',
      version: 2, rework: 1, review_note: '移动端无法导出。', status: 'running', text: '内部指令' },
  ],
  attempts: [
    { goal_id: first.id, status: 'running', kind: 'dialog', bot_id: 'lead' },
    { goal_id: first.id, status: 'queued', kind: 'work', bot_id: 'lead' },
    { goal_id: second.id, status: 'running', kind: 'work', bot_id: 'dev', work_id: 'sub', error: '原始诊断' },
  ],
} as TeamSnapshot

test('chat progress follows a delegated worker, and explicit scope wins over any other active goal', () => {
  const current = chatActivity(progress, 'lead', '')
  assert.equal(current?.goal.id, second.id)
  assert.equal(current?.phase, '陈栩正在返工，准备第 2 次提交')
  assert.equal(current?.reason, '叶青退回 · 移动端无法导出。')
  assert.equal(current?.multiple, true)
  assert.equal(chatActivity(progress, 'lead', first.id)?.phase, '等待林岚接手')
  assert.equal(chatActivity(progress, 'dev', '')?.goal.id, second.id)
  assert.equal(chatActivity(progress, 'other', ''), undefined)
  assert.equal(chatActivity(progress, 'lead', 'missing-goal'), undefined)
})

test('chat progress identifies the independent reviewer and omits inactive work and dialog attempts', () => {
  const review = { ...progress.attempts[2], bot_id: 'qa', kind: 'review' as const }
  assert.equal(chatActivity({ ...progress, attempts: [review] }, 'lead', '')?.phase, '叶青正在独立复核第 2 次提交')
  assert.equal(chatActivity({ ...progress, attempts: [progress.attempts[0]] }, 'lead', ''), undefined)
  for (const status of ['failed', 'delivered', 'cancelled'] as const) {
    const closed = { ...progress, goals: [{ ...progress.goals[1], status }] }
    assert.equal(chatActivity(closed, 'lead', second.id), undefined)
  }
  const paused = { ...progress, goals: [{ ...progress.goals[1], status: 'paused' as const }] }
  assert.equal(chatActivity(paused, 'lead', '')?.state, 'paused')
})

test('only the newest system failure per goal can offer a retry', () => {
  const pending = latestFailures([
    { goal_id: first.id, role: 'system', id: 'old', client_id: 'failure:1' },
    { goal_id: second.id, role: 'system', id: 'second', client_id: 'failure:2' },
    { goal_id: first.id, role: 'system', id: 'new', client_id: 'failure:3' },
    { goal_id: first.id, role: 'system', id: 'dialog', client_id: 'chat' },
    { goal_id: first.id, role: 'bot', id: 'report', client_id: 'failure:4' },
  ] as TeamMessage[])
  assert.deepEqual([...pending], [[first.id, 'new'], [second.id, 'second']])
})

test('the elapsed clock survives navigation and clamps clock skew', () => {
  const from = '2026-12-13T06:02:03Z'
  const start = Date.parse(from)
  assert.equal(elapsedTime(from, start + 189000), '3 分 9 秒')
  assert.equal(elapsedTime(from, start + 3900000), '1 小时 5 分')
  assert.equal(elapsedTime(from, start - 100), '0 秒')
  assert.equal(elapsedTime('', start), '')
})
