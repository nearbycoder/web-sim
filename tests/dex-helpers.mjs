import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openDex } from '../runtime/android/dex.mjs'
import { byId, metrics } from '../runtime/devices.mjs'

const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || resolve('.work/android-sdk')
const java = process.env.JAVA_HOME || (existsSync('.work/jdk/bin/javac') ? resolve('.work/jdk') : '')
const tools = join(sdk,'build-tools/35.0.0')
const jar = join(sdk,'platforms/android-35/android.jar')
const env = {...process.env, ANDROID_HOME:sdk}
if (java) {
  env.JAVA_HOME = java
  env.PATH = join(java,'bin') + ':' + env.PATH
}
export const sdkTest = {skip: !existsSync(jar) || !existsSync(join(tools,'d8')) ? 'Requires Android SDK 35' : false}

function build(generate) {
  const dir = mkdtempSync(join(tmpdir(),'web-sim-dex-'))
  try { return generate(dir) }
  finally { rmSync(dir,{recursive:true,force:true}) }
}

export function sampleAPK(example='tally') {
  if (example!=='tally' && example!=='notifications') throw new Error('Unknown Android example')
  return build(dir=>{
    const path = join(dir,example+'.apk')
    const options = example==='notifications' ? ['--notifications'] : []
    execFileSync('bash',['scripts/build-apk.sh',...options,path],{env})
    return new Uint8Array(readFileSync(path))
  })
}

// Compile original test programs using the same stock javac/D8 path that
// creates classes.dex in a regular Android build. No bytecode fixtures.
export function compileJava(source,minApi=23) {
  return build(dir=>{
    const path = join(dir,'Probe.java')
    writeFileSync(path,source)
    execFileSync('javac',['-encoding','UTF-8','-Xlint:-options','-g:none','-source','8','-target','8',
      '-bootclasspath',join(tools,'core-lambda-stubs.jar')+':'+jar,'-d',dir,path],{env})
    const classes = readdirSync(dir,{recursive:true}).filter(p=>p.endsWith('.class')).map(p=>join(dir,p))
    execFileSync(join(tools,'d8'),['--release','--min-api',String(minApi),'--lib',jar,'--output',dir,...classes],{env})
    return new Uint8Array(readFileSync(join(dir,'classes.dex')))
  })
}

// Compare one-line Java probes against a desktop JDK without compiling a
// separate APK per case. Test-only Activities can share the same D8 image.
export function javaFixture({imports,checks,names,android='',javaOptions=[],minApi}) {
  const expected = build(dir=>{
    const file = join(dir,'Reference.java')
    writeFileSync(file,`${imports}
      class Reference {
        public static void main(String[] args) throws Exception {
          ${names.map(name=>`System.out.println(Checks.${name}());`).join('\n')}
        }
      }
      ${checks}`)
    const text = execFileSync('java',['-Dfile.encoding=UTF-8',...javaOptions,file],
      {env,encoding:'utf8',timeout:30000})
    const lines = text.replace(/\r?\n$/,'').split(/\r?\n/)
    if (lines.length !== names.length) throw new Error('Expected one JDK result per Java method')
    return lines
  })
  const dex = compileJava(`
    import android.app.Activity;
    import android.os.Bundle;
    import android.widget.TextView;
    ${imports}
    ${checks}
    ${android}
    ${names.map(name=>`
      class Check${name} extends Activity {
        public void onCreate(Bundle state) {
          super.onCreate(state);
          TextView text = new TextView(this);
          try { text.setText(Checks.${name}()); }
          catch (Exception unexpected) { text.setText("Unexpected guest exception"); }
          setContentView(text);
        }
      }`).join('\n')}
  `,minApi)
  return {dex,expected}
}

export const phone = metrics(byId.get('pixel-7'))
export function runtime(dex, activity = 'Probe', {application,title = 'Probe',strings,resourceNames,resourceValues,resourceXML,resourceFile,classResource,cooperativeIO} = {}) {
  const labels = [], controls = [], boxes = []
  const guest = openDex(dex, {
    android:{activity,application,target:35},bundle:'example.probe',title,version:'2.3',build:'7',
  }, {
    measure:(text,size)=>text.length*size/2,
    box:(x,y,w,h,radius,color)=>boxes.push({x,y,w,h,radius,color}),
    label:(text,x,y,w,size,bold,color,align)=>labels.push({text,x,y,w,size,bold,color,align}),
    control:(id,label,x,y,w,h,disabled)=>controls.push({id,label,x,y,w,h,disabled}),
  },strings,undefined,undefined,{resourceNames,resourceValues,resourceXML,resourceFile,classResource,cooperativeIO})
  function draw() {
    labels.length = controls.length = boxes.length = 0
    guest.render()
    return labels.map(label=>label.text)
  }
  function click(index = 0) {
    const {x,y,w,h} = controls[index]
    guest.pointer(0,x+w/2,y+h/2)
    guest.pointer(1,x+w/2,y+h/2)
    return draw()
  }
  guest.connectivity(true,true)
  guest.configure(phone,false)
  return {guest,draw,click,labels,controls,boxes}
}
