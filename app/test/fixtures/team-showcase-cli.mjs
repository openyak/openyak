#!/usr/bin/env node
// Local Codex app-server double for the README screenshots. No model or network.
import assert from 'node:assert/strict'
import console from 'node:console'
import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const profile = realpathSync(dirname(fileURLToPath(import.meta.url)))
const english = readFileSync(join(profile, 'language'), 'utf8') === 'en'
const t = (en, zh) => english ? en : zh
const send = data => console.log(JSON.stringify(data))
const threadId = 'showcase'
const turn = { id: 'offline' }
let file, action, tool

const first = `<!doctype html>
<html lang="${t('en', 'zh-CN')}"><meta charset="utf-8"><title>${t('Corner Coffee · Morning restock', '巷口咖啡 · 晨间补货')}</title>
<style>body{font:18px system-ui;margin:10vh auto;max-width:32em;color:#252923;background:#faf8f2}
label{display:flex;justify-content:space-between;margin:1em 0}input,button{font:inherit}
output{display:block;color:#035b46;font-size:1.4em;margin:1em 0}</style>
<h1>${t('Corner Coffee', '巷口咖啡')}</h1><h2>${t('Milk order calculator', '早班牛奶补货')}</h2><form>
<label>${t('Bottles in stock', '现有库存（瓶）')}<input type="number" value="7" min="0" required></label>
<label>${t('Bottles needed tomorrow', '明日需求（瓶）')}<input type="number" value="18" min="0" required></label>
<label>${t('Bottles in reserve', '安全库存（瓶）')}<input type="number" value="4" min="0" required></label>
<label>${t('Bottles per case', '每箱瓶数')}<input type="number" value="6" min="1" required></label>
<output></output><button type="reset">${t('Reset', '恢复示例')}</button></form>
<script>
const form=document.querySelector('form')
function update() {
  const [s,d,r,p]=Array.from(form.querySelectorAll('input'),i=>i.valueAsNumber)
  const gap=Math.max(0,d+r-s), n=Math.ceil(gap/p)
  form.querySelector('output').textContent=form.checkValidity()
    ? ${t("'Short '+gap+' · Order '+n+(n===1?' case':' cases')+' · '+(s+n*p)+' bottles after delivery'", "'缺 '+gap+' 瓶，买 '+n+' 箱，到货后共 '+(s+n*p)+' 瓶'")}
    : '${t('Check your inputs', '请检查输入')}'
}
form.oninput=update
form.onreset=()=>queueMicrotask(update)
update()
</script></html>`

function reply(data) {
  const member = name => data.roster.find(person => person.name === name).id
  if (tool === 'team_propose') {
    if (data.roster.length === 2) {
      const hire = (name, role, brief) => ({
        op: 'create', manager_id: data.bot.my_id, name, role, brief,
      })
      return {
        action: 'team',
        text: t('I’ll own delivery. Sam will check the math and Riley will review the finished tool independently.', '我来负责交付。安排周航核对补货算法，许宁独立验收。你只需和我沟通。'),
        project_brief: t('Help the morning shift order the right number of cases, even when the café is offline.', '让咖啡店早班同事在没有网络时也能算出要订几箱牛奶。'),
        changes: [
          hire(t('Sam', '周航'), t('Developer', '开发'), t('Check the stock calculation and make sure orders round up to whole cases.', '检查库存和用量的计算规则，确保按整箱采购时不会少订。')),
          hire(t('Riley', '许宁'), t('Reviewer', '独立验收'), t('Verify the order independently, including full stock and invalid inputs.', '独立核对补货结果，检查库存充足和填错数字时的表现。')),
        ],
      }
    }
    if (data.question.includes(t('Harbor', '晴川'))) return {
      action: 'goal',
      title: t('Harbor Coffee edition', '晴川咖啡 · 门店版'),
      text: t('I’ll keep the original and make a copy. Riley will check that only the name changed.', '我会保留原版，另存一份给新店。许宁会对照两版，检查有没有其他变化。'),
      objective: t('Replace Corner Coffee with Harbor Coffee in the page title and heading. Keep everything else unchanged.', '将网页标题和页眉中的「巷口咖啡」改为「晴川咖啡」。其余文字、计算和样式保持不变。'),
      reviewer_id: member(t('Riley', '许宁')),
    }
    return {
      action: 'goal',
      title: t('Milk order calculator', '牛奶补货计算器'),
      text: t('I’ll use those numbers as defaults so the morning shift can try it right away.', '我会把这组数字设为默认值。早班只要改动库存和用量，就能知道要订几箱。'),
      objective: t('Round the shortage up to whole cases. Order zero if stock covers demand and reserves. Clear stale results when input is invalid.', '按库存、需求和安全库存计算缺口，向上取整到箱。库存足够时不补货，填错时清空结果。'),
      reviewer_id: member(t('Riley', '许宁')),
    }
  }
  assert.equal(tool, 'team_action')
  const revision = !!data.base
  const content = revision ? first.replaceAll(t('Corner Coffee', '巷口咖啡'), t('Harbor Coffee', '晴川咖啡')) : first
  if (data.kind === 'review') {
    assert.equal(data.bot.name, t('Riley', '许宁'))
    assert.equal(data.can_write_in_this_copy, false)
    assert.equal(readFileSync(file, 'utf8'), content)
    return {
      action: 'review', approved: true,
      text: revision
        ? t('Only the page title and heading changed. The original is intact.', '已逐字核对。只有标题和页眉两处店名改变，原版完整保留。')
        : t('Full stock gives zero cases. One bottle short gives one case. Clearing a field clears the result.', '库存刚好够时买 0 箱，只差一瓶时买 1 箱。填错数字后不会保留旧结果。'),
    }
  }
  if (data.bot.name === t('Sam', '周航')) {
    assert.equal(data.can_write_in_this_copy, false)
    assert.equal(readFileSync(file, 'utf8'), first)
    return { action: 'submit', text: t('The calculator rounds up to whole cases.', '补货量已按整箱向上取整。'), evidence: [t('Checked the order formula', '核对计算逻辑')] }
  }
  assert.equal(data.bot.name, t('Maya', '林岚'))
  assert.equal(data.can_write_in_this_copy, true)
  if (!revision && !data.accepted_results.length) {
    writeFileSync(file, first, { flag: 'wx' })
    return { action: 'delegate', target_id: member(t('Sam', '周航')), requires_write: false, text: t('Check the rounding for whole cases.', '核对整箱补货的计算规则。') }
  }
  assert.equal(readFileSync(file, 'utf8'), first)
  if (revision) writeFileSync(file, content)
  return {
    action: 'deliver', evidence: ['index.html'],
    text: revision
      ? t('**Harbor Coffee** has its own copy. The original still works for Corner Coffee.', '新店的计算器已改为 **晴川咖啡**。原版仍可打开，两家店各用自己的版本。')
      : t('Order **3 cases of milk** for tomorrow.\n\nYou need 22 bottles in all. You’re short 15. Three cases bring you to **25 bottles**.', '按明天的用量，早班需要补 **3 箱牛奶**。\n\n现有 7 瓶，明天要用 18 瓶，再留 4 瓶备用。缺口是 15 瓶，每箱 6 瓶，到货后共有 **25 瓶**。'),
    owner_summary: revision ? t('Both shops now have their own copy.', '新店版本已完成，原店版本保留。') : t('The offline calculator is ready. Change stock or demand to update the order.', '离线计算器已做好，早班可以直接试用。只要改动库存和用量，采购箱数会自动更新。'),
  }
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line)
  if (method === 'initialized') continue
  if (method === 'thread/start') {
    const cwd = realpathSync(params.cwd)
    assert.ok(cwd.startsWith(join(profile, 'team-workspaces') + '/'))
    file = join(cwd, 'index.html')
    tool = params.dynamicTools[0].name
    const writable = params.config['permissions.' + params.permissions].extends === ':workspace'
    send({ id, result: {
      thread: { id: threadId }, activePermissionProfile: { id: params.permissions },
      sandbox: { type: writable ? 'workspaceWrite' : 'readOnly', networkAccess: false },
      approvalPolicy: 'never',
    } })
  } else if (method === 'turn/start') {
    action = reply(JSON.parse(params.input[0].text.split('\n').at(-1)))
    send({ id, result: { turn } })
    send({ method: 'turn/started', params: { threadId, turn } })
    send({ id: 'stage', method: 'item/tool/call', params: { threadId, turnId: turn.id, tool, arguments: action } })
  } else if (id === 'stage') {
    assert.equal(result.success, true, JSON.stringify(result))
    send({ method: 'item/completed', params: { threadId, item: { id: 'reply', type: 'agentMessage', text: action.text } } })
    send({ method: 'turn/completed', params: { threadId, turn: { ...turn, status: 'completed' } } })
  } else {
    const defaults = {
      'account/read': { account: { type: 'chatgpt' }, requiresOpenaiAuth: true },
      initialize: {}, 'model/list': { data: [{ model: 'fixture', isDefault: true }] },
      'config/read': { config: {} }, 'mcpServerStatus/list': { data: [] },
    }
    assert.ok(Object.hasOwn(defaults, method), method)
    send({ id, result: defaults[method] })
  }
}
