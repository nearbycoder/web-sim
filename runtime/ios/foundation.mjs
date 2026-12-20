import { sha224, sha256, sha384, sha512 } from '@noble/hashes/sha2.js'
import { sha1, md5 } from '@noble/hashes/legacy.js'
import { hmac } from '@noble/hashes/hmac.js'
import { pbkdf2 } from '@noble/hashes/pbkdf2.js'
import { GuestCookies } from '../guest-cookies.mjs'
import { cookieMessage } from './cookies.mjs'
import { Clipboard } from './clipboard.mjs'
import { hostedHost } from './hosted.mjs'
import { calendarHost } from './calendar.mjs'
import { numberHost } from './numbers.mjs'
import makeFoundation from '../wasm/foundation.mjs'
import { authHost } from './auth.mjs'
import { closeWebSockets, invokeGuestBlock, retainGuestBlock, serviceHost, webSocketMessage } from './services.mjs'
import { BundleResources,decodedResource } from './resources.mjs'
import { graphicsMessage,traits } from './graphics.mjs'
import { recordScope } from './oil.mjs'
import { hex } from './image.mjs'
import { animationImport, animationMessage, isAnimationClass, stepDisplayLinks } from './animation.mjs'
import { isSpriteKitClass, spriteKitImport, spriteKitMessage } from './spritekit.mjs'
import { audioImport, audioMessage, cleanupAudio, isAudioClass } from './audio.mjs'
import { isLocationClass, locationImport, locationMessage } from './location.mjs'
import { isStoreKitClass, storeKitImport, storeKitMessage } from './storekit.mjs'
import { isWebViewClass, webViewImport, webViewMessage } from './webview.mjs'
import { combineImport, combineMessage, isCombineClass, resumeCombineWaiter } from './combine.mjs'
import { isSwiftDataClass, swiftDataImport, swiftDataMessage } from './swiftdata.mjs'
import { isUTTypeClass, uttypeImport, uttypeMessage } from './uttype.mjs'
import { isPhotosUIClass, photosUIImport, photosUIMessage } from './photosui.mjs'
import { cryptoKitImport, cryptoKitMessage, isCryptoKitClass } from './cryptokit.mjs'
import { cleanupNetwork, isNetworkClass, networkImport, networkMessage } from './network.mjs'
const encoder = new TextEncoder(), decoder = new TextDecoder()
const unicode={Uppercase:/^\p{Uppercase}/u,L:/^\p{L}/u,N:/^\p{N}/u}
const strBuf = new Uint8Array(16)
const strView = new DataView(strBuf.buffer)
const nonSimpleText = /[^\x00-\x7f]|\r\n/
const APPLE_EPOCH_SEC = 978307200
const MAX_CRYPTO_LEN = 16777216
const OS_STATUS_SUCCESS = 0n
const OS_STATUS_PARAM = BigInt.asUintN(64, -50n)
const OS_STATUS_DUPLICATE = BigInt.asUintN(64, -25299n)
const OS_STATUS_NOT_FOUND = BigInt.asUintN(64, -25300n)
const CC_PARAM_ERROR = BigInt.asUintN(64, -4300n)

// --- Keychain Services (Security.framework) ---
const SEC_ATTR_ALIASES = {
  class: 'kSecClass', kSecClass: 'kSecClass',
  svce: 'kSecAttrService', kSecAttrService: 'kSecAttrService',
  acct: 'kSecAttrAccount', kSecAttrAccount: 'kSecAttrAccount',
  srvr: 'kSecAttrServer', kSecAttrServer: 'kSecAttrServer',
  agrp: 'kSecAttrAccessGroup', kSecAttrAccessGroup: 'kSecAttrAccessGroup',
  v_Data: 'kSecValueData', kSecValueData: 'kSecValueData',
  r_Data: 'kSecReturnData', kSecReturnData: 'kSecReturnData',
  r_Attributes: 'kSecReturnAttributes', kSecReturnAttributes: 'kSecReturnAttributes',
  m_Limit: 'kSecMatchLimit', kSecMatchLimit: 'kSecMatchLimit',
}
const SEC_CLASS_ALIASES = {
  kSecClassGenericPassword: 'genp', genp: 'genp',
  kSecClassInternetPassword: 'inet', inet: 'inet',
  kSecClassCertificate: 'cert', cert: 'cert',
  kSecClassKey: 'keys', keys: 'keys',
}
const SEC_CONTROL_KEYS = new Set(['kSecReturnData', 'kSecReturnAttributes', 'kSecMatchLimit', 'kSecValueData'])
const SEC_PRIMARY_KEYS = new Set(['kSecClass', 'kSecAttrService', 'kSecAttrAccount', 'kSecAttrServer', 'kSecAttrAccessGroup'])

function unwrapSecVal(g, val) {
  if (typeof val === 'number' && g.objects.has(val)) return g.objects.get(val).value
  return val
}

function secBool(val) {
  if (val === true || val === 1 || val === 1n || val === 'kCFBooleanTrue' || val === 'true') return true
  if (val === false || val === 0 || val === 0n || val === 'kCFBooleanFalse' || val === 'false' || val == null) return false
  return Boolean(val)
}

function normalizeSecDict(g, ptr) {
  if (!ptr) return null
  const raw = g.objects.get(ptr)?.value
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out = Object.create(null)
  for (const key of Object.keys(raw)) {
    const canonical = SEC_ATTR_ALIASES[key] ?? key
    let val = unwrapSecVal(g, raw[key])
    if (canonical === 'kSecClass' && typeof val === 'string') {
      val = SEC_CLASS_ALIASES[val] ?? val
    }
    out[canonical] = val
  }
  return out
}

function secStorageKey(attrs) {
  const cls = attrs.kSecClass ?? null
  const svc = attrs.kSecAttrService ?? null
  const acct = attrs.kSecAttrAccount ?? null
  const srvr = attrs.kSecAttrServer ?? null
  const agrp = attrs.kSecAttrAccessGroup ?? null
  if (srvr == null && agrp == null) {
    return JSON.stringify([cls, svc, acct])
  }
  return JSON.stringify([cls, svc, acct, srvr, agrp])
}

function parseSecEntry(key, stored) {
  let parts
  try { parts = JSON.parse(key) } catch { return null }
  if (!Array.isArray(parts) || parts.length < 3) return null
  const attrs = Object.create(null)
  if (parts[0] != null) attrs.kSecClass = parts[0]
  if (parts[1] != null) attrs.kSecAttrService = parts[1]
  if (parts[2] != null) attrs.kSecAttrAccount = parts[2]
  if (parts.length > 3 && parts[3] != null) attrs.kSecAttrServer = parts[3]
  if (parts.length > 4 && parts[4] != null) attrs.kSecAttrAccessGroup = parts[4]
  let data, extra = null
  if (stored instanceof Uint8Array) {
    data = stored
  } else if (stored && typeof stored === 'object' && stored.data instanceof Uint8Array) {
    data = stored.data
    extra = stored.attrs && typeof stored.attrs === 'object' ? stored.attrs : null
    if (extra) {
      for (const k of Object.keys(extra)) attrs[k] = extra[k]
    }
  } else {
    return null
  }
  return { key, attrs, extra, data }
}

function serializeSecValue(data, extra) {
  const bytes = data.slice()
  if (extra && Object.keys(extra).length > 0) {
    return { data: bytes, attrs: { ...extra } }
  }
  return bytes
}

function extractExtraSecAttrs(dict) {
  const extra = Object.create(null)
  for (const k of Object.keys(dict)) {
    if (!SEC_PRIMARY_KEYS.has(k) && !SEC_CONTROL_KEYS.has(k) && dict[k] != null) {
      extra[k] = dict[k]
    }
  }
  return extra
}

function matchesSecQuery(entry, query) {
  for (const k of Object.keys(query)) {
    if (SEC_CONTROL_KEYS.has(k)) continue
    const want = query[k]
    if (want == null) continue
    const have = entry.attrs[k]
    if (have instanceof Uint8Array && want instanceof Uint8Array) {
      if (have.length !== want.length) return false
      for (let i = 0; i < have.length; i++) if (have[i] !== want[i]) return false
    } else if (have !== want) {
      return false
    }
  }
  return true
}

function findSecMatches(g, query) {
  const matches = []
  for (const [key, stored] of g.keychain.entries()) {
    const entry = parseSecEntry(key, stored)
    if (entry && matchesSecQuery(entry, query)) matches.push(entry)
  }
  return matches
}

function buildSecMatchObject(g, entry, returnData, returnAttrs) {
  if (returnAttrs) {
    const out = Object.create(null)
    for (const k of Object.keys(entry.attrs)) out[k] = entry.attrs[k]
    if (returnData) out.kSecValueData = entry.data.slice()
    return g.object('NSDictionary', out)
  }
  if (returnData) {
    return g.object('NSData', entry.data.slice())
  }
  return 0
}

function secItemAdd(g) {
  const query = normalizeSecDict(g, g.x(0))
  const resultPtr = g.x(1)
  if (!query || !query.kSecClass || !(query.kSecValueData instanceof Uint8Array)) {
    return OS_STATUS_PARAM
  }
  const key = secStorageKey(query)
  if (g.keychain.has(key)) return OS_STATUS_DUPLICATE
  const extra = extractExtraSecAttrs(query)
  const stored = serializeSecValue(query.kSecValueData, extra)
  g.keychain.set(key, stored)
  if (resultPtr) {
    const returnData = 'kSecReturnData' in query ? secBool(query.kSecReturnData) : false
    const returnAttrs = 'kSecReturnAttributes' in query ? secBool(query.kSecReturnAttributes) : false
    if (returnData || returnAttrs) {
      const entry = parseSecEntry(key, stored)
      g.put(resultPtr, buildSecMatchObject(g, entry, returnData, returnAttrs))
    }
  }
  return OS_STATUS_SUCCESS
}

function secItemCopyMatching(g) {
  const query = normalizeSecDict(g, g.x(0))
  const resultPtr = g.x(1)
  if (!query || !query.kSecClass) {
    if (resultPtr) g.put(resultPtr, 0)
    return OS_STATUS_PARAM
  }
  const matches = findSecMatches(g, query)
  if (!matches.length) {
    if (resultPtr) g.put(resultPtr, 0)
    return OS_STATUS_NOT_FOUND
  }
  const hasReturnData = 'kSecReturnData' in query
  const hasReturnAttrs = 'kSecReturnAttributes' in query
  const returnAttrs = hasReturnAttrs ? secBool(query.kSecReturnAttributes) : false
  // Preserve backward compatibility when neither flag is explicitly passed.
  const returnData = hasReturnData ? secBool(query.kSecReturnData) : !hasReturnAttrs
  const limitRaw = query.kSecMatchLimit
  const limitAll = limitRaw === 'kSecMatchLimitAll' || limitRaw === 'm_LimitAll'
  if (resultPtr) {
    if (!returnData && !returnAttrs) {
      g.put(resultPtr, 0)
    } else if (limitAll) {
      const items = matches.map(entry => buildSecMatchObject(g, entry, returnData, returnAttrs))
      g.put(resultPtr, g.object('NSArray', items))
    } else {
      g.put(resultPtr, buildSecMatchObject(g, matches[0], returnData, returnAttrs))
    }
  }
  return OS_STATUS_SUCCESS
}

function secItemUpdate(g) {
  const query = normalizeSecDict(g, g.x(0))
  const updates = normalizeSecDict(g, g.x(1))
  if (!query || !query.kSecClass || !updates) return OS_STATUS_PARAM
  const matches = findSecMatches(g, query)
  if (!matches.length) return OS_STATUS_NOT_FOUND
  const oldKeys = new Set(matches.map(m => m.key))
  const planned = []
  const newKeys = new Set()
  for (const entry of matches) {
    const mergedAttrs = Object.assign(Object.create(null), entry.attrs)
    let data = entry.data
    for (const k of Object.keys(updates)) {
      if (k === 'kSecValueData') {
        if (!(updates[k] instanceof Uint8Array)) return OS_STATUS_PARAM
        data = updates[k].slice()
      } else if (!SEC_CONTROL_KEYS.has(k)) {
        mergedAttrs[k] = updates[k]
      }
    }
    const newKey = secStorageKey(mergedAttrs)
    if (newKeys.has(newKey) || (newKey !== entry.key && !oldKeys.has(newKey) && g.keychain.has(newKey))) {
      return OS_STATUS_DUPLICATE
    }
    newKeys.add(newKey)
    const extra = extractExtraSecAttrs(mergedAttrs)
    planned.push({ oldKey: entry.key, newKey, value: serializeSecValue(data, extra) })
  }
  for (const item of planned) {
    if (item.oldKey !== item.newKey) g.keychain.delete(item.oldKey)
  }
  for (const item of planned) {
    g.keychain.set(item.newKey, item.value)
  }
  return OS_STATUS_SUCCESS
}

function secItemDelete(g) {
  const query = normalizeSecDict(g, g.x(0))
  if (!query || !query.kSecClass) return OS_STATUS_PARAM
  const matches = findSecMatches(g, query)
  if (!matches.length) return OS_STATUS_NOT_FOUND
  for (const entry of matches) g.keychain.delete(entry.key)
  return OS_STATUS_SUCCESS
}

// --- CommonCrypto ---
const CC_HMAC_HASHES = { 0: sha1, 1: md5, 2: sha256, 3: sha384, 4: sha512, 5: sha224 }
const CC_PBKDF_PRFS = { 1: sha1, 2: sha224, 3: sha256, 4: sha384, 5: sha512 }

function readCryptoBytes(g, ptr, len) {
  const n = Number(len)
  if (!Number.isSafeInteger(n) || n < 0 || n > MAX_CRYPTO_LEN) return null
  if (n === 0) return new Uint8Array(0)
  if (!ptr) return null
  return g.read(ptr, n)
}

function ccOneShotHash(g, hashFn, digestLen) {
  const data = readCryptoBytes(g, g.x(0), Number(g.reg(1) & 0xffffffffn))
  if (!data) { g.ret(0); return true }
  const out = g.x(2) || g.alloc(digestLen)
  const digest = hashFn(data)
  g.write(out, digest)
  g.ret(out)
  return true
}

function ccHashInit(g, hashFn) {
  const ctx = g.x(0)
  if (!ctx) { g.ret(0); return true }
  g._ccHashCtxs ??= new Map()
  g._ccHashCtxs.set(ctx, hashFn.create())
  g.ret(1)
  return true
}

function ccHashUpdate(g) {
  const ctx = g.x(0)
  const state = g._ccHashCtxs?.get(ctx)
  if (!state) { g.ret(0); return true }
  const data = readCryptoBytes(g, g.x(1), Number(g.reg(2) & 0xffffffffn))
  if (!data) { g.ret(0); return true }
  if (data.length) state.update(data)
  g.ret(1)
  return true
}

function ccHashFinal(g) {
  const md = g.x(0), ctx = g.x(1)
  const state = g._ccHashCtxs?.get(ctx)
  if (!state || !md) { g.ret(0); return true }
  g._ccHashCtxs.delete(ctx)
  g.write(md, state.digest())
  g.ret(1)
  return true
}

function ccHmacOneShot(g) {
  const alg = Number(g.reg(0) & 0xffffffffn)
  const hashFn = CC_HMAC_HASHES[alg]
  const key = readCryptoBytes(g, g.x(1), Number(g.reg(2)))
  const data = readCryptoBytes(g, g.x(3), Number(g.reg(4)))
  const macOut = g.x(5)
  if (!hashFn || !key || !data || !macOut) return true
  g.write(macOut, hmac(hashFn, key, data))
  return true
}

function ccHmacInit(g) {
  const ctx = g.x(0)
  const alg = Number(g.reg(1) & 0xffffffffn)
  const hashFn = CC_HMAC_HASHES[alg]
  const key = readCryptoBytes(g, g.x(2), Number(g.reg(3)))
  if (!ctx || !hashFn || !key) return true
  g._ccHmacCtxs ??= new Map()
  g._ccHmacCtxs.set(ctx, hmac.create(hashFn, key))
  return true
}

function ccHmacUpdate(g) {
  const ctx = g.x(0)
  const state = g._ccHmacCtxs?.get(ctx)
  if (!state) return true
  const data = readCryptoBytes(g, g.x(1), Number(g.reg(2)))
  if (data && data.length) state.update(data)
  return true
}

function ccHmacFinal(g) {
  const ctx = g.x(0), macOut = g.x(1)
  const state = g._ccHmacCtxs?.get(ctx)
  if (!state || !macOut) return true
  g._ccHmacCtxs.delete(ctx)
  g.write(macOut, state.digest())
  return true
}

function ccKeyDerivationPBKDF(g) {
  const alg = Number(g.reg(0) & 0xffffffffn)
  if (alg !== 2) { g.ret(CC_PARAM_ERROR); return true }
  const password = readCryptoBytes(g, g.x(1), Number(g.reg(2)))
  const salt = readCryptoBytes(g, g.x(3), Number(g.reg(4)))
  const prf = CC_PBKDF_PRFS[Number(g.reg(5) & 0xffffffffn)]
  const rounds = Number(g.reg(6) & 0xffffffffn)
  const derivedKeyPtr = g.x(7)
  let derivedKeyLen = 0
  try { derivedKeyLen = Number(g.word(g.x('SP'))) } catch { derivedKeyLen = 0 }
  if (!password || !salt || !prf || rounds === 0 || rounds > 10000000 || !derivedKeyPtr ||
      !Number.isSafeInteger(derivedKeyLen) || derivedKeyLen <= 0 || derivedKeyLen > 65536) {
    g.ret(CC_PARAM_ERROR)
    return true
  }
  const dk = pbkdf2(prf, password, salt, { c: rounds, dkLen: derivedKeyLen })
  g.write(derivedKeyPtr, dk)
  g.ret(OS_STATUS_SUCCESS)
  return true
}

// --- OSLog & NSLog ---
const OS_LOG_TYPES = { 0: 'default', 1: 'info', 2: 'debug', 16: 'error', 17: 'fault' }

function safeCString(g, ptr) {
  if (!ptr) return ''
  try { return g.string(ptr) } catch { return '' }
}

function osLogCreate(g) {
  const subsystem = safeCString(g, g.x(0))
  const category = safeCString(g, g.x(1))
  g.ret(g.object('OS_os_log', { subsystem, category }))
  return true
}

function osLogTypeEnabled(g) {
  g.ret(g.options.logEnabled ? 1 : 0)
  return true
}

function osLogImpl(g) {
  // void _os_log_impl(void *dso, os_log_t log, os_log_type_t type, const char *format, uint8_t *buf, uint32_t size)
  const logRec = g.objects.get(g.x(1))?.value
  const typeCode = Number(g.reg(2) & 0xffn)
  const message = safeCString(g, g.x(3))
  g.info('os.log', {
    subsystem: typeof logRec?.subsystem === 'string' ? logRec.subsystem : '',
    category: typeof logRec?.category === 'string' ? logRec.category : '',
    level: OS_LOG_TYPES[typeCode] ?? 'default',
    message,
  })
  return true
}

function nsLogImpl(g) {
  const fmtObj = g.x(0)
  const val = fmtObj ? g.objects.get(fmtObj)?.value : ''
  const message = typeof val === 'string' ? val : safeCString(g, fmtObj)
  g.info('ns.log', { message })
  return true
}

// --- Target/Selector Safe Invocation ---
function invokeTargetSelector(g, target, selector, arg) {
  if (!target || !selector) return
  const selName = safeCString(g, selector)
  if (!selName) return
  const cls = g.ptr(target)
  let method
  if (cls) {
    try { method = g.method(cls, selName) } catch { method = undefined }
  }
  if (method?.imp) {
    g.call(method.imp, { 0: target, 1: method.sel || selector, 2: arg, 21: 0 })
  }
}

// --- NSNotificationCenter & NSNotification ---
function ensureNotificationCenter(g, obj) {
  const rec = g.objects.get(obj)
  if (!rec) return null
  if (!rec.value || !Array.isArray(rec.value.observers)) {
    rec.value = { observers: [] }
  }
  return rec.value
}

function deliverNotification(g, center, noteObj) {
  const note = g.objects.get(noteObj)?.value
  if (!note) return
  const snapshot = center.observers.slice()
  for (const entry of snapshot) {
    if (!center.observers.includes(entry)) continue
    if (entry.name !== null && entry.name !== note.name) continue
    if (entry.object !== 0 && entry.object !== note.object) continue
    if (entry.kind === 'block') {
      invokeGuestBlock(g, entry.block, noteObj)
    } else if (entry.kind === 'selector') {
      invokeTargetSelector(g, entry.observer, entry.selector, noteObj)
    }
  }
}

function notificationMessage(g, obj, name, selector) {
  if (name === 'NSNotification') {
    if (selector === 'notificationWithName:object:' || selector === 'notificationWithName:object:userInfo:') {
      const nameVal = g.x(2) ? g.objects.get(g.x(2))?.value : ''
      const noteName = typeof nameVal === 'string' ? nameVal : ''
      const objectPtr = g.x(3) || 0
      const userInfoPtr = selector === 'notificationWithName:object:userInfo:' ? (g.x(4) || 0) : 0
      g.ret(g.object('NSNotification', { name: noteName, object: objectPtr, userInfo: userInfoPtr }))
      return true
    }
    if (selector === 'initWithName:object:userInfo:') {
      const nameVal = g.x(2) ? g.objects.get(g.x(2))?.value : ''
      const noteName = typeof nameVal === 'string' ? nameVal : ''
      g.objects.get(obj).value = { name: noteName, object: g.x(3) || 0, userInfo: g.x(4) || 0 }
      g.ret(obj)
      return true
    }
    const note = g.objects.get(obj)?.value
    if (selector === 'name') { g.ret(note?.name != null ? g.object('NSString', note.name) : 0); return true }
    if (selector === 'object') { g.ret(note?.object || 0); return true }
    if (selector === 'userInfo') { g.ret(note?.userInfo || 0); return true }
    return false
  }
  if (name !== 'NSNotificationCenter') return false
  if (selector === 'defaultCenter') {
    const centerObj = g.sharedObject('NSNotificationCenter')
    ensureNotificationCenter(g, centerObj)
    g.ret(centerObj)
    return true
  }
  const center = ensureNotificationCenter(g, obj)
  if (!center) return false
  switch (selector) {
    case 'addObserver:selector:name:object:': {
      const observer = g.x(2)
      const sel = g.x(3)
      const namePtr = g.x(4)
      const objPtr = g.x(5) || 0
      const nameVal = namePtr ? g.objects.get(namePtr)?.value : null
      const entry = {
        kind: 'selector',
        observer,
        selector: sel,
        name: typeof nameVal === 'string' ? nameVal : null,
        object: objPtr,
      }
      center.observers.push(entry)
      return true
    }
    case 'addObserverForName:object:queue:usingBlock:': {
      const namePtr = g.x(2)
      const objPtr = g.x(3) || 0
      const block = retainGuestBlock(g, g.x(5))
      const nameVal = namePtr ? g.objects.get(namePtr)?.value : null
      const entry = {
        kind: 'block',
        token: 0,
        block,
        name: typeof nameVal === 'string' ? nameVal : null,
        object: objPtr,
      }
      const token = g.object('NSNotificationCenterObserver', entry)
      entry.token = token
      center.observers.push(entry)
      g.ret(token)
      return true
    }
    case 'postNotification:': {
      const noteObj = g.x(2)
      if (noteObj) deliverNotification(g, center, noteObj)
      return true
    }
    case 'postNotificationName:object:':
    case 'postNotificationName:object:userInfo:': {
      const nameVal = g.x(2) ? g.objects.get(g.x(2))?.value : ''
      const noteName = typeof nameVal === 'string' ? nameVal : ''
      const objectPtr = g.x(3) || 0
      const userInfoPtr = selector === 'postNotificationName:object:userInfo:' ? (g.x(4) || 0) : 0
      const noteObj = g.object('NSNotification', { name: noteName, object: objectPtr, userInfo: userInfoPtr })
      deliverNotification(g, center, noteObj)
      return true
    }
    case 'removeObserver:': {
      const target = g.x(2)
      center.observers = center.observers.filter(e => e.observer !== target && e.token !== target)
      return true
    }
    case 'removeObserver:name:object:': {
      const target = g.x(2)
      const namePtr = g.x(3)
      const objPtr = g.x(4) || 0
      const nameVal = namePtr ? g.objects.get(namePtr)?.value : null
      const nameFilter = typeof nameVal === 'string' ? nameVal : null
      center.observers = center.observers.filter(e => {
        if (e.observer !== target && e.token !== target) return true
        if (nameFilter !== null && e.name !== nameFilter) return true
        if (objPtr !== 0 && e.object !== objPtr) return true
        return false
      })
      return true
    }
  }
  return false
}

// --- NSTimer & NSRunLoop ---
function removeTimerWaiter(g, timer) {
  if (!timer.waiter) return
  const idx = g.waiters.indexOf(timer.waiter)
  if (idx >= 0) g.waiters.splice(idx, 1)
  timer.waiter = null
}

function scheduleTimerWaiter(g, timer) {
  if (!timer.valid) return
  removeTimerWaiter(g, timer)
  const delayMs = Math.max(0, timer.interval * 1000)
  const waiter = {
    reason: 'dispatch',
    kind: 'timer',
    timer: timer.obj,
    until: performance.now() + delayMs,
    roots: [timer.obj, ...(timer.block ? [timer.block] : []), ...(timer.target ? [timer.target] : []), ...(timer.userInfo ? [timer.userInfo] : [])],
  }
  timer.waiter = waiter
  timer.scheduled = true
  g.waiters.push(waiter)
}

function invalidateTimer(g, timer) {
  if (!timer) return
  timer.valid = false
  removeTimerWaiter(g, timer)
  timer.block = 0
  timer.target = 0
  timer.userInfo = 0
  g._timers?.delete(timer)
}

function fireTimerNow(g, timer, fromWaiter = false) {
  if (!timer || !timer.valid) return
  const block = timer.block, target = timer.target, sel = timer.selector, obj = timer.obj
  const repeats = timer.repeats
  if (!repeats) {
    timer.valid = false
    removeTimerWaiter(g, timer)
    g._timers?.delete(timer)
  } else {
    timer.fireDate = (Date.now() / 1000 - APPLE_EPOCH_SEC) + timer.interval
  }
  if (block) {
    invokeGuestBlock(g, block, obj)
  } else if (target && sel) {
    invokeTargetSelector(g, target, sel, obj)
  }
  if (!repeats) {
    timer.block = 0
    timer.target = 0
  } else if (timer.valid && (fromWaiter || timer.scheduled)) {
    scheduleTimerWaiter(g, timer)
  }
}

function createTimerObject(g, { interval, repeats, block = 0, target = 0, selector = 0, userInfo = 0, fireDate, schedule = false, existingObj = 0 }) {
  const cleanInterval = Number.isFinite(interval) && interval > 0 ? interval : (repeats ? 0.0001 : 0)
  const nowRef = Date.now() / 1000 - APPLE_EPOCH_SEC
  const timer = {
    obj: 0,
    interval: cleanInterval,
    repeats: Boolean(repeats),
    block: retainGuestBlock(g, block),
    target,
    selector,
    userInfo,
    valid: true,
    tolerance: 0,
    fireDate: fireDate !== undefined ? fireDate : nowRef + cleanInterval,
    scheduled: false,
    waiter: null,
  }
  const obj = existingObj || g.object('NSTimer', timer)
  if (existingObj) g.objects.get(existingObj).value = timer
  timer.obj = obj
  g._timers ??= new Set()
  g._timers.add(timer)
  if (schedule) scheduleTimerWaiter(g, timer)
  return obj
}

function timerMessage(g, obj, name, selector) {
  if (name === 'NSRunLoop') {
    if (selector === 'mainRunLoop' || selector === 'currentRunLoop') {
      g.ret(g.sharedObject('NSRunLoop'))
      return true
    }
    if (selector === 'addTimer:forMode:') {
      const timer = g.objects.get(g.x(2))?.value
      if (timer && timer.valid && !timer.waiter) scheduleTimerWaiter(g, timer)
      return true
    }
    return false
  }
  if (name !== 'NSTimer') return false
  switch (selector) {
    case 'scheduledTimerWithTimeInterval:repeats:block:':
    case 'timerWithTimeInterval:repeats:block:': {
      const interval = g.double(0)
      const repeats = Boolean(g.x(2))
      const block = g.x(3)
      g.ret(createTimerObject(g, { interval, repeats, block, schedule: selector.startsWith('scheduled') }))
      return true
    }
    case 'scheduledTimerWithTimeInterval:target:selector:userInfo:repeats:':
    case 'timerWithTimeInterval:target:selector:userInfo:repeats:': {
      const interval = g.double(0)
      const target = g.x(2)
      const sel = g.x(3)
      const userInfo = g.x(4)
      const repeats = Boolean(g.x(5))
      g.ret(createTimerObject(g, { interval, repeats, target, selector: sel, userInfo, schedule: selector.startsWith('scheduled') }))
      return true
    }
    case 'initWithFireDate:interval:repeats:block:': {
      const fireDate = Number(g.objects.get(g.x(2))?.value ?? (Date.now() / 1000 - APPLE_EPOCH_SEC))
      const interval = g.double(0)
      const repeats = Boolean(g.x(3))
      const block = g.x(4)
      g.ret(createTimerObject(g, { interval, repeats, block, fireDate, existingObj: obj }))
      return true
    }
    case 'initWithFireDate:interval:target:selector:userInfo:repeats:': {
      const fireDate = Number(g.objects.get(g.x(2))?.value ?? (Date.now() / 1000 - APPLE_EPOCH_SEC))
      const interval = g.double(0)
      const target = g.x(3)
      const sel = g.x(4)
      const userInfo = g.x(5)
      const repeats = Boolean(g.x(6))
      g.ret(createTimerObject(g, { interval, repeats, target, selector: sel, userInfo, fireDate, existingObj: obj }))
      return true
    }
    case 'invalidate': {
      invalidateTimer(g, g.objects.get(obj)?.value)
      return true
    }
    case 'isValid': {
      g.ret(g.objects.get(obj)?.value?.valid ? 1 : 0)
      return true
    }
    case 'fire': {
      fireTimerNow(g, g.objects.get(obj)?.value, false)
      return true
    }
    case 'fireDate': {
      const timer = g.objects.get(obj)?.value
      g.ret(g.object('NSDate', timer?.fireDate ?? (Date.now() / 1000 - APPLE_EPOCH_SEC)))
      return true
    }
    case 'setFireDate:': {
      const timer = g.objects.get(obj)?.value
      const val = Number(g.objects.get(g.x(2))?.value)
      if (timer && Number.isFinite(val)) {
        timer.fireDate = val
        if (timer.waiter) {
          const deltaMs = Math.max(0, (val - (Date.now() / 1000 - APPLE_EPOCH_SEC)) * 1000)
          timer.waiter.until = performance.now() + deltaMs
        }
      }
      return true
    }
    case 'timeInterval': {
      g.double(0, g.objects.get(obj)?.value?.interval ?? 0)
      return true
    }
    case 'userInfo': {
      g.ret(g.objects.get(obj)?.value?.userInfo || 0)
      return true
    }
    case 'tolerance': {
      g.double(0, g.objects.get(obj)?.value?.tolerance ?? 0)
      return true
    }
    case 'setTolerance:': {
      const timer = g.objects.get(obj)?.value
      if (timer) timer.tolerance = Math.max(0, g.double(0) || 0)
      return true
    }
  }
  return false
}

// --- NSFileManager ---
const STANDARD_GUEST_DIRS = new Set([
  '/guest', '/guest/', '/guest/Documents', '/guest/Documents/',
  '/guest/Library', '/guest/Library/', '/guest/Library/Caches', '/guest/Library/Caches/',
  '/guest/Library/Application Support', '/guest/Library/Application Support/',
  '/guest/Desktop', '/guest/Desktop/', '/guest/Downloads', '/guest/Downloads/',
  '/guest/tmp', '/guest/tmp/',
  'file:///guest', 'file:///guest/', 'file:///guest/Documents', 'file:///guest/Documents/',
  'file:///guest/Library', 'file:///guest/Library/', 'file:///guest/Library/Caches', 'file:///guest/Library/Caches/',
  'file:///guest/Library/Application Support', 'file:///guest/Library/Application Support/',
  'file:///guest/Desktop', 'file:///guest/Desktop/', 'file:///guest/Downloads', 'file:///guest/Downloads/',
  'file:///guest/tmp', 'file:///guest/tmp/',
])

function withTrailingSlash(p) {
  return p.endsWith('/') ? p : p + '/'
}

function withoutTrailingSlash(p) {
  return p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p
}

function pathVariants(raw) {
  if (typeof raw !== 'string' || !raw.length) return []
  const variants = new Set()
  const add = s => {
    variants.add(s)
    variants.add(withTrailingSlash(s))
    variants.add(withoutTrailingSlash(s))
  }
  add(raw)
  if (raw.startsWith('file://')) add(raw.slice(7))
  else if (raw.startsWith('/')) add('file://' + raw)
  return [...variants]
}

function resolveGuestFile(g, raw) {
  if (typeof raw !== 'string' || !raw.length) return null
  for (const candidate of pathVariants(raw)) {
    if (g.files.has(candidate)) {
      const val = g.files.get(candidate)
      return { key: candidate, value: val, isDir: val === null || candidate.endsWith('/'), bundle: false }
    }
  }
  // Check if any file has this path as a directory prefix.
  const prefixes = new Set()
  prefixes.add(withTrailingSlash(raw))
  if (raw.startsWith('file://')) prefixes.add(withTrailingSlash(raw.slice(7)))
  else if (raw.startsWith('/')) prefixes.add(withTrailingSlash('file://' + raw))
  for (const key of g.files.keys()) {
    for (const prefix of prefixes) {
      if (key.startsWith(prefix) && key.length > prefix.length) {
        return { key: prefix, value: null, isDir: true, bundle: false }
      }
    }
  }
  for (const candidate of pathVariants(raw)) {
    if (g.bundleResources.contains(candidate) || g.bundleResources.key(candidate)) {
      const data = g.bundleResources.read(candidate)
      return { key: candidate, value: data, isDir: false, bundle: true }
    }
  }
  if (STANDARD_GUEST_DIRS.has(raw)) {
    return { key: raw, value: null, isDir: true, bundle: false }
  }
  return null
}

function setCocoaError(g, errPtr, code) {
  if (errPtr) g.put(errPtr, g.object('NSError', { domain: 'NSCocoaErrorDomain', code }))
}

function listDirectoryEntries(g, raw, { asURL, skipHidden }) {
  if (typeof raw !== 'string' || !raw.length) return null
  const primaryPrefix = withTrailingSlash(raw)
  const altPrefix = raw.startsWith('file://')
    ? withTrailingSlash(raw.slice(7))
    : (raw.startsWith('/') ? withTrailingSlash('file://' + raw) : null)
  const seen = new Set()
  const entries = []
  let foundDir = STANDARD_GUEST_DIRS.has(raw) || STANDARD_GUEST_DIRS.has(primaryPrefix)
  for (const key of g.files.keys()) {
    if (key === raw || key === primaryPrefix || key === withoutTrailingSlash(primaryPrefix) ||
        (altPrefix && (key === altPrefix || key === withoutTrailingSlash(altPrefix)))) {
      foundDir = true
      continue
    }
    let matchedPrefix = null
    if (key.startsWith(primaryPrefix)) matchedPrefix = primaryPrefix
    else if (altPrefix && key.startsWith(altPrefix)) matchedPrefix = altPrefix
    if (!matchedPrefix) continue
    foundDir = true
    const rest = key.slice(matchedPrefix.length)
    const trimmed = withoutTrailingSlash(rest)
    if (!trimmed || trimmed.includes('/')) continue
    if (skipHidden && trimmed.startsWith('.')) continue
    if (seen.has(trimmed)) continue
    seen.add(trimmed)
    if (asURL) {
      const itemUrl = matchedPrefix === primaryPrefix ? key : primaryPrefix + rest
      entries.push(g.object('NSURL', itemUrl))
    } else {
      entries.push(g.object('NSString', trimmed))
    }
  }
  if (!foundDir) return null
  return entries
}

function fileManagerMessage(g, obj, name, selector) {
  if (name !== 'NSFileManager') return false
  switch (selector) {
    case 'defaultManager':
      g.ret(g.sharedObject('NSFileManager'))
      return true
    case 'temporaryDirectory':
      g.ret(g.object('NSURL', 'file:///guest/tmp/'))
      return true
    case 'URLsForDirectory:inDomains:': {
      const dir = g.x(2)
      const map = {
        5: 'file:///guest/Library/',
        9: 'file:///guest/Documents/',
        12: 'file:///guest/Desktop/',
        13: 'file:///guest/Library/Caches/',
        14: 'file:///guest/Library/Application Support/',
        15: 'file:///guest/Downloads/',
      }
      const url = map[dir]
      g.ret(g.object('NSArray', url ? [g.object('NSURL', url)] : []))
      return true
    }
    case 'fileExistsAtPath:': {
      const path = g.objects.get(g.x(2))?.value
      const found = resolveGuestFile(g, path)
      g.ret(found ? 1 : 0)
      return true
    }
    case 'fileExistsAtPath:isDirectory:': {
      const path = g.objects.get(g.x(2))?.value
      const isDirPtr = g.x(3)
      const found = resolveGuestFile(g, path)
      if (isDirPtr) g.put8(isDirPtr, found?.isDir ? 1 : 0)
      g.ret(found ? 1 : 0)
      return true
    }
    case 'contentsOfDirectoryAtPath:error:': {
      const path = g.objects.get(g.x(2))?.value
      const errPtr = g.x(3)
      const entries = listDirectoryEntries(g, path, { asURL: false, skipHidden: false })
      if (entries === null) {
        setCocoaError(g, errPtr, 260)
        g.ret(0)
      } else {
        g.ret(g.object('NSArray', entries))
      }
      return true
    }
    case 'contentsOfDirectoryAtURL:includingPropertiesForKeys:options:error:': {
      const url = g.objects.get(g.x(2))?.value
      const options = g.x(4)
      const errPtr = g.x(5)
      const entries = listDirectoryEntries(g, url, { asURL: true, skipHidden: (options & 4) !== 0 })
      if (entries === null) {
        if (errPtr) {
          setCocoaError(g, errPtr, 260)
          g.ret(0)
        } else {
          g.ret(g.object('NSArray', []))
        }
      } else {
        g.ret(g.object('NSArray', entries))
      }
      return true
    }
    case 'attributesOfItemAtPath:error:': {
      const path = g.objects.get(g.x(2))?.value
      const errPtr = g.x(3)
      const found = resolveGuestFile(g, path)
      if (!found) {
        setCocoaError(g, errPtr, 260)
        g.ret(0)
        return true
      }
      const size = found.value instanceof Uint8Array ? found.value.byteLength : 0
      const modMs = g.fileDates.get(found.key)
      const attrs = {
        NSFileSize: size,
        NSFileType: found.isDir ? 'NSFileTypeDirectory' : 'NSFileTypeRegular',
        NSFileModificationDate: new Date(typeof modMs === 'number' ? modMs : 0),
      }
      g.ret(g.object('NSDictionary', attrs))
      return true
    }
    case 'createFileAtPath:contents:attributes:': {
      const path = g.objects.get(g.x(2))?.value
      if (typeof path !== 'string' || !path.length || g.bundleResources.contains(path)) {
        g.ret(0)
        return true
      }
      const data = g.x(3) ? g.objects.get(g.x(3))?.value : null
      const bytes = data instanceof Uint8Array ? data.slice() : new Uint8Array(0)
      g.files.set(path, bytes)
      g.fileDates.set(path, Date.now())
      g.ret(1)
      return true
    }
    case 'contentsAtPath:': {
      const path = g.objects.get(g.x(2))?.value
      const found = resolveGuestFile(g, path)
      if (!found || found.isDir || !(found.value instanceof Uint8Array)) {
        g.ret(0)
      } else {
        g.ret(g.object('NSData', found.value.slice()))
      }
      return true
    }
    case 'copyItemAtPath:toPath:error:':
    case 'copyItemAtURL:toURL:error:': {
      const src = g.objects.get(g.x(2))?.value
      const dst = g.objects.get(g.x(3))?.value
      const errPtr = g.x(4)
      if (typeof src !== 'string' || typeof dst !== 'string' || !src || !dst) {
        setCocoaError(g, errPtr, 513)
        g.ret(0)
        return true
      }
      const found = resolveGuestFile(g, src)
      if (!found) {
        setCocoaError(g, errPtr, 260)
        g.ret(0)
        return true
      }
      if (resolveGuestFile(g, dst) && !STANDARD_GUEST_DIRS.has(dst)) {
        setCocoaError(g, errPtr, 516)
        g.ret(0)
        return true
      }
      const now = Date.now()
      if (found.isDir) {
        const srcPrefix = withTrailingSlash(found.key)
        const dstPrefix = withTrailingSlash(dst)
        if (g.files.has(found.key)) {
          g.files.set(dst, null)
          g.fileDates.set(dst, now)
        }
        for (const [k, v] of [...g.files.entries()]) {
          if (k.startsWith(srcPrefix) && k.length > srcPrefix.length) {
            const targetKey = dstPrefix + k.slice(srcPrefix.length)
            g.files.set(targetKey, v instanceof Uint8Array ? v.slice() : v)
            g.fileDates.set(targetKey, now)
          }
        }
      } else {
        g.files.set(dst, found.value instanceof Uint8Array ? found.value.slice() : null)
        g.fileDates.set(dst, now)
      }
      g.ret(1)
      return true
    }
    case 'moveItemAtPath:toPath:error:':
    case 'moveItemAtURL:toURL:error:': {
      const src = g.objects.get(g.x(2))?.value
      const dst = g.objects.get(g.x(3))?.value
      const errPtr = g.x(4)
      if (typeof src !== 'string' || typeof dst !== 'string' || !src || !dst) {
        setCocoaError(g, errPtr, 513)
        g.ret(0)
        return true
      }
      const found = resolveGuestFile(g, src)
      if (!found) {
        setCocoaError(g, errPtr, 260)
        g.ret(0)
        return true
      }
      if (found.bundle) {
        setCocoaError(g, errPtr, 513)
        g.ret(0)
        return true
      }
      if (resolveGuestFile(g, dst) && !STANDARD_GUEST_DIRS.has(dst)) {
        setCocoaError(g, errPtr, 516)
        g.ret(0)
        return true
      }
      const now = Date.now()
      if (found.isDir) {
        const srcPrefix = withTrailingSlash(found.key)
        const dstPrefix = withTrailingSlash(dst)
        const toMove = []
        if (g.files.has(found.key)) {
          toMove.push([found.key, dst, g.files.get(found.key), g.fileDates.get(found.key) ?? now])
        }
        for (const [k, v] of g.files.entries()) {
          if (k.startsWith(srcPrefix) && k.length > srcPrefix.length) {
            toMove.push([k, dstPrefix + k.slice(srcPrefix.length), v, g.fileDates.get(k) ?? now])
          }
        }
        for (const [oldK] of toMove) { g.files.delete(oldK); g.fileDates.delete(oldK) }
        for (const [, newK, v, d] of toMove) { g.files.set(newK, v); g.fileDates.set(newK, d) }
      } else {
        const mod = g.fileDates.get(found.key) ?? now
        g.files.delete(found.key)
        g.fileDates.delete(found.key)
        g.files.set(dst, found.value)
        g.fileDates.set(dst, mod)
      }
      g.ret(1)
      return true
    }
    case 'removeItemAtPath:error:':
    case 'removeItemAtURL:error:': {
      const path = g.objects.get(g.x(2))?.value
      const errPtr = g.x(3)
      const found = resolveGuestFile(g, path)
      if (!found || found.bundle) {
        setCocoaError(g, errPtr, found?.bundle ? 513 : 260)
        g.ret(0)
        return true
      }
      let removed = g.files.delete(found.key)
      g.fileDates.delete(found.key)
      if (found.isDir) {
        const prefix = withTrailingSlash(found.key)
        for (const k of [...g.files.keys()]) {
          if (k.startsWith(prefix)) {
            g.files.delete(k)
            g.fileDates.delete(k)
            removed = true
          }
        }
      }
      if (!removed) setCocoaError(g, errPtr, 260)
      g.ret(removed ? 1 : 0)
      return true
    }
    case 'createDirectoryAtPath:withIntermediateDirectories:attributes:error:':
    case 'createDirectoryAtURL:withIntermediateDirectories:attributes:error:': {
      const path = g.objects.get(g.x(2))?.value
      const errPtr = g.x(5)
      if (typeof path !== 'string' || !path.length || g.bundleResources.contains(path)) {
        setCocoaError(g, errPtr, 513)
        g.ret(0)
        return true
      }
      g.files.set(path, null)
      g.fileDates.set(path, Date.now())
      g.ret(1)
      return true
    }
  }
  return false
}

// --- AVAudioSession ---
function ensureAudioSession(g, obj) {
  const rec = g.objects.get(obj)
  if (!rec) return null
  if (!rec.value || typeof rec.value !== 'object') {
    rec.value = {
      category: 'AVAudioSessionCategorySoloAmbient',
      mode: 'AVAudioSessionModeDefault',
      options: 0,
      active: false,
      outputVolume: typeof g.options.outputVolume === 'number' ? g.options.outputVolume : 0.5,
      otherAudioPlaying: Boolean(g.options.otherAudioPlaying),
      sampleRate: 44100,
      ioBufferDuration: 0.005,
    }
  }
  return rec.value
}

function retFloat32(g, value) {
  const dv = new DataView(new ArrayBuffer(8))
  dv.setFloat32(0, Number(value) || 0, true)
  g.reg('D0', dv.getBigUint64(0, true))
}

function audioSessionMessage(g, obj, name, selector) {
  if (name === 'AVAudioSessionRouteDescription') {
    if (selector === 'inputs' || selector === 'outputs') {
      g.ret(g.object('NSArray', []))
      return true
    }
    return false
  }
  if (name !== 'AVAudioSession') return false
  if (selector === 'sharedInstance') {
    const inst = g.sharedObject('AVAudioSession')
    ensureAudioSession(g, inst)
    g.ret(inst)
    return true
  }
  const session = ensureAudioSession(g, obj)
  if (!session) return false
  switch (selector) {
    case 'setCategory:error:': {
      const cat = g.objects.get(g.x(2))?.value
      if (typeof cat === 'string' && cat.length) session.category = cat
      g.ret(1)
      return true
    }
    case 'setCategory:withOptions:error:': {
      const cat = g.objects.get(g.x(2))?.value
      if (typeof cat === 'string' && cat.length) session.category = cat
      session.options = Number(g.reg(3))
      g.ret(1)
      return true
    }
    case 'setCategory:mode:options:error:': {
      const cat = g.objects.get(g.x(2))?.value
      const mode = g.objects.get(g.x(3))?.value
      if (typeof cat === 'string' && cat.length) session.category = cat
      if (typeof mode === 'string' && mode.length) session.mode = mode
      session.options = Number(g.reg(4))
      g.ret(1)
      return true
    }
    case 'setCategory:mode:routeSharingPolicy:options:error:': {
      const cat = g.objects.get(g.x(2))?.value
      const mode = g.objects.get(g.x(3))?.value
      if (typeof cat === 'string' && cat.length) session.category = cat
      if (typeof mode === 'string' && mode.length) session.mode = mode
      session.options = Number(g.reg(5))
      g.ret(1)
      return true
    }
    case 'setMode:error:': {
      const mode = g.objects.get(g.x(2))?.value
      if (typeof mode === 'string' && mode.length) session.mode = mode
      g.ret(1)
      return true
    }
    case 'setActive:error:':
    case 'setActive:withOptions:error:': {
      session.active = Boolean(g.x(2))
      g.ret(1)
      return true
    }
    case 'category':
      g.ret(g.object('NSString', session.category))
      return true
    case 'mode':
      g.ret(g.object('NSString', session.mode))
      return true
    case 'categoryOptions':
      g.ret(session.options)
      return true
    case 'outputVolume':
      retFloat32(g, session.outputVolume)
      return true
    case 'isOtherAudioPlaying':
      g.ret(session.otherAudioPlaying ? 1 : 0)
      return true
    case 'secondaryAudioShouldBeSilencedHint':
      g.ret(session.otherAudioPlaying ? 1 : 0)
      return true
    case 'sampleRate':
      g.double(0, session.sampleRate)
      return true
    case 'IOBufferDuration':
      g.double(0, session.ioBufferDuration)
      return true
    case 'isInputAvailable':
      g.ret(0)
      return true
    case 'recordPermission':
      g.ret(1970168948) // 'undt' (AVAudioSessionRecordPermissionUndetermined)
      return true
    case 'currentRoute':
      g.ret(g.object('AVAudioSessionRouteDescription', { inputs: [], outputs: [] }))
      return true
    case 'setPreferredSampleRate:error:':
    case 'setPreferredIOBufferDuration:error:':
    case 'overrideOutputAudioPort:error:':
      g.ret(1)
      return true
  }
  return false
}

function graphemeTable(g, cache, s) {
  let t = cache.get(s)
  if (t !== undefined) return t
  if (!nonSimpleText.test(s)) {
    t = { simple: true, s, len: s.length }
  } else {
    g.segmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    const chars = []
    const offsets = [0]
    let pos = 0
    for (const part of g.segmenter.segment(s)) {
      const ch = part.segment
      chars.push(ch)
      for (let j = 0; j < ch.length; j++) {
        const c = ch.charCodeAt(j)
        if (c < 128) pos += 1
        else if (c < 2048) pos += 2
        else if (c >= 0xd800 && c <= 0xdbff) {
          const next = ch.charCodeAt(j + 1)
          pos += (next >= 0xdc00 && next <= 0xdfff) ? 2 : 3
        } else if (c >= 0xdc00 && c <= 0xdfff && j > 0) {
          const prev = ch.charCodeAt(j - 1)
          pos += (prev >= 0xd800 && prev <= 0xdbff) ? 2 : 3
        } else pos += 3
      }
      offsets.push(pos)
    }
    t = { simple: false, s, chars, offsets, len: chars.length }
  }
  if (cache.size >= 32) cache.clear()
  cache.set(s, t)
  return t
}
function graphemeIndex(t, raw) {
  const off = Number(raw >> 16n)
  if (t.simple) return off
  const b = t.offsets
  let lo = 0, hi = b.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (b[mid] < off) lo = mid + 1
    else hi = mid
  }
  return lo < b.length && b[lo] === off ? lo : -1
}

function foundationRuntime(g) {
  const {refs,pin,get,host,invoke}=recordScope(()=>g)
  const oil=makeFoundation({
    ...host,
    cookie_message:(obj,name,s)=>cookieMessage(g,name,s,g.objects.get(obj)?.value,i=>g.objects.get(g.x(i))?.value)!==false,
    graphics_message:(obj,name,s,color)=>{g.noteDarkRead?.();return graphicsMessage(g,name,obj,s,g.objects.get(obj)?.value,color)!==false},
    interface_style:dark=>{g.noteDarkRead?.();return traits.interface_style(dark)},
    bind_name:(i,p)=>oil.bind_symbol(get(i),p),virtual_message:superclass=>g.message(superclass),
    result_pair:(a,b)=>g.ret(a,b),
    set_dynamic_color:(p,light,dark)=>{
      const record=g.objects.get(p),lightCss=get(light),darkCss=get(dark)
      if(lightCss===darkCss)record.value=lightCss
      else Object.defineProperty(record,'value',{configurable:true,enumerable:true,get:()=>{g.noteDarkRead?.();return g.options.dark?darkCss:lightCss}})
    },
    uptime_ms:()=>pin(performance.now()),
    real_le:(a,b)=>get(a)<=get(b),real_max:(a,b)=>pin(Math.max(get(a),get(b))),
    call_once:(pc,r)=>g.call(pc,{0:g.reg(r)}),
    call_provider:(pc,block,traits)=>g.call(pc,{0:block,1:traits})[0],
    call_closure:(pc,r)=>pin(g.call(pc,{8:g.reg(8),20:g.reg(r),21:0})),
    invalidate_observation:()=>g.invalidateObservation(),
    guest_hash:(start,value)=>g.hash(oil.cells[start],value?get(value):oil.cells[start+1]),
    read_block:(p,n)=>pin(g.read(p,n)),publish_table:(dict,n,original)=>g.allocateTable(dict,n,original),
    guest_symbol:i=>g.symbol(get(i)),suspend_task:reason=>g.suspend(reason),
    queue_block:block=>g.workQueue.push(block),
    write_words:(p,start,n)=>g.put(p,...oil.cells.subarray(start,start+n)),
    return_words:(start,n)=>g.ret(...oil.cells.subarray(start,start+n)),
    string_reg:i=>pin(g.str(i)),
    read_data:()=>pin(g.data()),
    as_text:(start,n)=>pin(decoder.decode(oil.bytes.subarray(start,start+n))),
    encode_text:i=>pin(encoder.encode(get(i))),
    store_data:(p,i)=>g.write(p,get(i)),
    read_utf8:(p,n)=>pin(g.string(p,n)),decode_utf8:i=>pin(decoder.decode(get(i))),
    scalar_text:cp=>pin(String.fromCodePoint(cp)),
    remove_percent_encoding:i=>{
      try{return pin(decodeURIComponent(get(i)))}
      catch{return 0}
    },
    segments:i=>{
      g.segmenter??=new Intl.Segmenter(undefined,{granularity:'grapheme'})
      return pin(Array.from(g.segmenter.segment(get(i)),part=>part.segment))
    },
    make_regex:(i,flags,recover)=>{
      try{return pin(new RegExp(get(i),get(flags)))}
      catch(error){if(!recover)throw error;return 0}
    },
    regex_iterator:(i,pattern)=>pin(get(i).matchAll(get(pattern))),
    regex_next:i=>pin(get(i).next().value),regex_exec:(pattern,i)=>pin(get(pattern).exec(get(i))),
    replace_all:(i,pattern,value)=>pin(get(i).replaceAll(get(pattern),get(value))),
    replace_matches:(i,pattern,value,n)=>pin(get(i).replace(get(pattern),m=>n-->0?get(value):m)),
    set_register:(i,key,index)=>{get(i)[key]=g.reg(index)},
    get_register:(i,key)=>get(i)[key]??0n,
    unicode_category:(i,kind)=>unicode[kind].test(get(i)),
    normalize_text:(i,form)=>pin(get(i).normalize(form)),
    remove_marks:i=>pin(get(i).replace(/\p{M}/gu,'')),locale_lower:i=>pin(get(i).toLocaleLowerCase()),
    collate:(a,b,numeric)=>get(a).localeCompare(get(b),undefined,{sensitivity:'accent',numeric}),
    text_less:(a,b)=>get(a)<get(b),contains_text:(i,v)=>get(i).includes(get(v)),
    any_value:(p,t)=>pin(g.anyValue(p,t||undefined)),
    bundle_has:i=>!!g.bundleResources.key(get(i)),bundle_contains:i=>g.bundleResources.contains(get(i)),
    null_value:()=>refs.push(null)-1,
    copy_bytes:i=>pin(get(i).slice()),json_string:i=>pin(JSON.stringify(get(i))),
    bundle_read:i=>pin(g.bundleResources.read(get(i))),
    bundle_file:(name,ext,folder)=>pin(g.bundleResources.resource(get(name),get(ext),get(folder),g.options.locale)),
    resolve_type:i=>g.resolveType(get(i)),
    dictionary_key_type:meta=>pin(g.dictionaryKeyType(meta)),
    dictionary_value:(p,strings,key)=>pin(g.dictionary(p,strings?16:32,strings?q=>g.strAt(q):undefined,get(key))),
    bridge_dictionary:(i,member,key)=>g.bridgeDictionary(get(i),member,get(key)),
    collection_value:(p,type)=>pin(g.collection(p,get(type))),
    dictionary_copy:i=>pin(Object.fromEntries(get(i))),
    return_numeric:i=>g.ret(Number(get(i)||0)),return_double:i=>g.double(0,Number(get(i)||0)),
    ask_permission:name=>g.options.permission(name),
    permission_callback:(i,pc,block,granted)=>{
      const parent=g.currentTask
      g.currentTask=get(i)
      try {g.call(pc,{0:block,1:+granted,2:0,21:0})}
      finally {g.currentTask=parent}
    },
    queue_notice_block:(block,first)=>g.workQueue.push(()=>g.call(g.ptr(block+16),{0:block,1:first,2:0,21:0})),
    cancel_local_notices:i=>g.options.cancelNotification(get(i)),
    copy_notice_data:i=>{
      const data=get(i)
      if(!data || (Object.getPrototypeOf(data)!==Object.prototype && Object.getPrototypeOf(data)!==null))return 0
      try{return pin(JSON.parse(JSON.stringify(data)))}catch{return 0}
    },
    queue_local_reply:(block,status)=>g.workQueue.push(()=>g.foundation.run('notice_completion',block,status)),
    post_local:(i,ack)=>{try{return pin(g.options.post(get(i),ack))}catch{return 0}},
    object_keys:i=>pin(Object.keys(get(i))),
    read_json_data:i=>{
      try{return refs.push(JSON.parse(decoder.decode(g.data(g.reg(i),g.reg(i+1)))))-1}catch{return 0}
    },
    encode_swift:(p,meta,table)=>pin(g.encodable(p,meta,table)),
    decode_swift:(i,meta,table,out,snake)=>g.decode(get(i),meta,table,out,snake),
    encoding_container:(i,meta)=>g.encodingContainer(get(i),meta),
    decoding_container:(i,snake,meta)=>g.decodingContainer(get(i),snake,meta),
    base64_decode:i=>{try{return pin(decodedResource(get(i)))}catch{return 0}},
    parse_json:i=>{try{return refs.push(JSON.parse(decoder.decode(get(i))))-1}catch{return 0}},
    encode_json:i=>pin(encoder.encode(JSON.stringify(get(i)))),
    ...hostedHost(g,pin,get),...calendarHost(g,pin,get),...numberHost(g,pin,get),...serviceHost(g,pin,get),...authHost(g,pin,get),
  })
  oil.run=(name,...args)=>invoke(oil[name],args,false,true)
  oil.value=(name,...args)=>invoke(oil[name],args,true,true)
  const strCache=new Map()
  const fastCharAt=(base)=>{
    const s=g.str(base),t=graphemeTable(g,strCache,s)
    const i=graphemeIndex(t,g.reg(0))
    if(i<0||i>=t.len){g.ret(0n,0n);return true}
    if(t.simple){g.ret(BigInt(s.charCodeAt(i)),0xe100000000000000n);return true}
    g.ret(...g.pair(t.chars[i]));return true
  }
  const fastIndexAfter=(base)=>{
    const s=g.str(base),t=graphemeTable(g,strCache,s)
    const i=graphemeIndex(t,g.reg(0))
    const next=i<0?t.len+1:i+1
    if(next>t.len){g.ret(0n,1n);return true}
    const off=t.simple?next:t.offsets[next]
    g.ret((BigInt(off)<<16n)|(next===0?15n:7n),0n);return true
  }
  const fastFoundation=new Map([
    ['_$s10Foundation11JSONDecoderC6decode_4fromxxm_AA4DataVtKSeRzlFTj',()=>{
      let parsed
      try{parsed=JSON.parse(decoder.decode(g.data(g.reg(1),g.reg(2))))}
      catch{g.decodingError();return true}
      g.decode(parsed,g.x(0),g.x(4),g.x(8),!!g.objects.get(g.x(20))?.snake)
      return true
    }],
    ['_$ss7DecoderP9container7keyedBys22KeyedDecodingContainerVyqd__Gqd__m_tKs9CodingKeyRd__lFTj',()=>{
      const dec=g.objects.get(g.ptr(g.x(20)))?.value
      g.decodingContainer(dec?.input,!!dec?.snake,g.x(0))
      return true
    }],
    ['_$sSe4fromxs7Decoder_p_tKcfCTj',()=>{
      const dec=g.objects.get(g.ptr(g.x(0)))?.value
      g.decode(dec?.input,g.x(1),g.x(2),g.x(8),!!dec?.snake)
      return true
    }],
    ['_$sSSySJSS5IndexVcig',()=>fastCharAt(1)],
    ['_$sSsySJSS5IndexVcig',()=>fastCharAt(3)],
    ['_$sSS5index5afterSS5IndexVAD_tF',()=>fastIndexAfter(1)],
    ['_$sSs5index5afterSS5IndexVAD_tF',()=>fastIndexAfter(3)],
    ['_$sSS5countSivg',()=>{g.ret(graphemeTable(g,strCache,g.str(0)).len);return true}],
    ['_$sSS10FoundationE36_unconditionallyBridgeFromObjectiveCySSSo8NSStringCSgFZ',()=>{
      const val=g.objects.get(g.x(0))?.value
      g.ret(...g.pair(val||''))
      return true
    }],
    ['_$sSS10FoundationE19_bridgeToObjectiveCSo8NSStringCyF',()=>{
      g.ret(g.object('NSString',g.str(0)))
      return true
    }],
    // Security.framework Keychain Services
    ['_SecItemAdd',()=>{g.ret(secItemAdd(g));return true}],
    ['_SecItemCopyMatching',()=>{g.ret(secItemCopyMatching(g));return true}],
    ['_SecItemUpdate',()=>{g.ret(secItemUpdate(g));return true}],
    ['_SecItemDelete',()=>{g.ret(secItemDelete(g));return true}],
    // CommonCrypto digests, HMAC and PBKDF2
    ['_CC_SHA256',()=>ccOneShotHash(g,sha256,32)],
    ['_CC_SHA256_Init',()=>ccHashInit(g,sha256)],
    ['_CC_SHA256_Update',()=>ccHashUpdate(g)],
    ['_CC_SHA256_Final',()=>ccHashFinal(g)],
    ['_CC_SHA512',()=>ccOneShotHash(g,sha512,64)],
    ['_CC_SHA512_Init',()=>ccHashInit(g,sha512)],
    ['_CC_SHA512_Update',()=>ccHashUpdate(g)],
    ['_CC_SHA512_Final',()=>ccHashFinal(g)],
    ['_CC_SHA384',()=>ccOneShotHash(g,sha384,48)],
    ['_CC_SHA384_Init',()=>ccHashInit(g,sha384)],
    ['_CC_SHA384_Update',()=>ccHashUpdate(g)],
    ['_CC_SHA384_Final',()=>ccHashFinal(g)],
    ['_CC_SHA1',()=>ccOneShotHash(g,sha1,20)],
    ['_CC_SHA1_Init',()=>ccHashInit(g,sha1)],
    ['_CC_SHA1_Update',()=>ccHashUpdate(g)],
    ['_CC_SHA1_Final',()=>ccHashFinal(g)],
    ['_CC_MD5',()=>ccOneShotHash(g,md5,16)],
    ['_CC_MD5_Init',()=>ccHashInit(g,md5)],
    ['_CC_MD5_Update',()=>ccHashUpdate(g)],
    ['_CC_MD5_Final',()=>ccHashFinal(g)],
    ['_CCHmac',()=>ccHmacOneShot(g)],
    ['_CCHmacInit',()=>ccHmacInit(g)],
    ['_CCHmacUpdate',()=>ccHmacUpdate(g)],
    ['_CCHmacFinal',()=>ccHmacFinal(g)],
    ['_CCKeyDerivationPBKDF',()=>ccKeyDerivationPBKDF(g)],
    // OSLog & NSLog
    ['_os_log_create',()=>osLogCreate(g)],
    ['_os_log_type_enabled',()=>osLogTypeEnabled(g)],
    ['_os_log_impl',()=>osLogImpl(g)],
    ['__os_log_impl',()=>osLogImpl(g)],
    ['_NSLog',()=>nsLogImpl(g)],
    ['_NSLogv',()=>nsLogImpl(g)],
  ])
  const bindings=new Map()
  oil.dispatch=name=>{
    const fast=fastFoundation.get(name)
    if(fast)return fast()
    let status=bindings.get(name)
    if(status===undefined) {
      status=oil.run('foundation_import',name)
      if(!status||status>=3)bindings.set(name,status)
    }
    if(status>=3)oil.run('invoke_adapter',status)
    return status===1||status>=3
  }
  return oil
}

// Local, in-memory objects. No selectors are forwarded to a host Objective-C
// runtime. Preferences, notifications and input belong to one simulation.
export class Foundation extends Clipboard {
  constructor(uc,bytes,options={}) {
    super(uc,bytes,options)
    // Scratch is never a GC root. Persistent references live in the guest's
    // object records and task maps where the arena can trace them.
    Object.defineProperty(this,'foundation',{value:foundationRuntime(this)})
    this.bundleResources=new BundleResources(options.resources)
    this.cookies=options.cookieStore??new GuestCookies(options.storage?.cookies)
    this.foundation.run('prepare_foundation')
  }
  swiftString(a,b) {
    const lo=typeof a==='bigint'?a:BigInt(a),hi=typeof b==='bigint'?b:BigInt(b)
    if((lo|hi)===0n)return ''
    const tag=Number((hi>>56n)&0xffn)
    if((tag&0xa0)===0xa0) {
      const n=tag&0xf
      if(n===0)return ''
      strView.setBigUint64(0,lo,true)
      strView.setBigUint64(8,hi,true)
      if(tag&0x40) {
        let ascii=true,out=''
        for(let i=0;i<n;i++) {
          const c=strBuf[i]
          if(c>=128){ascii=false;break}
          out+=String.fromCharCode(c)
        }
        if(ascii)return out
      }
      return decoder.decode(strBuf.subarray(0,n))
    }
    const len=Number(lo&0xffffffffffffn),ptr=Number(hi&0xffffffffffffn)
    if(len>1048576||!ptr)throw new Error('Unsupported Swift string storage '+hex(hi))
    const object=this.objects.get(ptr)
    return object?.name==='NSString'?object.value:this.string(ptr+32,len)
  }
  str(i=0) {return this.swiftString(this.reg(i),this.reg(i+1))}
  strAt(p) {return this.swiftString(this.word(p),this.word(p+8))}
  stringProtocol(p,type) {return this.foundation.value('string_protocol',p,type)}
  pair(s) {
    if(s==null)return [0n,0n]
    const value=String(s),len=value.length
    if(len<=15) {
      let ascii=true
      for(let i=0;i<len;i++) {
        const c=value.charCodeAt(i)
        if(c>=128){ascii=false;break}
        strBuf[i]=c
      }
      if(ascii) {
        for(let i=len;i<15;i++)strBuf[i]=0
        strBuf[15]=224|len
        return [strView.getBigUint64(0,true),strView.getBigUint64(8,true)]
      }
    }
    const data=encoder.encode(value)
    if(data.length<=15) {
      strBuf.fill(0)
      strBuf.set(data,0)
      strBuf[15]=160|data.length
      return [strView.getBigUint64(0,true),strView.getBigUint64(8,true)]
    }
    const oil=this.foundation
    oil.run('pack_large',data,len)
    return [oil.cells[360],oil.cells[361]]
  }
  retPair(s) {
    if(s==null){this.ret(0n,0n);return}
    const value=String(s),len=value.length
    if(len<=15) {
      let ascii=true
      for(let i=0;i<len;i++) {
        const c=value.charCodeAt(i)
        if(c>=128){ascii=false;break}
        strBuf[i]=c
      }
      if(ascii) {
        for(let i=len;i<15;i++)strBuf[i]=0
        strBuf[15]=224|len
        this.ret(strView.getBigUint64(0,true),strView.getBigUint64(8,true))
        return
      }
    }
    const data=encoder.encode(value)
    if(data.length<=15) {
      strBuf.fill(0)
      strBuf.set(data,0)
      strBuf[15]=160|data.length
      this.ret(strView.getBigUint64(0,true),strView.getBigUint64(8,true))
      return
    }
    const oil=this.foundation
    oil.run('pack_large',data,len)
    this.ret(oil.cells[360],oil.cells[361])
  }
  stringIndices(s) {
    const t=this.foundation.value('string_indices',{s})
    t.index??=i=>{
      const at=this.foundation.run('grapheme_position',t,i)
      return Number.isSafeInteger(at)?at:-1
    }
    t.at??=i=>BigInt(this.foundation.run('grapheme_at',t,i))
    return t
  }
  object(name,value,cls=0) {
    const addr=this.alloc(256)
    const isa=cls||this.symbol('_OBJC_CLASS_$_'+name)
    this.put(addr,isa,3)
    this.objects.set(addr,{name,value})
    return addr
  }
  sharedObject(name,value) {
    const existing=this.shared.get(name)
    if(existing!==undefined)return existing
    const addr=this.object(name,value)
    this.shared.set(name,addr)
    return addr
  }
  objName(addr) {
    const obj=this.objects.get(addr)
    if(obj?.name)return obj.name
    const sym=this.names.get(addr)
    if(sym) {
      if(sym.startsWith('_OBJC_CLASS_$_'))return sym.slice(14)
      if(sym.startsWith('_OBJC_METACLASS_$_'))return sym.slice(18)
      return sym
    }
    const type=this.typesByAddress.get(addr)
    if(type?.name)return type.name
    if(!addr)return 'nil'
    return this.foundation.value('object_name',addr)
  }
  message(superclass=false,obj=superclass?this.ptr(this.x(0)):this.x(0),selector=this.string(this.x(1))) {
    const name=this.objName(obj)
    if(name==='NSCache') {
      if(selector==='objectForKey:') {
        const keyObj=this.objects.get(this.x(2))?.value??this.x(2)
        this.noteStateRead?.('cache:'+obj)
        this.noteStateRead?.('cache:'+obj+':'+keyObj)
      } else if(selector==='setObject:forKey:'||selector==='setObject:forKey:cost:'||selector==='removeObjectForKey:') {
        const regIdx=selector==='removeObjectForKey:'?2:3
        const keyObj=this.objects.get(this.x(regIdx))?.value??this.x(regIdx)
        this.noteStateMutation?.('cache:'+obj+':'+keyObj)
        const cache=this.objects.get(obj)
        if(cache&&(cache.limit||cache.maxCost))this.noteStateMutation?.('cache:'+obj)
      } else if(selector==='removeAllObjects'||selector==='setCountLimit:'||selector==='setTotalCostLimit:') {
        this.noteStateMutation?.('cache:'+obj)
      }
    } else if(name==='NSDate'||name==='NSCalendar'||name==='NSDateFormatter'||name==='NSRelativeDateTimeFormatter') {
      this.noteBodyDynamic?.(true)
    } else if(name==='UIColor'||name==='UITraitCollection') {
      this.noteDarkRead?.()
    } else if(name!=='UIFontMetrics'&&name!=='UIFont'&&name!=='UIFontDescriptor'&&
        name!=='NSString'&&name!=='NSCharacterSet'&&name!=='NSParagraphStyle'&&
        name!=='NSNumber'&&name!=='NSValue'&&name!=='NSNull'&&
        name!=='NSURL'&&name!=='NSRegularExpression'&&name!=='NSLock') {
      this.noteBodyDynamic?.(false)
    }
    const key=name+'.'+selector
    if(this.options.objc)this.options.objc(key,this)
    this.objcCalls.add(key)
    if(!obj){this.ret(0n,0n);return}
    if((selector==='lock'||selector==='unlock'||selector==='release'||selector==='dealloc')&&name!=='UIPasteboard'&&name!=='AnyCancellable')return
    if(name==='NSJSONSerialization') {
      if(selector==='dataWithJSONObject:options:error:') {
        this.ret(this.object('NSData',encoder.encode(JSON.stringify(this.objects.get(this.x(2))?.value))))
        return
      }
      if(selector==='JSONObjectWithData:options:error:') {
        let json
        try{json=JSON.parse(decoder.decode(this.objects.get(this.x(2))?.value))}catch{json=undefined}
        if(json!==undefined) {
          this.ret(this.object(Array.isArray(json)?'NSArray':'NSDictionary',json))
        } else {
          const errOut=this.x(4)
          if(errOut)this.put(errOut,this.object('NSError',{code:3840}))
          this.ret(0)
        }
        return
      }
    }
    if(name==='NSDictionary'&&(selector==='objectForKey:'||selector==='objectForKeyedSubscript:')) {
      const dict=this.objects.get(obj)?.value,k=this.objects.get(this.x(2))?.value
      if(dict&&typeof dict==='object'&&typeof k==='string'&&Object.hasOwn(dict,k)&&dict[k] instanceof Date) {
        this.ret(this.object('NSDate',dict[k].getTime()/1000-APPLE_EPOCH_SEC))
        return
      }
    }
    if(webSocketMessage(this,obj,name,selector))return
    if(notificationMessage(this,obj,name,selector))return
    if(timerMessage(this,obj,name,selector))return
    if(fileManagerMessage(this,obj,name,selector))return
    if(audioSessionMessage(this,obj,name,selector))return
    if((isAnimationClass(name)||name==='CALayer')&&animationMessage(this,obj,selector))return
    if(isSpriteKitClass(name)&&spriteKitMessage(this,obj,selector))return
    if(isAudioClass(name)&&audioMessage(this,obj,selector))return
    if(isLocationClass(name)&&locationMessage(this,obj,selector))return
    if(isStoreKitClass(name)&&storeKitMessage(this,obj,selector))return
    if(isWebViewClass(name)&&webViewMessage(this,obj,selector))return
    if(isCombineClass(name)&&combineMessage(this,obj,selector))return
    if(isSwiftDataClass(name)&&swiftDataMessage(this,obj,selector))return
    if(isUTTypeClass(name)&&uttypeMessage(this,obj,selector))return
    if(isPhotosUIClass(name)&&photosUIMessage(this,obj,selector))return
    if(isCryptoKitClass(name)&&cryptoKitMessage(this,obj,selector))return
    if(isNetworkClass(name)&&networkMessage(this,obj,selector))return
    if(!this.foundation.run('objc_message',obj,name,selector))throw new Error('Unsupported Objective-C message '+key)
  }
  resume(waiter,registers={}) {
    this.bumpMutation?.()
    if(waiter?.reason!=='dispatch')return super.resume(waiter,registers)
    if(waiter.kind==='timer') {
      const idx=this.waiters.indexOf(waiter)
      if(idx<0)return false
      this.waiters.splice(idx,1)
      const timer=this.objects.get(waiter.timer)?.value
      if(!timer||!timer.valid)return false
      timer.waiter=null
      this.workQueue.push(()=>fireTimerNow(this,timer,true))
      return true
    }
    if(waiter.kind==='displaylink') {
      const idx=this.waiters.indexOf(waiter)
      if(idx>=0)this.waiters.splice(idx,1)
      stepDisplayLinks(this,(waiter.until??performance.now())/1000)
      return true
    }
    if(waiter.kind==='combine_debounce'||waiter.kind==='combine_timer') {
      return resumeCombineWaiter(this,waiter)
    }
    return this.foundation.run('resume_dispatch',waiter)
  }
  permissionResult(permission,granted) {
    this.bumpMutation?.()
    return this.foundation.run('permission_result',permission,granted)?this.resumeReady():0
  }
  notificationResult(id,delivered) {
    this.bumpMutation?.()
    return this.foundation.run('notification_result',{id,delivered})
  }
  close() {
    closeWebSockets(this)
    cleanupAudio(this)
    cleanupNetwork(this)
    if(this._timers) {
      for(const timer of [...this._timers])invalidateTimer(this,timer)
      this._timers.clear()
    }
    this._ccHashCtxs?.clear()
    this._ccHmacCtxs?.clear()
    this.pendingNotices?.clear()
    this.foundation?.run('clear_permissions')
    super.close()
  }
  allocateTable(dict,capacity=this.x(0),original=0) {
    const obj=this.foundation.run('allocate_table',dict,capacity,original,this.x(20))
    this.freshCollections.add(obj)
    return this.ret(obj)
  }
  // Hashes are private to this guest heap. Stable hashes keep runs reproducible.
  hash(seed,value) {
    return this.oil.hash(seed,value)
  }
  invalidateView(owner=0) {this.bumpMutation?.();this.foundation.run('mark_dirty',owner)}
  invalidateState(owner=0,id) {
    if(!this.foundation)return this.invalidateView(owner)
    if(id!==undefined)this.noteStateMutation?.(id)
    else this.bumpMutation?.()
    this.foundation.run('mark_dirty',owner)
  }
  invalidatePref(key) {
    if(!this.foundation)return this.invalidateView(0)
    if(key!==undefined)this.notePrefMutation?.(key)
    else this.bumpMutation?.()
    this.foundation.run('mark_dirty',0)
  }
  invalidateObservation() {
    const reg=this.x(20)?this.ptr(this.x(20)):0
    if(reg)this.noteObservationMutation?.(reg)
    else this.bumpMutation?.()
    this.foundation.run('mark_dirty',this.foundation.run('observed_owner'))
  }
  dispatch(name) {
    if(this.foundation.dispatch(name))return
    if(animationImport(this,name)||spriteKitImport(this,name)||audioImport(this,name)||
      locationImport(this,name)||storeKitImport(this,name)||webViewImport(this,name)||
      combineImport(this,name)||swiftDataImport(this,name)||uttypeImport(this,name)||
      photosUIImport(this,name)||cryptoKitImport(this,name)||networkImport(this,name))return
    return super.dispatch(name)
  }
}
