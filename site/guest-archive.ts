import makeSiteGuestCore from '../runtime/wasm/site-guest-core.mjs'
import { digest } from '../runtime/digest.mjs'

const core = makeSiteGuestCore({})

// File names and hashes come from the release build. Neither the URL of the
// page nor an event from the guest can select an archive or a remote origin.
export async function sample(file: 'Daylight.ipa' | 'FocusDial.apk', expected: string) {
  const unknown = core.demo_archive_error(file)
  if (unknown) throw new Error(unknown)
  const response = await fetch(new URL(file, import.meta.url), {
    mode: 'same-origin', credentials: 'omit', redirect: 'error',
  })
  if (!response.ok) throw new Error(core.archive_load_error(false))
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (!core.archive_digest_matches(await digest(bytes), expected)) {
    throw new Error(core.archive_changed_error(false))
  }
  return bytes
}
