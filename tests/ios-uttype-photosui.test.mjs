import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Foundation } from '../runtime/ios/foundation.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { renderPNG } from '../runtime/ios/graphics.mjs'
import { imageFromData } from '../runtime/ios/image-codecs.mjs'
import {
  UTTYPE_CATALOG,
  UT_TAG_CLASS_FILENAME_EXTENSION,
  UT_TAG_CLASS_MIME_TYPE,
  resolveUTType,
  uttypeConforms,
  uttypeHostNames,
} from '../runtime/ios/uttype.mjs'
import {
  createPhotosPickerItem,
  deliverPhotosSelection,
  filterToAccept,
  photosUIHostNames,
  presentPhotosPicker,
} from '../runtime/ios/photosui.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await MUnicorn()
const oil = await loadOil(await readFile('public/ios.wasm'))

const samplePNG = renderPNG({ x: 0, y: 0, width: 6, height: 4 }, [
  { rect: [0, 0, 6, 4], color: [32, 128, 240, 1] },
])

function fixture(t, GuestClass = Foundation) {
  const events = []
  const image = arm64Fixture(put => {
    // 0x200: ObjC block trampoline — records [count, x1, x2] into buf at [x0, #32]
    put(0x200,
      0xf9401009, // ldr x9, [x0, #32]
      0xf940012a, // ldr x10, [x9]
      0x9100054a, // add x10, x10, #1
      0xf900012a, // str x10, [x9]
      0xf9000521, // str x1, [x9, #8]
      0xf9000922, // str x2, [x9, #16]
      0xd65f03c0, // ret
    )
    // 0x240: ObjC delegate trampoline — records [count, x1(sel), x2(arg0), x3(arg1)] into buf at [x0, #16]
    put(0x240,
      0xf9400809, // ldr x9, [x0, #16]
      0xf940012a, // ldr x10, [x9]
      0x9100054a, // add x10, x10, #1
      0xf900012a, // str x10, [x9]
      0xf9000521, // str x1, [x9, #8]
      0xf9000922, // str x2, [x9, #16]
      0xf9000d23, // str x3, [x9, #24]
      0xd65f03c0, // ret
    )
  })
  const guest = new GuestClass(uc, image, {
    oil,
    event: e => events.push(e),
  })
  t.after(() => guest.close())

  const cls = name => guest.symbol('_OBJC_CLASS_$_' + name)
  const str = s => guest.object('NSString', s)
  const val = ptr => guest.objects.get(ptr)?.value
  const msg = guest.symbol('_objc_msgSend')

  const send = (obj, selector, ...args) => {
    const regs = { 0: obj, 1: guest.cstring(selector) }
    args.forEach((v, i) => { regs[i + 2] = v })
    return Number(guest.call(msg, regs)[0])
  }

  const callSym = (symName, regs = {}) => guest.call(guest.symbol(symName), regs)

  const makeBlock = (stack = false) => {
    const buf = guest.alloc(32)
    guest.put(buf, 0, 0, 0)
    const block = guest.alloc(40)
    const desc = guest.alloc(16)
    guest.put(desc, 0, 40)
    const isa = guest.symbol(stack ? '__NSConcreteStackBlock' : '__NSConcreteGlobalBlock')
    guest.put(block, isa, 0, guest.image.base + 0x200, desc, buf)
    return {
      block,
      buf,
      count: () => Number(guest.word(buf)),
      arg1: () => guest.ptr(buf + 8),
      arg2: () => guest.ptr(buf + 16),
      wipe: () => guest.put(block, 0, 0, 0, 0, 0),
    }
  }

  const makeDelegate = selectorNames => {
    const clsAddr = guest.alloc(48)
    const ro = guest.alloc(48)
    const list = guest.alloc(8 + selectorNames.length * 24)
    guest.put(clsAddr + 32, ro)
    guest.put(ro + 32, list)
    guest.put32(list, 24)
    guest.put32(list + 4, selectorNames.length)
    const imp = guest.image.base + 0x240
    for (let i = 0; i < selectorNames.length; i++) {
      const sel = guest.cstring(selectorNames[i])
      guest.put(list + 8 + i * 24, sel, 0, imp)
    }
    const target = guest.object('TestPhotosDelegate', {}, clsAddr)
    const buf = guest.alloc(32)
    guest.put(buf, 0, 0, 0, 0)
    guest.put(target + 16, buf)
    return {
      target,
      count: () => Number(guest.word(buf)),
      lastSel: () => {
        const p = guest.ptr(buf + 8)
        return p ? guest.string(p) : ''
      },
      lastArg0: () => guest.ptr(buf + 16),
      lastArg1: () => guest.ptr(buf + 24),
    }
  }

  const drainWork = () => {
    let steps = 0
    while (guest.workQueue.length && steps++ < 100) {
      const job = guest.workQueue.shift()
      if (typeof job === 'function') job()
    }
  }

  return { guest, events, cls, str, val, send, callSym, makeBlock, makeDelegate, drainWork }
}

// ============================================================================
// 1. UniformTypeIdentifiers Catalog, Conformance DAG & Dynamic UTIs
// ============================================================================

test('UTTYPE_CATALOG covers all standard Apple UTIs and conformance DAG', () => {
  const required = [
    'public.item', 'public.content', 'public.data', 'public.composite-content',
    'public.text', 'public.plain-text', 'public.utf8-plain-text', 'public.rtf',
    'public.html', 'public.xml', 'public.json', 'public.yaml',
    'public.source-code', 'public.swift-source',
    'public.image', 'public.png', 'public.jpeg', 'com.compuserve.gif',
    'org.webmproject.webp', 'public.heic', 'public.svg-image', 'public.tiff',
    'com.microsoft.bmp', 'com.adobe.pdf',
    'public.audio', 'public.mp3', 'public.mpeg-4-audio',
    'com.microsoft.waveform-audio', 'public.aiff-audio',
    'public.audiovisual-content', 'public.movie', 'public.mpeg-4',
    'com.apple.quicktime-movie',
    'public.archive', 'public.zip-archive', 'org.gnu.gnu-zip-archive',
    'public.folder', 'public.directory', 'public.url', 'public.file-url',
    'public.vcard', 'public.calendar-event', 'public.spreadsheet',
    'public.presentation', 'public.database', 'public.font', 'public.3d-content',
    'com.pixar.universal-scene-description-mobile',
    'public.comma-separated-values-text', 'net.daringfireball.markdown',
  ]
  for (const id of required) {
    assert.ok(UTTYPE_CATALOG[id], `Missing catalog entry for ${id}`)
    assert.equal(UTTYPE_CATALOG[id].identifier, id)
    assert.equal(UTTYPE_CATALOG[id].isDeclared, true)
    assert.equal(UTTYPE_CATALOG[id].isDynamic, false)
  }

  // Conformance DAG chains
  assert.equal(uttypeConforms('public.png', 'public.png'), true)
  assert.equal(uttypeConforms('public.png', 'public.image'), true)
  assert.equal(uttypeConforms('public.png', 'public.data'), true)
  assert.equal(uttypeConforms('public.png', 'public.item'), true)
  assert.equal(uttypeConforms('public.png', 'public.content'), true)
  assert.equal(uttypeConforms('public.png', 'public.text'), false)
  assert.equal(uttypeConforms('public.image', 'public.png'), false)

  // Multiple inheritance (SVG is both image and XML/text)
  assert.equal(uttypeConforms('public.svg-image', 'public.image'), true)
  assert.equal(uttypeConforms('public.svg-image', 'public.xml'), true)
  assert.equal(uttypeConforms('public.svg-image', 'public.text'), true)

  // Audio / Video / Archive / Text / Folder / 3D / Markdown / CSV
  assert.equal(uttypeConforms('public.heic', 'public.image'), true)
  assert.equal(uttypeConforms('public.mp3', 'public.audio'), true)
  assert.equal(uttypeConforms('public.mp3', 'public.audiovisual-content'), true)
  assert.equal(uttypeConforms('public.mp3', 'public.data'), true)
  assert.equal(uttypeConforms('public.mpeg-4', 'public.movie'), true)
  assert.equal(uttypeConforms('com.apple.quicktime-movie', 'public.audiovisual-content'), true)
  assert.equal(uttypeConforms('public.zip-archive', 'public.archive'), true)
  assert.equal(uttypeConforms('public.zip-archive', 'public.data'), true)
  assert.equal(uttypeConforms('public.folder', 'public.directory'), true)
  assert.equal(uttypeConforms('public.folder', 'public.item'), true)
  assert.equal(uttypeConforms('public.folder', 'public.data'), false)
  assert.equal(uttypeConforms('public.file-url', 'public.url'), true)
  assert.equal(uttypeConforms('public.swift-source', 'public.source-code'), true)
  assert.equal(uttypeConforms('public.swift-source', 'public.plain-text'), true)
  assert.equal(uttypeConforms('public.comma-separated-values-text', 'public.text'), true)
  assert.equal(uttypeConforms('net.daringfireball.markdown', 'public.plain-text'), true)
  assert.equal(uttypeConforms('com.adobe.pdf', 'public.composite-content'), true)
  assert.equal(uttypeConforms('com.adobe.pdf', 'public.data'), true)
  assert.equal(uttypeConforms('com.pixar.universal-scene-description-mobile', 'public.3d-content'), true)
})

test('resolveUTType handles extension/MIME lookup and dynamic UTI synthesis', () => {
  assert.equal(resolveUTType({ filenameExtension: 'PNG' }).identifier, 'public.png')
  assert.equal(resolveUTType({ filenameExtension: '.jpg' }).identifier, 'public.jpeg')
  assert.equal(resolveUTType({ filenameExtension: 'usdz' }).identifier, 'com.pixar.universal-scene-description-mobile')
  assert.equal(resolveUTType({ filenameExtension: 'csv' }).identifier, 'public.comma-separated-values-text')
  assert.equal(resolveUTType({ filenameExtension: 'md' }).identifier, 'net.daringfireball.markdown')
  assert.equal(resolveUTType({ mimeType: 'image/webp' }).identifier, 'org.webmproject.webp')
  assert.equal(resolveUTType({ mimeType: 'application/json; charset=utf-8' }).identifier, 'public.json')
  assert.equal(resolveUTType({ mimeType: 'audio/mpeg' }).identifier, 'public.mp3')
  assert.equal(resolveUTType({ mimeType: 'video/quicktime' }).identifier, 'com.apple.quicktime-movie')
  assert.equal(resolveUTType('com.nonexistent.undeclared'), null)

  // Dynamic UTI synthesis for unknown extension & unknown MIME type
  const dynExt = resolveUTType({ filenameExtension: 'mywidget' })
  assert.ok(dynExt.identifier.startsWith('dyn.'))
  assert.equal(dynExt.isDynamic, true)
  assert.equal(dynExt.isDeclared, false)
  assert.equal(dynExt.isPublic, false)
  assert.equal(dynExt.preferredFilenameExtension, 'mywidget')
  assert.equal(uttypeConforms(dynExt.identifier, 'public.data'), true)
  assert.equal(uttypeConforms(dynExt.identifier, 'public.item'), true)
  assert.equal(uttypeConforms(dynExt.identifier, 'public.image'), false)
  // Deterministic across calls
  assert.equal(resolveUTType({ filenameExtension: 'MYWIDGET' }).identifier, dynExt.identifier)
  assert.equal(resolveUTType(dynExt.identifier).identifier, dynExt.identifier)

  const dynMime = resolveUTType({ mimeType: 'application/x-acme-cad', conformingTo: 'public.3d-content' })
  assert.ok(dynMime.identifier.startsWith('dyn.'))
  assert.equal(dynMime.preferredMIMEType, 'application/x-acme-cad')
  assert.equal(uttypeConforms(dynMime.identifier, 'public.3d-content'), true)
  assert.equal(uttypeConforms(dynMime.identifier, 'public.data'), true)
})

// ============================================================================
// 2. ObjC UTType Selectors
// ============================================================================

test('ObjC UTType factory and instance selectors', t => {
  const { cls, str, val, send } = fixture(t)
  const UTType = cls('UTType')

  const png = send(UTType, 'typeWithIdentifier:', str('public.png'))
  const img = send(UTType, 'typeWithIdentifier:', str('public.image'))
  const data = send(UTType, 'typeWithIdentifier:', str('public.data'))
  const text = send(UTType, 'typeWithIdentifier:', str('public.plain-text'))
  assert.ok(png && img && data && text)
  assert.equal(send(UTType, 'typeWithIdentifier:', str('com.unknown.missing')), 0)

  assert.equal(val(send(png, 'identifier')), 'public.png')
  assert.equal(val(send(png, 'preferredFilenameExtension')), 'png')
  assert.equal(val(send(png, 'preferredMIMEType')), 'image/png')
  assert.equal(val(send(png, 'localizedDescription')), 'PNG image')
  assert.equal(send(png, 'isDeclared'), 1)
  assert.equal(send(png, 'isDynamic'), 0)
  assert.equal(send(png, 'isPublicType'), 1)

  // Conformance, strict subtype & strict supertype
  assert.equal(send(png, 'conformsToType:', png), 1)
  assert.equal(send(png, 'conformsToType:', img), 1)
  assert.equal(send(png, 'conformsToType:', data), 1)
  assert.equal(send(png, 'conformsToType:', text), 0)
  assert.equal(send(png, 'isSubtypeOfType:', img), 1)
  assert.equal(send(png, 'isSubtypeOfType:', png), 0)
  assert.equal(send(img, 'isSupertypeOfType:', png), 1)
  assert.equal(send(img, 'isSupertypeOfType:', img), 0)
  assert.equal(send(png, 'isSupertypeOfType:', img), 0)

  // Extension, MIME & tag lookups
  const fromExt = send(UTType, 'typeWithFilenameExtension:', str('png'))
  assert.equal(send(fromExt, 'isEqual:', png), 1)
  const fromMime = send(UTType, 'typeWithMIMEType:', str('image/png'))
  assert.equal(send(fromMime, 'isEqual:', png), 1)
  const fromTag = send(UTType, 'typeWithTag:tagClass:conformingToType:', str('jpg'), str(UT_TAG_CLASS_FILENAME_EXTENSION), img)
  assert.equal(val(send(fromTag, 'identifier')), 'public.jpeg')

  // Conforming mismatch synthesizes dynamic type conforming to requested parent
  const dynText = send(UTType, 'typeWithFilenameExtension:conformingToType:', str('customtxt'), text)
  assert.ok(val(send(dynText, 'identifier')).startsWith('dyn.'))
  assert.equal(send(dynText, 'isDynamic'), 1)
  assert.equal(send(dynText, 'isDeclared'), 0)
  assert.equal(send(dynText, 'isPublicType'), 0)
  assert.equal(send(dynText, 'conformsToType:', text), 1)

  const dynMime = send(UTType, 'typeWithMIMEType:conformingToType:', str('application/x-proprietary'), data)
  assert.equal(send(dynMime, 'isDynamic'), 1)
  assert.equal(val(send(dynMime, 'preferredMIMEType')), 'application/x-proprietary')
  assert.equal(send(dynMime, 'conformsToType:', data), 1)

  // Exported & imported custom UTIs
  const exported = send(UTType, 'exportedTypeWithIdentifier:', str('com.acme.project-doc'))
  assert.equal(val(send(exported, 'identifier')), 'com.acme.project-doc')
  assert.equal(send(exported, 'isDeclared'), 1)
  assert.equal(send(exported, 'isDynamic'), 0)
  assert.equal(send(exported, 'isPublicType'), 0)
  const imported = send(UTType, 'importedTypeWithIdentifier:', str('org.example.blueprint'))
  assert.equal(val(send(imported, 'identifier')), 'org.example.blueprint')
  assert.equal(send(imported, 'isDeclared'), 1)

  // supertypes NSSet & tags NSDictionary
  const supertypesSet = send(png, 'supertypes')
  const superIds = val(supertypesSet).map(ref => val(ref).identifier)
  assert.ok(superIds.includes('public.image'))
  assert.ok(superIds.includes('public.data'))
  assert.ok(superIds.includes('public.item'))
  assert.ok(superIds.includes('public.content'))
  assert.ok(!superIds.includes('public.png'))

  const tagsDict = send(png, 'tags')
  assert.deepEqual(val(tagsDict)[UT_TAG_CLASS_FILENAME_EXTENSION], ['png'])
  assert.deepEqual(val(tagsDict)[UT_TAG_CLASS_MIME_TYPE], ['image/png'])
  // Verify NSDictionary objectForKey: round-trips cleanly through Foundation
  const extTagArr = send(tagsDict, 'objectForKey:', str(UT_TAG_CLASS_FILENAME_EXTENSION))
  assert.deepEqual(val(extTagArr), ['png'])

  // Extension disambiguation via conformingToType: ('plist' + xml -> xml-property-list)
  const xml = send(UTType, 'typeWithIdentifier:', str('public.xml'))
  const plistXml = send(UTType, 'typeWithFilenameExtension:conformingToType:', str('plist'), xml)
  assert.equal(val(send(plistXml, 'identifier')), 'com.apple.xml-property-list')
})

test('guest plural tag queries filter in catalog order and never invent a declaration', t => {
  const { cls, send, str, val } = fixture(t)
  const type = cls('UTType')
  const get = id => send(type, 'typeWithIdentifier:', str(id))
  const ids = refs => val(refs).map(ref => val(ref).identifier)
  const matches = (tag, tagClass, parent = 0) => ids(send(type,
    'typesWithTag:tagClass:conformingToType:', str(tag), str(tagClass), parent))
  assert.deepEqual(matches(' .TXT ', UT_TAG_CLASS_FILENAME_EXTENSION), ['public.plain-text', 'public.utf8-plain-text'])
  assert.deepEqual(matches('TEXT/PLAIN; charset=utf-8', UT_TAG_CLASS_MIME_TYPE, get('public.utf8-plain-text')), ['public.utf8-plain-text'])
  assert.deepEqual(matches('plist', UT_TAG_CLASS_FILENAME_EXTENSION, get('public.xml')), ['com.apple.xml-property-list'])
  assert.deepEqual(matches('png', UT_TAG_CLASS_FILENAME_EXTENSION, get('public.text')), [])
  assert.deepEqual(matches('new-extension', UT_TAG_CLASS_FILENAME_EXTENSION), [])
  assert.deepEqual(matches('png', 'org.example.unknown'), [])
  const svg = get('public.svg-image')
  assert.deepEqual(ids(send(svg, 'supertypes')), [
    'public.image', 'public.xml', 'public.data', 'public.content', 'public.text', 'public.item',
  ])
  assert.equal(send(svg, 'hash'), 3996437020)
})

test('runtime declarations resolve new parents and cycles without altering the immutable catalog', t => {
  const { cls, send, str, val } = fixture(t)
  const type = cls('UTType')
  const declare = (name, parent = 0) => send(type, 'exportedTypeWithIdentifier:conformingToType:', str(name), parent)
  const first = 'org.example.canvas'
  const second = 'org.example.drawing'
  const child = resolveUTType({ ext: 'brush-set', conformingTo: first })
  assert.ok(uttypeConforms(child, first))
  assert.equal(uttypeConforms(child, 'public.item'), false)
  const a = declare(first)
  const b = declare(second, a)
  assert.ok(uttypeConforms(child, 'public.item'))
  declare(first, b)
  assert.deepEqual(val(send(a, 'supertypes')).map(ref => val(ref).identifier), [second])
  assert.equal(uttypeConforms(child, 'public.data'), false)
  assert.ok(uttypeConforms(child, second))
  const image = send(type, 'typeWithIdentifier:', str('public.image'))
  declare(second, image)
  assert.ok(uttypeConforms(child, 'public.content'))
  assert.ok(uttypeConforms(first, 'public.image'))
  assert.equal(declare('public.image', a), image)
  assert.equal(uttypeConforms('public.image', first), false)
  assert.equal(send(declare('org.example.🏔.α'), 'hash'), 1664653328)
})

// ============================================================================
// 3. Swift Mangled UTType Symbols & C Constants
// ============================================================================

test('Swift mangled UTType static getters, initializers, methods & C constants', t => {
  const { guest, val, callSym } = fixture(t)

  const expectedStatics = [
    ['_$s22UniformTypeIdentifiers6UTTypeV4jsonACvgZ', 'public.json'],
    ['_$s22UniformTypeIdentifiers6UTTypeV9plainTextACvgZ', 'public.plain-text'],
    ['_$s22UniformTypeIdentifiers6UTTypeV13utf8PlainTextACvgZ', 'public.utf8-plain-text'],
    ['_$s22UniformTypeIdentifiers6UTTypeV5imageACvgZ', 'public.image'],
    ['_$s22UniformTypeIdentifiers6UTTypeV3pngACvgZ', 'public.png'],
    ['_$s22UniformTypeIdentifiers6UTTypeV4jpegACvgZ', 'public.jpeg'],
    ['_$s22UniformTypeIdentifiers6UTTypeV4heicACvgZ', 'public.heic'],
    ['_$s22UniformTypeIdentifiers6UTTypeV3pdfACvgZ', 'com.adobe.pdf'],
    ['_$s22UniformTypeIdentifiers6UTTypeV5audioACvgZ', 'public.audio'],
    ['_$s22UniformTypeIdentifiers6UTTypeV5movieACvgZ', 'public.movie'],
    ['_$s22UniformTypeIdentifiers6UTTypeV10mpeg4MovieACvgZ', 'public.mpeg-4'],
    ['_$s22UniformTypeIdentifiers6UTTypeV3zipACvgZ', 'public.zip-archive'],
    ['_$s22UniformTypeIdentifiers6UTTypeV4dataACvgZ', 'public.data'],
    ['_$s22UniformTypeIdentifiers6UTTypeV4textACvgZ', 'public.text'],
    ['_$s22UniformTypeIdentifiers6UTTypeV4htmlACvgZ', 'public.html'],
    ['_$s22UniformTypeIdentifiers6UTTypeV3urlACvgZ', 'public.url'],
    ['_$s22UniformTypeIdentifiers6UTTypeV7fileURLACvgZ', 'public.file-url'],
    ['_$s22UniformTypeIdentifiers6UTTypeV6folderACvgZ', 'public.folder'],
    ['_$s22UniformTypeIdentifiers6UTTypeV4itemACvgZ', 'public.item'],
    ['_$s22UniformTypeIdentifiers6UTTypeV7contentACvgZ', 'public.content'],
    ['_$s22UniformTypeIdentifiers6UTTypeV11swiftSourceACvgZ', 'public.swift-source'],
    ['_$s22UniformTypeIdentifiers6UTTypeV18commaSeparatedTextACvgZ', 'public.comma-separated-values-text'],
    ['_$s22UniformTypeIdentifiers6UTTypeV3svgACvgZ', 'public.svg-image'],
    ['_$s22UniformTypeIdentifiers6UTTypeV4webPACvgZ', 'org.webmproject.webp'],
    ['_$s22UniformTypeIdentifiers6UTTypeV3wavACvgZ', 'com.microsoft.waveform-audio'],
    ['_$s22UniformTypeIdentifiers6UTTypeV3mp3ACvgZ', 'public.mp3'],
    ['_$s22UniformTypeIdentifiers6UTTypeV4usdzACvgZ', 'com.pixar.universal-scene-description-mobile'],
  ]

  const outSlot = guest.alloc(8)
  for (const [sym, expectedId] of expectedStatics) {
    assert.ok(uttypeHostNames.has(sym), `Missing from uttypeHostNames: ${sym}`)
    guest.put(outSlot, 0)
    const res = callSym(sym, { 8: outSlot })
    const handle = Number(res[0])
    assert.equal(guest.ptr(outSlot), handle)
    assert.equal(val(handle).identifier, expectedId)
  }

  // Swift initializers: init(_:), init(filenameExtension:), init(mimeType:)
  const [idLo, idHi] = guest.pair('public.png')
  const pngRef = Number(callSym('_$s22UniformTypeIdentifiers6UTTypeVyACSgSScfC', { 0: idLo, 1: idHi, 8: outSlot })[0])
  assert.equal(val(pngRef).identifier, 'public.png')

  const [extLo, extHi] = guest.pair('usdz')
  const usdzRef = Number(callSym('_$s22UniformTypeIdentifiers6UTTypeV17filenameExtensionACSgSS_tcfC', { 0: extLo, 1: extHi, 8: outSlot })[0])
  assert.equal(val(usdzRef).identifier, 'com.pixar.universal-scene-description-mobile')

  const [mimeLo, mimeHi] = guest.pair('application/pdf')
  const pdfRef = Number(callSym('_$s22UniformTypeIdentifiers6UTTypeV8mimeTypeACSgSS_tcfC', { 0: mimeLo, 1: mimeHi, 8: outSlot })[0])
  assert.equal(val(pdfRef).identifier, 'com.adobe.pdf')

  // Swift instance getters & conforms(to:) (both direct self and resilient slot self)
  const selfSlot = guest.alloc(8)
  guest.put(selfSlot, pngRef)
  const idRes = callSym('_$s22UniformTypeIdentifiers6UTTypeV10identifierSSvg', { 20: selfSlot })
  assert.equal(guest.swiftString(idRes[0], idRes[1]), 'public.png')

  const extRes = callSym('_$s22UniformTypeIdentifiers6UTTypeV26preferredFilenameExtensionSSSgvg', { 20: selfSlot })
  assert.equal(guest.swiftString(extRes[0], extRes[1]), 'png')

  const mimeRes = callSym('_$s22UniformTypeIdentifiers6UTTypeV17preferredMIMETypeSSSgvg', { 20: selfSlot })
  assert.equal(guest.swiftString(mimeRes[0], mimeRes[1]), 'image/png')

  const imgRef = Number(callSym('_$s22UniformTypeIdentifiers6UTTypeV5imageACvgZ', { 8: outSlot })[0])
  const argSlot = guest.alloc(8)
  guest.put(argSlot, imgRef)
  assert.equal(Number(callSym('_$s22UniformTypeIdentifiers6UTTypeV8conforms2toSbAC_tF', { 20: selfSlot, 0: argSlot })[0]), 1)
  assert.equal(Number(callSym('_$s22UniformTypeIdentifiers6UTTypeV8conforms2toSbAC_tF', { 20: selfSlot, 0: pdfRef })[0]), 0)

  // C constants _UTType* & _UTTagClass*
  const cPng = Number(callSym('_UTTypePNG')[0])
  assert.equal(val(cPng).identifier, 'public.png')
  const cJson = Number(callSym('_UTTypeJSON')[0])
  assert.equal(val(cJson).identifier, 'public.json')
  const cUsdz = Number(callSym('_UTTypeUSDZ')[0])
  assert.equal(val(cUsdz).identifier, 'com.pixar.universal-scene-description-mobile')
  const cTagExt = Number(callSym('_UTTagClassFilenameExtension')[0])
  assert.equal(val(cTagExt), 'public.filename-extension')
  const cTagMime = Number(callSym('_UTTagClassMIMEType')[0])
  assert.equal(val(cTagMime), 'public.mime-type')
})

// ============================================================================
// 4. PhotosUI: PHPickerFilter, PHPickerConfiguration, PHPickerViewController
// ============================================================================

test('PHPickerFilter combinators convert cleanly into browser file picker accept lists', t => {
  const { guest, cls, val, send } = fixture(t)
  const PHPickerFilter = cls('PHPickerFilter')

  const images = send(PHPickerFilter, 'imagesFilter')
  const videos = send(PHPickerFilter, 'videosFilter')
  const live = send(PHPickerFilter, 'livePhotosFilter')
  const shots = send(PHPickerFilter, 'screenshotsFilter')

  assert.deepEqual(filterToAccept(val(images)), ['image/*'])
  assert.deepEqual(filterToAccept(val(videos)), ['video/*'])
  assert.deepEqual(filterToAccept(val(live)), ['image/*'])
  assert.deepEqual(filterToAccept(val(shots)), ['image/*'])
  assert.deepEqual(filterToAccept(null), ['image/*', 'video/*'])

  const anyBoth = send(PHPickerFilter, 'anyFilterMatchingSubfilters:', guest.object('NSArray', [images, videos]))
  assert.deepEqual(filterToAccept(val(anyBoth)), ['image/*', 'video/*'])

  const notVideos = send(PHPickerFilter, 'notFilterOfSubfilter:', videos)
  assert.deepEqual(filterToAccept(val(notVideos)), ['image/*'])

  const notImages = send(PHPickerFilter, 'notFilterOfSubfilter:', images)
  assert.deepEqual(filterToAccept(val(notImages)), ['video/*'])

  // Swift mangled PHPickerFilter getters & combinators
  assert.ok(photosUIHostNames.has('_$s8PhotosUI14PHPickerFilterV6imagesACvgZ'))
  const swImg = Number(guest.call(guest.symbol('_$s8PhotosUI14PHPickerFilterV6imagesACvgZ'), {})[0])
  const swVid = Number(guest.call(guest.symbol('_$s8PhotosUI14PHPickerFilterV6videosACvgZ'), {})[0])
  assert.deepEqual(filterToAccept(val(swImg)), ['image/*'])
  assert.deepEqual(filterToAccept(val(swVid)), ['video/*'])
  const swNotVid = Number(guest.call(guest.symbol('_$s8PhotosUI14PHPickerFilterV3notyA2CFZ'), { 0: swVid })[0])
  assert.deepEqual(filterToAccept(val(swNotVid)), ['image/*'])
})

test('PHPickerConfiguration & PHPickerViewController end-to-end selection with NSItemProvider', t => {
  const { guest, cls, str, val, send, makeBlock, makeDelegate, drainWork } = fixture(t)
  const PHPickerConfiguration = cls('PHPickerConfiguration')
  const PHPickerFilter = cls('PHPickerFilter')
  const PHPickerViewController = cls('PHPickerViewController')

  // Configure picker
  const config = send(send(PHPickerConfiguration, 'alloc'), 'init')
  assert.equal(send(config, 'selectionLimit'), 1)
  send(config, 'setSelectionLimit:', 2)
  assert.equal(send(config, 'selectionLimit'), 2)

  const imgFilter = send(PHPickerFilter, 'imagesFilter')
  send(config, 'setFilter:', imgFilter)
  assert.equal(send(config, 'filter'), imgFilter)

  send(config, 'setPreferredAssetRepresentationMode:', 2)
  assert.equal(send(config, 'preferredAssetRepresentationMode'), 2)

  send(config, 'setSelection:', 1)
  assert.equal(send(config, 'selection'), 1)

  send(config, 'setPreselectedAssetIdentifiers:', guest.object('NSArray', [str('asset-pre-1')]))
  const preselected = val(send(config, 'preselectedAssetIdentifiers')).map(r => val(r))
  assert.deepEqual(preselected, ['asset-pre-1'])

  // Create VC, attach delegate, present
  const pickerVC = send(send(PHPickerViewController, 'alloc'), 'initWithConfiguration:', config)
  assert.ok(send(pickerVC, 'configuration'))

  const delegate = makeDelegate(['picker:didFinishPicking:'])
  send(pickerVC, 'setDelegate:', delegate.target)
  assert.equal(send(pickerVC, 'delegate'), delegate.target)

  send(pickerVC, 'viewDidAppear:', 1)
  assert.ok(guest.picker)
  assert.equal(guest.picker.kind, 'photo')
  assert.deepEqual(guest.picker.accept, ['image/*'])
  assert.equal(guest.picker.multiple, true)
  assert.equal(guest.picker.limit, 2)

  const pickerId = guest.picker.id

  // Stale ID rejected
  assert.equal(deliverPhotosSelection(guest, pickerId + 99, []), false)

  // Excess files over selectionLimit rejected
  assert.throws(() => deliverPhotosSelection(guest, pickerId, [
    { name: 'a.png', type: 'image/png', bytes: samplePNG },
    { name: 'b.png', type: 'image/png', bytes: samplePNG },
    { name: 'c.png', type: 'image/png', bytes: samplePNG },
  ]), /exceeds limit/)

  // Valid delivery invokes picker:didFinishPicking:
  const delivered = deliverPhotosSelection(guest, pickerId, [
    { name: 'vacation.png', type: 'image/png', bytes: samplePNG, assetIdentifier: 'asset-42' },
  ])
  assert.equal(delivered, true)
  assert.equal(guest.picker, undefined)
  // Replay with same pickerId fails cleanly
  assert.equal(deliverPhotosSelection(guest, pickerId, []), false)

  assert.equal(delegate.count(), 1)
  assert.equal(delegate.lastSel(), 'picker:didFinishPicking:')
  assert.equal(delegate.lastArg0(), pickerVC)

  const results = val(delegate.lastArg1())
  assert.equal(results.length, 1)
  const result0 = results[0]
  assert.equal(val(send(result0, 'assetIdentifier')), 'asset-42')

  const provider = send(result0, 'itemProvider')
  assert.ok(provider)
  assert.equal(val(send(provider, 'suggestedName')), 'vacation')
  assert.deepEqual(val(send(provider, 'registeredTypeIdentifiers')).map(r => val(r)), ['public.png'])

  // Conformance checks via uttypeConforms
  assert.equal(send(provider, 'hasItemConformingToTypeIdentifier:', str('public.png')), 1)
  assert.equal(send(provider, 'hasItemConformingToTypeIdentifier:', str('public.image')), 1)
  assert.equal(send(provider, 'hasItemConformingToTypeIdentifier:', str('public.data')), 1)
  assert.equal(send(provider, 'hasItemConformingToTypeIdentifier:', str('public.movie')), 0)

  assert.equal(send(provider, 'canLoadObjectOfClass:', cls('UIImage')), 1)
  assert.equal(send(provider, 'canLoadObjectOfClass:', cls('NSData')), 1)
  assert.equal(send(provider, 'canLoadObjectOfClass:', cls('NSString')), 0)

  // loadDataRepresentationForTypeIdentifier:completionHandler: (stack block retained & wiped!)
  const dataBlock = makeBlock(true)
  const progress1 = send(provider, 'loadDataRepresentationForTypeIdentifier:completionHandler:', str('public.image'), dataBlock.block)
  assert.ok(progress1)
  dataBlock.wipe()
  drainWork()
  assert.equal(dataBlock.count(), 1)
  assert.equal(dataBlock.arg2(), 0)
  assert.deepEqual(val(dataBlock.arg1()), samplePNG)

  // A possible conversion does not advertise the destination as registered.
  assert.equal(send(provider, 'hasItemConformingToTypeIdentifier:', str('public.jpeg')), 0)
  const jpegBlock = makeBlock(false)
  send(provider, 'loadDataRepresentationForTypeIdentifier:completionHandler:', str('public.jpeg'), jpegBlock.block)
  drainWork()
  assert.equal(jpegBlock.count(), 1)
  assert.equal(jpegBlock.arg2(), 0)
  const jpegBytes = val(jpegBlock.arg1())
  assert.equal(jpegBytes[0], 0xff)
  assert.equal(jpegBytes[1], 0xd8)

  // Requesting incompatible type yields NSError
  const errBlock = makeBlock(false)
  send(provider, 'loadDataRepresentationForTypeIdentifier:completionHandler:', str('public.movie'), errBlock.block)
  drainWork()
  assert.equal(errBlock.count(), 1)
  assert.equal(errBlock.arg1(), 0)
  assert.equal(val(errBlock.arg2()).domain, 'NSItemProviderErrorDomain')

  // loadObjectOfClass:completionHandler: -> UIImage with exact pixel dimensions
  const imgBlock = makeBlock(true)
  send(provider, 'loadObjectOfClass:completionHandler:', cls('UIImage'), imgBlock.block)
  imgBlock.wipe()
  drainWork()
  assert.equal(imgBlock.count(), 1)
  assert.equal(imgBlock.arg2(), 0)
  const uiImage = val(imgBlock.arg1())
  assert.equal(guest.objName(imgBlock.arg1()), 'UIImage')
  assert.equal(uiImage.width, 6)
  assert.equal(uiImage.height, 4)
})

test('PHPickerViewController presentation works cleanly on Views (Pickers prototype getter)', t => {
  const { guest, cls, send, makeBlock, makeDelegate } = fixture(t, Views)
  const PHPickerConfiguration = cls('PHPickerConfiguration')
  const PHPickerViewController = cls('PHPickerViewController')

  const config = send(send(PHPickerConfiguration, 'alloc'), 'initWithPhotoLibrary:', 0)
  send(config, 'setSelectionLimit:', 0) // unlimited
  const pickerVC = send(send(PHPickerViewController, 'alloc'), 'initWithConfiguration:', config)
  const delegate = makeDelegate(['picker:didFinishPicking:'])
  send(pickerVC, 'setDelegate:', delegate.target)

  const presenter = send(cls('UIViewController'), 'new')
  const shown = makeBlock()
  send(presenter, 'presentViewController:animated:completion:', pickerVC, 1, shown.block)
  const desc = guest.picker
  assert.ok(desc)
  assert.equal(shown.count(), 1)
  send(pickerVC, 'viewWillAppear:', 1)
  send(pickerVC, 'viewDidAppear:', 1)
  assert.equal(guest.picker.id, desc.id)
  assert.equal(send(pickerVC, 'delegate'), delegate.target)
  assert.equal(shown.count(), 1)
  assert.equal(guest.picker.kind, 'photo')
  assert.equal(guest.picker.multiple, true)
  assert.equal(guest.picker.limit, 0)
  assert.deepEqual(guest.picker.accept, ['image/*', 'video/*'])

  // User cancels (empty selection)
  assert.equal(guest.pickerResult(desc.id, []), true)
  assert.equal(deliverPhotosSelection(guest, desc.id, []), false)
  assert.equal(guest.picker, undefined)
  assert.equal(delegate.count(), 1)
  assert.deepEqual(guest.objects.get(delegate.lastArg1()).value, [])

  // Dismiss clears active picker and invokes completion block
  const desc2 = presentPhotosPicker(guest, pickerVC)
  assert.equal(guest.picker.id, desc2.id)
  assert.ok(desc2.id > desc.id)
  const dismissed = makeBlock()
  send(pickerVC, 'dismissViewControllerAnimated:completion:', 1, dismissed.block)
  assert.equal(guest.picker, undefined)
  assert.equal(dismissed.count(), 1)
  assert.equal(deliverPhotosSelection(guest, desc2.id, []), false)
  assert.equal(delegate.count(), 1)
})

test('photo delivery honors explicit type, MIME, filename and signature precedence and owns the selected bytes', t => {
  const { guest, cls, send, str, val, makeBlock, makeDelegate, drainWork } = fixture(t, Views)
  const config = send(cls('PHPickerConfiguration'), 'new')
  send(config, 'setSelectionLimit:', -3n)
  assert.equal(send(config, 'selectionLimit'), 0)
  const picker = send(send(cls('PHPickerViewController'), 'alloc'), 'initWithConfiguration:', config)
  const delegate = makeDelegate(['picker:didFinishPicking:'])
  send(picker, 'setDelegate:', delegate.target)
  send(picker, 'viewDidAppear:', 1)
  const { id } = guest.picker
  const raw = Uint8Array.of(0, 0x47, 0x49, 0x46, 0x38, 0)
  const gif = new DataView(raw.buffer, 1, 4)
  const files = [
    { uti: 'public.movie', type: 'text/plain', name: 'clip.png', bytes: samplePNG },
    { name: 'C:\\fake\\drawing.final.jpg', type: ' IMAGE/PNG; x=1', bytes: gif },
    { name: 'dir.with.dot/note.TXT', type: 'bad', bytes: gif },
    { name: '.hidden', bytes: gif },
    { name: 'no-suffix.', bytes: Uint8Array.of(0xff, 0xd8, 0xff, 0xe0) },
    { bytes: 'RIFF0000WEBP' },
    { bytes: '%PDF', suggestedName: 'contract' },
    { bytes: [0x89, 0x50, 0x4e, 0x47] },
    { name: 'dir.png/', bytes: [0xff, 0xd8, 0xff] },
    { name: 'image.png', type: 'application/x-custom', bytes: samplePNG },
  ]
  assert.equal(guest.pickerResult(id, files), true)
  raw.fill(0)
  assert.equal(delegate.count(), 1)
  const providers = val(delegate.lastArg1()).map(result => send(result, 'itemProvider'))
  const identifiers = providers.map(p => val(val(send(p, 'registeredTypeIdentifiers'))[0]))
  assert.deepEqual(identifiers, [
    'public.movie', 'public.png', 'public.plain-text', 'com.compuserve.gif', 'public.jpeg',
    'org.webmproject.webp', 'com.adobe.pdf', 'public.png', 'public.data',
    resolveUTType({ mime: 'application/x-custom' }).identifier,
  ])
  assert.deepEqual(providers.map(p => val(send(p, 'suggestedName')) ?? null), [
    'clip', 'drawing.final', 'note', '.hidden', 'no-suffix', null, 'contract', null, null, 'image',
  ])
  const block = makeBlock()
  send(providers[3], 'loadDataRepresentationForTypeIdentifier:completionHandler:', str('public.image'), block.block)
  drainWork()
  assert.equal(block.count(), 1)
  assert.deepEqual(val(block.arg1()), Uint8Array.of(0x47, 0x49, 0x46, 0x38))
  assert.equal(deliverPhotosSelection(guest, id, []), false)
  assert.equal(delegate.count(), 1)
})

// ============================================================================
// 5. NSItemProvider Direct Construction (NSString, NSData, UIImage)
// ============================================================================

test('NSItemProvider initWithObject: and initWithItem:typeIdentifier: load NSString, NSData & UIImage', t => {
  const { guest, cls, str, val, send, makeBlock, drainWork } = fixture(t)
  const NSItemProvider = cls('NSItemProvider')

  // NSString provider
  const textProvider = send(send(NSItemProvider, 'alloc'), 'initWithObject:', str('Hello PhotosUI'))
  assert.equal(send(textProvider, 'hasItemConformingToTypeIdentifier:', str('public.plain-text')), 1)
  assert.equal(send(textProvider, 'hasItemConformingToTypeIdentifier:', str('public.text')), 1)
  assert.equal(send(textProvider, 'canLoadObjectOfClass:', cls('NSString')), 1)
  assert.equal(send(textProvider, 'canLoadObjectOfClass:', cls('UIImage')), 0)

  const strBlock = makeBlock(false)
  send(textProvider, 'loadObjectOfClass:completionHandler:', cls('NSString'), strBlock.block)
  drainWork()
  assert.equal(strBlock.count(), 1)
  assert.equal(val(strBlock.arg1()), 'Hello PhotosUI')
  assert.equal(strBlock.arg2(), 0)

  // NSData provider with explicit typeIdentifier (JSON)
  const jsonBytes = new TextEncoder().encode('{"ok":true}')
  const dataObj = guest.object('NSData', jsonBytes)
  const jsonProvider = send(send(NSItemProvider, 'alloc'), 'initWithItem:typeIdentifier:', dataObj, str('public.json'))
  assert.equal(send(jsonProvider, 'hasItemConformingToTypeIdentifier:', str('public.json')), 1)
  assert.equal(send(jsonProvider, 'hasItemConformingToTypeIdentifier:', str('public.text')), 1)
  assert.equal(send(jsonProvider, 'canLoadObjectOfClass:', cls('NSData')), 1)

  const nsDataBlock = makeBlock(false)
  send(jsonProvider, 'loadObjectOfClass:completionHandler:', cls('NSData'), nsDataBlock.block)
  drainWork()
  assert.deepEqual(val(nsDataBlock.arg1()), jsonBytes)

  // UIImage provider
  const decoded = imageFromData(samplePNG)
  const uiImgObj = guest.object('UIImage', { ...decoded, pixelWidth: decoded.width, pixelHeight: decoded.height, scale: 1 })
  const imgProvider = send(send(NSItemProvider, 'alloc'), 'initWithObject:', uiImgObj)
  assert.equal(send(imgProvider, 'hasItemConformingToTypeIdentifier:', str('public.png')), 1)
  assert.equal(send(imgProvider, 'hasItemConformingToTypeIdentifier:', str('public.image')), 1)
  assert.equal(send(imgProvider, 'canLoadObjectOfClass:', cls('UIImage')), 1)

  const outDataBlock = makeBlock(false)
  send(imgProvider, 'loadDataRepresentationForTypeIdentifier:completionHandler:', str('public.png'), outDataBlock.block)
  drainWork()
  const loadedPng = val(outDataBlock.arg1())
  assert.equal(imageFromData(loadedPng).width, 6)
  assert.equal(imageFromData(loadedPng).height, 4)
})

// ============================================================================
// 6. SwiftUI PhotosPickerItem
// ============================================================================

test('SwiftUI PhotosPickerItem exposes itemIdentifier, supportedContentTypes & loadTransferable(type:)', t => {
  const { guest, cls, str, val, send, callSym, makeBlock, drainWork } = fixture(t)

  const itemRef = createPhotosPickerItem(guest, {
    itemIdentifier: 'swiftui-photo-99',
    bytes: samplePNG,
    name: 'sunset.png',
    type: 'image/png',
  })

  // ObjC selectors
  assert.equal(val(send(itemRef, 'itemIdentifier')), 'swiftui-photo-99')
  const typesArr = val(send(itemRef, 'supportedContentTypes'))
  assert.equal(typesArr.length, 1)
  assert.equal(val(typesArr[0]).identifier, 'public.png')

  // Swift mangled itemIdentifier
  const idRes = callSym('_$s015_PhotosUI_SwiftB00A10PickerItemV14itemIdentifierSSSgvg', { 20: itemRef })
  assert.equal(guest.swiftString(idRes[0], idRes[1]), 'swiftui-photo-99')

  // Swift mangled supportedContentTypes
  const swiftTypesRef = Number(callSym('_$s015_PhotosUI_SwiftB00A10PickerItemV21supportedContentTypesSay22UniformTypeIdentifiers6UTTypeVGvg', { 20: itemRef })[0])
  assert.equal(val(val(swiftTypesRef)[0]).identifier, 'public.png')

  // Swift mangled loadTransferable(type: Data.self) -> Foundation.Data bytes
  const dataSlot = guest.alloc(16)
  const dataRes = callSym('_$s015_PhotosUI_SwiftB00A10PickerItemV16loadTransferable4typexSgxm_tYaK04CoreG00G0RzlF', {
    20: itemRef,
    0: str('Data'),
    8: dataSlot,
  })
  const transferredBytes = guest.data(dataRes[0], dataRes[1])
  assert.deepEqual(transferredBytes, samplePNG)
  const slotBytes = guest.data(guest.word(dataSlot), guest.word(dataSlot + 8))
  assert.deepEqual(slotBytes, samplePNG)

  // Swift mangled loadTransferable(type: UIImage.self) -> UIImage object
  const imgSlot = guest.alloc(8)
  const imgRes = callSym('_$s015_PhotosUI_SwiftB00A10PickerItemV16loadTransferable4typexSgxm_tYaK04CoreG00G0RzlF', {
    20: itemRef,
    0: cls('UIImage'),
    8: imgSlot,
  })
  const loadedImgRef = Number(imgRes[0])
  assert.equal(guest.ptr(imgSlot), loadedImgRef)
  assert.equal(guest.objName(loadedImgRef), 'UIImage')
  assert.equal(val(loadedImgRef).width, 6)
  assert.equal(val(loadedImgRef).height, 4)

  // Completion-handler variant
  const compBlock = makeBlock(false)
  const prog = callSym('_$s015_PhotosUI_SwiftB00A10PickerItemV16loadTransferable4type17completionHandlerSo10NSProgressCxm_ys6ResultOyxSgs5Error_pGct04CoreG00G0RzlF', {
    20: itemRef,
    0: cls('NSData'),
    1: compBlock.block,
  })
  assert.ok(Number(prog[0]))
  drainWork()
  assert.equal(compBlock.count(), 1)
  assert.equal(compBlock.arg2(), 0)
  assert.deepEqual(val(compBlock.arg1()), samplePNG)
})

test('a provider prioritizes exact types, keeps registration order and replaces a duplicate in place', t => {
  const { cls, str, val, send, makeBlock, drainWork } = fixture(t)
  const provider = send(cls('NSItemProvider'), 'new')
  const register = (name, text) => send(provider, 'initWithItem:typeIdentifier:', str(text), str(name))
  const load = target => {
    const block = makeBlock()
    send(provider, 'loadDataRepresentationForTypeIdentifier:completionHandler:', str(target), block.block)
    drainWork()
    assert.equal(block.count(), 1)
    assert.equal(block.arg2(), 0)
    return new TextDecoder().decode(val(block.arg1()))
  }
  register('public.plain-text', 'first')
  register('public.text', 'exact')
  assert.equal(load('public.text'), 'exact')
  assert.equal(load('public.content'), 'first')
  register('public.plain-text', 'replacement')
  assert.equal(load('public.content'), 'replacement')
  assert.deepEqual(val(send(provider, 'registeredTypeIdentifiers')).map(val), ['public.plain-text', 'public.text'])
  assert.equal(send(provider, 'canLoadObjectOfClass:', cls('NSMutableString')), 1)
  assert.equal(send(provider, 'canLoadObjectOfClass:', cls('NSURL')), 0)
})

test('PhotosPickerItem transfers strings by value or boxed completion and preserves explicit content type order', t => {
  const { guest, str, val, send, callSym, makeBlock, drainWork } = fixture(t)
  const text = 'Café 🌅'
  const item = createPhotosPickerItem(guest, {
    bytes: text,
    name: 'metadata.png',
    type: 'image/png',
    contentType: 'public.png',
    contentTypes: [resolveUTType('public.utf8-plain-text'), 'public.text', 'public.data'],
  })
  const types = val(send(item, 'supportedContentTypes')).map(ref => val(ref).identifier)
  assert.deepEqual(types, ['public.utf8-plain-text', 'public.text', 'public.data'])
  const provider = send(item, 'itemProvider')
  assert.deepEqual(val(send(provider, 'registeredTypeIdentifiers')).map(val), ['public.utf8-plain-text'])

  const [lo, hi] = callSym('_$s8PhotosUI0A10PickerItemV16loadTransferable4typexSgxm_tYaK16CoreTransferable0G0RzlF', {
    0: str('String'), 20: item, 8: guest.alloc(16),
  })
  assert.equal(guest.swiftString(lo, hi), text)
  const block = makeBlock(true)
  const progress = send(item, 'loadTransferableForType:completionHandler:', str('String'), block.block)
  block.wipe()
  assert.equal(block.count(), 0)
  drainWork()
  assert.equal(block.count(), 1)
  assert.equal(block.arg2(), 0)
  assert.equal(guest.objName(block.arg1()), 'NSString')
  assert.equal(val(block.arg1()), text)
  assert.equal(send(progress, 'isFinished'), 1)
})
