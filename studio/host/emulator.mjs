import { WebSocketServer } from 'ws'
import makeStudioHostDevice from '../../runtime/wasm/studio-host-device.mjs'

const hostDevice=makeStudioHostDevice({})

const defaults={
  start:async options=>(await import('../device/emulator.mjs')).startEmulator(options),
  display:async options=>(await import('../device/display.mjs')).emulatorDisplay(options),
  logs:async options=>(await import('../device/logs.mjs')).applicationLogs(options),
}

// A connection owns one fresh SDK emulator. No client-supplied serial number,
// APK path, ADB command or credentials are accepted. Every command receives
// one reply, including a binary PNG reply to a frame request.
export function emulatorRoutes(store,devices,{start=defaults.start,display=defaults.display,logs=defaults.logs}={}){
  const server=new WebSocketServer({noServer:true,maxPayload:4096,perMessageDeflate:false})
  let reserved,closed=false
  const active=new Set()
  function connect(ws){
    const controller=new AbortController(),{signal}=controller
    let emulator,grants,screen,packageId,inflight,closing
    let idle=setTimeout(()=>finish(hostDevice.emulator_error('start_timeout')),hostDevice.emulator_start_timeout_ms())
    const send=data=>{
      if(!signal.aborted&&ws.readyState===1)ws.send(Buffer.isBuffer(data)?data:JSON.stringify(data))
    }
    const session={finish}
    active.add(session)
    function finish(reason){
      if(closing)return closing
      clearTimeout(idle)
      if(reason)send({type:'error',message:reason})
      controller.abort()
      if(ws.readyState===1)ws.close(1000)
      closing=(async()=>{
        // A late start can still hand back a running child.
        await inflight?.catch(()=>{})
        try{await grants?.release()}finally{
          await emulator?.close()
          if(reserved===session)reserved=undefined
          active.delete(session)
        }
      })().catch(e=>console.error('Studio emulator cleanup failed:',e.message))
      return closing
    }
    async function command(body,binary){
      if(binary)throw new Error(hostDevice.emulator_error('binary'))
      const msg=JSON.parse(body.toString())
      const {action}=msg
      const actionText=typeof action==='string'?action:''
      const kind=hostDevice.emulator_action_kind(actionText)
      if(kind===1||kind===2){
        if(!hostDevice.emulator_request_valid(msg.confirm===true,
          typeof msg.id==='string',Object.keys(msg).length))
          throw new Error(hostDevice.emulator_error('request'))
        const build=store.get(msg.id)
        if(!hostDevice.emulator_build_valid(build.format??'',build.platform??''))
          throw new Error(hostDevice.emulator_error('build'))
        if(kind===1){
          if(!hostDevice.emulator_start_allowed(!!reserved,!!emulator))
            throw new Error(hostDevice.emulator_error('start'))
          reserved=session
          packageId=build.app.id
          send({type:'progress',message:'Starting Android SDK emulator…'})
          emulator=await start({signal,onExit:()=>{if(!signal.aborted)void finish('Android emulator exited.')}})
          signal.throwIfAborted()
          grants=devices.manage(emulator)
        }
        if(!hostDevice.emulator_package_allowed(!!grants,build.app.id===packageId))
          throw new Error(hostDevice.emulator_error('package'))
        send({type:'progress',message:'Installing '+build.app.name+'…'})
        const result=await grants.install(msg.id,signal)
        signal.throwIfAborted()
        screen=await display({emulator,app:build.app,signal})
        send({type:'ready',name:emulator.name,...result})
        return
      }
      if(!hostDevice.emulator_input_allowed(!!screen))
        throw new Error(hostDevice.emulator_error('input'))
      try{
        if(kind===3)send(await screen.frame())
        else if(kind===4){
          if(!hostDevice.emulator_log_request_valid(Object.keys(msg).length))
            throw new Error(hostDevice.emulator_error('log'))
          // The authenticated session, never the browser message, identifies
          // the Android package. Do not persist log snapshots or forward to agents.
          const {lines,truncated}=await logs({emulator,app:{id:packageId},signal})
          send({type:'logs',lines,truncated})
        }
        else if(kind===5){
          await screen.input(msg.input)
          send({type:'accepted'})
        }else throw new Error(hostDevice.emulator_error('unknown'))
      }catch(e){
        if(kind===4&&hostDevice.emulator_logs_unavailable(e.code??'')){
          send({type:'logs',lines:[],message:e.message})
          return
        }
        if(!hostDevice.emulator_wait_code(e.code??''))throw e
        send({type:'wait',code:e.code,message:e.message})
      }
    }
    ws.on('message',(body,binary)=>{
      if(signal.aborted)return
      if(hostDevice.emulator_inflight_blocked(!!inflight,ws.bufferedAmount))
        return void finish(hostDevice.emulator_error('inflight'))
      clearTimeout(idle)
      idle=setTimeout(()=>finish(hostDevice.emulator_error('idle')),hostDevice.emulator_idle_ms())
      inflight=command(body,binary)
      void inflight.then(()=>{inflight=undefined},e=>{inflight=undefined;if(!signal.aborted)void finish(e.message)})
    })
    ws.on('close',()=>void finish())
    ws.on('error',()=>void finish())
  }
  return {
    upgrade(req,socket,head){
      if(!hostDevice.emulator_upgrade_allowed(closed,server.clients.size))return socket.destroy()
      server.handleUpgrade(req,socket,head,connect)
    },
    async close(){
      if(closed)return
      closed=true
      const jobs=[...active].map(session=>session.finish())
      for(const socket of server.clients)socket.terminate()
      server.close()
      await Promise.allSettled(jobs)
    }
  }
}
