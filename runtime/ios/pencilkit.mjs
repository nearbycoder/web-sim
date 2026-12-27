// One synchronous instance shares Oil's renderer with Core Graphics. Guest
// snapshots belong to the owning object map, never to this adapter.
import makePencilKit from '../wasm/pencilkit.mjs'
import { recordScope } from './oil.mjs'
import { renderRGBA, rgba } from './graphics.mjs'

const encoder = new TextEncoder(), decoder = new TextDecoder()

function encodeDrawing(value) {
  const strokes = Array.isArray(value?.strokes) ? value.strokes.map(s => ({
    points: Array.isArray(s.points) ? [...s.points] : [],
    color: typeof s.color === 'string' ? s.color : '#111111',
    width: typeof s.width === 'number' && Number.isFinite(s.width) && s.width > 0 ? s.width : 3,
    inkType: typeof s.inkType === 'string' ? s.inkType : 'pen',
    alpha: typeof s.alpha === 'number' && Number.isFinite(s.alpha) ? s.alpha : 1,
    cap: typeof s.cap === 'string' ? s.cap : 'round',
    ...(s.eraser ? { eraser: true } : {}),
  })) : []
  return encoder.encode(JSON.stringify({ format: 'PKDrawing', version: 1, strokes }))
}

function decodeDrawing(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > 4 * 1024 * 1024) return null
  try {
    const parsed = JSON.parse(decoder.decode(bytes))
    if (!parsed || typeof parsed !== 'object' || parsed.format !== 'PKDrawing' || parsed.version !== 1 || !Array.isArray(parsed.strokes)) {
      return null
    }
    return parsed.strokes
  } catch {
    return null
  }
}

let guest
const { host, refs, pin, get } = recordScope(() => guest)
const pencil = makePencilKit({
  ...host,
  box_cell: () => pin(floats[0]),
  double_result: (index, ref) => guest.double(index, get(ref)),
  rgba: color => pin(rgba(get(color))),
  encode_drawing: value => pin(encodeDrawing(get(value))),
  decode_drawing: data => pin(decodeDrawing(get(data))),
  render_rgba: (renderer, commands) => pin(renderRGBA(get(renderer), get(commands))),
  notify: (view, selector) => guest.foundation.run('view_event', view, selector),
  notify_observer: (observer, picker, selector) => {
    const rec = guest.objects.get(observer)
    if (!rec) return
    const key = (rec.base || rec.name || 'Observer') + '.' + selector
    guest.objcCalls?.add(key)
    guest.options?.objc?.(key, guest)
    let cls = rec.cls || 0
    if (!cls) {
      try { cls = guest.ptr(observer) } catch { cls = 0 }
    }
    if (!cls) return
    let m = null
    try { m = guest.method(cls, selector) } catch { m = null }
    if (m?.imp) guest.call(m.imp, { 0: observer, 1: m.sel, 2: picker, 21: 0 })
  },
})
const floats = new Float64Array(pencil.cells.buffer, pencil.cells.byteOffset, 1)

function enter(g, fn, ...args) {
  const previous = guest, mark = refs.length
  guest = g
  try { return fn(...args.map(value => typeof value === 'object' ? pin(value) : value)) }
  finally { refs.length = mark; guest = previous }
}

export function pencilKitMessage(g, obj, name, selector) {
  return enter(g, pencil.message, obj, name, selector)
}
export function pencilKitImport(g, name) {
  return enter(g, pencil.dispatch, name)
}
export function pencilCanvas(g, obj, node, points) {
  return enter(g, pencil.canvas, obj, node, points ?? 0)
}
