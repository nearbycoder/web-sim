import assert from 'node:assert/strict'
import test from 'node:test'
import {openDex} from '../runtime/android/dex.mjs'
import {compileJava,phone,sdkTest} from './dex-helpers.mjs'

// Stock D8 inputs. The VM has no host sockets and the HTTPS-capable control
// has a rejecting fetcher. A locally configured object grants no trust.
let dex
function program() {
  return dex??=compileJava(`
    import android.app.Activity;
    import android.os.Bundle;
    import android.provider.MediaStore;
    import android.widget.TextView;
    import java.io.*;
    import java.net.*;
    import java.security.*;
    import java.security.cert.*;
    import java.util.*;
    import javax.net.*;
    import javax.net.ssl.*;

    class Probe extends Activity {
      public void onCreate(Bundle state) {
        super.onCreate(state);
        TextView text = new TextView(this);
        try { text.setText(check()); } catch (Exception ex) { throw new RuntimeException(ex); }
        setContentView(text);
      }
      String check() throws Exception { return ""; }
    }

    class Deny implements X509TrustManager {
      public void checkClientTrusted(X509Certificate[] c,String a) throws CertificateException { throw new CertificateException(); }
      public void checkServerTrusted(X509Certificate[] c,String a) throws CertificateException { throw new CertificateException(); }
      public X509Certificate[] getAcceptedIssuers(){throw new UnsupportedOperationException();}
    }
    class Config extends Probe {
      String check() throws Exception {
        SSLContext context=SSLContext.getInstance("TLS");
        Object manager=new Deny();
        if (!(manager instanceof TrustManager)) return "assignability";
        context.init(null,new TrustManager[]{(TrustManager)manager},null);
        SocketFactory client=context.getSocketFactory();
        ServerSocketFactory listener=context.getServerSocketFactory();
        String output=context.getProtocol();
        try { client.createSocket(); return "client opened"; }
        catch (IOException denied) { output+="/client"; }
        try { listener.createServerSocket(0); return "listener opened"; }
        catch (IOException denied) { output+="/listener"; }
        return output;
      }
    }
    class NoDefault extends Probe {
      String check() throws Exception { SSLContext.getDefault(); return "unexpected"; }
    }
    class NoRoots extends Probe {
      String check() throws Exception { TrustManagerFactory.getInstance("PKIX"); return "unexpected"; }
    }
    class EmptyStore extends Probe {
      String check() throws Exception {
        KeyStore store=KeyStore.getInstance(KeyStore.getDefaultType());
        store.load(null,null);
        KeyManagerFactory factory=KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
        try { factory.init(store,new char[0]); return "unexpected"; }
        catch (KeyStoreException expected) { return store.size()+"/"+store.containsAlias("sample"); }
      }
    }
    class Discovery extends Probe {
      String check() throws Exception {
        InetAddress a=InetAddress.getByName("224.0.0.251");
        if (!a.isMulticastAddress() || a.isLoopbackAddress()) return "group";
        String result=a.getHostAddress();
        byte[] b=a.getAddress();
        if (b.length!=4 || (b[0]&255)!=224 || (b[3]&255)!=251) return "octets";
        try { InetAddress.getByName("224.0.0.256"); return "invalid"; } catch (UnknownHostException expected){}
        try { InetAddress.getByName("224.0.0.01"); return "noncanonical"; } catch (UnknownHostException expected){}
        try { InetAddress.getByName("224.0.0.1.invalid"); return "suffix"; } catch (UnknownHostException expected){}
        try { new InetSocketAddress(a,1234); return "remote"; } catch (IllegalArgumentException expected){}
        try { new MulticastSocket(0); return "socket"; } catch (SocketException expected){}
        List<NetworkInterface> interfaces=Collections.list(NetworkInterface.getNetworkInterfaces());
        if (interfaces.size()!=1) return "interfaces";
        NetworkInterface lo=interfaces.get(0);
        if (!lo.isLoopback() || !lo.isUp() || lo.supportsMulticast()) return "routes";
        return result+"/"+lo.getName()+"/"+lo.getInetAddresses().nextElement().getHostAddress();
      }
    }
    class ToList extends Probe {
      String check() throws Exception {
        Vector<String> source=new Vector<>();
        source.add("one"); source.add("two"); source.add("three");
        Enumeration<String> e=source.elements();
        String lead=e.nextElement();
        ArrayList<String> list=Collections.list(e);
        list.add("four");
        int remaining=Collections.list(e).size();
        try { Collections.list(null); return "null"; } catch (NullPointerException expected){}
        return lead+"/"+list.get(0)+"/"+list.size()+"/"+source.size()+"/"+remaining;
      }
    }
    class MediaLimit extends Probe {
      String check() { return Integer.toString(MediaStore.getPickImagesMaxLimit()); }
    }
  `,33)
}
function launch(t,activity,bound=false) {
  const labels=[],calls=[]
  t.after(()=>assert.deepEqual(calls,[]))
  const guest=openDex(program(),{
    bundle:'example.config',title:'Config',revision:'offline',
    android:{activity,target:35,internet:true,permissions:['android.permission.INTERNET'],networkSecurityConfig:!bound},
  },{
    box(){},control(){},measure:(s,size)=>s.length*size/2,label:s=>labels.push(s),
  },undefined,{
    profile:'offline',store:{async load(){return {cookies:[]}},async save(){}},
    async fetcher(){calls.push('request'); throw new Error('Unexpected network request')},
    update(action){action()},
  })
  t.after(guest.close)
  guest.connectivity(false,false)
  guest.configure(phone,false)
  guest.render()
  return labels.join('')
}
test('local TLS configuration rejects both inherited client and server factory operations before I/O',sdkTest,t=>{
  assert.equal(launch(t,'Config'),'TLS/client/listener')
})
test('offline configuration exposes no default provider, roots or preexisting identity',sdkTest,t=>{
  assert.throws(()=>launch(t,'NoDefault'),/Unsupported Android TLS provider.*SSLContext.getDefault/)
  assert.throws(()=>launch(t,'NoRoots'),/Unsupported Android TLS provider.*TrustManagerFactory.getInstance/)
  assert.equal(launch(t,'EmptyStore'),'0/false')
})
test('eligible HTTPS clients still reject custom trust managers during initialization',sdkTest,t=>{
  assert.throws(()=>launch(t,'Config',true),/Unsupported Android TLS provider.*SSLContext.init/)
})
test('multicast literals have no transport and interface enumeration exposes only VM loopback',sdkTest,t=>{
  assert.equal(launch(t,'Discovery'),'224.0.0.251/lo/127.0.0.1')
})
test('Collections.list consumes only the remainder of a native enumeration into a new list',sdkTest,t=>{
  assert.equal(launch(t,'ToList'),'one/two/3/3/0')
})
test('MediaStore advertises the bounded selection limit',sdkTest,t=>{
  assert.equal(launch(t,'MediaLimit'),'16')
})
