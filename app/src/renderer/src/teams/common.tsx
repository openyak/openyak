import { t } from '../locale'
import {
  createContext,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  type FormEventHandler,
  type ReactNode,
  type ComponentPropsWithoutRef,
} from 'react'
import type { Bot, Goal, TeamEngine } from '../../../shared/team'
import { IconClose } from '../icons'
import { engineName, goalStatus, priorityNames } from './model'

// Use project order (including paused and archived members), never the
// filtered roster or the speaking order of a meeting, to assign colours.
export const TeamMembers = createContext<readonly Bot[]>([])

export function memberTone(index: number) {
  return index < 0 ? undefined : index % 6
}

export function Avatar({ bot, large }: { bot: Bot; large?: boolean }) {
  const members = useContext(TeamMembers)
  const index = members.findIndex((member) => member.id === bot.id)
  return (
    <span
      aria-hidden="true"
      className={large ? 'tm-face tm-identity large' : 'tm-face tm-identity'}
      data-tone={memberTone(index)}
      data-initial={Array.from(bot.name.trim())[0]?.toUpperCase()}
    />
  )
}

export function Status({ goal, pending }: { goal: Pick<Goal, 'status'>; pending?: boolean }) {
  return (
    <span className={`tm-badge ${pending ? 'pending' : goal.status}`}>
      {pending ? t('Needs a decision', '待你决定') : goalStatus[goal.status]}
    </span>
  )
}

export function Notice({ children, onClose }: { children: ReactNode; onClose?: () => void }) {
  return (
    <div role="alert" className="tm-notice">
      <span>{children}</span>
      {onClose && (
        <button type="button" className="icon-btn small" aria-label={t('Dismiss notice', '关闭提醒')} onClick={onClose}>
          <IconClose />
        </button>
      )}
    </div>
  )
}

export function Modal({
  title,
  onClose,
  children,
  footer,
  onSubmit,
  error,
  pending = false,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  onSubmit?: FormEventHandler<HTMLFormElement>
  error?: string | null
  pending?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  // Close while the dialog is still attached so focus returns to its opener.
  useLayoutEffect(() => {
    const node = ref.current
    node?.showModal()
    // React's mount-time autoFocus runs before a native dialog is visible.
    node?.querySelector<HTMLElement>('[data-initial-focus]')?.focus()
    return () => node?.close()
  }, [])
  const content = (
    <>
      <div className={footer ? 'tm-modal-body tm-form' : 'tm-modal-body'}>{children}</div>
      {error && <Notice>{error}</Notice>}
      {footer && <footer className="tm-modal-footer tm-actions end">{footer}</footer>}
    </>
  )
  return (
    <dialog
      className="tm-modal"
      ref={ref}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault()
        if (!pending) onClose()
      }}
    >
      <div className="tm-row tm-modal-head">
        <h2 id={id}>{title}</h2>
        <button type="button" className="icon-btn" aria-label={t('Close', '关闭')} disabled={pending} onClick={onClose}>
          <IconClose size={19} />
        </button>
      </div>
      {onSubmit ? (
        <form
          className="tm-modal-stack"
          onSubmit={onSubmit}
          onInvalid={(event) => {
            // A numeric limit inside a collapsed disclosure may need correction.
            const section = event.target instanceof Element && event.target.closest('details')
            if (section) section.open = true
          }}
        >
          {content}
        </form>
      ) : (
        <div className="tm-modal-stack">{content}</div>
      )}
    </dialog>
  )
}

// React 19's DOM validator still rejects the button inside a customizable select.
// Keep the native picker and keyboard behavior, including for uncontrolled forms.
function mountSelectedLabel(select: HTMLSelectElement | null) {
  if (!select) return
  const trigger = document.createElement('button')
  trigger.type = 'button'
  trigger.dataset.tooltipIgnore = 'true'
  trigger.append(document.createElement('selectedcontent'))
  select.prepend(trigger)
  return () => trigger.remove()
}

export function Picker(props: ComponentPropsWithoutRef<'select'>) {
  const picker = useRef<HTMLSelectElement>(null)
  useLayoutEffect(() => mountSelectedLabel(picker.current), [])
  useLayoutEffect(() => {
    // Chromium clones the label on selection, but not when React translates or
    // renames the same option. Refresh that copy without resetting the value.
    const select = picker.current
    const label = select?.querySelector('selectedcontent')
    const text = select?.selectedOptions[0]?.textContent ?? ''
    if (label && label.textContent !== text) label.textContent = text
  }, [props.children, props.value])
  return <select {...props} ref={picker} />
}

export function EnginePicker({
  value,
  onChange,
  engines,
}: {
  value: TeamEngine
  onChange: (engine: TeamEngine) => void
  engines: TeamEngine[]
}) {
  return (
    <>
      <label>
        {t('Runtime', '运行方式')}
        <Picker
          value={value}
          aria-label={t('Runtime', '运行方式')}
          required
          onChange={(event) => onChange(event.target.value as TeamEngine)}
        >
          {!engines.includes(value) && (
            <option disabled value={value}>
              {engineName[value]}{t(' (unavailable)', '（不可用）')}
            </option>
          )}
          {engines.map((id) => (
            <option key={id} value={id}>
              {engineName[id]}
            </option>
          ))}
        </Picker>
      </label>
      {!engines.length && (
        <span className="tm-sub tm-engine-note" role="status">
          {t('No runtime available. Check your settings and sign-in status.', '没有可用的引擎，请检查应用设置和登录状态。')}
        </span>
      )}
      {value === 'custom' && engines.includes(value) && (
        <span className="tm-sub tm-engine-note">{t('Custom CLIs enforce their own file permissions. Only use programs you trust.', '自定义 CLI 自行执行读写限制，请仅使用你信任的程序。')}</span>
      )}
    </>
  )
}

export function BotOptions({
  bots,
  omit,
  allowPaused = false,
}: {
  bots: Bot[]
  omit?: string
  allowPaused?: boolean
}) {
  return (
    <>
      {bots
        .filter((bot) => !bot.archived && bot.id !== omit)
        .map((bot) => (
          <option value={bot.id} disabled={bot.paused && !allowPaused} key={bot.id}>
            {bot.name} · {bot.role}
            {bot.paused ? t(' (paused)', '（已暂停）') : ''}
          </option>
        ))}
    </>
  )
}

export function Priority({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  return (
    <label>
      {t('Priority', '优先级')}
      <Picker value={value} onChange={(event) => onChange(Number(event.target.value))}>
        {priorityNames.map((title, i) => (
          <option value={i} key={title}>
            {title}
          </option>
        ))}
      </Picker>
    </label>
  )
}
