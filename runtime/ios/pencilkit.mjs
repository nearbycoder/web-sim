// One synchronous instance shares Oil's renderer with Core Graphics. Guest
// snapshots belong to the owning object map, never to this adapter.
import makePencilKit from '../wasm/pencilkit.mjs'
import { recordScope } from './oil.mjs'
import { renderRGBA } from './graphics.mjs'

let guest
const { host, refs, pin, get } = recordScope(() => guest)
const pencil = makePencilKit({
  ...host,
  box_cell: () => pin(floats[0]),
  double_result: (index, ref) => guest.double(index, get(ref)),
  render_rgba: (renderer, commands) => pin(renderRGBA(get(renderer), get(commands))),
  notify: (view, selector) => guest.foundation.run('view_event', view, selector),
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
