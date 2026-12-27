// Export only the supplied text files and fixed project templates. No user path
// is ever passed to the host filesystem or interpreted as a build script.
import { zipSync } from 'fflate'
import { androidProject } from './native/android.mjs'
import { iosProject } from './native/ios.mjs'
import { instructions, workflow } from './native/guide.mjs'

const reserved = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i

function sources(files, platform) {
  if (files == null) return null
  if (typeof files !== 'object' || ![null, Object.prototype].includes(Object.getPrototypeOf(files)))
    throw new Error(`Expected a map of ${platform} source files.`)
  const paths = Object.keys(files).sort()
  if (!paths.length) throw new Error(`Add ${platform} source files before exporting.`)
  for (const path of paths) {
    const unsafe = path.split('/').some(part => !/^[A-Za-z_][\w.-]*$/.test(part) ||
      part.endsWith('.') || reserved.test(part) || ['__proto__', 'constructor', 'prototype'].includes(part))
    if (unsafe || path.length > 128) throw new Error(`Invalid ${platform} source path: ${path}`)
    const text = files[path]
    if (typeof text !== 'string' || text.includes('\0') || !text.isWellFormed())
      throw new Error(`Expected UTF-8 text in ${path}.`)
  }
  return Object.fromEntries(paths.map(path => [path, files[path]]))
}

export async function exportProjects({ app, ios, android }) {
  const { name, id } = app ?? {}
  if (typeof name !== 'string' || !name.trim() || name.length > 96 ||
      /[\x00-\x1f\x7f/\\]/.test(name) || !name.isWellFormed())
    throw new Error('Provide a valid app name.')
  if (ios == null && android == null) throw new Error('Choose iOS or Android to export.')
  if (typeof id !== 'string' || id.length > 255 ||
      (ios != null && !/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(id)) ||
      (android != null && !/^[A-Za-z]\w*(?:\.[A-Za-z]\w*)+$/.test(id)))
    throw new Error('Use an application identifier such as com.example.daymark.')

  // Use a portable, shell-safe project and scheme name. Keep the display name
  // separate so spaces, punctuation and non-Latin names survive the export.
  let stem = name.normalize('NFKD').replace(/[^A-Za-z0-9_]/g, '').slice(0, 64) || 'App'
  if (!/^[A-Za-z]/.test(stem) || reserved.test(stem)) stem = 'App' + stem
  const project = { version: 1, app: { name, id }, ios: sources(ios, 'iOS'), android: sources(android, 'Android') }
  const entries = Object.create(null)
  const files = new Set(), folders = new Set()
  function add(path, content) {
    const key = path.toLowerCase()
    if (files.has(key) || folders.has(key)) throw new Error(`Duplicate export path: ${path}`)
    for (let i = key.indexOf('/'); i >= 0; i = key.indexOf('/', i + 1)) {
      const folder = key.slice(0, i)
      if (files.has(folder)) throw new Error(`Conflicting export path: ${path}`)
      folders.add(folder)
    }
    files.add(key)
    const bytes = typeof content === 'string' ? Buffer.from(content) : content
    entries[path] = path === 'android/gradlew' ? [bytes, { os: 3, attrs: 0o100755 << 16 }] : bytes
  }

  add('studio.json', JSON.stringify(project, null, 2) + '\n')
  if (project.ios) await iosProject(project, stem, add)
  if (project.android) await androidProject(project, stem, add)
  add('README.md', instructions(project, stem))
  add('ci/native-builds.yml', workflow(project, stem))
  add('.gitignore', `/ios/build/
/ios/DerivedData/
/android/build/
/android/app/build/
/android/.gradle/
/android/.kotlin/
/android/.idea/
/android/local.properties
xcuserdata/
*.xcuserstate
*.xcarchive
*.ipa
*.jks
*.keystore
keystore.properties
*.p8
*.p12
*.mobileprovision
.DS_Store
`)
  return zipSync(entries, { mtime: new Date(2025, 0, 1) })
}
