# OpenYak Context

The desktop opens a Project and its Team. Users talk to a Bot and can assign
Goals. Tasks and provider sessions are internal. The old Project → Task → Chat
interface is available only to isolated compatibility tests.

**Project**: A named local source directory, selected by the user or managed by OpenYak.
A Project owns its Team and Goals. Older Projects may also contain legacy Tasks.

**Team**: The Project's reporting structure, assignments and shared settings.

**Bot**: A persistent member of a Team. A Bot has a role, an optional manager, a
configured runtime and optional notes. Several Bots may use the same Agent.

**Goal**: An explicit assignment to a Bot. Its owner reports the outcome. Core
tracks delegated work, decisions, reviews and the goal's working copy.

**Attempt**: One internal execution for a Bot, backed by a single-use Task.
The user can work with Bots without selecting an Attempt or Agent session.

**Task**: A bounded piece of work inside a Project. Owns exactly one Chat. _Avoid_:
session, thread, ticket.

**Chat**: The canonical, agent-neutral transcript of a Task, stored by core. _Avoid_:
conversation, session, thread.

**Message**: One turn in a Chat, authored by user or assistant, made of Parts. An
assistant Message records which Agent produced it. _Avoid_: turn, post.

**Part**: Atomic content unit in a Message — text, thought, tool call, error.
_Avoid_: block, chunk.

**Agent**: An external agent runtime that serves a Chat (`claude`, `codex`). Chosen per
Message. _Avoid_: model, provider, assistant, bot.

**Agent session**: The provider session Core holds for one (Task, Agent, transport)
pair. Native and ACP session IDs/cursors are isolated. Internal.
_Avoid_: exposing this in UI copy.

**Handoff**: The block of missed Chat turns core prepends when a Message goes to an Agent
that has not seen them. _Avoid_: summary, context transfer.

**Core**: The `openyak-core` Rust process: transcript store + runtime host (native
workers and ACP compatibility). _Avoid_:
backend, server, daemon.

**App**: The Electron + React shell. _Avoid_: frontend, client, UI layer.
