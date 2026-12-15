import { useState } from 'react'
import { t, isEnglish } from '../locale'
import { CalendarDotsIcon } from '@phosphor-icons/react/dist/csr/CalendarDots'
import { NoteIcon } from '@phosphor-icons/react/dist/csr/Note'
import { TreeStructureIcon } from '@phosphor-icons/react/dist/csr/TreeStructure'
import { TargetIcon } from '@phosphor-icons/react/dist/csr/Target'
import type { MemberChange, TeamProposal, TeamSnapshot } from '../../../shared/team'
import { IconCheck, IconChevronRight } from '../icons'
import { botName, goalHeading, scheduleTime, stamp, type Session } from './model'
import { Report } from './Report'
import './proposal.css'

function MemberEdit({ data, changes, change }: { data: TeamSnapshot; changes: MemberChange[]; change: MemberChange }) {
  const previous = data.bots.find((bot) => bot.id === change.bot_id)
  const name = change.name ?? previous?.name
  const role = change.role ?? previous?.role
  const renamed = previous && (name !== previous.name || role !== previous.role)
  const id = change.manager_id
  const manager = id?.startsWith('new:')
    ? changes[Number(id.slice(4))].name
    : id && (changes.find((c) => c.bot_id === id)?.name ?? botName(data, id))
  return (
    <div className="tm-proposal-change">
      <div className="tm-proposal-person">
        <small>{previous ? t('Update', '调整') : t('Add', '新增')}</small>
        {renamed && (
          <>
            <span>{previous.name} · {previous.role}</span>
            <IconChevronRight size={14} />
          </>
        )}
        <strong>{name} · {role}</strong>
      </div>
      {manager && (
        <div className="tm-sub">
          {previous
            ? t(`Manager changes from ${botName(data, previous.manager_id)} to ${manager}`,
                `直属上级由${botName(data, previous.manager_id)}改为${manager}`)
            : t(`Reports to ${manager}`, `向${manager}汇报`)}
        </div>
      )}
      {change.brief && <p className="tm-text">{change.brief}</p>}
      {previous && change.brief && (
        <details>
          <summary>{t('View previous responsibilities', '查看原职责')}</summary>
          <p className="tm-text">{previous.brief}</p>
        </details>
      )}
    </div>
  )
}

interface Props {
  session: Session
  proposal: TeamProposal
  inbox?: boolean
  onAssigned?: (goalId: string) => void
}

const scheduleActions = {
  create: { action: t('Schedule', '安排'), done: t('Scheduled', '已安排'), confirm: t('Confirm schedule', '确认安排') },
  update: { action: t('Update', '修改'), done: t('Updated', '已修改'), confirm: t('Confirm update', '确认修改') },
  pause: { action: t('Pause', '暂停'), done: t('Paused', '已暂停'), confirm: t('Confirm pause', '确认暂停') },
  resume: { action: t('Resume', '恢复'), done: t('Resumed', '已恢复'), confirm: t('Confirm restart', '确认恢复') },
  cancel: { action: t('Cancel', '取消'), done: t('Canceled', '已取消'), confirm: t('Confirm cancellation', '确认取消') },
}

const changes = {
  update: t('Change requirements', '调整要求'),
  pause: t('Pause work', '暂停工作'),
  resume: t('Resume work', '恢复工作'),
  cancel: t('Cancel work', '取消工作'),
}

function Receipt({ session, proposal }: Props) {
  const { data, navigate } = session
  if (proposal.action === 'schedule') {
    const target = proposal.schedule_preview
    const recipient = data.bots.find((b) => b.id === target.bot_id)
    return (
      <>
        {scheduleActions[proposal.schedule.op].done} · {recipient?.name} · {scheduleTime(target)}
        {recipient && !recipient.archived && recipient.id !== proposal.bot_id && (
          <button className="tm-link" onClick={() => navigate('chat', recipient.id)}>
            {t(`Chat with ${recipient.name}`, `与${recipient.name}对话`)}
            <IconChevronRight size={14} />
          </button>
        )}
      </>
    )
  }
  if (proposal.action === 'handoff') return (
    <button className="tm-link" onClick={() => navigate('chat', proposal.target_id)}>
      {t(`Sent to ${botName(data, proposal.target_id)} · Open chat`, `已转交${botName(data, proposal.target_id)} · 查看对话`)}
    </button>
  )
  if (proposal.action === 'control') return (
    <button className="tm-link" onClick={() => navigate('goal', proposal.target_id)}>
      {changes[proposal.op]} · {t('Confirmed · View details', '已确认 · 查看详情')}
    </button>
  )
  const goal = proposal.action === 'goal'
  const brief = proposal.action === 'brief'
  const goalId = proposal.goal_id
  const delivered = data.goals.some((g) => g.id === goalId && g.status === 'delivered')
  return (
    <>
      {brief ? t('Project brief updated', '档案已更新') : goal ? `${t('Assigned', '已交办')} · ${proposal.title}` : t('Team updated', '团队已调整')}
      {proposal.action === 'team' && !proposal.next_step && !data.goals.length &&
        data.proposals.at(-1)?.id === proposal.id && (
        <>
          {t('No work started yet.', '尚未开工。')}
          <button className="tm-action" disabled={session.busy || !session.engines.includes('codex')}
            onClick={async () => {
              const next = await session.mutate('dialog.send', {bot_id:proposal.bot_id, client_id:crypto.randomUUID(),
                text:t('Use our discussion and agreed constraints to draft the first deliverable for approval. Ask if anything important is missing.',
                  '请结合刚才的讨论和约束，拟定首份交付方案给我确认。缺少关键信息请先问我。')})
              if (next) navigate('chat',proposal.bot_id)
            }}>{t('Plan first delivery', '拟定首份交付方案')}</button>
        </>
      )}
      {!brief && (
        <button className="tm-link" onClick={() => goalId ? navigate('goal', goalId) : navigate('roster')}>
          {goal ? delivered ? t('View results', '查看成果') : t('View progress', '查看进度') : t('View reporting lines', '查看汇报关系')}
          <IconChevronRight size={14} />
        </button>
      )}
      {proposal.project_brief && (
        <button className="tm-link" onClick={() => navigate('overview', 'brief')}>{t('View project brief', '查看项目档案')}<IconChevronRight size={14} /></button>
      )}
    </>
  )
}

function preview(data: TeamSnapshot, proposal: TeamProposal) {
  if (proposal.action === 'handoff') {
    const label = t(`Send to ${botName(data, proposal.target_id)}`, `转交${botName(data, proposal.target_id)}`)
    return {label, icon:<NoteIcon size={18} />, title:label, details:<p className="tm-text">{proposal.instruction}</p>,
      note:t('Only this message will be shared. Work does not start yet.', '仅转交以上文字，不会直接开工。'),
      confirm:t('Confirm handoff', '确认转交')}
  }
  if (proposal.action === 'control') {
    const target = data.goals.find(g => g.id === proposal.target_id)
    const label = changes[proposal.op]
    return {label, icon:<TargetIcon size={18} />, title:label,
      details:<div className="tm-proposal-change">
        <strong>{target && goalHeading(target)}</strong>
        <p className="tm-sub">{t('Current requirements', '当前要求')}</p>
        <p className="tm-text">{target?.objective}</p>
        {proposal.objective && <><strong>{t('New requirements', '新要求')}</strong><p className="tm-text">{proposal.objective}</p></>}
      </div>,
      note:proposal.op === 'update' ? t('Stops current work, closes open questions and restarts this goal.', '停止原工作并关闭旧问题，按新要求继续同一目标。')
        : proposal.op === 'resume' ? t('Check previous results before resuming.', '恢复前请核对已有成果。') : t('Existing changes will remain.', '已产生的改动会保留。'),
      confirm:t('Confirm change', '确认变更')}
  }
  if (proposal.action === 'brief') {
    return {
      label: t('Proposed project brief', '项目档案方案'),
      icon: <NoteIcon size={18} />,
      title: t('Project brief', '项目档案'),
      details: null,
      note: t('Approval shares this brief with every bot on the project.', '确认后与项目内所有 Bot 共享'),
      confirm: t('Approve brief', '确认档案'),
    }
  }
  if (proposal.action === 'schedule') {
    const { schedule: { op }, schedule_preview: target } = proposal
    const member = data.bots.find((b) => b.id === target.bot_id)
    const goal = target.kind === 'goal'
    const once = target.kind === 'reminder'
    const label = once ? t('One-time reminder', '单次提醒') : goal ? t('Recurring assignment', '定期交办') : t('Scheduled report', '定期汇报')
    const stopped = op === 'pause' || op === 'cancel' || !target.enabled
    const effect = once ? t('Reminds you once in this chat when OpenYak is running. No model call.', 'OpenYak 运行时在提醒人的对话里提醒一次，不消耗模型额度。') : goal ? t('Each run creates a new goal in a separate copy.', '每次新建目标，在独立副本中执行') : t(`Read-only updates appear in your chat with ${member?.name}.`, `只读项目进展，汇报发到与${member?.name}的对话`)
    return {
      label: t(`Proposed ${label.toLowerCase()}`, label + '方案'),
      icon: <CalendarDotsIcon size={18} />,
      title: op === 'create' ? label : scheduleActions[op].action + (isEnglish ? ' ' + label.toLowerCase() : label),
      details: (
        <div className="tm-proposal-change">
          <strong>{member?.name} · {member?.role}</strong>
          <div>{scheduleTime(target)}</div>
          <p className="tm-text">{target.text || t('Project update', '项目简报')}</p>
        </div>
      ),
      note: stopped ? (op === 'update' ? t('The schedule will stay paused.', '修改后仍保持暂停') : t('Existing goals and messages stay unchanged.', '不影响已有目标和消息')) : once ? effect : effect + t(' Requires OpenYak awake and may use your plan allowance.', ' 需要电脑唤醒、应用运行，可能消耗模型额度。'),
      confirm: scheduleActions[op].confirm,
    }
  }
  if (proposal.action === 'goal') {
    const base = data.goals.find((g) => g.id === proposal.base_goal_id)
    const review = proposal.reviewer_id ? t(`Independent review by ${botName(data, proposal.reviewer_id)}`, `${botName(data, proposal.reviewer_id)}独立复核`) : t('No independent reviewer', '未指定独立复核人')
    return {
      label: t('Delivery plan', '交付方案'),
      icon: <TargetIcon size={18} />,
      title: proposal.title,
      details: (
        <div className="tm-proposal-change">
          <p className="tm-sub">{t(`Led by ${botName(data, proposal.bot_id)}`, `${botName(data, proposal.bot_id)}负责`)} · {review}</p>
          {base && <p className="tm-sub">{t('Based on', '基于')} {goalHeading(base)} · {stamp(base.updated_at)}</p>}
          {proposal.objective.length > 300 ? (
            <details className="tm-details">
              <summary>{t('Goal and acceptance criteria', '目标与验收要求')}</summary>
              <p className="tm-text">{proposal.objective}</p>
            </details>
          ) : <p className="tm-text">{proposal.objective}</p>}
        </div>
      ),
      note: proposal.read_only ? t('Read-only. No file changes.', '只读，不修改文件') : base ? t('Create a new version and keep the original.', '创建新版本，保留原版') : data.managed ? t('Work starts after you confirm.', '确认后开始制作。') : t('Create a separate copy of the original project folder.', '从项目原目录创建独立副本'),
      confirm: t('Confirm assignment', '确认交办'),
    }
  }
  const updating = proposal.changes.some((c) => c.op === 'update')
  const hiring = proposal.changes.some((c) => c.op === 'create')
  return {
    label: t('Proposed team changes', '团队调整方案'),
    icon: <TreeStructureIcon size={18} />,
    title: t('Team changes', '团队调整'),
    details: (
      <>
        {proposal.changes.map((change, i) => (
          <MemberEdit key={i} data={data} changes={proposal.changes} change={change} />
        ))}
        {proposal.next_step && <p className="tm-sub">{t(`Next, review “${proposal.next_step.title}” separately before work begins.`, `组队后将单独确认「${proposal.next_step.title}」，现在不会开工。`)}</p>}
        {updating && (
          <p className="tm-sub">{t('This stops current work for affected members and may pause active goals. Goals stay with their current owners.', '调整会中止相关成员当前的工作，可能暂停已有目标。目标不会自动转交。')}</p>
        )}
      </>
    ),
    note: hiring ? t('New members can advise and review. They cannot save files.', '新成员可以提供建议和复核，默认不能保存文件。') : t('Keep existing file permissions', '保留现有文件权限'),
    confirm: t('Approve changes', '确认调整'),
  }
}

export function Proposal({ session, proposal, inbox, onAssigned }: Props) {
  const { data, navigate, mutate, busy } = session
  const [shareBrief, setShareBrief] = useState(true)
  const { status } = proposal
  if (status !== 'pending') {
    return (
      <div className={inbox ? 'tm-proposal-result tm-receipt' : 'tm-proposal-result'} role="status">
        {inbox && <small>{botName(data, proposal.bot_id)} · {stamp(proposal.created_at)}</small>}
        {status === 'applied' ? (
          <>
            <IconCheck size={16} />
            <Receipt session={session} proposal={proposal} />
          </>
        ) : status === 'outdated' ? (
          t('Settings changed. Ask for a new proposal.', '设置已变更，请让成员重新拟定方案。')
        ) : status === 'superseded' ? (
          t('Replaced by a newer proposal', '已有新版方案')
        ) : (
          t('Proposal dismissed', '已忽略方案')
        )}
      </div>
    )
  }
  const resolve = async (approve: boolean) => {
    const next = await mutate('proposal.resolve', { proposal_id: proposal.id, approve, share_brief: shareBrief })
    const assigned = next?.proposals.find((p) => p.id === proposal.id)?.goal_id
    if (assigned) onAssigned?.(assigned)
    if (approve && next && proposal.action === 'handoff') navigate('chat', proposal.target_id)
  }
  const disabled = busy || !data.settings.enabled || !session.engines.includes('codex')
  const { label, icon, title, details, note, confirm } = preview(data, proposal)
  return (
    <section className="tm-proposal" aria-label={label}>
      <div className="tm-row">
        <div className="tm-proposal-heading">
          {icon}
          <strong>{title}</strong>
        </div>
        <span className="tm-badge pending">{t('Pending approval', '待确认')}</span>
      </div>
      {inbox && (
        <>
          <button className="tm-link" onClick={() => navigate('chat', proposal.bot_id)}>
            {botName(data, proposal.bot_id)} · {stamp(proposal.created_at)}
            <IconChevronRight size={14} />
          </button>
          <p className="tm-text">{proposal.text}</p>
        </>
      )}
      {details}
      {proposal.project_brief && (
        <div className="tm-proposal-brief">
          {proposal.action !== 'brief' && (
            <label className="tm-row">
              <input type="checkbox" disabled={busy} checked={shareBrief} onChange={event => setShareBrief(event.target.checked)} />
              {t('Update brief · Shared with all project members', '同步更新项目档案 · 项目全员可见')}
            </label>
          )}
          <Report text={proposal.project_brief} />
          {data.project_brief && (
            <details>
              <summary>{t('View previous brief', '查看原档案')}</summary>
              <Report text={data.project_brief} />
            </details>
          )}
        </div>
      )}
      <div className="tm-actions end">
        <small className="push">{disabled && !busy ? t('Enable the team and Codex first.', '请先启用团队和 Codex') : note}</small>
        <button className="tm-link" disabled={busy} onClick={() => void resolve(false)}>{t('Dismiss', '忽略')}</button>
        <button className="tm-action primary" disabled={disabled} onClick={() => void resolve(true)}>
          {confirm}
        </button>
      </div>
    </section>
  )
}
