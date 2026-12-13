// Keep task-scoped rendering tests independent of the Bot-only desktop UI.
// Run the built main and preload unmodified, including the trusted IPC checks.
// The old renderer is built only for this test and never into the shipped app.
import { cp, mkdtemp } from 'node:fs/promises'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import react from '@vitejs/plugin-react'
import { build } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))

export async function launchLegacyFixture(electron, options) {
  if (!options.env.OPENYAK_DATA_DIR || !options.env.OPENYAK_CORE_BIN)
    throw new Error('Legacy tests require isolated user data and a Core binary')
  const directory = await mkdtemp(join(root, 'out', 'legacy-gui-'))
  const cleanup = () => rmSync(directory, { recursive: true, force: true })
  try {
    for (const part of ['main', 'preload'])
      await cp(join(root, 'out', part), join(directory, part), { recursive: true })
    await build({
      configFile: false,
      root: join(root, 'src/renderer'),
      base: './',
      plugins: [react()],
      logLevel: 'error',
      resolve: { alias: [{ find: /^\.\/App$/, replacement: join(root, 'test/fixtures/LegacyChat.tsx') }] },
      build: { outDir: join(directory, 'renderer'), minify: false },
    })
    const app = await electron.launch({ ...options, args: [join(directory, 'main/index.js')] })
    app.once('close', cleanup)
    return app
  } catch (error) {
    cleanup()
    throw error
  }
}
