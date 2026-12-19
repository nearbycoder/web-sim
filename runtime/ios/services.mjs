import { Codable } from './codable.mjs'

// Keep host references in the same maps the guest arena traces. No JS
// callback is made until the guest work queue reaches its scheduled turn.
export function serviceHost(g,pin,get) {
  const defer=(entry,...args)=>g.workQueue.push(()=>g.foundation.run(entry,...args))
  return {
    parse_url:(i,relative)=>{
      const input=get(i),base=relative?'https://local.invalid/':undefined
      return URL.canParse(input,base)?pin(new URL(input,base)):0
    },
    encode_piece:i=>pin(encodeURIComponent(get(i))),
    decode_piece:i=>{try{return pin(decodeURIComponent(get(i)))}catch{return 0}},
    null_record:()=>pin(Object.create(null)),
    random_bytes:(start,n)=>crypto.getRandomValues(g.foundation.bytes.subarray(start,start+n)),
    data_pair:i=>pin(g.dataPair(get(i))),
    request_url:i=>pin(new URL(get(i))),
    request_controller:()=>pin(new AbortController()),
    transport_request:i=>pin(g.options.request?.(get(i))),
    request_completion:(task,i)=>{
      const value=get(i)
      return pin(reply=>g.foundation.run('deliver_reply',task,value,reply))
    },
    active_tasks:()=>pin([...g.activeDataTasks]),
    task_active:(task,active)=>active?g.activeDataTasks.add(task):g.activeDataTasks.delete(task),
    abort_transport:i=>get(i).controller?.abort(),
    queue_start:(task,i)=>defer('start_task',task,get(i)),
    queue_flush:i=>defer('flush_protocol',get(i)),
    queue_finish:(task,i,reply)=>defer('finish_reply',task,get(i),get(reply)),
    call_protocol:(request,session,streaming)=>pin(g.protocolResponse(get(request),session,streaming)),
    begin_loading:(protocol,cls,streaming)=>{
      g.info('network.protocol',{handler:g.objName(cls)})
      const prior=g.bufferingProtocol
      g.bufferingProtocol=!streaming
      try {g.foundation.start_loading(protocol,cls)}
      finally {g.bufferingProtocol=prior}
    },
    invoke_work:i=>{if(typeof get(i)!=='function')return false;get(i)();return true},
    enter_block:(pc,block)=>g.call(pc,{0:block,21:0}),
  }
}

// The guest sees URLSession, never a fetch handle or access to host cookies.
export class Services extends Codable {
  responseArgs(reply) {return this.foundation.value('response_args',reply)}
  method(cls,selector) {return this.foundation.value('method_record',cls,selector)}
  protocolResponse(request,ref=this.x(20),streaming=false) {
    return this.foundation.value('protocol_response',request,ref,streaming)
  }
}
