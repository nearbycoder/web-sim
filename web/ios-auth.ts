import {authExpectation,formatReturnLink,readAuthReturn,returnAddress} from '../runtime/auth-return.mjs'
import {receiveReturn} from './auth-channel.mjs'
import {button,el,icon} from './dom'

export type WebRequest = {type:'authentication'|'external',id?:number,url:string,ephemeral?:boolean,
  callback?:{scheme:string,host?:string,path?:string}}

const corrections:Record<string,string>={
  page:'This is the sign-in page. It has no authorization result to give the app.',
  stale:'This link belongs to a different sign-in attempt. Use the tab opened by this prompt, or choose Open again.',
  route:'This link has a different destination. Check that you copied the link back to this app.',
  incomplete:'The link is incomplete. Finish signing in and copy the entire return link.',
  ambiguous:'This link contains conflicting sign-in results. Copy a single return link.',
  format:'Paste the complete link from the return button.',
}

// Only the system browser receives the sign-in request. Validate a manual
// return locally before taking the guest out of its suspended session.
export function webRequest(app:string,request:WebRequest,reply:(value?:string)=>void) {
  const destination=new URL(request.url)
  const auth=request.type==='authentication'
  const dialog=el('dialog',undefined,'guest-browser')
  let stopReceiving:(()=>void)|undefined
  let closed=false
  const close=(value?:string)=>{
    if(closed)return
    closed=true
    stopReceiving?.()
    const field=dialog.querySelector('input')
    if(field)field.value=''
    dialog.close()
    dialog.remove()
    reply(value)
  }
  if(!['https:','http:'].includes(destination.protocol)||destination.username||destination.password||auth&&!request.callback?.scheme) {
    reply()
    return
  }
  const heading=el('h1',auth?'Sign in with your browser':'Open in your browser')
  heading.id='guest-browser-title'
  dialog.setAttribute('aria-labelledby',heading.id)
  const description=el('p',app+' wants to open a page on ')
  description.append(el('strong',destination.host),document.createTextNode(auth?' to sign you in.':'.'))
  const cancel=button('Cancel',()=>close())
  const proceed=button('Continue',()=>{
    window.open(destination.href,'_blank','noopener,noreferrer')
    if(!auth)return close()
    proceed.textContent='Open again'
    if(dialog.querySelector('input'))return
    const expected=authExpectation(destination,request.callback)
    const address=returnAddress(expected)
    stopReceiving=receiveReturn(expected,location.origin,close)
    heading.textContent='Return to '+app
    description.replaceChildren('Finish signing in on ',el('strong',destination.host),'. If the provider gives you a return link, paste or drop it here.')
    const help=el('p','This app expects ')
    help.append(el('code',address),'. Keep the complete link private.')
    const field=el('input')
    field.type='password'
    field.spellcheck=false
    field.autocomplete='off'
    field.placeholder='Paste or drop the return link'
    field.setAttribute('aria-label','App callback URL')
    field.setAttribute('aria-describedby','guest-return-help guest-return-status')
    help.id='guest-return-help'
    const status=el('p',undefined,'return-status')
    status.id='guest-return-status'
    status.setAttribute('role','status')
    const finish=button('Return to app',()=>{
      const result=readAuthReturn(expected,field.value)
      if(result.url)return close(result.url)
      format(field.value)
    },'primary')
    const hint=el('details')
    hint.append(el('summary','Why can’t the browser return automatically?'),el('p','If the provider only opens a mobile app, this browser cannot receive its private link. The provider must support a registered web return or give you a complete link. You can cancel and continue using the simulator.'))
    for(const node of [help,field,status,hint])dialog.insertBefore(node,actions)
    field.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();finish.click()}}
    actions.append(finish)
    proceed.classList.remove('primary')
    finish.disabled=true
    field.oninput=()=>{
      field.removeAttribute('aria-invalid')
      status.textContent=''
      finish.disabled=!field.value.trim()
    }
    if(stopReceiving){
      description.replaceChildren('Finish signing in on ',el('strong',destination.host),'. This window will return you to the app automatically.')
      help.replaceChildren('If this window stays open, paste the complete return link below.')
      hint.hidden=true
    }
    function readTransfer(transfer:DataTransfer|null) {
      const uris=transfer?.getData('text/uri-list')?.split(/\r?\n/).filter(line=>line&&!line.startsWith('#'))
      const pasted=uris?.length===1?uris[0]:transfer?.getData('text/plain')
      if(!pasted)return
      // Treat each paste as a replacement so a retry cannot concatenate
      // two masked links. Never submit credentials on a clipboard event.
      format(pasted)
    }
    function format(pasted:string) {
      const {value,problem,formatted}=formatReturnLink(expected,pasted)
      field.value=value
      finish.disabled=!!problem
      const prefix=formatted?'Formatted for '+address+'. ':''
      if(problem) {
        field.setAttribute('aria-invalid','true')
        status.textContent=prefix+(problem==='page'&&formatted
          ?'This matches your sign-in, but the provider hasn’t included the authorization code. A link to the sign-in page cannot complete the return.'
          :corrections[problem])
        if(problem==='page'&&!stopReceiving)hint.open=true
        field.focus()
        field.select()
      } else {
        hint.open=false
        field.removeAttribute('aria-invalid')
        status.textContent=prefix+'Return link matches this sign-in.'
      }
    }
    dialog.onpaste=e=>{e.preventDefault();readTransfer(e.clipboardData)}
    dialog.ondragover=e=>{e.preventDefault();e.stopPropagation();if(e.dataTransfer)e.dataTransfer.dropEffect='copy'}
    dialog.ondrop=e=>{e.preventDefault();e.stopPropagation();readTransfer(e.dataTransfer)}
    field.focus()
  },'primary')
  const actions=el('footer')
  actions.append(cancel,proceed)
  dialog.append(icon('ExternalLink',24),heading,description,actions)
  dialog.oncancel=e=>{e.preventDefault();close()}
  dialog.addEventListener('close',()=>stopReceiving?.(),{once:true})
  document.body.append(dialog)
  dialog.showModal()
  return dialog
}
