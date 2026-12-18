// Live may split a Chinese name across several transcript tokens.
export function cleanTranscript(text: string) {
  return text.trim().replace(/(\p{Script=Han})\s+(?=\p{Script=Han})/gu, '$1')
}

function words(text: string) {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '')
}

// An answer may start while the last words are still being transcribed.
// Only extend the same host utterance. A listener's final event can also
// contain the previous speaker, so never replace the whole transcript.
export function completeHostPhrase(phrase: string, final: string) {
  const candidate = cleanTranscript(final)
  const heard = words(phrase)
  const full = words(candidate)
  if (!heard || !full.startsWith(heard) || full.length - heard.length > 20) return phrase
  return candidate
}

// A fast listener can start a reply before the mic-only stream sends
// the final words. Keep those deltas attached to this question, never
// feed them into routing again or copy text from a mixed peer stream.
export class HostSuffix {
  private text = ''
  private original: string

  constructor(question: string) {
    this.original = question
  }

  append(delta: string) {
    this.text = (this.text + delta).slice(0, 80)
  }

  reconcile(final: string) {
    const fromFinal = completeHostPhrase(this.original, final)
    if (words(fromFinal).length > words(this.original).length) return fromFinal
    const suffix = words(this.text)
    if (!suffix || !words(final).endsWith(suffix)) return this.original
    return completeHostPhrase(this.original, this.original + this.text)
  }
}

// Different peers hear the final syllable a few packets apart. A fast
// listener can signal an early answer but must not truncate the host lane.
export function transcriptGrace(hostHeard: number, listenerHeard: number) {
  return listenerHeard - hostHeard > 100 ? 220 : 0
}

// Live is generative. Keep unsolicited acknowledgements and continuations muted.
export class Readback {
  private expected: string
  private heard = ''

  constructor(text: string) {
    this.expected = words(text)
  }

  update(text: string, done: boolean) {
    this.heard = done ? words(text) : this.heard + words(text)
    if (!this.heard && !done) return 'wait'
    if (!this.expected || !this.expected.startsWith(this.heard)) return 'mismatch'
    if (done) return this.heard === this.expected ? 'complete' : 'mismatch'
    return 'play'
  }
}

// With v3, a handoff can arrive before turn.done, which can itself wait
// for playback. Only accept text from microphone transcript events.
export class LiveInput {
  partial = ''
  private submitted = false
  private waitingSince?: number
  private resumedAt = 0

  // Live sometimes starts another transcription item after a short pause
  // inside a question. Its final event will cover only the new item.
  resume(question: string) {
    this.partial = question.trimEnd() + ' '
    this.resumedAt = this.partial.length
    this.submitted = false
    this.waitingSince = undefined
  }

  // Remote VAD can end a phrase while the microphone is still active.
  // Leave the words in the input until a short quiet gap. Bound the wait
  // so a noisy microphone cannot hold the room indefinitely.
  waitForQuiet(now: number, lastVoice: number, redirect = false) {
    // A barge-in has already muted the old output. Give the new addressee
    // time to arrive even if VAD split "wait, Q" and "A, please ...".
    if (lastVoice >= 0 && now - lastVoice < (redirect ? 520 : 180)) {
      this.waitingSince ??= now
      if (now - this.waitingSince < 900) return true
    }
    this.waitingSince = undefined
    return false
  }

  append(text: string) {
    // A boundary for a previous chunk can arrive while this one is
    // still being spoken. Do not apply its noise timeout to fresh words.
    if (text.trim()) this.waitingSince = undefined
    this.partial += text
  }

  matchesFinal(text: string) {
    const fresh = words(this.partial.slice(this.resumedAt))
    const final = words(text)
    return !!fresh && (final.startsWith(fresh) || fresh.startsWith(final) || final.endsWith(fresh))
  }

  handoff() {
    const phrase = cleanTranscript(this.partial)
    if (phrase) this.submitted = true
    this.resumedAt = 0
    this.partial = ''
    return phrase
  }

  done(text: string) {
    const phrase = this.submitted ? this.partial :
      this.partial.slice(0, this.resumedAt) + completeHostPhrase(this.partial.slice(this.resumedAt), text)
    this.resumedAt = 0
    this.submitted = false
    this.partial = ''
    return cleanTranscript(phrase)
  }
}

// Live can finish a muted acknowledgement after the member's answer arrives.
// Appending during that turn can merge both transcripts or swallow the answer.
// Keep the gate closed until the old turn has explicitly finished.
export class ReadbackQueue {
  private active = false
  private pending = ''

  get inProgress() {
    return this.active
  }

  request(text: string) {
    if (!this.active) return text
    this.pending = text
    return ''
  }

  assistant(done: boolean) {
    this.active = !done
    if (!done) return ''
    const next = this.pending
    this.pending = ''
    return next
  }

  cancel() {
    this.pending = ''
  }
}
