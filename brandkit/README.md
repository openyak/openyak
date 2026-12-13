# OpenYak brand kit

![OpenYak. One chat. A whole team.](banners/team-en.png)

**One chat. A whole team.** OpenYak is a desktop app for managing a team of AI Bots. Give your project lead a goal, agree on a plan and review the team's work in the same conversation.

Use the English assets by default. The Simplified Chinese set has its own UI captures, sample project, names and copy.

| Asset | English | 简体中文 | Size |
| --- | --- | --- | --- |
| Product film | [MP4](video/OpenYak-Demo.mp4) | — | 1920 × 1080 |
| Animated README cover | [GIF](../docs/images/en/openyak-demo.gif) | — | 1120 × 630 |
| Static banner | [PNG](banners/team-en.png) | [PNG](banners/team-zh-CN.png) | 2400 × 800 |
| Launch poster | [PNG](posters/team-en.png) | [PNG](posters/team-zh-CN.png) | 1600 × 2000 |
| Social preview | [PNG](social/team-en.png) | [PNG](social/team-zh-CN.png) | 1280 × 640 |
| Team proposal | [PNG](../docs/images/en/team-plan.png) | [PNG](../docs/images/team-plan.png) | 2400 × 1840 |
| Reporting lines | [PNG](../docs/images/en/team-tree.png) | [PNG](../docs/images/team-tree.png) | 2620 × 1320 |
| Delivery | [PNG](../docs/images/en/team-lead.png) | [PNG](../docs/images/team-lead.png) | 2880 × 1848 |
| Second version | [PNG](../docs/images/en/team-revision.png) | [PNG](../docs/images/team-revision.png) | 2360 × 2140 |

The poster and still screenshots use a separate run with scripted replies and sample HTML. The [capture script](../docs/images/README.md) exercises project creation, team approval, delegation, review, delivery and both previews.

## Product film

The 22-second [film](video/OpenYak-Demo.mp4) and [silent loop](../docs/images/en/openyak-demo.gif) follow a team working on one project in the packaged English app. The MP4 uses an original piano score with no narration.

Corner Coffee asks Maya for a milk order calculator. Maya builds it and asks Sam to check the math. Priya independently reviews six examples. Back in Maya’s chat, the owner opens the calculator and increases stock from 7 to 10 bottles. The order drops from 3 cases to 2.

The film combines desktop recordings with an illustrated sequence. We retyped the original request in light mode and recorded the actual review card and interactive preview. The portraits and short dialogue dramatize the team's work from the Codex CLI run. The edit condenses the exchanges and skips waiting time.

During the run, Priya asked for an offline browser test. The owner tested the file in Chrome and added the results to the goal. Priya checked the file and reviewed that evidence before approving the calculator.

## Visual identity

- Use **OpenYak** in text. Use the original [YAK mark](logos/app-icon-1024.png) as supplied, including the black edges and white sticker contour. Preserve its proportions. Keep clear space around the letters.
- The [1×](logos/tray-template.png) and [2×](logos/tray-template@2x.png) monochrome menu bar images follow the system theme. Keep them synchronized with the [desktop assets](../app/src/main/assets/README.md).
- On black, set the name in heavy forward-leaning type, with cream yellow for emphasis. The [paper planes](art/formation.png) echo the three colors of the mark. Leave the background flat and the headline clear. Keep the UI type upright.
- Use the English line **One chat. A whole team.** or the Chinese line **和负责人对话，让团队交付。** Use the [layout source](render.mjs) for changes to typography, dimensions and version. For artwork provenance see the [generation notes](banners/PROVENANCE.md).

| Color | Value | Use |
| --- | --- | --- |
| Cream yellow | `#FFEDA3` | Y and highlighted text |
| White | `#FFFFFF` | A, sticker border and headings |
| Teal blue | `#0177AA` | K and blue plane |
| Black | `#000000` | Background and outlines |
| Charcoal | `#212121` | Subtle detail |

[Brand tokens](tokens.json) describe design targets. The app keeps its own [theme styles](../app/src/renderer/src/styles.css). Its light theme uses a white canvas, a `#F7F7F8` sidebar, `#F2F3F5` message surfaces and `#18181B` text. Keep the colorful accents out of long reading surfaces.

## Rebuild the kit

Use the repository's Node toolchain, installed npm dependencies and Google Chrome on macOS. The renderer uses a new headless Chrome context, local images and system fonts. Font rendering can vary across machines.

```sh
# Optional after UI changes, with a fresh macOS build
npm run screenshots:mac
npm run screenshots:mac -- --zh

# Export both sets of graphics
npm run brand

# Render and archive the press kit under app/release
npm run press
```

The app icon and menu bar artwork come from v1 commit `8ecb61f80c351402182340be3790dd03fb016f2a`. The [previous banner](banners/readme-dark.png) and [legacy artwork](legacy/) are historical references. This kit does not grant additional rights to third-party fonts or marks.
