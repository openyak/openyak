# Changelog

This project follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## Unreleased

## [2.0.0-alpha.4](https://github.com/openyak/openyak/releases/tag/v2.0.0-alpha.4) — 2026-12-28

### Added

- Load earlier messages at the top of a long chat, and read the full history
  of a finished goal.
- Limit the tokens a goal may use under Settings. The limit is off by default.
- Choose **Show Logs** in the menu bar item when something goes wrong.
- A delivery lists the files it leaves out, such as private or dependency files.

### Changed

- Long projects stay fast. Older messages and finished runs are stored
  separately and loaded when you open them.
- Permission and question cards follow the app language.
- The Mac app contains one copy of Codex instead of two.
- The Mac app and disk image are signed with a Developer ID and notarized by Apple.

### Fixed

- Deliveries include build output and project dotfiles that were left out before.
- OpenYak restarts its local service after a crash and continues, and an error in
  one message no longer empties the window.
- Long command output no longer slows down the app.
- Spoken turns are saved when another line reaches the call transcript first, and
  when you hang up during a reply.
- Deleting a project also removes its working copies and deliveries.

## [2.0.0-alpha.3](https://github.com/openyak/openyak/releases/tag/v2.0.0-alpha.3) — 2026-12-18

### Added

- Ask Alex to start a call or book a meeting in the project's built-in
  calendar. Open an invitation from chat, change the time or join a call.
- Talk to one member or invite several. In a group call, address a member
  by name, ask for a round of answers or interrupt a reply. After the call,
  send draft minutes to another participant for a private review.
- Dictate a message with Codex Live, preview the transcript and edit it
  before sending. Voice features require Live access and use account quota.
- Preview supported Excel workbooks in the delivery viewer.

### Changed

- Follow replies as they stream. Press Enter to steer the current reply
  or Tab to queue a follow-up. Use Command-K to search members and goals.
- Updated chat, meeting, calendar, team and settings views for light and dark
  themes, including compact windows. Find the language switch in Settings.
- The Mac build bundles Codex CLI 0.178.0.

### Fixed

- Improved speaker handoffs and playback of the end of spoken replies.
- Keep a successfully retried message's earlier connection error collapsed.

## [2.0.0-alpha.2](https://github.com/openyak/openyak/releases/tag/v2.0.0-alpha.2) — 2026-12-14

### Changed

- Send your first message to Maya to create a project with Alex as secretary.
  You can still choose a local folder or configure a team manually.
- Review staffing and the first assignment separately in chat. You can leave
  the shared project brief unchanged when you approve the rest of a proposal.

### Added

- Sign in with ChatGPT from OpenYak and return to your first draft. Insert
  TXT, Markdown, CSV or TSV content into a message and edit it before sending.
- Ask the lead to change, pause, resume or cancel ongoing work. Review the
  proposed change before it takes effect.
- Ask Alex for a one-time reminder or review a message before forwarding it
  to Maya. Reminders appear in chat while OpenYak is running.

### Fixed

- Keep the first project and its opening message together across a retry.
  Short follow-ups can use the conversation to prepare an assignment.
- Keep temporary files for multiline shell writes inside the writable project
  copy on macOS. The app requires Apple silicon and macOS 13 or later.

## [2.0.0-alpha.1](https://github.com/openyak/openyak/releases/tag/v2.0.0-alpha.1) — 2026-12-13

### Changed

- New desktop profiles start in English. Switch to Simplified Chinese in
  OpenYak settings and reopen the app. Existing Bot names and project history
  stay in their original language.
- Name a project to start a conversation with its lead. New projects also
  get a secretary who flags decisions, interruptions and deliveries. OpenYak
  reopens the last project at its default contact.
- The [English](README.md) and [Chinese](README.zh-CN.md) guides follow one
  coffee shop project from the first brief through a revision, with updated
  [screenshots](docs/images/README.md), [banners and posters](brandkit/README.md).

### Added

- Approve the project brief, reporting lines and assignments in chat. The
  lead can delegate work and request an independent review. Preview or
  export delivered files from the same conversation.
- In projects created with just a name, follow-up work starts from the latest
  eligible delivery by default. Earlier versions stay available. Projects
  linked to a folder still start from that folder unless you choose a delivery.
- Ask the secretary to arrange recurring reports from the lead. Review and
  confirm the schedule in chat.
- The [macOS build](docs/packaging.md) for Apple silicon bundles Codex CLI
  as its only Bot runtime. This alpha is ad hoc signed and has not been
  notarized by Apple.

## 2.0.0-alpha.0 — Earlier development

### Changed

- Replaced the FastAPI, Next.js and Tauri stack with a Rust core and an
  Electron/React desktop app. The early task interface supported attachments,
  model and permission controls, and switching between Codex and Claude Code
  over the Agent Client Protocol.

### Fixed

- Restored task context when an agent session could not resume after a
  restart. Marked interrupted replies as cancelled at startup.

## v1 history

The [legacy/v1 branch](https://github.com/openyak/openyak/tree/legacy/v1)
preserves the original desktop app and its full changelog through
[v1.5.0](https://github.com/openyak/openyak/releases/tag/v1.5.0).
