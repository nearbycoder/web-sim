import makeDevice from './wasm/device.mjs'

// The same Oil module is used by the browser, CLI and reference emulator.
// Materialize each physical configuration once, sharing it across model names.
export const deviceRules = makeDevice({})
export const devices = []
const layouts = new Map()
const exactKeys = ['top', 'bottom', 'gestureTop', 'gestureBottom', 'gestureSide', 'cutoutWidth', 'cutoutHeight']
const cell = (b, k) => Number(deviceRules.cells[b + k])

function variant(index, open, rotated, os) {
  const b = deviceRules.fill_variant(index, open, rotated)
  const density = cell(b, 0), width = cell(b, 1), height = cell(b, 2), px = cell(b, 3), py = cell(b, 4)
  const exact = cell(b, 14) ? Object.freeze(Object.fromEntries(exactKeys.map((k, i) => [k, cell(b, 14 + i)]))) : undefined
  return {
    width, height, exact, px, py, panelWidth: cell(b, 5), panelHeight: cell(b, 6),
    scale: density / 160, dpi: os === 'android' ? density : undefined,
    top: cell(b, 7), right: cell(b, 8), bottom: cell(b, 9), left: cell(b, 10),
    radius: cell(b, 11), pad: !!cell(b, 12), landscape: width > height, open, rotated,
  }
}
for (let index = 0; index < deviceRules.model_count(); index++) {
  const os = deviceRules.model_platform(index), shell = deviceRules.model_shell(index)
  const family = deviceRules.model_family(index), folds = deviceRules.model_folds(index)
  const brand = deviceRules.model_brand(index), hinges = deviceRules.model_hinges(index)
  const pair = open => [variant(index, open, false, os), variant(index, open, true, os)]
  const outer = pair(false), inner = folds ? pair(true) : outer, m = outer[0]
  const describe = d => ({
    width: d.px / d.scale, height: d.py / d.scale, radius: d.radius,
    ...(deviceRules.metric(index, d.open, false, 'panel') ? { panel: [d.panelWidth, d.panelHeight] } : {}),
  })
  for (const name of deviceRules.model_names(index).split('|')) {
    const id = String.fromCharCode(...deviceRules.bytes.subarray(1024, 1024 + deviceRules.slugify(name)))
    devices.push({
      id, name, os, family, shell, brand, hinges, top: m.top, scale: m.scale, ...describe(m),
      ...(m.dpi ? { dpi: m.dpi } : { panel: m.panelWidth === m.px ? undefined : [m.panelWidth, m.panelHeight] }),
      ...(folds ? { inner: describe(inner[0]) } : {}),
    })
    layouts.set(id, { index, panels: [outer, inner] })
  }
}
export const byId = new Map(devices.map(d => [d.id, d]))
const layoutFor = d => { const l = layouts.get(d.id); if (!l) throw new Error('Unknown device.'); return l }
export const profileIndex = d => layoutFor(d).index
export const metrics = (d, open = false, rotated = false, angle = open ? 180 : 0) =>
  ({ ...layoutFor(d).panels[+!!open][+!!rotated], hinges: d.hinges, angle: d.hinges ? angle : 0 })
