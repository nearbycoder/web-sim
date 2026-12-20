// These are the host capabilities of the static player. Its dedicated iOS
// worker serializes messages using the same queue as the desktop application.
export { schedule } from '../web/storage.mjs'

export const profileId = () => 'example'

export async function openAppStorage() {
  let memory: Record<string, unknown> = {}
  return {
    async load(fields: string[]) {
      return Object.fromEntries(fields.map(field => [field, structuredClone(memory[field] ?? [])]))
    },
    async save(patch: Record<string, unknown>) { Object.assign(memory, structuredClone(patch)) },
    async clear() { memory = {} },
  }
}

export function createTransport() {
  // Supplying the socket hook explicitly also closes Foundation's fallback
  // to the browser's native WebSocket constructor.
  return Object.assign(async () => ({ error: -1009 }), {
    webSocket() { throw Object.assign(new Error('The demo is offline.'), { code: -1009 }) },
    close() {},
  })
}

export function webRequest() { return undefined }
export function filePrompt() { throw new Error('The demo cannot open files.') }
export class IOSWebViewHost {
  constructor() { throw new Error('The demo cannot open web views.') }
}
