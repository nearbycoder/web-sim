// No server or guest-controlled requests. Resolve denials asynchronously so
// a guest never re-enters a Java method or a Swift callback during launch.
export function createTransport() {
  return Object.assign(async () => ({ error: -1009 }), {
    webSocket() { throw Object.assign(new Error('The Studio guest is offline.'), { code: -1009 }) },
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
  constructor() { throw new Error('Embedded web views require the desktop simulator.') }
}

// The desktop library can refresh icons by reopening a saved package. Pages
// never persists packages, so that message cannot look up a library entry.
export async function localProgram():Promise<never> {
  throw new Error('Choose the app file again.')
}
