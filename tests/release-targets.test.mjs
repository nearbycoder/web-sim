import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { finishExecutable, nodeVersion, prepareNode, targets } from '../scripts/release/targets.mjs'

const execute = promisify(execFile)
const scratch = resolve(import.meta.dirname,'../.work')
const offline = {offline:true}

async function workspace(t) {
  await mkdir(scratch,{recursive:true})
  const dir = await mkdtemp(join(scratch,'release targets-'))
  t.after(() => rm(dir,{recursive:true,force:true,maxRetries:3}))
  return dir
}

test('release targets are versioned and reject unknown names before any file or network access',async () => {
  assert.equal(nodeVersion,'v26.15.1')
  assert.deepEqual(targets,['linux-x64','linux-arm64','darwin-x64','darwin-arm64','win-x64','win-arm64'])
  for (const target of ['linux','win32-x64','../linux-x64','__proto__','constructor','darwin-arm64/']) {
    await assert.rejects(prepareNode(target),/Unsupported release target/)
    await assert.rejects(finishExecutable(target,'missing'),/Unsupported release target/)
  }
})

test('a clean offline cache, corrupt archive and non-file archive fail before tool invocation',async t => {
  const dir = await workspace(t)
  const scripts = join(dir,'scripts/release')
  await mkdir(scripts,{recursive:true})
  const source = join(scripts,'targets.mjs')
  await copyFile(new URL('../scripts/release/targets.mjs',import.meta.url),source)
  const isolated = await import(pathToFileURL(source).href)
  const cache = join(dir,'.work/release/node')
  const archive = 'node-'+nodeVersion+'-win-arm64.zip'
  await assert.rejects(isolated.prepareNode('win-arm64',offline),/Offline release needs.*win-arm64\.zip/)
  assert.deepEqual(await readdir(cache),[])
  const path = join(cache,archive)
  await writeFile(path,'corrupt')
  await assert.rejects(isolated.prepareNode('win-arm64',offline),/SHA-256 mismatch/)
  assert.deepEqual(await readdir(cache),[archive])
  await rm(path)
  await mkdir(path)
  await assert.rejects(isolated.prepareNode('win-arm64',offline),/regular file/)
  if (process.platform==='linux') {
    const mach = Buffer.alloc(4096)
    mach.writeUInt32LE(0xfeedfacf)
    mach.writeUInt32LE(0x1000007,4)
    const output = join(dir,'test-mac')
    await writeFile(output,mach)
    await assert.rejects(isolated.finishExecutable('darwin-x64',output,offline),/Offline release needs.*apple-codesign/)
    assert.deepEqual(await readFile(output),mach)
  }
})

test('finishExecutable rejects wrong architecture and truncated outputs before modifying them',async t => {
  const file = join(await workspace(t),'wrong')
  await writeFile(file,'unrelated file')
  await assert.rejects(finishExecutable('linux-x64',file,offline),/Truncated/)
  const bytes = Buffer.alloc(4096)
  bytes.writeUInt32LE(0x464c457f)
  bytes[4] = 2
  bytes.writeUInt16LE(62,18)
  await writeFile(file,bytes)
  for (const name of targets.slice(1)) await assert.rejects(finishExecutable(name,file,offline),/Expected/)
  assert.deepEqual(await readFile(file),bytes)
})

test('Windows finalization refuses to publish an inherited Authenticode table',async t => {
  const file = join(await workspace(t),'stale.exe')
  const bytes = Buffer.alloc(4096), pe = 0x78, opt = pe+24
  bytes.write('MZ')
  bytes.writeUInt32LE(pe,0x3c)
  bytes.write('PE\0\0',pe)
  bytes.writeUInt16LE(0x8664,pe+4)
  bytes.writeUInt16LE(240,pe+20)
  bytes.writeUInt16LE(0x20b,opt)
  bytes.writeUInt32LE(16,opt+108)
  bytes.writeUInt32LE(0x800,opt+112+4*8)
  bytes.writeUInt32LE(64,opt+112+4*8+4)
  await writeFile(file,bytes)
  await assert.rejects(finishExecutable('win-x64',file,offline),/unsigned Windows SEA/)
  assert.deepEqual(await readFile(file),bytes)
})

// Inspect the actual Windows RCDATA directory. A marker outside the mapped
// resource would be visible to a byte search but not to the native SEA loader.
function windowsBlob(image) {
  const pe = image.readUInt32LE(0x3c), opt = pe+24
  const tables = opt+112, sections = opt+image.readUInt16LE(pe+20)
  assert.equal(image.readBigUInt64LE(tables+4*8),0n)
  function address(rva) {
    for (let i=0;i<image.readUInt16LE(pe+6);i++) {
      const s = sections+i*40, start = image.readUInt32LE(s+12)
      if (rva>=start && rva-start<image.readUInt32LE(s+16)) return image.readUInt32LE(s+20)+rva-start
    }
    assert.fail('unmapped PE resource')
  }
  const base = address(image.readUInt32LE(tables+2*8))
  function find(table,name) {
    const entries = image.readUInt16LE(table+12)+image.readUInt16LE(table+14)
    for (let i=0;i<entries;i++) {
      const entry = table+16+i*8
      let key = image.readUInt32LE(entry)
      if (key & 0x80000000) {
        const p = base+(key & 0x7fffffff)
        key = image.toString('utf16le',p+2,p+2+2*image.readUInt16LE(p))
      }
      if (key===name || name===undefined) return base+(image.readUInt32LE(entry+4) & 0x7fffffff)
    }
    assert.fail('missing PE resource '+name)
  }
  const data = find(find(find(base,10),'NODE_SEA_BLOB'))
  const from = address(image.readUInt32LE(data))
  return image.subarray(from,from+image.readUInt32LE(data+4))
}

// Check the ad-hoc signature independently of the cross-signing tool. Apple
// XNU osfmk/kern/cs_blobs.h defines these big-endian CodeDirectory fields.
function macBlob(image) {
  let payload, signature, limit
  for (let p=32;p<32+image.readUInt32LE(20);) {
    const command = image.readUInt32LE(p)
    if (command===0x19 && image.toString('ascii',p+8,p+17)==='NODE_SEA\0') {
      const from = Number(image.readBigUInt64LE(p+40))
      payload = image.subarray(from,from+Number(image.readBigUInt64LE(p+48)))
    }
    if (command===0x1d) {
      limit = image.readUInt32LE(p+8)
      signature = image.subarray(limit,limit+image.readUInt32LE(p+12))
    }
    const size = image.readUInt32LE(p+4)
    assert.ok(size>=8)
    p+=size
  }
  assert.ok(payload && signature)
  assert.equal(signature.readUInt32BE(),0xfade0cc0)
  let code
  for (let i=0;i<signature.readUInt32BE(8);i++) {
    if (signature.readUInt32BE(12+i*8)===0) code = signature.subarray(signature.readUInt32BE(16+i*8))
  }
  assert.equal(code.readUInt32BE(),0xfade0c02)
  assert.ok(code.readUInt32BE(12)&2)
  const name = code.readUInt32BE(20)
  assert.equal(code.toString('utf8',name,code.indexOf(0,name)),'io.github.nearbycoder.web-sim')
  const hashStart = code.readUInt32BE(16), page = 2**code[39]
  assert.equal(code[36],32)
  assert.equal(code[37],2)
  assert.equal(code.readUInt32BE(32),limit)
  assert.equal(code.readUInt32BE(28),Math.ceil(limit/page))
  for (let pos=0,slot=hashStart;pos<limit;pos+=page,slot+=32) {
    const digest = createHash('sha256').update(image.subarray(pos,Math.min(pos+page,limit))).digest()
    assert.ok(digest.equals(code.subarray(slot,slot+32)),'macOS page at '+pos)
  }
  return payload
}

// Explicitly opt in to the full toolchain. Default test runs need neither a
// network connection nor the six release archives. WEB_SIM_OFFLINE=1 also
// exercises clean extraction from previously downloaded, pinned archives.
test('the pinned Node host builds and finishes a working SEA for each target',
  {skip:process.env.WEB_SIM_TEST_RELEASE_TARGETS!=='1',timeout:600000},async t => {
    const dir = await workspace(t)
    const host = (process.platform==='win32'?'win':process.platform)+'-'+process.arch
    const node = await prepareNode(host)
    assert.equal((await execute(node,['--version'])).stdout.trim(),nodeVersion)
    const marker = 'release-probe-🦔-26.15.1'
    await writeFile(join(dir,'payload'),marker)
    await writeFile(join(dir,'entry.mjs'),"import * as sea from 'node:sea';console.log(sea.isSea(),sea.getAsset('payload','utf8'))")
    for (const target of targets) await t.test(target,async () => {
      const executable = await prepareNode(target)
      assert.ok(isAbsolute(executable))
      const output = join(dir,target+'.exe')
      await writeFile(join(dir,'config.json'),JSON.stringify({
        main:'entry.mjs',mainFormat:'module',assets:{payload:'payload'},executable,output,
        useSnapshot:false,useCodeCache:false,disableExperimentalSEAWarning:true,execArgvExtension:'none',
      }))
      await execute(node,['--build-sea=config.json'],{cwd:dir})
      await finishExecutable(target,output)
      if (process.platform!=='win32') assert.equal((await stat(output)).mode & 0o777,0o755)
      const image = await readFile(output)
      assert.ok(image.includes('NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2:1'))
      const blob = target.startsWith('win-') ? windowsBlob(image) :
        target.startsWith('darwin-') ? macBlob(image) : image
      assert.ok(blob.includes(marker))
      if (target===host) assert.equal((await execute(output)).stdout.trim(),'true '+marker)
      await rm(output)
    })
  })
