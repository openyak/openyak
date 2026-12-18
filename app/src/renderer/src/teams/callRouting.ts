import { pinyin } from 'pinyin-pro'
import type { Bot } from '../../../shared/team'

const aliases: Record<string, string[]> = {
  pm: ['产品经理', '产品', 'product manager', 'p m'],
  qa: ['测试', '质保', 'q a'],
  developer: ['开发', '工程师'],
  开发: ['developer', '工程师'],
  lead: ['项目负责人', '负责人', 'project lead', 'team lead'],
  secretary: ['秘书'],
  秘书: ['secretary'],
}

// Keep full names, never initials or surname-only guesses. Cache by member
// object so a finished meeting doesn't leave a global history of its names.
const patterns = new WeakMap<Bot, { name: string; pattern: RegExp }>()
function namePattern(bot: Bot) {
  const name = bot.name.trim()
  if (!name) return
  const cached = patterns.get(bot)
  if (cached?.name === name) return cached.pattern
  const word = (label: string) => `(?<![a-z0-9ü])${label}(?![a-z0-9ü])`
  const literal = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  let source = /\p{Script=Han}/u.test(name) ? literal : word(literal)
  if (/^\p{Script=Han}{2,6}$/u.test(name)) {
    const syllables = pinyin(name, { type: 'array', toneType: 'none', surname: 'head' })
    if (syllables.every((s) => /^[a-zü]+$/.test(s)))
      source += '|' + word(syllables.join("[\\s'’-]*").replaceAll('ü', '[üv]'))
  }
  const pattern = new RegExp(source, 'giu')
  patterns.set(bot, { name, pattern })
  return pattern
}

// Preserve ties (including homophones) until the caller can ask for an
// explicit choice. At the same offset, prefer a full name over its prefix.
export function nameMentions(text: string, members: Bot[]) {
  const spans = new Map<number, { start: number; end: number; candidates: Bot[] }>()
  for (const bot of members) {
    const pattern = namePattern(bot)
    if (!pattern) continue
    for (const match of text.matchAll(pattern)) {
      const start = match.index
      const end = start + match[0].length
      const prior = spans.get(start)
      if (!prior || prior.end < end) spans.set(start, { start, end, candidates: [bot] })
      else if (prior.end === end) prior.candidates.push(bot)
    }
  }
  const ordered = [...spans.values()].sort((a, b) => a.start - b.start)
  // "Qing" by itself must not be a second nomination inside "Ye Qing".
  let until = 0
  return ordered.filter((span) => {
    if (span.start < until) return false
    until = span.end
    return true
  })
}

// A host often interrupts before naming the new speaker. Only remove an
// opening cue for routing. Keep the original words and mention offsets.
const interruption =
  /^(?:(?:请?(?:先?等一下|等一等|等等|稍等(?:一下)?|等会儿|先?停一下|暂停一下|打断一下)|(?:wait(?: a (?:sec(?:ond)?|moment))?|hold on|(?:please )?stop|pause|sorry to interrupt)\b)[\s,，.。!！?？:：;；…—-]*)+/iu

export function isInterruptionOnly(text: string) {
  const phrase = text.trim()
  return !!phrase && !phrase.replace(interruption, '')
}

// Only an explicit opening address changes the speaker. Mentioning another
// member in the middle of a question should never forward that question.
export function addressed(text: string, members: Bot[]) {
  // Live can spell a role across several transcript tokens. Normalize
  // only for matching, leaving the speaker's words intact in the record.
  const phrase = text.trim().toLowerCase().replace(/\s+/gu, ' ')
  const rest = phrase.replace(interruption, '')
  const afterCue = rest !== phrase
  const opening = (afterCue ? rest.replace(/^(?:请|please\b)\s*/u, '') : rest).replace(/^[@＠]\s*/, '')
  if (!opening) return []
  const reference = (end: number) => afterCue && /^\s*(?:的|['’]s\b)/u.test(opening.slice(end))
  const match = (label: string) => {
    const key = label.trim().toLowerCase()
    return (
      !!key &&
      opening.startsWith(key) &&
      !reference(key.length) &&
      !(/[a-z]$/.test(key) && /[a-z]/.test(opening.charAt(key.length)))
    )
  }
  const named = nameMentions(opening, members)[0]
  if (named?.start === 0) return reference(named.end) ? [] : named.candidates
  return members.filter((b) => {
    const keys = new Set([b.role.toLowerCase()])
    if (b.system_role) keys.add(b.system_role)
    // Custom team roles often contain the speciality, e.g. "独立测试员".
    if (/测试|\bqa\b/i.test(b.role)) keys.add('qa')
    if (/开发|developer|software engineer/i.test(b.role)) keys.add('developer')
    if (/产品经理|product manager/i.test(b.role)) keys.add('pm')
    return [...keys].some((key) => match(key) || aliases[key]?.some(match))
  })
}

export function localMinute(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
