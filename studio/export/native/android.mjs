import { readFile } from 'node:fs/promises'
import makeStudioExportAndroid from '../../../runtime/wasm/studio-export-android.mjs'

const engine = makeStudioExportAndroid({})

function result(text) {
  const value = JSON.parse(text)
  if (Object.hasOwn(value, 'error')) throw new Error(value.error)
  return value
}

export async function androidProject({ app, android }, stem, add) {
  const paths = Object.keys(android)
  const activity = paths.find(path => /(?:^|\/)MainActivity\.(java|kt)$/.test(path))
  const source = android['AndroidManifest.xml']
  if (!source) throw new Error('Add AndroidManifest.xml to the Android project.')
  if (!paths.some(path => /\.(java|kt)$/.test(path))) throw new Error('Add a Java or Kotlin activity.')

  // Android resolves relative component names and R against the namespace.
  // The installed ID can change without rewriting the user's package names.
  const manifest = result(engine.manifest_parse(source))
  let namespace = manifest.namespace
  if (namespace === undefined) {
    const activityPackage = activity ? engine.package_name(android[activity]) : ''
    namespace = activityPackage !== '' ? activityPackage : app.id
  }
  if (!engine.valid_package(namespace)) throw new Error('Invalid Android manifest package.')

  for (const path of paths) {
    const text = android[path]
    const route = result(engine.source_route(path, text, namespace))
    if (route.kind === 'manifest') add('android/app/src/main/AndroidManifest.xml', manifest.xml)
    else if (route.kind === 'res') add('android/app/src/main/' + path, text)
    else add(route.dest, text)
  }

  // Respect localized labels. Override an old literal label with a higher
  // priority manifest only when the app has actually been renamed.
  const label = manifest.label
  const displayXml = engine.display_manifest(app.name, Object.hasOwn(manifest, 'label'), label ?? '')
  const display = displayXml !== ''
  if (display) add('android/app/src/display/AndroidManifest.xml', displayXml)

  add('android/settings.gradle.kts', engine.settings_gradle(stem))
  add('android/build.gradle.kts', engine.root_build_gradle())
  const build = result(engine.app_build_gradle(app.id, namespace, source, display))
  add('android/app/build.gradle.kts', build.gradle)
  add('android/gradle.properties', engine.gradle_properties())

  // Unmodified output from Gradle 9.8.2's wrapper task. The properties pin
  // the binary distribution and its SHA-256. No installed Gradle is required.
  for (const file of ['gradlew', 'gradlew.bat', 'gradle-wrapper.jar', 'gradle-wrapper.properties']) {
    const folder = file.startsWith('gradle-wrapper.') ? 'gradle/wrapper/' : ''
    add('android/' + folder + file, await readFile(new URL(file, import.meta.url)))
  }
}
