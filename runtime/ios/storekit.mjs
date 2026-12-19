import { invokeGuestBlock, retainGuestBlock } from './services.mjs'

const APPLE_EPOCH_SEC = 978307200

const LA_ERROR_DOMAIN = 'LAErrorDomain'
const LA_ERROR_AUTH_FAILED = -1
const LA_ERROR_BIOMETRY_NOT_ENROLLED = -7
const LA_ERROR_APP_CANCEL = -9
const LA_ERROR_INVALID_CONTEXT = -10

const LA_BIOMETRY_NONE = 0
const LA_BIOMETRY_TOUCH_ID = 1
const LA_BIOMETRY_FACE_ID = 2
const LA_BIOMETRY_OPTIC_ID = 4

const SK_ERROR_DOMAIN = 'SKErrorDomain'
const SK_TX_PURCHASING = 0
const SK_TX_PURCHASED = 1
const SK_TX_FAILED = 2
const SK_TX_RESTORED = 3
const SK_TX_DEFERRED = 4

const GK_ERROR_DOMAIN = 'GKErrorDomain'

const STOREKIT_CLASSES = new Set([
  // LocalAuthentication
  'LAContext',
  // StoreKit
  'SKPaymentQueue',
  'SKProductsRequest',
  'SKProductsResponse',
  'SKProduct',
  'SKPayment',
  'SKMutablePayment',
  'SKPaymentTransaction',
  'SKStoreReviewController',
  'SKReceiptRefreshRequest',
  'NSDecimalNumber',
  // CoreMotion
  'CMMotionManager',
  'CMAccelerometerData',
  'CMGyroData',
  'CMDeviceMotion',
  'CMAttitude',
  'CMMagnetometerData',
  // GameKit
  'GKLocalPlayer',
  'GKPlayer',
])

export const storeKitHostNames = new Set([
  // Swift StoreKit 2 Product.products(for:)
  '_$s8StoreKit7ProductV8products3forSayACGx_tYaKSlRzSS7ElementRtzlFZ',
  '_$s8StoreKit7ProductV8products3forSayACGSaySSG_tYaKFZ',
  '_$s8StoreKit7ProductV8products3forSayACGShySSG_tYaKFZ',
  'StoreKit.Product.products',
  '_storekit_products_for_identifiers',
  // Swift StoreKit 2 Product.purchase(options:)
  '_$s8StoreKit7ProductV8purchase7optionsAC14PurchaseResultOShyAC0E6OptionVG_tYaKF',
  'StoreKit.Product.purchase',
  // Swift StoreKit 2 Transaction.currentEntitlements
  '_$s8StoreKit11TransactionV19currentEntitlementsAC12TransactionsVvgZ',
  '_$s8StoreKit11TransactionV19currentEntitlementsAC12TransactionsVvg',
  'StoreKit.Transaction.currentEntitlements',
  '_storekit_current_entitlements',
])

export function isStoreKitClass(name) {
  return STOREKIT_CLASSES.has(name)
}

function nowRefSec() {
  return Date.now() / 1000 - APPLE_EPOCH_SEC
}

function retFloat32(g, value) {
  const dv = new DataView(new ArrayBuffer(8))
  dv.setFloat32(0, Number(value) || 0, true)
  g.reg('D0', dv.getBigUint64(0, true))
}

function makeError(g, domain, code, description) {
  return g.object('NSError', { domain, code, description })
}

function notifyDelegate(g, delegate, selector, ...args) {
  if (!delegate) return false
  let method
  try {
    const cls = g.ptr(delegate)
    if (cls && typeof g.method === 'function') method = g.method(cls, selector)
  } catch { method = undefined }
  if (!method?.imp) return false
  const selPtr = method.sel || (typeof g.cstring === 'function' ? g.cstring(selector) : 0)
  const regs = { 0: delegate, 1: selPtr, 21: 0 }
  for (let i = 0; i < args.length; i++) regs[2 + i] = args[i]
  g.call(method.imp, regs)
  return true
}

function unwrapStringCollection(g, ptr) {
  if (!ptr) return []
  const raw = g.objects.get(ptr)?.value
  const list = raw instanceof Set ? Array.from(raw) : (Array.isArray(raw) ? raw : [])
  const out = []
  for (const item of list) {
    if (typeof item === 'string') out.push(item)
    else if (typeof item === 'number') {
      const s = g.objects.get(item)?.value
      if (typeof s === 'string') out.push(s)
    }
  }
  return out
}

// ============================================================================
// LocalAuthentication (LAContext)
// ============================================================================

function currentBiometryType(g) {
  const enrolled = g.options?.biometricsEnrolled ?? true
  if (!enrolled) return LA_BIOMETRY_NONE
  const kind = String(g.options?.biometricsKind ?? 'faceid').trim().toLowerCase()
  if (kind === 'none') return LA_BIOMETRY_NONE
  if (kind === 'touchid' || kind === 'touch_id') return LA_BIOMETRY_TOUCH_ID
  if (kind === 'opticid' || kind === 'optic_id') return LA_BIOMETRY_OPTIC_ID
  return LA_BIOMETRY_FACE_ID
}

function ensureLAContext(g, obj) {
  const rec = g.objects.get(obj)
  if (rec?.value && typeof rec.value === 'object' && rec.value._la) return rec.value
  const ctx = {
    _la: true,
    obj,
    invalidated: false,
    localizedFallbackTitle: null,
    localizedCancelTitle: null,
    localizedReason: '',
    interactionNotAllowed: false,
  }
  if (rec) rec.value = ctx
  return ctx
}

export function deliverBiometricsResult(g, matched) {
  const pending = g._pendingBiometrics
  if (!pending || pending.length === 0) return false
  const entry = pending.shift()
  const ok = Boolean(matched)
  g.info?.('biometrics.result', { matched: ok, policy: entry.policy })
  if (!entry.block) return true
  if (ok) {
    invokeGuestBlock(g, entry.block, 1, 0)
  } else {
    const err = makeError(g, LA_ERROR_DOMAIN, LA_ERROR_AUTH_FAILED, 'Authentication failed.')
    invokeGuestBlock(g, entry.block, 0, err)
  }
  return true
}

function handleLAContext(g, obj, selector) {
  if (selector === 'new') {
    const inst = g.object('LAContext', null, obj)
    ensureLAContext(g, inst)
    g.ret(inst)
    return true
  }
  if (selector === 'init') {
    ensureLAContext(g, obj)
    g.ret(obj)
    return true
  }
  const ctx = ensureLAContext(g, obj)
  switch (selector) {
    case 'biometryType':
      g.ret(currentBiometryType(g))
      return true
    case 'canEvaluatePolicy:error:': {
      const errPtr = g.x(3)
      if (ctx.invalidated) {
        if (errPtr) g.put(errPtr, makeError(g, LA_ERROR_DOMAIN, LA_ERROR_INVALID_CONTEXT, 'Context has been invalidated.'))
        g.ret(0)
        return true
      }
      const enrolled = g.options?.biometricsEnrolled ?? true
      if (!enrolled) {
        if (errPtr) g.put(errPtr, makeError(g, LA_ERROR_DOMAIN, LA_ERROR_BIOMETRY_NOT_ENROLLED, 'Biometry is not enrolled.'))
        g.ret(0)
        return true
      }
      g.ret(1)
      return true
    }
    case 'localizedFallbackTitle':
      g.ret(ctx.localizedFallbackTitle !== null ? g.object('NSString', ctx.localizedFallbackTitle) : 0)
      return true
    case 'setLocalizedFallbackTitle:': {
      const val = g.x(2) ? g.objects.get(g.x(2))?.value : null
      ctx.localizedFallbackTitle = typeof val === 'string' ? val : null
      return true
    }
    case 'localizedCancelTitle':
      g.ret(ctx.localizedCancelTitle !== null ? g.object('NSString', ctx.localizedCancelTitle) : 0)
      return true
    case 'setLocalizedCancelTitle:': {
      const val = g.x(2) ? g.objects.get(g.x(2))?.value : null
      ctx.localizedCancelTitle = typeof val === 'string' ? val : null
      return true
    }
    case 'localizedReason':
      g.ret(g.object('NSString', ctx.localizedReason || ''))
      return true
    case 'setLocalizedReason:': {
      const val = g.x(2) ? g.objects.get(g.x(2))?.value : ''
      ctx.localizedReason = typeof val === 'string' ? val : ''
      return true
    }
    case 'interactionNotAllowed':
      g.ret(ctx.interactionNotAllowed ? 1 : 0)
      return true
    case 'setInteractionNotAllowed:':
      ctx.interactionNotAllowed = Boolean(g.x(2))
      return true
    case 'evaluatedPolicyDomainState': {
      const enrolled = g.options?.biometricsEnrolled ?? true
      g.ret(enrolled ? g.object('NSData', new Uint8Array([0x53, 0x49, 0x4d, 0x4c, 0x41, 0x30, 0x30, 0x31])) : 0)
      return true
    }
    case 'evaluatePolicy:localizedReason:reply:': {
      const policy = Number(g.x(2))
      const reasonVal = g.x(3) ? g.objects.get(g.x(3))?.value : ''
      const reason = typeof reasonVal === 'string' ? reasonVal : ''
      const block = retainGuestBlock(g, g.x(4))
      if (ctx.invalidated) {
        if (block) {
          g.workQueue.push(() => {
            const err = makeError(g, LA_ERROR_DOMAIN, LA_ERROR_INVALID_CONTEXT, 'Context has been invalidated.')
            invokeGuestBlock(g, block, 0, err)
          })
        }
        return true
      }
      const enrolled = g.options?.biometricsEnrolled ?? true
      if (!enrolled) {
        if (block) {
          g.workQueue.push(() => {
            const err = makeError(g, LA_ERROR_DOMAIN, LA_ERROR_BIOMETRY_NOT_ENROLLED, 'Biometry is not enrolled.')
            invokeGuestBlock(g, block, 0, err)
          })
        }
        return true
      }
      g.info?.('biometrics.prompt', { policy, biometryType: currentBiometryType(g), reason })
      if (typeof g.options?.biometricsAutoMatch === 'boolean') {
        const autoMatch = g.options.biometricsAutoMatch
        if (block) {
          g.workQueue.push(() => {
            if (autoMatch) {
              invokeGuestBlock(g, block, 1, 0)
            } else {
              const err = makeError(g, LA_ERROR_DOMAIN, LA_ERROR_AUTH_FAILED, 'Authentication failed.')
              invokeGuestBlock(g, block, 0, err)
            }
          })
        }
      } else {
        g._pendingBiometrics ??= []
        g._pendingBiometrics.push({ ctxObj: obj, block, policy, reason })
      }
      return true
    }
    case 'invalidate': {
      ctx.invalidated = true
      if (g._pendingBiometrics?.length) {
        const remaining = []
        for (const entry of g._pendingBiometrics) {
          if (entry.ctxObj === obj) {
            if (entry.block) {
              g.workQueue.push(() => {
                const err = makeError(g, LA_ERROR_DOMAIN, LA_ERROR_APP_CANCEL, 'Authentication canceled by application.')
                invokeGuestBlock(g, entry.block, 0, err)
              })
            }
          } else {
            remaining.push(entry)
          }
        }
        g._pendingBiometrics = remaining
      }
      return true
    }
    default:
      return false
  }
}

// ============================================================================
// StoreKit Sandbox Simulator
// ============================================================================

function ensureStoreKitState(g) {
  if (!g._storeKitState) {
    g._storeKitState = {
      observers: [],
      transactions: [],
      purchasedHistory: [],
      nextTxId: 1,
      reviewRequests: 0,
    }
    const seedEntitlements = g.options?.storeKitEntitlements
    if (Array.isArray(seedEntitlements)) {
      for (const item of seedEntitlements) {
        const productIdentifier = typeof item === 'string' ? item : item?.productIdentifier
        if (!productIdentifier) continue
        g._storeKitState.purchasedHistory.push({
          productIdentifier,
          transactionIdentifier: (typeof item === 'object' && item?.transactionIdentifier) || `sim-tx-seed-${g._storeKitState.nextTxId++}`,
          quantity: (typeof item === 'object' && Number(item?.quantity)) || 1,
          purchaseDate: nowRefSec(),
        })
      }
    }
  }
  return g._storeKitState
}

function getConfiguredCatalog(g) {
  const raw = g.options?.storeKitProducts ?? g.options?.products
  if (!raw) return null
  const map = new Map()
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (item && typeof item.productIdentifier === 'string') {
        map.set(item.productIdentifier, item)
      }
    }
  } else if (typeof raw === 'object') {
    for (const [id, item] of Object.entries(raw)) {
      if (item && typeof item === 'object') {
        map.set(id, { productIdentifier: id, ...item })
      }
    }
  }
  return map
}

function makeDefaultTitle(productId) {
  const tail = String(productId).split('.').pop() || productId
  return tail
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase())
}

function resolveProducts(g, identifiers) {
  const catalog = getConfiguredCatalog(g)
  const explicitInvalid = new Set(Array.isArray(g.options?.storeKitInvalidProducts) ? g.options.storeKitInvalidProducts : [])
  const defaultLocale = g.options?.locale || 'en-US'
  const products = []
  const invalidIds = []

  const ids = identifiers.length > 0
    ? identifiers
    : (catalog ? Array.from(catalog.keys()) : [])

  for (const id of ids) {
    if (!id || explicitInvalid.has(id)) {
      invalidIds.push(id)
      continue
    }
    if (catalog) {
      const spec = catalog.get(id)
      if (!spec) {
        invalidIds.push(id)
        continue
      }
      products.push(g.object('SKProduct', {
        productIdentifier: id,
        localizedTitle: spec.localizedTitle ?? spec.title ?? makeDefaultTitle(id),
        localizedDescription: spec.localizedDescription ?? spec.description ?? '',
        price: typeof spec.price === 'number' ? spec.price : Number(spec.price ?? 0.99),
        priceLocale: spec.priceLocale ?? spec.locale ?? defaultLocale,
      }))
    } else {
      if (/^(?:invalid|bad|unknown)\./i.test(id)) {
        invalidIds.push(id)
        continue
      }
      products.push(g.object('SKProduct', {
        productIdentifier: id,
        localizedTitle: makeDefaultTitle(id),
        localizedDescription: 'Simulated sandbox product',
        price: 0.99,
        priceLocale: defaultLocale,
      }))
    }
  }
  return { products, invalidIds }
}

function makeTransactionObject(g, { transactionIdentifier, transactionState, paymentObj, errorObj = 0, transactionDate = nowRefSec(), originalTransaction = 0 }) {
  return g.object('SKPaymentTransaction', {
    transactionIdentifier,
    transactionState,
    payment: paymentObj,
    error: errorObj,
    transactionDate,
    originalTransaction,
  })
}

function ensurePaymentQueue(g, obj) {
  const state = ensureStoreKitState(g)
  const rec = g.objects.get(obj)
  if (rec) rec.value = state
  return state
}

function handleStoreKit(g, obj, name, selector) {
  // --- NSDecimalNumber ---
  if (name === 'NSDecimalNumber') {
    if (selector === 'decimalNumberWithString:') {
      const s = g.x(2) ? g.objects.get(g.x(2))?.value : '0'
      const num = Number(s)
      g.ret(g.object('NSDecimalNumber', Number.isFinite(num) ? num : NaN))
      return true
    }
    if (selector === 'initWithString:') {
      const s = g.x(2) ? g.objects.get(g.x(2))?.value : '0'
      const num = Number(s)
      const rec = g.objects.get(obj)
      if (rec) rec.value = Number.isFinite(num) ? num : NaN
      g.ret(obj)
      return true
    }
    if (selector === 'zero') { g.ret(g.object('NSDecimalNumber', 0)); return true }
    if (selector === 'one') { g.ret(g.object('NSDecimalNumber', 1)); return true }
    if (selector === 'notANumber') { g.ret(g.object('NSDecimalNumber', NaN)); return true }
    const num = Number(g.objects.get(obj)?.value ?? 0)
    switch (selector) {
      case 'doubleValue': g.double(0, num); return true
      case 'floatValue': retFloat32(g, num); return true
      case 'intValue':
      case 'integerValue':
      case 'longValue':
      case 'longLongValue':
        g.ret(BigInt.asUintN(64, BigInt(Math.trunc(Number.isFinite(num) ? num : 0))))
        return true
      case 'boolValue': g.ret(num ? 1 : 0); return true
      case 'stringValue':
      case 'description':
        g.ret(g.object('NSString', String(num)))
        return true
      case 'decimalNumberByAdding:': {
        const other = Number(g.objects.get(g.x(2))?.value ?? 0)
        g.ret(g.object('NSDecimalNumber', num + other))
        return true
      }
      case 'decimalNumberByMultiplyingBy:': {
        const other = Number(g.objects.get(g.x(2))?.value ?? 0)
        g.ret(g.object('NSDecimalNumber', num * other))
        return true
      }
      default:
        return false
    }
  }

  // --- SKProduct ---
  if (name === 'SKProduct') {
    const prod = g.objects.get(obj)?.value || {}
    switch (selector) {
      case 'productIdentifier': g.ret(g.object('NSString', prod.productIdentifier || '')); return true
      case 'localizedTitle': g.ret(g.object('NSString', prod.localizedTitle || '')); return true
      case 'localizedDescription': g.ret(g.object('NSString', prod.localizedDescription || '')); return true
      case 'price': g.ret(g.object('NSDecimalNumber', Number(prod.price ?? 0))); return true
      case 'priceLocale': g.ret(g.object('NSLocale', prod.priceLocale || g.options?.locale || 'en-US')); return true
      case 'isDownloadable': g.ret(0); return true
      case 'subscriptionPeriod': g.ret(0); return true
      default: return false
    }
  }

  // --- SKProductsResponse ---
  if (name === 'SKProductsResponse') {
    const resp = g.objects.get(obj)?.value || { products: [], invalidProductIdentifiers: [] }
    switch (selector) {
      case 'products':
        g.ret(g.object('NSArray', [...resp.products]))
        return true
      case 'invalidProductIdentifiers':
        g.ret(g.object('NSArray', [...resp.invalidProductIdentifiers]))
        return true
      default:
        return false
    }
  }

  // --- SKProductsRequest ---
  if (name === 'SKProductsRequest') {
    if (selector === 'initWithProductIdentifiers:') {
      const ids = unwrapStringCollection(g, g.x(2))
      const rec = g.objects.get(obj)
      if (rec) rec.value = { productIdentifiers: ids, delegate: 0, cancelled: false, started: false }
      g.ret(obj)
      return true
    }
    const req = g.objects.get(obj)?.value || { productIdentifiers: [], delegate: 0, cancelled: false, started: false }
    switch (selector) {
      case 'delegate':
        g.ret(req.delegate || 0)
        return true
      case 'setDelegate:':
        req.delegate = g.x(2) || 0
        return true
      case 'start': {
        req.started = true
        req.cancelled = false
        g.workQueue.push(() => {
          if (req.cancelled) return
          const { products, invalidIds } = resolveProducts(g, req.productIdentifiers)
          const invalidStrObjs = invalidIds.map(id => g.object('NSString', id))
          const respObj = g.object('SKProductsResponse', {
            products,
            invalidProductIdentifiers: invalidStrObjs,
          })
          if (req.delegate) {
            notifyDelegate(g, req.delegate, 'productsRequest:didReceiveResponse:', obj, respObj)
            notifyDelegate(g, req.delegate, 'requestDidFinish:', obj)
          }
        })
        return true
      }
      case 'cancel':
        req.cancelled = true
        return true
      default:
        return false
    }
  }

  // --- SKReceiptRefreshRequest ---
  if (name === 'SKReceiptRefreshRequest') {
    if (selector === 'init' || selector === 'initWithReceiptProperties:') {
      const rec = g.objects.get(obj)
      if (rec) rec.value = { delegate: 0, cancelled: false }
      g.ret(obj)
      return true
    }
    const req = g.objects.get(obj)?.value || { delegate: 0, cancelled: false }
    if (selector === 'delegate') { g.ret(req.delegate || 0); return true }
    if (selector === 'setDelegate:') { req.delegate = g.x(2) || 0; return true }
    if (selector === 'cancel') { req.cancelled = true; return true }
    if (selector === 'start') {
      g.workQueue.push(() => {
        if (!req.cancelled && req.delegate) notifyDelegate(g, req.delegate, 'requestDidFinish:', obj)
      })
      return true
    }
    return false
  }

  // --- SKPayment & SKMutablePayment ---
  if (name === 'SKPayment' || name === 'SKMutablePayment') {
    if (selector === 'paymentWithProduct:') {
      const prodObj = g.x(2)
      const prod = prodObj ? g.objects.get(prodObj)?.value : null
      const payObj = g.object(name, {
        productIdentifier: prod?.productIdentifier || '',
        product: prodObj || 0,
        quantity: 1,
        applicationUsername: null,
        requestData: null,
        simulatesAskToBuyInSandbox: false,
      })
      g.ret(payObj)
      return true
    }
    if (selector === 'paymentWithProductIdentifier:') {
      const id = g.x(2) ? g.objects.get(g.x(2))?.value : ''
      g.ret(g.object(name, {
        productIdentifier: typeof id === 'string' ? id : '',
        product: 0,
        quantity: 1,
        applicationUsername: null,
        requestData: null,
        simulatesAskToBuyInSandbox: false,
      }))
      return true
    }
    const pay = g.objects.get(obj)?.value || { productIdentifier: '', quantity: 1 }
    switch (selector) {
      case 'productIdentifier': g.ret(g.object('NSString', pay.productIdentifier || '')); return true
      case 'quantity': g.ret(pay.quantity ?? 1); return true
      case 'setQuantity:': pay.quantity = Math.max(1, Number(g.x(2)) || 1); return true
      case 'applicationUsername': g.ret(pay.applicationUsername ? g.object('NSString', pay.applicationUsername) : 0); return true
      case 'setApplicationUsername:': {
        const v = g.x(2) ? g.objects.get(g.x(2))?.value : null
        pay.applicationUsername = typeof v === 'string' ? v : null
        return true
      }
      case 'requestData': g.ret(pay.requestData || 0); return true
      case 'setRequestData:': pay.requestData = g.x(2) || 0; return true
      case 'simulatesAskToBuyInSandbox': g.ret(pay.simulatesAskToBuyInSandbox ? 1 : 0); return true
      case 'setSimulatesAskToBuyInSandbox:': pay.simulatesAskToBuyInSandbox = Boolean(g.x(2)); return true
      default: return false
    }
  }

  // --- SKPaymentTransaction ---
  if (name === 'SKPaymentTransaction') {
    const tx = g.objects.get(obj)?.value || {}
    switch (selector) {
      case 'transactionIdentifier':
        g.ret(tx.transactionIdentifier ? g.object('NSString', tx.transactionIdentifier) : 0)
        return true
      case 'transactionState':
        g.ret(tx.transactionState ?? SK_TX_PURCHASING)
        return true
      case 'payment':
        g.ret(tx.payment || 0)
        return true
      case 'error':
        g.ret(tx.error || 0)
        return true
      case 'transactionDate':
        g.ret(g.object('NSDate', typeof tx.transactionDate === 'number' ? tx.transactionDate : nowRefSec()))
        return true
      case 'originalTransaction':
        g.ret(tx.originalTransaction || 0)
        return true
      default:
        return false
    }
  }

  // --- SKPaymentQueue ---
  if (name === 'SKPaymentQueue') {
    if (selector === 'defaultQueue') {
      const qObj = g.sharedObject('SKPaymentQueue')
      ensurePaymentQueue(g, qObj)
      g.ret(qObj)
      return true
    }
    if (selector === 'canMakePayments') {
      g.ret(g.options?.canMakePayments === false ? 0 : 1)
      return true
    }
    const queue = ensurePaymentQueue(g, obj)
    switch (selector) {
      case 'addTransactionObserver:': {
        const obs = g.x(2)
        if (obs && !queue.observers.includes(obs)) queue.observers.push(obs)
        return true
      }
      case 'removeTransactionObserver:': {
        const obs = g.x(2)
        queue.observers = queue.observers.filter(o => o !== obs)
        return true
      }
      case 'transactions':
        g.ret(g.object('NSArray', [...queue.transactions]))
        return true
      case 'addPayment:': {
        const paymentObj = g.x(2)
        const pay = paymentObj ? g.objects.get(paymentObj)?.value : null
        const productIdentifier = pay?.productIdentifier || ''
        const canPay = g.options?.canMakePayments !== false && g.options?.storeKitFailPurchases !== true
        let txObj
        if (!canPay) {
          const errObj = makeError(g, SK_ERROR_DOMAIN, 2, 'Payment could not be completed.')
          txObj = makeTransactionObject(g, {
            transactionIdentifier: null,
            transactionState: SK_TX_FAILED,
            paymentObj,
            errorObj: errObj,
          })
        } else {
          const txId = `sim-tx-${queue.nextTxId++}`
          const purchaseDate = nowRefSec()
          txObj = makeTransactionObject(g, {
            transactionIdentifier: txId,
            transactionState: SK_TX_PURCHASED,
            paymentObj,
            errorObj: 0,
            transactionDate: purchaseDate,
          })
          queue.purchasedHistory.push({
            productIdentifier,
            transactionIdentifier: txId,
            quantity: pay?.quantity ?? 1,
            paymentObj,
            originalTransaction: txObj,
            purchaseDate,
          })
          g.info?.('storekit.purchase', { productIdentifier, transactionIdentifier: txId })
        }
        queue.transactions.push(txObj)
        const observers = queue.observers.slice()
        g.workQueue.push(() => {
          const arr = g.object('NSArray', [txObj])
          for (const obs of observers) {
            if (!queue.observers.includes(obs)) continue
            notifyDelegate(g, obs, 'paymentQueue:updatedTransactions:', obj, arr)
          }
        })
        return true
      }
      case 'finishTransaction:': {
        const txObj = g.x(2)
        const idx = queue.transactions.indexOf(txObj)
        if (idx >= 0) queue.transactions.splice(idx, 1)
        const observers = queue.observers.slice()
        g.workQueue.push(() => {
          const arr = g.object('NSArray', [txObj])
          for (const obs of observers) {
            if (!queue.observers.includes(obs)) continue
            notifyDelegate(g, obs, 'paymentQueue:removedTransactions:', obj, arr)
          }
        })
        return true
      }
      case 'restoreCompletedTransactions':
      case 'restoreCompletedTransactionsWithApplicationUsername:': {
        const restoredObjs = queue.purchasedHistory.map(rec => {
          const payObj = rec.paymentObj || g.object('SKPayment', {
            productIdentifier: rec.productIdentifier,
            product: 0,
            quantity: rec.quantity ?? 1,
          })
          const txObj = makeTransactionObject(g, {
            transactionIdentifier: `sim-restore-${queue.nextTxId++}`,
            transactionState: SK_TX_RESTORED,
            paymentObj: payObj,
            errorObj: 0,
            transactionDate: nowRefSec(),
            originalTransaction: rec.originalTransaction || 0,
          })
          queue.transactions.push(txObj)
          return txObj
        })
        const observers = queue.observers.slice()
        g.workQueue.push(() => {
          if (restoredObjs.length > 0) {
            const arr = g.object('NSArray', restoredObjs)
            for (const obs of observers) {
              if (!queue.observers.includes(obs)) continue
              notifyDelegate(g, obs, 'paymentQueue:updatedTransactions:', obj, arr)
            }
          }
          for (const obs of observers) {
            if (!queue.observers.includes(obs)) continue
            notifyDelegate(g, obs, 'paymentQueueRestoreCompletedTransactionsFinished:', obj)
          }
        })
        return true
      }
      default:
        return false
    }
  }

  // --- SKStoreReviewController ---
  if (name === 'SKStoreReviewController') {
    if (selector === 'requestReview' || selector === 'requestReviewInScene:') {
      const state = ensureStoreKitState(g)
      state.reviewRequests++
      g.info?.('storekit.reviewRequested', { count: state.reviewRequests })
      return true
    }
    return false
  }

  return false
}

// ============================================================================
// CoreMotion (CMMotionManager & Data Types)
// ============================================================================

function ensureMotionManager(g, obj) {
  const rec = g.objects.get(obj)
  if (rec?.value && typeof rec.value === 'object' && rec.value._cm) return rec.value
  const overrides = g.options?.motion || {}
  const mgr = {
    _cm: true,
    obj,
    accelerometerUpdateInterval: 0.1,
    gyroUpdateInterval: 0.1,
    deviceMotionUpdateInterval: 0.1,
    magnetometerUpdateInterval: 0.1,
    accelerometerActive: false,
    gyroActive: false,
    deviceMotionActive: false,
    magnetometerActive: false,
    accelerometerHandler: 0,
    gyroHandler: 0,
    deviceMotionHandler: 0,
    acceleration: {
      x: overrides.acceleration?.x ?? 0,
      y: overrides.acceleration?.y ?? -1,
      z: overrides.acceleration?.z ?? 0,
    },
    rotationRate: {
      x: overrides.rotationRate?.x ?? 0,
      y: overrides.rotationRate?.y ?? 0,
      z: overrides.rotationRate?.z ?? 0,
    },
    gravity: {
      x: overrides.gravity?.x ?? 0,
      y: overrides.gravity?.y ?? -1,
      z: overrides.gravity?.z ?? 0,
    },
    userAcceleration: {
      x: overrides.userAcceleration?.x ?? 0,
      y: overrides.userAcceleration?.y ?? 0,
      z: overrides.userAcceleration?.z ?? 0,
    },
    attitude: {
      roll: overrides.attitude?.roll ?? 0,
      pitch: overrides.attitude?.pitch ?? 0,
      yaw: overrides.attitude?.yaw ?? 0,
    },
  }
  if (rec) rec.value = mgr
  return mgr
}

function makeAccelData(g, mgr) {
  return g.object('CMAccelerometerData', {
    ...mgr.acceleration,
    timestamp: performance.now() / 1000,
  })
}

function makeGyroData(g, mgr) {
  return g.object('CMGyroData', {
    ...mgr.rotationRate,
    timestamp: performance.now() / 1000,
  })
}

function makeDeviceMotion(g, mgr) {
  return g.object('CMDeviceMotion', {
    gravity: { ...mgr.gravity },
    userAcceleration: { ...mgr.userAcceleration },
    rotationRate: { ...mgr.rotationRate },
    attitude: { ...mgr.attitude },
    timestamp: performance.now() / 1000,
  })
}

function handleCoreMotion(g, obj, name, selector) {
  if (name === 'CMMotionManager') {
    if (selector === 'new') {
      const inst = g.object('CMMotionManager', null, obj)
      ensureMotionManager(g, inst)
      g.ret(inst)
      return true
    }
    if (selector === 'init') {
      ensureMotionManager(g, obj)
      g.ret(obj)
      return true
    }
    const mgr = ensureMotionManager(g, obj)
    switch (selector) {
      case 'isAccelerometerAvailable':
        g.ret(g.options?.accelerometerAvailable === false ? 0 : 1)
        return true
      case 'isGyroAvailable':
        g.ret(g.options?.gyroAvailable === false ? 0 : 1)
        return true
      case 'isDeviceMotionAvailable':
        g.ret(g.options?.deviceMotionAvailable === false ? 0 : 1)
        return true
      case 'isMagnetometerAvailable':
        g.ret(g.options?.magnetometerAvailable === false ? 0 : 1)
        return true
      case 'isAccelerometerActive':
        g.ret(mgr.accelerometerActive ? 1 : 0)
        return true
      case 'isGyroActive':
        g.ret(mgr.gyroActive ? 1 : 0)
        return true
      case 'isDeviceMotionActive':
        g.ret(mgr.deviceMotionActive ? 1 : 0)
        return true
      case 'isMagnetometerActive':
        g.ret(mgr.magnetometerActive ? 1 : 0)
        return true
      case 'accelerometerUpdateInterval':
        g.double(0, mgr.accelerometerUpdateInterval)
        return true
      case 'setAccelerometerUpdateInterval:':
        mgr.accelerometerUpdateInterval = g.double(0)
        return true
      case 'gyroUpdateInterval':
        g.double(0, mgr.gyroUpdateInterval)
        return true
      case 'setGyroUpdateInterval:':
        mgr.gyroUpdateInterval = g.double(0)
        return true
      case 'deviceMotionUpdateInterval':
        g.double(0, mgr.deviceMotionUpdateInterval)
        return true
      case 'setDeviceMotionUpdateInterval:':
        mgr.deviceMotionUpdateInterval = g.double(0)
        return true
      case 'magnetometerUpdateInterval':
        g.double(0, mgr.magnetometerUpdateInterval)
        return true
      case 'setMagnetometerUpdateInterval:':
        mgr.magnetometerUpdateInterval = g.double(0)
        return true
      case 'accelerometerData':
        g.ret(makeAccelData(g, mgr))
        return true
      case 'gyroData':
        g.ret(makeGyroData(g, mgr))
        return true
      case 'deviceMotion':
        g.ret(makeDeviceMotion(g, mgr))
        return true
      case 'startAccelerometerUpdates':
        mgr.accelerometerActive = true
        return true
      case 'startAccelerometerUpdatesToQueue:withHandler:': {
        mgr.accelerometerActive = true
        const block = retainGuestBlock(g, g.x(3))
        mgr.accelerometerHandler = block
        if (block) {
          g.workQueue.push(() => {
            if (!mgr.accelerometerActive) return
            invokeGuestBlock(g, block, makeAccelData(g, mgr), 0)
          })
        }
        return true
      }
      case 'stopAccelerometerUpdates':
        mgr.accelerometerActive = false
        mgr.accelerometerHandler = 0
        return true
      case 'startGyroUpdates':
        mgr.gyroActive = true
        return true
      case 'startGyroUpdatesToQueue:withHandler:': {
        mgr.gyroActive = true
        const block = retainGuestBlock(g, g.x(3))
        mgr.gyroHandler = block
        if (block) {
          g.workQueue.push(() => {
            if (!mgr.gyroActive) return
            invokeGuestBlock(g, block, makeGyroData(g, mgr), 0)
          })
        }
        return true
      }
      case 'stopGyroUpdates':
        mgr.gyroActive = false
        mgr.gyroHandler = 0
        return true
      case 'startDeviceMotionUpdates':
      case 'startDeviceMotionUpdatesUsingReferenceFrame:':
        mgr.deviceMotionActive = true
        return true
      case 'startDeviceMotionUpdatesToQueue:withHandler:':
      case 'startDeviceMotionUpdatesUsingReferenceFrame:toQueue:withHandler:': {
        mgr.deviceMotionActive = true
        const blockReg = selector === 'startDeviceMotionUpdatesUsingReferenceFrame:toQueue:withHandler:' ? 4 : 3
        const block = retainGuestBlock(g, g.x(blockReg))
        mgr.deviceMotionHandler = block
        if (block) {
          g.workQueue.push(() => {
            if (!mgr.deviceMotionActive) return
            invokeGuestBlock(g, block, makeDeviceMotion(g, mgr), 0)
          })
        }
        return true
      }
      case 'stopDeviceMotionUpdates':
        mgr.deviceMotionActive = false
        mgr.deviceMotionHandler = 0
        return true
      default:
        return false
    }
  }

  if (name === 'CMAccelerometerData') {
    const d = g.objects.get(obj)?.value || { x: 0, y: -1, z: 0, timestamp: 0 }
    if (selector === 'acceleration') {
      g.double(0, d.x ?? 0)
      g.double(1, d.y ?? -1)
      g.double(2, d.z ?? 0)
      return true
    }
    if (selector === 'timestamp') {
      g.double(0, d.timestamp ?? 0)
      return true
    }
    return false
  }

  if (name === 'CMGyroData') {
    const d = g.objects.get(obj)?.value || { x: 0, y: 0, z: 0, timestamp: 0 }
    if (selector === 'rotationRate') {
      g.double(0, d.x ?? 0)
      g.double(1, d.y ?? 0)
      g.double(2, d.z ?? 0)
      return true
    }
    if (selector === 'timestamp') {
      g.double(0, d.timestamp ?? 0)
      return true
    }
    return false
  }

  if (name === 'CMDeviceMotion') {
    const d = g.objects.get(obj)?.value || {
      gravity: { x: 0, y: -1, z: 0 },
      userAcceleration: { x: 0, y: 0, z: 0 },
      rotationRate: { x: 0, y: 0, z: 0 },
      attitude: { roll: 0, pitch: 0, yaw: 0 },
      timestamp: 0,
    }
    switch (selector) {
      case 'gravity':
        g.double(0, d.gravity?.x ?? 0)
        g.double(1, d.gravity?.y ?? -1)
        g.double(2, d.gravity?.z ?? 0)
        return true
      case 'userAcceleration':
        g.double(0, d.userAcceleration?.x ?? 0)
        g.double(1, d.userAcceleration?.y ?? 0)
        g.double(2, d.userAcceleration?.z ?? 0)
        return true
      case 'rotationRate':
        g.double(0, d.rotationRate?.x ?? 0)
        g.double(1, d.rotationRate?.y ?? 0)
        g.double(2, d.rotationRate?.z ?? 0)
        return true
      case 'attitude':
        g.ret(g.object('CMAttitude', { ...(d.attitude || { roll: 0, pitch: 0, yaw: 0 }) }))
        return true
      case 'timestamp':
        g.double(0, d.timestamp ?? 0)
        return true
      default:
        return false
    }
  }

  if (name === 'CMAttitude') {
    const a = g.objects.get(obj)?.value || { roll: 0, pitch: 0, yaw: 0 }
    if (selector === 'roll') { g.double(0, a.roll ?? 0); return true }
    if (selector === 'pitch') { g.double(0, a.pitch ?? 0); return true }
    if (selector === 'yaw') { g.double(0, a.yaw ?? 0); return true }
    return false
  }

  if (name === 'CMMagnetometerData') {
    const d = g.objects.get(obj)?.value || { x: 0, y: 0, z: 0, timestamp: 0 }
    if (selector === 'magneticField') {
      g.double(0, d.x ?? 0)
      g.double(1, d.y ?? 0)
      g.double(2, d.z ?? 0)
      return true
    }
    if (selector === 'timestamp') { g.double(0, d.timestamp ?? 0); return true }
    return false
  }

  return false
}

// ============================================================================
// GameKit (GKLocalPlayer)
// ============================================================================

function ensureLocalPlayer(g, obj) {
  const rec = g.objects.get(obj)
  if (rec?.value && typeof rec.value === 'object' && rec.value._gk) return rec.value
  const player = {
    _gk: true,
    authenticated: g.options?.gameKitAuthenticated ?? true,
    alias: g.options?.gameKitAlias ?? 'SimulatorPlayer',
    displayName: g.options?.gameKitDisplayName ?? 'Simulator Player',
    gamePlayerID: g.options?.gameKitPlayerID ?? 'G:simulator-game-player-0001',
    teamPlayerID: g.options?.gameKitTeamPlayerID ?? 'T:simulator-team-player-0001',
    underage: false,
    authenticateHandler: 0,
  }
  if (rec) rec.value = player
  return player
}

function handleGameKit(g, obj, name, selector) {
  if (name !== 'GKLocalPlayer' && name !== 'GKPlayer') return false
  if (name === 'GKLocalPlayer' && selector === 'localPlayer') {
    const pObj = g.sharedObject('GKLocalPlayer')
    ensureLocalPlayer(g, pObj)
    g.ret(pObj)
    return true
  }
  const player = ensureLocalPlayer(g, obj)
  switch (selector) {
    case 'isAuthenticated':
    case 'authenticated':
      g.ret(player.authenticated ? 1 : 0)
      return true
    case 'alias':
      g.ret(g.object('NSString', player.alias))
      return true
    case 'displayName':
      g.ret(g.object('NSString', player.displayName))
      return true
    case 'gamePlayerID':
    case 'playerID':
      g.ret(g.object('NSString', player.gamePlayerID))
      return true
    case 'teamPlayerID':
      g.ret(g.object('NSString', player.teamPlayerID))
      return true
    case 'isUnderage':
      g.ret(player.underage ? 1 : 0)
      return true
    case 'authenticateHandler':
      g.ret(player.authenticateHandler || 0)
      return true
    case 'setAuthenticateHandler:': {
      const block = retainGuestBlock(g, g.x(2))
      player.authenticateHandler = block
      if (block) {
        g.workQueue.push(() => {
          if (g.options?.gameKitAuthenticated === false) {
            player.authenticated = false
            const err = makeError(g, GK_ERROR_DOMAIN, 2, 'Game Center authentication cancelled.')
            invokeGuestBlock(g, block, 0, err)
          } else {
            player.authenticated = true
            invokeGuestBlock(g, block, 0, 0)
          }
        })
      }
      return true
    }
    default:
      return false
  }
}

// ============================================================================
// Swift StoreKit 2 Imports & Main Dispatchers
// ============================================================================

export function storeKitImport(g, name) {
  if (!storeKitHostNames.has(name)) return false

  if (
    name === '_$s8StoreKit7ProductV8products3forSayACGx_tYaKSlRzSS7ElementRtzlFZ' ||
    name === '_$s8StoreKit7ProductV8products3forSayACGSaySSG_tYaKFZ' ||
    name === '_$s8StoreKit7ProductV8products3forSayACGShySSG_tYaKFZ' ||
    name === 'StoreKit.Product.products' ||
    name === '_storekit_products_for_identifiers'
  ) {
    const ids = unwrapStringCollection(g, g.x(0))
    const { products } = resolveProducts(g, ids)
    g.ret(g.object('NSArray', products))
    return true
  }

  if (
    name === '_$s8StoreKit7ProductV8purchase7optionsAC14PurchaseResultOShyAC0E6OptionVG_tYaKF' ||
    name === 'StoreKit.Product.purchase'
  ) {
    const state = ensureStoreKitState(g)
    const prodObj = g.x(0) || g.x(20)
    const prod = prodObj ? g.objects.get(prodObj)?.value : null
    const productIdentifier = prod?.productIdentifier || ''
    const txId = `sim-tx-${state.nextTxId++}`
    const payObj = g.object('SKPayment', { productIdentifier, product: prodObj || 0, quantity: 1 })
    const txObj = makeTransactionObject(g, {
      transactionIdentifier: txId,
      transactionState: SK_TX_PURCHASED,
      paymentObj: payObj,
      errorObj: 0,
    })
    state.purchasedHistory.push({
      productIdentifier,
      transactionIdentifier: txId,
      quantity: 1,
      paymentObj: payObj,
      originalTransaction: txObj,
      purchaseDate: nowRefSec(),
    })
    g.info?.('storekit.purchase', { productIdentifier, transactionIdentifier: txId })
    g.ret(txObj)
    return true
  }

  if (
    name === '_$s8StoreKit11TransactionV19currentEntitlementsAC12TransactionsVvgZ' ||
    name === '_$s8StoreKit11TransactionV19currentEntitlementsAC12TransactionsVvg' ||
    name === 'StoreKit.Transaction.currentEntitlements' ||
    name === '_storekit_current_entitlements'
  ) {
    const state = ensureStoreKitState(g)
    const entitlements = state.purchasedHistory.map(rec => {
      if (rec.originalTransaction && g.objects.has(rec.originalTransaction)) {
        return rec.originalTransaction
      }
      const payObj = rec.paymentObj || g.object('SKPayment', {
        productIdentifier: rec.productIdentifier,
        product: 0,
        quantity: rec.quantity ?? 1,
      })
      return makeTransactionObject(g, {
        transactionIdentifier: rec.transactionIdentifier,
        transactionState: SK_TX_PURCHASED,
        paymentObj: payObj,
        errorObj: 0,
        transactionDate: rec.purchaseDate ?? nowRefSec(),
      })
    })
    g.ret(g.object('NSArray', entitlements))
    return true
  }

  return false
}

export function storeKitMessage(g, obj, nameOrSelector, maybeSelector) {
  const hasName = typeof maybeSelector === 'string'
  const name = hasName ? nameOrSelector : g.objName(obj)
  const selector = hasName ? maybeSelector : nameOrSelector
  if (!STOREKIT_CLASSES.has(name)) return false

  if (selector === 'alloc') {
    g.ret(g.object(name, null, obj))
    return true
  }

  if (name === 'LAContext') return handleLAContext(g, obj, selector)
  if (name.startsWith('SK') || name === 'NSDecimalNumber') return handleStoreKit(g, obj, name, selector)
  if (name.startsWith('CM')) return handleCoreMotion(g, obj, name, selector)
  if (name.startsWith('GK')) return handleGameKit(g, obj, name, selector)
  return false
}
