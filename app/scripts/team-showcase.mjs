// Reproduce README screenshots with the production renderer and isolated, fictional project data.
/* global window */
import assert from 'node:assert/strict'
import console from 'node:console'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath, URL } from 'node:url'
import { _electron } from 'playwright'

assert.notEqual(process.platform, 'win32', 'The local fixture requires a POSIX shebang.')
const root = fileURLToPath(new URL('../../', import.meta.url))
const packaged = process.argv[2] === '--packaged'
const english = !process.argv.includes('--zh')
const args = process.argv.slice(packaged ? 3 : 2).filter(arg => arg !== '--zh')
const t = (en, zh) => english ? en : zh
const output = args[0] ? resolve(args[0]) : join(root, 'docs/images', english ? 'en' : '')
const bundle = join(root, 'app/release/mac-arm64/OpenYak.app/Contents')
const appRoot = packaged ? join(bundle, 'Resources/app') : join(root, 'app')
const dir = await realpath(await mkdtemp(join(tmpdir(), 'openyak-showcase-')))
const cli = join(dir, 'local-codex.mjs')
const env = {
  HOME: dir, CODEX_HOME: join(dir, 'codex'), OPENYAK_DATA_DIR: dir, OPENYAK_CODEX_BIN: cli,
  SHELL: '/bin/sh', PATH: process.env.PATH, LANG: 'en_US.UTF-8',
}
if (!packaged) env.OPENYAK_CORE_BIN = join(root, 'core/target/release/openyak-core')

let desktop, page
const shots = []
const errors = []
const button = name => page.getByRole('button', { name, exact: true })
const team = () => page.evaluate(async () => {
  const project_id = window.document.querySelector('.tm-project-select select').value
  return window.openyak.request('team.snapshot', { project_id })
})
async function send(message) {
  const field = page.getByLabel(t('Message Maya', '发给林岚'))
  await field.fill(message)
  await field.press('Enter')
}

// Exercise both delivered files through OpenYak's own offline preview window.
async function checkCalculator(index, store) {
  const [preview] = await Promise.all([
    desktop.waitForEvent('window', { timeout: 12_000 }),
    button(t('Preview index.html', '预览 index.html')).nth(index).click(),
  ])
  preview.setDefaultTimeout(10_000)
  await preview.waitForURL(url => url.protocol === 'openyak-delivery:')
  await preview.getByRole('heading', { name: store, exact: true }).waitFor()
  assert.equal(await preview.title(), store + t(' · Morning restock', ' · 晨间补货'))
  const stock = preview.getByLabel(t('Bottles in stock', '现有库存（瓶）'))
  const result = preview.locator('output')
  assert.equal(await result.innerText(), t('Short 15 · Order 3 cases · 25 bottles after delivery', '缺 15 瓶，买 3 箱，到货后共 25 瓶'))
  await stock.fill('22')
  assert.equal(await result.innerText(), t('Short 0 · Order 0 cases · 22 bottles after delivery', '缺 0 瓶，买 0 箱，到货后共 22 瓶'))
  await stock.fill('21')
  assert.equal(await result.innerText(), t('Short 1 · Order 1 case · 27 bottles after delivery', '缺 1 瓶，买 1 箱，到货后共 27 瓶'))
  await stock.fill('')
  assert.equal(await result.innerText(), t('Check your inputs', '请检查输入'))
  await preview.close()
}

async function capture(name, colorScheme, width, height) {
  await desktop.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height])
  await page.emulateMedia({ colorScheme })
  await page.waitForFunction(([w, h, dark]) => window.innerWidth === w && window.innerHeight === h &&
    window.matchMedia('(prefers-color-scheme: dark)').matches === dark, [width, height, colorScheme === 'dark'])
  await page.evaluate(() => window.document.fonts.ready)
  if (await page.getByRole('log').count()) {
    await page.mouse.move(width / 2, height / 2)
    await page.mouse.wheel(0, 5000)
    await page.waitForFunction(() => {
      const log = window.document.querySelector('.tm-transcript')
      return log.scrollHeight - log.clientHeight - log.scrollTop <= 1
    })
  }
  await page.mouse.move(6, 6)
  assert.doesNotMatch(await page.locator('body').innerText(), /\/(Users|private|var)\//)
  if (english) assert.doesNotMatch(await page.locator('body').innerText(), /\p{Script=Han}/u)
  const shot = join(dir, name + '.png')
  const png = await page.screenshot({ path: shot, animations: 'disabled', scale: 'device' })
  console.log(name, png.readUInt32BE(16), png.readUInt32BE(20))
  shots.push(name)
}

try {
  await writeFile(join(dir, 'language'), t('en', 'zh-CN'))
  await writeFile(cli, await readFile(join(root, 'app/test/fixtures/team-showcase-cli.mjs')), { mode: 0o700 })
  desktop = await _electron.launch({
    executablePath: packaged ? join(bundle, 'MacOS/OpenYak') : createRequire(import.meta.url)('electron'),
    args: packaged ? [] : [appRoot], env,
    timeout: 20_000,
  })
  const actual = await desktop.evaluate(({ app }) => ({
    dir: app.getPath('userData'), pid: process.pid, packaged: app.isPackaged, path: app.getAppPath(),
  }))
  assert.equal(actual.packaged, packaged)
  assert.equal(await realpath(actual.path), await realpath(appRoot))
  assert.equal(await realpath(actual.dir), dir)
  assert.equal(actual.pid, desktop.process().pid)
  page = await desktop.firstWindow()
  page.setDefaultTimeout(12_000)
  page.on('pageerror', error => errors.push(error.message))
  await page.waitForURL(url => url.protocol === 'file:' && fileURLToPath(url) === join(appRoot, 'out/renderer/index.html'))
  await button(t('Create project', '创建项目')).click()
  await page.getByLabel(t('Project name', '项目名称')).fill(t('Corner Coffee', '巷口咖啡 · 晨间补货'))
  await page.getByLabel(t('Project name', '项目名称')).press('Enter')
  await send(t('We calculate milk orders by hand. Can your team build an offline tool?', '早班同事总要心算牛奶订货量。帮我找人做个离线工具，你来负责交付。'))
  await button(t('Approve changes', '确认调整')).waitFor()
  await capture('team-plan', 'light', 1200, 920)
  await button(t('Approve changes', '确认调整')).click()
  await page.locator('.tm-side').getByText(t('Riley', '许宁')).waitFor()
  await send(t('We need 18 bottles plus 4 spare. We have 7. How many cases of 6?', '明天用 18 瓶，现有 7 瓶，留 4 瓶备用。每箱 6 瓶，该买几箱？做个网页算算。'))
  await button(t('Confirm assignment', '确认交办')).click()
  await button(t('Preview index.html', '预览 index.html')).waitFor()
  const initial = await team()
  assert.equal(initial.bots.length, 4)
  assert.equal(initial.goals[0].status, 'delivered')
  assert.equal(initial.attempts.filter(a => a.kind === 'review' && !a.write && a.status === 'done').length, 1)
  await button(t('Show progress', '展开进度')).click()
  await page.locator('.tm-rail').waitFor()
  await capture('team-lead', 'dark', 1440, 924)
  await button(t('Hide progress', '收起进度')).click()
  await button(t('Team', '团队')).click()
  await page.getByText(t('Reporting lines', '汇报关系'), { exact: true }).waitFor()
  await capture('team-tree', 'light', 1310, 660)
  await page.locator('.tm-side').getByText(t('Maya', '林岚'), { exact: true }).click()
  await send(t('Make a copy for Harbor Coffee. Change only the shop name and keep the original.', '新店也想用。只把店名换成「晴川咖啡」，其他都不动，原版也留着。'))
  await button(t('Confirm assignment', '确认交办')).click()
  await button(t('Preview index.html', '预览 index.html')).nth(1).waitFor()
  const final = await team()
  const [first, second] = final.goals
  assert.equal(second.status, 'delivered')
  assert.equal(second.base_goal_id, first.id)
  assert.equal(second.reviewer_id, first.reviewer_id)
  assert.notEqual(second.workspace, first.workspace)
  const source = await readFile(join(first.workspace, 'index.html'), 'utf8')
  const revision = await readFile(join(second.workspace, 'index.html'), 'utf8')
  assert.equal(revision, source.replaceAll(t('Corner Coffee', '巷口咖啡'), t('Harbor Coffee', '晴川咖啡')))
  assert.notEqual(revision, source)
  await capture('team-revision', 'light', 1180, 1070)
  await checkCalculator(0, t('Corner Coffee', '巷口咖啡'))
  await checkCalculator(1, t('Harbor Coffee', '晴川咖啡'))
  assert.deepEqual(errors, [])
  await mkdir(output, { recursive: true })
  for (const name of shots) await copyFile(join(dir, name + '.png'), join(output, name + '.png'))
  console.log('Captured', shots.length, 'screens in', output)
} catch (error) {
  if (page) console.log((await page.locator('body').innerText()).slice(-700))
  throw error
} finally {
  await desktop?.close()
  await rm(dir, { recursive: true, force: true })
}
