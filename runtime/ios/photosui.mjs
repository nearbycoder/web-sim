// iOS PhotosUI (PHPickerConfiguration, PHPickerFilter, PHPickerViewController,
// PHPickerResult, SwiftUI PhotosPickerItem) & NSItemProvider runtime.

import { invokeGuestBlock, retainGuestBlock } from './services.mjs'
import { imageFromData, imageRepresentation } from './image-codecs.mjs'
import { createUTTypeObject, resolveUTType, uttypeConforms } from './uttype.mjs'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

const NS_ITEM_PROVIDER_ERROR_DOMAIN = 'NSItemProviderErrorDomain'
const NS_ITEM_PROVIDER_ITEM_UNAVAILABLE = -1000
const NS_ITEM_PROVIDER_UNEXPECTED_VALUE_CLASS = -1100

const PHOTOSUI_CLASSES = new Set([
  'PHPickerConfiguration',
  'PHPickerFilter',
  'PHPickerViewController',
  'PHPickerResult',
  'NSItemProvider',
  'PhotosPickerItem',
  'NSProgress',
])

const SWIFT_PHOTOSUI_SYMBOLS = [
  // PhotosPickerItem (real Swift manglings with word substitution + direct spellings)
  '_$s015_PhotosUI_SwiftB00A10PickerItemVMa',
  '_$s015_PhotosUI_SwiftB00A10PickerItemV14itemIdentifierSSSgvg',
  '_$s015_PhotosUI_SwiftB00A10PickerItemV21supportedContentTypesSay22UniformTypeIdentifiers6UTTypeVGvg',
  '_$s015_PhotosUI_SwiftB00A10PickerItemV16loadTransferable4typexSgxm_tYaK04CoreG00G0RzlF',
  '_$s015_PhotosUI_SwiftB00A10PickerItemV16loadTransferable4type17completionHandlerSo10NSProgressCxm_ys6ResultOyxSgs5Error_pGct04CoreG00G0RzlF',
  '_$s15_PhotosUI_SwiftUI16PhotosPickerItemVMa',
  '_$s15_PhotosUI_SwiftUI16PhotosPickerItemV14itemIdentifierSSSgvg',
  '_$s15_PhotosUI_SwiftUI16PhotosPickerItemV21supportedContentTypesSay22UniformTypeIdentifiers6UTTypeVGvg',
  '_$s15_PhotosUI_SwiftUI16PhotosPickerItemV16loadTransferable4typexSgxm_tYaK16CoreTransferable0G0RzlF',
  '_$s15_PhotosUI_SwiftUI16PhotosPickerItemV16loadTransferable4type17completionHandlerSo10NSProgressCxm_ys6ResultOyxSgs5Error_pGct16CoreTransferable0G0RzlF',
  '_$s8PhotosUI0A10PickerItemVMa',
  '_$s8PhotosUI0A10PickerItemV14itemIdentifierSSSgvg',
  '_$s8PhotosUI0A10PickerItemV21supportedContentTypesSay22UniformTypeIdentifiers6UTTypeVGvg',
  '_$s8PhotosUI0A10PickerItemV16loadTransferable4typexSgxm_tYaK16CoreTransferable0G0RzlF',
  '_$s8PhotosUI0A10PickerItemV16loadTransferable4type17completionHandlerSo10NSProgressCxm_ys6ResultOyxSgs5Error_pGct16CoreTransferable0G0RzlF',
  // PHPickerFilter Swift static getters & combinators
  '_$s8PhotosUI14PHPickerFilterVMa',
  '_$s8PhotosUI14PHPickerFilterV6imagesACvgZ',
  '_$s8PhotosUI14PHPickerFilterV6videosACvgZ',
  '_$s8PhotosUI14PHPickerFilterV10livePhotosACvgZ',
  '_$s8PhotosUI14PHPickerFilterV11screenshotsACvgZ',
  '_$s8PhotosUI14PHPickerFilterV3any2ofACSayACG_tFZ',
  '_$s8PhotosUI14PHPickerFilterV3notyA2CFZ',
  // PHPickerConfiguration metadata
  '_$s8PhotosUI21PHPickerConfigurationVMa',
]

export const photosUIHostNames = new Set([
  ...PHOTOSUI_CLASSES,
  ...SWIFT_PHOTOSUI_SYMBOLS,
])

export function isPhotosUIClass(name) {
  return typeof name === 'string' && PHOTOSUI_CLASSES.has(name)
}

// ============================================================================
// Helpers
// ============================================================================

function readObjCString(g, ptr) {
  if (!ptr) return null
  const val = g.objects.get(ptr)?.value
  return typeof val === 'string' ? val : null
}

function readObjectArray(g, ptr) {
  if (!ptr) return []
  const val = g.objects.get(ptr)?.value
  return Array.isArray(val) ? val : []
}

function writeOutOrRet(g, handle) {
  if (g.x(8)) g.put(g.x(8), handle)
  g.ret(handle)
}

function makeError(g, domain, code, description) {
  return g.object('NSError', { domain, code, description })
}

function makeProgress(g, completed = 1, total = 1) {
  return g.object('NSProgress', {
    _progress: true,
    totalUnitCount: total,
    completedUnitCount: completed,
    cancelled: false,
  })
}

function notifyDelegate(g, delegate, selector, ...args) {
  if (!delegate) return false
  let method
  try {
    const cls = g.ptr(delegate)
    if (cls && typeof g.method === 'function') method = g.method(cls, selector)
  } catch {
    method = undefined
  }
  if (!method?.imp) return false
  const selPtr = method.sel || (typeof g.cstring === 'function' ? g.cstring(selector) : 0)
  const regs = { 0: delegate, 1: selPtr, 21: 0 }
  for (let i = 0; i < args.length; i++) regs[2 + i] = args[i]
  g.call(method.imp, regs)
  return true
}

function toBytes(raw) {
  if (raw instanceof Uint8Array) return raw.slice()
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw).slice()
  if (ArrayBuffer.isView(raw)) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength).slice()
  if (Array.isArray(raw)) return Uint8Array.from(raw)
  if (typeof raw === 'string') return encoder.encode(raw)
  return new Uint8Array(0)
}

function sniffUTIFromBytes(bytes) {
  if (!bytes || bytes.length < 4) return null
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'public.png'
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'public.jpeg'
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'com.compuserve.gif'
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) return 'org.webmproject.webp'
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return 'com.adobe.pdf'
  return null
}

function inferUTTypeForFile(file) {
  if (file?.uti) {
    const entry = resolveUTType(file.uti)
    if (entry) return entry.identifier
    return String(file.uti)
  }
  if (file?.type) {
    const entry = resolveUTType({ mimeType: file.type })
    if (entry) return entry.identifier
  }
  if (file?.name) {
    const base = String(file.name).split(/[\\/]/).pop() || ''
    const dot = base.lastIndexOf('.')
    if (dot > 0 && dot < base.length - 1) {
      const ext = base.slice(dot + 1)
      const entry = resolveUTType({ filenameExtension: ext })
      if (entry) return entry.identifier
    }
  }
  const sniffed = sniffUTIFromBytes(file?.bytes)
  if (sniffed) return sniffed
  return 'public.data'
}

function extractSuggestedName(name) {
  if (!name || typeof name !== 'string') return null
  const base = name.split(/[\\/]/).pop() || ''
  if (!base) return null
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(0, dot) : base
}

function decodeUIImageFromBytes(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) return null
  const decoded = imageFromData(bytes)
  if (!decoded) return null
  return {
    ...decoded,
    pixelWidth: decoded.width,
    pixelHeight: decoded.height,
    width: decoded.width,
    height: decoded.height,
    scale: 1,
  }
}

// ============================================================================
// PHPickerFilter -> Browser File Picker `accept` Conversion
// ============================================================================

const MEDIA_UNIVERSE = ['image/*', 'video/*']

function dedupe(arr) {
  const seen = new Set()
  const out = []
  for (const item of arr) {
    if (item && !seen.has(item)) {
      seen.add(item)
      out.push(item)
    }
  }
  return out
}

export function filterToAccept(filter) {
  if (!filter) return [...MEDIA_UNIVERSE]
  if (typeof filter === 'string') return [filter]
  if (typeof filter !== 'object') return [...MEDIA_UNIVERSE]

  switch (filter.kind) {
    case 'images':
    case 'livePhotos':
    case 'screenshots':
    case 'bursts':
    case 'panoramas':
      return ['image/*']
    case 'videos':
    case 'cinematicVideos':
    case 'slomoVideos':
    case 'timelapseVideos':
      return ['video/*']
    case 'any': {
      const subs = Array.isArray(filter.subfilters) ? filter.subfilters : []
      if (subs.length === 0) return [...MEDIA_UNIVERSE]
      const merged = []
      for (const sf of subs) merged.push(...filterToAccept(sf))
      const unique = dedupe(merged)
      return unique.length > 0 ? unique : [...MEDIA_UNIVERSE]
    }
    case 'all': {
      const subs = Array.isArray(filter.subfilters) ? filter.subfilters : []
      if (subs.length === 0) return [...MEDIA_UNIVERSE]
      let current = filterToAccept(subs[0])
      for (let i = 1; i < subs.length; i++) {
        const next = new Set(filterToAccept(subs[i]))
        current = current.filter(x => next.has(x))
      }
      return current.length > 0 ? current : ['image/*']
    }
    case 'not': {
      const sub = filter.subfilter
      if (!sub) return [...MEDIA_UNIVERSE]
      // Double negation restores the subfilter
      if (sub.kind === 'not') return filterToAccept(sub.subfilter)
      // Excluding a broad media class removes that MIME wildcard from the universe.
      if (sub.kind === 'videos' || sub.kind === 'cinematicVideos' || sub.kind === 'slomoVideos' || sub.kind === 'timelapseVideos') {
        return ['image/*']
      }
      if (sub.kind === 'images') {
        return ['video/*']
      }
      // Excluding a narrow image subset (livePhotos/screenshots/etc.) still allows images & videos.
      if (sub.kind === 'livePhotos' || sub.kind === 'screenshots' || sub.kind === 'bursts' || sub.kind === 'panoramas') {
        return [...MEDIA_UNIVERSE]
      }
      const excluded = new Set(filterToAccept(sub))
      const remaining = MEDIA_UNIVERSE.filter(m => !excluded.has(m))
      return remaining.length > 0 ? remaining : [...MEDIA_UNIVERSE]
    }
    default:
      return [...MEDIA_UNIVERSE]
  }
}

// ============================================================================
// Guest `g.picker` Property Publication (Safe on Both Foundation & Views)
// ============================================================================

function setGuestPicker(g, descriptor) {
  if (descriptor) {
    Object.defineProperty(g, 'picker', {
      value: descriptor,
      writable: true,
      configurable: true,
      enumerable: true,
    })
  } else {
    if (Object.prototype.hasOwnProperty.call(g, 'picker')) {
      delete g.picker
    }
  }
}

function nextPickerId(g) {
  const base = Math.max(g._photosPickerSeq || 0, g.pickerSequence || 0)
  const id = base + 1
  g._photosPickerSeq = id
  if (typeof g.pickerSequence === 'number') g.pickerSequence = id
  return id
}

function nextAssetIdentifier(g) {
  g._photosAssetSeq = (g._photosAssetSeq || 0) + 1
  return `sim-photo-asset-${g._photosAssetSeq}`
}

// ============================================================================
// NSItemProvider
// ============================================================================

function ensureItemProvider(g, obj) {
  const rec = g.objects.get(obj)
  if (rec?.value && typeof rec.value === 'object' && rec.value._itemProvider) {
    return rec.value
  }
  const state = {
    _itemProvider: true,
    representations: [],
    suggestedName: null,
  }
  if (rec) rec.value = state
  return state
}

function registerRepresentation(state, { typeIdentifier, bytes = null, objectRef = 0, objectClass = null, objectValue = null, mimeType = null }) {
  const id = typeIdentifier || 'public.data'
  const existingIdx = state.representations.findIndex(r => r.typeIdentifier === id)
  const rep = {
    typeIdentifier: id,
    bytes: bytes instanceof Uint8Array ? bytes.slice() : null,
    objectRef,
    objectClass,
    objectValue,
    mimeType,
  }
  if (existingIdx >= 0) state.representations[existingIdx] = rep
  else state.representations.push(rep)
}

function extractBytesFromRepresentation(rep, targetTypeId) {
  if (!rep) return null
  // Image format transcoding if caller explicitly asks for PNG or JPEG on a different image format
  if (targetTypeId === 'public.png' || targetTypeId === 'public.jpeg') {
    const wantPng = targetTypeId === 'public.png'
    if (rep.typeIdentifier !== targetTypeId) {
      let img = rep.objectClass === 'UIImage' ? rep.objectValue : null
      if (!img && rep.bytes) img = decodeUIImageFromBytes(rep.bytes)
      if (img) {
        const encoded = imageRepresentation(img, wantPng, 0.9)
        if (encoded) return encoded
      }
    }
  }
  if (rep.bytes instanceof Uint8Array) return rep.bytes.slice()
  if (rep.objectClass === 'UIImage' && rep.objectValue) {
    const encoded = imageRepresentation(rep.objectValue, targetTypeId !== 'public.jpeg', 0.9)
    if (encoded) return encoded
  }
  if (typeof rep.objectValue === 'string') return encoder.encode(rep.objectValue)
  if (rep.objectValue instanceof Uint8Array) return rep.objectValue.slice()
  return null
}

function findMatchingRepresentation(state, targetTypeId) {
  if (!targetTypeId) return state.representations[0] || null
  // Exact match first
  const exact = state.representations.find(r => r.typeIdentifier === targetTypeId)
  if (exact) return exact
  // Conformance match via UTType DAG
  const conforming = state.representations.find(r => uttypeConforms(r.typeIdentifier, targetTypeId))
  if (conforming) return conforming
  // Image transcoding match: if target is an image type and provider has any image representation
  if (uttypeConforms(targetTypeId, 'public.image')) {
    const anyImage = state.representations.find(r => uttypeConforms(r.typeIdentifier, 'public.image') || r.objectClass === 'UIImage')
    if (anyImage) return anyImage
  }
  return null
}

function providerHasConformingType(state, targetTypeId) {
  if (!targetTypeId) return false
  return state.representations.some(r => uttypeConforms(r.typeIdentifier, targetTypeId))
}

function providerCanLoadClass(state, className) {
  if (!className) return false
  if (className === 'UIImage') {
    return state.representations.some(r => r.objectClass === 'UIImage' || uttypeConforms(r.typeIdentifier, 'public.image'))
  }
  if (className === 'NSString' || className === 'NSMutableString') {
    return state.representations.some(r => r.objectClass === 'NSString' || uttypeConforms(r.typeIdentifier, 'public.text'))
  }
  if (className === 'NSURL') {
    return state.representations.some(r => r.objectClass === 'NSURL' || uttypeConforms(r.typeIdentifier, 'public.url'))
  }
  if (className === 'NSData' || className === 'NSMutableData') {
    return state.representations.some(r => r.bytes instanceof Uint8Array || r.objectValue != null || uttypeConforms(r.typeIdentifier, 'public.data'))
  }
  return false
}

function loadObjectFromProvider(g, state, className) {
  if (className === 'UIImage') {
    const imgRep = state.representations.find(r => r.objectClass === 'UIImage' || uttypeConforms(r.typeIdentifier, 'public.image'))
    if (!imgRep) return { obj: 0, error: makeError(g, NS_ITEM_PROVIDER_ERROR_DOMAIN, NS_ITEM_PROVIDER_UNEXPECTED_VALUE_CLASS, 'No image representation available.') }
    if (imgRep.objectClass === 'UIImage' && imgRep.objectValue) {
      return { obj: g.object('UIImage', { ...imgRep.objectValue }), error: 0 }
    }
    const decoded = decodeUIImageFromBytes(imgRep.bytes)
    if (!decoded) {
      return { obj: 0, error: makeError(g, NS_ITEM_PROVIDER_ERROR_DOMAIN, NS_ITEM_PROVIDER_ITEM_UNAVAILABLE, 'Failed to decode UIImage data.') }
    }
    return { obj: g.object('UIImage', decoded), error: 0 }
  }
  if (className === 'NSString' || className === 'NSMutableString') {
    const txtRep = state.representations.find(r => r.objectClass === 'NSString' || uttypeConforms(r.typeIdentifier, 'public.text'))
    if (!txtRep) return { obj: 0, error: makeError(g, NS_ITEM_PROVIDER_ERROR_DOMAIN, NS_ITEM_PROVIDER_UNEXPECTED_VALUE_CLASS, 'No text representation available.') }
    const text = typeof txtRep.objectValue === 'string'
      ? txtRep.objectValue
      : (txtRep.bytes ? decoder.decode(txtRep.bytes) : '')
    return { obj: g.object('NSString', text), error: 0 }
  }
  if (className === 'NSURL') {
    const urlRep = state.representations.find(r => r.objectClass === 'NSURL' || uttypeConforms(r.typeIdentifier, 'public.url'))
    if (!urlRep) return { obj: 0, error: makeError(g, NS_ITEM_PROVIDER_ERROR_DOMAIN, NS_ITEM_PROVIDER_UNEXPECTED_VALUE_CLASS, 'No URL representation available.') }
    const urlStr = typeof urlRep.objectValue === 'string'
      ? urlRep.objectValue
      : (urlRep.bytes ? decoder.decode(urlRep.bytes).trim() : '')
    return { obj: g.object('NSURL', urlStr), error: 0 }
  }
  if (className === 'NSData' || className === 'NSMutableData') {
    const rep = state.representations[0]
    const bytes = extractBytesFromRepresentation(rep, 'public.data')
    if (!bytes) return { obj: 0, error: makeError(g, NS_ITEM_PROVIDER_ERROR_DOMAIN, NS_ITEM_PROVIDER_ITEM_UNAVAILABLE, 'No data representation available.') }
    return { obj: g.object('NSData', bytes), error: 0 }
  }
  return { obj: 0, error: makeError(g, NS_ITEM_PROVIDER_ERROR_DOMAIN, NS_ITEM_PROVIDER_UNEXPECTED_VALUE_CLASS, 'Unsupported object class: ' + className) }
}

export function createItemProvider(g, { bytes, typeIdentifier, mimeType = null, suggestedName = null, objectRef = 0, objectClass = null, objectValue = null } = {}) {
  const state = {
    _itemProvider: true,
    representations: [],
    suggestedName: suggestedName ?? null,
  }
  if (typeIdentifier || bytes || objectValue != null) {
    registerRepresentation(state, {
      typeIdentifier: typeIdentifier || 'public.data',
      bytes: bytes instanceof Uint8Array ? bytes : (bytes ? toBytes(bytes) : null),
      objectRef,
      objectClass,
      objectValue,
      mimeType,
    })
  }
  return g.object('NSItemProvider', state)
}

function populateProviderFromObject(g, state, itemRef, explicitTypeId = null) {
  if (!itemRef) return
  const rec = g.objects.get(itemRef)
  if (!rec) return
  const cls = rec.name
  const val = rec.value
  if (cls === 'UIImage') {
    const png = val ? imageRepresentation(val, true) : null
    registerRepresentation(state, {
      typeIdentifier: explicitTypeId || 'public.png',
      bytes: png || null,
      objectRef: itemRef,
      objectClass: 'UIImage',
      objectValue: val,
      mimeType: 'image/png',
    })
  } else if (cls === 'NSString' || cls === 'NSMutableString') {
    const str = typeof val === 'string' ? val : ''
    registerRepresentation(state, {
      typeIdentifier: explicitTypeId || 'public.utf8-plain-text',
      bytes: encoder.encode(str),
      objectRef: itemRef,
      objectClass: 'NSString',
      objectValue: str,
      mimeType: 'text/plain',
    })
  } else if (cls === 'NSURL') {
    const urlStr = typeof val === 'string' ? val : ''
    const defaultType = urlStr.startsWith('file://') ? 'public.file-url' : 'public.url'
    registerRepresentation(state, {
      typeIdentifier: explicitTypeId || defaultType,
      bytes: encoder.encode(urlStr),
      objectRef: itemRef,
      objectClass: 'NSURL',
      objectValue: urlStr,
    })
  } else if (cls === 'NSData' || cls === 'NSMutableData') {
    const bytes = val instanceof Uint8Array ? val : toBytes(val)
    registerRepresentation(state, {
      typeIdentifier: explicitTypeId || sniffUTIFromBytes(bytes) || 'public.data',
      bytes,
      objectRef: itemRef,
      objectClass: 'NSData',
      objectValue: bytes,
    })
  } else {
    registerRepresentation(state, {
      typeIdentifier: explicitTypeId || 'public.data',
      objectRef: itemRef,
      objectClass: cls,
      objectValue: val,
    })
  }
}

// ============================================================================
// PHPickerConfiguration, PHPickerFilter, PHPickerViewController, PHPickerResult
// ============================================================================

function ensureConfiguration(g, obj) {
  const rec = g.objects.get(obj)
  if (rec?.value && typeof rec.value === 'object' && rec.value._phPickerConfig) {
    return rec.value
  }
  const cfg = {
    _phPickerConfig: true,
    photoLibrary: 0,
    selectionLimit: 1,
    filter: 0,
    preferredAssetRepresentationMode: 0,
    selection: 0,
    preselectedAssetIdentifiers: [],
    edgesWithoutContentMargins: 0,
    disabledCapabilities: 0,
    mode: 0,
  }
  if (rec) rec.value = cfg
  return cfg
}

function ensurePickerVC(g, obj) {
  const rec = g.objects.get(obj)
  if (rec?.value && typeof rec.value === 'object' && rec.value._phPickerVC) {
    return rec.value
  }
  const state = {
    _phPickerVC: true,
    obj,
    configurationRef: 0,
    delegate: 0,
    activePickerId: 0,
  }
  if (rec) rec.value = state
  return state
}

/**
 * Present a `PHPickerViewController` by publishing `g.picker = { id, kind: 'photo', accept, multiple, limit }`.
 * Returns the picker descriptor object.
 */
export function presentPhotosPicker(g, pickerObj) {
  const vc = ensurePickerVC(g, pickerObj)
  const cfg = vc.configurationRef ? ensureConfiguration(g, vc.configurationRef) : {
    selectionLimit: 1,
    filter: 0,
  }
  const filterVal = cfg.filter ? g.objects.get(cfg.filter)?.value : null
  const accept = filterToAccept(filterVal)
  const limit = Number.isInteger(cfg.selectionLimit) && cfg.selectionLimit >= 0 ? cfg.selectionLimit : 1
  const multiple = limit === 0 || limit > 1
  const id = nextPickerId(g)
  const descriptor = { id, kind: 'photo', accept, multiple, limit }

  vc.activePickerId = id
  g._activePhotosPicker = { id, pickerObj, descriptor, config: cfg }
  setGuestPicker(g, descriptor)
  g.dirty = true
  g.bumpMutation?.()
  g.info?.('photos.picker.present', descriptor)
  return descriptor
}

/**
 * Deliver browser-selected files to the currently presented `PHPickerViewController`.
 * Builds `PHPickerResult` objects (`itemProvider`, `assetIdentifier`) and invokes
 * `delegate` selector `picker:didFinishPicking:`.
 */
export function deliverPhotosSelection(g, pickerId, files = []) {
  const active = g._activePhotosPicker
  if (!active || active.id !== pickerId) return false
  const list = Array.isArray(files) ? files : []
  const { descriptor, pickerObj } = active

  if (descriptor.limit > 0 && list.length > descriptor.limit) {
    throw new RangeError(`Photo picker selection count (${list.length}) exceeds limit (${descriptor.limit})`)
  }

  // Clear active picker state before invoking guest delegate so re-entrant presentation works cleanly.
  g._activePhotosPicker = null
  setGuestPicker(g, null)
  const vc = ensurePickerVC(g, pickerObj)
  vc.activePickerId = 0

  const resultRefs = []
  for (const file of list) {
    const bytes = toBytes(file?.bytes)
    const uti = inferUTTypeForFile({ ...file, bytes })
    const suggestedName = file?.suggestedName ?? extractSuggestedName(file?.name)
    const providerRef = createItemProvider(g, {
      bytes,
      typeIdentifier: uti,
      mimeType: file?.type || null,
      suggestedName,
    })
    const assetIdentifier = file?.assetIdentifier ?? nextAssetIdentifier(g)
    const resultRef = g.object('PHPickerResult', {
      _phPickerResult: true,
      itemProvider: providerRef,
      assetIdentifier,
    })
    resultRefs.push(resultRef)
  }

  const resultsArray = g.object('NSArray', resultRefs)
  g.bumpMutation?.()
  g.info?.('photos.picker.finish', { id: pickerId, count: resultRefs.length })

  if (vc.delegate) {
    notifyDelegate(g, vc.delegate, 'picker:didFinishPicking:', pickerObj, resultsArray)
  }
  return true
}

// ============================================================================
// SwiftUI PhotosPickerItem
// ============================================================================

export function createPhotosPickerItem(g, { itemIdentifier = null, bytes = new Uint8Array(0), contentType = null, contentTypes = null, name = null, type = null, itemProvider = 0 } = {}) {
  const rawBytes = toBytes(bytes)
  let utis = []
  if (Array.isArray(contentTypes) && contentTypes.length > 0) {
    utis = contentTypes.map(ct => (typeof ct === 'string' ? ct : ct?.identifier)).filter(Boolean)
  } else if (contentType) {
    utis = [typeof contentType === 'string' ? contentType : contentType.identifier]
  } else {
    utis = [inferUTTypeForFile({ name, type, bytes: rawBytes })]
  }
  const primaryUti = utis[0] || 'public.data'
  const providerRef = itemProvider || createItemProvider(g, {
    bytes: rawBytes,
    typeIdentifier: primaryUti,
    mimeType: type || null,
    suggestedName: extractSuggestedName(name),
  })
  const state = {
    _photosPickerItem: true,
    itemIdentifier: itemIdentifier ?? nextAssetIdentifier(g),
    contentTypes: utis,
    bytes: rawBytes,
    itemProvider: providerRef,
  }
  return g.object('PhotosPickerItem', state)
}

function readPhotosPickerItem(g, raw) {
  if (!raw) return null
  const direct = g.objects.get(raw)
  if (direct?.name === 'PhotosPickerItem' && direct.value) return direct.value
  if (typeof g.ptr === 'function') {
    try {
      const deref = g.ptr(raw)
      const indirect = deref ? g.objects.get(deref) : null
      if (indirect?.name === 'PhotosPickerItem' && indirect.value) return indirect.value
    } catch {
      // ignore unmapped pointer
    }
  }
  return null
}

function resolveTransferableKind(g, typeArg) {
  if (!typeArg) return 'swift_data'
  const obj = g.objects.get(typeArg)
  if (obj?.name === 'NSString' && typeof obj.value === 'string') {
    const s = obj.value.toLowerCase()
    if (s === 'uiimage' || s === 'image') return 'uiimage'
    if (s === 'nsdata') return 'nsdata'
    if (s === 'nsstring') return 'nsstring'
    if (s === 'string') return 'swift_string'
    return 'swift_data'
  }
  const objName = typeof g.objName === 'function' ? g.objName(typeArg) : ''
  if (objName === 'UIImage') return 'uiimage'
  if (objName === 'NSData' || objName === 'NSMutableData') return 'nsdata'
  if (objName === 'NSString' || objName === 'NSMutableString') return 'nsstring'

  const desc = typeof g.describe === 'function' ? String(g.describe(typeArg) || '') : ''
  if (desc.includes('UIImage') || desc.includes('SwiftUI.Image') || desc === 'Image') return 'uiimage'
  if (desc.includes('NSData')) return 'nsdata'
  if (desc.includes('NSString')) return 'nsstring'
  if (desc.includes('String') || desc === 'SS') return 'swift_string'
  if (desc.includes('Data')) return 'swift_data'
  return 'swift_data'
}

function materializeTransferable(g, item, kind) {
  const bytes = item.bytes instanceof Uint8Array ? item.bytes : new Uint8Array(0)
  if (kind === 'uiimage') {
    const decoded = decodeUIImageFromBytes(bytes)
    if (!decoded) return { handle: 0, error: makeError(g, NS_ITEM_PROVIDER_ERROR_DOMAIN, NS_ITEM_PROVIDER_ITEM_UNAVAILABLE, 'Failed to decode image.') }
    return { handle: g.object('UIImage', decoded), error: 0 }
  }
  if (kind === 'nsdata') {
    return { handle: g.object('NSData', bytes.slice()), error: 0 }
  }
  if (kind === 'nsstring') {
    return { handle: g.object('NSString', decoder.decode(bytes)), error: 0 }
  }
  if (kind === 'swift_string') {
    const [lo, hi] = g.pair(decoder.decode(bytes))
    return { pair: [lo, hi], error: 0 }
  }
  // swift_data (Foundation.Data)
  if (typeof g.dataPair === 'function') {
    const [lo, hi] = g.dataPair(bytes)
    return { pair: [lo, hi], error: 0 }
  }
  return { handle: g.object('NSData', bytes.slice()), error: 0 }
}

// ============================================================================
// Objective-C Message Handlers (`photosUIMessage`)
// ============================================================================

function handlePHPickerFilter(g, obj, selector) {
  switch (selector) {
    case 'imagesFilter':
      g.ret(g.object('PHPickerFilter', { _phPickerFilter: true, kind: 'images' }))
      return true
    case 'videosFilter':
      g.ret(g.object('PHPickerFilter', { _phPickerFilter: true, kind: 'videos' }))
      return true
    case 'livePhotosFilter':
      g.ret(g.object('PHPickerFilter', { _phPickerFilter: true, kind: 'livePhotos' }))
      return true
    case 'screenshotsFilter':
      g.ret(g.object('PHPickerFilter', { _phPickerFilter: true, kind: 'screenshots' }))
      return true
    case 'burstsFilter':
      g.ret(g.object('PHPickerFilter', { _phPickerFilter: true, kind: 'bursts' }))
      return true
    case 'panoramasFilter':
      g.ret(g.object('PHPickerFilter', { _phPickerFilter: true, kind: 'panoramas' }))
      return true
    case 'cinematicVideosFilter':
      g.ret(g.object('PHPickerFilter', { _phPickerFilter: true, kind: 'cinematicVideos' }))
      return true
    case 'slomoVideosFilter':
      g.ret(g.object('PHPickerFilter', { _phPickerFilter: true, kind: 'slomoVideos' }))
      return true
    case 'timelapseVideosFilter':
      g.ret(g.object('PHPickerFilter', { _phPickerFilter: true, kind: 'timelapseVideos' }))
      return true
    case 'anyFilterMatchingSubfilters:': {
      const subRefs = readObjectArray(g, g.x(2))
      const subfilters = subRefs.map(r => (typeof r === 'number' ? g.objects.get(r)?.value : r)).filter(Boolean)
      g.ret(g.object('PHPickerFilter', { _phPickerFilter: true, kind: 'any', subfilters }))
      return true
    }
    case 'allFilterMatchingSubfilters:': {
      const subRefs = readObjectArray(g, g.x(2))
      const subfilters = subRefs.map(r => (typeof r === 'number' ? g.objects.get(r)?.value : r)).filter(Boolean)
      g.ret(g.object('PHPickerFilter', { _phPickerFilter: true, kind: 'all', subfilters }))
      return true
    }
    case 'notFilterOfSubfilter:': {
      const sub = g.x(2) ? g.objects.get(g.x(2))?.value : null
      g.ret(g.object('PHPickerFilter', { _phPickerFilter: true, kind: 'not', subfilter: sub }))
      return true
    }
    case 'isEqual:': {
      const a = g.objects.get(obj)?.value
      const b = g.objects.get(g.x(2))?.value
      g.ret(JSON.stringify(a) === JSON.stringify(b) ? 1 : 0)
      return true
    }
    case 'copy':
    case 'copyWithZone:':
    case 'retain':
    case 'autorelease':
      g.ret(obj)
      return true
    case 'release':
    case 'dealloc':
      return true
    default:
      return false
  }
}

function handlePHPickerConfiguration(g, obj, selector) {
  if (selector === 'alloc' || selector === 'new') {
    const inst = g.object('PHPickerConfiguration', null, obj)
    ensureConfiguration(g, inst)
    g.ret(inst)
    return true
  }
  const cfg = ensureConfiguration(g, obj)
  switch (selector) {
    case 'init':
      g.ret(obj)
      return true
    case 'initWithPhotoLibrary:':
      cfg.photoLibrary = g.x(2)
      g.ret(obj)
      return true
    case 'selectionLimit':
      g.ret(cfg.selectionLimit)
      return true
    case 'setSelectionLimit:':
      cfg.selectionLimit = Math.max(0, Number(BigInt.asIntN(64, g.reg(2))))
      return true
    case 'filter':
      g.ret(cfg.filter || 0)
      return true
    case 'setFilter:':
      cfg.filter = g.x(2)
      return true
    case 'preferredAssetRepresentationMode':
      g.ret(cfg.preferredAssetRepresentationMode)
      return true
    case 'setPreferredAssetRepresentationMode:':
      cfg.preferredAssetRepresentationMode = Number(BigInt.asIntN(64, g.reg(2)))
      return true
    case 'selection':
      g.ret(cfg.selection)
      return true
    case 'setSelection:':
      cfg.selection = Number(BigInt.asIntN(64, g.reg(2)))
      return true
    case 'preselectedAssetIdentifiers':
      g.ret(g.object('NSArray', cfg.preselectedAssetIdentifiers.map(id => g.object('NSString', id))))
      return true
    case 'setPreselectedAssetIdentifiers:': {
      const arr = readObjectArray(g, g.x(2))
      cfg.preselectedAssetIdentifiers = arr
        .map(item => (typeof item === 'string' ? item : readObjCString(g, item)))
        .filter(Boolean)
      return true
    }
    case 'edgesWithoutContentMargins':
      g.ret(cfg.edgesWithoutContentMargins)
      return true
    case 'setEdgesWithoutContentMargins:':
      cfg.edgesWithoutContentMargins = Number(g.reg(2))
      return true
    case 'disabledCapabilities':
      g.ret(cfg.disabledCapabilities)
      return true
    case 'setDisabledCapabilities:':
      cfg.disabledCapabilities = Number(g.reg(2))
      return true
    case 'mode':
      g.ret(cfg.mode)
      return true
    case 'setMode:':
      cfg.mode = Number(BigInt.asIntN(64, g.reg(2)))
      return true
    case 'copy':
    case 'copyWithZone:': {
      const copyRef = g.object('PHPickerConfiguration', {
        ...cfg,
        preselectedAssetIdentifiers: [...cfg.preselectedAssetIdentifiers],
      })
      g.ret(copyRef)
      return true
    }
    case 'retain':
    case 'autorelease':
      g.ret(obj)
      return true
    case 'release':
    case 'dealloc':
      return true
    default:
      return false
  }
}

function handlePHPickerViewController(g, obj, selector) {
  if (selector === 'alloc') {
    const inst = g.object('PHPickerViewController', null, obj)
    ensurePickerVC(g, inst)
    g.ret(inst)
    return true
  }
  const vc = ensurePickerVC(g, obj)
  switch (selector) {
    case 'initWithConfiguration:': {
      const srcRef = g.x(2)
      if (srcRef) {
        const srcCfg = ensureConfiguration(g, srcRef)
        vc.configurationRef = g.object('PHPickerConfiguration', {
          ...srcCfg,
          preselectedAssetIdentifiers: [...srcCfg.preselectedAssetIdentifiers],
        })
      } else {
        const defRef = g.object('PHPickerConfiguration', null)
        ensureConfiguration(g, defRef)
        vc.configurationRef = defRef
      }
      g.ret(obj)
      return true
    }
    case 'configuration': {
      if (!vc.configurationRef) {
        const defRef = g.object('PHPickerConfiguration', null)
        ensureConfiguration(g, defRef)
        vc.configurationRef = defRef
      }
      g.ret(vc.configurationRef)
      return true
    }
    case 'delegate':
      g.ret(vc.delegate || 0)
      return true
    case 'setDelegate:':
      vc.delegate = g.x(2)
      return true
    case 'present':
    case 'presentPicker':
    case 'viewWillAppear:':
    case 'viewDidAppear:': {
      presentPhotosPicker(g, obj)
      g.ret(obj)
      return true
    }
    case 'dismissViewControllerAnimated:completion:': {
      if (g._activePhotosPicker?.pickerObj === obj) {
        g._activePhotosPicker = null
        setGuestPicker(g, null)
      }
      vc.activePickerId = 0
      const completion = retainGuestBlock(g, g.x(3))
      if (completion) invokeGuestBlock(g, completion)
      g.dirty = true
      return true
    }
    case 'updatePickerUsingConfiguration:': {
      const nextCfgRef = g.x(2)
      if (nextCfgRef) {
        const nextCfg = ensureConfiguration(g, nextCfgRef)
        vc.configurationRef = g.object('PHPickerConfiguration', {
          ...nextCfg,
          preselectedAssetIdentifiers: [...nextCfg.preselectedAssetIdentifiers],
        })
      }
      return true
    }
    case 'deselectAssetsWithIdentifiers:':
    case 'moveAssetWithIdentifier:afterAssetWithIdentifier:':
      return true
    case 'retain':
    case 'autorelease':
      g.ret(obj)
      return true
    case 'release':
    case 'dealloc':
      return true
    default:
      return false
  }
}

function handlePHPickerResult(g, obj, selector) {
  const res = g.objects.get(obj)?.value
  switch (selector) {
    case 'itemProvider':
      g.ret(res?.itemProvider || 0)
      return true
    case 'assetIdentifier':
      g.ret(res?.assetIdentifier ? g.object('NSString', res.assetIdentifier) : 0)
      return true
    case 'isEqual:': {
      const other = g.objects.get(g.x(2))?.value
      g.ret(res && other && res.itemProvider === other.itemProvider && res.assetIdentifier === other.assetIdentifier ? 1 : 0)
      return true
    }
    case 'retain':
    case 'autorelease':
      g.ret(obj)
      return true
    case 'release':
    case 'dealloc':
      return true
    default:
      return false
  }
}

function handleNSItemProvider(g, obj, selector) {
  if (selector === 'alloc' || selector === 'new') {
    const inst = g.object('NSItemProvider', null, obj)
    ensureItemProvider(g, inst)
    g.ret(inst)
    return true
  }
  const state = ensureItemProvider(g, obj)
  switch (selector) {
    case 'init':
      g.ret(obj)
      return true
    case 'initWithObject:':
      populateProviderFromObject(g, state, g.x(2), null)
      g.ret(obj)
      return true
    case 'initWithItem:typeIdentifier:': {
      const typeId = readObjCString(g, g.x(3))
      populateProviderFromObject(g, state, g.x(2), typeId)
      g.ret(obj)
      return true
    }
    case 'initWithContentsOfURL:': {
      const urlStr = readObjCString(g, g.x(2))
      if (urlStr) {
        const uti = inferUTTypeForFile({ name: urlStr })
        registerRepresentation(state, {
          typeIdentifier: uti,
          bytes: encoder.encode(urlStr),
          objectRef: g.x(2),
          objectClass: 'NSURL',
          objectValue: urlStr,
        })
        state.suggestedName = extractSuggestedName(urlStr)
      }
      g.ret(obj)
      return true
    }
    case 'registeredTypeIdentifiers': {
      const ids = state.representations.map(r => g.object('NSString', r.typeIdentifier))
      g.ret(g.object('NSArray', ids))
      return true
    }
    case 'registeredContentTypes': {
      const types = state.representations
        .map(r => resolveUTType(r.typeIdentifier))
        .filter(Boolean)
        .map(entry => createUTTypeObject(g, entry))
      g.ret(g.object('NSArray', types))
      return true
    }
    case 'suggestedName':
      g.ret(state.suggestedName ? g.object('NSString', state.suggestedName) : 0)
      return true
    case 'setSuggestedName:':
      state.suggestedName = readObjCString(g, g.x(2))
      return true
    case 'hasItemConformingToTypeIdentifier:':
    case 'hasRepresentationConformingToTypeIdentifier:fileOptions:': {
      const targetId = readObjCString(g, g.x(2))
      g.ret(providerHasConformingType(state, targetId) ? 1 : 0)
      return true
    }
    case 'canLoadObjectOfClass:': {
      const clsName = g.objName(g.x(2))
      g.ret(providerCanLoadClass(state, clsName) ? 1 : 0)
      return true
    }
    case 'loadDataRepresentationForTypeIdentifier:completionHandler:': {
      const targetId = readObjCString(g, g.x(2))
      const block = retainGuestBlock(g, g.x(3))
      const rep = findMatchingRepresentation(state, targetId)
      const bytes = rep ? extractBytesFromRepresentation(rep, targetId) : null
      if (block) {
        g.workQueue.push(() => {
          if (bytes) {
            invokeGuestBlock(g, block, g.object('NSData', bytes), 0)
          } else {
            const err = makeError(g, NS_ITEM_PROVIDER_ERROR_DOMAIN, NS_ITEM_PROVIDER_ITEM_UNAVAILABLE, 'No representation conforming to ' + targetId)
            invokeGuestBlock(g, block, 0, err)
          }
        })
      }
      g.ret(makeProgress(g))
      return true
    }
    case 'loadObjectOfClass:completionHandler:': {
      const clsName = g.objName(g.x(2))
      const block = retainGuestBlock(g, g.x(3))
      if (block) {
        g.workQueue.push(() => {
          const { obj: loaded, error } = loadObjectFromProvider(g, state, clsName)
          invokeGuestBlock(g, block, loaded, error)
        })
      }
      g.ret(makeProgress(g))
      return true
    }
    case 'loadItemForTypeIdentifier:options:completionHandler:': {
      const targetId = readObjCString(g, g.x(2))
      const block = retainGuestBlock(g, g.x(4))
      const rep = findMatchingRepresentation(state, targetId)
      if (block) {
        g.workQueue.push(() => {
          if (!rep) {
            const err = makeError(g, NS_ITEM_PROVIDER_ERROR_DOMAIN, NS_ITEM_PROVIDER_ITEM_UNAVAILABLE, 'No item conforming to ' + targetId)
            invokeGuestBlock(g, block, 0, err)
            return
          }
          if (uttypeConforms(targetId || rep.typeIdentifier, 'public.image')) {
            const { obj: imgObj, error } = loadObjectFromProvider(g, state, 'UIImage')
            if (imgObj) {
              invokeGuestBlock(g, block, imgObj, 0)
              return
            }
            const bytes = extractBytesFromRepresentation(rep, targetId)
            if (bytes) {
              invokeGuestBlock(g, block, g.object('NSData', bytes), 0)
              return
            }
            invokeGuestBlock(g, block, 0, error)
            return
          }
          const bytes = extractBytesFromRepresentation(rep, targetId)
          if (bytes) {
            invokeGuestBlock(g, block, g.object('NSData', bytes), 0)
          } else {
            const err = makeError(g, NS_ITEM_PROVIDER_ERROR_DOMAIN, NS_ITEM_PROVIDER_ITEM_UNAVAILABLE, 'Item data unavailable')
            invokeGuestBlock(g, block, 0, err)
          }
        })
      }
      return true
    }
    case 'retain':
    case 'autorelease':
    case 'copy':
    case 'copyWithZone:':
      g.ret(obj)
      return true
    case 'release':
    case 'dealloc':
      return true
    default:
      return false
  }
}

function handlePhotosPickerItem(g, obj, selector) {
  const item = readPhotosPickerItem(g, obj)
  if (!item) return false
  switch (selector) {
    case 'itemIdentifier':
      g.ret(item.itemIdentifier ? g.object('NSString', item.itemIdentifier) : 0)
      return true
    case 'supportedContentTypes': {
      const refs = item.contentTypes
        .map(id => resolveUTType(id))
        .filter(Boolean)
        .map(entry => createUTTypeObject(g, entry))
      g.ret(g.object('NSArray', refs))
      return true
    }
    case 'itemProvider':
      g.ret(item.itemProvider || 0)
      return true
    case 'data':
      g.ret(g.object('NSData', item.bytes.slice()))
      return true
    case 'loadTransferableForType:': {
      const kind = resolveTransferableKind(g, g.x(2))
      const res = materializeTransferable(g, item, kind)
      if (res.pair) g.ret(res.pair[0], res.pair[1])
      else g.ret(res.handle || 0)
      return true
    }
    case 'loadTransferableForType:completionHandler:': {
      const kind = resolveTransferableKind(g, g.x(2))
      const block = retainGuestBlock(g, g.x(3))
      if (block) {
        g.workQueue.push(() => {
          const objKind = kind === 'swift_data' ? 'nsdata' : (kind === 'swift_string' ? 'nsstring' : kind)
          const res = materializeTransferable(g, item, objKind)
          invokeGuestBlock(g, block, res.handle || 0, res.error || 0)
        })
      }
      g.ret(makeProgress(g))
      return true
    }
    case 'retain':
    case 'autorelease':
    case 'copy':
    case 'copyWithZone:':
      g.ret(obj)
      return true
    case 'release':
    case 'dealloc':
      return true
    default:
      return false
  }
}

function handleNSProgress(g, obj, selector) {
  const state = g.objects.get(obj)?.value
  switch (selector) {
    case 'totalUnitCount':
      g.ret(state?.totalUnitCount ?? 1)
      return true
    case 'completedUnitCount':
      g.ret(state?.completedUnitCount ?? 1)
      return true
    case 'fractionCompleted': {
      const total = state?.totalUnitCount || 1
      const done = state?.completedUnitCount ?? 1
      g.double(0, total > 0 ? done / total : 1)
      return true
    }
    case 'isFinished':
      g.ret((state?.completedUnitCount ?? 1) >= (state?.totalUnitCount ?? 1) ? 1 : 0)
      return true
    case 'isCancelled':
      g.ret(state?.cancelled ? 1 : 0)
      return true
    case 'cancel':
      if (state) state.cancelled = true
      return true
    case 'retain':
    case 'autorelease':
      g.ret(obj)
      return true
    case 'release':
    case 'dealloc':
      return true
    default:
      return false
  }
}

export function photosUIMessage(g, obj, nameOrSelector, maybeSelector) {
  const hasName = typeof maybeSelector === 'string'
  const name = hasName ? nameOrSelector : g.objName(obj)
  const selector = hasName ? maybeSelector : nameOrSelector
  if (!isPhotosUIClass(name)) return false

  switch (name) {
    case 'PHPickerFilter':
      return handlePHPickerFilter(g, obj, selector)
    case 'PHPickerConfiguration':
      return handlePHPickerConfiguration(g, obj, selector)
    case 'PHPickerViewController':
      return handlePHPickerViewController(g, obj, selector)
    case 'PHPickerResult':
      return handlePHPickerResult(g, obj, selector)
    case 'NSItemProvider':
      return handleNSItemProvider(g, obj, selector)
    case 'PhotosPickerItem':
      return handlePhotosPickerItem(g, obj, selector)
    case 'NSProgress':
      return handleNSProgress(g, obj, selector)
    default:
      return false
  }
}

// ============================================================================
// Swift Import Dispatcher (`photosUIImport`)
// ============================================================================

export function photosUIImport(g, name) {
  if (typeof name !== 'string') return false

  // PHPickerFilter Swift static getters & combinators
  if (name === '_$s8PhotosUI14PHPickerFilterVMa') {
    const meta = typeof g.frameworkType === 'function' ? g.frameworkType('PhotosUI.PHPickerFilter', 0, 8) : g.alloc(64)
    g.ret(meta, 0)
    return true
  }
  if (name === '_$s8PhotosUI21PHPickerConfigurationVMa') {
    const meta = typeof g.frameworkType === 'function' ? g.frameworkType('PhotosUI.PHPickerConfiguration', 0, 8) : g.alloc(64)
    g.ret(meta, 0)
    return true
  }
  if (name === '_$s8PhotosUI14PHPickerFilterV6imagesACvgZ') {
    writeOutOrRet(g, g.object('PHPickerFilter', { _phPickerFilter: true, kind: 'images' }))
    return true
  }
  if (name === '_$s8PhotosUI14PHPickerFilterV6videosACvgZ') {
    writeOutOrRet(g, g.object('PHPickerFilter', { _phPickerFilter: true, kind: 'videos' }))
    return true
  }
  if (name === '_$s8PhotosUI14PHPickerFilterV10livePhotosACvgZ') {
    writeOutOrRet(g, g.object('PHPickerFilter', { _phPickerFilter: true, kind: 'livePhotos' }))
    return true
  }
  if (name === '_$s8PhotosUI14PHPickerFilterV11screenshotsACvgZ') {
    writeOutOrRet(g, g.object('PHPickerFilter', { _phPickerFilter: true, kind: 'screenshots' }))
    return true
  }
  if (name === '_$s8PhotosUI14PHPickerFilterV3any2ofACSayACG_tFZ') {
    const subRefs = readObjectArray(g, g.x(0))
    const subfilters = subRefs.map(r => (typeof r === 'number' ? g.objects.get(r)?.value : r)).filter(Boolean)
    writeOutOrRet(g, g.object('PHPickerFilter', { _phPickerFilter: true, kind: 'any', subfilters }))
    return true
  }
  if (name === '_$s8PhotosUI14PHPickerFilterV3notyA2CFZ') {
    const sub = g.x(0) ? g.objects.get(g.x(0))?.value : null
    writeOutOrRet(g, g.object('PHPickerFilter', { _phPickerFilter: true, kind: 'not', subfilter: sub }))
    return true
  }

  // PhotosPickerItem metadata
  if (
    name === '_$s015_PhotosUI_SwiftB00A10PickerItemVMa' ||
    name === '_$s15_PhotosUI_SwiftUI16PhotosPickerItemVMa' ||
    name === '_$s8PhotosUI0A10PickerItemVMa'
  ) {
    const meta = typeof g.frameworkType === 'function' ? g.frameworkType('PhotosUI.PhotosPickerItem', 0, 8) : g.alloc(64)
    g.ret(meta, 0)
    return true
  }

  // PhotosPickerItem.itemIdentifier
  if (
    name === '_$s015_PhotosUI_SwiftB00A10PickerItemV14itemIdentifierSSSgvg' ||
    name === '_$s15_PhotosUI_SwiftUI16PhotosPickerItemV14itemIdentifierSSSgvg' ||
    name === '_$s8PhotosUI0A10PickerItemV14itemIdentifierSSSgvg'
  ) {
    const item = readPhotosPickerItem(g, g.x(20)) || readPhotosPickerItem(g, g.x(0))
    g.retPair(item?.itemIdentifier ?? null)
    return true
  }

  // PhotosPickerItem.supportedContentTypes
  if (
    name === '_$s015_PhotosUI_SwiftB00A10PickerItemV21supportedContentTypesSay22UniformTypeIdentifiers6UTTypeVGvg' ||
    name === '_$s15_PhotosUI_SwiftUI16PhotosPickerItemV21supportedContentTypesSay22UniformTypeIdentifiers6UTTypeVGvg' ||
    name === '_$s8PhotosUI0A10PickerItemV21supportedContentTypesSay22UniformTypeIdentifiers6UTTypeVGvg'
  ) {
    const item = readPhotosPickerItem(g, g.x(20)) || readPhotosPickerItem(g, g.x(0))
    const refs = (item?.contentTypes ?? [])
      .map(id => resolveUTType(id))
      .filter(Boolean)
      .map(entry => createUTTypeObject(g, entry))
    g.ret(g.object('NSArray', refs))
    return true
  }

  // PhotosPickerItem.loadTransferable(type:) async throws -> T?
  if (
    name === '_$s015_PhotosUI_SwiftB00A10PickerItemV16loadTransferable4typexSgxm_tYaK04CoreG00G0RzlF' ||
    name === '_$s15_PhotosUI_SwiftUI16PhotosPickerItemV16loadTransferable4typexSgxm_tYaK16CoreTransferable0G0RzlF' ||
    name === '_$s8PhotosUI0A10PickerItemV16loadTransferable4typexSgxm_tYaK16CoreTransferable0G0RzlF'
  ) {
    const item = readPhotosPickerItem(g, g.x(20))
    const kind = resolveTransferableKind(g, g.x(0))
    g.reg(21, 0n)
    if (!item) {
      if (g.x(8)) g.put(g.x(8), 0, 0)
      g.ret(0n, 0n)
      return true
    }
    const res = materializeTransferable(g, item, kind)
    if (res.error) {
      g.reg(21, BigInt(res.error))
      if (g.x(8)) g.put(g.x(8), 0, 0)
      g.ret(0n, 0n)
      return true
    }
    if (res.pair) {
      if (g.x(8)) g.put(g.x(8), res.pair[0], res.pair[1])
      g.ret(res.pair[0], res.pair[1])
    } else {
      writeOutOrRet(g, res.handle || 0)
    }
    return true
  }

  // PhotosPickerItem.loadTransferable(type:completionHandler:) -> Progress
  if (
    name === '_$s015_PhotosUI_SwiftB00A10PickerItemV16loadTransferable4type17completionHandlerSo10NSProgressCxm_ys6ResultOyxSgs5Error_pGct04CoreG00G0RzlF' ||
    name === '_$s15_PhotosUI_SwiftUI16PhotosPickerItemV16loadTransferable4type17completionHandlerSo10NSProgressCxm_ys6ResultOyxSgs5Error_pGct16CoreTransferable0G0RzlF' ||
    name === '_$s8PhotosUI0A10PickerItemV16loadTransferable4type17completionHandlerSo10NSProgressCxm_ys6ResultOyxSgs5Error_pGct16CoreTransferable0G0RzlF'
  ) {
    const item = readPhotosPickerItem(g, g.x(20))
    const kind = resolveTransferableKind(g, g.x(0))
    const block = retainGuestBlock(g, g.x(1))
    if (block) {
      g.workQueue.push(() => {
        if (!item) {
          const err = makeError(g, NS_ITEM_PROVIDER_ERROR_DOMAIN, NS_ITEM_PROVIDER_ITEM_UNAVAILABLE, 'Missing PhotosPickerItem')
          invokeGuestBlock(g, block, 0, err)
          return
        }
        const objKind = kind === 'swift_data' ? 'nsdata' : (kind === 'swift_string' ? 'nsstring' : kind)
        const res = materializeTransferable(g, item, objKind)
        invokeGuestBlock(g, block, res.handle || 0, res.error || 0)
      })
    }
    g.ret(makeProgress(g))
    return true
  }

  return false
}
