import * as core from '../blood/web-workers-core/client.mjs'

// Top-level tabs in the same browser partition can communicate even when
// the server is on another machine. No cookies or permanent mailbox needed.
export const returnPath='/auth/return.html'

function stateOf(value) {
  if(!URL.canParse(value))return
  const url=new URL(value)
  return core.state_of(url.search.slice(1),url.hash.slice(1))||undefined
}

export function openChannel(state) {
  const name=core.channel_name(state)
  if(!globalThis.BroadcastChannel||!name)return
  try{return new BroadcastChannel(name)}catch{return}
}

export function deliverReturn(link,origin,timeout=core.return_timeout()) {
  const url=new URL(link)
  const state=stateOf(link)??''
  if(!core.delivery_allowed(url.origin,url.pathname,url.username,url.password,state,origin,returnPath))
    return Promise.resolve(false)
  const channel=openChannel(state)
  if(!channel)return Promise.resolve(false)
  const id=crypto.randomUUID()
  return new Promise(resolve=>{
    function finish(ok) {
      clearTimeout(timer)
      channel.close()
      resolve(ok)
    }
    const timer=setTimeout(()=>finish(false),timeout)
    channel.onmessage=({data})=>{
      if(core.ack_matches(data?.type,data?.id,id))finish(true)
    }
    channel.postMessage({type:'result',id,link})
  })
}
