import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { devices } from '../runtime/devices.mjs'
import { renderSite } from '../scripts/build-site.mjs'

const info = JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'))
const html = await renderSite()
const theme = html.match(/<script>([\s\S]*?)<\/script>/)[1]

test('the Pages site has a complete release, working fragments and local assets at a project subpath', () => {
  assert.ok(html.includes('<link rel="canonical" href="'+info.homepage+'">'))
  assert.ok(html.includes(devices.length+' profiles.'))
  assert.doesNotMatch(html, /\{\{|\b(?:src|href)="\/|localhost:|127\.0\.0\.1:/)
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(match=>match[1])
  assert.equal(new Set(ids).size,ids.length)
  const urls = [...html.matchAll(/\shref="([^"]+)"/g)].map(match=>match[1])
  for (const url of urls) {
    if (url.startsWith('#')) assert.ok(ids.includes(url.slice(1)),url)
  }
  const base = 'https://github.com/nearbycoder/web-sim/releases/download/v'+info.version+'/'
  for (const system of ['windows','linux','macos']) {
    for (const arch of ['x64','arm64']) {
      const name = 'web-sim-'+system+'-'+arch+'.zip'
      assert.equal(urls.filter(url=>url===base+name).length,1,name)
    }
  }
  for (const name of ['SHA256SUMS','web-sim-examples.zip']) assert.ok(urls.includes(base+name))
  assert.match(html, /web-sim\.css\?v=[0-9a-f]{12}/)
  assert.match(html, /web-sim\.js\?v=[0-9a-f]{12}/)
  assert.ok(html.includes('id="demo-appearance"'))
  assert.ok(html.includes('id="demo-rotate"'))
})

test('the saved theme is applied before the stylesheet with a matching CSP hash', () => {
  const hash = createHash('sha256').update(theme).digest('base64')
  const csp = html.match(/script-src ([^;]+)/)[1]
  assert.equal(csp,"'self' 'wasm-unsafe-eval' 'sha256-"+hash+"' https://app.bloodhog.com")
  assert.ok(html.indexOf(hash)<html.indexOf(theme))
  assert.ok(html.indexOf(theme)<html.indexOf('rel="stylesheet"'))
  assert.match(html,/aria-label="Site theme"/)
})

// Run the exact script that is in the published HTML, including the early
// return before the parser has reached the header.
function visitor({ dark=false, url='', storage=new Map(), blocked=false }={}) {
  const listeners = {}
  const listen = (key,fn) => { listeners[key]=fn }
  const root = {dataset:{}}, meta = {}, system = { matches:dark,addEventListener:listen }
  const element = mode => ({
    dataset:{mode}, setAttribute(key,value) { this[key]=value },
    addEventListener(key,fn) { this[key]=fn },
  })
  const toggle = element(), modes = ['system','light','dark'].map(element)
  const location = new URL(url,info.homepage)
  const history = { replaceState(_,__,url) { location.href=url.href } }
  let parsed = false
  const document = {
    documentElement:root, addEventListener:listen,
    querySelector(key) {
      if (key==='meta[name="theme-color"]') return meta
      assert.ok(parsed)
      assert.equal(key,'#theme-toggle')
      return toggle
    },
    querySelectorAll(key) { assert.equal(key,'.themes button'); return modes },
  }
  const env = { URL, location, history, document, window:{addEventListener:listen},
    matchMedia:query => { assert.equal(query,'(prefers-color-scheme: dark)'); return system },
    get localStorage() {
      if (blocked) throw new Error('Blocked')
      return {getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)}
    },
  }
  runInNewContext(theme,env)
  const first = root.dataset.theme
  parsed = true
  listeners.DOMContentLoaded()
  const state = () => [root.dataset.theme,...modes.filter(b=>b['aria-pressed']==='true').map(b=>b.dataset.mode)]
  return { first,state,toggle,meta,location,storage,external:()=>listeners.storage({key:null}),
    set:value=>modes.find(button=>button.dataset.mode===value).click(),
    os:dark=>{ system.matches=dark; listeners.change() } }
}

test('system changes, manual overrides, a second visit and returning to automatic mode', () => {
  const v = visitor({ dark:true })
  assert.equal(v.first,'dark')
  assert.deepEqual(v.state(),['dark','system'])
  assert.equal(v.meta.content,'#0e0d1b')
  assert.equal(v.toggle['aria-label'],'Switch to light mode')
  v.os(false)
  assert.deepEqual(v.state(),['light','system'])
  v.toggle.click()
  v.os(true)
  v.os(false)
  assert.deepEqual(v.state(),['dark','dark'])
  const next = visitor({storage:v.storage})
  assert.equal(next.first,'dark')
  next.set('light')
  v.external()
  assert.deepEqual(v.state(),['light','light'])
  next.set('system')
  assert.equal(v.storage.size,0)
  next.os(true)
  assert.deepEqual(next.state(),['dark','system'])
})

test('preview links are temporary and changing mode preserves the active guest and anchor', () => {
  const v = visitor({url:'?app=android&theme=dark&format=mcp#playground'})
  assert.equal(v.first,'dark')
  assert.equal(v.storage.size,0)
  v.toggle.click()
  assert.equal(v.location.href,info.homepage+'?app=android&format=mcp#playground')
  assert.deepEqual(v.state(),['light','light'])
  assert.equal(v.meta.content,'#fbfbff')
  const restricted = visitor({url:'?theme=invalid',blocked:true})
  assert.deepEqual(restricted.state(),['light','system'])
  restricted.toggle.click()
  assert.deepEqual(restricted.state(),['dark','dark'])
  restricted.set('system')
  assert.deepEqual(restricted.state(),['light','system'])
})
