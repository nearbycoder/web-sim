import { swift, swiftCall, swiftValue } from './swift-wasm.mjs'
import { doubleBits } from './oil.mjs'
import { Collections } from './collections.mjs'
import makeCodecs from '../wasm/ios-codecs.mjs'

const codecs = makeCodecs({})
const emptyNull = Object.create(null)
const snakeCache = new Map()
function toCamel(k) {
  let c = snakeCache.get(k)
  if (c === undefined) {
    let converted
    if (typeof k === 'string' && (typeof k.isWellFormed !== 'function' || k.isWellFormed())) {
      try { converted = codecs.convert_from_snake_case(k) } catch {}
    }
    c = converted === undefined ? k.replace(/_([a-z])/g, (_, ch) => ch.toUpperCase()) : converted
    if (snakeCache.size < 4096) snakeCache.set(k, c)
  }
  return c
}
function keyedInput(value, snake) {
  if (!value) return emptyNull
  if (!snake) return value
  let hasUnderscore = false
  for (const k in value) {
    if (Object.hasOwn(value, k) && k.indexOf('_') >= 0) { hasUnderscore = true; break }
  }
  if (!hasUnderscore) return value
  const out = Object.create(null)
  for (const k in value) {
    if (Object.hasOwn(value, k)) out[k.indexOf('_') >= 0 ? toCamel(k) : k] = value[k]
  }
  return out
}

// Model the two words of Foundation.Data. Out-of-line slices keep their
// storage in this simulated process only. This also supports inline literals.
export class Codable extends Collections {
  dataPair(bytes,capacity=bytes.length) {
    if(bytes.length<=14)swift.pack_inline(bytes)
    else this.write(swiftCall(this,swift.prepare_data_storage,bytes.length,capacity),bytes)
    return [swift.cells[360],swift.cells[361]]
  }
  dataBytes(code) {
    if(code===16)return this.read(Number(swift.cells[362]),Number(swift.cells[363]))
    if(code)return swift.bytes.slice(2880,2880+code-1)
    throw new Error('Unsupported Foundation.Data storage')
  }
  data(a=this.reg(0),b=this.reg(1)) {
    return this.dataBytes(swiftCall(this,swift.unpack_data,a,b))
  }
  encodable(value,meta,witness) {
    return swiftValue({guest:this},swift.encode_at,value,meta,witness??0)
  }
  #codingKeysFor(meta) {
    const type = this.typeAt(meta)
    if (type?._codingKeys) return type._codingKeys
    const fields = this.fields(type)
    const keys = fields.map(f => f.name)
    const ck = { keys, stringKey: type?.kind === 17 && keys[0] === 'stringValue' }
    if (type) type._codingKeys = ck
    return ck
  }
  codingKeys(meta) {
    const ck = this.#codingKeysFor(meta)
    return { keys: ck.keys, stringKey: ck.stringKey }
  }
  encodingContainer(output,meta) {
    const ck = this.#codingKeysFor(meta)
    const box = { keys: ck.keys, stringKey: ck.stringKey, output }
    this.put(this.x(8), this.object('KeyedEncodingContainer', box))
  }
  decodingError() {
    this.reg(21,this.object('DecodingError'))
  }
  decode(value,meta,witness,out,snake=false) {
    const type = this.typeAt(meta)
    const identity = type?.typeref ?? type
    let kind = type?.codingKind ?? 0
    if (!kind && identity) {
      if (identity.decodingKind !== undefined) kind = identity.decodingKind
      else kind = identity.decodingKind = swift.decoding_kind(type.name ?? '', identity.key ?? '')
    }
    if (kind === 1) {
      if (typeof value !== 'string') this.decodingError()
      else this.put(out, ...this.pair(value))
      return
    }
    if (kind === 2) {
      if (typeof value !== 'number' || !Number.isInteger(value)) this.decodingError()
      else this.put(out, BigInt.asUintN(64, BigInt(value)))
      return
    }
    if (kind === 3) {
      if (typeof value !== 'boolean') this.decodingError()
      else this.put8(out, value ? 1 : 0)
      return
    }
    if (kind === 4) {
      if (typeof value !== 'number') this.decodingError()
      else this.put(out, doubleBits(value))
      return
    }
    if (kind === 0) {
      const desc = witness ? this.ptr(witness) : 0
      const table = desc ? this.tables.get(desc) : undefined
      let pc = table?._decodePC
      if (pc === undefined && table) {
        pc = table._decodePC = table.requirements?.get('_$sSe4fromxs7Decoder_p_tKcfCTq') || 0
      }
      if (!pc) throw new Error('Unsupported JSON decoding for ' + this.describe(meta))
      const ref = this.object('Decoder', { input: value, snake: !!snake })
      const box = this.alloc(40)
      const decType = this._decoderType ||= this.frameworkType('Decoder', 0, 8)
      const decSym = this._decoderSym ||= this.symbol('swift.Decoder')
      this.put(box, ref, 0, 0, decType, decSym)
      const err = this.call(pc, { 0: box, 1: meta, 2: witness ?? 0, 8: out, 20: meta, 21: 0 })[8]
      this.reg(21, err)
      return
    }
    return swiftCall({guest:this,value,snake},swift.decode_at,out,meta,witness??0)
  }
  decodingContainer(input,snake,meta) {
    if (typeof input !== 'object') { this.decodingError(); return }
    const ck = this.#codingKeysFor(meta)
    const box = { keys: ck.keys, stringKey: ck.stringKey, input: keyedInput(input, !!snake), snake: !!snake }
    this.put(this.x(8), this.object('KeyedDecodingContainer', box))
  }
}
