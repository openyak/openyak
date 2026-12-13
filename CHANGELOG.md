# Changelog

This project follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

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
