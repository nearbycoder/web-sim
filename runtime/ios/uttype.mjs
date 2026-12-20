// iOS UniformTypeIdentifiers (UTType) runtime: built-in Apple UTI catalog,
// conformance DAG, dynamic UTI synthesis, ObjC UTType selectors, Swift mangled
// UniformTypeIdentifiers.UTType APIs, and C _UTType* constants.

export const UT_TAG_CLASS_FILENAME_EXTENSION = 'public.filename-extension'
export const UT_TAG_CLASS_MIME_TYPE = 'public.mime-type'

const UTTYPE_CLASSES = new Set([
  'UTType',
  '_UTCoreType',
  '_UTRuntimeConstantType',
  '_UTConstantType',
])

// Built-in Apple UTI specifications in priority order for tag resolution.
const BUILTIN_SPECS = [
  // Abstract roots
  ['public.item', [], [], [], 'Item'],
  ['public.content', [], [], [], 'Content'],
  ['public.data', ['public.item'], [], [], 'Data'],
  ['public.composite-content', ['public.content'], [], [], 'Composite content'],

  // Text & structured text
  ['public.text', ['public.data', 'public.content'], [], [], 'Text'],
  ['public.plain-text', ['public.text'], ['txt', 'text'], ['text/plain'], 'Plain text'],
  ['public.utf8-plain-text', ['public.plain-text'], ['txt'], ['text/plain'], 'UTF-8 plain text'],
  ['public.utf16-external-plain-text', ['public.plain-text'], [], [], 'UTF-16 external plain text'],
  ['public.utf16-plain-text', ['public.plain-text'], [], [], 'UTF-16 plain text'],
  ['public.rtf', ['public.text'], ['rtf'], ['text/rtf', 'application/rtf'], 'Rich Text Format'],
  ['public.html', ['public.text'], ['html', 'htm'], ['text/html'], 'HTML'],
  ['public.xml', ['public.text'], ['xml'], ['application/xml', 'text/xml'], 'XML'],
  ['public.json', ['public.text'], ['json'], ['application/json'], 'JSON'],
  ['public.yaml', ['public.text'], ['yaml', 'yml'], ['application/x-yaml', 'text/yaml', 'application/yaml'], 'YAML'],
  ['public.delimited-values-text', ['public.text'], [], [], 'Delimited values text'],
  ['public.comma-separated-values-text', ['public.delimited-values-text', 'public.plain-text'], ['csv'], ['text/csv'], 'Comma-separated values'],
  ['public.tab-separated-values-text', ['public.delimited-values-text', 'public.plain-text'], ['tsv'], ['text/tab-separated-values'], 'Tab-separated values'],
  ['net.daringfireball.markdown', ['public.plain-text'], ['md', 'markdown', 'mdown'], ['text/markdown'], 'Markdown'],
  ['public.log', ['public.plain-text'], ['log'], [], 'Log'],

  // Source code
  ['public.source-code', ['public.plain-text'], [], [], 'Source code'],
  ['public.swift-source', ['public.source-code'], ['swift'], ['text/x-swift'], 'Swift source'],
  ['public.c-source', ['public.source-code'], ['c'], ['text/x-c'], 'C source'],
  ['public.c-header', ['public.source-code'], ['h'], ['text/x-c-header'], 'C header'],
  ['public.objective-c-source', ['public.source-code'], ['m'], [], 'Objective-C source'],
  ['public.python-script', ['public.source-code'], ['py'], ['text/x-python'], 'Python script'],
  ['com.netscape.javascript-source', ['public.source-code'], ['js', 'mjs', 'cjs'], ['text/javascript', 'application/javascript'], 'JavaScript source'],

  // Images
  ['public.image', ['public.data', 'public.content'], [], [], 'Image'],
  ['public.png', ['public.image'], ['png'], ['image/png'], 'PNG image'],
  ['public.jpeg', ['public.image'], ['jpeg', 'jpg', 'jpe'], ['image/jpeg', 'image/jpg'], 'JPEG image'],
  ['com.compuserve.gif', ['public.image'], ['gif'], ['image/gif'], 'GIF image'],
  ['org.webmproject.webp', ['public.image'], ['webp'], ['image/webp'], 'WebP image'],
  ['public.heif-standard', ['public.image'], [], [], 'HEIF image'],
  ['public.heic', ['public.heif-standard'], ['heic'], ['image/heic'], 'HEIC image'],
  ['public.heif', ['public.heif-standard'], ['heif'], ['image/heif'], 'HEIF image'],
  ['public.svg-image', ['public.image', 'public.xml'], ['svg', 'svgz'], ['image/svg+xml'], 'SVG image'],
  ['public.tiff', ['public.image'], ['tiff', 'tif'], ['image/tiff'], 'TIFF image'],
  ['com.microsoft.bmp', ['public.image'], ['bmp'], ['image/bmp'], 'BMP image'],
  ['com.microsoft.ico', ['public.image'], ['ico'], ['image/x-icon', 'image/vnd.microsoft.icon'], 'ICO image'],
  ['com.apple.live-photo', ['public.content', 'public.item'], [], [], 'Live Photo'],

  // Documents
  ['com.adobe.pdf', ['public.data', 'public.composite-content'], ['pdf'], ['application/pdf'], 'PDF document'],

  // Audiovisual, audio & video
  ['public.audiovisual-content', ['public.data', 'public.content'], [], [], 'Audiovisual content'],
  ['public.audio', ['public.audiovisual-content'], [], [], 'Audio'],
  ['public.mp3', ['public.audio'], ['mp3'], ['audio/mpeg', 'audio/mp3'], 'MP3 audio'],
  ['public.mpeg-4-audio', ['public.audio'], ['m4a'], ['audio/mp4', 'audio/x-m4a', 'audio/m4a'], 'MPEG-4 audio'],
  ['com.microsoft.waveform-audio', ['public.audio'], ['wav', 'wave'], ['audio/wav', 'audio/wave', 'audio/x-wav'], 'WAV audio'],
  ['public.aiff-audio', ['public.audio'], ['aiff', 'aif', 'aifc'], ['audio/aiff', 'audio/x-aiff'], 'AIFF audio'],
  ['org.xiph.flac', ['public.audio'], ['flac'], ['audio/flac'], 'FLAC audio'],
  ['public.movie', ['public.audiovisual-content'], [], [], 'Movie'],
  ['public.video', ['public.movie'], [], [], 'Video'],
  ['public.mpeg-4', ['public.movie'], ['mp4', 'm4v'], ['video/mp4'], 'MPEG-4 movie'],
  ['com.apple.quicktime-movie', ['public.movie'], ['mov', 'qt'], ['video/quicktime'], 'QuickTime movie'],
  ['public.avi', ['public.movie'], ['avi'], ['video/x-msvideo'], 'AVI movie'],

  // Archives
  ['public.archive', ['public.data'], [], [], 'Archive'],
  ['public.zip-archive', ['public.archive'], ['zip'], ['application/zip'], 'ZIP archive'],
  ['org.gnu.gnu-zip-archive', ['public.data', 'public.archive'], ['gz', 'gzip'], ['application/gzip', 'application/x-gzip'], 'GZIP archive'],
  ['public.tar-archive', ['public.archive'], ['tar'], ['application/x-tar'], 'TAR archive'],

  // Directories & packages
  ['public.directory', ['public.item'], [], [], 'Directory'],
  ['public.folder', ['public.directory'], [], [], 'Folder'],
  ['com.apple.package', ['public.directory'], [], [], 'Package'],
  ['public.rtfd', ['public.composite-content', 'com.apple.package'], ['rtfd'], [], 'RTFD document'],

  // URLs
  ['public.url', ['public.data'], [], [], 'URL'],
  ['public.file-url', ['public.url'], [], [], 'File URL'],

  // Contacts, calendar, office, databases, fonts, 3D, plists
  ['public.vcard', ['public.text'], ['vcf', 'vcard'], ['text/vcard', 'text/x-vcard'], 'vCard'],
  ['public.calendar-event', ['public.text'], ['ics'], ['text/calendar'], 'Calendar event'],
  ['public.spreadsheet', ['public.content', 'public.data'], [], [], 'Spreadsheet'],
  ['public.presentation', ['public.composite-content', 'public.data'], [], [], 'Presentation'],
  ['public.database', ['public.data'], ['db', 'sqlite', 'sqlite3'], ['application/vnd.sqlite3'], 'Database'],
  ['public.font', ['public.data'], [], [], 'Font'],
  ['public.truetype-font', ['public.font'], ['ttf'], ['font/ttf'], 'TrueType font'],
  ['public.opentype-font', ['public.font'], ['otf'], ['font/otf'], 'OpenType font'],
  ['public.3d-content', ['public.content', 'public.data'], [], [], '3D content'],
  ['com.pixar.universal-scene-description', ['public.3d-content'], ['usd', 'usda', 'usdc'], ['model/vnd.usd'], 'Universal Scene Description'],
  ['com.pixar.universal-scene-description-mobile', ['public.3d-content', 'public.archive'], ['usdz'], ['model/vnd.usdz+zip'], 'USDZ 3D model'],
  ['com.apple.property-list', ['public.data'], ['plist'], ['application/x-plist'], 'Property list'],
  ['com.apple.xml-property-list', ['public.xml', 'com.apple.property-list'], ['plist'], [], 'XML property list'],
]

function makeCatalogEntry(identifier, supertypes, extensions, mimeTypes, localizedDescription, opts = {}) {
  const exts = Object.freeze([...extensions])
  const mimes = Object.freeze([...mimeTypes])
  const supers = Object.freeze([...supertypes])
  return Object.freeze({
    identifier,
    supertypes: supers,
    extensions: exts,
    mimeTypes: mimes,
    preferredFilenameExtension: exts[0] ?? null,
    preferredMIMEType: mimes[0] ?? null,
    localizedDescription: localizedDescription ?? null,
    isPublic: opts.isPublic ?? identifier.startsWith('public.'),
    isDeclared: opts.isDeclared ?? true,
    isDynamic: opts.isDynamic ?? false,
  })
}

const catalogObj = Object.create(null)
const extIndex = new Map()
const mimeIndex = new Map()

for (const [id, supers, exts, mimes, desc] of BUILTIN_SPECS) {
  const entry = makeCatalogEntry(id, supers, exts, mimes, desc)
  catalogObj[id] = entry
  for (const ext of exts) {
    const key = ext.toLowerCase()
    if (!extIndex.has(key)) extIndex.set(key, [])
    extIndex.get(key).push(entry)
  }
  for (const mime of mimes) {
    const key = mime.toLowerCase()
    if (!mimeIndex.has(key)) mimeIndex.set(key, [])
    mimeIndex.get(key).push(entry)
  }
}

export const UTTYPE_CATALOG = Object.freeze(catalogObj)

// Dynamic & custom declared type registry (deterministic across lookups).
const dynamicRegistry = new Map()
const declaredRegistry = new Map()

function lookupEntry(id) {
  if (!id || typeof id !== 'string') return null
  return UTTYPE_CATALOG[id] ?? declaredRegistry.get(id) ?? dynamicRegistry.get(id) ?? null
}

// Deterministic base32-like slug for dynamic UTIs (`dyn.a...`).
const DYN_ALPHABET = 'abcdefghkmnpqrstuvwxyz0123456789'
function encodeDynamicSlug(payload) {
  const bytes = new TextEncoder().encode(payload)
  let out = 'dyn.a'
  let acc = 0
  let bits = 0
  for (let i = 0; i < bytes.length; i++) {
    acc = (acc << 8) | bytes[i]
    bits += 8
    while (bits >= 5) {
      bits -= 5
      out += DYN_ALPHABET[(acc >> bits) & 31]
    }
  }
  if (bits > 0) {
    out += DYN_ALPHABET[(acc << (5 - bits)) & 31]
  }
  return out
}

function normalizeExt(raw) {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim().replace(/^\.+/, '').toLowerCase()
  if (!trimmed || trimmed.includes('/') || trimmed.includes('\\')) return ''
  return trimmed
}

function normalizeMime(raw) {
  if (typeof raw !== 'string') return ''
  const main = raw.split(';')[0].trim().toLowerCase()
  if (!main || !main.includes('/')) return ''
  return main
}

function normalizeId(raw) {
  if (!raw) return null
  if (typeof raw === 'string') return raw.trim() || null
  if (typeof raw === 'object' && typeof raw.identifier === 'string') return raw.identifier.trim() || null
  return null
}

function synthesizeDynamicUTType(tag, tagClass, conformingToId) {
  const parentId = normalizeId(conformingToId) || 'public.data'
  const payload = `${tagClass}=${tag};super=${parentId}`
  const id = encodeDynamicSlug(payload)
  const existing = dynamicRegistry.get(id)
  if (existing) return existing
  const exts = tagClass === UT_TAG_CLASS_FILENAME_EXTENSION ? [tag] : []
  const mimes = tagClass === UT_TAG_CLASS_MIME_TYPE ? [tag] : []
  const entry = makeCatalogEntry(id, [parentId], exts, mimes, null, {
    isPublic: false,
    isDeclared: false,
    isDynamic: true,
  })
  dynamicRegistry.set(id, entry)
  return entry
}

function registerDeclaredUTType(identifier, conformingToId) {
  const id = normalizeId(identifier)
  if (!id) return null
  if (UTTYPE_CATALOG[id]) return UTTYPE_CATALOG[id]
  const parentId = normalizeId(conformingToId)
  const existing = declaredRegistry.get(id)
  if (existing && (!parentId || existing.supertypes.includes(parentId))) return existing
  const supers = parentId ? [parentId] : (existing?.supertypes ?? ['public.data'])
  const entry = makeCatalogEntry(id, supers, existing?.extensions ?? [], existing?.mimeTypes ?? [], existing?.localizedDescription ?? null, {
    isPublic: id.startsWith('public.'),
    isDeclared: true,
    isDynamic: false,
  })
  declaredRegistry.set(id, entry)
  return entry
}

/**
 * Check whether `id` conforms to `ancestorId` in the UTI conformance DAG.
 * Reflexive (`uttypeConforms(x, x) === true`) and transitive.
 */
export function uttypeConforms(id, ancestorId) {
  const a = normalizeId(id)
  const b = normalizeId(ancestorId)
  if (!a || !b) return false
  if (a === b) return true
  const visited = new Set([a])
  const queue = [a]
  while (queue.length > 0) {
    const cur = queue.shift()
    const entry = lookupEntry(cur)
    if (!entry) {
      if (cur.startsWith('dyn.') && !visited.has('public.data')) {
        if (b === 'public.data') return true
        visited.add('public.data')
        queue.push('public.data')
      }
      continue
    }
    for (const sup of entry.supertypes) {
      if (sup === b) return true
      if (!visited.has(sup)) {
        visited.add(sup)
        queue.push(sup)
      }
    }
  }
  return false
}

function collectAllSupertypes(id) {
  const a = normalizeId(id)
  if (!a) return []
  const visited = new Set([a])
  const result = []
  const queue = [a]
  while (queue.length > 0) {
    const cur = queue.shift()
    const entry = lookupEntry(cur)
    const supers = entry?.supertypes ?? (cur.startsWith('dyn.') ? ['public.data'] : [])
    for (const sup of supers) {
      if (!visited.has(sup)) {
        visited.add(sup)
        const supEntry = lookupEntry(sup)
        if (supEntry) result.push(supEntry)
        queue.push(sup)
      }
    }
  }
  return result
}

function findMatchingTypesByTag(tag, tagClass, conformingToId) {
  const parentId = normalizeId(conformingToId)
  let candidates = []
  if (tagClass === UT_TAG_CLASS_FILENAME_EXTENSION) {
    const ext = normalizeExt(tag)
    if (!ext) return []
    candidates = extIndex.get(ext) ?? []
  } else if (tagClass === UT_TAG_CLASS_MIME_TYPE) {
    const mime = normalizeMime(tag)
    if (!mime) return []
    candidates = mimeIndex.get(mime) ?? []
  } else {
    return []
  }
  if (!parentId) return candidates
  return candidates.filter(entry => uttypeConforms(entry.identifier, parentId))
}

function resolveByTag(tag, tagClass, conformingToId) {
  if (tagClass === UT_TAG_CLASS_FILENAME_EXTENSION) {
    const ext = normalizeExt(tag)
    if (!ext) return null
    const matches = findMatchingTypesByTag(ext, tagClass, conformingToId)
    if (matches.length > 0) return matches[0]
    return synthesizeDynamicUTType(ext, tagClass, conformingToId)
  }
  if (tagClass === UT_TAG_CLASS_MIME_TYPE) {
    const mime = normalizeMime(tag)
    if (!mime) return null
    const matches = findMatchingTypesByTag(mime, tagClass, conformingToId)
    if (matches.length > 0) return matches[0]
    return synthesizeDynamicUTType(mime, tagClass, conformingToId)
  }
  if (typeof tag === 'string' && tag.trim() && typeof tagClass === 'string' && tagClass.trim()) {
    return synthesizeDynamicUTType(tag.trim(), tagClass.trim(), conformingToId)
  }
  return null
}

/**
 * Resolve a UTType catalog/dynamic entry from an identifier string or spec object:
 * - `'public.png'` -> catalog entry
 * - `{ identifier }` -> lookup by identifier
 * - `{ filenameExtension, conformingTo? }` / `{ ext, conformingTo? }` -> extension lookup or dynamic UTI
 * - `{ mimeType, conformingTo? }` / `{ mime, conformingTo? }` -> MIME lookup or dynamic UTI
 * - `{ tag, tagClass, conformingTo? }` -> generic tag lookup or dynamic UTI
 */
export function resolveUTType(spec) {
  if (!spec) return null
  if (typeof spec === 'string') {
    const id = spec.trim()
    if (!id) return null
    const found = lookupEntry(id)
    if (found) return found
    if (id.startsWith('dyn.')) {
      const entry = makeCatalogEntry(id, ['public.data'], [], [], null, {
        isPublic: false,
        isDeclared: false,
        isDynamic: true,
      })
      dynamicRegistry.set(id, entry)
      return entry
    }
    return null
  }
  if (typeof spec === 'object') {
    if (spec.identifier && !spec.filenameExtension && !spec.ext && !spec.mimeType && !spec.mime && !spec.tag) {
      return resolveUTType(spec.identifier)
    }
    if (spec.filenameExtension !== undefined || spec.ext !== undefined) {
      return resolveByTag(spec.filenameExtension ?? spec.ext, UT_TAG_CLASS_FILENAME_EXTENSION, spec.conformingTo)
    }
    if (spec.mimeType !== undefined || spec.mime !== undefined) {
      return resolveByTag(spec.mimeType ?? spec.mime, UT_TAG_CLASS_MIME_TYPE, spec.conformingTo)
    }
    if (spec.tag !== undefined && spec.tagClass !== undefined) {
      return resolveByTag(spec.tag, spec.tagClass, spec.conformingTo)
    }
  }
  return null
}

export function isUTTypeClass(name) {
  return typeof name === 'string' && UTTYPE_CLASSES.has(name)
}

export function createUTTypeObject(g, entry) {
  if (!entry) return 0
  if (!g._uttypeObjects) g._uttypeObjects = new Map()
  const cached = g._uttypeObjects.get(entry.identifier)
  if (cached && g.objects.has(cached)) return cached
  const ref = g.object('UTType', entry)
  g._uttypeObjects.set(entry.identifier, ref)
  return ref
}

function readUTTypeArg(g, raw) {
  if (!raw) return null
  const direct = g.objects.get(raw)
  if (direct && isUTTypeClass(direct.name) && direct.value) return direct.value
  if (typeof g.ptr === 'function') {
    try {
      const deref = g.ptr(raw)
      const indirect = deref ? g.objects.get(deref) : null
      if (indirect && isUTTypeClass(indirect.name) && indirect.value) return indirect.value
    } catch {
      // ignore unmapped pointer
    }
  }
  return null
}

function readObjCString(g, ptr) {
  if (!ptr) return null
  const val = g.objects.get(ptr)?.value
  return typeof val === 'string' ? val : null
}

function writeOutOrRet(g, handle) {
  if (g.x(8)) g.put(g.x(8), handle)
  g.ret(handle)
}

function hashString(str) {
  let h = 2166136261
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

// ============================================================================
// Swift Static Property Table & C Constants Table
// ============================================================================

const SWIFT_STATIC_UTTYPES = {
  item: 'public.item',
  content: 'public.content',
  compositeContent: 'public.composite-content',
  data: 'public.data',
  text: 'public.text',
  plainText: 'public.plain-text',
  utf8PlainText: 'public.utf8-plain-text',
  utf16ExternalPlainText: 'public.utf16-external-plain-text',
  utf16PlainText: 'public.utf16-plain-text',
  rtf: 'public.rtf',
  rtfd: 'public.rtfd',
  html: 'public.html',
  xml: 'public.xml',
  json: 'public.json',
  yaml: 'public.yaml',
  sourceCode: 'public.source-code',
  swiftSource: 'public.swift-source',
  cSource: 'public.c-source',
  cHeader: 'public.c-header',
  objectiveCSource: 'public.objective-c-source',
  pythonScript: 'public.python-script',
  javaScript: 'com.netscape.javascript-source',
  delimitedText: 'public.delimited-values-text',
  commaSeparatedText: 'public.comma-separated-values-text',
  tabSeparatedText: 'public.tab-separated-values-text',
  log: 'public.log',
  image: 'public.image',
  png: 'public.png',
  jpeg: 'public.jpeg',
  gif: 'com.compuserve.gif',
  webP: 'org.webmproject.webp',
  heic: 'public.heic',
  heif: 'public.heif',
  svg: 'public.svg-image',
  tiff: 'public.tiff',
  bmp: 'com.microsoft.bmp',
  ico: 'com.microsoft.ico',
  livePhoto: 'com.apple.live-photo',
  pdf: 'com.adobe.pdf',
  audiovisualContent: 'public.audiovisual-content',
  audio: 'public.audio',
  mp3: 'public.mp3',
  mpeg4Audio: 'public.mpeg-4-audio',
  wav: 'com.microsoft.waveform-audio',
  aiff: 'public.aiff-audio',
  movie: 'public.movie',
  video: 'public.video',
  mpeg4Movie: 'public.mpeg-4',
  quickTimeMovie: 'com.apple.quicktime-movie',
  avi: 'public.avi',
  archive: 'public.archive',
  zip: 'public.zip-archive',
  gzip: 'org.gnu.gnu-zip-archive',
  directory: 'public.directory',
  folder: 'public.folder',
  package: 'com.apple.package',
  url: 'public.url',
  fileURL: 'public.file-url',
  vCard: 'public.vcard',
  calendarEvent: 'public.calendar-event',
  spreadsheet: 'public.spreadsheet',
  presentation: 'public.presentation',
  database: 'public.database',
  font: 'public.font',
  threeDContent: 'public.3d-content',
  usd: 'com.pixar.universal-scene-description',
  usdz: 'com.pixar.universal-scene-description-mobile',
  propertyList: 'com.apple.property-list',
  xmlPropertyList: 'com.apple.xml-property-list',
}

const SWIFT_STATIC_SYMBOL_MAP = new Map()
for (const [prop, id] of Object.entries(SWIFT_STATIC_UTTYPES)) {
  const sym = `_$s22UniformTypeIdentifiers6UTTypeV${prop.length}${prop}ACvgZ`
  SWIFT_STATIC_SYMBOL_MAP.set(sym, id)
}

const C_UTTYPE_CONSTANTS = {
  _UTTypeItem: 'public.item',
  _UTTypeContent: 'public.content',
  _UTTypeCompositeContent: 'public.composite-content',
  _UTTypeData: 'public.data',
  _UTTypeText: 'public.text',
  _UTTypePlainText: 'public.plain-text',
  _UTTypeUTF8PlainText: 'public.utf8-plain-text',
  _UTTypeUTF16ExternalPlainText: 'public.utf16-external-plain-text',
  _UTTypeUTF16PlainText: 'public.utf16-plain-text',
  _UTTypeRTF: 'public.rtf',
  _UTTypeRTFD: 'public.rtfd',
  _UTTypeHTML: 'public.html',
  _UTTypeXML: 'public.xml',
  _UTTypeJSON: 'public.json',
  _UTTypeYAML: 'public.yaml',
  _UTTypeSourceCode: 'public.source-code',
  _UTTypeSwiftSource: 'public.swift-source',
  _UTTypeCSource: 'public.c-source',
  _UTTypeCHeader: 'public.c-header',
  _UTTypeObjectiveCSource: 'public.objective-c-source',
  _UTTypePythonScript: 'public.python-script',
  _UTTypeJavaScript: 'com.netscape.javascript-source',
  _UTTypeDelimitedText: 'public.delimited-values-text',
  _UTTypeCommaSeparatedText: 'public.comma-separated-values-text',
  _UTTypeTabSeparatedText: 'public.tab-separated-values-text',
  _UTTypeLog: 'public.log',
  _UTTypeImage: 'public.image',
  _UTTypePNG: 'public.png',
  _UTTypeJPEG: 'public.jpeg',
  _UTTypeGIF: 'com.compuserve.gif',
  _UTTypeWebP: 'org.webmproject.webp',
  _UTTypeHEIC: 'public.heic',
  _UTTypeHEIF: 'public.heif',
  _UTTypeSVG: 'public.svg-image',
  _UTTypeTIFF: 'public.tiff',
  _UTTypeBMP: 'com.microsoft.bmp',
  _UTTypeICO: 'com.microsoft.ico',
  _UTTypeLivePhoto: 'com.apple.live-photo',
  _UTTypePDF: 'com.adobe.pdf',
  _UTTypeAudiovisualContent: 'public.audiovisual-content',
  _UTTypeAudio: 'public.audio',
  _UTTypeMP3: 'public.mp3',
  _UTTypeMPEG4Audio: 'public.mpeg-4-audio',
  _UTTypeWAV: 'com.microsoft.waveform-audio',
  _UTTypeAIFF: 'public.aiff-audio',
  _UTTypeMovie: 'public.movie',
  _UTTypeVideo: 'public.video',
  _UTTypeMPEG4Movie: 'public.mpeg-4',
  _UTTypeQuickTimeMovie: 'com.apple.quicktime-movie',
  _UTTypeAVI: 'public.avi',
  _UTTypeArchive: 'public.archive',
  _UTTypeZIP: 'public.zip-archive',
  _UTTypeGZIP: 'org.gnu.gnu-zip-archive',
  _UTTypeDirectory: 'public.directory',
  _UTTypeFolder: 'public.folder',
  _UTTypePackage: 'com.apple.package',
  _UTTypeURL: 'public.url',
  _UTTypeFileURL: 'public.file-url',
  _UTTypeVCard: 'public.vcard',
  _UTTypeCalendarEvent: 'public.calendar-event',
  _UTTypeSpreadsheet: 'public.spreadsheet',
  _UTTypePresentation: 'public.presentation',
  _UTTypeDatabase: 'public.database',
  _UTTypeFont: 'public.font',
  _UTType3DContent: 'public.3d-content',
  _UTTypeUSD: 'com.pixar.universal-scene-description',
  _UTTypeUSDZ: 'com.pixar.universal-scene-description-mobile',
  _UTTypePropertyList: 'com.apple.property-list',
  _UTTypeXMLPropertyList: 'com.apple.xml-property-list',
}

const SWIFT_UTTYPE_METHODS = [
  '_$s22UniformTypeIdentifiers6UTTypeVMa',
  // Initializers
  '_$s22UniformTypeIdentifiers6UTTypeVyACSgSScfC',
  '_$s22UniformTypeIdentifiers6UTTypeV17filenameExtension12conformingToACSgSS_ACtcfC',
  '_$s22UniformTypeIdentifiers6UTTypeV17filenameExtension12conformingToACSgSS_ACtcfcfA0_',
  '_$s22UniformTypeIdentifiers6UTTypeV17filenameExtensionACSgSS_tcfC',
  '_$s22UniformTypeIdentifiers6UTTypeV8mimeType12conformingToACSgSS_ACtcfC',
  '_$s22UniformTypeIdentifiers6UTTypeV8mimeType12conformingToACSgSS_ACtcfcfA0_',
  '_$s22UniformTypeIdentifiers6UTTypeV8mimeTypeACSgSS_tcfC',
  '_$s22UniformTypeIdentifiers6UTTypeV3tag0D5Class12conformingToACSgSS_AA05UTTagE0VACSgtcfC',
  '_$s22UniformTypeIdentifiers6UTTypeV10exportedAs12conformingToACSS_ACSgtcfC',
  '_$s22UniformTypeIdentifiers6UTTypeV10exportedAsACSS_tcfC',
  '_$s22UniformTypeIdentifiers6UTTypeV10importedAs12conformingToACSS_ACSgtcfC',
  '_$s22UniformTypeIdentifiers6UTTypeV10importedAsACSS_tcfC',
  // Properties & conformance
  '_$s22UniformTypeIdentifiers6UTTypeV10identifierSSvg',
  '_$s22UniformTypeIdentifiers6UTTypeV26preferredFilenameExtensionSSSgvg',
  '_$s22UniformTypeIdentifiers6UTTypeV17preferredMIMETypeSSSgvg',
  '_$s22UniformTypeIdentifiers6UTTypeV20localizedDescriptionSSSgvg',
  '_$s22UniformTypeIdentifiers6UTTypeV8conforms2toSbAC_tF',
  '_$s22UniformTypeIdentifiers6UTTypeV9isSubtype2ofSbAC_tF',
  '_$s22UniformTypeIdentifiers6UTTypeV11isSupertype2ofSbAC_tF',
  '_$s22UniformTypeIdentifiers6UTTypeV10isDeclaredSbvg',
  '_$s22UniformTypeIdentifiers6UTTypeV9isDynamicSbvg',
  '_$s22UniformTypeIdentifiers6UTTypeV8isPublicSbvg',
  '_$s22UniformTypeIdentifiers6UTTypeV10supertypesShyACGvg',
  '_$s22UniformTypeIdentifiers6UTTypeV2eeoiySbAC_ACtFZ',
  '_$s22UniformTypeIdentifiers6UTTypeV19_bridgeToObjectiveCSoABCyF',
  '_$s22UniformTypeIdentifiers6UTTypeV36_unconditionallyBridgeFromObjectiveCyACSoABCSgFZ',
]

export const uttypeHostNames = new Set([
  ...UTTYPE_CLASSES,
  ...SWIFT_STATIC_SYMBOL_MAP.keys(),
  ...SWIFT_UTTYPE_METHODS,
  ...Object.keys(C_UTTYPE_CONSTANTS),
  '_UTTagClassFilenameExtension',
  '_UTTagClassMIMEType',
])

// ============================================================================
// Objective-C Message Handler (`uttypeMessage`)
// ============================================================================

export function uttypeMessage(g, obj, nameOrSelector, maybeSelector) {
  const hasName = typeof maybeSelector === 'string'
  const name = hasName ? nameOrSelector : g.objName(obj)
  const selector = hasName ? maybeSelector : nameOrSelector
  if (!isUTTypeClass(name)) return false

  // Lifecycle / class basics
  if (selector === 'alloc' || selector === 'new') {
    g.ret(g.object('UTType', null, obj))
    return true
  }
  if (selector === 'retain' || selector === 'autorelease' || selector === 'copy' || selector === 'copyWithZone:') {
    g.ret(obj)
    return true
  }
  if (selector === 'release' || selector === 'dealloc') {
    return true
  }

  // Class factory selectors
  switch (selector) {
    case 'typeWithIdentifier:': {
      const id = readObjCString(g, g.x(2))
      const entry = resolveUTType(id)
      g.ret(entry ? createUTTypeObject(g, entry) : 0)
      return true
    }
    case 'typeWithFilenameExtension:': {
      const ext = readObjCString(g, g.x(2))
      const entry = resolveUTType({ filenameExtension: ext })
      g.ret(entry ? createUTTypeObject(g, entry) : 0)
      return true
    }
    case 'typeWithFilenameExtension:conformingToType:': {
      const ext = readObjCString(g, g.x(2))
      const parent = readUTTypeArg(g, g.x(3))
      const entry = resolveUTType({ filenameExtension: ext, conformingTo: parent?.identifier })
      g.ret(entry ? createUTTypeObject(g, entry) : 0)
      return true
    }
    case 'typeWithMIMEType:': {
      const mime = readObjCString(g, g.x(2))
      const entry = resolveUTType({ mimeType: mime })
      g.ret(entry ? createUTTypeObject(g, entry) : 0)
      return true
    }
    case 'typeWithMIMEType:conformingToType:': {
      const mime = readObjCString(g, g.x(2))
      const parent = readUTTypeArg(g, g.x(3))
      const entry = resolveUTType({ mimeType: mime, conformingTo: parent?.identifier })
      g.ret(entry ? createUTTypeObject(g, entry) : 0)
      return true
    }
    case 'typeWithTag:tagClass:conformingToType:': {
      const tag = readObjCString(g, g.x(2))
      const tagClass = readObjCString(g, g.x(3))
      const parent = readUTTypeArg(g, g.x(4))
      const entry = resolveUTType({ tag, tagClass, conformingTo: parent?.identifier })
      g.ret(entry ? createUTTypeObject(g, entry) : 0)
      return true
    }
    case 'typesWithTag:tagClass:conformingToType:': {
      const tag = readObjCString(g, g.x(2))
      const tagClass = readObjCString(g, g.x(3))
      const parent = readUTTypeArg(g, g.x(4))
      const matches = findMatchingTypesByTag(tag, tagClass, parent?.identifier)
      g.ret(g.object('NSArray', matches.map(e => createUTTypeObject(g, e))))
      return true
    }
    case 'exportedTypeWithIdentifier:':
    case 'exportedTypeWithIdentifier:conformingToType:': {
      const id = readObjCString(g, g.x(2))
      const parent = selector.endsWith('conformingToType:') ? readUTTypeArg(g, g.x(3)) : null
      const entry = registerDeclaredUTType(id, parent?.identifier)
      g.ret(entry ? createUTTypeObject(g, entry) : 0)
      return true
    }
    case 'importedTypeWithIdentifier:':
    case 'importedTypeWithIdentifier:conformingToType:': {
      const id = readObjCString(g, g.x(2))
      const parent = selector.endsWith('conformingToType:') ? readUTTypeArg(g, g.x(3)) : null
      const entry = registerDeclaredUTType(id, parent?.identifier)
      g.ret(entry ? createUTTypeObject(g, entry) : 0)
      return true
    }
  }

  // Instance selectors
  const entry = g.objects.get(obj)?.value
  if (!entry || typeof entry !== 'object' || !entry.identifier) return false

  switch (selector) {
    case 'identifier':
    case 'description':
    case 'debugDescription':
      g.ret(g.object('NSString', entry.identifier))
      return true
    case 'preferredFilenameExtension':
      g.ret(entry.preferredFilenameExtension ? g.object('NSString', entry.preferredFilenameExtension) : 0)
      return true
    case 'preferredMIMEType':
      g.ret(entry.preferredMIMEType ? g.object('NSString', entry.preferredMIMEType) : 0)
      return true
    case 'localizedDescription':
      g.ret(entry.localizedDescription ? g.object('NSString', entry.localizedDescription) : 0)
      return true
    case 'conformsToType:': {
      const other = readUTTypeArg(g, g.x(2))
      g.ret(other && uttypeConforms(entry.identifier, other.identifier) ? 1 : 0)
      return true
    }
    case 'isSubtypeOfType:': {
      const other = readUTTypeArg(g, g.x(2))
      g.ret(other && entry.identifier !== other.identifier && uttypeConforms(entry.identifier, other.identifier) ? 1 : 0)
      return true
    }
    case 'isSupertypeOfType:': {
      const other = readUTTypeArg(g, g.x(2))
      g.ret(other && entry.identifier !== other.identifier && uttypeConforms(other.identifier, entry.identifier) ? 1 : 0)
      return true
    }
    case 'isDeclared':
      g.ret(entry.isDeclared ? 1 : 0)
      return true
    case 'isDynamic':
      g.ret(entry.isDynamic ? 1 : 0)
      return true
    case 'isPublicType':
      g.ret(entry.isPublic ? 1 : 0)
      return true
    case 'supertypes': {
      const supers = collectAllSupertypes(entry.identifier)
      g.ret(g.object('NSSet', supers.map(e => createUTTypeObject(g, e))))
      return true
    }
    case 'tags': {
      const dict = Object.create(null)
      if (entry.extensions.length > 0) dict[UT_TAG_CLASS_FILENAME_EXTENSION] = [...entry.extensions]
      if (entry.mimeTypes.length > 0) dict[UT_TAG_CLASS_MIME_TYPE] = [...entry.mimeTypes]
      g.ret(g.object('NSDictionary', dict))
      return true
    }
    case 'isEqual:': {
      const other = readUTTypeArg(g, g.x(2))
      g.ret(other && other.identifier === entry.identifier ? 1 : 0)
      return true
    }
    case 'hash':
      g.ret(hashString(entry.identifier))
      return true
    default:
      return false
  }
}

// ============================================================================
// Swift & C Import Dispatcher (`uttypeImport`)
// ============================================================================

export function uttypeImport(g, name) {
  if (typeof name !== 'string') return false

  // C constants: _UTTagClass* and _UTType*
  if (name === '_UTTagClassFilenameExtension') {
    g.ret(g.object('NSString', UT_TAG_CLASS_FILENAME_EXTENSION))
    return true
  }
  if (name === '_UTTagClassMIMEType') {
    g.ret(g.object('NSString', UT_TAG_CLASS_MIME_TYPE))
    return true
  }
  if (Object.hasOwn(C_UTTYPE_CONSTANTS, name)) {
    const entry = resolveUTType(C_UTTYPE_CONSTANTS[name])
    const handle = createUTTypeObject(g, entry)
    writeOutOrRet(g, handle)
    return true
  }

  // Swift UniformTypeIdentifiers.UTType static getters
  const staticId = SWIFT_STATIC_SYMBOL_MAP.get(name)
  if (staticId) {
    const entry = resolveUTType(staticId)
    writeOutOrRet(g, createUTTypeObject(g, entry))
    return true
  }

  if (!name.startsWith('_$s22UniformTypeIdentifiers6UTTypeV')) return false

  // Metadata accessor
  if (name === '_$s22UniformTypeIdentifiers6UTTypeVMa') {
    const meta = typeof g.frameworkType === 'function'
      ? g.frameworkType('UniformTypeIdentifiers.UTType', 0, 8)
      : g.alloc(64)
    g.ret(meta, 0)
    return true
  }

  // Default argument generators for `conformingTo: UTType = .data`
  if (
    name === '_$s22UniformTypeIdentifiers6UTTypeV17filenameExtension12conformingToACSgSS_ACtcfcfA0_' ||
    name === '_$s22UniformTypeIdentifiers6UTTypeV8mimeType12conformingToACSgSS_ACtcfcfA0_'
  ) {
    writeOutOrRet(g, createUTTypeObject(g, UTTYPE_CATALOG['public.data']))
    return true
  }

  // Swift initializers
  if (name === '_$s22UniformTypeIdentifiers6UTTypeVyACSgSScfC') {
    const id = g.str(0)
    const entry = resolveUTType(id)
    writeOutOrRet(g, entry ? createUTTypeObject(g, entry) : 0)
    return true
  }
  if (
    name === '_$s22UniformTypeIdentifiers6UTTypeV17filenameExtension12conformingToACSgSS_ACtcfC' ||
    name === '_$s22UniformTypeIdentifiers6UTTypeV17filenameExtensionACSgSS_tcfC'
  ) {
    const ext = g.str(0)
    const parent = name.includes('12conformingTo') ? readUTTypeArg(g, g.x(2)) : null
    const entry = resolveUTType({ filenameExtension: ext, conformingTo: parent?.identifier })
    writeOutOrRet(g, entry ? createUTTypeObject(g, entry) : 0)
    return true
  }
  if (
    name === '_$s22UniformTypeIdentifiers6UTTypeV8mimeType12conformingToACSgSS_ACtcfC' ||
    name === '_$s22UniformTypeIdentifiers6UTTypeV8mimeTypeACSgSS_tcfC'
  ) {
    const mime = g.str(0)
    const parent = name.includes('12conformingTo') ? readUTTypeArg(g, g.x(2)) : null
    const entry = resolveUTType({ mimeType: mime, conformingTo: parent?.identifier })
    writeOutOrRet(g, entry ? createUTTypeObject(g, entry) : 0)
    return true
  }
  if (name === '_$s22UniformTypeIdentifiers6UTTypeV3tag0D5Class12conformingToACSgSS_AA05UTTagE0VACSgtcfC') {
    const tag = g.str(0)
    const tagClass = readObjCString(g, g.x(2)) || g.str(2)
    const parent = readUTTypeArg(g, g.x(4)) || readUTTypeArg(g, g.x(3))
    const entry = resolveUTType({ tag, tagClass, conformingTo: parent?.identifier })
    writeOutOrRet(g, entry ? createUTTypeObject(g, entry) : 0)
    return true
  }
  if (
    name === '_$s22UniformTypeIdentifiers6UTTypeV10exportedAs12conformingToACSS_ACSgtcfC' ||
    name === '_$s22UniformTypeIdentifiers6UTTypeV10exportedAsACSS_tcfC' ||
    name === '_$s22UniformTypeIdentifiers6UTTypeV10importedAs12conformingToACSS_ACSgtcfC' ||
    name === '_$s22UniformTypeIdentifiers6UTTypeV10importedAsACSS_tcfC'
  ) {
    const id = g.str(0)
    const parent = name.includes('12conformingTo') ? readUTTypeArg(g, g.x(2)) : null
    const entry = registerDeclaredUTType(id, parent?.identifier)
    writeOutOrRet(g, entry ? createUTTypeObject(g, entry) : 0)
    return true
  }

  // Equatable `==`
  if (name === '_$s22UniformTypeIdentifiers6UTTypeV2eeoiySbAC_ACtFZ') {
    const lhs = readUTTypeArg(g, g.x(0))
    const rhs = readUTTypeArg(g, g.x(1))
    g.ret(lhs && rhs && lhs.identifier === rhs.identifier ? 1 : 0)
    return true
  }

  // Bridging between Swift UTType and ObjC UTType
  if (name === '_$s22UniformTypeIdentifiers6UTTypeV19_bridgeToObjectiveCSoABCyF') {
    const entry = readUTTypeArg(g, g.x(20)) || readUTTypeArg(g, g.x(0))
    g.ret(entry ? createUTTypeObject(g, entry) : 0)
    return true
  }
  if (name === '_$s22UniformTypeIdentifiers6UTTypeV36_unconditionallyBridgeFromObjectiveCyACSoABCSgFZ') {
    const entry = readUTTypeArg(g, g.x(0))
    writeOutOrRet(g, entry ? createUTTypeObject(g, entry) : 0)
    return true
  }

  // Instance properties & methods (self in x20, fallback x0 for non-method tests)
  const selfEntry = readUTTypeArg(g, g.x(20)) || readUTTypeArg(g, g.x(0))

  if (name === '_$s22UniformTypeIdentifiers6UTTypeV10identifierSSvg') {
    g.retPair(selfEntry?.identifier ?? '')
    return true
  }
  if (name === '_$s22UniformTypeIdentifiers6UTTypeV26preferredFilenameExtensionSSSgvg') {
    g.retPair(selfEntry?.preferredFilenameExtension ?? null)
    return true
  }
  if (name === '_$s22UniformTypeIdentifiers6UTTypeV17preferredMIMETypeSSSgvg') {
    g.retPair(selfEntry?.preferredMIMEType ?? null)
    return true
  }
  if (name === '_$s22UniformTypeIdentifiers6UTTypeV20localizedDescriptionSSSgvg') {
    g.retPair(selfEntry?.localizedDescription ?? null)
    return true
  }
  if (name === '_$s22UniformTypeIdentifiers6UTTypeV8conforms2toSbAC_tF') {
    const other = readUTTypeArg(g, g.x(0))
    g.ret(selfEntry && other && uttypeConforms(selfEntry.identifier, other.identifier) ? 1 : 0)
    return true
  }
  if (name === '_$s22UniformTypeIdentifiers6UTTypeV9isSubtype2ofSbAC_tF') {
    const other = readUTTypeArg(g, g.x(0))
    g.ret(selfEntry && other && selfEntry.identifier !== other.identifier && uttypeConforms(selfEntry.identifier, other.identifier) ? 1 : 0)
    return true
  }
  if (name === '_$s22UniformTypeIdentifiers6UTTypeV11isSupertype2ofSbAC_tF') {
    const other = readUTTypeArg(g, g.x(0))
    g.ret(selfEntry && other && selfEntry.identifier !== other.identifier && uttypeConforms(other.identifier, selfEntry.identifier) ? 1 : 0)
    return true
  }
  if (name === '_$s22UniformTypeIdentifiers6UTTypeV10isDeclaredSbvg') {
    g.ret(selfEntry?.isDeclared ? 1 : 0)
    return true
  }
  if (name === '_$s22UniformTypeIdentifiers6UTTypeV9isDynamicSbvg') {
    g.ret(selfEntry?.isDynamic ? 1 : 0)
    return true
  }
  if (name === '_$s22UniformTypeIdentifiers6UTTypeV8isPublicSbvg') {
    g.ret(selfEntry?.isPublic ? 1 : 0)
    return true
  }
  if (name === '_$s22UniformTypeIdentifiers6UTTypeV10supertypesShyACGvg') {
    const supers = selfEntry ? collectAllSupertypes(selfEntry.identifier) : []
    g.ret(g.object('NSSet', supers.map(e => createUTTypeObject(g, e))))
    return true
  }

  return false
}
