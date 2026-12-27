import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import makePickersCore from '../runtime/wasm/ios-pickers-core.mjs'
import { Pickers } from '../runtime/ios/pickers.mjs'
import {
  deliverPhotosSelection,
  filterToAccept,
  pickerAcceptMatches,
  pickerClassKind,
} from '../runtime/ios/photosui.mjs'

const core = makePickersCore({})

function u32(buf, at, value) {
  buf[at] = value & 255
  buf[at + 1] = (value >>> 8) & 255
  buf[at + 2] = (value >>> 16) & 255
  buf[at + 3] = (value >>> 24) & 255
}

function leaf(buf, at, op, text) {
  buf[at] = op
  u32(buf, at + 1, text.length)
  for (let i = 0; i < text.length; i++) buf[at + 5 + i] = text.charCodeAt(i)
  return at + 5 + text.length
}

test('ios-pickers-core is a standalone zero-unsafe, zero-import Blood Wasm package', () => {
  const source = readFileSync('blood/ios-pickers-core/src/lib.blood', 'utf8')
  const tests = readFileSync('blood/ios-pickers-core/src/lib_tests.blood', 'utf8')
  const manifest = readFileSync('blood/ios-pickers-core/package.blood', 'utf8')
  const abi = JSON.parse(readFileSync('blood/ios-pickers-core/abi.json', 'utf8'))
  const generated = readFileSync('runtime/wasm/ios-pickers-core.mjs', 'utf8')
  assert.equal(abi.name, 'ios-pickers-core')
  assert.equal(abi.imports.length, 0)
  assert.equal(abi.ws.kind, 'bytes')
  assert.equal(abi.ws.count, 65536)
  assert.ok(!/std\.Unsafe|\bextern\b/.test(source))
  assert.ok(!/\blet\s+mut\b/.test(source))
  assert.ok(!/^\s*static\b/m.test(source))
  assert.ok(!/ld_flags/.test(manifest))
  assert.ok(tests.includes('test "filter graph resolution'))
  assert.match(generated, /"imports":\[\]/)
  assert.equal(core.blood, true)
  assert.ok(core.bytes instanceof Uint8Array)
  assert.equal(core.bytes.length, 65536)
  for (const spec of abi.exports) assert.equal(typeof core[spec.name], 'function', spec.name)
})

test('Blood filter resolution matches PHPicker combinators and error cases', () => {
  let spec = new Uint8Array(256)
  u32(spec, 0, 1)
  let end = leaf(spec, 4, 2, 'images')
  assert.equal(core.filter_resolve(spec.slice(0, end)), 'image/*')

  // any(.raw, videos)
  spec = new Uint8Array(256)
  u32(spec, 0, 3)
  spec[4] = 3
  u32(spec, 5, 2)
  u32(spec, 9, 1)
  u32(spec, 13, 2)
  end = leaf(spec, 17, 1, '.raw')
  end = leaf(spec, end, 2, 'videos')
  assert.equal(core.filter_resolve(spec.slice(0, end)), '.raw\0video/*')

  // all(images, videos) falls back to image/*
  spec = new Uint8Array(256)
  u32(spec, 0, 3)
  spec[4] = 4
  u32(spec, 5, 2)
  u32(spec, 9, 1)
  u32(spec, 13, 2)
  end = leaf(spec, 17, 2, 'images')
  end = leaf(spec, end, 2, 'videos')
  assert.equal(core.filter_resolve(spec.slice(0, end)), 'image/*')

  // not(videos), not(livePhotos) and not(not(any(.raw, videos)))
  spec = new Uint8Array(256)
  u32(spec, 0, 2)
  spec[4] = 5
  u32(spec, 5, 1)
  end = leaf(spec, 9, 2, 'videos')
  assert.equal(core.filter_resolve(spec.slice(0, end)), 'image/*')

  spec = new Uint8Array(256)
  u32(spec, 0, 2)
  spec[4] = 5
  u32(spec, 5, 1)
  end = leaf(spec, 9, 2, 'livePhotos')
  assert.equal(core.filter_resolve(spec.slice(0, end)), 'image/*\0video/*')

  spec = new Uint8Array(256)
  u32(spec, 0, 5)
  spec[4] = 5
  u32(spec, 5, 1)
  spec[9] = 5
  u32(spec, 10, 2)
  spec[14] = 3
  u32(spec, 15, 2)
  u32(spec, 19, 3)
  u32(spec, 23, 4)
  end = leaf(spec, 27, 1, '.raw')
  end = leaf(spec, end, 2, 'videos')
  assert.equal(core.filter_resolve(spec.slice(0, end)), '.raw\0video/*')

  // Empty groups, defaults, unknown kinds and shared nodes.
  spec = new Uint8Array(64)
  u32(spec, 0, 1)
  spec[4] = 6
  assert.equal(core.filter_resolve(spec.slice(0, 5)), 'image/*\0video/*')
  spec = new Uint8Array(64)
  u32(spec, 0, 2)
  spec[4] = 3
  u32(spec, 5, 2)
  u32(spec, 9, 1)
  u32(spec, 13, 1)
  end = leaf(spec, 17, 2, 'images')
  assert.equal(core.filter_resolve(spec.slice(0, end)), 'image/*')
  spec = new Uint8Array(64)
  u32(spec, 0, 2)
  spec[4] = 3
  u32(spec, 5, 0)
  end = leaf(spec, 9, 2, 'unknownFilter')
  assert.equal(core.filter_resolve(spec.slice(0, end)), 'image/*\0video/*')

  // Cycle and malformed node tables return a leading 0x01 error byte.
  spec = new Uint8Array(64)
  u32(spec, 0, 2)
  spec[4] = 3
  u32(spec, 5, 1)
  u32(spec, 9, 1)
  spec[13] = 3
  u32(spec, 14, 1)
  u32(spec, 18, 0)
  assert.equal(core.filter_resolve(spec.slice(0, 22)), '\x01cycle')
  assert.equal(core.filter_resolve(new Uint8Array(0)), '\x01error')
})

test('selection limits, representation modes, thumbnails and picker classes', () => {
  assert.equal(core.selection_limit(-7n), 0)
  assert.equal(core.selection_limit(0n), 0)
  assert.equal(core.selection_limit(5n), 5)
  assert.equal(core.selection_multiple(0n), true)
  assert.equal(core.selection_multiple(1n), false)
  assert.equal(core.selection_multiple(2n), true)
  assert.equal(core.selection_within_limit(0n, 1n), true)
  assert.equal(core.selection_within_limit(2n, 1n), false)
  assert.equal(core.selection_within_limit(40n, 0n), true)
  assert.equal(core.picker_count_ok(32n, 32n), true)
  assert.equal(core.picker_count_ok(33n, 0n), false)
  assert.equal(core.picker_count_ok(3n, 2n), false)
  assert.equal(core.selection_bytes_ok(8388607n, 1n), true)
  assert.equal(core.selection_bytes_ok(8388608n, 1n), false)
  assert.equal(core.selection_valid(2n, 2n, 100n), true)
  assert.equal(core.selection_valid(2n, 2n, 8388609n), false)
  assert.equal(core.picker_limit(true, 0n, 5n), 5)
  assert.equal(core.picker_limit(true, 0n, 0n), 32)
  assert.equal(core.picker_limit(true, 0n, 99n), 32)
  assert.equal(core.picker_limit(true, 1n, 5n), 32)
  assert.equal(core.picker_limit(false, 0n, 5n), 1)
  assert.equal(core.representation_mode(-2n), 0)
  assert.equal(core.representation_mode(1n), 1)
  assert.equal(core.representation_mode(9n), 2)
  assert.equal(core.thumbnail_target(64n, 64n, 192n), 96)
  assert.equal(core.thumbnail_target(200n, 100n, 192n), 192)
  assert.equal(core.thumbnail_target(200n, 100n, 48n), 48)

  assert.equal(core.picker_class_kind('UIDocumentPickerViewController'), 1)
  assert.equal(core.picker_class_kind('UIColorPickerViewController'), 2)
  assert.equal(core.picker_class_kind('UIDatePicker'), 3)
  assert.equal(core.picker_class_kind('PHPickerViewController'), 4)
  assert.equal(core.picker_class_kind('PhotosPickerItem'), 4)
  assert.equal(core.picker_class_kind('NSView'), 0)
  assert.equal(core.default_accept(1n), '*/*')
  assert.equal(core.default_accept(4n), 'image/*\0video/*')
  assert.equal(core.default_accept(3n), '')

  assert.equal(core.file_extension(' PNG '), true)
  assert.equal(core.file_extension('..JPG'), true)
  assert.equal(core.file_extension('tar.gz'), false)
  assert.equal(core.file_extension('a/b'), false)
  assert.equal(core.file_name('note.txt', 8n), true)
  assert.equal(core.file_name('..', 2n), false)
  assert.equal(core.file_name('a/b', 3n), false)
  assert.equal(core.file_name('', 0n), false)
  assert.equal(core.basename('C:\\fake\\drawing.final.jpg'), 'drawing.final.jpg')
  assert.equal(core.basename('dir.png/'), '')
  assert.equal(core.suggested_name('vacation.png'), 'vacation')
  assert.equal(core.suggested_name('C:\\fake\\drawing.final.jpg'), 'drawing.final')
  assert.equal(core.suggested_name('dir.with.dot/note.TXT'), 'note')
  assert.equal(core.suggested_name('.hidden'), '.hidden')
  assert.equal(core.suggested_name('no-suffix.'), 'no-suffix')
  assert.equal(core.suggested_name('contract'), 'contract')
  assert.equal(core.suggested_name('dir.png/'), '')
})

test('UTType, MIME and extension matching plus inference and representation plans', () => {
  assert.equal(core.normalize_extension(' ..TXT '), 'txt')
  assert.equal(core.normalize_mime(' IMAGE/PNG ; charset=utf-8'), 'image/png')
  assert.equal(core.normalize_uti(' Public.PNG '), 'public.png')
  assert.equal(core.extension_uti('JPG'), 'public.jpeg')
  assert.equal(core.extension_uti('.md'), 'net.daringfireball.markdown')
  assert.equal(core.extension_mime('jpeg'), 'image/jpeg')
  assert.equal(core.extension_preferred('.jpeg'), 'jpg')
  assert.equal(core.extension_preferred('markdown'), 'md')
  assert.equal(core.extension_preferred('htm'), 'html')
  assert.equal(core.extension_uti('unknown-ext'), '')
  assert.equal(core.uti_mime('public.png'), 'image/png')
  assert.equal(core.uti_extension('public.jpeg'), 'jpg')
  assert.equal(core.uti_mime('public.folder'), '')
  assert.equal(core.mime_uti('image/jpeg'), 'public.jpeg')
  assert.equal(core.mime_uti('text/plain; charset=utf-8'), 'public.plain-text')
  assert.equal(core.mime_uti('application/x-proprietary'), '')

  assert.equal(core.uti_conforms('public.png', 'public.png'), true)
  assert.equal(core.uti_conforms('public.png', 'public.image'), true)
  assert.equal(core.uti_conforms('public.png', 'public.data'), true)
  assert.equal(core.uti_conforms('public.png', 'public.content'), true)
  assert.equal(core.uti_conforms('public.png', 'public.item'), true)
  assert.equal(core.uti_conforms('public.png', 'public.text'), false)
  assert.equal(core.uti_conforms('public.svg-image', 'public.image'), true)
  assert.equal(core.uti_conforms('public.svg-image', 'public.xml'), true)
  assert.equal(core.uti_conforms('public.svg-image', 'public.text'), true)
  assert.equal(core.uti_conforms('public.folder', 'public.directory'), true)
  assert.equal(core.uti_conforms('public.folder', 'public.data'), false)
  assert.equal(core.uti_conforms('public.file-url', 'public.url'), true)
  assert.equal(core.uti_conforms('public.swift-source', 'public.source-code'), true)
  assert.equal(core.uti_conforms('public.swift-source', 'public.plain-text'), true)
  assert.equal(core.uti_conforms('public.comma-separated-values-text', 'public.text'), true)
  assert.equal(core.uti_conforms('com.adobe.pdf', 'public.composite-content'), true)
  assert.equal(core.uti_conforms('public.heic', 'public.image'), true)
  assert.equal(core.uti_conforms('public.mp3', 'public.audio'), true)
  assert.equal(core.uti_conforms('public.mpeg-4', 'public.movie'), true)
  assert.equal(core.uti_conforms('com.pixar.universal-scene-description-mobile', 'public.3d-content'), true)
  assert.equal(core.uti_conforms(' org.unknown ', 'org.unknown'), true)
  assert.equal(core.uti_conforms('org.unknown', 'public.data'), false)
  assert.equal(core.uti_conforms('public.png', ''), false)

  assert.equal(core.mime_filter_match('image/png', 'image/*'), true)
  assert.equal(core.mime_filter_match('image/png', 'IMAGE/PNG'), true)
  assert.equal(core.mime_filter_match('image/png', 'image/jpeg'), false)
  assert.equal(core.mime_filter_match('text/plain', 'text/*'), true)
  assert.equal(core.mime_filter_match('image/png', '*/*'), true)
  assert.equal(core.accept_matches('public.png', 'image/png', 'image/*'), true)
  assert.equal(core.accept_matches('public.png', 'image/png', 'image/jpeg'), false)
  assert.equal(core.accept_matches('public.png', 'image/png', '.png'), true)
  assert.equal(core.accept_matches('public.data', '', '.raw'), true)

  assert.equal(core.sniff_uti(Uint8Array.of(0x89, 0x50, 0x4e, 0x47)), 'public.png')
  assert.equal(core.sniff_uti(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0)), 'public.jpeg')
  assert.equal(core.sniff_uti(new TextEncoder().encode('GIF89a')), 'com.compuserve.gif')
  assert.equal(core.sniff_uti(new TextEncoder().encode('RIFF0000WEBP')), 'org.webmproject.webp')
  assert.equal(core.sniff_uti(new TextEncoder().encode('%PDF')), 'com.adobe.pdf')
  assert.equal(core.sniff_uti(Uint8Array.of(0, 0x47, 0x49, 0x46, 0x38)), '')
  assert.equal(core.sniff_uti(Uint8Array.of(0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63)), 'public.heic')

  assert.equal(core.infer_uti('public.movie', 'image/png', 'x.png', Uint8Array.of(0x89, 0x50, 0x4e, 0x47)), 'public.movie')
  assert.equal(core.infer_uti('com.acme.thing', 'image/png', 'x.png', Uint8Array.of(0x89, 0x50, 0x4e, 0x47)), 'com.acme.thing')
  assert.equal(core.infer_uti('', 'image/jpeg', 'x.png', Uint8Array.of(0x89, 0x50, 0x4e, 0x47)), 'public.jpeg')
  assert.equal(core.infer_uti('', '', 'drawing.jpg', new Uint8Array(0)), 'public.jpeg')
  assert.equal(core.infer_uti('', '', 'clip.png', Uint8Array.of(0xff, 0xd8, 0xff, 0xe0)), 'public.png')
  assert.equal(core.infer_uti('', '', 'clip.unknown', Uint8Array.of(0xff, 0xd8, 0xff, 0xe0)), 'public.jpeg')
  assert.equal(core.infer_uti('', '', '.hidden', new Uint8Array(0)), 'public.data')

  assert.equal(core.provider_mime('UIImage'), 'image/png')
  assert.equal(core.provider_mime('NSString'), 'text/plain')
  assert.equal(core.provider_mime('NSData'), '')
  assert.equal(core.transfer_kind('UIImage', '', '', false), 'uiimage')
  assert.equal(core.transfer_kind('NSData', '', '', false), 'nsdata')
  assert.equal(core.transfer_kind('String', '', '', false), 'swift_string')
  assert.equal(core.transfer_kind('Data', '', '', false), 'swift_data')
  assert.equal(core.transfer_kind('Data', '', '', true), 'nsdata')
  assert.equal(core.transfer_kind('String', '', '', true), 'nsstring')
  assert.equal(core.transfer_kind('', 'UIImage', '', false), 'uiimage')
  assert.equal(core.transfer_kind('', 'NSMutableString', '', false), 'nsstring')
  assert.equal(core.transfer_kind('', '', 'Swift.Array<NSString>', false), 'nsstring')
  assert.equal(core.transfer_kind('', '', 'SS', false), 'swift_string')
  assert.equal(core.transfer_kind('', '', '<UIImage>', false), 'uiimage')
  assert.equal(core.transfer_kind('', '', '', false), '')

  assert.equal(core.representation_plan('public.png', 'public.png'), 1)
  assert.equal(core.representation_plan('public.png', 'public.image'), 2)
  assert.equal(core.representation_plan('public.image', 'public.png'), 3)
  assert.equal(core.representation_plan('public.image', 'public.jpeg'), 4)
  assert.equal(core.representation_plan('public.movie', 'public.image'), 0)
  assert.equal(core.representation_plan('', 'public.png'), 0)
  assert.equal(core.representation_plan('public.png', ''), 1)
  assert.equal(core.representation_index('public.movie\npublic.image\npublic.png\n', 'public.image'), 1)
  assert.equal(core.representation_index('public.movie\npublic.image\npublic.png\n', 'public.png'), 2)
  assert.equal(core.representation_index('public.image\npublic.png', 'public.png'), 1)
  assert.equal(core.representation_index('public.image', 'public.jpeg'), 0)
  assert.equal(core.representation_index('public.movie', 'public.text'), -1)
  assert.equal(core.representation_index('', 'public.png'), -1)
})

test('runtime picker adapters route filters, limits and thumbnails through Blood', () => {
  const images = { kind: 'images' }
  const video = { kind: 'slomoVideos' }
  const shots = { kind: 'screenshots' }
  const negate = subfilter => ({ kind: 'not', subfilter })
  const any = (...subfilters) => ({ kind: 'any', subfilters })
  const all = (...subfilters) => ({ kind: 'all', subfilters })
  const mixed = any(video, '.raw', images, video, '.raw')
  assert.deepEqual(filterToAccept(mixed), ['video/*', '.raw', 'image/*'])
  assert.deepEqual(filterToAccept(all(mixed, any('.raw', video))), ['video/*', '.raw'])
  assert.deepEqual(filterToAccept(negate(shots)), ['image/*', 'video/*'])
  assert.deepEqual(filterToAccept(negate(any({ kind: 'livePhotos' }, '.raw'))), ['video/*'])
  assert.deepEqual(filterToAccept(null), ['image/*', 'video/*'])
  const mutable = filterToAccept(images)
  mutable.push('other')
  assert.deepEqual(filterToAccept(images), ['image/*'])

  let node = { kind: 'videos' }
  for (let i = 0; i < 4096; i++) node = { kind: 'not', subfilter: node }
  const group = { kind: 'any', subfilters: [node, node] }
  assert.deepEqual(filterToAccept(group), ['video/*'])
  group.subfilters.push(group)
  assert.throws(() => filterToAccept(group), RangeError)
  group.subfilters.pop()
  assert.deepEqual(filterToAccept(group), ['video/*'])

  assert.equal(pickerAcceptMatches('public.png', 'image/png', 'image/*'), true)
  assert.equal(pickerAcceptMatches('public.png', 'image/png', 'video/*'), false)
  assert.equal(pickerClassKind('UIDocumentPickerViewController'), 1)
  assert.equal(pickerClassKind('UIDatePicker'), 3)

  // The photo delivery limit is rejected by the Blood engine before touching
  // the selected entries.
  const forbidden = { get bytes() { assert.fail('selection entries were read'); } }
  const activeGuest = { _activePhotosPicker: { id: 7, descriptor: { limit: 1 } } }
  assert.throws(() => deliverPhotosSelection(activeGuest, 7, [forbidden, forbidden]), /exceeds limit/)
  assert.equal(deliverPhotosSelection(activeGuest, 8, [forbidden, forbidden]), false)

  // File-picker count validation runs in Blood before Views receives the list.
  const picker = {
    activePicker: { id: 5, kind: 'file', limit: 1 },
    bumpMutation: () => assert.fail('mutation bumped for invalid selection'),
  }
  assert.throws(() => Pickers.prototype.pickerResult.call(picker, 5, [{}, {}]), /Invalid picker selection count/)

  const imageObject = { name: 'UIImage', value: { width: 64, height: 64, thumbnail: 'data:image/png;base64,fixture' } }
  const thumbnailPicker = Object.create(Pickers.prototype)
  thumbnailPicker.objects = new Map([[9, imageObject]])
  assert.equal(thumbnailPicker.pickerThumbnail(9, 192), 'data:image/png;base64,fixture')
})
