import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { platform } from 'node:process'
import { z } from 'zod/v4'
import type { JsonRpcProcess } from './json-rpc.ts'
import { array, object, string, type ObjectValue } from './protocol.ts'
import type { TeamTurn } from './team.ts'

// Apply these switches at process startup, before provider discovery runs.
export const teamCodexArgs = [
  'apps', 'browser_use', 'computer_use', 'hooks', 'image_generation',
  'multi_agent', 'plugins', 'shell_snapshot', 'skill_mcp_dependency_install',
].flatMap(feature => ['--disable', feature])

async function catalogModel(rpc: JsonRpcProcess, model: string) {
  let cursor: string | undefined
  do {
    const page = await rpc.request('model/list', { cursor })
    const entry = array(page.data).find(m => model
      ? m.model === model || m.id === model
      : m.isDefault === true && (string(m.model) || string(m.id)))
    if (entry) return entry
    cursor = string(page.nextCursor)
  } while (cursor)
}

export async function openCodexTeamThread(
  rpc: JsonRpcProcess,
  cwd: string,
  model: string,
  team: Pick<TeamTurn, 'tools' | 'write' | 'dynamicTool' | 'callReply'>,
) {
  // On macOS the Codex :minimal runtime allowlist includes /private/tmp.
  // A workspace there cannot enforce read-only turns or exclude siblings.
  // The OS per-user temp directory (os.tmpdir()) and app data are fine.
  if (platform === 'darwin' && /^\/private\/tmp(?:\/|$)/i.test(realpathSync(cwd)))
    throw new Error('Codex requires team data outside /tmp on macOS. Use the default app data directory.')
  // A user's saved model may have left the current account's catalog. A
  // blank bot setting follows the installed runtime's advertised default.
  // A configured model does not require the catalog. Look it up only for
  // spoken turns, in parallel with opening the same isolated thread.
  let configured: ObjectValue | undefined
  if (model && team.callReply) {
    // An optional, slow or unavailable lookup must never delay a call.
    void catalogModel(rpc, model).then(entry => { configured = entry }, () => {})
  }
  const [preferred, configResponse] = await Promise.all([
    !model ? catalogModel(rpc, '') : undefined,
    rpc.request('config/read', { cwd }),
  ])
  model ||= string(preferred?.model) || string(preferred?.id)
  // Codex merges configuration tables. An empty mcp_servers map would keep
  // user-configured servers, so turn off each one in this thread explicitly.
  const effective = object(configResponse.config)
  const profile = 'openyak-' + randomUUID()
  const config: ObjectValue = {
    default_permissions: profile,
    ['permissions.' + profile]: {
      ...(team.write ? { extends: ':workspace' } : {}),
      filesystem: team.write
        ? { ':root': 'deny', ':minimal': 'read', ':tmpdir': 'deny', ':slash_tmp': 'deny' }
        : { ':minimal': 'read', ...(team.tools ? { ':workspace_roots': { '.': 'read' } } : {}) },
      network: { enabled: false },
    },
    web_search: 'disabled',
    ...(!team.tools ? {
      'features.shell_tool': false,
      'features.unified_exec': false,
      'features.view_image': false,
    } : {}),
    allow_login_shell: false,
    'shell_environment_policy.inherit': 'core',
    // The system temp folder is intentionally denied. Keep shell scratch
    // files (notably zsh heredocs) inside the isolated writable copy.
    ...(team.write && platform === 'darwin' ? {
      'shell_environment_policy.set.TMPDIR': cwd,
      'shell_environment_policy.set.TMPPREFIX': cwd + '/.zsh',
    } : {}),
    'shell_environment_policy.exclude': ['OPENYAK_*', 'OPENAI_*', 'ANTHROPIC_*', 'CLAUDE_*'],
  }
  for (const name of Object.keys(object(effective.mcp_servers))) {
    if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw new Error('Cannot isolate this Codex MCP configuration')
    config['mcp_servers.' + name + '.enabled'] = false
  }
  const opened = await rpc.request('thread/start', {
    cwd, ephemeral: true, runtimeWorkspaceRoots: [cwd],
    permissions: profile, approvalPolicy: 'never', config,
    ...(model ? { model } : {}),
    ...(!team.tools ? { environments: [] } : {}),
    ...(team.dynamicTool ? {
      dynamicTools: [{
        type: 'function', name: team.dynamicTool.name, description: team.dynamicTool.description,
        inputSchema: z.toJSONSchema(team.dynamicTool.schema, { target: 'draft-7' }),
        deferLoading: false,
      }],
    } : {}),
  })
  const sandbox = object(opened.sandbox)
  if (object(opened.activePermissionProfile).id !== profile ||
    sandbox.networkAccess !== false ||
    sandbox.type !== (team.write ? 'workspaceWrite' : 'readOnly') ||
    opened.approvalPolicy !== 'never')
    throw new Error('Codex did not enforce the requested team restrictions')
  let cursor: string | undefined
  do {
    const page = await rpc.request('mcpServerStatus/list', {
      threadId: object(opened.thread).id, cursor, detail: 'toolsAndAuthOnly',
    })
    if (!Array.isArray(page.data) || array(page.data).some(s => s.runtimeStatus !== 'disabled'))
      throw new Error('Codex has external MCP servers enabled in team mode')
    cursor = string(page.nextCursor)
  } while (cursor)
  // Only shorten the default read-only conversation. Respect explicit model
  // and effort choices, and leave production, minutes and review untouched.
  const quickDialog = !team.tools && team.dynamicTool?.name === 'team_propose' &&
    preferred && !effective.model_reasoning_effort
  const entry = preferred ?? configured
  const actual = string(opened.model)
  const current = string(opened.reasoningEffort) || string(entry?.defaultReasoningEffort)
  const canReduce = (team.callReply || quickDialog) && entry && actual &&
    (actual === entry.model || actual === entry.id) && current !== 'none' && current !== 'minimal'
  const efforts = array(entry?.supportedReasoningEfforts)
  const choices = team.callReply ? ['minimal', 'low'] : ['low']
  const callEffort = canReduce ? choices.find(level => efforts.some(e => e.reasoningEffort === level)) : undefined
  return { ...opened, thread: opened.thread, callEffort }
}
