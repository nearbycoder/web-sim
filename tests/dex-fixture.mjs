import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { unzipSync, zipSync } from 'fflate'

// Package a regular Java Activity with a binary Android manifest and stock D8.
export function buildTestAPK(source,manifest) {
  const dir=mkdtempSync(join(tmpdir(),'apk-fixture-'))
  try {
    const sdk=process.env.ANDROID_HOME||process.env.ANDROID_SDK_ROOT||resolve('.work/android-sdk')
    const tools=join(sdk,'build-tools/35.0.0'), jar=join(sdk,'platforms/android-35/android.jar')
    const java=process.env.JAVA_HOME||(existsSync('.work/jdk/bin/javac')?resolve('.work/jdk'):'')
    const env={...process.env,ANDROID_HOME:sdk}
    if(java){env.JAVA_HOME=java;env.PATH=join(java,'bin')+':'+env.PATH}
    writeFileSync(join(dir,'Probe.java'),source)
    writeFileSync(join(dir,'AndroidManifest.xml'),manifest)
    const run=(tool,...args)=>execFileSync(tool,args,{env,cwd:dir})
    run('javac','-encoding','UTF-8','-Xlint:-options','-g:none','-source','8','-target','8','-bootclasspath',jar,'-d',dir,'Probe.java')
    const classes=join(dir,...source.match(/package\s+([a-zA-Z0-9_.]+);/)[1].split('.'))
    run(join(tools,'d8'),'--release','--min-api','23','--lib',jar,'--output',dir,...readdirSync(classes).map(p=>join(classes,p)))
    run(join(tools,'aapt2'),'link','-I',jar,'--manifest','AndroidManifest.xml','-o','base.apk')
    const files=unzipSync(readFileSync(join(dir,'base.apk')))
    files['classes.dex']=new Uint8Array(readFileSync(join(dir,'classes.dex')))
    return zipSync(files,{level:0})
  } finally {rmSync(dir,{recursive:true,force:true})}
}
