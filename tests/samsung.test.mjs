import assert from 'node:assert/strict'
import {test} from 'node:test'
import {runInNewContext} from 'node:vm'
import {buildSync} from 'esbuild'
import {byId,devices,metrics,deviceRules as rules} from '../runtime/devices.mjs'
import {matchesDevice} from '../runtime/agent.mjs'
import {assertCompatible} from '../runtime/platforms.mjs'

// width, height, density, status, bottom, top gesture, side gesture, bottom gesture
const panels=[
  ['fold8-ultra',[1080,2520,480,113,45,144,90,96],[2256,2504,480,113,45,113,90,96]],
  ['fold8',      [1248,1972,420,110,39,136,78,84],[2448,1848,420,105,39,105,78,84]],
  ['trifold',    [1080,2520,420,113,39,126,78,84],[2160,1584,320, 71,30, 71,60,84]],
  ['fold7',      [1080,2520,420,110,39,134,78,84],[1968,2184,420, 89,39, 89,78,84]],
  ['fold6',      [ 968,2376,420, 95,39,127,78,84],[1856,2160,420, 94,39, 94,78,84]],
]
const contents="export {navigationEdge} from './web/gestures';export {Services} from './web/services'"
const ui=buildSync({stdin:{contents,resolveDir:process.cwd()},bundle:true,format:'iife',globalName:'ui',write:false})
const {navigationEdge,Services}=runInNewContext(ui.outputFiles[0].text+';ui',{crypto,performance,queueMicrotask})

test('Samsung covers and inner screens use the correct pixels, layout, density and system bars',()=>{
  for(const [suffix,outer,inner] of panels) {
    const model=byId.get('galaxy-z-'+suffix)
    assert.equal(model.brand,'Samsung')
    assert.equal(model.hinges,suffix==='trifold'?2:1)
    assertCompatible({engine:'APK'},model)
    assertCompatible({engine:'Compose'},model)
    assert.throws(()=>assertCompatible({engine:'IPA'},model),/requires iOS/)
    for(const open of [false,true]) {
      const [x,y,dpi,top,bottom]=open?inner:outer
      for(const rotated of [false,true]) {
        const d=metrics(model,open,rotated)
        const [px,py]=rotated?[y,x]:[x,y]
        assert.deepEqual([d.px,d.py,d.panelWidth,d.panelHeight,d.dpi],[px,py,px,py,dpi])
        assert.deepEqual([d.width,d.height],[Math.round(px*160/dpi),Math.round(py*160/dpi)])
        assert.equal(d.landscape,d.width>d.height)
        if(rotated) {
          assert.equal(d.exact,undefined)
          continue
        }
        assert.deepEqual([d.top,d.bottom],[Math.round(top*160/dpi),Math.round(bottom*160/dpi)])
        assert.deepEqual([d.exact.top,d.exact.bottom],[top,bottom])
        assert.equal(d.exact.cutoutWidth>0,!open)
        assert.equal(d.exact.cutoutHeight>0,!open)
      }
    }
  }
})

test('all ten natural displays use physical gesture bounds independently of layout rounding',()=>{
  for(const [suffix,outer,inner] of panels)for(const open of [false,true]) {
    const [width,height,,,,top,side,bottom]=open?inner:outer
    const d=metrics(byId.get('galaxy-z-'+suffix),open)
    const at=(x,y)=>navigationEdge({x:x*d.width/width,y:y*d.height/height},d,false,false)
    assert.equal(at(width/2,top-1),'top')
    assert.equal(at(width/2,top),undefined)
    assert.equal(at(width/2,height-bottom),'bottom')
    assert.equal(at(width/2,height-bottom-1),undefined)
    assert.equal(at(side-1,height/2),'left')
    assert.equal(at(side,height/2),undefined)
    assert.equal(at(width-side,height/2),'right')
    assert.equal(at(width-side-1,height/2),undefined)
  }
})

test('picker search, platform filters and portable foldables use the same device list',()=>{
  assert.deepEqual(devices.filter(d=>matchesDevice(d,'Samsung fold 8')).map(d=>d.id).sort(),
    ['galaxy-z-fold8','galaxy-z-fold8-ultra'])
  assert.deepEqual(devices.filter(d=>matchesDevice(d,'2448 × 1848')).map(d=>d.id),['galaxy-z-fold8'])
  for(const d of devices) {
    const group=rules.catalog_section(d.os,d.family,!!d.inner)
    assert.equal(rules.catalog_group(3,d.os,group,'Foldables',!!d.inner),!!d.inner)
    assert.equal(rules.catalog_group(2,d.os,group,'Foldables',!!d.inner),!!d.inner&&d.os==='android')
    assert.equal(rules.catalog_group(1,d.os,group,'All',!!d.inner),d.os==='ios')
  }
})

test('each device session restores its toolbar appearance from the same preference as its apps',()=>{
  const storage=new Map()
  const tab=()=>new Services({getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)})
  const s=tab()
  assert.equal(s.oil.appearance_name(),'light')
  assert.equal(s.oil.appearance_symbol(),'Moon')
  s.configure({dark:s.oil.next_dark()})
  assert.equal(s.oil.appearance_name(),'dark')
  assert.equal(s.oil.appearance_symbol(),'Sun')
  assert.equal(s.describe('app').dark,true)
  const next=tab()
  assert.equal(next.oil.appearance_name(),'dark')
  assert.equal(next.oil.next_dark(),false)
  next.configure({dark:false})
  assert.equal(tab().oil.appearance_name(),'light')
})

