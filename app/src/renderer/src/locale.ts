// The main process passes the same startup language to the renderer and Core.
// Non-browser tests use the original Chinese fixtures.
export const isEnglish = typeof window !== 'undefined' && window.openyak?.language !== 'zh-CN'
export function t(en: string, zh: string): string {
  return isEnglish ? en : zh
}
if (typeof document !== 'undefined') document.documentElement.lang = t('en', 'zh-CN')
