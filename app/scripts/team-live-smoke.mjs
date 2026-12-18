// Isolated real desktop, Core, worker and read-only fixture. Never opens a physical microphone.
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

const liveMembers = process.argv.includes('--live-members')
const packaged = process.env.OPENYAK_TEST_APP
if (packaged) assert.ok(liveMembers, 'The packaged app requires --live-members')
if (liveMembers) assert.ok(process.env.OPENYAK_TEST_PCM, 'Use a synthetic recording for the live test')
const root = fileURLToPath(new URL('../../', import.meta.url))
const dir = await mkdtemp(join(tmpdir(), 'openyak-live-'))
const cli = join(dir, 'member')
await writeFile(
  cli,
  `#!/usr/bin/env node
const input = JSON.parse(require('node:fs').readFileSync(0,'utf8'))
if (input.tools || input.write) process.exit(1)
const prompt = input.input[0].text
const data = JSON.parse(prompt.split('\\n').at(-1))
if (data.bot.role !== 'CTO' && prompt.includes('PRIVATE')) process.exit(2)
const text = data.local_now ? JSON.stringify({topic:'复核',time:'2099-12-12T10:00',repeat:'once',members:['乔安','陈栩']}) : data.draft ? '核对完成' : prompt.includes('整理纪要') ? '会议结论' :
  prompt.includes('举手') ? '有双机风险' : data.bot.role+'已答复'
console.log(JSON.stringify({text}))
`,
  { mode: 0o700 },
)
const env = {
  ...process.env,
  OPENYAK_LANGUAGE: 'zh-CN',
  OPENYAK_DATA_DIR: dir,
  OPENYAK_TEAM_CLI: cli,
  OPENYAK_CORE_BIN: join(root, 'core/target/release/openyak-core'),
}
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
delete env.OPENYAK_AGENT_TRANSPORT
if (packaged) {
  delete env.OPENYAK_CORE_BIN
  delete env.OPENYAK_CODEX_BIN
  delete env.OPENYAK_TEAM_CLI
}
const desktop = await _electron.launch({
  executablePath: packaged || createRequire(import.meta.url)('electron'),
  args: packaged ? [] : [join(root, 'app')],
  env,
})
const page = await desktop.firstWindow()
page.setDefaultTimeout(9000)
const errors = []
page.on('pageerror', (err) => errors.push(err.message))
const button = (name) => page.getByRole('button', { name, exact: true })
const visible = (text) => page.getByText(text, { exact: true }).waitFor()
// A streaming caption can also be in the stage and side panel. Wait for
// the numbered, persisted message before acting on the reply.
const savedReply = (text) =>
  page
    .locator('.room-chat .live-line')
    .filter({ has: page.locator('b').filter({ hasText: /^\d+ ·/ }) })
    .getByText(text, { exact: true })
    .waitFor()
const say = async (text) => {
  if (!(await page.getByLabel('通话消息').isVisible())) await button('聊天').click()
  await page.getByLabel('通话消息').fill(text)
  await page.locator('dialog').getByRole('button', { name: '发送', exact: true }).click()
}
try {
  await desktop.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setFocusable(false)
    win.webContents.setAudioMuted(true)
    win.webContents.setBackgroundThrottling(false)
    win.setOpacity(0)
    win.showInactive()
  })
  const project_id = await page.evaluate(
    async (engine) => {
      const { request } = window.openyak
      const { id } = await request('project.managed', { name: 'Live test' })
      await request('team.template', { project_id: id, engine, template: 'engineering' })
      return id
    },
    liveMembers ? 'codex' : 'custom',
  )
  await page.reload()
  await button('快速通话').click()
  await button('打开麦克风').waitFor()
  assert.equal(await page.locator('.room-tools button').count(), 5)
  await button('更多').click()
  await button('发言人视图').click()
  await page.locator('.room-focus').waitFor()
  await button('画廊视图').click()
  await button('隐藏字幕').click()
  await button('显示字幕').click()
  await page.keyboard.press('Escape')
  await page.locator('.room-dock').waitFor({ state: 'hidden' })
  console.log('Connected')
  async function invite() {
    await button('参会人 (2)').click()
    await button('邀请成员').click()
    await page.locator('.live-picker input').first().check()
    await page.locator('.live-picker input').nth(1).check()
    await button('加入通话').click()
    await button('参会人 (4)').waitFor()
  }
  if (liveMembers) await invite()
  if (process.env.OPENYAK_TEST_PCM) {
    const { readFile } = await import('node:fs/promises')
    const pcm = await readFile(process.env.OPENYAK_TEST_PCM)
    await page.evaluate((bytes) => {
      const w = window
      const ctx = new w.AudioContext({ sampleRate: 16000 })
      const source = ctx.createBufferSource()
      const dest = ctx.createMediaStreamDestination()
      const samples = new w.Int16Array(new w.Uint8Array(bytes).buffer)
      const buffer = ctx.createBuffer(1, samples.length, 16000)
      buffer.copyToChannel(
        w.Float32Array.from(samples, (v) => v / 32768),
        0,
      )
      source.buffer = buffer
      source.connect(dest)
      const clock = ctx.createConstantSource()
      clock.offset.value = 0.0001
      clock.connect(dest)
      clock.start()
      w.navigator.mediaDevices.getUserMedia = async () => dest.stream
      const end = samples.findLastIndex((v) => Math.abs(v) > 164)
      w.startRecordingFixture = () => {
        w.questionEnd = ctx.currentTime + 1.2 + (end + 1) / 16000
        source.start(ctx.currentTime + 1.2)
      }
      w.captureTrack = dest.stream.getAudioTracks()[0]
      w.openyak.onLive((e) => {
        if (e.type === 'transcript' && e.done) {
          if (e.role === 'assistant') w.spoken = e.text
          else w.lastInput = e.text
        }
      })
      const connect = w.GainNode.prototype.connect
      w.GainNode.prototype.connect = function (node) {
        if (node === this.context.destination) {
          const meter = this.context.createAnalyser()
          connect.call(this, meter)
          const samples = new w.Float32Array(2048)
          const timer = w.setInterval(() => {
            meter.getFloatTimeDomainData(samples)
            const first = samples.findIndex((v) => Math.abs(v) > 0.002)
            if (first >= 0) {
              w.latency = Math.round(
                1000 * (ctx.currentTime - w.questionEnd - (samples.length - first) / meter.context.sampleRate),
              )
              w.played = true
              w.clearInterval(timer)
            }
          }, 20)
        }
        return connect.call(this, node)
      }
    }, Array.from(pcm))
    if (!liveMembers) {
      await button('更多').click()
      await page.getByLabel('语音自动发送').uncheck()
      await button('关闭侧栏').click()
    }
    await button('打开麦克风').click()
    await button('静音').waitFor({ timeout: 30000 })
    await page.evaluate(() => window.startRecordingFixture())
    if (liveMembers) {
      await page.waitForFunction(() => window.played, null, { timeout: 30000 })
      console.log('Approximate speech end to first audible reply (ms)', await page.evaluate(() => window.latency))
      await page.locator('.room-tile.is-talking').filter({ hasText: '陈栩' }).first().waitFor()
      await page.waitForTimeout(900)
      await button('打断').click()
      await button('打断').waitFor({ state: 'hidden' })
      await page
        .locator('.room-chat .live-line b')
        .filter({ hasText: '2 ·' })
        .waitFor({ state: 'attached', timeout: 60000 })
      const lines = await page.evaluate(
        async (id) => (await window.openyak.request('team.snapshot', { project_id: id })).calls[0].lines,
        project_id,
      )
      assert.equal(lines.length, 2)
      assert.match(lines[0].text, /^开发/)
      assert.equal(lines[1].name, '陈栩')
      assert.ok(lines[1].text.length)
      assert.ok(lines[0].voice_id)
      assert.equal(lines[0].voice_id, lines[1].voice_id)
      assert.equal(lines[1].interrupted, true)
      console.log('Codex developer answered the voice question')
      await button('挂断').click()
      await page.waitForFunction(() => window.captureTrack.readyState === 'ended')
      assert.deepEqual(errors, [])
      console.log('Codex Live hands-free routing, audio, interrupt and hangup passed')
    } else {
      await page.waitForFunction(
        () => /开发|周五|发布/.test(window.document.querySelector('.live-compose input').value),
        null,
        { timeout: 24000 },
      )
      console.log('Codex Live transcription passed')
    }
  }
  if (!liveMembers) {
    await say('PRIVATE')
    await savedReply('CTO已答复')
    if (process.env.OPENYAK_TEST_PCM) {
      await page.waitForFunction(() => window.played && window.spoken?.includes('已答复'), null, {
        timeout: 20000,
      })
      console.log('Codex Live audio and answer transcript passed with app audio muted')
      await button('静音').click()
      assert.equal(await page.evaluate(() => window.captureTrack.enabled), false)
      await button('解除静音').click()
      assert.equal(await page.evaluate(() => window.captureTrack.enabled), true)
      await button('更多').click()
      await button('断开 Live').click()
      await page.waitForFunction(() => window.captureTrack.readyState === 'ended')
      await button('关闭朗读').click()
    }
    await invite()
    await button('更多').click()
    await page.locator('.live-observer select').selectOption({ label: '乔安 · PM' })
    await say('开发，双机联网安全吗？')
    await savedReply('开发已答复')

    await page.getByText(/乔安.*举手.*有双机风险/).waitFor()
    await button('更多').click()
    await button('拟定预约 · 陈栩').click()
    await say('明早十点叫上 PM 和开发')
    await button('核对预约').click()
    assert.equal(await page.getByLabel('议题').inputValue(), '复核')
    await button('确认预约 · 2').click()
    await visible('复核')
    await page.locator('dialog').getByRole('button', { name: '关闭', exact: true }).click()
    await button('返回通话').click()
    await button('挂断').click()
    console.log('Call ended')
    await button('整理纪要').click()
    await page.locator('.live-line p').filter({ hasText: '会议结论' }).waitFor()
    await button('私下核对').click()
    await visible('核对完成')
    await page.getByLabel('定稿 · 由你确认').fill('周五只验收')
    await button('确认纪要').click()
    await visible('已确认纪要')
    await button('完成').click()
    await button('日历').click()
    await button('新建会议').click()
    await page.getByLabel('议题').fill('复会')
    await page.locator('input[type=datetime-local]').fill(
      await page.evaluate(() => {
        const d = new Date(Date.now() + 3600000)
        return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
      }),
    )
    await button('确认预约 · 1').click()
    await page.locator('dialog').getByText('复会', { exact: true }).waitFor()
    await page.reload()
    await button('快速通话').waitFor()
    const snapshot = await page.evaluate(
      (project_id) => window.openyak.request('team.snapshot', { project_id }),
      project_id,
    )
    assert.equal(snapshot.calls[0].confirmed, true)
    assert.equal(snapshot.calls[0].minutes.text, '周五只验收')
    assert.equal(snapshot.calls[1].status, 'scheduled')
    assert.equal(snapshot.calls[2].status, 'scheduled')
    assert.equal(snapshot.messages.length, 0)
    await page.evaluate(
      ({ project_id, member }) =>
        window.openyak.request('team.call', {
          project_id,
          op: 'start',
          call_id: 'ring',
          topic: '测试来电',
          at: new Date(Date.now() + 1200).toISOString(),
          members: [member],
        }),
      { project_id, member: snapshot.bots[0].id },
    )
    await button('接听').click()
    await button('挂断').click()
    assert.deepEqual(errors, [])
    console.log('Team Live smoke passed')
  }
} catch (e) {
  if (process.env.OPENYAK_TEST_PCM)
    console.error(
      await page.evaluate(() => [
        window.lastInput,
        window.spoken,
        !!window.played,
        window.document.querySelector('.live-compose input')?.value,
      ]),
    )
  console.error(errors, await page.locator('body').innerText())
  throw e
} finally {
  await desktop.close()
  await rm(dir, { recursive: true, force: true })
}
