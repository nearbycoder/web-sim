import { readFile,readdir,writeFile,mkdir,stat,lstat,rename,rm,mkdtemp } from 'node:fs/promises'
import { join,resolve } from 'node:path'
import { unpackIPA } from './ios/package.mjs'
import { unpackAPK } from './android/package.mjs'
import { installedCatalog,ipaDestination } from './library.mjs'
import { platformMask } from './platforms.mjs'
import { embedded } from './embedded.mjs'
import makePlatformsCore from './wasm/platforms-core.mjs'

const core=makePlatformsCore({})
const codeOf=error=>typeof error?.code==='string'?error.code:''
export const iosRoot=resolve(core.store_root('ios'))
export const androidRoot=resolve(core.store_root('android'))
const webRoot=resolve(core.store_root('web'))

function checkPackage(path,bytes) {
  const kind=core.package_kind(path)
  const error=core.archive_error(kind,bytes)
  if(error)throw new Error(error)
  return kind
}

function staleAPKIcon(app) {
  const version=app?.apkIconVersion??0
  const safe=typeof version==='number'&&Number.isSafeInteger(version)&&version>=0?version:-1
  return core.stale_apk_icon(
    typeof app?.engine==='string'?app.engine:'',
    !!app?.companion,
    typeof app?.bundle==='string'?app.bundle:'',
    typeof app?.id==='string'?app.id:'',
    typeof app?.revision==='string'?app.revision:'',
    typeof app?.hashes?.apk==='string'?app.hashes.apk:'',
    safe)
}

// A missing or half-written build must not prevent other apps from opening.
// Trust the containing store for the engine class, never a supplied path.
async function directory(root,store) {
  const entries=await readdir(root,{withFileTypes:true}).catch(e=>{if(core.missing_error(codeOf(e)))return [];throw e})
  const apps=[]
  for(const item of entries) {
    if(!core.entry_allowed(item.isDirectory(),item.name))continue
    try {
      const app=JSON.parse(await readFile(join(root,item.name,core.manifest_file()),'utf8'))
      if(app&&typeof app==='object')delete app.programId
      if(core.manifest_allowed(item.name,typeof app?.engine==='string'?app.engine:'',
        typeof app?.title==='string',store,item.name===app?.id,app?platformMask(app):0))apps.push(app)
    } catch(e) {if(!core.ignore_manifest_error(codeOf(e),e instanceof SyntaxError))throw e}
  }
  return apps.sort((a,b)=>core.compare_ids(a.id,b.id))
}

export const webBuilds=()=>directory(webRoot,'web')
export async function installedBuilds() {
  return installedCatalog(...await Promise.all([webBuilds(),directory(iosRoot,'ios'),directory(androidRoot,'android')]))
}

// Run once on server startup, before the control socket accepts installs.
// Leave the original program and any custom icon alone. Publish the icon
// before its manifest so a crash can only cause another scan.
export async function refreshInstalledIcons() {
  const apps=await directory(androidRoot,'android')
  for(const app of apps) {
    if(!staleAPKIcon(app))continue
    const path=core.publish_icon('APK',true).replace('%1',app.id)
    if(app.icon && app.icon!==core.default_icon() && app.icon!==path)continue
    const dir=join(androidRoot,app.id),program=join(dir,'program'),manifest=join(dir,core.manifest_file())
    try {
      const info=await lstat(program)
      if(!info.isFile() || core.archive_error('APK',info.size))continue
      const {app:source,icon}=await unpackAPK(await readFile(program))
      if(source.id!==app.id || source.bundle!==app.bundle || source.revision!==app.revision)continue
      const current=JSON.parse(await readFile(manifest,'utf8'))
      if(!staleAPKIcon(current) || current.id!==app.id || current.bundle!==app.bundle ||
         current.revision!==app.revision || current.icon!==app.icon)continue
      const tmp=await mkdtemp(join(androidRoot,core.import_prefix()))
      try {
        if(icon) {
          await writeFile(join(tmp,'icon.png'),icon,{mode:0o600})
          await rename(join(tmp,'icon.png'),join(dir,'icon.png'))
          current.icon=path
        }
        current.apkIconVersion=core.apk_icon_version()
        await writeFile(join(tmp,core.manifest_file()),JSON.stringify(current),{mode:0o600})
        await rename(join(tmp,core.manifest_file()),manifest)
      } finally {await rm(tmp,{recursive:true,force:true})}
    } catch { /* Keep a missing, unreadable or replaced archive eligible for a later attempt. */ }
  }
}

// Only the private control socket and local build scripts accept host paths.
// Publish the manifest last so incomplete installs never enter the library.
async function publish(root,app,binary,icon,assets) {
  await mkdir(root,{recursive:true,mode:0o700})
  app.icon=core.publish_icon(app.engine,!!icon).replace('%1',app.id)
  const dir=join(root,app.id),temp=await mkdtemp(join(root,core.import_prefix()))
  const data={program:binary,assets,'icon.png':icon,[core.manifest_file()]:JSON.stringify(app)}
  const files=core.publish_files().split('|')
  try {
    for(const name of files)if(data[name])await writeFile(join(temp,name),data[name],{mode:0o600})
    try {await rename(temp,dir)}
    catch(e) {
      if(!core.overwrite_error(codeOf(e)))throw e
      for(const name of files)await (data[name]?rename(join(temp,name),join(dir,name)):rm(join(dir,name),{force:true}))
    }
  } finally {await rm(temp,{recursive:true,force:true})}
  return app
}

export async function installBuild(path) {
  const kind=checkPackage(path,0)
  let bytes
  try {
    const info=await stat(path)
    if(!info.isFile())throw new Error(core.install_error(kind,false))
    checkPackage(path,info.size)
    bytes=await readFile(path)
  } catch(e) {throw e.code?new Error(core.install_error(kind,true).replace('%1',String(e.code))):e}
  if(kind==='APK') {
    const {app,binary,icon}=await unpackAPK(bytes)
    app.apkIconVersion=core.apk_icon_version()
    return publish(androidRoot,app,binary,icon)
  }
  const lzfse='public'+core.lzfse_path()
  const packed=embedded(lzfse)
  if(packed===null)throw new Error('The Web Sim executable is missing its LZFSE decoder.')
  const {app,binary,icon,images,resources}=await unpackIPA(bytes,packed?.bytes??await readFile(lzfse),kind)
  const {id,programId}=ipaDestination(app,await installedBuilds()),prefix=core.png_data_prefix()
  const assets=Object.fromEntries(Object.entries(images).map(([k,d])=>[k,prefix+Buffer.from(d).toString('base64')]))
  Object.assign(app,{id:programId,files:Object.keys(assets)})
  await publish(iosRoot,app,binary,icon,JSON.stringify({images:assets,resources}))
  return app.id===id?app:{...app,id,programId:app.id}
}
