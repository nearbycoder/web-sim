import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import test from 'node:test'
import {runInNewContext} from 'node:vm'
import {build} from 'esbuild'
import {androidSQLite} from '../runtime/android/sqlite.mjs'
import sqliteBinary from '../runtime/android/sqlite-node.mjs'

// Keep this test independent of the optional Android SDK. Exercise the
// same C ABI used by generated Oil against both offline asset loaders.
const digest=bytes=>createHash('sha256').update(bytes).digest('hex')
const upstream='179b9ead9276152427a51ff88a9e670fb35a13ff432713f9fdf0a4788ecdb3b5'

function open(bridge,source) {
  const bytes=new Uint8Array(512*1024)
  if(source)bytes.set(source)
  const text=new Uint16Array(bytes.buffer)
  let length=0
  const task=bridge(()=>({
    bytes,sqlite_progress:()=>0,
    allocate_utf16(n){length=n;return 1},
    utf16_start:()=>65536,
  }))
  const host=task.imports
  assert.equal(host.sqlite_open(1,0,source?.length??0,262144,256,128),0)
  const control=(op,a=0,b=0)=>host.sqlite_control(1,op,a,b)
  control('limit',7,0)
  return {
    query(sql,expected=101) {
      for(let i=0;i<sql.length;i++)text[i]=sql.charCodeAt(i)
      let rc=host.sqlite_prepare(1,0,sql.length)
      const rows=[]
      if(!rc){
        while((rc=control('step'))===100) {
          const row=[]
          for(let i=0;i<control('columns');i++) {
            const value=host.sqlite_column(1,i,'text',0,65535)
            row.push(value?String.fromCharCode(...text.subarray(32768,32768+length)):null)
          }
          rows.push(row)
        }
        control('finish',8,1)
      }
      assert.equal(rc,expected,sql)
      return rows
    },
    snapshot(){
      const n=control('serialize',262144,262144)
      assert.ok(n>0 && n<=262144)
      return bytes.slice(262144,262144+n)
    },
    close:task.close,
  }
}
test('Node and bundled SQLite use the same pinned Wasm, with private memdb handles and no runtime asset fetch',async t=>{
  assert.equal(digest(sqliteBinary()),upstream)
  const graph=await build({entryPoints:['runtime/android/sqlite.mjs'],bundle:true,format:'iife',
    platform:'browser',globalName:'engine',target:'es2022',minify:true,write:false,metafile:true})
  assert.deepEqual(Object.values(graph.metafile.outputs).flatMap(o=>o.imports),[])
  const compiled=[]
  const wasm=Object.create(WebAssembly)
  wasm.Module=class extends WebAssembly.Module {
    constructor(bytes){super(bytes);compiled.push(digest(bytes))}
  }
  // No Node globals, host file handles, fetch, dynamic loader or workers.
  const browser=runInNewContext(graph.outputFiles[0].text+';engine.androidSQLite',
    {TextDecoder,TextEncoder,WebAssembly:wasm,performance})
  browser(()=>assert.fail('unexpected guest access')).close()
  assert.deepEqual(compiled,[])
  const a=open(browser), b=open(browser)
  t.after(()=>{a.close();b.close()})
  assert.equal(compiled.filter(v=>v===upstream).length,1)
  a.query('CREATE TABLE log(value TEXT)')
  a.query('CREATE TABLE records(id INTEGER PRIMARY KEY, name TEXT NOT NULL)')
  a.query("CREATE TRIGGER track AFTER INSERT ON records BEGIN INSERT INTO log VALUES('added; '||NEW.name); END; -- trailing comment")
  a.query("INSERT INTO records VALUES(7,'雪')")
  a.query("INSERT INTO records VALUES(8,'no'); DELETE FROM records",1)
  a.query("ATTACH DATABASE 'another.db' AS other",1)
  assert.deepEqual(b.query("SELECT count(*) FROM sqlite_master WHERE type='table'"),[['0']])
  a.query('PRAGMA user_version=17')
  const snapshot=a.snapshot()
  assert.equal(Buffer.from(snapshot.subarray(0,16)).toString(),'SQLite format 3\0')
  const restored=open(androidSQLite,snapshot)
  t.after(restored.close)
  assert.deepEqual(restored.query('PRAGMA integrity_check'),[['ok']])
  assert.deepEqual(restored.query('PRAGMA user_version'),[['17']])
  assert.deepEqual(restored.query('SELECT value FROM log'),[['added; 雪']])
  assert.deepEqual(restored.query("SELECT id,name,datetime(0,'unixepoch','localtime') FROM records"),
    [['7','雪','1970-01-01 00:00:00']])
})
