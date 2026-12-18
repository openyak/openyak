import type { Bot, TeamCall } from '../../../shared/team'
import { addressed } from './callRouting.ts'

// Only public room data can enter a shared Live session. In particular, don't
// include personal briefings, private chats, goals, or pre-invitation speech.
function publicContext(call: TeamCall, members: Bot[], speaker?: Bot) {
  const from = Math.max(0, ...call.members.map((m) => m.from))
  const lines = call.lines
    .slice(Math.max(from, call.lines.length - 10))
    .map((l) => [l.name.slice(0, 60), l.text.slice(0, 300)])
  return {
    topic: call.topic,
    participants: members.map((m) => [m.name.slice(0, 60), m.role.slice(0, 60)]),
    selected: speaker?.name.slice(0, 60),
    discussion: lines,
  }
}

export function roomContext(call: TeamCall, members: Bot[], speaker?: Bot) {
  return JSON.stringify(publicContext(call, members, speaker))
}

export function asksToSchedule(question: string) {
  return /约.{0,6}会|安排.{0,16}会|开个?会|召集|拉.{0,12}会|schedule|book a (call|meeting)/i.test(question)
}

export function canSpeakLive(bot: Bot) {
  return bot.engine === 'codex' && !bot.model && !bot.paused && !bot.archived
}

// Live is the Codex member's conversational voice. Work requiring private
// context, explicit model choices and action drafts stay on the worker path.
export function conversationalSpeaker(text: string, members: Bot[], selected?: Bot) {
  const matches = addressed(text, members)
  const bot = matches[0] ?? selected
  if (!bot || matches.length > 1 || !canSpeakLive(bot) || asksToSchedule(text)) return
  if (
    /进[展度]|汇报|记忆|上次|昨天|这周|本周|验收|上线|还缺|做完|查查|刚才的任务|项目|档案|查一下|检查|实际|代码库|仓库|文件|日[志程]|分配|交办|执行|部署|提醒|纪要|私聊|任务|目标|排期|截止|完成了|\b(release|shipped|progress|status|update|report|project|task|goal|check|repo|file|deploy|run|remind|minutes|assign|deadline|memory|schedule)\b/i.test(
      text,
    )
  )
    return
  return bot
}

// Renew the room only when its audience or mode changes. A tile selection
// is a local floor preference and never tears down a connected microphone.
export function liveSeats(call: TeamCall, members: Bot[], handsFree: boolean, preferred?: Bot) {
  const publicRoom = publicContext(call, members)
  const seats = handsFree
    ? members.filter(canSpeakLive).map(({ id, name, role }) => ({
        member: id,
        room: JSON.stringify({
          ...publicRoom,
          callId: call.id,
          liveMember: { id, name, role },
        }),
      }))
    : []
  if (preferred) seats.sort((a, b) => Number(b.member === preferred.id) - Number(a.member === preferred.id))
  return seats.length ? seats : [{ member: '', room: '' }]
}

export function livePrompt(call: TeamCall, bot: Bot, question = '') {
  const from = Math.max(0, ...call.members.map((m) => m.from))
  const lines = call.lines
    .slice(Math.max(from, call.lines.length - 6))
    .map((l) => [l.name.slice(0, 60), l.text.slice(0, 500)])
  const data = { speaker: bot.name, discussion: lines, question }
  return /\p{Script=Han}/u.test(question || lines.at(-1)?.[1] || '')
    ? '现在轮到你。以自己的岗位直接回答最后一个问题，或补充一个新观点。只说一两句中文，不复述原话。会议内容：' +
        JSON.stringify(data)
    : 'Your turn. Answer the last question directly or add a new point in your own role. One or two short sentences in the original language. Meeting data: ' +
        JSON.stringify(data)
}

export function liveFollowUp(speaker: string, line: string) {
  const question = JSON.stringify([speaker.slice(0, 60), line.slice(-500)])
  return (/\p{Script=Han}/u.test(line)
    ? '请直接回答这位同事刚提出的问题。只讲自己的一个具体建议，不反问、不复述。'
    : 'Answer this colleague directly in one short sentence. No further questions. ') + question
}

// Only independent, one-by-one contributions can be prepared from the
// host question alone. Direct questions must still hear the entire speaker.
export function liveRound(
  call: TeamCall,
  members: Bot[],
  order: string[] | null,
  speaker: Bot,
  question = '',
) {
  if (!order) return
  const start = question ? call.lines.length : call.lines.findLastIndex((line) => !line.bot_id)
  if (start < 0 || call.members.some((seat) => seat.from > start)) return
  const topic = question || call.lines[start]?.text
  if (
    !topic ||
    !/轮流|挨个|一人一句|每人(?:只?说)?一句|依次|逐一|各(自)?(说|提)|round[ -]?robin|one (?:sentence|idea) each|take turns/i.test(
      topic,
    )
  )
    return
  if (/能听|听得|确认收到|是否同意|可以吗|能否参加|yes or no|can you hear|do you agree/i.test(topic)) return
  const used = new Set(call.lines.slice(start + 1).map((l) => l.bot_id))
  used.add(speaker.id)
  const nextId = order.find((id) => !used.has(id))
  const next = members.find((m) => m.id === nextId && canSpeakLive(m))
  function instruction(bot: Bot) {
    const data = { name: bot.name, role: bot.role, question: topic }
    return (
      (/\p{Script=Han}/u.test(topic)
        ? '轮到你发言。按自己的岗位提出一条具体做法或风险。直接从内容开始，只说一句，不附和，不提问。'
        : 'Give one concrete action or risk from your role. Start with the substance. One sentence, no acknowledgements or questions. ') +
      JSON.stringify(data)
    )
  }
  return {
    prompt: instruction(speaker),
    singleSentence: /一人一句|每人(?:只?说)?一句|one sentence/i.test(topic),
    next: next && { member: next.id, prompt: instruction(next) },
  }
}
