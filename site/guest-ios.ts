import { unpackIPA } from '../runtime/ios/package.mjs'
import { ios } from '../web/ios'
import { sample } from './guest-archive'
import type { App } from '../web/types'

declare const DAYLIGHT_APP: App

export async function prepare() {
  return { app: DAYLIGHT_APP, open: ios }
}

// This is the static version of the localProgram interface used by ios().
// Reopen the original archive on each launch. The worker takes ownership of
// the executable buffer and UIKit loads loose PNGs from the verified bundle.
export async function localProgram(id: string) {
  if (id !== DAYLIGHT_APP.id) throw new Error('Unknown iOS example.')
  const bytes = await sample('Daylight.ipa', DAYLIGHT_APP.hashes!.ipa)
  const { binary, resources } = await unpackIPA(bytes)
  return [binary.buffer, { images: {}, resources }]
}
