import { Codable } from './codable.mjs'

// The guest sees URLSession, never a fetch handle or access to host cookies.
// A transport can handle a request, suspend for a reply, or report offline.
export class Services extends Codable {
  requestAt(p) {
    const request=this.objects.get(this.ptr(p))
    if (request?.name!=='NSURLRequest')throw new Error('Invalid URL request value')
    return request.value
  }
  responseArgs(reply) {
    if(!reply || reply.error) {
      const error=this.object('NSError',{domain:'NSURLErrorDomain',code:reply?.error||-1009})
      return {0:0,1:0,2:0,20:error,21:0}
    }
    const response=this.object('NSHTTPURLResponse',{status:reply.status,headers:reply.headers||{}})
    const data=reply.body instanceof Uint8Array?reply.body:new TextEncoder().encode(reply.body||'')
    if(data.length>0x400000)throw new Error('HTTP response exceeds 4 MiB')
    const [a,b]=this.dataPair(data)
    return {0:a,1:b,2:response,20:0,21:0}
  }
  method(cls,selector) {
    const data=this.ptr(cls+32)
    if(!data)return
    const list=this.ptr(data-data%8+32)
    if(!list)return
    const flags=this.u32(list),count=this.u32(list+4)
    const stride=flags&0xfffc
    const relative=!!(flags&0x80000000)
    if(count>4096 || stride!==(relative?12:24))throw new Error('Unsupported Objective-C method list')
    for(let i=0;i<count;i++) {
      const item=list+8+i*stride
      const sel=relative?(flags&0x40000000?this.rel(item):this.ptr(this.rel(item))):this.ptr(item)
      if(this.string(sel)===selector)return {sel,imp:relative?this.rel(item+8):this.ptr(item+16)}
    }
  }
  invoke(obj,cls,selector,...args) {
    const m=this.method(cls,selector)
    if(!m)throw new Error('Missing guest method '+selector)
    const regs={0:obj,1:m.sel,21:0}
    args.forEach((a,i)=>regs[i+2]=a)
    return Number(this.call(m.imp,regs)[0])
  }
  // URLSession must consult custom URLProtocol handlers *before* contacting
  // a host. The handler, its response and any work it queues are guest code.
  protocolResponse(request) {
    const session=this.objects.get(this.x(20))?.value
    const config=this.objects.get(session?.configuration)
    const classes=this.objects.get(Number(config?.['setProtocolClasses:']))?.value
    if(!classes?.length)return
    for(const cls of classes) {
      const meta=this.ptr(cls)
      let req=this.object('NSURLRequest',request)
      if(!this.invoke(cls,meta,'canInitWithRequest:',req))continue
      req=this.invoke(cls,meta,'canonicalRequestForRequest:',req)
      const result={chunks:[]}
      const client=this.object('NSURLProtocolClient',result)
      const instance=this.object(this.objName(cls),undefined,cls)
      const protocol=this.invoke(instance,cls,'initWithRequest:cachedResponse:client:',req,0,client)
      this.info('network.protocol',{handler:this.objName(cls)})
      const start=this.workQueue.length
      this.invoke(protocol,cls,'startLoading')
      while(this.workQueue.length>start&&!result.done) {
        const block=this.workQueue.splice(start,1)[0]
        this.call(this.ptr(block+16),{0:block,21:0})
      }
      if(result.error)return {error:result.error}
      if(!result.done)throw new Error('URLProtocol did not finish loading')
      const length=result.chunks.reduce((sum,b)=>sum+b.length,0)
      if(length>0x400000)throw new Error('URLProtocol response too large')
      const body=new Uint8Array(length)
      let cursor=0
      for(const chunk of result.chunks){body.set(chunk,cursor);cursor+=chunk.length}
      return {...result.response,body}
    }
  }
  send(request) {
    const url=new URL(this.objects.get(request.url).value)
    const method=request.method||'GET'
    const local=this.protocolResponse(request)
    const reply=local??this.options.request?.({url,method,headers:request.headers,body:request.body})
    this.info('network.request',{method,transport:local?'app':reply?.pending?'pending':reply?'fixture':'offline'})
    if(reply?.pending) {
      this.suspend('network')
      this.waiters.at(-1).request=reply.pending
      return
    }
    const registers=this.responseArgs(reply)
    for(const [key,value] of Object.entries(registers))this.reg(Number(key),value)
    this.continuation=this.ptr(this.x(22)+8)
  }
  dispatch(name) {
    switch(name) {
      case '_$s10Foundation10URLRequestV3url11cachePolicy15timeoutIntervalAcA3URLV_So017NSURLRequestCacheE0VSdtcfC':{
        const request={url:this.ptr(this.x(0)),headers:Object.create(null),timeout:this.double(0)}
        return this.put(this.x(8),this.object('NSURLRequest',request))
      }
      case '_$s10Foundation10URLRequestV3urlAA3URLVSgvg':return this.put(this.x(8),this.requestAt(this.x(20)).url)
      case '_$s10Foundation10URLRequestV19_bridgeToObjectiveCSo12NSURLRequestCyF':return this.ret(this.ptr(this.x(20)))
      case '_$s10Foundation10URLRequestV36_unconditionallyBridgeFromObjectiveCyACSo12NSURLRequestCSgFZ':
        return this.put(this.x(8),this.x(0))
      case '_$s10Foundation10URLRequestV10httpMethodSSSgvs':this.requestAt(this.x(20)).method=this.str();return
      case '_$s10Foundation10URLRequestV8httpBodyAA4DataVSgvs':
        this.requestAt(this.x(20)).body=this.data();return
      case '_$s10Foundation10URLRequestV8httpBodyAA4DataVSgvg':{
        const body=this.requestAt(this.x(20)).body
        return body?this.ret(...this.dataPair(body)):this.ret(0,0xf000000000000000n)
      }
      case '_$s10Foundation10URLRequestV8setValue_18forHTTPHeaderFieldySSSg_SStF':
        this.requestAt(this.x(20)).headers[this.str(2).toLowerCase()]=this.str()
        return
      case '_$sSo12NSURLSessionC10FoundationE4data3for8delegateAC4DataV_So13NSURLResponseCtAC10URLRequestV_So0A12TaskDelegate_pSgtYaKF':
        return this.send(this.requestAt(this.x(0)))
      case '_$sSo12NSURLSessionC10FoundationE4data4from8delegateAC4DataV_So13NSURLResponseCtAC3URLV_So0A12TaskDelegate_pSgtYaKF':
        return this.send({url:this.ptr(this.x(0)),headers:{}})
      case '_$s10Foundation4UUIDVACycfC':{
        const bytes=crypto.getRandomValues(new Uint8Array(16))
        bytes[6]=bytes[6]&15|64
        bytes[8]=bytes[8]&63|128
        return this.write(this.x(8),bytes)
      }
      case '_$s10Foundation4UUIDV10uuidStringSSvg':{
        const digits=Array.from(this.read(this.x(20),16),b=>b.toString(16).padStart(2,'0')).join('').toUpperCase()
        return this.ret(...this.pair(digits.replace(/^(.{8})(.{4})(.{4})(.{4})(.*)$/,'$1-$2-$3-$4-$5')))
      }
      case '_$s10Foundation4UUIDV2eeoiySbAC_ACtFZ':
        return this.ret(+this.read(this.x(0),16).every((v,i)=>v===this.byte(this.x(1)+i)))
      case '_CACurrentMediaTime':return this.double(0,performance.now()/1000)
    }
    return super.dispatch(name)
  }
}
