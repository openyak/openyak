import { useState } from 'react'
import type { Bot, TeamCall } from '../../../shared/team'
import { t } from '../locale'
import { Picker } from './common'
import type { Session } from './model'

export function CallMinutes({
  session,
  call,
  members,
  bots,
  close,
  pending,
  request,
}: {
  session: Session
  call: TeamCall
  members: Bot[]
  bots: Bot[]
  close: () => void
  pending: boolean
  request: (op: string, params: Record<string, unknown>) => Promise<unknown>
}) {
  const { data, busy } = session
  const secretary = members.find((b) => b.system_role === 'secretary') ?? members[0]
  const reviewers = members.filter((b) => b.id !== call.minutes?.bot_id)
  const [reviewer, setReviewer] = useState('')
  const check =
    reviewers.find((b) => b.id === reviewer) ??
    reviewers.find((b) => /^pm$|产品经理/i.test(b.role)) ??
    reviewers[0]
  const [ownerText, setOwnerText] = useState<string>()
  const [editingDraft, setEditingDraft] = useState(false)
  const lead =
    bots.find((b) => b.system_role === 'lead') ??
    bots.find((b) => b.id === data.settings.default_bot_id) ??
    members[0]
  const handoffKey = 'minutes-' + call.id
  const handedOff = data.messages.find((m) => m.client_id === handoffKey && m.role === 'user')
  const [writer, setWriter] = useState('')
  const recorder = members.find((b) => b.id === writer) ?? secretary
  return (
    <section className="live-minutes">
      <header>
        <h3>{call.confirmed ? t('Confirmed minutes', '已确认纪要') : t('Minutes', '会议纪要')}</h3>
        {!call.confirmed && (
          <p className="tm-sub">
            {t(
              'Only shared turns are included. Review does not assign work.',
              '仅整理全员在场时的发言，核对不会派工。',
            )}
          </p>
        )}
      </header>
      {call.minutes && !call.confirmed && (call.review || editingDraft) ? (
        <details className="live-original live-line">
          <summary>
            {t('Original draft', '查看初稿')} · {call.minutes.name}
          </summary>
          <p>{call.minutes.text}</p>
        </details>
      ) : (
        call.minutes && (
          <div className="live-line">
            {!call.confirmed && (
              <b>
                {t('Draft', '初稿')} · {call.minutes.name}
              </b>
            )}
            <p>{call.minutes.text}</p>
          </div>
        )
      )}
      {call.review && (
        <div className="live-line live-review">
          <b>
            {t('Private review', '私下核对')} · {call.review.name}
          </b>
          <p>{call.review.text}</p>
        </div>
      )}
      {!call.confirmed && !pending && recorder && (
        <>
          <div className="live-minute-people">
            <div className="live-minute-action">
              <Picker
                aria-label={t('Minute taker', '记录人')}
                value={recorder.id}
                onChange={(e) => setWriter(e.target.value)}
              >
                {members.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} · {b.role}
                  </option>
                ))}
              </Picker>
              <button
                className={call.minutes ? 'tm-action' : 'tm-action primary'}
                disabled={busy}
                onClick={() => {
                  setOwnerText(undefined)
                    setEditingDraft(false)
                  void request('minutes', { bot_id: recorder.id })
                }}
              >
                {call.minutes ? t('Replace draft', '重新整理') : t('Draft minutes', '整理纪要')}
              </button>
            </div>
            {call.minutes && check && (
              <div className="live-minute-action">
                <Picker
                  aria-label={t('Reviewer', '核对人')}
                  value={check.id}
                  onChange={(e) => setReviewer(e.target.value)}
                >
                  {reviewers.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} · {b.role}
                    </option>
                  ))}
                </Picker>
                <button
                  className="tm-action"
                  disabled={busy}
                  onClick={() => void request('review', { bot_id: check.id })}
                >
                  {t('Review privately', '私下核对')}
                </button>
              </div>
            )}
          </div>
          {call.minutes && (
            <>
              <label>
                {t('Final text · only you can approve', '定稿 · 由你确认')}
                <textarea
                  maxLength={8000}
                  value={ownerText ?? call.minutes.text}
                  onFocus={() => setEditingDraft(true)}
                  onChange={(e) => setOwnerText(e.target.value)}
                />
              </label>
              <button
                className="tm-action primary live-confirm"
                disabled={busy || ownerText?.trim() === ''}
                onClick={() => void request('confirm', { text: ownerText })}
              >
                {t('Confirm minutes', '确认纪要')}
              </button>
            </>
          )}
        </>
      )}
      {call.confirmed && call.minutes && lead && (
        <div className="tm-row">
          <p className="tm-sub">
            {t('Share only the final minutes with', '仅分享定稿给')} {lead.name} ·{' '}
            {t('Work requires separate approval.', '派工另行确认。')}
          </p>
          <button
            className="tm-action"
            disabled={busy}
            onClick={async () => {
              if (
                !handedOff &&
                !(await session.mutate('dialog.send', {
                  bot_id: lead.id,
                  expected_bot_revision: lead.revision,
                  client_id: handoffKey,
                  text:
                    t(
                      'Use these confirmed minutes to propose next steps for my approval. Do not start work.',
                      '请根据以下已确认纪要，拟定后续交办方案给我确认，暂不开工。',
                    ) +
                    '\n' +
                    call.minutes?.text,
                }))
              )
                return
              close()
              session.navigate('chat', handedOff?.bot_id ?? lead.id)
            }}
          >
            {handedOff ? t('View chat', '查看对话') : t('Request a plan', '拟定交办方案')}
          </button>
        </div>
      )}
    </section>
  )
}
