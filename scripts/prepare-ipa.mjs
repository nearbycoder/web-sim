import { installBuild } from '../runtime/install.mjs'
import { library } from '../runtime/library.mjs'

const path=process.argv[2]
if(!path || !['IPA','APP'].includes(library.package_kind(path)))
  throw new Error('Supply an unencrypted iOS device build (.ipa, .app.zip or -iOS-unsigned.zip).')
const app=await installBuild(path)
console.log('Installed',app.title,app.version,'as',app.id)
if(app.entry!=null)console.log(app.bundle,'· entry',app.entry,'·',app.imports,'chained imports · iOS',app.minimum)
