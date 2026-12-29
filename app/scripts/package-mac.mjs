// Build a self-contained Apple Silicon alpha. Workers, Codex and the Rust
// sidecar need real paths, so the resource tree stays unpacked.
//
// The default is an ad hoc signature that works on this Mac. To distribute,
// set OPENYAK_SIGN_IDENTITY to a Developer ID Application identity and pass
// --notarize, which sends the app and disk image to Apple through `asc`.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import console from 'node:console'
import { createHash } from 'node:crypto'
import { copyFileSync, cpSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { basename, join, relative } from 'node:path'
import process from 'node:process'
import { fileURLToPath, URL } from 'node:url'

assert(process.platform === 'darwin' && process.arch === 'arm64', 'Use an Apple Silicon Mac with native Node.')
const root = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '')
const json = path => JSON.parse(readFileSync(path, 'utf8'))
const { version, license } = json(join(root, 'package.json'))
assert.equal(version, json(join(root, 'app/package.json')).version)
const [, short, alpha] = /^(\d+\.\d+\.\d+)-alpha\.(\d+)$/.exec(version)
const name = 'OpenYak'
const identifier = 'com.openyak.desktop.alpha'
const prefix = name + '-' + version + '-mac-arm64'
const release = join(root, 'app/release')
const destination = join(release, 'mac-arm64')
mkdirSync(destination, { recursive: true })
const stage = mkdtempSync(join(release, '.pack-'))
const bundle = join(stage, name + '.app')
const contents = join(bundle, 'Contents')
const resources = join(contents, 'Resources')
const app = join(resources, 'app')
const electron = join(root, 'node_modules/electron/dist')
const run = (cmd, args, env = {}) => execFileSync(cmd, args, { cwd: root, stdio: 'inherit', env: { ...process.env, ...env } })

const identity = process.env.OPENYAK_SIGN_IDENTITY || '-'
const notarized = process.argv.includes('--notarize')
assert(!notarized || identity !== '-', 'Set OPENYAK_SIGN_IDENTITY to a Developer ID Application identity.')

function sign(path, entitled = false) {
  // Apple requires a trusted timestamp and the hardened runtime.
  const hardened = identity === '-' ? ['--timestamp=none'] : ['--timestamp', '--options', 'runtime']
  run('codesign', ['--force', '--sign', identity, ...hardened,
    ...(entitled ? ['--entitlements', join(root, 'app/scripts/entitlements.plist')] : []), path])
}

// Sign nested code before the code that contains it. The Codex files keep
// OpenAI's own signature: replacing it would drop their entitlements.
function signBundle() {
  const frameworks = join(contents, 'Frameworks')
  for (const file of readdirSync(frameworks).filter(f => f.endsWith('.framework'))) {
    const current = join(frameworks, file, 'Versions/A')
    for (const dir of ['Libraries', 'Helpers', 'Resources']) {
      if (!existsSync(join(current, dir))) continue
      for (const item of readdirSync(join(current, dir)))
        if (item === 'ShipIt' || (dir !== 'Resources' && !item.endsWith('.json'))) sign(join(current, dir, item))
    }
    sign(join(frameworks, file))
  }
  for (const file of readdirSync(frameworks).filter(f => f.endsWith('.app'))) sign(join(frameworks, file), true)
  sign(join(resources, 'openyak-core'))
  sign(bundle, true)
  run('codesign', ['--verify', '--deep', '--strict', bundle])
}

function notarize(file) {
  const out = execFileSync('asc', ['notarization', 'submit', '--file', file, '--wait', '--output', 'json'], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
  })
  console.log(out.trim())
  assert.match(out, /"status"\s*:\s*"Accepted"/, 'Apple did not accept ' + basename(file))
}

function staple(path) {
  run('xcrun', ['stapler', 'staple', path])
  run('xcrun', ['stapler', 'validate', path])
}

function compile() {
  const flags = ['--remap-path-prefix=' + homedir() + '=/build', '--remap-path-prefix=' + root + '=/openyak']
  run('cargo', ['build', '--locked', '--manifest-path', 'core/Cargo.toml', '--release', '--target-dir', 'core/target/mac-package'], {
    CARGO_ENCODED_RUSTFLAGS: flags.join('\x1f'), CARGO_PROFILE_RELEASE_STRIP: 'symbols',
  })
  run('npm', ['run', 'build', '-w', 'app', '--', '--outDir', join(stage, 'out')], { OPENYAK_MAC_RELEASE: '1' })
}

// Copy only runtime entry points and their installed, locked dependency trees.
// Preserve nested npm resolutions. Never traverse symlinks into a checkout.
function runtimeDependencies() {
  const lock = json(join(root, 'package-lock.json')).packages
  const visited = new Set()
  function include(parent, id, optional = false) {
    // Asking Node for the search paths of a built-in name like "events"
    // would yield null even if npm also installed the browser implementation.
    const paths = createRequire(join(parent, 'package.json')).resolve.paths('external')
    const dir = paths.map(path => join(path, id)).find(path => lock[relative(root, path)] && existsSync(join(path, 'package.json')))
    if (!dir && optional) return
    assert(dir, 'Missing runtime dependency ' + id + ' from ' + parent)
    if (visited.has(dir)) return
    visited.add(dir)
    const key = relative(root, dir)
    assert(key.startsWith('node_modules/') || key.startsWith('app/node_modules/'))
    // Keep the workspace's private dependencies one level closer to
    // out/main than hoisted ones. The ACP adapter can require an older
    // Codex than Live, including its own platform-specific executable.
    const target = join(app, key.replace(/^app\//, 'out/'))
    const metadata = lock[key]
    assert.equal(json(join(dir, 'package.json')).version, metadata.version, 'Run npm ci to restore ' + key)
    cpSync(dir, target, {
      recursive: true, force: false, errorOnExist: true,
      filter: (src) => !/^(node_modules|\.DS_Store|\.env.*|\.git|.*\.map)$/.test(basename(src)),
    })
    for (const dep of Object.keys(metadata.dependencies ?? {})) include(dir, dep)
    for (const dep of Object.keys(metadata.peerDependencies ?? {})) {
      if (!metadata.peerDependenciesMeta?.[dep]?.optional) include(dir, dep)
    }
    for (const dep of Object.keys(metadata.optionalDependencies ?? {})) {
      if (id !== '@openai/codex' || dep.endsWith('-darwin-arm64')) include(dir, dep, true)
    }
  }
  for (const id of ['@modelcontextprotocol/sdk', '@openai/codex',
    '@openai/codex-darwin-arm64', '@playwright/mcp', 'playwright', 'saxes', 'yauzl', 'zod']) include(join(root, 'app'), id)
  console.log('Included', visited.size, 'runtime packages.')
}

function brandBundle(dir, previous, next, id) {
  const plist = join(dir, 'Info.plist')
  renameSync(join(dir, 'MacOS', previous), join(dir, 'MacOS', next))
  for (const [key, value] of Object.entries({
    CFBundleDisplayName: next, CFBundleName: next, CFBundleExecutable: next,
    CFBundleIdentifier: id, CFBundleShortVersionString: short, CFBundleVersion: short.split('.').slice(0, 2).join('.') + '.' + alpha,
  })) run('plutil', ['-replace', key, '-string', value, plist])
}

function assemble() {
  run('ditto', ['--noextattr', '--noqtn', '--norsrc', join(electron, 'Electron.app'), bundle])
  brandBundle(contents, 'Electron', name, identifier)
  const frameworks = join(contents, 'Frameworks')
  for (const file of readdirSync(frameworks).filter(f => f.startsWith('Electron Helper') && f.endsWith('.app'))) {
    const oldName = basename(file, '.app')
    const newName = oldName.replace('Electron', name)
    const suffix = oldName.slice('Electron Helper'.length).replace(/\W/g, '').toLowerCase()
    brandBundle(join(frameworks, file, 'Contents'), oldName, newName, identifier + '.helper' + (suffix ? '.' + suffix : ''))
    renameSync(join(frameworks, file), join(frameworks, newName + '.app'))
  }
  const plist = join(contents, 'Info.plist')
  run('plutil', ['-remove', 'ElectronAsarIntegrity', plist])
  run('plutil', ['-replace', 'NSMicrophoneUsageDescription', '-string', 'Use the microphone to talk to project members during a call.', plist])
  rmSync(join(resources, 'default_app.asar'))
  rmSync(join(resources, 'electron.icns'))
  const icons = join(stage, 'OpenYak.iconset')
  mkdirSync(icons)
  for (const size of [16, 32, 128, 256, 512]) for (const scale of [1, 2]) {
    const px = String(size * scale)
    const file = 'icon_' + size + 'x' + size + (scale === 2 ? '@2x' : '') + '.png'
    execFileSync('sips', ['-z', px, px, join(root, 'brandkit/logos/app-icon-1024.png'), '--out', join(icons, file)])
  }
  run('iconutil', ['-c', 'icns', icons, '-o', join(resources, 'OpenYak.icns')])
  run('plutil', ['-replace', 'CFBundleIconFile', '-string', 'OpenYak.icns', plist])
  const licenses = join(resources, 'licenses')
  mkdirSync(licenses)
  copyFileSync(join(root, 'LICENSE'), join(licenses, 'OpenYak.txt'))
  copyFileSync(join(electron, 'LICENSE'), join(licenses, 'Electron.txt'))
  copyFileSync(join(electron, 'LICENSES.chromium.html'), join(licenses, 'LICENSES.chromium.html'))
  copyFileSync(join(root, 'core/target/mac-package/release/openyak-core'), join(resources, 'openyak-core'))
  for (const part of ['main', 'preload', 'renderer'])
    cpSync(join(stage, 'out', part), join(app, 'out', part), { recursive: true })
  writeFileSync(join(app, 'package.json'), JSON.stringify({
    name: 'openyak', productName: name, version, license, main: './out/main/index.js',
  }, null, 2) + '\n')
  runtimeDependencies()
  const liveCli = createRequire(join(app, 'out/main/index.js')).resolve('@openai/codex/bin/codex.js')
  const cliVersion = execFileSync(process.execPath, [liveCli, '--version'], { encoding: 'utf8' }).trim()
  assert.equal(cliVersion, 'codex-cli ' + json(join(root, 'app/package.json')).dependencies['@openai/codex'])
  console.log('Bundled Live client:', cliVersion)
  // Codex is copied as published. Its builder's own paths match on CI, where
  // both machines use the same account name.
  const scan = spawnSync('grep', ['-arlF', '--exclude-dir=codex-darwin-arm64', homedir() + '/', resources], {
    encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' },
  })
  assert.equal(scan.status, 1, 'Home directory found or scan failed: ' + (scan.stdout || scan.stderr))
  const privateFiles = execFileSync('find', [resources, '(', '-name', 'auth.json', '-o', '-name', '.env*',
    '-o', '-name', '*.sqlite*', '-o', '-name', 'session_token.json', '-o', '-name', '*.db', ')', '-print'])
  assert.equal(privateFiles.length, 0, 'Unexpected local data: ' + privateFiles.toString())
  signBundle()
}

async function archive() {
  const dmg = prefix + '.dmg'
  const zip = prefix + '.zip'
  const built = join(destination, 'OpenYak.app')
  const image = join(stage, 'image')
  const pack = () => run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', bundle, join(stage, zip)])
  pack()
  if (notarized) {
    notarize(join(stage, zip))
    // The archives must contain the ticket, so the app also opens offline.
    staple(bundle)
    rmSync(join(stage, zip))
    pack()
  }
  mkdirSync(image)
  run('ditto', ['--noextattr', '--noqtn', '--norsrc', bundle, join(image, 'OpenYak.app')])
  symlinkSync('/Applications', join(image, 'Applications'))
  run('hdiutil', ['create', '-volname', name + ' ' + version, '-srcfolder', image, '-format', 'UDZO', '-o', join(stage, dmg)])
  if (identity !== '-') run('codesign', ['--sign', identity, '--timestamp', join(stage, dmg)])
  if (notarized) {
    notarize(join(stage, dmg))
    staple(join(stage, dmg))
    run('spctl', ['--assess', '--type', 'execute', '--verbose=2', bundle])
    run('spctl', ['--assess', '--type', 'open', '--context', 'context:primary-signature', '--verbose=2', join(stage, dmg)])
  }
  run('hdiutil', ['verify', join(stage, dmg)])
  const sums = []
  for (const file of [dmg, zip]) {
    const hash = createHash('sha256')
    for await (const bytes of createReadStream(join(stage, file))) hash.update(bytes)
    sums.push(hash.digest('hex') + '  ' + file)
  }
  // Leave the last good build in place until both archives are complete.
  if (existsSync(built)) {
    const old = json(join(built, 'Contents/Resources/app/package.json'))
    assert.equal(old.name, 'openyak', 'Unexpected bundle in the build directory')
    renameSync(built, join(stage, 'previous.app'))
  }
  renameSync(bundle, built)
  for (const file of [dmg, zip]) renameSync(join(stage, file), join(release, file))
  console.log(notarized ? 'Notarized bundle:' : 'Signed bundle:', built)
  writeFileSync(join(release, 'SHA256SUMS'), sums.join('\n') + '\n')
  console.log(sums.join('\n'))
}

try {
  compile()
  assemble()
  if (process.argv.includes('--preview')) {
    const preview = join(mkdtempSync(join(release, 'team-live-')), 'OpenYak.app')
    renameSync(bundle, preview)
    console.log('Signed preview:', preview)
  } else await archive()
} finally {
  rmSync(stage, { recursive: true, force: true })
}
