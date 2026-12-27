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

function utf8ByteLength(s) {
  let n = 0
  for (let i = 0, len = s.length; i < len; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xD800 && c <= 0xDBFF && i + 1 < len) {
      const d = s.charCodeAt(i + 1)
      if (d >= 0xDC00 && d <= 0xDFFF) { n += 4; i++ }
      else n += 3
    } else n += 3
  }
  return n
}

function encodeUtf8StringInto(s, dest, p, maxBytes) {
  let w = 0
  for (let i = 0, len = s.length; i < len; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) {
      if (w >= maxBytes) break
      dest[p + w++] = c
    } else if (c < 0x800) {
      if (w + 2 <= maxBytes) {
        dest[p + w++] = 0xC0 | (c >> 6)
        dest[p + w++] = 0x80 | (c & 0x3F)
      } else {
        if (w < maxBytes) dest[p + w++] = 0xC0 | (c >> 6)
        break
      }
    } else {
      let cp = c
      if (c >= 0xD800 && c <= 0xDBFF && i + 1 < len) {
        const d = s.charCodeAt(i + 1)
        if (d >= 0xDC00 && d <= 0xDFFF) {
          cp = 0x10000 + ((c - 0xD800) << 10) + (d - 0xDC00)
          i++
        } else cp = 0xFFFD
      } else if (c >= 0xD800 && c <= 0xDFFF) {
        cp = 0xFFFD
      }
      if (cp >= 0x10000) {
        const b0 = 0xF0 | (cp >> 18)
        const b1 = 0x80 | ((cp >> 12) & 0x3F)
        const b2 = 0x80 | ((cp >> 6) & 0x3F)
        const b3 = 0x80 | (cp & 0x3F)
        if (w + 4 <= maxBytes) {
          dest[p + w++] = b0
          dest[p + w++] = b1
          dest[p + w++] = b2
          dest[p + w++] = b3
        } else {
          if (w < maxBytes) dest[p + w++] = b0
          if (w < maxBytes) dest[p + w++] = b1
          if (w < maxBytes) dest[p + w++] = b2
          if (w < maxBytes) dest[p + w++] = b3
          break
        }
      } else {
        const b0 = 0xE0 | (cp >> 12)
        const b1 = 0x80 | ((cp >> 6) & 0x3F)
        const b2 = 0x80 | (cp & 0x3F)
        if (w + 3 <= maxBytes) {
          dest[p + w++] = b0
          dest[p + w++] = b1
          dest[p + w++] = b2
        } else {
          if (w < maxBytes) dest[p + w++] = b0
          if (w < maxBytes) dest[p + w++] = b1
          if (w < maxBytes) dest[p + w++] = b2
          break
        }
      }
    }
  }
  return w
}

function importParamConverter(type) {
  switch (type) {
    case 'u64': return v => toUnsignedJs(v)
    case 'i64': return v => Number(v)
    case 'u32': return v => v >>> 0
    case 'i32': return v => v | 0
    case 'f64': return v => Number(v)
    case 'bool': return v => !!v
    case 'unit': return () => undefined
    default: return null
  }
}

function importResultFinisher(ret) {
  switch (ret) {
    case 'unit': return () => undefined
    case 'u64':
    case 'i64': return res => toBigIntArg(res)
    case 'u32': return res => (res >>> 0) | 0
    case 'i32': return res => res | 0
    case 'f64': return res => Number(res ?? 0)
    case 'bool': return res => res ? 1 : 0
    default: return null
  }
}

function makeImportFallback(params, ret, hasOut, invoke, readSlice, writeOutSlice) {
  if (hasOut) return null
  const n = params.length
  if (n > 3) return null
  const finish = importResultFinisher(ret)
  if (!finish) return null
  const b0 = n > 0 && params[0] === 'bytes'
  const b1 = n > 1 && params[1] === 'bytes'
  const b2 = n > 2 && params[2] === 'bytes'
  let c0, c1, c2
  if (n > 0 && !b0) { c0 = importParamConverter(params[0]); if (!c0) return null }
  if (n > 1 && !b1) { c1 = importParamConverter(params[1]); if (!c1) return null }
  if (n > 2 && !b2) { c2 = importParamConverter(params[2]); if (!c2) return null }
  if (n === 0) {
    return function() { return finish(invoke()) }
  }
  if (n === 1) {
    if (b0) return function(a0, a1) { return finish(invoke(readSlice(a0, a1))) }
    return function(a0) { return finish(invoke(c0(a0))) }
  }
  if (n === 2) {
    if (b0 && b1) return function(a0, a1, a2, a3) { return finish(invoke(readSlice(a0, a1), readSlice(a2, a3))) }
    if (b0) return function(a0, a1, a2) { return finish(invoke(readSlice(a0, a1), c1(a2))) }
    if (b1) return function(a0, a1, a2) { return finish(invoke(c0(a0), readSlice(a1, a2))) }
    return function(a0, a1) { return finish(invoke(c0(a0), c1(a1))) }
  }
  if (b0 && b1 && b2) return function(a0, a1, a2, a3, a4, a5) { return finish(invoke(readSlice(a0, a1), readSlice(a2, a3), readSlice(a4, a5))) }
  if (b0 && b1) return function(a0, a1, a2, a3, a4) { return finish(invoke(readSlice(a0, a1), readSlice(a2, a3), c2(a4))) }
  if (b0 && b2) return function(a0, a1, a2, a3, a4) { return finish(invoke(readSlice(a0, a1), c1(a2), readSlice(a3, a4))) }
  if (b1 && b2) return function(a0, a1, a2, a3, a4) { return finish(invoke(c0(a0), readSlice(a1, a2), readSlice(a3, a4))) }
  if (b0) return function(a0, a1, a2, a3) { return finish(invoke(readSlice(a0, a1), c1(a2), c2(a3))) }
  if (b1) return function(a0, a1, a2, a3) { return finish(invoke(c0(a0), readSlice(a1, a2), c2(a3))) }
  if (b2) return function(a0, a1, a2, a3) { return finish(invoke(c0(a0), c1(a1), readSlice(a2, a3))) }
  return function(a0, a1, a2) { return finish(invoke(c0(a0), c1(a1), c2(a2))) }
}

function toUnsignedJs(n) {
  return n < 0n ? Number(BigInt.asUintN(64, n)) : Number(n)
}

function toBigIntArg(v) {
  if (typeof v === 'number') return BigInt(Math.trunc(v))
  if (typeof v === 'bigint') return v
  if (typeof v === 'boolean') return v ? 1n : 0n
  if (v == null) return 0n
  return BigInt(Math.trunc(v))
}

const VALUE_TYPES = new Set(['u64', 'i64', 'u32', 'i32', 'f64', 'bool', 'unit'])
const exportFactoryCache = new Map()
const importFactoryCache = new Map()
let factoriesEnabled = true

function toWasmArgExpr(type, v) {
  switch (type) {
    case 'u64':
    case 'i64': return `B(${v})`
    case 'u32': return `((${v} >>> 0) | 0)`
    case 'i32': return `(${v} | 0)`
    case 'f64': return `Number(${v} ?? 0)`
    case 'bool': return `(${v} ? 1 : 0)`
    case 'unit': return 'undefined'
  }
}

function fromWasmResultExpr(type, call) {
  switch (type) {
    case 'u64': return `U(${call})`
    case 'i64': return `Number(${call})`
    case 'u32': return `(${call} >>> 0)`
    case 'i32': return `(${call} | 0)`
    case 'f64': return `Number(${call})`
    case 'bool': return `!!(${call})`
  }
}

function fromWasmArgExpr(type, v) {
  switch (type) {
    case 'u64': return `U(${v})`
    case 'i64': return `Number(${v})`
    case 'u32': return `(${v} >>> 0)`
    case 'i32': return `(${v} | 0)`
    case 'f64': return `Number(${v})`
    case 'bool': return `!!${v}`
    case 'unit': return 'undefined'
  }
}

function toWasmResultExpr(type, v) {
  switch (type) {
    case 'u64':
    case 'i64': return `B(${v})`
    case 'u32': return `((${v} >>> 0) | 0)`
    case 'i32': return `(${v} | 0)`
    case 'f64': return `Number(${v} ?? 0)`
    case 'bool': return `${v} ? 1 : 0`
    case 'unit': return 'undefined'
  }
}

function compileWrapper(args, body) {
  if (!factoriesEnabled) return null
  try {
    return new Function(...args, body)
  } catch {
    // CSPs without unsafe-eval still use the checked generic wrappers.
    factoriesEnabled = false
    return null
  }
}

function exportFactory(passWs, returnsBytes, params, ret) {
  for (let i = 0; i < params.length; i++) {
    const t = params[i]
    if (t !== 'bytes' && !VALUE_TYPES.has(t)) return null
  }
  if (!returnsBytes && !VALUE_TYPES.has(ret)) return null
  const key = (passWs ? '1' : '0') + (returnsBytes ? '1' : '0') + '\0' + params.join(',') + '\0' + ret
  if (exportFactoryCache.has(key)) return exportFactoryCache.get(key)

  const hasBytes = params.includes('bytes')
  const callArgs = []
  const lines = []
  if (passWs) callArgs.push('wsPtr', 'wsLen')
  let indent = ''
  if (hasBytes) {
    lines.push('const mark = S.pos')
    lines.push('try {')
    indent = '  '
    for (let i = 0; i < params.length; i++) {
      const t = params[i]
      if (t === 'bytes') {
        lines.push(`${indent}const l${i} = W(a${i})`)
        lines.push(`${indent}const p${i} = S.p`)
        callArgs.push(`p${i}`, `l${i}`)
      } else {
        lines.push(`${indent}const w${i} = ${toWasmArgExpr(t, `a${i}`)}`)
        callArgs.push(`w${i}`)
      }
    }
  } else {
    for (let i = 0; i < params.length; i++) {
      callArgs.push(toWasmArgExpr(params[i], `a${i}`))
    }
  }
  if (returnsBytes) callArgs.push('outPtr', 'outCap')
  const call = `fn(${callArgs.join(', ')})`
  if (returnsBytes) {
    lines.push(`${indent}const written = ${call} >>> 0`)
    lines.push(`${indent}return R(outPtr, written)`)
  } else if (ret === 'unit') {
    lines.push(`${indent}${call}`)
    lines.push(`${indent}return undefined`)
  } else {
    lines.push(`${indent}return ${fromWasmResultExpr(ret, call)}`)
  }
  if (hasBytes) {
    lines.push('} finally {')
    lines.push('  S.pos = mark')
    lines.push('}')
  }
  const argList = params.map((_, i) => `a${i}`).join(', ')
  const body = `return function(${argList}) {\n${lines.join('\n')}\n}`
  const factory = compileWrapper(
    ['fn', 'wsPtr', 'wsLen', 'outPtr', 'outCap', 'W', 'R', 'S', 'B', 'U'],
    body
  )
  exportFactoryCache.set(key, factory)
  return factory
}

function importFactory(params, ret, hasOut) {
  for (let i = 0; i < params.length; i++) {
    const t = params[i]
    if (t !== 'bytes' && !VALUE_TYPES.has(t)) return null
  }
  if (!hasOut && ret !== 'unit' && !VALUE_TYPES.has(ret)) return null
  const key = (hasOut ? '1' : '0') + '\0' + params.join(',') + '\0' + ret
  if (importFactoryCache.has(key)) return importFactoryCache.get(key)

  const wasmArgs = []
  const callArgs = []
  for (let i = 0; i < params.length; i++) {
    const t = params[i]
    if (t === 'bytes') {
      const p = `w${wasmArgs.length}`
      wasmArgs.push(p)
      const n = `w${wasmArgs.length}`
      wasmArgs.push(n)
      callArgs.push(`R(${p}, ${n})`)
    } else {
      const a = `w${wasmArgs.length}`
      wasmArgs.push(a)
      callArgs.push(fromWasmArgExpr(t, a))
    }
  }
  const lines = []
  if (hasOut) {
    const outP = `w${wasmArgs.length}`
    wasmArgs.push(outP)
    const outLen = `w${wasmArgs.length}`
    wasmArgs.push(outLen)
    lines.push(`return O(${outP}, ${outLen}, invoke(${callArgs.join(', ')}))`)
  } else if (ret === 'unit') {
    lines.push(`invoke(${callArgs.join(', ')})`)
    lines.push('return undefined')
  } else {
    lines.push(`const res = invoke(${callArgs.join(', ')})`)
    lines.push(`return ${toWasmResultExpr(ret, 'res')}`)
  }
  const body = `return function(${wasmArgs.join(', ')}) {\n${lines.join('\n')}\n}`
  const factory = compileWrapper(['invoke', 'R', 'O', 'B', 'U'], body)
  importFactoryCache.set(key, factory)
  return factory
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
 *   zeroWorkspace?: boolean,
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
  const zeroWorkspace = !!abi.zeroWorkspace

  return (host = {}) => {
    module ??= new WebAssembly.Module(unpack(encoded))

    let raw
    let memory = null
    let cachedBuf = null
    let memU8 = null
    let wsPtr = 0
    let wsByteLen = 0
    let wsCells = undefined
    let wsBytes = undefined
    let scratchPtr = 0
    const scratchState = { pos: 0, p: 0 }
    let outPtr = 0
    const asciiCodes = new Array(64)

    function refreshMemory(buf = memory?.buffer) {
      if (!buf || buf === cachedBuf) return
      cachedBuf = buf
      memU8 = new Uint8Array(buf)
      if (wsSpec && wsPtr) {
        wsBytes = new Uint8Array(buf, wsPtr, wsByteLen)
        wsCells = new BigUint64Array(buf, wsPtr, wsByteLen >>> 3)
      }
    }

    function readSlice(ptr, len) {
      const buf = memory?.buffer
      if (buf !== cachedBuf) refreshMemory(buf)
      const p = ptr >>> 0
      const n = len >>> 0
      if (p + n > memU8.length) throw new RangeError('Invalid Blood slice')
      if (n === 0) return ''
      if (n <= 64) {
        let i = 0
        for (; i < n; i++) {
          const b = memU8[p + i]
          if (b >= 0x80) break
          asciiCodes[i] = b
        }
        if (i === n) {
          asciiCodes.length = n
          return String.fromCharCode.apply(null, asciiCodes)
        }
      }
      return decodeUtf8(memU8.subarray(p, p + n))
    }

    function writeScratch(value) {
      if (typeof value === 'string') {
        const s = value
        const slen = s.length
        if (slen === 0) {
          scratchState.p = scratchPtr
          return 0
        }
        const pos = scratchState.pos
        if (slen <= 256) {
          if (pos + slen > scratchCap) {
            throw new RangeError('Blood input scratch exceeded ' + scratchCap + ' bytes')
          }
          const buf = memory?.buffer
          if (buf !== cachedBuf) refreshMemory(buf)
          const p = scratchPtr + pos
          if (p + slen <= memU8.length) {
            let i = 0
            for (; i < slen; i++) {
              const c = s.charCodeAt(i)
              if (c >= 0x80) break
              memU8[p + i] = c
            }
            if (i === slen) {
              scratchState.pos = pos + slen
              scratchState.p = p
              return slen
            }
          }
          if (encoder) {
            const len = utf8ByteLength(s)
            if (pos + len > scratchCap) {
              throw new RangeError('Blood input scratch exceeded ' + scratchCap + ' bytes')
            }
            if (p + len > memU8.length) {
              const data = encodeUtf8(s)
              memU8.set(data, p)
              scratchState.pos = pos + len
              scratchState.p = p
              return len
            }
            encodeUtf8StringInto(s, memU8, p, len)
            scratchState.pos = pos + len
            scratchState.p = p
            return len
          }
        }
      }
      const data = encodeUtf8(value)
      const len = data.length
      if (len === 0) {
        scratchState.p = scratchPtr
        return 0
      }
      const pos = scratchState.pos
      if (pos + len > scratchCap) {
        throw new RangeError('Blood input scratch exceeded ' + scratchCap + ' bytes')
      }
      const buf = memory?.buffer
      if (buf !== cachedBuf) refreshMemory(buf)
      const p = scratchPtr + pos
      memU8.set(data, p)
      scratchState.pos = pos + len
      scratchState.p = p
      return len
    }

    function writeOutSlice(ptr, cap, value) {
      if (typeof value === 'string' && value.length <= 256) {
        const s = value
        const slen = s.length
        const limit = cap >>> 0
        const p = ptr >>> 0
        const need = slen < limit ? slen : limit
        const buf = memory?.buffer
        if (buf !== cachedBuf) refreshMemory(buf)
        if (need === 0) {
          if (p <= memU8.length) return 0
        } else if (p + need <= memU8.length) {
          let i = 0
          for (; i < need; i++) {
            const c = s.charCodeAt(i)
            if (c >= 0x80) break
            memU8[p + i] = c
          }
          if (i === need) return need | 0
        }
      }
      const data = encodeUtf8(value ?? '')
      const limit = cap >>> 0
      const p = ptr >>> 0
      const buf = memory?.buffer
      if (buf !== cachedBuf) refreshMemory(buf)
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
      const factory = importFactory(spec.params, spec.ret, !!spec.out)
      if (factory) {
        return factory(invoke, readSlice, writeOutSlice, toBigIntArg, toUnsignedJs)
      }
      const params = spec.params
      const ret = spec.ret
      const hasOut = !!spec.out
      const fast = makeImportFallback(params, ret, hasOut, invoke, readSlice, writeOutSlice)
      if (fast) return fast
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
      const factory = exportFactory(passWs, returnsBytes, params, ret)
      if (factory) {
        return factory(
          fn, wsPtr, wsSpec ? wsSpec.count : 0, outPtr, outCap,
          writeScratch, readSlice, scratchState, toBigIntArg, toUnsignedJs
        )
      }
      const hasBytesParam = params.includes('bytes')
      const wsLen = wsSpec ? wsSpec.count : 0
      return (...jsArgs) => {
        const mark = scratchState.pos
        try {
          const wasmArgs = []
          if (passWs) wasmArgs.push(wsPtr, wsLen)
          for (let i = 0; i < params.length; i++) {
            const t = params[i]
            const v = jsArgs[i]
            if (t === 'bytes') {
              const n = writeScratch(v)
              wasmArgs.push(scratchState.p, n)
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
          if (hasBytesParam) scratchState.pos = mark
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
    memory = raw.memory ?? null
    if (typeof raw.__wasm_call_ctors === 'function') {
      raw.__wasm_call_ctors()
    }

    if (wsSpec && wsSpec.count > 0) {
      wsByteLen = wsSpec.kind === 'cells' ? wsSpec.count * 8 : wsSpec.count
      wsPtr = raw.blood_alloc(wsByteLen, 16) >>> 0
      if (!wsPtr) throw new Error('Failed to allocate Blood workspace (' + wsByteLen + ' bytes)')
      refreshMemory()
      if (zeroWorkspace) wsBytes.fill(0)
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
        const buf = memory?.buffer
        if (buf !== cachedBuf) refreshMemory(buf)
        return wsCells
      },
      get bytes() {
        const buf = memory?.buffer
        if (buf !== cachedBuf) refreshMemory(buf)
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
