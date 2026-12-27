// Synchronous WebAssembly host runtime for Blood modules compiled with
// `blood build <pkg> --target wasm32-unknown-unknown --emit cdylib`.
// Drop-in compatible with the runtime/wasm/*.mjs module contract (cells, bytes,
// raw, typed JS<->Wasm marshalling, and UTF-8 byte-slice passing).
const encoder = typeof TextEncoder === 'function' ? new TextEncoder() : null
const decoder = typeof TextDecoder === 'function' ? new TextDecoder() : null

function unpack(encoded) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(encoded)
  if (typeof atob === 'function') return Uint8Array.from(atob(encoded), c => c.charCodeAt(0))
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  const out = new Uint8Array((encoded.replace(/=+$/, '').length * 3) >> 2)
  let n = 0, bits = 0, offset = 0
  for (const c of encoded) {
    if (c === '=') break
    n = (n << 6) | alphabet.indexOf(c)
    bits += 6
    if (bits >= 8) out[offset++] = n >> (bits -= 8)
  }
  return out
}

function encodeUtf8(value) {
  if (typeof value === 'string') {
    if (encoder) return encoder.encode(value)
    return Uint8Array.from(unescape(encodeURIComponent(value)), c => c.charCodeAt(0))
  }
  if (ArrayBuffer.isView(value) && value.BYTES_PER_ELEMENT === 1) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  }
  throw new TypeError('Blood expects a string or byte view')
}

function decodeUtf8(view) {
  if (view.length === 0) return ''
  if (decoder) return decoder.decode(view)
  return decodeURIComponent(Array.from(view, v => '%' + v.toString(16).padStart(2, '0')).join(''))
}

function toUnsignedJs(n) {
  return n < 0n ? Number(BigInt.asUintN(64, n)) : Number(n)
}

function toBigIntArg(v) {
  if (typeof v === 'bigint') return v
  if (typeof v === 'boolean') return v ? 1n : 0n
  if (v === undefined || v === null) return 0n
  return BigInt(Math.trunc(v))
}

/**
 * Create a synchronous Blood Wasm module factory.
 *
 * @param {string} encoded Base64-encoded wasm32 cdylib bytes
 * @param {{
 *   name?: string,
 *   ws?: { kind: 'cells' | 'bytes', count: number } | null,
 *   scratchBytes?: number,
 *   outBytes?: number,
 *   imports?: Array<{ name: string, params: string[], ret: string, out?: boolean }>,
 *   exports?: Array<{ name: string, wasm?: string, params: string[], ret: string, ws?: boolean }>,
 * }} abi
 * @returns {(host?: Record<string, Function>) => any}
 */
export function bloodModule(encoded, abi = {}) {
  let module
  const importSpecs = abi.imports ?? []
  const exportSpecs = abi.exports ?? []
  const wsSpec = abi.ws ?? null
  const scratchCap = abi.scratchBytes ?? 65536
  const outCap = abi.outBytes ?? 65536

  return (host = {}) => {
    module ??= new WebAssembly.Module(unpack(encoded))

    let raw
    let cachedBuf = null
    let memU8 = null
    let wsPtr = 0
    let wsByteLen = 0
    let wsCells = undefined
    let wsBytes = undefined
    let scratchPtr = 0
    let scratchPos = 0
    let outPtr = 0

    function refreshMemory() {
      const buf = raw.memory?.buffer
      if (!buf || buf === cachedBuf) return
      cachedBuf = buf
      memU8 = new Uint8Array(buf)
      if (wsSpec && wsPtr) {
        wsBytes = new Uint8Array(buf, wsPtr, wsByteLen)
        wsCells = new BigUint64Array(buf, wsPtr, wsByteLen >>> 3)
      }
    }

    function readSlice(ptr, len) {
      refreshMemory()
      const p = ptr >>> 0
      const n = len >>> 0
      if (p + n > memU8.length) throw new RangeError('Invalid Blood slice')
      return decodeUtf8(memU8.subarray(p, p + n))
    }

    function writeScratch(value) {
      const data = encodeUtf8(value)
      const len = data.length
      if (len === 0) return [scratchPtr, 0]
      if (scratchPos + len > scratchCap) {
        throw new RangeError('Blood input scratch exceeded ' + scratchCap + ' bytes')
      }
      refreshMemory()
      const p = scratchPtr + scratchPos
      memU8.set(data, p)
      scratchPos += len
      return [p, len]
    }

    function writeOutSlice(ptr, cap, value) {
      const data = encodeUtf8(value ?? '')
      const limit = cap >>> 0
      const p = ptr >>> 0
      refreshMemory()
      if (data.length > limit) {
        memU8.set(data.subarray(0, limit), p)
        return limit | 0
      }
      memU8.set(data, p)
      return data.length | 0
    }

    function fromWasmVal(type, v) {
      switch (type) {
        case 'u64': return toUnsignedJs(v)
        case 'i64': return Number(v)
        case 'u32': return v >>> 0
        case 'i32': return v | 0
        case 'f64': return Number(v)
        case 'bool': return !!v
        case 'unit': return undefined
        default: throw new TypeError('Unknown Blood type: ' + type)
      }
    }

    function toWasmVal(type, v) {
      switch (type) {
        case 'u64':
        case 'i64': return toBigIntArg(v)
        case 'u32': return (v >>> 0) | 0
        case 'i32': return v | 0
        case 'f64': return Number(v ?? 0)
        case 'bool': return v ? 1 : 0
        case 'unit': return undefined
        default: throw new TypeError('Unknown Blood type: ' + type)
      }
    }

    function wrapImport(spec, invoke) {
      const params = spec.params
      const ret = spec.ret
      const hasOut = !!spec.out
      return (...wasmArgs) => {
        const jsArgs = []
        let wi = 0
        for (let i = 0; i < params.length; i++) {
          const t = params[i]
          if (t === 'bytes') {
            const p = wasmArgs[wi++]
            const n = wasmArgs[wi++]
            jsArgs.push(readSlice(p, n))
          } else {
            jsArgs.push(fromWasmVal(t, wasmArgs[wi++]))
          }
        }
        if (hasOut) {
          const outP = wasmArgs[wi++]
          const outLen = wasmArgs[wi++]
          const res = invoke(...jsArgs)
          return writeOutSlice(outP, outLen, res)
        }
        const res = invoke(...jsArgs)
        if (ret === 'unit') return undefined
        return toWasmVal(ret, res)
      }
    }

    function wrapExport(spec, fn) {
      const params = spec.params
      const ret = spec.ret
      const passWs = !!spec.ws && !!wsSpec
      const returnsBytes = ret === 'bytes'
      const hasBytesParam = params.includes('bytes')
      const wsLen = wsSpec ? wsSpec.count : 0

      return (...jsArgs) => {
        const mark = scratchPos
        try {
          const wasmArgs = []
          if (passWs) {
            wasmArgs.push(wsPtr, wsLen)
          }
          for (let i = 0; i < params.length; i++) {
            const t = params[i]
            const v = jsArgs[i]
            if (t === 'bytes') {
              const [p, n] = writeScratch(v)
              wasmArgs.push(p, n)
            } else {
              wasmArgs.push(toWasmVal(t, v))
            }
          }
          if (returnsBytes) {
            wasmArgs.push(outPtr, outCap)
            const written = fn(...wasmArgs) >>> 0
            return readSlice(outPtr, written)
          }
          const res = fn(...wasmArgs)
          if (ret === 'unit') return undefined
          return fromWasmVal(ret, res)
        } finally {
          if (hasBytesParam) scratchPos = mark
        }
      }
    }

    const env = Object.create(null)
    for (const spec of importSpecs) {
      const invoke = host[spec.name]
      if (typeof invoke !== 'function') {
        throw new TypeError('Missing Blood host service ' + spec.name)
      }
      env[spec.name] = wrapImport(spec, invoke)
    }

    const instance = new WebAssembly.Instance(module, { env })
    raw = instance.exports
    if (typeof raw.__wasm_call_ctors === 'function') {
      raw.__wasm_call_ctors()
    }

    if (wsSpec && wsSpec.count > 0) {
      wsByteLen = wsSpec.kind === 'cells' ? wsSpec.count * 8 : wsSpec.count
      wsPtr = raw.blood_alloc(wsByteLen, 16) >>> 0
      if (!wsPtr) throw new Error('Failed to allocate Blood workspace (' + wsByteLen + ' bytes)')
      refreshMemory()
      wsBytes.fill(0)
    }

    const needsScratch = exportSpecs.some(s => s.params.includes('bytes'))
    if (needsScratch && scratchCap > 0) {
      scratchPtr = raw.blood_alloc(scratchCap, 16) >>> 0
      if (!scratchPtr) throw new Error('Failed to allocate Blood input scratch')
    }

    const needsOut = exportSpecs.some(s => s.ret === 'bytes')
    if (needsOut && outCap > 0) {
      outPtr = raw.blood_alloc(outCap, 16) >>> 0
      if (!outPtr) throw new Error('Failed to allocate Blood output buffer')
    }

    refreshMemory()

    const api = {
      raw,
      get cells() {
        refreshMemory()
        return wsCells
      },
      get bytes() {
        refreshMemory()
        return wsBytes
      },
      blood: true,
    }

    for (const spec of exportSpecs) {
      const wasmName = spec.wasm ?? spec.name
      const fn = raw[wasmName]
      if (typeof fn !== 'function') {
        throw new Error('Missing Blood Wasm export ' + wasmName)
      }
      if (spec.name in api) {
        throw new Error('Reserved Blood binding ' + spec.name)
      }
      api[spec.name] = wrapExport(spec, fn)
    }

    return api
  }
}
