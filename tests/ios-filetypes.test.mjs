import assert from 'node:assert/strict'
import test from 'node:test'
import {
  UTTYPE_CATALOG, UT_TAG_CLASS_FILENAME_EXTENSION, UT_TAG_CLASS_MIME_TYPE,
  resolveUTType, uttypeConforms,
} from '../runtime/ios/uttype.mjs'
import { filterToAccept } from '../runtime/ios/photosui.mjs'

test('every catalog conformance agrees with the transitive closure of its declared parents', () => {
  assert.equal(Object.getPrototypeOf(UTTYPE_CATALOG), null)
  assert.ok(Object.isFrozen(UTTYPE_CATALOG))
  for (const entry of Object.values(UTTYPE_CATALOG)) {
    for (const value of [entry, entry.supertypes, entry.extensions, entry.mimeTypes]) {
      assert.ok(Object.isFrozen(value), entry.identifier)
    }
    const reachable = new Set([entry.identifier])
    for (const id of reachable) {
      for (const parent of UTTYPE_CATALOG[id].supertypes) reachable.add(parent)
    }
    for (const id of Object.keys(UTTYPE_CATALOG)) {
      assert.equal(uttypeConforms(entry, id), reachable.has(id), entry.identifier + ' → ' + id)
    }
  }
  assert.equal(uttypeConforms(' org.unknown ', { identifier: 'org.unknown' }), true)
  assert.equal(uttypeConforms('org.unknown', 'public.data'), false)
  assert.equal(uttypeConforms('dyn.opaque', 'public.item'), true)
  assert.equal(uttypeConforms(' ', ' '), false)
  assert.equal(resolveUTType('__proto__'), null)
})

test('ordered tags use normalized aliases and honor parent constraints without poisoning later lookups', () => {
  for (const entry of Object.values(UTTYPE_CATALOG)) {
    for (const ext of entry.extensions) {
      assert.equal(resolveUTType({ ext: ' ..' + ext.toUpperCase() + ' ', conformingTo: entry }), entry)
    }
    for (const mime of entry.mimeTypes) {
      assert.equal(resolveUTType({ mime: mime.toUpperCase() + '; charset=UTF-8', conformingTo: entry }), entry)
    }
  }
  const txt = { tag: ' . .TXT ', tagClass: UT_TAG_CLASS_FILENAME_EXTENSION }
  assert.equal(resolveUTType(txt), UTTYPE_CATALOG['public.plain-text'])
  assert.equal(resolveUTType({ ...txt, conformingTo: 'public.utf8-plain-text' }), UTTYPE_CATALOG['public.utf8-plain-text'])
  assert.equal(resolveUTType(txt), UTTYPE_CATALOG['public.plain-text'])
  assert.equal(resolveUTType({ ext: 'plist', conformingTo: 'public.xml' }), UTTYPE_CATALOG['com.apple.xml-property-list'])
  assert.equal(resolveUTType({ ext: 'plist' }), UTTYPE_CATALOG['com.apple.property-list'])
  assert.equal(resolveUTType({ tag: ' IMAGE/JPG ;foo=bar', tagClass: UT_TAG_CLASS_MIME_TYPE }), UTTYPE_CATALOG['public.jpeg'])
  for (const spec of [{ ext: '.' }, { ext: 'a/b' }, { ext: 'a\\b' }, { mime: 'text; /plain' }, { tag: '', tagClass: 'custom' }]) {
    assert.equal(resolveUTType(spec), null)
  }
})

test('dynamic tags preserve UTF-8 identifiers, parent specificity and stable object identity', () => {
  const ext = resolveUTType({ ext: '..É📷' })
  assert.equal(ext.identifier, 'dyn.asb40e5dmqq1gq4pqqz1gc5pffzw1u7dfr330w55sh1b4x6e9ws5x065zsbw1etpuszvg24pdf3wgc7db')
  assert.equal(ext, resolveUTType({ filenameExtension: 'é📷' }))
  assert.equal(ext, resolveUTType(ext.identifier))
  assert.ok(Object.isFrozen(ext.extensions))
  const generic = resolveUTType({ tag: ' Ä🙂 ', tagClass: ' org.example.TAG ', conformingTo: ' public.image ' })
  assert.equal(generic.identifier, 'dyn.ar73gspxftbu046dqqy1fkunhh1b2m6e9xgbd065zsbw1etpuszvg24pdf3y042phqy')
  assert.equal(generic.preferredMIMEType, null)
  assert.equal(generic.preferredFilenameExtension, null)
  assert.ok(uttypeConforms(generic, 'public.content'))
  const unusual = resolveUTType({ ext: 'png', conformingTo: 'public.text' })
  assert.ok(unusual.isDynamic)
  assert.equal(uttypeConforms(unusual, 'public.image'), false)
  assert.equal(uttypeConforms(unusual, 'public.text'), true)
  assert.equal(resolveUTType({ ext: 'png' }).identifier, 'public.png')
  const longTag = '界'.repeat(22000)
  assert.equal(resolveUTType({ ext: longTag }).preferredFilenameExtension, longTag)
})

test('nested picker predicates preserve custom tokens, order and narrow exclusions', () => {
  const images = { kind: 'images' }
  const video = { kind: 'slomoVideos' }
  const shots = { kind: 'screenshots' }
  const negate = subfilter => ({ kind: 'not', subfilter })
  const any = (...subfilters) => ({ kind: 'any', subfilters })
  const all = (...subfilters) => ({ kind: 'all', subfilters })
  const mixed = any(video, '.raw', images, video, '.raw')
  assert.deepEqual(filterToAccept(mixed), ['video/*', '.raw', 'image/*'])
  assert.deepEqual(filterToAccept(all(mixed, any('.raw', video))), ['video/*', '.raw'])
  assert.deepEqual(filterToAccept(all(video, images)), ['image/*'])
  assert.deepEqual(filterToAccept(all(mixed, any(video, images), any('.raw', images))), ['image/*'])
  assert.deepEqual(filterToAccept(all(mixed, any(video, images), any('.raw', video))), ['video/*'])
  assert.deepEqual(filterToAccept(any()), ['image/*', 'video/*'])
  assert.deepEqual(filterToAccept(all()), ['image/*', 'video/*'])
  assert.deepEqual(filterToAccept(negate(shots)), ['image/*', 'video/*'])
  assert.deepEqual(filterToAccept(negate(video)), ['image/*'])
  assert.deepEqual(filterToAccept(negate(negate(mixed))), ['video/*', '.raw', 'image/*'])
  assert.deepEqual(filterToAccept(negate(any({ kind: 'livePhotos' }, '.raw'))), ['video/*'])
  const mutable = filterToAccept(images)
  mutable.push('other')
  assert.deepEqual(filterToAccept(images), ['image/*'])
})

test('shared, deeply nested filters use an iterative walk and a failed walk leaves no partial results', () => {
  let node = { kind: 'videos' }
  for (let i = 0; i < 4096; i++) node = { kind: 'not', subfilter: node }
  const group = { kind: 'any', subfilters: [node, node] }
  assert.deepEqual(filterToAccept(group), ['video/*'])
  group.subfilters.push(group)
  assert.throws(() => filterToAccept(group), RangeError)
  group.subfilters.pop()
  assert.deepEqual(filterToAccept(group), ['video/*'])
})
