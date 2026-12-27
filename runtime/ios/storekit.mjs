// StoreKit, LocalAuthentication, CoreMotion and GameKit share the guest
// message surface and the same simulated work queue.
import { services, serviceFamily, serviceCall } from './iosservices.mjs'
import makeStoreKitCore from '../wasm/ios-storekit-core.mjs'

const store = serviceFamily(services.storekit_registry, services.storekit_message, services.storekit_import)
export const storeKitHostNames = store.hostNames
export const isStoreKitClass = store.isClass
export const storeKitImport = store.dispatch
export const storeKitMessage = store.message

export function deliverBiometricsResult(g, matched) {
  return serviceCall(g, services.biometrics_result, matched)
}

// Pure StoreKit product/transaction/entitlement/subscription/JWS formatting
// and validation lives in the zero-import Blood core engine.
const core = makeStoreKitCore({})
const text = value => value == null ? '' : String(value)

export const STOREKIT_TRANSACTION_PURCHASED = 1
export const STOREKIT_TRANSACTION_FAILED = 2
export const STOREKIT_TRANSACTION_RESTORED = 3
export const STOREKIT_TRANSACTION_DEFERRED = 4
export const STOREKIT_SUBSCRIPTION_DAY = 1
export const STOREKIT_SUBSCRIPTION_WEEK = 2
export const STOREKIT_SUBSCRIPTION_MONTH = 3
export const STOREKIT_SUBSCRIPTION_YEAR = 4

export function validProductIdentifier(identifier) {
  return core.product_identifier_valid(text(identifier))
}
export const productIdentifierValid = validProductIdentifier

export function defaultProductTitle(identifier) {
  return core.default_product_title(text(identifier))
}
export const productDefaultTitle = defaultProductTitle

export function validProductPrice(cents) {
  return core.price_valid(Number(cents) || 0)
}

export function formatProductPrice(cents, currency = 'USD') {
  return core.format_price(Number(cents) || 0, text(currency))
}
export const productPrice = formatProductPrice

export function formatProductPriceCents(cents) {
  return core.format_price_cents(Number(cents) || 0)
}

export function storeKitProductSummary(product) {
  const value = product && typeof product === 'object' ? product : {}
  return core.product_summary_json(
    text(value.productIdentifier ?? value.identifier),
    text(value.localizedTitle ?? value.title),
    Number(value.priceMinorUnits ?? value.cents) || 0,
    text(value.currency ?? value.priceCurrency ?? 'USD'),
  )
}

export function validTransactionStatus(status) {
  return core.transaction_status_valid(Number(status) || 0)
}

export function transactionStatusName(status) {
  return core.transaction_status_name(Number(status) || 0)
}

export function validTransactionIdentifier(identifier) {
  return core.transaction_identifier_valid(text(identifier))
}

export function formatStoreKitTransaction(transaction) {
  const value = transaction && typeof transaction === 'object' ? transaction : {}
  return core.transaction_summary_json(
    text(value.transactionIdentifier ?? value.id),
    text(value.productIdentifier ?? value.productId),
    Number(value.transactionState ?? value.status) || 0,
    Number(value.quantity ?? 1) || 0,
  )
}

export function isEntitlementActive(entitlement, nowMs = Date.now()) {
  const value = entitlement && typeof entitlement === 'object' ? entitlement : {}
  return core.entitlement_active(
    text(value.productIdentifier ?? value.productId),
    Number(value.transactionState ?? value.status ?? STOREKIT_TRANSACTION_PURCHASED) || 0,
    Number(value.expiresAt ?? value.expiresMs) || 0,
    Number(nowMs) || 0,
  )
}

export function storeKitEntitlementSummary(entitlement, nowMs = Date.now()) {
  const value = entitlement && typeof entitlement === 'object' ? entitlement : {}
  return core.entitlement_summary_json(
    text(value.productIdentifier ?? value.productId),
    text(value.transactionIdentifier ?? value.id),
    Number(value.transactionState ?? value.status ?? STOREKIT_TRANSACTION_PURCHASED) || 0,
    Number(value.expiresAt ?? value.expiresMs) || 0,
    Number(nowMs) || 0,
  )
}

export function validSubscriptionPeriod(unit, count) {
  return core.subscription_period_valid(Number(unit) || 0, Number(count) || 0)
}

export function subscriptionPeriodName(unit) {
  return core.subscription_period_name(Number(unit) || 0)
}

export function subscriptionPeriodISO8601(unit, count) {
  return core.subscription_period_iso(Number(unit) || 0, Number(count) || 0)
}

export function validSubscriptionStatus(status) {
  return core.subscription_status_valid(Number(status) || 0)
}

export function subscriptionStatusName(status) {
  return core.subscription_status_name(Number(status) || 0)
}

export function isSubscriptionActive(status, expiresMs, graceUntilMs = 0, nowMs = Date.now()) {
  return core.subscription_active(
    Number(status) || 0,
    Number(expiresMs) || 0,
    Number(graceUntilMs) || 0,
    Number(nowMs) || 0,
  )
}

export function storeKitSubscriptionSummary(subscription, nowMs = Date.now()) {
  const value = subscription && typeof subscription === 'object' ? subscription : {}
  return core.subscription_summary_json(
    text(value.productIdentifier ?? value.productId),
    text(value.originalTransactionIdentifier ?? value.originalTransactionId ?? value.transactionIdentifier),
    Number(value.status) || 0,
    Number(value.periodUnit ?? value.unit) || 0,
    Number(value.periodCount ?? value.count) || 0,
    Number(value.expiresAt ?? value.expiresMs) || 0,
    Number(nowMs) || 0,
  )
}

export function storeKitSubscriptionPlan(plan) {
  const value = plan && typeof plan === 'object' ? plan : {}
  return core.subscription_plan_json(
    text(value.productIdentifier ?? value.productId),
    Number(value.periodUnit ?? value.unit) || 0,
    Number(value.periodCount ?? value.count) || 0,
    Number(value.priceMinorUnits ?? value.cents) || 0,
    text(value.currency ?? 'USD'),
  )
}

export function validJwsCompact(token) {
  return core.jws_compact_valid(text(token))
}
export const validJws = validJwsCompact

export function composeJws(headerJson, payloadJson, signatureBytes) {
  const signature = typeof signatureBytes === 'string'
    ? new TextEncoder().encode(signatureBytes)
    : signatureBytes instanceof Uint8Array ? signatureBytes : new Uint8Array(0)
  return core.jws_compose(text(headerJson), text(payloadJson), signature)
}
export const formatJws = composeJws

export function formatJwsParts(headerPart, payloadPart, signaturePart) {
  return core.jws_format(text(headerPart), text(payloadPart), text(signaturePart))
}

export function jwsHeader(token) {
  return core.jws_header_json(text(token))
}

export function jwsPayload(token) {
  return core.jws_payload_json(text(token))
}

export function jwsPart(token, index) {
  return core.jws_part(text(token), Number(index) || 0)
}

export function jwsSignaturePart(token) {
  return core.jws_signature_part(text(token))
}

export function jwsSigningInput(token) {
  return core.jws_signing_input(text(token))
}

export function jwsAlgorithm(token) {
  return core.jws_alg(text(token))
}

export function jwsKeyId(token) {
  return core.jws_kid(text(token))
}

export function jwsPayloadExpiration(token) {
  return core.jws_payload_exp(text(token))
}

export function validJwsExpiration(token, nowSeconds = Math.floor(Date.now() / 1000)) {
  return core.jws_exp_valid(text(token), Number(nowSeconds) || 0)
}

function decodeWorkspace(length) {
  if (!(length > 0)) return new Uint8Array(0)
  return core.bytes.slice(0, length)
}

export function decodeJwsSignature(token) {
  return decodeWorkspace(core.jws_signature(text(token)))
}

export function encodeBase64UrlBytes(bytes) {
  const value = bytes instanceof Uint8Array ? bytes : new Uint8Array(0)
  return core.base64url_encode(value)
}

export function decodeBase64Url(textValue) {
  return decodeWorkspace(core.base64url_decode(text(textValue)))
}

export function validBase64Url(textValue) {
  return core.base64url_valid(text(textValue))
}
