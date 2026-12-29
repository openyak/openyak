import { t } from '../locale'
import { useState, type FormEvent } from 'react'
import { PencilSimpleIcon } from '@phosphor-icons/react/dist/csr/PencilSimple'
import type { Project } from '../../../shared/protocol'
import { IconFolder } from '../icons'
import { Modal } from './common'
import { botName, errorText, openGoal, scheduleTime, type Session } from './model'

export interface ProjectSettingsProps {
  project: Project
  session: Session
  onUpdated: (project: Project) => void
  onDeleted: (projectId: string) => void
}

function ProjectEditor({
  project,
  session,
  onUpdated,
  onDeleted,
  close,
}: ProjectSettingsProps & { close: () => void }) {
  const [name, setName] = useState(project.name)
  const [path, setPath] = useState(project.path)
  const [confirm, setConfirm] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { data, busy } = session
  const changed = path !== project.path
  // Core repeats these checks under the same transaction as the edit.
  const hasWork =
    data.goals.some(openGoal) ||
    data.attempts.some((a) => a.status === 'queued' || a.status === 'running')
  const recurring = data.schedules.find((s) => s.enabled)
  const restricted = hasWork || !!recurring
  const canAsk = data.settings.enabled && session.engines.includes('codex') &&
    data.bots.some((b) => !b.archived && !b.paused && b.engine === 'codex')
  const canSave =
    name.trim() &&
    (changed || name.trim() !== project.name) &&
    !pending &&
    !busy &&
    !(changed && restricted)

  const pick = async () => {
    setPending(true)
    setError(null)
    try {
      const directory = await window.openyak.pickDirectory()
      if (directory) setPath(directory)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setPending(false)
    }
  }

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (!canSave || confirm) return
    setPending(true)
    setError(null)
    try {
      const params = { project_id: project.id, name: name.trim() }
      const updated = changed
        ? await window.openyak.request<Project>('project.update', { ...params, path })
        : await window.openyak.request<Project>('project.rename', params)
      onUpdated(updated)
      close()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setPending(false)
    }
  }

  const remove = async () => {
    if (!confirm || pending || busy || restricted) return
    setPending(true)
    setError(null)
    try {
      await window.openyak.request('project.delete', { project_id: project.id })
      onDeleted(project.id)
      close()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setPending(false)
    }
  }

  const cancelRemoval = () => {
    setConfirm(false)
    setError(null)
  }
  return (
    <Modal
      title={confirm ? t('Remove project', '移除项目') : t('Edit project', '编辑项目')}
      onClose={confirm ? cancelRemoval : close}
      pending={pending}
      error={error}
      onSubmit={save}
      footer={
        confirm ? (
          <>
            <button
              key="cancel-removal"
              type="button"
              className="tm-action"
              autoFocus
              disabled={pending}
              onClick={cancelRemoval}
            >
              {t('Cancel', '取消')}
            </button>
            <button
              type="button"
              className="tm-action danger"
              disabled={pending || busy || restricted}
              onClick={() => void remove()}
            >
              {t('Confirm removal', '确认移除')}
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="tm-link danger push"
              disabled={pending || busy || restricted}
              onClick={() => {
                setError(null)
                setConfirm(true)
              }}
            >
              {t('Remove project', '移除项目')}
            </button>
            <button type="button" className="tm-action" disabled={pending} onClick={close}>
              {t('Cancel', '取消')}
            </button>
            <button type="submit" className="tm-action primary" disabled={!canSave}>
              {t('Save project', '保存项目')}
            </button>
          </>
        )
      }
    >
      {confirm ? (
        <>
          <p>{t(`Remove “${project.name}” from OpenYak?`, `确定从 OpenYak 移除「${project.name}」吗？`)}</p>
          <p className="tm-sub">
            {t('This permanently deletes the team, goals, project history, working copies and delivered versions, and revokes local access. Export anything you want to keep first. Your source folder and files will stay in place.', '此项目的成员、目标、历史记录、工作副本和各版交付将永久删除，本机入口授权会撤销。需要保留的成果请先导出。源目录和文件会保留。')}
          </p>
        </>
      ) : (
        <>
          <label>
            {t('Project name', '项目名称')}
            <input
              required
              data-initial-focus
              maxLength={100}
              value={name}
              disabled={pending}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <div className="tm-project-path">
            <div className="tm-row">
              <strong>{t('Project folder', '项目目录')}</strong>
              <button
                type="button"
                className="tm-link"
                disabled={pending || restricted}
                onClick={() => void pick()}
              >
                <IconFolder />
                {t('Change folder', '更换目录')}
              </button>
            </div>
            <p className="tm-text tm-sub">{path}</p>
            {changed && (
              <>
                <p className="tm-sub">
                  {t('Future goals will use the new folder. Existing files will stay in place and local access to this project will be revoked.', '之后的目标将使用新目录。原有文件不会移动，此项目的本机入口授权会撤销。')}
                  {data.proposals.some((p) => p.status === 'pending') && t(' Pending proposals will expire.', '待确认的方案将失效。')}
                </p>
                <button
                  type="button"
                  className="tm-link"
                  disabled={pending}
                  onClick={() => setPath(project.path)}
                >
                  {t('Restore original folder', '恢复原目录')}
                </button>
              </>
            )}
          </div>
        </>
      )}
      {hasWork && (
        <p className="tm-sub tm-project-restriction" role="status">
          {t('Wait for all Bots to finish replying and complete or cancel open goals before changing folders or removing this project.', '更换目录或移除项目前，请先等成员回复完毕，并完成或取消未结束的目标。')}
        </p>
      )}
      {recurring && (
        <div className="tm-project-restriction">
          <p className="tm-sub" role="status">
            {t(
              canAsk
                ? 'Ask a Bot in chat to pause recurring work before changing folders or removing this project.'
                : 'Pause recurring work before changing folders or removing this project.',
              `更换目录或移除项目前，请先${canAsk ? '在对话里让 Bot ' : ''}暂停定期工作。`,
            )}
          </p>
          {!canAsk && (
            <button
              type="button"
              className="tm-action"
              disabled={busy || pending}
              onClick={() => void session.mutate('schedule.update', { schedule_id: recurring.id, enabled: false })}
            >
              {t(
                `Pause ${recurring.kind === 'goal' ? 'assignments' : 'reports'} for ${botName(data, recurring.bot_id)}`,
                `暂停${botName(data, recurring.bot_id)}的${recurring.kind === 'goal' ? '交办' : '汇报'}`,
              )} · {scheduleTime(recurring)}
            </button>
          )}
        </div>
      )}
    </Modal>
  )
}

export function ProjectSettings(props: ProjectSettingsProps) {
  const [editing, setEditing] = useState(false)
  return (
    <header className="tm-options-head">
      <div className="tm-row tm-project-heading">
        <div className="tm-project-identity">
          <h2>{props.project.name}</h2>
          <p className="tm-sub tm-text" title={props.project.path}><IconFolder size={15} /> <span className="tm-name">{props.project.path}</span></p>
        </div>
        <button className="tm-link" onClick={() => setEditing(true)}>
          <PencilSimpleIcon size={16} />
          {t('Edit project', '编辑项目')}
        </button>
      </div>
      {editing && <ProjectEditor {...props} close={() => setEditing(false)} />}
    </header>
  )
}
