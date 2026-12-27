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
import makeStudioBuildAndroid from '../../runtime/wasm/studio-build-android.mjs'
import { bundleAvailable, checkReleaseManifest, packageBundle } from './bundle.mjs'

const core = makeStudioBuildAndroid({})
const work = fileURLToPath(new URL('../../.work/', import.meta.url))
const signing = join(work, 'studio', 'signing')
const zipOptions = { level: 0, mtime: new Date(2020, 0, 1) }
const flags = value => JSON.parse(value)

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
  if (!jdk) throw new Error(core.jdk_install_error())
  const bin = resolve(jdk, 'bin')
  for (const tool of ['java', 'javac', 'keytool']) {
    if (!await exists(join(bin, tool), constants.X_OK)) throw new Error(core.jdk_missing_error(tool))
  }
  const api = core.select_sdk_api((await names(join(sdk, 'platforms'))).join('\n')) || undefined
  const version = core.select_build_tools((await names(join(sdk, 'build-tools'))).join('\n')) || undefined
  if (!api || !version) throw new Error(core.sdk_install_error())
  const tools = join(sdk, 'build-tools', version)
  const platform = join(sdk, 'platforms', api, 'android.jar')
  for (const file of ['aapt2', 'zipalign', 'lib/d8.jar', 'lib/apksigner.jar', 'core-lambda-stubs.jar']) {
    if (!await exists(join(tools, file), file.endsWith('.jar') ? constants.R_OK : constants.X_OK))
      throw new Error(core.build_tools_missing_error(version, file))
  }
  if (!await exists(platform)) throw new Error(core.sdk_platform_error(api))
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
      detail: core.android_tools_detail(api, version, Boolean(kotlin)) }
  } catch (error) {
    return { available: false, kotlin: false, bundle: false, detail: error.message }
  }
}

function inputs(files, app) {
  let error = core.app_name_error(typeof app?.name === 'string' ? app.name : '')
  if (error) throw new Error(error)
  error = core.app_id_error(typeof app?.id === 'string' ? app.id : '')
  if (error) throw new Error(error)
  if (!files || !Object.hasOwn(files, 'AndroidManifest.xml')) throw new Error(core.manifest_missing_error())
  const names = Object.keys(files)
  error = core.source_count_error(names.length)
  if (error) throw new Error(error)
  if (new Set(names.map(name => name.toLowerCase())).size !== names.length)
    throw new Error(core.duplicate_source_error())
  const java = [], kotlin = [], resources = []
  let size = 0
  for (const [name, body] of Object.entries(files)) {
    const text = typeof body === 'string' ? body : '\0'
    error = core.source_entry_error(name, text, size)
    if (error) throw new Error(error)
    size += Buffer.byteLength(text)
    error = core.source_class_error(name)
    if (error) throw new Error(error)
    const kind = core.source_kind(name)
    if (kind === 1) continue
    if (kind === 2) resources.push(name)
    else if (kind === 3) java.push(name)
    else if (kind === 4) kotlin.push(name)
  }
  if (!java.length && !kotlin.length) throw new Error(core.activity_missing_error())
  return { java: java.sort(), kotlin: kotlin.sort(), resources }
}

// A Gradle project normally supplies its namespace outside the manifest.
// Never interpret build scripts. Prefer MainActivity's declared package
// after skipping license headers and Kotlin file annotations.
function sourceNamespace(files, sources, id) {
  const packages = new Set(), main = new Set()
  for (const path of sources) {
    const name = core.source_package(files[path])
    if (!name) continue
    packages.add(name)
    if (core.source_is_main_activity(path)) main.add(name)
  }
  if (main.size === 1) return main.values().next().value
  if (packages.size === 1) return packages.values().next().value
  if (packages.size > 1 && !packages.has(id))
    throw new Error(core.manifest_error(files['AndroidManifest.xml'], '<manifest',
      'Set the Android namespace with a package attribute.'))
  return id
}

function linkedManifest(files, sources, id) {
  const xml = files['AndroidManifest.xml']
  if (!core.manifest_has_element(xml)) return { text: xml.replaceAll('${applicationId}', id), flags: [] }
  const namespace = core.manifest_has_package(xml)
    ? core.manifest_declared_package_for(xml, id)
    : sourceNamespace(files, sources, id)
  if (!core.namespace_valid(namespace)) throw new Error(core.manifest_namespace_error(xml))
  return {
    text: core.linked_manifest_text(xml, id, namespace),
    flags: JSON.parse(core.linked_manifest_flags(namespace, id)),
  }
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
      await execute(join(bin, 'keytool'), flags(core.keytool_args(join(tmp, 'debug.p12'), password)))
      await chmod(join(tmp, 'debug.p12'), 0o600)
      try { await rename(tmp, home) }
      catch (e) { if (e.code !== 'ENOTEMPTY' && e.code !== 'EEXIST') throw e }
    } finally { await rm(tmp, { recursive: true, force: true }) }
  }
  for (const path of [home, store, pass]) {
    const status = await lstat(path)
    if ((path === home ? !status.isDirectory() : !status.isFile()) || (status.mode & 0o077))
      throw new Error(core.private_signing_error())
  }
  return { store, pass }
}

export async function buildAndroid({ dir, files, app, run, signal, bundle = false }) {
  signal?.throwIfAborted()
  const { java, kotlin, resources } = inputs(files, app)
  const manifest = linkedManifest(files, [...java, ...kotlin], app.id)
  if (bundle && !await bundleAvailable())
    throw new Error(core.missing_bundletool_error())
  const { bin, platform, tools, kotlin: compiler, kotlinDex } = await toolchain()
  if (kotlin.length && !compiler) throw new Error(core.missing_kotlin_error())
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
      if (core.is_warning_line(line) && warnings.length < 32) warnings.push(line)
    }
    return stdout
  }
  const android = (tool, args) => execute(join(tools, tool), args)
  const runJava = args => execute(join(bin, 'java'), [...flags(core.jvm_args()), ...args])
  const jvmRun = runJava
  const archive = join(dir, 'resources.zip'), base = join(dir, 'base.apk')
  const linked = bundle ? join(dir, 'base-proto.apk') : base
  if (resources.length) await android('aapt2', flags(core.aapt2_compile_args(archive)))
  // Source-only imports can lack Gradle's minSdk. AAPT2's default applies
  // only when omitted; it never overrides an explicit manifest minimum.
  const adaptive = resources.some(path => core.adaptive_icon(path, files[path]))
  const rename = manifest.flags.length ? app.id : ''
  await android('aapt2', flags(core.aapt2_link_args(platform, 'AndroidManifest.xml',
    rename, rename, bundle, adaptive, gen, linked, archive, resources.length > 0)))
  if (bundle) {
    checkReleaseManifest(await android('aapt2', flags(core.aapt2_dump_args(linked))))
    // Inspect a binary copy with the same SDK and launcher checks as the APK
    // path. Only the original compiled protobufs go into the base module.
    await android('aapt2', flags(core.aapt2_convert_args(base, linked)))
  }
  // Resolve names and activity aliases exactly as the browser installer
  // will. An APK can be well signed but have no launchable class.
  const baseBytes = await readFile(base, { signal })
  const { app: metadata } = await unpackAPK(baseBytes)
  const xml = files['AndroidManifest.xml']
  if (!core.package_matches(metadata.bundle ?? '', app.id))
    throw new Error(core.manifest_package_mismatch_error(xml))
  if (bundle && !core.positive_version_code(metadata.build ?? ''))
    throw new Error(core.manifest_version_code_error(xml))
  const launcher = metadata.android.activity
  if (!launcher) throw new Error(core.manifest_launcher_error(xml))
  const minApi = metadata.minimum
  if (!core.min_sdk_numeric(minApi ?? '')) throw new Error(core.manifest_min_sdk_error(xml))
  if (adaptive && !core.manifest_has_min_sdk(xml)) warnings.push(core.adaptive_icon_warning(bundle))
  for (const name of await readdir(gen, { recursive: true })) {
    if (name.endsWith('.java')) java.push(join(gen, name))
  }

  // Kotlin resolves Java source symbols, then javac compiles Java against
  // the resulting classes. Neither compiler can load project-supplied plugins.
  if (kotlin.length) {
    await jvmRun([...flags(core.kotlinc_args(compiler.classpath, compiler.stdlib, platform, delimiter, classes)),
      ...kotlin, ...java])
  }
  if (java.length) {
    await execute(join(bin, 'javac'), [...flags(core.javac_flags(platform, join(tools, 'core-lambda-stubs.jar'),
      classes, kotlin.length ? compiler.stdlib : '', delimiter, bundle)), ...java])
  }
  const objects = Object.create(null)
  for (const name of (await readdir(classes, { recursive: true })).sort()) {
    if (name.endsWith('.class')) objects[name] = await readFile(join(classes, name))
  }
  if (!core.activity_class_present(launcher, Object.keys(objects).join('\n')))
    throw new Error(core.manifest_activity_error(xml, launcher))
  const jar = join(dir, 'app.jar')
  await writeFile(jar, zipSync(objects, zipOptions))
  const classpath = core.d8_classpath(kotlin.length > 0, kotlinDex, join(tools, 'lib/d8.jar'))
  await jvmRun(flags(core.d8_args(classpath, bundle, minApi, platform, dex, jar,
    kotlin.length ? compiler.stdlib : '')))

  const entries = bundle ? Object.create(null) : unzipSync(baseBytes)
  for (const name of (await readdir(dex)).sort()) {
    if (/^classes\d*\.dex$/.test(name)) entries[name] = await readFile(join(dex, name))
  }
  if (!entries['classes.dex']) throw new Error(core.missing_dex_error())
  if (bundle) {
    const bytes = await packageBundle({ dir, source, linked, dex: entries, jvmRun, zipOptions, signal })
    return { bytes, filename: core.output_filename(app.name, true), format: 'aab', warnings }
  }

  // Keep resources.arsc uncompressed and align it before signing. Repacking
  // or aligning an already signed file would break APK Signature Scheme v2.
  const plain = join(dir, 'plain.apk'), aligned = join(dir, 'aligned.apk'), signed = join(dir, 'signed.apk')
  await writeFile(plain, zipSync(entries, zipOptions))
  await android('zipalign', flags(core.zipalign_args(plain, aligned)))
  const { store, pass } = await debugKey(bin, execute)
  const signer = join(tools, 'lib/apksigner.jar')
  await jvmRun(flags(core.apksigner_sign_args(signer, store, pass, signed, aligned)))
  await jvmRun(flags(core.apksigner_verify_args(signer, signed)))
  return { bytes: await readFile(signed, { signal }), filename: core.output_filename(app.name, false),
    format: 'apk', warnings }
}
