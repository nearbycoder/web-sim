# Guest state across refreshes

Reopen the same build in the same browser tab to resume its saved state. Changing the device, orientation, fold state or screen size preserves the app's storage. A fresh tab gets a separate simulator profile. Keep the tab open if you want to return to that profile. A browser that restores a closed tab's session may also restore its profile.

The simulator stores a random profile ID in `sessionStorage`. A reconnecting CLI or MCP session can get a new connection ID without changing the profile. App state lives in the origin's `web-sim-state` IndexedDB database. Its scope includes the profile, bundle identifier and immutable build revision. IPA imports use the archive digest. The Compose example uses its pinned source revision. Replacing the build starts fresh even when the bundle identifier is unchanged.

A session can resume only when the guest app saves its credentials through a supported API and the service still accepts them. The runtime restores guest preferences, files, simulated keychain bytes and the HTTP transport's cookie jar. It does not persist CPU registers, a navigation stack, in-flight requests or the contents of a host browser's cookie jar.

## Integration

Call `profileId()` in the main window. Pass that value, the bundle identifier and the revision to the worker. Keep these details out of agent event logs. The host can open a store as follows.

```js
import { openAppStorage } from './storage.mjs'

const store = await openAppStorage(profile, { bundle, revision })
const state = await store.load()
const preferences = new Map(state.preferences)
preferences.set('appearance', 'dark')
await store.save({ preferences: [...preferences] })
```

A load returns empty entry arrays for missing fields. Calling `load()` reads preferences, files and keychain data. The transport separately calls `load(['cookies'])`. A save captures the supplied entries at call time and updates those fields together in one transaction. Other fields stay untouched. Values can include ordinary dictionaries, arrays, strings, numbers, BigInts, dates, Maps, ArrayBuffers and Uint8Arrays. Cycles and host objects are unsupported.

Await a save before acknowledging a durable operation or terminating a worker. Compose loads preferences before starting Kotlin, serves synchronous reads from memory and queues writes as they occur. Closing the entire page while a write is still pending can interrupt it. Storage quota, browser policy and site data clearing can also affect persistence.

## Reset and privacy

Close the guest and its network transport before calling `await store.clear()` from the host. This removes all fields for that one build and rotates its key. Other open handles for that scope reject later operations until reopened. Clearing the origin's site data also discards other profiles and browser-imported packages. Closing a tab alone leaves encrypted records on disk until removed or evicted.

The store uses Web Crypto AES-GCM with a fresh IV for each field write and binds each record to its scope and field. The browser stores a non-extractable key in IndexedDB. Code running with access to that origin can still use the key. Keep the simulator on a trusted origin and use test accounts. The simulated keychain offers no hardware-backed protection.

Run `node --test tests/storage*.mjs` to check persistence, tab and build isolation, encryption, reset behavior, and Compose and cookie restoration. The tests use Web Crypto, an IndexedDB test double and a synthetic HTTP response. They make no login requests.
