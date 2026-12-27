#!/usr/bin/env node
import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { request } from './client.mjs'
import { commands, sourceBytes } from './protocol.mjs'

const usage = `Usage: node studio/agent/cli.mjs [--port PORT] [--state-dir DIR] [--tab ID] COMMAND

  tabs                         List enabled tabs and IDs
  status | files | inspect | events | restart
  read PATH                    Return text and sha256
  write PATH --expected SHA256 Read replacement text from stdin
  run ios|android              Build and run the preview
  tap LABEL | tap X Y          Tap by label or logical points
  type TEXT                    Type into the focused control
  screenshot [--out FILE]      Return base64 or save to a new PNG file`

async function readSource() {
  if (process.stdin.isTTY) throw new Error('Pipe replacement source to stdin.')
  const chunks = []
  let length = 0
  const timer = setTimeout(() => process.stdin.destroy(new Error('Timed out reading source.')), 15_000)
  try {
    for await (const chunk of process.stdin) {
      if ((length += chunk.length) > sourceBytes) throw new Error('Source exceeds 256 KiB.')
      chunks.push(chunk)
    }
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks))
  } finally { clearTimeout(timer) }
}

async function main() {
  const string = { type: 'string' }
  const { values, positionals: [method, ...args] } = parseArgs({
    options: { port: string, 'state-dir': string, tab: string, expected: string, out: string,
      help: { type: 'boolean', short: 'h' } },
    allowPositionals: true,
  })
  if (values.help || !method || method === 'help') return console.log(usage)
  if (!Object.hasOwn(commands, method)) throw new Error('Unknown Studio command. Use --help for usage.')
  if (values.out !== undefined && method !== 'screenshot') throw new Error('--out is only for screenshot.')
  if (values.expected !== undefined && method !== 'write') throw new Error('--expected is only for write.')
  const options = {
    port: values.port === undefined ? undefined : Number(values.port),
    stateDir: values['state-dir'], tab: values.tab,
  }
  const [a, b] = args
  let params
  if (method === 'tap' && args.length === 2 && a.trim() && b.trim()) params = { x: Number(a), y: Number(b) }
  else if (method === 'tap' && args.length === 1) params = { label: a }
  else if (method === 'read' && args.length === 1) params = { path: a }
  else if (method === 'write' && args.length === 1 && values.expected) {
    params = { path: a, expected: values.expected, text: await readSource() }
  } else if (method === 'run' && args.length === 1) params = { platform: a }
  else if (method === 'type' && args.length === 1) params = { text: a }
  else if (!args.length && !Object.keys(commands[method].schema.shape).length) params = {}
  else throw new Error(usage)
  const result = await request(method, params, options)
  if (values.out !== undefined) {
    const path = resolve(values.out)
    await writeFile(path, Buffer.from(result.base64, 'base64'), { flag: 'wx', mode: 0o600 })
    return console.log(JSON.stringify({ path }))
  }
  console.log(JSON.stringify(result))
}

main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
