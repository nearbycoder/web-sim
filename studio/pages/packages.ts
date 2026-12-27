import { unpackDex, unpackFile, type Package } from '../../web/packages'
import type { App } from '../../web/types'
import { digest } from '../../runtime/digest.mjs'
import makeStudioPagesPackages from '../../runtime/wasm/studio-pages-packages.mjs'
import { Simulator, type PreviewBuild } from '../ui/simulator'

const core=makeStudioPagesPackages({})
const CATALOG_FIELD='\x1f', CATALOG_ROW='\x1e'

export type Sample = {
  key:string, file:string, label:string, sha256:string, icon:string, color:string, test:string
}
declare const STUDIO_SAMPLES: Sample[]
export const examples=STUDIO_SAMPLES

function encodeSample(sample:Sample) {
  return [sample.key,sample.file,sample.label,sample.sha256,sample.icon,sample.color,sample.test].join(CATALOG_FIELD)
}
function sampleCatalog(samples:readonly Sample[]) {
  return samples.map(encodeSample).join(CATALOG_ROW)
}
const catalog=sampleCatalog(examples)

export function filterExamples(query:string,samples:readonly Sample[]=examples):Sample[] {
  if(!samples.length)return []
  const matchedRows=String(core.catalog_filter(sampleCatalog(samples),String(query??'')))
  if(!matchedRows)return []
  const matched=new Set(matchedRows.split(CATALOG_ROW))
  return samples.filter(sample=>matched.has(encodeSample(sample)))
}

const REQUEST_POLICY=JSON.parse(String(core.site_request_policy())) as {
  mode:'same-origin', credentials:'omit', redirect:'error', referrerPolicy:'no-referrer'
}

async function siteFile(path:string, signal:AbortSignal) {
  const response=await fetch(new URL(path,import.meta.url), { signal, ...REQUEST_POLICY })
  if(!response.ok)throw new Error(String(core.site_load_error(false)))
  return response
}

async function exampleFile(sample:Sample,signal:AbortSignal) {
  if(!examples.includes(sample) ||
    !Boolean(core.catalog_key_known(catalog,sample.key)) ||
    !Boolean(core.catalog_file_known(catalog,sample.file)))
    throw new Error(String(core.catalog_error(false)))
  const path=String(core.example_request_path(sample.file))
  if(!path)throw new Error(String(core.catalog_error(false)))
  const bytes=await (await siteFile(path,signal)).arrayBuffer()
  if(await digest(bytes)!==sample.sha256)
    throw new Error(String(core.catalog_changed_error(false)))
  return new File([bytes],sample.file)
}

// Bind only the current launch. A later file with the same package name
// cannot use a superseded archive or its saved data.
let pending:Package|undefined
function take(id:string) {
  const error=String(core.launch_error(Boolean(pending),pending?.app.id??'',id))
  if(error)throw new Error(error)
  const item=pending!
  pending=undefined
  return item
}

export async function localProgram(id:string) {
  const {program,assets}=take(id)
  return [program,assets] as const
}

export async function apkProgram(app:App,signal:AbortSignal,density:number,dark:boolean) {
  const {needsIssuers,...launch}=await unpackDex(app,take(app.id).program,signal,density,dark)
  // Some frameworks enumerate the built-in public root CAs at startup, even
  // in airplane mode. The guest still has no web gateway.
  let issuers:Uint8Array[]|undefined
  if(needsIssuers) {
    const publicRoots:string[]=await (await siteFile(String(core.roots_request_path()),signal)).json()
    issuers=publicRoots.map(value=>Uint8Array.from(atob(value),c=>c.charCodeAt(0)))
  }
  return {...launch,issuers}
}

export type ArchiveInfo={name:string,size:number,sha256:string}

export class BrowserSimulator extends Simulator {
  archive?:ArchiveInfo
  async run(source:Sample|File,signal:AbortSignal) {
    const file=source instanceof File ? source : await exampleFile(source,signal)
    const archiveError=String(core.package_error(file.name,file.size))
    if(archiveError)throw new Error(archiveError)
    const pack=await unpackFile(file,signal)
    signal.throwIfAborted()
    const {app}=pack
    const engineError=String(core.build_engine_error(app.engine))
    if(engineError)throw new Error(engineError)
    const platform=String(core.build_platform(app.engine)) as PreviewBuild['platform']
    const format=String(core.build_format(app.engine)) as PreviewBuild['format']
    const sampleSha=source instanceof File?'':source.sha256
    const revision=app.revision||''
    this.archive={name:file.name,size:file.size,
      sha256:String(core.archive_sha256(source instanceof File,revision,sampleSha))}
    const build:PreviewBuild={ app:{id:app.bundle,name:app.title}, platform, format }
    const identity=String(core.archive_identity(app.engine,app.hashes?.apk??'',app.hashes?.ipa??'',app.hashes?.appZip??''))
    const identityError=String(core.archive_identity_error(identity))
    if(identityError)throw new Error(identityError)
    const path=String(core.launch_path(identity))
    pending=pack
    try {
      await this.launch(app,build,path,signal)
    } finally {
      if(pending===pack)pending=undefined
    }
    return app
  }
}
