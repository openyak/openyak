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

export async function saveLanguage(dir: string, choice: unknown, syncCore: (language: Language) => Promise<unknown>) {
  if (choice !== 'en' && choice !== 'zh-CN') throw new Error('Unsupported language')
  if (choice === current) return
  const file = join(dir, 'language')
  await writeFile(file, choice, { mode: 0o600 })
  try {
    await syncCore(choice)
  } catch (error) {
    await writeFile(file, current, { mode: 0o600 })
    throw error
  }
  current = choice
}

export function currentLanguage() {
  return current
}

export function t(en: string, zh: string) {
  return current === 'en' ? en : zh
}
