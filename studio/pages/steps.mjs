// Studio test files are data. Parse the whole script before making the
// first gesture. There are no expressions, variables, URLs or script hooks.
// Parsing, validation and guide formatting delegate to the pure-Blood
// studio-pages-editor Wasm engine.
import makeStudioPagesEditorCore from '../../runtime/wasm/studio-pages-editor.mjs'

const editorCore = makeStudioPagesEditorCore({})

export const maxScript = editorCore.max_script()
export const maxSteps = editorCore.max_steps()

/** @type {{command:string,syntax:string,insert:string,description:string}[]} */
const commandList = JSON.parse(editorCore.step_commands_json())

export const STEP_COMMANDS = Object.freeze(
  commandList.map(item => Object.freeze({
    command: item.command,
    syntax: item.syntax,
    insert: item.insert,
    description: item.description,
  })),
)

export function parseSteps(source) {
  if (typeof source !== 'string') throw Error('Use at most 16,384 characters.')
  const result = JSON.parse(editorCore.parse_steps_json(source))
  if (!result.ok) throw Error(result.error)
  return result.steps
}

export function stepFor(control, controls, px, py) {
  const label = control.label
  const matches = controls.filter(c => !c.disabled && c.label === label).length
  return editorCore.step_for(
    label ?? '', matches,
    control.x, control.y, control.width, control.height, px, py,
  )
}
