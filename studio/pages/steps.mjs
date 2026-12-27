// Studio test files are data. Parse the whole script before making the
// first gesture. There are no expressions, variables, URLs or script hooks.
export const maxScript = 16384
export const maxSteps = 80

export const STEP_COMMANDS = Object.freeze([
  Object.freeze({ command: 'tap', syntax: 'tap "Label" | tap 0.5 0.8', insert: 'tap ""', description: 'Tap a unique control or normalized point.' }),
  Object.freeze({ command: 'longpress', syntax: 'longpress "Label" | longpress 0.5 0.5', insert: 'longpress ""', description: 'Press and hold a control or point.' }),
  Object.freeze({ command: 'expect', syntax: 'expect "Text"', insert: 'expect ""', description: 'Wait up to 4s for text or control.' }),
  Object.freeze({ command: 'expect-absent', syntax: 'expect-absent "Text"', insert: 'expect-absent ""', description: 'Wait up to 4s for text or control to disappear.' }),
  Object.freeze({ command: 'type', syntax: 'type "Text"', insert: 'type ""', description: 'Enter text into a focused field.' }),
  Object.freeze({ command: 'swipe', syntax: 'swipe 0.5 0.8 0.5 0.2', insert: 'swipe 0.5 0.8 0.5 0.2', description: 'Drag between two normalized points.' }),
  Object.freeze({ command: 'wait', syntax: 'wait 300', insert: 'wait 300', description: 'Pause 0 to 5,000 milliseconds.' }),
  Object.freeze({ command: 'rotate', syntax: 'rotate [portrait|landscape]', insert: 'rotate', description: 'Toggle or set device orientation.' }),
  Object.freeze({ command: 'fold', syntax: 'fold [open|closed|0-180]', insert: 'fold', description: 'Toggle a foldable display or set hinge angle.' }),
  Object.freeze({ command: 'appearance', syntax: 'appearance light|dark|system', insert: 'appearance dark', description: 'Switch simulated device appearance.' }),
  Object.freeze({ command: 'shake', syntax: 'shake', insert: 'shake', description: 'Trigger device shake gesture.' }),
  Object.freeze({ command: 'location', syntax: 'location 37.7749,-122.4194', insert: 'location 37.7749,-122.4194', description: 'Set simulated GPS latitude,longitude.' }),
  Object.freeze({ command: 'key', syntax: 'key Back|Enter|Escape|VolumeUp', insert: 'key Back', description: 'Send a hardware or navigation key.' }),
  Object.freeze({ command: 'back', syntax: 'back', insert: 'back', description: 'Go back on Android.' }),
  Object.freeze({ command: 'restart', syntax: 'restart', insert: 'restart', description: 'Relaunch the guest app.' }),
])

const COORD = /^(?:0|1|0?\.\d+|1\.0+)$/
const DECIMAL = /^-?(?:\d{1,3}(?:\.\d+)?|\.\d+)$/
const ANGLE = /^\d{1,3}(?:\.\d+)?$/
const KEY_NAME = /^[A-Za-z0-9]{1,24}$/

export function parseSteps(source) {
  if (typeof source !== 'string' || source.length > maxScript) throw Error('Use at most 16,384 characters.')
  const steps = []
  for (const [index, raw] of source.split(/\r?\n/).entries()) {
    const line = index + 1
    const text = raw.trim()
    if (!text || text.startsWith('#')) continue
    function fail(message) { throw Error('Line ' + line + ' · ' + message) }
    if (steps.length >= maxSteps) fail('Use at most 80 steps.')
    const [command] = text.split(/\s+/, 1)
    const input = text.slice(command.length).trim()
    let value = ''
    let numbers = []
    if (command === 'type' || command === 'expect' || command === 'expect-absent' ||
        ((command === 'tap' || command === 'longpress') && input.startsWith('"'))) {
      try { value = JSON.parse(input) } catch { fail('Use double quotes around the text.') }
      if (typeof value !== 'string' || !value.length || (command !== 'type' && !value.trim()))
        fail('Enter text in double quotes.')
    } else if (command === 'swipe' || command === 'tap' || command === 'longpress') {
      const coords = input.split(/\s+/)
      const count = command === 'swipe' ? 4 : 2
      if (coords.length !== count || coords.some(n => !COORD.test(n)))
        fail('Use ' + count + ' coordinates from 0 to 1.')
      numbers = coords.map(Number)
    } else if (command === 'wait') {
      if (!/^\d{1,4}$/.test(input) || Number(input) > 5000) fail('Wait accepts 0 to 5,000 milliseconds.')
      numbers = [Number(input)]
    } else if (command === 'rotate') {
      if (input) {
        const mode = input.toLowerCase()
        if (mode !== 'portrait' && mode !== 'landscape')
          fail('Use “rotate”, “rotate portrait” or “rotate landscape”.')
        value = mode
      }
    } else if (command === 'fold') {
      if (input) {
        const lower = input.toLowerCase()
        if (lower === 'open' || lower === 'closed') {
          value = lower
        } else if (ANGLE.test(input) && Number(input) <= 180) {
          value = 'angle'
          numbers = [Number(input)]
        } else {
          fail('Use “fold”, “fold open”, “fold closed” or an angle from 0 to 180.')
        }
      }
    } else if (command === 'appearance') {
      const mode = input.toLowerCase()
      if (mode !== 'light' && mode !== 'dark' && mode !== 'system')
        fail('Use “appearance light”, “appearance dark” or “appearance system”.')
      value = mode
    } else if (command === 'location') {
      const parts = input.split(',')
      if (parts.length !== 2) fail('Use “location <lat>,<lon>”.')
      const [latRaw, lonRaw] = parts.map(p => p.trim())
      if (!DECIMAL.test(latRaw) || !DECIMAL.test(lonRaw)) fail('Use numeric latitude and longitude.')
      const lat = Number(latRaw), lon = Number(lonRaw)
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180)
        fail('Latitude must be -90 to 90 and longitude -180 to 180.')
      numbers = [lat, lon]
    } else if (command === 'key') {
      if (!KEY_NAME.test(input)) fail('Use a single key name such as Back, Enter, Escape or VolumeUp.')
      value = input
    } else if (['shake', 'restart', 'back'].includes(command)) {
      if (input) fail('Use “' + command + '” on its own.')
    } else fail('Unknown command. See the step reference.')
    steps.push({ line, text, command, value, numbers })
  }
  if (!steps.length) throw Error('Add a step or choose an example.')
  return steps
}

export function stepFor(control, controls, px, py) {
  const label = control.label
  if (label?.trim() && controls.filter(c=>!c.disabled && c.label===label).length===1)
    return 'tap ' + JSON.stringify(label)
  const at = (start,size,screen)=>String(Number(Math.min(1,Math.max(0,(start+size/2)/screen)).toFixed(5)))
  return 'tap ' + at(control.x,control.width,px) + ' ' + at(control.y,control.height,py)
}
