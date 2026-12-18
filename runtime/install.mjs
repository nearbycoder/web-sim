import { readFile, writeFile, mkdir, stat, rename, rm, mkdtemp } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { unpackIPA, maxArchive } from './ios/package.mjs'

export const iosRoot=resolve('.work/ios-apps')
const reserved=new Set(['traffic','thumb','math','reading','mitts','home','system'])

// The standalone importer and private control socket use the same local library.
// No HTTP or browser route accepts a file path. Only the supported guest files
// leave the original archive, which is opened for reading and never rewritten.
export async function installIPA(path) {
  if(!/\.ipa$/i.test(path))throw new Error('Select an unencrypted ARM64 development .ipa file.')
  let bytes
  try {
    const info=await stat(path)
    if(!info.isFile())throw new Error('Choose a regular IPA file.')
    if(info.size>maxArchive)throw new Error('This IPA exceeds 128 MiB.')
    bytes=await readFile(path)
  } catch(error) {
    if(error.code)throw new Error('Cannot read the local IPA ('+error.code+').')
    throw error
  }
  const {app,binary,icon,images,resources}=await unpackIPA(bytes,await readFile('public/lzfse.wasm'))
  await mkdir(iosRoot,{recursive:true,mode:0o700})
  let id=app.id
  if(reserved.has(id)||id.startsWith('local-ios-'))id='ios-'+id
  const previous=await readFile(join(iosRoot,id,'manifest.json'),'utf8').then(JSON.parse).catch(error=>{
    if(error.code!=='ENOENT')throw error
  })
  if(previous && previous.bundle!==app.bundle)id+='-'+app.revision.slice(0,8)
  app.id=id
  app.icon=icon?'/api/ios/'+id+'/icon.png':'/mark.svg'
  const assets=Object.fromEntries(Object.entries(images).map(([name,data])=>[name,'data:image/png;base64,'+Buffer.from(data).toString('base64')]))
  app.files=Object.keys(assets)
  const dir=join(iosRoot,id),temp=await mkdtemp(join(iosRoot,'.import-'))
  try {
    const files=[['program',binary],['assets',JSON.stringify({images:assets,resources})],['icon.png',icon],['manifest.json',JSON.stringify(app)]]
    for(const [name,data] of files)if(data)await writeFile(join(temp,name),data,{mode:0o600})
    // A new install must not appear in /api/builds before its manifest exists.
    try {await rename(temp,dir)}
    catch(error) {
      if(!['EEXIST','ENOTEMPTY'].includes(error.code))throw error
      for(const [name,data] of files) {
        if(data)await rename(join(temp,name),join(dir,name))
        else await rm(join(dir,name),{force:true})
      }
    }
  } finally {await rm(temp,{recursive:true,force:true})}
  return app
}
