#!/usr/bin/env node
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { request } from 'node:http'
import process from 'node:process'
import console from 'node:console'

const usage = 'node app/scripts/openyak-team.mjs --access FILE [--id REQUEST_ID] status | ask TEXT | assign TEXT'
const args = process.argv.slice(2)
function take(flag) {
  if (args[0] !== flag) return undefined
  args.shift()
  return args.shift()
}
function main() {
  if (args[0] === '--help') return console.log(usage)
  const file = take('--access')
  const id = take('--id') ?? randomUUID()
  const [action, text] = args
  if (!file || !/^[a-zA-Z0-9_-]{1,64}$/.test(id) || !['status', 'ask', 'assign'].includes(action) ||
      args.length !== (action === 'status' ? 1 : 2)) throw new Error(usage)
  const { port, token } = JSON.parse(readFileSync(file, 'utf8'))
  if (!Number.isInteger(port) || port < 1 || port > 65535 ||
      typeof token !== 'string' || !/^[a-zA-Z0-9_-]{43}$/.test(token))
    throw new Error('Invalid OpenYak access file')
  const body = JSON.stringify(action === 'status'
    ? { action }
    : { action, text: text === '-' ? readFileSync(0, 'utf8') : text, request_id: id })
  if (Buffer.byteLength(body) > 32 * 1024) throw new Error('Message too large')
  // Use only loopback. Never send credentials through a redirect or proxy.
  const req = request({
    host: '127.0.0.1', path: '/v1/bot', port, agent: false, method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
  }, res => {
    let value = ''
    res.setEncoding('utf8')
    res.on('data', chunk => { value += chunk })
    res.on('end', () => {
      if (res.statusCode !== 200 && res.statusCode !== 202) process.exitCode = 1
      try { console.log(JSON.stringify(JSON.parse(value))) }
      catch { console.error('Invalid local response'); process.exitCode = 1 }
    })
  })
  req.setTimeout(12_000, () => req.destroy())
  req.on('error', () => {
    console.error('Could not reach OpenYak. Check local access settings.')
    if (action !== 'status') console.error('Retry with the same --id ' + id)
    process.exitCode = 1
  })
  req.end(body)
}

try { main() }
catch (err) {
  // A parser error may quote the contents of the private credential file.
  console.error(err instanceof SyntaxError ? 'Invalid OpenYak access file' : err.message)
  process.exitCode = 1
}
