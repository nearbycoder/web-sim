import { dexProgram } from '../runtime/android/package.mjs'
import { dexActivity } from '../web/dex'
import { sample } from './guest-archive'
import type { App, Display, Launch } from '../web/types'

declare const FOCUS_APP: App
type Resources = NonNullable<Parameters<typeof dexActivity>[2]>

export async function prepare(display: Display) {
  const app = structuredClone(FOCUS_APP)
  const source = await sample('FocusDial.apk', app.hashes!.apk)
  const install = { strings: new Map(), density: display.dpi, dark: false } as
    Omit<Resources, 'source'> & { density: number, dark: boolean, internet: boolean }
  const dex = dexProgram(source, install)
  if (install.internet) throw new Error('The demo requires an offline APK.')
  const { strings, resourceNames, resourceValues, resourceConfiguration, verifiedBaseConfig, localHttp,
    density, dark, ...manifest } = install
  Object.assign(app.android!, manifest)
  const resources = { source, strings, resourceNames, resourceValues, resourceConfiguration, verifiedBaseConfig, localHttp }
  return { app, open: (launch: Launch) => dexActivity(launch, dex, resources) }
}
