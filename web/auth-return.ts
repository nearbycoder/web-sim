import {deliverReturn,returnPath} from './auth-delivery.mjs'
import {readCallbackLink} from '../blood/auth-return-core/client.mjs'

// Remove the response from history before any further action. No app,
// analytics, third-party resources or device tools are loaded on this page.
const link=location.href
history.replaceState(null,'',returnPath)
const message=document.querySelector('p')!
const title=document.querySelector('h1')!
const callback=readCallbackLink(link,location.origin,returnPath)
const delivery=callback.url?deliverReturn(callback.url,location.origin):Promise.resolve(false)
delivery.catch(()=>false).then(received=>{
  title.textContent=received?'Return delivered':'No matching sign-in'
  message.textContent=received?'You can close this tab and continue in Web Sim.':
    'Start again in Web Sim and keep it open in the same browser profile.'
  if(received)window.close()
})
