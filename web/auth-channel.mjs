import {matchesAuthCallback} from '../runtime/auth-return.mjs'
import makeWebWorkersCore from '../runtime/wasm/web-workers-core.mjs'
import {openChannel,returnPath} from './auth-delivery.mjs'

const core=makeWebWorkersCore({})

export function receiveReturn(expected,origin,accept) {
  const redirect=typeof expected?.redirect==='string'?expected.redirect:''
  const state=typeof expected?.state==='string'?expected.state:''
  if(!core.receive_allowed(redirect,state,origin,returnPath,!!expected?.needsCode))return
  const channel=openChannel(state)
  if(!channel)return
  const session={closed:false}
  channel.onmessage=({data})=>{
    if(session.closed)return
    const kind=typeof data?.type==='string'?data.type:''
    if(!core.result_envelope(kind,typeof data?.id==='string',typeof data?.link==='string'))return
    if(!matchesAuthCallback(expected,data.link))return
    channel.postMessage({type:'received',id:data.id})
    if(!session.closed){channel.close();session.closed=true}
    accept(data.link)
  }
  return ()=>{
    if(!session.closed){channel.close();session.closed=true}
  }
}
