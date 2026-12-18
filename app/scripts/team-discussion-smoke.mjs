// Real Electron and Core with an isolated, read-only, deterministic participant CLI.
// Run after building app and Core. No account, physical microphone or calendar required.
/* global window */
import assert from 'node:assert/strict'
import console from 'node:console'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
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
const dir = await mkdtemp(join(tmpdir(), 'openyak-discussion-'))
const cli = join(dir, 'member')
await writeFile(
  cli,
  `#!/usr/bin/env node
const input = JSON.parse(require('node:fs').readFileSync(0,'utf8'))
if (input.tools || input.write) process.exit(1)
const prompt = input.input[0].text
const {bot, lines, participants} = JSON.parse(prompt.split('\\n').at(-1))
if (!lines?.length || participants?.length !== 6 || prompt.includes('PRIVATE')) process.exit(2)
const last = lines.at(-1)
const question = lines.findLast(line=>line.owner)
const text = last.owner && question.text.includes('验收意见') ? '乔安，你同意吗？' : last.owner ? bot.name+'首答' : bot.name+'接续'+last.speaker
setTimeout(()=>console.log(JSON.stringify({text})),question.text.includes('等待')?3000:10)
`,
  { mode: 0o700 },
)
const env = {
  ...process.env,
  OPENYAK_LANGUAGE: 'zh-CN',
  OPENYAK_DATA_DIR: dir,
  OPENYAK_TEAM_CLI: cli,
  OPENYAK_CORE_BIN: process.env.OPENYAK_CORE_BIN || join(root, 'core/target/release/openyak-core'),
}
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
delete env.OPENYAK_AGENT_TRANSPORT
const desktop = await _electron.launch({
  executablePath: createRequire(import.meta.url)('electron'),
  args: [join(root, 'app')],
  env,
})
const page = await desktop.firstWindow()
page.setDefaultTimeout(12000)
const errors = []
page.on('pageerror', (err) => errors.push(err.message))
const button = (name) => page.getByRole('button', { name, exact: true })
const say = async (text) => {
  await page.getByLabel('通话消息').fill(text)
  await page.locator('dialog').getByRole('button', { name: '发送', exact: true }).click()
}
const persisted = (n) =>
  page
    .locator('.room-chat .live-line b')
    .filter({ hasText: new RegExp('^' + n + ' · ') })
    .waitFor()
try {
  await desktop.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setFocusable(false)
    win.webContents.setAudioMuted(true)
    win.webContents.setBackgroundThrottling(false)
    win.setOpacity(0)
    win.setIgnoreMouseEvents(true)
    win.showInactive()
  })
  const project_id = await page.evaluate(async () => {
    const { request } = window.openyak
    const { id } = await request('project.managed', { name: 'Discussion test' })
    const { bots } = await request('team.bootstrap', { project_id: id })
    for (const b of bots)
      await request('bot.update', { project_id: id, bot_id: b.id, bot: { engine: 'custom', write: false } })
    for (const [name, role] of [
      ['乔安', 'PM'],
      ['陈栩', '开发'],
      ['许宁', '独立测试员'],
      ['林澈', '交互设计师'],
    ]) {
      await request('bot.create', {
        project_id: id,
        bot: { name, role, brief: '讨论', manager_id: bots[0].id, engine: 'custom' },
      })
    }
    return id
  })
  const snapshot = () =>
    page.evaluate((id) => window.openyak.request('team.snapshot', { project_id: id }), project_id)
  await page.reload()
  await page.locator('.tm-person button.tm-nav').filter({ hasText: '程悦' }).click()
  const composer = page.getByLabel('发给程悦', { exact: true })
  await composer.fill('PRIVATE 请现在召集全员会议')
  await composer.press('Enter')
  await button('接听').waitFor()
  const invitation = await snapshot()
  assert.equal(invitation.calls.length, 1)
  assert.equal(invitation.calls[0].status, 'ringing')
  assert.equal(invitation.calls[0].organizer_id, invitation.bots.find((b) => b.system_role === 'secretary').id)
  assert.equal(invitation.calls[0].members.length, 6)
  assert.equal(invitation.attempts.length, 0)
  assert.equal(invitation.proposals.length, 0)
  assert.equal(invitation.messages.filter((m) => m.role === 'user').length, 1)
  await button('接听').click()
  await button('打开麦克风').waitFor()
  assert.equal(await button('打开麦克风').isEnabled(), true, 'A shared room needs no selected speaker')
  assert.equal(await page.locator('.room-grid .room-tile').count(), 7)
  assert.equal(await page.locator('.room-grid [aria-pressed="true"]').count(), 0)
  if (process.env.OPENYAK_TEAM_SCREENSHOTS)
    await page.screenshot({ path: join(process.env.OPENYAK_TEAM_SCREENSHOTS, 'all-hands.png') })
  await button('聊天').click()
  await say('大家轮流说说')
  await persisted(7)
  assert.deepEqual(
    (await snapshot()).calls[0].lines.map((l) => l.text),
    ['大家轮流说说', '林岚首答', '程悦接续林岚', '乔安接续程悦', '陈栩接续乔安', '许宁接续陈栩', '林澈接续许宁'],
  )
  console.log('Secretary booked the call, then each member heard the previous reply')
  await say('开发，问问乔安有什么建议')
  await persisted(10)
  assert.deepEqual(
    (await snapshot()).calls[0].lines.slice(8).map((l) => l.text),
    ['陈栩首答', '乔安接续陈栩'],
  )
  console.log('Named discussion stayed with the two requested members')
  // The host didn't name a second respondent. The first one asks a peer.
  await say('许宁，你有什么验收意见？')
  await persisted(13)
  assert.deepEqual(
    (await snapshot()).calls[0].lines.slice(11).map((l) => l.text),
    ['乔安，你同意吗？', '乔安接续许宁'],
  )
  console.log('The tester invited the PM directly, without a second message from the host')
  await say('大家轮流等待')
  await persisted(14)
  await button('打断').click()
  await button('打断').waitFor({ state: 'hidden' })
  await say('大家轮流等待第二次')
  await persisted(15)
  await button('打断').waitFor()
  await say('乔安，只有你回答')
  await persisted(17)
  await button('挂断').click()
  await button('完成').waitFor()
  const result = await snapshot()
  assert.equal(result.calls[0].status, 'ended')
  assert.deepEqual(
    result.calls[0].lines.slice(13).map((l) => l.text),
    ['大家轮流等待', '大家轮流等待第二次', '乔安，只有你回答', '乔安首答'],
  )
  assert.equal(result.attempts.filter((a) => a.status === 'cancelled').length, 2)
  assert.equal(result.attempts.filter((a) => a.status === 'running' || a.status === 'queued').length, 0)
  assert.deepEqual(errors, [])
  console.log('Button and new-message interruption both cancelled the old round')
} catch (error) {
  console.error(errors, (await page.locator('body').innerText()).slice(-900))
  throw error
} finally {
  await desktop.close()
  await rm(dir, { recursive: true, force: true })
}
