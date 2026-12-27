import {authCall,authRules,authValue} from '../runtime/auth-return.mjs'
import makeWebIosWebviewCore from '../runtime/wasm/web-ios-webview-core.mjs'
import {receiveReturn} from './auth-channel.mjs'
import {el,icon} from './dom'

const webviewCore=makeWebIosWebviewCore({})

export type WebRequest = {type:'authentication'|'external',id?:number,url:string,ephemeral?:boolean,
  callback?:{scheme:string,host?:string,path?:string}}

export function matchesRequestCallback(url:string,callback?:WebRequest['callback']):boolean {
  return Boolean(webviewCore.callback_matches(
    url,callback?.scheme??'',callback?.host??'',callback?.path??'',
  ))
}

// Only the system browser receives the sign-in request. Validate a manual
// return locally before taking the guest out of its suspended session.
export function webRequest(app:string,request:WebRequest,reply:(value?:string)=>void):HTMLDialogElement|undefined {
  const destination=new URL(request.url)
  const authentication=request.type==='authentication'
  if(!webviewCore.auth_open_allowed(destination.href,authentication,request.callback?.scheme??'')){
    reply()
    return undefined
  }
  // The Blood auth sheet reads the host shown in its description from this
  // view, while URL parsing and return-address validation use href.
  const destinationView={
    href:destination.href,
    host:String(webviewCore.auth_host_display(destination.href)),
    protocol:destination.protocol,
    username:destination.username,
    password:destination.password,
    toString:()=>destination.href,
  }
  let state:object
  const close=(value?:string)=>authCall(authRules().dialog_close,state,value)
  const ui={
    el:(tag:keyof HTMLElementTagNameMap,text?:string,cls?:string)=>{
      const sheet=tag==='dialog'&&cls==='guest-browser'
      const node=el(tag,text,sheet?cls+' ios-glass-sheet':cls)
      if(sheet){node.setAttribute('data-ios-sheet',request.type);if(node.dataset)node.dataset.iosSheet=request.type}
      return node
    },
    text:(s:string)=>document.createTextNode(s),
    icon:(name:'ExternalLink',size:number)=>icon(name,size),
    open:(href:string)=>window.open(href,'_blank','noopener,noreferrer'),
    receive:(expected:object)=>receiveReturn(expected,location.origin,close),
    call:(fn:()=>void)=>fn(),
    reply:(value?:string)=>{
      if(typeof value==='string'&&value&&request.callback&&!matchesRequestCallback(value,request.callback))return
      reply(value)
    },
    bind:(s:object)=>{state=s},
    on:(node:HTMLElement,event:string,kind:string)=>{
      if(event==='close') node.addEventListener('close',()=>authCall(authRules().dialog_event,state,kind,undefined),{once:true})
      else (node as unknown as Record<string,(e:Event)=>void>)[event]=e=>authCall(authRules().dialog_event,state,kind,e)
    },
    mount:(dialog:HTMLDialogElement)=>{document.body.append(dialog);dialog.showModal()},
  }
  return authValue(authRules().open_dialog,app,destinationView,request,ui)
}
