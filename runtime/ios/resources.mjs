// Only data files belonging to the main application are imported. Paths
// stay relative to the archive, and no guest path is resolved on the host.
const root='/app/'
export function resourcePath(path) {
  return typeof path==='string'&&path.length<=1024&&
    !/[\\\0]/.test(path)&&path.split('/').every(p=>p&&!p.startsWith('.')&&
      !/^(?:Frameworks|PlugIns|_CodeSignature|.*\.(?:app|appex|framework))$/i.test(p))&&
    /\.(?:json|geojson|txt|csv|xml|strings|stringsdict|md)$/i.test(path)
}

export function encodedResource(bytes) {
  if(bytes.toBase64)return bytes.toBase64()
  let raw=''
  for(let i=0;i<bytes.length;i+=32768)raw+=String.fromCharCode(...bytes.subarray(i,i+32768))
  return btoa(raw)
}

export class BundleResources {
  constructor(files={}) {this.files=files}
  resource(name,ext,folder='',locale='en') {
    if(typeof name!=='string'||!name)return
    const path=(folder?folder+'/':'')+name+(ext?'.'+ext:'')
    const language=String(locale).split(/[-_]/)[0]
    for(const prefix of ['',language+'.lproj/','Base.lproj/']) {
      const entry=prefix+path
      if(resourcePath(entry)&&Object.hasOwn(this.files,entry)) {
        const url='file://'+root+entry.split('/').map(encodeURIComponent).join('/')
        return {url,path:root+entry}
      }
    }
  }
  contains(path) {
    return typeof path==='string'&&(path.startsWith(root)||path.startsWith('file://'+root))
  }
  key(path) {
    if(!this.contains(path))return
    let key
    try {
      key=path.startsWith(root)?path.slice(root.length):decodeURIComponent(path.slice(7+root.length))
    }catch {return}
    if(resourcePath(key)&&Object.hasOwn(this.files,key))return key
  }
  read(path) {
    const key=this.key(path)
    if(!key)return
    const encoded=this.files[key]
    return Uint8Array.fromBase64?Uint8Array.fromBase64(encoded):Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))
  }
}
