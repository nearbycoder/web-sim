import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import makeStudioImportCore from '../runtime/wasm/studio-import-core.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const core = makeStudioImportCore({})
const pkg = resolve(root, 'blood/studio-import-core')
const abi = JSON.parse(readFileSync(resolve(pkg, 'abi.json'), 'utf8'))
const manifest = readFileSync(resolve(pkg, 'package.blood'), 'utf8')
const source = readFileSync(resolve(pkg, 'src/lib.blood'), 'utf8')
const nativeTests = readFileSync(resolve(pkg, 'src/lib_tests.blood'), 'utf8')
const generatedPath = resolve(root, 'runtime/wasm/studio-import-core.mjs')
const generated = readFileSync(generatedPath, 'utf8')
const projectsPath = resolve(root, 'studio/import/projects.mjs')
const projects = readFileSync(projectsPath, 'utf8')

// Independent copies of the original JavaScript behavior used for parity checks.
const withoutComments = xml => xml.replace(/<!--[\s\S]*?(?:-->|$)/g, part => ' '.repeat(part.length))
const refPathValid = path => typeof path === 'string' && path.length <= 128 &&
  path.split('/').every(part => /^[A-Za-z_][A-Za-z0-9_.-]*$/.test(part) &&
    !part.endsWith('.') && !['__proto__', 'constructor', 'prototype'].includes(part))
const refZipSafe = path => path.length > 0 &&
  !/[\\:\x00-\x1f\x7f]/.test(path) &&
  !path.replace(/\/$/, '').split('/').some(part => !part || part === '.' || part === '..')
const refSupported = (platform, path) => {
  if (platform === 'ios') return /\.(?:m|h|swift)$/.test(path) && !/(?:^|\/)Package\.swift$/.test(path)
  if (path.startsWith('res/')) return /^res\/[\w-]+\/\w+\.xml$/.test(path)
  return path === 'AndroidManifest.xml' || /\.(?:java|kt)$/.test(path)
}
const refContentView = path => /(?:^|\/)ContentView\.swift$/.test(path)
const refCandidate = path => {
  const excluded = /(?:^|\/)(?:\.[^/]+|Pods|Carthage|DerivedData|node_modules|vendor|build|androidTest|buildSrc|gradle|signing|keystores?|[^/]*Tests|[^/]+\.(?:xcframework|framework|bundle|xcassets))\//i
  const main = path.search(/(?:^|\/)src\/main\/(?:java|kotlin)\//)
  const prefix = main < 0 ? path : path.slice(0, main + 1)
  return !excluded.test(prefix) && !/^(?:ios\/|android\/)?test\/|(?:^|\/)src\/test\//i.test(prefix)
}
const refSwiftEntry = text => {
  if (!text.includes('@main')) return false
  let line = false, block = 0, quote = ''
  for (const [token] of text.matchAll(/\/\/|\/\*|\*\/|"""|"|\\.|@main\b|[\r\n]/g)) {
    if (line) line = token !== '\n' && token !== '\r'
    else if (quote) { if (token === quote) quote = '' }
    else if (token === '/*') block++
    else if (block) { if (token === '*/') block-- }
    else if (token === '//') line = true
    else if (token.startsWith('"')) quote = token
    else if (token === '@main') return true
  }
  return false
}
const refPrivateKey = value => /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/.test(value)
const refXmlDecl = value => /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(value)

function refAppInfo(manifestRaw, strings, xcodeName, xcodeId, fallback) {
  const manifest = withoutComments(manifestRaw)
  let label = /<application\b[^<>]*?\sandroid:label\s*=\s*["']([^"'<>]+)["']/.exec(manifest)?.[1]
  const packageId = /<manifest\b[^<>]*?\spackage\s*=\s*["']([^"'<>]+)["']/.exec(manifest)?.[1]
  if (label?.startsWith('@string/')) {
    for (const [, key, value] of strings.matchAll(/<string\s+name=["'](\w+)["'][^<>]*>([^<>]*)<\/string>/g)) {
      if (key === label.slice(8)) { label = value; break }
    }
  }
  const title = label && !label.startsWith('@') ? label : xcodeName || fallback
  const name = title?.replace(/^[^A-Za-z]+/, '').replace(/[^A-Za-z0-9 _-]/g, ' ').slice(0, 48).trim() || 'Imported App'
  const slug = name.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^[0-9]+/, '') || 'app'
  const id = packageId || xcodeId
  const valid = id?.length <= 150 && /^[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*)+$/.test(id)
  return { name, id: valid ? id : 'dev.websim.' + slug }
}

function refGradle(text) {
  const header = /^\s*plugins\s*\{\s*id\("com\.android\.application"\)\s*\}\s*android\s*\{([^{}]*)defaultConfig\s*\{([^{}]*)\}/.exec(text)
  if (!header || /\/\*|"""/.test(header[0])) return {}
  const namespace = /^[ \t]*namespace[ \t]*=[ \t]*"([A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*)+)"[ \t]*$/m.exec(header[1])?.[1]
  const min = /^[ \t]*minSdk[ \t]*=[ \t]*([1-9]\d?)[ \t]*$/m.exec(header[2])?.[1]
  const target = /^[ \t]*targetSdk[ \t]*=[ \t]*([1-9]\d?)[ \t]*$/m.exec(header[2])?.[1]
  return { namespace, min, target }
}

function refRestore(original, gradle, hasGradle) {
  const xml = withoutComments(original)
  const start = /<manifest\b[^<>]*>/.exec(xml)
  if (!start || start[0].endsWith('/>')) return { flags: 0, manifest: original }
  const needsId = !/\spackage\s*=/.test(start[0])
  const needsSdk = !/<uses-sdk\b/.test(xml) && /\sxmlns:android\s*=/.test(start[0])
  if (!needsId && !needsSdk) return { flags: 0, manifest: original }
  const { namespace, min, target } = hasGradle ? refGradle(gradle) : {}
  const id = needsId && namespace?.length <= 150 ? ' package="' + namespace + '"' : ''
  const newline = original.includes('\r\n') ? '\r\n' : '\n'
  const sdk = needsSdk && Number(min) <= Number(target)
    ? newline + '    <uses-sdk android:minSdkVersion="' + min + '" android:targetSdkVersion="' + target + '" />' : ''
  let flags = 0
  if (needsId && !id) flags |= 1
  if (id) flags |= 2
  if (sdk) flags |= 4
  if (!id && !sdk) return { flags, manifest: original }
  const end = start.index + start[0].length - 1
  return { flags, manifest: original.slice(0, end) + id + '>' + sdk + original.slice(end + 1) }
}

function refRepo(repo) {
  if (typeof repo !== 'string') return null
  const match = /^(?:https:\/\/github\.com\/)?([a-z\d][a-z\d-]{0,38})\/([a-z\d._-]{1,104})\/?$/i.exec(repo)
  const name = match && match[2].replace(/\.git$/i, '')
  if (!name || name.length > 100 || /^\.+$/.test(name) || /--|-$/.test(match[1])) return null
  return match[1] + '/' + name
}

const refRefValid = ref => typeof ref === 'string' && ref.length <= 128 && !ref.includes('..') &&
  !ref.split('/').some(part => !/^[\w][\w.+-]*$/.test(part) || /\.lock$|\.$/i.test(part))

function refSelect(paths, folder) {
  const files = paths.filter(path => !path.startsWith('__MACOSX/') && !path.endsWith('.DS_Store'))
  const first = files[0]?.split('/')[0]
  const wrapper = first && files.every(path => path.startsWith(first + '/')) ? first + '/' : ''
  let prefix = ['ios', 'android', 'src'].includes(first) ? '' : wrapper
  if (folder) {
    const direct = folder + '/'
    prefix = files.some(path => path.startsWith(direct)) ? direct : wrapper + direct
    if (!files.some(path => path.startsWith(prefix))) return { status: '1' }
  } else {
    const roots = new Set()
    for (const path of files) {
      const relative = path.slice(prefix.length)
      if (!refCandidate(relative)) continue
      if (/^(?:studio\.json$|ios\/|android\/|AndroidManifest\.xml$|[^/]+\.xcodeproj\/)/.test(relative)) {
        roots.clear()
        break
      }
      const nested = /^([^/]+\/)(?:studio\.json$|ios\/|android\/)/.exec(relative)
      if (nested) roots.add(nested[1])
    }
    if (roots.size > 1) return { status: '2' }
    if (roots.size) prefix += roots.values().next().value
  }
  return { status: '0', prefix }
}

function refXcode(paths) {
  const dir = paths.some(path => path.startsWith('ios/')) ? 'ios/' : ''
  const projects = paths.filter(path => path.startsWith(dir) && path.endsWith('.xcodeproj/project.pbxproj'))
  if (projects.length > 1) return { status: '1' }
  if (!projects.length) return { status: '0', root: dir, project: '' }
  const path = projects[0], stem = path.slice(0, -'.xcodeproj/project.pbxproj'.length)
  const parent = stem.slice(0, stem.lastIndexOf('/') + 1)
  const root = [stem + '/', parent + 'Sources/'].find(prefix =>
    paths.some(path => path.startsWith(prefix) && refSupported('ios', path))) ?? parent
  return { status: '0', root, project: path }
}

function refAndroid(paths) {
  const roots = paths.filter(path => /(?:^|\/)AndroidManifest\.xml$/.test(path) &&
    (!path.includes('src/') || path.endsWith('src/main/AndroidManifest.xml')))
    .map(path => path.slice(0, -'AndroidManifest.xml'.length))
  for (const root of ['', 'app/src/main/', 'src/main/']) {
    if (roots.includes(root)) return { status: '0', root }
  }
  if (roots.length > 1) return { status: '1' }
  return { status: '0', root: roots[0] || '' }
}

test('studio-import-core is a pure zero-unsafe zero-import --opt s Blood Wasm package', () => {
  assert.ok(existsSync(resolve(pkg, 'src/lib.blood')))
  assert.ok(existsSync(resolve(pkg, 'src/lib_tests.blood')))
  assert.ok(existsSync(resolve(pkg, 'abi.json')))
  assert.ok(existsSync(resolve(pkg, 'blood-lint.json')))
  assert.match(manifest, /name:\s*"studio-import-core"/)
  assert.doesNotMatch(manifest, /ld_flags/)
  const combined = source + '\n' + nativeTests
  assert.doesNotMatch(combined, /std\.Unsafe|\bUnsafe\b/)
  assert.doesNotMatch(combined, /\bextern\b/)
  assert.doesNotMatch(combined, /\bstatic\b/)
  assert.doesNotMatch(combined, /\blet\s+mut\b/)
  assert.doesNotMatch(combined, /needs\s*\{/)
  assert.doesNotMatch(combined, /Host\./)

  assert.equal(abi.name, 'studio-import-core')
  assert.ok(abi.opt === 's' || abi.opt === 'z')
  assert.equal(abi.ws, null)
  assert.deepEqual(abi.imports, [])
  assert.ok(abi.scratchBytes >= 1024 * 1024)
  assert.ok(abi.outBytes >= 256 * 1024)
  assert.ok(abi.exports.length >= 30)
  assert.equal((source.match(/@export\("/g) ?? []).length, abi.exports.length)
  assert.ok((nativeTests.match(/^test "/gm) ?? []).length >= 6)
  assert.match(readFileSync(resolve(pkg, 'blood-lint.json'), 'utf8'), /bool_param_flag/)

  assert.match(generated, /^\/\/ Generated from blood\/studio-import-core\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated, /"imports":\[\]/)
  assert.match(generated, /"opt":"[sz]"/)
  const encoded = generated.match(/bloodModule\('([^']+)'/)
  assert.ok(encoded, 'generated module should embed base64 Wasm')
  const binary = Buffer.from(encoded[1], 'base64')
  const module = new WebAssembly.Module(binary)
  assert.equal(WebAssembly.Module.imports(module).length, 0)
  assert.ok(binary.length > 0 && binary.length < 128 * 1024)
  assert.ok(statSync(generatedPath).isFile())
  assert.equal(core.blood, true)
  assert.equal(core.raw.memory instanceof WebAssembly.Memory, true)
  for (const spec of abi.exports) {
    assert.equal(typeof core[spec.name], 'function', `missing export ${spec.name}`)
  }
})

test('projects.mjs wires classification, metadata, manifest repair and GitHub validation through the Wasm core', () => {
  assert.match(projects, /from '\.\.\/\.\.\/runtime\/wasm\/studio-import-core\.mjs'/)
  for (const name of [
    'max_archive_bytes', 'max_file_bytes', 'max_project_bytes', 'max_platform_files',
    'path_valid', 'zip_path_safe', 'supported', 'classify_source', 'ios_sources_status',
    'select_prefix', 'zip_path_ignored', 'source_candidate', 'app_info', 'restore_manifest',
    'manifest_needs_restore', 'xcode_scan', 'xcode_bundle_id', 'xcode_display_name',
    'android_scan', 'android_main_root', 'android_main_member_kind', 'ios_has_implementation',
    'github_repo', 'github_ref_valid',
  ]) {
    assert.match(projects, new RegExp(`core\\.${name}\\(`), `projects.mjs should call core.${name}`)
  }
  assert.doesNotMatch(projects, /function (?:withoutComments|gradleLiterals|swiftEntry|excluded)\b/)
  assert.doesNotMatch(projects, /function (?:appInfo|restoreManifest|xcodeProject|androidRoot)\b[^{]*\{[^}]*\/(?:PRODUCT_BUNDLE|DOCTYPE|BEGIN)/)
  assert.doesNotMatch(projects, /\\\s\*package\\s\*=|PRODUCT_BUNDLE_IDENTIFIER|PRIVATE KEY-----|DOCTYPE\|ENTITY/)
  assert.match(projects, /from 'node:zlib'/)
  assert.equal(existsSync(projectsPath), true)
})

test('path safety, extension filtering, source candidates and content classifiers match references', () => {
  assert.equal(core.max_archive_bytes(), 16 * 1024 * 1024)
  assert.equal(core.max_file_bytes(), 256 * 1024)
  assert.equal(core.max_project_bytes(), 1024 * 1024)
  assert.equal(core.max_platform_files(), 96)

  const paths = [
    '', 'Main.m', 'Views/Hello.h', 'res/values/strings.xml', 'F123_.-x', 'a/b/c',
    '../bad.m', '/app.m', 'app//bad.m', 'src\\A.m', 'Main View.m', 'apps/.hidden.m',
    '123.m', '-xc.m', 'Dir./Main.m', '__proto__', 'A/constructor/B.h', 'A/prototype/B.h',
    'a\n.m', 'a.b', 'a/', 'a/.', 'a/..', 'a' + 'b'.repeat(126) + '.m', 'a' + 'b'.repeat(127) + '.m',
    'é.m', '__proto__x', 'constructorx', 'prototype.x',
  ]
  for (const path of paths) {
    assert.equal(core.path_valid(path), refPathValid(path), `path_valid ${JSON.stringify(path)}`)
  }

  const zipPaths = [
    '', 'Main.m', 'ios/dir/Main.m', 'ios/dir/', 'README.md', '/a/b.m', '../Main.m',
    'ios//Extra.m', 'ios/./E.m', 'ios/../E.m', 'C:/Bad.m', 'ios\\Escape.m', 'ios/bad\0name.h',
    'ios/bad\x1fname.h', 'ios/bad\x7fname.h', 'a//', '.', 'a/.', 'a/..', 'a/ü.m',
  ]
  for (const path of zipPaths) {
    assert.equal(core.zip_path_safe(path), refZipSafe(path), `zip_path_safe ${JSON.stringify(path)}`)
  }

  const filePaths = [
    'Main.m', 'Views/Hello.h', 'ContentView.swift', 'Package.swift', 'Pods/Package.swift',
    'MyPackage.swift', 'Main.java', 'AndroidManifest.xml', 'MainActivity.kt', 'src/MainActivity.kt',
    'Helper.java', 'res/values/strings.xml', 'res/values-v27/theme.xml',
    'res/mipmap-anydpi/icon.xml', 'res/values/sub/strings.xml', 'res/values/.xml',
    'res/values/a.b.xml', 'res/values/strings.XML', 'res//strings.xml', 'assets/strings.xml',
    'build.gradle.kts', 'foo.m', '.m', 'res/a/b.xml/x', 'res/a/b.xml.bak',
  ]
  for (const platform of ['ios', 'android', 'other']) {
    for (const path of filePaths) {
      assert.equal(core.supported(platform, path), refSupported(platform, path),
        `supported ${platform} ${path}`)
    }
  }
  for (const path of ['ContentView.swift', 'Example/ContentView.swift', 'A/B/ContentView.swift',
    'MyContentView.swift', 'ContentView.swift.bak', 'x/ContentView.swift/']) {
    assert.equal(core.content_view_path(path), refContentView(path), `content_view_path ${path}`)
  }

  const candidatePaths = [
    'ios/Main.m', 'android/MainActivity.kt', 'app/src/main/java/dev/test/Helper.java',
    'app/src/main/kotlin/dev/test/Main.kt', 'Hello.xcodeproj/project.pbxproj',
    'ios/Pods/Foo.m', 'Pods/Foo.m', 'android/build/generated/Auto.java', 'node_modules/pkg/a.js',
    'vendor/x/A.m', '.hidden/x/A.m', 'HelloTests/Foo.swift', 'ios/test/A.m', 'android/test/A.kt',
    'test/A.m', 'app/src/test/java/Test.java', 'src/test/kotlin/Test.kt',
    'ios/Other.xcframework/Headers/A.h', 'ios/Assets.xcassets/foo', 'src/main/java/com/test/X.java',
    'src/main/kotlin/x/Y.kt', 'foo/src/main/java/x/Y.java', 'a/src/test/java/T.java',
    'a/b/Tests/X.m', 'a/b/DriveTests/X.m', 'a/b/buildSrc/X.kts', 'a/b/keystore/X.jks',
    'a/b/keystores/X.jks', 'a/b/Foo.xcframework/X', 'a/b/.x/X', '', 'a/.x',
  ]
  for (const path of candidatePaths) {
    assert.equal(core.source_candidate(path), refCandidate(path), `candidate ${path}`)
  }
  for (const root of ['src/main/', 'app/src/main/', 'foo/src/main/', 'src/main', 'main/', '']) {
    assert.equal(core.android_main_root(root), /(?:^|\/)src\/main\/$/.test(root), `main root ${root}`)
  }
  for (const relative of [
    'java/dev/test/Foo.java', 'kotlin/dev/test/Foo.kt', 'java/Foo.kt', 'java/.java', 'java/.kt',
    'java/Foo.m', 'kotlin/Foo.java', 'android/Foo.java', 'AndroidManifest.xml',
    'res/values/strings.xml', 'res/raw/x.bin', 'assets/Foo.java', 'MainActivity.kt', '',
  ]) {
    const regex = /^(java|kotlin)\/.*\.(java|kt)$/.test(relative)
    const expected = regex ? 2 : relative === 'AndroidManifest.xml' || relative.startsWith('res/') ? 1 : 0
    assert.equal(core.android_main_member_kind(relative), expected, `main member ${relative}`)
  }
  assert.equal(core.ios_has_implementation('ContentView.swift\0Helper.h'), true)
  assert.equal(core.ios_has_implementation('main.m\0Helper.h'), true)
  assert.equal(core.ios_has_implementation('Helper.h\0Header.h'), false)
  assert.equal(core.ios_has_implementation(''), false)
  assert.equal(core.zip_path_ignored('__MACOSX/foo'), true)
  assert.equal(core.zip_path_ignored('a/.DS_Store'), true)
  assert.equal(core.zip_path_ignored('a/foo'), false)

  const swiftCases = [
    '@main struct App {}', 'import SwiftUI\n@main\nstruct App {}',
    'let x = "@main"\n@main struct App {}', '@main.self', '@mainX', '',
    'let x = "@main"', '// @main\nstruct App {}', '/* @main */ struct App {}',
    'let a = """\n@main\n"""\nstruct X {}', '// block /*\n@main {}',
    'let slash = "\\\\"; @main', 'let s = "a\\"@main"', '/* \\*/ @main struct App {}',
    '/* /**/ @main */', '/* /* */ @main', '"" @main', '"\\" @main', '// x\r@main',
    '// x\r\n@main', '@main_', '@main\\', '"@main" @main', '""" @main', '"""x""" @main',
    'let c = \'@main\'\n@main', '/* " */ @main', '// " \n@main', 'let x = "\\""; @main',
  ]
  for (const text of swiftCases) {
    assert.equal(core.swift_entry(text), refSwiftEntry(text), `swift_entry ${JSON.stringify(text)}`)
  }

  const keyCases = [
    '-----BEGIN PRIVATE KEY-----', '-----BEGIN RSA PRIVATE KEY-----',
    '-----BEGIN EC PRIVATE KEY-----', '-----BEGIN OPENSSH PRIVATE KEY-----',
    '-----BEGIN ENCRYPTED PRIVATE KEY-----', '-----BEGIN PUBLIC KEY-----',
    '-----BEGIN PRIVATE KEY----', '-----BEGIN private KEY-----', '-----BEGIN  PRIVATE KEY-----',
    'x-----BEGIN RSA PRIVATE KEY-----y', '-----BEGIN FOO BAR PRIVATE KEY-----',
    '-----BEGIN A1 B2 PRIVATE KEY-----', '-----BEGIN -PRIVATE KEY-----',
  ]
  for (const text of keyCases) {
    assert.equal(core.contains_private_key(text), refPrivateKey(text), `private key ${text}`)
  }
  const xmlCases = [
    '<!DOCTYPE manifest>', '<!\n entity x>', '<resources><!\tDOCTYPE x></resources>',
    '<!DOCTYPE', '<!ENTITY', '<manifest package="a.b"></manifest>', '<!DOCTYPEfoo>',
    '<resources>text DOCTYPE</resources>', '<! doctype x>', '<!ENTITYx y>', '<!ENTITY x>',
    '<!   ENtItY x>', '<!-- <!DOCTYPE x> -->',
  ]
  for (const xml of xmlCases) {
    assert.equal(core.xml_unsafe_declaration(xml), refXmlDecl(xml), `xml decl ${xml}`)
  }

  assert.equal(core.classify_source('ios', 'Main.m', 'int main() {}', false), 1)
  assert.equal(core.classify_source('ios', 'Notes.txt', 'hello', false), 0)
  assert.equal(core.classify_source('ios', 'Main.m', '-----BEGIN PRIVATE KEY-----', false), 2)
  assert.equal(core.classify_source('ios', 'App.swift', '@main struct App {}', false), 3)
  assert.equal(core.classify_source('ios', 'App.swift', '@main struct App {}', true), 1)
  assert.equal(core.classify_source('ios', 'ContentView.swift', '@main struct App {}', false), 4)
  assert.equal(core.classify_source('android', 'AndroidManifest.xml', '<!DOCTYPE x><manifest/>', false), 5)
  assert.equal(core.classify_source('android', 'AndroidManifest.xml', '<manifest/>', true), 1)
  for (const [input, expected] of [
    ['', 0], ['Main.m\0Header.h', 0], ['App.swift\0ContentView.swift', 0],
    ['App.swift\0Main.m', 1], ['App.swift\0Helper.swift', 2],
  ]) {
    assert.equal(core.ios_sources_status(input), expected, `ios sources ${JSON.stringify(input)}`)
  }
})

test('metadata normalization, Gradle extraction and manifest restore match JavaScript references', () => {
  for (const xml of [
    '<!-- package="bad.bad" -->\n<manifest package="dev.websim.hello"><application android:label="Hello"/></manifest>',
    '<!-- <manifest package="evil.id"> --><manifest><application/></manifest>',
    '<!-- unclosed', 'a<!-- x -->b<!-- y -->c', '<!-- é 😀 --><manifest package="a.b"/>',
    'plain', '<manifest package=\'a.b\'><application android:label=\'Hi\'/></manifest>',
    '<manifest\npackage="a.b"><application\nandroid:label="Hi"/></manifest>',
  ]) {
    assert.equal(core.strip_xml_comments(xml), withoutComments(xml), `comments ${JSON.stringify(xml)}`)
  }

  const manifestCases = [
    ['<manifest package="dev.websim.hello"><application android:label="Hello"/></manifest>', '', '', '', ''],
    ['<manifest><application android:label="My App"/></manifest>', '', 'Xcode App', 'org.example.xcode', 'fallback'],
    ['<manifest><application/></manifest>', '', '', '', ''],
    ['<manifest><application/></manifest>', '', '', '', 'Hello!'],
    ['<manifest><application/></manifest>', '', '', 'bad.id-dash', ''],
    ['<manifest package="../secrets"><application android:label="@drawable/icon"/></manifest>', '', 'My Xcode', 'ignored.by.package', 'fallback'],
    ['<manifest package="../secrets"><application android:label="@drawable/icon"/></manifest>', '', '', 'org.example.xcode', ''],
    ['<manifest package="dev.websim.hello"><application android:label="@string/app_name"/></manifest>',
      '<resources><string name="other">Other</string><string name="app_name">Hello World</string></resources>', '', '', ''],
    ['<manifest package="dev.websim.hello"><application android:label="@string/app_name"/></manifest>',
      '<resources><string name="other" translatable="false">Other</string><string translatable="false" name="app_name">Wrong</string></resources>', '', '', ''],
    ['<manifest package="a.b"><application android:label="@string/missing"/></manifest>', '', 'Xcode', '', 'Fallback'],
    ['<manifest package="a.b"><application android:label=" 123 Café App!"/></manifest>', '', '', '', ''],
    ['<manifest package="a.b"><application android:label="A😀B"/></manifest>', '', '', '', ''],
    ['<manifest package="a.b"><application android:label="Abcdefghijklmnopqrstuvwxyz0123456789 abcdefghijklmnop"/></manifest>', '', '', '', ''],
    ['<!-- <manifest package="evil.id"><application android:label="Bad"/> --><manifest package="good.id"><application android:label="Good"/></manifest>', '', '', '', ''],
    ['<manifest package="single"><application android:label="A"/></manifest>', '', '', '', ''],
    ['<manifest package="a.b-c"><application android:label="A"/></manifest>', '', '', '', ''],
    ['<manifest><application/></manifest>', '', '', '', '!!!'],
    ['<manifest package="a.b"><application android:label="A &#38; B"/></manifest>', '', '', '', ''],
  ]
  for (const [m, s, xn, xi, fb] of manifestCases) {
    const expected = refAppInfo(m, s, xn, xi, fb)
    const raw = core.app_info(m, s, xn, xi, fb)
    const split = raw.indexOf('\0')
    assert.deepEqual({ name: raw.slice(0, split), id: raw.slice(split + 1) }, expected,
      `app_info ${JSON.stringify([m, s, xn, xi, fb])}`)
  }
  assert.equal(core.manifest_package('<manifest package="a.b"/>'), 'a.b')
  assert.equal(core.manifest_package('<!-- <manifest package="bad.id"> --><manifest package="a.b"/>'), 'a.b')
  assert.equal(core.manifest_package('<manifest package=\'a.b\'/>'), 'a.b')
  assert.equal(core.manifest_package('<manifest package=a.b/>'), '')
  assert.equal(core.manifest_label('<manifest><application android:label="Hi"/></manifest>'), 'Hi')
  assert.equal(core.manifest_label('<manifest><application android:label=\'Hi\'/></manifest>'), 'Hi')
  assert.equal(core.manifest_label('<!-- <application android:label="Bad"/> -->'), '')

  const settingsCases = [
    'PRODUCT_BUNDLE_IDENTIFIER = "org.example.hello";\nINFOPLIST_KEY_CFBundleDisplayName = "Hello World";\nshellScript = "UNTRUSTED";',
    'PRODUCT_BUNDLE_IDENTIFIER=dev.websim.example; INFOPLIST_KEY_CFBundleDisplayName=Simple;',
    'XPRODUCT_BUNDLE_IDENTIFIER = bad.id; XINFOPLIST_KEY_CFBundleDisplayName = Bad;',
    'PRODUCT_BUNDLE_IDENTIFIER = bad-id; INFOPLIST_KEY_CFBundleDisplayName = 123;',
    'PRODUCT_BUNDLE_IDENTIFIER = "abc;', 'PRODUCT_BUNDLE_IDENTIFIER = "";',
    'INFOPLIST_KEY_CFBundleDisplayName = "' + 'A'.repeat(48) + '";',
    'INFOPLIST_KEY_CFBundleDisplayName = "' + 'A'.repeat(49) + '";',
    'INFOPLIST_KEY_CFBundleDisplayName = "' + 'A'.repeat(47) + ' B";',
    'INFOPLIST_KEY_CFBundleDisplayName = Hello   ;',
    'PRODUCT_BUNDLE_IDENTIFIER = a.b.c; // wrong comment',
  ]
  for (const settings of settingsCases) {
    const id = /\bPRODUCT_BUNDLE_IDENTIFIER\s*=\s*"?([A-Za-z0-9.]+)"?\s*;/.exec(settings)?.[1] ?? ''
    const name = /\bINFOPLIST_KEY_CFBundleDisplayName\s*=\s*"?([A-Za-z][\w -]{0,47})"?\s*;/.exec(settings)?.[1] ?? ''
    assert.equal(core.xcode_bundle_id(settings), id, `bundle id ${settings}`)
    assert.equal(core.xcode_display_name(settings), name, `display ${settings}`)
  }

  const gradleCases = [
    `plugins {\n    id("com.android.application")\n}\n\nandroid {\n    namespace = "dev.websim.hello"\n    compileSdk = 35\n\n    defaultConfig {\n        applicationId = "dev.websim.hello"\n        minSdk = 26\n        targetSdk = 35\n    }\n}`,
    'plugins { id("com.android.application") }\nandroid {\n namespace = "a.b"\n defaultConfig {\n  minSdk = 1\n  targetSdk = 9\n }\n}',
    'plugins { id("com.android.application") }\nandroid {\n namespace = "a.b"\n defaultConfig {\n  minSdk = 100\n  targetSdk = 35\n }\n}',
    'plugins { id("com.android.application") }\nandroid {\n namespace = """dev.x.y"""\n defaultConfig { minSdk = 26 targetSdk = 35 }\n}',
    '/*\nplugins { id("com.android.application") }\nandroid { namespace = "dev.websim.hello" defaultConfig { minSdk = 26 targetSdk = 35 } }\n*/',
    'plugins { id("com.android.application") }\nandroid {\n  namespace = db.read()\n  defaultConfig {\n    minSdk = foo()\n    targetSdk = 35 + offset\n  }\n}',
    'plugins { id("com.android.application") }\nandroid {\n namespace = "single"\n defaultConfig {\n  minSdk = 26\n  targetSdk = 35\n }\n}',
    'plugins { id("com.android.application") }\nandroid {\n namespace = "a.b" + suffix\n defaultConfig {\n  minSdk = 26\n  targetSdk = 35\n }\n}',
    'plugins { id("com.android.application") }\nandroid {\n namespace = "a.b"\n defaultConfig {\n  minSdk = 0\n  targetSdk = 35\n }\n}',
    'plugins { id("com.android.application") }\nandroid {\n namespace = "a.b"\n defaultConfig {\n  minSdk = 36\n  targetSdk = 35\n }\n}',
    'plugins { id("com.android.application") }\nandroid {\n namespace = "a.b"\n defaultConfig {\n  minSdk = 26\n  targetSdk = 35\n }\n}\n',
    'plugins { id("com.android.application") }\nandroid {\n namespace = "a.b"\n defaultConfig {\n  minSdk = 26\n  targetSdk = 35\n }\n}\n/* trailing */',
    '',
  ]
  for (const gradle of gradleCases) {
    const ref = refGradle(gradle)
    assert.equal(core.gradle_namespace(gradle), ref.namespace ?? '', `namespace ${gradle}`)
    assert.equal(core.gradle_min_sdk(gradle), ref.min ? Number(ref.min) : 0, `minSdk ${gradle}`)
    assert.equal(core.gradle_target_sdk(gradle), ref.target ? Number(ref.target) : 0, `targetSdk ${gradle}`)
  }

  const manifests = [
    '<manifest>\n  <application android:label="Hello"/>\n</manifest>',
    '<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n  <application android:label="Hello"/>\n</manifest>',
    '<manifest xmlns:android="http://schemas.android.com/apk/res/android">\r\n  <application android:label="Hello"/>\r\n</manifest>',
    '<manifest package="dev.websim.hello">\n  <application android:label="Hello"/>\n</manifest>',
    '<manifest package="dev.websim.hello" xmlns:android="x">\n  <uses-sdk android:minSdkVersion="24"/>\n  <application/>\n</manifest>',
    '<manifest/>', '<manifest />', '<resources/>',
    '<!-- <manifest> --><manifest xmlns:android="x">\n<application/>\n</manifest>',
    '<manifest\n  xmlns:android="x"\n  package="a.b">\n<application/>\n</manifest>',
    '<manifest xmlns:android="x">\n<application/><!-- <uses-sdk/> -->\n</manifest>',
    '<manifest package=\'a.b\' xmlns:android=\'x\'>\n<application/>\n</manifest>',
  ]
  const gradles = gradleCases.slice(0, 4)
  for (const m of manifests) {
    const needed = core.manifest_needs_restore(m)
    const refNeeds = (() => {
      const xml = withoutComments(m)
      const start = /<manifest\b[^<>]*>/.exec(xml)
      if (!start || start[0].endsWith('/>')) return 0
      const b = (!/\spackage\s*=/.test(start[0]) ? 1 : 0) +
        ((!/<uses-sdk\b/.test(xml) && /\sxmlns:android\s*=/.test(start[0])) ? 2 : 0)
      return b
    })()
    assert.equal(needed, refNeeds, `needs ${m}`)
    for (const hasGradle of [false, true]) {
      for (const gradle of hasGradle ? gradles : ['']) {
        const expected = refRestore(m, gradle, hasGradle)
        const raw = core.restore_manifest(m, gradle, hasGradle)
        assert.equal(raw.charCodeAt(0) - 48, expected.flags, `restore flags ${m} ${hasGradle}`)
        assert.equal(raw.slice(2), expected.manifest, `restore manifest ${m} ${hasGradle}`)
      }
    }
  }
})

test('GitHub, ZIP selection and native project root scans match JavaScript references', () => {
  const repoCases = [
    'Web-Sim/Hello', 'https://github.com/Web-Sim/Hello', 'https://github.com/Web-Sim/Hello/',
    'https://github.com/Web-Sim/Hello.git', 'owner/app.GIT', 'owner/a.b_c-d', 'owner/repo.git\\..',
    'bad owner/app', 'name', 'a/..', '../app', 'owner/.git', 'owner/-/app', 'owner-/app',
    'own--er/app', 'http://github.com/a/b', 'https://github.com.evil.test/a/b',
    'https://user:secret@github.com/a/b', 'https://github.com/a/b#ref', 'owner/repo\n',
    'a'.repeat(40) + '/app', 'owner/repo/extra', 'owner/' + 'a'.repeat(105),
    'owner/.', 'owner/..', 'owner/a..b', 'owner/.hidden', 'HTTPS://GITHUB.COM/Owner/App',
    '<script>/app', 'owner/app?x=1', 'owner/app#frag', 'owner:repo/app',
  ]
  for (const repo of repoCases) {
    assert.equal(core.github_repo(repo), refRepo(repo) ?? '', `repo ${JSON.stringify(repo)}`)
  }
  const refs = [
    'feature/ios', 'v1.2.3', 'HEAD', 'a_b/c+d.e-f', 'a.locked', '', '.', '..', '/main',
    'main/', '-x', 'a//b', 'bad/../ref', 'main?', 'x#fragment', 'a\\b', 'weird.lock',
    'weird.LOCK', 'abc.', 'x%2Fy', 'foo bar', 'x'.repeat(129), 'tag/v1.0.0-rc+1',
    '_x', '.x', 'x.', 'a/b.c.d', 'a..b',
  ]
  for (const ref of refs) {
    assert.equal(core.github_ref_valid(ref), refRefValid(ref), `ref ${JSON.stringify(ref)}`)
  }

  const pathSets = [
    ['Hello/studio.json', 'Hello/ios/ContentView.swift'],
    ['ios/Main.m', 'android/MainActivity.kt'],
    ['src/Main.kt', 'README.md'],
    ['samples-HEAD/README.md', 'samples-HEAD/apps/Hello/studio.json', 'samples-HEAD/apps/Hello/ios/Main.m'],
    ['apps/A/studio.json', 'apps/B/studio.json'],
    ['Hello/ios/A.m', 'Hello/studio.json'],
    ['App.xcodeproj/project.pbxproj', 'App/ContentView.swift'],
    ['__MACOSX/foo', 'Hello/.DS_Store', 'Hello/studio.json'],
    ['Hello/ios/A.m', 'Hello/android/MainActivity.kt'],
    ['a/x/studio.json', 'a/y/studio.json', 'a/z/ios/Main.m'],
    ['Hello/Hello.xcodeproj/project.pbxproj', 'Hello/Hello/Main.m'],
    ['Hello/Hello.xcodeproj/project.pbxproj', 'Hello/Other.xcodeproj/project.pbxproj'],
    ['app/README.md', 'app/app/src/main/AndroidManifest.xml'],
    ['src/test/java/Test.java', 'studio.json'],
    ['Hello/studio.json', 'Hello/X.xcodeproj/project.pbxproj', 'Hello/X/Y.swift'],
    [],
  ]
  const folders = ['', 'ios', 'apps/Hello', 'samples-HEAD/apps/Hello', 'apps/A', 'Hello', 'app', 'missing', 'x/y']
  for (const paths of pathSets) {
    for (const folder of folders) {
      const expected = refSelect(paths, folder)
      const raw = core.select_prefix(paths.join('\0'), folder)
      assert.equal(raw[0], expected.status, `select status ${paths.join('|')} ${folder}`)
      if (expected.status === '0') {
        assert.equal(raw.slice(2), expected.prefix, `select prefix ${paths.join('|')} ${folder}`)
      }
    }
  }

  const xcodeSets = [
    ['Example/Example.xcodeproj/project.pbxproj', 'Example/Example/ContentView.swift'],
    ['App.xcodeproj/project.pbxproj', 'Sources/Main.m'],
    ['ios/Daymark.xcodeproj/project.pbxproj', 'ios/Daymark.m'],
    ['ios/Main.m'],
    ['A.xcodeproj/project.pbxproj', 'B.xcodeproj/project.pbxproj'],
    ['Hello/Hello.xcodeproj/project.pbxproj', 'Hello/Hello/Views/Helper.swift', 'Hello/Hello/Main.m'],
    ['ios/Package.swift', 'ios/Package.xcodeproj/project.pbxproj'],
    ['ios/App.xcodeproj/project.pbxproj', 'ios/Sources/Main.swift', 'ios/Other.m'],
    [],
    ['ios/App.xcodeproj/project.pbxproj', 'ios/App.xcodeproj/project.pbxproj'],
  ]
  for (const paths of xcodeSets) {
    const expected = refXcode(paths)
    const raw = core.xcode_scan(paths.join('\0'))
    assert.equal(raw[0], expected.status, `xcode status ${paths.join('|')}`)
    if (expected.status === '0') {
      const [, root, project] = raw.split('\0')
      assert.equal(root, expected.root, `xcode root ${paths.join('|')}`)
      assert.equal(project, expected.project, `xcode project ${paths.join('|')}`)
    }
  }

  const androidSets = [
    ['AndroidManifest.xml'],
    ['app/src/main/AndroidManifest.xml'],
    ['src/main/AndroidManifest.xml'],
    ['library/AndroidManifest.xml', 'app/src/main/AndroidManifest.xml'],
    ['app/src/main/AndroidManifest.xml', 'src/main/AndroidManifest.xml'],
    ['feature/src/main/AndroidManifest.xml'],
    ['app/src/debug/AndroidManifest.xml'],
    ['feature/AndroidManifest.xml', 'other/AndroidManifest.xml'],
    ['app/src/main/AndroidManifest.xml', 'app/src/main/AndroidManifest.xml'],
    ['src/src/main/AndroidManifest.xml'],
    ['foo/src/x/AndroidManifest.xml'],
    [],
  ]
  for (const paths of androidSets) {
    const expected = refAndroid(paths)
    const raw = core.android_scan(paths.join('\0'))
    assert.equal(raw[0], expected.status, `android status ${paths.join('|')}`)
    if (expected.status === '0') {
      assert.equal(raw.slice(2), expected.root, `android root ${paths.join('|')}`)
    }
  }
})
