// Production desktop, Rust Core and worker. The test app-server never calls a provider.
/* global window */
import { Buffer } from 'node:buffer'
import assert from 'node:assert/strict'
import console from 'node:console'
import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath, URL } from 'node:url'
import { _electron } from 'playwright'

if (process.platform === 'win32') process.exit(0)
const root = fileURLToPath(new URL('../../', import.meta.url))
const dir = await mkdtemp(join(tmpdir(), 'oy-first-'))
const cli = join(dir, 'fixture.mjs')
await writeFile(cli, await readFile(join(root,'app/test/fixtures/team-codex-cli.mjs')), {mode:0o700})
await writeFile(join(dir, 'guided-flow'), '')
const signedOut = join(dir, 'simulate-signed-out')
await writeFile(signedOut, '')
const env = {...process.env, OPENYAK_DATA_DIR:dir, CODEX_HOME:dir, OPENYAK_LANGUAGE:'zh-CN',
  OPENYAK_CODEX_BIN:cli, OPENYAK_CORE_BIN:join(root,'core/target/release/openyak-core')}
for (const name of ['OPENAI_API_KEY','OPENYAK_TEAM_CLI','ELECTRON_RUN_AS_NODE','ELECTRON_RENDERER_URL','OPENYAK_AGENT_TRANSPORT']) delete env[name]
let app, page
const errors = []
const launch = async () => {
  console.log('Starting isolated first-message desktop')
  app = await _electron.launch({timeout: 20_000, executablePath:createRequire(import.meta.url)('electron'),args:[join(root,'app')],env})
  page = await app.firstWindow({timeout: 20_000})
  // Keep a local test window from receiving keystrokes meant for another app.
  if (process.env.OPENYAK_BACKGROUND_TEST === '1') {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setFocusable(false))
  }
  page.setDefaultTimeout(15000)
  page.on('pageerror', e=>errors.push(e.message))
}
const b = name => page.getByRole('button',{name,exact:true})
const text = name => page.getByText(name,{exact:true})
const box = () => page.locator('.tm-compose textarea')
const send = async message => {
  await box().fill(message)
  await b('发送消息').click()
}
const state = () => page.evaluate(async () => {
  const projects = await window.openyak.request('project.list')
  if (projects.length !== 1) throw Error('Expected one project')
  return window.openyak.request('team.snapshot',{project_id:projects[0].id})
})
const shot = async name => {
  if (process.env.OPENYAK_TEAM_SCREENSHOTS) await page.screenshot({
    path:join(process.env.OPENYAK_TEAM_SCREENSHOTS, name+'.png'),scale:'css',animations:'disabled'})
}
try {
  await launch()
  await box().waitFor()
  await shot('initial')
  console.log('Checking the empty workspace and settings shortcut')
  assert.equal(await page.locator('aside, .tm-project-select, .tm-language').count(), 0)
  assert.equal(await text('OpenYak').count(), 0)
  for (const name of ['新建项目', '打开侧栏', '收起侧栏', 'English', '简体中文']) {
    assert.equal(await b(name).count(), 0, `Unexpected control on first launch: ${name}`)
  }
  assert.equal(await b('创建项目').count(), 1)
  assert.equal(await b('OpenYak 设置').count(), 1)
  const request = '这周末带孩子出门，只能坐公交，预算80元。'
  await box().fill(request)
  await box().press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,')
  const settings = page.getByRole('dialog', { name: 'OpenYak 设置' })
  await settings.getByRole('group', { name: '语言' }).waitFor()
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'hidden' })
  await page.waitForFunction(el => el.ownerDocument.activeElement === el, await box().elementHandle())
  assert.equal(await box().inputValue(), request)
  console.log('Checking engine controls and text import')
  await b('OpenYak 设置').click()
  await page.getByRole('switch', {name:'停用 Codex'}).click()
  await page.getByRole('switch', {name:'启用 Codex'}).waitFor()
  await page.getByRole('dialog').getByRole('button',{name:'关闭',exact:true}).click()
  await b('启用 Codex').click()
  await b('启用 Codex').waitFor({state:'hidden'})
  await box().fill('')
  const picker = page.locator('.tm-insert input')
  await picker.setInputFiles({name:'预算.csv',mimeType:'text/csv',buffer:Buffer.from('交通,预算\n公交,80元')})
  await page.getByText(/发送前可删改/).waitFor()
  assert.match(await box().inputValue(),/预算.csv[\s\S]*公交,80元/)
  assert.deepEqual(await page.evaluate(()=>window.openyak.request('project.list')),[])
  console.log('Checking sign-in, draft and offline recovery')
  await send(request)
  await b('使用 ChatGPT 登录').waitFor()
  await shot('login')
  assert.deepEqual(await page.evaluate(()=>window.openyak.request('project.list')),[])
  // Verify the native login boundary without launching a browser in CI.
  await app.evaluate(({shell}) => { shell.openExternal = async url => {
    if (url !== 'https://auth.openai.com/test-login') throw Error('unexpected login')
  } })
  await b('使用 ChatGPT 登录').click()
  await b('重新检测').waitFor()
  await unlink(signedOut)
  await b('重新检测').click()
  await b('重新检测').waitFor({state:'hidden'})
  await page.reload()
  await box().waitFor()
  assert.equal(await box().inputValue(),request)
  await app.evaluate(({net}) => {
    const online = net.isOnline
    net.isOnline = () => {
      net.isOnline = online
      return false
    }
  })
  await box().press('Enter')
  await text('连接失败，请检查网络后重试。').waitFor()
  assert.equal(await box().inputValue(), request)
  assert.deepEqual(await page.evaluate(()=>window.openyak.request('project.list')), [])
  await box().press('Enter')
  await text('可以做一份半日游清单。').waitFor()
  console.log('Checking retry, assignment context and staffing')
  const initial = await state()
  assert.equal(initial.bots.length,2)
  assert.equal(initial.attempts.length,1)
  assert.equal(initial.goals.length,0)
  assert.equal(initial.messages.filter(m=>m.role==='user').length,1)
  // Simulate a lost response and a repeated IPC request after commit.
  const replay = await page.evaluate(async text => {
    const [p] = await window.openyak.request('project.list')
    return window.openyak.request('team.start',{name:p.name,client_id:p.id.slice(6),text})
  },request)
  assert.equal(replay.id, initial.project_id)
  assert.equal((await state()).attempts.length,1)
  await send('连接测试')
  await b('恢复原消息').waitFor()
  assert.ok(!(await page.locator('body').innerText()).includes('test-secret'))
  await b('恢复原消息').click()
  assert.equal(await box().inputValue(),'连接测试')
  await b('发送消息').click()
  await text('返程也可以乘公交。').waitFor()
  const previous = page.locator('.tm-previous-attempt')
  await previous.locator('summary').waitFor()
  assert.equal(await previous.locator('.tm-text').isVisible(), false)
  await previous.locator('summary').click()
  await previous.getByText('请重新登录，再重发消息。').waitFor()
  await previous.locator('summary').click()
  await b('交办目标').click()
  await box().fill('好，按刚才说的做。')
  await b('提交目标').click()
  await page.getByRole('checkbox',{name:/同步更新项目档案/}).uncheck()
  await b('确认调整').click()
  await b('开始做').waitFor()
  // The owner shouldn't have to discover that a pending card is below the fold.
  await page.waitForFunction(() => {
    const log = window.document.querySelector('.tm-transcript')
    return log.scrollHeight - log.clientHeight - log.scrollTop <= 2
  })
  await shot('staffed')
  const staffed = await state()
  assert.equal(staffed.project_brief,'')
  assert.equal(staffed.goals.length,0)
  assert.equal(staffed.bots.length,3)
  assert.equal(staffed.proposals.at(-1).reviewer_id,staffed.bots[2].id)
  console.log('Restarting with the pending assignment')
  await app.close()
  await launch()
  console.log('Checking scope changes, independent review and handoff')
  await b('开始做').click()
  await b('保留').waitFor()
  await page.waitForFunction(name =>
    window.document.querySelector('.tm-project-name .tm-name')?.textContent === name,
    staffed.proposals.at(-1).title,
  )
  await send('改成100字，其他要求不变。')
  await b('确认变更').waitFor()
  assert.equal((await state()).goals[0].version,1)
  await shot('revised-scope')
  await b('确认变更').click()
  await text('公交半日游清单已完成。').waitFor()
  const result = await state()
  assert.equal(result.goals.length,1)
  assert.equal(result.goals[0].version,2)
  assert.equal(result.goals[0].status,'delivered')
  assert.ok(result.attempts.some(a=>a.kind==='review'&&a.status==='done'))
  await page.locator('.tm-person').filter({hasText:'程悦'}).click()
  await text('项目简报').first().waitFor()
  await page.getByRole('region',{name:'交付成果'}).waitFor()
  await send('六秒后提醒我查看清单，只提醒一次。')
  await b('确认安排').click()
  await text('提醒：查看清单').waitFor()
  assert.equal((await state()).schedules.length,0)
  await send('转给负责人，想了解返程。')
  await b('确认转交').click()
  await page.getByLabel('发给林岚').waitFor()
  await text('返程也可以乘公交。').last().waitFor()
  await page.waitForFunction(async id=>{
    const team=await window.openyak.request('team.snapshot',{project_id:id})
    return team.attempts.at(-1).status==='done' && team.messages.at(-1).text==='返程也可以乘公交。'
  },initial.project_id)
  assert.equal((await state()).goals.length,1)
  assert.deepEqual(errors,[])
  console.log('Passed first message, CSV, login, offline, retry, context, team, restart, scope change, review, reminder and handoff')
} catch (error) {
  console.error('First-message check failed', error)
  if (page && !page.isClosed()) {
    await shot('first-failure')
    console.error((await page.locator('body').innerText()).slice(-1200))
    console.error(errors)
  }
  throw error
} finally {
  await app?.close()
  await rm(dir,{recursive:true,force:true})
}
