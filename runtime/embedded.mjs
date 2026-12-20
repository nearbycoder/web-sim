import { createHash } from 'node:crypto'
import { sep } from 'node:path'
import * as sea from 'node:sea'

// The release contains just the browser build under public/. Keep writable
// app libraries separate and never use the working directory to override a
// missing shell file. Only prepared web companions come from public/builds.
const keys = sea.isSea() ? new Set(sea.getAssetKeys()) : null
const cache = new Map()
export function embedded(path) {
  if (!keys) return
  const key = path.split(sep).join('/')
  if (key.startsWith('public/builds/')) return
  if (!key.startsWith('public/') || !keys.has(key)) return null
  if (!cache.has(key)) {
    const bytes = Buffer.from(sea.getRawAsset(key))
    // Supply a content revision in the same integer slot as stat.mtimeMs.
    const revision = createHash('sha256').update(bytes).digest().readUIntBE(0, 6)
    cache.set(key, {bytes, revision})
  }
  return cache.get(key)
}
