import { useEffect, useState } from 'react'
import type { Project } from '../../../shared/protocol'
import type { PortfolioProject } from './model'

// Refresh across projects even when the user is answering another Bot.
export function useTeamPortfolio(projects: Project[], report: (error: unknown) => void) {
  const [portfolio, setPortfolio] = useState<PortfolioProject[]>([])
  useEffect(() => {
    if (!projects.length) return
    let timer = 0
    let revision = 0
    const reload = () => {
      if (timer) return
      timer = window.setTimeout(() => {
        timer = 0
        const sequence = ++revision
        void window.openyak
          .request<PortfolioProject[]>('team.portfolio')
          .then((next) => {
            if (sequence === revision) setPortfolio(next)
          })
          .catch((error) => {
            if (sequence === revision) report(error)
          })
      }, 120)
    }
    const unsubscribe = window.openyak.onNotification((event) => {
      if (event.method === 'team.changed' || event.method === 'core.restarted') reload()
    })
    window.addEventListener('focus', reload)
    reload()
    return () => {
      ++revision
      window.clearTimeout(timer)
      window.removeEventListener('focus', reload)
      unsubscribe()
    }
  }, [projects, report])
  return portfolio.filter((item) => projects.some((p) => p.id === item.project_id))
}
