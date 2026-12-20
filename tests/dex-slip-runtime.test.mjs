import assert from 'node:assert/strict'
import {createPublicKey,verify,X509Certificate} from 'node:crypto'
import {rootCertificates} from 'node:tls'
import test from 'node:test'
import {runInNewContext} from 'node:vm'
import {buildSync} from 'esbuild'
import {setTimeout as delay} from 'node:timers/promises'
import {openDex} from '../runtime/android/dex.mjs'
import {compileJava,phone,sdkTest} from './dex-helpers.mjs'

let dex
function program() {
  if (dex) return dex
  // A public DER sample from Node's static bundle. No user trust store,
  // remote peer, network binding or private key fixture is involved.
  const der=new X509Certificate(rootCertificates[0]).raw
  dex=compileJava(`
    import android.app.*;
    import android.content.*;
    import android.net.wifi.WifiManager;
    import android.os.Bundle;
    import android.os.IBinder;
    import android.os.Process;
    import android.widget.TextView;
    import java.io.*;
    import java.math.BigInteger;
    import java.nio.file.*;
    import java.security.*;
    import java.security.cert.CertificateFactory;
    import java.security.cert.CertificateException;
    import java.security.cert.X509Certificate;
    import java.text.*;
    import java.util.*;

    class Probe extends Activity {
      static TextView output;
      static String events="";
      static void event(String s) { events+=s; output.setText(events); }
      public void onCreate(Bundle b) {
        super.onCreate(b);
        output=new TextView(this);
        setContentView(output);
        try { check(); } catch(Exception ex) { throw new RuntimeException(ex); }
      }
      void check() throws Exception {}
    }
    class Device extends Probe {
      void check() {
        int pid=Process.myPid(), uid=Process.myUid();
        String camera="android.permission.CAMERA";
        event((pid>0 && uid==getApplicationInfo().uid && Process.myTid()==pid)+"/"+
          checkPermission(camera,pid,uid)+"/"+checkPermission(camera,-1,uid)+"/"+
          checkPermission(camera,pid+1,uid)+"/"+checkPermission(camera,pid,uid+1));
        event("/"+(getColor(android.R.color.system_neutral1_0)==0xffffffff)+"/"+
          (getResources().getColor(android.R.color.system_accent1_1000,null)==0xff000000));
        event("/"+checkSelfPermission("android.permission.CHANGE_WIFI_MULTICAST_STATE")+
          "/"+checkSelfPermission("android.permission.CHANGE_WIFI_STATE"));
        WifiManager wifi=(WifiManager)getSystemService(WIFI_SERVICE);
        WifiManager.MulticastLock lock=wifi.createMulticastLock("guest");
        try {
          lock.acquire(); lock.acquire(); lock.release(); event("/"+lock.isHeld());
          lock.release(); event("/"+lock.isHeld());
          lock.setReferenceCounted(false); lock.acquire(); lock.acquire(); lock.release();
          event("/"+lock.isHeld());
        } catch(SecurityException denied) { event("/denied"); }
      }
    }
    class Queue extends Probe {
      void check() {
        try { startService(new Intent("implicit")); } catch(IllegalArgumentException e) { event("explicit"); }
        event("/"+(startService(new Intent(this,Device.class))==null));
        Intent service=new Intent(this,Keeper.class).setAction("first").putExtra("id",new int[]{4,6});
        service.putExtra("tags",new String[]{"go"}).setFlags(8).addFlags(16);
        startForegroundService(service);
        service.setAction("second").putExtra("id",new int[]{1,2});
        startService(service);
        event("/queued");
      }
    }
    class Keeper extends Service {
      public IBinder onBind(Intent i) { return null; }
      public void onCreate() { super.onCreate(); Probe.event("/created"); }
      public int onStartCommand(Intent i,int flags,int id) {
        Probe.event("/"+i.getAction()+id+":"+i.getIntArrayExtra("id")[1]+":"+i.getStringArrayExtra("tags")[0]+":"+i.getFlags());
        if (id==1) {
          Notification n=new Notification.Builder(this,"local").setSmallIcon(1).setContentTitle("hello").build();
          try { startForeground(1,n,2); } catch(IllegalArgumentException expected) { Probe.event("/type"); }
          try { startForeground(1,n,17); Probe.event("/fg"+getForegroundServiceType()); }
          catch(SecurityException expected) { Probe.event("/denied"); }
        } else {
          Probe.event("/"+stopSelfResult(1)+"/"+stopSelfResult(2));
        }
        return START_NOT_STICKY;
      }
      public void onDestroy() { Probe.event("/destroyed"); super.onDestroy(); }
    }
    class Notice extends Probe {
      void check() {
        Intent target=new Intent(this,Notice.class).putExtra("k","first");
        int immutable=PendingIntent.FLAG_IMMUTABLE;
        try { PendingIntent.getActivity(this,3,target,0); } catch(IllegalArgumentException expected) { event("flag"); }
        PendingIntent pi=PendingIntent.getActivity(this,3,target,immutable);
        target.putExtra("k","second");
        event("/"+(pi==PendingIntent.getActivity(this,3,target,immutable|PendingIntent.FLAG_UPDATE_CURRENT))+
          "/"+pi.isImmutable()+"/"+pi.isActivity()+"/"+(pi.getCreatorUid()==Process.myUid()));
        Notification.Builder builder=new Notification.Builder(this,"local").setSmallIcon(12)
          .setContentTitle("A").setContentText("body").setOngoing(true).setContentIntent(pi).setNumber(7)
          .addAction(new Notification.Action.Builder(1,"go",pi).build());
        Notification n=builder.build();
        builder.setContentTitle("B").setOngoing(false).setNumber(9);
        event("/"+n.icon+"/"+n.number+"/"+n.extras.getString(Notification.EXTRA_TITLE)+"/"+n.flags+
          "/"+n.actions.length+"/"+n.actions[0].title+"/"+(n.actions[0].actionIntent==pi && n.contentIntent==pi));
        pi.cancel();
        event("/"+(PendingIntent.getActivity(this,3,target,immutable|PendingIntent.FLAG_NO_CREATE)==null));
      }
    }
    class Move extends Probe {
      void check() throws Exception {
        File a=new File(getFilesDir(),"one"), b=new File(getFilesDir(),"two");
        FileOutputStream out=new FileOutputStream(a);
        out.write(new byte[]{41,42}); out.close();
        b.createNewFile();
        try { Files.move(a.toPath(),b.toPath()); } catch(FileAlreadyExistsException expected) { event("exists"); }
        event("/"+a.length()+"/"+b.length());
        Files.move(a.toPath(),b.toPath(),StandardCopyOption.REPLACE_EXISTING,StandardCopyOption.ATOMIC_MOVE);
        FileInputStream in=new FileInputStream(b);
        event("/"+a.exists()+"/"+b.length()+"/"+in.read()+"/"+in.read());
        in.close();
        try { Files.move(a.toPath(),b.toPath()); } catch(NoSuchFileException expected) { event("/missing"); }
      }
    }
    class Dates extends Probe {
      void check() throws Exception {
        SimpleDateFormat f=new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS Z",Locale.US);
        f.setTimeZone(new SimpleTimeZone(-5400000,"Guest"));
        Date before=new Date(-1);
        event(f.format(before)+"/"+f.parse(f.format(before)).getTime());
        f.applyPattern("yyMMddHHmmssz");
        Date leap=f.parse("240229033000GMT+03:30");
        f.setTimeZone(new SimpleTimeZone(0,"UTC"));
        f.applyPattern("yyyyMMddHHmmss'Z'");
        event("/"+f.format(leap)+"/"+leap.after(before));
        try { f.parse("not a date"); } catch(ParseException expected) { event("/invalid"); }
        try { new SimpleDateFormat("yyyy'"); } catch(IllegalArgumentException expected) { event("/quote"); }
      }
    }
    class CollectionsProbe extends Probe {
      void check() throws Exception {
        Hashtable<String,String> table=new Hashtable<>();
        table.put("a","x"); Enumeration<String> keys=table.keys();
        Vector<String> values=new Vector<>(); values.addElement(table.get(keys.nextElement()));
        event(values.elementAt(0)+"/"+keys.hasMoreElements()+"/"+values.elements().nextElement());
        FilterInputStream input=new FilterInputStream(new ByteArrayInputStream(new byte[]{7,8})){};
        event("/"+input.read()+"/"+input.available()+"/"+input.read()+"/"+input.read()); input.close();
        BigInteger minus=new BigInteger(new byte[]{-1,-128});
        BigInteger plus=minus.abs().add(BigInteger.ONE);
        event("/"+minus.intValue()+"/"+plus.intValue()+"/"+plus.toByteArray().length);
        event("/"+new BigInteger(0,new SecureRandom()).intValue());
      }
    }
    class Keys extends Probe implements Runnable {
      static final Object gate=new Object();
      void check() {
        new Thread(this).start();
        new Thread(new Runnable(){ public void run(){ synchronized(gate){event("/second");} }}).start();
      }
      public void run() {
        synchronized(gate) {
          try {
            event("first");
            try { KeyPairGenerator.getInstance("Unavailable"); } catch(NoSuchAlgorithmException e) { event("/algorithm"); }
            try { KeyPairGenerator.getInstance("RSA","Other"); } catch(NoSuchProviderException e) { event("/provider"); }
            KeyPairGenerator gen=KeyPairGenerator.getInstance("RSA"); gen.initialize(2048);
            KeyPair pair=gen.generateKeyPair();
            byte[] copy=pair.getPrivate().getEncoded();
            copy[0]=0;
            event("/"+pair.getPublic().getFormat()+"/"+pair.getPrivate().getFormat()+"/"+(copy[0]!=pair.getPrivate().getEncoded()[0]));
            Signature signer=Signature.getInstance("SHA256withRSA");
            try { signer.sign(); } catch(SignatureException e) { event("/state"); }
            signer.initSign(pair.getPrivate());
            signer.update((byte)97); signer.update(new byte[]{0,98,99,0},1,2);
            byte[] signature=signer.sign();
            MessageDigest digest=MessageDigest.getInstance("SHA-256");
            digest.update((byte)97);
            byte[] hash=digest.digest(new byte[]{98,99});
            event("/"+(hash.length==32 && hash[0]==-70 && hash[31]==-83));
            CertificateFactory factory=CertificateFactory.getInstance("X.509");
            byte[] der=Base64.getDecoder().decode("${der.toString('base64')}");
            ByteArrayInputStream source=new ByteArrayInputStream(der);
            X509Certificate cert=(X509Certificate)factory.generateCertificate(source);
            byte[] changed=cert.getEncoded(); changed[0]=0;
            event("/"+cert.getType()+"/"+source.available()+"/"+Arrays.equals(cert.getEncoded(),der));
            try { factory.generateCertificate(new ByteArrayInputStream(Arrays.copyOf(der,der.length+1))); }
              catch(CertificateException invalid) { event("/invalid"); }
            event("|"+Base64.getEncoder().encodeToString(pair.getPublic().getEncoded())+"|"+
              Base64.getEncoder().encodeToString(signature)+"|done");
          } catch(Exception e) { throw new RuntimeException(e); }
        }
      }
    }
  `,26)
  return dex
}

function launch(t,activity,android={},services={},open=openDex) {
  const text=[]
  const vm=open(open===openDex ? program() : [program()],{
    bundle:'example.probe',title:'Probe',android:{activity,target:35,...android},
  },{measure:(s,n)=>s.length*n/2,box(){},control(){},label:s=>text.push(s)},undefined,undefined,undefined,services)
  t.after(vm.close)
  vm.connectivity(false,false)
  vm.configure(phone,false)
  return {vm,draw(){text.length=0;vm.render();return text.join('')}}
}

test('process checks are local and Wifi multicast locks require the declared permission',sdkTest,t=>{
  const android={permissions:['android.permission.CAMERA']},services={permissions:{camera:'granted'}}
  const base='true/0/0/-1/-1/true/true/'
  assert.equal(launch(t,'Device',android,services).draw(),base+'-1/-1/denied')
  android.servicePermissions=['android.permission.CHANGE_WIFI_MULTICAST_STATE']
  assert.equal(launch(t,'Device',android,services).draw(),base+'0/-1/true/false/false')
})

for (const granted of [true,false]) test('explicit service commands preserve order, snapshots, promotion and teardown, permission '+granted,sdkTest,t=>{
  const permissions=['FOREGROUND_SERVICE','FOREGROUND_SERVICE_CONNECTED_DEVICE','FOREGROUND_SERVICE_DATA_SYNC']
  if (granted) permissions.push('CHANGE_WIFI_MULTICAST_STATE')
  const {vm,draw}=launch(t,'Queue',{services:[{name:'Keeper',types:17}],servicePermissions:permissions.map(n=>'android.permission.'+n)})
  const start='explicit/true/queued'
  assert.equal(draw(),start)
  assert.equal(vm.wakeDelay(),1)
  vm.wake()
  const running=start+'/created/first1:6:go:24/type/'+(granted?'fg17':'denied')+'/second2:2:go:24/false/true'
  assert.equal(draw(),running)
  vm.wake()
  assert.equal(draw(),running+'/destroyed')
  assert.equal(vm.wakeDelay(),0)
})

test('notification snapshots and local PendingIntent identities survive builder changes',sdkTest,t=>{
  assert.equal(launch(t,'Notice').draw(),'flag/true/true/true/true/12/7/A/2/1/go/true/true')
})
test('NIO move preserves contents on collision and replaces inside the app sandbox',sdkTest,t=>{
  assert.equal(launch(t,'Move').draw(),'exists/2/0/false/2/41/42/missing')
})
test('numeric Java date formatting and parsing support leap days, UTC offsets and pre-epoch dates',sdkTest,t=>{
  assert.equal(launch(t,'Dates').draw(),'1969-12-31T22:29:59.999 -0130/-1/20240229000000Z/true/invalid/quote')
})
test('legacy collections, filtered byte streams and BigInteger encodings',sdkTest,t=>{
  assert.equal(launch(t,'CollectionsProbe').draw(),'x/false/x/7/1/8/-1/-128/129/2/0')
})

// Packaging the same runtime as a browser IIFE must preserve the lazy
// certificate modules and accept DEX images crossing a realm boundary.
function bundledDex() {
  const [bundle]=buildSync({entryPoints:['runtime/android/dex.mjs'],bundle:true,format:'iife',globalName:'dex',write:false}).outputFiles
  const realm={crypto,performance,TextEncoder,TextDecoder,queueMicrotask,URL,AbortController,AbortSignal}
  return runInNewContext(bundle.text+';dex.openDex',realm)
}

for (const mode of ['Node','browser IIFE']) test(mode+' Web Crypto guest keys, signed bytes, strict certificate parsing and a contending monitor',{
  ...sdkTest,timeout:30000,
},async t=>{
  const updates=[]
  const {vm,draw}=launch(t,'Keys',{}, {update:f=>updates.push(f)},mode==='Node' ? openDex : bundledDex())
  assert.equal(draw(),'first/algorithm/provider')
  let status=''
  const end=performance.now()+15000
  while (!status.endsWith('/second') && performance.now()<end) {
    await delay(10)
    while (updates.length) updates.shift()()
    if (vm.wakeDelay()===1) vm.wake()
    status=draw()
  }
  const [metadata,spki,signature,result]=status.split('|')
  assert.equal(metadata,'first/algorithm/provider/X.509/PKCS#8/true/state/true/X.509/0/true/invalid')
  assert.equal(result,'done/second')
  const key=createPublicKey({key:Buffer.from(spki,'base64'),format:'der',type:'spki'})
  assert.equal(verify('sha256',Buffer.from('abc'),key,Buffer.from(signature,'base64')),true)
})

test('closing a guest discards a queued local key result without resuming its worker',sdkTest,async t=>{
  const updates=[]
  const {vm,draw}=launch(t,'Keys',{}, {update:f=>updates.push(f)})
  assert.equal(draw(),'first/algorithm/provider')
  const end=performance.now()+10000
  while (!updates.length && performance.now()<end) await delay(10)
  assert.equal(updates.length,1)
  vm.close()
  assert.equal(updates[0](),false)
  assert.equal(vm.wakeDelay(),0)
})
