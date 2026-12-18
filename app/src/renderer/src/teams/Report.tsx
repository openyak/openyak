import { memo } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Goal } from '../../../shared/team'
import { canPreviewGoalFile } from '../../../shared/goalFile'
import { markdownComponents, ProjectFileReferenceProvider } from '../MarkdownBlocks'
import { markdownUrlTransform } from '../markdownUrlTransform'
import { deliveryFile, type Session } from './model'
import { ChecklistScope, ChecklistHint, checklistComponents } from './Checklist'
import { checklistScope } from './checklistProgress'

const interactiveComponents = { ...markdownComponents, ...checklistComponents }

const MarkdownBody = memo(function MarkdownBody({ text, checklist }: { text: string; checklist: boolean }) {
  return (
    <div className="md tm-report">
      <Markdown components={checklist ? interactiveComponents : markdownComponents} urlTransform={markdownUrlTransform} remarkPlugins={[remarkGfm]}>
        {text}
      </Markdown>
    </div>
  )
})

export function Report({ text, goal, session }: { text: string; goal?: Goal; session?: Session }) {
  const scope = checklistScope(session?.data.project_id, goal, text)
  const body = <MarkdownBody text={text} checklist={!!scope} />
  if (!session || !goal) return body
  return (
    <ProjectFileReferenceProvider
      taskId={null}
      resolveFile={(path) => (canPreviewGoalFile(path) ? deliveryFile(goal, path) : undefined)}
      onOpen={({ path }) => {
        void window.openyak.previewGoalFile(session.data.project_id, goal.id, path).catch(session.report)
      }}
    >
      {scope ? <ChecklistScope value={scope}>{body}<ChecklistHint /></ChecklistScope> : body}
    </ProjectFileReferenceProvider>
  )
}
