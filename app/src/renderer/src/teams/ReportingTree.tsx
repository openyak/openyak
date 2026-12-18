import { t } from '../locale'
import { useLayoutEffect, useRef, useState } from 'react'
import { UserCircleIcon } from '@phosphor-icons/react/dist/csr/UserCircle'
import { UserPlusIcon } from '@phosphor-icons/react/dist/csr/UserPlus'
import { ArrowsInLineVerticalIcon } from '@phosphor-icons/react/dist/csr/ArrowsInLineVertical'
import { ArrowsOutLineVerticalIcon } from '@phosphor-icons/react/dist/csr/ArrowsOutLineVertical'
import type { Bot } from '../../../shared/team'
import { IconChat, IconChevronDown, IconMore, IconPlus, IconSettings } from '../icons'
import { Avatar } from './common'
import { botName, engineName, type ReportingNode, type Session } from './model'
import './reporting.css'

interface Actions {
  session: Session
  edit: (bot?: Bot, managerId?: string) => void
}

function Member({ bot, session, edit }: Actions & { bot: Bot }) {
  const { data, mutate, busy, navigate } = session
  const isContact = bot.id === data.settings.default_bot_id
  const working = data.attempts.some((a) => a.bot_id === bot.id && a.status === 'running')
  const menu = 'member-' + bot.id
  const profile = 'profile-' + bot.id
  const reportsTo = botName(data, bot.manager_id)

  return (
    <article
      className="tm-directory-member"
      data-id={bot.id}
      aria-label={t(`${bot.name}, ${bot.role}, reports to ${reportsTo}`, `${bot.name}，${bot.role}，向${reportsTo}汇报`)}
    >
      <button
        className="tm-member-profile"
        aria-label={t(`View profile for ${bot.name}`, `查看${bot.name}的资料`)}
        popoverTarget={profile}
        data-tooltip-ignore="true"
      >
        <span className="tm-member-id">
          <Avatar bot={bot} />
          <span className="tm-member-label">
            <strong className="tm-name">{bot.name}</strong>
            <span className="tm-role tm-name">{bot.role}</span>
          </span>
          {bot.paused ? (
            <span className="tm-member-state">{t('Paused', '已暂停')}</span>
          ) : working ? (
            <span className="tm-member-state working">{t('Working', '执行中')}</span>
          ) : isContact ? (
            <span className="tm-member-state">{t('Primary contact', '默认联系人')}</span>
          ) : null}
        </span>
        {bot.brief.trim() !== bot.role.trim() && <span className="tm-member-brief tm-cut">{bot.brief}</span>}
      </button>
      <div className="tm-member-detail" popover="auto" id={profile} aria-label={t(`Profile for ${bot.name}`, `${bot.name}的资料`)}>
        <div className="tm-member-id">
          <Avatar bot={bot} large />
          <span className="tm-member-label">
            <strong>{bot.name}</strong>
            <span className="tm-role">{bot.role}</span>
          </span>
        </div>
        {bot.brief.trim() !== bot.role.trim() && <p className="tm-text">{bot.brief}</p>}
        <div className="tm-member-metadata">
          <span>{t(`Reports to ${reportsTo}`, `向${reportsTo}汇报`)}</span>
          <span>{engineName[bot.engine]}{bot.model && ' · ' + bot.model}</span>
        </div>
      </div>
      <div className="tm-member-tools" role="group" aria-label={bot.name}>
        <button
          className="tm-chat-link"
          aria-label={t(`Chat with ${bot.name}`, '对话')}
          onClick={() => navigate('chat', bot.id)}
        >
          <IconChat size={17} />
          <span>{t('Chat', '对话')}</span>
        </button>
        <button className="icon-btn tm-member-extra" aria-label={t('Add direct report', '新增下属')} onClick={() => edit(undefined, bot.id)}>
          <UserPlusIcon size={17} />
        </button>
        <button className="icon-btn tm-member-extra" aria-label={t('Settings', '设置')} onClick={() => edit(bot)}>
          <IconSettings size={17} />
        </button>
        <button className="icon-btn" aria-label={t('More actions', '更多操作')} popoverTarget={menu}>
          <IconMore size={17} />
        </button>
        <div className="tm-member-menu" popover="auto" id={menu}>
          {!isContact && !bot.paused && (
            <button
              disabled={busy}
              popoverTarget={menu}
              popoverTargetAction="hide"
              onClick={() => void mutate('team.configure', { settings: { default_bot_id: bot.id } })}
            >
              {t('Set as primary contact', '设为默认联系人')}
            </button>
          )}
          <button
            disabled={busy}
            popoverTarget={menu}
            popoverTargetAction="hide"
            onClick={() =>
              void mutate('bot.update', {
                bot_id: bot.id,
                revision: bot.revision,
                bot: { paused: !bot.paused },
              })
            }
          >
            {bot.paused ? t('Resume member', '恢复成员') : t('Pause member', '暂停成员')}
          </button>
        </div>
      </div>
    </article>
  )
}

export function Roster({ session, edit, roots }: Actions & { roots: ReportingNode[] }) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const members = session.data.bots.filter((bot) => !bot.archived)
  const managers = new Set(members.flatMap((bot) => (bot.manager_id ? [bot.manager_id] : [])))
  const columns = roots.reduce((count, node) => count + node.columns, 0)
  const container = useRef<HTMLDivElement>(null)
  const [outline, setOutline] = useState(false)

  // Base the layout on the whole team so folding a branch never changes the view.
  useLayoutEffect(() => {
    const element = container.current
    if (!element) return
    const fit = () => setOutline(element.clientWidth < Math.max(552, columns * 256))
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(element)
    return () => observer.disconnect()
  }, [columns])

  const toggle = (id: string) => {
    const next = new Set(collapsed)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setCollapsed(next)
  }

  const branch = (nodes: ReportingNode[], parent?: Bot, depth = 0) => (
    <ul
      className={depth > 2 ? 'tm-reports tm-deep' : 'tm-reports'}
      aria-label={parent ? t(`Direct reports for ${parent.name}`, `${parent.name}的直属下属`) : t('Reports to the project owner', '向项目所有者汇报')}
    >
      {nodes.map(({ bot, reports, columns }) => {
        const open = !collapsed.has(bot.id)
        return (
          <li key={bot.id} className="tm-branch" style={{ flexGrow: columns }}>
            <div className="tm-node">
              <Member bot={bot} session={session} edit={edit} />
              {!!reports.length && (
                <button
                  className="tm-fold"
                  aria-expanded={open}
                  aria-label={t(`${open ? 'Collapse' : 'Expand'} direct reports for ${bot.name}`, `${open ? '收起' : '展开'}${bot.name}的下属`)}
                  onClick={() => toggle(bot.id)}
                >
                  {!open && <span>{reports.length}</span>}
                  <IconChevronDown size={14} />
                </button>
              )}
            </div>
            {open && !!reports.length && branch(reports, bot, depth + 1)}
          </li>
        )
      })}
    </ul>
  )

  const expand = collapsed.size > 0
  return (
    <div className="tm-page tm-roster">
      <div className="tm-row tm-roster-header">
        <h2>{t('Reporting lines', '汇报关系')}</h2>
        <span className="tm-sub">{t(`${members.length} ${members.length === 1 ? 'member' : 'members'}`, `${members.length} 位成员`)}</span>
        <div className="tm-actions">
          {!!managers.size && (
            <button className="tm-link" onClick={() => setCollapsed(expand ? new Set() : managers)}>
              {expand ? <ArrowsOutLineVerticalIcon size={16} /> : <ArrowsInLineVerticalIcon size={16} />}
              {expand ? t('Expand all', '全部展开') : t('Collapse all', '全部收起')}
            </button>
          )}
          <button className="tm-action primary" onClick={() => edit()}>
            <IconPlus /> {t('New bot', '新建 Bot')}
          </button>
        </div>
      </div>
      <div className="tm-directory" ref={container}>
        <div
          className={outline ? 'tm-org-outline' : 'tm-org-chart'}
          style={{ maxWidth: outline ? 758 : columns * 322 }}
        >
          <div className="tm-owner">
            <UserCircleIcon size={20} />
            <span>{t('You', '我')}</span>
            <span className="tm-sub">{t('Project owner', '项目所有者')}</span>
          </div>
          {branch(roots)}
        </div>
      </div>
    </div>
  )
}
