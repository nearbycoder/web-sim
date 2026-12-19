import assert from 'node:assert/strict'
import {test} from 'node:test'
import {runInNewContext} from 'node:vm'
import {buildSync} from 'esbuild'
import {byId,metrics} from '../runtime/devices.mjs'

const script=buildSync({stdin:{contents:`
  export {iosSheet} from './web/ios-modal'
  export {canvas} from './web/ios-draw'
  export {Paint} from './web/paint'
`,resolveDir:process.cwd()},bundle:true,format:'iife',globalName:'ui',write:false}).outputFiles[0].text

const phone=metrics(byId.get('iphone-15'))
const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

function makeHarness({complete=true,naturalWidth=640,naturalHeight=360}={}) {
  const images=[]
  const realm={
    document:{fonts:{addEventListener(){}}},
    Image:class {
      complete=complete
      naturalWidth=naturalWidth
      naturalHeight=naturalHeight
      constructor(){images.push(this)}
    },
  }
  runInNewContext(script,realm)
  return {realm,images}
}

test('sheet displays decoded PNG bitmap rows with aspect-fit layout and skips plain SF Symbol images',()=>{
  const {realm,images}=makeHarness({complete:false,naturalWidth:640,naturalHeight:360})
  const drawn=[],boxes=[],repaints=[]
  const ctx=new Proxy({
    measureText:s=>({width:s.length*7}),
    drawImage(img,x,y,w,h){drawn.push({img,x,y,w,h})},
    fillRect(x,y,w,h){boxes.push({x,y,w,h})},
    roundRect(x,y,w,h){boxes.push({x,y,w,h})},
  },{get:(o,k)=>o[k]??(()=>{})})
  const paint=new realm.ui.Paint({getContext:()=>ctx},phone)
  const layout=new Map()
  const scene={tree:[{type:'VFSFileView',sheet:1,elements:[
    {kind:'title',text:'architecture.png'},
    {kind:'image',system:'photo.on.rectangle'},
    {kind:'image',thumbnail:png},
    {kind:'text',text:'640 × 360 PNG'},
  ]}]}
  const draw=()=>realm.ui.iosSheet({
    paint,layout,scene,dark:false,scroll:0,
    activate(){},back(){},repaint:()=>repaints.push(1),
  },1)
  // First paint before Image.onload draws placeholder and starts loading the PNG.
  draw()
  assert.equal(drawn.length,0)
  assert.equal(images.length,1)
  assert.equal(images[0].src,png)
  // Simulate Image.onload completing with 640x360 natural dimensions.
  images[0].complete=true
  images[0].onload?.()
  assert.equal(repaints.length,1)
  draw()
  assert.equal(drawn.length,1)
  const img=drawn[0]
  assert.equal(img.img,images[0])
  assert.ok(img.w>300&&img.w<=phone.width,'fits sheet body width')
  assert.ok(Math.abs(img.w/img.h-640/360)<0.05,'preserves 16:9 aspect ratio')
  assert.ok(img.x>0&&img.y>0)
})

test('symbols.oil provides crisp vector paths for arrow.down.circle and photo.on.rectangle variants',()=>{
  const {realm}=makeHarness()
  const {canvas}=realm.ui
  const fallback=canvas.mark('nonexistent.symbol.for.test')
  assert.equal(fallback,false)
  for(const name of [
    'arrow.down.circle',
    'arrow.down.circle.fill',
    'photo.on.rectangle',
    'photo.on.rectangle.angled',
  ]) {
    assert.equal(canvas.mark(name),true,`expected vector mark for ${name}`)
  }
})
