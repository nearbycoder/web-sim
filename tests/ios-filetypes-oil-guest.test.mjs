import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'
import {
  createUTTypeObject, resolveUTType, uttypeImport, uttypeMessage,
} from '../runtime/ios/uttype.mjs'
import {
  createItemProvider, createPhotosPickerItem, deliverPhotosSelection,
  photosUIImport, photosUIMessage, presentPhotosPicker,
} from '../runtime/ios/photosui.mjs'

// Keep call ordering observable, including when a delegate synchronously
// re-enters the shared Wasm module on behalf of a different guest.
function fixture() {
  let next = 1024
  const memory = new Map()
  const calls = []
  const overlay = { id: 40, kind: 'document' }
  const guest = Object.assign(Object.create({ get picker() { return overlay } }), {
    objects: new Map(), workQueue: [], registers: [], pickerSequence: overlay.id,
    object(name, value) {
      const ptr = next
      next += 64
      this.objects.set(ptr, { name, value })
      return ptr
    },
    objName(ptr) { return this.objects.get(ptr)?.name },
    ptr(ptr) { return memory.get(ptr) ?? 0 },
    put(ptr, ...words) { words.forEach((word, i) => memory.set(ptr + i * 8, word)) },
    x(i) { return Number(this.registers[i] ?? 0) },
    reg(i, value) {
      if (value === undefined) return BigInt.asUintN(64, BigInt(this.registers[i] ?? 0))
      this.registers[i] = value
    },
    ret(a, b) { this.registers[0] = a; this.registers[1] = b },
    double(i, value) { this.fraction = value },
    symbol() { return 999 },
    call(imp, regs) { calls.push({ imp, regs }); return [0n] },
  })
  const val = ptr => guest.objects.get(ptr)?.value
  const str = text => guest.object('NSString', text)
  const send = (obj, selector, ...args) => {
    guest.registers = [obj, 0, ...args]
    assert.ok(photosUIMessage(guest, obj, selector) || uttypeMessage(guest, obj, selector), selector)
    return guest.registers[0]
  }
  const block = () => {
    const ptr = guest.object('Block', {})
    guest.put(ptr + 16, 77)
    return ptr
  }
  const drain = () => { while (guest.workQueue.length) guest.workQueue.shift()() }
  return { guest, calls, overlay, val, str, send, block, drain }
}

test('a photo request retires once before a delegate re-enters either guest', () => {
  const { guest: g, send, val, overlay } = fixture()
  const { guest: other } = fixture()
  const picker = g.object('PHPickerViewController', null)
  const otherPicker = other.object('PHPickerViewController', null)
  const target = g.object('Delegate', {})
  g.put(target, 42)
  send(picker, 'setDelegate:', target)
  const first = presentPhotosPicker(g, picker)
  const secondGuest = presentPhotosPicker(other, otherPicker)
  assert.equal(first.id, overlay.id + 1)
  assert.equal(secondGuest.id, first.id)
  const forbidden = { get bytes() { assert.fail('read bytes without a current request') } }
  assert.equal(deliverPhotosSelection(g, first.id + 1, [forbidden]), false)
  assert.throws(() => deliverPhotosSelection(g, first.id, [forbidden, forbidden]), RangeError)
  assert.equal(g.picker, first)

  let count = 0
  g.method = (cls, selector) => {
    assert.equal(cls, 42)
    assert.equal(selector, 'picker:didFinishPicking:')
    return { imp: 33, sel: 44 }
  }
  g.call = (imp, regs) => {
    assert.equal(imp, 33)
    assert.equal(regs[2], picker)
    assert.equal(regs[21], 0)
    assert.equal(g.picker, overlay)
    assert.equal(g._activePhotosPicker, null)
    assert.equal(val(picker).activePickerId, 0)
    assert.equal(deliverPhotosSelection(g, first.id, [forbidden]), false)
    if (++count === 1) {
      const [result] = val(regs[3])
      const provider = val(send(result, 'itemProvider'))
      assert.equal(provider.representations[0].typeIdentifier, 'public.jpeg')
      assert.equal(deliverPhotosSelection(other, secondGuest.id, []), true)
      assert.equal(other.picker.kind, 'document')
      presentPhotosPicker(g, picker)
    } else assert.deepEqual(val(regs[3]), [])
    return [0n]
  }
  assert.equal(deliverPhotosSelection(g, first.id, [{ uti: { ext: 'JPG' }, bytes: [1, 2] }]), true)
  assert.equal(g.picker.id, first.id + 1)
  assert.equal(deliverPhotosSelection(g, first.id, [forbidden]), false)
  assert.equal(deliverPhotosSelection(g, g.picker.id, []), true)
  assert.equal(count, 2)
  assert.equal(g.picker, overlay)
  assert.equal(Object.hasOwn(g, 'picker'), false)
})

test('controller configuration copies picker values, signed options and unsigned masks', () => {
  const { guest: g, send, str, val, block, calls } = fixture()
  const config = send(g.object('PHPickerConfiguration', null), 'new')
  const input = [str('first'), 'second', 0, '', g.object('NSData', new Uint8Array(3))]
  send(config, 'setPreselectedAssetIdentifiers:', g.object('NSArray', input))
  input.length = 0
  send(config, 'setSelectionLimit:', -7n)
  send(config, 'setMode:', -5n)
  send(config, 'setDisabledCapabilities:', -1n)
  send(config, 'setEdgesWithoutContentMargins:', -1n)
  const picker = send(g.object('PHPickerViewController', null), 'initWithConfiguration:', config)
  const copy = send(picker, 'configuration')
  assert.notEqual(copy, config)
  val(config).preselectedAssetIdentifiers.push('source changed')
  assert.deepEqual(val(send(copy, 'preselectedAssetIdentifiers')).map(val), ['first', 'second'])
  assert.equal(send(copy, 'mode'), -5)
  assert.equal(send(copy, 'disabledCapabilities'), Number(0xffffffffffffffffn))
  assert.equal(send(copy, 'edgesWithoutContentMargins'), Number(0xffffffffffffffffn))
  const shown = presentPhotosPicker(g, picker)
  assert.equal(shown.limit, 0)
  send(config, 'setSelectionLimit:', 3)
  send(picker, 'updatePickerUsingConfiguration:', config)
  assert.equal(g.picker.limit, 0)
  const other = g.object('PHPickerViewController', null)
  send(other, 'dismissViewControllerAnimated:completion:', 0, block())
  assert.equal(calls.length, 1)
  assert.equal(g.picker, shown)
  send(picker, 'dismissViewControllerAnimated:completion:', 0, 0)
  assert.equal(deliverPhotosSelection(g, shown.id, []), false)
  assert.equal(presentPhotosPicker(g, picker).limit, 3)
})

test('provider completions snapshot data, retain items and defer object lookup', () => {
  const { guest: g, send, str, val, block, calls, drain } = fixture()
  const bytes = new TextEncoder().encode('old')
  const ref = createItemProvider(g, { typeIdentifier: 'public.text', bytes })
  bytes.fill(0)
  const type = str('public.text')
  const progress = send(ref, 'loadDataRepresentationForTypeIdentifier:completionHandler:', type, block())
  send(ref, 'loadItemForTypeIdentifier:options:completionHandler:', type, 0, block())
  send(ref, 'loadObjectOfClass:completionHandler:', g.object('NSMutableString', null), block())
  send(ref, 'loadObjectOfClass:completionHandler:', g.object('Unknown', null), block())
  send(ref, 'loadDataRepresentationForTypeIdentifier:completionHandler:', str('public.image'), block())
  assert.equal(calls.length, 0)
  assert.equal(g.workQueue.length, 5)
  assert.equal(send(progress, 'isFinished'), 1)
  send(progress, 'fractionCompleted')
  assert.equal(g.fraction, 1)
  send(progress, 'cancel')
  assert.equal(send(progress, 'isCancelled'), 1)
  val(ref).representations[0].bytes[0] = 88
  send(ref, 'initWithItem:typeIdentifier:', str('new'), type)
  drain()
  assert.deepEqual(calls.map(({ imp }) => imp), [77, 77, 77, 77, 77])
  const responses = calls.map(({ regs }) => val(regs[1]))
  assert.equal(new TextDecoder().decode(responses[0]), 'old')
  assert.equal(new TextDecoder().decode(responses[1]), 'Xld')
  assert.equal(responses[2], 'new')
  assert.deepEqual(calls.slice(0, 3).map(({ regs }) => regs[2]), [0, 0, 0])
  assert.deepEqual(val(calls[3].regs[2]), {
    domain: 'NSItemProviderErrorDomain', code: -1100, description: 'Unsupported object class: Unknown',
  })
  assert.deepEqual(val(calls[4].regs[2]), {
    domain: 'NSItemProviderErrorDomain', code: -1000, description: 'No representation conforming to public.image',
  })
})

test('Swift transfers preserve both words and clear stale results and errors', () => {
  const { guest: g, block, calls, drain, str, val } = fixture()
  const item = createPhotosPickerItem(g, { bytes: 'invalid image' })
  const [input, output] = [20_000, 21_000]
  g.put(input, item)
  const pair = [0xffeeddccbbaa9988n, 0x8877665544332211n]
  g.dataPair = () => pair
  for (const [base, suffix] of [
    ['_$s015_PhotosUI_SwiftB00A10PickerItemV', '04CoreG00G0RzlF'],
    ['_$s15_PhotosUI_SwiftUI16PhotosPickerItemV', '16CoreTransferable0G0RzlF'],
    ['_$s8PhotosUI0A10PickerItemV', '16CoreTransferable0G0RzlF'],
  ]) {
    const transfer = base + '16loadTransferable4typexSgxm_tYaK' + suffix
    g.registers = { 0: str('UIImage'), 8: output, 20: input }
    g.put(output, ...pair)
    assert.equal(photosUIImport(g, transfer), true)
    assert.equal(val(g.x(21)).code, -1000)
    assert.deepEqual([g.ptr(output), g.ptr(output + 8)], [0, 0])
    assert.deepEqual([g.reg(0), g.reg(1)], [0n, 0n])
    g.reg(0, str('Data'))
    assert.equal(photosUIImport(g, transfer), true)
    assert.equal(g.reg(21), 0n)
    assert.deepEqual([g.reg(0), g.reg(1)], pair)
    assert.deepEqual([g.ptr(output), g.ptr(output + 8)], pair)
    const completion = base + '16loadTransferable4type17completionHandlerSo10NSProgressCxm_ys6ResultOyxSgs5Error_pGct' + suffix
    g.registers = { 0: str('Data'), 1: block(), 20: 0 }
    assert.equal(photosUIImport(g, completion), true)
    drain()
    assert.equal(calls.at(-1).regs[1], 0)
    assert.equal(val(calls.at(-1).regs[2]).description, 'Missing PhotosPickerItem')
  }
})

test('UTType identities are guest-local and mutable tag specs cannot poison cached lookups', () => {
  const { guest: g, val, send } = fixture()
  const { guest: other } = fixture()
  const spec = { ext: 'txt', conformingTo: { identifier: 'public.text' } }
  const plain = resolveUTType(spec)
  assert.equal(plain.identifier, 'public.plain-text')
  spec.conformingTo.identifier = 'public.utf8-plain-text'
  assert.equal(resolveUTType(spec).identifier, 'public.utf8-plain-text')
  spec.ext = 'png'
  assert.ok(resolveUTType(spec).isDynamic)
  const ptr = createUTTypeObject(g, plain)
  const otherPtr = createUTTypeObject(other, plain)
  g.objects.delete(ptr)
  const replacement = createUTTypeObject(g, plain)
  assert.notEqual(replacement, ptr)
  assert.equal(createUTTypeObject(other, plain), otherPtr)
  const tags = val(send(replacement, 'tags'))
  tags['public.filename-extension'].push('mutated')
  assert.deepEqual(val(send(replacement, 'tags'))['public.filename-extension'], ['txt', 'text'])
  const indirect = 21_000
  g.put(indirect, replacement)
  g.registers = { 0: indirect, 8: 22_000 }
  assert.equal(uttypeImport(g, '_$s22UniformTypeIdentifiers6UTTypeV36_unconditionallyBridgeFromObjectiveCyACSoABCSgFZ'), true)
  assert.equal(g.ptr(22_000), replacement)
  assert.equal(uttypeMessage(g, replacement, 'unknownMethod:'), false)
  assert.equal(uttypeImport(g, '_UTTypeNotARegisteredName'), false)
})

test('an active ARM64 picker preserves its controller, configuration and filter during collection', async t => {
  const uc = await MUnicorn()
  const oil = await loadOil(await readFile('public/ios.wasm'))
  const deny = () => assert.fail('unexpected host activity')
  const g = new Views(uc, arm64Fixture(put => put(0x200, 0xd65f03c0)), {
    oil, online: false, nwTransport: deny, request: deny, openURL: deny, authenticate: deny, permission: deny,
  })
  t.after(() => g.close())
  const message = g.symbol('_objc_msgSend')
  const cls = name => g.symbol('_OBJC_CLASS_$_' + name)
  const send = (obj, name, ...args) => Number(g.call(message, [obj, g.cstring(name), ...args])[0])
  const filter = send(cls('PHPickerFilter'), 'videosFilter')
  const config = send(cls('PHPickerConfiguration'), 'new')
  send(config, 'setFilter:', filter)
  send(config, 'setSelectionLimit:', 2)
  const controller = send(send(cls('PHPickerViewController'), 'alloc'), 'initWithConfiguration:', config)
  send(controller, 'presentPicker')
  const shown = g.picker
  assert.deepEqual(shown.accept, ['video/*'])
  assert.equal(shown.limit, 2)
  g.reg(0, 0)
  assert.equal(g.collectHeap(true), true)
  assert.equal(g.picker, shown)
  const retained = send(controller, 'configuration')
  assert.equal(send(retained, 'filter'), filter)
  assert.equal(g.objects.get(filter).value.kind, 'videos')
  assert.equal(send(retained, 'selectionLimit'), 2)
  assert.equal(g.pickerResult(shown.id, []), true)
  assert.equal(g.pickerResult(shown.id, []), false)
  assert.equal(g.picker, undefined)
})
