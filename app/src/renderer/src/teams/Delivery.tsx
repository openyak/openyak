import { t } from '../locale'
import { useState } from 'react'
import { DownloadSimpleIcon } from '@phosphor-icons/react/dist/csr/DownloadSimple'
import { FileTextIcon } from '@phosphor-icons/react/dist/csr/FileText'
import { SpinnerGapIcon } from '@phosphor-icons/react/dist/csr/SpinnerGap'
import type { Goal } from '../../../shared/team'
import { canPreviewGoalFile } from '../../../shared/goalFile'
import { IconCheck, IconChevronRight } from '../icons'
import {
  goalHeading, goalSummary, reviewExcerpt, reviewFor, reviewLabel, stamp, versions, type Session,
} from './model'
import { Report } from './Report'
import './delivery.css'

type Props = { session: Session; goal: Goal }

function FileRow({ session, goal, path }: Props & { path: string }) {
  const [opening, setOpening] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const args = [session.data.project_id, goal.id, path] as const
  const file = <><FileTextIcon size={18} /><span className="tm-name" title={path}>{path}</span></>
  const download = async () => {
    setSaving(true)
    setSaved(false)
    try {
      setSaved(await window.openyak.exportGoalFile(...args))
    } catch (error) {
      session.report(error)
    } finally {
      setSaving(false)
    }
  }
  return (
    <div className="tm-file-row">
      {canPreviewGoalFile(path) ? (
        <button
          className="tm-file-preview"
          aria-label={t(`Preview ${path}`, `预览 ${path}`)}
          disabled={opening}
          aria-busy={opening}
          onClick={() => {
            setOpening(true)
            void window.openyak.previewGoalFile(...args).catch(session.report).finally(() => setOpening(false))
          }}
        >
          {file}
          <span className="tm-file-open">{opening ? t('Opening…', '打开中…') : t('Preview', '预览')}</span>
          <IconChevronRight size={13} />
        </button>
      ) : <span className="tm-file-preview">{file}</span>}
      <button
        className="tm-link"
        aria-label={t(`Export ${path}`, `导出 ${path}`)}
        aria-busy={saving}
        disabled={saving}
        onClick={() => void download()}
      >
        {saving ? <SpinnerGapIcon size={16} /> : saved ? <IconCheck size={16} /> : <DownloadSimpleIcon size={16} />}
        <span role="status">{saving ? t('Exporting…', '导出中…') : saved ? t('Exported', '已导出') : t('Export', '导出')}</span>
      </button>
    </div>
  )
}

export function DeliveryResult({ session, goal }: Props) {
  const full = <Report text={goal.result} session={session} goal={goal} />
  if (goal.result.length < 280 && goal.result.split('\n').length <= 6) return full
  return (
    <>
      <p className="tm-cut">{goalSummary(session.data, goal)}</p>
      <details className="tm-details">
        <summary>{goal.artifacts?.length ? t('Full delivery notes', '完整交付说明') : t('Full result', '查看完整成果')}</summary>
        {full}
      </details>
    </>
  )
}

export function Origin({ session, goal }: Props) {
  const parent = session.data.goals.find((g) => g.id === goal.base_goal_id)
  return parent ? (
    <button className="tm-link tm-origin" onClick={() => session.navigate('goal', parent.id)}>
      <span className="tm-name">{t('Based on', '基于')} {goalHeading(parent)} · {stamp(parent.updated_at)}</span>
      <IconChevronRight size={14} />
    </button>
  ) : null
}

export function Delivery({ session, goal, onContinue }: Props & { onContinue?: () => void }) {
  const { data, navigate } = session
  if (goal.status !== 'delivered') return null
  const owner = data.bots.find((b) => b.id === goal.owner_id && !b.archived && !b.paused)
    ?? data.bots.find((b) => b.system_role === 'lead' && !b.archived && !b.paused)
  const revision = versions(data).findIndex((g) => g.id === goal.id)
  const review = reviewFor(data, goal)
  const files = goal.artifacts ?? []
  const renderFile = (path: string) => (
    <FileRow key={path} path={path} session={session} goal={goal} />
  )
  const omitted = goal.omitted_count ?? goal.omitted?.length ?? 0
  return (
    <section className="tm-delivery" aria-label={t('Deliverables', '交付成果')}>
      <div className="tm-row">
        <span className={review ? 'tm-reviewed' : 'tm-sub'}>
          {review && <IconCheck size={15} />} {reviewLabel(data, goal)}
          {goal.read_only && t(' · Read-only', ' · 只读')}
        </span>
        {owner && revision >= 0 && (
          <button
            className="tm-link tm-request-change"
            disabled={session.busy}
            title={t(`Tell ${owner.name} what to change. The original will be kept.`, `告诉${owner.name}哪里需要改。原版会保留。`)}
            onClick={() => onContinue ? onContinue() : navigate('chat', owner.id, goal.id)}
          >
            {revision > 0 ? t('Continue from this version', '从此版继续') : t('Request changes', '继续修改')}
            <IconChevronRight size={14} />
          </button>
        )}
      </div>
      {review?.review_note && (
        review.review_note.length <= 200 ? (
          <Report text={review.review_note} session={session} goal={goal} />
        ) : (
          <>
            <p className="tm-cut">{reviewExcerpt(review.review_note)}</p>
            <details className="tm-details">
              <summary>{t('Full review and untested items', '完整复核意见与未测项')}</summary>
              <Report text={review.review_note} session={session} goal={goal} />
            </details>
          </>
        )
      )}
      {!!files.length && (
        <div className="tm-delivery-files">
          {files.slice(0, 3).map(renderFile)}
          {files.length > 3 && (
            <details className="tm-details">
              <summary>{t(`${files.length - 3} more ${files.length === 4 ? 'file' : 'files'}`, `其余 ${files.length - 3} 个文件`)}</summary>
              {files.slice(3).map(renderFile)}
            </details>
          )}
        </div>
      )}
      {!!goal.unlisted && (
        <p className="tm-sub">
          {t(`${goal.unlisted} more ${goal.unlisted === 1 ? 'file is' : 'files are'} in the delivery folder.`, `交付文件夹里还有 ${goal.unlisted} 个文件未在此列出。`)}
        </p>
      )}
      {!!goal.omitted?.length && (
        <details className="tm-details">
          <summary>{t(`${omitted} ${omitted === 1 ? 'item' : 'items'} not included`, `${omitted} 项未包含`)}</summary>
          <p className="tm-sub">
            {t('Hidden files, private files, installed packages and links stay in the working copy: ', '隐藏文件、私密文件、依赖包和链接只保留在工作副本中：')}
            {goal.omitted.join(t(', ', '、'))}{omitted > goal.omitted.length ? '…' : ''}
          </p>
        </details>
      )}
      <Origin session={session} goal={goal} />
    </section>
  )
}
