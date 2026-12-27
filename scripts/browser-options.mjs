import { jpegOutput } from './ios-jpeg.mjs'
import makeReleaseOptions from '../runtime/wasm/release-options.mjs'

const core = makeReleaseOptions({})
const config = kind => JSON.parse(core.browser_build_options(kind))

// The production graph tests use the same entry points and split settings
// as the release build, with no file writes or asset preparation.
export const shell = config('shell')

// The redirect document has its own restrictive CSP and a classic script.
export const callback = config('callback')
export const workers = {...config('workers'), plugins:[jpegOutput]}

// Assemble the isolated headless Chromium command line used for automation.
export function headlessFlags({platform = process.platform, vulkan = false, benchmark = false,
  profile = '', port = 4173, query = '', token = ''} = {}) {
  const flags = core.assemble_chrome_args(String(platform), !!vulkan, !!benchmark,
    String(profile), port, String(query), String(token))
  return flags ? flags.split('\n') : []
}
export const chromeFlags = headlessFlags

export function useHeadlessVulkan(driver = '', linux = false, renderNode = false) {
  return core.headless_vulkan(String(driver), !!linux, !!renderNode)
}
