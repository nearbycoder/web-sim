import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { httpGateway } from '../runtime/http.mjs'
import { publicIssuers } from '../runtime/android/issuers.mjs'
import { network, networkCall } from '../runtime/http-protocol.mjs'
import { agentBridge } from './agent/bridge.mjs'
import { compile, capabilities } from './build/runner.mjs'
import { exportProjects } from './export/projects.mjs'
import { importArchive, importGitHub } from './import/projects.mjs'
import { checkedProject, getTemplate, Problem } from './host/project.mjs'
import { artifactStore } from './host/artifacts.mjs'
import { studioAssets } from './host/assets.mjs'
import { deviceRoutes } from './host/device.mjs'
import { emulatorRoutes } from './host/emulator.mjs'

function json(res,data,status=200) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(data))
}
async function payload(req,file) {
  const type=file?'application/zip':'application/json'
  if(req.headers['content-type']?.split(';')[0]!==type)throw new Problem('Expected '+type,415)
  const limit=file?16*1024*1024:3*1024*1024
  if(Number(req.headers['content-length'])>limit)throw new Problem('Request too large.',413)
  let size=0
  const chunks=[]
  for await(const chunk of req) {
    size+=chunk.length
    if(size>limit)throw new Problem('Request too large.',413)
    chunks.push(chunk)
  }
  const bytes=Buffer.concat(chunks)
  if(file)return bytes
  try {
    const data=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(bytes))
    if(data&&typeof data==='object'&&!Array.isArray(data))return data
  }catch{}
  throw new Problem('Invalid JSON request.')
}
function download(res,bytes,name,type='application/octet-stream') {
  if(name)res.setHeader('Content-Disposition','attachment; filename="'+name.replace(/[^. a-zA-Z0-9_-]/g,'_')+'"')
  res.writeHead(200,{'Content-Type':type,'Content-Length':bytes.byteLength})
  res.end(bytes)
}

export async function startStudio({port=4180,assets,agent=true}={}) {
  const files=assets??await studioAssets()
  const tools=await capabilities()
  const store=artifactStore()
  const devices=deviceRoutes(store)
  const emulator=emulatorRoutes(store,devices)
  const stop=new AbortController()
  let running=0,bridge,gateway
  const local=(req,must=true)=>networkCall(request=>network.is_local(request,port,must),req)
  const server=createServer({requestTimeout:30000,maxHeaderSize:16384},async(req,res)=>{
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    res.setHeader('X-Frame-Options','DENY')
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Permissions-Policy','geolocation=(),camera=(),microphone=()')
    if(!local(req,false))return res.writeHead(403).end()
    // No app-host access to remote scripts or arbitrary sockets. The Web Sim
    // HTTP gateway applies the simulator's own public-network restrictions.
    res.setHeader('Content-Security-Policy',[
      "default-src 'none'","base-uri 'none'","form-action 'none'","frame-ancestors 'none'",
      "script-src 'self' 'wasm-unsafe-eval'","style-src 'self' 'unsafe-inline'","img-src 'self' blob: data:",
      "worker-src 'self'","font-src 'self' data:","connect-src 'self' ws://"+req.headers.host,
    ].join('; '))
    const cancel=new AbortController()
    const signal=AbortSignal.any([stop.signal,cancel.signal])
    res.on('close',()=>{if(!res.writableEnded)cancel.abort()})
    try {
      const url=new URL(req.url,'http://'+req.headers.host)
      const path=url.pathname
      if(req.method==='GET'||req.method==='HEAD') {
        const file=files.get(path==='/'?'/index.html':path)
        if(file)return download(res,file.bytes,null,file.type)
        if(path==='/studio/tools')return json(res,tools)
        const template=path.match(/^\/studio\/template\/([a-z]+)$/)
        if(template)return json(res,await getTemplate(template[1]))
        if(path==='/api/android/public-issuers') {
          if(req.headers['x-web-sim-runtime']!=='android')throw new Problem('Bad client.',403)
          const issuers=publicIssuers()
          return issuers?json(res,issuers):res.writeHead(204).end()
        }
        const compileOutput=path.match(/^\/studio\/output\/([a-f0-9]{36})$/)
        if(compileOutput){
          const {bytes,filename}=store.get(compileOutput[1])
          return download(res,bytes,filename)
        }
        const swift=path.match(/^\/builds\/studio-([a-f0-9]{36})\/app\.wasm$/)
        if(swift) {
          const out=store.get(swift[1])
          if(out.format==='wasm')return download(res,out.bytes,null,'application/wasm')
        }
        throw new Problem('Not found.',404)
      }
      if(req.method!=='POST'||!local(req))throw new Problem('Use the local Studio page.',403)
      if(path===network.gateway_path())return await gateway(req,res)
      if(req.headers['x-studio-action']!=='1')throw new Problem('Missing Studio request header.',403)
      const data=await payload(req,path==='/studio/import/zip')
      if(path==='/studio/import/zip'||path==='/studio/import/github') {
        const project=path.endsWith('/zip')?importArchive(data,{folder:url.searchParams.get('folder')??''}):
          await importGitHub({repo:data.repo,ref:data.ref,folder:data.folder,signal})
        return json(res,{...checkedProject(project),warnings:project.warnings,source:project.source})
      }
      if(path==='/studio/export') {
        const project=checkedProject(data.project)
        const zip=await exportProjects(project)
        return download(res,zip,project.app.name+'.zip','application/zip')
      }
      if(path==='/studio/build'||path==='/studio/bundle') {
        const bundle=path==='/studio/bundle'
        if(bundle&&data.confirm!==true)throw new Problem('Confirm the App Bundle build first.',403)
        const platform=bundle?'android':data.platform
        if(!tools.sandbox)throw new Problem(tools.detail,503)
        if(bundle&&!tools.android.bundle)throw new Problem('Install bundletool and restart Studio to build an Android App Bundle.',503)
        if(running>=3)throw new Problem('All local build slots are busy. Try again shortly.',429)
        const project=checkedProject(data.project)
        const start=performance.now()
        running++
        try{
          const output=await compile(project,platform,signal,{bundle})
          signal.throwIfAborted()
          return json(res,store.save(output,project.app,platform,Math.round(performance.now()-start)))
        }finally{running--}
      }
      if(['/studio/devices','/studio/install','/studio/xcode'].includes(path)) {
        return json(res,await devices.execute(path,data,signal))
      }
      throw new Problem('Unknown Studio operation.',404)
    }catch(error){
      if(signal.aborted||res.destroyed||res.headersSent)return res.end()
      const status=Number.isInteger(error.status)&&error.status>=400&&error.status<=599?error.status:400
      return json(res,{error:String(error.message||'Request failed.').slice(0,4096),tool:error.tool,
        diagnostics:error.diagnostics},status)
    }
  })
  server.listen(port,'127.0.0.1')
  await once(server,'listening')
  port=server.address().port
  try {
    gateway=httpGateway({port})
    if(agent)bridge=agentBridge({port})
  }catch(e) {
    await emulator.close();devices.close();store.close();server.close();throw e
  }
  server.on('upgrade',(req,socket,head)=>{
    if(req.url==='/studio/debug'&&local(req))return devices.upgrade(req,socket,head)
    if(req.url==='/studio/emulator'&&local(req))return emulator.upgrade(req,socket,head)
    if(bridge&&local(req,false))return bridge.upgrade(req,socket,head)
    socket.destroy()
  })
  let closed=false
  return {port,async close(){
    if(closed)return
    closed=true
    stop.abort();bridge?.close()
    const settled=once(server,'close')
    server.close()
    server.closeAllConnections()
    await emulator.close()
    devices.close();store.close()
    await settled
  }}
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const host=await startStudio({port:Number(process.env.STUDIO_PORT||4180)})
  console.log('Web Sim Studio is listening on http://127.0.0.1:'+host.port+'/')
  for (const action of ['SIGINT','SIGTERM'])process.once(action,()=>void host.close())
}
