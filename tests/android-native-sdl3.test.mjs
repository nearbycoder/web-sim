import { test } from 'node:test'
import assert from 'node:assert/strict'
import { zipSync } from 'fflate'
import { detectSdl3Arm64Apk, extractApkEntry, indexApkEntries, parseElf64Arm64 } from '../runtime/android/elf64.mjs'
import { NativeFS } from '../runtime/android/native-fs.mjs'
import { Gles3Bridge } from '../runtime/android/native-gles3.mjs'

function makeSyntheticArm64Elf() {
  // Minimal valid ELF64 AArch64 shared library with 1 PT_LOAD segment containing RET (0xd65f03c0)
  const buf = new Uint8Array(0x4000)
  const dv = new DataView(buf.buffer)
  // e_ident: \x7fELF, 64-bit, little-endian, version 1
  buf.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0], 0)
  dv.setUint16(16, 3, true) // ET_DYN
  dv.setUint16(18, 183, true) // EM_AARCH64
  dv.setUint32(20, 1, true) // EV_CURRENT
  dv.setBigUint64(32, 64n, true) // e_phoff
  dv.setUint16(52, 64, true) // e_ehsize
  dv.setUint16(54, 56, true) // e_phentsize
  dv.setUint16(56, 1, true) // e_phnum
  // PT_LOAD at offset 64
  dv.setUint32(64 + 0, 1, true) // PT_LOAD
  dv.setUint32(64 + 4, 5, true) // PF_R | PF_X
  dv.setBigUint64(64 + 8, 0n, true) // p_offset
  dv.setBigUint64(64 + 16, 0n, true) // p_vaddr
  dv.setBigUint64(64 + 32, 0x1000n, true) // p_filesz
  dv.setBigUint64(64 + 40, 0x1000n, true) // p_memsz
  dv.setBigUint64(64 + 48, 0x4000n, true) // p_align
  // ARM64 RET instruction at offset 0x200
  dv.setUint32(0x200, 0xd65f03c0, true)
  return buf
}

test('detectSdl3Arm64Apk identifies SDL3 ARM64 APKs and extracts entries', () => {
  const dexOnly = zipSync({ 'classes.dex': new Uint8Array([0x64, 0x65, 0x78, 0x0a]) })
  assert.equal(detectSdl3Arm64Apk(dexOnly), null)

  const sdlApk = zipSync({
    'lib/arm64-v8a/libSDL3.so': new Uint8Array([0x7f, 0x45, 0x4c, 0x46]),
    'lib/arm64-v8a/libmain.so': makeSyntheticArm64Elf(),
    'assets/skins/hero.skin': new TextEncoder().encode('skin-data'),
  })
  const index = detectSdl3Arm64Apk(sdlApk)
  assert.ok(index)
  const asset = extractApkEntry(index, 'assets/skins/hero.skin')
  assert.equal(new TextDecoder().decode(asset), 'skin-data')
})

test('parseElf64Arm64 maps PT_LOAD segments and rejects non-AArch64 ELF', () => {
  const elf = parseElf64Arm64(makeSyntheticArm64Elf(), 0x100000000n)
  assert.equal(elf.base, 0x100000000n)
  assert.equal(elf.execRanges.length, 1)
  const dv = new DataView(elf.image.buffer)
  assert.equal(dv.getUint32(0x200, true), 0xd65f03c0)
  const relocs = elf.link(() => 0n)
  assert.equal(relocs.relrCount, 0)

  const bad = makeSyntheticArm64Elf()
  new DataView(bad.buffer).setUint16(18, 62, true) // x86_64
  assert.throws(() => parseElf64Arm64(bad), /AArch64/)
})

test('NativeFS serves APK assets and writable internal storage', () => {
  const apk = zipSync({
    'assets/audio/music/title.ogg': new Uint8Array([0x4f, 0x67, 0x67, 0x53]),
    'assets/skins/test.skin': new TextEncoder().encode('ok'),
  })
  const fs = new NativeFS(indexApkEntries(apk), { packageName: 'app.test' })
  assert.equal(fs.internalStoragePath, '/data/user/0/app.test/files')
  assert.deepEqual(fs.loadFile('audio/music/title.ogg'), new Uint8Array([0x4f, 0x67, 0x67, 0x53]))
  assert.ok(fs.saveFile('settings.ini', new TextEncoder().encode('volume=1')))
  assert.equal(new TextDecoder().decode(fs.loadFile('settings.ini')), 'volume=1')
  const entries = fs.listDir('assets/skins')
  assert.deepEqual(entries?.map(e => e.name), ['test.skin'])
})

test('Gles3Bridge headless mock compiles shaders, links programs, and tracks draw calls', () => {
  const mem = new Uint8Array(65536)
  const dv = new DataView(mem.buffer)
  let bump = 1024
  const rt = {
    malloc: n => { const p = bump; bump += ((n + 15) & ~15); return p },
    free: () => {},
    allocCString: s => { const e = new TextEncoder().encode(s); const p = rt.malloc(e.length + 1); mem.set(e, p); mem[p + e.length] = 0; return p },
    readCString: p => { let e = p; while (mem[e]) e++; return new TextDecoder().decode(mem.subarray(p, e)) },
    readUtf8: (p, n) => new TextDecoder().decode(mem.subarray(p, p + n)),
    writeCString: (p, s, max) => { const e = new TextEncoder().encode(s).subarray(0, max - 1); mem.set(e, p); mem[p + e.length] = 0; return e.length },
    writeU8: (p, v) => { mem[p] = v },
    writeI32: (p, v) => dv.setInt32(p, v, true),
    readI32: p => dv.getInt32(p, true),
    writeU32: (p, v) => dv.setUint32(p, v, true),
    readU32: p => dv.getUint32(p, true),
    writeF32: (p, v) => dv.setFloat32(p, v, true),
    writeU64: (p, v) => dv.setBigUint64(p, v, true),
    readU64: p => dv.getBigUint64(p, true),
    readBytes: (p, n) => mem.slice(p, p + n),
    writeBytes: (p, b) => mem.set(b, p),
  }
  const gles = new Gles3Bridge(rt, null, { width: 800, height: 450 })
  const table = new Map()
  gles.register(table)

  const vs = table.get('glCreateShader')(0x8B31n)
  const srcPtr = rt.allocCString('#version 300 es\nvoid main(){}')
  const arrPtr = rt.malloc(8)
  rt.writeU64(arrPtr, BigInt(srcPtr))
  table.get('glShaderSource')(vs, 1n, BigInt(arrPtr), 0n)
  table.get('glCompileShader')(vs)
  const statusPtr = rt.malloc(4)
  table.get('glGetShaderiv')(vs, 0x8B81n, BigInt(statusPtr))
  assert.equal(rt.readI32(statusPtr), 1)

  const prog = table.get('glCreateProgram')()
  table.get('glAttachShader')(prog, vs)
  table.get('glLinkProgram')(prog)
  table.get('glUseProgram')(prog)
  table.get('glDrawArrays')(4n, 0n, 3n)
  assert.equal(gles.stats.shadersCompiled, 1)
  assert.equal(gles.stats.programsLinked, 1)
  assert.equal(gles.stats.drawCalls, 1)
})
