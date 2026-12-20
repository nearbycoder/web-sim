// Studio test files are data. Parse the whole script before making the
// first gesture. There are no expressions, variables, URLs or script hooks.
export const maxScript = 16384
export const maxSteps = 80

export function parseSteps(source) {
  if (typeof source !== 'string' || source.length > maxScript) throw Error('Use at most 16,384 characters.')
  const steps = []
  for (const [index, raw] of source.split(/\r?\n/).entries()) {
    const line = index + 1
    const text = raw.trim()
    if (!text || text.startsWith('#')) continue
    function fail(message) { throw Error('Line ' + line + ' · ' + message) }
    if (steps.length >= maxSteps) fail('Use at most 80 steps.')
    const [command] = text.split(/\s+/,1)
    const input = text.slice(command.length).trim()
    let value = ''
    let numbers = []
    if (command === 'type' || command === 'expect' || (command === 'tap' && input.startsWith('"'))) {
      try { value = JSON.parse(input) } catch { fail('Use double quotes around the text.') }
      if (typeof value !== 'string' || !value.length || (command !== 'type' && !value.trim()))
        fail('Enter text in double quotes.')
    } else if (command === 'swipe' || command === 'tap') {
      const coords = input.split(/\s+/)
      const count = command === 'swipe' ? 4 : 2
      if (coords.length !== count || coords.some(n => !/^(?:0|1|0?\.\d+|1\.0+)$/.test(n)))
        fail('Use ' + count + ' coordinates from 0 to 1.')
      numbers = coords.map(Number)
    } else if (command === 'wait') {
      if (!/^\d{1,4}$/.test(input) || Number(input)>5000) fail('Wait accepts 0 to 5,000 milliseconds.')
      numbers = [Number(input)]
    } else if (['rotate','fold','restart','back'].includes(command)) {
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
