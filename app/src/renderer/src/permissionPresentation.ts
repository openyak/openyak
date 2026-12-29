import { isEnglish } from './locale.ts'
import type { PermissionDetails, PermissionRequest } from '../../shared/protocol.ts'

const object = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}

// The runtime worker writes these in English and does not follow a language
// change. Anything else comes from the provider and is shown as it is.
const phrases: [RegExp, string][] = [
  [/^Allow once$/, '仅允许这一次'],
  [/^Allow for this session$/, '本次会话内允许'],
  [/^Reject this operation$/, '拒绝这项操作'],
  [/^Decline$/, '拒绝'],
  [/^Cancel this turn$/, '取消本轮'],
  [/^Cancel$/, '取消'],
  [/^Unsupported permission option$/, '暂不支持的授权选项'],
  [/^Allow commands starting with (.+)$/s, '允许以 $1 开头的命令'],
  [/^Saves a command-prefix rule for future requests\.$/, '会保存这条命令前缀规则，以后不再询问。'],
  [/^Allow future access to (.+)$/, '以后都允许访问 $1'],
  [/^Deny future access to (.+)$/, '以后都禁止访问 $1'],
  [/^Future changes to these same files in this session\.$/, '本次会话内再次修改这些文件时不再询问。'],
  [/^Matching requests in this session; not all commands\.$/, '只对本次会话内相同的请求生效，不是所有命令。'],
  [/^Allow network access to (.+)\?$/, '允许访问 $1 吗？'],
  [/^Allow changes to (\d+) files\?$/, '允许修改 $1 个文件吗？'],
  [/^Allow changes to (.+)\?$/, '允许修改 $1 吗？'],
  [/^Allow file changes\?$/, '允许修改文件吗？'],
  [/^Allow input to the running command\?$/, '允许向正在运行的命令输入内容吗？'],
  [/^Allow this command to run\?$/, '允许运行这条命令吗？'],
  [/^Allow this operation\?$/, '允许这项操作吗？'],
  [/^Allow (\w+)\?$/, '允许使用 $1 吗？'],
]
function localize(text: string) {
  const match = isEnglish ? undefined : phrases.find(([pattern]) => pattern.test(text))
  return match ? text.replace(match[0], match[1]) : text
}

/** The fallback consumes ACP fields, not provider tool names or Markdown guesses. */
export function permissionPresentation(request: PermissionRequest) {
  const tool = object(request.tool_call)
  const files: PermissionDetails['files'] = []
  if (Array.isArray(tool.content)) {
    for (const entry of tool.content) {
      const block = object(entry)
      if (block.type === 'diff' && typeof block.path === 'string') {
        files.push({ path: block.path,
          ...(typeof block.oldText === 'string' ? { before: block.oldText } : {}),
          ...(typeof block.newText === 'string' ? { after: block.newText } : {}),
        })
      }
    }
  }
  if (Array.isArray(tool.locations)) {
    for (const location of tool.locations) {
      const { path } = object(location)
      if (typeof path === 'string' && !files.some(file => file.path === path)) files.push({ path })
    }
  }
  const input = tool.rawInput ?? tool.raw_input
  const details: PermissionDetails = request.details ?? { kind: files.length ? 'files' : 'tool', files, input }
  const cancel = request.options.find(option => option.kind === 'cancel')
  const options = request.options.filter(option => option.kind !== 'cancel').map(option => ({
    ...option,
    label: localize(option.label),
    description: typeof option._meta?.description === 'string' ? localize(option._meta.description) : undefined,
  }))
  return { title: localize(request.title || 'Allow this operation?'), details, options, cancelOptionId: cancel?.id ?? null, cancelLabel: localize(cancel?.label ?? 'Cancel'),
    initialOptionId: options.find(option => option.kind === 'allow_once')?.id ?? null }
}
