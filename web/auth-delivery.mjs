// Top-level tabs in the same browser partition can communicate even when
// the server is on another machine. No cookies or permanent mailbox needed.
export const returnPath='/auth/return.html'

function stateOf(value) {
  if(!URL.canParse(value))return
  const url=new URL(value)
  const states=[...url.searchParams.getAll('state'),...new URLSearchParams(url.hash.slice(1)).getAll('state')]
  return states.length===1?states[0]:undefined
}

export function openChannel(state) {
  if(!globalThis.BroadcastChannel||!state||state.length<16||state.length>2048)return
  try{return new BroadcastChannel('web-sim.auth.v1.'+state)}catch{return}
}

export function deliverReturn(link,origin,timeout=4500) {
  const url=new URL(link)
  if(url.origin!==origin||url.pathname!==returnPath||url.username||url.password)return Promise.resolve(false)
  const channel=openChannel(stateOf(link))
  if(!channel)return Promise.resolve(false)
  const id=crypto.randomUUID()
  return new Promise(resolve=>{
    function finish(ok) {
      clearTimeout(timer)
      channel.close()
      resolve(ok)
    }
    const timer=setTimeout(()=>finish(false),timeout)
    channel.onmessage=({data})=>{if(data?.type==='received'&&data.id===id)finish(true)}
    channel.postMessage({type:'result',id,link})
  })
}
