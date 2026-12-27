// Studio builds an ARM64 preview package for Web Sim, or a SwiftUI/WASI
// reactor. Device archives are a separate build with Apple's SDK.
import { access, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zipSync } from 'fflate'
import { encode } from 'fast-png'
import { parseImage } from '../../runtime/ios/image.mjs'
import makeStudioBuildIos from '../../runtime/wasm/studio-build-ios.mjs'
import { buildSwift } from './apple/swift.mjs'

const iosCore = makeStudioBuildIos({})

const apple = fileURLToPath(new URL('./apple', import.meta.url))
const root = resolve(apple, '../../..')
const swiftRoot = join(root, '.work/swift')
const ui = join(root, 'ios/SwiftUI')

async function first(paths, mode = constants.R_OK) {
  for (const path of paths) {
    if (!path) continue
    try { await access(path, mode); return path } catch { /* next candidate */ }
  }
}
async function executable(name, preferred) {
  const paths = (process.env.PATH ?? '').split(delimiter).filter(p => p.startsWith('/'))
  return first([preferred, ...paths.map(p => join(p, name))], constants.X_OK)
}
async function toolchain() {
  const installed = (await readdir(swiftRoot, { withFileTypes: true }).catch(() => []))
    .filter(entry => entry.isDirectory()).map(entry => entry.name)
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
  const compiler = installed.find(name => /^swift-.+-RELEASE-[\w.-]+$/.test(name))
  const sdkPaths = installed.filter(name => name.endsWith('.artifactbundle'))
    .map(name => join(swiftRoot, name, basename(name, '.artifactbundle'), 'wasm32-unknown-wasip1'))
  const sdk = await first([process.env.SWIFT_WASI_SDK, ...sdkPaths])
  const [clang, ld, swiftc, wasmLD, compat] = await Promise.all([
    executable('clang', process.env.CLANG), executable('ld64.lld', process.env.LD64_LLD),
    executable('swiftc', process.env.SWIFTC || (compiler && join(swiftRoot, compiler, 'usr/bin/swiftc'))),
    executable('wasm-ld', process.env.WASM_LD), first([join(swiftRoot, 'compat')]),
  ])
  const swift = swiftc && wasmLD && sdk && await first([join(sdk, 'WASI.sdk')])
    && await first([join(sdk, 'swift.xctoolchain/usr/lib/swift_static')])
  return { clang, ld, swiftc, wasmLD, sdk, compat, swift: Boolean(swift) }
}

export async function iosTools() {
  const { clang, ld, swift } = await toolchain()
  const available = Boolean(clang && ld)
  const native = available ? 'Clang · ARM64 Web Sim preview' : 'Install clang and ld64.lld for UIKit previews'
  return { available, swift, detail: native + (swift ? ' · SwiftUI/WASI' : ' · Swift WASI SDK unavailable') }
}

function validate(files, app) {
  if (typeof app?.name !== 'string' || !app.name.isWellFormed() || !iosCore.app_name_valid(app.name)) {
    throw new Error('A valid app name is required.')
  }
  if (typeof app.id !== 'string' || !iosCore.bundle_id_valid(app.id)) {
    throw new Error('Use a bundle identifier such as dev.websim.daymark.')
  }
  if (!files || typeof files !== 'object' || ![null, Object.prototype].includes(Object.getPrototypeOf(files))) {
    throw new Error('Expected a map of iOS source files.')
  }
  const names = Object.keys(files).sort()
  if (!names.length || names.length > 128) throw new Error('Supply 1–128 iOS source files.')
  let size = 0
  for (const name of names) {
    const text = files[name]
    if (!iosCore.source_name_valid(name)
        || typeof text !== 'string' || !text.isWellFormed() || text.includes('\0')) {
      throw new Error('Invalid iOS source file: ' + name)
    }
    size += Buffer.byteLength(text)
    if (size > 2 * 1024 * 1024) throw new Error('iOS source exceeds 2 MiB.')
  }
  const [code, detail = ''] = iosCore.plan_sources(names.join('\n')).split('\t')
  if (code === '1') throw new Error('Supply 1–128 iOS source files.')
  if (code === '2') throw new Error('Invalid iOS source file: ' + detail)
  if (code === '3') throw new Error('Duplicate iOS source file.')
  if (code === '4') throw new Error('An iOS source file cannot also be a folder.')
  if (code === '5') throw new Error('Build SwiftUI or Objective-C separately.')
  if (code === '6') throw new Error('Add a .m file with a main function.')
  if (code !== '0') throw new Error('Unable to plan the iOS build.')
  return { names, swift: detail === 'swift' }
}

export async function buildIOS({ dir, files, app, run, signal }) {
  signal?.throwIfAborted()
  const { names, swift } = validate(files, app)
  if (!dir || !isAbsolute(dir)) throw new Error('Expected an absolute iOS build directory.')
  const tools = await toolchain()
  const name = iosCore.executable_name(app.name)
  const warnings = []
  // Only the fixed tool commands below run. The Studio server supplies an
  // isolated runner. Language features such as #include require that boundary.
  async function compile(command, args, env = {}) {
    signal?.throwIfAborted()
    const { stderr } = await run(command, args, { cwd: dir, env, signal, timeoutMs: 60000 })
    signal?.throwIfAborted()
    const remaining = 32 - warnings.length
    const found = remaining > 0 ? iosCore.warning_lines(String(stderr ?? ''), remaining) : ''
    if (found) warnings.push(...found.split('\n'))
  }
  async function stage() {
    for (const path of names) {
      signal?.throwIfAborted()
      const destination = join(dir, path)
      await mkdir(dirname(destination), { recursive: true })
      await writeFile(destination, files[path], { flag: 'wx', mode: 0o600 })
    }
  }
  if (swift) {
    if (!tools.swift) throw new Error('SwiftUI previews require swiftc, a matching Swift WASI SDK and wasm-ld.')
    return buildSwift({ dir, app, name, names, tools, root, apple, ui, compile, stage, warnings })
  }
  if (!tools.clang || !tools.ld) throw new Error('UIKit previews require clang and ld64.lld.')
  await stage()
  await mkdir(join(dir, '.native'), { mode: 0o700 })
  const objects = []
  for (const source of names.filter(path => path.endsWith('.m'))) {
    const object = '.native/unit-' + objects.length + '.o'
    await compile(tools.clang, [
      '--no-default-config', '-target', 'arm64-apple-ios16', '-Oz', '-fobjc-arc', '-fblocks',
      '-fno-color-diagnostics', '-ferror-limit=20', '-nostdinc', '-I', apple, '-I', join(root, 'examples/uikit'),
      '-I', '.', '-c', source, '-o', object,
    ])
    objects.push(object)
  }
  await compile(tools.ld, [
    '-arch', 'arm64', '-platform_version', 'ios', '16', '16', '-fixup_chains',
    '-adhoc_codesign', '-undefined', 'dynamic_lookup', '-o', '.native/' + name, ...objects,
  ])
  const binary = await readFile(join(dir, '.native', name))
  // The preview resolves platform APIs dynamically. With dynamic lookup the
  // linker also accepts a missing main, producing a stub rather than a launch.
  const image = parseImage(binary)
  if (image.imports.some(symbol => symbol.name === '_main')) {
    throw new Error('Add a main function that calls UIApplicationMain to launch the UIKit app.')
  }
  const base = 'Payload/' + name + '.app/'
  const bytes = zipSync({
    [base + 'Info.plist']: Buffer.from(iosCore.format_info_plist(app.name, app.id, name)),
    [base + name]: [binary, { os: 3, attrs: 0o100755 << 16 }],
    [base + 'AppIcon.png']: icon(),
  }, { mtime: new Date(2025, 0, 1) })
  return { bytes, filename: name + '.ipa', format: 'ipa', warnings }
}

let previewIcon
function icon() {
  if (previewIcon) return previewIcon
  const size = 180
  const data = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const middle = x >= 62 && x < 118 && y >= 62 && y < 118
    const band = Math.max(Math.abs(x - 90), Math.abs(y - 90)) - 48
    const mark = middle || (Math.abs(band) < 6 && (x < 90 || y >= 90))
    data.set(mark ? [255, 255, 255, 255] : [27, 112 + Math.floor(y / 4), 122, 255], (y * size + x) * 4)
  }
  previewIcon = encode({ width: size, height: size, data, channels: 4 })
  return previewIcon
}
