import makeSiteGuestCore from '../runtime/wasm/site-guest-core.mjs'

const core = makeSiteGuestCore({})

// These are the host capabilities of the static player. Its dedicated iOS
// worker serializes messages using the same queue as the desktop application.
export { schedule } from '../web/storage.mjs'

export const profileId = () => core.offline_profile_id()

export async function openAppStorage() {
  let memory: Record<string, unknown> = {}
  let manifest = ''
  return {
    async load(fields: string[]) {
      return Object.fromEntries(fields.map(field => {
        const cached = core.offline_cache_entry(manifest, field) || Object.hasOwn(memory, field)
        return [field, structuredClone(cached ? memory[field] ?? [] : [])]
      }))
    },
    async save(patch: Record<string, unknown>) {
      Object.assign(memory, structuredClone(patch))
      for (const field of Object.keys(patch)) {
        manifest = core.offline_cache_add(manifest, field)
      }
    },
    async clear() {
      memory = {}
      manifest = ''
    },
  }
}

export function createTransport() {
  // Supplying the socket hook explicitly also closes Foundation's fallback
  // to the browser's native WebSocket constructor.
  const code = core.offline_error_code()
  const message = core.offline_socket_error()
  return Object.assign(async () => ({ error: code }), {
    webSocket() { throw Object.assign(new Error(message), { code }) },
    close() {},
  })
}

export function webRequest() { return undefined }
export function filePrompt() { throw new Error(core.offline_file_error()) }
export class IOSWebViewHost {
  constructor() { throw new Error(core.offline_webview_error()) }
}
