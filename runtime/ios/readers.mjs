import { Attributed } from './attributed.mjs'
import makeNumbersCore from '../wasm/ios-numbers-core.mjs'

const core=makeNumbersCore({})

function bytesOf(value) {
  if (value instanceof Uint8Array) return value
  if (ArrayBuffer.isView(value) && value.BYTES_PER_ELEMENT === 1)
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (Array.isArray(value)) return Uint8Array.from(value)
  return value
}

// Bounded binary/endian/varint reading helpers backed by the zero-import
// Blood engine. Out-of-range scalar reads fail closed with zero.
export function inBounds(bytes, offset, length) { return core.in_bounds(bytesOf(bytes), offset, length) }
export function remainingBytes(bytes, offset = 0) { return core.remaining(bytesOf(bytes), offset) }
export function sliceEnd(bytes, start, length) { return core.slice_end(bytesOf(bytes), start, length) }
export function boundedSlice(bytes, start = 0, length = bytes?.byteLength ?? bytes?.length ?? 0) {
  const data = bytesOf(bytes)
  const copied = core.copy_bounded_slice(data, start, length)
  if (copied > data.length || copied > core.bytes.length) return null
  return core.bytes.slice(0, copied)
}

export function readU8(bytes, offset = 0) { return core.read_u8(bytesOf(bytes), offset) }
export function readI8(bytes, offset = 0) { return core.read_i8(bytesOf(bytes), offset) }
export function readU16LE(bytes, offset = 0) { return core.read_u16_le(bytesOf(bytes), offset) }
export function readU16BE(bytes, offset = 0) { return core.read_u16_be(bytesOf(bytes), offset) }
export function readI16LE(bytes, offset = 0) { return core.read_i16_le(bytesOf(bytes), offset) }
export function readI16BE(bytes, offset = 0) { return core.read_i16_be(bytesOf(bytes), offset) }
export function readU32LE(bytes, offset = 0) { return core.read_u32_le(bytesOf(bytes), offset) }
export function readU32BE(bytes, offset = 0) { return core.read_u32_be(bytesOf(bytes), offset) }
export function readI32LE(bytes, offset = 0) { return core.read_i32_le(bytesOf(bytes), offset) }
export function readI32BE(bytes, offset = 0) { return core.read_i32_be(bytesOf(bytes), offset) }
export function readU64LE(bytes, offset = 0) { return core.read_u64_le(bytesOf(bytes), offset) }
export function readU64BE(bytes, offset = 0) { return core.read_u64_be(bytesOf(bytes), offset) }
export function readI64LE(bytes, offset = 0) { return core.read_i64_le(bytesOf(bytes), offset) }
export function readI64BE(bytes, offset = 0) { return core.read_i64_be(bytesOf(bytes), offset) }
export function readF32LE(bytes, offset = 0) { return core.read_f32_le(bytesOf(bytes), offset) }
export function readF32BE(bytes, offset = 0) { return core.read_f32_be(bytesOf(bytes), offset) }
export function readF64LE(bytes, offset = 0) { return core.read_f64_le(bytesOf(bytes), offset) }
export function readF64BE(bytes, offset = 0) { return core.read_f64_be(bytesOf(bytes), offset) }

export function varintLength(bytes, offset = 0) {
  const data = bytesOf(bytes), length = core.varint_length(data, offset)
  return length > data.length ? -1 : length
}
export function readVarintU64(bytes, offset = 0) {
  const data = bytesOf(bytes), length = varintLength(data, offset)
  if (length < 0) return null
  return { value: core.read_varint_u64(data, offset), length }
}
export function readVarintU32(bytes, offset = 0) {
  const data = bytesOf(bytes), length = core.varint_u32_length(data, offset)
  if (length > data.length) return null
  return { value: core.read_varint_u32(data, offset), length }
}
export function readVarintI64(bytes, offset = 0) {
  const decoded = readVarintU64(bytes, offset)
  return decoded && { value: core.zigzag_decode(u64Arg(decoded.value)), length: decoded.length }
}
export function readVarintI32(bytes, offset = 0) {
  const decoded = readVarintU32(bytes, offset)
  return decoded && { value: core.zigzag_decode(u64Arg(decoded.value)), length: decoded.length }
}
export function zigzagEncode(value) { return core.zigzag_encode(Number(value)) }
export function zigzagDecode(value) { return core.zigzag_decode(u64Arg(value)) }
export function cstringLength(bytes, offset = 0) {
  const data = bytesOf(bytes), length = core.cstring_length(data, offset)
  return length > data.length ? -1 : length
}

function u64Arg(value) {
  if (typeof value === 'bigint') return BigInt.asUintN(64, value)
  return BigInt.asUintN(64, BigInt(Math.trunc(Number(value) || 0)))
}

// Optimized SwiftUI stacks can initialize a GeometryReader closure and its
// preceding child inline. Oil publishes the specialization and layout header.
export class Readers extends Attributed {}
