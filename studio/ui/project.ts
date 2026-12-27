import type { App } from '../../web/types'
import { strToU8, zipSync } from 'fflate'

export type Platform='ios'|'android'
export type SourceMap=Record<string,string>
export type Project={version:1,app:{id:string,name:string},ios:SourceMap|null,android:SourceMap|null}
export type Workspace=Project & {key:string,updated:number,focus:string,open:string[],trusted:boolean,breakpoints:Record<string,number[]>}
export type Build={id:string,app:Project['app'],platform:Platform,filename:string,format:'apk'|'ipa'|'wasm',external?:boolean,
  elapsed:number,size:number,hash:string,warnings:string[],manifest?:App}
export type Tools={sandbox:boolean,detail:string,ios:{available:boolean,swift:boolean,detail:string},android:{available:boolean,kotlin:boolean,bundle:boolean,detail:string}}
export type Issue={path:string,line:number,column:number,severity:'warning'|'error',message:string}

export class ApiError extends Error {
  constructor(message:string,readonly diagnostics:string,readonly tool:string){super(message)}
}
export async function request<T>(path:string,data?:unknown,signal?:AbortSignal):Promise<T> {
  const upload=data instanceof File
  const response=await fetch(path,data===undefined?{signal}:{
    method:'POST',signal,headers:{'X-Studio-Action':'1','Content-Type':upload?'application/zip':'application/json'},
    body:upload?data:JSON.stringify(data),
  })
  if(!response.ok){
    const result=await response.json().catch(()=>({}))
    throw new ApiError(result.error||'The Studio server did not complete the request.',result.diagnostics||'',result.tool||'')
  }
  return response.headers.get('content-type')?.startsWith('application/json')?response.json():(await response.blob() as T)
}

export const template=(name:string)=>request<Project>('/studio/template/'+name)
export const osOf=(path:string):Platform=>path.startsWith('android/')?'android':'ios'
export const relative=(path:string)=>path.slice(path.indexOf('/')+1)
export const label=(os:Platform)=>os==='ios'?'iOS':'Android'
export function source(workspace:Workspace,path:string) {
  return workspace[osOf(path)]?.[relative(path)]
}
export function contents({app,ios,android}:Workspace):Project {return {version:1,app,ios,android}}
export function paths(project:Project,platform?:Platform) {
  const rank=(name:string)=>/(^|\/)(MainActivity\.(java|kt)|ContentView\.swift)$/.test(name)?0:
    /\.(kt|java|swift|m)$/.test(name)?1:name==='AndroidManifest.xml'?2:3
  return (platform?[platform]:['ios','android'] as Platform[]).flatMap(os=>
    Object.keys(project[os]||{}).sort((a,b)=>rank(a)-rank(b)||a.localeCompare(b)).map(file=>os+'/'+file))
}
export function draft(project:Project,trusted=true):Workspace {
  const open=(['ios','android'] as Platform[]).flatMap(os=>paths(project,os).slice(0,1))
  if(!open.length)throw new Error('No supported files in this project.')
  return {...project,key:crypto.randomUUID(),trusted,updated:0,focus:open[0],open,breakpoints:{}}
}

// Recovery must work without a server, even for unfinished native projects.
export function sourceArchive(workspace:Workspace) {
  const archive:Record<string,Uint8Array>=Object.create(null)
  archive['studio.json']=strToU8(JSON.stringify({...contents(workspace),draft:true},null,2))
  for(const path of paths(workspace)){
    const body=source(workspace,path)
    if(body!=null)archive['sources/'+path]=strToU8(body)
  }
  return new Blob([new Uint8Array(zipSync(archive,{level:1}))],{type:'application/zip'})
}

export async function newProject(name:string,id:string,ios:string,android:string) {
  const [objc,swift]=await Promise.all([template('blank'),template('modern')])
  const app={name:name.trim(),id:id.trim()}
  if(!/^[A-Za-z][A-Za-z0-9 _-]{0,47}$/.test(app.name))throw new Error('Start with a letter and use letters, digits, spaces, underscores and dashes.')
  if(!/^[A-Za-z][A-Za-z0-9]*(\.[A-Za-z][A-Za-z0-9]*)+$/.test(app.id))
    throw new Error('Use a bundle ID such as dev.example.notes.')
  function replace(files:SourceMap|null) {
    if(!files)return null
    return Object.fromEntries(Object.entries(files).map(([file,body])=>[file,
      body.replaceAll('"Hello"','"'+app.name+'"').replaceAll('dev.websim.hello',app.id)]))
  }
  return draft({version:1,app,ios:replace(ios==='none'?null:(ios==='swift'?swift:objc).ios),
    android:replace(android==='none'?null:(android==='kotlin'?swift:objc).android)})
}

// Workspaces have separate identities, even imports of the same bundle.
// Saves use one read/write transaction so a stale tab can't overwrite edits.
const db = new Promise<IDBDatabase>((resolve,reject)=>{
  const req=indexedDB.open('web-sim-studio',1)
  req.onupgradeneeded=()=>req.result.createObjectStore('workspaces',{keyPath:'key'})
  req.onsuccess=()=>resolve(req.result)
  req.onerror=()=>reject(req.error)
})

export async function listWorkspaces():Promise<Workspace[]>{
  const conn=await db
  return new Promise((resolve,reject)=>{
    const req=conn.transaction('workspaces').objectStore('workspaces').getAll()
    req.onerror=()=>reject(req.error)
    req.onsuccess=()=>resolve((req.result as Workspace[]).sort((a,b)=>b.updated-a.updated))
  })
}
export async function persist(workspace:Workspace) {
  const snapshot=structuredClone(workspace)
  const conn=await db
  return new Promise<void>((resolve,reject)=>{
    const tx=conn.transaction('workspaces','readwrite')
    const store=tx.objectStore('workspaces')
    const req=store.get(snapshot.key)
    req.onsuccess=()=>{
      if((req.result?.updated??0)!==snapshot.updated) {
        reject(new Error('Another tab changed or removed this project. Click Save failed to save a copy.'))
        tx.abort()
        return
      }
      snapshot.updated=Math.max(Date.now(),snapshot.updated+1)
      store.put(snapshot)
    }
    tx.oncomplete=()=>{workspace.updated=snapshot.updated;resolve()}
    tx.onabort=()=>reject(tx.error||new Error('Could not save this project in browser storage.'))
  })
}
export async function removeProject({key,updated}:Workspace) {
  const conn=await db
  return new Promise<void>((resolve,reject)=>{
    const tx=conn.transaction('workspaces','readwrite')
    const store=tx.objectStore('workspaces')
    const req=store.get(key)
    req.onsuccess=()=>{
      if(!req.result||req.result.updated!==updated){
        reject(new Error('The project changed in another tab. No files were deleted.'))
        tx.abort()
        return
      }
      store.delete(key)
    }
    tx.oncomplete=()=>resolve()
    tx.onabort=()=>reject(tx.error)
  })
}

export async function hash(text:string) {
  const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
}

export function download(url:Blob|string,name:string) {
  const a=document.createElement('a')
  a.href=typeof url==='string'?url:URL.createObjectURL(url)
  a.download=name
  document.body.append(a)
  a.click()
  a.remove()
  if(typeof url!=='string')setTimeout(()=>URL.revokeObjectURL(a.href),60000)
}
