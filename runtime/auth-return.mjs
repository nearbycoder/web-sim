// The browser validates before dismissing the prompt. The worker checks
// again against its own suspended request, independent of the browser UI.
export function authExpectation(request,callback) {
  const {origin:provider,searchParams:params}=new URL(request)
  return {callback,provider,redirect:params.get('redirect_uri'),state:params.get('state'),
    client:params.get('client_id'),challenge:params.get('code_challenge'),
    needsCode:params.get('response_type')?.split(/\s+/).includes('code')??false}
}

export function returnAddress({callback,redirect}) {
  if(redirect&&URL.canParse(redirect)) {
    const expected=new URL(redirect)
    if(expected.protocol===callback?.scheme?.toLowerCase()+':')
      return expected.protocol+(expected.host?'//'+expected.host:'')+expected.pathname
  }
  return callback?.scheme+':'+(callback?.host?'//'+callback.host+(callback.path||''):'')
}

function parameters(url) {
  const values=new URLSearchParams(url.search)
  for(const [key,value] of new URLSearchParams(url.hash.slice(1)))values.append(key,value)
  return values
}

function check({callback,redirect,state,needsCode},value) {
  if(!callback?.scheme||!value||!URL.canParse(value))return 'format'
  const url=new URL(value)
  if(url.username||url.password)return 'format'
  const params=parameters(url)
  const codes=params.getAll('code'),errors=params.getAll('error')
  if(['http:','https:'].includes(url.protocol)&&!codes.length&&!errors.length&&
    (params.has('redirect_uri')||params.has('code_challenge')))return 'page'
  if(url.protocol!==callback.scheme.toLowerCase()+':')return 'route'
  if(callback.host&&(url.host!==callback.host.toLowerCase()||url.pathname!==callback.path))return 'route'
  if(redirect) {
    if(!URL.canParse(redirect))return 'route'
    const expected=new URL(redirect)
    if(expected.protocol!==url.protocol||expected.host!==url.host||expected.pathname!==url.pathname)return 'route'
    for(const name of new Set(expected.searchParams.keys())) {
      const query=expected.searchParams.getAll(name),actual=url.searchParams.getAll(name)
      if(query.length!==actual.length||query.some((s,i)=>s!==actual[i]))return 'route'
    }
  }
  const states=params.getAll('state')
  if(states.length>1||codes.length>1||errors.length>1||codes.length&&errors.length)return 'ambiguous'
  if(state!=null) {
    if(!states.length)return 'incomplete'
    if(states[0]!==state)return 'stale'
  }
  if(needsCode&&!codes[0]?.trim()&&!errors[0]?.trim())return 'incomplete'
}

export function matchesAuthCallback(expected,value) {
  return check(expected,value)===undefined
}

// Chrome appends a fragment directive for “Copy link to highlight”. Remove
// only that directive. A real OAuth fragment or encoded query must survive.
export function cleanReturnLink(text) {
  let value=text.trim()
  if(/^<[^<>]+>$/.test(value)||/^"[^"]+"$/.test(value))value=value.slice(1,-1)
  if(/^[a-z][\w+.-]*%3a/i.test(value)) {
    try {value=decodeURIComponent(value)}catch {return value}
  }
  const hash=value.indexOf('#')
  const directive=hash<0?-1:value.indexOf(':~:text=',hash+1)
  return directive<0?value:value.slice(0,directive===hash+1?hash:directive)
}

// Only lift OAuth response parameters from the issuing provider's URL.
// Never manufacture a state or a code from the original request. A partially
// reformatted address belongs in the masked input only, never in the guest.
const fields=['code','state','error','error_description','error_uri','iss','session_state']
export function formatReturnLink(expected,text) {
  const value=cleanReturnLink(text)
  const invalid=problem=>({value,problem,formatted:false})
  if(!URL.canParse(value)||/[\s\u0000-\u001f]|%(?![a-f0-9]{2})/i.test(value))return invalid('format')
  const page=new URL(value)
  if(page.username||page.password)return invalid('format')
  const params=parameters(page)
  if(page.origin!==expected.provider||!expected.needsCode||!expected.redirect||!expected.state||
     !params.has('redirect_uri')||!['http:','https:'].includes(page.protocol))
    return {value:page.href,formatted:false,problem:check(expected,value)}
  if(['redirect_uri','client_id','code_challenge',...fields].some(k=>params.getAll(k).length>1))
    return invalid('ambiguous')
  if(params.has('client_id')&&params.get('client_id')!==expected.client)return invalid('route')
  if(params.has('state')&&params.get('state')!==expected.state||
     params.has('code_challenge')&&params.get('code_challenge')!==expected.challenge)return invalid('stale')
  const redirect=params.get('redirect_uri')
  if(redirect!==expected.redirect) {
    // Some providers place an already complete result in redirect_uri.
    // Do not merge data from the wrapper and that result.
    if(params.has('code')||params.has('error'))return invalid('ambiguous')
    const problem=check(expected,redirect)
    return problem?invalid(problem):{value:new URL(redirect).href,formatted:true,problem:undefined}
  }
  if(!URL.canParse(redirect))return invalid('route')
  const result=new URL(redirect)
  const hasResult=params.has('code')||params.has('error')
  for(const key of fields)
    if(params.has(key)&&(hasResult||key==='state'))result.searchParams.append(key,params.get(key))
  const problem=check(expected,result.href)
  if(problem&&problem!=='incomplete')return invalid(problem)
  return {value:result.href,formatted:true,problem:!hasResult&&params.has('state')?'page':problem}
}

export function readAuthReturn(expected,text) {
  const {value,problem}=formatReturnLink(expected,text)
  return problem?{problem}:{url:value}
}
