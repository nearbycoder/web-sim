// Oil owns the picker lifecycle, file inference, provider registrations and
// Objective-C/Swift dispatch. This adapter exposes only the VM and codecs.
import { invokeGuestBlock, retainGuestBlock } from './services.mjs'
import { imageFromData, imageRepresentation } from './image-codecs.mjs'
import { pickerPolicy } from './uttype.mjs'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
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
export const filterToAccept = pickerPolicy.accept

export function createItemProvider(g, options = {}) { return pickerPolicy.provide(host, g, options) }
export function createPhotosPickerItem(g, options = {}) { return pickerPolicy.item(host, g, options) }
export function presentPhotosPicker(g, pickerObj) { return pickerPolicy.present(host, g, pickerObj) }
export function deliverPhotosSelection(g, pickerId, files = []) {
  return pickerPolicy.deliver(host, g, pickerId, files)
}
export function photosUIMessage(g, obj, nameOrSelector, maybeSelector) {
  const hasName = typeof maybeSelector === 'string'
  const name = hasName ? nameOrSelector : g.objName(obj)
  return pickerPolicy.message(host, g, obj, name, hasName ? maybeSelector : nameOrSelector)
}
export function photosUIImport(g, name) { return pickerPolicy.imported(host, g, name) }
