import makeStudioPagesPackages from '../../runtime/wasm/studio-pages-packages.mjs'

const core=makeStudioPagesPackages({})

export const profileId=()=>String(core.offline_profile_id())

export function offlineCacheKey(bundle:string, revision:string, sha256:string) {
  return String(core.offline_cache_key(bundle,revision,sha256))
}

export function offlineCacheReady(manifest:string, bundle:string, revision:string, sha256:string) {
  return Boolean(core.offline_cache_ready(manifest,bundle,revision,sha256))
}

export function offlineCacheRecord(manifest:string, bundle:string, revision:string, sha256:string) {
  return String(core.offline_cache_record(manifest,bundle,revision,sha256))
}

export function offlineReadiness(cached:boolean, verified:boolean, engineOk:boolean) {
  return String(core.offline_readiness(cached,verified,engineOk))
}

// No server or guest-controlled requests. Resolve denials asynchronously so
// a guest never re-enters a Java method or a Swift callback during launch.
export function createTransport() {
  const code=Number(core.offline_error_code())
  const message=String(core.offline_socket_error())
  return Object.assign(async () => ({ error: code }), {
    webSocket() { throw Object.assign(new Error(message), { code }) },
    close() {},
  })
}

export function webRequest(_app:string, _request:unknown, reply:()=>void) {
  queueMicrotask(()=>reply())
  return undefined
}

export function filePrompt(_app:string, _picker:unknown, reply:(files:never[])=>void) {
  const dialog=document.createElement('dialog')
  queueMicrotask(()=>reply([]))
  return dialog
}

export class IOSWebViewHost {
  constructor() { throw new Error(String(core.offline_webview_error())) }
}

// The desktop library can refresh icons by reopening a saved package. Pages
// never persists packages, so that message cannot look up a library entry.
export async function localProgram():Promise<never> {
  throw new Error(String(core.offline_local_program_error()))
}
