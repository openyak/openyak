import { useMemo, useSyncExternalStore } from 'react'
import type { TeamSnapshot, WorkActivity } from '../../../shared/team'
import { recordActivity } from './model'

// A worker can start before team.changed refreshes the snapshot. Keep a
// bounded window across project switches and join on the unique runtime task.
let recent: WorkActivity[] = []
function subscribe(notify: () => void) {
  return window.openyak.onNotification(({ method, params }) => {
    if (method !== 'team.activity') return
    recent = recordActivity(recent, params as WorkActivity)
    notify()
  })
}

function selectActivity(snapshot: TeamSnapshot | null) {
  const running = new Set(snapshot?.attempts
    .filter(attempt => attempt.kind !== 'dialog' && attempt.status === 'running')
    .map(attempt => attempt.task_id))
  let current: WorkActivity[] = []
  return () => {
    const next = recent.filter(entry => running.has(entry.task_id))
    // Updates to another project should not re-render the whole workspace.
    if (next.length !== current.length || next.some((entry, i) => entry !== current[i])) current = next
    return current
  }
}

export function useWorkActivity(snapshot: TeamSnapshot | null) {
  const select = useMemo(() => selectActivity(snapshot), [snapshot])
  const activity = useSyncExternalStore(subscribe, select)
  return useMemo(() => snapshot && activity.length ? { ...snapshot, activity } : snapshot, [snapshot, activity])
}
