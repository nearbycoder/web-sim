import { openAppStorage, profileId } from './storage.mjs'
import makeDexHost from '../runtime/wasm/dexhost.mjs'

const dexHost = makeDexHost()

// One opaque Oil snapshot per immutable APK build and simulator tab. The
// guest owns names, values and editor state. This bridge only moves bytes.
/**
 * @param {{bundle:string,revision?:string}} app
 * @param {(message:string)=>void} [notice]
 * @param {string} [profile] Optional profile for a headless host.
 */
export async function openDexPreferences(app,notice,profile) {
  let disk, snapshot, warned=false, scheduled=false
  let pending=Promise.resolve()
  function temporary() {
    disk=undefined
    if(!warned)notice?.(dexHost.prefs_notice())
    warned=true
  }
  try {
    const source=await openAppStorage(profile??profileId(),app)
    const {dexPreferences}=await source.load(['dexPreferences'])
    const mode=dexHost.prefs_load_mode(dexPreferences instanceof Uint8Array,dexPreferences instanceof Uint8Array?dexPreferences.byteLength:0,
      Array.isArray(dexPreferences),Array.isArray(dexPreferences)?dexPreferences.length:0)
    if(mode===1)snapshot=dexPreferences
    else if(mode===2)throw new Error('Invalid Android preferences.')
    disk=source
  } catch {temporary()}

  return {
    get snapshot(){return snapshot},
    invalid() {
      snapshot=undefined
      temporary()
    },
    /** @param {Uint8Array} bytes */
    save(bytes) {
      // The guest can immediately reuse scratch or restart its task. Take
      // ownership synchronously, then encrypt only the last commit in a turn.
      snapshot=Uint8Array.from(bytes)
      if(!disk||scheduled)return
      scheduled=true
      pending=Promise.resolve().then(()=>{
        scheduled=false
        return disk?.save({dexPreferences:snapshot})
      }).catch(temporary)
    },
    async flush() { await pending; return !!disk },
  }
}
