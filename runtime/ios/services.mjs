import { Codable } from './codable.mjs'

// URLComponents preserves duplicate names, bare keys and literal plus signs.
function queryItems(search) {
  if(!search)return null
  if(search==='?')return []
  return search.slice(1).split('&').map(part=>{
    const split=part.indexOf('=')
    const key=split<0?part:part.slice(0,split)
    return [decodeURIComponent(key),split<0?null:decodeURIComponent(part.slice(split+1))]
  })
}

// The guest sees URLSession, never a fetch handle or access to host cookies.
// A transport can handle a request, suspend for a reply, or report offline.
export class Services extends Codable {
  urlPiece() {return this.objects.get(this.ptr(this.x(20)))?.value}
  setURLPiece(key,value) {
    const components={...this.urlPiece(),[key]:value}
    this.put(this.x(20),this.object('URLComponents',components))
  }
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
    const response=this.httpResponse(reply)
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
  protocolResponse(request,ref=this.x(20),streaming=false) {
    const session=this.objects.get(ref)?.value
    const config=this.objects.get(session?.configuration)
    const classes=this.objects.get(Number(config?.['setProtocolClasses:']))?.value
    if(!classes?.length)return
    for(const cls of classes) {
      const meta=this.ptr(cls)
      let req=this.object('NSURLRequest',request)
      if(!this.invoke(cls,meta,'canInitWithRequest:',req))continue
      req=this.invoke(cls,meta,'canonicalRequestForRequest:',req)
      const result={chunks:[],length:0}
      const client=this.object('NSURLProtocolClient',result)
      const instance=this.object(this.objName(cls),undefined,cls)
      const protocol=this.invoke(instance,cls,'initWithRequest:cachedResponse:client:',req,0,client)
      this.info('network.protocol',{handler:this.objName(cls)})
      const start=this.workQueue.length
      // A synchronous data(for:) bridge drains the local protocol queue
      // immediately. Keep delegate streams on the event loop instead.
      const synchronous=this.bufferingProtocol
      this.bufferingProtocol=!streaming
      try {this.invoke(protocol,cls,'startLoading')}
      finally {this.bufferingProtocol=synchronous}
      // A data task owns its URLProtocol until a terminal client callback.
      // Let the normal guest queue deliver subsequent work in order.
      if(streaming) {
        Object.assign(result,{client,protocol})
        return {pendingProtocol:result}
      }
      while(this.workQueue.length>start&&!result.done) {
        const block=this.workQueue.splice(start,1)[0]
        if(typeof block==='function')block()
        else this.call(this.ptr(block+16),{0:block,21:0})
      }
      if(result.error)return {error:result.error}
      if(!result.done && result.response)return {...result.response,pendingProtocol:result}
      if(!result.done)throw new Error('URLProtocol did not finish loading')
      return this.protocolReply(result)
    }
  }
  protocolReply(result) {
    if(result.error)return {error:result.error}
    const body=new Uint8Array(result.length)
    let cursor=0
    for(const chunk of result.chunks){body.set(chunk,cursor);cursor+=chunk.length}
    return {...result.response,body}
  }
  send(request) {
    const url=new URL(this.objects.get(request.url).value)
    const method=request.method||'GET'
    const local=this.protocolResponse(request)
    const reply=local??this.options.request?.({url,method,headers:request.headers,body:request.body,timeout:request.timeout})
    this.info('network.request',{method,transport:local?'app':reply?.pending!=null?'pending':reply?'fixture':'offline'})
    if(reply?.pending!=null) {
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
      case '_$s10Foundation12URLQueryItemV4name5valueACSSh_SSSghtcfC':
        return this.put(this.x(8),this.reg(0),this.reg(1),this.reg(2),this.reg(3))
      case '_$s10Foundation12URLQueryItemV4nameSSvg':
        return this.ret(this.word(this.x(20)),this.word(this.x(20)+8))
      case '_$s10Foundation12URLQueryItemV5valueSSSgvg':
        return this.ret(this.word(this.x(20)+16),this.word(this.x(20)+24))
      case '_$s10Foundation13URLComponentsVACycfC':
        return this.put(this.x(8),this.object('URLComponents',{}))
      case '_$s10Foundation13URLComponentsV3url23resolvingAgainstBaseURLACSgAA0G0Vh_SbtcfC':{
        const value=this.objects.get(this.ptr(this.x(0)))?.value
        if(!URL.canParse(value))return this.put(this.x(8),0)
        const url=new URL(value)
        const parts={scheme:url.protocol.slice(0,-1),host:url.host,path:url.pathname,
          hash:url.hash,query:url.search||(url.href.split('#',1)[0].endsWith('?')?'?':''),
          username:url.username,password:url.password}
        return this.put(this.x(8),this.object('URLComponents',parts))
      }
      case '_$s10Foundation13URLComponentsV4hostSSSgvs':return this.setURLPiece('host',this.reg(1)?this.str():null)
      case '_$s10Foundation13URLComponentsV6schemeSSSgvs':return this.setURLPiece('scheme',this.reg(1)?this.str():null)
      case '_$s10Foundation13URLComponentsV6schemeSSSgvg':{
        const scheme=this.urlPiece()?.scheme
        return scheme?this.ret(...this.pair(scheme)):this.ret(0,0)
      }
      case '_$s10Foundation13URLComponentsV4pathSSvs':
        return this.setURLPiece('path',this.str().split('/').map(encodeURIComponent).join('/'))
      case '_$s10Foundation13URLComponentsV10queryItemsSayAA12URLQueryItemVGSgvs':{
        const array=this.x(0)
        if(!array)return this.setURLPiece('query','')
        const count=this.ptr(array+16)
        if(count>8192)throw new Error('Too many URL query items')
        const items=[]
        for(let i=0;i<count;i++) {
          const item=array+32+i*32
          const value=this.word(item+24)?'='+encodeURIComponent(this.strAt(item+16)):''
          items.push(encodeURIComponent(this.strAt(item))+value)
        }
        return this.setURLPiece('query','?'+items.join('&'))
      }
      case '_$s10Foundation13URLComponentsV10queryItemsSayAA12URLQueryItemVGSgvg':{
        let items
        try {items=queryItems(this.urlPiece()?.query)} catch {return this.ret(0)}
        if(!items)return this.ret(0)
        if(items.length>8192)throw new Error('Too many URL query items')
        const array=this.alloc(32+32*items.length)
        this.put(array,this.frameworkType('Array<URLQueryItem>'),3,items.length,items.length*2+1)
        items.forEach(([key,value],i)=>this.put(array+32+32*i,...this.pair(key),...(value==null?[0,0]:this.pair(value))))
        return this.ret(array)
      }
      case '_$s10Foundation13URLComponentsV3urlAA3URLVSgvg':{
        const {scheme,host,path='',query='',hash='',username,password}=this.urlPiece()||{}
        if(host&&path&&!path.startsWith('/'))return this.put(this.x(8),0)
        const spec=(scheme?scheme+':':'')+(host?'//'+host:'')+path+query+hash
        if(!URL.canParse(spec))return this.put(this.x(8),0)
        const url=new URL(spec)
        if(username)url.username=username
        if(password)url.password=password
        return this.put(this.x(8),this.object('NSURL',url.href))
      }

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
      case '_$s10Foundation10URLRequestV8setValue_18forHTTPHeaderFieldySSSg_SStF':{
        const headers=this.requestAt(this.x(20)).headers,key=this.str(2).toLowerCase()
        if(this.reg(1))headers[key]=this.str()
        else delete headers[key]
        return
      }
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
