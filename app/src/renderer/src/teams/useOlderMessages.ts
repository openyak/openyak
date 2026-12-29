import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChatHistory, TeamSnapshot } from '../../../shared/team'

type Older = Pick<ChatHistory, 'messages' | 'proposals'> & { before: number | null | undefined }
const none: Older = { messages: [], proposals: [], before: undefined }

export function mergeOlder(older: Older, page: ChatHistory, newest: boolean): Older {
  const known = new Set(older.messages.map(message => message.id))
  const added = page.messages.filter(message => !known.has(message.id))
  // A draft can wait for the owner while its neighbours are archived.
  const messages = [...older.messages, ...added].sort((a, b) => a.created_at.localeCompare(b.created_at))
  return {
    messages,
    proposals: [...older.proposals, ...page.proposals.filter(p => !older.proposals.some(o => o.id === p.id))],
    before: newest && older.before !== undefined ? older.before : page.before,
  }
}

/** Core sends only the recent part of each chat. Older pages are read when the
 * owner scrolls up and stay loaded until they leave this chat. */
export function useOlderMessages(data: TeamSnapshot, botId: string, report: (error: unknown) => void) {
  const total = data.archived?.[botId] ?? 0
  const [older, setOlder] = useState(none)
  const [loading, setLoading] = useState(false)
  const busy = useRef(false)
  const projectId = data.project_id
  const read = useCallback((before?: number) =>
    window.openyak.request<ChatHistory>('team.history', { project_id: projectId, bot_id: botId, before }),
  [projectId, botId])
  const more = total > 0 && older.before !== null
  const load = async () => {
    if (busy.current || !more) return
    busy.current = true
    setLoading(true)
    try {
      const page = await read(older.before ?? undefined)
      setOlder(current => mergeOlder(current, page, false))
    } catch (error) {
      report(error)
    } finally {
      busy.current = false
      setLoading(false)
    }
  }
  // Messages can leave the recent part while this chat is open. Fetch them so
  // no gap opens between the pages already shown and the current window.
  const shown = older.messages.length > 0
  useEffect(() => {
    if (!shown) return
    let active = true
    void read().then(page => {
      if (active) setOlder(current => mergeOlder(current, page, true))
    }).catch(report)
    return () => { active = false }
  }, [total, shown, read, report])
  return { messages: older.messages, proposals: older.proposals, more, loading, load }
}
