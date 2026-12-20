import { digest } from '../runtime/digest.mjs'

// File names and hashes come from the release build. Neither the URL of the
// page nor an event from the guest can select an archive or a remote origin.
export async function sample(file: 'Daylight.ipa' | 'FocusDial.apk', expected: string) {
  if (file !== 'Daylight.ipa' && file !== 'FocusDial.apk') throw new Error('Unknown demo archive.')
  const response = await fetch(new URL(file, import.meta.url), {
    mode: 'same-origin', credentials: 'omit', redirect: 'error',
  })
  if (!response.ok) throw new Error('Could not load the bundled example.')
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (await digest(bytes) !== expected) throw new Error('The example changed. Reload this page to try again.')
  return bytes
}
