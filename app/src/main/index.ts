import { app, BrowserWindow, dialog, ipcMain, nativeTheme, net, Notification, protocol, shell } from 'electron'
import { execFileSync } from 'node:child_process'
import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { CoreClient, CoreError } from './core-client'
import { currentLanguage, loadLanguage, saveLanguage, t } from './locale'
import { canPresentRequest, checkRendererMethod, HostRequests } from './host-requests'
import { CodexLive } from './codex-live'
import { TeamHost } from './team-host'
import { teamNotifications } from './runtime/team-activity'
import { exportGoalFile, goalWorkspace, loadGoalPreview } from './goal-file'
import { goalPreviewScheme, showGoalPreview } from './goal-preview'
import type { TeamSnapshot } from '../shared/team'
import { saveDiagramSvg } from './save-diagram'
import { saveImageAttachment } from './save-image'
import { agentHostProfiles } from './agent-host-profiles'
import { CodexHostClient } from './codex-host'
import { BrowserHost } from './browser-host'
import { createDesktopShell } from './desktop-shell'
import { desktopQuit } from './desktop-quit'
import type { BrowserCommand } from '../shared/browser'
import { resolveProjectFile } from './project-file-host'
import { taskFileRoot } from './task-file-context'
import {
  inspectProjectFilePreview,
  installProjectFileProtocol,
  projectFileScheme,
} from './project-file-preview'
import {
  artifactScheme,
  forgetArtifactGrants,
  grantArtifactPath,
  inspectArtifact,
  installArtifactProtocol,
  resolveArtifactPath,
} from './artifact-host'
import type {
  CodexHostCapabilities,
  CodexMcpServerSummary,
  CodexSkillSummary,
} from '../shared/protocol'

let win: BrowserWindow | null = null
let core: CoreClient | null = null
let desktopShell: ReturnType<typeof createDesktopShell> | null = null
const codexHost = new CodexHostClient()
const accountHost = new CodexHostClient(process.env.OPENYAK_CODEX_BIN)
const browserHost = new BrowserHost(
  state => win?.webContents.send('browser:state', state),
  frame => win?.webContents.send('browser:frame', frame),
)

// Allows isolated desktop integration tests without touching the user's Chats.
if (process.env.OPENYAK_DATA_DIR) app.setPath('userData', path.resolve(process.env.OPENYAK_DATA_DIR))
else if (app.isPackaged) app.setPath('userData', path.join(app.getPath('appData'), 'OpenYak Alpha'))
loadLanguage(app.getPath('userData'))

protocol.registerSchemesAsPrivileged([artifactScheme(), projectFileScheme(), goalPreviewScheme()])

function grantFromArtifactPart(taskId: unknown, partValue: unknown): void {
  if (typeof taskId !== 'string' || partValue == null || typeof partValue !== 'object') return
  const part = partValue as { type?: unknown; kind?: unknown; data?: unknown }
  if (part.type !== 'event' || typeof part.kind !== 'string' || !part.kind.startsWith('artifact.')) return
  if (part.data == null || typeof part.data !== 'object') return
  const data = part.data as { artifact?: { path?: unknown }; artifacts?: Array<{ path?: unknown }> }
  grantArtifactPath(taskId, data.artifact?.path)
  for (const artifact of Array.isArray(data.artifacts) ? data.artifacts : []) {
    grantArtifactPath(taskId, artifact.path)
  }
}

function grantFromCoreNotification(method: string, params: unknown): void {
  if (method !== 'chat.update' || params == null || typeof params !== 'object') return
  const update = params as { task_id?: unknown; part?: unknown }
  grantFromArtifactPart(update.task_id, update.part)
}

function grantFromHistory(result: unknown): void {
  if (!Array.isArray(result)) return
  for (const messageValue of result) {
    if (messageValue == null || typeof messageValue !== 'object') continue
    const message = messageValue as { task_id?: unknown; parts?: unknown[] }
    for (const part of Array.isArray(message.parts) ? message.parts : []) {
      grantFromArtifactPart(message.task_id, part)
    }
  }
}

const devRenderer = import.meta.env.DEV && !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined
const rendererURL = devRenderer ?? pathToFileURL(path.join(__dirname, '../renderer/index.html')).href

function appDocument(url: string) {
  return url.split('#')[0] === new URL(rendererURL).href.split('#')[0]
}

// A script in a preview or an unrelated document must never control Core.
function trustedSender(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) {
  return win && !win.isDestroyed() && event.sender === win.webContents &&
    event.senderFrame === win.webContents.mainFrame && appDocument(event.senderFrame.url)
}

function handleDesktop(channel: string, listener: Parameters<typeof ipcMain.handle>[1]) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!trustedSender(event)) throw new Error('Untrusted desktop controller')
    return listener(event, ...args)
  })
}

const codexLive = new CodexLive()
handleDesktop('codex-live:start', (event, id, sdp, room) => {
  return codexLive.start(id, sdp, data => {
    if (!event.sender.isDestroyed() && appDocument(event.sender.getURL())) event.sender.send('codex-live:event', data)
  }, room)
})
ipcMain.on('codex-live:stop', (event, id) => { if (trustedSender(event)) codexLive.stop(id) })
handleDesktop('codex-live:read', (_event, id, text) => codexLive.read(id, text))
handleDesktop('codex-live:prompt', (_event, id, text) => codexLive.prompt(id, text))
app.on('before-quit', () => codexLive.stop())

const requests = new HostRequests((kind, key, params) => {
  win?.webContents.send('core:' + kind + '-request', { key, params })
})
ipcMain.on('core:requests-ready', (event, kind) => {
  if (trustedSender(event) && (kind === 'permission' || kind === 'elicitation')) requests.listen(kind)
})
for (const kind of ['permission', 'elicitation'] as const) {
  ipcMain.on('core:' + kind + '-response', (event, payload) => {
    if (trustedSender(event) && typeof payload?.key === 'string') requests.answer(kind, payload.key, payload.result)
  })
}

function customCliAvailable() {
  if (app.isPackaged) return false
  const file = process.env.OPENYAK_TEAM_CLI
  if (!file || !path.isAbsolute(file)) return false
  try {
    accessSync(file, constants.X_OK)
    return statSync(file).isFile()
  } catch { return false }
}

const teamHost = new TeamHost(app.getPath('userData'),
  process.env.OPENYAK_AGENT_TRANSPORT !== 'acp' && customCliAvailable(), (method, params) => {
    if (!core) throw new Error('Core is not running')
    return core.request(method, params)
  })

handleDesktop('team:host', () => teamHost.state)
handleDesktop('settings:language', (_event, choice) =>
  saveLanguage(app.getPath('userData'), choice, async language => {
    if (core) await core.request('team.language', { language })
  }),
)
handleDesktop('team:set-host', (_event, patch) => teamHost.set(patch))
async function goalFiles(projectId: unknown, goalId: unknown) {
  if (!core || typeof projectId !== 'string' || typeof goalId !== 'string') throw new Error('Invalid goal')
  const snapshot = await core.request('team.snapshot', { project_id: projectId }) as TeamSnapshot
  return { userData: app.getPath('userData'), projectId, goalId, snapshot }
}
handleDesktop('team:workspace', async (_event, projectId, goalId) => {
  const dir = await goalWorkspace(await goalFiles(projectId, goalId))
  const error = await shell.openPath(dir)
  if (error) throw new Error(error)
})
handleDesktop('team:preview', async (_event, projectId, goalId, relative) => {
  const page = await loadGoalPreview(await goalFiles(projectId, goalId), relative)
  if (win && !win.isDestroyed() && !shuttingDown) await showGoalPreview(win, page)
})
handleDesktop('team:export', async (_event, projectId, goalId, relative) =>
  exportGoalFile(await goalFiles(projectId, goalId), relative, async name => {
    if (!win || win.isDestroyed() || shuttingDown) return { canceled: true }
    return dialog.showSaveDialog(win, {
      title: t('Export file', '导出交付文件'),
      defaultPath: path.join(app.getPath('downloads'), name),
      buttonLabel: t('Export', '导出'),
    })
  }),
)

// Never display private prompts, answers, paths or approval details on a lock screen.
function notices(): Record<string, string> {
  return {
    call: t('Incoming team call.', '团队会议来电。'),
    decision: t('Your team needs a decision.', '团队有一项决定需要你处理。'),
    delivered: t('Your team has delivered a goal.', '团队已交付一项目标。'),
    failed: t('Work has stopped. Check project progress.', '团队遇到了问题，请查看项目进度。'),
    digest: t('Your project update is ready.', '新的项目简报已就绪。'),
    request: t('An action needs your approval.', '有一项操作正在等待你的确认。'),
  }
}
const lastNotice = new Map<string, number>()
function notify(kind: string, projectId?: string, seq?: number) {
  if (shuttingDown || !teamHost.state.notifications || win?.isFocused()) return
  const labels = notices()
  if (!Object.hasOwn(labels, kind)) return
  if (projectId && seq !== undefined) {
    if ((lastNotice.get(projectId) ?? -1) >= seq) return
    lastNotice.set(projectId, seq)
  }
  if (!Notification.isSupported()) return
  const notification = new Notification({ title: 'OpenYak', body: labels[kind], silent: kind !== 'call' })
  notification.on('click', () => { if (!shuttingDown) showWindow() })
  notification.show()
}

handleDesktop('browser:list', () => browserHost.list())
handleDesktop('browser:create', async (_event, taskId: string) => {
  const root = await fileRoot(taskId)
  browserHost.ensure(taskId, root)
  await browserHost.command(taskId, { type: 'takeover' })
  return browserHost.command(taskId, { type: 'new' })
})
handleDesktop('browser:command', async (_event, taskId: string, command: BrowserCommand) => {
  return browserHost.command(taskId, command)
})

function resolveCoreBinary(): string {
  if (process.env.OPENYAK_CORE_BIN) return process.env.OPENYAK_CORE_BIN
  const dev = path.resolve(app.getAppPath(), '..', 'core', 'target', 'release', 'openyak-core')
  if (!app.isPackaged && existsSync(dev)) return dev
  return path.join(process.resourcesPath, 'openyak-core')
}

/**
 * PATH as the user's login shell sees it. An app launched from the Dock or Finder gets a
 * bare one, which is where the agents look for `git` and the tools they run.
 */
function shellPath(): string | null {
  if (process.platform === 'win32') return null
  const sh = process.env.SHELL || '/bin/zsh'
  try {
    const out = execFileSync(sh, ['-ilc', 'echo -n "$PATH"'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    return out || null
  } catch {
    return null
  }
}

// Keep inactive providers out of both native prewarming and ACP discovery.
// An existing login or an old Chat must never implicitly enable a provider.
const enableClaude = !app.isPackaged && process.env.OPENYAK_ENABLE_CLAUDE === '1'

function adapters(): Record<string, { command: string; args: string[]; env: Record<string, string> }> {
  const env = { ELECTRON_RUN_AS_NODE: '1' }
  return {
    ...(enableClaude ? {
      claude: {
        command: process.execPath,
        args: [require.resolve('@agentclientprotocol/claude-agent-acp/dist/index.js')],
        env,
      },
    } : {}),
    codex: {
      command: process.execPath,
      args: [require.resolve('@agentclientprotocol/codex-acp/dist/index.js')],
      env,
    },
  }
}

function startCore(): CoreClient {
  const binary = resolveCoreBinary()
  const dataDir = app.getPath('userData')
  const shPath = shellPath()
  if (shPath) process.env.PATH = shPath
  const args = [
    '--data-dir',
    dataDir,
    '--adapters',
    JSON.stringify(adapters()),
    '--session-profiles',
    JSON.stringify(enableClaude ? agentHostProfiles() : {}),
  ]
  // Core consumes and removes the launch map before starting workers. Keep
  // browser registration credentials out of command-line arguments and logs.
  const runtimes = process.env.OPENYAK_AGENT_TRANSPORT === 'acp' ? {} : Object.fromEntries(
    ['codex', ...(enableClaude ? ['claude'] : []), ...(teamHost.state.custom_cli ? ['custom'] : [])].map(agent => [agent, {
      command: process.execPath,
      args: [path.join(__dirname, 'runtime-worker.js'), agent],
      env: { ELECTRON_RUN_AS_NODE: '1', ...(agent === 'custom' ? {} : browserHost.environment()) },
    }]),
  )
  const client = new CoreClient(binary, args, {
    ...process.env, OPENYAK_LANGUAGE: currentLanguage(), OPENYAK_DESKTOP_RUNTIMES: JSON.stringify(runtimes),
  })
  const desktopNotification = teamNotifications()
  client.on('notification', (method: string, params: unknown) => {
    if (method === 'runtime.request.closed') requests.cancel((params as { request_id: string }).request_id)
    if (method === 'team.changed') {
      const change = params as { kind?: string; project_id: string; seq: number }
      if (change.kind) notify(change.kind, change.project_id, change.seq)
    }
    const event = desktopNotification(method, params)
    if (!event) return
    grantFromCoreNotification(event.method, event.params)
    win?.webContents.send('core:notification', event)
  })

  client.on('request', (id: number | string, method: string, params: unknown) => {
    if (method !== 'permission.request' && method !== 'elicitation.request') {
      client.respondError(id, -32601, 'Unsupported runtime request')
      return
    }
    const kind = method === 'permission.request' ? 'permission' : 'elicitation'
    if (!canPresentRequest(kind, String(id), params)) {
      client.respond(id, kind === 'permission' ? { option_id: null } : { action: 'cancel' })
      return
    }
    requests.push(String(id), {
      kind,
      params,
      respond: result => client.respond(id, result),
    })
    notify('request')
  })

  client.on('exit', (code: number | null, signal: string | null) => {
    if (core === client) core = null
    if (shuttingDown) return
    requests.dispose()
    teamHost.close()
    console.error(`[main] core exited: code=${code} signal=${signal}`)
    win?.webContents.send('core:exited', { code, signal })
  })

  return client
}

// Window chrome matches the renderer's theme so there is no flash on launch and the
// title-bar area (macOS traffic lights sit over the sidebar) blends in.
const windowBackground = () => (nativeTheme.shouldUseDarkColors ? '#171717' : '#f7f7f8')

function createWindow(): void {
  win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 760,
    minHeight: 520,
    title: 'OpenYak',
    icon: desktopShell?.icon,
    backgroundColor: windowBackground(),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 16, y: 18 },
    webPreferences: {
      additionalArguments: ['--openyak-language=' + currentLanguage()],
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })

  if (import.meta.env.DEV) {
    win.webContents.on('console-message', (event) => {
      if (event.level === 'error') console.error(`[renderer] ${event.message}`)
    })
  }

  win.webContents.on('will-navigate', event => {
    if (!appDocument(event.url)) event.preventDefault()
  })
  win.webContents.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isSameDocument) {
      requests.detach()
      codexLive.stop()
    }
  })
  // On macOS a fully covered window also emits hide. Switching to a
  // document during a call must not disconnect every participant.
  const roomWindow = win
  let visibilityCheck: NodeJS.Timeout | undefined
  const clearVisibilityCheck = () => {
    clearInterval(visibilityCheck)
    visibilityCheck = undefined
  }
  const checkVisibility = () => {
    if (!codexLive.active || roomWindow.isDestroyed()) return clearVisibilityCheck()
    if (process.platform !== 'darwin' || !roomWindow.isVisible() || roomWindow.isMinimized() || app.isHidden()) {
      clearVisibilityCheck()
      codexLive.stop()
      return
    }
    // Explicitly hiding an already occluded window may not emit hide again.
    visibilityCheck ??= setInterval(checkVisibility, 200).unref()
  }
  win.on('hide', checkVisibility)
  win.on('minimize', () => codexLive.stop())
  win.on('show', clearVisibilityCheck)
  win.on('closed', clearVisibilityCheck)
  win.webContents.on('destroyed', () => codexLive.stop())
  win.on('close', event => {
    if (!shuttingDown && teamHost.state.background && desktopShell) {
      event.preventDefault()
      codexLive.stop()
      win?.hide()
    }
  })
  win.on('closed', () => {
    requests.detach()
    win = null
    void browserHost.unwatchAll()
  })
  win.webContents.on('render-process-gone', () => {
    codexLive.stop()
    requests.detach()
    void browserHost.unwatchAll()
  })

  if (devRenderer) {
    void win.loadURL(devRenderer)
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'))
  }
}

function showWindow(): void {
  if (shuttingDown) return
  if (!win || win.isDestroyed()) createWindow()
  if (win!.webContents.isCrashed()) win!.webContents.reload()
  if (win!.isMinimized()) win!.restore()
  win!.show()
  win!.focus()
}

nativeTheme.on('updated', () => {
  win?.setBackgroundColor(windowBackground())
})

handleDesktop('core:request', async (_event, method: string, params: unknown) => {
  checkRendererMethod(method, params)
  if (!core) throw new Error('core is not running')
  try {
    const result = await core.request(method, params)
    if (method === 'project.delete' || method === 'project.update') teamHost.check(record(params).project_id)
    if (method === 'bot.archive' || method === 'bot.update' || method === 'team.configure' || method === 'proposal.resolve')
      teamHost.check(record(params).project_id, result as TeamSnapshot)
    if (method === 'chat.history') grantFromHistory(result)
    if (method === 'task.delete' && params != null && typeof params === 'object') {
      forgetArtifactGrants((params as { task_id?: unknown }).task_id)
      const taskId = (params as { task_id?: unknown }).task_id
      if (typeof taskId === 'string') await browserHost.forget(taskId)
    }
    return result
  } catch (err) {
    // Errors crossing IPC lose their fields; flatten to a message string.
    if (err instanceof CoreError) throw new Error(`${err.message} (code ${err.code})`)
    throw err
  }
})

handleDesktop('dialog:pick-directory', async () => {
  const opts: Electron.OpenDialogOptions = { properties: ['openDirectory', 'createDirectory'] }
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  return r.canceled || r.filePaths.length === 0 ? null : r.filePaths[0]
})

handleDesktop('dialog:pick-files', async () => {
  const opts: Electron.OpenDialogOptions = {
    properties: ['openFile', 'openDirectory', 'multiSelections'],
  }
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  return r.canceled ? [] : r.filePaths
})

handleDesktop('diagram:save', async (_event, value: unknown) => {
  const options: Electron.SaveDialogOptions = {
    title: 'Save diagram',
    defaultPath: 'diagram.svg',
    filters: [{ name: 'SVG image', extensions: ['svg'] }],
  }
  return saveDiagramSvg(
    value,
    () => (win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options)),
    (filePath, data) => writeFile(filePath, data, 'utf8'),
  )
})

handleDesktop('image:save', async (_event, value: unknown) => {
  return saveImageAttachment(
    value,
    (image) => {
      const options: Electron.SaveDialogOptions = {
        title: 'Save image',
        defaultPath: image.suggestedName,
        filters: [{ name: 'Image', extensions: [image.extension] }],
      }
      return win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options)
    },
    (filePath, data) => writeFile(filePath, data),
  )
})

handleDesktop('shell:open-external', async (_event, value: unknown) => {
  if (typeof value !== 'string') throw new Error('Expected an HTTPS URL')
  const url = new URL(value)
  if (url.protocol !== 'https:') throw new Error('Only HTTPS URLs can be opened')
  await shell.openExternal(url.toString())
})

const fileRoot = (task: unknown) => taskFileRoot(task, (method, params) => {
  if (!core) throw new Error('Core is not running')
  return core.request(method, params)
})

handleDesktop('file:resolve', async (_event, task: unknown, reference: unknown) =>
  resolveProjectFile(await fileRoot(task), reference),
)

handleDesktop('file:inspect', async (_event, task: unknown, reference: unknown) =>
  inspectProjectFilePreview(await fileRoot(task), reference),
)

handleDesktop('file:open', async (_event, task: unknown, reference: unknown) => {
  const file = await resolveProjectFile(await fileRoot(task), reference)
  if (!file) throw new Error('File is not available in the active project')
  const error = await shell.openPath(file.path)
  if (error) throw new Error(error)
})

handleDesktop('file:reveal', async (_event, task: unknown, reference: unknown) => {
  const file = await resolveProjectFile(await fileRoot(task), reference)
  if (!file) throw new Error('File is not available in the active project')
  shell.showItemInFolder(file.path)
})

const record = (value: unknown): Record<string, unknown> =>
  value != null && typeof value === 'object' ? (value as Record<string, unknown>) : {}

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

async function collectCodexPages(method: string, params: Record<string, unknown>): Promise<{ data: unknown[] }> {
  const data: unknown[] = []
  const cursors = new Set<string>()
  let cursor: string | null = null
  do {
    const result = record(await codexHost.request(method, { ...params, cursor }))
    data.push(...list(result.data))
    cursor = typeof result.nextCursor === 'string' ? result.nextCursor : null
    if (cursor && cursors.has(cursor)) throw new Error(`${method} returned a repeated cursor`)
    if (cursor) cursors.add(cursor)
  } while (cursor)
  return { data }
}

// Keep account identifiers, OAuth URLs and credentials in the main process.
handleDesktop('codex:connected', async () => {
  const { account, requiresOpenaiAuth } = await accountHost.request<{
    account: unknown; requiresOpenaiAuth: boolean
  }>('account/read', { refreshToken: false })
  if (requiresOpenaiAuth && !net.isOnline()) throw new Error('Offline')
  return !!account || requiresOpenaiAuth === false
})

handleDesktop('codex:connect', async () => {
  const login = await accountHost.request<{ type: string; authUrl: string }>('account/login/start', { type: 'chatgpt' })
  const url = new URL(login.authUrl)
  if (login.type !== 'chatgpt' || url.origin !== 'https://auth.openai.com' || url.username || url.password)
    throw new Error('Unexpected sign-in destination')
  await shell.openExternal(url.toString())
})

handleDesktop('codex:capabilities', async (_event, projectPath: unknown) => {
  const cwds = typeof projectPath === 'string' && projectPath ? [projectPath] : []
  const calls = await Promise.allSettled([
    codexHost.request('skills/list', { cwds, forceReload: true }),
    collectCodexPages('mcpServerStatus/list', { detail: 'toolsAndAuthOnly' }),
    codexHost.request('app/installed', { forceRefresh: false }),
  ])
  const errors = calls.flatMap((result) =>
    result.status === 'rejected' ? [result.reason instanceof Error ? result.reason.message : String(result.reason)] : [],
  )

  const skillsResult = calls[0].status === 'fulfilled' ? record(calls[0].value) : {}
  const skills: CodexSkillSummary[] = list(skillsResult.data).flatMap((entryValue) =>
    list(record(entryValue).skills).map((skillValue) => {
      const skill = record(skillValue)
      return {
        name: typeof skill.name === 'string' ? skill.name : '',
        description: typeof skill.description === 'string' ? skill.description : '',
        path: typeof skill.path === 'string' ? skill.path : '',
        enabled: skill.enabled !== false,
        pluginId: typeof skill.pluginId === 'string' ? skill.pluginId : null,
      }
    }),
  )

  const mcpResult = calls[1].status === 'fulfilled' ? record(calls[1].value) : {}
  const mcpServers: CodexMcpServerSummary[] = list(mcpResult.data).map((serverValue) => {
    const server = record(serverValue)
    return {
      name: typeof server.name === 'string' ? server.name : '',
      pluginId: typeof server.pluginId === 'string' ? server.pluginId : null,
      status: typeof server.runtimeStatus === 'string' ? server.runtimeStatus : 'notStarted',
      toolCount: Object.keys(record(server.tools)).length,
    }
  })
  const appsResult = calls[2].status === 'fulfilled' ? record(calls[2].value) : {}
  const capability: CodexHostCapabilities = {
    skills,
    mcpServers,
    appCount: list(appsResult.apps).length,
    errors,
  }
  return capability
})

handleDesktop('codex:skill-enabled', async (_event, pathValue: unknown, enabled: unknown) => {
  if (typeof pathValue !== 'string' || typeof enabled !== 'boolean') throw new Error('Invalid skill update')
  const result = await codexHost.request<{ effectiveEnabled?: unknown }>('skills/config/write', {
    path: pathValue,
    enabled,
  })
  return result.effectiveEnabled === true
})

handleDesktop('artifact:inspect', async (_event, task: unknown, artifact: unknown) =>
  inspectArtifact(task, await fileRoot(task), artifact),
)

handleDesktop('artifact:open', async (_event, task: unknown, file: unknown) => {
  const error = await shell.openPath(resolveArtifactPath(task, await fileRoot(task), file))
  if (error) throw new Error(error)
})

handleDesktop('artifact:reveal', async (_event, task: unknown, file: unknown) => {
  shell.showItemInFolder(resolveArtifactPath(task, await fileRoot(task), file))
})

handleDesktop('theme:set', (_event, value: unknown) => {
  if (value !== 'system' && value !== 'light' && value !== 'dark') {
    throw new Error('Invalid theme preference')
  }
  nativeTheme.themeSource = value
})

let shuttingDown = false

// Electron keys its singleton on userData. Tests and independent local profiles
// set that path above, before obtaining the lock or connecting to Core.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('before-quit', desktopQuit({
    dispose: async () => {
      shuttingDown = true
      teamHost.close()
      requests.dispose()
      desktopShell?.dispose()
      desktopShell = null
      const client = core
      const stopped = new Promise<void>(resolve => {
        if (!client) return resolve()
        client.once('exit', () => resolve())
        client.kill()
      })
      codexHost.kill()
      accountHost.kill()
      await Promise.allSettled([stopped, browserHost.close()])
    },
    releaseLock: () => app.releaseSingleInstanceLock(),
    quit: () => app.quit(),
    exit: () => app.exit(0),
  }))
  app.on('second-instance', () => {
    if (!shuttingDown && desktopShell) showWindow()
  })
  app.whenReady().then(async () => {
    if (shuttingDown) return
    await browserHost.start()
    if (shuttingDown) return
    installArtifactProtocol()
    installProjectFileProtocol()
    core = startCore()
    desktopShell = createDesktopShell(showWindow)
    createWindow()

    app.on('activate', showWindow)
  })
}

app.on('window-all-closed', () => {
  // Opting in normally hides the last window. Never leave an unreachable
  // service behind if the tray or Core has already been disposed.
  if (!shuttingDown && (!teamHost.state.background || !desktopShell)) app.quit()
})
