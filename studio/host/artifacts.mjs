import { randomBytes, createHash } from 'node:crypto'
import { Problem } from './project.mjs'

// Results stay in the local process. A URL grants read access only to a
// particular compiled artifact. Builds are never shared by bundle identifier.
export function artifactStore({maxBytes=256*1024*1024,limit=32,ttl=30*60*1000,now=Date.now}={}) {
  const builds=new Map()
  let used=0
  function trim() {
    for (const [id,b] of builds) {
      if (b.time+ttl > now() && builds.size<=limit && used<=maxBytes) break
      used-=b.bytes.byteLength
      builds.delete(id)
    }
  }
  function save(output,app,platform,elapsed) {
    if (output.bytes.byteLength > maxBytes) throw new Problem('Build exceeds the local artifact limit.',413)
    const id = randomBytes(18).toString('hex')
    const {filename,format,bytes,manifest,warnings=[]}=output
    const summary={id,filename,format,platform,elapsed,app,size:bytes.byteLength,
      hash:createHash('sha256').update(bytes).digest('hex'),warnings}
    if (manifest) summary.manifest={...manifest,id:'studio-'+id}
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
