import type {Paint} from './paint'
import type {Element,TextRun} from './ios-scene'

type Span={x:number,y:number,text:string,font:string,color?:string,w:number,code?:boolean,strike?:boolean}
type Paragraph={width:number,height:number,spans:Span[],last:number,leading:number}
const cache=new WeakMap<Element,Map<string,Paragraph>>()
const bold=(name='')=>name.includes('SemiBold')?610:name.includes('Bold')?680:name.includes('Medium')?510:410
export const monospace=(item:Element|TextRun)=>/mono|courier/i.test(item.font?.family||'')

// Wrap actual attributed runs without losing a paragraph's line breaks or
// splitting UTF-16 surrogate pairs. Cache measurements for scroll frames.
export function measureText(p:Paint,node:Element,width:number,base=15):Paragraph {
  const key=width.toFixed(1)+'/'+base
  const found=cache.get(node)
  if(found?.has(key))return found.get(key)!
  const data=found||new Map<string,Paragraph>()
  const spans:Span[]=[]
  const runs=node.runs?.length?node.runs:[{text:node.text||''}]
  const c=p.ctx,size=node.font?.size||base
  const leading=Math.ceil(size*1.42)
  let x=0,y=0,max=0
  function newline() {x=0;y+=leading}
  for(const run of runs) {
    const mono=monospace(node)||monospace(run)||run.code
    const weight=run.strong?680:bold(run.font?.family||node.font?.family)
    const px=run.font?.size||(run.code?Math.max(11,size-2):size)
    const font=(run.emphasis?'italic ':'')+weight+' '+px+'px '+(mono?'Mono, ui-monospace, SFMono-Regular, Consolas, monospace':'Inter, sans-serif')
    c.font=font
    function append(text:string,w:number) {
      const last=spans.at(-1)
      if(last&&last.font===font&&last.y===y&&last.color===run.color&&last.strike===run.strike&&last.code===run.code) {
        last.text+=text;last.w+=w
      }else spans.push({x,y,text,font,w,color:run.color,code:run.code,strike:run.strike})
      x+=w;max=Math.max(max,x)
    }
    for(const match of run.text.replaceAll('\t','    ').matchAll(/\n|[^\S\n]+|[^\s]+/gu)) {
      const piece=match[0]
      if(piece==='\n'){newline();continue}
      const space=!piece.trim()
      const w=c.measureText(piece).width
      if(w<=width) {
        if(x>0&&x+w>width){newline();if(space)continue}
        append(piece,w)
        continue
      }
      // Prefer a path or hyphen boundary over leaving a single letter alone.
      for(const token of piece.split(/(?<=[/‐-])/u)) {
        const tw=c.measureText(token).width
        if(x>0&&x+tw>width)newline()
        if(tw<=width)append(token,tw)
        else for(const ch of token) {
          const n=c.measureText(ch).width
          if(x&&x+n>width)newline()
          append(ch,n)
        }
      }
    }
  }
  const layout={width:Math.ceil(max),height:y+leading,spans,last:x,leading}
  if(data.size>=4)data.clear()
  data.set(key,layout)
  if(!found)cache.set(node,data)
  return layout
}

export function drawText(p:Paint,node:Element,layout:Paragraph,x:number,y:number,ink:string,dark:boolean) {
  const c=p.ctx
  c.textAlign='left'
  if(node.text)p.text.push(node.text)
  for(const span of layout.spans){
    const {text,w}=span,px=x+span.x,py=y+span.y+layout.leading*.5
    if(py<-layout.leading||py>p.m.height+layout.leading)continue
    const color=span.code?(dark?'#82b8ff':span.color||'#0b5ecf'):ink
    if(span.code)p.box(px-2,py-layout.leading*.45,w+4,layout.leading*.9,4,dark?'#232d3b':'#eaf1fb')
    c.font=span.font;c.fillStyle=color
    c.fillText(text,px,py)
    if(span.strike||node.strikethrough)p.line(px,py,px+w,py,color)
  }
}
