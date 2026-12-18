#!/usr/bin/env node
// Read-only participants for team-experience-e2e. Each reply requires the
// actual speaker and preceding transcript, including the PM's private review.
import assert from 'node:assert/strict'
import console from 'node:console'
import { readFileSync } from 'node:fs'

const input = JSON.parse(readFileSync(0, 'utf8'))
assert.ok(!input.tools && !input.write)
const prompt = input.input[0].text
assert.doesNotMatch(prompt, /改成一句话|写一段项目例会|明天下午三点召集|DO_NOT_DISPLAY|PRIVATE_REASONING/)
const { bot, lines, participants, draft } = JSON.parse(prompt.split('\n').at(-1))
const last = lines.at(-1)
let text
if (participants) {
  assert.equal(participants.length, 6)
  if (bot.name === '许宁') {
    assert.ok(last.owner)
    assert.match(last.text, /验收意见/)
    text = '弱网下重复点击会提交两次。乔安，这个问题需要在发布前解决吗？'
  } else if (bot.name === '乔安') {
    assert.equal(last.speaker, '许宁')
    assert.match(last.text, /重复点击/)
    text = '需要。发布前必须保证同一笔订单只提交一次。'
  } else {
    assert.equal(bot.name, '陈栩')
    assert.ok(last.owner)
    assert.match(last.text, /修复/)
    assert.equal(lines.at(-2).speaker, '乔安')
    text = '今天四点前我会修复重复提交，然后交给许宁做弱网复测。'
  }
} else {
  assert.equal(lines.length, 5)
  assert.equal(last.speaker, '陈栩')
  if (draft) {
    assert.equal(bot.name, '乔安')
    assert.equal(draft.name, '程悦')
    assert.match(draft.text, /弱网复测/)
    text = '核对无误。第 3 条说明了发布条件，第 5 条确认了修复时间。'
  } else {
    assert.equal(bot.name, '程悦')
    text = '发布前要解决重复提交问题（第 2、3 条）。陈栩计划今天四点前完成修复，许宁负责弱网复测（第 5 条）。'
  }
}
console.log(JSON.stringify({ text }))
