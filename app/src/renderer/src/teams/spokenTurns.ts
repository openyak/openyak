import type { TeamSnapshot } from '../../../shared/team'

type Turn = {
  project_id: string
  op: 'voice' | 'voice_reply'
  call_id: string
  client_id: string
  bot_id: string
  revision: number
  offset: number
  text?: string
  reply: string
  interrupted?: boolean
}
type Request = (method: string, params: unknown) => Promise<TeamSnapshot>

/** What was said cannot be said again. Save spoken turns one at a time in the
 * order they ended, and try again when a turn arrives while the call is busy
 * or its transcript has just moved on. Core ignores a turn it already has. */
export function spokenTurns(
  request: Request,
  lost: (turn: Turn) => void,
  waits: readonly number[] = [250, 500, 1000, 2000, 4000],
) {
  let queue = Promise.resolve()
  let waiting = 0
  const lines = new Map<string, number>()
  const seen = (turn: Turn, snapshot: TeamSnapshot) => {
    const call = snapshot.calls?.find((item) => item.id === turn.call_id)
    if (call) lines.set(call.id, call.lines.length)
    return call
  }
  const save = async (turn: Turn) => {
    for (let attempt = 0; ; attempt++) {
      try {
        const offset = Math.max(turn.offset, lines.get(turn.call_id) ?? 0)
        seen(turn, await request('team.call', { ...turn, offset }))
        return
      } catch {
        const wait = waits[attempt]
        if (wait === undefined) return lost(turn)
        await new Promise((resolve) => setTimeout(resolve, wait))
        const call = await request('team.snapshot', { project_id: turn.project_id })
          .then((snapshot) => seen(turn, snapshot), () => undefined)
        if (call && call.status !== 'live') return lost(turn)
      }
    }
  }
  const add = (turn: Turn) => {
    // Send the first turn right away: a hangup can follow in the same event.
    queue = (waiting++ ? queue.then(() => save(turn)) : save(turn)).finally(() => { waiting-- })
    return queue
  }
  /** Core takes no more turns after a hangup, so let the last ones arrive. */
  const settled = (limit = 3000) => {
    if (!waiting) return Promise.resolve()
    return Promise.race([queue, new Promise<void>((resolve) => setTimeout(resolve, limit))])
  }
  return Object.assign(add, { settled })
}
