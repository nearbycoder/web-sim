import { createHash } from 'node:crypto'
import { crc32 } from 'node:zlib'
import { z } from 'zod'
import { validPath } from '../host/project.mjs'
import makeStudioAgentBridge from '../../runtime/wasm/studio-agent-bridge.mjs'

const core = makeStudioAgentBridge({})

// Allow for JSON escaping of the source text and base64 expansion of PNGs.
export const sourceBytes = core.source_bytes()
export const requestBytes = core.request_bytes()
export const responseBytes = core.response_bytes()
export const commandTimeout = method => typeof method === 'string' ? core.command_timeout_ms(method) : 15_000

const path = z.string().refine(value => {
  const slash = value.indexOf('/')
  return slash > 0 && validPath(value.slice(0, slash), value.slice(slash + 1))
}, 'Use a project path returned by files.').describe('A path from studio_files, including ios/ or android/.')
const source = z.string().max(sourceBytes).refine(text =>
  text.isWellFormed() && !text.includes('\0') && Buffer.byteLength(text) <= sourceBytes,
  'Use UTF-8 source text up to 256 KiB without NUL characters.')
const expected = z.string().regex(/^[a-f0-9]{64}$/i, 'Use the SHA-256 hex digest from read.')
const coordinate = z.number().nonnegative()
export const tabId = z.string().regex(/^[a-f0-9]{16}$/).optional().describe('Tab ID from studio_tabs. Required with multiple tabs.')

function command(description, fields = {}, readOnly = true) {
  return { description, schema: z.strictObject(fields), readOnly }
}

// Only tabs is answered locally. The tab selector is routing metadata and
// cannot appear in the parameters sent to the Studio page.
export const commands = {
  tabs: command('List the IDs and names of Studio tabs with agent access enabled.'),
  status: command('Show the project and preview status.'),
  files: command('List editable project paths.'),
  read: command('Read one existing source file and its SHA-256 digest.', { path }),
  write: command('Replace an existing file only if expected still matches the digest returned by read.',
    { path, text: source, expected }, false),
  run: command('Build and run the current project in the selected Studio preview.',
    { platform: z.enum(['ios', 'android']) }, false),
  inspect: command('Inspect the visible preview controls.'),
  tap: command('Tap by visible label or by x and y in device logical points.', {
    label: z.string().min(1).max(1024).regex(/\S/).optional(),
    x: coordinate.optional(), y: coordinate.optional(),
  }, false),
  screenshot: command('Capture the Studio preview as a PNG image.'),
  type: command('Type text into the focused preview control.', { text: z.string().min(1).max(16_384) }, false),
  events: command('Read recent preview events.'),
  restart: command('Restart the current preview.', {}, false),
}

export function parseRequest(input) {
  let encoded
  try { encoded = JSON.stringify(input) } catch { throw new Error('Invalid Studio request or tab ID.') }
  if (typeof encoded !== 'string') throw new Error('Invalid Studio request or tab ID.')
  const response = JSON.parse(core.parse_request(encoded))
  if (!response.ok) throw new Error(response.error)
  return { method: response.method, params: response.params, tab: response.tab }
}

// Check the PNG container without inflating untrusted image data.
function validPng(data) {
  if (typeof data !== 'string') return false
  const png = Buffer.from(data, 'base64')
  if (png.length < 45 || png.toString('hex', 0, 16) !== '89504e470d0a1a0a0000000d49484452' ||
      !png.readUInt32BE(16) || !png.readUInt32BE(20) || png.toString('base64') !== data) return false
  let pixels = false
  for (let at = 8; at + 12 <= png.length;) {
    const length = png.readUInt32BE(at), end = at + 8 + length
    if (end + 4 > png.length || crc32(png.subarray(at + 4, end)) !== png.readUInt32BE(end)) return false
    const type = png.toString('latin1', at + 4, at + 8)
    if (type === 'IDAT' && length) pixels = true
    if (type === 'IEND') return pixels && !length && end + 4 === png.length
    at = end + 4
  }
  return false
}

export function validateResult(method, result) {
  if (method === 'read') {
    let encoded
    try { encoded = JSON.stringify(result) } catch { encoded = undefined }
    const digest = typeof result?.text === 'string'
      ? createHash('sha256').update(result.text).digest('hex')
      : ''
    if (typeof encoded !== 'string' || !core.read_result_valid(encoded, digest)) {
      throw new Error('Invalid Studio source or SHA-256 digest.')
    }
  }
  if (method === 'screenshot' && !validPng(result?.base64)) throw new Error('Invalid Studio PNG screenshot.')
  return result
}

// MCP tool result blocks are formatted by the Wasm bridge engine as well.
export function toolResponse(method, result) {
  let encoded
  try { encoded = JSON.stringify(result) } catch { encoded = undefined }
  return JSON.parse(core.tool_response(method, typeof encoded === 'string' ? encoded : 'null'))
}

export function toolError(error) {
  return JSON.parse(core.tool_error(error instanceof Error ? error.message : String(error)))
}
