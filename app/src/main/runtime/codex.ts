import pkg from '../../../package.json' with { type: 'json' }
import { createRequire } from 'node:module'
import { JsonRpcProcess } from './json-rpc.ts'
import { codexApproval } from './approval.ts'
import { TeamTurn, teamEnvironment } from './team.ts'
import { openCodexTeamThread, teamCodexArgs } from './team-codex.ts'
import { parsePredictedReply, predictionSchema, previewAnswer } from './codex-prediction.ts'
import {
  array,
  object,
  string,
  questionForm,
  selectOption,
  type NativeDriver,
  type OpenParams,
  type ObjectValue,
  type RuntimeSink,
} from './protocol.ts'
import type { Part } from '../../shared/protocol'

const require = createRequire(import.meta.url)
const outputLimit = 200_000
/** The start says what ran and the end says how it finished. */
export function clipOutput(text: string) {
  if (text.length <= outputLimit) return text
  const head = text.slice(0, outputLimit / 4), tail = text.slice(-outputLimit * 3 / 4)
  // A cut can split an emoji. Core rejects JSON with half of one.
  return `${head}\n… ${text.length - head.length - tail.length} characters omitted …\n${tail}`.toWellFormed()
}

export class CodexDriver implements NativeDriver {
  private rpc: JsonRpcProcess | null = null
  private threadId = ''
  private turnId = ''
  private starting?: Promise<void>
  private cwd = ''
  private values: ObjectValue = {}
  private defaultPolicy: ObjectValue = {}
  private team?: TeamTurn
  private structuredReply = false
  private proposalCall?: string
  private preview = ''
  private previewKey = ''
  private streaming?: { key: string; output?: string }
  private streamTimer?: ReturnType<typeof setTimeout>
  private previewTimer?: ReturnType<typeof setTimeout>
  private usage?: ObjectValue
  private usedBefore?: ObjectValue
  private models: ObjectValue[] = []
  private skills: ObjectValue[] = []
  private parts = new Map<string, Part>()
  private children = new Set<string>()
  private pending: {
    resolve: (v: ObjectValue) => void
    reject: (e: Error) => void
  } | null = null
  private cancelRequested = false
  private approvals = new Map<string, AbortController>()
  private sink: RuntimeSink
  constructor(sink: RuntimeSink) {
    this.sink = sink
  }
  async open(p: OpenParams) {
    this.cwd = p.cwd
    this.values = p.config ?? {}
    if (p.team) {
      if (p.sessionId) throw new Error('Team attempts cannot resume a provider session')
      this.team = new TeamTurn(p.team, this.sink)
      this.values = { model: this.values.model }
    }
    const binary = process.env.OPENYAK_CODEX_BIN
    this.rpc = new JsonRpcProcess(
      binary || process.execPath,
      [
        ...(binary ? [] : [require.resolve('@openai/codex/bin/codex.js')]),
        'app-server',
        ...(this.team ? teamCodexArgs : []),
      ],
      (message) => {
        this.receive(message)
      },
      (error) => {
        this.pending?.reject(error)
        this.pending = null
        this.abortRequests()
      },
      this.team ? teamEnvironment('codex') : undefined,
    )
    const init = await this.rpc.request('initialize', {
      clientInfo: {
        name: 'openyak',
        title: 'OpenYak',
        version: pkg.version,
      },
      capabilities: { experimentalApi: true, requestAttestation: false },
    })
    this.rpc.send({ method: 'initialized' })
    this.sink.event('session.capabilities', {
      transport: 'codex-app-server',
      ...init,
    })
    if (this.team) {
      const opened = await openCodexTeamThread(this.rpc, p.cwd, string(this.values.model), this.team)
      this.threadId = string(object(opened.thread).id)
      if (!this.threadId) throw new Error('Codex returned no team thread ID')
      if (opened.callEffort) this.values.thought_level = opened.callEffort
      // Keep the validated thread profile. Re-supplying its ephemeral name
      // on turn/start would ask Codex to find it in the user's on-disk config.
      this.defaultPolicy = { approvalPolicy: 'never' }
      return { sessionId: this.threadId }
    }
    let cursor: unknown = undefined
    do {
      const models = await this.rpc.request('model/list', {
        ...(cursor ? { cursor } : {}),
      })
      this.models.push(...array(models.data))
      cursor = models.nextCursor
    } while (cursor)
    const opened = await this.rpc.request(
      p.sessionId ? 'thread/resume' : 'thread/start',
      {
        ...(p.sessionId ? { threadId: p.sessionId } : {}),
        cwd: p.cwd,
        ...(p.browserMcpUrl ? { config: { 'mcp_servers.openyak_browser': { url: p.browserMcpUrl } } } : {}),
        ...this.threadOptions(),
      },
    )
    this.threadId = string(object(opened.thread).id)
    this.defaultPolicy = {
      approvalPolicy: opened.approvalPolicy,
      sandboxPolicy: opened.sandbox,
    }
    if (!this.threadId) throw new Error('Codex returned no thread ID')
    this.values.model ??=
      opened.model ??
      this.models.find((m) => m.isDefault)?.id ??
      this.models[0]?.id
    this.values.thought_level ??=
      opened.reasoningEffort ?? this.model().defaultReasoningEffort
    this.emitConfig()
    await this.loadSkills()
    return { sessionId: this.threadId }
  }
  private async loadSkills() {
    const response = await this.rpc!.request('skills/list', {
      cwds: [this.cwd],
    })
    this.skills = array(response.data)
      .flatMap((entry) => array(entry.skills))
      .filter((skill) => skill.enabled !== false)
    this.sink.event('session.skills', response)
    this.sink.event('available_commands_update', {
      availableCommands: this.skills.map((skill) => ({
        name: `$${string(skill.name)}`,
        description: string(skill.description),
        input: { hint: 'Instructions' },
      })),
    })
  }
  private model() {
    return (
      this.models.find(
        (m) => m.id === this.values.model || m.model === this.values.model,
      ) ?? {}
    )
  }
  private threadOptions() {
    const mode = this.values.mode
    return {
      ...(this.values.model ? { model: this.values.model } : {}),
      ...(mode === 'full-access'
        ? { approvalPolicy: 'never', sandbox: 'danger-full-access' }
        : mode === 'read-only'
          ? { approvalPolicy: 'on-request', sandbox: 'read-only' }
          : mode === 'auto' || mode === 'agent'
            ? { approvalPolicy: 'on-request', sandbox: 'workspace-write' }
            : {}),
    }
  }
  private emitConfig() {
    const efforts = array(this.model().supportedReasoningEfforts)
    this.sink.config([
      selectOption(
        'model',
        'Model',
        'model',
        string(this.values.model),
        this.models.map((m) => ({
          value: string(m.id),
          name: string(m.displayName) || string(m.id),
        })),
      ),
      selectOption(
        'thought_level',
        'Reasoning',
        'thought_level',
        string(this.values.thought_level),
        efforts.map((e) => ({
          value: string(e.reasoningEffort),
          name: string(e.reasoningEffort),
        })),
      ),
      selectOption(
        'mode',
        'Permissions',
        'mode',
        string(this.values.mode) || 'provider-default',
        [
          { value: 'provider-default', name: 'Session defaults' },
          { value: 'read-only', name: 'Read only' },
          { value: 'auto', name: 'Ask for approval' },
          { value: 'full-access', name: 'Full access' },
        ],
      ),
    ])
  }
  async configure(id: string, value: unknown) {
    if (this.team) throw new Error('Team runtime settings are fixed for this attempt')
    if (this.pending) throw new Error('Message is running')
    if (id === 'model' && !this.models.some((m) => m.id === value))
      throw new Error('Unknown Codex model')
    if (
      id === 'thought_level' &&
      !array(this.model().supportedReasoningEfforts).some(
        (e) => e.reasoningEffort === value,
      )
    )
      throw new Error('Unsupported reasoning effort')
    if (!['model', 'thought_level', 'mode'].includes(id))
      throw new Error('Unsupported setting')
    if (
      id === 'mode' &&
      ![
        'provider-default',
        'read-only',
        'auto',
        'agent',
        'full-access',
      ].includes(string(value))
    )
      throw new Error('Unsupported permission mode')
    this.values[id] = value
    if (id === 'model')
      this.values.thought_level = this.model().defaultReasoningEffort
    this.emitConfig()
  }
  async prompt(blocks: ObjectValue[]): Promise<ObjectValue> {
    if (this.pending) throw new Error('A message is already running')
    this.team?.begin()
    this.proposalCall = undefined
    this.structuredReply = this.team?.wantsPrediction === true
    this.parts.clear()
    this.usage = undefined
    this.usedBefore = undefined
    this.turnId = ''
    this.cancelRequested = false
    const input = blocks.flatMap<ObjectValue>((b) =>
      b.type === 'text'
        ? [{ type: 'text', text: b.text }]
        : b.type === 'image'
          ? [{ type: 'image', url: `data:${b.mimeType};base64,${b.data}` }]
          : b.type === 'resource_link'
            ? [{ type: 'text', text: `Attached file: ${b.uri}` }]
            : [],
    )
    const text = blocks
      .filter((b) => b.type === 'text')
      .map((b) => string(b.text))
      .join('\n')
    for (const skill of this.skills) {
      const name = string(skill.name)
      if (text.split(/\s+/).includes(`$${name}`))
        input.push({ type: 'skill', name, path: skill.path })
    }
    const completion = new Promise<ObjectValue>((resolve, reject) => {
      this.pending = { resolve, reject }
    })
    const options = this.threadOptions()
    const sandbox = options.sandbox
    // turn/start uses SandboxPolicy, while thread/start uses SandboxMode.
    const { sandbox: _sandbox, ...turnOptions } = options
    void _sandbox
    this.starting = this.rpc!.request('turn/start', {
      threadId: this.threadId,
      input,
      ...(this.structuredReply ? { outputSchema: predictionSchema } : {}),
      ...turnOptions,
      ...(sandbox ? {} : this.defaultPolicy),
      ...(sandbox
        ? {
            sandboxPolicy:
              sandbox === 'danger-full-access'
                ? { type: 'dangerFullAccess' }
                : sandbox === 'read-only'
                  ? { type: 'readOnly', networkAccess: false }
                  : {
                      type: 'workspaceWrite',
                      writableRoots: [this.cwd],
                      networkAccess: false,
                      excludeTmpdirEnvVar: false,
                      excludeSlashTmp: false,
                    },
          }
        : {}),
      ...(this.values.thought_level
        ? { effort: this.values.thought_level }
        : {}),
    })
      .then((r) => {
        this.turnId = string(object(r.turn).id)
        if (this.cancelRequested)
          void this.cancel().catch((e) =>
            this.sink.event('runtime.error', { message: String(e) }),
          )
      })
      .catch((e) => {
        this.pending?.reject(e)
        this.pending = null
      })
    return completion.finally(() => {
      clearTimeout(this.previewTimer)
      this.team?.end()
    })
  }
  private publishDialog(turn: ObjectValue) {
    // Codex can send the final text in deltas, an item or the completed turn.
    for (const item of array(turn.items)) {
      if (item.type === 'agentMessage') this.item(item, true)
    }
    for (const [key, part] of [...this.parts].reverse()) {
      if (part.type !== 'text' || !part.text.trim() || object(part._meta?.codex).phase === 'commentary')
        continue
      const { answer, prediction } = parsePredictedReply(part.text)
      if (answer.trim()) this.sink.part(key, { ...part, text: answer })
      return this.team?.wantsPrediction ? prediction : undefined
    }
  }
  private receive(m: ObjectValue) {
    const p = object(m.params),
      method = string(m.method),
      tid = string(p.threadId)
    // The raw stream may include the suggestion. Only the parsed answer
    // belongs in the transcript and diagnostic log.
    // Completed items repeat every delta, so deltas are not logged one by one.
    if (!this.structuredReply && !/delta$/i.test(method)) this.sink.event('provider.raw', m, tid)
    if (method === 'skills/changed' && !this.team)
      void this.loadSkills().catch((error) =>
        this.sink.event('runtime.error', { message: String(error) }),
      )
    if (m.id !== undefined) {
      void this.request(m).catch((error) =>
        this.rpc?.send({
          id: m.id,
          error: { code: -32603, message: String(error) },
        }),
      )
      return
    }
    if (method === 'serverRequest/resolved') {
      this.approvals.get(String(p.requestId))?.abort()
      return
    }
    if (method === 'thread/started') {
      const thread = object(p.thread)
      const source = object(thread.source),
        sub = object(source.subAgent),
        spawned = object(sub.thread_spawn)
      const parent =
        string(thread.parentThreadId) || string(spawned.parent_thread_id)
      if (parent) {
        this.children.add(string(thread.id))
        this.sink.event(
          'agent.updated',
          {
            id: thread.id,
            parentId: parent,
            name: thread.agentNickname || thread.name || thread.id,
            status: object(thread.status).type || 'running',
            model: thread.model,
          },
          string(thread.id),
        )
      }
    }
    if (tid && this.threadId && tid !== this.threadId) {
      if (/delta$/i.test(method)) return
      this.sink.event(
        'agent.updated',
        {
          id: tid,
          status:
            method === 'turn/completed' ? object(p.turn).status : 'running',
          activity: { method, params: p },
        },
        tid,
      )
      return
    }
    if (method === 'turn/started') {
      this.turnId = string(object(p.turn).id)
      if (this.cancelRequested)
        void this.cancel().catch((e) =>
          this.sink.event('runtime.error', { message: String(e) }),
        )
    }
    if (method === 'turn/completed') {
      this.flushStream()
      const turn = object(p.turn),
        error = object(turn.error)
      if (turn.status === 'failed' || (this.team && !['completed', 'interrupted'].includes(string(turn.status))))
        this.pending?.reject(
          new Error(string(error.message) || 'Codex message failed'),
        )
      else {
        const prediction = this.structuredReply && this.pending && !this.cancelRequested &&
          turn.status === 'completed' ? this.publishDialog(turn) : undefined
        this.pending?.resolve({
          stopReason: turn.status === 'interrupted' ? 'cancelled' : 'end_turn',
          ...(prediction ? { prediction } : {}),
          ...(this.team && this.usage ? { _meta: { usage: this.usage } } : {}),
        })
      }
      this.pending = null
      this.turnId = ''
      this.abortRequests()
    }
    // A confirmed team_propose tool result is the entire output of this
    // single-use, read-only dialog. End the host turn at that boundary,
    // before Codex generates a redundant closing message. Core still
    // revalidates the stored draft and requires a separate owner decision.
    // Older servers without an explicit tool acknowledgement fall through.
    if (method === 'item/completed' && this.proposalCall && this.pending && !this.cancelRequested &&
        tid === this.threadId && p.turnId === this.turnId) {
      const item = object(p.item)
      if (item.type === 'dynamicToolCall' && item.id === this.proposalCall &&
          item.tool === 'team_propose' && item.status === 'completed' && item.success === true) {
        this.pending.resolve({
          stopReason: 'end_turn',
          _meta: { completedBy: 'team_propose', ...(this.usage ? { usage: this.usage } : {}) },
        })
        this.pending = null
        this.proposalCall = undefined
        this.turnId = ''
        this.close()
        this.rpc = null
        return
      }
    }
    if (method === 'item/started' || method === 'item/completed')
      this.item(object(p.item), method === 'item/completed')
    if (
      method === 'item/agentMessage/delta' ||
      method === 'item/reasoning/summaryTextDelta' ||
      method === 'item/reasoning/textDelta'
    ) {
      const key = string(p.itemId),
        thought = method !== 'item/agentMessage/delta',
        old = this.parts.get(key)
      const part: Part = {
        type: thought ? 'thought' : 'text',
        text:
          (old?.type === (thought ? 'thought' : 'text') ? old.text : '') +
          string(p.delta),
        message_id: key,
        ...(old && '_meta' in old ? { _meta: old._meta } : {}),
      }
      this.stream(key, part)
    }
    if (method === 'item/commandExecution/outputDelta') {
      const key = string(p.itemId)
      if (this.parts.get(key)?.type === 'tool_call') this.stream(key, string(p.delta))
    }
    if (method === 'thread/tokenUsage/updated') {
      // `total` covers the whole thread, which may be older than this turn.
      const { total, last } = object(p.tokenUsage)
      const minus = (a: ObjectValue, b: ObjectValue) => Object.fromEntries(
        Object.entries(a).map(([key, n]) => [key, Number(n) - (Number(b[key]) || 0)]))
      this.usedBefore ??= minus(object(total), object(last))
      this.usage = minus(object(total), this.usedBefore)
      this.sink.event('usage.updated', { ...p, turnUsage: this.usage })
    }
    if (method === 'turn/plan/updated') this.sink.event('plan.updated', p)
  }
  // Only sanitized public text crosses the preview channel. Each update
  // replaces the preceding one so an edited answer cannot duplicate itself.
  private flushPreview() {
    this.previewTimer = undefined
    if (!this.pending || this.cancelRequested || !this.team?.canPreviewReply) return
    const part = this.parts.get(this.previewKey)
    if (part?.type !== 'text' || object(part._meta?.codex).phase === 'commentary') return
    const text = previewAnswer(part.text)
    if (text === this.preview) return
    this.preview = text
    this.sink.event('team.reply', { text })
  }
  // A long reply or a build log arrives as thousands of tiny deltas. Forward
  // the first text at once and then at most every 50 ms. For a command, send
  // only the new part of its output.
  private stream(key: string, value: Part | string) {
    if (this.streaming && this.streaming.key !== key) this.flushStream()
    if (typeof value === 'string') {
      const output = (this.streaming?.output ?? '') + value
      this.streaming = { key, output: output.length > outputLimit ? output.slice(-outputLimit).toWellFormed() : output }
    } else {
      const changed = this.parts.get(key)?.type !== value.type
      this.parts.set(key, value)
      // The reply preview has its own pace and must not wait for this one.
      if (!this.shared(key, value)) return
      if (this.streamTimer && !changed) this.streaming = { key }
      else this.sink.part(key, value)
    }
    this.streamTimer ??= setTimeout(() => this.flushStream(), 50)
  }
  private flushStream() {
    const pending = this.streaming
    clearTimeout(this.streamTimer)
    this.streamTimer = undefined
    this.streaming = undefined
    if (!pending) return
    const part = this.parts.get(pending.key)
    if (pending.output !== undefined) this.sink.output(pending.key, pending.output)
    else if (part) this.sink.part(pending.key, part)
  }
  private put(key: string, part: Part) {
    // A complete part replaces anything still waiting for it.
    if (this.streaming?.key === key) this.streaming = undefined
    else this.flushStream()
    this.parts.set(key, part)
    if (this.shared(key, part)) this.sink.part(key, part)
  }
  /** Private commentary and structured replies never leave the worker as they are. */
  private shared(key: string, part: Part) {
    if (this.team && !this.team.tools && part.type === 'text') {
      if (object(part._meta?.codex).phase === 'commentary') return false
      if (this.team.canPreviewReply) {
        this.previewKey = key
        if (!this.preview) this.flushPreview()
        else this.previewTimer ??= setTimeout(() => this.flushPreview(), 30)
      }
      return !this.structuredReply
    }
    return true
  }
  private item(item: ObjectValue, done: boolean) {
    const id = string(item.id),
      type = string(item.type)
    // A tool can fail while Codex continues the same assignment. Signal
    // the next generation once, even if it produces no public text.
    if (!done && (type === 'agentMessage' || type === 'reasoning') && this.pending &&
        !this.cancelRequested && this.team?.tools && this.team.canSteer)
      this.sink.event('team.work.continued', {})
    if (type === 'agentMessage') {
      const old = this.parts.get(id)
      this.put(id, {
        type: 'text',
        text: string(item.text) || (old?.type === 'text' ? old.text : ''),
        message_id: id,
        _meta: { codex: { phase: item.phase } },
      })
      return
    }
    if (type === 'reasoning') {
      const text = Array.isArray(item.summary)
        ? item.summary
            .map((v) => (typeof v === 'string' ? v : string(object(v).text)))
            .join('\n')
        : ''
      if (text) this.put(id, { type: 'thought', text, message_id: id })
      return
    }
    if (type === 'userMessage') return
    if (type === 'subAgentActivity') {
      this.sink.event('agent.updated', {
        id: item.agentThreadId,
        parentId: this.threadId,
        name: item.agentPath,
        activity: item,
      })
    }
    if (type === 'collabAgentToolCall') {
      const states = object(item.agentsStates)
      const ids = new Set([
        ...Object.keys(states),
        ...(Array.isArray(item.receiverThreadIds)
          ? item.receiverThreadIds.filter(
              (v): v is string => typeof v === 'string',
            )
          : []),
      ])
      for (const child of ids) {
        this.children.add(child)
        this.sink.event('agent.updated', {
          id: child,
          parentId: item.senderThreadId || this.threadId,
          model: item.model,
          ...object(states[child]),
          activity: item,
        })
      }
    }
    const kinds: Record<string, string> = {
      commandExecution: 'execute',
      fileChange: 'edit',
      mcpToolCall: 'other',
      dynamicToolCall: 'other',
      webSearch: 'search',
      imageView: 'read',
      imageGeneration: 'other',
      collabAgentToolCall: 'other',
      subAgentActivity: 'other',
      plan: 'think',
    }
    if (!kinds[type]) {
      this.sink.event('provider.unknown', { method: 'item', item })
      return
    }
    // The output is shown on its own. Do not store it three times.
    const details = { ...item }
    delete details.aggregatedOutput
    const changes = array(item.changes)
    const imageData = string(item.result)
    const imageMime = imageData.startsWith('iVBORw0')
      ? 'image/png'
      : imageData.startsWith('/9j/')
        ? 'image/jpeg'
        : imageData.startsWith('UklGR')
          ? 'image/webp'
          : null
    this.put(id, {
      type: 'tool_call',
      id,
      title: string(item.command) || string(item.tool) || type,
      kind: kinds[type],
      status:
        item.status === 'failed'
          ? 'failed'
          : done
            ? 'completed'
            : 'in_progress',
      output: clipOutput(string(item.aggregatedOutput) || string(item.text)) || undefined,
      raw_input: details,
      raw_output: done ? details : undefined,
      ...(type === 'imageGeneration' && done && imageMime
        ? {
            content: [
              {
                type: 'content',
                content: {
                  type: 'image',
                  mimeType: imageMime,
                  data: imageData,
                },
              },
            ],
          }
        : {}),
      ...(changes.length
        ? {
            locations: changes.map((c) => ({ path: c.path })),
            content: changes.map((c) => ({
              type: 'content',
              content: { type: 'text', text: string(c.diff) },
            })),
          }
        : {}),
    })
    // File changes are file events, not invented official artifacts.
    if (done && changes.length)
      this.sink.event('file_change.completed', { files: changes })
  }
  private async request(m: ObjectValue) {
    const method = string(m.method),
      p = object(m.params),
      id = String(m.id),
      controller = new AbortController()
    this.approvals.set(id, controller)
    try {
      let result: unknown
      if (this.team && method === 'item/tool/call') {
        // Dynamic tools are scoped to this exact live thread, never a child
        // agent or a stale turn. The Rust worker binding supplies identity.
        const valid = this.pending && !this.cancelRequested && this.turnId &&
          p.threadId === this.threadId && p.turnId === this.turnId &&
          this.team.dynamicTool && p.tool === this.team.dynamicTool.name && p.namespace == null
        const reply = valid
          ? await this.team.stage(p.arguments)
          : { ok: false, error: 'Team tool does not belong to this turn' }
        if (reply.ok && !this.team.tools && p.tool === 'team_propose' && !this.cancelRequested &&
            !controller.signal.aborted && this.pending && this.turnId === p.turnId)
          this.proposalCall = string(p.callId)
        result = {
          contentItems: [{ type: 'inputText', text: JSON.stringify(reply) }],
          success: reply.ok,
        }
      } else if (this.team && method === 'item/permissions/requestApproval') {
        result = { permissions: {}, scope: 'turn' }
      } else if (this.team && ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(method)) {
        result = { decision: 'decline' }
      } else if (
        method === 'item/tool/requestUserInput' ||
        method === 'tool/requestUserInput'
      ) {
        const questions = array(p.questions),
          response = object(
            await this.sink.request(
              'elicitation.request',
              questionForm(questions),
              controller.signal,
            ),
          )
        const answers = object(response.content)
        result = {
          answers: Object.fromEntries(
            questions.map((q, i) => {
              const key = string(q.id) || String(i),
                answer = answers[key]
              return [
                key,
                {
                  answers:
                    response.action === 'accept'
                      ? Array.isArray(answer)
                        ? answer
                        : [String(answer ?? '')]
                      : [],
                },
              ]
            }),
          ),
        }
      } else if (method === 'mcpServer/elicitation/request') {
        result = await this.sink.request(
          'elicitation.request',
          { ...p, mode: p.mode === 'openai/form' ? 'form' : p.mode },
          controller.signal,
        )
      } else if (
        method === 'item/commandExecution/requestApproval' ||
        method === 'item/fileChange/requestApproval'
      ) {
        const { decisions, ...approval } = codexApproval(method, p, this.parts.get(string(p.itemId)))
        const response = object(
          await this.sink.request(
            'permission.request',
            approval,
            controller.signal,
          ),
        )
        const index = Number(response.option_id)
        result = {
          decision:
            typeof response.option_id === 'string' && /^\d+$/.test(response.option_id) && Number.isInteger(index) && approval.options[index]?.kind !== 'unsupported'
              ? (decisions[index] ?? 'cancel')
              : 'cancel',
        }
      } else if (method === 'item/permissions/requestApproval') {
        const response = object(
          await this.sink.request(
            'permission.request',
            {
              title: p.reason || 'Grant requested permissions',
              tool_call: p,
              details: { kind: 'permissions', files: [], input: p.permissions },
              options: [
                {
                  id: 'allow',
                  label: 'Allow for this message',
                  kind: 'allow_once',
                },
                { id: 'deny', label: 'Decline', kind: 'reject_once' },
              ],
            },
            controller.signal,
          ),
        )
        result = {
          permissions: response.option_id === 'allow' ? p.permissions : {},
          scope: 'turn',
        }
      } else {
        this.sink.event('provider.unknown', { method, params: p })
        this.rpc?.send({
          id: m.id,
          error: {
            code: -32601,
            message: `OpenYak has no handler for ${method}`,
          },
        })
        return
      }
      if (!controller.signal.aborted) this.rpc?.send({ id: m.id, result })
    } finally {
      this.approvals.delete(id)
    }
  }
  private abortRequests() {
    for (const c of this.approvals.values()) c.abort()
    this.approvals.clear()
  }
  async steer(text: string) {
    const active = this.pending
    if (!this.turnId) await this.starting
    if (!this.team?.canSteer || !this.rpc || !active || active !== this.pending ||
        this.cancelRequested || !this.turnId || !text.trim())
      throw new Error('No active team turn to steer')
    // The caller only supplies text. Never accept a thread, turn, tool,
    // sandbox override or extra input block from a renderer.
    const expectedTurnId = this.turnId
    const result = await this.rpc.request('turn/steer', {
      threadId: this.threadId,
      expectedTurnId,
      input: [{ type: 'text', text }],
    })
    // A proposal can be staged while the steer is in flight. Its contents
    // predate this acknowledgement. Let Core retry the correction as a
    // fresh dialog instead of marking it handled by the old plan.
    if (result.turnId !== expectedTurnId ||
        (this.team.dynamicTool?.name === 'team_propose' &&
          (active !== this.pending || this.turnId !== expectedTurnId || this.cancelRequested || !this.team.canSteer)))
      throw new Error('The active turn changed')
  }
  async cancel() {
    this.team?.end()
    this.cancelRequested = true
    this.abortRequests()
    if (this.turnId)
      await this.rpc?.request('turn/interrupt', {
        threadId: this.threadId,
        turnId: this.turnId,
      })
  }
  close() {
    this.team?.end()
    this.abortRequests()
    this.rpc?.close()
  }
}
