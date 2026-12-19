import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSync } from 'esbuild'
import assert from 'node:assert/strict'
import tls from 'node:tls'
import { X509Certificate } from 'node:crypto'
import { publicIssuers } from '../runtime/android/issuers.mjs'
import { openDex } from '../runtime/android/dex.mjs'
import { pack, unpack } from '../runtime/http-protocol.mjs'
import { compileJava, phone, sdkTest } from './dex-helpers.mjs'

const java = `
import android.app.Activity;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.widget.TextView;
import java.io.*;
import java.net.*;
import java.security.*;
import javax.net.ssl.*;

class Probe extends Activity {
    TextView label;
    void show(String value) { label.setText(value); }
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        label = new TextView(this);
        setContentView(label);
        show("initial");
        try { runTest(); }
        catch (Exception e) { show("caught"); }
    }
    void runTest() throws Exception {}
    TrustManagerFactory trust() throws Exception {
        TrustManagerFactory factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        factory.init((KeyStore)null);
        return factory;
    }
    SSLContext context() throws Exception {
        SSLContext context = SSLContext.getInstance("TLS");
        context.init(null, trust().getTrustManagers(), null);
        return context;
    }
}
class Platform extends Probe {
    void runTest() throws Exception {
        android.os.StrictMode.noteSlowCall("local");
        TrustManagerFactory factory = trust();
        TrustManager[] managers = factory.getTrustManagers();
        SSLContext tls = SSLContext.getInstance("TLS");
        tls.init(null,managers,null);
        if (managers.length == 1 && managers[0] instanceof X509TrustManager &&
            tls.getSocketFactory() == tls.getSocketFactory() &&
            SSLContext.getDefault().getSocketFactory() == SSLSocketFactory.getDefault())
            show(factory.getAlgorithm() + " " + tls.getProtocol());
    }
}
class UninitializedTrust extends Probe {
    void runTest() throws Exception { TrustManagerFactory.getInstance("PKIX").getTrustManagers(); }
}
class UninitializedContext extends Probe {
    void runTest() throws Exception { SSLContext.getInstance("TLS").getSocketFactory(); }
}
class CustomProvider extends Probe {
    void runTest() throws Exception { TrustManagerFactory.getInstance("PKIX","other"); }
}
class CustomAlgorithm extends Probe {
    void runTest() throws Exception { TrustManagerFactory.getInstance("other"); }
}
class CustomManagers extends Probe {
    void runTest() throws Exception { SSLContext.getInstance("TLS").init(null,new TrustManager[]{new TrustManager(){}},null); }
}
class EmptyManagers extends Probe {
    void runTest() throws Exception { SSLContext.getInstance("TLS").init(null,new TrustManager[0],null); }
}
class NullManager extends Probe {
    void runTest() throws Exception { SSLContext.getInstance("TLS").init(null,new TrustManager[]{null},null); }
}
class NondefaultKeys extends Probe {
    void runTest() throws Exception { SSLContext.getInstance("TLS").init(new KeyManager[0],null,null); }
}
class PublicRoots extends Probe {
    void runTest() throws Exception {
        X509TrustManager tm=(X509TrustManager)trust().getTrustManagers()[0];
        java.security.cert.X509Certificate[] roots=tm.getAcceptedIssuers();
        java.security.cert.X509Certificate c=roots[0];
        roots[0]=null;
        if (c!=tm.getAcceptedIssuers()[0] || !c.getType().equals("X.509")) return;
        if (!c.getIssuerX500Principal().equals(c.getSubjectX500Principal())) return;
        if (c.hashCode()!=tm.getAcceptedIssuers()[0].hashCode() || c.getIssuerX500Principal().hashCode()!=c.getSubjectX500Principal().hashCode()) return;
        byte[] der=c.getEncoded();
        if (der[0]!=48) return;
        der[0]=0;
        if (c.getEncoded()[0]==48) show(roots.length+" "+der.length);
    }
}
class Issuers extends Probe {
    void runTest() throws Exception { ((X509TrustManager) trust().getTrustManagers()[0]).getAcceptedIssuers(); }
}
class CheckServer extends Probe {
    void runTest() throws Exception { ((X509TrustManager) trust().getTrustManagers()[0]).checkServerTrusted(null,"RSA"); }
}
class RawSocket extends Probe {
    void runTest() throws Exception { context().getSocketFactory().createSocket(); }
}
class RawEngine extends Probe {
    void runTest() throws Exception { context().createSSLEngine(); }
}
class Request extends Probe implements Runnable {
    HttpsURLConnection connection;
    int calls;
    public void runTest() throws Exception {
        URL base = new URL("https://first.test/path/");
        connection = (HttpsURLConnection) new URL(base,"../resource#part").openConnection();
        connection.setSSLSocketFactory(context().getSocketFactory());
        connection.setConnectTimeout(15000);
        connection.setReadTimeout(7000);
        connection.setRequestProperty("Accept", "text/plain");
        connection.setRequestProperty("X-Probe","original");
        connection.setRequestProperty("x-probe","sample");
        new Thread(this).start();
    }
    public void run() {
        final String result = load();
        new Handler(Looper.getMainLooper()).post(new Runnable() {
            public void run() { show(result); }
        });
    }
    String load() {
        calls++;
        try {
            return read(connection);
        } catch (SSLException ex) { return "tls failure"; }
        catch (SocketTimeoutException ex) { return "timed out"; }
        catch (UnknownHostException ex) { return "unknown host"; }
        catch (IOException ex) { return ex.getMessage(); }
        finally { connection.disconnect(); }
    }
    String read(HttpURLConnection c) throws IOException {
        String marker = "call " + calls;
        int code = c.getResponseCode();
        InputStream body = c.getInputStream();
        int first = body.read();
        byte[] block = new byte[6];
        int n = body.read(block,2,3);
        int rest = body.available();
        int end = body.read();
        body.close();
        return marker + " " + calls + " " + c.getRequestMethod() + " " + c.getURL().toString() +
            " " + code + " " + c.getHeaderField("X-Data") + " " + c.getContentType() +
            " " + c.getContentLength() + " " + first + " " + n + " " + block[2] +
            " " + block[3] + " " + block[4] + " " + rest + " " + end;
    }
}
class Upload extends Request {
    String read(HttpURLConnection c) throws IOException {
        c.setDoOutput(true);
        c.setRequestProperty("Content-Type","application/octet-stream");
        OutputStream out = c.getOutputStream();
        out.write(255);
        out.write(new byte[]{10,0,32,14},1,2);
        out.write(new byte[]{3,4});
        out.close();
        c.connect();
        return c.getRequestMethod() + " " + c.getResponseCode() + " " + c.getInputStream().read();
    }
}
class HttpFailure extends Request {
    String read(HttpURLConnection c) throws IOException {
        try { c.getInputStream(); return "unexpected"; }
        catch (FileNotFoundException ex) {
            return c.getResponseCode() + " " + c.getErrorStream().read();
        }
    }
}
class BlockMain extends Probe {
    void runTest() throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL("https://first.test").openConnection();
        try { c.getResponseCode(); }
        catch (android.os.NetworkOnMainThreadException ex) { show("blocked"); }
    }
}
class Cleartext extends Probe {
    void runTest() throws Exception { new URL("http://first.test").openConnection(); }
}
class UserInfo extends Probe {
    void runTest() throws Exception { new URL("https://fixture@first.test").openConnection(); }
}
class AlternateVerifier extends Probe {
    void runTest() throws Exception {
        HttpsURLConnection c = (HttpsURLConnection) new URL("https://first.test").openConnection();
        c.setHostnameVerifier(null);
    }
}
class RawTrust extends Probe {
    void runTest() throws Exception {
        HttpsURLConnection c = (HttpsURLConnection) new URL("https://first.test").openConnection();
        c.getServerCertificates();
    }
}
class RedirectControl extends Probe {
    void runTest() throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL("https://first.test").openConnection();
        c.setInstanceFollowRedirects(false);
    }
}
class CustomHeader extends Probe {
    void runTest() throws Exception {
        URLConnection c = new URL("https://first.test").openConnection();
        c.setRequestProperty("Authorization","synthetic");
    }
}
class HeaderLines extends Probe {
    void runTest() throws Exception {
        URLConnection c = new URL("https://first.test").openConnection();
        c.setRequestProperty("X-Test","first\\r\\nnext");
    }
}

class ExtendedTrust extends Probe {
    void runTest() throws Exception {
        X509TrustManager manager = (X509TrustManager) trust().getTrustManagers()[0];
        try {
            new android.net.http.X509TrustManagerExtensions(manager);
            show("unexpected provider");
        } catch (IllegalArgumentException e) {
            show("unsupported manager");
        }
    }
}
class NoPolicyChanges extends Probe {
    void runTest() { android.os.StrictMode.setThreadPolicy(null); }
}
class TwoHops extends Request {
    String read(HttpURLConnection first) throws IOException {
        InputStream body = first.getInputStream();
        String marker = "saved " + body.read();
        byte[] scratch = new byte[31000];
        scratch[123] = 41;
        HttpURLConnection second = (HttpURLConnection) new URL("https://first.test/again").openConnection();
        int status = second.getResponseCode();
        int restored = body.read();
        int next = second.getInputStream().read();
        second.disconnect();
        body.close();
        return marker + " " + restored + " " + status + " " + next + " " + scratch[123];
    }
}
class Sequential extends Probe {
    String result = "";
    Thread worker;
    void runTest() {
        java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newSingleThreadExecutor();
        pool.execute(new Runnable() {
            public void run() {
                worker = Thread.currentThread();
                show("waiting");
                try {
                    HttpURLConnection c = (HttpURLConnection)new URL("https://first.test/queued").openConnection();
                    result = "status=" + c.getResponseCode();
                    c.disconnect();
                } catch (IOException ex) { result = "failure"; }
            }
        });
        pool.execute(new Runnable() {
            public void run() { show(result + (worker == Thread.currentThread() ? " same worker" : " replaced")); }
        });
        pool.shutdown();
    }
}
class Concurrent extends Probe {
    String result = "";
    Thread a, b;
    Thread get(final String name) {
        return new Thread(new Runnable() {
            public void run() {
                try {
                    String saved = name + "=";
                    HttpURLConnection c = (HttpURLConnection)new URL("https://first.test/" + name).openConnection();
                    int code = c.getResponseCode();
                    result += saved + code + " ";
                    c.disconnect();
                    show(result);
                } catch (IOException ex) { show("failure"); }
            }
        });
    }
    void runTest() {
        a = get("one"); b = get("two");
        a.start(); b.start();
    }
    protected void onStart() {
        if (a.isAlive() && b.isAlive()) show("workers running");
    }
}
class TooMany extends Concurrent {
    void runTest() { for (int i=0;i<5;i++) get("x").start(); }
}
class Disconnect extends Request {
    protected void onPause() { connection.disconnect(); }
}
class FailedLaunch extends Request {
    protected void onStart() { android.os.StrictMode.setThreadPolicy(null); }
}
class WorkerFailure extends Request {
    String read(HttpURLConnection c) throws IOException {
        c.getResponseCode();
        return c.getResponseMessage();
    }
}

`

let dex
function program() { return dex ??= compileJava(java) }

// Fixtures still traverse the actual guest transport and Oil network policy.
// Only the same-origin gateway fetch is replaced. Never open guest storage.
function launch(t, activity, {android, issuers, bundle = 'example.network', reply, offline = false, source = program()} = {}) {
  const requests = [], logs = [], labels = []
  const app = {bundle, revision:'offline-build',title:'Network',android:{
    activity,target:35,internet:true,permissions:['android.permission.INTERNET'],networkSecurityConfig:false,...android,
  }}
  const events = []
  let waiter
  function publish(event) {
    if (waiter) { waiter(event); waiter = undefined }
    else events.push(event)
  }
  const guest = openDex(source, app, {
    measure:(s,size)=>s.length*size/2, box(){}, control(){}, label:value=>labels.push(value),
  }, undefined, {
    profile:'offline',issuers,log:(kind,value)=>logs.push([kind,value]),
    store:{async load(){return {cookies:[]}},async save(){}},
    async fetcher(path,init) {
      const packet = unpack(init.body)
      requests.push({path,init,packet})
      const result = await reply?.(packet,requests.length,init.signal)
      return result instanceof Response ? result : new Response(pack(result ?? {status:200,headers:{}}))
    },
    update(action) {
      try { action(); publish({value:draw()}) }
      catch (error) { publish({error}) }
    },
  })
  t.after(guest.close)
  guest.connectivity(!offline,true)
  guest.configure(phone,false)
  function draw() {
    labels.length = 0
    guest.render()
    return labels.join(' ')
  }
  return {guest,requests,logs,draw,async next(){
    const event = events.length ? events.shift() : await new Promise(resolve=>{waiter=resolve})
    if (event.error) throw event.error
    return event.value
  }}
}

test('only an eligible task can acquire the default HTTPS provider and setup sends no packets',sdkTest,async t=>{
  const {draw, requests} = launch(t,'Platform')
  assert.equal(draw(),'PKIX TLS')
  await Promise.resolve()
  assert.deepEqual(requests,[])
  for (const android of [{internet:undefined},{internet:false},{networkSecurityConfig:true},{networkSecurityConfig:undefined}]) {
    assert.throws(()=>launch(t,'Platform',{android}),/Unsupported Android TLS provider .*getInstance/)
  }
})

test('an unsupported Android trust manager throws a catchable IllegalArgumentException before validation',sdkTest,t=>{
  const {draw,requests}=launch(t,'ExtendedTrust')
  assert.equal(draw(),'unsupported manager')
  assert.deepEqual(requests,[])
})

test('a default provider only publishes Node’s bundled public roots, independently of list order',()=>{
  const bundled=tls.rootCertificates
  const list=publicIssuers([...bundled].reverse())
  assert.equal(list.length,bundled.length)
  list.forEach((v,i)=>assert.deepEqual(Buffer.from(v,'base64'),new X509Certificate(bundled[i]).raw))
  for(const different of [[],bundled.slice(1),[...bundled,'custom'],['custom',...bundled.slice(1)],[bundled[1],...bundled.slice(1)]])
    assert.equal(publicIssuers(different),undefined)
})

test('public issuer enumeration returns fresh arrays and DER, without enabling custom validation',sdkTest,t=>{
  const issuers=publicIssuers(tls.rootCertificates).map(v=>Buffer.from(v,'base64'))
  const {draw,requests}=launch(t,'PublicRoots',{issuers})
  assert.equal(draw(),issuers.length+' '+issuers[0].length)
  assert.deepEqual(requests,[])
  assert.throws(()=>launch(t,'CheckServer',{issuers}),/X509TrustManager.checkServerTrusted/)
  assert.throws(()=>launch(t,'PublicRoots',{issuers,android:{networkSecurityConfig:true}}),/TLS provider/)
})

test('custom TLS, private issuers, trust decisions and raw operations are unsupported',sdkTest,t=>{
  for (const [activity,expected] of Object.entries({
    UninitializedTrust:/Uninitialized Android TrustManagerFactory/,
    UninitializedContext:/Uninitialized Android SSLContext/,
    CustomProvider:/TrustManagerFactory.getInstance/, CustomAlgorithm:/TrustManagerFactory.getInstance/,
    CustomManagers:/SSLContext.init/,EmptyManagers:/SSLContext.init/,NullManager:/SSLContext.init/,
    NondefaultKeys:/SSLContext.init/,Issuers:/X509TrustManager.getAcceptedIssuers/,
    CheckServer:/X509TrustManager.checkServerTrusted/,RawSocket:/SSLSocketFactory.createSocket/,
    RawEngine:/SSLContext.createSSLEngine/,
  })) assert.throws(()=>launch(t,activity),expected,activity)
})

const sdkAsync = {...sdkTest,timeout:10000}
const fixture = () => new Response(pack({status:206, headers:{
  'content-type':'application/octet-stream','content-length':'4','x-data':'fixture',
}},Uint8Array.of(255,128,0,97)))

test('a worker suspends at getResponseCode, then uses the returned status, headers, stream and final URL',sdkAsync,async t=>{
  const {draw,next,requests,logs} = launch(t,'Request',{reply:(_packet,n)=>n === 1 ?
    {status:302,headers:{location:'/final'}} : fixture()})
  assert.equal(draw(),'initial')
  assert.equal(await next(),'call 1 1 GET https://first.test/final 206 fixture application/octet-stream 4 255 3 -128 0 97 0 -1')
  assert.equal(requests.length,2)
  for (const {path,init,packet} of requests) {
    assert.equal(path,'/api/http')
    assert.equal(init.mode,'same-origin')
    assert.equal(init.credentials,'omit')
    assert.equal(init.redirect,'error')
    assert.equal(init.method,'POST')
    assert.equal(packet.method,'GET')
    assert.deepEqual(packet.headers,{accept:'text/plain','x-probe':'sample'})
  }
  assert.equal(requests[0].packet.url,'https://first.test/resource')
  assert.doesNotMatch(JSON.stringify(logs),/first\.test|sample|fixture|path/)
})

test('binary writes are buffered once and connect, status and input reuse the same POST',sdkAsync,async t=>{
  const {next,requests} = launch(t,'Upload',{reply:()=>new Response(pack({status:201,headers:{}},Uint8Array.of(99)))})
  assert.equal(await next(),'POST 201 99')
  assert.equal(requests.length,1)
  assert.equal(requests[0].packet.method,'POST')
  assert.equal(requests[0].packet.headers['content-type'],'application/octet-stream')
  assert.deepEqual(requests[0].packet.body,Uint8Array.of(255,0,32,3,4))
})

test('HTTP errors expose the error stream and guest IO handlers receive transport failures',sdkAsync,async t=>{
  const failed = launch(t,'HttpFailure',{reply:()=>new Response(pack({status:403,headers:{}},Uint8Array.of(88)))})
  assert.equal(await failed.next(),'403 88')
  for (const [error,message] of [[-1200,'tls failure'],[-1001,'timed out'],[-1003,'unknown host'],[-1009,'HTTPS request failed']]) {
    const probe = launch(t,'Request',{reply:()=>({error})})
    assert.equal(await probe.next(),message)
    assert.equal(probe.requests.length,1)
  }
  const downgrade = launch(t,'Request',{reply:()=>({status:302,headers:{location:'http://second.test'}})})
  assert.equal(await downgrade.next(),'HTTPS request failed')
  assert.equal(downgrade.requests.length,1)
})

test('network-on-main, offline, cleartext, userinfo and unsupported controls never start a transport request',sdkTest,async t=>{
  for (const [activity,message,offline] of [
    ['NoPolicyChanges','caught'],['BlockMain','blocked'],['Request','HTTPS request failed',true],['Cleartext','caught'],['UserInfo','caught'],
  ]) {
    const probe = launch(t,activity,{offline})
    assert.equal(probe.draw(),message,activity)
    await Promise.resolve()
    assert.equal(probe.requests.length,0)
  }
  for (const [activity,pattern] of Object.entries({
    AlternateVerifier:/setHostnameVerifier/,RawTrust:/getServerCertificates/,RedirectControl:/setInstanceFollowRedirects/,
    CustomHeader:/credential header/,HeaderLines:/header value/,
  })) assert.throws(()=>launch(t,activity),pattern)
  assert.throws(()=>launch(t,'Request',{android:{internet:undefined}}),/HTTPS transport unavailable/)
  assert.throws(()=>launch(t,'Request',{android:{networkSecurityConfig:true}}),/HTTPS transport unavailable/)
})

test('suspended worker locals and packed streams survive GC, with a private cookie jar per task',sdkAsync,async t=>{
  function probe(bundle,byte) {
    return launch(t,'TwoHops',{bundle,reply:(_input,n)=>n === 1
      ? new Response(pack({status:200,headers:{},cookies:['test='+byte+'; Secure; Path=/']},Uint8Array.of(byte,255)))
      : new Response(pack({status:203,headers:{}},Uint8Array.of(byte+1)))})
  }
  const a = probe('example.alpha',32)
  const b = probe('example.beta',99)
  await Promise.all([[a,32],[b,99]].map(async ([probe,byte])=>{
    assert.equal(await probe.next(),'initial')
    probe.guest.suspend(true)
    probe.guest.suspend(false)
    assert.equal(await probe.next(),'saved '+byte+' 255 203 '+(byte+1)+' 41')
    assert.equal(probe.requests.length,2)
    assert.equal(probe.requests[0].packet.headers.cookie,undefined)
    assert.equal(probe.requests[1].packet.headers.cookie,'test='+byte)
  }))
})

test('workers resume independently in response order and the suspended stack count is bounded',sdkAsync,async t=>{
  const first = Promise.withResolvers()
  const {draw,next,requests} = launch(t,'Concurrent',{reply:(_packet,n)=>n === 1
    ? first.promise : {status:202,headers:{}}})
  assert.equal(draw(),'workers running')
  assert.equal(await next(),'two=202 ')
  first.resolve({status:201,headers:{}})
  assert.equal(await next(),'two=202 one=201 ')
  assert.equal(requests.length,2)
  assert.throws(()=>launch(t,'TooMany'),/Too many concurrent HTTPS requests/)
})

test('a serial executor keeps its worker until the suspended HTTPS task resumes and completes',sdkAsync,async t=>{
  const first = Promise.withResolvers(), started = Promise.withResolvers()
  const {draw,next,requests} = launch(t,'Sequential',{reply(){
    started.resolve()
    return first.promise
  }})
  await started.promise
  assert.equal(draw(),'waiting')
  assert.equal(requests.length,1)
  first.resolve({status:203,headers:{}})
  assert.equal(await next(),'status=203 same worker')
  assert.equal(requests.length,1)
})

test('offline transitions and disconnect abort pending work, task destruction drops late replies',sdkAsync,async t=>{
  for (const action of ['offline','disconnect','destroy']) {
    const started = Promise.withResolvers(), delayed = Promise.withResolvers()
    const {guest,draw,next,requests} = launch(t,action === 'disconnect' ? 'Disconnect' : 'Request',{
      reply(_packet,_n,signal) { started.resolve(signal); return delayed.promise },
    })
    const signal = await started.promise
    if (action === 'offline') guest.connectivity(false,false)
    if (action === 'disconnect') guest.suspend(true)
    if (action === 'destroy') guest.destroy()
    assert.equal(signal.aborted,true,action)
    delayed.resolve(fixture())
    if (action !== 'destroy') assert.equal(await next(),'HTTPS request cancelled',action)
    else await new Promise(resolve=>setImmediate(resolve))
    assert.equal(requests.length,1)
    if (action === 'disconnect') assert.equal(draw(),'HTTPS request cancelled')
  }
})

test('oversized and malformed gateway replies never deliver a partial success',sdkAsync,async t=>{
  const oversize = launch(t,'Request',{reply:()=>new Response(pack({status:200,headers:{}},new Uint8Array(32769)))})
  assert.equal(await oversize.next(),'HTTPS response exceeds the Android limit')
  for (const result of [{status:'200',headers:{}},{status:100,headers:{}},{status:200,headers:{bad:{}}}]) {
    const malformed = launch(t,'Request',{reply:()=>result})
    assert.equal(await malformed.next(),'HTTPS request failed')
  }
})

// Exercise the browser mount, including the actual profile and normal
// createTransport import. This isolated realm has no IndexedDB or network.
let browserCode
function browser(t, activity, handler, {offline,android} = {}) {
  const requests = [], errors = [], logs = []
  const ctx = {
    clearRect(){}, setTransform(){}, beginPath(){}, roundRect(){}, fill(){}, stroke(){},
    arc(){}, moveTo(){}, lineTo(){}, measureText(value){return {width:value.length*5}}, fillText(){},
  }
  const surface = {getContext:()=>ctx,setAttribute(){},remove(){}}
  const realm = {
    queueMicrotask, performance, TextEncoder, TextDecoder, URL, AbortController, AbortSignal,
    sessionStorage:{getItem:key=>key === 'web-sim.profile' ? 'offline' : undefined},
    document:{createElement:()=>surface},
    async fetch(path,init) {
      requests.push({path,init})
      return handler(requests.length,init.signal)
    },
  }
  browserCode ??= buildSync({entryPoints:['web/dex.ts'],bundle:true,format:'iife',globalName:'ui',write:false}).outputFiles[0].text
  const {dexActivity} = runInNewContext(browserCode+';ui',realm)
  const app = {bundle:'example.web',title:'Web',revision:'offline-build',android:{
    activity,target:35,internet:true,permissions:['android.permission.INTERNET'],networkSecurityConfig:false,...android,
  }}
  const rendered = Promise.withResolvers(), failed = Promise.withResolvers()
  let frames = 0
  const session = dexActivity({
    app,display:phone,dark:false,mount:{append(){}},home(){},source(){},
    ready(){ if (offline) session.event('configuration',JSON.stringify({online:false})) },
    frame(){ if (++frames > (offline ? 2 : 1)) rendered.resolve() },
    log(kind,detail){logs.push({kind,detail})},error(value){errors.push(value);failed.resolve()},
  },program())
  t.after(session.dispose)
  return {requests,session,errors,logs,rendered:rendered.promise,failed:failed.promise,frames:()=>frames}
}

test('the browser session repaints after an asynchronous Java callback and exposes its framebuffer',sdkAsync,async t=>{
  const view = browser(t,'Request',fixture)
  assert.equal(view.session.inspect().text[0],'initial')
  assert.equal(view.session.framebuffer(),view.session.capture())
  await view.rendered
  assert.match(view.session.inspect().text[0],/call 1 1 GET https:.*resource 206 fixture/)
  assert.equal(view.requests.length,1)
  assert.equal(view.requests[0].path,'/api/http')
  assert.equal(view.requests[0].init.credentials,'omit')
  assert.deepEqual(view.errors,[])
  assert.doesNotMatch(JSON.stringify(view.logs),/first\.test|sample|fixture/)
  view.session.dispose()
  assert.equal(view.session.framebuffer(),null)
})

test('the browser cancels at launch when the real device configuration is offline',sdkAsync,async t=>{
  const view = browser(t,'Request',fixture,{offline:true})
  await view.rendered
  assert.equal(view.session.inspect().text[0],'HTTPS request cancelled')
  assert.equal(view.requests.length,0)
})

test('restarting a browser session drops stale replies and closes the previous transport',sdkAsync,async t=>{
  const started = Promise.withResolvers(), delayed = Promise.withResolvers(), second = Promise.withResolvers()
  const view = browser(t,'Request',(n,signal)=>{
    if (n === 1) {started.resolve(signal);return delayed.promise}
    second.resolve()
    return fixture()
  })
  const signal = await started.promise
  view.session.restart()
  assert.equal(signal.aborted,true)
  await second.promise
  await new Promise(resolve=>setImmediate(resolve))
  const frames = view.frames()
  assert.match(view.session.inspect().text[0],/206 fixture/)
  delayed.resolve(new Response(pack({status:403,headers:{}})))
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(view.frames(),frames)
  assert.equal(view.requests.length,2)
  assert.deepEqual(view.errors,[])
})

test('startup failure prevents queued requests and later unsupported worker calls surface exactly once',sdkAsync,async t=>{
  let sent = false
  assert.throws(()=>browser(t,'FailedLaunch',()=>{sent=true;return fixture()}),/Uncaught Java NullPointerException/)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(sent,false)
  const view = browser(t,'WorkerFailure',fixture)
  await view.failed
  assert.equal(view.errors.length,1)
  assert.match(view.errors[0],/HttpURLConnection.getResponseMessage/)
  assert.equal(view.session.capture(),null)
  assert.equal(view.session.framebuffer(),null)
})

test('a D8 program can rewrap the default X509 manager with only the array class in use',sdkTest,t=>{
  const source = compileJava(`
    import android.app.Activity;
    import android.os.Bundle;
    import android.widget.TextView;
    import javax.net.ssl.*;
    import java.security.KeyStore;
    public class Probe extends Activity {
      protected void onCreate(Bundle state) {
        try {
          TrustManagerFactory factory = TrustManagerFactory.getInstance("PKIX");
          factory.init((KeyStore)null);
          X509TrustManager manager = (X509TrustManager)factory.getTrustManagers()[0];
          SSLContext context = SSLContext.getInstance("TLS");
          context.init(null,new TrustManager[]{manager},null);
          TextView text = new TextView(this);
          text.setText(context.getProtocol());
          setContentView(text);
        } catch (Exception error) { throw new IllegalStateException(error); }
      }
    }
  `)
  assert.equal(launch(t,'Probe',{source}).draw(),'TLS')
})
