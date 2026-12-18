// Run after building the desktop and Core. Both runtimes are doubles and all meetings stay in an isolated profile.
/* global window */
import assert from 'node:assert/strict'
import console from 'node:console'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath, URL } from 'node:url'
import { _electron } from 'playwright'

if (process.platform === 'win32') {
  console.log('The test CLI uses a POSIX shebang.')
  process.exit(0)
}
const root = fileURLToPath(new URL('../../', import.meta.url))
const dir = await mkdtemp(join(tmpdir(), 'openyak-calendar-smoke-'))
const shots = process.env.OPENYAK_TEAM_SCREENSHOTS
const cli = join(dir, 'member')
const codex = join(dir, 'local-codex.mjs')
const env = {
  ...process.env,
  HOME: dir,
  CODEX_HOME: dir,
  OPENYAK_DATA_DIR: dir,
  OPENYAK_LANGUAGE: 'zh-CN',
  OPENYAK_TEAM_CLI: cli,
  OPENYAK_CODEX_BIN: codex,
  OPENYAK_CORE_BIN: process.env.OPENYAK_CORE_BIN || join(root, 'core/target/release/openyak-core'),
}
for (const key of ['OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'OPENYAK_AGENT_TRANSPORT'])
  delete env[key]

const errors = []
let desktop, page
try {
  // A secretary invitation must not need a model turn or a lead handoff.
  await writeFile(cli, '#!/bin/sh\nexit 1\n', { mode: 0o700 })
  await writeFile(codex, await readFile(join(root, 'app/test/fixtures/team-codex-cli.mjs')), { mode: 0o700 })
  desktop = await _electron.launch({
    executablePath: createRequire(import.meta.url)('electron'),
    args: [join(root, 'app')],
    env,
  })
  page = await desktop.firstWindow()
  page.setDefaultTimeout(12000)
  page.on('pageerror', (err) => errors.push(err.message))
  await desktop.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setOpacity(0)
    win.setIgnoreMouseEvents(true)
    win.setFocusable(false)
    win.webContents.setAudioMuted(true)
    win.webContents.setBackgroundThrottling(false)
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    win.showInactive()
  })
  await page.emulateMedia({ colorScheme: 'dark' })
  const shot = async (name) => {
    if (!shots) return
    await mkdir(shots, { recursive: true })
    await page.mouse.move(1, 1)
    await page.screenshot({ path: join(shots, name + '.png'), scale: 'css', animations: 'disabled' })
  }
  const project = await page.evaluate(async () => {
    const { request } = window.openyak
    const { id } = await request('project.managed', { name: '客户端改版' })
    const { bots } = await request('team.bootstrap', { project_id: id })
    for (const bot of bots)
      await request('bot.update', { project_id: id, bot_id: bot.id, bot: { engine: 'custom', write: false } })
    await request('bot.create', {
      project_id: id,
      bot: { name: '乔安', role: 'PM', brief: '产品验收', manager_id: bots[0].id, engine: 'custom' },
    })
    return id
  })
  const snapshot = () =>
    page.evaluate((id) => window.openyak.request('team.snapshot', { project_id: id }), project)
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
  const dialog = page.locator('dialog[open]')
  const calendar = page.locator('.tm-calendar')
  const events = calendar.locator('.tm-calendar-agenda .tm-calendar-event')
  const tomorrow = new Date()
  tomorrow.setDate(tomorrow.getDate() + 1)
  tomorrow.setHours(15, 0, 0, 0)
  const pad = (n) => String(n).padStart(2, '0')
  const localDate = (d) => [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-')
  const date = localDate(tomorrow)
  const openTomorrow = async () => {
    await page.locator('button.tm-nav').filter({ hasText: '日历' }).click()
    await calendar.waitFor()
    const day = calendar.locator('button[data-date="' + date + '"]')
    if (tomorrow.getDate() === 1 && !(await day.isEnabled({ timeout: 500 }).catch(() => false)))
      await calendar.getByRole('button', { name: /下个月|下月|下一月/ }).click()
    await day.click()
    await calendar.locator('.tm-calendar-agenda').waitFor()
  }

  await page.reload()
  await page.locator('.tm-person button.tm-nav').filter({ hasText: '程悦' }).click()
  const composer = page.getByLabel('发给程悦', { exact: true })
  await composer.fill('明天下午三点召集全员会议')
  await composer.press('Enter')
  await page.locator('.tm-calendar-receipt').filter({ hasText: '全员会议' }).waitFor()
  const invitation = await snapshot()
  assert.equal(invitation.calls.length, 1)
  const [call] = invitation.calls
  assert.equal(call.status, 'scheduled')
  assert.equal(+new Date(call.at), +tomorrow)
  assert.equal(call.organizer_id, invitation.bots.find((b) => b.system_role === 'secretary').id)
  assert.deepEqual(call.members.map((s) => s.bot_id).sort(), invitation.bots.map((b) => b.id).sort())
  assert.equal(invitation.attempts.length, 0)
  assert.equal(invitation.proposals.length, 0)
  assert.equal(invitation.messages.filter((m) => m.role === 'user').length, 1)
  await shot('calendar-secretary')
  await page.locator('.tm-calendar-receipt').click()
  await calendar.locator('button[data-date="' + date + '"][aria-pressed="true"]').waitFor()
  await events.filter({ hasText: call.topic }).waitFor()
  await page.reload()

  await openTomorrow()
  const entry = events.filter({ hasText: call.topic })
  await entry.waitFor()
  await shot('calendar-agenda')
  await entry.click()
  await dialog.getByText(call.topic, { exact: true }).waitFor()
  await shot('calendar-details')
  await button('取消预约', dialog).click()
  await button('确认取消', dialog).click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal((await snapshot()).calls.length, 0)
  await page.reload()
  await openTomorrow()
  assert.equal(await events.count(), 0)
  assert.equal((await snapshot()).calls.length, 0)
  console.log('Verified direct all-hands invitation, calendar details and persistent cancellation')

  const topic = '新版客户端验收'
  assert.equal(await button('安排会议').count(), 0)
  await button('新建会议').click()
  await dialog.getByLabel('议题', { exact: true }).fill(topic)
  await dialog.getByLabel('本机时间', { exact: true }).fill(date + 'T16:30')
  const selected = invitation.bots.filter((b) => b.system_role !== 'secretary')
  for (const bot of invitation.bots) {
    const row = dialog.locator('.live-picker label').filter({ hasText: bot.name })
    await row.getByRole('checkbox').setChecked(selected.includes(bot))
  }
  await shot('calendar-new')
  await button('确认预约 · ' + selected.length, dialog).click()
  await dialog.getByLabel('议题', { exact: true }).waitFor({ state: 'hidden' })
  const saved = await snapshot()
  assert.equal(saved.calls.length, 1)
  const [manual] = saved.calls
  assert.equal(manual.topic, topic)
  assert.equal(manual.status, 'scheduled')
  assert.equal(+new Date(manual.at), +new Date(date + 'T16:30'))
  assert.deepEqual(manual.members.map((s) => s.bot_id).sort(), selected.map((b) => b.id).sort())
  await page.reload()
  await openTomorrow()
  await events.filter({ hasText: topic }).waitFor()
  assert.equal(await events.count(), 1)
  await events.filter({ hasText: topic }).click()
  await button('编辑会议', dialog).click()
  await dialog.getByLabel('本机时间', { exact: true }).fill(date + 'T17:15')
  await button('保存 · ' + selected.length, dialog).click()
  await button('编辑会议', dialog).waitFor()
  const edited = await snapshot()
  assert.equal(edited.calls.length, 1)
  assert.equal(edited.calls[0].id, manual.id)
  assert.equal(+new Date(edited.calls[0].at), +new Date(date + 'T17:15'))
  await button('关闭', dialog).click()
  await events.filter({ hasText: '17:15' }).waitFor()
  await button('下个月', calendar).click()
  await button('上个月', calendar).click()
  await calendar.locator('button[data-date="' + date + '"]').click()
  await events.filter({ hasText: '17:15' }).waitFor()
  await page.emulateMedia({ colorScheme: 'light' })
  await shot('calendar-edited')

  // Focus once. Each shortcut must move both the selection and keyboard focus,
  // including when moving into a different month rebuilds the date grid.
  const pressed = calendar.locator('button[data-date][aria-pressed="true"]')
  await pressed.focus()
  const move = async (key, offset) => {
    const expected = new Date(tomorrow)
    expected.setDate(expected.getDate() + offset)
    await page.keyboard.press(key)
    await calendar.locator('button[data-date="' + localDate(expected) + '"][aria-pressed="true"]').waitFor()
    assert.equal(await pressed.evaluate((day) => day === window.document.activeElement), true, key)
  }
  await move('ArrowDown', 7)
  await move('ArrowRight', 8)
  await move('ArrowLeft', 7)
  await move('ArrowUp', 0)
  const weekday = (tomorrow.getDay() + 6) % 7
  await move('Home', -weekday)
  await move('End', 6 - weekday)
  for (let i = 5 - weekday; i >= 0; i--) await move('ArrowLeft', i)
  await events.filter({ hasText: topic }).filter({ hasText: '17:15' }).waitFor()
  const expected = new Date(tomorrow)
  for (const [key, months] of [['PageDown', 1], ['PageUp', -1], ['Shift+PageUp', -12], ['Shift+PageDown', 12]]) {
    const last = new Date(expected.getFullYear(), expected.getMonth() + months + 1, 0)
    expected.setMonth(expected.getMonth() + months, Math.min(expected.getDate(), last.getDate()))
    await page.keyboard.press(key)
    await calendar.locator('button[data-date="' + localDate(expected) + '"][aria-pressed="true"]').waitFor()
    assert.equal(await pressed.evaluate((day) => day === window.document.activeElement), true, key)
  }
  assert.deepEqual(errors, [])
  console.log('Verified calendar receipt, rescheduling, month navigation and keyboard focus')
  console.log('Verified manual local-time scheduling, member selection and saved agenda')
} catch (error) {
  console.error(
    errors,
    await page
      ?.locator('body')
      .innerText()
      .catch(() => ''),
  )
  throw error
} finally {
  await desktop?.close()
  await rm(dir, { recursive: true, force: true })
}
