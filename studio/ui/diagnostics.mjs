import makeStudioUiEditor from '../../runtime/wasm/studio-ui-editor.mjs'

const core = makeStudioUiEditor({})

/** @typedef {{path:string, line:number, column:number, severity:'error'|'warning', message:string}} Issue */

/**
 * Return only diagnostics that Studio can navigate to. Positions are one-based.
 * Compiler output normalization, location parsing, severity classification,
 * stable source-order sorting and deduplication live in the Blood core.
 * @param {string} text
 * @param {string[]} paths
 * @returns {Issue[]}
 */
export function parseDiagnostics(text, paths) {
  return JSON.parse(core.parse_diagnostics(text, JSON.stringify(paths)))
}
