import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { dexProgram } from '../runtime/android/package.mjs'
import { openDex } from '../runtime/android/dex.mjs'
import { browserIntent } from '../runtime/android/browser.mjs'
import { apkFixture } from './apk-fixture.mjs'
import { compileJava, phone, sdkTest } from './dex-helpers.mjs'

const route = { scheme:'sample', host:'callback', path:'/result', activity:'Probe$Receive' }
const target = 'sample://callback/result'
const request = 'https://example.invalid/start?' + new URLSearchParams({
  redirect_uri:target, client_id:'sample', response_type:'code', state:'test-state',
  code_challenge:'a'.repeat(43), code_challenge_method:'S256',
})
const denial = target+'?state=test-state&error=access_denied'
const filter = [
  ['action',{name:'android.intent.action.VIEW'}],
  ['category',{name:'android.intent.category.DEFAULT'}],
  ['category',{name:'android.intent.category.BROWSABLE'}],
  ['data',{scheme:'sample',host:'callback',path:'/result'}],
]

test('only a complete literal VIEW filter on a local exported Activity can receive a return',()=>{
  const receiver = {attrs:{name:'.Receive',exported:1},filters:[filter]}
  function read(activity=receiver,appAttributes={}) {
    const launch = {browserReturns:[{activity:'left over'}]}
    dexProgram(apkFixture({activities:[activity],appAttributes}),launch)
    return launch.browserReturns
  }
  assert.deepEqual(read(),[{...route,activity:'example.folds.Receive'}])
  for (const attrs of [{enabled:0},{permission:'sample.permission'},{process:':remote'}]) {
    assert.deepEqual(read(receiver,attrs),[])
    assert.deepEqual(read({...receiver,attrs:{...receiver.attrs,...attrs}}),[])
  }
  assert.deepEqual(read({...receiver,attrs:{name:'.Private'}}),[])
  assert.deepEqual(read({...receiver,attrs:{name:'.Private',exported:0}}),[])
  for (const filters of [[filter.slice(0,2),filter.slice(2)],[[...filter,filter[3]]],
    [filter.slice(1)],[[...filter.slice(0,3),['data',{...filter[3][1],port:'123'}]]]]) {
    assert.deepEqual(read({...receiver,filters}),[])
  }
})

test('Android browser handoffs use HTTPS and a unique, state-bound, declared callback',()=>{
  assert.equal(browserIntent('https://example.invalid/page').request.type,'external')
  for (const raw of ['http://example.invalid','https://user:pass@example.invalid/','file:///tmp/test','javascript:alert(1)',
    'https://example.invalid/\\test','https://example.invalid/\ntest','https://','sample://callback/result']) {
    assert.equal(browserIntent(raw),undefined)
  }
  for (const routes of [[],[route,route],[{...route,path:'/wrong'}],[{...route,scheme:'another'}]]) {
    assert.equal(browserIntent(request,routes),undefined)
  }
  for (const raw of [request+'&state=other',request.replace('S256','plain'),request.replace('test-state',''),
    request.replace('sample%3A','file%3A'),request.replace('result','result%23fragment')]) {
    assert.equal(browserIntent(raw,[route]),undefined)
  }
  const pending=browserIntent(request,[route])
  assert.equal(pending.request.type,'authentication')
  assert.deepEqual(pending.accept(denial),{activity:route.activity,url:denial})
  for (const raw of [undefined,denial.replace('test-state','stale'),denial.replace('callback','other'),
      denial.replace('result','result/other'),denial+'&code=duplicate',denial+'&state=test-state',denial+'#other',
      target+'?state=test-state',denial+'&x='+'a'.repeat(8192)]) {
    assert.equal(pending.accept(raw),undefined)
  }
})

const java=`
import android.app.Activity;
import android.app.ActivityOptions;
import android.content.Intent;
import android.content.ActivityNotFoundException;
import android.net.Uri;
import android.os.Bundle;
import android.widget.TextView;

public class Probe extends Activity {
  TextView label;
  public void onCreate(Bundle saved) {
    super.onCreate(saved);
    label=new TextView(this);
    label.setText("waiting");
    setContentView(label);
    try {
      startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse("file:///test")));
      label.setText("unsafe");
      return;
    } catch (ActivityNotFoundException expected) {}
    try { throw new IllegalArgumentException("other"); }
    catch (ActivityNotFoundException wrong) { label.setText("wrong"); return; }
    catch (IllegalArgumentException expected) {}
    Bundle extras=new Bundle();
    extras.putString("first","original");
    Intent view=new Intent(Intent.ACTION_VIEW,Uri.parse("${request}"));
    view.putExtras(extras);
    extras.putString("first","overwritten");
    view.putExtras(new Intent().putExtra("extra",17));
    if(!"original".equals(view.getStringExtra("first")) || view.getIntExtra("extra",0)!=17) {
      label.setText("extras");
      return;
    }
    ActivityOptions opts=ActivityOptions.makeBasic();
    if (opts.isShareIdentityEnabled() || !opts.setShareIdentityEnabled(true).isShareIdentityEnabled()) {
      label.setText("identity"); return;
    }
    try { startActivity(view,opts.toBundle()); }
    catch (ActivityNotFoundException e) { label.setText("no browser"); }
  }
  protected void onNewIntent(Intent next) {
    super.onNewIntent(next);
    if(!Intent.ACTION_MAIN.equals(getIntent().getAction())) return;
    setIntent(next);
    label.setText(getIntent().getStringExtra("answer"));
  }
  public static class Receive extends Activity {
    public void onCreate(Bundle saved) {
      super.onCreate(saved);
      Intent input=getIntent();
      if (Intent.ACTION_VIEW.equals(input.getAction()) && "${denial}".equals(input.getDataString())
          && input.getComponent().equals(getComponentName()) && !isFinishing()) {
        startActivity(new Intent(this, Probe.class).putExtra("answer","denied"));
      }
      finish();
    }
  }
}`
let dex
function launch(t,offerURL) {
  const texts=[]
  dex??=compileJava(java)
  const guest=openDex(dex,{
    android:{activity:'Probe',target:35,browserReturns:[route]},bundle:'example.folds',title:'Test',
  },{measure:(s,n)=>s.length*n/2,box(){},control(){},label:s=>texts.push(s)},undefined,undefined,undefined,{offerURL})
  t.after(()=>guest.destroy())
  guest.configure(phone,false)
  return {guest,render:()=>{ texts.length=0; guest.render(); return texts.join('') }}
}

test('an unavailable browser is catchable in guest code',sdkTest,t=>{
  const {render}=launch(t)
  assert.equal(render(),'no browser')
})
test('a receiver may finish and forward a return to the existing launcher exactly once',sdkTest,async t=>{
  let reply
  const {guest,render}=launch(t,(req,fn)=>{assert.equal(req.type,'authentication'); reply=fn})
  await setImmediate()
  assert.equal(render(),'waiting')
  reply(denial)
  reply(denial)
  await setImmediate()
  assert.equal(guest.finished(),false)
  assert.equal(render(),'denied')
})
test('cancelling or providing a stale state consumes the pending return',sdkTest,async t=>{
  for(const response of [undefined,denial.replace('test-state','wrong')]) {
    let reply
    const {render}=launch(t,(_,fn)=>{reply=fn})
    await setImmediate()
    reply(response)
    reply(denial)
    await setImmediate()
    assert.equal(render(),'waiting')
  }
})
