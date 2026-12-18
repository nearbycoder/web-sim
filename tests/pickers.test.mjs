import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { byId,metrics } from '../runtime/devices.mjs'
import { loadOil } from '../runtime/ios/oil.mjs'
import { digest,unpackIPA } from '../runtime/ios/package.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { displayThumbnail,imageFromData,imageRepresentation,imageThumbnail } from '../runtime/ios/image-codecs.mjs'
import { renderPNG } from '../runtime/ios/graphics.mjs'
import { jpegOutput } from '../scripts/ios-jpeg.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc=await MUnicorn(),oil=await loadOil(await readFile('public/ios.wasm'))
const text={name:'local-fixture.txt',type:'text/plain',bytes:new TextEncoder().encode('Browser fixture')}
const photo={name:'example.png',type:'image/png',bytes:renderPNG({x:0,y:0,width:4,height:3},[
  {rect:[0,0,4,3],color:[240,0,64,1]},
])}

test('the browser encoder is scoped to jpeg-js and works with no global Buffer',async()=>{
  const bundle=await build({
    stdin:{resolveDir:process.cwd(),contents:[
      "import {imageFromData,imageRepresentation} from './runtime/ios/image-codecs.mjs'",
      'const out=imageRepresentation(imageFromData(new Uint8Array(input)),false)',
      'globalThis.result=[typeof Buffer,out[0],out[1],imageFromData(out).width]',
    ].join('\n')},
    platform:'browser',format:'iife',target:'es2022',bundle:true,write:false,minify:true,plugins:[jpegOutput],
  })
  const sandbox={input:[...photo.bytes],TextEncoder,TextDecoder}
  runInNewContext(bundle.outputFiles[0].text,sandbox)
  assert.deepEqual([...sandbox.result],['undefined',255,216,4])
})

test('ImageIO applies a bounded thumbnail and rejects truncated or oversized images',()=>{
  const image=imageFromData(photo.bytes)
  const jpeg=imageFromData(imageRepresentation(image,false,0.9))
  assert.equal(jpeg.height,3)
  const small=imageThumbnail(jpeg,2)
  assert.equal(small.width,2)
  assert.equal(small.height,2)
  assert.equal(imageFromData(small.png).width,2)
  assert.equal(imageThumbnail(jpeg,0),undefined)
  assert.equal(imageThumbnail(imageFromData(photo.bytes.slice(0,38))),undefined)
  const png=photo.bytes.slice()
  const view=new DataView(png.buffer)
  view.setUint32(16,4096)
  view.setUint32(20,4096)
  assert.equal(imageFromData(png),undefined)
  assert.equal(imageFromData(new Uint8Array(8*1024*1024+1)),undefined)
  const large=renderPNG({x:0,y:0,width:384,height:192},[])
  const url=displayThumbnail(imageFromData(large))
  assert.match(url,/^data:image\/png;base64,/)
  const thumbnail=imageFromData(Buffer.from(url.split(',')[1],'base64'))
  assert.equal(thumbnail.width,96)
  assert.equal(thumbnail.height,48)
})

test('picker rejects stale selections, hidden views, excess files and host paths',t=>{
  const binary=arm64Fixture(words=>words(0x200,0xd65f03c0))
  const guest=new Views(uc,binary,{oil})
  t.after(()=>guest.close())
  const binding=guest.alloc(8),slot=guest.alloc(8),id=7
  guest.states.set(binding,{value:slot,view:0})
  guest.put(slot,1)
  const picker={name:'picker',id,kind:'photo',level:0,accept:['image/*'],multiple:true,limit:2,shown:true,binding}
  guest.modifiers.push(picker)
  assert.equal(guest.pickerResult(id-1,[photo]),false)
  guest.sheets.push({})
  assert.equal(guest.pickerResult(id,[photo]),false)
  guest.sheets.pop()
  assert.throws(()=>guest.pickerResult(id,[photo,photo,photo]),/count/)
  assert.throws(()=>guest.pickerResult(id,[text]),/not accepted/)
  assert.throws(()=>guest.pickerResult(id,[{...photo,name:'../..'}]),/filename/)
  const large={...photo,bytes:new Uint8Array(4*1024*1024+1)}
  assert.throws(()=>guest.pickerResult(id,[large,large]),/8 MiB/)
  assert.equal(guest.byte(slot),1)
  assert.equal(guest.pickerResult(id,[]),true)
  assert.equal(guest.byte(slot),0)
  assert.equal(guest.picker,undefined)
  assert.equal(guest.pickerResult(id,[photo]),false)
})

const demo=process.env.WEB_SIM_TEST_DEMO_IPA
const label=n=>[n.text,n.identifier,n.accessibility,n.system,n.children?.map(label).join(' ')].filter(Boolean).join(' ')
async function fixture(t) {
  const bytes=await readFile(demo),{app,binary}=await unpackIPA(bytes)
  let requests=0
  const guest=new Views(uc,binary,{oil,app,bundle:app.bundle,display:metrics(byId.get('iphone-15')),
    request:()=>{requests++;return {error:-1009}},permissions:{notifications:'denied'}})
  t.after(async()=>{
    guest.close()
    assert.equal(requests,0)
    assert.equal(await digest(binary),app.hashes.executable)
    assert.equal(await digest(bytes),app.hashes.ipa)
  })
  guest.launch(app.bundle)
  guest.advance()
  const controls=()=>guest.tree.filter(p=>!p.owner&&(p.sheet||0)===guest.sheets.length).flatMap(p=>p.elements)
  function click(pattern) {
    const button=(guest.menu?.elements||controls()).find(e=>e.action&&pattern.test(label(e)))
    assert.ok(button,'Missing control '+pattern)
    guest.activate(button.action)
  }
  function select(files) {
    const {id}=guest.picker
    assert.equal(guest.pickerResult(id,files),true)
    guest.advance()
    assert.equal(guest.picker,undefined)
    assert.equal(guest.pickerResult(id,files),false)
  }
  click(/Try demo/i)
  guest.activate(controls().find(e=>e.kind==='link').action)
  return {guest,controls,click,select}
}

test('offline Files imports a document and a photo, then opens the real Markdown preview',{skip:!demo},async t=>{
  const {guest,controls,click,select}=await fixture(t)
  const commits=[],protocol=guest.protocolResponse.bind(guest)
  guest.protocolResponse=(req,...args)=>{
    const result=protocol(req,...args)
    if(new URL(guest.property(req.url)).pathname.endsWith('/CommitVFSChanges')){
      assert.equal(result.status,200)
      commits.push(...JSON.parse(new TextDecoder().decode(req.body)).fileChanges)
    }
    return result
  }
  click(/chat\.details/)
  click(/details\.tab\.files/)
  const scope=controls().find(e=>e.identifier==='details.files.scope')
  guest.activate(scope.children.find(e=>/My files/i.test(label(e))).action)
  click(/vfs\.add/)
  click(/^File/)
  assert.equal(guest.picker.kind,'file')
  assert.equal(guest.picker.multiple,false)
  const pending=guest.picker.id
  guest.back()
  assert.equal(guest.picker,undefined)
  assert.equal(guest.pickerResult(pending,[text]),false)
  assert.equal(commits.length,0)
  click(/vfs\.add/)
  click(/^File/)
  const opened=guest.picker
  assert.notEqual(opened.id,pending)
  for(const unfolded of [true,false]){
    const display=metrics(byId.get('iphone-duo'),unfolded)
    Object.assign(guest.options,{display,tablet:display.pad})
    guest.begin()
    guest.refresh()
    guest.advance()
    assert.deepEqual(guest.picker,opened)
  }
  select([{...text,name:'C:\\fakepath\\'+text.name}])
  assert.equal(commits[0].path,text.name)
  assert.deepEqual(new Uint8Array(Buffer.from(commits[0].content,'base64')),text.bytes)
  click(/vfs\.add/)
  click(/^Photo/)
  assert.deepEqual(guest.picker.accept,['image/*'])
  select([photo])
  assert.equal(commits.length,2)
  assert.match(commits[1].path,/\.jpg$/)
  assert.equal(imageFromData(Buffer.from(commits[1].content,'base64')).width,4)
  click(/outputs/)
  click(/reconnect-review\.md/)
  const preview=()=>guest.tree.some(p=>p.sheet===1&&p.type==='MarkdownBlockView'&&p.elements.some(e=>e.text))
  assert.ok(preview())
  click(/Show source/)
  assert.ok(guest.tree.filter(p=>p.sheet===1&&p.type==='SourceLine').length>1)
  click(/Show preview/)
  assert.ok(preview())
  guest.back()
  assert.ok(controls().some(e=>e.kind==='link'&&/reconnect-review\.md/.test(label(e))))

  // The source and diff use the same generic scroll reader, but with
  // different concrete row bodies. Resolve both on the same guest.
  guest.back()
  click(/details\.tab\.changes/)
  click(/reconnect\.ts/)
  assert.ok(guest.tree.filter(p=>p.sheet===1&&p.type==='DiffLineRow').length>1)
  assert.ok(!guest.tree.some(p=>p.type==='SourceLine'))
  guest.back()
  click(/details\.tab\.files/)
  const files=controls().find(e=>e.identifier==='details.files.scope')
  const mine=files.children.find(e=>/My files/i.test(label(e)))
  if(!mine.selected)guest.activate(mine.action)
  click(/outputs/)
  click(/reconnect-review\.md/)
  if(preview())click(/Show source/)
  assert.ok(guest.tree.filter(p=>p.sheet===1&&p.type==='SourceLine').length>1)
  assert.ok(!guest.tree.some(p=>p.type==='DiffLineRow'))
})

test('offline composer adds and removes real file and photo chips without sending a message',{skip:!demo},async t=>{
  const {guest,controls,click,select}=await fixture(t)
  const seen=[],dispatch=guest.dispatch.bind(guest)
  guest.dispatch=name=>{
    if(/startAccessingSecurityScopedResource|stopAccessingSecurityScopedResource|loadTransferable|CGImageSourceCreateThumbnailAtIndex/.test(name))
      seen.push(name)
    return dispatch(name)
  }
  click(/Add attachment/)
  click(/Choose File/)
  assert.ok(guest.picker.multiple)
  select([text,{...text,name:'other.txt'}])
  assert.equal(seen.filter(s=>s.includes('startAccessing')).length,2)
  assert.equal(seen.filter(s=>s.includes('stopAccessing')).length,2)
  const hasText=word=>controls().some(e=>e.kind==='text'&&e.text===word)
  assert.ok(hasText(text.name)&&hasText('other.txt'))
  click(/File local-fixture\.txt/)
  assert.ok(!hasText(text.name)&&hasText('other.txt'))
  click(/Add attachment/)
  click(/Photo Library/)
  assert.ok(guest.picker.multiple)
  const opened=guest.picker
  guest.begin()
  guest.refresh()
  guest.advance()
  assert.deepEqual(guest.picker,opened)
  select([])
  assert.ok(hasText('other.txt'))
  click(/Add attachment/)
  click(/Photo Library/)
  select([photo])
  assert.ok(seen.some(s=>s.includes('loadTransferable')))
  assert.ok(seen.includes('_CGImageSourceCreateThumbnailAtIndex'))
  const image=controls().find(e=>e.thumbnail)
  assert.match(image.thumbnail,/^data:image\/png;base64,/)
  click(/Image Photo/)
  assert.ok(!controls().some(e=>e.thumbnail))
  click(/File other\.txt/)
  assert.ok(!hasText('other.txt'))
})

test('the local demo receives both attachments in a single guest message and clears the composer',{skip:!demo},async t=>{
  const {guest,click,controls,select}=await fixture(t)
  const protocol=guest.protocolResponse.bind(guest),messages=[]
  guest.protocolResponse=(request,...args)=>{
    const result=protocol(request,...args)
    if(new URL(guest.property(request.url)).pathname.endsWith('/SendMessage')) {
      assert.equal(result.status,200)
      messages.push(JSON.parse(new TextDecoder().decode(request.body)))
    }
    return result
  }
  click(/Add attachment/)
  click(/Choose File/)
  select([text])
  click(/Add attachment/)
  click(/Photo Library/)
  select([photo])
  const input=()=>controls().find(e=>e.kind==='field'&&e.placement==='bottomBar')
  const prompt='Offline attachment fixture'
  guest.input(input().action,prompt)
  click(/(?:Queue|Send) message/)
  assert.equal(messages.length,1)
  const [{fileAttachments:[file],imageAttachments:[image]}]=messages
  assert.equal(file.filename,text.name)
  assert.equal(file.mimeType,text.type)
  assert.equal(file.sha256,await digest(text.bytes))
  assert.deepEqual(new Uint8Array(Buffer.from(file.data,'base64')),text.bytes)
  assert.equal(image.mediaType,photo.type)
  assert.deepEqual(new Uint8Array(Buffer.from(image.data,'base64')),photo.bytes)
  assert.equal(input().value,'')
  assert.ok(controls().some(e=>e.kind==='text'&&e.text===prompt))
})
