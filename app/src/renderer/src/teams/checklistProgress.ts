import type { Goal } from '../../../shared/team'

export function checklistScope(project: string | undefined, goal: Goal | undefined, text: string) {
  if (!project || goal?.status !== 'delivered' || goal.artifacts?.length || text !== goal.result) return
  return 'openyak.checklist.' + JSON.stringify([project, goal.id, goal.version])
}

export function readCheck(key: string, initial: boolean) {
  try {
    const value = localStorage.getItem(key)
    return { checked: value === '1' || (value !== '0' && initial), failed: false }
  } catch {
    return { checked: initial, failed: true }
  }
}

export function saveCheck(key: string, checked: boolean) {
  try {
    localStorage.setItem(key, checked ? '1' : '0')
    return { checked, failed: false }
  } catch {
    return { checked, failed: true }
  }
}
