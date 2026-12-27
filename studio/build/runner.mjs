// Only the host's own build drivers can supply a command or arguments.
// Each invocation has a private network, process tree, home and scratch disk.
// The editable project never supplies a shell command or a Gradle plugin.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import makeStudioBuildRunner from '../../runtime/wasm/studio-build-runner.mjs'
import { root, studio, work, Problem, platforms } from '../host/project.mjs'
import { androidTools, buildAndroid } from './android.mjs'
import { iosTools, buildIOS } from './ios.mjs'

const runner = makeStudioBuildRunner({})
const box = '/usr/bin/bwrap', limit = '/usr/bin/prlimit'
const env = process.env
const sandboxError = 'Native preview builds require Linux with bubblewrap and prlimit. No source was compiled.'
const signing = join(work,'signing')
const bundletool = resolve(env.STUDIO_BUNDLETOOL || join(work,'tools/bundletool.jar'))
const under = (root,path) => path === root || path.startsWith(root + sep)
const toolNames = new Set(['java','javac','aapt2','keytool','zipalign','clang','ld64.lld','swiftc','true'])
const maxOutput = 192 * 1024
const base = ['--die-with-parent','--unshare-user','--unshare-all','--disable-userns','--new-session','--cap-drop','ALL',
  '--ro-bind','/usr','/usr','--symlink','usr/bin','/bin','--symlink','usr/lib','/lib',
  '--symlink','usr/lib64','/lib64','--proc','/proc','--dev','/dev','--size','536870912','--tmpfs','/tmp',
  '--dir','/tmp/home','--ro-bind-try','/etc/ld.so.cache','/etc/ld.so.cache',
  '--ro-bind-try','/etc/localtime','/etc/localtime','--ro-bind-try','/etc/java-21-openjdk','/etc/java-21-openjdk']
const sdk = resolve(env.ANDROID_HOME || env.ANDROID_SDK_ROOT || join(root,'.work/android-sdk'))
const readOnly = [
  join(root,'.work/jdk'), env.JAVA_HOME,
  join(sdk,'build-tools'),join(sdk,'platforms'),join(sdk,'cmdline-tools/latest/lib'),
  env.KOTLIN_HOME && join(env.KOTLIN_HOME,'lib'),
  join(env.GRADLE_USER_HOME || join(root,'.work/gradle'),'wrapper/dists'),
  join(homedir(),'.gradle/wrapper/dists'),
  join(root,'.work/swift'), env.SWIFT_WASI_SDK,
  env.SWIFTC && resolve(dirname(env.SWIFTC),'..'),
  join(root,'examples/uikit/Declarations.h'),join(root,'ios/SwiftUI'),join(studio,'build/apple'),
].filter(Boolean).map(p=>resolve(p)).filter(p=>p !== '/' && p !== homedir() && !under('/usr',p))

function sandboxArgs(command,args,dir,cwd) {
  const tool = basename(command)
  if (!toolNames.has(tool) || !command.startsWith('/') || !under(dir,resolve(cwd)))
    throw new Error('Unexpected compiler or working directory.')
  const mounts = []
  for (const path of new Set(readOnly)) mounts.push('--ro-bind-try',path,path)
  if (tool==='java' && args.some((arg,i)=>arg==='-jar' && args[i+1]===bundletool))
    mounts.push('--ro-bind',bundletool,bundletool)
  if (tool==='keytool') mounts.push('--bind',signing,signing)
  else if (tool==='java' && args.includes('sign') && args.some(a=>a.endsWith('/apksigner.jar')))
    mounts.push('--ro-bind',signing,signing)
  return ['--cpu=80','--fsize=268435456','--core=0','--nofile=2048','--',box,...base,...mounts,
    '--bind',dir,dir,'--chdir',cwd,'--',command,...args]
}

export function isolatedRunner(dir,outerSignal) {
  return async function run(command,args,{cwd=dir,env:extra={},timeoutMs=60000,signal}={}) {
    const signalList = [outerSignal,signal,AbortSignal.timeout(Math.min(timeoutMs,90000))].filter(Boolean)
    const stop = AbortSignal.any(signalList)
    stop.throwIfAborted()
    const argv = sandboxArgs(command,args,dir,cwd)
    const env = { HOME:'/tmp/home',PATH:extra.PATH || '/usr/bin:/bin',LANG:'C.UTF-8',TMPDIR:'/tmp' }
    if(extra.LD_LIBRARY_PATH) env.LD_LIBRARY_PATH=extra.LD_LIBRARY_PATH
    return new Promise((resolve,reject)=>{
      const child = spawn(limit,argv,{stdio:['ignore','pipe','pipe'],cwd:dir,env})
      const out=[],err=[]
      let total=0, reason
      const abort = () => {
        reason ||= stop.reason?.name==='TimeoutError' ? 'The compiler timed out.' : 'Build cancelled.'
        child.kill('SIGKILL')
      }
      const append = (buffer,piece) => {
        total+=piece.length
        if (total>maxOutput) { reason='Compiler output exceeded 192 KiB.'; abort() }
        else buffer.push(piece)
      }
      child.stdout.on('data',b=>append(out,b))
      child.stderr.on('data',b=>append(err,b))
      stop.addEventListener('abort',abort,{once:true})
      child.once('error',e=>{reason=e.code==='ENOENT'?sandboxError:e.message})
      child.once('close',(code,sig)=>{
        stop.removeEventListener('abort',abort)
        const result={stdout:Buffer.concat(out).toString(),stderr:Buffer.concat(err).toString()}
        if(code===0 && !reason) return resolve(result)
        const message = reason || result.stderr.trim() || result.stdout.trim() || basename(command)+' stopped ('+(sig??code)+').'
        reject(Object.assign(new Error(message),result,{code,tool:basename(command)}))
      })
    })
  }
}

async function scratch(fn) {
  const base=join(work,'jobs')
  await mkdir(base,{recursive:true,mode:0o700})
  const dir=await mkdtemp(join(base,'job-'))
  try {return await fn(dir)}
  finally {await rm(dir,{recursive:true,force:true,maxRetries:2})}
}
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
  }
  return JSON.stringify(value ?? null)
}

// Build-runner cache keys depend only on the host-visible project inputs and
// the selected target. The source digest is computed outside the sandbox, then
// the pure Blood engine mixes the key deterministically.
export function buildCacheKey(project, platform, { bundle = false } = {}) {
  const input = canonical({
    version: 1,
    platform: String(platform ?? ''),
    bundle: !!bundle,
    app: project?.app ?? null,
    sources: project?.[platform] ?? null,
  })
  const digest = createHash('sha256').update(input).digest('hex')
  return runner.cache_key(String(platform ?? ''), !!bundle, String(project?.app?.id ?? ''), digest)
}

export function cacheKey(project, platform, options) {
  return buildCacheKey(project, platform, options)
}

export async function capabilities() {
  const [ios,android]=await Promise.all([iosTools(),androidTools()])
  let sandbox=true,detail='Isolated Linux compilers'
  try {
    await access(box); await access(limit)
    await scratch(dir=>isolatedRunner(dir)('/usr/bin/true',[]))
  } catch(e) {
    sandbox=false; detail=sandboxError+(e.stderr?' '+e.stderr.trim().slice(0,240):'')
  }
  return {sandbox,detail,ios,android}
}

export async function compile(project,platform,signal,{bundle=false}={}) {
  let state = runner.job_initial_state()
  const move = next => {
    if(!runner.job_transition(state,next))throw new Error(`Invalid build job transition: ${state} -> ${next}.`)
    state = next
  }
  try {
    if(!platforms.includes(platform)||!project[platform])throw new Problem('Choose a platform with source files.')
    if(bundle && platform!=='android')throw new Problem('App Bundles require an Android target.')
    const key = buildCacheKey(project,platform,{bundle})
    move('running')
    const output = await scratch(async dir=>{
      const clean = text=>String(text).replaceAll(dir+'/source/','').replaceAll(dir+'/','').replaceAll(root+'/','').slice(0,maxOutput)
      const run = isolatedRunner(dir,signal)
      try {
        const result=await (platform==='ios'?buildIOS:buildAndroid)({dir,files:project[platform],app:project.app,run,signal,bundle})
        if(bundle && result.format!=='aab')throw new Error('The Android builder did not produce an App Bundle.')
        signal?.throwIfAborted()
        const revision=createHash('sha256').update(result.bytes).digest('hex')
        const manifest=result.manifest ?? JSON.parse(runner.artifact_manifest(
          String(project.app?.name ?? 'Studio App'),String(project.app?.id ?? ''),platform,
          String(result.format ?? ''),String(result.filename ?? ''),revision,result.bytes.byteLength))
        return {...result,manifest,cacheKey:key,warnings:(result.warnings||[]).map(clean)}
      }catch(error) {
        if(signal?.aborted)throw signal.reason
        const problem = new Problem(clean(error.message),422)
        problem.tool=error.tool||'Build'
        problem.diagnostics=clean([error.stderr,error.stdout].filter(Boolean).join('\n')||problem.message)
        throw problem
      }
    })
    move('succeeded')
    return output
  } catch(error) {
    if(signal?.aborted){
      move('cancelled')
      throw signal.reason
    }
    move('failed')
    throw error
  }
}
