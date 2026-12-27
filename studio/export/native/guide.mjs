import makeStudioExportGuide from '../../../runtime/wasm/studio-export-guide.mjs'

const core = makeStudioExportGuide({})

export function instructions({ app, ios, android }, stem) {
  return core.guide_instructions(stem, app.id, !!ios, !!android)
}

export function workflow({ ios, android }, stem) {
  return core.guide_workflow(stem, !!ios, !!android)
}
