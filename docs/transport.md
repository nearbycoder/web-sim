# Guest networking and browser sign-in

Run `npm run dev` and open `http://127.0.0.1:4173/`. The local Node server relays supported guest requests to public services, including APIs without browser CORS support. Static hosting alone cannot relay these requests.

## Which connections work

| Runtime | Connection path |
| --- | --- |
| iOS development IPA | URLSession checks the app's registered URLProtocol handlers first. A guest demo can stay offline. Supported requests that need the network use the gateway. |
| Kotlin/Wasm source | The suspending [`sim.android.http` adapter](../android/src/wasmJsMain/kotlin/api/Http.kt) returns the status, final URL, headers and bytes. Transport failures throw `HttpFailure`. Coroutine cancellation aborts the request. |
| Android APK using DEX | Supported `HttpsURLConnection` calls and default OkHttp HTTPS GETs use the gateway under the restrictions below. |
| Swift source | The WASI runtime has no network imports. |
| Unity web build or Android reference | These use their own networking paths. Gateway limits apply only to adapter traffic. |

### Android APK limits

The manifest must declare `android.permission.INTERNET`. If it declares Network Security Config, the import worker must verify a supported default-trust policy in the current APK. For targets at API 28 or later, the [policy reader](../oil/apk/network-policy.oil) recognizes a simple base policy that disables cleartext or narrowly scoped local development exceptions. These exceptions never grant access to the host machine. The [guest socket implementation](../oil/dex/193-local-socket.oil) connects endpoints within the same VM only.

The two supported HTTPS paths share up to four active request slots. Guest connectivity must be enabled.

- `HttpsURLConnection` supports GET, HEAD, POST, PUT, DELETE and OPTIONS on a background worker. POST and PUT can send bodies. Each request and response body is limited to 32 KiB.
- The [OkHttp adapter](../oil/dex/171-okhttp-policy.oil) supports ordinary HTTPS GET requests with the tested OkHttp 5.5.0 client layout. Replies can contain up to 1 MiB. Application interceptors, the guest cache and callbacks still execute in the APK. The default `NO_COOKIES` client cannot read or update the URLConnection cookie jar. Queued requests can be canceled while waiting for a slot.

Node checks TLS for connections it opens. Public issuer enumeration requires a compatible server trust list matching Node's bundled public roots. Custom trust managers, client certificates, alternate hostname verifiers, certificate pinning and guest-supplied chain checks are unsupported. The OkHttp path also rejects custom DNS, proxies, socket factories and network interceptors. Apps requiring `X509TrustManagerExtensions` can fail at startup. The [Slip replay](../tests/dex-slip-apk.test.mjs) exercises local identity creation and stops at the app's custom TLS setup, before any transfer. For native Android networking, see [reference emulator setup](android-reference.md).

## Private development APIs

Allow an exact test origin when starting the server. This example permits a local HTTP service for supported iOS and Compose guests.

```sh
WEB_SIM_HTTP_ORIGINS=http://127.0.0.1:8787 npm run dev
```

Exceptions apply to **every guest using that server**. Supply comma-separated origins without paths, credentials or wildcards. Public destinations remain available. The simulator listener, link-local and reserved addresses stay blocked. HTTPS certificate checks and the DEX runtime's HTTPS requirement still apply.

## Browser sign-in

On desktop, compatible iOS apps and Android APKs can ask to open a sign-in page. Android browser requests use an implicit HTTPS VIEW intent. Web Sim supports an authorization code return using S256 PKCE and a matching state when the APK declares one eligible, exported VIEW activity with DEFAULT and BROWSABLE categories and a literal private scheme and host. The original launcher can receive a new intent, or a short-lived callback activity can process the return and finish. Web Sim does not register a scheme with your operating system. Providers that only open a native app may require testing on a real device.

Web Sim opens a regular browser tab. For an isolated test, start Web Sim in a separate browser profile. An app's ephemeral-session preference cannot create a private browser window.

1. In **Sign in with your browser**, check the provider host and choose **Continue**. Keep Web Sim open. Use **Open again** if the browser blocked the new tab.
2. Finish sign-in with the provider. Automatic return requires a supported authorization flow registered for the simulator's exact origin plus `/auth/return.html`, matching sign-in state and BroadcastChannel access in the same browser storage partition.
3. If the provider supplies a complete return link, paste or drop it into the masked field. Check for **Return link matches this sign-in**, then choose **Return to app**. Keep links, credentials and session data out of chat, agent commands, screenshots and logs.

| Symptom | What to do |
| --- | --- |
| **No matching sign-in** | Check the original tab, browser profile, hostname and port. Cancel stale attempts and start again. |
| Incomplete or mismatched link | Use the final return link from this attempt. The sign-in page address or selected text cannot finish sign-in. |
| Browser tries to open a mobile app | Web Sim keeps the app's declared redirect. If the provider offers only a private app link that the browser cannot deliver or copy, cancel. |
| Signed out after refresh | Check the [build, tab and storage warnings](storage.md). The provider page uses the normal browser session. Guest cookies stay separate. |

## Gateway behavior

The browser posts each hop to same-origin `/api/http` without browser credentials. The gateway checks destinations, rejects HTTPS downgrades and strips sensitive guest headers on cross-origin redirects. Limits are ten redirects, 4 MiB per body before and after decompression, and 64 KiB of metadata. Requests default to 60 seconds and cap at 120 seconds.

Supported iOS data-task delegates receive incremental chunks that may split characters or messages. Completion handlers, Swift `data(for:)` and Kotlin receive buffered responses.

Guest WebSockets (`ws:` and `wss:`) are supported directly by the browser transport (`NSURLSessionWebSocketTask` via `createWebSocket`). Target URLs are validated to require `ws:` or `wss:` without embedded credentials, and honor the simulator's offline and airplane state. Arbitrary raw TCP/UDP sockets remain unsupported.

## Network Link Conditioner

Web Sim enforces connectivity and simulated link conditions consistently across all runtimes inside [`web/transport.mjs`](../web/transport.mjs) before traffic reaches `/api/http` (with optional server-side shaping in [`runtime/http.mjs`](../runtime/http.mjs)):

| Profile | Latency | Bandwidth | Packet Loss | Offline |
| --- | --- | --- | --- | --- |
| `normal` | 0 ms | Unlimited | 0% | No |
| `lte` | 50 ms | 12,000 kbps | 0% | No |
| `3g` | 150 ms | 780 kbps | 0% | No |
| `edge` | 400 ms | 240 kbps | 0% | No |
| `lossy` | 200 ms | 1,500 kbps | 25% (deterministic) | No |
| `offline` | — | — | 100% | Yes (`-1009`) |

Whenever `online === false`, `airplane === true`, or `networkProfile === 'offline'`, HTTP and WebSocket requests fail immediately with an offline network error (`-1009`) without contacting `/api/http`. Custom `latencyMs` (0–10,000 ms) and `kbps` (0 = unlimited) overrides can be applied via Device Settings or the `configure` command.

Transport events omit URLs, headers and bodies. Local developer tools may still expose requests.
