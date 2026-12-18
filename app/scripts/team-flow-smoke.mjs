// Exercise the production renderer, native worker and Rust Core. The embedded
// app-server double never contacts a provider or reads a real login.
/* global window */
import assert from 'node:assert/strict'
import console from 'node:console'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath, URL } from 'node:url'
import { _electron } from 'playwright'

if (process.platform === 'win32') process.exit(0)
const root = fileURLToPath(new URL('../../', import.meta.url))
const dir = await mkdtemp(join(tmpdir(), 'openyak-flow-'))
const cli = join(dir, 'provider.mjs')
await writeFile(cli, await readFile(join(root, 'app/test/fixtures/team-flow-cli.mjs')), { mode: 0o700 })
const env = {
  ...process.env,
  OPENYAK_DATA_DIR: dir,
  CODEX_HOME: dir,
  HOME: dir,
  OPENYAK_LANGUAGE: 'zh-CN',
  OPENYAK_CODEX_BIN: cli,
  OPENYAK_CORE_BIN: process.env.OPENYAK_CORE_BIN || join(root, 'core/target/release/openyak-core'),
}
for (const name of [
  'OPENAI_API_KEY',
  'OPENYAK_TEAM_CLI',
  'ELECTRON_RUN_AS_NODE',
  'ELECTRON_RENDERER_URL',
  'OPENYAK_AGENT_TRANSPORT',
])
  delete env[name]
const app = await _electron.launch({
  executablePath: createRequire(import.meta.url)('electron'),
  args: [join(root, 'app')],
  env,
})
const page = await app.firstWindow()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.setDefaultTimeout(12000)
const input = page.locator('.tm-compose textarea')
const stream = page.locator('.tm-streaming')
const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
const queue = (text) => page.locator('.tm-queue-item').filter({ hasText: text })
const trace = async () => (await readFile(join(dir, 'trace'), 'utf8')).trim().split('\n')
const send = async (text, key = 'Enter') => {
  await input.fill(text)
  await input.press(key)
}
const completed = (text) => page.locator('.tm-message.bot:not(.tm-streaming)').filter({ hasText: text }).waitFor()
const shot = async (name) => {
  if (process.env.OPENYAK_TEAM_SCREENSHOTS)
    await page.screenshot({ path: join(process.env.OPENYAK_TEAM_SCREENSHOTS, name + '.png'), scale: 'css' })
}

try {
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setFocusable(false)
    win.setIgnoreMouseEvents(true)
    win.setOpacity(0)
    win.webContents.setBackgroundThrottling(false)
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    win.showInactive()
  })
  await page.emulateMedia({ colorScheme: 'dark' })
  await input.waitFor()
  await page.evaluate(() => {
    window.previews = []
    window.openyak.onNotification(({ method, params }) => {
      if (method === 'team.reply') window.previews.push(params.text)
    })
  })
  await send('写一段项目例会的开场白')
  await stream.filter({ hasText: '这次例会先确认本周的交付进展，然后一起讨论验收时发现的问题。' }).waitFor()
  const updates = await page.evaluate(() => window.previews)
  assert.ok(
    updates.includes('这次例会') &&
      updates.includes('这次例会先确认本周的交付进展，然后一起讨论验收时发现的问题。'),
  )
  assert.doesNotMatch(updates.join(''), /DO_NOT_DISPLAY|PRIVATE_REASONING|answer|next_prompt|换个方案/)
  await send('撤回这条', 'Tab')
  await queue('撤回这条').waitFor()
  await button('撤回', queue('撤回这条')).click()
  await queue('撤回这条').waitFor({ state: 'hidden' })
  await page.waitForFunction(() => window.document.querySelector('.tm-compose textarea').value === '撤回这条')
  await send('再列出会后的三件事', 'Tab')
  await queue('再列出会后的三件事').waitFor()
  await shot('stream-and-queue')
  assert.deepEqual(await trace(), ['start 写一段项目例会的开场白'])
  await input.fill('改成一句话，重点说验收')
  await button('引导当前回复').waitFor()
  await shot('steering')
  await input.press('Enter')
  await completed('今天只讨论验收中发现的问题和解决办法。')
  await completed('发会议纪要，确认每项工作的负责人，约好下次验收时间。')
  await stream.waitFor({ state: 'hidden' })
  assert.deepEqual(await trace(), [
    'start 写一段项目例会的开场白',
    'steer 改成一句话，重点说验收',
    'start 再列出会后的三件事',
  ])
  const history = await page.locator('.tm-flow').innerText()
  assert.ok(history.indexOf('今天只讨论验收中发现的问题和解决办法。') < history.indexOf('再列出会后的三件事'))
  await shot('steered')
  console.log('Verified incremental private reply, hold, withdrawal and immediate steering')

  await send('继续说明')
  await stream.waitFor()
  await send('优先处理', 'Tab')
  await button('立即引导', queue('优先处理')).click()
  await completed('已按补充处理，优先处理。')
  await queue('优先处理').waitFor({ state: 'hidden' })
  assert.deepEqual((await trace()).slice(-2), ['start 继续说明', 'steer 优先处理'])

  await send('需要停止')
  await stream.waitFor()
  await button('停止回复').click()
  await stream.waitFor({ state: 'hidden' })
  await button('停止回复').waitFor({ state: 'hidden' })
  const state = await page.evaluate(async () => {
    const [project] = await window.openyak.request('project.list')
    return window.openyak.request('team.snapshot', { project_id: project.id })
  })
  assert.equal(
    state.attempts.some((a) => ['running', 'queued'].includes(a.status)),
    false,
  )
  assert.equal(
    state.messages.some((m) => m.text.includes('撤回这条')),
    false,
  )
  assert.equal(state.messages.filter((m) => m.text === '优先处理').length, 1)
  assert.doesNotMatch(
    state.messages.map((m) => m.text).join(''),
    /DO_NOT_DISPLAY|PRIVATE_REASONING|next_prompt|这次例会先确认本周的交付进展/,
  )
  // Reproduce a queue row disappearing without pointerout, focusout or
  // the chat scroll event which can otherwise mask a stale tooltip.
  const owner = await page.evaluateHandle(() => {
    const row = window.document.createElement('div')
    row.style.cssText = 'position:fixed;top:60px;left:60px'
    const control = window.document.createElement('button')
    control.textContent = '×'
    control.title = '撤回'
    row.append(control)
    window.document.body.append(row)
    control.dispatchEvent(new window.PointerEvent('pointerover', { bubbles: true }))
    return row
  })
  const tooltip = page.locator('.button-tooltip.is-ready').filter({ hasText: '撤回' })
  await tooltip.waitFor()
  await owner.evaluate((row) => row.firstChild.setAttribute('data-tooltip-ignore', 'true'))
  await tooltip.waitFor({ state: 'detached', timeout: 1500 })
  await owner.evaluate((row) => {
    row.firstChild.removeAttribute('data-tooltip-ignore')
    row.firstChild.dispatchEvent(new window.PointerEvent('pointerover', { bubbles: true }))
  })
  await tooltip.waitFor()
  await owner.evaluate((row) => row.remove())
  await tooltip.waitFor({ state: 'detached', timeout: 1500 })
  await owner.dispose()
  console.log('Verified tooltip dismissal on owner opt-out and removal')
  assert.deepEqual(errors, [])
  console.log('Verified queued steering, stop and committed history')
} catch (e) {
  console.error(errors, await trace().catch(() => []), await page.locator('body').innerText())
  throw e
} finally {
  await app.close()
  await rm(dir, { recursive: true, force: true })
}
