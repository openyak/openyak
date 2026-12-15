import { t } from '../locale'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { UsersThreeIcon } from '@phosphor-icons/react/dist/csr/UsersThree'
import { TrayIcon } from '@phosphor-icons/react/dist/csr/Tray'
import { SquaresFourIcon } from '@phosphor-icons/react/dist/csr/SquaresFour'
import type { Bot, TeamSnapshot } from '../../../shared/team'
import type { Project } from '../../../shared/protocol'
import {
  IconChevronDown,
  IconChevronRight,
  IconFolder,
  IconPlus,
  IconSettings,
  IconSidebarToggle,
  IconTools,
  IconSearch,
  IconClose,
} from '../icons'
import { StartChat, EnableCodex } from './StartChat'
import { Avatar, Modal, Notice, Picker } from './common'
import {
  draftKey,
  emptyDraft,
  type ChatDraft,
  errorText,
  goalHeading,
  goalStatus,
  isTeamUpdate,
  pendingCount,
  sortGoals,
  projectRequests,
  reportingTree,
  type ReportingNode,
  type Mutate,
  type Session,
  type View,
  type WorkspaceProps,
} from './model'
import { Roster } from './ReportingTree'
import { NewProject, BotEditor, Templates } from './TeamRoster'
import { TeamConfig } from './TeamSettings'
import { GoalDetail, Overview, Inbox, Portfolio } from './TeamGoals'
import { TeamChat } from './TeamChat'

type Route = { view: View; id?: string; goalId?: string }
type Overlay =
  { kind: 'bot'; bot?: Bot; managerId?: string } | { kind: 'project' } | { kind: 'app-settings' }
const isMac = navigator.platform.startsWith('Mac')
const pages: Record<View, string> = {
  overview: t('Project overview', '项目概览'),
  inbox: t('Decisions', '待我决定'),
  roster: t('Team members', '团队成员'),
  chat: t('Chat', '对话'),
  settings: t('Project settings', '项目设置'),
  goal: t('Goal details', '目标详情'),
  portfolio: t('All projects', '全部项目'),
}

// Keep an explicit template choice through a project switch or restart until
// the first Bot is created. A blocked storage API must still allow manual setup.
const manualProjects = new Set<string>()
function manualSetup(id: string) {
  try {
    return manualProjects.has(id) || localStorage.getItem('openyak:manual-team:' + id) === '1'
  } catch {
    return manualProjects.has(id)
  }
}

function rememberManualSetup(id: string, manual: boolean) {
  if (manual) manualProjects.add(id)
  else manualProjects.delete(id)
  try {
    const key = 'openyak:manual-team:' + id
    if (manual) localStorage.setItem(key, '1')
    else localStorage.removeItem(key)
  } catch { /* The in-memory choice still applies to this window. */ }
}

function BotTree({
  nodes,
  currentId,
  unread,
  depth = 0,
  onSelect,
  data,
}: {
  nodes: ReportingNode[]
  currentId?: string
  unread: ReadonlyMap<string, string>
  depth?: number
  onSelect: (id: string) => void
  data: TeamSnapshot
}) {
  const [collapsed, setCollapsed] = useState<string[]>([])
  if (!nodes.length) return null
  return (
    <ul className={`tm-tree${depth > 3 ? ' deep' : ''}`}>
      {nodes.map(({ bot, reports }) => {
        const hasReports = reports.length > 0
        const open = !collapsed.includes(bot.id)
        const active = data.attempts.find((item) => item.bot_id === bot.id && item.status === 'running')
        return (
          <li key={bot.id}>
            <div className="tm-person">
              <button
                type="button"
                className="tm-nav"
                aria-current={currentId === bot.id || undefined}
                title={`${bot.name} · ${bot.role}`}
                onClick={() => onSelect(bot.id)}
              >
                <Avatar bot={bot} />
                <span className="tm-name">{bot.name}</span>
                <small className="tm-name">{bot.role}</small>
                {unread.has(bot.id) ? (
                  <span role="status" aria-label={t('New report', '有新汇报')} className="tm-pulse tm-unread" />
                ) : bot.paused ? (
                  <small>{t('Paused', '已暂停')}</small>
                ) : (
                  active && <span role="status" aria-label={active.kind === 'dialog' ? t('Replying', '正在回复') : active.kind === 'review' ? t('Reviewing', '正在复核') : t('Working', '执行中')} className="tm-pulse" />
                )}
              </button>
              {hasReports && (
                <button
                  className="tm-tree-toggle"
                  aria-label={t(`${open ? 'Collapse' : 'Expand'} direct reports for ${bot.name}`, `${open ? '收起' : '展开'}${bot.name}的下属`)}
                  aria-expanded={open}
                  onClick={() =>
                    setCollapsed(open ? [...collapsed, bot.id] : collapsed.filter((id) => id !== bot.id))
                  }
                >
                  {open ? <IconChevronDown /> : <IconChevronRight />}
                </button>
              )}
            </div>
            {open && hasReports && (
              <BotTree
                nodes={reports}
                currentId={currentId}
                unread={unread}
                depth={depth + 1}
                onSelect={onSelect}
                data={data}
              />
            )}
          </li>
        )
      })}
    </ul>
  )
}

interface Drafts {
  getDraft: (botId: string) => ChatDraft
  updateDraft: (botId: string, patch: Partial<ChatDraft>) => void
}

export function TeamWorkspace(props: WorkspaceProps) {
  const [drafts, setDrafts] = useState<Record<string, ChatDraft>>({})
  const selected = props.projects.find((p) => p.id === props.projectId) ?? props.projects[0]
  const keyFor = (botId: string) => draftKey(selected?.id ?? '', botId)
  const getDraft = (botId: string) => drafts[keyFor(botId)] ?? emptyDraft
  const updateDraft = (botId: string, patch: Partial<ChatDraft>) => {
    const key = keyFor(botId)
    setDrafts((prev) => ({ ...prev, [key]: { ...(prev[key] ?? emptyDraft), ...patch } }))
  }
  return <Workspace key={selected?.id ?? 'empty'} {...props} project={selected}
    getDraft={getDraft} updateDraft={updateDraft} />
}

// A delivered report belongs to the reporting Bot's chat. Remember just the
// last report ID seen there, so a background delivery survives navigation.
function useUnreadReports(projectId: string | undefined, data: TeamSnapshot | null) {
  const key = 'openyak:seen-reports:' + projectId
  const [seen, setSeen] = useState<Map<string, string>>(() => {
    try {
      return new Map(JSON.parse(localStorage.getItem(key) ?? '[]'))
    } catch {
      return new Map()
    }
  })
  const unread = useMemo(() => {
    const latest = new Map<string, string>()
    for (const message of data?.messages ?? []) {
      if (isTeamUpdate(message)) latest.set(message.bot_id, message.id)
    }
    for (const [id, messageId] of seen) {
      if (latest.get(id) === messageId) latest.delete(id)
    }
    return latest
  }, [data, seen])
  const markRead = useCallback((bot: string, message: string) => {
    const next = new Map(seen).set(bot, message)
    setSeen(next)
    try {
      localStorage.setItem(key, JSON.stringify([...next]))
    } catch { /* Reading still works when storage is unavailable. */ }
  }, [key, seen])
  return { unread, markRead }
}

function useTeamMutation(
  projectId: string | undefined,
  accept: (next: TeamSnapshot) => void,
  report: Session['report'],
) {
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  const mutate = useCallback<Mutate>(
    async (method, params) => {
      if (running.current || !projectId) return null
      running.current = true
      setBusy(true)
      report(null)
      try {
        const next = await window.openyak.request<TeamSnapshot>(method, {
          ...params,
          project_id: projectId,
        })
        accept(next)
        return next
      } catch (err) {
        report(err)
        return null
      } finally {
        running.current = false
        setBusy(false)
      }
    },
    [accept, projectId, report],
  )
  return { busy, mutate }
}

function Workspace(props: WorkspaceProps & Drafts & { project?: Project }) {
  const { project, projects, portfolio, onProject, onCreated, onUpdated, onDeleted } = props
  const [data, setData] = useState<TeamSnapshot | null>(null)
  const [route, setRoute] = useState<Route | null>(null)
  const [overlay, setOverlay] = useState<Overlay | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sidebar, setSidebar] = useState(true)
  const [tools, setTools] = useState<HTMLDivElement | null>(null)
  const [search, setSearch] = useState<string | null>(null)
  const find = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if (e.isComposing || !(e.metaKey || e.ctrlKey) || document.querySelector('dialog[open]')) return
      if (e.key.toLowerCase() === 'k' && data) {
        e.preventDefault()
        setSidebar(true)
        setSearch('')
        requestAnimationFrame(() => find.current?.focus())
      }
      if (
        e.key.toLowerCase() === 'b' &&
        !(e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement)
      ) {
        e.preventDefault()
        setSidebar((visible) => !visible)
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [data])
  const projectId = project?.id
  const [manual, setManual] = useState(() => !!projectId && manualSetup(projectId))
  const codexAvailable = props.agents.some((agent) => agent.id === 'codex' && agent.available)
  const { unread, markRead } = useUnreadReports(projectId, data)
  const report = useCallback((error: unknown) => setError(error === null ? null : errorText(error)), [])
  const accept = useCallback(
    (next: TeamSnapshot) => {
      if (next.project_id !== projectId) return
      if (manual && next.bots.length) {
        rememberManualSetup(next.project_id, false)
        setManual(false)
      }
      setData((previous) => (!previous || next.seq >= previous.seq ? next : previous))
    },
    [projectId, manual],
  )
  const refresh = useCallback(async () => {
    if (!projectId) return
    try {
      const params = { project_id: projectId }
      const snapshot = await window.openyak.request<TeamSnapshot>('team.snapshot', params)
      // Only the selected, never-staffed project starts automatically. The core
      // repeats the check atomically in case another window acted meanwhile.
      if (
        !manual &&
        !snapshot.bots.length &&
        snapshot.settings.enabled &&
        codexAvailable &&
        snapshot.engines.includes('codex')
      ) {
        try {
          accept(await window.openyak.request<TeamSnapshot>('team.bootstrap', params))
          return
        } catch (err) {
          // Keep the project usable and let the owner retry from the template list.
          setManual(true)
          report(err)
        }
      }
      accept(snapshot)
    } catch (err) {
      report(err)
    }
  }, [projectId, accept, report, manual, codexAvailable])

  // One committed snapshot per project. Older asynchronous reads must never undo a newer event.
  useEffect(() => {
    if (!projectId) return
    let timer = 0
    const invalidate = () => {
      if (timer) return
      timer = window.setTimeout(() => {
        timer = 0
        void refresh()
      }, 60)
    }
    const unsubscribe = window.openyak.onNotification((n) => {
      if (n.method === 'team.changed' && (n.params as { project_id: string }).project_id === projectId)
        invalidate()
    })
    window.addEventListener('focus', invalidate)
    invalidate()
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', invalidate)
      unsubscribe()
    }
  }, [projectId, project?.path, refresh])

  const { busy, mutate } = useTeamMutation(projectId, accept, report)
  const navigate: Session['navigate'] = (view, id, goalId) => {
    setError(null)
    setOverlay(null)
    setSearch(null)
    if (view === 'chat' && id && goalId) {
      props.updateDraft(id, { assign: false, target: goalId, base: '' })
    }
    setRoute({ view, id, goalId })
  }
  const bots = data?.bots.filter((bot) => !bot.archived) ?? []
  const hierarchy = reportingTree(bots).sort(
    (a, b) => Number(b.bot.system_role === 'secretary') - Number(a.bot.system_role === 'secretary'),
  )
  const term = search?.trim().toLowerCase()
  const matches = term
    ? bots.filter((b) => [b.name, b.role].some((v) => v.toLowerCase().includes(term)))
    : []
  const foundGoals =
    term && data
      ? sortGoals(data.goals).filter((g) =>
          [g.title, g.objective].some((v) => v.toLowerCase().includes(term)),
        )
      : []
  const fallback =
    bots.find((b) => b.id === data?.settings.default_bot_id && !b.paused) ??
    bots.find((b) => !b.paused) ??
    bots[0]
  const selected = (route?.view === 'chat' ? bots.find((b) => b.id === route.id) : undefined) ?? fallback
  const view = route?.view ?? (selected ? 'chat' : 'overview')
  const engines =
    data?.engines.filter((id) => id === 'custom' || props.agents.some((a) => a.available && a.id === id)) ??
    []
  const runtime = data ? projectRequests(props, data) : props
  const pending =
    (data ? pendingCount(data) : 0) +
    runtime.permissions.length +
    runtime.elicitations.length
  const elsewhere =
    portfolio.filter((item) => item.project_id !== projectId).reduce((sum, item) => sum + item.pending, 0) +
    [...props.permissions, ...props.elicitations].filter(
      (item) => item.request.project_id && item.request.project_id !== projectId,
    ).length
  const session: Session | null = data
    ? { data, navigate, mutate, busy, engines, report, runtime, projectName: project?.name ?? '', predictions: props.predictions }
    : null
  const edit = (bot?: Bot, managerId?: string) => {
    setError(null)
    setOverlay({ kind: 'bot', bot, managerId })
  }
  const close = () => {
    setOverlay(null)
    setError(null)
  }
  const newProject = () => {
    setOverlay({ kind: 'project' })
    setError(null)
  }
  const nav = (target: View, icon: React.ReactNode, count = 0) => (
    <button
      type="button"
      className="tm-nav"
      aria-current={view === target || undefined}
      onClick={() => navigate(target)}
    >
      {icon}
      {pages[target]}
      {count > 0 && <span className="tm-count">{count}</span>}
    </button>
  )
  const title = view === 'chat' && selected ? selected.name : pages[view]
  const intro = !bots.length && (view === 'overview' || view === 'roster' || view === 'chat')
  return (
    <div className="tm-shell" lang={t('en', 'zh-CN')}>
      {sidebar && (
        <aside className="tm-side" aria-label={t('Project team', '项目团队')}>
          <div className={`titlebar sidebar-titlebar${isMac ? ' with-traffic-lights' : ''}`}>
            <button className="icon-btn" aria-label={t('Hide sidebar', '收起侧栏')} onClick={() => setSidebar(false)}>
              <IconSidebarToggle open />
            </button>
            {data && (
              <button
                type="button"
                className="icon-btn tm-find"
                title={t('Search members and goals', '搜索成员和目标')}
                aria-label={t('Search members and goals', '搜索成员和目标')}
                aria-pressed={search !== null}
                onClick={() => setSearch(search === null ? '' : null)}
              >
                <IconSearch size={18} />
              </button>
            )}
          </div>
          <div className="tm-side-scroll">
            <div className="tm-project-select">
              <label>
                <IconFolder size={17} />
                <Picker
                  aria-label={t('Project', '项目')}
                  value={projectId ?? ''}
                  disabled={!projects.length}
                  onChange={(event) => onProject(event.target.value)}
                >
                  {!projects.length && <option value="">{t('No projects', '暂无项目')}</option>}
                  {projects.map((p) => (
                    <option value={p.id} key={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Picker>
                <IconChevronDown />
              </label>
              <button className="icon-btn" aria-label={t('New project', '新建项目')} title={t('New project', '新建项目')} onClick={newProject}>
                <IconPlus size={18} />
              </button>
            </div>
            {data && (
              <>
                {search !== null && (
                  <div className="tm-filter">
                    <IconSearch size={16} />
                    <input
                      type="search"
                      autoFocus
                      ref={find}
                      aria-label={t('Search project', '搜索项目')}
                      placeholder={t('Search members and goals', '搜索成员和目标')}
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing) return
                        if (e.key === 'Escape') setSearch(null)
                        if (e.key !== 'Enter') return
                        if (matches.length) navigate('chat', matches[0].id)
                        else if (foundGoals.length) navigate('goal', foundGoals[0].id)
                      }}
                    />
                    <button
                      className="icon-btn small"
                      aria-label={t('Close search', '关闭搜索')}
                      onClick={() => setSearch(null)}
                    >
                      <IconClose size={15} />
                    </button>
                  </div>
                )}
                {term ? (
                  <>
                    {!!matches.length && <div className="tm-side-caption">{t('Team members', '团队成员')}</div>}
                    {matches.map((b) => (
                      <button className="tm-nav" key={b.id} onClick={() => navigate('chat', b.id)}>
                        <Avatar bot={b} />
                        <span className="tm-name">{b.name}</span>
                        <small className="tm-name">{b.role}</small>
                      </button>
                    ))}
                    {!!foundGoals.length && <div className="tm-side-caption">{t('Goals', '目标')}</div>}
                    {foundGoals.map((g) => (
                      <button
                        className="tm-nav tm-found-goal"
                        key={g.id}
                        onClick={() => navigate('goal', g.id)}
                      >
                        <span className="tm-name">{goalHeading(g)}</span>
                        <small>{goalStatus[g.status]}</small>
                      </button>
                    ))}
                    {!matches.length && !foundGoals.length && (
                      <p className="tm-no-match" role="status">
                        {t('No matching members or goals', '未找到匹配的成员或目标')}
                      </p>
                    )}
                  </>
                ) : (
                  <>
                    {nav('overview', <SquaresFourIcon size={18} />)}
                    {nav('inbox', <TrayIcon size={18} />, pending)}
                    <div className="tm-row tm-side-caption">
                      <button aria-current={view === 'roster' || undefined} onClick={() => navigate('roster')}>
                        {t('Team', '团队')}
                      </button>
                      <button
                        className="icon-btn small"
                        aria-label={t('Manage team', '管理团队成员')}
                        title={t('Manage team', '管理团队成员')}
                        onClick={() => navigate('roster')}
                      >
                        <UsersThreeIcon size={17} />
                      </button>
                    </div>
                    <BotTree
                      nodes={hierarchy}
                      unread={unread}
                      currentId={view === 'chat' ? selected?.id : undefined}
                      data={data}
                      onSelect={(id) => navigate('chat', id)}
                    />
                  </>
                )}
              </>
            )}
          </div>
          <div className="tm-side-footer">
            {data && (
              <>
                {nav('portfolio', <IconFolder size={17} />, elsewhere)}
                {nav('settings', <IconTools size={17} />)}
              </>
            )}
            <button
              className="tm-nav tm-app-settings"
              onClick={() => setOverlay({ kind: 'app-settings' })}
              aria-haspopup="dialog"
            >
              <IconSettings size={17} />
              {t('OpenYak settings', 'OpenYak 设置')}
            </button>
          </div>
        </aside>
      )}
      <main className="main tm-main">
        <header
          className={`titlebar main-titlebar tm-heading${!sidebar && isMac ? ' with-traffic-lights' : ''}`}
        >
          {!sidebar && (
            <button className="icon-btn" aria-label={t('Show sidebar', '打开侧栏')} onClick={() => setSidebar(true)}>
              <IconSidebarToggle open={false} />
            </button>
          )}
          <div className="tm-heading-text">
            {view === 'chat' && selected ? (
              <h1>
                <button
                  className="tm-contact"
                  aria-label={t('Bot settings', 'Bot 设置')}
                  title={t('Bot settings', 'Bot 设置')}
                  onClick={() => edit(selected)}
                >
                  <span className="tm-name">{selected.name}</span>
                  <span className="tm-role tm-name">{selected.role}</span>
                  <IconChevronDown size={16} />
                </button>
              </h1>
            ) : (
              <h1 className="tm-name">{!project ? 'OpenYak' : title}</h1>
            )}
            {project && !sidebar && <span className="tm-crumb tm-name">{project.name}</span>}
          </div>
          {!sidebar && pending > 0 && view !== 'inbox' && (
            <button className="tm-action amber" onClick={() => navigate('inbox')}>
              {pages.inbox} · {pending}
            </button>
          )}
          {view === 'chat' && <div className="tm-chat-tools" ref={setTools} />}
        </header>
        {props.notice && <Notice onClose={props.onClearError}>{props.notice}</Notice>}
        {error && !overlay && <Notice onClose={() => setError(null)}>{error}</Notice>}
        {!project ? (
          <StartChat available={codexAvailable} enableCodex={props.enableCodex} predictions={props.predictions}
            manual={newProject} onCreated={onCreated} report={setError} />
        ) : !session ? (
          <div className="tm-page">
            {error ? (
              <button
                className="tm-action"
                onClick={() => {
                  setError(null)
                  void refresh()
                }}
              >
                {t('Reload', '重新加载')}
              </button>
            ) : (
              t('Loading team…', '正在读取团队…')
            )}
          </div>
        ) : (
          <>
            {!session.data.settings.enabled && bots.length > 0 && (
              <div className="tm-disabled">
                {t('Team disabled', '团队已停用')}
                <button
                  className="tm-action"
                  disabled={busy}
                  onClick={() => void mutate('team.configure', { settings: { enabled: true } })}
                >
                  {t('Enable team', '启用团队')}
                </button>
              </div>
            )}
            {!!data?.bots.some(b => b.archived && b.system_role) && (intro || view === 'roster') &&
              data.bots.filter(b => b.archived && b.system_role).map(b => (
                <div className="tm-disabled" key={b.id}>
                  {b.name} · {b.role}
                  <button className="tm-action" disabled={busy} onClick={() => void mutate('bot.restore', { bot_id:b.id, revision:b.revision })}>
                    {t(`Restore ${b.name}`, `恢复${b.name}`)}
                  </button>
                </div>
              ))}
            {intro && !manual && !data?.bots.length && !codexAvailable ? (
              <div className="tm-page"><EnableCodex enable={props.enableCodex} /></div>
            ) : intro ? (
              <Templates
                session={session}
                portfolio={portfolio}
                onEdit={() => edit()}
                defaultEngine={props.defaultProvider}
              />
            ) : view === 'chat' && selected ? (
              <TeamChat
                key={selected.id}
                enableCodex={props.enableCodex}
                tools={tools}
                session={session}
                bot={selected}
                unreadReport={unread.get(selected.id)}
                markRead={markRead}
                draft={props.getDraft(selected.id)}
                updateDraft={(patch) => props.updateDraft(selected.id, patch)}
                focusTarget={!!route?.goalId}
              />
            ) : view === 'inbox' ? (
              <Inbox session={session} />
            ) : view === 'goal' ? (
              <GoalDetail key={route?.id} session={session} goalId={route?.id} />
            ) : view === 'roster' ? (
              <Roster
                key={JSON.stringify(bots.map((bot) => [bot.id, bot.manager_id]))}
                session={session}
                roots={hierarchy}
                edit={edit}
              />
            ) : view === 'settings' ? (
              <TeamConfig
                session={session}
                project={project}
                projects={projects}
                onUpdated={onUpdated}
                onDeleted={(id) => {
                  rememberManualSetup(id, false)
                  onDeleted(id)
                }}
              />
            ) : view === 'portfolio' ? (
              <Portfolio
                projectId={project.id}
                projects={portfolio}
                select={(id) => {
                  if (id === project.id) navigate('overview')
                  else onProject(id)
                }}
                requests={props}
              />
            ) : (
              <Overview session={session} name={project.name} showBrief={route?.id === 'brief'} />
            )}
          </>
        )}
      </main>
      {overlay?.kind === 'app-settings' && (
        <Modal title={t('OpenYak settings', 'OpenYak 设置')} onClose={() => setOverlay(null)}>
          {props.settings}
        </Modal>
      )}
      {overlay?.kind === 'project' && (
        <NewProject
          codexAvailable={codexAvailable}
          onCreated={(p, chooseTeam) => {
            if (chooseTeam) rememberManualSetup(p.id, true)
            close()
            onCreated(p)
          }}
          close={close}
        />
      )}
      {overlay?.kind === 'bot' && session && (
        <BotEditor
          session={session}
          bot={overlay.bot}
          managerId={overlay.managerId}
          close={close}
          error={error}
        />
      )}
    </div>
  )
}
