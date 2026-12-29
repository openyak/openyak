// Built Electron + real Rust Core + a deterministic custom executable. No provider calls.
// A long chat stays readable, and the app survives a Core crash and a broken message.
/* global window, document */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import console from 'node:console'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, URL } from 'node:url'
import { _electron } from 'playwright'

if (process.platform === 'win32') process.exit(0)
const root = fileURLToPath(new URL('../../', import.meta.url))
const dir = await mkdtemp(join(tmpdir(), 'openyak-recovery-'))
const executable = join(dir, 'trusted-cli')
await writeFile(executable, `#!/usr/bin/env node
console.log(JSON.stringify({ text: 'reply after recovery' }))
`, { mode: 0o700 })
const env = {
  ...process.env,
  OPENYAK_DATA_DIR: dir,
  OPENYAK_LANGUAGE: 'en',
  OPENYAK_TEAM_CLI: executable,
  OPENYAK_CORE_BIN: process.env.OPENYAK_CORE_BIN || join(root, 'core/target/release/openyak-core'),
}
for (const name of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'OPENYAK_AGENT_TRANSPORT']) delete env[name]
const launch = () => _electron.launch({
  executablePath: createRequire(import.meta.url)('electron'), args: [join(root, 'app')], env, timeout: 30_000,
})
const until = async (check, what) => {
  for (let i = 0; i < 100; i++) {
    const value = await check()
    if (value) return value
    await delay(200)
  }
  throw new Error('Timed out: ' + what)
}
const core = desktop => {
  try {
    return Number(execFileSync('pgrep', ['-P', String(desktop.process().pid), '-f', 'openyak-core'], { encoding: 'utf8' }).trim().split('\n')[0])
  } catch { return 0 }
}
let desktop
try {
  desktop = await launch()
  let page = await desktop.firstWindow()
  let rpc = (name, params = {}) => page.evaluate(([method, params]) => window.openyak.request(method, params), [name, params])
  const { id: project_id } = await rpc('project.managed', { name: 'Long project' })
  const { bots: [bot] } = await rpc('team.template', { project_id, template: 'solo', engine: 'custom' })
  await desktop.close()

  // A chat from an earlier version, saved whole in the live state.
  const total = 500
  const db = new DatabaseSync(execFileSync('find', [dir, '-name', '*.db', '-maxdepth', '2'], { encoding: 'utf8' })
    .trim().split('\n').find(file => !file.includes('before-')))
  const team = JSON.parse(db.prepare('SELECT body FROM team_state WHERE project_id=?').get(project_id).body)
  team.messages = Array.from({ length: total }, (_, i) => ({
    id: 'old-' + i, bot_id: bot.id, goal_id: null, role: i % 2 ? 'bot' : 'user', text: `Message number ${i}`,
    created_at: new Date(1_760_000_000_000 + i * 60_000).toISOString(), client_id: i % 2 ? '' : 'old-client-' + i,
  }))
  db.prepare('UPDATE team_state SET body=? WHERE project_id=?').run(JSON.stringify(team), project_id)
  db.close()

  desktop = await launch()
  page = await desktop.firstWindow()
  page.setDefaultTimeout(20_000)
  rpc = (name, params = {}) => page.evaluate(([method, params]) => window.openyak.request(method, params), [name, params])
  const compose = page.locator('.tm-compose textarea')
  await compose.waitFor()
  const send = async text => { await compose.fill(text); await compose.press('Enter') }
  const replies = page.locator('.tm-message.bot:not(.tm-streaming)').filter({ hasText: 'reply after recovery' })
  await send('First new message')
  await replies.first().waitFor()
  const trimmed = await rpc('team.snapshot', { project_id })
  assert.ok(trimmed.messages.length < 200, 'the live state stays small')
  assert.ok(trimmed.archived[bot.id] > 300)

  // Reading back keeps the place on screen and reaches the first message.
  const shown = text => page.getByText(text, { exact: true })
  const older = page.locator('.tm-older')
  await older.scrollIntoViewIfNeeded()
  const anchorText = await page.locator('.tm-message').first().innerText()
  const count = () => page.locator('.tm-message').count()
  const before = await count()
  await older.click().catch(() => {}) // Scrolling near the top may already load it.
  await until(async () => await count() > before, 'an older page')
  assert.ok(anchorText.length > 0)
  for (let i = 0; i < 12 && !await shown('Message number 0').count(); i++) {
    const n = await count()
    await page.locator('.tm-message').first().scrollIntoViewIfNeeded()
    await older.click({ timeout: 2000 }).catch(() => {})
    await until(async () => await count() > n || await shown('Message number 0').count(), 'the next older page')
  }
  const texts = await page.locator('.tm-message').evaluateAll(items => items.map(item => /Message number (\d+)/.exec(item.textContent)?.[1]).filter(Boolean).map(Number))
  assert.deepEqual(texts, Array.from({ length: total }, (_, i) => i), 'every message once and in order')
  await older.waitFor({ state: 'detached' })

  // Kill Core. The window stays open, says so, and works again by itself.
  const draft = 'Draft that must survive'
  await compose.fill(draft)
  const first = core(desktop)
  assert.ok(first)
  process.kill(first, 'SIGKILL')
  await page.getByText('Reconnecting to the local service').waitFor()
  if (process.env.OPENYAK_TEAM_SCREENSHOTS)
    await page.screenshot({ path: join(process.env.OPENYAK_TEAM_SCREENSHOTS, 'recovery.png') })
  await until(async () => (await page.evaluate(() => window.openyak.coreState())).status === 'running', 'restart')
  assert.notEqual(core(desktop), first)
  await page.getByText('Reconnecting to the local service').waitFor({ state: 'detached' })
  assert.equal(await compose.inputValue(), draft)
  const had = await replies.count()
  await send('Second new message')
  await until(async () => await replies.count() > had, 'a reply after the restart')

  // One message that cannot be drawn does not take the window with it.
  await desktop.evaluate(({ ipcMain }) => {
    const handlers = ipcMain._invokeHandlers
    const request = handlers.get('core:request')
    handlers.set('core:request', async (event, ...args) => {
      const result = await request(event, ...args)
      const value = result?.result ?? result
      if (args[0] === 'team.snapshot' && value?.messages?.length) value.messages.at(-2).text = { broken: true }
      return result
    })
  })
  await page.reload()
  await compose.waitFor()
  assert.ok(await count() > 50)
  await shown('First new message').waitFor()
  await shown('[object Object]').waitFor()
  assert.equal(await compose.isEnabled(), true)

  const log = join(dir, 'logs/openyak.log')
  await until(() => existsSync(log), 'the log file')
  const text = await readFile(log, 'utf8')
  assert.match(text, /\[main\]|main/)
  assert.match(text, /renderer/)
  assert.doesNotMatch(text, /First new message/)

  await rpc('project.delete', { project_id })
  assert.equal(execFileSync('find', [dir, '-name', '*' + project_id + '*'], { encoding: 'utf8' }).trim(), '')
  assert.equal(await page.evaluate(() => document.body.innerText.length > 0), true)
  console.log(JSON.stringify({ passed: true, archived: true, paging: true, restarted: true, contained: true, deleted: true }))
} catch (error) {
  const page = desktop?.windows()[0]
  if (page) await page.screenshot({ path: join(tmpdir(), 'openyak-recovery-failure.png') }).catch(() => {})
  if (existsSync(join(dir, 'logs/openyak.log'))) console.error((await readFile(join(dir, 'logs/openyak.log'), 'utf8')).slice(-3000))
  throw error
} finally {
  await desktop?.close().catch(() => {})
  await rm(dir, { recursive: true, force: true })
}
