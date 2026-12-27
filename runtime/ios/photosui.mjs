// Oil owns the picker lifecycle, file inference, provider registrations and
// Objective-C/Swift dispatch. This adapter exposes only the VM and codecs.
import { invokeGuestBlock, retainGuestBlock } from './services.mjs'
import { imageFromData, imageRepresentation } from './image-codecs.mjs'
import { pickerPolicy } from './uttype.mjs'
import makePickersCore from '../wasm/ios-pickers-core.mjs'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const pickersCore = makePickersCore({})

// Encode a PHPickerFilter graph as the compact node table consumed by the
// pure Blood filter resolver. Node ids are assigned before children so shared
// and cyclic graphs keep their identity for Blood's cycle check.
function encodeFilter(root) {
  const nodes = []
  const ids = new Map()
  const pending = []
  const primitive = value => {
    if (typeof value === 'string') {
      const index = nodes.length
      nodes.push({ op: 1, text: value })
      return index
    }
    const index = nodes.length
    nodes.push({ op: 6 })
    return index
  }
  const ensure = value => {
    if (value === null || (typeof value !== 'object' && typeof value !== 'string')) return primitive(value)
    if (typeof value === 'string') return primitive(value)
    if (ids.has(value)) return ids.get(value)
    const index = nodes.length
    ids.set(value, index)
    nodes.push({ op: 0 })
    pending.push([value, index])
    return index
  }
  const rootId = ensure(root)
  while (pending.length) {
    const [value, id] = pending.pop()
    const kind = !Array.isArray(value) && typeof value.kind === 'string' ? value.kind : null
    if (kind === 'any' || kind === 'all') {
      const list = Array.isArray(value.subfilters) ? value.subfilters : []
      const children = []
      for (let i = 0; i < list.length; i++) children.push(ensure(list[i]))
      nodes[id] = { op: kind === 'any' ? 3 : 4, children }
    } else if (kind === 'not') {
      nodes[id] = { op: 5, child: ensure(value.subfilter) }
    } else if (kind !== null) {
      nodes[id] = { op: 2, text: kind }
    } else {
      nodes[id] = { op: 6 }
    }
  }
  if (nodes.length > 16384) throw new RangeError('Photo picker filter is too large')
  let size = 4
  for (const node of nodes) {
    if (node.op === 1 || node.op === 2) size += 5 + encoder.encode(node.text).length
    else if (node.op === 3 || node.op === 4) size += 5 + node.children.length * 4
    else if (node.op === 5) size += 5
    else size += 1
  }
  const bytes = new Uint8Array(size)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, nodes.length, true)
  let at = 4
  for (const node of nodes) {
    bytes[at++] = node.op
    if (node.op === 1 || node.op === 2) {
      const text = encoder.encode(node.text)
      view.setUint32(at, text.length, true)
      at += 4
      bytes.set(text, at)
      at += text.length
    } else if (node.op === 3 || node.op === 4) {
      view.setUint32(at, node.children.length, true)
      at += 4
      for (const child of node.children) {
        view.setUint32(at, child, true)
        at += 4
      }
    } else if (node.op === 5) {
      view.setUint32(at, node.child, true)
      at += 4
    }
  }
  return bytes
}

export function filterToAccept(filter) {
  const resolved = pickersCore.filter_resolve(encodeFilter(filter))
  if (typeof resolved !== 'string' || resolved.length === 0 || resolved.charCodeAt(0) === 1) {
    throw new RangeError(resolved?.startsWith('\x01cycle') ? 'Cyclic photo picker filter' : 'Invalid photo picker filter')
  }
  return resolved.split('\0')
}

export function pickerAcceptMatches(uti, mime, filter) {
  return pickersCore.accept_matches(uti ?? '', mime ?? '', filter ?? '')
}

export function pickerClassKind(name) {
  return Number(pickersCore.picker_class_kind(name ?? ''))
}
const host = Object.freeze({
  byteView(raw) {
    if (raw instanceof Uint8Array) return raw
    if (raw instanceof ArrayBuffer) return new Uint8Array(raw)
    if (ArrayBuffer.isView(raw)) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
    if (Array.isArray(raw)) return Uint8Array.from(raw)
    if (typeof raw === 'string') return encoder.encode(raw)
    return new Uint8Array(0)
  },
  copyBytes: bytes => new Uint8Array(bytes),
  decodeText: bytes => decoder.decode(bytes),
  decodeImage(bytes) {
    if (!(bytes instanceof Uint8Array) || !bytes.length) return null
    const image = imageFromData(bytes)
    return image && { ...image, pixelWidth: image.width, pixelHeight: image.height, scale: 1 }
  },
  encodeImage: (image, png) => imageRepresentation(image, png, 0.9),
  json: JSON.stringify,
  word: value => BigInt(value ?? 0),
  divide: (a, b) => a / b,
  // Views exposes its SwiftUI picker through a getter. Shadow it for this
  // request only, then restore the underlying property on dismissal.
  publishPicker(g, descriptor) {
    if (descriptor) {
      Object.defineProperty(g, 'picker', {
        value: descriptor, writable: true, configurable: true, enumerable: true,
      })
    } else if (Object.hasOwn(g, 'picker')) delete g.picker
  },
  notifyDelegate(g, { target, selector }, args) {
    let method
    try {
      const cls = g.ptr(target)
      if (cls) method = g.method?.(cls, selector)
    } catch { return }
    if (!method?.imp) return
    const regs = { 0: target, 1: method.sel || g.cstring?.(selector) || 0, 21: 0 }
    args.forEach((arg, index) => { regs[index + 2] = arg })
    g.call(method.imp, regs)
  },
  retainBlock: retainGuestBlock,
  invokeBlock(g, block, result) {
    if (result) invokeGuestBlock(g, block, result.handle ?? 0, result.error ?? 0)
    else invokeGuestBlock(g, block)
  },
  enqueue(g, job) {
    // Capture ordinary values. Completion re-enters Oil with a fresh scope.
    g.workQueue.push(() => pickerPolicy.complete(host, g, job))
  },
})

export const photosUIHostNames = pickerPolicy.names
export const isPhotosUIClass = pickerPolicy.isClass

export function createItemProvider(g, options = {}) { return pickerPolicy.provide(host, g, options) }
export function createPhotosPickerItem(g, options = {}) { return pickerPolicy.item(host, g, options) }
export function presentPhotosPicker(g, pickerObj) { return pickerPolicy.present(host, g, pickerObj) }
export function deliverPhotosSelection(g, pickerId, files = []) {
  const active = g._activePhotosPicker
  if (active && active.id === pickerId && Array.isArray(files)) {
    const raw = Number(active.descriptor?.limit ?? 0)
    const limit = Number(pickersCore.selection_limit(Number.isFinite(raw) ? BigInt(Math.trunc(raw)) : 0n))
    if (!pickersCore.selection_within_limit(BigInt(files.length), BigInt(limit))) {
      throw new RangeError(`Photo picker selection count (${files.length}) exceeds limit (${limit})`)
    }
  }
  return pickerPolicy.deliver(host, g, pickerId, files)
}
export function photosUIMessage(g, obj, nameOrSelector, maybeSelector) {
  const hasName = typeof maybeSelector === 'string'
  const name = hasName ? nameOrSelector : g.objName(obj)
  return pickerPolicy.message(host, g, obj, name, hasName ? maybeSelector : nameOrSelector)
}
export function photosUIImport(g, name) { return pickerPolicy.imported(host, g, name) }
