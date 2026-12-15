#!/usr/bin/env node
// Codex app-server double for the desktop proposal flow. Each attempt has its own process.
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import console from 'node:console'
import process from 'node:process'
import { createInterface } from 'node:readline'

const send = (message) => console.log(JSON.stringify(message))
const threadId = 'team-thread'
const turn = { id: 'team-turn' }
let tool
let action

function onboarding(data) {
  if (tool === 'team_action') {
    assert.equal(data.goal, '请拟一个首期标题。')
    assert.match(data.bot.project_brief, /两百字/)
    return {
      action: 'deliver',
      text: '沿着滨河步道，和孩子一起找春天',
      owner_summary: '首期标题已定为《沿着滨河步道，和孩子一起找春天》。下一步可以开始写正文。',
      evidence: ['首期标题已拟定，包含地点和亲子活动。'],
    }
  }
  assert.equal(tool, 'team_propose')
  assert.equal(data.project, '周末漫游')
  if (data.bot.role === '秘书') {
    assert.match(data.bot.project_brief, /两百字/)
    assert.equal(data.goals[0].status, 'delivered')
    return { text: '首期标题已交付，接下来可以请编辑按两百字的篇幅写正文。' }
  }
  if (data.question.includes('两百字')) {
    assert.match(data.bot.project_brief, /每期只推荐一条路线/)
    return {
      action: 'brief',
      text: '我会把篇幅限制补进项目档案，保留之前的选题要求。',
      project_brief: data.bot.project_brief + '\n每期控制在两百字以内。',
    }
  }
  assert.equal(data.roster.length, 2)
  assert.equal(data.bot.project_brief, '')
  return {
    action: 'team',
    text: '我来协调选题和交付，建议请田禾负责把路线整理成家长能直接使用的指南。',
    project_brief: '**目标**  为亲子家庭制作周末出游指南。\n\n**首期选题**  滨河步道。',
    changes: [{
      op: 'create', name: '田禾', role: '编辑', manager_id: data.bot.my_id,
      brief: '撰写亲子出游指南，核对路线信息和用时。',
    }],
  }
}

function guided(data) {
  if (data.kind === 'review') return {action:'review', approved:true, text:'路线与预算已核对。'}
  if (data.kind === 'work') {
    assert.match(data.goal, /80元/)
    assert.match(data.goal, /公交/)
    if (data.scope_version === 1) return {action:'escalate',text:'需要保留返程时间吗？',options:['保留','不必']}
    assert.match(data.goal, /100字/)
    return {action:'deliver',text:'公交半日游清单已完成。', owner_summary:'交付了百字清单。', evidence:['公交，80元以内']}
  }
  if (data.question.includes('只能坐公交')) return {text:'可以做一份半日游清单。'}
  if (data.question.includes('刚才')) {
    assert.ok(data.chat.some(m=>m.text.includes('80元')))
    return {action:'team',text:'建议请一位同事独立检查。',project_brief:'周末出行',changes:[
      {op:'create',name:'方晴',role:'QA',manager_id:data.bot.my_id,brief:'独立检查路线与预算'}
    ], next_step:{title:'周末路线',objective:'只坐公交，预算80元的半日游。',reviewer_id:'new:0'}}
  }
  if (data.question.includes('100字')) {
    const [goal] = data.goals
    return {action:'control',text:'收短内容。',op:'update',version:goal.version,target_id:goal.id,
      objective:goal.objective+'限制100字。'}
  }
  if (data.question.includes('提醒')) return {action:'schedule',text:'只提醒一次。',
    schedule:{op:'create',kind:'reminder',bot_id:data.bot.my_id,instruction:'查看清单',once_at:new Date(Date.now()+6000).toISOString()}}
  if (data.question.includes('转给')) return {action:'handoff',target_id:data.roster.find(b=>b.system_role==='lead').id,
    text:'只转交下方内容。',instruction:'请说明返程安排。'}
  return {text:'返程也可以乘公交。'}
}

function reply(data) {
  if (data.project === '周末漫游' || data.bot.role === '项目负责人') return onboarding(data)
  if (!tool) {
    assert.equal(data.bot.role, 'CTO')
    assert.match(data.question, /本周风险/)
    assert.deepEqual(data.chat, [])
    assert.equal(data.goals[0].status, 'delivered')
    return { text: '启动体验分析已交付。建议先验证并行读取配置的效果，目前没有需要你决定的事项。' }
  }
  if (!data.question) {
    assert.equal(tool, 'team_action')
    assert.equal(data.goal, '梳理项目启动流程，给出两项加速建议。')
    return {
      action: 'deliver',
      text: '建议并行读取配置，并延后加载非首屏内容。',
      evidence: ['启动流程分析'],
    }
  }
  assert.equal(tool, 'team_propose')
  if (data.bot.role === '秘书') {
    const cto = data.roster.find((member) => member.role === 'CTO')
    if (data.question.includes('每周一')) {
      assert.equal(data.schedules.length, 0)
      return {
        action: 'schedule',
        text: '建议由林岚每周一发一份简短的项目周报，方便你安排本周工作。',
        schedule: {
          op: 'create', bot_id: cto.id, kind: 'report', time: '09:00', weekdays: [1],
          instruction: '总结上周交付，列出本周风险和需要我决定的事。',
        },
      }
    }
    assert.equal(data.schedules.length, 1)
    const [existing] = data.schedules
    assert.equal(existing.bot_id, cto.id)
    if (data.question.includes('每周二')) {
      return {
        action: 'schedule',
        text: '周报改到周二上午十点，汇报人和内容不变。',
        schedule: { op: 'update', schedule_id: existing.id, time: '10:00', weekdays: [2] },
      }
    }
    assert.ok(data.question.includes('取消'))
    return {
      action: 'schedule',
      text: '确认后，林岚会停止发送这份周报。',
      schedule: { op: 'cancel', schedule_id: existing.id },
    }
  }
  if (data.question.includes('体验组')) {
    return {
      action: 'team',
      text: '建议由云帆负责体验组，协调用户研究与设计工作。',
      changes: [
        { op: 'create', name: '云帆', role: '体验负责人', manager_id: data.bot.my_id, brief: '制定体验改进计划，协调设计与验证。' },
        { op: 'create', name: '舒然', role: '设计师', manager_id: 'new:0', brief: '设计交互流程，验证改版效果。' },
        { op: 'update', bot_id: data.roster.find((b) => b.name === '陆遥').id, manager_id: 'new:0' },
      ],
    }
  }
  if (data.question.includes('启动')) {
    return {
      action: 'goal',
      text: '我可以先梳理启动流程，给出改进建议，供你评估。',
      title: '优化启动体验',
      objective: '梳理项目启动流程，给出两项加速建议。',
    }
  }
  const manager = data.roster.find((member) => member.role === 'PM')
  const research = data.question.includes('研究')
  return {
    action: 'team',
    text: research ? '建议让陆遥加入乔安的团队，负责用户研究。' : '建议给乔安增加一位设计师。',
    changes: [
      {
        op: 'create',
        manager_id: manager.id,
        name: research ? '陆遥' : '林熙',
        role: research ? '用户研究员' : '产品设计师',
        brief: research ? '整理用户反馈，跟踪新手引导的主要问题。' : '设计核心使用流程。',
      },
    ],
  }
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line)
  if (method === 'initialized') continue
  const marker = name => join(process.env.CODEX_HOME || '.', name)
  if (method === 'account/read' && existsSync(marker('simulate-signed-out'))) {
    send({id, result:{account:null, requiresOpenaiAuth:true}})
    continue
  }
  if (method === 'account/login/start') {
    assert.equal(params.type,'chatgpt')
    send({id,result:{type:'chatgpt',authUrl:'https://auth.openai.com/test-login'}})
    continue
  }
  if (id === 'stage') {
    assert.equal(result.success, true, JSON.stringify(result))
    send({
      method: 'item/completed',
      params: { threadId, item: { id: 'reply', type: 'agentMessage', text: action.text } },
    })
    send({ method: 'turn/completed', params: { threadId, turn: { ...turn, status: 'completed' } } })
  } else if (method === 'thread/start') {
    tool = params.dynamicTools?.[0].name
    const writable = params.config['permissions.' + params.permissions].extends === ':workspace'
    if (tool) assert.equal(params.dynamicTools.length, 1)
    if (!tool || tool === 'team_propose') {
      assert.equal(writable, false)
      assert.equal(params.config['features.shell_tool'], false)
      assert.deepEqual(params.environments, [])
    }
    send({
      id,
      result: {
        thread: { id: threadId },
        activePermissionProfile: { id: params.permissions },
        sandbox: { type: writable ? 'workspaceWrite' : 'readOnly', networkAccess: false },
        approvalPolicy: 'never',
      },
    })
  } else if (method === 'turn/start') {
    const schema = params.outputSchema
    if (schema) {
      assert.equal(tool, 'team_propose')
      assert.equal(schema.type, 'object')
      assert.equal(schema.properties.answer.type, 'string')
      assert.deepEqual(schema.properties.next_prompt.type, ['string', 'null'])
      assert.deepEqual(schema.required, ['answer', 'next_prompt'])
    }
    const data = JSON.parse(params.input[0].text.split('\n').at(-1))
    if (data.question === '连接测试' && !existsSync(marker('failed-once'))) {
      writeFileSync(marker('failed-once'),'')
      send({id,error:{code:-32000,message:'401 Unauthorized: test-secret'}})
      continue
    }
    action = existsSync(marker('guided-flow')) ? guided(data) : reply(data)
    send({ id, result: { turn } })
    send({ method: 'turn/started', params: { threadId, turn } })
    if (tool && action.action) {
      send({ id: 'stage', method: 'item/tool/call', params: { threadId, turnId: turn.id, tool, arguments: action } })
    } else {
      const text = schema
        ? JSON.stringify({ answer: action.text, next_prompt: '请帮我列出首期正文的三个要点。' })
        : action.text
      send({ method: 'item/completed', params: { threadId, item: { id: 'report', type: 'agentMessage', text } } })
      send({ method: 'turn/completed', params: { threadId, turn: { ...turn, status: 'completed' } } })
    }
  } else {
    const responses = {
      'account/read': { account: { type: 'chatgpt' }, requiresOpenaiAuth: true },
      initialize: {},
      'model/list': { data: [{ model: 'fixture', isDefault: true }] },
      'config/read': { config: {} },
      'mcpServerStatus/list': { data: [] },
    }
    assert.ok(Object.hasOwn(responses, method), method)
    send({ id, result: responses[method] })
  }
}
