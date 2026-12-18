import { readFile,writeFile,mkdir,stat,rename,rm,mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { unpackIPA,maxArchive } from '../runtime/ios/package.mjs'

const path=process.argv[2]
if(!path)throw new Error('Supply an unencrypted development IPA, e.g. npm run ipa -- /path/to/Example.ipa')
if((await stat(path)).size>maxArchive)throw new Error('This IPA exceeds 128 MiB.')
const {app,binary,icon,images}=await unpackIPA(await readFile(path),await readFile('public/lzfse.wasm'))
const base='.work/ios-apps'
await mkdir(base,{recursive:true,mode:0o700})
let id=app.id
if(['traffic','thumb','math','reading','mitts','home','system'].includes(id))id='ios-'+id
const old=await readFile(join(base,id,'manifest.json'),'utf8').then(JSON.parse).catch(()=>null)
if(old && old.bundle!==app.bundle)id+='-'+app.revision.slice(0,8)
app.id=id
app.icon=icon?'/api/ios/'+id+'/icon.png':'/mark.svg'
const assets=Object.fromEntries(Object.entries(images).map(([name,data])=>[name,'data:image/png;base64,'+Buffer.from(data).toString('base64')]))
app.files=Object.keys(assets)
const dir=join(base,id)
await mkdir(dir,{recursive:true,mode:0o700})
const temp=await mkdtemp(join(base,'.import-'))
try {
  for(const [name,data] of [['program',binary],['assets',JSON.stringify(assets)],['icon.png',icon],['manifest.json',JSON.stringify(app)]]) {
    if(!data)continue
    await writeFile(join(temp,name),data,{mode:0o600})
    await rename(join(temp,name),join(dir,name))
  }
} finally {await rm(temp,{recursive:true,force:true})}
console.log('Installed',app.title,app.version,'as',id,'for local ARM64 execution via Wasm.')
console.log(app.bundle,'· entry',app.entry,'·',app.imports,'chained imports · iOS',app.minimum)
