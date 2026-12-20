import { readFile,readdir,writeFile,mkdir,stat,lstat,rename,rm,mkdtemp } from 'node:fs/promises'
import { join,resolve } from 'node:path'
import { unpackIPA } from './ios/package.mjs'
import { unpackAPK } from './android/package.mjs'
import { checkPackage,installedCatalog,ipaDestination,library,staleAPKIcon } from './library.mjs'
import { platformMask } from './platforms.mjs'
import { embedded } from './embedded.mjs'

export const iosRoot=resolve(library.store_root('ios'))
export const androidRoot=resolve(library.store_root('android'))
const webRoot=resolve(library.store_root('web'))

// A missing or half-written build must not prevent other apps from opening.
// Trust the containing store for the engine class, never a supplied path.
async function directory(root,store) {
  const entries=await readdir(root,{withFileTypes:true}).catch(e=>{if(library.missing_error(e.code||''))return [];throw e})
  const apps=[]
  for(const item of entries) {
    if(!library.entry_allowed(item.isDirectory(),item.name))continue
    try {
      const app=JSON.parse(await readFile(join(root,item.name,library.manifest_file()),'utf8'))
      if(app&&typeof app==='object')delete app.programId
      if(library.manifest_allowed(item.name,typeof app?.engine==='string'?app.engine:'',
        typeof app?.title==='string',store,item.name===app?.id,app?platformMask(app):0))apps.push(app)
    } catch(e) {if(!library.ignore_manifest_error(e.code||'',e instanceof SyntaxError))throw e}
  }
  return apps.sort((a,b)=>library.compare_ids(a.id,b.id))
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
    const path=library.publish_icon('APK',true).replace('%1',app.id)
    if(app.icon && app.icon!==library.default_icon() && app.icon!==path)continue
    const dir=join(androidRoot,app.id),program=join(dir,'program'),manifest=join(dir,library.manifest_file())
    try {
      const info=await lstat(program)
      if(!info.isFile() || library.archive_error('APK',info.size))continue
      const {app:source,icon}=await unpackAPK(await readFile(program))
      if(source.id!==app.id || source.bundle!==app.bundle || source.revision!==app.revision)continue
      const current=JSON.parse(await readFile(manifest,'utf8'))
      if(!staleAPKIcon(current) || current.id!==app.id || current.bundle!==app.bundle ||
         current.revision!==app.revision || current.icon!==app.icon)continue
      const tmp=await mkdtemp(join(androidRoot,library.import_prefix()))
      try {
        if(icon) {
          await writeFile(join(tmp,'icon.png'),icon,{mode:0o600})
          await rename(join(tmp,'icon.png'),join(dir,'icon.png'))
          current.icon=path
        }
        current.apkIconVersion=library.apk_icon_version()
        await writeFile(join(tmp,'manifest.json'),JSON.stringify(current),{mode:0o600})
        await rename(join(tmp,'manifest.json'),manifest)
      } finally {await rm(tmp,{recursive:true,force:true})}
    } catch { /* Keep a missing, unreadable or replaced archive eligible for a later attempt. */ }
  }
}

// Only the private control socket and local build scripts accept host paths.
// Publish the manifest last so incomplete installs never enter the library.
async function publish(root,app,binary,icon,assets) {
  await mkdir(root,{recursive:true,mode:0o700})
  app.icon=library.publish_icon(app.engine,!!icon).replace('%1',app.id)
  const dir=join(root,app.id),temp=await mkdtemp(join(root,library.import_prefix()))
  const data={program:binary,assets,'icon.png':icon,'manifest.json':JSON.stringify(app)}
  const files=library.publish_files().split('|')
  try {
    for(const name of files)if(data[name])await writeFile(join(temp,name),data[name],{mode:0o600})
    try {await rename(temp,dir)}
    catch(e) {
      if(!library.overwrite_error(e.code||''))throw e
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
    if(!info.isFile())throw new Error(library.install_error(kind,false))
    checkPackage(path,info.size)
    bytes=await readFile(path)
  } catch(e) {throw e.code?new Error(library.install_error(kind,true).replace('%1',e.code)):e}
  if(kind==='APK') {
    const {app,binary,icon}=await unpackAPK(bytes)
    app.apkIconVersion=library.apk_icon_version()
    return publish(androidRoot,app,binary,icon)
  }
  const lzfse='public'+library.lzfse_path()
  const packed=embedded(lzfse)
  if(packed===null)throw new Error('The Web Sim executable is missing its LZFSE decoder.')
  const {app,binary,icon,images,resources}=await unpackIPA(bytes,packed?.bytes??await readFile(lzfse),kind)
  const {id,programId}=ipaDestination(app,await installedBuilds()),prefix=library.png_data_prefix()
  const assets=Object.fromEntries(Object.entries(images).map(([k,d])=>[k,prefix+Buffer.from(d).toString('base64')]))
  Object.assign(app,{id:programId,files:Object.keys(assets)})
  await publish(iosRoot,app,binary,icon,JSON.stringify({images:assets,resources}))
  return app.id===id?app:{...app,id,programId:app.id}
}
