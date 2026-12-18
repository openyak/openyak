import { cleanTranscript } from './liveTranscript.ts'

// Only the user's own turns may enter the composer. Interim tokens belong
// to a single utterance and are replaced by the final (corrected) text.
export class DictationText {
  private complete = ''
  partial = ''
  update(text: string, done: boolean) {
    if (done) {
      this.complete = joinSpeech(this.complete, cleanTranscript(text || this.partial))
      this.partial = ''
    } else this.partial += text
    return this.value
  }
  get value() {
    return joinSpeech(this.complete, cleanTranscript(this.partial))
  }
}

export function joinSpeech(draft: string, speech: string) {
  if (
    !draft ||
    !speech ||
    /\s$/.test(draft) ||
    (/\p{Script=Han}$/u.test(draft) && /^\p{Script=Han}/u.test(speech))
  )
    return draft + speech
  return draft + ' ' + speech
}
