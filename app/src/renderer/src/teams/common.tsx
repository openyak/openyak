import { t } from '../locale'
import { CodeIcon } from '@phosphor-icons/react/dist/csr/Code'
import { TreeStructureIcon } from '@phosphor-icons/react/dist/csr/TreeStructure'
import { ClipboardTextIcon } from '@phosphor-icons/react/dist/csr/ClipboardText'
import { SealCheckIcon } from '@phosphor-icons/react/dist/csr/SealCheck'
import { UserCircleIcon } from '@phosphor-icons/react/dist/csr/UserCircle'
import { PenNibIcon } from '@phosphor-icons/react/dist/csr/PenNib'
import {
  useEffect,
  useId,
  useRef,
  type FormEventHandler,
  type ReactNode,
  type ComponentPropsWithoutRef,
} from 'react'
import type { Bot, Goal, TeamEngine } from '../../../shared/team'
import { IconClose } from '../icons'
import { engineName, goalStatus, priorityNames } from './model'

export function Avatar({ bot, large }: { bot: Bot; large?: boolean }) {
  const role = bot.role.toLowerCase()
  const Icon = /^(cto|ceo|project lead|lead|主编|负责人|项目负责人|总监)$/.test(role)
    ? TreeStructureIcon
    : /^(pm|secretary|project manager|product manager|产品经理|策划|项目经理|秘书)$/.test(role)
      ? ClipboardTextIcon
      : /开发|工程师|developer|engineer/.test(role)
        ? CodeIcon
        : /^(qa|reviewer|independent reviewer|复核|核查员|测试)$/.test(role)
          ? SealCheckIcon
          : /撰稿|设计|作者|writer|designer/.test(role)
            ? PenNibIcon
            : UserCircleIcon
  return (
    <span aria-hidden="true" className={large ? 'tm-face large' : 'tm-face'}>
      <Icon size={large ? 27 : 18} />
    </span>
  )
}

export function Status({ goal, pending }: { goal: Goal; pending?: boolean }) {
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
  useEffect(() => {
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
// Let Chromium keep the selected label synchronized, including for uncontrolled forms.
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
  return <select {...props} ref={mountSelectedLabel} />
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
