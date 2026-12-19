import { jpegOutput } from './ios-jpeg.mjs'

// The production graph tests use the same entry points and split settings
// as the release build, with no file writes or asset preparation.
const browser = {bundle:true,target:'es2022',outdir:'public/ui',minify:true,legalComments:'eof'}
export const shell = {
  ...browser,entryPoints:['web/main.ts'],format:'esm',splitting:true,
  chunkNames:'chunks/[name]-[hash]',external:['/fonts/*'],
}

// The redirect document has its own restrictive CSP and a classic script.
export const callback = {...browser,entryPoints:['web/auth-return.ts'],format:'iife'}
export const workers = {
  ...browser,entryPoints:['web/ios-worker.mjs','web/import-worker.mjs'],
  format:'iife',plugins:[jpegOutput],
}
