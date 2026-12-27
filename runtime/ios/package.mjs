import {inflateSync} from 'fflate'
import {parse} from '@plist/parse'
import {digest} from '../digest.mjs'
import {decodeIcon,readAssets,bundlePNG} from '../assets.mjs'
import {inspectImage} from './image.mjs'
import {ipaRules as ipa,ipaValue,stageName} from './resources.mjs'
import makeZipDeflate from '../wasm/zip-deflate.mjs'

export {decodeIcon,digest}
export const maxArchive=ipa.archive_limit()

const U64_MAX=0xffffffffffffffff
const nativeZlib=typeof process==='object'&&process!==null&&typeof process.getBuiltinModule==='function'
  ?process.getBuiltinModule('node:zlib'):undefined
const zipNameDecoder=new TextDecoder('utf-8')
let zip,zipIn,zipInSize,zipOut,zipOutSize

function zipEngine(){
  if(!zip){
    zip=makeZipDeflate({})
    zipIn=zip.input_base()
    zipInSize=zip.input_size()
    zipOut=zip.output_base()
    zipOutSize=zip.output_size()
  }
  return zip
}

function zipError(){
  const error=new Error('invalid zip data')
  error.code=13
  return error
}

function byteAt(bytes,at){
  return at>=0&&at<bytes.length?bytes[at]:0
}

function readU16(bytes,at){
  return byteAt(bytes,at)|(byteAt(bytes,at+1)<<8)
}

function readU32(bytes,at){
  return (byteAt(bytes,at)|(byteAt(bytes,at+1)<<8)|
    (byteAt(bytes,at+2)<<16)|(byteAt(bytes,at+3)<<24))>>>0
}

function readU64(bytes,at){
  return readU32(bytes,at)+readU32(bytes,at+4)*0x100000000
}

function decodeZipName(raw,flags){
  if(flags&0x800)return zipNameDecoder.decode(raw)
  let text=''
  for(let at=0;at<raw.length;at+=8192){
    text+=String.fromCharCode.apply(null,raw.subarray(at,at+8192))
  }
  return text
}

// Native Node zlib handles buffers beyond the Blood workspace; fflate stays
// the browser fallback with its original truncation and error behavior.
// Native Node zlib handles buffers beyond the Blood workspace; fflate stays
// the browser fallback with its original truncation and error behavior.
function fallbackInflateRaw(source,capacity){
  if(nativeZlib){
    try{
      const output=nativeZlib.inflateRawSync(source)
      return new Uint8Array(output.subarray(0,Math.min(output.length,capacity)))
    }catch{}
  }
  return new Uint8Array(inflateSync(source,{out:new Uint8Array(capacity)}))
}

function localDataStart(bytes,local){
  return local+30+readU16(bytes,local+26)+readU16(bytes,local+28)
}

function validateZipEntry(bytes,entry){
  const start=localDataStart(bytes,entry.local)
  if(start+entry.compressed>bytes.length)throw zipError()
  if(entry.method===8&&entry.uncompressed>entry.compressed*1032)throw zipError()
}

function parseZipFallback(bytes){
  const length=bytes.length
  let e=length-22,found=-1
  for(;e>=0&&length-e<=65558;--e){
    if(readU32(bytes,e)===0x06054b50){found=e;break}
  }
  if(found<0)throw zipError()
  let count=readU16(bytes,found+8)
  let directory=readU32(bytes,found+16)
  if(found>=20&&readU32(bytes,found-20)===0x07064b50){
    const record=readU64(bytes,found-12)
    if(record+56<=length&&readU32(bytes,record)===0x06064b50){
      count=readU32(bytes,record+32)
      directory=readU64(bytes,record+48)
    }
  }
  const entries=[]
  let at=directory
  for(let i=0;i<count;i++){
    if(at+46>length||readU32(bytes,at)!==0x02014b50)throw zipError()
    const flags=readU16(bytes,at+8)
    const method=readU16(bytes,at+10)
    const crc=readU32(bytes,at+16)
    let compressed=readU32(bytes,at+20)
    let uncompressed=readU32(bytes,at+24)
    const nameLength=readU16(bytes,at+28)
    const extraLength=readU16(bytes,at+30)
    const commentLength=readU16(bytes,at+32)
    let local=readU32(bytes,at+42)
    const end=at+46+nameLength+extraLength+commentLength
    if(end>length)throw zipError()
    if(compressed===0xffffffff||uncompressed===0xffffffff||local===0xffffffff){
      const extraEnd=at+46+nameLength+extraLength
      for(let x=at+46+nameLength;x+4<=extraEnd;){
        const id=readU16(bytes,x),size=readU16(bytes,x+2)
        const payload=x+4
        if(payload+size>extraEnd)break
        if(id===1){
          let p=payload
          if(uncompressed===0xffffffff&&p+8<=payload+size){
            uncompressed=readU64(bytes,p)
            p+=8
          }
          if(compressed===0xffffffff&&p+8<=payload+size){
            compressed=readU64(bytes,p)
            p+=8
          }
          if(local===0xffffffff&&p+8<=payload+size){
            local=readU64(bytes,p)
          }
          break
        }
        x+=4+size
      }
    }
    const name=decodeZipName(bytes.subarray(at+46,at+46+nameLength),flags)
    entries.push({name,method,flags,crc,compressed,uncompressed,local})
    at=end
  }
  return entries
}

function listZip(bytes){
  const engine=zipEngine()
  let entries,opened=false
  if(bytes.length<=zipInSize){
    engine.bytes.set(bytes,zipIn)
    if(engine.zip_open(zipIn,bytes.length)!==U64_MAX){
      const count=engine.zip_entry_count()
      entries=new Array(count)
      for(let i=0;i<count;i++){
        const nameLength=engine.zip_entry_name_length(i)
        const wrote=engine.zip_entry_name(i,zipOut,nameLength)
        if(wrote===U64_MAX)throw zipError()
        const raw=engine.bytes.subarray(zipOut,zipOut+wrote)
        const flags=engine.zip_entry_flags(i)
        entries[i]={
          index:i,
          name:decodeZipName(raw,flags),
          method:engine.zip_entry_method(i),
          flags,
          crc:engine.zip_entry_crc32(i),
          compressed:engine.zip_entry_compressed_size(i),
          uncompressed:engine.zip_entry_uncompressed_size(i),
          local:engine.zip_entry_local_offset(i),
        }
      }
      opened=true
    }
  }
  if(!opened)entries=parseZipFallback(bytes)
  for(const entry of entries)validateZipEntry(bytes,entry)
  return {entries,blood:opened}
}

function inflateZipEntry(source,size){
  if(nativeZlib){
    try{
      const output=nativeZlib.inflateRawSync(source)
      if(output.length!==size)throw zipError()
      return new Uint8Array(output)
    }catch(error){
      if(error?.message==='invalid zip data')throw error
      throw zipError()
    }
  }
  const output=inflateSync(source,{out:new Uint8Array(size+1)})
  if(output.length!==size)throw zipError()
  return new Uint8Array(output)
}

function extractZipEntry(bytes,listing,entry){
  const engine=zipEngine()
  if(listing.blood&&entry.index!==undefined&&entry.uncompressed<=zipOutSize){
    const written=engine.zip_extract(entry.index,zipOut,entry.uncompressed)
    if(written===U64_MAX)throw zipError()
    return engine.bytes.slice(zipOut,zipOut+written)
  }
  if(entry.flags&1)throw zipError()
  const start=localDataStart(bytes,entry.local)
  if(entry.method===0){
    if(entry.compressed!==entry.uncompressed)throw zipError()
    return new Uint8Array(bytes.subarray(start,start+entry.compressed))
  }
  if(entry.method===8){
    return inflateZipEntry(bytes.subarray(start,start+entry.compressed),entry.uncompressed)
  }
  throw zipError()
}

function asBytes(bytes){
  if(ArrayBuffer.isView(bytes)&&bytes.BYTES_PER_ELEMENT===1){
    return new Uint8Array(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  }
  return new Uint8Array(bytes)
}

// The ZIP adapter keeps original names for exact duplicate detection.
// Blood/Oil chooses the role and checks inflated sizes before extraction.
function read(bytes,select) {
  const archive=asBytes(bytes)
  const names=new Set(),groups={info:[],program:[],catalog:[],icon:[],resource:[],png:[]}
  const files=Object.create(null),listing=listZip(archive)
  for(const entry of listing.entries){
    const kind=select(stageName(entry.name),entry.uncompressed,entry.compressed,entry.method,names.has(entry.name))
    if(!kind)continue
    names.add(entry.name)
    groups[kind].push(entry.name)
    files[entry.name]=extractZipEntry(archive,listing,entry)
  }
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
