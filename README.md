<p align="center">
  <a href="https://open-yak.com/media/team.mp4"><img src="docs/images/en/openyak-demo.gif" width="100%" alt="A café owner wants to waste less milk without running out. Maya builds an order calculator, Sam checks the math, Priya tests it and Alex briefs the owner. With ten bottles left, order two cases." /></a>
</p>

<p align="center">
  <a href="https://github.com/openyak/openyak/releases/download/v2.0.0-alpha.3/OpenYak-2.0.0-alpha.3-mac-arm64.dmg">Download for Mac</a> · <a href="https://open-yak.com/media/team.mp4">Watch the demo (32s)</a> · <a href="#run-locally">Run locally</a> · <a href="docs/packaging.md">Build for macOS</a> · <a href="docs/packaging.md#sign-in-and-choose-a-language">Sign in</a> · <a href="CHANGELOG.md">Changelog</a> · <a href="README.zh-CN.md">简体中文</a>
</p>

**OpenYak is a desktop app for managing a team of AI Bots.** Tell Maya, your project lead, what you need. She proposes a team, delegates work and brings the result back for you to try. Alex, your secretary, keeps track of progress and flags decisions that need your attention.

<p align="center"><sub>v2.0.0-alpha.3 · Apple silicon · macOS 13+ · Codex CLI · English by default · <a href="LICENSE">Apache-2.0</a></sub></p>

## Meet with your team

Ask Alex, “Book a team meeting tomorrow at 9.” Open the invitation in the project's **Calendar** or use the phone button in a conversation for a quick call. Ask a member by name, let others respond, then have a participant review the minutes privately. Keep OpenYak running to receive scheduled calls.

In chat, press **Enter** to steer an ongoing reply or **Tab** to queue a follow-up. To dictate, click the microphone or press **⌘⇧D**. Click the waveform to preview the transcript. Voice is in preview and sends audio to Codex Live. It requires Live access, a network connection and microphone permission, and uses account quota.

## One coffee shop, three messages, two deliveries

In a fresh workspace, send your first message to Maya. OpenYak creates a project and adds Alex, your secretary. If prompted, sign in through your browser and send the saved message. Review the plan and approve work in the same conversation.

### 1. Describe the problem

> I want to waste less milk without running out. Can you help?

In the example below, Maya asks how much milk you use and suggests an offline calculator. She proposes bringing in Sam to check the math and Riley to review the calculator independently. Ask her to adjust the plan or select **Approve changes** to save the team and project brief together. Open **Team** to see who reports to whom.

![Alex and Maya report to the owner. Sam and Riley report to Maya.](docs/images/en/team-tree.png)

<details>
<summary>See the proposed roles and project brief</summary>

![Maya's proposal before the owner approves the two new roles](docs/images/en/team-plan.png)

</details>

### 2. Give the team a test case

> We need 18 bottles plus 4 spare. We have 7. How many cases of 6?

Check the lead and reviewer, then click **Start work**. The shop needs 15 more bottles, so the answer is **3 cases**. Maya delivers an offline calculator in chat. Choose **Preview** to try a different stock level or **Export** to save the file for the morning shift.

![Maya delivers a milk order calculator in chat. Riley has approved it independently and both work items are complete.](docs/images/en/team-lead.png)

### 3. Ask for the next version

> Make a copy for Harbor Coffee. Change only the shop name and keep the original.

Reopening OpenYak brings you back to your last project and its default contact. Projects started in chat or created with just a name pick up from the latest eligible file delivery. Each version stays available. Choose **Continue from this version** to branch from an earlier one. Projects linked to a local folder start from that folder by default.

<details>
<summary>See both reviewed versions in the same conversation</summary>

![Separate Corner Coffee and Harbor Coffee deliveries with review notes, previews and exports](docs/images/en/team-revision.png)

</details>

The [demo](brandkit/README.md#product-film) combines app footage with illustrated conversations. Priya reviews the calculator and Alex briefs the owner. The screenshots above come from a separate run with Riley. A local script supplies the replies and sample HTML for those screenshots. OpenYak handles delegation, review and versioning. [Reproduce the screenshots](docs/images/README.md).

## Stay on top of the work

- **Ask what needs attention.** Try “What hasn't been tested?” or open **Decisions** for pending questions. Asking for a status update leaves the assignment in place.
- **Set up reports in chat.** Ask Alex to have Maya report every Monday at 9 a.m. Once you confirm the schedule, reports appear in Maya's chat and use model quota. The initial greeting and local status alerts use no model calls.
- **Know what gets shared.** Bots work in separate copies. OpenYak leaves the source folder intact. Everyone on the project can read its confirmed brief, so keep secrets out of it. Conversations are stored locally. Inference can send data to the model provider.

## Run locally

[Download OpenYak for Apple silicon · macOS 13 or later](https://github.com/openyak/openyak/releases/download/v2.0.0-alpha.3/OpenYak-2.0.0-alpha.3-mac-arm64.dmg) or [get the ZIP and SHA-256 checksums](https://github.com/openyak/openyak/releases/tag/v2.0.0-alpha.3). Open the DMG and drag OpenYak to Applications. This alpha is ad hoc signed and has not been notarized by Apple. macOS may block the downloaded app. You can also [build it locally](docs/packaging.md).

The app bundles Codex CLI, uses your [local sign-in](docs/packaging.md#sign-in-and-choose-a-language) and keeps projects separate from the development build.

For development, use Node 26, Rust 1.90 or newer and a [Codex](https://github.com/openai/codex) sign-in. Run `mise install` in the checkout to use the pinned toolchains.

```bash
git clone https://github.com/openyak/openyak.git
cd openyak
npm ci
npm run dev
```

This builds the Rust core and launches Electron. For a fresh OpenYak profile, use `OPENYAK_DATA_DIR="$(mktemp -d)" npm run dev`. This still uses your local Codex configuration.

New profiles start in English. Open **Settings → Language** and select **简体中文** to switch to Chinese. The interface updates immediately. Existing project content stays in its original language.

## Development

The [desktop app](app/) uses Electron and React. The [core](core/) manages projects, teams and deliveries with Rust and SQLite. Run `npm run check` for tests, type checks and lint. To report a problem, include what you asked the team to do and what happened. See [Contributing](CONTRIBUTING.md).

[Architecture](docs/architecture.md) · [App/Core protocol](docs/core-protocol.md) · [Native runtime](docs/native-agent-runtime.md) · [Brand assets and posters](brandkit/README.md)

For v1, see the [legacy/v1 branch](https://github.com/openyak/openyak/tree/legacy/v1) and [v1.5.0 source](https://github.com/openyak/openyak/tree/v1.5.0).
