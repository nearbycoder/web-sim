# Guest networking and browser sign-in

Supported iOS URLSession calls and Android Kotlin/Wasm apps can use public HTTP and HTTPS APIs when Web Sim runs on its local Node server. The browser renders and executes the guest. The server relays individual HTTP requests, including requests to services that do not offer browser CORS access.

Start with `npm run dev`. For a private development API, add its exact origin to the server environment before starting the simulator.

```sh
WEB_SIM_HTTP_ORIGINS=http://127.0.0.1:8787,https://api.lan:9443 npm run dev
```

This adds local exceptions for **every guest** on that server. Use dedicated test services. The list accepts comma-separated origins without paths, credentials or wildcards. It does not restrict public destinations. HTTP is unencrypted. Prefer HTTPS and test accounts.

## Request path

- URLSession first checks the app's registered URLProtocol handlers. A request fulfilled by the app stays inside the guest, including a demo implemented by guest code.
- The browser sends one binary POST per network hop to `/api/http` on the simulator origin. The server requires the local Host, matching Origin, same-origin Fetch Metadata and a runtime-specific header. It continues to bind to loopback. A static file host alone cannot provide this feature.
- The gateway resolves and checks addresses for every hop, connects to a checked address and preserves the requested hostname for TLS verification. Loopback and private addresses require explicit exceptions. The simulator's own listener, reserved destinations and link-local addresses remain unavailable.
- Guest headers, status and payload travel inside a binary envelope. The outer fetch omits browser credentials. The server builds upstream headers from the guest's request and supplies its own connection, host, length and compression fields. A guest can send its own Authorization header. On a cross-origin redirect the client drops custom headers, explicit cookies and authorization, then checks the destination's cookie jar. It rejects HTTPS downgrades.
- The guest cookie jar respects domain, path, expiry, HttpOnly and Secure attributes. It uses [app storage](storage.md) scoped to the browser profile, bundle ID and immutable revision. A reload in the same tab can restore session cookies. Browser cookies stay separate. An unavailable store leaves the jar in memory and emits a storage event.
- Network events report method, status or numeric error, byte count and timing. They omit URLs, header values, bodies and cookie contents. Browser developer tools on the local machine can still inspect the transport.

The bridge limits each body to 4 MiB, checks both compressed and decoded sizes, allows 64 KiB of envelope metadata and follows up to ten redirects. Requests default to a 60-second timeout, capped at 120 seconds. Standard HTTP methods and common WebDAV methods are supported. The gateway does not provide arbitrary sockets, WebSockets, background downloads, certificate pinning, or a general APK runtime.

## Incremental iOS responses

An iOS URLSession data task with a delegate can receive bytes before the HTTP response ends. The gateway returns response headers first, then at most 16,384 parts of up to 64 KiB each, subject to the same total size and time limits. Compression is decoded incrementally. A part may split a UTF-8 character, a line, or an application message.

The worker serializes each delivery with other guest events. It waits for the delegate's response disposition before passing data to the app. A rejection or cancellation stops the underlying request. The transport waits for one delivery to finish before reading the next part. The guest receives one terminal success or error. Connection errors after partial data retain the data the app has already received.

The browser requests this format only for supported delegate tasks. A previously running gateway can still return a buffered response. Restart the local server to enable incremental delivery after upgrading. Completion handlers, Swift `data(for:)` and the Kotlin adapter continue to receive complete bodies.

## Android source apps

Use the suspending function in [Http.kt](../android/src/wasmJsMain/kotlin/api/Http.kt) from a Kotlin/Wasm coroutine. A response includes the HTTP status, final URL, lowercase header keys and binary body. The HTTP status is available even on a 4xx or 5xx response. A transport failure throws `HttpFailure` with a numeric code. Coroutine cancellation aborts the request.

```kotlin
import sim.android.http

suspend fun readCatalog(baseUrl: String): String {
    val reply = http("$baseUrl/catalog", headers = mapOf("Accept" to "application/json"))
    check(reply.status == 200)
    return reply.body.decodeToString()
}
```

This API is for source builds that opt into the simulator adapter. Existing Android libraries such as OkHttp need a compatible source adapter. The example catalog can still run entirely offline.

## iOS authentication

The SwiftUI WebAuthenticationSession adapter passes the guest's request to the host UI for consent. The guest creates its own authorization URL, random state and PKCE challenge through the imported Foundation, Security and CryptoKit APIs. The simulator does not inject app-specific credentials or change the installed binary.

The host can suspend the guest with `authenticate({url, callback, headers, ephemeral})` returning `{pending: id}`. Keep this data out of agent logs. To cancel, deliver `{error: 1}`. To return a callback, deliver `{url: callbackString}` to the matching waiter.

```js
const waiter = guest.waiters.find(w => w.reason === 'authentication' && w.request === id)
if (waiter && guest.resume(waiter, guest.authResponse(waiter, reply))) guest.advance()
```

The adapter checks the callback scheme, an HTTPS host and path when requested, the original redirect route when present, and a unique matching state when supplied. A matched callback can contain an authorization denial. The guest handles provider errors and any subsequent exchange. The callback itself is never fetched by the gateway. An ordinary browser may hand a custom scheme to an installed native app. Receiving that callback requires a suitable host integration, and live sign-in depends on the provider's redirect configuration.

## Verification

```sh
node --test tests/transport*.test.mjs tests/url-protocol.test.mjs
WEB_SIM_AUTH_IPA=/path/to/app.ipa WEB_SIM_AUTH_ACTION=1 node --test tests/transport-auth.test.mjs
WEB_SIM_TEST_DEMO_IPA=/path/to/demo.ipa node --test tests/transport-worker.test.mjs
```

The default tests use isolated HTTP fixtures, an optional local TLS fixture with a temporary certificate, and a compiled iOS probe when the toolchain is available. The streaming fixture withholds the final bytes until an ARM64 guest delegate records the first data callback. The optional IPA check expects a PKCE web sign-in control at the chosen action ID. It exercises cancellation, a state mismatch, provider denial and a synthetic callback. The final request is intercepted in memory and receives an offline error. No test performs a live sign-in or uses a personal account.

The optional worker test uses the private development fixture with Sign in and Try demo controls, a notification prompt, a searchable list and a chat editor. It loads the worker with a temporary IndexedDB implementation and intercepts all network activity. Checks cover sign-in cancellation, asynchronous callback handling, permission delivery, short search delays, draft editing, menus, pull-to-refresh, foldable resize, restart and reset. See [local iOS execution](ios-runtime.md) for bundle data, runtime limits and benchmarks.
