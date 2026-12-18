import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { link, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import JSZip from 'jszip'
import { workbookPreview } from '../src/main/workbook-preview.ts'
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

async function workbook(xml: string, target = 'worksheets/sheet2.xml') {
  const zip = new JSZip()
  zip.file('xl/_rels/workbook.xml.rels', `<Relationships>
    <Relationship Type="r/worksheet" Id="one" Target="worksheets/sheet1.xml"/>
    <Relationship Type="r/worksheet" Id="two" Target="${target}"/>
  </Relationships>`)
  zip.file('xl/workbook.xml', `<workbook xmlns:r="r"><sheets>
    <sheet name="private" r:id="one" state="hidden"/>
    <sheet name="Milk &amp; tea" r:id="two"/>
  </sheets></workbook>`)
  zip.file('xl/sharedStrings.xml', '<sst><si><r><t>牛</t></r><r><t>奶</t></r></si></sst>')
  zip.file('xl/styles.xml', `<styleSheet><fills>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFFF3D2"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="153F36"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="url(https://private)"/></patternFill></fill>
  </fills><cellXfs><xf fillId="0"/><xf fillId="1"/><xf fillId="2"/></cellXfs></styleSheet>`)
  zip.file('xl/worksheets/sheet1.xml', '<worksheet><row><c><v>private</v></c></row></worksheet>')
  zip.file('xl/worksheets/sheet2.xml', xml)
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

test('XLSX preview is read-only, respects hidden content, cache and bounds, and preserves export bytes', async t => {
  const { request, goal, root, dir } = await fixture(t)
  const name = '进货表.XLSX'
  const bytes = await workbook(`<worksheet>
    <cols><col min="5" max="7" hidden="1"/></cols>
    <sheetData>
      <row r="1"><c r="A1" t="inlineStr"><is><t>订单 &lt;script&gt; &amp; &lt;a&gt;</t></is></c></row>
      <row r="2"><c r="A2" t="s"><v>0</v></c><c r="C2"><f>SUM(A2:B2)</f><v>4.5</v></c>
        <c r="D2"><f>private</f><v/></c><c r="E2"><v>private</v></c><c r="AB2"><v>private</v></c></row>
      <row r="3" hidden="true"><c r="A3"><v>private</v></c></row>
      <row r="4"><c r="A4" s="0"/><c r="B4" s="1"/><c r="C4" s="2"/></row>
      <row r="101"><c r="A101"><v>private</v></c></row>
    </sheetData>
    <mergeCells><mergeCell ref="A1:D1"/></mergeCells>
    <hyperlinks><hyperlink ref="A2" location="https://private"/></hyperlinks></worksheet>`)
  goal.artifacts = [name]
  goal.artifact_hashes = { [name]: createHash('sha256').update(bytes).digest('hex') }
  const file = path.join(root, name)
  await writeFile(file, bytes)
  assert.ok(canPreviewGoalFile(name))
  assert.equal(canPreviewGoalFile('macro.xlsm'), false)
  const preview = await loadGoalPreview(request, name)
  assert.equal(preview.type, 'text/html; charset=utf-8')
  assert.equal(preview.scripts, false)
  const html = preview.bytes.toString('utf8')
  assert.match(html, /Milk &amp; tea/)
  assert.match(html, /colspan="4">订单 &lt;script&gt; &amp; &lt;a&gt;/)
  assert.match(html, /牛奶<\/td><td colspan="1"><\/td><td colspan="1">4.5<\/td><td colspan="1">—/)
  assert.match(html, /A1:P100/)
  assert.match(html, /background:#FFF3D2;color:#111/)
  assert.match(html, /background:#153F36;color:#fff/)
  assert.doesNotMatch(html, /private|https?:|<script|<a\b|SUM|scope="col">[E-G]</)
  const target = path.join(dir, 'export.xlsx')
  await exportGoalFile(request, name, async () => ({ canceled: false, filePath: target }))
  assert.deepEqual(await readFile(target), bytes)
  await writeFile(file, 'altered')
  await assert.rejects(loadGoalPreview(request, name), /不一致/)
})

test('XLSX preview rejects invalid ZIPs, external targets, DTDs and oversized or forged expansion', async () => {
  await assert.rejects(workbookPreview(Buffer.from('not a workbook')))
  const invalidOffset = await workbook('<worksheet/>')
  invalidOffset.writeUInt32LE(invalidOffset.length + 100, invalidOffset.length - 6)
  await assert.rejects(workbookPreview(invalidOffset))
  await assert.rejects(workbookPreview(await workbook('<worksheet/>', 'https://example.invalid')))
  await assert.rejects(workbookPreview(await workbook('<!DOCTYPE worksheet><worksheet/>')))
  const huge = await workbook('<worksheet>' + ' '.repeat(2 * 1024 * 1024) + '</worksheet>')
  await assert.rejects(workbookPreview(huge))
  const entry = huge.lastIndexOf(Buffer.from('xl/worksheets/sheet2.xml')) - 46
  assert.equal(huge.readUInt32LE(entry), 0x02014b50)
  huge.writeUInt32LE(80, entry + 24)
  await assert.rejects(workbookPreview(huge))
})
