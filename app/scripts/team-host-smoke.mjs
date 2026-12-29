// Built Electron + real Rust Core + a deterministic custom executable. No provider calls.
/* global window */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import console from 'node:console'
import { existsSync } from 'node:fs'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, URL } from 'node:url'
import { promisify } from 'node:util'
import { _electron } from 'playwright'

if (process.platform === 'win32') {
  console.log('This fixture uses a POSIX shebang. Windows needs a standalone test executable.')
  process.exit(0)
}
const require = createRequire(import.meta.url)
const exec = promisify(execFile)
const root = fileURLToPath(new URL('../../', import.meta.url))
const dir = await mkdtemp(join(tmpdir(), 'openyak-team-host-'))
const executable = join(dir, 'trusted-cli')
await writeFile(executable, `#!/usr/bin/env node
const input = JSON.parse(require('node:fs').readFileSync(0, 'utf8'))
if (input.version !== 1 || !input.input.length || process.env.OPENYAK_BROWSER_SECRET ||
    process.env.OPENYAK_BROWSER_HOST || process.env.OPENYAK_DESKTOP_RUNTIMES) process.exit(1)
const text = input.tools ? 'verified delivery' : 'verified reply'
console.log(JSON.stringify(input.tools ? {text,action:{action:'deliver',text,evidence:['verified fixture']}} : {text}))
`, { mode: 0o700 })
const env = {
  ...process.env,
  OPENYAK_DATA_DIR: dir,
  OPENYAK_TEAM_CLI: executable,
  OPENYAK_CORE_BIN: process.env.OPENYAK_CORE_BIN || join(root, 'core/target/release/openyak-core'),
}
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
delete env.OPENYAK_AGENT_TRANSPORT
const executablePath = require('electron')
const args = [join(root, 'app')]
const launch = () => _electron.launch({ executablePath, args, env, timeout: 20_000 })
let desktop
try {
  desktop = await launch()
  const page = await desktop.firstWindow()
  const host = () => page.evaluate(() => window.openyak.teamHost())
  const rpc = (name, params = {}) => page.evaluate(([method, params]) => window.openyak.request(method, params), [name, params])
  assert.deepEqual(await host(), { background: false, notifications: false, custom_cli: true, access: null })
  await assert.rejects(rpc('team.action', { action: 'deliver' }), /Unknown desktop request/)
  const { id: project_id } = await rpc('project.managed', { name: 'Local smoke' })
  const team = await rpc('team.template', { project_id, template: 'solo', engine: 'custom' })
  const bot_id = team.bots[0].id
  const state = await page.evaluate(access => window.openyak.setTeamHost({ background: true, access }), {
    project_id, bot_id, allow_goals: true,
  })
  const file = state.access.file
  const call = async (...cmd) => JSON.parse((await exec(process.execPath, [
    join(root, 'app/scripts/openyak-team.mjs'), '--access', file, ...cmd,
  ], { timeout: 15_000 })).stdout)
  await page.reload()
  assert.equal((await host()).access.file, file)
  await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  await delay(250)
  assert.equal(await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), false)
  await call('--id', 'q1', 'ask', 'What happened?')
  await call('--id', 'g1', 'assign', 'Prepare notes.')
  await call('--id', 'g1', 'assign', 'Prepare notes.')
  let status
  for (let i = 0; i < 30; i++) {
    await delay(350)
    status = await call('status')
    if (status.replies.some(item => item.text === 'verified reply') && status.goals[0]?.status === 'delivered') break
  }
  assert.equal(status.goals.length, 1)
  assert.equal(status.goals[0].result, 'verified delivery')
  assert.equal(status.replies.find(item => item.request_id === 'q1')?.text, 'verified reply')
  await assert.rejects(rpc('task.list', { project_id }), /Unknown desktop request/)
  assert.equal((await rpc('team.snapshot', { project_id })).attempts.length, 2)
  // A new launch of this same profile must bring the tray instance forward.
  await exec(executablePath, args, { env, timeout: 12_000 })
  await delay(350)
  assert.equal(await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), true)
  await desktop.close()
  assert.equal(existsSync(file), false)
  desktop = await launch()
  const restarted = await desktop.firstWindow()
  const restored = await restarted.evaluate(() => window.openyak.teamHost())
  assert.equal(restored.background, true)
  assert.equal(restored.access, null)
  const final = await restarted.evaluate(project_id => window.openyak.request('team.snapshot', { project_id }), project_id)
  assert.equal(final.attempts.length, 2)
  assert.equal(final.goals[0].status, 'delivered')
  console.log(JSON.stringify({ passed: true, accessRevoked: true, hiddenDelivery: true, duplicateGuard: true, restored: true }))
} finally {
  await desktop?.close()
  await rm(dir, { recursive: true, force: true })
}
