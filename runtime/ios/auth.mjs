import { sha256 } from '@noble/hashes/sha2.js'
import { authExpectation, matchesAuthCallback } from '../auth-return.mjs'
export { matchesAuthCallback } from '../auth-return.mjs'
import { Services } from './services.mjs'

const authDomain='ASWebAuthenticationSessionErrorDomain'

function base64(bytes, options) {
  let value = ''
  for (let i=0;i<bytes.length;i+=12288) value += btoa(String.fromCharCode(...bytes.subarray(i,i+12288)))
  const width = options & 1 ? 64 : options & 2 ? 76 : 0
  if (!width) return value
  const newline = options & 48 ? ((options & 16 ? '\r' : '') + (options & 32 ? '\n' : '')) : '\r\n'
  return value.match(new RegExp('.{1,' + width + '}', 'g'))?.join(newline) ?? ''
}

export class Auth extends Services {
  cast() {
    const source=this.ptr(this.x(1)),error=this.objects.get(source)
    if(error?.name==='SwiftError'&&this.x(3)===error.value.meta) {
      this.copy(this.x(0),error.value.address,this.sizeOf(error.value.meta))
      return this.ret(1)
    }
    if(error?.name==='NSError') {
      const target=this.x(3)
      const expected=error.value.domain===authDomain?'ASWebAuthenticationSessionError'
        :error.value.domain==='NSURLErrorDomain'?'URLError':undefined
      if(expected&&(this.describe(target)===expected||this.describe(this.ptr(target+8))===expected)) {
        this.put(this.x(0),source)
        return this.ret(1)
      }
    }
    return super.cast()
  }
  injectAuthentication(ref, dest) {
    if(this.names.get(ref)!=='_$s31_AuthenticationServices_SwiftUI03WebA7SessionVMn')return false
    this.put(dest,this.sharedObject('WebAuthenticationSession'),0)
    this.put8(dest+15,1)
    return true
  }
  authCallback(selector, name, path) {
    const callback=selector==='callbackWithCustomScheme:'?{scheme:name}:{scheme:'https',host:name,path}
    return this.ret(this.object('ASWebAuthenticationSessionCallback',callback))
  }
  authResponse(waiter,reply) {
    const ok=!reply?.error && matchesAuthCallback(waiter,reply?.url)
    this.info('authentication.result',{completed:ok})
    if(ok) {
      this.put(waiter.out,this.object('NSURL',String(reply.url)))
      return {20:0,21:0}
    }
    const code=reply?.error===1?1:3
    const error=this.object('NSError',{domain:authDomain,code})
    return {20:error,21:0}
  }
  authenticate() {
    const url=new URL(this.objects.get(this.ptr(this.x(1))).value)
    const callback=this.objects.get(this.x(2))?.value
    const session=this.objects.get(this.ptr(this.x(3)))?.value
    const headers=this.dictionary(this.x(4),16,p=>this.strAt(p))
    const waiter={out:this.x(0),...authExpectation(url,callback)}
    this.put(this.symbol('_ASWebAuthenticationSessionErrorDomain'),this.object('NSString',authDomain))
    const supported=['https:','http:'].includes(url.protocol)&&!url.username&&!url.password&&callback?.scheme
    const reply=supported && this.options.authenticate?.({url,callback,headers,ephemeral:!!session?.ephemeral})
    if(reply?.pending!=null) {
      this.suspend('authentication')
      Object.assign(this.waiters.at(-1),waiter,{request:reply.pending})
      return
    }
    const registers=this.authResponse(waiter,reply||{error:1})
    for(const [key,value] of Object.entries(registers))this.reg(Number(key),value)
    this.continuation=this.ptr(this.x(22)+8)
  }
  dispatch(name) {
    switch (name) {
      case '_$s10Foundation8URLErrorV4CodeV9cancelledAEvgZ':
        return this.put(this.x(8),-999)
      case '_$s10Foundation21_BridgedStoredNSErrorPAAE4code4CodeQzvg':
        return this.put(this.x(8),this.objects.get(this.ptr(this.x(20)))?.value?.code??-1)
      case '_swift_allocError':{
        const meta=this.x(0),witness=this.x(1),size=this.sizeOf(meta),address=this.alloc(size)
        if(this.x(2))this.copy(address,this.x(2),size)
        return this.ret(this.object('SwiftError',{meta,witness,address}),address)
      }
      case '_swift_getErrorValue':{
        const error=this.x(0),object=this.objects.get(error)
        if(object?.name==='SwiftError') {
          const {address,meta,witness}=object.value
          return this.put(this.x(2),address,meta,witness)
        }
        if(object?.name!=='NSError')throw new Error('Unknown Swift error representation')
        this.put(this.x(1),error)
        return this.put(this.x(2),this.x(1),this.ptr(error),this.symbol('swift.NSError.Error'))
      }
      case '_$ss5ErrorP10FoundationE20localizedDescriptionSSvg':{
        const value=this.objects.get(this.ptr(this.x(20)))?.value
        const message=value?.domain===authDomain?(value.code===1?'Sign in canceled.':'The sign-in callback was invalid.')
          :value?.domain==='NSURLErrorDomain'?'The network request failed.':'The operation could not be completed.'
        return this.ret(...this.pair(message))
      }
      case '_$s31_AuthenticationServices_SwiftUI03WebA7SessionV12authenticate5using8callback016preferredBrowserF022additionalHeaderFields10Foundation3URLVAK_So05ASWebaF8CallbackCAC0kF0VSgSDyS2SGtYaKF':
        return this.authenticate()
      case '_$sSy10FoundationE5range2of7optionsAB6localeSnySS5IndexVGSgqd___So22NSStringCompareOptionsVAiA6LocaleVSgtSyRd__lF':{
        const input=this.strAt(this.x(20)),needle=this.strAt(this.x(0)),options=this.x(1)
        const encoder=new TextEncoder()
        const start=this.x(4)&1?0:Number(this.reg(2)>>16n)
        const end=this.x(4)&1?undefined:Number(this.reg(3)>>16n)
        const value=new TextDecoder().decode(encoder.encode(input).subarray(start,end))
        let match
        if(options&1024) {
          try {match=new RegExp(needle,options&1?'iu':'u').exec(value)}
          catch {return this.ret(0,0,1)}
        } else {
          const text=options&1?value.toLowerCase():value
          const key=options&1?needle.toLowerCase():needle
          const index=options&4?text.lastIndexOf(key):text.indexOf(key)
          if(index>=0)match={0:needle,index}
        }
        if(!match||options&8&&(options&4?match.index+match[0].length!==value.length:match.index!==0))
          return this.ret(0,0,1)
        const index=offset=>BigInt(offset*65536+(offset?7:15))
        const pos=start+encoder.encode(value.slice(0,match.index)).length
        return this.ret(index(pos),index(pos+encoder.encode(match[0]).length),0)
      }
      case '_$s31_AuthenticationServices_SwiftUI03WebA7SessionVMa':
        return this.ret(this.frameworkType('WebAuthenticationSession',0,8),0)
      case '_$s7SwiftUI17EnvironmentValuesV024_AuthenticationServices_aB0E03webE7SessionAD03WebeH0Vvg':
        return this.put(this.x(8),this.sharedObject('WebAuthenticationSession'))
      case '_$s31_AuthenticationServices_SwiftUI03WebA7SessionV07BrowserF0VMa':
        return this.ret(this.frameworkType('BrowserSession',0,8),0)
      case '_$s31_AuthenticationServices_SwiftUI03WebA7SessionV07BrowserF0V6sharedAEvgZ':
        return this.put(this.x(8),this.sharedObject('BrowserSession',{ephemeral:false}))
      case '_$sSa28_allocateBufferUninitialized15minimumCapacitys06_ArrayB0VyxGSi_tFZ':
      case '_$ss15ContiguousArrayV28_allocateBufferUninitialized15minimumCapacitys01_abD0VyxGSi_tFZ':{
        const count=this.x(0),meta=this.x(1)
        const stride=this.ptr(this.ptr(meta-8)+72)
        const array=this.alloc(32+count*stride)
        this.put(array,this.frameworkType('Array<'+this.describe(meta)+'>'),3,0,count*2+1)
        return this.ret(array)
      }
      case '_bzero':{
        if(this.x(1)>0x1000000)throw new Error('Guest buffer too large')
        return this.write(this.x(0),new Uint8Array(this.x(1)))
      }
      case '_SecRandomCopyBytes':{
        const size=this.x(1),out=this.x(2)
        if(size>0x1000000||!out&&size)return this.ret(-50)
        for(let i=0;i<size;i+=65536)this.write(out+i,crypto.getRandomValues(new Uint8Array(Math.min(size-i,65536))))
        return this.ret(0)
      }
      case '_$s10Foundation4DataV19base64EncodedString7optionsSSSo27NSDataBase64EncodingOptionsV_tF':
        return this.ret(...this.pair(base64(this.data(this.reg(1),this.reg(2)),this.x(0))))
      case '_$s9CryptoKit6SHA256VMa':return this.ret(this.frameworkType('SHA256',0,8),0)
      case '_$s9CryptoKit12SHA256DigestVMa':return this.ret(this.frameworkType('SHA256Digest',0,32),0)
      case '_$s9CryptoKit12HashFunctionPxycfCTj':{
        if(this.describe(this.x(0))!=='SHA256')throw new Error('Unsupported CryptoKit hash')
        return this.put(this.x(8),this.object('SHA256',sha256.create()))
      }
      case '_$s9CryptoKit12HashFunctionP6update13bufferPointerySW_tFTj':{
        const address=this.x(20),hash=this.objects.get(this.ptr(address))?.value
        const bytes=this.read(this.x(0),this.x(1)-this.x(0))
        return this.put(address,this.object('SHA256',hash.clone().update(bytes)))
      }
      case '_$s9CryptoKit12HashFunctionP8finalize6DigestQzyFTj':{
        const hash=this.objects.get(this.ptr(this.x(20)))?.value
        return this.write(this.x(8),hash.clone().digest())
      }
      case '_$s10Foundation15ContiguousBytesP010withUnsafeC0yqd__qd__SWKXEKlFTj':{
        const type=this.describe(this.x(3))
        let start=this.x(20),size=this.sizeOf(this.x(3))
        if(type==='Data') {
          const bytes=this.data(this.word(start),this.word(start+8))
          start=this.alloc(bytes.length)
          size=bytes.length
          this.write(start,bytes)
        } else if(type!=='SHA256Digest')throw new Error('Unsupported contiguous bytes type')
        const result=this.call(this.x(0),{0:start,1:start+size,8:this.x(8),20:this.x(1),21:0})
        return this.reg(21,result[8])
      }
    }
    return super.dispatch(name)
  }
}
