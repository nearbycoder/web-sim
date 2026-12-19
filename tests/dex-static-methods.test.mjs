import assert from 'node:assert/strict'
import test from 'node:test'
import {javaFixture, runtime, sdkTest} from './dex-helpers.mjs'

// javac/D8 can encode the qualifying class as method owner even when a
// superclass provides the code. Compare actual initialization order and
// overload selection against the same source on the desktop JDK.
const names=['Initialization','Overloads','Exceptions','Interfaces','DuringInit']
const checks=`
class Checks {
    static String Initialization() {
        String order=Events.order;
        int first=Leaf.read();
        order+="/"+Events.order+":"+first;
        for(int i=0;i<100;i++) if(Leaf.read()!=first) return "cache";
        order+="/"+Events.order+":"+Leaf.hidden()+":"+Events.order;
        return order+"/"+Base.hidden()+":"+Leaf.own()+":"+Events.order;
    }
    static String Overloads() {
        return ArgsChild.mix(4)+"/"+ArgsChild.mix("abc")+"/"+ArgsChild.mix(0x100000000L,7,8,9L)
            +"/"+ArgsChild.select(2)+"/"+ArgsBase.select(3)+"/"+ArgsChild.local(4);
    }
    static String Exceptions() {
        int caught=0;
        try { ArgsChild.checked(-1); } catch (IllegalArgumentException e) { caught++; }
        try { ArgsChild.checked(-2); } catch (IllegalArgumentException e) { caught++; }
        return caught+"/"+ArgsChild.checked(8);
    }
    static String Interfaces() {
        int selected=ViaInterface.token();
        String before=FaceLog.calls;
        int direct=StaticFace.token();
        String between=FaceLog.calls;
        int second=OtherFace.token();
        return selected+"/"+before+"/"+direct+"/"+between+"/"+second+"/"+FaceLog.calls;
    }
    static String DuringInit() {
        int value=RecursiveBase.x;
        String before=RecursiveLog.calls;
        int other=RecursiveLeaf.marker();
        return value+"/"+before+"/"+other+"/"+RecursiveLog.calls;
    }
}
class Events {
    static String order="";
    static int touch(String stage){ order+=stage; return order.length(); }
}
class Base {
    static int stamp=Events.touch("B");
    public static int read(){ return stamp; }
    static int hidden(){ return 40; }
}
class Middle extends Base {
    static int stamp=Events.touch("M");
    static int hidden(){ return 50+stamp; }
}
class Leaf extends Middle {
    static int stamp=Events.touch("L");
    static int own(){ return 60+stamp; }
}
class ArgsBase {
    public static int mix(int x){ return 1+x; }
    public static long mix(long a,int b,int c,long d){ return a+b+c+d; }
    protected static int select(int x){ return 100+x; }
    static int local(int x){ return 200+x; }
    static int checked(int x){ if(x<0) throw new IllegalArgumentException(); return x+10; }
}
class ArgsMiddle extends ArgsBase {
    public static int mix(String s){ return s.length(); }
    protected static int select(int x){ return 1000+x; }
}
class ArgsChild extends ArgsMiddle {}
class FaceLog {
    static String calls="";
    static int record(String s){ calls+=s; return calls.length(); }
}
interface StaticFace {
    int ID=FaceLog.record("A");
    static int token(){ return ID+10; }
}
interface OtherFace extends StaticFace {
    int ID=FaceLog.record("B");
    static int token(){ return ID+20; }
}
class FaceBase {
    public static int token(){ return 99; }
}
class ViaInterface extends FaceBase implements OtherFace {}
class RecursiveLog {
    static String calls="";
    static int record(String s){ calls+=s; return calls.length(); }
}
class RecursiveBase {
    static int x=RecursiveLeaf.helper();
    static int helper(){ return RecursiveLog.record("P"); }
}
class RecursiveLeaf extends RecursiveBase {
    static int value=RecursiveLog.record("C");
    static int marker(){ return value; }
}
`
const android=`
abstract class ParentActivity extends Activity {
    static String shared(String x){ return "from "+x; }
}
class ChildActivity extends ParentActivity {
    public void onCreate(Bundle saved){
        super.onCreate(saved);
        TextView text=new TextView(this);
        text.setText(shared("parent"));
        setContentView(text);
    }
}
`
let fixture
function open(t,activity) {
  fixture??=javaFixture({imports:'',checks,names,android,minApi:31})
  const app=runtime(fixture.dex,activity)
  t.after(()=>app.guest.close())
  return app.draw()
}
for(const [i,name] of names.entries()) {
  test('DEX inherited static methods match Java for '+name,sdkTest,t=>{
    assert.deepEqual(open(t,'Check'+name),[fixture.expected[i]])
  })
}
test('D8 unqualified superclass helper calls work inside an Activity subclass',sdkTest,t=>{
  assert.deepEqual(open(t,'ChildActivity'),['from parent'])
})
