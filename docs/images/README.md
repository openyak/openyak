# README product screenshots

## Morning restock

OpenYak starts in English by default. The [English README](../../README.md)
follows Corner Coffee, a fictional café that needs an offline milk order
calculator. The [Chinese README](../../README.zh-CN.md) follows the same
scenario at 巷口咖啡. Both sets show the actual Electron interface.

All three messages go to the project lead, Maya (林岚). She and the secretary,
Alex (程悦), are the two starting members. The owner approves adding Sam
(周航), the developer, and Riley (许宁), the independent reviewer.

| Scene | English | 简体中文 |
| --- | --- | --- |
| The lead proposes a team and a shared project brief. | [Team proposal](en/team-plan.png) | [团队调整](team-plan.png) |
| The developer and reviewer report to the lead. | [Reporting lines](en/team-tree.png) | [汇报关系](team-tree.png) |
| The lead recommends ordering three cases and shares the reviewed calculator. | [Delivery and progress](en/team-lead.png) | [交付与进展](team-lead.png) |
| The owner requests a copy for Harbor Coffee (晴川咖啡). Both versions stay available in the same chat. | [Both versions](en/team-revision.png) | [两次交付](team-revision.png) |

## Reproduce the screenshots

Run `npm ci` from the repository root after setting up the
[development tools](../../README.md#run-locally). Use a Mac with enough
screen space for the capture windows. Timestamps and pixel density vary by
machine.

For release images, [build the Apple silicon app](../packaging.md) with
`npm run package:mac`. The packaged commands launch the existing
`app/release/mac-arm64/OpenYak.app`. Rebuild it after changing the app.
The source commands run `npm run build` automatically.

| Language | Packaged app | From source | Output directory |
| --- | --- | --- | --- |
| English (default) | `npm run screenshots:mac` | `npm run screenshots` | `docs/images/en/` |
| Simplified Chinese | `npm run screenshots:mac -- --zh` | `npm run screenshots -- --zh` | `docs/images/` |

Each command replaces four PNGs in its output directory. To inspect both
sets before replacing checked-in files, pass separate temporary directories.

```bash
screens=$(mktemp -d)
npm run screenshots:mac -- "$screens/en"
npm run screenshots:mac -- --zh "$screens/zh"
```

### What the capture verifies

The [capture script](../../app/scripts/team-showcase.mjs) checks the app
path, process ID and isolated profile before creating the project. A
[local Codex app-server fixture](../../app/test/fixtures/team-showcase-cli.mjs)
supplies the conversation and calculator HTML. No Codex sign-in or live
model call is required. OpenYak handles delegation, read-only review and
separate workspaces for each delivery.

The script verifies that only the shop name changes between versions. In
both offline previews it checks that stock levels of 7, 22 and 21 bottles
produce orders of 3, 0 and 1 cases respectively. Clearing the stock field
must also clear the result. It copies the PNGs to the output directory only
after these checks pass and removes the temporary profile on exit.

## Earlier Bot workspace

`project-team.png` shows the production Bot workspace with fictional, isolated team
data from the GUI smoke test. A scripted local CLI supplies the responses. After
building, capture it with the following commands from the repository root.

```bash
screens=$(mktemp -d)
OPENYAK_TEAM_SCREENSHOTS="$screens" node app/scripts/team-gui-smoke.mjs
cp "$screens/progress-dark.png" docs/images/project-team.png
```

## Historical task interface

The next four screenshots document the previous UI. Its renderer is now built
only for isolated compatibility tests.

The four `*-dark.png` images are unmodified screenshots of the real OpenYak v2
Electron GUI at 1440 × 960 CSS pixels, captured on macOS in dark mode. They are not
AI-generated interfaces. All project data is fictional and isolated from personal
OpenYak data in a fresh temporary `OPENYAK_DATA_DIR`.

| File | What it demonstrates |
| --- | --- |
| `workbench-dark.png` | Real Codex-generated Markdown report beside the chat |
| `artifacts-dark.png` | Hand-authored HTML fixture rendered in the sandboxed file preview; persistent tabs |
| `providers-dark.png` | Actual runtime/model selector; availability varies by account |
| `browser-dark.png` | Codex operating the local demo page through the shared browser, then user takeover |

Reproduce from the repository root after `npm install` and `npm run build`:

```bash
node app/scripts/readme-screenshots.mjs
```

Requires local Codex authentication and Google Chrome. This is an opt-in live-agent
run that can consume provider usage. The script verifies its isolated data directory,
uses the real Dark appearance setting, serves the demo page on loopback, and only
accepts narrowly scoped demo operations. It does not copy credentials or personal
chats, alter screenshot pixels, or fabricate product DOM. Agent output may vary.

Fixtures live in `app/test/fixtures/readme/`: `brief.md` supplies fictional metrics,
and `dashboard.html` is hand-authored. The report is generated during the run.
These images demonstrate the Codex path, not complete Claude or desktop-control
acceptance. Inspect new captures before committing them.

Brand assets are separate: see the [brandkit](../../brandkit/README.md) for the
current Logo, Banner, style guide, tokens and generation provenance. The previous
`docs/images/banner-v2.png` path is now `brandkit/banners/readme-dark.png`.
