// A caption alone may never release a lane that has not played yet.
export function canYield(now: number, punctuation: number, voice: number | undefined) {
  return voice !== undefined && voice >= punctuation && now - voice >= 260 && now - punctuation >= 490
}

// One budget covers nomination, the warm-session prompt and the first
// audible sample. It must not restart on a caption, a retry or an RPC.
export const responseBudgetMs = 5600

// Times are in ms. "done" closes a transcript item, not the WebRTC audio.
// In particular a replay can still have several syllables in the delay line.
export class LivePlayout {
  lastVoice?: number
  private lastWord?: number
  private done?: number
  private terminal?: number
  private continuation = false

  readonly since: number

  constructor(since: number) {
    this.since = since
  }

  caption(now: number, line: string, done: boolean, yieldable: boolean) {
    const ended = /[.!?。！？][”’"')）\]]*$/u.test(line.trim())
    if (done) {
      this.done = now
      this.continuation = !ended
    } else {
      this.lastWord = now
      this.done = undefined
      this.terminal = yieldable && ended ? now : undefined
    }
  }

  get canContinue() {
    return this.done !== undefined && this.continuation
  }

  get ended() {
    return this.done !== undefined
  }

  poll(now: number, audible: boolean, captionsPending = false, lastMicActivity = -1) {
    if (audible) this.lastVoice = now
    const last = this.lastVoice
    if (last === undefined) return now - this.since >= responseBudgetMs ? 'timeout' : 'wait'
    if (audible || captionsPending) return 'wait'
    // A syllable can trail its text. Require consecutive silence after
    // actual playout and give incomplete items time to continue.
    const quiet = now - last
    // A real barge-in wins, but scattered microphone peaks below the
    // sustained speech threshold must not hold an already silent floor.
    if (lastMicActivity >= 0 && now - lastMicActivity < 180 && quiet < 900) return 'wait'
    if (this.done !== undefined) {
      if (this.continuation && now - this.done < 1100) return 'wait'
      if (quiet >= 260 && now - (this.lastWord ?? this.done) >= 440) return 'drained'
    } else if (this.terminal !== undefined && canYield(now, this.terminal, last)) return 'drained'
    // A lost final event must not strand the floor or skip the next member.
    if (quiet >= 1450 && now - (this.lastWord ?? this.since) >= 1450) return 'drained'
    return 'wait'
  }
}
