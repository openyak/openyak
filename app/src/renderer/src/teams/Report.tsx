import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Goal } from '../../../shared/team'
import { canPreviewGoalFile } from '../../../shared/goalFile'
import { markdownComponents, ProjectFileReferenceProvider } from '../MarkdownBlocks'
import { markdownUrlTransform } from '../markdownUrlTransform'
import { deliveryFile, type Session } from './model'

export function Report({ text, goal, session }: { text: string; goal?: Goal; session?: Session }) {
  const body = (
    <div className="md tm-report">
      <Markdown
        components={markdownComponents}
        urlTransform={markdownUrlTransform}
        remarkPlugins={[remarkGfm]}
      >
        {text}
      </Markdown>
    </div>
  )
  if (!session || !goal) return body
  return (
    <ProjectFileReferenceProvider
      taskId={null}
      resolveFile={(path) => canPreviewGoalFile(path) ? deliveryFile(goal, path) : undefined}
      onOpen={({ path }) => {
        void window.openyak.previewGoalFile(session.data.project_id, goal.id, path).catch(session.report)
      }}
    >
      {body}
    </ProjectFileReferenceProvider>
  )
}
