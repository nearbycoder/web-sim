import { unpackDex, unpackFile, type Package } from '../../web/packages'
import type { App } from '../../web/types'
import { digest } from '../../runtime/digest.mjs'
import { Simulator, type PreviewBuild } from '../ui/simulator'

export type Sample = {
  key:string, file:string, label:string, sha256:string, icon:string, color:string, test:string
}
declare const STUDIO_SAMPLES: Sample[]
export const examples=STUDIO_SAMPLES

async function siteFile(path:string, signal:AbortSignal) {
  const response=await fetch(new URL(path,import.meta.url), {
    signal, mode:'same-origin', credentials:'omit', redirect:'error', referrerPolicy:'no-referrer',
  })
  if(!response.ok)throw new Error('Could not load the example package. Reload the page and try again.')
  return response
}

async function exampleFile(sample:Sample,signal:AbortSignal) {
  if(!examples.includes(sample))throw new Error('Unknown example.')
  const bytes=await (await siteFile('../examples/'+sample.file,signal)).arrayBuffer()
  if(await digest(bytes)!==sample.sha256)throw new Error('The example version changed. Refresh Studio.')
  return new File([bytes],sample.file)
}

// Bind only the current launch. A later file with the same package name
// cannot use a superseded archive or its saved data.
let pending:Package|undefined
function take(id:string) {
  if(!pending || pending.app.id!==id)throw new Error('This launch has been replaced.')
  const item=pending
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
    const publicRoots:string[]=await (await siteFile('./roots.json',signal)).json()
    issuers=publicRoots.map(value=>Uint8Array.from(atob(value),c=>c.charCodeAt(0)))
  }
  return {...launch,issuers}
}

export type ArchiveInfo={name:string,size:number,sha256:string}

export class BrowserSimulator extends Simulator {
  archive?:ArchiveInfo
  async run(source:Sample|File,signal:AbortSignal) {
    const file=source instanceof File ? source : await exampleFile(source,signal)
    const pack=await unpackFile(file,signal)
    signal.throwIfAborted()
    const {app}=pack
    const android=app.engine==='APK'
    if(!android && app.engine!=='IPA')throw new Error('Choose an Android APK or an iOS device build.')
    this.archive={name:file.name,size:file.size,sha256:source instanceof File?(app.revision||''):source.sha256}
    const build:PreviewBuild={ app:{id:app.bundle,name:app.title},
      platform:android?'android':'ios',format:android?'apk':'ipa' }
    const identity=android ? app.hashes?.apk : app.hashes?.ipa ?? app.hashes?.appZip
    if(!identity)throw new Error('The archive could not be verified.')
    pending=pack
    try {
      await this.launch(app,build,'pages/'+identity,signal)
    } finally {
      if(pending===pack)pending=undefined
    }
    return app
  }
}
