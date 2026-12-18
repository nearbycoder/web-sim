import type {Scene} from './ios-scene'
import type {Display} from './types'

export type Area='sidebar'|'content'|'supplementary'|'sheet'
type Entry={position:number,limit:number}
const clamp=(value:number,limit:number)=>Math.max(0,Math.min(value,limit))

// Each visible pane owns its scroll position. Preserve the underlying
// transcript when a sheet opens and use the same keys after folding.
export class IOSScroll {
  active:Area='content'
  depth=0
  expanded=false
  left=0
  right=Infinity
  rangeChanged=false
  private entries=new Map<string,Entry>()
  private keys:Record<Area,string>={sidebar:'sidebar',content:'content',supplementary:'supplementary',sheet:'sheet'}
  private modal=''
  private entry(area:Area) {
    const name=this.keys[area]
    let e=this.entries.get(name)
    if(!e){
      e={position:0,limit:0}
      this.entries.set(name,e)
      if(this.entries.size>64)this.entries.delete(this.entries.keys().next().value!)
    }
    return e
  }
  update(scene:Scene,display:Display){
    const {tree}=scene
    this.depth=tree.reduce((depth,v)=>Math.max(depth,v.sheet||0),0)
    const sidebar=tree.find(v=>!v.sheet&&v.column==='sidebar'&&v.columnWidth!==undefined)
    const panel=tree.find(v=>!v.sheet&&v.column==='supplementary')
    const content=tree.find(v=>!v.sheet&&v.column==='detail')
    this.left=display.left+(sidebar?.columnWidth||0)
    this.right=display.width-display.right-(panel?(panel.columnWidth??Math.max(0,display.width-display.right-this.left-(content?.columnWidth||0))):0)
    const groups:Record<Area,Scene['tree']>={sidebar:[],content:[],supplementary:[],sheet:[]}
    for(const page of tree) {
      if(page.owner)continue
      if(page.sheet) {
        if(page.sheet===this.depth)groups.sheet.push(page)
      } else if(page.column==='sidebar'||page.column==='supplementary')groups[page.column].push(page)
      else groups.content.push(page)
    }
    for(const area of Object.keys(groups) as Area[]){
      const group=groups[area]
      const title=group.flatMap(p=>p.elements).findLast(e=>e.kind==='title')?.text
      const active=group.flatMap(p=>p.elements).find(e=>e.placement==='header'&&
        (e.selected||e.children?.find(n=>n.text)?.font?.family?.includes('Bold')))
      const identity=area==='content'&&group.some(p=>p.elements.some(n=>n.placement==='bottomBar'&&n.kind==='field'))?'transcript':group[0]?.type
      this.keys[area]=JSON.stringify([identity,title,active?.identifier||active?.children?.find(n=>n.text)?.text])
    }
    const current=this.depth+':'+(groups.sheet[0]?.type||'')
    if(current!==this.modal)this.expanded=false
    this.modal=current
    if(this.depth)this.active='sheet'
    else if(this.active==='sheet'||!groups[this.active].length)this.active=groups.content.length?'content':'sidebar'
  }
  select(x:number){
    if(!this.depth)this.active=x<this.left?'sidebar':x>=this.right?'supplementary':'content'
  }
  position(area=this.active){return this.entry(area).position}
  pan(value:number){
    const entry=this.entry(this.active)
    entry.position=clamp(value,entry.limit)
  }
  limit(area:Area,max:number){
    const entry=this.entry(area)
    entry.limit=max
    if(entry.position>max) {entry.position=max;this.rangeChanged=true}
  }
  reset(){this.entries.clear();this.expanded=false;this.active='content'}
}
