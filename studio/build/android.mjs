// The studio accepts Android sources and text resources. Only the SDK and
// compilers chosen here run on the host. Gradle scripts, JARs, annotation
// processors and compiler plugins from a project never enter the toolchain.
import { randomBytes } from 'node:crypto'
import { access, chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { unzipSync, zipSync } from 'fflate'
import { unpackAPK } from '../../runtime/android/package.mjs'
import { bundleAvailable, checkReleaseManifest, packageBundle } from './bundle.mjs'

const work = fileURLToPath(new URL('../../.work/', import.meta.url))
const signing = join(work, 'studio', 'signing')
const jvm = ['-Xmx768m', '-XX:TieredStopAtLevel=1', '-XX:ActiveProcessorCount=4', '-Dfile.encoding=UTF-8']
const zipOptions = { level: 0, mtime: new Date(2020, 0, 1) }

async function exists(path, mode = constants.R_OK) {
  try { await access(path, mode); return true }
  catch { return false }
}

async function names(path) {
  try { return (await readdir(path)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true })) }
  catch { return [] }
}

async function fromPath(command) {
  for (const dir of (process.env.PATH || '').split(delimiter)) {
    if (!isAbsolute(dir)) continue
    const path = join(dir, command)
    if (await exists(path, constants.X_OK)) return dirname(dirname(await realpath(path)))
  }
}

async function kotlinLibrary(lib) {
  const contents = await names(lib)
  const jars = contents.filter(n =>
    /^(?:kotlin-(?:compiler(?:-embeddable)?|build-tools-api|daemon-embeddable|stdlib|reflect|script-runtime)|kotlinx-coroutines-core-jvm|annotations|trove4j)(?:-\d[\w.-]*)?\.jar$/.test(n))
  const runtime = jars.find(n => /^kotlin-stdlib(?:-\d[\w.-]*)?\.jar$/.test(n))
  if (!runtime || !jars.some(n => n.startsWith('kotlin-compiler'))) return
  return { classpath: jars.map(n => join(lib, n)).join(delimiter), stdlib: join(lib, runtime) }
}

async function findKotlin() {
  const installed = process.env.KOTLIN_HOME || await fromPath('kotlinc')
  if (installed) return kotlinLibrary(resolve(installed, 'lib'))
  // A Gradle distribution already embeds the compiler and its matching
  // standard library. Use those jars directly without running the wrapper.
  const cache = process.env.GRADLE_USER_HOME || join(work, 'gradle')
  for (const home of new Set([cache, join(homedir(), '.gradle')])) {
    const root = resolve(home, 'wrapper/dists')
    for (const dist of (await names(root)).filter(n => /^gradle-\d[\d.]*-(bin|all)$/.test(n))) {
      for (const hash of await names(join(root, dist))) {
        const found = await kotlinLibrary(join(root, dist, hash, dist.slice(0, -4), 'lib'))
        if (found) return found
      }
    }
  }
}

async function toolchain() {
  const sdk = resolve(process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || join(work, 'android-sdk'))
  const jdk = process.env.JAVA_HOME || (await exists(join(work, 'jdk/bin/javac')) ? join(work, 'jdk') : await fromPath('javac'))
  if (!jdk) throw new Error('Set JAVA_HOME to a JDK installation.')
  const bin = resolve(jdk, 'bin')
  for (const tool of ['java', 'javac', 'keytool']) {
    if (!await exists(join(bin, tool), constants.X_OK)) throw new Error(`Missing ${tool} in the configured JDK.`)
  }
  const api = (await names(join(sdk, 'platforms'))).find(n => /^android-\d+(?:\.\d+)?$/.test(n))
  const version = (await names(join(sdk, 'build-tools'))).find(n => /^\d+\.\d+\.\d+$/.test(n))
  if (!api || !version) throw new Error('Install Android SDK Platform and Build Tools and set ANDROID_HOME.')
  const tools = join(sdk, 'build-tools', version)
  const platform = join(sdk, 'platforms', api, 'android.jar')
  for (const file of ['aapt2', 'zipalign', 'lib/d8.jar', 'lib/apksigner.jar', 'core-lambda-stubs.jar']) {
    if (!await exists(join(tools, file), file.endsWith('.jar') ? constants.R_OK : constants.X_OK))
      throw new Error(`Android Build Tools ${version} is missing ${file}.`)
  }
  if (!await exists(platform)) throw new Error(`Install the SDK platform for ${api}.`)
  const kotlin = await findKotlin()
  // Recent Kotlin metadata can be newer than the bundled D8 in older SDKs.
  const r8 = join(sdk, 'cmdline-tools/latest/lib/r8-classpath.jar')
  const kotlinDex = await exists(r8) ? r8 : join(tools, 'lib/d8.jar')
  return { bin, platform, tools, kotlin, kotlinDex, api, version }
}

export async function androidTools() {
  try {
    const { api, kotlin, version } = await toolchain()
    return { available: true, kotlin: Boolean(kotlin), bundle: await bundleAvailable(),
      detail: `Android SDK ${api.slice(8)} · Build Tools ${version} · Java${kotlin ? ' + Kotlin' : ''}` }
  } catch (error) {
    return { available: false, kotlin: false, bundle: false, detail: error.message }
  }
}

function inputs(files, app) {
  if (typeof app?.name !== 'string' || !app.name.trim() || app.name.length > 96 || /[\x00-\x1f]/.test(app.name))
    throw new Error('A valid app name is required.')
  if (typeof app.id !== 'string' || app.id.length > 255 || !/^[a-zA-Z]\w*(?:\.[a-zA-Z]\w*)+$/.test(app.id))
    throw new Error('Use an Android application ID such as dev.websim.daymark.')
  if (!files || !Object.hasOwn(files, 'AndroidManifest.xml')) throw new Error('Add AndroidManifest.xml to the Android project.')
  const names = Object.keys(files)
  if (names.length > 128) throw new Error('Supply up to 128 Android source files.')
  if (new Set(names.map(name => name.toLowerCase())).size !== names.length) throw new Error('Duplicate Android source file.')
  const java = [], kotlin = [], resources = []
  let size = 0
  for (const [name, body] of Object.entries(files)) {
    if (name.length > 240 || typeof body !== 'string' || body.includes('\0') ||
        name.split('/').some(part => !/^[\w$][\w$.+-]*$/.test(part))) {
      throw new Error('Invalid Android source path or content.')
    }
    size += Buffer.byteLength(body)
    if (size > 2 * 1024 * 1024) throw new Error('Android source exceeds 2 MiB.')
    if (name.endsWith('.xml') && /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(body))
      throw new Error(`${name} cannot include external XML declarations.`)
    if (name === 'AndroidManifest.xml') continue
    if (name.startsWith('res/')) {
      if (!/^res\/[\w+-]+\/[\w]+\.[\w]+$/.test(name)) throw new Error(`Invalid Android resource name ${name}.`)
      resources.push(name)
    } else if (name.endsWith('.java')) java.push(name)
    else if (name.endsWith('.kt')) kotlin.push(name)
    else throw new Error(`Unsupported Android source file ${name}.`)
  }
  if (!java.length && !kotlin.length) throw new Error('Add a Java or Kotlin activity to the Android project.')
  return { java: java.sort(), kotlin: kotlin.sort(), resources }
}

function manifestError(xml, marker, message) {
  const offset = xml.indexOf(marker)
  const line = offset < 0 ? 1 : xml.slice(0, offset).split('\n').length
  return new Error(`AndroidManifest.xml:${line}: error: ${message}`)
}

// A Gradle project normally supplies its namespace outside the manifest.
// Never interpret build scripts. Prefer MainActivity's declared package
// after skipping license headers and Kotlin file annotations.
function sourceNamespace(files, sources, id) {
  const packages = new Set(), main = new Set()
  for (const path of sources) {
    const text = files[path]
    const header = /\s+|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|@file:[^\r\n]*/y
    let index = 0
    while (header.exec(text)) index = header.lastIndex
    const name = /^package[ \t]+([A-Za-z]\w*(?:\.[A-Za-z]\w*)*)[ \t]*(?:;|\r?\n|$)/.exec(text.slice(index))?.[1]
    if (!name) continue
    packages.add(name)
    if (/(?:^|\/)MainActivity\.(java|kt)$/.test(path)) main.add(name)
  }
  if (main.size === 1) return main.values().next().value
  if (packages.size === 1) return packages.values().next().value
  if (packages.size > 1 && !packages.has(id))
    throw manifestError(files['AndroidManifest.xml'], '<manifest', 'Set the Android namespace with a package attribute.')
  return id
}

function linkedManifest(files, sources, id) {
  const xml = files['AndroidManifest.xml']
  // Match complete tags so commented examples and quoted text never supply
  // a package. Leave all newlines in place for source diagnostics.
  const elements = /<!--[\s\S]*?(?:-->|$)|<\?[\s\S]*?(?:\?>|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<([\w.-]+)(?=[\s/>])(?:[^"'<>]|"[^"<]*"|'[^'<]*')*>/g
  const attributes = /(?<!\s)\s+([\w.:-]+)\s*=\s*("[^"]*"|'[^']*')/g
  let namespace, android = 'android'
  const text = xml.replaceAll('${applicationId}', id).replace(elements, (tag, kind) => {
    if (kind === 'manifest' && namespace === undefined) {
      const attrs = new Map([...tag.matchAll(attributes)].map(m => [m[1], m[2].slice(1, -1)]))
      namespace = attrs.get('package') ?? sourceNamespace(files, sources, id)
      if (namespace.length > 255 || !/^[A-Za-z]\w*(?:\.[A-Za-z]\w*)*$/.test(namespace))
        throw manifestError(xml, 'package', 'Invalid Android namespace in the manifest.')
      for (const [name, value] of attrs) {
        if (name.startsWith('xmlns:') && value === 'http://schemas.android.com/apk/res/android') android = name.slice(6)
      }
      return attrs.has('package') ? tag : tag.replace('<manifest', `<manifest package="${namespace}"`)
    }
    if (!namespace || namespace === id || !['activity-alias', 'activity', 'application'].includes(kind)) return tag
    // AAPT2 resolves component names on rename, but leaves alias targets,
    // parent activities and secondary application classes relative.
    return tag.replace(attributes, (attribute, name, quoted) => {
      if (!name.startsWith(android + ':') ||
          !['targetActivity', 'parentActivityName', 'backupAgent', 'appComponentFactory', 'manageSpaceActivity']
            .includes(name.slice(android.length + 1))) return attribute
      const value = quoted.slice(1, -1)
      if (!/^(?:\.(?:[\w$]+\.)*)?[\w$]+$/.test(value)) return attribute
      const full = namespace + (value.startsWith('.') ? '' : '.') + value
      return attribute.slice(0, -quoted.length) + quoted[0] + full + quoted[0]
    })
  })
  // Keep R.java under the source namespace. Android installs the APK and
  // addresses its compiled resources under the Studio project ID.
  const flags = namespace && namespace !== id ? ['--rename-manifest-package', id, '--rename-resources-package', id] : []
  return { text, flags }
}

// Generate a private, local debug identity once so edited APKs can update a
// previous install. Publish the whole directory atomically, including when
// concurrent first builds race. Never sign with a production identity.
async function debugKey(bin, execute) {
  const home = join(signing, 'android')
  const store = join(home, 'debug.p12'), pass = join(home, 'password')
  await mkdir(signing, { recursive: true, mode: 0o700 })
  if (!await exists(home)) {
    const tmp = await mkdtemp(join(signing, '.new-'))
    try {
      const password = join(tmp, 'password')
      await writeFile(password, randomBytes(32).toString('hex'), { mode: 0o600 })
      await execute(join(bin, 'keytool'), ['-genkeypair', '-noprompt', '-storetype', 'PKCS12',
        '-keystore', join(tmp, 'debug.p12'), '-storepass:file', password, '-alias', 'androiddebugkey',
        '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000', '-dname', 'CN=Web Sim Studio Debug'])
      await chmod(join(tmp, 'debug.p12'), 0o600)
      try { await rename(tmp, home) }
      catch (e) { if (e.code !== 'ENOTEMPTY' && e.code !== 'EEXIST') throw e }
    } finally { await rm(tmp, { recursive: true, force: true }) }
  }
  for (const path of [home, store, pass]) {
    const status = await lstat(path)
    if ((path === home ? !status.isDirectory() : !status.isFile()) || (status.mode & 0o077))
      throw new Error('Studio requires a private Android debug signing directory and key files.')
  }
  return { store, pass }
}

export async function buildAndroid({ dir, files, app, run, signal, bundle = false }) {
  signal?.throwIfAborted()
  const { java, kotlin, resources } = inputs(files, app)
  const manifest = linkedManifest(files, [...java, ...kotlin], app.id)
  if (bundle && !await bundleAvailable())
    throw new Error('Install the standalone bundletool-all JAR in .work/studio/tools/bundletool.jar or set STUDIO_BUNDLETOOL.')
  const { bin, platform, tools, kotlin: compiler, kotlinDex } = await toolchain()
  if (kotlin.length && !compiler) throw new Error('Install Kotlin and set KOTLIN_HOME to compile .kt files.')
  const source = join(dir, 'source'), classes = join(dir, 'classes')
  const gen = join(dir, 'generated'), dex = join(dir, 'dex')
  for (const path of [source, classes, gen, dex]) await mkdir(path, { mode: 0o700 })
  for (const [name, body] of Object.entries(files)) {
    const path = join(source, name)
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await writeFile(path, name === 'AndroidManifest.xml' ? manifest.text : body, { flag: 'wx', mode: 0o600, signal })
  }
  const warnings = []
  async function execute(command, args) {
    signal?.throwIfAborted()
    const { stdout, stderr } = await run(command, args, { cwd: source, timeoutMs: 45000, signal })
    signal?.throwIfAborted()
    for (const line of String(stderr ?? '').split('\n')) {
      if (/\bwarning:/i.test(line) && warnings.length < 32) warnings.push(line)
    }
    return stdout
  }
  const android = (tool, args) => execute(join(tools, tool), args)
  const jvmRun = args => execute(join(bin, 'java'), [...jvm, ...args])
  const archive = join(dir, 'resources.zip'), base = join(dir, 'base.apk')
  const linked = bundle ? join(dir, 'base-proto.apk') : base
  if (resources.length) await android('aapt2', ['compile', '--dir', 'res', '-o', archive])
  // Source-only imports can lack Gradle's minSdk. AAPT2's default applies
  // only when omitted; it never overrides an explicit manifest minimum.
  const adaptive = resources.some(path => /^res\/(mipmap|drawable)(-[\w+-]+)?\/\w+\.xml$/.test(path) &&
    !/-v\d+\//.test(path) && /<adaptive-icon\b/.test(files[path].replace(/<!--[\s\S]*?(?:-->|$)/g, '')))
  await android('aapt2', ['link', '-I', platform, '--manifest', 'AndroidManifest.xml', ...manifest.flags,
    ...(bundle ? ['--proto-format', '--exclude-sources'] : ['--debug-mode']),
    '--min-sdk-version', adaptive ? '26' : '23', '--target-sdk-version', '35',
    '--version-code', '1', '--version-name', '1.0', '--java', gen, '-o', linked,
    ...(resources.length ? [archive] : [])])
  if (bundle) {
    checkReleaseManifest(await android('aapt2', ['dump', 'xmltree', '--file', 'AndroidManifest.xml', linked]))
    // Inspect a binary copy with the same SDK and launcher checks as the APK
    // path. Only the original compiled protobufs go into the base module.
    await android('aapt2', ['convert', '--output-format', 'binary', '-o', base, linked])
  }
  // Resolve names and activity aliases exactly as the browser installer
  // will. An APK can be well signed but have no launchable class.
  const baseBytes = await readFile(base, { signal })
  const { app: metadata } = await unpackAPK(baseBytes)
  const xml = files['AndroidManifest.xml']
  if (metadata.bundle !== app.id) throw manifestError(xml, 'package', 'The compiled APK does not match the project ID.')
  if (bundle && !(Number(metadata.build) > 0))
    throw manifestError(xml, 'versionCode', 'Use a positive version code for the App Bundle.')
  const launcher = metadata.android.activity
  if (!launcher) throw manifestError(xml, '<application', 'Add a launcher activity.')
  const minApi = metadata.minimum
  if (!/^\d+$/.test(minApi)) throw manifestError(xml, 'minSdkVersion', 'Use a numeric minimum SDK version.')
  if (adaptive && !/\bminSdkVersion\s*=/.test(xml))
    warnings.push((bundle ? 'App Bundle' : 'Preview') + ' uses API 26 as the minimum for the adaptive icon. Set minSdkVersion explicitly in AndroidManifest.xml.')
  for (const name of await readdir(gen, { recursive: true })) {
    if (name.endsWith('.java')) java.push(join(gen, name))
  }

  // Kotlin resolves Java source symbols, then javac compiles Java against
  // the resulting classes. Neither compiler can load project-supplied plugins.
  if (kotlin.length) {
    await jvmRun(['-cp', compiler.classpath, 'org.jetbrains.kotlin.cli.jvm.K2JVMCompiler',
      '-jvm-target', '1.8', '-no-stdlib', '-no-reflect', '-no-jdk',
      '-classpath', [platform, compiler.stdlib].join(delimiter), '-d', classes, ...kotlin, ...java])
  }
  if (java.length) {
    await execute(join(bin, 'javac'), [...jvm.map(arg => '-J' + arg), '-encoding', 'UTF-8', '-proc:none',
      '-source', '8', '-target', '8', '-Xlint:-options', bundle ? '-g:source,lines' : '-g',
      '-bootclasspath', [join(tools, 'core-lambda-stubs.jar'), platform].join(delimiter),
      '-classpath', [classes, ...(kotlin.length ? [compiler.stdlib] : [])].join(delimiter), '-d', classes, ...java])
  }
  const objects = Object.create(null)
  for (const name of (await readdir(classes, { recursive: true })).sort()) {
    if (name.endsWith('.class')) objects[name] = await readFile(join(classes, name))
  }
  if (!launcher.startsWith('android.') && !objects[launcher.replaceAll('.', '/') + '.class']) {
    throw manifestError(xml, launcher.split('.').at(-1), `No compiled activity named ${launcher}. Check its package and class name.`)
  }
  const jar = join(dir, 'app.jar')
  await writeFile(jar, zipSync(objects, zipOptions))
  await jvmRun(['-cp', kotlin.length ? kotlinDex : join(tools, 'lib/d8.jar'), 'com.android.tools.r8.D8',
    bundle ? '--release' : '--debug', '--min-api', minApi, '--lib', platform, '--output', dex, jar, ...(kotlin.length ? [compiler.stdlib] : [])])

  const name = app.name.replace(/[^A-Za-z0-9_.-]+/g, '-').replace(/^[.-]+/, '').slice(0, 64) || 'App'
  const entries = bundle ? Object.create(null) : unzipSync(baseBytes)
  for (const name of (await readdir(dex)).sort()) {
    if (/^classes\d*\.dex$/.test(name)) entries[name] = await readFile(join(dex, name))
  }
  if (!entries['classes.dex']) throw new Error('Android compilation produced no primary DEX image.')
  if (bundle) {
    const bytes = await packageBundle({ dir, source, linked, dex: entries, jvmRun, zipOptions, signal })
    return { bytes, filename: name + '-unsigned.aab', format: 'aab', warnings }
  }

  // Keep resources.arsc uncompressed and align it before signing. Repacking
  // or aligning an already signed file would break APK Signature Scheme v2.
  const plain = join(dir, 'plain.apk'), aligned = join(dir, 'aligned.apk'), signed = join(dir, 'signed.apk')
  await writeFile(plain, zipSync(entries, zipOptions))
  await android('zipalign', ['4', plain, aligned])
  const { store, pass } = await debugKey(bin, execute)
  const signer = join(tools, 'lib/apksigner.jar')
  await jvmRun(['-jar', signer, 'sign', '--ks', store, '--ks-key-alias', 'androiddebugkey',
    '--ks-pass', 'file:' + pass, '--v4-signing-enabled', 'false', '--out', signed, aligned])
  await jvmRun(['-jar', signer, 'verify', signed])
  return { bytes: await readFile(signed, { signal }), filename: name + '.apk', format: 'apk', warnings }
}
