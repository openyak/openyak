import { execFile, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { object, string, type NativeDriver, type ObjectValue, type OpenParams, type RuntimeSink } from './protocol.ts'
import { TeamTurn, teamEnvironment } from './team.ts'

// A trusted, owner-installed executable. It must implement the v1 single-turn
// contract and enforce its own sandbox. Never substitute a bot-supplied path
// or interpolate role, model or prompt text into a command line.
export class CustomTeamDriver implements NativeDriver {
  private sink: RuntimeSink
  private turn?: TeamTurn
  private cwd = ''
  private model = ''
  private command = ''
  private child?: ChildProcess
  private cancelled = false

  constructor(sink: RuntimeSink) {
    this.sink = sink
  }

  async open(p: OpenParams) {
    const command = process.env.OPENYAK_TEAM_CLI
    if (!p.team || p.sessionId || !command || !isAbsolute(command))
      throw new Error('Set OPENYAK_TEAM_CLI to a trusted absolute executable path for team attempts')
    this.command = command
    this.cwd = p.cwd
    this.model = string(p.config?.model)
    this.turn = new TeamTurn(p.team, this.sink)
    return { sessionId: randomUUID() }
  }

  async prompt(input: ObjectValue[]) {
    const turn = this.turn
    if (!turn || this.cancelled) throw new Error('Custom CLI is not available')
    turn.begin()
    try {
      const raw = await new Promise<string>((resolve, reject) => {
        const child = execFile(this.command, [], {
          shell: false, cwd: this.cwd, env: teamEnvironment('custom'),
          maxBuffer: 1024 * 1024, windowsHide: true, encoding: 'utf8',
        }, (error, stdout) => {
          // Never relay arbitrary CLI stderr, which may contain credentials.
          if (error) reject(new Error('Custom CLI failed (' + (error.code ?? error.signal) + ')'))
          else resolve(stdout)
        })
        this.child = child
        child.stdin?.on('error', () => reject(new Error('Custom CLI refused input')))
        child.stdin?.end(JSON.stringify({
          version: 1, input, tools: turn.tools, write: turn.write,
          ...(this.model ? { model: this.model } : {}),
        }) + '\n')
      })
      if (this.cancelled) return { stopReason: 'cancelled' }
      let result: ObjectValue
      try {
        result = object(JSON.parse(raw))
      } catch {
        throw new Error('Expected one JSON object from custom CLI')
      }
      const text = string(result.text)
      if (!text.trim()) throw new Error('Custom CLI returned no text')
      if (turn.tools || result.action !== undefined) {
        const staged = await turn.stage(result.action)
        if (!staged.ok) throw new Error(staged.error)
      }
      this.sink.part('answer', { type: 'text', text })
      return { stopReason: 'end_turn' }
    } catch (error) {
      if (this.cancelled) return { stopReason: 'cancelled' }
      throw error
    } finally {
      turn.end()
      this.child?.kill()
      this.child = undefined
    }
  }

  async configure(): Promise<void> {
    throw new Error('Team runtime settings are fixed for this attempt')
  }

  async cancel() {
    this.close()
  }

  close() {
    this.cancelled = true
    this.turn?.end()
    this.child?.kill('SIGKILL')
  }
}
