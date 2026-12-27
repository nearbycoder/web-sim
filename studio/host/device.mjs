import { randomBytes } from 'node:crypto'
import { WebSocketServer } from 'ws'
import { androidDevices, debugAndroid, deployAndroid } from '../device/android.mjs'
import { appleStatus, buildApple } from '../device/apple.mjs'
import { checkedProject, Problem } from './project.mjs'
import { exportProjects } from '../export/projects.mjs'
import makeStudioHostDevice from '../../runtime/wasm/studio-host-device.mjs'

const hostDevice=makeStudioHostDevice({})
const grantLifetime=hostDevice.grant_lifetime_ms()

export function deviceRoutes(store,{
  deploy=deployAndroid, attach=debugAndroid,
  debug=new WebSocketServer({noServer:true,maxPayload:16384,perMessageDeflate:false}),
}={}) {
  const installs=new Map()
  const actions=new Set()
  const managed=new Map()
  let closed=false
  // Retain the teardown promise while a debugger is disconnecting, even
  // if the socket has gone away. An install must wait for that process.
  const expire=()=>{for(const [id,grant] of installs)
    if(hostDevice.grant_expired(!!grant.detach,grant.expires,Date.now()))installs.delete(id)}
  const clean=setInterval(expire,60000)
  clean.unref()

  function checkOpen(signal){
    signal?.throwIfAborted()
    if(closed)throw new Problem(hostDevice.device_error('stopped'),503)
  }

  async function execute(path,data,signal,owner) {
    checkOpen(signal)
    const device=data.device
    if(path==='/studio/devices'){
      const [android,apple]=await Promise.all([
        androidDevices().then(devices=>({devices,detail:''}),e=>({devices:[],detail:e.message})),
        appleStatus().catch(e=>({available:false,detail:e.message,devices:[]})),
      ])
      const ids=android.devices.map(d=>d.id).join('\0')
      const kept=hostDevice.filter_managed(ids,[...managed.keys()].join('\0'))
      const allowed=new Set(kept?kept.split('\0'):[])
      android.devices=android.devices.filter(d=>allowed.has(d.id))
      return {android,apple}
    }
    const deviceValid=device==null||(typeof device==='string'&&hostDevice.device_selected_valid(true,device))
    const guard=hostDevice.device_guard(closed,deviceValid,data.confirm===true,
      managed.get(device)===owner,actions.has(device??'xcode'))
    if(guard!==0)throw new Problem(hostDevice.guard_message(guard),hostDevice.guard_status(guard))
    const task=hostDevice.task_key(device!=null,typeof device==='string'?device:'')
    actions.add(task)
    try {
      if(path==='/studio/install'){
        const build=store.get(data.id)
        const invalid=hostDevice.install_error(build.platform??'',build.format??'',device!=null)
        if(invalid)throw new Problem(invalid)
        // Revoke before touching Android. Installation can succeed even
        // when launching the activity subsequently fails or is cancelled.
        for(const [id,previous] of installs){
          if(!hostDevice.revoke_matches(previous.device,previous.app.id,device,build.app.id))continue
          installs.delete(id)
          await previous.detach?.('Android build replaced')
        }
        checkOpen(signal)
        if(owner)await owner.check()
        const {detail}=await deploy({device,bytes:build.bytes,app:build.app,signal})
        checkOpen(signal)
        // Only binaries built and installed in this process qualify for debugging.
        const grant=randomBytes(24).toString('hex')
        installs.set(grant,{device,app:build.app,owner,expires:Date.now()+grantLifetime})
        return {detail,grant}
      }
      if(path==='/studio/xcode'){
        const project=checkedProject(data.project)
        if(!project.ios)throw new Problem(hostDevice.device_error('project'))
        const start=performance.now()
        const archive=await exportProjects({...project,android:null})
        const {detail,bytes,filename}=await buildApple({archive,app:project.app,device,signal})
        const build=bytes && store.save({filename,format:'ipa',bytes},project.app,'ios',Math.round(performance.now()-start))
        return {detail,build}
      }
      throw new Problem(hostDevice.device_error('unsupported'),404)
    }finally{actions.delete(task)}
  }

  function connect(socket) {
    const controller=new AbortController()
    let session,attaching,owner,closing
    const send = event=>{if(!closing&&socket.readyState===1)socket.send(JSON.stringify(event))}
    let deadline=setTimeout(timeout,grantLifetime)
    function detach(reason) {
      if(closing)return closing
      clearTimeout(deadline)
      // Android's close() signals its bridge. command('stop') additionally
      // waits for it to exit. A late successful attach needs the same drain.
      closing=Promise.resolve().then(async()=>{
        const link=await attaching?.catch(()=>undefined)
        if(link)await link.command('stop')
      }).finally(()=>{
        if(owner)delete owner.detach
        if(socket.readyState===1){
          if(session)socket.send(JSON.stringify({type:'end',message:reason}))
          socket.close(1000,reason)
        }
      })
      controller.abort()
      return closing
    }
    function timeout(){void detach('Debugger time limit').catch(()=>{})}
    const close=()=>{void detach('Debugger disconnected').catch(()=>{})}
    socket.on('error',close)
    socket.on('close',close)
    socket.on('message',async (body,binary)=>{
      if(closing)return
      try{
        if(binary)throw new Error(hostDevice.device_error('binary'))
        const {action,grant,breakpoints}=JSON.parse(body.toString())
        const actionText=typeof action==='string'?action:''
        if(hostDevice.attach_allowed(actionText,!!session,!!attaching)) {
          expire()
          const installed=installs.get(grant)
          const validBreakpoints=hostDevice.breakpoints_valid(
            Array.isArray(breakpoints),Array.isArray(breakpoints)?breakpoints.length:0)
          const reason=hostDevice.grant_attach_error(!!installed,installed?.expires??0,Date.now(),
            !!installed?.detach,installed?actions.has(installed.device):false,validBreakpoints)
          if(reason)throw new Error(reason)
          clearTimeout(deadline)
          deadline=setTimeout(timeout,installed.expires-Date.now())
          owner=installed
          owner.detach=detach
          attaching=Promise.resolve().then(async()=>{
            if(installed.owner)await installed.owner.check()
            controller.signal.throwIfAborted()
            return attach({app:installed.app,device:installed.device,breakpoints,
              signal:controller.signal,onEvent:send})
          })
          session=await attaching
        }else if(session&&hostDevice.debugger_action_allowed(actionText)) {
          if(action==='stop')await detach('Debugger stopped')
          else await session.command(action)
        }else throw new Error(hostDevice.device_error('not_attached'))
      }catch(e){
        send({type:'error',message:e.message})
        close()
      }
    })
  }
  return {execute,
    manage(emulator){
      const {id}=emulator
      if(!hostDevice.manage_allowed(closed,managed.has(id),actions.has(id)))
        throw new Error(hostDevice.device_error('manage'))
      managed.set(id,emulator)
      return {
        install:(build,signal)=>execute('/studio/install',{device:id,id:build,confirm:true},signal,emulator),
        async release(){
          if(managed.get(id)!==emulator)return
          for(const [key,record] of installs){
            if(record.owner!==emulator)continue
            installs.delete(key)
            await record.detach?.('Emulator stopped').catch(()=>{})
          }
          managed.delete(id)
        },
      }
    },
    upgrade(req,socket,head) {
      if(!hostDevice.debug_upgrade_allowed(closed,debug.clients.size))return socket.destroy()
      debug.handleUpgrade(req,socket,head,connect)
    },
    close(){
      if(closed)return
      closed=true
      clearInterval(clean)
      for(const grant of installs.values())void grant.detach?.('Studio stopped').catch(()=>{})
      installs.clear()
      for(const ws of debug.clients)ws.terminate()
      debug.close()
    }
  }
}
