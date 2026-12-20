import {unzipSync} from 'fflate'
import {parse} from '@plist/parse'
import {digest} from '../digest.mjs'
import {decodeIcon,readAssets,bundlePNG} from '../assets.mjs'
import {inspectImage} from './image.mjs'
import {ipaRules as ipa,ipaValue,stageName} from './resources.mjs'

export {decodeIcon,digest}
export const maxArchive=ipa.archive_limit()

// The ZIP adapter keeps original names for exact duplicate detection.
// Oil chooses the role and checks inflated sizes before fflate allocates.
function read(bytes,select) {
  const names=new Set(),groups={info:[],program:[],catalog:[],icon:[],resource:[],png:[]}
  const files=unzipSync(bytes,{filter:({name,originalSize,size,compression})=>{
    const kind=select(stageName(name),originalSize,size,compression,names.has(name))
    if(!kind)return false
    names.add(name)
    groups[kind].push(name)
    return true
  }})
  return {files,...groups}
}

const reader={read,parse,decodeIcon,inspectImage,bundlePNG}

export async function unpackIPA(bytes,codec,kind='IPA') {
  // Finish both ZIP passes before yielding. Concurrent imports never
  // retain archive state in the shared Oil workspace across an await.
  const deviceZip=kind==='APP'
  const {app,binary,icon,catalog,resources}=ipaValue(ipa.open_archive,bytes,!!codec,reader,deviceZip)
  const revision=await digest(bytes)
  const executable=await digest(binary)
  if(!app.id)app.id='ios-'+revision.slice(0,8)
  app.revision=revision
  app.hashes={[deviceZip?'appZip':'ipa']:revision,executable,program:executable}
  if(Object.keys(resources).length)app.hashes.resources=await digest(new TextEncoder().encode(JSON.stringify(resources)))
  const images=await readAssets(catalog,codec)
  return {app,binary,icon,images,resources}
}
