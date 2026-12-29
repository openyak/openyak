# Core protocol (app ⇄ core)

## Project team operations

The [shared TypeScript contract](../app/src/shared/team.ts) lists fields and RPC
methods. Use `project.managed` for a directory supplied by OpenYak. A
`team.snapshot` includes a monotonically increasing project sequence. Each
successful mutation returns the updated snapshot. Refresh on `team.changed` and
discard older sequences. Reuse the same client ID to retry an identical
`dialog.send` or `goal.create` request. `team.portfolio` provides the project list
and pending decision counts. `team.diagnostics` requires the owning project ID.

The snapshot holds the recent part of each chat. `archived` counts the older
messages per Bot. `team.history {project_id, bot_id, before?}` returns
`{messages, proposals, before}`, oldest first. Pass `before` back for the next page
until it is null. When a goal has `history_archived`, read its runs and events with
`team.goal_history {project_id, goal_id}`.

After changing a field or a status, run
`UPDATE_CONTRACT=1 cargo test --manifest-path core/Cargo.toml contract` and the App
tests. They compare Core with the TypeScript contract.

On first entry, the desktop calls `team.bootstrap` with `project_id` unless the
owner chose manual setup. An enabled project with Codex and no past or present
members receives two Bots and one local greeting. Repeating the call returns
the same state without advancing the sequence. The immutable `system_role` of
each default Bot identifies the lead (`lead`, the initial contact) and the
secretary (`secretary`). Both report to the owner. Only the lead starts with
permission to write in an assigned goal's isolated copy. Setup starts no
turns, goals or schedules. `welcome:`, `secretary:` and `schedule:` are reserved
client ID prefixes.

For local Codex dialogs the renderer can opt into next-message suggestions
with `dialog.send {predictions: true, ...}`. The worker asks for an answer
and an optional `next_prompt` in the same turn. After a successful plain
reply, Core can emit `team.prediction {project_id, bot_id, client_id, text}`.
This notification is transient. It never authorizes work, changes a message
or advances the project sequence. Ignore it if the client ID no longer
matches the current dialog. External callers, scheduled reports and proposals
cannot deliver predictions.

Local Codex dialogs may stage a single `team_propose` draft. Core publishes it
in `proposals` only after a successful turn. Its ID matches the reply message.
A goal draft has a title and objective. A team draft contains up to eight
create/update operations. A manager reference can name a Bot in the lead's
branch, `owner` for the project owner, or `new:0` for a Bot created by the first
change in the same plan (zero-based, earlier creations only).

Direct reports to the project owner can propose `action=brief` with `text`
and a complete Markdown `project_brief` (up to 8,000 characters). A goal or
team draft can also include this field. Confirmation applies both changes
atomically. Local members receive the approved brief in their prompt.
External calls receive no shared brief. The desktop can edit or clear the
brief via `team.brief` with `project_id`, `project_brief` and `revision` matching
the snapshot's `brief_revision`. Changes retire outstanding drafts that would
overwrite the brief and invalidate stale in-flight brief suggestions.

The desktop calls `proposal.resolve` with `project_id`, `proposal_id` and boolean
`approve`. Only a pending draft can be resolved. Approval queues one goal for
the contact or applies the reviewed roster edits in the same transaction.
Bots hired by proposal use Codex without write access. Dismissal leaves work and membership
unchanged. A newer draft of the same kind from the same Bot supersedes the old
one. Pending proposals count toward the decision inbox and portfolio.

Goal drafts can name a final `reviewer_id`, request `read_only` work and
select a delivered `base_goal_id`. A dialog can specify `"source"` for a fresh
start. Core resolves the source before confirmation and pins it in the draft.
In `goal.create`, explicit null starts from the project directory. An omitted
base defaults to the latest local file delivery for managed projects. An
imported directory, scheduled goal or external request starts from the project
directory by default. A directory change increments `source_revision` and
invalidates earlier versions as inputs.

Assignments declare `requires_write`. Core checks the batch before enqueueing
it. The designated reviewer cannot be a producer on the same goal. Review
runs read-only. A rejection or a change to the root submission's file digest
during review returns the candidate for bounded rework. The reviewed Work
retains `review_note`. Superseded attempts retain their original failure and
finish time alongside `superseded_at`.

A delivered Goal can include a tree SHA-256 in `delivery_hash`, up to 128
relative `artifacts` and their `artifact_hashes`. Managed projects archive
the eligible files by digest. Continuations verify a separate copy of that
version before making it available. Older deliveries without a digest use
their scoped workspace. The desktop verifies individual files before
preview or export. Neither operation publishes or merges a change.

For a recurring request, a local dialog can propose `action=schedule`.
`schedule.op` is `create`, `update`, `pause`, `resume`, or `cancel`. A creation
names the project member in `bot_id`, a `kind` of `report` or `goal`, an
`instruction` and either local `time` (HH:MM) with optional `weekdays`
(ISO Monday 1 through Sunday 7, empty for daily) or `every_minutes`.
Edits use `schedule_id` and only the changed fields. The remaining operations
only require that ID. Core resolves a full `schedule_preview` for review.
Confirmation installs the rule or changes it atomically. A report runs as a
read-only turn of the designated Bot without proposal tools, shell, workspace
or private chat history. Only recurring goals enter the work queue. Existing
interval digests still render from stored progress without a model call.

An active default secretary receives a short local message linked to the
goal on delivery, a request for a decision, interruption or an automatic
pause. A `deliver` action can supply an `owner_summary` of up to 240 characters.
Core publishes it as the goal summary and secretary update only after acceptance.
The complete result stays with the responsible Bot. These notices use the same
transaction as the work event and consume no extra model turns.

Only native workers can stage a `team.action`. Core derives identity from its
single-use task binding. Bound Tasks stay out of `task.list` and reject ordinary
Chat edits, replay and direct runtime control. A new worker starts for each
attempt. The original task protocol below remains available for ordinary Chat.

## Native events

Native runtime addition: `runtime.events({task_id, after?, limit?})` returns
`{events, next_cursor}` containing original provider event envelopes, oldest first.
`after` is an opaque numeric cursor (initially 0); `limit` is clamped to 1–200.
`chat.events` excludes these raw envelopes. `runtime.request.closed` notifies the
App that a queued permission/elicitation with `request_id` is no longer pending.
See [Native Agent runtime](native-agent-runtime.md) for transport selection.

The Electron main process spawns `openyak-core` and talks to it over **stdin/stdout,
newline-delimited JSON-RPC 2.0**. One JSON object per line. Core writes nothing else
to stdout; logs go to stderr.

Both directions are JSON-RPC 2.0: the app sends requests, core replies; core sends
notifications plus permission and elicitation requests that the app must answer.

## Identifiers

All ids are ULID strings. Timestamps are RFC 3339 UTC strings.

## Types

```ts
type AgentId = "claude" | "codex";          // more later

interface Agent   { id: AgentId; name: string; available: boolean; hint?: string; command: string }
interface Project { id: string; name: string; path: string; created_at: string }
interface Task    { id: string; project_id: string | null; title: string; created_at: string; updated_at: string;
                    message_count: number }   // 0 = a chat that has not started
interface Message {
  id: string; task_id: string; role: "user" | "assistant";
  agent: AgentId | null;                   // which agent produced/received it
  parts: Part[]; created_at: string; status: "streaming" | "done" | "error" | "cancelled";
  duration_ms?: number | null;             // wall-clock assistant response time; null for user/legacy messages
  stop_reason?: string | null;             // ACP StopReason of the reply: end_turn | max_tokens | max_turn_requests | refusal | cancelled
  usage?: unknown;                         // ACP PromptResponse.usage verbatim, when the agent reports it
}
type Part =
  | { type: "text"; text: string; _meta?: Record<string, unknown>; message_id?: string }
  | { type: "thought"; text: string; _meta?: Record<string, unknown>; message_id?: string }
  | { type: "tool_call"; id: string; title: string; kind: string; status: string;
      output?: string;                     // derived: the text content blocks joined, "diff <path>" for diffs (kept for compatibility)
      content?: unknown[];                 // ACP ToolCallContent[] verbatim (wire JSON: content | diff | terminal); replaced by an update that carries content
      locations?: unknown[];               // ACP ToolCallLocation[] verbatim
      raw_input?: unknown; raw_output?: unknown;   // ACP raw_input / raw_output verbatim
      _meta?: Record<string, unknown> }
  | { type: "error"; message: string }
  | { type: "event"; kind: string; data: unknown }   // any other ACP session update or extension notification, verbatim; see "Fidelity rule"
  | { type: "image"; mime_type: string; data: string }   // attachment on a user message, base64
  | { type: "file"; path: string; name: string };        // attachment on a user message, by path

// An ACP session update (or extension notification) that arrived while no reply was
// streaming for the (task, agent) pair, e.g. the slash-command list sent when a session
// opens. Stored by core, listed with `chat.events`, announced with `chat.event`.
interface AgentEvent { id: string; task_id: string; agent: AgentId; kind: string; data: unknown; created_at: string }

// The renderer presents these exactly as an `available_commands_update` advertises them.
// Codex skill command names already carry `$`; ordinary command names receive `/`.
interface AvailableCommand { name: string; description: string; input?: { hint?: string }; _meta?: Record<string, unknown> }

// What the app attaches to a message. Images become ACP image blocks; files and folders
// become `file://` resource links the agent can open itself.
type Attachment =
  | { type: "image"; mime_type: string; data: string }
  | { type: "file"; path: string };

// A session config option exactly as the agent advertises it over ACP (model, effort,
// mode, …). Core passes these through; it does not interpret them.
type AgentConfigOption =
  | { id: string; name: string; description?: string; category?: string;
      type: "select"; current_value: string;
      options: { value: string; name: string; description?: string; group?: string; kind?: string }[] }
  | { id: string; name: string; description?: string; category?: string;
      type: "boolean"; current_value: boolean }
  | { id: string; name: string; description?: string; category?: string; type: "unknown" };
```

`category` is the ACP category when given: `mode`, `model`, `model_config`,
`thought_level`, or an agent-specific string. `kind` on a select option is the hint some
agents attach to modes (`standard`, `auto_review`, `full_access`, `plan`); the app uses
it only for the mode pill's icon and colour.

## Requests (app → core)

| method               | params                                                 | result             |
|----------------------|--------------------------------------------------------|--------------------|
| `agent.list`         | `{}`                                                   | `Agent[]`          |
| `project.list`       | `{}`                                                   | `Project[]`        |
| `project.create`     | `{ name: string, path: string }`                       | `Project`          |
| `project.rename`     | `{ project_id, name }`                                 | `Project`          |
| `project.update`     | `{ project_id, name, path }`                           | `Project` — updates editable fields; changing the path restarts that project's agent sessions |
| `project.delete`     | `{ project_id }`                                       | `{}` — removes the Project and all of its Chats and agent sessions |
| `task.list`          | `{ project_id: string \| null }`                        | `Task[]` (most recently updated first) |
| `task.create`        | `{ project_id: string \| null, title }`                 | `Task`             |
| `task.context`       | `{ task_id }`                                         | `{ task_id, cwd }` — same cwd used by agent execution, including projectless Chats |
| `task.rename`        | `{ task_id, title }`                                   | `Task`             |
| `task.delete`        | `{ task_id }`                                          | `{}` — removes the Chat and the task's agent sessions |
| `chat.history`       | `{ task_id }`                                          | `Message[]`        |
| `chat.events`        | `{ task_id }`                                          | `AgentEvent[]` (oldest first) — session updates that arrived outside a reply |
| `chat.send`          | `{ task_id, agent: AgentId, text, attachments?: Attachment[] }` | `{ user_message_id, assistant_message_id }` |
| `chat.edit`          | `{ task_id, message_id, agent: AgentId, text, attachments?: Attachment[] }` | `{ user_message_id, assistant_message_id }` |
| `chat.retry`         | `{ task_id, message_id, agent: AgentId }`              | `{ assistant_message_id }` |
| `chat.cancel`        | `{ task_id }`                                          | `{}`               |
| `agent.connect`      | `{ task_id, agent: AgentId }`                          | `{}`               |
| `agent.disconnect`   | `{ agent: AgentId }`                                   | `{}`               |
| `agent.set_config`   | `{ task_id, agent: AgentId, config_id: string, value: string \| boolean }` | `{}` |
| `permission.respond` | `{ request_id, option_id: string \| null }`            | `{}`               |

`chat.send` returns immediately; the assistant reply streams via notifications. A message
needs text or at least one attachment. Attachments are stored as `image` / `file` Parts of
the user message and sent to the agent as ACP content blocks after the text.

`chat.edit` rewinds the conversation to the selected user message, replaces that prompt
(including its attachments), and starts a fresh reply. `chat.retry` rewinds from the
selected assistant message and runs the preceding user prompt again without duplicating it.
Both operations require an idle chat, discard later transcript messages, preserve files on
disk, and start fresh agent sessions so discarded context cannot leak into the replay. Saved
model, effort, and permission-mode config is reapplied to those fresh sessions.

`agent.connect` starts the agent's adapter and session for the Task if they are not
running, so that `agent.config` arrives before the first prompt. It returns as soon as
the start is scheduled; readiness comes through `agent.status`. If the pair is already
running, core re-sends `agent.status` and `agent.config` so a freshly loaded app still
learns the session's options.

`agent.disconnect` stops every session for that provider across Tasks. OpenYak uses it
when the provider is disabled in Settings; later `agent.connect` calls can start it again.

`agent.set_config` forwards one option change to the running agent session
(ACP `session/set_config_option`, or `session/set_mode` for agents that only list
modes) and fails if the agent is not connected, rejects the value, or does not answer
within 30 s. Core remembers accepted values per `(task, agent)` and re-applies them
whenever it has to start a fresh session for that pair.

## Notifications (core → app)

| method          | params |
|-----------------|--------|
| `chat.update`   | `{ task_id, message_id, part_index: number, part: Part }` — upsert one part of the streaming assistant message. Text parts are sent whole (accumulated), not as deltas. `event` parts arrive the same way, in transport order. |
| `chat.done`     | `{ task_id, message_id, status: "done" \| "error" \| "cancelled", duration_ms: number, error?: string, stop_reason?: string, usage?: unknown, _meta?: Record<string, unknown> }` — `stop_reason` and `usage` are the ACP `PromptResponse` fields verbatim; `status` stays `done` for `max_tokens`, `max_turn_requests` and `refusal` so that only `stop_reason` distinguishes them. |
| `chat.event`    | `AgentEvent` — a session update that arrived while no reply was streaming for the pair. |
| `agent.status`  | `{ task_id, agent: AgentId, state: "starting" \| "ready" \| "exited", detail?: string }` |
| `agent.config`  | `{ task_id, agent: AgentId, options: AgentConfigOption[] }` — the agent's session options and their current values. A select value can carry `disabled: true` and `disabled_reason` when the agent advertised but definitively rejected it for this session. Sent when a session starts or resumes, after an accepted `agent.set_config`, after a definitive rejection, and whenever the agent changes an option itself. Replaces any earlier list for the pair. |

## Requests (core → app)

| method               | params | result |
|----------------------|--------|--------|
| `permission.request` | `{ request_id, task_id, agent, title, options: { id, label, kind, _meta? }[], tool_call: unknown, _meta?: Record<string, unknown> }` — `tool_call` is the ACP `ToolCallUpdate` of the request verbatim (title, kind, status, content incl. diffs, locations, rawInput, rawOutput, _meta); `_meta` is the request's own meta | `{ option_id: string \| null }` (`null` = cancel) |
| `elicitation.request` | ACP `elicitation/create` params verbatim, plus `{ request_id, task_id, agent }`. Form requests carry `mode: "form"`, `message`, and `requestedSchema`; URL requests are handled by the Electron main process. | ACP `CreateElicitationResponse`: `{ action: "accept", content? }`, `{ action: "decline" }`, or `{ action: "cancel" }` |

Core advertises ACP form and URL elicitation only because the desktop host implements both.
The renderer builds forms from the schema's primitive properties, requirements, and enum
options; it does not interpret provider-specific field names. For URL mode it displays the
target host and asks for consent; the main process opens only HTTPS URLs after acceptance.

## Artifact events

ACP does not currently define an Artifact update. Provider adapters may expose their public,
structured Artifact result through an extension notification; core normalizes that result at
the adapter ingress boundary and appends a second `event` Part. The renderer consumes only this
common contract and never inspects provider tool names, display titles, prose, Markdown, or code
fences.

All common event kinds start with `artifact.`. The currently normalized lifecycle is:

- `artifact.created` / `artifact.updated`
- `artifact.listed` / `artifact.read`
- `artifact.watch.updated` / `artifact.watches.listed`
- `artifact.asset.created` / `artifact.assets.listed`
- `artifact.asset.read` / `artifact.asset.deleted`
- `artifact.operation.completed` for a successful future operation whose structured variant is
  not known yet

Every event has this stable envelope; operation-specific fields may be added alongside it:

```ts
interface ArtifactReference {
  id?: string; path?: string; url?: string; title?: string; version?: string;
  contract?: string; audience?: string; live_subscription?: string; capabilities?: unknown;
}
interface ArtifactEventData {
  schema_version: 1;
  tool_call_id: string;
  operation: string;
  artifact?: ArtifactReference | null;
  artifacts?: ArtifactReference[];
  _meta?: { source?: string; provider_payload?: unknown };
  [key: string]: unknown;
}
```

The raw provider extension remains beside the normalized event under the fidelity rule. Artifact
paths outside the active Project are not generally readable by the App: the Electron host grants
only exact paths declared by a normalized Artifact event, and scopes relative resources to that
file's directory.

## Session host profiles

The app starts core with `--session-profiles`, a JSON map keyed by agent id. Each value has
the same extensibility surfaces as ACP session setup:

```json
{
  "claude": {
    "mcpServers": [],
    "_meta": {}
  }
}
```

Core attaches the selected profile to both ACP `session/new` and `session/load`. It parses
`mcpServers` as the ACP schema and otherwise treats `_meta` as opaque provider data. This is
the only provider-capability injection boundary; prompt text, skill definitions, and tool
schemas are not maintained in core.

## Fidelity rule

Core may leave something unrendered; it never discards it. Every ACP session update and
extension notification the agent sends is kept in one of two places:

- **During a reply** (a prompt is in flight for the pair): it becomes a Part of the
  streaming assistant message, in transport order. Text and thought chunks accumulate into
  `text` / `thought` parts; tool calls and their updates fold into one `tool_call` part per
  id with the ACP fields kept verbatim; a message or thought chunk whose content is not
  text (an image, a resource) and every other update kind (`plan`, `plan_update`,
  `plan_removed`, `usage_update`, `session_info_update`, `user_message_chunk`,
  `available_commands_update`, an extension notification such as `_claude/sdkMessage`)
  becomes an `event` part whose `kind` is the ACP `sessionUpdate` discriminator (or the
  extension method name) and whose `data` is the update object verbatim.
  A public provider extension may additionally produce a normalized host event. Today
  `_claude/sdkMessage` tool results from the official Artifact tool produce the `artifact.*`
  events described above; both the raw and normalized Parts are stored.
- **Outside a reply**: it is stored as an `AgentEvent` and announced with `chat.event`.
  The transcript an agent replays while core resumes its session with `session/load` is
  not stored again, because core already holds those turns as Messages; other updates
  that arrive during the load (the command list, usage) are stored.

Config and mode updates are applied to the session options and announced as
`agent.config` as before; they are not duplicated as events.

The streaming message is written to the store at every tool call or event and at most
every two seconds for text, so a core that exits mid-reply leaves the parts it had
received; on startup such a message is marked `cancelled` with its parts intact.

Tasks with no messages are drafts: the app creates one when a new chat starts (so the
agents' sessions and options exist before the first message), renames it on the first
message, and deletes it when the user leaves it unsent. Core purges leftover empty tasks
on startup.

## Handoff semantics

Core owns the canonical transcript per Task. Each `(task, agent)` pair lazily gets its
own ACP session. When a prompt goes to an agent whose session has not seen the latest
messages (because another agent produced them), core prepends a handoff block
containing the missed turns, then records that the agent is now caught up.

Sessions do not outlive the agent process. When core has to start one for a pair it
first tries to resume the last session it recorded (ACP `session/load`); if the agent
cannot, it starts a fresh session and resets the pair's cursor, so the next prompt
carries the whole transcript. See `docs/architecture.md`.
