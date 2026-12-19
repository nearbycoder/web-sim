import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openDex } from '../runtime/android/dex.mjs'

// Vendor signatures are javac-only. A separately compiled compatibility
// class can be packaged in DEX without changing which SDK the app sees.
export function compileWindowProbe(source, declarations = {}, fallback = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'web-sim-window-'))
  try {
    const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || resolve('.work/android-sdk')
    const java = process.env.JAVA_HOME || (existsSync('.work/jdk/bin/javac') && resolve('.work/jdk'))
    const tools = join(sdk, 'build-tools/35.0.0')
    const jar = join(sdk, 'platforms/android-35/android.jar')
    const env = { ...process.env, ANDROID_HOME:sdk }
    if (java) {
      env.JAVA_HOME = java
      env.PATH = join(java, 'bin') + ':' + env.PATH
    }
    const signatures = Object.entries(declarations).flatMap(([pkg, classes]) =>
      Object.entries(classes).map(([name, declaration]) => {
        const file = join(dir, name + '.java')
        writeFileSync(file, `package ${pkg}; public ${declaration}`)
        return file
      }))
    const file = join(dir, 'Probe.java')
    writeFileSync(file, source)
    const classes = join(dir, 'classes')
    mkdirSync(classes)
    const javac = ['-encoding','UTF-8','-Xlint:-options','-g:none','-source','8','-target','8',
      '-bootclasspath',join(tools,'core-lambda-stubs.jar') + ':' + jar,'-d',classes]
    execFileSync('javac', [...javac,...signatures,file], {env})
    const main = readdirSync(classes).filter(p => p.endsWith('.class')).map(p => join(classes, p))
    for (const [binaryName, body] of Object.entries(fallback)) {
      const split = binaryName.lastIndexOf('.')
      const stub = join(dir, binaryName.slice(split + 1) + '.java')
      writeFileSync(stub, `package ${binaryName.slice(0,split)}; public ${body}`)
      execFileSync('javac', [...javac,stub], {env})
      main.push(join(classes, binaryName.replaceAll('.', '/') + '.class'))
    }
    execFileSync(join(tools, 'd8'), ['--release','--min-api','26','--lib',jar,'--output',dir,...main], {env})
    return new Uint8Array(readFileSync(join(dir, 'classes.dex')))
  } finally { rmSync(dir, {recursive:true, force:true}) }
}

export function windowScreen(t, dex, activity = 'Screen') {
  let text, tap
  const guest = openDex(dex, {android:{activity,target:35},bundle:'example.folding',title:'Folding'}, {
    measure:(label,size) => label.length*size/2,
    box() {},
    label:value => { text = value },
    control:(id,label,x,y,w,h) => { tap = [x+w/2, y+h/2] },
  })
  t.after(() => guest.destroy())
  const read = () => { text = undefined; guest.render(); return text }
  return {
    show(display, expected = true) {
      assert.equal(guest.configure(display, false), expected)
      return read()
    },
    click() {
      guest.pointer(0, ...tap)
      guest.pointer(1, ...tap)
      return read()
    },
  }
}
