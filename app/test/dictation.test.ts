import test from 'node:test'
import assert from 'node:assert/strict'
import { DictationText, joinSpeech } from '../src/renderer/src/teams/dictation.ts'

test('a corrected final replaces the preview and pause-separated phrases accumulate', () => {
  const transcript = new DictationText()
  assert.equal(transcript.update('周 ', false), '周')
  assert.equal(transcript.update('五', false), '周五')
  assert.equal(transcript.update('周 四', true), '周四')
  assert.equal(transcript.update('开 会', false), '周四开会')
  assert.equal(transcript.update('开会。', true), '周四开会。')
  assert.equal(transcript.partial, '')
})
test('dictation preserves typed text, whitespace and an empty recording', () => {
  assert.equal(joinSpeech('Keep\n', 'notes'), 'Keep\nnotes')
  assert.equal(joinSpeech('Keep', 'notes'), 'Keep notes')
  assert.equal(joinSpeech('保留原文', ''), '保留原文')
  const transcript = new DictationText()
  transcript.update('two ', false)
  assert.equal(transcript.update('more', false), 'two more')
  assert.equal(transcript.update('', true), 'two more')
})
