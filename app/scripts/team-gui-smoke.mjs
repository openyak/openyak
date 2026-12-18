// Exercise the production renderer, native IPC, worker, and Rust scheduler with an isolated profile.
/* global window */
import assert from 'node:assert/strict'
import console from 'node:console'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, URL } from 'node:url'
import { _electron } from 'playwright'

if (process.platform === 'win32') {
  console.log('The test CLI executable uses a POSIX shebang.')
  process.exit(0)
}
const root = fileURLToPath(new URL('../../', import.meta.url))
const dir = await mkdtemp(join(tmpdir(), 'openyak-team-gui-'))
const cli = join(dir, 'local-team-cli')
await writeFile(
  cli,
  `#!/usr/bin/env node
const input = JSON.parse(require('node:fs').readFileSync(0,'utf8'))
const data = JSON.parse(input.input[0].text.split('\\n').at(-1))
const member = role => data.roster.find(item => item.role === role).id
let action
if (input.tools) {
  if (data.kind === 'review') action = {action:'review',approved:true,text:'已检查指南，步骤完整。'}
  else if (data.root && data.read_only) {
    if (input.write || data.base || require('node:fs').existsSync('guide.md')) process.exit(4)
    action = {action:'deliver',text:'原目录未包含后续交付文件。',evidence:['已核对目录内容']}
  }
  else if (data.accepted_results.length) action = {
    action:data.root?'deliver':'submit',text:'[桌面版指南](./guide.md) 已完成，QA 已通过验收。',evidence:['guide.md']}
  else if (data.bot.role === 'CTO') action = {action:'delegate',target_id: member('PM'),text:'安排编写并检查指南。'}
  else if (data.bot.role === 'PM') action = {action:'delegate',target_id:member('开发'),reviewer_id:member('QA'),text:'编写指南。'}
  else if (data.base) {
    const fs = require('node:fs')
    if (!input.write || fs.readFileSync('guide.md', 'utf8') !== '# 指南') process.exit(3)
    fs.appendFileSync('guide.md', '\\n' + data.goal)
    action = {action:'submit',text:'已按要求增补原版指南。',evidence:['guide.md']}
  }
  else if (!data.confirmed_decisions.length) action = {action:'escalate',text:'第一版指南支持哪些平台？',options:['先做桌面版','支持全部平台']}
  else {
    if(!input.write) process.exit(2)
    require('node:fs').writeFileSync('guide.md', '# 指南')
    action = {action:'submit',text:'新手指南已准备好。', evidence:['guide.md']}
  }
}
console.log(JSON.stringify({text: action ? action.text : '我们还没有进行中的目标。', action}))
`,
  { mode: 0o700 },
)
const codex = join(dir, 'local-codex.mjs')
await writeFile(codex, await readFile(join(root, 'app/test/fixtures/team-codex-cli.mjs')), { mode: 0o700 })
const env = {
  ...process.env,
  OPENYAK_DATA_DIR: dir,
  OPENYAK_LANGUAGE: 'zh-CN',
  OPENYAK_TEAM_CLI: cli,
  OPENYAK_CODEX_BIN: codex,
  OPENYAK_CORE_BIN: process.env.OPENYAK_CORE_BIN || join(root, 'core/target/release/openyak-core'),
}
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
delete env.OPENYAK_AGENT_TRANSPORT
const executablePath = createRequire(import.meta.url)('electron')
const args = [join(root, 'app')]
let desktop, page
const errors = []
async function launch() {
  desktop = await _electron.launch({ executablePath, args, env, timeout: 20_000 })
  page = await desktop.firstWindow()
  // Keep a local test window from receiving keystrokes meant for another app.
  if (process.env.OPENYAK_BACKGROUND_TEST === '1') {
    await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setFocusable(false))
  }
  page.setDefaultTimeout(12_000)
  page.on('pageerror', (error) => errors.push(error.message))
}
const snapshot = async (name) => {
  if (process.env.OPENYAK_TEAM_SCREENSHOTS)
    await page.screenshot({
      scale: 'css',
      animations: 'disabled',
      path: join(process.env.OPENYAK_TEAM_SCREENSHOTS, name + '.png'),
    })
}
// Scope the screenshot theme to this test page. Native macOS appearance
// changes are asynchronous and may depend on the host's system preference.
async function setTheme(source) {
  await page.emulateMedia({ colorScheme: source })
  await page.waitForFunction(
    (expected) => window.matchMedia('(prefers-color-scheme: dark)').matches === expected,
    source === 'dark',
  )
}
async function darkSnapshot(name) {
  if (!process.env.OPENYAK_TEAM_SCREENSHOTS) return
  try {
    await setTheme('dark')
    await snapshot(name + '-dark')
  } finally {
    await setTheme('light')
  }
}
async function checkComposerPalette(input, hasMessages) {
  const dark = await page.evaluate(() => window.matchMedia('(prefers-color-scheme: dark)').matches)
  for (const theme of dark ? ['light', 'dark'] : ['dark', 'light']) {
    await setTheme(theme)
    const colors = await input.evaluate((field, checkMessage) => {
      const form = field.form
      // Resolve color-mix() and other CSS color spaces to the same sRGB channels.
      const ctx = field.ownerDocument.createElement('canvas').getContext('2d')
      function sample(element, property) {
        for (const effect of element.getAnimations()) {
          if (effect instanceof window.CSSTransition) effect.finish()
        }
        const style = window.getComputedStyle(element)
        ctx.clearRect(0, 0, 1, 1)
        // A translucent focus border can change contrast by alpha alone.
        if (property === 'borderTopColor') {
          ctx.fillStyle = style.backgroundColor
          ctx.fillRect(0, 0, 1, 1)
        }
        ctx.fillStyle = style[property]
        ctx.fillRect(0, 0, 1, 1)
        return Array.from(ctx.getImageData(0, 0, 1, 1).data)
      }
      field.blur()
      const rest = sample(form, 'borderTopColor')
      field.focus({ preventScroll: true })
      if (!form.matches(':focus-within')) throw new Error('Composer did not receive focus')
      const focus = sample(form, 'borderTopColor')
      if (!parseFloat(window.getComputedStyle(form).borderTopWidth)) throw new Error('Missing composer border')
      if (!checkMessage) return { rest, focus }
      const bubble = form.closest('.tm-chat').querySelector('.tm-message.user')
      const send = form.querySelector('.tm-send:enabled')
      if (!bubble || !send) throw new Error('Expected a user message and an enabled send button')
      return { rest, focus, bubble: sample(bubble, 'backgroundColor'), send: sample(send, 'backgroundColor') }
    }, hasMessages)
    for (const [name, [r, g, b, a]] of Object.entries(colors)) {
      assert.ok(a && Math.max(r, g, b) - Math.min(r, g, b) <= 6, `${theme} ${name} should be neutral: ${colors[name]}`)
    }
    assert.ok(Math.abs(colors.focus[0] - colors.rest[0]) >= 12, `${theme} composer needs a visible focus change`)
  }
}
const button = (name) => page.getByRole('button', { name, exact: true })
const label = (name) => page.getByLabel(name)
const dialog = (name) => page.getByRole('dialog', { name, exact: true })
async function openProjectSettings() {
  await button('OpenYak 设置').click()
  await dialog('OpenYak 设置').getByRole('button', { name: '项目设置' }).click()
  await page.getByRole('heading', { name: '项目设置', exact: true }).first().waitFor()
}
const member = (name) => page.locator('.tm-side').getByText(name, { exact: true })

// Seed an ordinary pre-team transcript directly in this temporary profile.
// The bot-only renderer must not fetch, expose, overwrite or delete it.
const legacyTitle = 'Legacy transcript fixture'
const legacyParts = JSON.stringify([{ type: 'text', text: 'Old projectless message' }])
function legacyRecords(seed = false) {
  const db = new DatabaseSync(join(dir, 'openyak.db'), { readOnly: !seed, timeout: 2000 })
  try {
    if (seed) {
      const now = new Date().toISOString()
      db.prepare('INSERT INTO tasks (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)').run(
        'legacy',
        legacyTitle,
        now,
        now,
      )
      db.prepare(
        'INSERT INTO messages (id, task_id, role, parts, status, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run('old-message', 'legacy', 'user', legacyParts, 'done', now)
    }
    return db
      .prepare(
        `
      SELECT t.id, t.title, m.parts FROM tasks t
      LEFT JOIN messages m ON m.task_id = t.id
      WHERE NOT EXISTS (SELECT 1 FROM team_tasks tt WHERE tt.task_id = t.id)
    `,
      )
      .all()
      .map((row) => [row.id, row.title, row.parts])
  } finally {
    db.close()
  }
}
async function checkBotOnly() {
  await button('OpenYak 设置').waitFor()
  assert.equal(await page.getByRole('button', { name: /普通聊天|历史对话|New chat/ }).count(), 0)
  assert.equal(await page.locator('.tm-side').getByText('定时安排', { exact: true }).count(), 0)
  assert.equal(await page.getByPlaceholder('Do anything').count(), 0)
  assert.ok(!(await page.locator('body').innerText()).includes(legacyTitle))
  assert.deepEqual(legacyRecords(), [['legacy', legacyTitle, legacyParts]])
}

async function resize(size) {
  // macOS can clamp native windows to the runner's available display. Set
  // the renderer viewport directly so we test the same CSS breakpoints on CI.
  const [width, height] = size
  await page.setViewportSize({ width, height })
  await page.waitForFunction(([w, h]) => window.innerWidth === w && window.innerHeight === h, size)
}

async function checkFormControls(primary) {
  const manager = label('向谁汇报')
  const engine = label('运行方式')
  assert.equal(await engine.inputValue(), 'custom')
  // Opening advanced options scrolls the compact modal. Measure both
  // controls in the same frame, even if the viewport is still moving.
  const controls = await Promise.all([manager.elementHandle(), engine.elementHandle()])
  const [a, b] = await page.evaluate(elements =>
    elements.map(el => el.getBoundingClientRect().toJSON()), controls)
  await Promise.all(controls.map(handle => handle.dispose()))
  assert.ok(
    a && b && Math.abs(a.y - b.y) <= 1 && Math.abs(a.height - b.height) <= 1,
    `Manager and runtime controls are misaligned: ${JSON.stringify([a, b])}`,
  )
  for (const name of ['取消', primary]) {
    // Do not scroll into view. The footer must be usable at the current scroll position.
    const visible = await button(name).evaluate((el) => {
      const r = el.getBoundingClientRect()
      const panel = el.closest('dialog').getBoundingClientRect()
      const hit = window.document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
      return (
        r.top >= panel.top &&
        r.bottom <= panel.bottom &&
        r.left >= panel.left &&
        r.right <= panel.right &&
        r.top >= 0 &&
        r.bottom <= window.innerHeight &&
        el.contains(hit)
      )
    })
    assert.ok(visible, `${name} is clipped or covered`)
  }
}

async function checkBotForm(editing) {
  const primary = editing ? '保存设置' : '创建 Bot'
  const shot = editing ? 'bot-settings' : 'bot-form'
  const size = await page.evaluate(() => [window.innerWidth, window.innerHeight])
  const manager = label('向谁汇报')
  const selected = await manager.inputValue()
  await setTheme('light')
  await checkFormControls(primary)
  await snapshot(shot)
  await setTheme('dark')
  await checkFormControls(primary)
  await snapshot(shot + '-dark')
  if (editing) {
    assert.equal(await manager.locator('option').count(), 2)
    assert.equal(await manager.evaluate((el) => window.getComputedStyle(el).appearance), 'base-select')
    // Exercise the actual Chromium picker. selectOption() bypasses its popup and focus handling.
    await manager.click()
    const popup = page.locator('.tm-modal select:open')
    await popup.waitFor({ state: 'attached' })
    await snapshot('manager-picker-dark')
    await page.keyboard.press('Escape')
    await popup.waitFor({ state: 'detached' })
    assert.ok(await dialog('Bot 设置').isVisible(), 'Escaping the picker closed its parent dialog')
    assert.equal(await manager.inputValue(), selected)
    await manager.click()
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('Enter')
    assert.equal(await manager.inputValue(), '')
    assert.equal(await manager.locator('selectedcontent').textContent(), '我 · 项目所有者')
    await manager.selectOption(selected)
  }
  await resize([780, 560])
  await checkFormControls(primary)
  await snapshot(shot + '-compact-dark')
  await setTheme('light')
  await checkFormControls(primary)
  await snapshot(shot + '-compact')
  await page.locator('.tm-modal details summary').first().click()
  await page.locator('.tm-modal details[open]').first().waitFor()
  await checkFormControls(primary)
  await snapshot(shot + '-expanded')
  if (editing) {
    await label('名字').fill('乔安 · 草稿')
    await button('归档成员').click()
    await button('确认归档').waitFor()
    await snapshot('bot-archive')
    await button('取消').click()
    await button('确认归档').waitFor({ state: 'hidden' })
    assert.equal(await label('名字').inputValue(), '乔安 · 草稿')
    assert.equal(await manager.inputValue(), selected)
    await checkFormControls(primary)
    await button('取消').click()
    await dialog('Bot 设置').waitFor({ state: 'hidden' })
  }
  await resize(size)
}

async function checkAppSettings() {
  // A non-default contact catches implementations that remount on close.
  await member('乔安').click()
  const input = label('发给乔安')
  const draft = '请列出本周优先事项'
  await input.fill(draft)
  await button('OpenYak 设置').click()
  const settings = dialog('OpenYak 设置')
  await settings.waitFor()
  await snapshot('app-settings')
  await settings.getByRole('button', { name: '关闭', exact: true }).click()
  await settings.waitFor({ state: 'hidden' })
  assert.equal(await input.inputValue(), draft)
  await input.fill('')
  await button('Bot 设置').click()
  await checkBotForm(true)
  // Opening settings then saving unchanged must not revoke an existing Bot's revision.
  const before = await team()
  await button('Bot 设置').click()
  await button('保存设置').click()
  await dialog('Bot 设置').waitFor({ state: 'hidden' })
  assert.deepEqual((await team()).bots, before.bots)
  await member('乔安').waitFor()
  await member('林岚').click()
  await label('发给林岚').waitFor()
}

async function checkVersionHistory(original) {
  // After relaunch, make two independent continuations of the original file.
  // The CLI fixture exits with an error if it receives a blank or newer copy.
  const iterate = async (buttonName, text, count) => {
    await button(buttonName).click()
    assert.equal(await label('关联目标').inputValue(), original.id)
    await button('交办目标').click()
    await button('交付要求').click()
    assert.equal(await label('从哪里开始').inputValue(), original.id)
    await label('发给林岚').fill(text)
    await button('提交目标').click()
    await page.getByRole('button', { name: `已完成 · ${text}`, exact: true }).waitFor()
    const { goals } = await team()
    assert.equal(goals.length, count)
    const goal = goals.at(-1)
    assert.equal(goal.base_goal_id, original.id)
    assert.notEqual(goal.workspace, original.workspace)
    assert.equal(await readFile(join(goal.workspace, 'guide.md'), 'utf8'), '# 指南\n' + text)
    return goal
  }
  const second = await iterate('继续修改', '增加导出说明', 2)
  await iterate('从此版继续', '增加安装说明', 3)
  assert.equal(await readFile(join(original.workspace, 'guide.md'), 'utf8'), '# 指南')
  assert.equal(await readFile(join(second.workspace, 'guide.md'), 'utf8'), '# 指南\n增加导出说明')
  await snapshot('delivery-history')
  await button('交办目标').click()
  await button('交付要求').click()
  await label('从哪里开始').selectOption('source')
  await label('只读，不修改文件').check()
  await label('发给林岚').fill('核对项目原目录')
  await button('提交目标').click()
  await page.getByText('原目录未包含后续交付文件。', { exact: true }).first().waitFor()
  const audit = (await team()).goals.at(-1)
  assert.equal(audit.base_goal_id, null)
  assert.equal(audit.read_only, true)
  assert.deepEqual(audit.artifacts, [])
  await button('交办目标').click()
  await button('交付要求').click()
  const source = label('从哪里开始')
  assert.equal(await source.inputValue(), '')
  assert.deepEqual(
    await source.locator('option').evaluateAll((options) => options.map((o) => o.value)),
    ['', 'source', (await team()).goals[2].id, second.id, original.id],
  )
  await button('咨询').click()
}

async function checkSearchKeyboard() {
  const search = page.getByRole('combobox', { name: '搜索项目' })
  const results = page.getByRole('listbox', { name: '搜索结果' })
  const options = results.getByRole('option')
  const toggle = button('搜索成员和目标')
  const focused = (field) => field.evaluate(el => el === el.ownerDocument.activeElement)
  const selected = async (index) => {
    const option = options.nth(index)
    await option.waitFor()
    assert.ok(await focused(search), 'Arrow navigation should keep focus in the search field')
    assert.equal(await results.getByRole('option', { selected: true }).count(), 1)
    assert.equal(await option.getAttribute('aria-selected'), 'true')
    assert.equal(await search.getAttribute('aria-activedescendant'), await option.getAttribute('id'))
  }

  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
  await search.waitFor()
  assert.ok(await focused(search))
  // Both 乔安 and 夏安 match. Exercise wrapping in both directions, then
  // open the second member instead of accepting the default result.
  await search.fill('安')
  await selected(0)
  assert.equal(await options.count(), 2)
  const second = (await options.nth(1).innerText()).match(/乔安|夏安/)?.[0]
  assert.ok(second)
  await search.press('ArrowUp')
  await selected(1)
  await search.press('ArrowDown')
  await selected(0)
  await search.press('ArrowDown')
  await selected(1)
  await search.press('Enter')
  await search.waitFor({ state: 'hidden' })
  await label('发给' + second).waitFor()

  await toggle.click()
  await search.fill('开发')
  await member('陈栩').waitFor()
  await search.press('Escape')
  await search.waitFor({ state: 'hidden' })
  assert.ok(await focused(toggle), 'Escape must return focus to the search toggle')
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  assert.ok(await label('发给' + second).isVisible(), 'Escape should not follow the selected result')

  await page.keyboard.press('Enter')
  await search.fill('没有这个项目目标')
  await search.press('Enter')
  assert.ok(await focused(search))
  assert.equal(await search.getAttribute('aria-activedescendant'), null)
  await search.fill('新手指南')
  await selected(0)
  await search.press('ArrowDown')
  await selected(0)
  await search.press('Enter')
  await search.waitFor({ state: 'hidden' })
  await page.getByRole('heading', { name: '桌面版新手指南', exact: true }).waitFor()
  await member('林岚').click()
  await label('发给林岚').waitFor()
}

async function checkChatLayout() {
  const { width, height, scrollWidth } = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
    scrollWidth: Math.max(window.document.documentElement.scrollWidth, window.document.body.scrollWidth),
  }))
  assert.ok(scrollWidth <= width, `Horizontal overflow: ${scrollWidth}px in a ${width}px viewport`)
  for (const control of [label('发给林岚'), button('交办目标'), button('发送咨询'), button('展开进度')]) {
    await control.waitFor()
    const box = await control.boundingBox()
    assert.ok(
      box && box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height,
      `${control} is clipped at ${width}×${height}: ${JSON.stringify(box)}`,
    )
  }
}
const createFromTemplate = async (name, engine = 'custom') => {
  await button((await page.locator('.tm-side').count()) ? '新建项目' : '创建项目').click()
  await label('项目名称').fill(name)
  await dialog('新建项目').getByText('更多选项', { exact: true }).click()
  await label('自行组建团队').check()
  if (name === '星河工作室') await snapshot('project-form-advanced')
  await page.getByRole('dialog').getByRole('button', { name: '创建项目' }).click()
  await page.locator('.tm-template').first().waitFor()
  await label('运行方式').selectOption(engine)
}
const team = () =>
  page.evaluate(async () => {
    const project_id = window.localStorage.getItem('openyak.team.route')
    return window.openyak.request('team.snapshot', { project_id })
  })

async function checkComposerPredictions() {
  const input = label('发给程悦')
  const prediction = '请帮我列出首期正文的三个要点。'
  const hint = page.locator('.tm-prediction')
  const focused = () => input.evaluate(el => el === el.ownerDocument.activeElement)
  const hidden = () => hint.waitFor({ state: 'hidden' })
  const nextPrediction = async (text) => {
    if (text) await input.fill(text)
    await input.press('Enter')
    await hint.waitFor()
  }
  await input.focus()
  await hint.waitFor()
  assert.equal(await hint.locator('.tm-prediction-text').innerText(), prediction)
  assert.equal(await input.inputValue(), '')
  assert.ok(await button('发送消息').isDisabled())
  const before = await team()
  assert.equal(before.attempts.at(-1).predictions, true)
  assert.equal(before.messages.at(-1).text, '首期标题已交付，接下来可以请编辑按两百字的篇幅写正文。')
  await snapshot('openyak-tab-prediction')
  await darkSnapshot('openyak-tab-prediction')

  // Only bare Tab accepts, and accepting is a local edit, never a send.
  await input.press('Shift+Tab')
  assert.ok(!(await focused()))
  assert.equal(await input.inputValue(), '')
  await input.focus()
  await hint.waitFor()
  await input.press('Tab')
  await hidden()
  assert.ok(await focused())
  assert.equal(await input.inputValue(), prediction)
  await page.keyboard.insertText('每点一句。')
  const edited = prediction + '每点一句。'
  assert.equal(await input.inputValue(), edited)
  assert.deepEqual((await team()).messages, before.messages)
  await nextPrediction()
  assert.equal((await team()).messages.at(-2).text, edited)
  await input.press('Escape')
  await hidden()
  await input.press('Tab')
  assert.ok(!(await focused()))
  assert.equal(await input.inputValue(), '')

  await nextPrediction('还有哪些内容需要确认？')
  await input.dispatchEvent('compositionstart')
  await input.dispatchEvent('keydown', { key: 'Tab', isComposing: true })
  await input.dispatchEvent('compositionend')
  await hidden()
  assert.equal(await input.inputValue(), '')
  await nextPrediction('再帮我归纳一下。')
  await page.keyboard.insertText('我自己写')
  await hidden()
  assert.equal(await input.inputValue(), '我自己写')
  await input.fill('')
  assert.equal(await hint.count(), 0)

  await nextPrediction('接下来要准备什么？')
  await button('交办目标').click()
  await hidden()
  await button('对话').click()
  assert.equal(await hint.count(), 0)
  await nextPrediction('正文怎么安排？')
  await button('采纳联想').click()
  assert.equal(await input.inputValue(), prediction)
  assert.ok(await focused())
  await nextPrediction()
  await page.reload()
  await member('程悦').click()
  await input.focus()
  assert.equal(await hint.count(), 0)

  const toggle = async (from) => {
    await button('OpenYak 设置').click()
    const settings = dialog('OpenYak 设置')
    const control = settings.getByRole('switch', { name: '对话联想', exact: true })
    assert.equal(await control.getAttribute('aria-checked'), String(from))
    await control.click()
    assert.equal(await control.getAttribute('aria-checked'), String(!from))
    await settings.getByRole('button', { name: '关闭', exact: true }).click()
  }
  await toggle(true)
  await page.reload()
  await member('程悦').click()
  const replies = page.getByRole('log', { name: '与程悦的对话' }).locator('.tm-message.bot')
  const count = await replies.count()
  await input.fill('请用一句话汇报进展。')
  await input.press('Enter')
  await replies.nth(count).waitFor()
  assert.ok(!(await team()).attempts.at(-1).predictions)
  assert.equal(await hint.count(), 0)
  await toggle(false)
}

async function checkOnboarding() {
  await button('创建项目').click()
  const form = dialog('新建项目')
  await form.locator('input:focus').waitFor()
  await page.keyboard.insertText('周末漫游')
  assert.equal(await label('项目名称').inputValue(), '周末漫游')
  assert.equal(await form.locator('input:visible, textarea:visible, select:visible').count(), 1)
  await snapshot('project-form')
  await darkSnapshot('project-form')
  await page.keyboard.press('Enter')
  const leadInput = label('发给林岚')
  await leadInput.waitFor()
  assert.equal(await leadInput.evaluate(el => el === el.ownerDocument.activeElement), true)
  await checkBotOnly()
  const initial = await team()
  const lead = initial.bots.find((bot) => bot.system_role === 'lead')
  const secretary = initial.bots.find((bot) => bot.system_role === 'secretary')
  assert.equal(initial.bots.length, 2)
  assert.equal(initial.settings.default_bot_id, lead.id)
  assert.equal(lead.role, '项目负责人')
  assert.equal(secretary.role, '秘书')
  assert.equal(secretary.write, false)
  assert.ok(initial.bots.every((bot) => bot.engine === 'codex' && !bot.manager_id))
  assert.deepEqual(await page.locator('.tm-person span.tm-name').allTextContents(), ['程悦', '林岚'])
  assert.equal(await page.locator('.tm-side').getByText('新建 Bot', { exact: true }).count(), 0)
  assert.equal(await page.locator('.tm-template').count(), 0)
  assert.equal(initial.attempts.length, 0)
  assert.equal(initial.schedules.length, 0)
  const greeting = page.getByRole('log', { name: '与林岚的对话' })
  for (const word of ['周末漫游', '程悦', '你希望']) assert.ok((await greeting.innerText()).includes(word))
  assert.equal(await button('打开日历').count(), 0)
  assert.equal(await button('日历').count(), 1)
  assert.equal(await button('项目设置').count(), 0)
  assert.equal(await button('全部项目').count(), 0)
  assert.equal(await page.getByRole('combobox', { name: '项目', exact: true }).count(), 0)
  assert.equal(await page.locator('.tm-side-caption button, button.tm-side-caption').count(), 1)
  await snapshot('openyak-onboarding')
  await darkSnapshot('openyak-onboarding')
  await page.reload()
  await leadInput.waitFor()
  const reopened = await team()
  assert.deepEqual(reopened.bots, initial.bots)
  assert.deepEqual(reopened.messages, initial.messages)
  assert.equal(reopened.attempts.length, 0)

  await leadInput.fill('做一份给亲子家庭的周末出游指南，首期介绍滨河步道。请记入项目档案，再找一位编辑。')
  await button('发送消息').click()
  await button('确认调整').waitFor()
  const proposed = await team()
  assert.deepEqual(proposed.bots, initial.bots)
  assert.equal(proposed.project_brief, '')
  assert.match(proposed.proposals[0].project_brief, /亲子家庭/)
  await snapshot('openyak-onboarding-team')
  await darkSnapshot('openyak-onboarding-team')
  await button('确认调整').click()
  await member('田禾').waitFor()
  const staffed = await team()
  assert.equal(staffed.bots.find((bot) => bot.name === '田禾').manager_id, lead.id)
  assert.equal(staffed.project_brief, proposed.proposals[0].project_brief)
  assert.equal(staffed.goals.length, 0)

  await button('项目概览').click()
  await button('编辑项目档案').waitFor()
  assert.match(await page.locator('.tm-overview').innerText(), /滨河步道/)
  await snapshot('openyak-project-brief')
  await darkSnapshot('openyak-project-brief')
  await button('编辑项目档案').click()
  const editor = page.getByRole('textbox', { name: '项目档案', exact: true })
  assert.equal(await editor.inputValue(), staffed.project_brief)
  const edited = staffed.project_brief + '\n\n每期只推荐一条路线。'
  await editor.fill(edited)
  await button('保存档案').click()
  await editor.waitFor({ state: 'hidden' })
  assert.equal((await team()).project_brief, edited)
  await member('林岚').click()
  await leadInput.fill('请把每期控制在两百字以内这一条也记入档案。')
  await checkComposerPalette(leadInput, true)
  await button('发送消息').click()
  await button('确认档案').waitFor()
  assert.equal((await team()).project_brief, edited)
  await button('确认档案').click()
  await button('确认档案').waitFor({ state: 'hidden' })
  const updated = await team()
  assert.ok(updated.project_brief.includes(edited) && updated.project_brief.includes('两百字'))
  assert.deepEqual(updated.bots, staffed.bots)

  await button('交办目标').click()
  await leadInput.fill('请拟一个首期标题。')
  await button('提交目标').click()
  const unread = page.getByRole('status', { name: '有新汇报' })
  await unread.waitFor()
  const delivered = await team()
  assert.equal(delivered.goals[0].status, 'delivered')
  assert.equal(delivered.attempts.length, updated.attempts.length + 1)
  const briefs = delivered.messages.filter((message) => message.client_id?.startsWith('secretary:'))
  assert.equal(briefs.length, 1)
  assert.equal(briefs[0].bot_id, secretary.id)
  assert.equal(briefs[0].goal_id, delivered.goals[0].id)
  assert.match(briefs[0].text, /下一步可以开始写正文/)
  assert.match(briefs[0].client_id, /^secretary:delivery:/)
  await member('程悦').click()
  await page.getByText('项目简报', { exact: true }).waitFor()
  await page.getByRole('region', { name: '交付成果' }).waitFor()
  await unread.waitFor({ state: 'hidden' })
  await label('发给程悦').fill('首期进展如何？')
  await button('发送消息').click()
  await page.getByText('首期标题已交付，接下来可以请编辑按两百字的篇幅写正文。', { exact: true }).waitFor()
  await label('发给程悦').focus()
  await page.locator('.tm-prediction').waitFor()
  await label('发给程悦').blur()
  await snapshot('openyak-secretary-brief')
  await darkSnapshot('openyak-secretary-brief')
  await checkComposerPredictions()
  await page.reload()
  await leadInput.waitFor()
  assert.equal((await team()).project_brief, updated.project_brief)
  assert.deepEqual((await team()).bots, staffed.bots)
  assert.equal(await unread.count(), 0)

  // Leave the isolated profile empty for the optional template and copy scenarios.
  await openProjectSettings()
  await button('编辑项目').click()
  await button('移除项目').click()
  await button('确认移除').click()
  await page.getByRole('heading', { name: '你想做点什么？' }).waitFor()
}

async function checkExistingProjects() {
  const existing = await team()
  // A project from an earlier version can exist without a team. Merely
  // listing it must not initialize it, and selecting it should do so once.
  const empty = await page.evaluate(() => window.openyak.request('project.managed', { name: '旧项目' }))
  await page.reload()
  const picker = page.getByRole('combobox', { name: '项目', exact: true })
  await label('发给林岚').waitFor()
  assert.equal(await picker.inputValue(), existing.project_id)
  const before = await page.evaluate(
    (project_id) => window.openyak.request('team.snapshot', { project_id }), empty.id,
  )
  assert.deepEqual(before.bots, [])
  await picker.selectOption(empty.id)
  await page.getByRole('log', { name: '与林岚的对话' }).getByText(/旧项目/).waitFor()
  const initialized = await team()
  assert.equal(initialized.bots.length, 2)
  assert.deepEqual(initialized.attempts, [])
  await picker.selectOption(existing.project_id)
  await member('陆遥').waitFor()
  const restored = await team()
  assert.deepEqual(restored.bots, existing.bots)
  assert.deepEqual(restored.messages, existing.messages)
  await picker.selectOption(empty.id)
  await label('发给林岚').waitFor()
  assert.deepEqual((await team()).messages, initialized.messages)
}

// Sidebar nodes use the same names and labels. Only exercise the reporting chart here.
function chart(data) {
  const directory = page.locator('.tm-directory')
  const bot = (name) => data.bots.find((item) => item.name === name)
  const card = (name) => directory.locator(`.tm-directory-member[data-id="${bot(name).id}"]:visible`)
  const action = (name, tool) =>
    card(name).getByRole('group', { name, exact: true }).getByRole('button', { name: tool, exact: true })
  const fold = (name, collapse) =>
    directory.getByRole('button', { name: `${collapse ? '收起' : '展开'}${name}的下属`, exact: true })
  const shown = (...names) => Promise.all(names.map((name) => card(name).waitFor()))
  const hidden = (...names) => Promise.all(names.map((name) => card(name).waitFor({ state: 'hidden' })))
  return { bot, card, action, fold, shown, hidden }
}

async function checkRoster() {
  const { bot, card, action, fold, shown, hidden } = chart(await team())
  const names = ['林岚', '乔安', '陈栩', '叶青']
  await resize([1200, 800])
  await shown(...names)
  assert.equal(bot('乔安').manager_id, bot('林岚').id)
  for (const name of ['陈栩', '叶青']) assert.equal(bot(name).manager_id, bot('乔安').id)
  for (const name of names) {
    for (const tool of ['对话', '设置', '新增下属', '更多操作']) {
      assert.equal(await action(name, tool).count(), 1, `${name} must have a single ${tool} button`)
    }
  }
  const boxes = () => Promise.all(names.map((name) => card(name).boundingBox()))
  const [cto, pm, dev, qa] = await boxes()
  assert.ok(cto.y + cto.height <= pm.y, 'CTO must appear above PM')
  assert.ok(pm.y + pm.height <= Math.min(dev.y, qa.y), 'PM must appear above both reports')
  assert.ok(
    Math.abs(dev.y - qa.y) <= 1 && (dev.x + dev.width <= qa.x || qa.x + qa.width <= dev.x),
    'Developer and QA must be side by side in the wide chart',
  )
  await snapshot('roster')
  await darkSnapshot('roster')
  await card('乔安').getByRole('button', { name: '查看乔安的资料' }).click()
  const profile = card('乔安').locator('.tm-member-detail')
  await profile.waitFor()
  assert.ok((await profile.innerText()).includes('向林岚汇报'))
  assert.ok((await profile.innerText()).includes(bot('乔安').brief))
  await snapshot('roster-profile')
  await page.keyboard.press('Escape')
  await profile.waitFor({ state: 'hidden' })
  await action('叶青', '更多操作').click()
  await button('设为默认联系人').waitFor()
  await button('暂停成员').waitFor()
  await page.keyboard.press('Escape')
  await fold('乔安', true).press('Enter')
  await hidden('陈栩', '叶青')
  await shown('林岚', '乔安')
  await snapshot('roster-folded')
  await fold('乔安', false).press('Space')
  await shown(...names)
  await fold('林岚', true).click()
  await hidden('乔安', '陈栩', '叶青')
  await fold('林岚', false).click()
  await shown(...names)
  await button('全部收起').click()
  await hidden('乔安', '陈栩', '叶青')
  await button('全部展开').click()
  await shown(...names)
  await resize([780, 560])
  // ResizeObserver switches layouts after the new viewport is applied.
  // The member nodes stay visible in both layouts.
  await page.locator('.tm-org-outline').waitFor()
  await shown(...names)
  const [, , first, second] = await boxes()
  assert.ok(
    first.y + first.height <= second.y || second.y + second.height <= first.y,
    'Developer and QA must stack in the compact outline',
  )
  await snapshot('roster-compact')
  await darkSnapshot('roster-compact')
  await resize([1200, 800])
  await action('林岚', '新增下属').click()
  assert.equal(await label('向谁汇报').inputValue(), bot('林岚').id)
}

async function checkNewHire(data, reparent = false) {
  const { bot, action, shown, hidden, fold } = chart(data)
  assert.equal(bot('夏安').manager_id, bot('林岚').id)
  await button('管理团队成员').click()
  await shown('夏安')
  if (reparent) {
    await action('夏安', '设置').click()
    await label('向谁汇报').selectOption(bot('乔安').id)
    await button('保存设置').click()
    await dialog('Bot 设置').waitFor({ state: 'hidden' })
    assert.equal(chart(await team()).bot('夏安').manager_id, bot('乔安').id)
  }
  await snapshot(reparent ? 'roster-reassigned' : 'roster-new-hire')
  await fold('乔安', true).click()
  await hidden('陈栩', '叶青')
  if (reparent) await hidden('夏安')
  else await shown('夏安')
  await fold('乔安', false).click()
  await shown('夏安', '陈栩', '叶青')
}

async function checkChatProposals() {
  await resize([1200, 800])
  if (process.env.OPENYAK_TEAM_SCREENSHOTS) await setTheme('light')
  await createFromTemplate('体验改进计划', 'codex')
  await page.locator('.tm-template').filter({ hasText: '产品研发' }).click()
  await label('发给林岚').waitFor()
  const initial = await team()
  const send = async (message, confirm) => {
    await label('发给林岚').fill(message)
    await button('发送消息').click()
    await button(confirm).waitFor()
  }
  const adjust = button('确认调整')
  await send('给 PM 增加一位设计师。', '确认调整')
  assert.deepEqual((await team()).bots, initial.bots)
  await button('忽略').click()
  await adjust.waitFor({ state: 'hidden' })
  assert.deepEqual((await team()).bots, initial.bots)

  await send('还是给 PM 增加一位用户研究员吧。', '确认调整')
  await page.reload()
  await adjust.waitFor()
  assert.deepEqual((await team()).bots, initial.bots)
  assert.equal(await member('陆遥').count(), 0)
  await snapshot('openyak-proposal-team')
  await darkSnapshot('openyak-proposal-team')
  await adjust.click()
  await member('陆遥').waitFor()
  await adjust.waitFor({ state: 'hidden' })
  const hired = await team()
  assert.equal(hired.goals.length, 0)
  assert.equal(hired.bots.length, initial.bots.length + 1)
  const { bot, shown, fold, hidden } = chart(hired)
  assert.equal(bot('陆遥').role, '用户研究员')
  assert.equal(bot('陆遥').manager_id, bot('乔安').id)
  assert.equal(bot('陆遥').write, false)
  assert.equal(bot('陆遥').engine, 'codex')
  await button('管理团队成员').click()
  await shown('陆遥')
  await fold('乔安', true).click()
  await hidden('陆遥')
  await member('林岚').click()

  await send('帮我优化一下项目启动速度。', '开始做')
  assert.equal((await team()).goals.length, 0)
  await snapshot('openyak-proposal-goal')
  await darkSnapshot('openyak-proposal-goal')
  await resize([780, 560])
  await snapshot('openyak-proposal-goal-compact')
  await button('开始做').click()
  await page.getByText('建议并行读取配置，并延后加载非首屏内容。', { exact: true }).first().waitFor()
  const completed = await team()
  assert.deepEqual(completed.bots, hired.bots)
  assert.equal(completed.goals.length, 1)
  assert.equal(completed.goals[0].owner_id, bot('林岚').id)
  assert.equal(completed.goals[0].title, '优化启动体验')
  assert.equal(completed.goals[0].status, 'delivered')
  await button('开始做').waitFor({ state: 'hidden' })
  await resize([1200, 800])
  await send('新建体验组，配一位负责人和一位设计师，让陆遥也加入。', '确认调整')
  await page.getByRole('button', { name: /待我决定\s*1/ }).click()
  const changes = page.getByRole('region', { name: '团队调整方案' })
  await changes.getByText('向云帆汇报', { exact: true }).waitFor()
  await changes.getByText('直属上级由乔安改为云帆', { exact: true }).waitFor()
  assert.ok(!(await changes.innerText()).includes('new:'))
  assert.deepEqual((await team()).bots, hired.bots)
  await darkSnapshot('openyak-proposal-branch')
  await adjust.click()
  await button('待我决定').waitFor()
  await button('查看汇报关系').waitFor()
  assert.match(await page.locator('.tm-receipt').first().innerText(), /团队已调整/)
  const next = chart(await team())
  assert.equal(next.bot('云帆').manager_id, next.bot('林岚').id)
  for (const name of ['陆遥', '舒然']) assert.equal(next.bot(name).manager_id, next.bot('云帆').id)
  await button('查看汇报关系').click()
  await next.shown('云帆')
  await darkSnapshot('openyak-proposal-result')
  await checkSecretaryReports()
}

async function checkSecretaryReports() {
  const initial = await team()
  const cto = initial.bots.find((bot) => bot.role === 'CTO')
  const secretary = '程悦'
  // The secretary and CTO report independently to the project owner.
  await page.evaluate(
    ({ project_id, name }) => window.openyak.request('bot.create', {
      project_id,
      bot: { name, role: '秘书', brief: '协调团队汇报，跟进需要决策的事项。', engine: 'codex' },
    }),
    { project_id: initial.project_id, name: secretary },
  )
  await member(secretary).click()
  const proposal = page.getByRole('region', { name: '定期汇报方案' })
  const ask = async (message, confirm) => {
    await label(`发给${secretary}`).fill(message)
    await button('发送消息').click()
    const action = proposal.getByRole('button', { name: confirm, exact: true })
    await action.waitFor()
    return action
  }
  const createReport = await ask(
    '请让 CTO 每周一早上九点给我发周报，重点说上周交付、本周风险和需要我决定的事。',
    '确认安排',
  )
  assert.deepEqual((await team()).schedules, [])
  const preview = await proposal.innerText()
  assert.ok(preview.includes(cto.name) && preview.includes('每周一') && preview.includes('09:00'))
  await darkSnapshot('openyak-secretary')
  await createReport.click()
  await createReport.waitFor({ state: 'hidden' })
  const created = await team()
  assert.equal(created.schedules.length, 1)
  const [report] = created.schedules
  assert.equal(report.bot_id, cto.id)
  assert.equal(report.kind, 'report')
  assert.equal(report.enabled, true)
  assert.deepEqual(report.weekdays, [1])
  assert.equal(report.time, '09:00')
  assert.match(report.text, /本周风险/)
  await button(`与${cto.name}对话`).click()
  await label(`发给${cto.name}`).waitFor()
  await member(secretary).click()
  const update = await ask('改到每周二上午十点，其他要求不变。', '确认修改')
  assert.deepEqual((await team()).schedules, created.schedules)
  await update.click()
  await update.waitFor({ state: 'hidden' })
  const updated = await team()
  assert.equal(updated.schedules.length, 1)
  const [revised] = updated.schedules
  assert.equal(revised.id, report.id)
  assert.equal(revised.bot_id, cto.id)
  assert.equal(revised.text, report.text)
  assert.deepEqual(revised.weekdays, [2])
  assert.equal(revised.time, '10:00')
  // Wake the disposable profile's actual scheduler while the user is still
  // talking to the secretary. Do not change the machine clock.
  const db = new DatabaseSync(join(dir, 'openyak.db'), { timeout: 2000 })
  try {
    db.prepare("UPDATE team_state SET body=json_set(body,'$.schedules[0].next_at',?),next_due=0 WHERE project_id=?")
      .run('2020-01-07T15:00:00Z', initial.project_id)
  } finally {
    db.close()
  }
  const unread = page.getByRole('status', { name: '有新汇报' })
  await unread.waitFor()
  await member(cto.name).click()
  await page.getByText('定期汇报', { exact: true }).waitFor()
  await unread.waitFor({ state: 'hidden' })
  const afterReport = await team()
  assert.equal(afterReport.messages.at(-1).bot_id, cto.id)
  assert.equal(afterReport.messages.at(-1).role, 'bot')
  assert.deepEqual(afterReport.goals, initial.goals)
  await darkSnapshot('openyak-cto-report')
  await member(secretary).click()
  const cancel = await ask('请取消这份周报。', '确认取消')
  assert.deepEqual((await team()).schedules, afterReport.schedules)
  await cancel.click()
  await cancel.waitFor({ state: 'hidden' })
  const final = await team()
  assert.deepEqual(final.schedules, [])
  assert.deepEqual(final.goals, initial.goals)
  await checkBotOnly()
}

try {
  await launch()
  await page.getByRole('heading', { name: '你想做点什么？' }).waitFor()
  if (process.env.OPENYAK_TEAM_SCREENSHOTS) await setTheme('light')
  await checkComposerPalette(label('给林岚的第一条消息'), false)
  assert.deepEqual(legacyRecords(), [])
  await snapshot('initial')
  await darkSnapshot('initial')
  const firstDraft = label('给林岚的第一条消息')
  const composerShadow = () => firstDraft.evaluate((el) => window.getComputedStyle(el.form).boxShadow)
  const restingShadow = await composerShadow()
  await firstDraft.press('Tab')
  await page.keyboard.press('Shift+Tab')
  assert.ok(await firstDraft.evaluate((el) => el.matches(':focus-visible')))
  assert.notEqual(await composerShadow(), restingShadow, 'Tab focus should be stronger than autofocus')
  await firstDraft.click()
  assert.equal(await composerShadow(), restingShadow, 'Pointer focus should use the quiet outline')
  legacyRecords(true)
  await page.evaluate(() => window.localStorage.setItem('openyak.team.route', 'chat'))
  await page.reload()
  await page.getByRole('heading', { name: '你想做点什么？' }).waitFor()
  await checkBotOnly()
  await checkOnboarding()
  await createFromTemplate('星河工作室')
  await snapshot('templates')
  await darkSnapshot('templates')
  await page.locator('.tm-template').filter({ hasText: '产品研发' }).click()
  await label('发给林岚').waitFor()
  await snapshot('chat')
  await checkAppSettings()
  await button('Bot 设置').click()
  assert.equal(await label('向谁汇报').locator('option').count(), 1)
  await label('Bot 记忆').fill('先汇报风险和预计交付时间。')
  await snapshot('cto-settings')
  await button('保存设置').click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await label('发给林岚').fill('项目现在进展如何？')
  await button('发送咨询').click()
  await page.getByText('我们还没有进行中的目标。').first().waitFor()
  assert.equal((await team()).goals.length, 0)
  await button('交办目标').click()
  const assignment = '准备新手指南，给出可验收的第一版。'
  await label('发给林岚').fill(assignment)
  await button('交付要求').click()
  await label('目标标题').fill('桌面版新手指南')
  await member('乔安').click()
  assert.equal(await label('发给乔安').inputValue(), '')
  assert.equal(await button('咨询').getAttribute('aria-pressed'), 'true')
  await label('发给乔安').fill('待补充的说明')
  await button('项目概览').click()
  await member('林岚').click()
  assert.equal(await label('发给林岚').inputValue(), assignment)
  assert.equal(await label('目标标题').inputValue(), '桌面版新手指南')
  assert.equal(await button('交办目标').getAttribute('aria-pressed'), 'true')
  await button('提交目标').click()
  await button('先做桌面版').waitFor()
  await snapshot('decision')
  await darkSnapshot('decision')
  await page
    .locator('.tm-side')
    .getByRole('button', { name: /待我决定\s*1/ })
    .waitFor()
  await openProjectSettings()
  await button('编辑项目').click()
  assert.ok(await button('更换目录').isDisabled())
  assert.ok(await button('移除项目').isDisabled())
  await button('取消').click()
  await button('项目概览').click()
  await button('桌面版新手指南').click()
  await button('暂停目标').click()
  await button('恢复目标').click()
  await button('确认恢复').click()
  await button('暂停目标').waitFor()
  await page
    .locator('.tm-side')
    .getByRole('button', { name: /待我决定/ })
    .click()
  await button('先做桌面版').click()
  await button('查看目标').waitFor()
  assert.match(await page.locator('.tm-receipt').innerText(), /已答复.*先做桌面版/)
  await button('项目概览').click()
  await page.getByText('已交付', { exact: true }).first().waitFor()
  await snapshot('overview')
  await button('桌面版新手指南').click()
  await page.getByText('成果与验收依据').first().click()
  await page.getByText('guide.md', { exact: false }).first().waitFor()
  await snapshot('result')
  const delivered = (await team()).goals[0]
  assert.equal(delivered.status, 'delivered')
  assert.ok(delivered.artifacts.includes('guide.md'))
  assert.match(await page.locator('.tm-progress').innerText(), /3 \/ 3 已完成/)
  await button('预览 guide.md').waitFor()
  const exported = await mkdtemp(join(tmpdir(), 'openyak-export-'))
  try {
    const target = join(exported, 'guide.md')
    await desktop.evaluate(({ dialog }, filePath) => {
      const original = dialog.showSaveDialog
      dialog.showSaveDialog = async () => {
        dialog.showSaveDialog = original
        return { canceled: false, filePath }
      }
    }, target)
    await button('导出 guide.md').click()
    await page.getByText('已导出', { exact: true }).waitFor()
    assert.equal(await readFile(target, 'utf8'), '# 指南')
  } finally {
    await rm(exported, { recursive: true, force: true })
  }
  await button('继续修改').click()
  assert.equal(await label('关联目标').inputValue(), delivered.id)
  const [preview] = await Promise.all([
    desktop.waitForEvent('window', { timeout: 12_000 }),
    page.getByRole('link', { name: '桌面版指南' }).click(),
  ])
  await preview.getByText('# 指南', { exact: true }).waitFor({ timeout: 12_000 })
  await preview.waitForFunction(() => window.getComputedStyle(window.document.body).maxWidth !== 'none')
  assert.equal(await preview.evaluate(() => window.document.contentType), 'text/plain')
  assert.equal(await preview.evaluate(() => typeof window.openyak), 'undefined')
  await preview.close()
  await member('乔安').click()
  assert.equal(await label('发给乔安').inputValue(), '待补充的说明')
  await member('林岚').click()
  assert.equal(await label('关联目标').inputValue(), delivered.id)
  assert.equal(await label('发给林岚').inputValue(), '')
  await button('管理团队成员').click()
  await checkRoster()
  await label('名字').fill('夏安')
  await label('岗位').fill('设计')
  await label('职责与验收要求').fill('负责新手体验。')
  await label('运行方式').selectOption('custom')
  await checkBotForm(false)
  await button('创建 Bot').click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await checkNewHire(await team())
  await openProjectSettings()
  await label('项目共享记忆').fill('首版面向桌面端用户。')
  await button('保存团队设置').click()
  await button('开启本机入口').click()
  await button('关闭入口').click()
  await button('开启本机入口').waitFor()
  await snapshot('settings')
  const first = await team()
  assert.equal(first.settings.memory, '首版面向桌面端用户。')
  assert.equal(await page.locator('.tm-side').getByText('定时安排', { exact: true }).count(), 0)
  await createFromTemplate('第二个项目')
  await label('复用其他项目的组织结构').selectOption(first.project_id)
  await button('复制团队').click()
  await label('发给林岚').waitFor()
  const second = await team()
  assert.notEqual(second.project_id, first.project_id)
  assert.equal(second.bots.length, 5)
  assert.ok(second.bots.every((bot) => !bot.write && !bot.memory && bot.engine === 'custom'))
  assert.equal(second.settings.memory, '')
  assert.equal(second.goals.length, 0)
  assert.equal(second.messages.length, 0)
  await checkNewHire(second, true)
  await openProjectSettings()
  await button('编辑项目').click()
  await label('项目名称').fill('星河分部')
  await button('保存项目').click()
  await page.getByRole('heading', { name: '星河分部', exact: true }).waitFor()
  await button('编辑项目').click()
  const source = await mkdtemp(join(dir, 'test-source-'))
  await writeFile(join(source, 'original.txt'), 'keep')
  // Stub only the native directory picker. The update still uses real IPC and Core.
  await desktop.evaluate(({ dialog }, path) => {
    const original = dialog.showOpenDialog
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = original
      return { canceled: false, filePaths: [path] }
    }
  }, source)
  await button('更换目录').click()
  await button('恢复原目录').waitFor()
  await snapshot('edit-project')
  await button('保存项目').click()
  await dialog('编辑项目').waitFor({ state: 'hidden' })
  const projects = () => page.evaluate(() => window.openyak.request('project.list', {}))
  const updated = (await projects()).find((project) => project.id === second.project_id)
  assert.equal(updated.name, '星河分部')
  assert.equal(updated.path, source)
  await button('全部项目').click()
  await snapshot('portfolio')
  await button('星河工作室').click()
  await label('发给林岚').waitFor()
  const review = page.getByText('第 1 版 · 叶青复核通过', { exact: true })
  await button('展开进度').waitFor()
  await checkSearchKeyboard()
  assert.equal(await button('打开日历').count(), 0)
  await button('收起侧栏').click()
  await button('打开日历').waitFor()
  assert.equal(await button('日历').count(), 0)
  await button('打开侧栏').click()
  await button('日历').waitFor()
  assert.equal(await button('打开日历').count(), 0)
  const headingFits = await page
    .locator('.tm-contact .tm-name')
    .evaluateAll(
      (nodes) => nodes.length === 2 && nodes.every((node) => node.scrollWidth <= node.clientWidth),
    )
  assert.ok(headingFits, 'Short Bot name and role should not truncate')
  await review.waitFor({ state: 'hidden' })
  await checkChatLayout()
  await snapshot('delivery')
  await darkSnapshot('delivery')
  await label('关联目标').click()
  await page.locator('.tm-scope select:open').waitFor({ state: 'attached' })
  await snapshot('goal-picker')
  await page.keyboard.press('Escape')
  await button('展开进度').click()
  await review.waitFor()
  await snapshot('progress')
  await darkSnapshot('progress')
  await label('发给林岚').fill('查看验收结论')
  await button('收起进度').click()
  await review.waitFor({ state: 'hidden' })
  assert.equal(await label('发给林岚').inputValue(), '查看验收结论')
  await label('发给林岚').fill('')
  await resize([780, 560])
  await checkChatLayout()
  await page.waitForFunction(() => {
    const scroller = window.document.querySelector('.tm-transcript')
    return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 2
  })
  await snapshot('compact')
  await darkSnapshot('compact')
  await button('展开进度').click()
  await review.waitFor()
  await page.keyboard.press('Escape')
  await review.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: /^已完成\s*·/ }).click()
  await button('找负责人对话').click()
  await label('发给林岚').waitFor()
  await checkBotOnly()
  await desktop.close()
  await launch()
  await label('发给林岚').waitFor()
  const restored = await team()
  assert.equal(restored.project_id, first.project_id)
  assert.equal(restored.goals[0].status, 'delivered')
  await checkVersionHistory(restored.goals[0])
  const originalTeam = chart(restored)
  assert.equal(originalTeam.bot('夏安').manager_id, originalTeam.bot('林岚').id)
  assert.ok(restored.bots.some((bot) => bot.memory === '先汇报风险和预计交付时间。'))
  await checkBotOnly()
  await page.getByRole('combobox', { name: '项目', exact: true }).selectOption(second.project_id)
  await openProjectSettings()
  await button('编辑项目').click()
  await button('移除项目').click()
  await dialog('移除项目').waitFor()
  await button('取消').click()
  await dialog('编辑项目').waitFor()
  assert.equal((await projects()).length, 2)
  await button('移除项目').click()
  await button('确认移除').click()
  await dialog('移除项目').waitFor({ state: 'hidden' })
  await label('发给林岚').waitFor()
  assert.deepEqual(
    (await projects()).map((project) => project.id),
    [first.project_id],
  )
  assert.equal((await team()).project_id, first.project_id)
  assert.equal(await readFile(join(source, 'original.txt'), 'utf8'), 'keep')
  await checkBotOnly()
  await checkChatProposals()
  await checkExistingProjects()
  assert.deepEqual(errors, [])
  console.log('Team GUI smoke passed')
} catch (error) {
  if (page && !page.isClosed()) {
    console.error(await page.locator('body').innerText(), errors)
    await snapshot('failure')
  }
  throw error
} finally {
  await desktop?.close()
  await rm(dir, { recursive: true, force: true })
}
