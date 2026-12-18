import { useCallback, useEffect, useRef, useState } from 'react'
import { PaperclipIcon } from '@phosphor-icons/react/dist/csr/Paperclip'
import { Welcome } from './ChatHeading'
import { useVoiceInput } from './useVoiceInput'
import { IconArrowUp, IconFolder } from '../icons'
import { t } from '../locale'
import type { Project } from '../../../shared/protocol'
import { errorText, type WorkspaceProps } from './model'

// Check the actual account before sending. A registered worker alone cannot
// tell us whether this person has signed in. Never auto-send on window focus.
export function useConnection(scanning?: boolean) {
  const inSettings = scanning !== undefined
  const [connected, setConnected] = useState<boolean>()
  const [status, setStatus] = useState<'idle' | 'checking' | 'login' | 'waiting' | 'error'>('idle')
  const readAccount = useCallback(() => window.openyak.codexConnected().then(ready => {
    setConnected(ready)
    setStatus(ready ? 'idle' : 'login')
    return ready
  }, () => {
    setConnected(false)
    setStatus('error')
    return false
  }), [])
  const check = () => {
    setStatus('checking')
    return readAccount()
  }
  const connect = async () => {
    setStatus('checking')
    try {
      await window.openyak.connectCodex()
      setStatus('waiting')
    } catch {
      setStatus('error')
    }
  }
  useEffect(() => {
    if (inSettings) void readAccount()
  }, [readAccount, inSettings, scanning])
  useEffect(() => {
    if (!inSettings && status !== 'waiting') return
    const focus = () => { void readAccount() }
    window.addEventListener('focus', focus)
    return () => window.removeEventListener('focus', focus)
  }, [readAccount, inSettings, status])
  const notice = status === 'idle' ? null : (
    <div className="tm-actions tm-connection" role="status">
      <span>{status === 'checking' ? t('Checking connection…', '正在检查连接…')
        : inSettings && status === 'waiting' ? t('Finish signing in in your browser.', '请在浏览器中完成登录。')
        : inSettings && status === 'login' ? null
        : status === 'waiting' ? t('Finish signing in in your browser, then send again.', '请在浏览器完成登录，再回来发送。')
        : status === 'login' ? t('Sign in to send your message. Your draft is still here.', '登录后就能发送，原文已保留。')
        : t('Could not connect. Check your network, then retry.', '连接失败，请检查网络后重试。')}</span>
      {status !== 'checking' && status !== 'error' && <button type="button" className="tm-action" onClick={connect}>{t('Sign in with ChatGPT', '使用 ChatGPT 登录')}</button>}
      {(status === 'waiting' || status === 'error') && <button type="button" className="tm-link" onClick={check}>{t('Check again', '重新检测')}</button>}
    </div>
  )
  return { check, connect, notice, connected, checking: status === 'checking' }
}

// Insert a visible, editable excerpt. No path, folder access or hidden upload.
export function InsertText({ text, disabled, insert }: {
  text: string
  disabled: boolean
  insert: (value: string) => void
}) {
  const picker = useRef<HTMLInputElement>(null)
  const [notice, setNotice] = useState('')
  const [noticeFor, setNoticeFor] = useState('')
  const label = t('Insert text or CSV', '插入文本或 CSV')
  const read = async (file: File) => {
    const form = picker.current?.form
    setNoticeFor(text)
    try {
      if (!/\.(txt|md|csv|tsv)$/i.test(file.name) || file.size > 64000) throw new Error()
      const content = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      if (!content.trim() || content.includes('\0')) throw new Error()
      const next = [text, t('Reference', '参考资料') + ' · ' + file.name, content].filter(Boolean).join('\n')
      if (next.length > 16000) {
        setNotice(t('Too long. Paste a smaller excerpt into your message.', '内容过长，请只粘贴需要的部分。'))
        return
      }
      const box = form?.querySelector('textarea')
      if (!box || !box.isConnected || box.readOnly || box.value !== text) return
      setNoticeFor(next)
      insert(next)
      box.focus()
      setNotice(t('Review the text before sending. It goes to this contact and the model. Only include details you want used in a plan.',
        '发送前可删改。正文会发给当前联系人和模型，请核对后续方案中要分享的内容。'))
    } catch {
      setNotice(t('Choose a small UTF-8 TXT, Markdown, CSV or TSV file.', '请选择较小的 UTF-8 文本文件，支持 TXT、Markdown、CSV 和 TSV。'))
    }
  }
  return (
    <div className="tm-insert">
      <input type="file" hidden ref={picker} accept=".txt,.md,.csv,.tsv" onChange={event => {
        const file = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (file) void read(file)
      }} />
      <button type="button" className="tm-link" aria-label={label} title={label} disabled={disabled}
        onClick={() => picker.current?.click()}><PaperclipIcon size={18} /></button>
      {notice && text === noticeFor && <span role="status" className="tm-insert-notice">{notice}</span>}
    </div>
  )
}

const draftKey = 'openyak:first-message'
function savedDraft() {
  try { return localStorage.getItem(draftKey) || '' } catch { return '' }
}

export function StartChat({ available, enableCodex, predictions, onCreated, manual, report }: Pick<WorkspaceProps, 'enableCodex' | 'predictions' | 'onCreated'> & {
  available: boolean
  manual: () => void
  report: (error: string | null) => void
}) {
  const [text, setText] = useState(savedDraft)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const key = useRef(crypto.randomUUID().replaceAll('-', ''))
  const connection = useConnection()
  const change = (value: string) => {
    setText(value)
    key.current = crypto.randomUUID().replaceAll('-', '')
    try { localStorage.setItem(draftKey, value) } catch { /* keep in memory */ }
  }
  const input = useRef<HTMLTextAreaElement>(null)
  const submit = async (value: string) => {
    const request = value.trim()
    if (!request || lock.current || !available) return
    lock.current = true
    setBusy(true)
    report(null)
    try {
      if (!await connection.check()) return
      // Project names are visible to the entire team. Never copy a private
      // first message into a shared name. Use the first approved goal instead.
      const date = new Date().toLocaleDateString(t('en-US', 'zh-CN'), { month: 'short', day: 'numeric' })
      const name = t(`New project · ${date}`, `新项目 · ${date}`)
      const project = await window.openyak.request<Project>('team.start', {
        name, auto_name: true, text: request, client_id: key.current, predictions,
      })
      try { localStorage.removeItem(draftKey) } catch { /* storage can be unavailable */ }
      onCreated(project)
    } catch (err) {
      report(errorText(err))
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  const voice = useVoiceInput(input, text, busy || !available, change, submit)
  return (
    <div className="tm-chat">
      <div className="tm-column empty tm-start">
        <Welcome title={t('What would you like to do?', '你想做点什么？')}>
          {t('Maya will plan the project with you. Alex will keep you updated.',
            '林岚和你一起定计划，程悦帮你跟进。')}
        </Welcome>
        <div className="tm-compose-shell">
          <form className="tm-compose" onSubmit={event => {event.preventDefault(); voice.submit()}}>
            <div className="tm-prompt-field">
              <textarea ref={input} autoFocus rows={2} maxLength={16000} readOnly={busy || voice.active}
                aria-label={t('Your first message to Maya', '给林岚的第一条消息')}
                placeholder={voice.placeholder ?? t('Describe what you need, or just start talking…', '从一个想法开始，打字或直接说…')}
                value={voice.value} onChange={event => change(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                    event.preventDefault()
                    event.currentTarget.form?.requestSubmit()
                  }
                }} />
            </div>
            <div className="tm-compose-header">
              <InsertText text={text} disabled={busy} insert={change} />
              <button type="button" className="tm-link" aria-label={t('Create project', '创建项目')} disabled={busy} onClick={manual}>
                <IconFolder size={16} />{t('Set up manually', '手动创建项目')}
              </button>
              {voice.control}
              {!voice.active && <button type="submit" className="tm-send" aria-label={t('Send message', '发送消息')} disabled={!voice.canSubmit}>
                <IconArrowUp size={22}/>
              </button>}
            </div>
          </form>
          {voice.notice}
          {!available && <EnableCodex enable={enableCodex} />}
          {connection.notice}
          <p className="tm-sub">{t('Sending starts a project and may use your Codex allowance.', '发送后创建项目。消息将发给 Codex，可能消耗账号额度。')}</p>
        </div>
      </div>
    </div>
  )
}

export function EnableCodex({enable}: {enable: () => void}) {
  return <div className="tm-actions tm-connection">
    {t('Codex is off. Turn it on to chat with your project lead.', 'Codex 已关闭，启用后即可与负责人对话。')}
    <button type="button" className="tm-action" onClick={enable}>{t('Enable Codex', '启用 Codex')}</button>
  </div>
}
