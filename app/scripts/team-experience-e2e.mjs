// After building app and Core, run node app/scripts/team-experience-e2e.mjs.
// OPENYAK_TEAM_SCREENSHOTS optionally captures each step. The roster alone
// is seeded via IPC. All booking, messages and meeting actions use the UI.
/* global window, document */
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
  console.log('The test executables use POSIX shebangs.')
  process.exit(0)
}
const root = fileURLToPath(new URL('../../', import.meta.url))
const profile = await mkdtemp(join(tmpdir(), 'openyak-experience-'))
const shots = process.env.OPENYAK_TEAM_SCREENSHOTS
const fixture = async (name) => {
  const dest = join(profile, name)
  await writeFile(dest, await readFile(join(root, 'app/test/fixtures', name)), { mode: 0o700 })
  return dest
}
const errors = []
let desktop, page
try {
  const env = {
    ...process.env,
    HOME: profile,
    CODEX_HOME: profile,
    OPENYAK_DATA_DIR: profile,
    OPENYAK_LANGUAGE: 'zh-CN',
    OPENYAK_TEAM_CLI: await fixture('team-experience-member.mjs'),
    OPENYAK_CODEX_BIN: await fixture('team-flow-cli.mjs'),
    OPENYAK_CORE_BIN: process.env.OPENYAK_CORE_BIN || join(root, 'core/target/release/openyak-core'),
  }
  for (const key of [
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
    'ELECTRON_RUN_AS_NODE',
    'ELECTRON_RENDERER_URL',
    'OPENYAK_AGENT_TRANSPORT',
  ])
    delete env[key]
  desktop = await _electron.launch({
    executablePath: createRequire(import.meta.url)('electron'),
    args: [join(root, 'app')],
    env,
  })
  page = await desktop.firstWindow()
  page.setDefaultTimeout(12000)
  page.on('pageerror', (error) => errors.push(error.message))
  await desktop.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setOpacity(0)
    win.setFocusable(false)
    win.setIgnoreMouseEvents(true)
    win.webContents.setBackgroundThrottling(false)
    win.webContents.setAudioMuted(true)
    win.webContents.session.setPermissionRequestHandler((_contents, _permission, reply) => reply(false))
    win.webContents.session.webRequest.onBeforeRequest(
      { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
      (_details, reply) => reply({ cancel: true }),
    )
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    win.showInactive()
  })
  await page.emulateMedia({ colorScheme: 'dark' })
  if (shots) await mkdir(shots, { recursive: true })
  const shot = async (name) => {
    if (!shots) return
    await page.mouse.move(1, 1)
    await page.screenshot({ path: join(shots, name + '.png'), scale: 'css', animations: 'disabled' })
  }
  const project = await page.evaluate(async () => {
    const { request } = window.openyak
    const { id } = await request('project.managed', { name: '移动端改版' })
    const { bots } = await request('team.bootstrap', { project_id: id })
    for (const bot of bots)
      await request('bot.update', {
        project_id: id,
        bot_id: bot.id,
        bot: { engine: bot.system_role === 'secretary' ? 'custom' : 'codex', write: false },
      })
    for (const [name, role] of [
      ['乔安', '产品经理'],
      ['陈栩', '开发工程师'],
      ['许宁', '测试工程师'],
      ['陆遥', '设计师'],
    ])
      await request('bot.create', {
        project_id: id,
        bot: { name, role, brief: role, manager_id: bots[0].id, engine: 'custom' },
      })
    return id
  })
  const snapshot = () =>
    page.evaluate((id) => window.openyak.request('team.snapshot', { project_id: id }), project)
  const chat = (name) => page.locator('.tm-person button.tm-nav').filter({ hasText: name }).click()
  const send = async (text, key = 'Enter') => {
    const input = page.locator('.tm-compose textarea')
    await input.fill(text)
    await input.press(key)
  }
  const dialog = page.locator('dialog[open]')
  const button = (name) => dialog.getByRole('button', { name, exact: true })
  const events = page.locator('.tm-calendar-agenda .tm-calendar-event')
  await page.reload()
  await chat('程悦')
  await send('明天下午三点召集全员会议')
  const receipt = page.locator('.tm-calendar-receipt').filter({ hasText: '全员会议' })
  await receipt.waitFor()
  const booked = await snapshot()
  assert.equal(booked.calls.length, 1)
  const [meeting] = booked.calls
  const secretary = booked.bots.find((b) => b.system_role === 'secretary')
  const pm = booked.bots.find((b) => b.name === '乔安')
  assert.equal(meeting.organizer_id, secretary.id)
  assert.equal(meeting.status, 'scheduled')
  assert.equal(meeting.members.length, 6)
  assert.deepEqual(meeting.members.map((m) => m.bot_id).sort(), booked.bots.map((b) => b.id).sort())
  assert.equal(booked.proposals.length + booked.attempts.length, 0)
  assert.equal(booked.messages.filter((m) => m.role === 'user').length, 1)
  await shot('01-invitation')
  await receipt.click()
  await events.filter({ hasText: '15:00' }).click()
  await button('编辑会议').click()
  const topic = '移动端验收复盘'
  await dialog.getByLabel('议题', { exact: true }).fill(topic)
  await button('保存 · 6').click()
  await dialog.getByText(topic, { exact: true }).waitFor()
  await button('关闭').click()
  await events.filter({ hasText: topic }).waitFor()
  await shot('02-calendar')
  console.log('Secretary booked all six members directly. Edited the invitation in Calendar.')

  await chat('林岚')
  await send('写一段项目例会的开场白')
  const stream = page.locator('.tm-streaming')
  await stream.filter({ hasText: '这次例会先确认本周的交付进展' }).waitFor()
  assert.doesNotMatch(await stream.innerText(), /DO_NOT_DISPLAY|PRIVATE_REASONING|next_prompt/)
  await send('再列出会后的三件事', 'Tab')
  await page.locator('.tm-queue-item').filter({ hasText: '再列出会后的三件事' }).waitFor()
  await shot('03-stream')
  await send('改成一句话，重点说验收')
  const committed = page.locator('.tm-message.bot:not(.tm-streaming)')
  await committed.filter({ hasText: '今天只讨论验收中发现的问题和解决办法。' }).waitFor()
  await committed.filter({ hasText: '发会议纪要，确认每项工作的负责人' }).waitFor()
  assert.deepEqual((await readFile(join(profile, 'trace'), 'utf8')).trim().split('\n'), [
    'start 写一段项目例会的开场白',
    'steer 改成一句话，重点说验收',
    'start 再列出会后的三件事',
  ])
  await shot('04-steered')
  console.log('Observed a streaming draft. Enter steered it before the Tab-queued turn.')

  // Leave tomorrow's review on the calendar and hold a separate quick call now.
  await chat('程悦')
  await send('请现在召集全员会议')
  await button('接听').waitFor()
  const incoming = (await snapshot()).calls.find((c) => c.status === 'ringing')
  assert.equal(incoming.organizer_id, secretary.id)
  assert.notEqual(incoming.id, meeting.id)
  await shot('05-incoming')
  await button('接听').click()
  await button('打开麦克风').waitFor()
  // The host and six members must remain visible even with the chat dock open.
  const checkGallery = async () => {
    const seats = await dialog.locator('.room-grid .room-tile').evaluateAll((tiles) => {
      const stage = tiles[0].parentElement.getBoundingClientRect()
      return tiles.map((tile) => {
        const rect = tile.getBoundingClientRect()
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
        return {
          visible:
            tile.contains(hit) &&
            rect.top >= stage.top - 1 &&
            rect.bottom <= stage.bottom + 1 &&
            rect.width > 60 &&
            rect.height > 60,
          name: tile.querySelector('.room-who strong').textContent,
          y: Math.round(rect.y),
          center: rect.x + rect.width / 2 - (stage.x + stage.width / 2),
        }
      })
    })
    assert.equal(seats.length, 7)
    assert.ok(
      seats.every((s) => s.visible),
      JSON.stringify(seats),
    )
    assert.deepEqual(
      seats
        .slice(1)
        .map((s) => s.name)
        .sort(),
      booked.bots.map((b) => b.name).sort(),
    )
    const last = seats.filter((s) => s.y === seats.at(-1).y)
    assert.ok(Math.abs(last[0].center + last.at(-1).center) < 2, 'Last gallery row should be centered')
  }
  await checkGallery()
  await shot('06-room')
  const panelClose = button('关闭侧栏')
  for (const name of ['参会人 (7)', '更多']) {
    const trigger = button(name)
    await trigger.press('Enter')
    await panelClose.waitFor()
    assert.ok(await panelClose.evaluate((el) => el === document.activeElement), name + ' should move focus into the panel')
    if (name === '更多') await panelClose.press('Enter')
    else await page.keyboard.press('Escape')
    await panelClose.waitFor({ state: 'hidden' })
    assert.ok(await trigger.evaluate((el) => el === document.activeElement), name + ' should regain focus')
  }
  await button('聊天').click()
  assert.ok(await dialog.getByLabel('通话消息').evaluate((el) => el === document.activeElement))
  const speak = async (text) => {
    await dialog.getByLabel('通话消息').fill(text)
    await button('发送').click()
  }
  const transcript = dialog.locator('.room-chat .live-line')
  await speak('许宁，你有什么验收意见？')
  await transcript.filter({ hasText: '同一笔订单只提交一次' }).waitFor()
  await speak('陈栩，什么时候能修复？')
  await transcript.filter({ hasText: '交给许宁做弱网复测' }).waitFor()
  await checkGallery()
  await button('打断').waitFor({ state: 'hidden' })
  await shot('07-discussion')
  const normal =
    page.viewportSize() ?? (await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight })))
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 780, height: 560 })
  await checkGallery()
  await page.waitForFunction(() => {
    const log = document.querySelector('.room-chat .live-transcript')
    return log.scrollHeight - log.clientHeight - log.scrollTop < 2
  })
  await shot('07-compact')
  await page.setViewportSize(normal)
  await checkGallery()
  await shot('07-light')
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' })
  await button('挂断').click()
  await button('整理纪要').click()
  await button('私下核对').click()
  await dialog.getByText('私下核对 · 乔安').waitFor()
  await dialog.getByText(/核对无误/).waitFor()
  await shot('08-review')
  await button('确认纪要').click()
  await dialog.getByText('已确认纪要', { exact: true }).waitFor()
  await button('完成').click()
  await dialog.waitFor({ state: 'hidden' })
  console.log('QA asked the PM directly, engineering followed up, and the PM reviewed the secretary’s draft.')

  await page.reload()
  await page.locator('button.tm-nav').filter({ hasText: '日历' }).click()
  await events.filter({ hasText: '全员会议' }).click()
  await dialog.getByText('已确认纪要', { exact: true }).waitFor()
  await dialog.getByText(/发布前要解决重复提交问题/).waitFor()
  await shot('09-minutes')
  const saved = await snapshot()
  assert.equal(saved.calls.length, 2)
  const later = saved.calls.find((c) => c.id === meeting.id)
  assert.equal(later.topic, topic)
  assert.equal(later.at, meeting.at)
  assert.equal(later.status, 'scheduled')
  const ended = saved.calls.find((c) => c.id === incoming.id)
  assert.equal(ended.status, 'ended')
  assert.deepEqual(
    ended.lines.map((line) => (line.bot_id ? line.name : 'owner')),
    ['owner', '许宁', '乔安', 'owner', '陈栩'],
  )
  assert.equal(ended.minutes.bot_id, secretary.id)
  assert.equal(ended.review.bot_id, pm.id)
  assert.ok(ended.confirmed)
  assert.equal(
    saved.attempts.some((a) => a.status !== 'done'),
    false,
  )
  assert.deepEqual(errors, [])
  console.log('Reopened confirmed minutes from Calendar after reload. Tomorrow’s meeting is still booked.')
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
  await rm(profile, { recursive: true, force: true })
}
