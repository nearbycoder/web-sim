import test from 'node:test'
import assert from 'node:assert/strict'
import { zipSync } from 'fflate'
import { androidXML, chunk, primary, stringPool, words } from './apk-fixture.mjs'
import { dexProgram, refreshResources, unpackAPK } from '../runtime/android/package.mjs'
import { network, networkCall } from '../runtime/http-protocol.mjs'

const file = 'res/Po.xml'
const policy = {internet:{},networkConfig:'android'}
function table({variant,alias,kind='xml',wide=false}={}) {
  const names = stringPool([kind],wide), keys = stringPool(['policy'],wide)
  const info = Buffer.alloc(280)
  info.writeUInt32LE(127)
  info.writeUInt32LE(288,260)
  info.writeUInt32LE(288+names.length,268)
  function item(lang) {
    return chunk(513,32,words(1,5,52,12,0,lang,-1,-1,-1,-1,0),
      words(8,0,8|(alias?1:3)<<24,alias?0x7f010004:0))
  }
  return chunk(2,12,words(1),stringPool([file],wide),
    chunk(512,288,info,names,keys,item(0),...(variant===undefined?[]:[item(variant)])))
}
function rule({wide=false,tag='base-config',name='cleartextTrafficPermitted',type=18,value=0,
               raw=-1,ns=-1,extra=false,nested=false,duplicate=false}={}) {
  const strings = stringPool(['network-security-config',tag,name,'trust-anchors','true','false','urn:foreign'],wide)
  const start = (id,...attrs)=>chunk(258,16,words(1,-1,-1,id,20|20<<16,attrs.length,0),...attrs)
  const end = id=>chunk(259,16,words(1,-1,-1,id))
  const attr = words(ns,2,raw,8|type<<24,value)
  return chunk(3,8,strings,chunk(384,8),start(0),start(1,attr,...(duplicate?[attr]:[])),
    ...(nested?[start(3),end(3)]:[]),end(1),...(extra?[start(1,attr),end(1)]:[]),end(0))
}
function localPolicy({domains=['127.0.0.1','localhost','10.0.2.2'],include=0,raw=-1,
                      clear=-1,extra=false,nested=false,wide=false,fragment=false}={}) {
  const strings=stringPool(['network-security-config','domain-config','cleartextTrafficPermitted',
    'domain','includeSubdomains','trust-anchors','false','true',...domains],wide)
  const start=(id,...attrs)=>chunk(258,16,words(1,-1,-1,id,20|20<<16,attrs.length,0),...attrs)
  const end=id=>chunk(259,16,words(1,-1,-1,id))
  const text=id=>chunk(260,16,words(1,-1,id,8|3<<24,id))
  const trust=[start(5),end(5)]
  const attrs=include===null?[]:[words(-1,4,-1,8|18<<24,include)]
  return chunk(3,8,strings,chunk(384,8),start(0),start(1,words(-1,2,raw,8|18<<24,clear)),
    ...domains.flatMap((_,i)=>[start(3,...attrs),text(8+i),...(fragment?[text(8+i)]:[]),
      ...(nested?trust:[]),end(3)]),...(extra?trust:[]),end(1),end(0))
}
function fixture(config=rule(),options=policy,resources=table(),level=1) {
  const name=Buffer.from('getAcceptedIssuers')
  const dex=Buffer.alloc(118+name.length)
  dex.set(primary)
  for(const [off,v] of [[32,dex.length],[36,112],[56,1],[60,112],[112,116]]) dex.writeUInt32LE(v,off)
  dex[116]=name.length
  dex.set(name,117)
  return zipSync({'AndroidManifest.xml':androidXML(options),'classes.dex':dex,
    ...(resources?{'resources.arsc':resources}:{}),...(config?{[file]:config}:{})},{level})
}

test('launch accepts only a verified Android HTTPS-only base config with platform trust',async()=>{
  for(const wide of [false,true]) {
    const bytes=fixture(rule({wide}),{...policy,wide},table({wide}))
    const {app}=await unpackAPK(bytes)
    assert.equal(app.android.networkSecurityConfig,true)
    assert.equal(app.android.verifiedBaseConfig,undefined)
    const launch={}
    dexProgram(bytes,launch)
    assert.equal(launch.internet,true)
    assert.equal(launch.networkSecurityConfig,true)
    assert.equal(launch.verifiedBaseConfig,true)
    assert.equal(launch.needsIssuers,true)
    refreshResources(bytes,launch,610,true)
    assert.equal(launch.verifiedBaseConfig,true)
    dexProgram(fixture(rule({nested:true})),launch)
    assert.equal(launch.verifiedBaseConfig,false)
    assert.equal(launch.needsIssuers,false)
  }
})

test('a development cleartext exception alone preserves platform HTTPS trust without enabling HTTP',()=>{
  const launch={}
  for (const [config,mask] of [[{},3],[{domains:['localhost'],include:null,wide:true},1],
      [{domains:['127.0.0.1']},2],[{domains:['::1'],raw:7},0],[{domains:['10.0.2.2']},0]]) {
    dexProgram(fixture(localPolicy(config)),launch)
    assert.equal(launch.verifiedBaseConfig,true)
    assert.equal(launch.needsIssuers,true)
    assert.equal(launch.localHttp,mask)
  }
  dexProgram(fixture(rule()),launch)
  assert.equal(launch.localHttp,0)
  for(const host of ['localhost','127.0.0.1','10.0.2.2','[::1]','example.org'])
    assert.equal(networkCall(spec=>network.android_target(spec,0),'http://'+host+'/api'),0)
})

test('ambiguous, nested or nonlocal domain exceptions cannot opt into the transport',()=>{
  const launch={}
  for(const config of [{domains:[]},{domains:['127.0.0.1','127.0.0.1']},{domains:['localhost','example.org']},
      {domains:['localhost.example.org']},{domains:['localhost\0']},{domains:['127.0.0.1:4173']},
      {domains:['127.0.0.2']},{include:-1},{raw:6},{clear:0},{extra:true},{nested:true},{fragment:true}]) {
    dexProgram(fixture(localPolicy(config)),launch)
    assert.equal(launch.verifiedBaseConfig,false,JSON.stringify(config))
    assert.equal(launch.localHttp,0)
    assert.equal(launch.needsIssuers,false)
  }
})

test('unrecognized rules, trust anchors, overrides, ambiguous XML and resources never inherit default transport',()=>{
  const launch={}
  for(const bad of [
    {tag:'domain-config'},{tag:'debug-overrides'},{tag:'pin-set'},{name:'other'},
    {raw:4},{value:1},{value:0xffffffff},{type:16},{ns:6},{extra:true},{nested:true},{duplicate:true},
  ]) {
    dexProgram(fixture(rule(bad)),launch)
    assert.equal(launch.verifiedBaseConfig,false,JSON.stringify(bad))
    assert.equal(launch.needsIssuers,false)
  }
  for(const bad of [
    fixture(null),fixture(rule(),policy,null),fixture(rule().subarray(0,-4)),
    fixture(rule(),{...policy,renamed:true}),fixture(rule(),{...policy,networkConfig:true}),
    fixture(rule(),{...policy,targetSdkVersion:27}),fixture(rule(),{...policy,internet:undefined}),
    fixture(rule(),policy,table({variant:0})),fixture(rule(),policy,table({variant:0x7365})),
    fixture(rule(),policy,table({alias:true})),fixture(rule(),policy,table({kind:'drawable'})),
    fixture(rule(),policy,Buffer.concat([table(),words(0)])),
    fixture(rule(),policy,Buffer.from(table()).fill(0,8,12)),
  ]) {
    dexProgram(bad,launch)
    assert.equal(launch.verifiedBaseConfig,false)
    assert.equal(launch.needsIssuers,false)
  }
})

test('corrupt optional policy inputs disable networking without blocking offline launch',()=>{
  for(const name of [file,'AndroidManifest.xml','resources.arsc']) {
    const bytes=Buffer.from(fixture(rule(),policy,table(),0))
    let at=0
    while (at < bytes.length && bytes.readUInt32LE(at) === 0x04034b50) {
      const n=bytes.readUInt16LE(at+26)
      if (bytes.toString('ascii',at+30,at+30+n)===name) break
      at+=30+n+bytes.readUInt16LE(at+28)+bytes.readUInt32LE(at+18)
    }
    assert.equal(bytes.readUInt32LE(at),0x04034b50)
    bytes[at+14]^=1
    const launch={}
    dexProgram(bytes,launch)
    assert.equal(launch.verifiedBaseConfig,false,name)
    assert.equal(launch.needsIssuers,false,name)
  }
})

test('a persisted catalog flag cannot enable custom policies or grant missing Internet permission',()=>{
  const allowed=(manifest,proof,host=true)=>networkCall((a,b)=>network.android_eligible(a,b,host),
    {internet:true,networkSecurityConfig:true,verifiedBaseConfig:true,...manifest},
    {profile:'local',verifiedBaseConfig:proof})
  for(const value of [null,false,undefined,1,'true',{},[]])assert.equal(allowed({},value),false)
  assert.equal(allowed({},true,false),false)
  assert.equal(allowed({internet:false},true),false)
  assert.equal(allowed({networkSecurityConfig:undefined},true),false)
  assert.equal(allowed({},true),true)
  assert.equal(allowed({networkSecurityConfig:false}),true)
})
