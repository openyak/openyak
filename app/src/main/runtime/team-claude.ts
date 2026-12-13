import { lstatSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { createSdkMcpServer, tool, type Options } from '@anthropic-ai/claude-agent-sdk'
import { object, string } from './protocol.ts'
import { TEAM_DESCRIPTION, TEAM_TOOL, actionSchema, teamEnvironment, type TeamTurn } from './team.ts'

const toolName = 'mcp__openyak_team__' + TEAM_TOOL
const reserved = new Set(['.git', '.codex', '.claude', '.openyak', '.agents', '.aws', '.ssh'])

export function claudeTeamServer(turn: TeamTurn) {
  return createSdkMcpServer({
    name: 'openyak_team',
    tools: [tool(TEAM_TOOL, TEAM_DESCRIPTION, actionSchema.shape, async input => {
      const reply = await turn.stage(input)
      return {
        content: [{ type: 'text', text: JSON.stringify(reply) }],
        isError: !reply.ok,
      }
    }, { alwaysLoad: true })],
  })
}

// Claude's permissions callback is only invoked for requests that would
// prompt. Apply path checks in PreToolUse, including for pre-authorized tools.
function allowedPath(root: string, path: string) {
  if (!path || path.startsWith('~') || path.includes('\0') || path.split(/[\\/]/).includes('..')) return false
  const local = relative(root, resolve(root, path))
  const parts = local.split(sep)
  if (isAbsolute(local) || parts.some(part => part === '..' || reserved.has(part.toLowerCase()))) return false
  let current = root
  for (const part of parts) {
    current = join(current, part)
    const stats = lstatSync(current, { throwIfNoEntry: false })
    if (!stats) break
    if (stats.isSymbolicLink() || (!stats.isDirectory() && (!stats.isFile() || stats.nlink > 1)))
      return false
  }
  return true
}

export function claudeTeamOptions(cwd: string, turn: TeamTurn): Options {
  const root = realpathSync(cwd)
  const tools = turn.tools ? ['Read', 'Glob', 'Grep', ...(turn.write ? ['Edit', 'Write'] : [])] : []
  const allowed = (name: string, raw: unknown) => {
    if (name === toolName) return turn.tools
    if (!tools.includes(name)) return false
    const input = object(raw)
    try {
      if (name === 'Glob' || name === 'Grep') {
        const glob = string(name === 'Glob' ? input.pattern : input.glob)
        return !isAbsolute(glob) && !glob.startsWith('~') && !glob.includes('..') &&
          allowedPath(root, string(input.path) || '.')
      }
      return allowedPath(root, string(input.file_path))
    } catch {
      return false
    }
  }
  return {
    cwd: root, tools, skills: [], settingSources: [], plugins: [],
    persistSession: false, strictMcpConfig: true, env: teamEnvironment('claude'),
    maxTurns: turn.tools ? 32 : 1,
    allowDangerouslySkipPermissions: false,
    permissionMode: 'default',
    mcpServers: turn.tools ? { openyak_team: claudeTeamServer(turn) } : {},
    hooks: {
      PreToolUse: [{
        hooks: [async event => {
          if (event.hook_event_name === 'PreToolUse' && allowed(event.tool_name, event.tool_input)) return {}
          return { hookSpecificOutput: {
            hookEventName: 'PreToolUse', permissionDecision: 'deny',
            permissionDecisionReason: 'Outside this team assignment',
          } }
        }],
      }],
    },
    canUseTool: async (name, input) => allowed(name, input)
      ? { behavior: 'allow', updatedInput: input }
      : { behavior: 'deny', message: 'Outside this team assignment' },
  }
}
