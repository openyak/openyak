import {
  app, BrowserWindow, crashReporter, dialog, ipcMain, nativeTheme, net, Notification, powerMonitor, protocol, session, shell,
} from 'electron'
import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { CoreClient, CoreError } from './core-client'
import { CoreSupervisor } from './core-supervisor'
import { LogFile } from './log'
import { shellPath } from './shell-path'
import { currentLanguage, loadLanguage, saveLanguage, t } from './locale'
import { canPresentRequest, checkRendererMethod, HostRequests } from './host-requests'
import { CodexLive } from './codex-live'
import { TeamHost } from './team-host'
import { teamNotifications } from './runtime/team-activity'
import { exportGoalFile, goalWorkspace, loadGoalPreview } from './goal-file'
import { goalPreviewScheme, showGoalPreview } from './goal-preview'
import type { TeamSnapshot } from '../shared/team'
import { saveDiagramSvg } from './save-diagram'
import { agentHostProfiles } from './agent-host-profiles'
import { CodexHostClient } from './codex-host'
import { BrowserHost } from './browser-host'
import { createDesktopShell } from './desktop-shell'
import { desktopQuit } from './desktop-quit'
import type { BrowserCommand } from '../shared/browser'
import type {
  CodexHostCapabilities,
  CodexMcpServerSummary,
  CodexSkillSummary,
} from '../shared/protocol'

let win: BrowserWindow | null = null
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

// Diagnostics stay on this Mac. Crash dumps are written locally, never sent.
app.setPath('crashDumps', path.join(app.getPath('userData'), 'crashes'))
crashReporter.start({ uploadToServer: false })
const log = new LogFile(path.join(app.getPath('userData'), 'logs'))
function record(source: string, text: string) {
  log.write(source, text)
  if (!app.isPackaged) process.stderr.write(`[${source}] ${text.endsWith('\n') ? text : text + '\n'}`)
}
// Observe only: Electron still reports an unexpected exception as usual.
process.on('uncaughtExceptionMonitor', error => log.write('main', error.stack ?? String(error)))
process.on('unhandledRejection', reason =>
  record('main', 'unhandled rejection: ' + (reason instanceof Error ? reason.stack : String(reason))))

protocol.registerSchemesAsPrivileged([goalPreviewScheme()])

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

const codexLive = new CodexLive(text => record('voice', text))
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
  (app.isPackaged || process.env.OPENYAK_AGENT_TRANSPORT !== 'acp') && customCliAvailable(), (method, params) => {
    return core.request(method, params)
  })

handleDesktop('team:host', () => teamHost.state)
handleDesktop('settings:language', (_event, choice) =>
  saveLanguage(app.getPath('userData'), choice, async language => {
    // A stopped Core reads the saved language when it starts.
    if (core.state.status === 'running') await core.request('team.language', { language })
  }).then(() => desktopShell?.translate()),
)
handleDesktop('team:set-host', (_event, patch) => teamHost.set(patch))
async function goalFiles(projectId: unknown, goalId: unknown) {
  if (typeof projectId !== 'string' || typeof goalId !== 'string') throw new Error('Invalid goal')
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
    stopped: t('OpenYak has stopped working in the background. Open it to restart.', 'OpenYak 的后台服务已停止，请打开应用重新启动。'),
    request: t('An action needs your approval.', '有一项操作正在等待你的确认。'),
  }
}
const lastNotice = new Map<string, number>()
function notify(kind: string, projectId?: string, seq?: number) {
  // Schedules have stopped too, so say so even if routine updates are off.
  if (shuttingDown || (kind !== 'stopped' && !teamHost.state.notifications) || win?.isFocused()) return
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
  const { cwd } = await core.request('task.context', { task_id: taskId }) as { cwd: string }
  browserHost.ensure(taskId, cwd)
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

// Keep inactive providers out of both native prewarming and ACP discovery.
// An existing login or an old Chat must never implicitly enable a provider.
const enableClaude = !app.isPackaged && process.env.OPENYAK_ENABLE_CLAUDE === '1'

// ACP stays available to compare transports in development. It brings another
// copy of Codex, so packaged builds do not contain it.
const acp = !app.isPackaged && process.env.OPENYAK_AGENT_TRANSPORT === 'acp'

function adapters(): Record<string, { command: string; args: string[]; env: Record<string, string> }> {
  if (!acp) return {}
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

async function startCore(): Promise<CoreClient> {
  const binary = resolveCoreBinary()
  const dataDir = app.getPath('userData')
  loginPath ??= shellPath()
  const found = await loginPath
  if (found) process.env.PATH = found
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
  const runtimes = acp ? {} : Object.fromEntries(
    ['codex', ...(enableClaude ? ['claude'] : []), ...(teamHost.state.custom_cli ? ['custom'] : [])].map(agent => [agent, {
      command: process.execPath,
      args: [path.join(__dirname, 'runtime-worker.js'), agent],
      env: { ELECTRON_RUN_AS_NODE: '1', ...(agent === 'custom' ? {} : browserHost.environment()) },
    }]),
  )
  const client = new CoreClient(binary, args, {
    ...process.env, OPENYAK_LANGUAGE: currentLanguage(), OPENYAK_DESKTOP_RUNTIMES: JSON.stringify(runtimes),
  }, text => record('core', text))
  const desktopNotification = teamNotifications()
  client.on('notification', (method: string, params: unknown) => {
    if (method === 'runtime.request.closed') requests.cancel((params as { request_id: string }).request_id)
    if (method === 'team.changed') {
      const change = params as { kind?: string; project_id: string; seq: number }
      if (change.kind) notify(change.kind, change.project_id, change.seq)
    }
    const event = desktopNotification(method, params)
    if (!event) return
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

  return client
}

let loginPath: Promise<string | null> | undefined
const core = new CoreSupervisor({
  spawn: startCore,
  lost: () => requests.forget(),
  log: text => record('main', text),
  changed: (state, restarted) => {
    // Everything on screen was read from the previous process.
    if (restarted) win?.webContents.send('core:notification', { method: 'core.restarted', params: {} })
    win?.webContents.send('core:state', state)
    if (state.status === 'stopped') {
      record('main', 'core stopped: ' + state.detail)
      notify('stopped')
    }
  },
})
handleDesktop('core:state', () => core.state)
handleDesktop('core:restart', () => core.retry())
handleDesktop('app:logs', () => showLogs())
handleDesktop('app:report-error', (_event, text) => {
  if (typeof text === 'string') record('renderer', text.slice(0, 16_000))
})

function showLogs() {
  if (existsSync(log.file)) shell.showItemInFolder(log.file)
  else void shell.openPath(log.dir)
}

// Window chrome matches the renderer's theme so there is no flash on launch and the
// title-bar area (macOS traffic lights sit over the sidebar) blends in.
const windowBackground = () => (nativeTheme.shouldUseDarkColors ? '#171717' : '#f7f7f8')

let reloadedAt = 0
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
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  if (import.meta.env.DEV) {
    win.webContents.on('console-message', (event) => {
      if (event.level === 'error') record('renderer', event.message)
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
  win.webContents.on('render-process-gone', (_event, details) => {
    codexLive.stop()
    requests.detach()
    void browserHost.unwatchAll()
    if (details.reason === 'clean-exit') return
    record('main', `window stopped: ${details.reason} (${details.exitCode})`)
    // Show the app again instead of an empty window, but never in a loop.
    if (shuttingDown || Date.now() - reloadedAt < 60_000) return
    reloadedAt = Date.now()
    if (!roomWindow.isDestroyed()) roomWindow.webContents.reload()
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
  try {
    const result = await core.request(method, params)
    if (method === 'project.delete' || method === 'project.update') teamHost.check(fields(params).project_id)
    if (method === 'bot.archive' || method === 'bot.update' || method === 'team.configure' || method === 'proposal.resolve')
      teamHost.check(fields(params).project_id, result as TeamSnapshot)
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

handleDesktop('shell:open-external', async (_event, value: unknown) => {
  if (typeof value !== 'string') throw new Error('Expected an HTTPS URL')
  const url = new URL(value)
  if (url.protocol !== 'https:') throw new Error('Only HTTPS URLs can be opened')
  await shell.openExternal(url.toString())
})

const fields = (value: unknown): Record<string, unknown> =>
  value != null && typeof value === 'object' ? (value as Record<string, unknown>) : {}

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

async function collectCodexPages(method: string, params: Record<string, unknown>): Promise<{ data: unknown[] }> {
  const data: unknown[] = []
  const cursors = new Set<string>()
  let cursor: string | null = null
  do {
    const result = fields(await codexHost.request(method, { ...params, cursor }))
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

  const skillsResult = calls[0].status === 'fulfilled' ? fields(calls[0].value) : {}
  const skills: CodexSkillSummary[] = list(skillsResult.data).flatMap((entryValue) =>
    list(fields(entryValue).skills).map((skillValue) => {
      const skill = fields(skillValue)
      return {
        name: typeof skill.name === 'string' ? skill.name : '',
        description: typeof skill.description === 'string' ? skill.description : '',
        path: typeof skill.path === 'string' ? skill.path : '',
        enabled: skill.enabled !== false,
        pluginId: typeof skill.pluginId === 'string' ? skill.pluginId : null,
      }
    }),
  )

  const mcpResult = calls[1].status === 'fulfilled' ? fields(calls[1].value) : {}
  const mcpServers: CodexMcpServerSummary[] = list(mcpResult.data).map((serverValue) => {
    const server = fields(serverValue)
    return {
      name: typeof server.name === 'string' ? server.name : '',
      pluginId: typeof server.pluginId === 'string' ? server.pluginId : null,
      status: typeof server.runtimeStatus === 'string' ? server.runtimeStatus : 'notStarted',
      toolCount: Object.keys(fields(server.tools)).length,
    }
  })
  const appsResult = calls[2].status === 'fulfilled' ? fields(calls[2].value) : {}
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

handleDesktop('theme:set', (_event, value: unknown) => {
  if (value !== 'system' && value !== 'light' && value !== 'dark') {
    throw new Error('Invalid theme preference')
  }
  nativeTheme.themeSource = value
})

let shuttingDown = false
// The microphone for calls and dictation, and the copy buttons. Nothing else.
const permissions = new Set(['media', 'clipboard-sanitized-write'])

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
      const stopped = core.dispose()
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
    // Chats and teams work without the shared browser.
    await browserHost.start().catch(error => record('main', 'browser host: ' + String(error)))
    session.defaultSession.setPermissionRequestHandler((contents, permission, allow, details) =>
      allow(contents === win?.webContents && appDocument(details.requestingUrl) && permissions.has(permission)))
    if (shuttingDown) return
    core.start()
    desktopShell = createDesktopShell(showWindow, showLogs)
    createWindow()
    powerMonitor.on('resume', () => core.retry())

    app.on('activate', showWindow)
  })
}

app.on('window-all-closed', () => {
  // Opting in normally hides the last window. Never leave an unreachable
  // service behind if the tray or Core has already been disposed.
  if (!shuttingDown && (!teamHost.state.background || !desktopShell)) app.quit()
})
