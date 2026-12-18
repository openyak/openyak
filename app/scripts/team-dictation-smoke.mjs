// Run after building the desktop and Core. Real renderer, Web Audio, WebRTC
// loopback and IPC. Only the microphone, remote peer and Codex CLI are fixtures.
/* global window, document */
import assert from 'node:assert/strict'
import console from 'node:console'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath, URL } from 'node:url'
import { _electron } from 'playwright'

if (process.platform === 'win32') process.exit(0) // POSIX fixture executable
const root = fileURLToPath(new URL('../../', import.meta.url))
const dir = await realpath(await mkdtemp(join(tmpdir(), 'oy-dictation-')))
const cli = join(dir, 'codex.mjs')
const partial = '只能坐地铁'
const fixture = await readFile(join(root, 'app/test/fixtures/team-codex-cli.mjs'), 'utf8')
// Hold the correction until the test has observed the transcribing controls.
const live = `
  if (method === 'thread/realtime/stop') { send({ id, result: {} }); continue }
  if (method === 'thread/realtime/start') {
    assert.equal(params.transport.type, 'webrtc')
    assert.match(params.transport.sdp, /m=audio/)
    assert.match(params.prompt, /Only transcribe/)
    const { readFileSync } = await import('node:fs')
    const final = marker('done-' + readFileSync(marker('take'), 'utf8'))
    send({ id, result: {} })
    send({ method: 'thread/realtime/sdp', params: { threadId, sdp: 'loopback' } })
    send({ method: 'thread/realtime/transcript/delta', params: { threadId, role: 'user', delta: '${partial}' } })
    const poll = setInterval(() => {
      if (!existsSync(final)) return
      const text = readFileSync(final, 'utf8')
      if (!text) return
      clearInterval(poll)
      if (text === 'boundary' || text === 'stale') {
        const item = { type:'handoff_request', input_transcript:'${partial}', active_transcript:[{role:'user',text:'${partial}'}] }
        send({ method:'thread/realtime/itemAdded', params:{threadId,item} })
        if (text === 'stale') send({method:'thread/realtime/transcript/delta',params:{threadId,role:'user',delta:'吗'}})
        return
      }
      send({ method: 'thread/realtime/transcript/done', params: { threadId, role: 'user', text } })
    }, 25)
    poll.unref()
    continue
  }
`

function installLoopback() {
  const w = window
  const ctx = new w.AudioContext()
  const tone = ctx.createOscillator()
  const gain = ctx.createGain()
  gain.gain.value = 0
  tone.connect(gain)
  tone.start()
  w.pulse = () => {
    gain.gain.setValueAtTime(0.35, ctx.currentTime)
    gain.gain.linearRampToValueAtTime(0, ctx.currentTime + 0.65)
  }
  w.navigator.mediaDevices.getUserMedia = async () => {
    await ctx.resume()
    gain.gain.cancelScheduledValues(0)
    gain.gain.value = 0
    gain.disconnect()
    const output = ctx.createMediaStreamDestination()
    gain.connect(output)
    w.track = output.stream.getAudioTracks()[0]
    return output.stream
  }
  const Peer = w.RTCPeerConnection
  async function gathered(pc) {
    if (pc.iceGatheringState !== 'complete') {
      await new Promise((resolve) => {
        pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') resolve() }
      })
    }
    return pc.localDescription
  }
  // Answer the actual offer in this renderer. No STUN/TURN or network service.
  w.RTCPeerConnection = class extends Peer {
    peer = new Peer()
    createDataChannel(label) {
      w.channel = super.createDataChannel(label)
      return w.channel
    }
    async setRemoteDescription(answer) {
      if (answer.sdp !== 'loopback') throw Error('Unexpected remote endpoint')
      await this.peer.setRemoteDescription(await gathered(this))
      await this.peer.setLocalDescription(await this.peer.createAnswer())
      await super.setRemoteDescription(await gathered(this.peer))
    }
    close() {
      super.close()
      this.peer.close()
    }
  }
}

let desktop
try {
  const anchor = "  if (id === 'stage')"
  assert.ok(fixture.includes(anchor))
  await writeFile(cli, fixture.replace(anchor, live + anchor), { mode: 0o700 })
  await writeFile(join(dir, 'guided-flow'), '')
  const env = { ...process.env }
  for (const k of Object.keys(env)) if (/^(OPENYAK_|OPENAI_|ELECTRON_)/.test(k)) delete env[k]
  desktop = await _electron.launch({
    executablePath: createRequire(import.meta.url)('electron'),
    args: [join(root, 'app'), '--use-fake-device-for-media-stream'],
    env: {
      ...env, HOME: dir, CODEX_HOME: dir, OPENYAK_DATA_DIR: dir, OPENYAK_LANGUAGE: 'zh-CN',
      OPENYAK_CODEX_BIN: cli, OPENYAK_CORE_BIN: join(root, 'core/target/release/openyak-core'),
    },
  })
  const page = await desktop.firstWindow()
  assert.equal(await desktop.evaluate(({ app }) => app.getPath('userData')), dir)
  await desktop.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setFocusable(false)
    win.setIgnoreMouseEvents(true)
    win.setOpacity(0)
    win.webContents.setBackgroundThrottling(false)
    win.webContents.setAudioMuted(true)
    win.showInactive()
  })
  const errors = []
  page.on('pageerror', (error) => errors.push(error))
  page.setDefaultTimeout(12_000)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const mic = button('使用 Codex Live 语音输入')
  const box = page.locator('.tm-compose textarea')
  const wave = page.locator('.tm-dictating canvas')
  const transcribing = button('取消转写')
  await box.waitFor()
  await page.evaluate(installLoopback)
  let take = 0
  async function start(shortcut = false) {
    await writeFile(join(dir, 'take'), String(++take))
    if (shortcut) await box.press(process.platform === 'darwin' ? 'Meta+Shift+d' : 'Control+Shift+d')
    else await mic.click()
    await wave.waitFor()
    await page.waitForFunction(() => window.channel?.readyState === 'open')
    await button('显示实时转写').waitFor()
  }
  async function expectDraft(text) {
    await mic.waitFor()
    assert.equal(await box.inputValue(), text)
    assert.equal(await page.evaluate(() => window.track.readyState), 'ended')
  }
  async function finish(text) {
    await transcribing.waitFor()
    assert.equal(await page.evaluate(() => window.track.readyState), 'ended')
    await writeFile(join(dir, 'done-' + take), text)
  }
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' })
  const initialY = (await mic.boundingBox()).y
  await start()
  await box.waitFor({ state: 'hidden' })
  await page.waitForFunction(y => Math.abs(document.querySelector('.tm-voice-stop').getBoundingClientRect().y - y) < 1, initialY)
  // A live tone must raise the waveform above the idle line.
  await page.evaluate(() => {
    window.heightOfWave = () => {
      const c = document.querySelector('.tm-dictating canvas')
      const pixels = new Uint32Array(c.getContext('2d').getImageData(0, 0, c.width, c.height).data.buffer)
      return (pixels.findLastIndex((x) => x !== pixels[0]) - pixels.findIndex((x) => x !== pixels[0])) / c.width
    }
  })
  const quiet = await page.evaluate(() => window.heightOfWave())
  await page.evaluate(() => window.pulse())
  await page.waitForFunction((base) => window.heightOfWave() > base + 2, quiet)
  await button('显示实时转写').click()
  await button('隐藏实时转写').waitFor()
  await box.waitFor()
  await page.waitForFunction((value) => document.querySelector('.tm-compose textarea').value === value, partial)
  await button('隐藏实时转写').click()
  await box.waitFor({ state: 'hidden' })
  await button('取消语音输入').click()
  await expectDraft('')

  await start()
  await button('转写并发送').click()
  await page.keyboard.press('Escape')
  await page.getByText('正在转写…', { exact: true }).waitFor()
  await finish('boundary')
  await expectDraft(partial)
  await box.fill('周末')
  await start()
  await page.evaluate(() => document.querySelector('.tm-start-settings').focus())
  await finish('去哪里')
  await expectDraft('周末去哪里')
  assert.ok(await page.evaluate(() => document.activeElement.classList.contains('tm-start-settings')))
  // Once another delta arrives the old acknowledgement no longer covers
  // the utterance. Silence cannot turn that stale preview into a send.
  await box.fill('')
  await start()
  await writeFile(join(dir, 'done-' + take), 'stale')
  await button('显示实时转写').click()
  await page.waitForFunction(value => document.querySelector('.tm-compose textarea').value === value, partial + '吗')
  await button('转写并发送').click()
  await expectDraft(partial + '吗')
  await page.locator('.tm-voice-notice').waitFor()
  await box.fill('周末出门')
  await page.locator('.tm-voice-notice').waitFor({state:'hidden'})
  await start(true)
  await page.keyboard.press('Escape')
  await finish('只能坐公交，预算80元。')
  const request = '周末出门只能坐公交，预算80元。'
  await expectDraft(request)
  await button('发送消息').click()
  await page.getByText('可以做一份半日游清单。', { exact: true }).waitFor()

  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await box.fill('返程')
  await start()
  await button('转写并发送').click()
  await transcribing.click()
  await expectDraft('返程')
  await start()
  await button('停止并编辑').click()
  await finish('怎么走')
  await expectDraft('返程怎么走')
  await start()
  await button('转写并发送').click()
  await finish('比较快？')
  await page.getByText('返程也可以乘公交。', { exact: true }).waitFor()
  await expectDraft('')
  assert.deepEqual(await page.locator('.tm-message.user .tm-text').allTextContents(), [request, '返程怎么走比较快？'])
  assert.deepEqual(errors, [])
  console.log('Passed dictation waveform, preview, shortcut, Escape, cancel, edit and send (local WebRTC + fixture CLI)')
} finally {
  await desktop?.close()
  await rm(dir, { recursive: true, force: true })
}
