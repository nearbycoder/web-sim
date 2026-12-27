import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { httpGateway } from '../runtime/http.mjs'
import { publicIssuers } from '../runtime/android/issuers.mjs'
import makeStudioServerCore from '../runtime/wasm/studio-server-core.mjs'
import { agentBridge } from './agent/bridge.mjs'
import { compile, capabilities } from './build/runner.mjs'
import { exportProjects } from './export/projects.mjs'
import { importArchive, importGitHub } from './import/projects.mjs'
import { checkedProject, getTemplate, Problem } from './host/project.mjs'
import { artifactStore } from './host/artifacts.mjs'
import { studioAssets } from './host/assets.mjs'
import { deviceRoutes } from './host/device.mjs'
import { emulatorRoutes } from './host/emulator.mjs'

const core=makeStudioServerCore({})
const JSON_TYPE=core.json_content_type()

function json(res,data,status=200) {
  res.writeHead(status,{'Content-Type':JSON_TYPE}).end(JSON.stringify(data))
}
async function payload(req,file) {
  const type=core.expected_content_type(file)
  if(!core.content_type_matches(req.headers['content-type']??'',type))throw new Problem('Expected '+type,415)
  if(!core.declared_length_ok(req.headers['content-length']??'',file))throw new Problem('Request too large.',413)
  let size=0
  const chunks=[]
  for await(const chunk of req) {
    size+=chunk.length
    if(!core.payload_size_ok(size,file))throw new Problem('Request too large.',413)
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
  if(name)res.setHeader('Content-Disposition',core.download_disposition(name))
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
  const local=(req,must=true)=>core.local_request_ok(req.headers.host??'',req.headers.origin??'',port,must)
  const server=createServer({requestTimeout:30000,maxHeaderSize:16384},async(req,res)=>{
    for(const header of core.security_headers().split('\r\n')) {
      const colon=header.indexOf(':')
      if(colon>0)res.setHeader(header.slice(0,colon),header.slice(colon+1).trim())
    }
    if(!local(req,false))return res.writeHead(403).end()
    // No app-host access to remote scripts or arbitrary sockets. The Web Sim
    // HTTP gateway applies the simulator's own public-network restrictions.
    res.setHeader('Content-Security-Policy',core.content_security_policy(req.headers.host??''))
    const cancel=new AbortController()
    const signal=AbortSignal.any([stop.signal,cancel.signal])
    res.on('close',()=>{if(!res.writableEnded)cancel.abort()})
    try {
      const url=new URL(req.url,'http://'+req.headers.host)
      const path=url.pathname
      const method=core.method_kind(req.method)
      if(method===1) {
        const route=core.route_key(req.method,path)
        if(route==='static') {
          const filePath=core.static_path(path)
          const file=filePath?files.get(filePath):null
          if(file)return download(res,file.bytes,null,file.type??core.mime_type(filePath))
        } else if(route==='tools') return json(res,tools)
        else if(route==='template') return json(res,await getTemplate(core.route_param(path)))
        else if(route==='issuers') {
          if(!core.runtime_header_ok(req.headers['x-web-sim-runtime']??''))throw new Problem('Bad client.',403)
          const issuers=publicIssuers()
          return issuers?json(res,issuers):res.writeHead(204).end()
        } else if(route==='output') {
          const {bytes,filename}=store.get(core.route_param(path))
          return download(res,bytes,filename)
        } else if(route==='wasm') {
          const out=store.get(core.route_param(path))
          if(out.format==='wasm')return download(res,out.bytes,null,'application/wasm')
        }
        throw new Problem('Not found.',404)
      }
      if(method!==2||!local(req))throw new Problem('Use the local Studio page.',403)
      const route=core.route_key(req.method,path)
      if(route==='gateway')return await gateway(req,res)
      if(!core.action_header_ok(req.headers['x-studio-action']??''))throw new Problem('Missing Studio request header.',403)
      const data=await payload(req,route==='import_zip')
      if(route==='import_zip'||route==='import_github') {
        const project=route==='import_zip'?importArchive(data,{folder:url.searchParams.get('folder')??''}):
          await importGitHub({repo:data.repo,ref:data.ref,folder:data.folder,signal})
        return json(res,{...checkedProject(project),warnings:project.warnings,source:project.source})
      }
      if(route==='export') {
        const project=checkedProject(data.project)
        const zip=await exportProjects(project)
        return download(res,zip,project.app.name+'.zip','application/zip')
      }
      if(route==='build'||route==='bundle') {
        const bundle=route==='bundle'
        if(bundle&&data.confirm!==true)throw new Problem('Confirm the App Bundle build first.',403)
        const platform=bundle?'android':data.platform
        if(!tools.sandbox)throw new Problem(tools.detail,503)
        if(bundle&&!tools.android.bundle)throw new Problem('Install bundletool and restart Studio to build an Android App Bundle.',503)
        if(running>=core.max_running_builds())throw new Problem('All local build slots are busy. Try again shortly.',429)
        const project=checkedProject(data.project)
        const start=performance.now()
        running++
        try{
          const output=await compile(project,platform,signal,{bundle})
          signal.throwIfAborted()
          return json(res,store.save(output,project.app,platform,Math.round(performance.now()-start)))
        }finally{running--}
      }
      if(route==='devices'||route==='install'||route==='xcode') {
        return json(res,await devices.execute(path,data,signal))
      }
      throw new Problem('Unknown Studio operation.',404)
    }catch(error){
      if(signal.aborted||res.destroyed||res.headersSent)return res.end()
      const status=core.error_status(Number.isInteger(error.status)?error.status:0)
      const message=core.error_message(String(error.message||'Request failed.'))
      const hasTool=error.tool!==undefined, hasDiagnostics=error.diagnostics!==undefined
      const body=hasTool||hasDiagnostics
        ?core.json_error_detail(message,hasTool,String(error.tool??''),hasDiagnostics,String(error.diagnostics??''))
        :core.json_error(message)
      return res.writeHead(status,{'Content-Type':JSON_TYPE}).end(body)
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
