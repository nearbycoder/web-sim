import assert from 'node:assert/strict'
import test from 'node:test'
import { byId, metrics } from '../runtime/devices.mjs'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

// Synthetic values exercise WebKit's per-process cookie jar. No WebView,
// URLConnection, storage backend or networking is provided to the VM.
const source = `
import android.app.Activity;
import android.os.Bundle;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebStorage;
import android.widget.TextView;
import java.util.Map;

@SuppressWarnings("deprecation")
abstract class Probe extends Activity {
    static final String ORIGIN="https://guest.example.invalid";
    static final String URL=ORIGIN+"/path/page";
    CookieManager cookies;
    WebStorage storage;
    TextView ui;
    String log="";
    void add(String s){log+=s; ui.setText(log);}
    abstract void check(Bundle state);
    public void onCreate(Bundle state){
        super.onCreate(state);
        ui=new TextView(this); setContentView(ui);
        cookies=CookieManager.getInstance(); storage=WebStorage.getInstance();
        check(state);
    }
    ValueCallback<Boolean> answer(final String yes,final String no) {
        return new ValueCallback<Boolean>(){
            public void onReceiveValue(Boolean value){ add(value ? yes : no); }
        };
    }
}

@SuppressWarnings("deprecation")
class Empty extends Probe {
    void check(Bundle state){
        if(cookies==CookieManager.getInstance() && storage==WebStorage.getInstance()) add("S");
        if(cookies.acceptCookie() && !CookieManager.allowFileSchemeCookies() && !cookies.hasCookies() &&
            cookies.getCookie(URL)==null) add("E");
        cookies.setAcceptCookie(false);
        if(!cookies.acceptCookie()) add("P");
        cookies.setAcceptCookie(true);
        cookies.removeAllCookies(answer("x","A"));
        cookies.removeSessionCookies(answer("x","B"));
        cookies.removeAllCookies(null);
        cookies.flush(); storage.deleteAllData();
        add("R");
    }
}
class Scope extends Probe {
    void check(Bundle state){
        cookies.setCookie(URL,"a=1; Path=/path; Secure",answer("S","x"));
        cookies.setCookie(URL,"b=2; Path=/; Max-Age=3600");
        if(cookies.hasCookies() && "a=1; b=2".equals(cookies.getCookie(URL)) &&
            "b=2".equals(cookies.getCookie(ORIGIN+"/elsewhere")) &&
            "b=2".equals(cookies.getCookie("http://guest.example.invalid/path/")) &&
            cookies.getCookie("https://other.example.invalid/path/page")==null) add("P");
        storage.deleteAllData(); storage.deleteOrigin(ORIGIN);
        if(cookies.hasCookies()) add("W");
        cookies.removeSessionCookies(answer("D","x"));
        if("b=2".equals(cookies.getCookie(URL))) add("K");
        cookies.removeSessionCookies(answer("x","N"));
        cookies.removeAllCookies(answer("C","x"));
        if(!cookies.hasCookies() && cookies.getCookie(URL)==null) add("E");
        cookies.removeAllCookies(answer("x","Z"));
        cookies.flush();
    }
}
class Origins extends Probe {
    public void check(Bundle state){
        storage.getOrigins(new ValueCallback<Map>() {
            public void onReceiveValue(Map origins) {
                if(origins!=null && origins.isEmpty()) add("O");
                cookies.removeAllCookies(answer("x","C"));
            }
        });
        storage.getUsageForOrigin(ORIGIN,new ValueCallback<Long>() {
            public void onReceiveValue(Long n){if(n.longValue()==0L) add("U");}
        });
        storage.getQuotaForOrigin(ORIGIN,new ValueCallback<Long>() {
            public void onReceiveValue(Long n){if(n.longValue()==0L) add("Q");}
        });
        storage.deleteAllData(); add("R");
    }
}
@SuppressWarnings("deprecation")
class Reject extends Probe {
    void check(Bundle state){
        cookies.setCookie("file:///sample","key=ignored",answer("x","F"));
        cookies.setCookie("not a URL","key=ignored",answer("x","U"));
        cookies.setCookie(URL,"key=ignored; Domain=other.example.invalid",answer("x","D"));
        cookies.setCookie(URL,"limit="+new String(new char[4097]).replace((char)0,'x'),answer("x","L"));
        cookies.removeExpiredCookie();
        if(!cookies.hasCookies() && cookies.getCookie("file:///sample")==null) add("E");
        cookies.setCookie(URL,"c=1; Path=/"); cookies.removeSessionCookie();
        if(!cookies.hasCookies()) add("S");
        cookies.setCookie(URL,"c=1; Path=/; Max-Age=3600"); cookies.removeAllCookie();
        if(!cookies.hasCookies()) add("A");
    }
}
class Bounded extends Probe {
    void check(Bundle state){
        String line=new String(new char[3200]).replace((char)0,'z');
        cookies.setCookie(URL,"x="+line);
        cookies.setCookie(URL,"y="+line);
        if(cookies.getCookie(URL)!=null) add("R");
        cookies.setCookie(URL,"z="+line);
        if(cookies.hasCookies() && cookies.getCookie(URL)==null) add("L");
        cookies.removeAllCookies(null);
        cookies.setCookie(URL,"temporary=1; Path=/");
        cookies.setCookie(URL,"temporary=; Path=/; Max-Age=0");
        if(cookies.getCookie(URL)==null && !cookies.hasCookies()) add("E");
    }
}
class Owner extends Probe {
    static CookieManager first;
    void check(Bundle state){
        if(first==null){
            first=cookies; cookies.setCookie(URL,"guest=present; Path=/");
            cookies.flush(); add("ready");
        } else if(first==cookies && "guest=present".equals(cookies.getCookie(URL))){
            add("retained");
        } else add("lost");
    }
}
class Worker extends Probe {
    void check(Bundle state){
        cookies.setCookie(URL,"a=1");
        new Thread(new Runnable(){
            public void run(){
                try{cookies.removeAllCookies(answer("x","x"));}
                catch(IllegalStateException expected){add("I");}
                if(cookies.hasCookies()) add("P");
                cookies.removeAllCookies(null);
                if(!cookies.hasCookies()) add("D");
            }
        }).start();
        add("R");
    }
}
`
let dex
function open(t,name){
  dex ??=compileJava(source,26)
  const {guest,draw}=runtime(dex,name)
  t.after(()=>guest.close())
  return {guest,draw}
}

for(const [name,expected,title] of [
  ['Empty','SEPRAB','reports empty cleanup asynchronously and accepts a null callback'],
  ['Scope','PWKESDNCZ','honors paths, hosts, secure cookies, and session versus persistent removal'],
  ['Origins','ROUQC','reports empty WebStorage through typed, ordered and nested callbacks'],
  ['Reject','ESAFUDL','rejects malformed, oversized and foreign-origin cookie operations'],
  ['Bounded','RLE','bounds combined headers without truncation and honors immediate expiry'],
  ['Worker','RIPD','rejects callbacks without a Looper before mutating the guest jar'],
]) test('Android WebKit '+title,sdkTest,t=>assert.deepEqual(open(t,name).draw(),[expected]))

test('WebKit survives activity recreation and is isolated from other instances of the same package',sdkTest,t=>{
  const owner=open(t,'Owner')
  assert.deepEqual(owner.draw(),['ready'])
  assert.deepEqual(open(t,'Empty').draw(),['SEPRAB'])
  for(const landscape of [false,true,false]){
    assert.equal(owner.guest.configure(metrics(byId.get('galaxy-z-fold8'),true,landscape),false),true)
    assert.deepEqual(owner.draw(),['retained'])
  }
})
