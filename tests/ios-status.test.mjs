import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import { byId, devices, metrics } from '../runtime/devices.mjs'

const {outputFiles}=buildSync({stdin:{contents:`
  export {iosStatus} from './web/ios-status'
  export {Paint} from './web/paint'
`,resolveDir:process.cwd()},bundle:true,format:'iife',globalName:'ui',write:false})
const realm={Date:class extends Date { constructor(){super(2026,11,18,16,11)} }}
runInNewContext(outputFiles[0].text,realm)
const {Paint,iosStatus}=realm.ui
const hardware={battery:94,charging:false,airplane:false,online:true,wifi:true}

function draw(display,dark=false,overrides={}) {
  const shapes=[]
  let path,depth=0
  const ctx={
    clearRect(){},setTransform(){},save(){depth++},restore(){depth--},beginPath(){},
    roundRect(x,y,w,h,r){path={x,y,w,h,r}},
    fill(){shapes.push({...path,color:this.fillStyle})},
    stroke(){shapes.push({...path,color:this.strokeStyle})},
    arc(x,y,r,start,end){
      const points=[start,end]
      for(let a=0;a<end;a+=Math.PI/2)if(a>start)points.push(a)
      const xs=points.map(a=>x+r*Math.cos(a)),ys=points.map(a=>y+r*Math.sin(a))
      path={x:Math.min(...xs),y:Math.min(...ys),w:Math.max(...xs)-Math.min(...xs),
        h:Math.max(...ys)-Math.min(...ys),r,start,end}
    },
    fillText(text,x,y,w){
      const h=Number(this.font.match(/([\d.]+)px/)[1])
      shapes.push({text,x:x-w/2,y:y-h/2,w,h,color:this.fillStyle})
    },
  }
  const paint=new Paint({getContext:()=>ctx},display)
  iosStatus(paint,dark,{...hardware,...overrides})
  assert.equal(depth,0)
  assert.equal(paint.controls.length,0)
  assert.equal(paint.text.length,0)
  return shapes
}

test('captured status stays in the top or trailing safe area on every iPhone and iPad display',t=>{
  let checked=0
  for(const device of devices.filter(d=>d.os==='ios'))for(const rotated of [false,true]) {
    for(const opened of device.inner?[false,true]:[false]){
      const m=metrics(device,opened,rotated)
      const shapes=draw(m)
      checked++
      if(!m.top&&m.right!==84) {
        assert.equal(shapes.length,0)
        continue
      }
      assert.deepEqual(shapes.filter(s=>s.text).map(s=>s.text),['4:11','94'])
      for(const {x,y,w,h} of shapes){
        assert.ok(x>=0&&x+w<=m.width&&y>=0&&y+h<=m.height,device.name)
        if(m.right===84)assert.ok(x>=m.width-84&&y+h<216,device.name)
        else assert.ok(y+h<=m.top,device.name)
      }
    }
  }
  t.diagnostic('Status bounds verified across '+checked+' iOS display/orientation combinations')
})

test('Duo ring, cellular dots and Wi-Fi track simulated device state independently',()=>{
  const m=metrics(byId.get('iphone-duo'),true)
  const online=draw(m,true)
  const offline=draw(m,true,{online:false,battery:0})
  const charging=draw(m,false,{charging:true,battery:100,airplane:true})
  const wifi=shapes=>shapes.filter(s=>s.start&&s.r<12).length
  const dots=shapes=>shapes.filter(s=>s.w===3.9&&s.color==='#ffffff').length
  assert.equal(wifi(online),2)
  assert.equal(wifi(offline),0)
  assert.equal(dots(online),4)
  assert.equal(dots(offline),0)
  assert.ok(offline.some(s=>s.text==='0'))
  assert.equal(offline.filter(s=>s.start&&s.color==='#ffffff').length,0)
  assert.ok(charging.some(s=>s.text==='100'))
  assert.ok(charging.some(s=>s.text==='✈'))
  assert.equal(charging.filter(s=>s.start&&s.color==='#30d158').length,2)
})
