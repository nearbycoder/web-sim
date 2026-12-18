// Read a 64-bit iOS Mach-O image. All offsets are checked against their owner
// before the loader writes a byte to emulated memory. No host dylibs are used.
const decoder = new TextDecoder()
const MiB = 1024 * 1024
export const align = (n, by = 16) => Math.ceil(n / by) * by
export const hex = n => '0x' + n.toString(16)
function check(ok, why = 'Malformed ARM64 Mach-O image') {
  if (!ok) throw new Error(why)
}

export function selectArm64(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const magic = view.getUint32(0)
  if (magic !== 0xcafebabe && magic !== 0xcafebabf) return bytes
  const wide = magic === 0xcafebabf
  const count = view.getUint32(4)
  check(count <= 64)
  for (let i = 0; i < count; i++) {
    const p = 8 + i * (wide ? 32 : 20)
    if (view.getUint32(p) !== 0x0100000c || (view.getUint32(p+4) & 0xffffff) !== 0) continue
    const start = wide ? Number(view.getBigUint64(p+8)) : view.getUint32(p+8)
    const size = wide ? Number(view.getBigUint64(p+16)) : view.getUint32(p+12)
    check(size > 0 && start + size <= bytes.length)
    return bytes.subarray(start, start+size)
  }
  throw new Error('This universal binary has no ARM64 slice.')
}

export function parseImage(input) {
  const bytes = selectArm64(input)
  const v = new DataView(bytes.buffer,bytes.byteOffset,bytes.length)
  const u16 = off => v.getUint16(off,true)
  const u32 = off => v.getUint32(off,true)
  const u64 = off => Number(v.getBigUint64(off,true))
  const string = (pos,end) => {
    check(pos >= 0 && pos < end && end <= bytes.length)
    let cursor = pos
    while (cursor < end && bytes[cursor] !== 0 && cursor - pos < 16384) cursor++
    return decoder.decode(bytes.subarray(pos,cursor))
  }
  check(u32(0) === 0xfeedfacf && u32(4) === 0x0100000c && !(u32(8) & 0xffffff) && u32(12) === 2,
    'This runtime requires an ARM64 iOS executable.')
  const segments = [], libraries = [], sections = new Map()
  const end = 32 + u32(20)
  check(end <= bytes.length && u32(16) <= 4096)
  let p = 32, main, fixups, signature, platform, functions, minimum, encrypted = false
  for (let i = 0; i < u32(16); i++) {
    const cmd = u32(p), size = u32(p+4)
    check(size >= 8 && p + size <= end)
    if (cmd === 0x19) {
      const segment = { name:string(p+8,p+24), addr:u64(p+24), size:u64(p+32), offset:u64(p+40), length:u64(p+48), protection:u32(p+60) }
      check(size >= 72 + 80 * u32(p+64) && segment.offset + segment.length <= bytes.length && segment.size >= segment.length)
      segments.push(segment)
      for (let j = 0; j < u32(p+64); j++) {
        const q = p+72+80*j
        const name = string(q,q+16), addr = u64(q+32), length = u64(q+40)
        check(addr >= segment.addr && addr + length <= segment.addr + segment.size)
        sections.set(name, { name, addr, size:length, offset:u32(q+48), flags:u32(q+64), stride:u32(q+72) })
      }
    } else if (cmd === 0x80000028) main = u64(p+8)
    else if (cmd === 0x80000034) fixups = {offset:u32(p+8),length:u32(p+12)}
    else if (cmd === 0x26) functions = {offset:u32(p+8),length:u32(p+12)}
    else if (cmd === 0x1d) signature = {offset:u32(p+8),length:u32(p+12)}
    else if (cmd === 0x2c) encrypted ||= u32(p+16) !== 0
    else if (cmd === 0x32) { platform=u32(p+8); minimum=u32(p+12) }
    else if ([0xc,0x80000018,0x8000001f,0x80000023].includes(cmd)) libraries.push(string(p+u32(p+8),p+size))
    p += size
  }
  check(!encrypted, 'Encrypted iOS apps are unsupported. Use an unencrypted development build.')
  check(!platform || platform === 2, 'This executable does not target iOS hardware.')
  const code = segments.find(s => s.name === '__TEXT')
  check(code?.offset === 0 && code.addr === 0x100000000 && main > 0 && main < code.length, 'Expected an iOS LC_MAIN entry point.')
  const base = code.addr
  let limit = base
  for (const s of segments) {
    if (s.name === '__PAGEZERO') continue
    check(s.addr >= limit && s.addr + s.size <= base + 192*MiB && s.addr % 4096 === 0)
    limit = s.addr+s.size
  }
  check(fixups && fixups.length >= 28 && fixups.offset + fixups.length <= bytes.length, 'This build needs a legacy dyld loader. Only chained fixups are supported.')
  const entry = base + main
  const imports = [], chains = []
  const start = fixups.offset, last = start + fixups.length
  const starts = start+u32(start+4), table = start+u32(start+8), symbols = start+u32(start+12)
  const count = u32(start+16), format = u32(start+20)
  const width = [0,4,8,16][format]
  check(u32(start) === 0 && u32(start+24) === 0 && width && count < 65536 && table + count*width <= last && symbols < last,
    'Unsupported dyld import format.')
  for (let i=0;i<count;i++) {
    const off = table + i*width
    const name = string(symbols + (format === 3 ? u32(off+4) : u32(off) >>> 9), last)
    const addend = format === 1 ? 0 : format === 2 ? v.getInt32(off+4,true) : Number(v.getBigInt64(off+8,true))
    imports.push({name,addend})
  }
  check(starts+4 <= last && u32(starts) === segments.length && starts+4+segments.length*4 <= last)
  for (let i=0;i<segments.length;i++) {
    const seg = segments[i]
    const rel = u32(starts+4+i*4)
    if (!rel) continue
    const h = starts + rel
    const pageSize = u16(h+4), kind = u16(h+6), pages = u16(h+20)
    check((kind === 6 || kind === 2) && pageSize && u64(h+8) === seg.addr-base && h+22+pages*2 <= last, 'Unsupported chained ARM64 pointer format.')
    for (let page=0;page<pages;page++) {
      const within = u16(h+22+page*2)
      if (within === 0xffff) continue
      const offset = page*pageSize, length = Math.min(pageSize,seg.length-offset)
      check((pageSize===4096 || pageSize===16384) && within+8<=length && !(within&3))
      chains.push({offset:seg.addr-base+offset, start:within, length, bias:kind===6?base:0})
    }
  }
  const image = new Uint8Array(align(limit-base,4096))
  for (const s of segments) if (s.length) image.set(bytes.subarray(s.offset,s.offset+s.length),s.addr-base)
  let linked = false
  return {
    entry,base,platform,minimum,segments,sections,libraries,imports,signature,functions,image,chains,
    rebaseCount:0, bindCount:0,
    link(resolve,oil) {
      if (linked) throw new Error('Mach-O image already linked.')
      linked=true
      const {binds,rebases}=oil.link(image,chains,imports,resolve)
      this.rebaseCount=rebases
      this.bindCount=binds
      return image
    },
  }
}
