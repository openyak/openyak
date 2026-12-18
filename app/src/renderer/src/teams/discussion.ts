import type { Bot, TeamCall } from '../../../shared/team'
import { addressed, nameMentions } from './callRouting.ts'

const all =
  /全员|大家|每个人|每位|每人|所有人|各位|轮流|挨个|逐一|一人一句|依次|都说说|你们都|\b(everyone|everybody|all of you|each of you|round[ -]?robin|go around)\b/i
const exchange =
  /讨论|商量|交流|对齐|互相|相互|聊聊|辩论|问问|去问|去找|请教|沟通|接着说|回应|\b(discuss|debate|ask|talk to|weigh in|respond to|coordinate with)\b/i
const ask = /[?？]|请|能否|说说|补充|怎么看|呢[。 ]?$|\b(please|what|your turn|can you)\b/i
const solo = /只让|仅由|只要.{0,12}回答|只有你|其他人.{0,3}(别|不要)|\b(only|just you)\b/i
const courtesy = /^(大家)?(谢谢(大家)?|好的?|嗯|你好|好|thanks?( everyone)?|hello( everyone)?|ok)[。！.! ]*$/i
const onePeer = /(?:点名[请前]?|请|找|问|邀请)(?:一位|一个|1位|1个)(?:其他)?(?:同事|成员|队友)|\b(?:ask|invite|pick) (?:one|a) (?:other )?(?:colleague|teammate|team member)\b/i

function invitations(text: string, members: Bot[]) {
  const parts = text.split(
    /(?:问一下|问问|想问(?:一下|问)?|请问(?:一下)?|请教|请|有请|让|麻烦|交给|轮到|去找|和|跟|、|\b(?:ask|invite|please|and|over to|talk to)\b)\s*/i,
  )
  return parts
    .slice(1)
    .map((part) => addressed(part, members))
    .filter((matches) => matches.length)
}

export function roomLead(members: Bot[]) {
  return (
    members.find((b) => b.system_role === 'lead') ??
    members.find((b) => !b.manager_id && b.system_role !== 'secretary') ??
    members[0]
  )
}

// A nomination only controls the floor. The public transcript is shared by
// everybody present. Null ends the round, [] still permits a direct question.
type Route = { first?: Bot; next: string[] | null; ambiguous: boolean; native: boolean }
export function floor(text: string, members: Bot[], pinned?: Bot, turn = 0): Route {
  const opening = addressed(text, members)
  const invited = invitations(text, members)
  const mentions = nameMentions(text, members)
  const named = mentions.flatMap((m) => m.candidates)
  const quiet = solo.test(text) || courtesy.test(text.trim()) ||
    (!all.test(text) && /只说一[个句点条]/u.test(text))
  const group = all.test(text) && !quiet
  // A group role ("developers, take turns") is intentional. Two people
  // with the same spoken name cannot be distinguished by speaking order.
  if (
    mentions.some((m) => m.candidates.length > 1) ||
    (!group && invited.some((people) => people.length > 1))
  )
    return { ambiguous: true, next: null, native: false }
  if (opening.length > 1) {
    const chosen = pinned && opening.includes(pinned) ? pinned : undefined
    if (!group && !chosen) return { ambiguous: true, next: null, native: false }
    const first = chosen ?? opening[0]
    return {
      first,
      next: group ? opening.filter((b) => b !== first).map((b) => b.id) : quiet ? null : [],
      native: false,
      ambiguous: false,
    }
  }
  const explicit =
    opening.length === 1 ? opening[0] : (invited[0]?.[0] ?? (exchange.test(text) ? named[0] : undefined))
  const selected = pinned ?? roomLead(members)
  const first = explicit ?? selected
  const native = !!first && (first === selected || first === opening[0]) && opening.length <= 1
  if (quiet || !first) return { first, next: null, ambiguous: false, native }
  const peers = [...named, ...invited.flat()].filter((m) => m.id !== first.id)
  const circle = [...members.slice(members.indexOf(first) + 1), ...members.slice(0, members.indexOf(first))]
  let next: Bot[] = []
  if (group) next = [...peers, ...circle]
  else if (peers.length && (exchange.test(text) || /和|、|跟|还有|\band\b/i.test(text))) next = peers
  else if (exchange.test(text) || (!explicit && !pinned)) {
    // Rotate the second voice so routine open questions don't always go
    // to the same pair. A recorder participates when invited or needed.
    const contributors = circle.filter((b) => b.system_role !== 'secretary')
    const peer = contributors.length ? contributors[turn % contributors.length] : circle[0]
    if (peer) next = [peer]
  }
  return { first, next: [...new Set(next.map((m) => m.id))], ambiguous: false, native }
}

// A return to someone who already spoke needs a direct question or an
// explicit handoff. "What did Maya say?" and "陈栩的建议呢？" are references.
function directedQuestion(text: string, start: number, end: number) {
  const before = text.slice(0, start).trimEnd()
  const after = text
    .slice(end)
    .split(/(?<=[。！？!?;；\n])/, 1)[0]
    .trimStart()
  if (/^(?:的|['’]s\b)/i.test(after)) return false
  if (/(?:不用|不要|别|无需|不必|don't|do not)\s*(?:请|问|麻烦|ask)?$/i.test(before)) return false
  if (/(?:交给|轮到|请教|麻烦|问一下|请问|问问|请|\bover to|\bask|\bplease)\s*[@＠]?$/i.test(before))
    return true
  if (/(?:你怎么看|你觉得|\bwhat do you think)\s*[,，]?$/i.test(before)) return true
  if (before && !/[，,。！？!?;；.:：@＠]$/.test(before)) return false
  return (
    /^(?:[,，:：?？]|你|您|能否|可否|请|再说|补充|怎么看|说说|呢|\b(?:can|could|would) you\b)/i.test(after) &&
    (ask.test(after) || exchange.test(after))
  )
}

// Ignore task assignments in both the direct and fallback nomination paths.
// Keep the transcript intact and allow a separate question in the same reply.
function speakerCues(text: string, members: Bot[]) {
  if (!text.includes('交给')) return text
  for (const { start, end } of nameMentions(text, members).reverse()) {
    const prefix = text.slice(0, start)
    const assignment = /交给\s*[@＠]?\s*$/u.exec(prefix)
    if (assignment && /^\s*(?:去|来)?(?:负责|处理|跟进|复测|测试|验证|修复|完成|做(?!个?介绍|个?总结))/u.test(text.slice(end)))
      text = text.slice(0, assignment.index) + ' ' + text.slice(end)
  }
  return text
}

export function nextParticipant(call: TeamCall, members: Bot[], order: string[]) {
  const start = call.lines.findLastIndex((line) => !line.bot_id)
  const last = call.lines.at(-1)
  if (start < 0 || !last?.bot_id || call.lines.length >= 500) return
  const replies = call.lines.slice(start + 1)
  const audience = call.members.filter((s) => s.from <= start)
  if (replies.length >= audience.length + 2 || replies.some((line) => line.interrupted)) return
  const present = members.filter((b) => !b.paused && !b.archived && audience.some((s) => s.bot_id === b.id))
  const spoken = new Map<string, number>()
  for (const line of replies) {
    if (line.bot_id) spoken.set(line.bot_id, (spoken.get(line.bot_id) ?? 0) + 1)
  }
  const eligible = present.filter((b) => !spoken.has(b.id))
  // A full speaking order is a one-pass round. In a pair there is only
  // one possible peer, so use the owner's wording to distinguish a round.
  const owner = call.lines[start].text
  // A request for one colleague's contribution ends after the handoff.
  // The colleague's answer may itself contain a question.
  if (replies.length >= 2 && !all.test(owner) && onePeer.test(owner)) return
  const once =
    all.test(owner) || (!exchange.test(owner) && audience.length > 2 && order.length === audience.length - 1)
  const text = speakerCues(last.text, members)
  if (ask.test(text) || exchange.test(text) || /交给|轮到|\bover to\b/i.test(text)) {
    const names = nameMentions(text, members)
    const direct = names.filter((m) => directedQuestion(text, m.start, m.end))
    if (!once && direct.some((m) => m.candidates.length > 1)) return
    // One speaker can repeat a colleague's name in the same question.
    // Count distinct addressees, keeping ambiguous homophones ambiguous.
    const targets = new Set(direct.flatMap((m) => m.candidates))
    const target = targets.size === 1 ? direct[0].candidates[0] : undefined
    if (
      target &&
      target.id !== last.bot_id &&
      present.includes(target) &&
      (spoken.get(target.id) ?? 0) < (once ? 1 : 2)
    )
      return target

    // A role can bring in a new speaker. Never disambiguate a role or name
    // by dropping people merely because they already took their turn.
    const addresses = [
      addressed(text, members),
      ...invitations(text, members),
      ...names.map((m) => m.candidates),
    ]
    const requested = addresses.find((group) => group.length === 1 && eligible.includes(group[0]))
    if (requested) return requested[0]
  }
  return order.map((id) => eligible.find((m) => m.id === id)).find(Boolean)
}
