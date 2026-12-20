import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadUnicorn } from '../runtime/ios/unicorn.mjs'
import { Arm64 } from '../runtime/ios/cpu.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { unpackIPA } from '../runtime/ios/package.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { byId, metrics } from '../runtime/devices.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const ucPlain = await MUnicorn()
const ucJit = await loadUnicorn(MUnicorn)
const oil = await loadOil(await readFile('public/ios.wasm'))

const RET = 0xd65f03c0
const HEAP_BASE = 0x200000000
const CHUNK_SIZE = 0x100000

// Allocate enough heap so chunk 0 (0x200000000..0x200100000), chunk 1 (0x200100000..0x200200000),
// and chunk 2 (0x200200000..0x200300000) are all mapped as distinct 1 MiB Unicorn heap chunks!
function allocTwoBoundaries(cpu) {
  // Grow heap past 0x200210000 so both 0x200100000 (src boundary) and 0x200200000 (dst boundary)
  // sit cleanly between two separately malloc'd 1 MiB heap chunks!
  cpu.alloc(0x110000)
  cpu.alloc(0x110000)
  const srcBoundary = HEAP_BASE + CHUNK_SIZE      // 0x200100000 (chunk 0 | chunk 1)
  const dstBoundary = HEAP_BASE + CHUNK_SIZE * 2  // 0x200200000 (chunk 1 | chunk 2)
  assert.ok(cpu.heapEnd >= dstBoundary + 0x1000, 'Heap must span at least 3 chunks')
  // Verify the chunk boundary truly splits two distinct host allocations (hostPtr returns 0 across it)
  assert.equal(cpu.hostPtr(srcBoundary - 8, 16), 0, 'srcBoundary must be a real 1 MiB chunk boundary')
  assert.equal(cpu.hostPtr(dstBoundary - 8, 16), 0, 'dstBoundary must be a real 1 MiB chunk boundary')

  // Seed recognizable non-repeating byte pattern around both boundaries (64 bytes before..64 bytes after)
  const srcPat = Uint8Array.from({ length: 128 }, (_, i) => ((i * 53 + 0x81) ^ (i >>> 1)) & 0xff)
  const dstPat = Uint8Array.from({ length: 128 }, (_, i) => ((i * 17 + 0x23) ^ 0x5a) & 0xff)
  cpu.write(srcBoundary - 64, srcPat)
  cpu.write(dstBoundary - 64, dstPat)
  return { srcBoundary, dstBoundary }
}

function assertStraddleBitExact(t, buildImage, { regs, setup = allocTwoBoundaries, checkMem } = {}) {
  const image = arm64Fixture(buildImage)
  const ref = new Arm64(ucPlain, image, { oil, jit: false })
  const jit = new Arm64(ucJit, image, { oil, jitThreshold: 1 })
  t.after(() => { ref.close(); jit.close() })

  const refMem = setup(ref)
  const jitMem = setup(jit)
  assert.deepEqual(jitMem, refMem)

  const refRegs = typeof regs === 'function' ? regs(refMem) : regs
  const jitRegs = typeof regs === 'function' ? regs(jitMem) : regs

  const refRes = ref.call(ref.image.entry, refRegs)
  const jitRes = jit.call(jit.image.entry, jitRegs)
  assert.deepEqual(jitRes, refRes, 'Return registers X0..X7, X21 differ')
  assert.equal(jit.reg('NZCV'), ref.reg('NZCV'), 'NZCV differs')
  assert.ok(jit.jitStats.jitInstructions > 0, 'Expected JIT to execute instructions')
  assert.equal(jit.jitStats.bailouts, 0, `Expected 0 JIT bailouts on chunk-straddling ops, got ${jit.jitStats.bailouts}`)

  const regions = checkMem ? checkMem(refMem) : [
    [refMem.srcBoundary - 64, 128],
    [refMem.dstBoundary - 64, 128],
  ]
  for (const [addr, len] of regions) {
    assert.deepEqual(jit.read(addr, len), ref.read(addr, len), `Guest memory at 0x${addr.toString(16)} (${len}B) differs`)
  }
  return { ref, jit, res: jitRes }
}

test('Chunk-straddling LDR/STR (2, 4, 8, 16-byte Q) across 1 MiB heap boundary at -8, -4, and -1 offsets: bit-exact vs Unicorn with 0 bailouts', t => {
  for (const delta of [8, 4, 1]) {
    assertStraddleBitExact(t, w => {
      w(0x200,
        // 2-byte LDRH / LDRSH (W & X) / STRH (always straddles at delta=1, also verified at -4/-8)
        0x79400360, // ldrh  w0, [x27, #0]
        0x79800361, // ldrsh x1, [x27, #0]
        0x79c00362, // ldrsh w2, [x27, #0]
        0x79000340, // strh  w0, [x26, #0]
        // 4-byte LDR W / LDRSW / STR W (straddles at delta=1; offset +0)
        0xb9400363, // ldr   w3, [x27, #0]
        0xb9800364, // ldrsw x4, [x27, #0]
        0xb9000343, // str   w3, [x26, #0]
        // 8-byte LDR X / STR X (straddles at delta=1,4)
        0xf9400365, // ldr   x5, [x27, #0]
        0xf9000345, // str   x5, [x26, #0]
        // 16-byte SIMD LDR Q / STR Q (straddles at ALL three offsets: -8, -4, -1!)
        0x3dc00360, // ldr   q0, [x27, #0]
        0x3d800340, // str   q0, [x26, #0]
        // Register-offset 16-byte LDR Q / STR Q (exact Cosmos STR Q0, [X19, X9] pattern!)
        0x3ce96b21, // ldr   q1, [x25, x9]
        0x3ca96b01, // str   q1, [x24, x9]
        // Scalar FP D/S/H loads & stores across boundary
        0xfd400362, // ldr   d2, [x27, #0]
        0xfd000342, // str   d2, [x26, #0]
        0xbd400363, // ldr   s3, [x27, #0]
        0xbd000343, // str   s3, [x26, #0]
        0x7d400364, // ldr   h4, [x27, #0]
        0x7d000344, // str   h4, [x26, #0]
        // Post-index LDR X and pre-index STR Q right across the boundary!
        0xf8410766, // ldr   x6, [x27], #16
        0x3c9f0f40, // str   q0, [x26, #-16]!
        // Return updated base pointers in X7 (xor of x27 and x26) to verify exact writeback!
        0xca1a0367, // eor   x7, x27, x26
        RET,
      )
    }, {
      regs: ({ srcBoundary, dstBoundary }) => ({
        9: BigInt(16 - delta),
        24: BigInt(dstBoundary - 16), // 24 + 9 = dstBoundary - delta
        25: BigInt(srcBoundary - 16), // 25 + 9 = srcBoundary - delta
        26: BigInt(dstBoundary - delta),
        27: BigInt(srcBoundary - delta),
      }),
    })
  }
})

test('Chunk-straddling LDUR/STUR (2, 4, 8, 16-byte Q) across 1 MiB heap boundary: bit-exact vs Unicorn with 0 bailouts', t => {
  assertStraddleBitExact(t, w => {
    w(0x200,
      // Base registers sit AT the exact 1 MiB boundary; negative unscaled offsets cross it!
      0x785ff360, // ldurh w0, [x27, #-1]   (bytes -1..0: 1B chunk0 + 1B chunk1)
      0x781ff340, // sturh w0, [x26, #-1]
      0xb85fd361, // ldur  w1, [x27, #-3]   (bytes -3..0: 3B chunk0 + 1B chunk1)
      0xb81fd341, // stur  w1, [x26, #-3]
      0xf85fb362, // ldur  x2, [x27, #-5]   (bytes -5..2: 5B chunk0 + 3B chunk1)
      0xf81fb342, // stur  x2, [x26, #-5]
      0x3cdf9364, // ldur  q4, [x27, #-7]   (bytes -7..8: 7B chunk0 + 9B chunk1)
      0x3c9f9344, // stur  q4, [x26, #-7]
      // Also verify Q4 low/high halves via UMOV into X3/X4
      0x4e083c83, // umov  x3, v4.d[0]
      0x4e183c84, // umov  x4, v4.d[1]
      RET,
    )
  }, {
    regs: ({ srcBoundary, dstBoundary }) => ({
      26: BigInt(dstBoundary),
      27: BigInt(srcBoundary),
    }),
  })
})

test('Chunk-straddling LDP/STP (32-bit W, 64-bit X, LDPSW, SIMD S/D/Q 32-byte, pre/post-index) at -8, -4, -1: bit-exact vs Unicorn with 0 bailouts', t => {
  for (const delta of [8, 4, 1]) {
    assertStraddleBitExact(t, w => {
      w(0x200,
        // 8-byte pair: LDP/STP W & LDPSW
        0x29400760, // ldp   w0, w1, [x27, #0]
        0x29000740, // stp   w0, w1, [x26, #0]
        0x69400f62, // ldpsw x2, x3, [x27, #0]
        // 16-byte pair: LDP/STP X (exact Cosmos STP across 0x2005ffff8..0x200600008!)
        0xa9401764, // ldp   x4, x5, [x27, #0]
        0xa9001744, // stp   x4, x5, [x26, #0]
        // SIMD 8-byte S pair, 16-byte D pair, 32-byte Q pair!
        0x2d400760, // ldp   s0, s1, [x27, #0]
        0x2d000740, // stp   s0, s1, [x26, #0]
        0x6d400f62, // ldp   d2, d3, [x27, #0]
        0x6d000f42, // stp   d2, d3, [x26, #0]
        0xad401764, // ldp   q4, q5, [x27, #0]
        0xad001744, // stp   q4, q5, [x26, #0]
        // Post-index LDP X & pre-index STP X across boundary
        0xa8c21f66, // ldp   x6, x7, [x27], #16
        0xa9bf1f46, // stp   x6, x7, [x26, #-16]!
        // Post-index LDP Q & pre-index STP Q (32 bytes!) across boundary
        0xacc21f26, // ldp   q6, q7, [x25], #32
        0xadbf1f06, // stp   q6, q7, [x24, #-32]!
        // Fold updated writeback pointers into X0..X1 to verify exact writeback semantics
        0xca1a0360, // eor   x0, x27, x26
        0xca180321, // eor   x1, x25, x24
        RET,
      )
    }, {
      regs: ({ srcBoundary, dstBoundary }) => ({
        24: BigInt(dstBoundary + 32 - delta), // pre-index -32 -> dstBoundary - delta
        25: BigInt(srcBoundary - delta),
        26: BigInt(dstBoundary - delta),
        27: BigInt(srcBoundary - delta),
      }),
    })
  }
})

test('Chunk-straddling ARMv8.1 LSE atomics (CAS, SWP, LDADD, LDCLR, LDEOR, LDSET) across 1 MiB boundary with 0 bailouts', t => {
  const image = arm64Fixture(w => {
    w(0x200,
      0xc8e07f61, // casl  x0, x1, [x27]    (match -> writes x1 across boundary)
      0xc8a27f63, // cas   x2, x3, [x27]    (mismatch -> x2 gets x1, memory unchanged)
      0xf8e18344, // swpal x1, x4, [x26]    (x4 = old across boundary, *x26 = x1)
      0xf8250345, // ldadd x5, x5, [x26]    (x5 = old x1, *x26 = x1 + 0x25)
      0xf8231346, // ldclr x3, x6, [x26]    (x6 = old, *x26 &= ~x3)
      0xf8232347, // ldeor x3, x7, [x26]    (x7 = old, *x26 ^= x3)
      0xf820335f, // stset x0, [x26]        (*x26 |= x0)
      RET,
    )
  })
  const jit = new Arm64(ucJit, image, { oil, jitThreshold: 1 })
  t.after(() => jit.close())
  const { srcBoundary, dstBoundary } = allocTwoBoundaries(jit)
  const p1 = srcBoundary - 4
  const p2 = dstBoundary - 3
  jit.put(p1, 0x1122334455667788n)
  jit.put(p2, 0xaabbccddeeff0011n)
  const res = jit.call(jit.image.entry, {
    0: 0x1122334455667788n,
    1: 0x0102030405060708n,
    2: 0xdeadbeefn,
    3: 0x05n,
    5: 0x25n,
    26: BigInt(p2),
    27: BigInt(p1),
  })
  assert.equal(jit.jitStats.bailouts, 0)
  assert.equal(res[0], 0x1122334455667788n)
  assert.equal(res[2], 0x0102030405060708n)
  assert.equal(res[4], 0xaabbccddeeff0011n)
  assert.equal(res[5], 0x0102030405060708n)
  assert.equal(res[6], 0x010203040506072dn)
  assert.equal(res[7], 0x0102030405060728n)
  assert.equal(jit.word(p1), 0x0102030405060708n)
  assert.equal(jit.word(p2), 0x010203040506072dn | 0x1122334455667788n)
})

test('Straddling past the end of mapped heap cleanly bails out and matches Unicorn fault semantics', t => {
  // 1. Out-of-bounds straddling LDR Q at heapEnd - 8 must bail and fault identically to Unicorn
  const ldImg = arm64Fixture(w => { w(0x200, 0x3dc00360, RET) }) // ldr q0, [x27]
  const refLd = new Arm64(ucPlain, ldImg, { oil, jit: false })
  const jitLd = new Arm64(ucJit, ldImg, { oil, jitThreshold: 1 })
  t.after(() => { refLd.close(); jitLd.close() })
  refLd.alloc(64); jitLd.alloc(64)
  const tailLd = jitLd.heapEnd - 8
  assert.throws(() => refLd.call(refLd.image.entry, { 27: BigInt(tailLd) }))
  assert.throws(() => jitLd.call(jitLd.image.entry, { 27: BigInt(tailLd) }))
  assert.equal(jitLd.jitStats.bailouts, 1, 'Out-of-bounds heap straddle load must bail cleanly to Unicorn')

  // 2. Out-of-bounds straddling STR Q at heapEnd - 8 must bail and match Unicorn fault & memory state
  const stImg = arm64Fixture(w => { w(0x200, 0x3d800360, RET) }) // str q0, [x27]
  const refSt = new Arm64(ucPlain, stImg, { oil, jit: false })
  const jitSt = new Arm64(ucJit, stImg, { oil, jitThreshold: 1 })
  t.after(() => { refSt.close(); jitSt.close() })
  refSt.alloc(64); jitSt.alloc(64)
  const tailSt = jitSt.heapEnd - 8
  refSt.put(tailSt, 0x123456789abcdef0n)
  jitSt.put(tailSt, 0x123456789abcdef0n)
  assert.throws(() => refSt.call(refSt.image.entry, { 27: BigInt(tailSt) }))
  assert.throws(() => jitSt.call(jitSt.image.entry, { 27: BigInt(tailSt) }))
  assert.equal(jitSt.jitStats.bailouts, 1, 'Out-of-bounds heap straddle store must bail cleanly to Unicorn')
  assert.equal(jitSt.word(tailSt), refSt.word(tailSt), 'Faulted straddle store must match Unicorn memory state')
})

test('NSError.code returns exact signed 64-bit two\'s-complement values for negative and positive NSInteger codes (JIT & Unicorn)', t => {
  const cases = [
    [-1, 0xffffffffffffffffn],
    [-7, 0xfffffffffffffff9n],
    [-9, 0xfffffffffffffff7n],
    [-1009, 0xfffffffffffffc0fn],
    [-25300, 0xffffffffffff9d2cn],
    [0, 0n],
    [404, 404n],
    [3840, 3840n],
  ]
  for (const [label, uc, opts] of [
    ['JIT', ucJit, { jitThreshold: 1 }],
    ['Unicorn', ucPlain, { jit: false }],
  ]) {
    const g = new Views(uc, arm64Fixture(w => w(0x200, RET)), { oil, ...opts })
    t.after(() => g.close())
    const selCode = g.cstring('code')
    for (const [code, expected] of cases) {
      const err = g.object('NSError', { domain: 'NSURLErrorDomain', code })
      const raw = g.call(g.symbol('_objc_msgSend'), [err, selCode])[0]
      assert.equal(raw, expected, `${label}: [NSError code] for ${code} returned 0x${raw.toString(16)}, expected 0x${expected.toString(16)}`)
      assert.equal(BigInt.asIntN(64, raw), BigInt(code), `${label}: signed int64 mismatch for ${code}`)
    }
    // Also verify _convertNSErrorToError(nil) produces NSError with signed -1
    const nilErr = Number(g.call(g.symbol('_$s10Foundation22_convertNSErrorToErrorys0E0_pSo0C0CSgF'), [0])[0])
    assert.equal(g.call(g.symbol('_objc_msgSend'), [nilErr, selCode])[0], 0xffffffffffffffffn, `${label}: nil NSError code must be -1`)
  }
})

const tallyPath = process.env.WEB_SIM_TEST_IPA || (existsSync('.work/Tally.ipa') ? '.work/Tally.ipa' : '')
test('Real Tally.ipa achieves 100.000000% JIT coverage (jitBailouts === 0) and bit-identical trees vs Unicorn',
  { skip: !tallyPath, timeout: 45000 }, async t => {
    const { app, binary } = await unpackIPA(await readFile(tallyPath))
    const hash = v => createHash('sha256').update(JSON.stringify(v)).digest('hex')
    const run = (uc, opts) => {
      const g = new Views(uc, binary, { oil, bundle: app.bundle, request: () => ({ error: -1009 }), ...opts })
      t.after(() => g.close())
      g.launch(app.bundle); g.advance()
      const boot = hash(g.tree)
      const btn = g.tree.flatMap(p => p.elements).find(e => e.kind === 'button' && e.action)
      assert.ok(btn, 'Expected + Add one button')
      g.activate(btn.action)
      const tap1 = hash(g.tree)
      g.activate(btn.action)
      const tap2 = hash(g.tree)
      return { boot, tap1, tap2, jitStats: g.jitStats }
    }
    const ref = run(ucPlain, { jit: false })
    const jit = run(ucJit, {})
    assert.equal(jit.boot, ref.boot)
    assert.equal(jit.tap1, ref.tap1)
    assert.equal(jit.tap2, ref.tap2)
    assert.equal(jit.jitStats.bailouts, 0, `Expected 0 JIT bailouts on Tally, got ${jit.jitStats.bailouts}`)
    assert.ok(jit.jitStats.jitInstructions > 1000)
  })

const demoPath = process.env.WEB_SIM_TEST_DEMO_IPA || (existsSync('.work/side-render/demo.ipa') ? '.work/side-render/demo.ipa' : '')
test('Real Cosmos demo.ipa full user journey achieves 100.000000% JIT coverage (jitBailouts === 0)',
  { skip: !demoPath, timeout: 120000 }, async t => {
    const { app, binary, resources } = await unpackIPA(await readFile(demoPath))
    const allNodes = tree => {
      const out = []
      const walk = n => {
        if (!n || typeof n !== 'object') return
        out.push(n)
        if (Array.isArray(n.elements)) n.elements.forEach(walk)
        if (Array.isArray(n.children)) n.children.forEach(walk)
      }
      tree.forEach(walk)
      return out
    }
    const findBtn = (tree, rx) => allNodes(tree).find(e => e.kind === 'button' && e.action && (
      rx.test(e.text || '') || rx.test(e.accessibility || '') || e.children?.some(c => rx.test(c.text || ''))
    ))

    const g = new Views(ucJit, binary, {
      oil,
      app,
      resources,
      bundle: app.bundle,
      display: metrics(byId.get('iphone-18-pro')),
      request: () => ({ error: -1009 }),
      permissions: { notifications: 'denied' },
    })
    t.after(() => g.close())

    // 1. Cold boot
    g.launch(app.bundle); g.advance()
    assert.equal(g.jitStats.bailouts, 0, 'Boot must have 0 bailouts')

    // 2. Try demo
    g.activate(findBtn(g.tree, /^try demo$/i).action)
    assert.equal(g.jitStats.bailouts, 0, 'Try demo must have 0 bailouts')

    // 3. Open session
    const rowOwners = new Set(g.tree.filter(p => p.type === 'SessionRow').map(p => p.owner))
    g.activate(allNodes(g.tree).find(e => e.action && rowOwners.has(e.action)).action)
    assert.equal(g.jitStats.bailouts, 0, 'Open session must have 0 bailouts')

    // 4. Open menu & close
    const chatPage = g.tree.find(p => p.type === 'ChatScreen')
    const menuBtn = chatPage?.elements.find(e => e.action && g.actions.get(e.action)?.menu)
    assert.ok(menuBtn)
    g.activate(menuBtn.action)
    g.closeMenu()
    assert.equal(g.jitStats.bailouts, 0, 'Menu must have 0 bailouts')

    // 5. Details sheet & tabs (Preview / Changes / Terminal)
    const infoBtn = allNodes(g.tree).find(e => e.action && e.children?.some(c => c.system === 'info.circle'))
    assert.ok(infoBtn)
    g.activate(infoBtn.action)
    for (const label of ['Preview', 'Changes', 'Terminal']) {
      const tb = g.tree.filter(p => p.type === 'DetailsTabBar').flatMap(p => p.elements).find(e => e.action && e.children?.some(c => c.text === label))
      assert.ok(tb, `Missing Details tab ${label}`)
      g.activate(tb.action)
    }
    g.back()
    assert.equal(g.jitStats.bailouts, 0, 'Details sheet must have 0 bailouts')

    // 6. Follow-up send
    const field = allNodes(g.tree).find(e => e.kind === 'field' && e.action)
    assert.ok(field)
    g.input(field.action, 'Zero-bailout JIT follow-up')
    const sendBtn = allNodes(g.tree).find(e => e.kind === 'button' && e.action && e.children?.some(c => c.system === 'arrow.up'))
    assert.ok(sendBtn)
    g.activate(sendBtn.action)
    assert.equal(g.jitStats.bailouts, 0, 'Follow-up send must have 0 bailouts')

    // 7. Dark / Light toggle
    for (const dark of [true, false]) {
      g.options.dark = dark
      g.begin(); g.refresh(); g.advance()
    }
    assert.equal(g.jitStats.bailouts, 0, 'Dark/Light toggle must have 0 bailouts')

    // 8. iPhone Duo Open / Cover fold
    for (const [id, open] of [['iphone-duo', true], ['iphone-duo', false], ['iphone-18-pro', false]]) {
      const display = metrics(byId.get(id), open)
      Object.assign(g.options, { display, tablet: display.pad })
      g.begin(); g.refresh(); g.advance()
    }

    assert.equal(g.jitStats.bailouts, 0, `Expected 0 JIT bailouts across full Cosmos journey, got ${g.jitStats.bailouts}`)
    assert.ok(g.jitStats.jitInstructions > 10_000_000, `Expected >10M JIT insns, got ${g.jitStats.jitInstructions}`)
    t.diagnostic(`Cosmos 100.000000% JIT: ${g.jitStats.jitInstructions.toLocaleString()} insns, ${g.jitStats.jitBlocks.toLocaleString()} blocks, ${g.jitStats.regionsCompiled} regions, 0 bailouts!`)
  })
