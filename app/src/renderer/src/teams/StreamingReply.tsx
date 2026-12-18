import { useEffect, useState } from 'react'

import type { Bot } from '../../../shared/team'
import { t } from '../locale'
import { Report } from './Report'
import { SpinnerGapIcon } from '@phosphor-icons/react/dist/csr/SpinnerGap'

// Keep token updates local: neither the transcript nor older Markdown
// messages should need to render when a token arrives. Previews are replaced
// by the committed message and never persisted or used as model input.
export function StreamingReply({ task, bot }: { task?: string | null; bot: Bot }) {
  const [preview, setPreview] = useState<{ task: string; text: string; preparing: boolean }>()
  useEffect(() => {
    if (!task) return
    return window.openyak.onNotification(({ method, params }) => {
      if (method !== 'team.reply') return
      const { task_id, text, preparing } = params as { task_id: string; text: string; preparing?: boolean }
      if (task_id === task && typeof text === 'string') setPreview({ task, text, preparing: preparing === true })
    })
  }, [task])

  if (!task || preview?.task !== task || (!preview.text && !preview.preparing)) return null
  return (
    <article className="tm-message bot tm-streaming" aria-label={bot.name}>
      <div className="tm-message-body">
        {preview.preparing ? (
          <>
            <Report text={preview.text} />
            <div className="tm-proposal tm-preparing" role="status">
              <SpinnerGapIcon size={16} aria-hidden />
              {t('Preparing a plan for you to review here…', '正在整理方案，稍后可在这里确认…')}
            </div>
          </>
        ) : <div className="tm-text" aria-busy="true">{preview.text}</div>}
      </div>
    </article>
  )
}
