import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { link, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import { exportGoalFile, goalWorkspace, loadGoalPreview } from '../src/main/goal-file.ts'
import { canPreviewGoalFile, goalPreviewType } from '../src/shared/goalFile.ts'
import type { Goal } from '../src/shared/team.ts'

const relative = '成品/店铺.html'
const content = '<!doctype html><title>补货</title>' + '网页'.repeat(26000)
const digest = createHash('sha256').update(content).digest('hex')

async function fixture(t: TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), 'openyak-goal-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const userData = path.join(dir, 'profile')
  const root = path.join(userData, 'team-workspaces', 'project', 'goal')
  const file = path.join(root, relative)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, content)
  const goal = {
    id: 'goal',
    workspace: await realpath(root),
    status: 'delivered',
    artifacts: [relative],
    artifact_hashes: { [relative]: digest },
  } as Goal
  const request = { userData, projectId: 'project', goalId: 'goal', snapshot: { project_id: 'project', goals: [goal] } }
  return { request, dir, goal, file, root }
}

test('delivery preview returns verified bytes without exposing an absolute path', async t => {
  const { request, goal } = await fixture(t)
  const preview = await loadGoalPreview(request, relative)
  assert.equal(preview.name, '店铺.html')
  assert.equal(preview.type, 'text/html; charset=utf-8')
  assert.equal(preview.bytes.toString('utf8'), content)
  assert.equal(await goalWorkspace(request), goal.workspace)
  assert.equal(goalPreviewType('folder/any.Js'), 'text/plain; charset=utf-8')
  assert.equal(goalPreviewType('photo.SVG'), 'text/plain; charset=utf-8')
  assert.equal(goalPreviewType('photo.PNG'), 'image/png')
  assert.equal(canPreviewGoalFile('report.html.exe'), false)
  assert.equal(canPreviewGoalFile('notes.md'), true)
})

test('an archived delivery stays available when the editable copy is changed or removed', async t => {
  const { request, goal, root, file } = await fixture(t)
  goal.delivery_hash = 'a'.repeat(64)
  assert.equal((await loadGoalPreview(request, relative)).bytes.toString('utf8'), content)
  const archive = path.join(request.userData, 'team-deliveries', request.projectId, goal.id, goal.delivery_hash, relative)
  await mkdir(path.dirname(archive), { recursive: true })
  await writeFile(archive, content)
  await writeFile(file, 'currently editing')
  assert.equal((await loadGoalPreview(request, relative)).bytes.toString('utf8'), content)
  await rm(root, { recursive: true })
  assert.equal((await loadGoalPreview(request, relative)).bytes.toString('utf8'), content)
  await writeFile(archive, 'not approved')
  await assert.rejects(loadGoalPreview(request, relative), /不一致/)
})

test('workspace identity, delivery status, file allowlist and hash must all match', async t => {
  const { request, goal } = await fixture(t)
  await assert.rejects(loadGoalPreview({ ...request, projectId: 'another' }, relative))
  await assert.rejects(loadGoalPreview({ ...request, goalId: 'other' }, relative))
  for (const name of ['../店铺.html', './成品/店铺.html', '/成品/店铺.html', 'C:/成品/店铺.html', '成品\\店铺.html', 42]) {
    await assert.rejects(loadGoalPreview(request, name))
  }
  goal.status = 'running'
  await assert.rejects(loadGoalPreview(request, relative))
  goal.status = 'delivered'
  goal.artifacts = []
  await assert.rejects(loadGoalPreview(request, relative))
  goal.artifacts = [relative]
  goal.artifact_hashes = {}
  await assert.rejects(loadGoalPreview(request, relative))
  goal.artifact_hashes = { [relative]: digest }
  goal.workspace = request.userData
  await assert.rejects(loadGoalPreview(request, relative))
})

test('a redirected workspace, directory, leaf symlink or hardlink cannot be exported',
  { skip: process.platform === 'win32' }, async t => {
    const { request, file, root, dir } = await fixture(t)
    const outside = path.join(dir, 'outside.html')
    await writeFile(outside, content)
    await rm(file)
    await link(outside, file)
    await assert.rejects(loadGoalPreview(request, relative))
    await rm(file)
    await symlink(outside, file)
    await assert.rejects(loadGoalPreview(request, relative))
    await rm(file)
    await writeFile(file, content)
    const parent = path.dirname(file)
    await rename(parent, parent + '-real')
    await symlink(parent + '-real', parent, 'dir')
    await assert.rejects(loadGoalPreview(request, relative))
    await rm(parent)
    await rename(parent + '-real', parent)
    await rename(root, root + '-real')
    await symlink(root + '-real', root, 'dir')
    await assert.rejects(goalWorkspace(request))
  })

test('native export cancellation, complete bytes and tamper checks preserve existing destinations', async t => {
  const { request, dir, file, goal } = await fixture(t)
  const target = path.join(dir, '导出.html')
  assert.equal(await exportGoalFile(request, relative, async () => ({ canceled: true })), false)
  const choose = async (name: string) => {
    assert.equal(name, '店铺.html')
    return { canceled: false, filePath: target }
  }
  assert.equal(await exportGoalFile(request, relative, choose), true)
  assert.equal(await readFile(target, 'utf8'), content)
  await assert.rejects(exportGoalFile(request, relative, async () => ({ canceled: false, filePath: file })))
  await writeFile(target, '保留旧版本')
  await assert.rejects(exportGoalFile(request, relative, async name => {
    await writeFile(file, content.replace('补货', '换名'))
    return choose(name)
  }), /不一致/)
  await assert.rejects(loadGoalPreview(request, relative), /不一致/)
  assert.equal(await readFile(target, 'utf8'), '保留旧版本')
  assert.equal((await readdir(dir)).some(n => n.startsWith('.openyak-export-')), false)
  goal.status = 'cancelled'
  let asked = false
  await assert.rejects(exportGoalFile(request, relative, async () => {
    asked = true
    return { canceled: true }
  }))
  assert.equal(asked, false)
})
