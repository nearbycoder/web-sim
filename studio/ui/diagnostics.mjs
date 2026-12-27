// The native compilers build in a temporary directory. Gradle may also
// shorten names to the part below a source root, or use file URLs.
/** @param {string} name */
function normalize(name) {
  if (/^file:\/+/i.test(name)) {
    name = name.replace(/^file:(?:\/\/(?:localhost)?)?/i, '')
    try { name = decodeURIComponent(name) } catch { /* A literal % in a path. */ }
  }
  return name.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '')
}

/**
 * @param {string[]} paths
 * @returns {(file:string) => {path:string, prefix:string} | undefined}
 */
function projectFiles(paths) {
  const names = new Map(), suffixes = new Map()
  for (const path of paths) {
    let name = normalize(path)
    names.set(name, path)
    while (name.includes('/')) {
      name = name.slice(name.indexOf('/') + 1)
      // A shortened name is useful only if it identifies a single file.
      suffixes.set(name, suffixes.has(name) ? null : path)
    }
  }
  return file => {
    let name = file
    for (;;) {
      const path = names.get(name) ?? suffixes.get(name)
      if (path) return {path, prefix:file.slice(0, file.length - name.length)}
      if (!name.includes('/')) return
      name = name.slice(name.indexOf('/') + 1)
    }
  }
}

// Clang, Swift, javac, kotlinc and AAPT2 share the first form. Some
// Kotlin frontends use parenthesized coordinates and a severity prefix.
const location = /^(.+?):(\d+)(?::(\d+))?(?:-\d+(?::\d+)?)?(?::\s*|\s+)(.+)$/
const kotlinLocation = /^(.+?):\s*\((\d+),\s*(\d+)\):?\s+(.+)$/
const level = /^(?:AAPT2?:\s*)?(fatal error|error|warning):\s*(.+)$/i

/** @typedef {{path:string, line:number, column:number, severity:'error'|'warning', message:string}} Issue */

/**
 * Return only diagnostics that Studio can navigate to. Positions are one-based.
 * @param {string} text
 * @param {string[]} paths
 * @returns {Issue[]}
 */
export function parseDiagnostics(text, paths) {
  const resolve = projectFiles(paths)
  const lines = text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').split(/\r\n?|\n/)
  const result = [], seen = new Set()
  for (let i = 0; i < lines.length; i++) {
    const row = lines[i].trim()
    const leading = /^(e|w|error|warning):\s+/i.exec(row)
    const body = leading ? row.slice(leading[0].length) : row
    const match = location.exec(body) ?? kotlinLocation.exec(body)
    if (!match) continue
    const [, name, lineText, columnText, detail] = match
    const label = level.exec(detail)
    const kind = label?.[1] ?? leading?.[1]
    if (!kind || /^note:/i.test(detail)) continue
    const file = resolve(normalize(name))
    if (!file) continue
    const line = Number(lineText)
    // javac prints the source and a caret on the following two lines.
    const caret = !columnText && file.path.endsWith('.java') && /^[\t ]*\^/.exec(lines[i + 2] ?? '')
    const column = columnText ? Number(columnText) : caret ? caret[0].length : 1
    if (!Number.isSafeInteger(line) || line < 1 || !Number.isSafeInteger(column) || column < 1) continue
    const severity = /^w/i.test(kind) ? 'warning' : 'error'
    let message = label?.[2] ?? detail
    if (file.prefix.length > 1) message = message.replaceAll(file.prefix, '')
    /** @type {Issue} */
    const item = {path:file.path, line, column, severity, message}
    const key = JSON.stringify(item)
    if (seen.has(key)) continue
    seen.add(key)
    result.push(item)
  }
  return result
}
