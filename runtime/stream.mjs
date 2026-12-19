import makeStream from './wasm/stream.mjs'
import { oilRefs } from './oil-refs.mjs'
import { engineRules } from './engines.mjs'
import { library as buildPolicy } from './library.mjs'
import { platformMask, supportsPlatform } from './platforms.mjs'
import { byId } from './devices.mjs'

// The optional emulator has its own workspace. Browser-native sessions never
// instantiate it. Only headers are staged here, payloads stay in socket memory.
const { refs, pin, access, methods, call: streamCall, value: streamValue } = oilRefs({ preserveNull: true })
let wire
export const streamRules = () => wire ??= makeStream({
  ...access, ...methods,
  fail: i => { throw new Error(refs[i]) },
  is_non_null_object: i => typeof refs[i] === 'object' && refs[i] !== null,
  uint_val: i => Number.isSafeInteger(refs[i]) && refs[i] >= 0 ? refs[i] : 9007199254740992,
  unit_fixed: i => { const v = refs[i]; return Number.isFinite(v) && v >= 0 && v <= 1 ? Math.round(v * 1e9) : 1e9 + 1 },
  engine_key: i => engineRules.engine_key(refs[i], true),
  allowed_web: (id, engine, app) => buildPolicy.allowed_build(refs[id], refs[engine], 'web', true, platformMask(refs[app])),
  supports_android: app => supportsPlatform(refs[app], 'android'),
  catalog_id: id => buildPolicy.catalog_id(refs[id]),
  device_by_id: id => pin(byId.get(refs[id])),
  parse_json: i => { try { return pin(JSON.parse(refs[i])) } catch { return 0 } },
  to_json: i => pin(JSON.stringify(refs[i])),
  wire_bytes: n => pin(Buffer.from(wire.bytes.subarray(0, n))),
  call_fn1: (f, a) => { refs[f](refs[a]) },
  call_fn2: (f, a, b) => { refs[f](refs[a], refs[b]) },
})
export { streamCall, streamValue }

export function packets(codec, onSize, onFrame) {
  const oil = streamRules()
  let need = 4, pending, filled = 0
  return chunk => {
    while (chunk.length) {
      let input = chunk
      if (pending || chunk.length < need) {
        pending ??= Buffer.allocUnsafe(need)
        const n = Math.min(chunk.length, need - filled)
        pending.set(chunk.subarray(0, n), filled)
        if ((filled += n) < need) return
        chunk = chunk.subarray(n); input = pending; pending = undefined; filled = 0
      }
      let size = need
      if (need <= 12) {
        oil.bytes.set(input.subarray(0, need))
        if ((size = oil.packet_header(need, codec)) > input.length) {
          (pending = Buffer.allocUnsafe(size)).set(input)
          filled = input.length; need = size
          if (input === chunk) return
          continue
        }
      }
      need = 12
      const step = streamCall(oil.packet_emit, size, input, onSize, onFrame)
      if (input === chunk) chunk = chunk.subarray(step)
    }
  }
}

const packet = length => length ? Buffer.from(streamRules().bytes.subarray(0, length)) : undefined
export const touchPacket = (msg, width, height) => packet(streamCall(streamRules().pack_touch, msg, width, height))
export const keyPacket = (code, up) => packet(streamCall(streamRules().pack_key, code, up))
