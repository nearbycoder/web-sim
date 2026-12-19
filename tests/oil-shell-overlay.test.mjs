import test from 'node:test'
import assert from 'node:assert/strict'
import makeSystem from '../runtime/wasm/system.mjs'
import makeLauncher from '../runtime/wasm/launcher.mjs'

function fixture() {
  const oil=makeSystem()
  oil.reset_hardware()
  const app=oil.add_app()
  oil.decide(app,oil.permission_id('notifications'),1)
  const post=(prior=0)=>oil.receive_notice(app,false,0,oil.notice_flags(false,false,false,true),prior)
  return {oil,app,post}
}

test('a banner expires by live notice ID through replacements, clears and inbox eviction',()=>{
  const {oil:s,app,post}=fixture()
  const first=post()
  assert.equal(s.show_banner(first,true,true),4800)
  assert.equal(s.shell_capture(),'compose')
  const next=post(first)
  assert.equal(s.banner_id(),0)
  assert.equal(s.show_banner(first,true,true),0)
  assert.equal(s.show_banner(next,true,true),4800)
  assert.equal(s.dismiss_banner(first),false)
  assert.equal(s.banner_id(),next)
  assert.equal(s.cancel_notice(app,next,false),1)
  assert.equal(s.shell_capture(),'guest')
  assert.equal(s.shell_active(),false)
  const third=post()
  s.show_banner(third,true,true)
  for(let i=0;i<49;i++)post()
  assert.equal(s.banner_id(),third)
  post()
  assert.equal(s.banner_id(),0)
  const newest=post()
  s.show_banner(newest,true,true)
  s.clear_app(app)
  assert.equal(s.overlay(),'')
  assert.equal(s.dismiss_banner(newest),false)
})

test('banner decisions respect installed apps, quiet mode, navigation and pending prompts',()=>{
  const {oil:s,app,post}=fixture()
  for (const [alert,installed] of [[false,true],[true,false]]) assert.equal(s.show_banner(post(),alert,installed),0)
  s.configure(6,1)
  assert.equal(s.show_banner(post(),true,true),0)
  s.configure(6,0)
  for(const page of ['lock','notifications']) {
    s.navigate(page,true)
    assert.equal(s.show_banner(post(),true,true),0)
  }
  s.navigate('app',true)
  const token=post()
  s.show_banner(token,true,true)
  assert.equal(s.shell_view(),'app')
  assert.equal(s.shell_active(),true)
  assert.equal(s.overlay(),'banner')
  assert.equal(s.shell_key('Back',false),'@dismiss')
  const camera=s.permission_id('camera')
  s.request_permission(app,camera,true)
  assert.equal(s.shell_capture(),'system')
  assert.equal(s.shell_key('Back',false),'@deny')
  assert.equal(s.overlay(),'permission')
  assert.equal(s.show_banner(post(),true,true),0)
  assert.equal(s.navigation_prompt('app'),'stay')
  assert.equal(s.navigation_prompt('home'),'deny')
  s.decide(app,camera,2)
  assert.equal(s.navigation_prompt('app'),'')
  assert.equal(s.overlay(),'banner')
  assert.equal(s.read_notice(token),true)
  assert.equal(s.shell_active(),false)
  s.show_banner(post(),true,true)
  s.navigate('home',true)
  assert.equal(s.banner_id(),0)
  assert.equal(s.shell_capture(),'system')
  assert.equal(s.shell_active(),true)
})

test('library search cannot target controls behind a permission sheet and clamps scrolling after filtering',()=>{
  const {oil:s,app}=fixture()
  const key=(code,modified=false)=>s.search_key(code,code.length===1,modified)
  assert.equal(s.search_limit(),0)
  s.navigate('library',true)
  assert.equal(key('A'),'insert')
  assert.equal(key('A',true),'')
  assert.equal(key('Backspace'),'delete')
  assert.equal(key('Enter'),'launch')
  assert.equal(key('Escape'),'')
  s.update_extent(600000)
  s.scroll_by(500000)
  s.request_permission(app,s.permission_id('location'),true)
  assert.equal(key('Enter'),'')
  assert.equal(key('a'),'')
  assert.equal(s.search_limit(),0)
  assert.equal(s.scroll_offset(),500000)
  s.cancel_prompts(app)
  assert.equal(s.update_extent(40000),true)
  assert.equal(s.scroll_offset(),40000)
  assert.equal(s.update_extent(40000),false)
  assert.equal(s.search_limit(),80)
  assert.equal(s.scroll_offset(),0)
})

test('failed and retired task tickets cannot complete a replacement launch or revive a failed app',()=>{
  const s=makeSystem(),id=s.add_app()
  for (const [engine,identity] of [['ios','identifier'],['apk','tag'],['swift',''],['compose',''],['unity',''],['android','']]) {
    const first=s.open_task(id,engine)
    assert.equal(s.notice_identity(id),identity)
    assert.equal(s.task_matches(id,first),true)
    assert.equal(s.finish_loading(id,first,false),true)
    assert.equal(s.task_matches(id,first),false)
    assert.equal(s.finish_loading(id,first,true),false)
    assert.equal(s.task_state(id),'error')
    assert.equal(s.task_event(id),'')
    s.close_task(id)
    assert.equal(s.notice_identity(id),'')
    const next=s.open_task(id,engine)
    assert.notEqual(first,next)
    assert.equal(s.finish_loading(id,first,false),false)
    assert.equal(s.finish_loading(id,first,true),false)
    assert.equal(s.task_event(id),'queue')
    assert.equal(s.finish_loading(id,next,true),true)
    assert.equal(s.open_task(id,engine),next)
    assert.equal(s.finish_loading(id,next,true),true)
    assert.equal(s.task_event(id),'emit')
    assert.equal(s.finish_loading(id,next,false),true)
    assert.equal(s.finish_loading(id,next,true),false)
    s.close_task(id)
  }
})

test('the clock widget and dock keep the same time at midnight, noon and between hours',()=>{
  let seconds=0
  const strokes=[],numbers=[]
  const layout=makeLauncher(new Proxy({
    local_seconds:()=>seconds,
    radial_line:(...a)=>strokes.push(a),
    radial_number:(...a)=>numbers.push(a),
  },{get:(host,name)=>host[name]??(()=>{})}))
  for (seconds of [0,1,11*3600+59*60+59,12*3600,15*3600+30*60+45,86399]) {
    for (const apple of [false,true]) {
      strokes.length=numbers.length=0
      layout.home(430000,932000,0,0,59000,34000,apple,2,0)
      assert.equal(strokes.length,apple?126:63)
      assert.deepEqual(numbers.map(n=>n[4]),apple?[12,1,2,3,4,5,6,7,8,9,10,11]:[])
      for (let i=0;i<strokes.length;i+=63) {
        const ticks=strokes.slice(i,i+60),hands=strokes.slice(i+60,i+63)
        assert.deepEqual(ticks.map(t=>t[2]),Array.from({length:60},(_,n)=>12*n))
        assert.equal(ticks.filter(t=>t[5]==='#909097').length,48)
        assert.deepEqual(hands.map(t=>t[2]),[Math.floor(seconds/60)%720,Math.floor(seconds/60)%60*12,seconds%60*12])
        assert.ok(hands.every(t=>t[3]<0&&t[4]>0))
        assert.equal(hands[0][5],apple?'#131317':'#fff')
        assert.equal(hands[2][5],'#ff8d25')
      }
    }
  }
})
