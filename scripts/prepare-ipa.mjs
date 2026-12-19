import { installBuild } from '../runtime/install.mjs'

const path=process.argv[2]
if(!path || !/\.ipa$/i.test(path))throw new Error('Supply an unencrypted development IPA, e.g. npm run ipa -- /path/to/Example.ipa')
const app=await installBuild(path)
console.log('Installed',app.title,app.version,'as',app.id,'for local ARM64 execution via Wasm.')
console.log(app.bundle,'· entry',app.entry,'·',app.imports,'chained imports · iOS',app.minimum)
