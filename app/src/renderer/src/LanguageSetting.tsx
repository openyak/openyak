import { createContext, useContext, useState } from 'react'
import { applyLanguage, t, type Language } from './locale'

// Keep this state on App so the whole workspace renders in the new language
// without changing its key, remounting the composer or disconnecting Live.
export function useLanguagePreference() {
  const [choice, setChoice] = useState(window.openyak.language)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  async function change(next: Language) {
    if (busy || next === choice) return
    setBusy(true)
    setFailed(false)
    try {
      await window.openyak.saveLanguage(next)
      applyLanguage(next)
      setChoice(next)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return { choice, busy, failed, change }
}

export const LanguagePreference = createContext<ReturnType<typeof useLanguagePreference> | null>(null)

export function LanguageSetting() {
  const preference = useContext(LanguagePreference)
  if (!preference) return null
  const { choice, busy, failed, change } = preference
  const names = { en: 'English', 'zh-CN': '简体中文' }
  const error = failed && <span role="alert">{t('Could not save the language.', '语言设置保存失败。')}</span>
  return (
    <div className="settings-row">
      <div className="settings-copy">
        <strong>{t('Language', '语言')}</strong>
        {error}
      </div>
      <div className="settings-segmented" role="group" aria-label={t('Language', '语言')}>
        {(['en', 'zh-CN'] as const).map(lang => (
          <button key={lang} type="button" lang={lang} disabled={busy}
            aria-pressed={choice === lang} className={choice === lang ? 'selected' : ''}
            onClick={() => void change(lang)}>
            {names[lang]}
          </button>
        ))}
      </div>
    </div>
  )
}
