import { contextBridge, ipcRenderer } from 'electron'
import type {
  CoreState,
  ElicitationRequest,
  ElicitationResponse,
  Notification,
  OpenYakApi,
  PermissionRequest,
  PermissionResponse,
} from '../shared/protocol'

// BrowserWindow arguments survive a renderer reload. Keep only this window's
// confirmed choice until it closes, then use the main process preference again.
const languageKey = 'openyak.window.language'
function initialLanguage() {
  try {
    const cached = window.sessionStorage.getItem(languageKey)
    if (cached === 'en' || cached === 'zh-CN') return cached
  } catch {
    // Storage may be unavailable in a restricted document.
  }
  return process.argv.includes('--openyak-language=zh-CN') ? 'zh-CN' : 'en'
}

const api: OpenYakApi = {
  language: initialLanguage(),
  async saveLanguage(choice) {
    await ipcRenderer.invoke('settings:language', choice)
    try { window.sessionStorage.setItem(languageKey, choice) } catch { /* saved by main */ }
  },
  startLive: (id, sdp, room) => ipcRenderer.invoke('codex-live:start', id, sdp, room),
  stopLive: id => ipcRenderer.send('codex-live:stop', id),
  readLive: (id, text) => ipcRenderer.invoke('codex-live:read', id, text),
  promptLive: (id, text) => ipcRenderer.invoke('codex-live:prompt', id, text),
  onLive(cb) {
    const listener = (_event: Electron.IpcRendererEvent, event: import('../shared/team').LiveEvent) => cb(event)
    ipcRenderer.on('codex-live:event', listener)
    return () => ipcRenderer.off('codex-live:event', listener)
  },
  teamHost: () => ipcRenderer.invoke('team:host'),
  setTeamHost: patch => ipcRenderer.invoke('team:set-host', patch),
  showGoalWorkspace: (projectId, goalId) => ipcRenderer.invoke('team:workspace', projectId, goalId),
  previewGoalFile: (projectId, goalId, file) => ipcRenderer.invoke('team:preview', projectId, goalId, file),
  exportGoalFile: (projectId, goalId, file) => ipcRenderer.invoke('team:export', projectId, goalId, file),
  browserList: () => ipcRenderer.invoke('browser:list'),
  browserCreate: taskId => ipcRenderer.invoke('browser:create', taskId),
  browserCommand: (taskId, command) => ipcRenderer.invoke('browser:command', taskId, command),
  onBrowserState(cb) {
    const listener = (_event: Electron.IpcRendererEvent, state: import('../shared/browser').BrowserState) => cb(state)
    ipcRenderer.on('browser:state', listener)
    return () => ipcRenderer.off('browser:state', listener)
  },
  onBrowserFrame(cb) {
    const listener = (_event: Electron.IpcRendererEvent, frame: import('../shared/browser').BrowserFrame) => cb(frame)
    ipcRenderer.on('browser:frame', listener)
    return () => ipcRenderer.off('browser:frame', listener)
  },
  request<T>(method: string, params: unknown = {}): Promise<T> {
    return ipcRenderer.invoke('core:request', method, params) as Promise<T>
  },

  onNotification(cb) {
    const listener = (_e: Electron.IpcRendererEvent, n: Notification) => cb(n)
    ipcRenderer.on('core:notification', listener)
    return () => ipcRenderer.off('core:notification', listener)
  },

  onPermissionRequest(cb) {
    const listener = (
      _e: Electron.IpcRendererEvent,
      msg: { key: string; params: PermissionRequest },
    ) => {
      void cb(msg.params)
        .then((res: PermissionResponse | null) => res ?? { option_id: null })
        .catch(() => ({ option_id: null }))
        .then((result) => ipcRenderer.send('core:permission-response', { key: msg.key, result }))
    }
    ipcRenderer.on('core:permission-request', listener)
    ipcRenderer.send('core:requests-ready', 'permission')
    return () => ipcRenderer.off('core:permission-request', listener)
  },

  onElicitationRequest(cb) {
    const listener = (
      _e: Electron.IpcRendererEvent,
      msg: { key: string; params: ElicitationRequest },
    ) => {
      void cb(msg.params)
        .then((res: ElicitationResponse | null) => res ?? { action: 'cancel' })
        .catch(() => ({ action: 'cancel' as const }))
        .then((result) => ipcRenderer.send('core:elicitation-response', { key: msg.key, result }))
    }
    ipcRenderer.on('core:elicitation-request', listener)
    ipcRenderer.send('core:requests-ready', 'elicitation')
    return () => ipcRenderer.off('core:elicitation-request', listener)
  },

  coreState: () => ipcRenderer.invoke('core:state'),
  onCoreState(cb) {
    const listener = (_e: Electron.IpcRendererEvent, state: CoreState) => cb(state)
    ipcRenderer.on('core:state', listener)
    return () => ipcRenderer.off('core:state', listener)
  },
  restartCore: () => ipcRenderer.invoke('core:restart'),
  showLogs: () => ipcRenderer.invoke('app:logs'),
  reportError: text => ipcRenderer.invoke('app:report-error', text),

  pickDirectory(): Promise<string | null> {
    return ipcRenderer.invoke('dialog:pick-directory') as Promise<string | null>
  },

  saveDiagram(svg: string): Promise<boolean> {
    return ipcRenderer.invoke('diagram:save', svg) as Promise<boolean>
  },

  openExternal(url: string): Promise<void> {
    return ipcRenderer.invoke('shell:open-external', url) as Promise<void>
  },

  codexConnected() {
    return ipcRenderer.invoke('codex:connected')
  },

  connectCodex() {
    return ipcRenderer.invoke('codex:connect')
  },

  codexCapabilities(projectPath = null) {
    return ipcRenderer.invoke('codex:capabilities', projectPath)
  },

  setCodexSkillEnabled(path, enabled) {
    return ipcRenderer.invoke('codex:skill-enabled', path, enabled) as Promise<boolean>
  },

  setTheme(theme): Promise<void> {
    return ipcRenderer.invoke('theme:set', theme) as Promise<void>
  },

}

contextBridge.exposeInMainWorld('openyak', api)
