import { WebSocketServer } from 'ws'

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
    let idle=setTimeout(()=>finish('Start request timed out.'),10000)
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
      if(binary)throw new Error('Expected a JSON command.')
      const msg=JSON.parse(body.toString())
      const {action}=msg
      if(action==='start'||action==='install'){
        if(msg.confirm!==true||typeof msg.id!=='string'||Object.keys(msg).length!==3)
          throw new Error('Explicit confirmation and a build are required.')
        const build=store.get(msg.id)
        if(build.format!=='apk'||build.platform!=='android')throw new Error('Build an Android debug APK first.')
        if(action==='start'){
          if(reserved||emulator)throw new Error('A Studio emulator is already running. Close it first.')
          reserved=session
          packageId=build.app.id
          send({type:'progress',message:'Starting Android SDK emulator…'})
          emulator=await start({signal,onExit:()=>{if(!signal.aborted)void finish('Android emulator exited.')}})
          signal.throwIfAborted()
          grants=devices.manage(emulator)
        }
        if(!grants||build.app.id!==packageId)throw new Error('Use a new emulator for a different app.')
        send({type:'progress',message:'Installing '+build.app.name+'…'})
        const result=await grants.install(msg.id,signal)
        signal.throwIfAborted()
        screen=await display({emulator,app:build.app,signal})
        send({type:'ready',name:emulator.name,...result})
        return
      }
      if(!screen)throw new Error('Start an emulator before sending input.')
      try{
        if(action==='frame')send(await screen.frame())
        else if(action==='logs'){
          if(Object.keys(msg).length!==1)throw new Error('Log requests cannot select a device or app.')
          // The authenticated session, never the browser message, identifies
          // the Android package. Do not persist log snapshots or forward to agents.
          const {lines,truncated}=await logs({emulator,app:{id:packageId},signal})
          send({type:'logs',lines,truncated})
        }
        else if(action==='input'){
          await screen.input(msg.input)
          send({type:'accepted'})
        }else throw new Error('Unknown emulator command.')
      }catch(e){
        if(action==='logs'&&e.code==='APP_LOGS_UNAVAILABLE'){
          send({type:'logs',lines:[],message:e.message})
          return
        }
        if(!['APP_NOT_FOREGROUND','FRAME_REQUIRED','INVALID_INPUT'].includes(e.code))throw e
        send({type:'wait',code:e.code,message:e.message})
      }
    }
    ws.on('message',(body,binary)=>{
      if(signal.aborted)return
      if(inflight||ws.bufferedAmount>1024*1024)return void finish('Wait for the previous command to complete.')
      clearTimeout(idle)
      idle=setTimeout(()=>finish('Emulator stopped after 10 minutes of inactivity.'),600000)
      inflight=command(body,binary)
      void inflight.then(()=>{inflight=undefined},e=>{inflight=undefined;if(!signal.aborted)void finish(e.message)})
    })
    ws.on('close',()=>void finish())
    ws.on('error',()=>void finish())
  }
  return {
    upgrade(req,socket,head){
      if(closed||server.clients.size>=3)return socket.destroy()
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
