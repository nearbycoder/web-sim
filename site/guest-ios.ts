import makeSiteGuestCore from '../runtime/wasm/site-guest-core.mjs'
import { unpackIPA } from '../runtime/ios/package.mjs'
import { ios } from '../web/ios'
import { sample } from './guest-archive'
import type { App } from '../web/types'

declare const DAYLIGHT_APP: App
const core = makeSiteGuestCore({})

export async function prepare() {
  return { app: DAYLIGHT_APP, open: ios }
}

// This is the static version of the localProgram interface used by ios().
// Reopen the original archive on each launch. The worker takes ownership of
// the executable buffer and UIKit loads loose PNGs from the verified bundle.
export async function localProgram(id: string) {
  const error = core.guest_local_id_error(id, DAYLIGHT_APP.id)
  if (error) throw new Error(error)
  const archive = core.guest_archive('ios') as 'Daylight.ipa' | 'FocusDial.apk'
  const bytes = await sample(archive, DAYLIGHT_APP.hashes!.ipa)
  const { binary, resources } = await unpackIPA(bytes)
  return [binary.buffer, { images: {}, resources }]
}
