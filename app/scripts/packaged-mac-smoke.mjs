// node app/scripts/packaged-mac-smoke.mjs /path/to/OpenYak.app
// Runs the installed app, Core, worker and bundled Codex CLI. Only the model is a fixture.
/* global window, document */
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import console from 'node:console'
import { once } from 'node:events'
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { zstdDecompressSync } from 'node:zlib'
import { _electron } from 'playwright'

assert.equal(process.platform, 'darwin', 'This test requires macOS.')
assert.ok(process.argv[2]?.endsWith('.app'), 'Pass the path to OpenYak.app.')
const source = await realpath(process.argv[2])
const run = promisify(execFile)
const root = await realpath(await mkdtemp(join(tmpdir(), 'openyak-mac-smoke-')))
const bundle = join(root, 'Test Applications', 'OpenYak.app')
const executablePath = join(bundle, 'Contents/MacOS/OpenYak')
const resources = join(bundle, 'Contents/Resources')
const appPath = join(resources, 'app')
const profile = join(root, 'data')
const env = {
  HOME: join(root, 'home'),
  CODEX_HOME: join(root, 'codex'),
  TMPDIR: join(root, 'tmp'),
  OPENYAK_DATA_DIR: profile,
  PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
  SHELL: '/bin/sh',
  LANG: 'en_US.UTF-8',
}
const project = 'Morning Restock'
const question = 'Who is leading this project?'
const callQuestion = 'What is the purpose of this call?'
const callAnswer = 'We are reviewing the delivery.'
const answer = 'Maya is leading Morning Restock. Alex tracks progress.'
let turns = 0
let modelError
const model = createServer((req, res) => {
  reply(req, res).catch(error => {
    modelError = error
    res.writeHead(400).end()
  })
})
async function reply(req, res) {
  if (req.method !== 'POST' || req.url.split('?')[0] !== '/v1/responses') {
    res.writeHead(404).end()
    return
  }
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = Buffer.concat(chunks)
  const request = JSON.parse(req.headers['content-encoding'] === 'zstd' ? zstdDecompressSync(body) : body)
  const call = JSON.stringify(request.input).includes(callQuestion)
  assert.equal(JSON.stringify(request.input).includes(question), !call, 'Private dialog and call must be separate')
  // Codex can expose team_propose directly or inside a namespace in additional_tools.
  const inline = request.input.filter(item => item.type === 'additional_tools').flatMap(item => item.tools)
  const tools = [...(request.tools ?? []), ...inline]
  assert.equal(/\bteam_propose\b/.test(JSON.stringify(tools)), !call, 'Unexpected proposal permissions')
  assert.equal(++turns, call ? 2 : 1, 'Unexpected model request')
  const item = {
    type: 'message', role: 'assistant', phase: 'final_answer', id: 'msg_local',
    content: [{ type: 'output_text', text: call ? callAnswer : JSON.stringify({ answer, next_prompt: null }) }],
  }
  const id = 'resp_local'
  const emit = (type, value) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`)
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  emit('response.created', { response: { id } })
  emit('response.output_item.added', { output_index: 0, item })
  emit('response.output_item.done', { output_index: 0, item })
  emit('response.completed', { response: { id, status: 'completed', output: [item] } })
  res.end()
}

async function checkDesktop(reopen) {
  const desktop = await _electron.launch({ executablePath, cwd: root, env, timeout: 25_000 })
  const child = desktop.process()
  const errors = []
  try {
    // Verify the new process, its isolated profile and its packaged Core before any UI actions.
    const identity = await desktop.evaluate(({ app }) => ({
      packaged: app.isPackaged, path: app.getAppPath(), data: app.getPath('userData'),
      executablePath: process.execPath, pid: process.pid,
    }))
    assert.deepEqual(identity, { packaged: true, path: appPath, data: profile, executablePath, pid: child.pid })
    const page = await desktop.firstWindow({ timeout: 15_000 })
    if (process.env.OPENYAK_BACKGROUND_TEST === '1') {
      await desktop.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0]
        win.setFocusable(false)
        win.webContents.setBackgroundThrottling(false)
        win.hide()
      })
    }
    page.setDefaultTimeout(15_000)
    page.on('pageerror', error => errors.push(error.message))
    await page.waitForURL(pathToFileURL(join(appPath, 'out/renderer/index.html')).href)
    const core = await run('/usr/bin/pgrep', ['-P', String(child.pid), '-x', 'openyak-core'])
    assert.match(core.stdout.trim(), /^\d+$/)
    const { stdout } = await run('/bin/ps', ['-ww', '-p', core.stdout.trim(), '-o', 'command='])
    assert.ok(stdout.startsWith(join(resources, 'openyak-core') + ' --data-dir ' + profile + ' '),
      'The active Core must belong to this package and test profile')

    const button = name => page.getByRole('button', { name, exact: true })
    const language = reopen ? 'zh-CN' : 'en'
    await page.waitForFunction(lang => document.documentElement.lang === lang, language)
    assert.equal(await page.evaluate(() => window.openyak.language), language)
    if (!reopen) {
      const draft = '最近店里的牛奶总是剩好多'
      const first = page.getByLabel('Your first message to Maya')
      await first.fill(draft)
      const original = await first.elementHandle()
      const checkStart = async () => {
        assert.equal(await page.locator('aside, .tm-project-select, .tm-language').count(), 0)
        assert.equal(await page.getByText('OpenYak', { exact: true }).count(), 0)
        assert.equal(await page.getByRole('button', { name: /^(English|简体中文)$/ }).count(), 0)
      }
      await checkStart()
      // Change both ways through Settings, reopening it in the translated UI.
      for (const toChinese of [true, false]) {
        const from = toChinese ? 'OpenYak settings' : 'OpenYak 设置'
        const to = toChinese ? 'OpenYak 设置' : 'OpenYak settings'
        const choice = toChinese ? '简体中文' : 'English'
        await button(from).click()
        const group = page.getByRole('dialog', { name: from })
          .getByRole('group', { name: toChinese ? 'Language' : '语言' })
        await group.getByRole('button', { name: choice, pressed: false }).click()
        const translated = page.getByRole('dialog', { name: to })
        await translated.getByRole('button', { name: choice, pressed: true }).waitFor()
        await translated.getByRole('button', { name: toChinese ? '关闭' : 'Close', exact: true }).click()
        await translated.waitFor({ state: 'hidden' })
        await checkStart()
        const composer = toChinese ? page.getByLabel('给林岚的第一条消息') : first
        assert.equal(await composer.inputValue(), draft)
        assert.ok(await composer.evaluate((node, before) => node === before, original),
          'Changing languages remounted the composer')
      }
      await first.fill('')
      await button('Create project').click()
      const form = page.getByRole('dialog', { name: 'Create project' })
      await form.getByLabel('Project name').fill(project)
      await form.getByRole('button', { name: 'Create project' }).click()
    }
    const input = page.getByLabel(reopen ? '发给Maya' : 'Message Maya')
    await input.waitFor()
    // Switching UI language must leave existing project and Bot data intact.
    await button('Alex Secretary').waitFor()
    await button('Maya Project lead').waitFor()
    const chat = page.getByRole('log', { name: reopen ? '与Maya的对话' : 'Chat with Maya' })
    assert.ok((await chat.innerText()).includes(project))
    if (!reopen) {
      await input.fill(question)
      await button('Send message').click()
    }
    const snapshot = () => page.evaluate(async expectedName => {
      const entries = await window.openyak.request('project.list', {})
      if (entries.length !== 1) throw new Error('Expected exactly one project')
      if (entries[0].name !== expectedName) throw new Error('Project name changed')
      return window.openyak.request('team.snapshot', { project_id: entries[0].id })
    }, project)
    try {
      await chat.getByText(answer, { exact: true }).waitFor({ timeout: 30_000 })
    } catch (error) {
      const failure = (await snapshot()).attempts.find(a => a.status === 'failed')
      if (failure) throw new Error(failure.error, { cause: error })
      throw error
    }
    const state = await snapshot()
    assert.deepEqual(state.bots.map(b => b.system_role).sort(), ['lead', 'secretary'])
    assert.equal(state.settings.default_bot_id, state.bots.find(b => b.system_role === 'lead').id)
    assert.equal(state.attempts.length, 1)
    assert.equal(state.attempts[0].bot_id, state.settings.default_bot_id)
    assert.equal(state.attempts[0].kind, 'dialog')
    assert.equal(state.attempts[0].status, 'done')
    assert.equal(state.attempts[0].engine, 'codex')
    if (reopen) {
      await button('快速通话').click()
      await button('聊天').click()
      await page.getByLabel('通话消息').fill(callQuestion)
      await page.locator('dialog').getByRole('button', { name: '发送', exact: true }).click()
      await page.locator('.room-chat').getByText(callAnswer, { exact: true }).waitFor()
      await button('挂断').click()
      await button('完成').click()
      const result = await snapshot()
      assert.equal(result.calls[0].status, 'ended')
      assert.equal(result.calls[0].lines.at(-1).text, callAnswer)
      assert.deepEqual(result.messages, state.messages)
    }
    const followUp = '那接下来呢？'
    if (!reopen) await input.fill(followUp)
    await button(reopen ? 'OpenYak 设置' : 'OpenYak settings').click()
    const settings = page.getByRole('dialog', { name: reopen ? 'OpenYak 设置' : 'OpenYak settings' })
    const languageGroup = settings.getByRole('group', { name: reopen ? '语言' : 'Language' })
    await languageGroup.getByRole('button', { name: reopen ? '简体中文' : 'English', pressed: true }).waitFor()
    if (!reopen) {
      await languageGroup.getByRole('button', { name: '简体中文' }).click()
      const translated = page.getByRole('dialog', { name: 'OpenYak 设置' })
      await translated.getByRole('button', { name: '简体中文', pressed: true }).waitFor()
      assert.equal(await page.evaluate(() => document.documentElement.lang), 'zh-CN')
      await translated.getByRole('button', { name: '关闭', exact: true }).click()
      await page.locator('aside').getByRole('button', { name: '日历', exact: true }).waitFor()
      const current = page.getByLabel('发给Maya')
      assert.equal(await current.inputValue(), followUp)
      assert.deepEqual((await snapshot()).messages, state.messages)
      await current.fill('')
      await page.reload()
      await current.waitFor()
      assert.equal(await page.evaluate(() => document.documentElement.lang), 'zh-CN')
    }
    assert.deepEqual(errors, [])
    return state.project_id
  } catch (error) {
    throw modelError || error
  } finally {
    await desktop.close()
    assert.equal(child.exitCode, 0, 'The packaged app did not quit cleanly')
    await assert.rejects(lstat(join(profile, 'SingletonLock')), { code: 'ENOENT' })
  }
}

try {
  // Relocate away from repo node_modules and exercise a path with spaces.
  await Promise.all([env.HOME, env.CODEX_HOME, env.TMPDIR, profile].map(dir => mkdir(dir)))
  await run('/usr/bin/ditto', [source, bundle])
  const links = await run('/usr/bin/find', [resources, '-type', 'l', '-print0'])
  for (const link of links.stdout.split('\0').filter(Boolean)) {
    assert.ok((await realpath(link)).startsWith(bundle + '/'), 'Link outside installed app: ' + link)
  }
  const manifest = JSON.parse(await readFile(join(appPath, 'package.json'), 'utf8'))
  const cli = createRequire(join(appPath, manifest.main)).resolve('@openai/codex/bin/codex.js')
  const cliManifest = JSON.parse(await readFile(join(cli, '../../package.json'), 'utf8'))
  const version = await run(executablePath, [cli, '--version'], {
    env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, cwd: root, timeout: 15_000,
  })
  assert.equal(version.stdout.trim(), 'codex-cli ' + cliManifest.version)
  model.listen(0, '127.0.0.1')
  await once(model, 'listening')
  await writeFile(join(env.CODEX_HOME, 'config.toml'), [
    'model_provider="fixture"', '[model_providers.fixture]', 'name="Local"',
    `base_url="http://127.0.0.1:${model.address().port}/v1"`,
    'wire_api="responses"', 'requires_openai_auth=false',
  ].join('\n'))
  const original = await checkDesktop(false)
  assert.ok(original)
  assert.equal(await checkDesktop(true), original)
  assert.equal(turns, 2)
  console.log(JSON.stringify({
    passed: true, version: manifest.version, codex: version.stdout.trim(), model: 'loopback',
    packagedCore: true, teamCall: true, leadDialog: true, restart: true, languages: ['en', 'zh-CN'],
  }))
} finally {
  model.close()
  model.closeAllConnections()
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
}
