import { readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

type Language = 'en' | 'zh-CN'
let current: Language = 'zh-CN'

export function loadLanguage(dir: string): Language {
  let choice = process.env.OPENYAK_LANGUAGE
  if (!choice) {
    try {
      choice = readFileSync(join(dir, 'language'), 'utf8').trim()
    } catch {
      // New profiles start in English, independent of the system language.
    }
  }
  current = choice === 'zh-CN' || choice === 'zh' ? 'zh-CN' : 'en'
  return current
}

export function saveLanguage(dir: string, choice: unknown) {
  if (choice !== 'en' && choice !== 'zh-CN') throw new Error('Unsupported language')
  return writeFile(join(dir, 'language'), choice, { mode: 0o600 })
}

export function t(en: string, zh: string) {
  return current === 'en' ? en : zh
}
