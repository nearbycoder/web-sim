import { Simulator } from './simulator'
import { withPackage } from './staging'
import type { Build } from './project'

export { models } from './simulator'

export class Preview extends Simulator<Build> {
  protected override async createIOS(build:Build) {
    return build.format==='wasm'?(await import('../../web/swiftsource')).swiftsource:super.createIOS(build)
  }

  async run(build:Build,key:string,signal:AbortSignal,source?:File) {
    if(build.format==='wasm'&&build.manifest)return this.launch({...build.manifest},build,key,signal)
    let file=source
    if(!file){
      const res=await fetch('/studio/output/'+build.id,{signal})
      if(!res.ok)throw new Error('Build expired. Run again to recompile.')
      const bytes=await res.arrayBuffer()
      signal.throwIfAborted()
      file=new File([bytes],build.filename)
    }
    return withPackage(file,signal,async app=>{
      if(app.bundle!==build.app.id)throw new Error('Expected '+build.app.id+' but this package contains '+app.bundle+'.')
      // An external package cannot read a source preview's stored data, even
      // if someone gave it the same app ID.
      if(source)key+='/package/'+app.revision
      await this.launch(app,build,key,signal)
    })
  }
}
