import { t } from './locale'
import { useCallback, useEffect, useState } from 'react'
import type {
  Agent,
  CoreState,
  AgentId,
  ElicitationRequest,
  ElicitationResponse,
  PermissionRequest,
  PermissionResponse,
  Project,
  ThemePreference,
} from '../../shared/protocol'
import { request } from './api'
import { ButtonTooltip } from './ButtonTooltip'
import { Settings } from './Settings'
import { LanguagePreference, useLanguagePreference } from './LanguageSetting'
import { readThemePreference, THEME_KEY } from './theme'
import { TeamWorkspace } from './teams/TeamWorkspace'
import { errorText, type RuntimeRequests } from './teams/model'
import { useTeamPortfolio } from './teams/useTeamPortfolio'

export interface PendingPermission {
  request: PermissionRequest
  resolve: (res: PermissionResponse | null) => void
}

export interface PendingElicitation {
  request: ElicitationRequest
  resolve: (res: ElicitationResponse | null) => void
}

const PROJECT_KEY = 'openyak.team.route'
const ENABLED_KEY = 'openyak.providers.enabled'
const DEFAULT_KEY = 'openyak.providers.default'
const PREDICTIONS_KEY = 'openyak.composer.predictions'
const SETUP_URLS: Record<AgentId, string> = {
  claude: 'https://docs.anthropic.com/en/docs/claude-code',
  codex: 'https://github.com/openai/codex',
}

function preference(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function remember(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // Preferences still apply to this window if storage is unavailable.
  }
}

function readEnabled(): Record<AgentId, boolean> {
  try {
    const saved = JSON.parse(preference(ENABLED_KEY) ?? '{}')
    return { codex: saved.codex !== false, claude: saved.claude !== false }
  } catch {
    return { codex: true, claude: true }
  }
}

// Requests may belong to a different project. Keep them alive across project
// switches and let the workspace match them to the appropriate Bot.
function useRuntimeRequests(): RuntimeRequests & { core: CoreState } {
  const [permissions, setPermissions] = useState<PendingPermission[]>([])
  const [elicitations, setElicitations] = useState<PendingElicitation[]>([])
  const [core, setCore] = useState<CoreState>({ status: 'starting' })
  useEffect(() => {
    const offNotification = window.openyak.onNotification((event) => {
      if (event.method !== 'runtime.request.closed') return
      const id = (event.params as { request_id: string }).request_id
      setPermissions((items) => items.filter((item) => item.request.request_id !== id))
      setElicitations((items) => items.filter((item) => item.request.request_id !== id))
    })
    const offPermission = window.openyak.onPermissionRequest(
      (request) =>
        new Promise<PermissionResponse | null>((resolve) => {
          setPermissions((items) => [...items, { request, resolve }])
        }),
    )
    const offElicitation = window.openyak.onElicitationRequest(
      (request) =>
        new Promise<ElicitationResponse | null>((resolve) => {
          setElicitations((items) => [...items, { request, resolve }])
        }),
    )
    let heard = false
    const offCore = window.openyak.onCoreState((state) => {
      heard = true
      setCore(state)
      if (state.status === 'running') return
      setPermissions([])
      setElicitations([])
    })
    // Core can fail before this window is listening.
    void window.openyak.coreState().then((state) => {
      if (!heard) setCore(state)
    })
    return () => {
      offNotification()
      offPermission()
      offElicitation()
      heard = true
      offCore()
    }
  }, [])

  return {
    permissions,
    elicitations,
    core,
    onPermission(pending, option) {
      pending.resolve({ option_id: option })
      setPermissions((items) => items.filter((item) => item !== pending))
    },
    onElicitation(pending, response) {
      pending.resolve(response)
      setElicitations((items) => items.filter((item) => item !== pending))
    },
  }
}

function ServiceNotice({ core }: { core: CoreState }) {
  if (core.status === 'restarting')
    return <>{t('Reconnecting to the local service. Your saved work is safe.', '正在重新连接本机服务，已保存的内容不受影响。')}</>
  return (
    <>
      {t('The local service has stopped.', '本机服务已停止。')}{' '}
      <button className="tm-link" onClick={() => void window.openyak.restartCore()}>{t('Restart', '重新启动')}</button>
      <button className="tm-link" onClick={() => void window.openyak.showLogs()}>{t('Show logs', '查看日志')}</button>
      {core.detail && <details><summary>{t('Details', '详细信息')}</summary>{core.detail}</details>}
    </>
  )
}

export function App() {
  const [projects, setProjects] = useState<Project[] | null>(null)
  const [selectedId, setSelectedId] = useState(() => preference(PROJECT_KEY))
  const [agents, setAgents] = useState<Agent[]>([])
  const [enabled, setEnabled] = useState(readEnabled)
  const [preferred, setPreferred] = useState<AgentId>(() =>
    preference(DEFAULT_KEY) === 'claude' ? 'claude' : 'codex',
  )
  const [theme, setTheme] = useState<ThemePreference>(readThemePreference)
  const language = useLanguagePreference()
  const [predictions, setPredictions] = useState(() => preference(PREDICTIONS_KEY) !== 'false')
  const [scanning, setScanning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const report = useCallback((err: unknown) => setError(errorText(err)), [])
  const { core, ...runtime } = useRuntimeRequests()
  const portfolio = useTeamPortfolio(projects ?? [], report)
  // Only project ids are restorable. A removed project or a legacy view name
  // falls back to the first available project, never to a new conversation.
  const project = projects?.find((item) => item.id === selectedId) ?? projects?.[0]
  const projectId = project?.id ?? null
  const available = agents.map((agent) => ({ ...agent, available: agent.available && enabled[agent.id] }))
  const defaultProvider =
    available.find((agent) => agent.available && agent.id === preferred)?.id ??
    available.find((agent) => agent.available)?.id ??
    'codex'

  const load = useCallback(() => {
    let active = true
    void Promise.all([request<Project[]>('project.list'), request<Agent[]>('agent.list')])
      .then(([list, providers]) => {
        if (!active) return
        setProjects(list)
        setAgents(providers)
        setError(null)
      })
      .catch((err) => {
        if (active) report(err)
      })
    return () => {
      active = false
    }
  }, [report])
  useEffect(load, [load])
  // Core kept everything it had saved. Read it again from the new process.
  useEffect(() => window.openyak.onNotification(({ method }) => {
    if (method === 'core.restarted') load()
  }), [load])
  // A first start that failed leaves nothing on screen to refresh.
  const ready = core.status === 'running'
  useEffect(() => {
    if (ready && !projects) return load()
  }, [ready, projects, load])

  useEffect(() => {
    if (projects !== null) remember(PROJECT_KEY, projectId)
  }, [projects, projectId])

  // The first confirmed plan can name a project even from another view.
  // Merge just that name, preserving selection, settings and newer manual edits.
  useEffect(() => {
    return window.openyak.onNotification(({ method, params }) => {
      if (method !== 'team.changed') return
      const change = params as { project_id: string; project_renamed?: boolean }
      if (!change.project_renamed) return
      const before = projects?.find(p => p.id === change.project_id)
      if (!before) return
      void request<Project[]>('project.list').then(list => {
        const renamed = list.find(p => p.id === before.id)
        if (renamed) setProjects(current => current?.map(p =>
          p.id === before.id && p.name === before.name ? { ...p, name: renamed.name } : p,
        ) ?? null)
      }).catch(report)
    })
  }, [projects, report])

  useEffect(() => {
    void window.openyak.setTheme(theme).catch(report)
  }, [theme, report])

  const service = core.status === 'restarting' || core.status === 'stopped' ? <ServiceNotice core={core} /> : null
  if (!projects) {
    return (
      <main className="tm-shell">
        <div className="tm-intro">
          {service ? <div role="alert">{service}</div> : error ? (
            <>
              <p role="alert">{error}</p>
              <button className="tm-action" onClick={() => window.location.reload()}>
                {t('Reload', '重新加载')}
              </button>
            </>
          ) : (
            <p role="status">{t('Loading projects…', '正在读取项目…')}</p>
          )}
        </div>
      </main>
    )
  }

  function select(id: string | null) {
    setSelectedId(id)
    setError(null)
  }

  return (
    <LanguagePreference value={language}>
      <TeamWorkspace
        {...runtime}
        predictions={predictions}
        enableCodex={() => {
          const next = { ...enabled, codex: true }
          setEnabled(next)
          remember(ENABLED_KEY, JSON.stringify(next))
        }}
        projects={projects}
        portfolio={portfolio}
        projectId={projectId}
        agents={available}
        defaultProvider={defaultProvider}
        notice={service ?? error}
        onClearError={service ? undefined : () => setError(null)}
        onProject={select}
        onCreated={(created) => {
          setProjects([...projects, created])
          select(created.id)
        }}
        onUpdated={(updated) => {
          setProjects(projects.map((item) => (item.id === updated.id ? updated : item)))
        }}
        onDeleted={(id) => {
          const remaining = projects.filter((item) => item.id !== id)
          setProjects(remaining)
          if (id === projectId) select(remaining[0]?.id ?? null)
        }}
        settings={
          <Settings
            agents={agents}
            predictions={predictions}
            onPredictionsChange={(enabled) => {
              setPredictions(enabled)
              remember(PREDICTIONS_KEY, String(enabled))
            }}
            enabled={enabled}
            defaultProvider={defaultProvider}
            scanning={scanning}
            providerChangesLocked={portfolio.some((p) => p.goals.some((g) => g.status === 'running'))}
            theme={theme}
            projectPath={project?.path ?? null}
            onEnabledChange={(id, value) => {
              const next = { ...enabled, [id]: value }
              setEnabled(next)
              remember(ENABLED_KEY, JSON.stringify(next))
            }}
            onDefaultChange={(id) => {
              setPreferred(id)
              remember(DEFAULT_KEY, id)
            }}
            onRescan={() => {
              setScanning(true)
              void request<Agent[]>('agent.list')
                .then(setAgents)
                .catch(report)
                .finally(() => setScanning(false))
            }}
            onOpenSetup={(id) => void window.openyak.openExternal(SETUP_URLS[id]).catch(report)}
            onThemeChange={(value) => {
              setTheme(value)
              remember(THEME_KEY, value)
            }}
          />
        }
      />
      <ButtonTooltip />
    </LanguagePreference>
  )
}
