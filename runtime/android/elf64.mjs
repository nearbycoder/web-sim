// ELF64 AArch64 shared-library loader & APK entry reader for Android native apps.
import { inflateSync } from 'fflate'

const PT_LOAD = 1
const PT_DYNAMIC = 2

const DT_NULL = 0
const DT_NEEDED = 1
const DT_PLTRELSZ = 2
const DT_PLTGOT = 3
const DT_STRTAB = 5
const DT_SYMTAB = 6
const DT_RELA = 7
const DT_RELASZ = 8
const DT_RELAENT = 9
const DT_INIT_ARRAY = 25
const DT_FINI_ARRAY = 26
const DT_INIT_ARRAYSZ = 27
const DT_FINI_ARRAYSZ = 28
const DT_JMPREL = 23
const DT_RELRSZ = 35
const DT_RELR = 36
const DT_ANDROID_RELR = 0x6fffe000
const DT_ANDROID_RELRSZ = 0x6fffe001

const R_AARCH64_ABS64 = 257
const R_AARCH64_GLOB_DAT = 1025
const R_AARCH64_JUMP_SLOT = 1026
const R_AARCH64_RELATIVE = 1027

const PF_X = 1
const PF_W = 2
const PF_R = 4

const SHN_UNDEF = 0
const STB_LOCAL = 0
const STT_OBJECT = 1
const STT_FUNC = 2

const PAGE_SIZE = 0x4000
const textDecoder = new TextDecoder('utf-8')

function alignUp(n, align) {
  return Math.ceil(n / align) * align
}

function alignDown(n, align) {
  return Math.floor(n / align) * align
}

function readCString(bytes, offset) {
  let end = offset
  while (end < bytes.length && bytes[end] !== 0) end++
  return textDecoder.decode(bytes.subarray(offset, end))
}

// Fast ZIP central-directory indexer for APKs (supports stored & deflated entries >4 MiB).
export function indexApkEntries(archiveBytes) {
  const bytes = archiveBytes instanceof Uint8Array ? archiveBytes
    : new Uint8Array(archiveBytes.buffer, archiveBytes.byteOffset, archiveBytes.byteLength)
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const len = bytes.length
  let eocd = -1
  for (let i = len - 22; i >= Math.max(0, len - 65558); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('Invalid APK archive (missing EOCD).')
  let count = dv.getUint16(eocd + 8, true)
  let cdOffset = dv.getUint32(eocd + 16, true)
  if (eocd >= 20 && dv.getUint32(eocd - 20, true) === 0x07064b50) {
    const zip64Eocd = Number(dv.getBigUint64(eocd - 12, true))
    if (zip64Eocd + 56 <= len && dv.getUint32(zip64Eocd, true) === 0x06064b50) {
      count = Number(dv.getBigUint64(zip64Eocd + 32, true))
      cdOffset = Number(dv.getBigUint64(zip64Eocd + 48, true))
    }
  }
  const entries = new Map()
  let pos = cdOffset
  for (let i = 0; i < count; i++) {
    if (pos + 46 > len || dv.getUint32(pos, true) !== 0x02014b50) break
    const method = dv.getUint16(pos + 10, true)
    let packed = dv.getUint32(pos + 20, true)
    let size = dv.getUint32(pos + 24, true)
    const nameLen = dv.getUint16(pos + 28, true)
    const extraLen = dv.getUint16(pos + 30, true)
    const commentLen = dv.getUint16(pos + 32, true)
    let header = dv.getUint32(pos + 42, true)
    const name = textDecoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen))
    if (packed === 0xffffffff || size === 0xffffffff || header === 0xffffffff) {
      let ex = pos + 46 + nameLen
      const exEnd = ex + extraLen
      while (ex + 4 <= exEnd) {
        const tag = dv.getUint16(ex, true)
        const sz = dv.getUint16(ex + 2, true)
        ex += 4
        if (tag === 0x0001) {
          let p = ex
          if (size === 0xffffffff && p + 8 <= ex + sz) { size = Number(dv.getBigUint64(p, true)); p += 8 }
          if (packed === 0xffffffff && p + 8 <= ex + sz) { packed = Number(dv.getBigUint64(p, true)); p += 8 }
          if (header === 0xffffffff && p + 8 <= ex + sz) { header = Number(dv.getBigUint64(p, true)); p += 8 }
        }
        ex += sz
      }
    }
    entries.set(name, { name, method, packed, size, header })
    pos += 46 + nameLen + extraLen + commentLen
  }
  return { bytes, entries }
}

export function extractApkEntry(index, name) {
  const entry = index.entries.get(name)
  if (!entry) return null
  const { bytes } = index
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const h = entry.header
  if (h + 30 > bytes.length || dv.getUint32(h, true) !== 0x04034b50) return null
  const nameLen = dv.getUint16(h + 26, true)
  const extraLen = dv.getUint16(h + 28, true)
  const start = h + 30 + nameLen + extraLen
  const slice = bytes.subarray(start, start + entry.packed)
  if (entry.method === 0) return slice.slice()
  if (entry.method === 8) return inflateSync(slice, { out: new Uint8Array(entry.size) })
  throw new Error(`Unsupported ZIP compression method ${entry.method} for ${name}`)
}

export function detectSdl3Arm64Apk(archiveBytes) {
  try {
    const index = indexApkEntries(archiveBytes)
    const hasMain = index.entries.has('lib/arm64-v8a/libmain.so')
    const hasSdl3 = index.entries.has('lib/arm64-v8a/libSDL3.so')
    if (!hasMain || !hasSdl3) return null
    return index
  } catch {
    return null
  }
}

export function parseElf64Arm64(elfBytes, baseAddress = 0x100000000n) {
  const bytes = elfBytes instanceof Uint8Array ? elfBytes
    : new Uint8Array(elfBytes.buffer, elfBytes.byteOffset, elfBytes.byteLength)
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  if (bytes.length < 64 || dv.getUint32(0, false) !== 0x7f454c46) {
    throw new Error('Not a valid ELF binary.')
  }
  if (bytes[4] !== 2 || bytes[5] !== 1) {
    throw new Error('Only little-endian ELF64 is supported.')
  }
  const eMachine = dv.getUint16(18, true)
  if (eMachine !== 183) {
    throw new Error(`Expected AArch64 ELF (183), got ${eMachine}.`)
  }

  const phoff = Number(dv.getBigUint64(32, true))
  const phentsize = dv.getUint16(54, true)
  const phnum = dv.getUint16(56, true)
  const shoff = Number(dv.getBigUint64(40, true))
  const shentsize = dv.getUint16(58, true)
  const shnum = dv.getUint16(60, true)

  const segments = []
  let dynamicVaddr = 0
  let dynamicSize = 0
  let minVaddr = Infinity
  let maxVaddr = 0

  for (let i = 0; i < phnum; i++) {
    const off = phoff + i * phentsize
    const type = dv.getUint32(off, true)
    const flags = dv.getUint32(off + 4, true)
    const offset = Number(dv.getBigUint64(off + 8, true))
    const vaddr = Number(dv.getBigUint64(off + 16, true))
    const filesz = Number(dv.getBigUint64(off + 32, true))
    const memsz = Number(dv.getBigUint64(off + 40, true))
    const align = Number(dv.getBigUint64(off + 48, true))
    if (type === PT_LOAD) {
      segments.push({ flags, offset, vaddr, filesz, memsz, align })
      if (vaddr < minVaddr) minVaddr = vaddr
      if (vaddr + memsz > maxVaddr) maxVaddr = vaddr + memsz
    } else if (type === PT_DYNAMIC) {
      dynamicVaddr = vaddr
      dynamicSize = memsz
    }
  }

  if (!segments.length) throw new Error('ELF contains no PT_LOAD segments.')
  const loadBias = alignDown(minVaddr, PAGE_SIZE)
  const totalSize = alignUp(maxVaddr - loadBias, PAGE_SIZE)
  const image = new Uint8Array(totalSize)
  const imageDv = new DataView(image.buffer)

  let rwStart = Infinity
  let rwEnd = 0
  const execRanges = []
  for (const seg of segments) {
    const dst = seg.vaddr - loadBias
    if (seg.filesz > 0) {
      image.set(bytes.subarray(seg.offset, seg.offset + seg.filesz), dst)
    }
    if (seg.flags & PF_X) {
      execRanges.push([Number(baseAddress) + dst, Number(baseAddress) + alignUp(dst + seg.memsz, 4)])
    }
    if (seg.flags & PF_W) {
      const s = alignDown(dst, PAGE_SIZE)
      const e = alignUp(dst + seg.memsz, PAGE_SIZE)
      if (s < rwStart) rwStart = s
      if (e > rwEnd) rwEnd = e
    }
  }

  // Parse PT_DYNAMIC
  const dyn = new Map()
  const needed = []
  if (dynamicVaddr) {
    const dynOff = dynamicVaddr - loadBias
    for (let p = 0; p + 16 <= dynamicSize; p += 16) {
      const tag = Number(imageDv.getBigInt64(dynOff + p, true))
      const val = Number(imageDv.getBigUint64(dynOff + p + 8, true))
      if (tag === DT_NULL) break
      if (tag === DT_NEEDED) needed.push(val)
      else dyn.set(tag, val)
    }
  }

  const strtabOff = (dyn.get(DT_STRTAB) ?? 0) - loadBias
  const symtabOff = (dyn.get(DT_SYMTAB) ?? 0) - loadBias
  const neededNames = needed.map(off => readCString(image, strtabOff + off))

  // Determine dynsym count from section headers (SHT_DYNSYM = 11)
  let dynsymCount = 0
  for (let i = 0; i < shnum; i++) {
    const off = shoff + i * shentsize
    const shType = dv.getUint32(off + 4, true)
    if (shType === 11) {
      const shSize = Number(dv.getBigUint64(off + 32, true))
      const shEntsize = Number(dv.getBigUint64(off + 56, true)) || 24
      dynsymCount = Math.floor(shSize / shEntsize)
      break
    }
  }
  if (!dynsymCount && strtabOff > symtabOff) {
    dynsymCount = Math.floor((strtabOff - symtabOff) / 24)
  }

  const exports = new Map()
  const syms = []
  for (let i = 0; i < dynsymCount; i++) {
    const off = symtabOff + i * 24
    const nameOff = imageDv.getUint32(off, true)
    const info = image[off + 4]
    const shndx = imageDv.getUint16(off + 6, true)
    const value = Number(imageDv.getBigUint64(off + 8, true))
    const size = Number(imageDv.getBigUint64(off + 16, true))
    const name = readCString(image, strtabOff + nameOff)
    const bind = info >> 4
    const type = info & 0xf
    const sym = { index: i, name, bind, type, shndx, value, size }
    syms.push(sym)
    if (shndx !== SHN_UNDEF && bind !== STB_LOCAL && name) {
      exports.set(name, baseAddress + BigInt(value - loadBias))
    }
  }

  // Parse init_array pointers (relative to baseAddress after RELR)
  const initArrayOff = (dyn.get(DT_INIT_ARRAY) ?? 0) - loadBias
  const initArraySz = dyn.get(DT_INIT_ARRAYSZ) ?? 0

  let linked = false
  function link(resolveSymbol) {
    if (linked) throw new Error('ELF image already linked.')
    linked = true
    const base = BigInt(baseAddress) - BigInt(loadBias)
    let relrCount = 0
    let relaCount = 0
    let pltCount = 0
    const boundImports = []

    // 1. Apply RELR relative relocations
    const relrVaddr = dyn.get(DT_RELR) ?? dyn.get(DT_ANDROID_RELR)
    const relrSz = dyn.get(DT_RELRSZ) ?? dyn.get(DT_ANDROID_RELRSZ) ?? 0
    if (relrVaddr && relrSz) {
      const relrOff = relrVaddr - loadBias
      let where = 0
      for (let p = 0; p < relrSz; p += 8) {
        const entry = imageDv.getBigUint64(relrOff + p, true)
        if ((entry & 1n) === 0n) {
          where = Number(entry) - loadBias
          const cur = imageDv.getBigUint64(where, true)
          imageDv.setBigUint64(where, cur + base, true)
          where += 8
          relrCount++
        } else {
          let bitmap = entry >> 1n
          for (let bit = 0; bit < 63; bit++) {
            if ((bitmap & 1n) !== 0n) {
              const slot = where + bit * 8
              const cur = imageDv.getBigUint64(slot, true)
              imageDv.setBigUint64(slot, cur + base, true)
              relrCount++
            }
            bitmap >>= 1n
          }
          where += 63 * 8
        }
      }
    }

    // Helper for RELA tables (.rela.dyn and .rela.plt)
    const applyRela = (vaddr, sz, isPlt) => {
      if (!vaddr || !sz) return
      const off = vaddr - loadBias
      for (let p = 0; p < sz; p += 24) {
        const rOffset = Number(imageDv.getBigUint64(off + p, true)) - loadBias
        const rInfo = imageDv.getBigUint64(off + p + 8, true)
        const rAddend = imageDv.getBigInt64(off + p + 16, true)
        const rType = Number(rInfo & 0xffffffffn)
        const rSym = Number(rInfo >> 32n)

        if (rType === R_AARCH64_RELATIVE) {
          imageDv.setBigUint64(rOffset, base + rAddend, true)
          relaCount++
        } else if (rType === R_AARCH64_GLOB_DAT || rType === R_AARCH64_JUMP_SLOT || rType === R_AARCH64_ABS64) {
          const sym = syms[rSym]
          if (!sym) throw new Error(`Missing ELF symbol #${rSym}`)
          let target
          if (sym.shndx !== SHN_UNDEF) {
            target = base + BigInt(sym.value) + rAddend
          } else {
            const isData = rType === R_AARCH64_GLOB_DAT && sym.type === STT_OBJECT
            target = BigInt(resolveSymbol(sym.name, { isData, isPlt, sym })) + rAddend
            boundImports.push(sym.name)
          }
          imageDv.setBigUint64(rOffset, target, true)
          if (isPlt) pltCount++
          else relaCount++
        } else if (rType !== 0) {
          throw new Error(`Unsupported AArch64 relocation type ${rType}`)
        }
      }
    }

    applyRela(dyn.get(DT_RELA), dyn.get(DT_RELASZ) ?? 0, false)
    applyRela(dyn.get(DT_JMPREL), dyn.get(DT_PLTRELSZ) ?? 0, true)

    // Read relocated init_array function pointers
    const initArray = []
    if (initArrayOff > 0 && initArraySz > 0) {
      for (let p = 0; p < initArraySz; p += 8) {
        const fn = imageDv.getBigUint64(initArrayOff + p, true)
        if (fn !== 0n && fn !== 0xffffffffffffffffn) initArray.push(fn)
      }
    }

    return { relrCount, relaCount, pltCount, initArray, boundImports }
  }

  return {
    base: baseAddress,
    loadBias,
    image,
    size: totalSize,
    segments,
    execRanges,
    rwBase: rwStart === Infinity ? Number(baseAddress) : Number(baseAddress) + rwStart,
    rwSize: rwStart === Infinity ? 0 : rwEnd - rwStart,
    needed: neededNames,
    exports,
    syms,
    link,
  }
}
