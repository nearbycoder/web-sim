import { openAppStorage, profileId } from './storage.mjs'
import makeWebDexUiCore from '../runtime/wasm/web-dex-ui-core.mjs'

const uiCore = makeWebDexUiCore()

// Two separately sealed fields per immutable APK build and simulator tab.
// File snapshots never include the software keystore or expose its aliases.
const keyLimit=uiCore.prefs_key_limit() // version + count + 32 entries with 128 UTF-16 units each
const snapshotLimit=uiCore.prefs_snapshot_limit()
function restore(data,limit=snapshotLimit) {
  const bytes=data instanceof Uint8Array,array=Array.isArray(data)
  const mode=uiCore.prefs_load_mode(bytes,bytes?data.byteLength:0,array,array?data.length:0)
  if(mode===0)return
  if(mode===1&&uiCore.prefs_snapshot_fits(data.byteLength,limit))return data
  if(bytes)data.fill(0)
  throw new Error('Invalid Android storage record.')
}

/**
 * @param {{bundle:string,revision?:string}} app
 * @param {(message:string)=>void} [notice]
 * @param {string} [profile] Optional profile for a headless host.
 */
export async function openDexPreferences(app,notice,profile) {
  let disk, warned=false, scheduled=false, dirty=false, keyDirty=false, disposed=false
  /** @type {Uint8Array|undefined} */
  let keys
  /** @type {Uint8Array|(()=>Uint8Array)|undefined} */
  let snapshot
  let pending=Promise.resolve()
  function temporary() {
    disk=undefined
    if(!warned)notice?.(uiCore.prefs_notice())
    warned=true
  }
  try {
    const source=await openAppStorage(profile??profileId(),app)
    const {dexPreferences,dexKeystore}=await source.load(['dexPreferences','dexKeystore'])
    keys=restore(dexKeystore,keyLimit)
    snapshot=restore(dexPreferences,snapshotLimit)
    disk=source
  } catch {temporary()}

  function materialize() {
    if(typeof snapshot==='function')snapshot=snapshot()
    return snapshot
  }
  function schedule(keyChange=false) {
    if(!disk||disposed)return
    if(keyChange)keyDirty=true
    else dirty=true
    if(scheduled)return
    scheduled=true
    // One encrypted write in flight and only the newest pending commit.
    // Do not join megabytes of file spans for superseded commits.
    pending=Promise.resolve().then(async()=>{
      try {
        while(disk&&(dirty||keyDirty)) {
          const patch={}
          if(dirty)patch.dexPreferences=materialize()
          if(keyDirty)patch.dexKeystore=keys
          dirty=keyDirty=false
          // save() snapshots both fields synchronously before encryption.
          await disk.save(patch)
        }
      } catch {temporary()}
      finally {scheduled=false}
    })
  }
  function clearKeys() {
    keys?.fill(0)
    keys=undefined
  }
  async function flush() { while(scheduled)await pending; return !!disk }

  return {
    get snapshot(){return materialize()},
    keystore:{
      get snapshot(){return keys},
      invalid(){clearKeys(); temporary()},
      /** @param {Uint8Array} bytes */
      save(bytes) {
        if(disposed)return
        if(!(bytes instanceof Uint8Array)||!uiCore.prefs_key_valid(bytes.byteLength))throw new RangeError('Invalid Android keystore size.')
        const next=Uint8Array.from(bytes)
        clearKeys()
        keys=next
        schedule(true)
      },
    },
    invalid() {
      snapshot=undefined
      temporary()
    },
    /** @param {Uint8Array} bytes */
    save(bytes) {
      if(disposed)return
      // The guest can immediately reuse scratch or restart its task. Take
      // ownership synchronously, then encrypt only the last commit in a turn.
      snapshot=Uint8Array.from(bytes)
      schedule()
    },
    // The VM has already frozen each span. A synchronous restart may
    // request the complete record before the scheduled write begins.
    /** @param {()=>Uint8Array} assemble */
    saveDeferred(assemble) {
      if(disposed)return
      snapshot=assemble
      schedule()
    },
    flush,
    async clear() {
      if (disposed) return
      clearKeys()
      snapshot = undefined
      dirty = keyDirty = false
      if (disk) {
        try { await disk.save({ dexPreferences: undefined, dexKeystore: undefined }) } catch {}
      }
    },
    async dispose() {
      disposed=true
      try { await flush() }
      finally { clearKeys(); snapshot=undefined; disk=undefined }
    },
  }
}
