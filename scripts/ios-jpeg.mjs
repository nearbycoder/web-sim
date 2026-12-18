import { readFile } from 'node:fs/promises'

// jpeg-js returns its encoded byte array via Buffer.from. Supply that
// method only to the CommonJS encoder, with no worker-global polyfill.
export const jpegOutput={name:'jpeg-output',setup(builder){
  builder.onLoad({filter:/[\\/]jpeg-js[\\/]lib[\\/]encoder\.js$/},async({path})=>({
    contents:'const Buffer=Uint8Array;\n'+await readFile(path,'utf8'),loader:'js',
  }))
}}
