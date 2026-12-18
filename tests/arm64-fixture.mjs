// A single ARM64 Mach-O page with an entry point at 0x200. Tests supply
// the code and data words. This avoids SDK and compiler dependencies.
export function arm64Fixture(assemble) {
  const image=new Uint8Array(4096),view=new DataView(image.buffer)
  const words=(at,...values)=>values.forEach((v,i)=>view.setUint32(at+4*i,v,true))
  words(0,0xfeedfacf,0x0100000c,0,2,3,112)
  words(32,0x19,72)
  image.set(new TextEncoder().encode('__TEXT'),40)
  words(56,0,1,4096,0,0,0,4096,0,5,5)
  words(104,0x80000028,24,0x200)
  words(128,0x80000034,16,0x100,40)
  words(0x100,0,28,36,36,0,1,0,1,0,0)
  assemble(words)
  return image
}
