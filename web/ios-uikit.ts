import type {SceneArgs} from './ios-scene'

// UIKit delegates layout to the app. Draw in the original window coordinate
// system. Paint applies the device scale to both pixels and agent inspection.
export function iosUIKit({paint:p,scene,dark,pressed,activate}:SceneArgs):number {
  const {ctx:c,m}=p
  const ink=dark?'#fff':'#000',tint=dark?'#0a84ff':'#007aff'
  const targets:Array<()=>void>=[]
  for (const page of scene.tree) {
    p.box(0,0,m.width,m.height,0,page.background||(dark?'#000':'#fff'))
    for(const node of page.elements) {
      if(node.hidden || !node.bounds)continue
      const {x,y,width,height}=node.bounds
      const left=Math.max(x,0),top=Math.max(y,0)
      const right=Math.min(x+width,m.width),bottom=Math.min(y+height,m.height)
      if(right<=left || bottom<=top)continue
      const button=node.kind==='button'
      const title=node.children?.find(child=>child.kind==='text')
      const text=node.text??title?.text??''
      const label=node.accessibility||text||node.identifier||''
      const font=node.font||title?.font
      const weight=font?.family.includes('SemiBold')?600:font?.family.includes('Bold')?700:400
      const align=node.align||(button?'center':'left')
      const anchor=align==='center'?x+width/2:align==='right'?x+width:x
      c.save()
      c.beginPath()
      c.rect(left,top,right-left,bottom-top)
      c.clip()
      if(node.disabled)c.globalAlpha=.4
      else if(button && pressed===label)c.globalAlpha=.64
      if(node.background)p.box(x,y,width,height,node.radius||0,node.background)
      p.label(text,anchor,y+height/2,font?.size||17,weight,node.color||title?.color||(button?tint:ink),align,width)
      c.restore()
      const action=node.action
      if(!action || node.disabled)continue
      targets.push(()=>p.hit(label,left,top,right-left,bottom-top,()=>activate(action)))
    }
  }
  // The session picks the first matching hit. Frontmost views win overlaps.
  for(let i=targets.length-1;i>=0;i--)targets[i]()
  return 0
}
