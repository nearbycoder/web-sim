import { readFile } from 'node:fs/promises'

const namespacePattern = /^[A-Za-z]\w*(?:\.[A-Za-z]\w*)*$/

function packageName(text) {
  return text.match(/^\s*package[ \t]+([A-Za-z]\w*(?:\.[A-Za-z]\w*)*)\s*(?:;|$)/m)?.[1]
}

// AGP 9 rejects SDK attributes in the main manifest. Extract just the build
// settings, preserving comments, custom namespaces, tools:overrideLibrary,
// permissions and components. The original stays verbatim in studio.json.
function gradleManifest(source) {
  const settings = {}
  let prefix = 'android:'
  const element = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|(?:^[ \t]*)?<(manifest|uses-sdk|application)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>(?:\s*<\/uses-sdk\s*>)?(?:[ \t]*\r?\n)?/gm
  const attribute = /(?<!\s)\s+([\w.:-]+)\s*=\s*("[^"]*"|'[^']*')/g
  const xml = source.replace(element, (tag, kind) => {
    if (!kind) return tag
    if (kind === 'manifest') {
      const ns = tag.match(/\sxmlns:([\w.-]+)\s*=\s*["']http:\/\/schemas\.android\.com\/apk\/res\/android["']/)
      if (ns) prefix = ns[1] + ':'
    }
    const changed = tag.replace(attribute, (raw, key, quoted) => {
      const value = quoted.slice(1, -1)
      if (kind === 'manifest' && key === 'package') {
        settings.namespace = value
        return ''
      }
      if (!key.startsWith(prefix)) return raw
      const name = key.slice(prefix.length)
      if (kind === 'application' && name === 'label') settings.label = value
      if (kind === 'manifest' && name === 'versionName') {
        // Preserve resource references and XML entities in their original context.
        settings.versionName = /^[\w. +\-]+$/.test(value) ? value : null
        return settings.versionName ? '' : raw
      }
      if ((kind === 'manifest' && name === 'versionCode') ||
          (kind === 'uses-sdk' && /^(min|target|max)SdkVersion$/.test(name))) {
        if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 2147483647)
          throw new Error(`Use a positive integer for Android ${name}.`)
        settings[name] = Number(value)
        return ''
      }
      return raw
    })
    return /^<uses-sdk\s*(?:\/>|>\s*<\/uses-sdk\s*>)$/.test(changed.trim()) ? '' : changed
  })
  return { xml, ...settings }
}

function appBuild(id, namespace, manifest, display) {
  const { minSdkVersion = 23, targetSdkVersion = 35, maxSdkVersion, versionCode = 1, versionName = '1.0' } = manifest
  if (minSdkVersion > targetSdkVersion || targetSdkVersion > 35 || maxSdkVersion < minSdkVersion)
    throw new Error('Use compatible Android SDK versions with a target up to API 35.')
  const config = {
    applicationId: id, minSdk: minSdkVersion, targetSdk: targetSdkVersion, maxSdk: maxSdkVersion, versionCode, versionName,
  }
  const settings = Object.entries(config).filter(([, value]) => value != null)
    .map(([key, value]) => `        ${key} = ${JSON.stringify(value)}`).join('\n')
  return `plugins {
    id("com.android.application")
}

android {
    namespace = "${namespace}"
    compileSdk = 35

    defaultConfig {
${settings}
    }
${display ? `
    // Keep the imported manifest intact when the project name changes.
    sourceSets {
        getByName("debug").manifest.srcFile("src/display/AndroidManifest.xml")
        getByName("release").manifest.srcFile("src/display/AndroidManifest.xml")
    }
` : ''}
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}
`
}

export async function androidProject({ app, android }, stem, add) {
  const paths = Object.keys(android)
  const activity = paths.find(path => /(?:^|\/)MainActivity\.(java|kt)$/.test(path))
  const source = android['AndroidManifest.xml']
  if (!source) throw new Error('Add AndroidManifest.xml to the Android project.')
  if (!paths.some(path => /\.(java|kt)$/.test(path))) throw new Error('Add a Java or Kotlin activity.')

  // Android resolves relative component names and R against the namespace.
  // The installed ID can change without rewriting the user's package names.
  const manifest = gradleManifest(source)
  const namespace = manifest.namespace ?? (activity && packageName(android[activity])) ?? app.id
  if (!namespacePattern.test(namespace)) throw new Error('Invalid Android manifest package.')

  for (const path of paths) {
    const text = android[path]
    if (path.endsWith('.xml') && /<!\s*(DOCTYPE|ENTITY)\b/i.test(text))
      throw new Error('Android XML cannot contain DOCTYPE or ENTITY declarations.')
    if (path === 'AndroidManifest.xml') {
      add('android/app/src/main/AndroidManifest.xml', manifest.xml)
    } else if (/^res\/[\w+-]+\/\w+\.\w+$/.test(path)) {
      add('android/app/src/main/' + path, text)
    } else if (!path.startsWith('res/') && /\.(java|kt)$/.test(path)) {
      const folder = (packageName(text) ?? namespace).replaceAll('.', '/')
      const relative = path.includes('/') ? path : folder + '/' + path
      add('android/app/src/main/java/' + relative, text)
    } else throw new Error('Unsupported Android source path: ' + path)
  }

  // Respect localized labels. Override an old literal label with a higher
  // priority manifest only when the app has actually been renamed.
  const { label } = manifest
  const display = label !== app.name && !/^[@?]/.test(label ?? '')
  if (display) {
    const name = app.name.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    add('android/app/src/display/AndroidManifest.xml', `<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:tools="http://schemas.android.com/tools">
    <application android:label="${name}"${label == null ? '' : ' tools:replace="android:label"'}/>
</manifest>
`)
  }

  add('android/settings.gradle.kts', `pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "${stem}"
include(":app")
`)
  add('android/build.gradle.kts', `// AGP 9 supplies built-in Kotlin support. Pin the compiler it uses.
buildscript {
    dependencies {
        classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:2.4.21")
    }
}

plugins {
    id("com.android.application") version "9.4.1" apply false
}
`)
  add('android/app/build.gradle.kts', appBuild(app.id, namespace, manifest, display))
  add('android/gradle.properties', 'org.gradle.jvmargs=-Xmx2048m -Dfile.encoding=UTF-8\n')

  // Unmodified output from Gradle 9.8.2's wrapper task. The properties pin
  // the binary distribution and its SHA-256. No installed Gradle is required.
  for (const file of ['gradlew', 'gradlew.bat', 'gradle-wrapper.jar', 'gradle-wrapper.properties']) {
    const folder = file.startsWith('gradle-wrapper.') ? 'gradle/wrapper/' : ''
    add('android/' + folder + file, await readFile(new URL(file, import.meta.url)))
  }
}
