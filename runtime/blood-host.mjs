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

function encodeUtf8StringInto(s, dest, p, maxBytes) {
  let w = 0
  for (let i = 0, len = s.length; i < len; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) {
      if (w >= maxBytes) return -1
      dest[p + w++] = c
    } else if (c < 0x800) {
      if (w + 2 > maxBytes) return -1
      dest[p + w++] = 0xC0 | (c >> 6)
      dest[p + w++] = 0x80 | (c & 0x3F)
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
        if (w + 4 > maxBytes) return -1
        dest[p + w++] = 0xF0 | (cp >> 18)
        dest[p + w++] = 0x80 | ((cp >> 12) & 0x3F)
        dest[p + w++] = 0x80 | ((cp >> 6) & 0x3F)
        dest[p + w++] = 0x80 | (cp & 0x3F)
      } else {
        if (w + 3 > maxBytes) return -1
        dest[p + w++] = 0xE0 | (cp >> 12)
        dest[p + w++] = 0x80 | ((cp >> 6) & 0x3F)
        dest[p + w++] = 0x80 | (cp & 0x3F)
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
  const value = Number(n)
  if (value >= 0) return value
  return Number(BigInt.asUintN(64, n))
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
  if (!factoriesEnabled) return null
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
  const resultLines = inIndent => {
    if (returnsBytes) return [
      `${inIndent}const written = ${call} >>> 0`,
      `${inIndent}return R(outPtr, written)`,
    ]
    if (ret === 'unit') return [`${inIndent}${call}`, `${inIndent}return undefined`]
    return [`${inIndent}return ${fromWasmResultExpr(ret, call)}`]
  }
  lines.push(...resultLines(indent))
  if (hasBytes) {
    lines.push('} finally {')
    lines.push('  S.pos = mark')
    lines.push('}')
  }

  // Specialized fast path for exports whose only bytes parameter is first:
  // short ASCII strings are copied straight into scratch without a call to W.
  const byteCount = params.reduce((n, t) => n + (t === 'bytes' ? 1 : 0), 0)
  let fast
  if (byteCount === 1 && params[0] === 'bytes') {
    const fastArgs = []
    if (passWs) fastArgs.push('wsPtr', 'wsLen')
    fastArgs.push('fp0', 'fl0')
    for (let i = 1; i < params.length; i++) fastArgs.push(toWasmArgExpr(params[i], `a${i}`))
    if (returnsBytes) fastArgs.push('outPtr', 'outCap')
    const fastCall = `fn(${fastArgs.join(', ')})`
    const fastResult = returnsBytes
      ? [
          `const written = ${fastCall} >>> 0`,
          `return R(outPtr, written)`,
        ]
      : ret === 'unit'
        ? [`${fastCall}`, `return undefined`]
        : [`return ${fromWasmResultExpr(ret, fastCall)}`]
    fast = [
      'const fs0 = a0',
      'if (typeof fs0 === \'string\') {',
      '  const fl0 = fs0.length',
      '  const fm = S.pos',
      '  if (fl0 > 0 && fl0 <= 256 && fm + fl0 <= S.cap) {',
      '    const fbuf = M.buffer',
      '    if (fbuf !== S.buf) S.sync(fbuf)',
      '    const fp0 = S.ptr + fm',
      '    const fu8 = S.view',
      '    let fi = 0',
      '    for (; fi < fl0; fi++) {',
      '      const fc = fs0.charCodeAt(fi)',
      '      if (fc >= 0x80) break',
      '      fu8[fp0 + fi] = fc',
      '    }',
      '    if (fi === fl0) {',
      '      S.pos = fm + fl0',
      '      try {',
      ...fastResult.map(l => '        ' + l),
      '      } finally {',
      '        S.pos = fm',
      '      }',
      '    }',
      '  }',
      '}',
    ]
  }

  const allLines = fast ? [...fast, ...lines] : lines
  const argList = params.map((_, i) => `a${i}`).join(', ')
  const body = `return function(${argList}) {\n${allLines.join('\n')}\n}`
  const factory = compileWrapper(
    ['fn', 'wsPtr', 'wsLen', 'outPtr', 'outCap', 'W', 'R', 'S', 'B', 'U', 'M'],
    body
  )
  exportFactoryCache.set(key, factory)
  return factory
}

function importFactory(params, ret, hasOut) {
  if (!factoriesEnabled) return null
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
  const hasImports = importSpecs.length > 0
  const wsByteLenTotal = wsSpec && wsSpec.count > 0
    ? (wsSpec.kind === 'cells' ? wsSpec.count * 8 : wsSpec.count)
    : 0
  const needsScratch = exportSpecs.some(s => s.params.includes('bytes'))
  const needsOut = exportSpecs.some(s => s.ret === 'bytes')

  return (host = {}, options = {}) => {
    module ??= new WebAssembly.Module(unpack(encoded))

    const recoverOnThrow = options.recoverOnThrow ?? true
    const reentrantWsBytes = options.reentrantWsBytes ?? wsByteLenTotal
    const reentrantExtra = options.reentrantExtra ?? null
    const reentrant = hasImports && (options.reentrant ?? (wsByteLenTotal <= 65536 || options.reentrantWsBytes != null))

    function syncByteCount() {
      if (wsByteLenTotal <= 0) return 0
      const n = typeof reentrantWsBytes === 'function' ? (reentrantWsBytes() >>> 0) : reentrantWsBytes
      return n > wsByteLenTotal ? wsByteLenTotal : n
    }

    function createSlot() {
      let raw
      let memory = null
      let cachedBuf = null
      let memU8 = null
      let wsPtr = 0
      let wsCells = undefined
      let wsBytes = undefined
      let wsFloats = undefined
      let scratchPtr = 0
      const scratchState = { pos: 0, p: 0, ptr: 0, cap: scratchCap, buf: null, view: null, sync: refreshMemory }
      let outPtr = 0
      const asciiCodes = new Array(64)

      function refreshMemory(buf = memory?.buffer) {
        if (!buf || buf === cachedBuf) return
        cachedBuf = buf
        memU8 = new Uint8Array(buf)
        scratchState.buf = buf
        scratchState.view = memU8
        if (wsSpec && wsPtr) {
          wsBytes = new Uint8Array(buf, wsPtr, wsByteLenTotal)
          wsCells = new BigUint64Array(buf, wsPtr, wsByteLenTotal >>> 3)
          wsFloats = new Float64Array(buf, wsPtr, wsByteLenTotal >>> 3)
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
          const remaining = scratchCap - pos
          if (remaining <= 0) {
            throw new RangeError('Blood input scratch exceeded ' + scratchCap + ' bytes')
          }
          if (encoder) {
            const buf = memory?.buffer
            if (buf !== cachedBuf) refreshMemory(buf)
            const p = scratchPtr + pos
            if (slen <= 256 && slen <= remaining) {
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
            const len = encodeUtf8StringInto(s, memU8, p, remaining)
            if (len < 0) {
              throw new RangeError('Blood input scratch exceeded ' + scratchCap + ' bytes')
            }
            scratchState.pos = pos + len
            scratchState.p = p
            return len
          }
        }
        if (ArrayBuffer.isView(value) && value.BYTES_PER_ELEMENT === 1) {
          const len = value.byteLength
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
          memU8.set(value, p)
          scratchState.pos = pos + len
          scratchState.p = p
          return len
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
        let synced = false
        if (typeof value === 'string' && value.length <= 256) {
          const s = value
          const slen = s.length
          const limit = cap >>> 0
          const p = ptr >>> 0
          const need = slen < limit ? slen : limit
          if (need === 0) return 0
          const buf = memory?.buffer
          if (buf !== cachedBuf) refreshMemory(buf)
          synced = true
          if (p + need <= memU8.length) {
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
        if (limit === 0 || data.length === 0) return 0
        const p = ptr >>> 0
        if (!synced) {
          const buf = memory?.buffer
          if (buf !== cachedBuf) refreshMemory(buf)
        }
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
            writeScratch, readSlice, scratchState, toBigIntArg, toUnsignedJs, memory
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

      if (wsByteLenTotal > 0) {
        wsPtr = raw.blood_alloc(wsByteLenTotal, 16) >>> 0
        if (!wsPtr) throw new Error('Failed to allocate Blood workspace (' + wsByteLenTotal + ' bytes)')
        refreshMemory()
        if (zeroWorkspace) wsBytes.fill(0)
      }

      if (needsScratch && scratchCap > 0) {
        scratchPtr = raw.blood_alloc(scratchCap, 16) >>> 0
        if (!scratchPtr) throw new Error('Failed to allocate Blood input scratch')
        scratchState.ptr = scratchPtr
      }

      if (needsOut && outCap > 0) {
        outPtr = raw.blood_alloc(outCap, 16) >>> 0
        if (!outPtr) throw new Error('Failed to allocate Blood output buffer')
      }

      refreshMemory()
      scratchState.ptr = scratchPtr
      scratchState.buf = cachedBuf
      scratchState.view = memU8

      const fns = new Array(exportSpecs.length)
      for (let i = 0; i < exportSpecs.length; i++) {
        const spec = exportSpecs[i]
        const wasmName = spec.wasm ?? spec.name
        const fn = raw[wasmName]
        if (typeof fn !== 'function') {
          throw new Error('Missing Blood Wasm export ' + wasmName)
        }
        fns[i] = wrapExport(spec, fn)
      }

      return {
        raw,
        fns,
        sync() {
          const buf = memory?.buffer
          if (buf !== cachedBuf) refreshMemory(buf)
        },
        get wsCells() {
          const buf = memory?.buffer
          if (buf !== cachedBuf) refreshMemory(buf)
          return wsCells
        },
        get wsBytes() {
          const buf = memory?.buffer
          if (buf !== cachedBuf) refreshMemory(buf)
          return wsBytes
        },
        get wsFloats() {
          const buf = memory?.buffer
          if (buf !== cachedBuf) refreshMemory(buf)
          return wsFloats
        },
      }
    }

    const slots = [createSlot()]
    let activeSlot = slots[0]
    let depth = 0

    function replacePrimary(oldSlot) {
      const fresh = createSlot()
      const copyLen = syncByteCount()
      if (copyLen > 0) {
        oldSlot.sync()
        fresh.sync()
        fresh.wsBytes.set(oldSlot.wsBytes.subarray(0, copyLen))
      }
      slots[0] = fresh
      activeSlot = fresh
    }

    const api = {
      get raw() { return activeSlot.raw },
      get cells() { return activeSlot.wsCells },
      get bytes() { return activeSlot.wsBytes },
      get floats() { return activeSlot.wsFloats },
      blood: true,
    }

    for (let i = 0; i < exportSpecs.length; i++) {
      const spec = exportSpecs[i]
      if (spec.name in api) {
        throw new Error('Reserved Blood binding ' + spec.name)
      }
      if (!hasImports) {
        api[spec.name] = slots[0].fns[i]
        continue
      }
      const ei = i
      const arity = spec.params.length
      const invoke = (slot, a0, a1, a2, a3, rest) => {
        const fn = slot.fns[ei]
        if (rest !== undefined) return fn(...rest)
        if (arity === 0) return fn()
        if (arity === 1) return fn(a0)
        if (arity === 2) return fn(a0, a1)
        if (arity === 3) return fn(a0, a1, a2)
        return fn(a0, a1, a2, a3)
      }
      const dispatch = (a0, a1, a2, a3, rest) => {
        if (depth === 0) {
          const slot = slots[0]
          activeSlot = slot
          depth = 1
          try {
            return invoke(slot, a0, a1, a2, a3, rest)
          } catch (err) {
            if (recoverOnThrow) replacePrimary(slot)
            throw err
          } finally {
            depth = 0
            activeSlot = slots[0]
          }
        }
        if (!reentrant) {
          depth++
          try {
            return invoke(activeSlot, a0, a1, a2, a3, rest)
          } finally {
            depth--
          }
        }
        const prev = activeSlot
        const slotIdx = depth
        let cur = slots[slotIdx]
        if (!cur) cur = slots[slotIdx] = createSlot()
        const syncLen = syncByteCount()
        const extra = reentrantExtra ? reentrantExtra() : null
        if (syncLen > 0 || extra) {
          prev.sync()
          cur.sync()
          if (syncLen > 0) cur.wsBytes.set(prev.wsBytes.subarray(0, syncLen))
          if (extra && extra[1] > 0) cur.wsBytes.set(prev.wsBytes.subarray(extra[0], extra[0] + extra[1]), extra[0])
        }
        activeSlot = cur
        depth = slotIdx + 1
        try {
          const res = invoke(cur, a0, a1, a2, a3, rest)
          const backLen = syncByteCount()
          if (backLen > 0 || extra) {
            cur.sync()
            prev.sync()
            if (backLen > 0) prev.wsBytes.set(cur.wsBytes.subarray(0, backLen))
            if (extra && extra[1] > 0) prev.wsBytes.set(cur.wsBytes.subarray(extra[0], extra[0] + extra[1]), extra[0])
          }
          return res
        } catch (err) {
          slots[slotIdx] = null
          throw err
        } finally {
          depth = slotIdx
          activeSlot = prev
        }
      }
      if (arity === 0) api[spec.name] = () => dispatch()
      else if (arity === 1) api[spec.name] = a0 => dispatch(a0)
      else if (arity === 2) api[spec.name] = (a0, a1) => dispatch(a0, a1)
      else if (arity === 3) api[spec.name] = (a0, a1, a2) => dispatch(a0, a1, a2)
      else if (arity === 4) api[spec.name] = (a0, a1, a2, a3) => dispatch(a0, a1, a2, a3)
      else api[spec.name] = (...args) => dispatch(0, 0, 0, 0, args)
    }

    return api
  }
}
