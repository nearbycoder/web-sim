import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { strToU8, zipSync } from 'fflate'
import { arm64Fixture } from './arm64-fixture.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const binary = resolve(root, 'dist/blood/ipa-prep')
const sourceDir = resolve(root, 'blood/ipa-prep/src')
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

function run(args, options = {}) {
  return spawnSync(binary, args, {
    cwd: root,
    encoding: 'utf8',
    timeout: 30_000,
    maxBuffer: 16 * 1024 * 1024,
    ...options,
  })
}

function withTemp(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'blood-ipa-prep-'))
  try {
    return fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function xmlEscape(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function xmlPlist(fields) {
  let body = ''
  for (const [key, value] of Object.entries(fields)) {
    if (Array.isArray(value)) {
      body += `<key>${xmlEscape(key)}</key><array>${value.map(v => `<string>${xmlEscape(v)}</string>`).join('')}</array>`
    } else {
      body += `<key>${xmlEscape(key)}</key><string>${xmlEscape(value)}</string>`
    }
  }
  return strToU8(`<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>${body}</dict></plist>`)
}

// Minimal Apple binary plist (bplist00) writer for string/array/dict fixtures.
function buildBinaryPlist(value) {
  const objects = []
  const push = buf => {
    objects.push(Buffer.from(buf))
    return objects.length - 1
  }
  const header = (marker, len) => {
    if (len < 15) return [marker | len]
    let bytes = []
    let v = len
    do {
      bytes.unshift(v & 0xff)
      v = Math.floor(v / 256)
    } while (v > 0)
    const ilen = bytes.length === 1 ? 1 : bytes.length === 2 ? 2 : bytes.length <= 4 ? 4 : 8
    const tag = ilen === 1 ? 0 : ilen === 2 ? 1 : ilen === 4 ? 2 : 3
    return [marker | 0x0f, 0x10 | tag, ...bytes]
  }
  const encode = v => {
    if (typeof v === 'string') {
      assert.match(v, /^[\x00-\x7f]*$/, 'binary plist fixture strings are ASCII')
      return push(Buffer.concat([Buffer.from(header(0x50, v.length)), Buffer.from(v, 'ascii')]))
    }
    if (Array.isArray(v)) {
      const refs = v.map(encode)
      return push(Buffer.concat([Buffer.from(header(0xa0, refs.length)), Buffer.from(refs)]))
    }
    const entries = Object.entries(v)
    const keyRefs = entries.map(([key]) => encode(key))
    const valueRefs = entries.map(([, val]) => encode(val))
    return push(Buffer.concat([
      Buffer.from(header(0xd0, entries.length)),
      Buffer.from(keyRefs),
      Buffer.from(valueRefs),
    ]))
  }
  const top = encode(value)
  assert.ok(objects.length < 256)
  let body = Buffer.alloc(0)
  let position = 8
  const offsets = []
  for (const object of objects) {
    offsets.push(position)
    position += object.length
    body = Buffer.concat([body, object])
  }
  const tableOffset = position
  const table = Buffer.alloc(objects.length * 2)
  offsets.forEach((offset, i) => table.writeUInt16BE(offset, i * 2))
  const trailer = Buffer.alloc(32)
  trailer[6] = 2
  trailer[7] = 1
  trailer.writeBigUInt64BE(BigInt(objects.length), 8)
  trailer.writeBigUInt64BE(BigInt(top), 16)
  trailer.writeBigUInt64BE(BigInt(tableOffset), 24)
  return Buffer.concat([Buffer.from('bplist00'), body, table, trailer])
}

function infoFields(overrides = {}) {
  return {
    CFBundleIdentifier: 'com.example.demo',
    CFBundleExecutable: 'Demo',
    CFBundleDisplayName: 'Demo & Friends',
    CFBundleShortVersionString: '2.4',
    CFBundleVersion: '17',
    MinimumOSVersion: '16.0',
    CFBundlePackageType: 'APPL',
    ...overrides,
  }
}

function program() {
  return arm64Fixture(words => words(0x200, 0xd65f03c0))
}

function ipaFiles({ plist = xmlPlist(infoFields()), exe = program(), prefix = 'Payload/Demo.app/', extras = {} } = {}) {
  return {
    [`${prefix}Info.plist`]: plist,
    [`${prefix}Demo`]: exe,
    ...extras,
  }
}

function writeArchive(dir, name, files, level = 6) {
  const path = join(dir, name)
  const bytes = zipSync(files, { level })
  writeFileSync(path, bytes)
  return { path, bytes }
}

test('native Blood ipa-prep binary exists and source is pure zero-unsafe Blood', () => {
  assert.ok(existsSync(binary), 'run node scripts/compile-blood.mjs ipa-prep first')
  const stat = statSync(binary)
  assert.ok(stat.isFile() && stat.size > 100_000, 'native ipa-prep binary should be substantial')
  const sourceFiles = readdirSync(sourceDir).filter(name => name.endsWith('.blood'))
  assert.ok(sourceFiles.includes('main.blood'))
  assert.ok(sourceFiles.includes('lib_tests.blood'))
  const source = sourceFiles.map(name => readFileSync(join(sourceDir, name), 'utf8')).join('\n')
  assert.ok(!/std\.Unsafe/.test(source), 'source must not use std.Unsafe')
  assert.ok(!/\bextern\b/.test(source), 'source must not declare extern host helpers')
  assert.ok(!/\blet\s+mut\b/.test(source), 'Blood v0.0.22 has no let mut')
  assert.ok(!/\bstatic\b/.test(source), 'no static globals')
  assert.ok(!/child_process|unzipSync|unzip -/.test(source), 'archive reading must stay pure Blood')
  assert.ok(source.includes('namespace ipa_prep'))
})

test('ipa-prep emits preparation JSON and human output for an XML Info.plist IPA', () => {
  withTemp(dir => {
    const files = ipaFiles({
      extras: {
        'Payload/Demo.app/Assets.car': new Uint8Array([1, 2, 3, 4, 5]),
        'Payload/Demo.app/Frameworks/Foo.framework/Foo': new Uint8Array([0, 1, 2]),
        'Payload/Demo.app/PlugIns/Share.appex/Info.plist': strToU8('<plist><dict></dict></plist>'),
        'Payload/Demo.app/Help.txt': strToU8('hello'),
      },
    })
    const { path, bytes } = writeArchive(dir, 'Demo.ipa', files)
    const result = run([path, '--json'])
    assert.equal(result.status, 0, result.stderr || result.stdout)
    assert.equal(result.stderr, '')
    const data = JSON.parse(result.stdout)
    const archiveSha = sha256(bytes)
    const programSha = sha256(program())
    assert.equal(data.path, path)
    assert.equal(data.name, 'Demo.ipa')
    assert.equal(data.kind, 'IPA')
    assert.equal(data.format, 'ipa')
    assert.equal(data.platform, 'ios')
    assert.equal(data.engine, 'IPA')
    assert.equal(data.id, 'demo')
    assert.equal(data.title, 'Demo & Friends')
    assert.equal(data.bundle, 'com.example.demo')
    assert.equal(data.version, '2.4')
    assert.equal(data.build, '17')
    assert.equal(data.minimum, '16.0')
    assert.equal(data.size, bytes.byteLength)
    assert.equal(data.entryCount, 6)
    assert.equal(data.sha256, archiveSha)
    assert.equal(data.digest, archiveSha)
    assert.equal(data.revision, archiveSha)
    assert.equal(data.crc32.length, 8)
    assert.deepEqual(data.hashes, {
      ipa: archiveSha,
      executable: programSha,
      program: programSha,
    })
    assert.equal(data.app.id, 'demo')
    assert.equal(data.app.title, 'Demo & Friends')
    assert.equal(data.app.bundle, 'com.example.demo')
    assert.equal(data.app.hashes.ipa, archiveSha)
    assert.equal(data.app.hashes.executable, programSha)
    assert.equal(data.hasInfoPlist, true)
    assert.equal(data.hasExecutable, true)
    assert.equal(data.macho, true)
    assert.equal(data.hasMachO, true)
    assert.equal(data.machoMagic, 'FEEDFACF')
    assert.equal(data.executablePath, 'Payload/Demo.app/Demo')
    assert.equal(data.executableSha256, programSha)
    assert.equal(data.entry, '0x100000200')
    assert.equal(data.imports, 0)
    assert.equal(data.libraries, 0)
    assert.equal(data.hasAssetsCar, true)
    assert.equal(data.assetsCar, true)
    assert.equal(data.hasAssets, true)
    assert.ok(data.assetsSize >= 5)
    assert.deepEqual(data.frameworks, ['Foo.framework'])
    assert.deepEqual(data.frameworkPaths, ['Frameworks/Foo.framework'])
    assert.deepEqual(data.extensions, ['Share.appex'])
    assert.deepEqual(data.extensionPaths, ['PlugIns/Share.appex'])
    assert.equal(data.compatible, true)
    assert.deepEqual(data.issues, [])

    const human = run([path])
    assert.equal(human.status, 0, human.stderr)
    assert.equal(human.stderr, '')
    assert.match(human.stdout, /^Installed Demo & Friends 2\.4 as demo\n/)
    assert.match(human.stdout, /com\.example\.demo · entry 0x100000200 · 0 chained imports · iOS 16\.0/)

    const compat = run(['--check-compat', path])
    assert.equal(compat.status, 0, compat.stderr)
    assert.equal(JSON.parse(compat.stdout).compatible, true)
  })
})

test('ipa-prep parses binary plist Info.plist and universal CAFEBABE Mach-O executables', () => {
  withTemp(dir => {
    const plist = buildBinaryPlist(infoFields({
      CFBundleIdentifier: 'local.binary.demo',
      CFBundleExecutable: 'BinaryDemo',
      CFBundleDisplayName: 'Binary & Co',
      CFBundleSupportedPlatforms: ['iPhoneOS'],
    }))
    const thin = program()
    const fat = new Uint8Array(8192)
    const view = new DataView(fat.buffer)
    view.setUint32(0, 0xcafebabe)
    view.setUint32(4, 2)
    view.setUint32(8, 0x01000007)
    view.setUint32(16, 512)
    view.setUint32(20, 512)
    fat.fill(0x77, 512, 1024)
    view.setUint32(28, 0x0100000c)
    view.setUint32(36, 4096)
    view.setUint32(40, thin.length)
    fat.set(thin, 4096)
    const files = {
      'Payload/BinaryDemo.app/Info.plist': plist,
      'Payload/BinaryDemo.app/BinaryDemo': fat,
    }
    const { path, bytes } = writeArchive(dir, 'BinaryDemo.ipa', files)
    const result = run(['--json', path])
    assert.equal(result.status, 0, result.stderr || result.stdout)
    const data = JSON.parse(result.stdout)
    assert.equal(data.id, 'binarydemo')
    assert.equal(data.title, 'Binary & Co')
    assert.equal(data.bundle, 'local.binary.demo')
    assert.deepEqual(data.supportedPlatforms, ['iPhoneOS'])
    assert.equal(data.platformName, '')
    assert.equal(data.machoMagic, 'CAFEBABE')
    assert.equal(data.magic, 'CAFEBABE')
    assert.equal(data.universal, true)
    assert.equal(data.fatParsed, true)
    assert.equal(data.fatHasArm64, true)
    assert.equal(data.entry, '0x100000200')
    assert.equal(data.hashes.ipa, sha256(bytes))
    assert.equal(data.hashes.executable, sha256(fat))
    assert.equal(data.compatible, true)
  })
})

test('ipa-prep accepts root and Payload device ZIPs and reports appZip hashes', () => {
  withTemp(dir => {
    const fields = infoFields({
      DTPlatformName: 'iphoneos',
      CFBundleSupportedPlatforms: ['iPhoneOS'],
    })
    for (const [name, prefix] of [
      ['Root.app.zip', 'Demo.app/'],
      ['Payload-iOS-unsigned.zip', 'Payload/Demo.app/'],
    ]) {
      const { path, bytes } = writeArchive(dir, name, ipaFiles({ plist: xmlPlist(fields), prefix }), 0)
      const result = run([path, '--json'])
      assert.equal(result.status, 0, result.stderr || result.stdout)
      const data = JSON.parse(result.stdout)
      assert.equal(data.kind, 'APP')
      assert.equal(data.engine, 'IPA')
      assert.equal(data.hashes.appZip, sha256(bytes))
      assert.equal(data.hashes.ipa, undefined)
      assert.equal(data.app.hashes.appZip, sha256(bytes))
      assert.equal(data.hasAssetsCar, false)
      assert.deepEqual(data.frameworks, [])
      assert.deepEqual(data.extensions, [])
      assert.equal(data.compatible, true)
    }
    const sim = writeArchive(dir, 'Sim.app.zip', ipaFiles({
      plist: xmlPlist(infoFields({
        DTPlatformName: 'iphonesimulator',
        CFBundleSupportedPlatforms: ['iPhoneSimulator'],
      })),
      prefix: 'Demo.app/',
    }))
    const rejected = run([sim.path])
    assert.notEqual(rejected.status, 0)
    assert.match(rejected.stderr, /iOS device|target iOS/i)
  })
})

test('ipa-prep reports compatibility issues and rejects malformed or unsafe archives', () => {
  withTemp(dir => {
    const high = writeArchive(dir, 'High.ipa', ipaFiles({
      plist: xmlPlist(infoFields({ MinimumOSVersion: '99.0' })),
    }))
    const compat = run(['--check-compat', high.path])
    assert.notEqual(compat.status, 0)
    assert.match(compat.stderr, /newer than|incompatible/i)
    const compatData = JSON.parse(compat.stdout)
    assert.equal(compatData.compatible, false)
    assert.ok(compatData.issues.some(issue => issue.includes('99.0')))

    const x86 = new Uint8Array(4096)
    const xview = new DataView(x86.buffer)
    xview.setUint32(0, 0xfeedfacf, true)
    xview.setUint32(4, 0x01000007, true)
    xview.setUint32(16, 0, true)
    xview.setUint32(20, 0, true)
    const x86Archive = writeArchive(dir, 'X86.ipa', ipaFiles({ exe: x86 }))
    const x86Compat = run(['--check-compat', x86Archive.path])
    assert.notEqual(x86Compat.status, 0)
    assert.equal(JSON.parse(x86Compat.stdout).compatible, false)
    assert.match(x86Compat.stderr, /ARM64/)

    const missing = run([join(dir, 'missing.ipa')])
    assert.notEqual(missing.status, 0)
    assert.match(missing.stderr, /Cannot read|missing/i)

    const unsupported = run([join(dir, 'Demo.apk')])
    assert.notEqual(unsupported.status, 0)
    assert.match(unsupported.stderr, /unencrypted iOS device build/i)

    const notZip = join(dir, 'Broken.ipa')
    writeFileSync(notZip, 'not a zip archive')
    const broken = run([notZip, '--json'])
    assert.notEqual(broken.status, 0)
    assert.match(broken.stderr, /Invalid.*ZIP|zip data/i)
    assert.equal(broken.stdout, '')

    const noApp = writeArchive(dir, 'NoApp.ipa', { 'readme.txt': strToU8('hello') })
    const noAppResult = run([noApp.path])
    assert.notEqual(noAppResult.status, 0)
    assert.match(noAppResult.stderr, /one main application|Info\.plist/i)

    const multi = writeArchive(dir, 'Multi.ipa', ipaFiles({
      extras: {
        'Payload/Other.app/Info.plist': xmlPlist(infoFields()),
        'Payload/Other.app/Demo': program(),
      },
    }))
    const multiResult = run([multi.path])
    assert.notEqual(multiResult.status, 0)
    assert.match(multiResult.stderr, /one main application/i)

    const noExe = writeArchive(dir, 'NoExe.ipa', {
      'Payload/Demo.app/Info.plist': xmlPlist(infoFields()),
    })
    const noExeResult = run([noExe.path])
    assert.notEqual(noExeResult.status, 0)
    assert.match(noExeResult.stderr, /No main executable/i)

    const emptyExe = writeArchive(dir, 'EmptyExe.ipa', ipaFiles({ exe: new Uint8Array() }))
    const emptyExeResult = run([emptyExe.path])
    assert.notEqual(emptyExeResult.status, 0)
    assert.match(emptyExeResult.stderr, /Oversized or empty IPA entry/i)

    const badMagic = writeArchive(dir, 'BadMagic.ipa', ipaFiles({ exe: strToU8('MZ-not-macho') }))
    const badMagicResult = run([badMagic.path])
    assert.notEqual(badMagicResult.status, 0)
    assert.match(badMagicResult.stderr, /Invalid Mach-O|FEEDFACF|CAFEBABE/i)

    const badPlist = writeArchive(dir, 'BadPlist.ipa', ipaFiles({ plist: strToU8('<plist><broken>') }))
    const badPlistResult = run([badPlist.path])
    assert.notEqual(badPlistResult.status, 0)
    assert.match(badPlistResult.stderr, /Invalid application metadata|Info\.plist/i)

    const badBundle = writeArchive(dir, 'BadBundle.ipa', ipaFiles({
      plist: xmlPlist(infoFields({ CFBundleIdentifier: 'bad id' })),
    }))
    const badBundleResult = run([badBundle.path])
    assert.notEqual(badBundleResult.status, 0)
    assert.match(badBundleResult.stderr, /Invalid application metadata/i)

    const traversal = writeArchive(dir, 'Traversal.ipa', ipaFiles({ prefix: 'Payload/../Demo.app/' }))
    const traversalResult = run([traversal.path])
    assert.notEqual(traversalResult.status, 0)
    assert.match(traversalResult.stderr, /one main application/i)

    const help = run(['--help'])
    assert.equal(help.status, 0)
    assert.match(help.stdout, /--check-compat/)
    const version = run(['--version'])
    assert.equal(version.status, 0)
    assert.match(version.stdout, /ipa-prep/)
    const noArgs = run([])
    assert.notEqual(noArgs.status, 0)
    assert.match(noArgs.stderr, /unencrypted iOS device build/i)
  })
})
