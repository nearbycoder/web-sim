import { views, viewCall } from './views-wasm.mjs'
import { InlineContent } from './inline-content.mjs'

// Foundation's inline Markdown options preserve the input's line breaks.
// Block structure (headings, tables and code cells) belongs to the caller.
// Store formatting as spans so Text can be inspected without Markdown marks.
const encoder=new TextEncoder()
export function inlineMarkdown(input) {
  const result={},source=encoder.encode(input),start=2097152
  if(source.length>views.bytes.length-start)throw new Error('Attributed text exceeds the guest buffer')
  views.bytes.set(source,start)
  try {viewCall({result},views.inline_markdown,source.length)}
  finally {views.bytes.fill(0,start,start+source.length)}
  return result
}

// Resilient Foundation values are indirect. A copied attributed string
// shares its immutable runs until the guest modifies a particular range.
export class Attributed extends InlineContent {
  inlineMarkdown(text) {return inlineMarkdown(text)}
}
