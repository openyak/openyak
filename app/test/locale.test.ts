import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { checkRendererMethod } from '../src/main/host-requests.ts'
import { currentLanguage, loadLanguage, saveLanguage, t as desktopText } from '../src/main/locale.ts'
import { applyLanguage, localizedTable, t } from '../src/renderer/src/locale.ts'
import { goalStatus, priorityNames, stamp } from '../src/renderer/src/teams/model.ts'

test('changing language updates existing UI tables, date formats and new labels in both directions', () => {
  const previous = t('en', 'zh-CN') as 'en' | 'zh-CN'
  const labels = localizedTable(() => ({
    month: new Intl.DateTimeFormat(t('en', 'zh-CN'), { month: 'long' }),
  }))
  const date = new Date(2026, 11, 16, 14, 30)
  try {
    for (const language of ['en', 'zh-CN', 'en'] as const) {
      applyLanguage(language)
      const en = language === 'en'
      assert.equal(t('Calendar', '日历'), en ? 'Calendar' : '日历')
      assert.equal(goalStatus.delivered, en ? 'Delivered' : '已交付')
      assert.equal(priorityNames[1], en ? 'Normal' : '普通')
      assert.equal(labels.month.format(date), en ? 'December' : '十二月')
      assert.match(stamp(date.toISOString()), en ? /Dec/ : /12月/)
    }
  } finally {
    applyLanguage(previous)
  }
})

test('desktop saves a valid language only if Core accepts it and rejects raw renderer access', async ctx => {
  const dir = await mkdtemp(join(tmpdir(), 'openyak-locale-'))
  ctx.after(() => rm(dir, { recursive: true, force: true }))
  const initial = loadLanguage(dir)
  const next = initial === 'en' ? 'zh-CN' : 'en'
  const updates: string[] = []
  const sync = async (language: string) => updates.push(language)
  assert.throws(() => checkRendererMethod('team.language', { language: next }), /Unknown desktop request/)
  await assert.rejects(saveLanguage(dir, 'xx', sync), /Unsupported language/)
  await assert.rejects(saveLanguage(dir, next, async () => { throw new Error('offline') }), /offline/)
  assert.equal(currentLanguage(), initial)
  assert.equal(await readFile(join(dir, 'language'), 'utf8'), initial)
  await saveLanguage(dir, next, sync)
  await saveLanguage(dir, next, sync)
  assert.deepEqual(updates, [next])
  assert.equal(desktopText('en', 'zh-CN'), next)
  assert.equal(await readFile(join(dir, 'language'), 'utf8'), next)
})
