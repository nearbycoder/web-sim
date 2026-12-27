import { Simulator } from './simulator'
import { withPackage } from './staging'
import type { Build } from './project'
import makeStudioUiBridge from '../../runtime/wasm/studio-ui-bridge.mjs'

const core=makeStudioUiBridge({})

export { models } from './simulator'

export class Preview extends Simulator<Build> {
  protected override async createIOS(build:Build) {
    return core.preview_uses_wasm(build.format)?(await import('../../web/swiftsource')).swiftsource:super.createIOS(build)
  }

  async run(build:Build,key:string,signal:AbortSignal,source?:File) {
    if(core.preview_has_wasm_manifest(build.format,!!build.manifest)&&build.manifest)return this.launch({...build.manifest},build,key,signal)
    let file=source
    if(!file){
      const res=await fetch(core.preview_output_url(build.id),{signal})
      if(!res.ok)throw new Error(core.preview_expired_error())
      const bytes=await res.arrayBuffer()
      signal.throwIfAborted()
      file=new File([bytes],build.filename)
    }
    return withPackage(file,signal,async app=>{
      if(!core.preview_bundle_matches(build.app.id,app.bundle??''))throw new Error(core.preview_bundle_error(build.app.id,app.bundle??''))
      // An external package cannot read a source preview's stored data, even
      // if someone gave it the same app ID.
      if(source)key=core.preview_package_key(key,app.revision??'')
      await this.launch(app,build,key,signal)
    })
  }
}
