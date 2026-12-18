import { InlineContent } from './inline-content.mjs'

// Foundation's inline Markdown options preserve the input's line breaks.
// Block structure (headings, tables and code cells) belongs to the caller.
// Store formatting as spans so Text can be inspected without Markdown marks.
export function inlineMarkdown(input) {
  const runs=[]
  function walk(source,style,depth=0) {
    // One line per span, limited nesting and no generated HTML.
    const tokens=/\\([\\*_\x60[\]~])|\x60([^\x60\n]+)\x60|\[([^\]\n]+)\]\(([^)\n]+)\)|(\*\*|__|~~|\*|_)(?=\S)([^\n]+?)\5/gu
    let start=0
    if(depth<6)for(const m of source.matchAll(tokens)) {
      const [all,escaped,code,link,url,mark,body]=m
      if(m.index>start)runs.push({text:source.slice(start,m.index),...style})
      if(escaped)runs.push({text:escaped,...style})
      else if(code)runs.push({text:code,...style,code:true})
      else if(link)walk(link,{...style,link:url},depth+1)
      else walk(body,{...style,[mark==='~~'?'strike':mark.length===2?'strong':'emphasis']:true},depth+1)
      start=m.index+all.length
    }
    if(start<source.length)runs.push({text:source.slice(start),...style})
  }
  walk(input,{})
  return {text:runs.map(run=>run.text).join(''),runs}
}

// Resilient Foundation values are indirect. A copied attributed string
// shares its immutable runs until the guest modifies a particular range.
export class Attributed extends InlineContent {
  dispatch(name) {
    switch(name) {
      case '_$s10Foundation16AttributedStringV22MarkdownParsingOptionsV24allowsExtendedAttributes17interpretedSyntax13failurePolicy12languageCodeAESb_AE011InterpretedK0OAE07FailureM0OSSSgtcfC':
        return this.put(this.x(8),this.object('MarkdownParsingOptions',{syntax:this.byte(this.x(1)),failure:this.byte(this.x(2))}))
      case '_$s10Foundation16AttributedStringV8markdown7options7baseURLACSS_AC22MarkdownParsingOptionsVAA0G0VSgtKcfC':
        return this.put(this.x(8),this.object('AttributedString',inlineMarkdown(this.str())))
      case '_$s10Foundation18AttributeContainerVACycfC':return this.put(this.x(8),this.object('AttributeContainer',{}))
      case '_$s10Foundation16AttributedStringV2peoiyyACz_ACtFZ':{
        const dest=this.x(0),left=this.property(this.ptr(dest)),right=this.property(this.ptr(this.x(1)))
        if(!left?.runs||!right?.runs)throw new Error('Invalid attributed string concatenation')
        return this.put(dest,this.object('AttributedString',{text:left.text+right.text,runs:left.runs.concat(right.runs)}))
      }
      case '_$s10Foundation16AttributedStringVACycfC':
      case '_$s10Foundation16AttributedStringV13stringLiteralACSS_tcfC':
      case '_$s10Foundation16AttributedStringV_10attributesACSS_AA18AttributeContainerVtcfC':{
        const text=name.endsWith('VACycfC')?'':this.str()
        return this.put(this.x(8),this.object('AttributedString',{text,runs:text?[{text}]:[]}))
      }
      case '_$s10Foundation16AttributedStringV4runsAC4RunsVvg':{
        const value=this.property(this.ptr(this.x(20)))
        return this.put(this.x(8),this.object('Runs',value.runs))
      }
      case '_$s10Foundation16AttributedStringV10charactersAC13CharacterViewVvg':{
        const value=this.property(this.ptr(this.x(20)))
        return this.put(this.x(8),this.object('CharacterView',this.stringIndices(value.text).chars))
      }
      case '_$sSl10startIndex0B0QzvgTj':
      case '_$sSl8endIndex0B0QzvgTj':{
        const instance=this.objects.get(this.ptr(this.x(20)))
        if(instance?.name!=='Runs'&&instance?.name!=='CharacterView')break
        this.write(this.x(8),new Uint8Array(32))
        return this.put(this.x(8),name.includes('endIndex')?instance.value.length:0)
      }
      case '_$sSl9formIndex5aftery0B0Qzz_tFTj':{
        if(this.objects.get(this.ptr(this.x(20)))?.name!=='Runs')break
        return this.put(this.x(0),this.ptr(this.x(0))+1)
      }
      case '_$sSly7ElementQz5IndexQzcirTj':{
        const instance=this.objects.get(this.ptr(this.x(20)))
        if(instance?.name!=='Runs')break
        const i=this.ptr(this.x(1)),run=instance.value[i]
        if(!run)throw new Error('Attributed run index out of bounds')
        const ref=this.alloc(32)
        this.put(ref,this.object('Run',{i,run}))
        return this.ret(this.symbol('Attributed.endAccess'),ref)
      }
      case 'Attributed.endAccess':return
      case '_$s10Foundation16AttributedStringV4RunsV3RunVy5ValueQzSgxmcAA0bC3KeyRzluig':{
        const {run}=this.property(this.ptr(this.x(20)))
        const intent=+!!run.emphasis|(+!!run.strong<<1)|(+!!run.code<<2)|(+!!run.strike<<5)
        this.put(this.x(8),intent)
        return this.put8(this.x(8)+8,+!intent)
      }
      case '_$s10Foundation16AttributedStringV4RunsV3RunV5rangeSnyAC5IndexVGvg':{
        const {i}=this.property(this.ptr(this.x(20)))
        return this.put(this.x(8),i,0,0,0,i+1)
      }
      case '_$s10Foundation16AttributedStringVyAA0B9SubstringVxcSXRzAC5IndexV5BoundRtzluiM':{
        const ref=this.alloc(32)
        this.put(ref,this.x(20),this.ptr(this.x(1)))
        return this.ret(this.symbol('Attributed.endAccess'),ref)
      }
      case '_$s10Foundation16AttributedStringVy5ValueQzSgxmcAA0bC3KeyRzluis':
      case '_$s10Foundation19AttributedSubstringVy5ValueQzSgxmcAA0B9StringKeyRzluis':{
        const part=name.includes('Substring')
        const dest=part?this.ptr(this.x(20)):this.x(20),index=part?this.ptr(this.x(20)+8):0
        const value=this.property(this.ptr(dest)),property=this.objects.get(this.ptr(this.x(0)))
        if(!value?.runs[index]||!property)return
        const key=property.name==='UIFont'?'font':property.name.toLowerCase()
        const runs=value.runs.map((run,i)=>part&&i!==index?run:{...run,[key]:property.value})
        return this.put(dest,this.object('AttributedString',{text:value.text,runs}))
      }
      case '_$s7SwiftUI4TextVyAC10Foundation16AttributedStringVcfC':{
        const value=this.property(this.ptr(this.x(0)))
        return this.ret(this.element('text',{text:value?.text??'',attributed:true,runs:value?.runs}),0,0,0)
      }
    }
    return super.dispatch(name)
  }
}
