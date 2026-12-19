import { readFile } from 'node:fs/promises'
import { unpackAPK } from '../runtime/android/package.mjs'

const files=process.argv.slice(2)
const inspect=files[0]==='--describe'
if(inspect)files.shift()
if (!files.length || files.some(path=>!/[.]apk$/i.test(path)))
  throw new Error('Supply local .apk files, e.g. npm run android -- /path/to/Example.apk')
for (const file of files) {
  if(inspect) {
    const {app}=await unpackAPK(await readFile(file))
    console.log(JSON.stringify(app))
  } else {
    const {installReference}=await import('../runtime/android.mjs')
    const app=await installReference(file)
    console.log('Verified',app.id,'on the WebSim AVD.')
    console.log('Open /?runtime=reference&app='+app.id+' in the local simulator.')
  }
}
