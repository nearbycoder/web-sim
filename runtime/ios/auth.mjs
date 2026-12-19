import { sha256 } from '@noble/hashes/sha2.js'
import { authExpectation, matchesAuthCallback } from '../auth-return.mjs'
export { matchesAuthCallback } from '../auth-return.mjs'
import { Services } from './services.mjs'
import { encodedResource } from './resources.mjs'

// All handles here are scoped to the same guest Foundation invocation.
// Platform hashing and randomness stay with their existing implementations.
export function authHost(g,pin,get) {
  return {
    authentication_expectation:(url,callback)=>pin(authExpectation(get(url),get(callback))),
    authentication_request:(url,callback,headers,ephemeral)=>pin(g.options.authenticate?.({
      url:get(url),callback:get(callback),headers:get(headers),ephemeral})),
    authentication_valid:(waiter,url)=>matchesAuthCallback(get(waiter),get(url)),
    authentication_wait:(waiter,id)=>Object.assign(g.waiters.at(-1),get(waiter),{request:get(id)}),
    sized_type:(name,size)=>g.frameworkType(get(name),0,size||undefined),
    data_regs:i=>pin(g.data(g.reg(i),g.reg(i+1))),
    data_at:p=>pin(g.data(g.word(p),g.word(p+8))),
    call_buffer:(pc,start,end)=>g.reg(21,g.call(pc,{0:start,1:end,8:g.x(8),20:g.x(1),21:0})[8]),
    random_guest:(p,n)=>g.write(p,crypto.getRandomValues(new Uint8Array(n))),
    base64_string:(i,width,newline)=>pin(encodedResource(get(i),width,newline)),
    sha_new:()=>pin(sha256.create()),
    sha_update:(state,data)=>pin(get(state).clone().update(get(data))),
    sha_digest:state=>pin(get(state).clone().digest()),
  }
}

export class Auth extends Services {
  cast() {
    if(!this.foundation.run('cast_error',this.ptr(this.x(1)),this.x(3),this.x(0)))return super.cast()
  }
  injectAuthentication(ref,dest) {return this.foundation.run('inject_authentication',ref,dest)}
  authResponse(waiter,reply) {return this.foundation.value('auth_response',waiter,reply)}
}
