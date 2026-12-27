import { readFile, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
// The Mac runner also supports an isolated copy of this module.
let projectCore = null
try {
  const { default: makeStudioHostProject } = await import(
    new URL('../../runtime/wasm/studio-host-project.mjs', import.meta.url))
  projectCore = makeStudioHostProject({})
} catch {
  projectCore = null
}

export const studio = fileURLToPath(new URL('../', import.meta.url))
export const root = resolve(studio, '..')
export const work = join(root, '.work', 'studio')
export const platforms = ['ios', 'android']
export const templates = {
  daymark: { name: 'Daymark', id: 'dev.websim.daymark' },
  focus: { name: 'Focus', id: 'dev.websim.focus' },
  notes: { name: 'Pocket Notes', id: 'dev.example.pocketnotes' },
  blank: { name: 'Hello', id: 'dev.websim.hello' },
  modern: { name: 'Hello', id: 'dev.websim.hello' },
}
export class Problem extends Error {
  constructor(message, status = 400) { super(message); this.status = status }
}

const token = /^[A-Za-z_][A-Za-z0-9_.-]*$/
const reserved = new Set(['__proto__','constructor','prototype'])
function fallbackValidPath(os, name) {
  if (!platforms.includes(os) || typeof name !== 'string' || !name.length || name.length > 128) return false
  const parts = name.split('/')
  if (!parts.every(p => token.test(p) && !p.endsWith('.') && !reserved.has(p))) return false
  if (os === 'ios') return /\.(swift|m|h)$/.test(name)
  if (name === 'AndroidManifest.xml' || /\.(java|kt)$/.test(name)) return true
  if (!name.startsWith('res/')) return false
  const sep = name.indexOf('/', 4)
  if (sep <= 4) return false
  if (!/^[A-Za-z0-9_-]+$/.test(name.slice(4, sep))) return false
  const file = name.slice(sep + 1)
  return file.length > 4 && file.endsWith('.xml') && /^[A-Za-z0-9_]+$/.test(file.slice(0, -4))
}

function fallbackFilterSortPaths(os, joined) {
  return joined.split('\0').filter(name => fallbackValidPath(os, name)).sort().join('\0')
}

export function validPath(os, name) {
  return typeof os === 'string' && typeof name === 'string' &&
    (projectCore
      ? projectCore.valid_path(os, name) && projectCore.classify_path(os, name) !== 0
      : fallbackValidPath(os, name))
}

export function checkedProject(input) {
  const app = input?.app
  if (typeof app?.name !== 'string' || !/^[a-zA-Z][a-zA-Z0-9 _-]{0,47}$/.test(app.name) || app.name !== app.name.trim())
    throw new Problem('Start the app name with a letter and use up to 48 letters, digits, spaces, underscores or dashes.')
  if (typeof app.id !== 'string' || !/^[a-zA-Z][a-zA-Z0-9]*(?:\.[a-zA-Z][a-zA-Z0-9]*)+$/.test(app.id) || app.id.length > 150)
    throw new Problem('Use an application ID such as dev.example.notes.')
  let total = 0
  const result = {version:1,app:{name:app.name,id:app.id},ios:null,android:null}
  for (const os of platforms) {
    const src = input[os]
    if (src == null) continue
    if (typeof src !== 'object' || Array.isArray(src)) throw new Problem('Expected a map of source files.')
    const entries = Object.entries(src)
    if (entries.length > 96) throw new Problem('Each platform can contain up to 96 files.')
    if (!entries.length) continue
    const paths = new Set()
    for (const [path, body] of entries) {
      if (!validPath(os,path)) throw new Problem('Invalid ' + os + ' source path ' + path.slice(0,140))
      if (typeof body !== 'string' || body.includes('\0') || Buffer.byteLength(body) > 262144)
        throw new Problem('Use text source files up to 256 KiB each.')
      total += Buffer.byteLength(body)
      if (total > 1048576) throw new Problem('Project source is larger than 1 MiB.')
      const p = path.toLowerCase()
      if (paths.has(p)) throw new Problem('File names must also be unique on case-insensitive systems.')
      paths.add(p)
    }
    for (const name of paths) {
      let dir = name
      while (dir.includes('/')) {
        dir = dir.slice(0,dir.lastIndexOf('/'))
        if (paths.has(dir)) throw new Problem('A file and directory cannot have the same name.')
      }
    }
    result[os] = Object.fromEntries(entries)
  }
  if (!total) throw new Problem('Add at least one source file.')
  return result
}

export async function getTemplate(id) {
  if (!Object.hasOwn(templates,id)) throw new Problem('Unknown project template.',404)
  const project = {app:templates[id]}
  for (const os of platforms) {
    const dir = join(studio,'templates',id,os)
    const entries = await readdir(dir,{recursive:true})
    const joined = entries.join('\0')
    const sorted = projectCore
      ? projectCore.filter_sort_paths(os, joined)
      : fallbackFilterSortPaths(os, joined)
    const names = sorted ? sorted.split('\0') : []
    project[os] = Object.fromEntries(await Promise.all(names.map(async path => [path, await readFile(join(dir,path),'utf8')])))
  }
  return checkedProject(project)
}
