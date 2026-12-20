// StoreKit, LocalAuthentication, CoreMotion and GameKit share the guest
// message surface and the same simulated work queue.
import { services, serviceFamily, serviceCall } from './iosservices.mjs'

const store = serviceFamily(services.storekit_registry, services.storekit_message, services.storekit_import)
export const storeKitHostNames = store.hostNames
export const isStoreKitClass = store.isClass
export const storeKitImport = store.dispatch
export const storeKitMessage = store.message

export function deliverBiometricsResult(g, matched) {
  return serviceCall(g, services.biometrics_result, matched)
}
