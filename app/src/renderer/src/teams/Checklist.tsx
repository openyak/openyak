import { createContext, useContext, useEffect, useState } from 'react'
import type { Components } from 'react-markdown'
import type { ElementContent } from 'hast'
import { t } from '../locale'
import { readCheck, saveCheck } from './checklistProgress'
import './checklist.css'

export const ChecklistScope = createContext<string | undefined>(undefined)
const Item = createContext<{ key: string; label: string } | null>(null)

function itemText(nodes: ElementContent[]): string {
  return nodes.map(node => {
    if (node.type === 'text') return node.value
    if (node.type === 'element' && !['ul', 'ol'].includes(node.tagName)) return itemText(node.children)
    return ''
  }).join('').trim()
}

function Check({ name, label, initial }: { name: string; label: string; initial: boolean }) {
  const [state, setState] = useState(() => readCheck(name, initial))
  // Chat and delivery details can show the same checklist simultaneously.
  useEffect(() => {
    const update = (event: Event) => setState((event as CustomEvent<typeof state>).detail)
    window.addEventListener(name, update)
    return () => window.removeEventListener(name, update)
  }, [name])
  return <input type="checkbox" className="tm-local-check" aria-label={label}
    data-unsaved={state.failed || undefined} checked={state.checked} onChange={event => {
      const next = saveCheck(name, event.currentTarget.checked)
      setState(next)
      window.dispatchEvent(new CustomEvent(name, { detail: next }))
    }} />
}

export const checklistComponents: Components = {
  li: function ListItem({ node, children, ...props }) {
    const scope = useContext(ChecklistScope)
    const offset = node?.position?.start.offset
    if (!scope || offset === undefined || !props.className?.includes('task-list-item')) {
      return <li {...props}>{children}</li>
    }
    const key = scope + '.' + offset
    const label = itemText(node!.children) || t('Checklist item', '清单项')
    return <li {...props}><Item value={{ key, label }}>{children}</Item></li>
  },
  input: function TaskInput({ node, ...props }) {
    void node
    const item = useContext(Item)
    if (!item || props.type !== 'checkbox') return <input {...props} />
    return <Check key={item.key} name={item.key} label={item.label} initial={!!props.checked} />
  },
}

export function ChecklistHint() {
  return <div className="tm-check-hint" role="status">
    <span>{t('Checks are saved on this device.', '勾选进度仅保存在本机。')}</span>
    <span>{t('Couldn’t save checks on this device.', '无法在本机保存勾选进度。')}</span>
  </div>
}
