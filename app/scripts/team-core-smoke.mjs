// A complete Core/worker/SQLite round trip. Only --live calls a provider.
// --live --calls-only exercises two isolated read-only call turns.
// --live --proposals-only spends two Codex dialog turns and never launches work.
// --live --onboarding-only checks a fresh project with two read-only Codex turns.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
import process from 'node:process'
import console from 'node:console'

const root = fileURLToPath(new URL('../../', import.meta.url))
const dir = await mkdtemp(join(tmpdir(), 'openyak-team-'))
const live = process.argv.includes('--live')
const proposalsOnly = process.argv.includes('--proposals-only')
const reportsOnly = process.argv.includes('--reports-only')
const onboardingOnly = process.argv.includes('--onboarding-only')
const worker = join(root, 'app/out/main/runtime-worker.js')
const bin = process.env.OPENYAK_CORE_BIN || join(root, 'core/target/release/openyak-core')
const fixture = `
const lines = require('node:readline').createInterface({ input:process.stdin })
const send = data => console.log(JSON.stringify(data))
let turn, profile, refusal
function reply(text) {
  send({method:'runtime.part',params:{key:'reply',part:{type:'text',text}}})
  send({id:turn,result:{stopReason:'end_turn',...(profile.predictions?{prediction:'这条路线适合几岁的孩子？'}:{})}})
}
lines.on('line', line => {
 const { id, method, params, result }=JSON.parse(line)
 if(method==='session.open') {
    if(!params.team || params.sessionId) process.exit(2)
    profile=params.team
    send({id,result:{sessionId:params.taskId}})
 } else if(method==='turn.start') {
   turn=id
   const data=JSON.parse(params.input[0].text.split('\\n').at(-1))
   const member=role=>data.roster.find(m=>m.role===role).id
   refusal=data.goal==='refusal'||data.question==='refuse draft'
   if(data.question){
     const external=data.question==='external draft'
     if(profile.write || profile.tools) process.exit(5)
     if(data.bot.role==='项目负责人'){
       if(!profile.proposals || data.chat.length!==0 || data.bot.project_brief) process.exit(7)
       const changes=[{op:'create',name:'夏禾',role:'编辑',brief:'校对路线',manager_id:data.bot.my_id}]
       send({method:'team.action',id:'stage',params:{action:'team',text:'拟定首期分工',project_brief:'为亲子家庭制作周末指南，首期介绍滨河步道。',changes}})
       return
     }
     if(data.question==='第一期准备介绍哪里？只回复地点。'){
       if(!data.bot.project_brief.includes('滨河步道') || data.chat.length) process.exit(7)
       return reply('滨河步道')
     }
     if(data.question==='周报验收') {
       if(profile.proposals || data.chat.length || data.schedules || data.bot.role!=='CTO') process.exit(7)
       return reply('项目暂无进行中的目标。')
     }
     if(data.bot.role==='秘书'){
       if(!profile.proposals || !Array.isArray(data.schedules)) process.exit(7)
       const schedule = data.question.includes('取消')
        ? {op:'cancel',schedule_id:data.schedules[0].id}
        : {op:'create',bot_id:member('CTO'),time:'09:00',weekdays:[1],instruction:'周报验收',kind:'report'}
       send({method:'team.action',id:'stage',params:{action:'schedule',text:'周报安排',schedule}})
       return
     }
     if(data.question==='status?') return reply('reply '+data.bot.name)
     if(external ? profile.proposals : !profile.proposals) process.exit(5)
     if(data.question==='只优化冷启动'){
       const pending=data.recent_proposals.find(p=>p.status==='pending' && p.draft.action==='goal')
       send({method:'team.action',id:'stage',params:{...pending.draft,objective:pending.draft.objective+'只优化冷启动。'}})
       return
     }
     const proposal=data.question.includes('夏禾')
       ? {action:'team',text:'新增测试成员',changes:[{op:'create',name:'夏禾',role:'QA',brief:'独立验证性能回归。',manager_id:member('PM')}]}
       : {action:'goal',text:'建议改进启动速度',title:'优化启动速度',objective:'测量启动时间，改进并对比前后数据。'}
     send({method:'team.action',id:external?'external':'stage',params:proposal})
     return
   }
   if(data.goal.startsWith('delivery-')){
     const fs=require('fs')
     const old=fs.existsSync('index.html')?fs.readFileSync('index.html','utf8'):''
     let action
     if(data.kind==='review'){
       if(profile.write || old!==data.goal) process.exit(8)
       // Simulate a local edit between submission and an otherwise valid approval.
       if(data.goal==='delivery-first' && data.work_version===1) fs.writeFileSync('index.html','interference')
       action={action:'review',approved:true,text:'checked '+old}
     } else {
       if(data.goal==='delivery-check') {
         if(profile.write || old!=='delivery-first') process.exit(9)
       } else {
         if(!profile.write || (data.goal==='delivery-next' && old!=='delivery-first')) process.exit(10)
         fs.writeFileSync('index.html',data.goal)
       }
       action={action:'deliver',text:'index.html',evidence:['index.html']}
     }
     send({method:'team.action',id:'stage',params:action})
     return
   }
   if(data.goal.startsWith('article-')){
      const submitted={action:data.root?'deliver':'submit',text:'article reviewed',evidence:['story.md']}
      let editorial
      if(data.kind==='review'){
        const article=require('fs').readFileSync('story.md','utf8')
        editorial={action:'review',approved:article===data.goal,text:'verified '+article}
      } else if(data.accepted_results.length) editorial=submitted
      else if(data.bot.role==='主编') editorial={action:'delegate',text:'plan',target_id:member('策划')}
      else if(data.bot.role==='策划') editorial={action:'delegate',text:'write',target_id:member('撰稿'),reviewer_id:member('核查员')}
      else {
        if(!data.can_write_in_this_copy) process.exit(4)
        require('fs').writeFileSync('story.md',data.goal)
        editorial=submitted
      }
      send({method:'team.action',id:'stage',params:editorial})
      return
   }
   const deliver={action:data.root?'deliver':'submit',text:'verified '+data.bot.role,evidence:['team.txt']}
   let action
   if(data.goal==='interrupt')return
   if(data.goal==='no proof'){send({id,result:{stopReason:'end_turn'}});return}
   if(data.goal==='refusal') action=deliver
   else if(data.kind==='ask') action={action:'reply',text:'response'}
   else if(data.kind==='review') action={action:'review',approved:data.work_version>1,text:'checked'}
   else if(data.accepted_results.length) action=deliver
   else if(data.bot.role==='CTO')action={action:'delegate',text:'plan',target_id:member('PM')}
   else if(data.bot.role==='PM')action={action:'delegate',text:'do',target_id:member('开发'),reviewer_id:member('QA')}
   else if(!data.confirmed_decisions.length) action={action:'escalate',text:'choose',options:['yes','no']}
   else if(data.work_version===1&&!data.instruction.includes('response')) action={action:'ask',text:'consult',target_id:member('PM')}
   else {require('fs').writeFileSync('team.txt','version '+data.work_version);action=deliver}
   send({method:'team.action',id:'stage',params:action})
 } else if(id==='external') {
   if(result.ok!==false)process.exit(6)
   reply('external draft blocked')
 } else if(id==='stage') {
   if(!result.ok){send({id:turn,error:{message:result.error}});return}
   send({id:turn,result:{stopReason:refusal?'refusal':'end_turn'}})
 }
})
`
let child,
  counter = 0,
  project_id
const pending = new Map()
const predictions = []
function start() {
  const runtimes = live
    ? { codex: { command: process.execPath, args: [worker, 'codex'] } }
    : Object.fromEntries(
        ['claude', 'codex'].map((engine) => [engine, { command: process.execPath, args: ['-e', fixture] }]),
      )
  child = spawn(bin, ['--data-dir', dir, '--runtimes', JSON.stringify(runtimes)], {
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  createInterface({ input: child.stdout }).on('line', (line) => {
    const m = JSON.parse(line)
    if (m.method) {
      if (m.method === 'team.prediction') predictions.push(m.params)
      if (m.id)
        child.stdin.write(
          JSON.stringify({ id: m.id, result: { action: 'cancel', option_id: null } }) + '\n',
        )
      return
    }
    const { resolve, reject } = pending.get(m.id)
    pending.delete(m.id)
    if (m.error) reject(new Error(m.error.message))
    else resolve(m.result)
  })
  child.once('exit', () => {
    for (const { reject } of pending.values()) reject(new Error('Core exited'))
    pending.clear()
  })
}
function request(method, params = {}) {
  const id = ++counter
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    child.stdin.write(JSON.stringify({ id, method, params: { project_id, ...params } }) + '\n')
  })
}
async function stop() {
  if (child.exitCode !== null) return
  const exited = once(child, 'exit')
  child.stdin.end()
  await exited
}
async function wait(predicate, allowFailure = false) {
  let last = ''
  const end = Date.now() + (live ? 480000 : 40000)
  while (Date.now() < end) {
    const data = await request('team.snapshot')
    const status = data.goals.map((g) => g.status + ' ' + g.turns + ' ' + g.summary).join(' / ')
    if (status !== last) {
      console.log(status.slice(0, 450))
      last = status
    }
    if (predicate(data)) return data
    if (!allowFailure && data.goals.some((g) => g.status === 'failed' || g.status === 'paused'))
      throw new Error(status)
    await sleep(live ? 800 : 125)
  }
  throw new Error('Timeout ' + last)
}
async function exerciseCalls() {
  project_id = (await request('project.managed', {name:'Call test'})).id
  const {bots} = await request('team.bootstrap')
  const call_id = 'test-call'
  await request('team.call',{op:'start',call_id,topic:'周五验收',members:bots.map(b=>b.id)})
  for(const [index, text] of ['请只用一句话复述决定，周五只验收，不发布。','请安排明天上午九点开验收会，邀请林岚和程悦。'].entries()) {
    const started = Date.now()
    await request('team.call',{op:index?'plan':'say',call_id,client_id:'turn-'+index,bot_id:bots[index].id,text})
    const state = await wait(s=>s.attempts.every(a=>!['queued','running'].includes(a.status)))
    const attempt = state.attempts.at(-1)
    assert.equal(attempt.status,'done',attempt.error)
    assert.equal(attempt.write,false)
    assert.equal(state.calls.length,1)
    assert.equal(state.calls[0].lines.at(-1).bot_id,bots[index].id)
    console.log('Call turn',index+1,Date.now()-started,'ms',state.calls[0].lines.at(-1).text)
    if(index)assert.equal(state.calls[0].plan?.ids.length,2)
    assert.equal(state.goals.length+state.proposals.length,0)
  }
  await request('team.call',{op:'end',call_id})
}
async function exerciseOnboarding() {
  if (!live) {
    await request('team.language', { language: 'en' })
    await assert.rejects(request('team.language', { language: 'xx' }), /Unsupported language/)
    project_id = (await request('project.managed', { name: 'Existing team' })).id
    const existing = await request('team.bootstrap')
    assert.deepEqual(existing.bots.map(bot => bot.name), ['Maya', 'Alex'])
    await request('team.language', { language: 'zh-CN' })
    assert.deepEqual(await request('team.bootstrap'), existing)
  }
  project_id = (await request('project.managed', { name: '周末指南' })).id
  const [first, second] = await Promise.all([request('team.bootstrap'), request('team.bootstrap')])
  if (!live) assert.deepEqual(first.bots.map(bot => bot.name), ['林岚', '程悦'])
  assert.deepEqual(first, second)
  assert.equal(first.messages.length, 1)
  assert.match(first.messages[0].text, /周末指南/)
  assert.equal(first.bots.length, 2)
  assert.equal(first.attempts.length + first.schedules.length, 0)
  const lead = first.bots.find(b => b.system_role === 'lead')
  const secretary = first.bots.find(b => b.system_role === 'secretary')
  assert.equal(first.settings.default_bot_id, lead.id)
  const chat = async (bot, text) => {
    const client_id = 'intro-' + bot.id
    await request('dialog.send', { bot_id: bot.id, client_id, text, predictions: true })
    const state = await wait(s => s.attempts.every(a => !['queued', 'running'].includes(a.status)))
    assert.equal(state.attempts.at(-1).status, 'done', state.attempts.at(-1).error)
    return state
  }
  const draft = await chat(lead, '想做一份给亲子家庭的周末指南，首期介绍滨河步道。请把项目方向和首期主题写进项目档案，同时帮我找一位名叫夏禾的编辑向你汇报，放在同一份方案里给我确认。')
  assert.equal(draft.bots.length, 2)
  assert.equal(draft.project_brief, '')
  assert.equal(predictions.length, 0)
  assert.equal(draft.proposals[0]?.action, 'team', draft.messages.at(-1).text)
  assert.match(draft.proposals[0].project_brief ?? '', /滨河步道/)
  const applied = await request('proposal.resolve', { proposal_id: draft.proposals[0].id, approve: true })
  assert.equal(applied.bots.length, 3)
  assert.equal(applied.bots.find(b => b.name === '夏禾')?.manager_id, lead.id)
  assert.equal(applied.project_brief, draft.proposals[0].project_brief)
  assert.equal(applied.goals.length, 0)
  await assert.rejects(request('team.brief', { project_brief: '过期编辑', revision: 0 }))
  await stop()
  start()
  assert.deepEqual(await request('team.bootstrap'), applied)
  const reply = await chat(secretary, '第一期准备介绍哪里？只回复地点。')
  assert.match(reply.messages.at(-1).text, /滨河步道/)
  assert.doesNotMatch(reply.messages.at(-1).text, /next_prompt|这条路线适合几岁的孩子/)
  if (!live) assert.deepEqual(predictions, [{
    project_id, bot_id: secretary.id, client_id: 'intro-' + secretary.id, text: '这条路线适合几岁的孩子？',
  }])
  assert.equal(reply.attempts.length, 2)
  assert.equal(reply.proposals.length, 1)
  console.log(live ? 'Live Codex onboarding passed' : 'Deterministic onboarding passed')
}
async function exerciseDelivery() {
  project_id = (await request('project.managed', { name: 'Continuity' })).id
  const { bots, managed } = await request('team.bootstrap')
  assert.equal(managed, true)
  const create = async (text, options) => {
    await request('goal.create', { bot_id: bots[0].id, client_id: text, text, ...options })
    return wait(s => s.goals.at(-1).status === 'delivered')
  }
  const first = await create('delivery-first', { reviewer_id: bots[1].id })
  const v1 = first.goals[0]
  assert.equal(first.work[0].rework, 1)
  assert.equal(first.work[0].review_note, 'checked delivery-first')
  assert.equal(first.attempts.filter(a => a.kind === 'review' && a.write === false).length, 2)
  assert.deepEqual(v1.artifacts, ['index.html'])
  assert.match(v1.artifact_hashes['index.html'], /^[a-f0-9]{64}$/)
  await stop()
  await writeFile(join(v1.workspace, 'index.html'), 'edited after publication')
  start()
  const check = await create('delivery-check', { read_only: true })
  assert.equal(check.goals.at(-1).base_goal_id, v1.id)
  assert.deepEqual(check.goals.at(-1).artifacts, [])
  const next = await create('delivery-next', { reviewer_id: bots[1].id })
  const v2 = next.goals.at(-1)
  assert.equal(v2.base_goal_id, v1.id)
  assert.notEqual(v2.workspace, v1.workspace)
  assert.notEqual(v2.delivery_hash, v1.delivery_hash)
  assert.equal(await readFile(join(v2.workspace, 'index.html'), 'utf8'), 'delivery-next')
  assert.equal(await readFile(join(v1.workspace, 'index.html'), 'utf8'), 'edited after publication')
  console.log('Reviewed delivery, automatic rework and continued version passed')
}
async function exerciseProposals() {
  project_id = (await request('project.managed', { name: 'Proposal smoke' })).id
  const { bots } = await request('team.template', { template: 'engineering', engine: 'codex' })
  const [cto, pm] = bots
  const hire = '请新增一位名为夏禾的 Bot，岗位为 QA，直属上级是 PM 乔安，职责是独立验证性能回归。把这项团队调整发给我确认。'
  const improve = '请拟定一个可交办的项目改进目标，优化启动速度并对比优化前后的数据。由你负责，发给我确认。'
  async function chat(client_id, text, expected = 'done') {
    const queued = await request('dialog.send', { bot_id: cto.id, text, client_id })
    const id = queued.attempts.at(-1).id
    const attempt = (state) => state.attempts.find((a) => a.id === id)
    const state = await wait((s) => !['queued', 'running'].includes(attempt(s).status))
    assert.equal(attempt(state).status, expected, attempt(state).error)
    assert.equal(state.goals.length, 0)
    return state
  }
  const resolve = (proposal_id, approve) => request('proposal.resolve', { proposal_id, approve })
  if (!live) {
    const plain = await chat('ordinary', 'status?')
    assert.equal(plain.messages.at(-1).text, 'reply ' + cto.name)
    assert.equal(plain.proposals.length, 0)
    const external = await chat('external:probe', 'external draft')
    assert.equal(external.messages.at(-1).text, 'external draft blocked')
    const refused = await chat('refused', 'refuse draft', 'failed')
    assert.match(refused.attempts.at(-1).error, /refusal/)
    assert.equal(refused.proposals.length, 0)
    const stale = (await chat('stale', hire)).proposals.at(-1)
    await request('bot.update', { bot_id: pm.id, bot: { name: '乔安二号' } })
    await assert.rejects(resolve(stale.id, true))
    await request('bot.update', { bot_id: pm.id, bot: { name: pm.name } })
  }
  const draft = await chat('hire', hire)
  assert.equal(draft.bots.length, bots.length)
  const team = draft.proposals.at(-1)
  assert.equal(team?.action, 'team', draft.messages.at(-1).text)
  assert.equal(team.status, 'pending')
  assert.equal(team.bot_id, cto.id)
  await stop()
  start()
  const pendingCount = async () =>
    (await request('team.portfolio')).find((p) => p.project_id === project_id).pending
  assert.equal(await pendingCount(), 1)
  const applied = await resolve(team.id, true)
  assert.equal(applied.proposals.at(-1).status, 'applied')
  assert.equal(applied.bots.length, bots.length + 1)
  const member = applied.bots.find((bot) => bot.name === '夏禾')
  assert.equal(member?.manager_id, pm.id)
  assert.equal(member.role, 'QA')
  assert.equal(member.write, false)
  assert.equal(member.engine, 'codex')
  await assert.rejects(resolve(team.id, true))
  const plan = await chat('improve', improve)
  const goal = plan.proposals.at(-1)
  assert.equal(goal?.action, 'goal', plan.messages.at(-1).text)
  assert.equal(goal.status, 'pending')
  const ignored = await resolve(goal.id, false)
  assert.equal(ignored.proposals.at(-1).status, 'dismissed')
  assert.equal(ignored.goals.length, 0)
  await assert.rejects(resolve(goal.id, true))
  assert.equal(await pendingCount(), 0)
  if (!live) {
    const prior = (await chat('prior', improve)).proposals.at(-1)
    const revised = (await chat('revise', '只优化冷启动')).proposals.at(-1)
    assert.equal(revised.objective, prior.objective + '只优化冷启动。')
    assert.equal(await pendingCount(), 1)
    await assert.rejects(resolve(prior.id, true))
    // Approving a draft must never authorize work in a different directory.
    const path = await mkdtemp(join(dir, 'new-source-'))
    await request('project.update', { name: 'Proposal smoke', path })
    await assert.rejects(resolve(revised.id, true))
    assert.equal(await pendingCount(), 0)
  }
  console.log(live ? 'Live Codex proposals passed' : 'Deterministic proposals passed')
}
async function exerciseReports() {
  project_id = (await request('project.managed', { name: 'Weekly report sample' })).id
  const [cto] = (await request('team.template', { template: 'engineering', engine: 'codex' })).bots
  const team = await request('bot.create', {
    bot: { name: '程悦', role: '秘书', brief: '协助项目所有者协调汇报。', engine: 'codex' },
  })
  const secretary = team.bots.at(-1)
  const ask = async (text, client_id) => {
    const sent = await request('dialog.send', { bot_id: secretary.id, text, client_id })
    const worker = sent.attempts.at(-1).id
    const done = await wait((s) =>
      s.attempts.some((a) => a.id === worker && ['done', 'failed'].includes(a.status)))
    const proposal = done.proposals.at(-1)
    assert.equal(proposal?.status, 'pending', done.messages.at(-1).text)
    assert.equal(proposal.action, 'schedule')
    return done
  }
  const approve = (state) => request('proposal.resolve', { proposal_id: state.proposals.at(-1).id, approve: true })
  const draft = await ask('让 CTO 每周一给我汇报项目进展，重点讲风险和需决策事项。', 'weekly')
  assert.equal(draft.schedules.length, 0)
  const approved = await approve(draft)
  const [plan] = approved.schedules
  assert.equal(plan.kind, 'report')
  assert.equal(plan.bot_id, cto.id)
  assert.deepEqual(plan.weekdays, [1])
  assert.equal(plan.time, '09:00')
  assert.equal(approved.goals.length, 0)
  await stop()
  // Only this disposable fixture is changed. Simulate waking after missing
  // several Mondays without changing the system clock or waiting a week.
  const db = new DatabaseSync(join(dir, 'openyak.db'))
  try {
    const row = db.prepare('SELECT body FROM team_state WHERE project_id=?').get(project_id)
    const body = JSON.parse(row.body)
    body.schedules[0].next_at = '2020-01-06T14:00:00Z'
    db.prepare('UPDATE team_state SET next_due=0,body=? WHERE project_id=?').run(JSON.stringify(body), project_id)
  } finally {
    db.close()
  }
  start()
  const delivered = await wait((s) => s.messages.some((m) => m.client_id.startsWith('schedule:')))
  const reports = delivered.messages.filter((m) => m.client_id.startsWith('schedule:'))
  assert.equal(reports.length, 1)
  assert.equal(reports[0].role, 'bot', reports[0].text)
  assert.equal(reports[0].bot_id, cto.id)
  assert.equal(delivered.goals.length, 0)
  assert.equal(delivered.attempts.at(-1).write, false)
  assert.equal(delivered.events.at(-1).kind, 'digest')
  const next = new Date(delivered.schedules[0].next_at)
  assert.ok(next.getTime() > Date.now())
  assert.deepEqual([next.getDay(), next.getHours(), next.getMinutes()], [1, 9, 0])
  const cancellation = await ask('请取消这份 CTO 每周一的周报。', 'cancel-report')
  assert.equal(cancellation.proposals.at(-1).schedule.op, 'cancel')
  assert.deepEqual((await approve(cancellation)).schedules, [])
  console.log(live ? 'Live Codex secretary and CTO report passed' : 'Deterministic weekly report passed')
}
async function exerciseWork() {
  const project = await request('project.managed', { name: 'Team smoke' })
  project_id = project.id
  await writeFile(join(project.path, 'input.txt'), 'input')
  const initial = await request('team.template', { template: 'engineering', engine: 'codex' })
  const [cto, pm, dev, qa] = initial.bots
  if (!live) await request('bot.update', { bot_id: pm.id, bot: { engine: 'claude' } })
  await assert.rejects(request('bot.update', { bot_id: cto.id, bot: { manager_id: dev.id } }), /成环/)
  const text = live
    ? '仅在当前副本制作 team.txt，内容为 openyak-team-ok。CTO 先委派 PM，PM 用 delegate 委派开发，并设置 QA 为 reviewer_id。开发写完后 submit，QA 读取核对后 review。PM 收到验收结果后 submit，CTO 汇总 deliver。无需发布、联网、改其他文件或询问用户。'
    : 'team test'
  const send = { bot_id: cto.id, text, client_id: 'primary' }
  await request('goal.create', send)
  assert.equal((await request('goal.create', send)).goals.length, 1)
  if (!live) {
    const waiting = await wait((s) => s.decisions[0]?.status === 'open')
    await stop()
    start()
    const decision_id = waiting.decisions[0].id
    await request('decision.resolve', { decision_id, answer: 'yes' })
    await assert.rejects(request('decision.resolve', { decision_id, answer: 'no' }))
  }
  const result = await wait((s) => s.goals[0].status === 'delivered')
  const goal = result.goals[0]
  console.log(
    'Attempts:',
    result.attempts.map((a) => [a.engine, a.kind, a.status]),
  )
  for (const b of [cto, pm, dev, qa]) assert(result.attempts.some((a) => a.bot_id === b.id))
  assert.equal(
    (await readFile(join(goal.workspace, 'team.txt'), 'utf8')).trim(),
    live ? 'openyak-team-ok' : 'version 2',
  )
  await assert.rejects(readFile(join(project.path, 'team.txt')))
  assert.equal((await request('task.list')).length, 0)
  assert.equal(result.messages.filter((m) => m.role === 'bot').length, 1)
  await assert.rejects(request('chat.retry', { task_id: result.attempts[0].task_id }))
  if (!live) {
    assert.equal(result.work.find((w) => w.bot_id === dev.id).rework, 1)
    for (const bot of [cto, qa])
      await request('dialog.send', { bot_id: bot.id, text: 'status?', client_id: bot.id })
    const answered = await wait((s) => s.messages.filter((m) => m.text.startsWith('reply ')).length === 2)
    assert.equal(answered.goals.length, 1)
    for (const problem of ['refusal', 'no proof', 'interrupt']) {
      const { goals } = await request('goal.create', { ...send, text: problem, client_id: problem })
      const id = goals.at(-1).id
      if (problem === 'interrupt') {
        await wait((s) => s.goals.at(-1).status === 'running', true)
        await stop()
        start()
      }
      await wait((s) => s.goals.at(-1).status === 'failed', true)
      await request('goal.cancel', { goal_id: id })
    }
    const newsroom = await request('project.managed', { name: 'Editorial' })
    project_id = newsroom.id
    await assert.rejects(request('team.diagnostics', { task_id: result.attempts[0].task_id }))
    const editorial = await request('team.template', { template: 'editorial', engine: 'claude' })
    for (const text of ['article-one', 'article-two']) {
      await request('goal.create', { bot_id: editorial.bots[0].id, text, client_id: text })
    }
    const stories = await wait(
      (s) => s.goals.length === 2 && s.goals.every((g) => g.status === 'delivered'),
    )
    assert.notEqual(stories.goals[0].workspace, stories.goals[1].workspace)
    for (const story of stories.goals) {
      assert.equal(await readFile(join(story.workspace, 'story.md'), 'utf8'), story.objective)
      assert(
        stories.attempts.some((a) => a.goal_id === story.id && a.kind === 'review' && a.status === 'done'),
      )
    }
    await assert.rejects(readFile(join(newsroom.path, 'story.md')))
  }
  console.log(live ? 'Live Codex team passed' : 'Deterministic team passed')
}
try {
  start()
  const callsOnly = process.argv.includes('--calls-only')
  if(callsOnly) {
    assert(live, 'Use --live --calls-only for the two Codex call turns')
    await exerciseCalls()
  }
  const all = !callsOnly && !onboardingOnly && !reportsOnly && !proposalsOnly
  if (onboardingOnly || (all && !live)) await exerciseOnboarding()
  if (all && !live) await exerciseDelivery()
  if (reportsOnly || (all && !live)) await exerciseReports()
  if (proposalsOnly || (all && !live)) await exerciseProposals()
  if (all) await exerciseWork()
} finally {
  await stop()
  if (!process.argv.includes('--keep')) await rm(dir, { recursive: true, force: true })
  else console.log(dir)
}
