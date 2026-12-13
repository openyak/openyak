// Create a versioned, self-contained press kit. Only finished, current assets
// go into this archive. Installer checksums are managed by package-mac.mjs.
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const { version } = JSON.parse(readFileSync(join(root, 'package.json')))
const release = join(root, 'app/release')
mkdirSync(release, { recursive: true })
const tmp = mkdtempSync(join(release, '.press-'))
const title = 'OpenYak-' + version + '-Press-Kit'
const kit = join(tmp, title)
function include(src, dest) {
  const file = join(kit, dest)
  mkdirSync(dirname(file), { recursive: true })
  copyFileSync(join(root, src), file)
}

try {
  include('brandkit/logos/app-icon-1024.png', 'OpenYak.png')
  include('brandkit/art/formation.png', 'Formation.png')
  include('LICENSE', 'LICENSE')
  for (const lang of ['en', 'zh-CN']) {
    for (const [src, label] of [['banners', 'Banner'], ['social', 'Social'], ['posters', 'Poster']]) {
      include('brandkit/' + src + '/team-' + lang + '.png', lang + '/' + label + '.png')
    }
    for (const scene of ['plan', 'tree', 'lead', 'revision']) {
      const shot = 'team-' + scene + '.png'
      include('docs/images/' + (lang === 'en' ? 'en/' : '') + shot, lang + '/Screenshots/' + shot)
    }
  }
  writeFileSync(join(kit, 'README.txt'), `OpenYak ${version}
One chat. A whole team.

OpenYak is a desktop app for managing a team of AI Bots. Talk to your
project lead, approve the plan and get a reviewed result in the same chat.

Use en/ for the default English experience. Each language folder contains
a 2400 × 800 banner, a 1280 × 640 social preview, a 1600 × 2000 poster
and four desktop screenshots in order of use (plan, tree, lead, revision).

The app runs locally on Apple silicon with Codex CLI. This is a pre-release
build. The examples show fictional cafés with scripted replies. OpenYak
handled the team workflow and version history. Paper plane artwork was made
with image_gen. The original YAK mark and app screenshots were supplied
separately. Preserve the mark and the app's displayed text.

https://github.com/openyak/openyak
`)
  const filename = title + '.zip'
  execFileSync('/usr/bin/zip', ['-Xqr', filename, title], { cwd: tmp })
  execFileSync('/usr/bin/unzip', ['-tq', join(tmp, filename)])
  renameSync(join(tmp, filename), join(release, filename))
  console.log(join(release, filename))
} finally {
  rmSync(tmp, {recursive: true, force: true})
}
