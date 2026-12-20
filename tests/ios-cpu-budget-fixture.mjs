// Invoke from the CPU test under a process timeout. A synchronous ARM64
// branch to itself cannot be interrupted by a Node test timer.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { loadUnicorn } from '../runtime/ios/unicorn.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const oil = await loadOil(await readFile('public/ios.wasm'))
const plain = await MUnicorn()
const shared = await loadUnicorn(MUnicorn)
// B . / MOV X0,#42 / RET
const image = arm64Fixture(words => words(0x200, 0x14000000, 0xd2800540, 0xd65f03c0))
for (const mode of ['plain', 'disabled', 'cold', 'changed', 'traced', 'compiled']) {
  const guest = new Views(mode === 'plain' ? plain : shared, image, {
    oil, budget: 32, jit: mode !== 'disabled', jitThreshold: mode === 'cold' ? 3 : 1,
  })
  try {
    const { entry } = guest.image
    if (mode === 'changed') guest.options.jitThreshold = 3
    if (mode === 'traced') guest.options.block = () => {}
    guest.begin()
    const start = guest.instructions
    assert.throws(() => guest.call(entry), /execution budget reached at 0x100000200/, mode)
    assert.equal(guest.instructions - start, 33, mode)
    assert.equal(guest.exhausted, true, mode)
    assert.equal(guest.depth, 0, mode)
    guest.begin()
    assert.equal(guest.call(entry + 4)[0], 42n, mode)
    assert.equal(guest.exhausted, false, mode)
  } finally { guest.close() }
}
