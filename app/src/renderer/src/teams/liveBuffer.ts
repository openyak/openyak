// WebRTC can start speaking before the preceding answer has finished.
// Keep a bounded audio history in a DelayNode, with a matching transcript
// timeline here. The gate stays closed until a participant is nominated.
export const historyMs = 7500
export const roundHistoryMs = 30000
export type Token = { at: number; text: string }
type Mode = 'direct' | 'peer' | 'round'

// Sample the local, echo-cancelled microphone, never the conference mix.
// One click (one or two overlapping analyser frames) must not take the floor.
export class VoiceInterrupt {
  private since?: number
  private last?: number
  private noise = 0.001

  update(samples: Float32Array, now: number, playing: boolean) {
    let power = 0
    for (const value of samples) power += value * value
    const level = Math.sqrt(power / samples.length)
    const active = level >= Math.max(0.009, this.noise * 3.5)
    if (!active) this.noise += (Math.min(level, 0.01) - this.noise) * 0.05
    if (!playing || !active || this.last === undefined || now - this.last > 70) this.since = undefined
    this.last = now
    if (!playing || !active) return false
    this.since ??= now
    if (now - this.since < 85) return false
    this.since = undefined
    return true
  }
}

// Allow for playout and the remote listener's input buffer after the
// name. For short questions the listener can already be replying before
// the final punctuation arrives. Never go back before this speaker.
export function peerBoundary(since: number, end: number, namedAt = end) {
  return Math.max(since, Math.min(namedAt + 1000, end - 650))
}

function acknowledgement(text: string) {
  const words = text.toLowerCase().replace(/[\s,.!，。！…]/gu, '')
  return /^(?:(?:嗯+|呃+|啊|哦|好[的啊]?|可以|行|没问题|收到|明白了?|对|是的|同意|ok(?:ay)?|sure|yes|yeah|right|uhhuh|mmhmm|gotit|agreed|thanks)){1,3}$/u.test(
    words,
  )
}

export class LiveBuffer {
  tokens: Token[] = []
  private draft?: { tokens: Token[]; end: number; content: string }
  private prefix = ''
  private clipped = false
  private tail?: { content: string; tokens: Token[]; end: number }

  get start() {
    return this.tokens[0]?.at ?? -1
  }

  // A prompt sent while the previous, inaudible answer is still being
  // generated can be swallowed. Wait only for that specific old answer.
  blockingHandoff(since: number, now: number) {
    const last = this.tokens.at(-1)
    if (!last || this.start >= since) return false
    return now - last.at < 350 || !/[.!?。？！]$/u.test(last.text.trim())
  }

  // On a confirmed named handoff only, Live can put the answer in the
  // same item as an echo or an older muted question. Require either the
  // actual echo or a fresh sentence boundary after the targeted prompt.
  splitHandoff(question: string, since: number, prompted: number) {
    if (this.start >= since || this.tokens.length < 2) return
    const last = this.tokens.findLastIndex((token) => /[?？。.!！]$/u.test(token.text.trim()))
    const answer = this.tokens[last + 1]
    if (last < 0 || !answer || answer.at < Math.max(since, prompted) || !/[\p{L}\p{N}]/u.test(answer.text)) return
    const boundary = this.tokens[last]
    const separated = boundary.at >= prompted && answer.at - boundary.at >= 320 &&
      answer.at - prompted >= 650 && answer.at - prompted < 4000
    const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
    const echoed = normalize(this.tokens.slice(0, last + 1).map((token) => token.text).join(''))
    const suffix = normalize(question).slice(-10)
    if (!separated && (suffix.length < 8 || !echoed.endsWith(suffix))) return
    this.tokens = this.tokens.slice(last + 1)
    this.clipped = true
  }

  // A listener can have an unplayed answer to the *previous* question
  // in flight. A pause after a complete sentence provides a new onset.
  // Never move that hidden answer into this speaker's public transcript.
  append(at: number, text: string, earliest = 0) {
    const last = this.tokens.at(-1)
    if (
      last &&
      this.start < earliest &&
      at > earliest &&
      at - last.at > 650 &&
      /[.!?。？！]$/u.test(last.text.trim()) &&
      text.trim()
    ) {
      this.tokens = []
      this.tail = undefined
      this.clipped = true
    }
    if (!this.tokens.length) {
      if (!text.trim()) return false
      // When the speaker continues after a pause, Live may split a single
      // tentative reply into two items. Keep the first half of the sentence.
      const previous = this.tail
      if (previous && at - previous.end < 650 && !/[.!?。？！]$/u.test(previous.content.trim())) {
        this.prefix = previous.content
        this.tokens = previous.tokens
      } else this.prefix = ''
      this.tail = undefined
    }
    this.tokens.push({ at, text })
    return true
  }

  finish(at: number, text: string) {
    const content = this.clipped ? this.tokens.map((token) => token.text).join('') : this.prefix + text
    this.clipped = false
    if (this.tokens.length) this.tail = { content, tokens: this.tokens, end: at }
    this.tokens = []
    this.prefix = ''
    return content
  }

  // A short contribution can be over before its place in the round.
  // Keep one complete answer to the host, never a reaction to a peer.
  retainRound(since: number, until: number) {
    const item = this.tail
    if (!item || this.draft || item.tokens[0].at < since || item.tokens[0].at > until) return
    const text = item.content.trim()
    if (text.length < 4 || acknowledgement(text) || !/[.!。！]$/u.test(text) || /[?？]/u.test(text)) return
    this.draft = item
  }

  roundDraft(now: number) {
    const item = this.draft
    if (item && now - item.tokens[0].at < roundHistoryMs) return item
  }

  clearRound() {
    this.draft = undefined
  }

  // The listener can finish a short answer while the question's last
  // syllable is still playing or its public line is being committed.
  // Keep it only for that confirmed nomination on this same endpoint.
  takeHandoff(now: number, prompted: number) {
    const item = this.tail
    if (!item || item.tokens[0].at < prompted || now - item.tokens[0].at >= historyMs) return
    const text = item.content.trim()
    if (!/[.!。！]$/u.test(text) || /[?？]/u.test(text) || acknowledgement(text)) return
    this.tail = undefined
    return item
  }

  // Only reuse a current, still streaming answer to this utterance. Do not
  // revive a response to an earlier question or to the speaker's own voice.
  delay(at: number, since: number, heard: number, mode: Mode = 'direct', hostEnd?: number) {
    // A one-sentence round can have two answers already in flight before
    // the first speaker becomes audible. A direct follow-up cannot.
    const floor = mode === 'round' && hostEnd !== undefined ? hostEnd : since
    if (!this.tokens.length || heard < floor) return
    // A correction can arrive while the listener is still generating its
    // previous response. Reject that prefix even if Live grouped both
    // sentences into one item before we knew the end of the correction.
    if (this.start < floor) {
      const fresh = this.tokens.findIndex((token, i, tokens) =>
        i > 0 && token.at >= floor && token.at - tokens[i - 1].at > 650 &&
        /[.!?。？！]$/u.test(tokens[i - 1].text.trim()))
      if (fresh < 1) return
      this.tokens = this.tokens.slice(fresh)
      this.clipped = true
    }
    if (mode !== 'direct') {
      let prefix = ''
      let offset = 0
      for (const [i, token] of this.tokens.entries()) {
        const previous = this.tokens[i - 1]
        // Seek only while muted, and only across a detached, complete
        // interjection. Never cut a continuous phrase or an audible reply.
        if (
          previous &&
          token.at - previous.at > 500 &&
          /[。.!！]$/u.test(prefix.trim()) &&
          acknowledgement(prefix) &&
          /[\p{L}\p{N}]/u.test(token.text)
        ) {
          offset = i
          prefix = ''
        }
        prefix += token.text
      }
      if (offset) {
        this.tokens = this.tokens.slice(offset)
        this.clipped = true
      }
      if (mode === 'round' && acknowledgement(prefix)) return
    }
    if (at - this.start > historyMs) return
    return at - this.start
  }
}
