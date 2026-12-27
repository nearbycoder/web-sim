import makeSiteGuestCore from '../runtime/wasm/site-guest-core.mjs'
import { dexProgram } from '../runtime/android/package.mjs'
import { dexActivity } from '../web/dex'
import { sample } from './guest-archive'
import type { App, Display, Launch } from '../web/types'

declare const FOCUS_APP: App
type Resources = NonNullable<Parameters<typeof dexActivity>[2]>
const core = makeSiteGuestCore({})

export async function prepare(display: Display) {
  const app = structuredClone(FOCUS_APP)
  const archive = core.guest_archive('android') as 'Daylight.ipa' | 'FocusDial.apk'
  const source = await sample(archive, app.hashes!.apk)
  const install = { strings: new Map(), density: display.dpi, dark: false } as
    Omit<Resources, 'source'> & { density: number, dark: boolean, internet: boolean }
  const dex = dexProgram(source, install)
  const permissions = app.android?.permissions?.length ?? 0
  const manifestError = core.offline_manifest_error(
    app.bundle, FOCUS_APP.bundle, !!install.internet, permissions)
  if (manifestError) throw new Error(manifestError)
  const { strings, resourceNames, resourceValues, resourceConfiguration, verifiedBaseConfig, localHttp,
    density, dark, ...manifest } = install
  Object.assign(app.android!, manifest)
  const resources = { source, strings, resourceNames, resourceValues, resourceConfiguration, verifiedBaseConfig, localHttp }
  return { app, open: (launch: Launch) => dexActivity(launch, dex, resources) }
}
