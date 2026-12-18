export type Language = 'en' | 'zh-CN'

// The bridge supplies the launch preference. Non-browser tests use Chinese fixtures.
export let isEnglish = typeof window !== 'undefined' && window.openyak?.language !== 'zh-CN'
export function t(en: string, zh: string): string {
  return isEnglish ? en : zh
}

// Module-level label tables and Intl formatters are shared across many rows.
// Refresh their values in place on a language change, never on a chat update.
const refreshers = new Set<() => void>()
export function localizedTable<T extends object>(create: () => T): T {
  const table = create()
  refreshers.add(() => Object.assign(table, create()))
  return table
}

export function applyLanguage(choice: Language) {
  isEnglish = choice === 'en'
  if (typeof document !== 'undefined') document.documentElement.lang = choice
  for (const refresh of refreshers) refresh()
}
if (typeof document !== 'undefined') document.documentElement.lang = t('en', 'zh-CN')
