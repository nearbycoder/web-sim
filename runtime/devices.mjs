import makeDevice from './wasm/device.mjs'
import makeDevicesCatalog from './wasm/devices-catalog.mjs'

// The full device engine supplies window, pointer and input rules. The catalog
// data, lookups and display metrics hydrate directly from the pure-Blood
// zero-import devices-catalog Wasm module, shared across model aliases.
export const deviceRules = makeDevice({})
const catalog = makeDevicesCatalog({})
export const devices = []
const layouts = new Map()
const exactKeys = ['top', 'bottom', 'gestureTop', 'gestureBottom', 'gestureSide', 'cutoutWidth', 'cutoutHeight']
const cell = (b, k) => Number(catalog.cells[b + k])

function variant(index, open, rotated, os) {
  const b = catalog.fill_variant(index, open, rotated)
  const density = cell(b, 0), width = cell(b, 1), height = cell(b, 2), px = cell(b, 3), py = cell(b, 4)
  const exact = cell(b, 20) ? Object.freeze(Object.fromEntries(exactKeys.map((k, i) => [k, cell(b, 20 + i)]))) : undefined
  return {
    width, height, exact, px, py, panelWidth: cell(b, 5), panelHeight: cell(b, 6),
    scale: density / 160, dpi: os === 'android' ? density : undefined,
    top: cell(b, 7), right: cell(b, 8), bottom: cell(b, 9), left: cell(b, 10),
    radius: cell(b, 11), pad: !!cell(b, 12), landscape: width > height, open, rotated,
  }
}
for (let index = 0; index < catalog.model_count(); index++) {
  const os = catalog.model_platform(index), shell = catalog.model_shell(index)
  const family = catalog.model_family(index), folds = catalog.model_folds(index)
  const brand = catalog.model_brand(index), hinges = catalog.model_hinges(index)
  const pair = open => [variant(index, open, false, os), variant(index, open, true, os)]
  const outer = pair(false), inner = folds ? pair(true) : outer, m = outer[0]
  const describe = d => ({
    width: d.px / d.scale, height: d.py / d.scale, radius: d.radius,
    ...(catalog.metric(index, d.open, false, 'panel') ? { panel: [d.panelWidth, d.panelHeight] } : {}),
  })
  for (const name of catalog.model_names(index).split('|')) {
    const id = catalog.slugify(name)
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
