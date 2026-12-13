// Layout source for print and web. All illustrations and screenshots are local
// files. The composition has selectable, editable type before PNG export.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const base = dirname(fileURLToPath(import.meta.url))
const json = name => JSON.parse(readFileSync(resolve(base, name), 'utf8'))
const { version } = json('../package.json')
const { banner, colors, tagline, taglineZh } = json('tokens.json')
const png = path => 'data:image/png;base64,' + readFileSync(resolve(base, path)).toString('base64')
const sticker = png('logos/app-icon-1024.png')
const art = png('art/formation.png')

const styles = `
  * { box-sizing:border-box }
  body { margin:0; color:${colors.white}; background:${colors.black}; overflow:hidden;
    font-family:"Helvetica Neue","PingFang SC",Arial,sans-serif; white-space:nowrap; }
  img { display:block; height:auto }
  .brand { position:absolute; display:flex; align-items:center; gap:.18em; line-height:1 }
  .logo { width:1.53em; height:.82em; position:relative; overflow:hidden }
  .logo img { width:2.36em; position:absolute; left:-.415em; top:-.77em }
  .word { font:900 1em/1 "Arial Black","Helvetica Neue",sans-serif; letter-spacing:-.069em;
    transform:skewX(-10deg); padding-right:.08em; }
  b { color:${colors.creamYellow}; font-weight:inherit }
  .art { position:absolute }
  .banner .brand { left:117px; top:213px; font-size:188px }
  .banner .art { width:1024px; right:71px; top:55px }
  .tag { position:absolute; font-weight:700; font-size:95px; letter-spacing:-.041em;
    left:122px; top:464px; transform:skewX(-8deg) }
  .zh .tag { font-size:78px; letter-spacing:.005em; transform:none }
  .poster .brand { left:85px; top:85px; font-size:68px }
  .poster .art { width:660px; top:225px; right:55px }
  .meta { position:absolute; right:82px; top:102px; font-size:32px; font-weight:500; color:#c3c3c3 }
  .headline { position:absolute; left:78px; top:320px; font-size:113px; letter-spacing:-.064em;
    font-weight:800; line-height:1.03; }
  .zh .headline { font-size:112px; line-height:1.23; top:290px; letter-spacing:-.045em }
  .detail { position:absolute; left:85px; top:668px; font-size:43px; font-weight:500; letter-spacing:-.018em }
  .zh .detail { font-size:41px; letter-spacing:.01em }
  .screen { position:absolute; left:80px; top:803px; width:1440px; border-radius:22px;
    outline:2px solid #444; outline-offset:-1px }
  footer { display:flex; align-items:center; justify-content:space-between; position:absolute;
    left:82px; right:82px; bottom:82px; font-size:36px; font-weight:500; letter-spacing:-.018em }
  footer span { color:#c3c3c3; font-size:32px }
  .social .brand { left:66px; top:60px; font-size:64px }
  .social .art { width:614px; top:98px; right:42px }
  .social .headline { left:61px; top:225px; font-size:88px; line-height:1.04 }
  .social.zh .headline { font-size:77px; line-height:1.25 }
  .social .detail { top:530px; left:67px; font-size:28px; color:#d4d4d4 }
`
const brand = `<div class="brand"><div class="logo"><img src="${sticker}"></div><div class="word">OpenYak</div></div>
  <img class="art" src="${art}">`
const browser = await chromium.launch({ channel: 'chrome' })
async function render(kind, locale, width, height, body) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 })
  const asset = resolve(base, kind === 'social' ? 'social' : kind + 's', 'team-' + locale + '.png')
  mkdirSync(dirname(asset), { recursive:true })
  try {
    await page.setContent(`<!doctype html><html lang="${locale}"><meta charset="utf-8"><style>${styles}</style>
      <body class="${kind} ${locale === 'en' ? 'en' : 'zh'}">${brand}${body}</body></html>`)
    await page.evaluate(async () => {
      await document.fonts.ready
      await Promise.all([...document.images].map(i => i.decode()))
      for (const child of document.body.children) {
        const { left, top, bottom, right } = child.getBoundingClientRect()
        if (left < 0 || top < 0 || bottom > innerHeight || right > innerWidth) throw Error(child.className + ' out of frame')
      }
    })
    await page.screenshot({path:asset})
    if (kind === 'social') assert(statSync(asset).size < 1024 * 1024)
    console.log(kind, locale, width + ' × ' + height, asset)
  } finally {
    await page.close()
  }
}

try {
  for (const locale of ['en', 'zh-CN']) {
    const zh = locale === 'zh-CN'
    const capture = png(zh ? '../docs/images/team-lead.png' : '../docs/images/en/team-lead.png')
    const [a,b] = zh ? taglineZh.split('，') : tagline.split('. ')
    await render('banner', locale, banner.currentWidth, banner.currentHeight,
      `<div class="tag"><b>${a}${zh ? '，' : '. '}</b>${b}</div>`)
    await render('social', locale, 1280, 640,
      `<div class="headline">${a}${zh ? '，' : '.'}<br><b>${b}</b></div>
       <div class="detail">${zh ? '在桌面上管理你的 Bot 团队' : 'A team of Bots on your desktop'} &nbsp;·&nbsp; Codex CLI</div>`)
    await render('poster', locale, 1600, 2000,
      `<div class="meta">v${version}</div>
       <div class="headline">${zh ? '你和负责人聊，<br><b>团队一起交付。</b>' : 'Talk to your lead.<br><b>Ship as a team.</b>'}</div>
       <div class="detail">${zh ? '从组队、分工到验收和下一版，都在同一个对话里。' : 'From the first brief to the next version, all in one conversation.'}</div>
       <img class="screen" src="${capture}">
       <footer>github.com/openyak/openyak<span>macOS &nbsp;·&nbsp; Apple Silicon &nbsp;·&nbsp; Codex CLI</span></footer>`)
  }
} finally {
  await browser.close()
}
