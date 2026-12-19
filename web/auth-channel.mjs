import {authCall,authRules,authValue} from '../runtime/auth-return.mjs'
import {openChannel,returnPath} from './auth-delivery.mjs'

export function receiveReturn(expected,origin,accept) {
  const channel=authValue(authRules().can_receive,expected,origin,returnPath)&&openChannel(expected.state)
  if(!channel)return
  const state={closed:false},host={accept}
  channel.onmessage=({data})=>authCall(authRules().channel_message,state,expected,channel,data,host)
  return ()=>authCall(authRules().channel_close,state,channel)
}
