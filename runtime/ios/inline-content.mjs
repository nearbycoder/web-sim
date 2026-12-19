import { views, viewCall } from './views-wasm.mjs'
import { Activity } from './activity.mjs'

// A result builder can write the members of a stack's TupleContent in place.
// No SwiftUI initializer is called for an inline custom View. The guest uses
// offsets supplied by three different metadata accessors to build this value.
export class InlineContent extends Activity {
  captureInlineTail(meta,source) {viewCall(this,views.capture_tail,meta,source)}
  captureInlineInsets(meta,source) {viewCall(this,views.inline_insets,meta,source)}
  captureInlineControl(meta,source) {
    const {page,building}=this
    try {viewCall(this,views.inline_control,meta,source)}
    finally {this.page=page;this.building=building}
  }
}
