#!/usr/bin/env node
import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import makeStudioAgentClient from '../../runtime/wasm/studio-agent-client.mjs'
import { request } from './client.mjs'
import { sourceBytes } from './protocol.mjs'

const core = makeStudioAgentClient({})

async function readSource() {
  if (process.stdin.isTTY) throw new Error(core.client_error('pipe_stdin'))
  const chunks = []
  let length = 0
  const timer = setTimeout(() => process.stdin.destroy(new Error(core.client_error('read_timeout'))), 15_000)
  try {
    for await (const chunk of process.stdin) {
      if ((length += chunk.length) > sourceBytes) throw new Error(core.client_error('source_too_large'))
      chunks.push(chunk)
    }
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks))
  } finally { clearTimeout(timer) }
}

async function main() {
  const parsed = JSON.parse(core.parse_cli(JSON.stringify(process.argv.slice(2))))
  if (parsed.error) throw new Error(parsed.error)
  if (parsed.help) return console.log(core.cli_usage())
  const options = {
    port: parsed.port === null ? undefined : Number(parsed.port),
    stateDir: parsed.stateDir ?? undefined, tab: parsed.tab ?? undefined,
  }
  const [a, b] = parsed.args
  let params
  if (parsed.form === 'tap_xy') params = { x: Number(a), y: Number(b) }
  else if (parsed.form === 'tap_label') params = { label: a }
  else if (parsed.form === 'read') params = { path: a }
  else if (parsed.form === 'write') {
    params = { path: a, expected: parsed.expected, text: await readSource() }
  } else if (parsed.form === 'run') params = { platform: a }
  else if (parsed.form === 'type') params = { text: a }
  else if (parsed.form === 'none') params = {}
  else throw new Error(core.cli_usage())
  const result = await request(parsed.method, params, options)
  if (parsed.out !== null) {
    const path = resolve(parsed.out)
    await writeFile(path, Buffer.from(result.base64, 'base64'), { flag: 'wx', mode: 0o600 })
    return console.log(JSON.stringify({ path }))
  }
  console.log(JSON.stringify(result))
}

main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
