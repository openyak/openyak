import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

const app = path.resolve(import.meta.dirname, '..')

/** Core writes this example itself, see core/src/team/contract.rs. */
const contract = JSON.parse(readFileSync(path.join(app, 'test/fixtures/team-contract.json'), 'utf8')) as {
  snapshot: Record<string, unknown[]>
  words: Record<string, string[]>
}

/** Type-check a source file that exists only in memory, inside the app. */
function problems(source: string) {
  const file = path.join(app, 'test/contract-check.ts')
  const { options } = ts.parseJsonConfigFileContent(
    ts.readConfigFile(path.join(app, 'tsconfig.json'), ts.sys.readFile).config, ts.sys, app)
  const host = ts.createCompilerHost(options)
  const { getSourceFile, fileExists } = host
  host.getSourceFile = (name, version) =>
    name === file ? ts.createSourceFile(name, source, version) : getSourceFile(name, version)
  host.fileExists = name => name === file || fileExists(name)
  const program = ts.createProgram([file], { ...options, types: [], noEmit: true }, host)
  return ts.getPreEmitDiagnostics(program).map(item => ts.flattenDiagnosticMessageText(item.messageText, '\n'))
}

const source = (snapshot: unknown) => `
import type * as T from '../src/shared/team'
// Core may send more than the desktop declares. Everything declared must match.
type Open<V> = V extends (infer Item)[] ? Open<Item>[]
  : V extends object ? { [K in keyof V]: Open<V[K]> } & { [extra: string]: unknown } : V
export const snapshot: Open<T.TeamSnapshot> = ${JSON.stringify(snapshot)}
type Words = {
  goal: T.Goal['status']; work: T.WorkItem['status']; attempt: T.TeamAttempt['status']
  attempt_kind: T.TeamAttempt['kind']; decision: T.TeamDecision['status']; proposal: T.TeamProposal['status']
  call: T.TeamCall['status']; schedule_kind: T.TeamSchedule['kind']; role: T.TeamMessage['role']
}
// Both directions: no word is missing here, and none exists only here.
export const words: { [K in keyof Words]: Record<Words[K], true> } = ${JSON.stringify(
  Object.fromEntries(Object.entries(contract.words).map(([name, words]) =>
    [name, Object.fromEntries(words.map(word => [word, true]))])))}
`

test('the TypeScript team types describe what Core sends', () => {
  assert.deepEqual(problems(source(contract.snapshot)), [])
  // Prove that the check can fail.
  const [goal] = contract.snapshot.goals as object[]
  assert.notDeepEqual(problems(source({ ...contract.snapshot, goals: [{ ...goal, status: 'finished' }] })), [])
})
