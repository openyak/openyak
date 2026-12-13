import { t } from './locale.ts'
import { randomUUID } from 'node:crypto'
import { BrowserWindow, session } from 'electron'
import type { loadGoalPreview } from './goal-file'

type Preview = Awaited<ReturnType<typeof loadGoalPreview>>
const scheme = 'openyak-delivery'
const pages = new Map<string, Preview>()
let isolated: Electron.Session | undefined

export function goalPreviewScheme(): Electron.CustomScheme {
  return { scheme, privileges: { standard: true } }
}

// A separate in-memory session never sees cookies, the host preload, or the
// shared project/artifact protocols. Only a single verified document per window
// is available, with no filesystem access or relative network resources.
function previewSession() {
  if (isolated) return isolated
  const sandbox = session.fromPartition('openyak-goal-previews', { cache: false })
  sandbox.setPermissionRequestHandler((_contents, _permission, reply) => reply(false))
  sandbox.setPermissionCheckHandler(() => false)
  sandbox.setDevicePermissionHandler(() => false)
  sandbox.on('will-download', event => event.preventDefault())
  sandbox.webRequest.onBeforeRequest((request, reply) => {
    reply({ cancel: request.resourceType !== 'mainFrame' || !pages.has(request.url) })
  })
  sandbox.protocol.handle(scheme, request => {
    const page = pages.get(request.url)
    if (!page || request.method !== 'GET') return new Response(null, { status: 404 })
    return new Response(new Uint8Array(page.bytes), {
      headers: {
        'Content-Type': page.type,
        'Content-Security-Policy': [
          'sandbox allow-scripts', "default-src 'none'", "script-src 'unsafe-inline'",
          "style-src 'unsafe-inline'", 'img-src data:', 'font-src data:', "connect-src 'none'",
          "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'",
        ].join('; '),
        'X-Content-Type-Options': 'nosniff',
        'X-DNS-Prefetch-Control': 'off',
        'Cache-Control': 'no-store',
      },
    })
  })
  isolated = sandbox
  return sandbox
}

export async function showGoalPreview(parent: BrowserWindow, page: Preview) {
  const url = scheme + '://' + randomUUID() + '/'
  const preview = new BrowserWindow({
    width: 1024,
    height: 760,
    parent,
    title: page.name + t(' · Offline preview', ' · 离线预览'),
    autoHideMenuBar: true,
    webPreferences: {
      session: previewSession(),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      devTools: false,
      disableDialogs: true,
      navigateOnDragDrop: false,
      spellcheck: false,
    },
  })
  const contents = preview.webContents
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
  contents.on('will-frame-navigate', event => event.preventDefault())
  contents.on('will-prevent-unload', event => event.preventDefault())
  preview.on('page-title-updated', event => event.preventDefault())
  preview.once('closed', () => { pages.delete(url) })
  pages.set(url, page)
  try {
    await preview.loadURL(url)
  } catch {
    if (preview.isDestroyed()) return
    preview.destroy()
    throw new Error(t('Could not open the preview. Try exporting the file.', '无法打开文件预览，请尝试导出。'))
  }
}
