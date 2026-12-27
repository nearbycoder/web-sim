import { randomBytes } from 'node:crypto'
import { Problem } from './project.mjs'
import makeStudioHostProject from '../../runtime/wasm/studio-host-project.mjs'

const artifactCore = makeStudioHostProject({})
const digestStateBytes = 128
const digestOneShotLimit = 4 * 1024 * 1024

function artifactDigest(bytes) {
  if (bytes.byteLength <= digestOneShotLimit) return artifactCore.artifact_digest(bytes)
  if (!artifactCore.artifact_digest_begin()) throw new Error('Artifact digest failed.')
  const chunkSize = artifactCore.bytes.length - digestStateBytes
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    const chunk = bytes.subarray(offset, Math.min(bytes.byteLength, offset + chunkSize))
    artifactCore.bytes.set(chunk, digestStateBytes)
    if (!artifactCore.artifact_digest_update(digestStateBytes, chunk.byteLength)) {
      throw new Error('Artifact digest failed.')
    }
  }
  return artifactCore.artifact_digest_final()
}

// Results stay in the local process. A URL grants read access only to a
// particular compiled artifact. Builds are never shared by bundle identifier.
export function artifactStore({
  maxBytes=artifactCore.artifact_default_max_bytes(),
  limit=artifactCore.artifact_default_limit(),
  ttl=artifactCore.artifact_default_ttl(),
  now=Date.now,
}={}) {
  const builds=new Map()
  let used=0
  function trim() {
    for (const [id,b] of builds) {
      if (!artifactCore.artifact_expired(b.time,ttl,now()) && builds.size<=limit && used<=maxBytes) break
      used-=b.bytes.byteLength
      builds.delete(id)
    }
  }
  function save(output,app,platform,elapsed) {
    if (!artifactCore.artifact_allowed(output.bytes.byteLength,maxBytes)) {
      throw new Problem('Build exceeds the local artifact limit.',413)
    }
    const id = randomBytes(18).toString('hex')
    const {filename,format,bytes,manifest,warnings=[]}=output
    const summary={id,filename,format,platform,elapsed,app,size:bytes.byteLength,
      hash:artifactDigest(bytes),warnings}
    if (manifest) summary.manifest={...manifest,id:artifactCore.artifact_manifest_id(id)}
    builds.set(id,{...summary,bytes,time:now()})
    used+=summary.size
    trim()
    return summary
  }
  function get(id) {
    trim()
    const build=builds.get(id)
    if(!build)throw new Problem('This build expired. Run it again.',404)
    return build
  }
  const timer=setInterval(trim,60000)
  timer.unref()
  return {save,get,close(){clearInterval(timer);builds.clear();used=0}}
}
