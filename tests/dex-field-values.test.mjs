import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, javaFixture, runtime, sdkTest } from './dex-helpers.mjs'

// Compare all eight primitive accessors, including the rejected
// conversions, directly with the installed JDK. Values are deliberately
// distinct from the default value of each field.
const kinds = [
  ['boolean','Boolean','Boolean','true'], ['byte','Byte','Byte','(byte)-9'],
  ['char','Char','Character',"'Ω'"], ['short','Short','Short','(short)-129'],
  ['int','Int','Integer','-80001'], ['long','Long','Long','-5000000033L'],
  ['float','Float','Float','-2.5f'], ['double','Double','Double','1.125d'],
]
const declare = kinds.map(([type,name])=>'public '+type+' f'+name+';').join('\n')
const set = kinds.map(([,name,,value])=>'data.f'+name+'='+value+';').join('\n')
const boxed = kinds.map(([type,name,wrapper])=>`{
    Object v=Data.class.getField("f${name}").get(data);
    if (!(v instanceof ${wrapper}) || ((${wrapper})v).${type}Value()!=data.f${name}) return "bad ${name}";
}`).join('\n')
function conversions(mode) {
  return kinds.map(([type,name,,value])=>`{
    Field f=Data.class.getField("f${name}");
    ${kinds.map(([other,target,wrapper,input])=>{
      const read=mode==='read'
      const op=read ? 'f.get'+target+'(data)' :
        mode==='write' ? 'f.set'+target+'(data,'+input+')' :
        'f.set(data,'+wrapper+'.valueOf('+input+'))'
      const result=read?'v':'data.f'+name
      const expected=(type==='boolean')!==(other==='boolean')?'false':
        result+'==('+(read?other:type)+')('+(read?value:input)+')'
      return `try {
        ${read?other+' v=':''}${op};
        log.append(${expected} ? 'y' : '!');
      } catch (IllegalArgumentException rejected) { log.append('-'); }`
    }).join('\n')}
  }`).join('\n')
}
const matrix = ['read','write','writeBox'].map(mode=>`
  static String ${mode}() throws Exception {
    Data data=new Data(); ${mode==='read'?set:''}
    StringBuilder log=new StringBuilder();
    ${conversions(mode)}
    return log.toString();
  }`).join('\n')
const checks = `
class Data {
  ${declare}
  private int label = 17;
  protected int inherited=12;
  int shared=9;
  int readLabel() throws Exception {
    return (Integer)Data.class.getDeclaredField("label").get(this);
  }
  public Number ref;
  public final int constant=6;
  public static long global=5000000003L;
  public static double real=-0.5;
}
class Checks {
  ${matrix}
  static String box() throws Exception {
    Data data=new Data();
    ${set}
    ${boxed}
    return "all boxed";
  }
  static String references() throws Exception {
    Field f=Data.class.getField("ref");
    Data d=new Data();
    Number number=Integer.valueOf(123);
    f.set(d,number);
    if(f.get(d)!=number) return "identity";
    int caught=0;
    try { f.set(d,"wrong"); } catch(IllegalArgumentException ok){caught++;}
    try { f.setInt(d,2); } catch(IllegalArgumentException ok){caught++;}
    try { f.getInt(d); } catch(IllegalArgumentException ok){caught++;}
    try { f.get(new Object()); } catch(IllegalArgumentException ok){caught++;}
    try { f.get(null); } catch(NullPointerException ok){caught++;}
    if(f.get(d)!=number) return "failed write changed field";
    f.set(d,null);
    return (f.get(d)==null)+"-"+caught;
  }
  static String permission() throws Exception {
    Data d=new Data();
    Field label=Data.class.getDeclaredField("label");
    if ((Integer)Data.class.getDeclaredField("shared").get(d)!=9 ||
        Data.class.getDeclaredField("inherited").getInt(d)!=12 || d.readLabel()!=17)
      return "permitted access";
    int caught=0;
    try { label.get(d); } catch(IllegalAccessException ok){caught++;}
    label.setAccessible(true);
    int old=(Integer)label.get(d);
    label.set(d,Byte.valueOf((byte)7));
    int value=label.getInt(d);
    label.setAccessible(false);
    try { label.setInt(d,3); } catch(IllegalAccessException ok){caught++;}
    try { Data.class.getField("constant").setInt(d,3); } catch(IllegalAccessException ok){caught++;}
    try { Data.class.getField("fInt").set(d,null); } catch(IllegalArgumentException ok){caught++;}
    return old+"-"+value+"-"+caught;
  }
  static String globals() throws Exception {
    Field field=Data.class.getField("global");
    if (field.getLong(null)!=5000000003L) return "initializer";
    field.setLong(new Object(),-8000000004L);
    if ((Long)field.get(null)!=Data.global) return "wide";
    Field real=Data.class.getField("real");
    real.set(null,Float.valueOf(-1.125f));
    if(real.getDouble("ignored")!=-1.125) return "widen";
    real.setDouble(null,Double.longBitsToDouble(0x8000000000000000L));
    if(Double.doubleToRawLongBits((Double)real.get(null))!=Long.MIN_VALUE) return "signed zero";
    return "statics";
  }
  static String trace() {
    StackTraceElement e=new StackTraceElement("pkg.Child","work","Child.kt",46);
    StackTraceElement same=new StackTraceElement("pkg.Child","work","Child.kt",46);
    if(!e.equals(same)||e.hashCode()!=same.hashCode()||e.equals(null)||e.equals("wrong")) return "equality";
    if(!"pkg.Child".equals(e.getClassName())||!"work".equals(e.getMethodName())||
        !"Child.kt".equals(e.getFileName())||46!=e.getLineNumber()||e.isNativeMethod()) return "values";
    StackTraceElement nativeCall=new StackTraceElement("C","f",null,-2);
    if(!nativeCall.isNativeMethod()||nativeCall.getFileName()!=null) return "native";
    int caught=0;
    try { new StackTraceElement(null,"f",null,-1); } catch(NullPointerException ok){caught++;}
    try { new StackTraceElement("C",null,null,-1); } catch(NullPointerException ok){caught++;}
    return e.toString()+"|"+nativeCall+"|"+new StackTraceElement("C","f",null,-1)+"|"+
        String.valueOf(new StackTraceElement("C","f","S",-1))+"|"+caught;
  }
}
`
const names=['box','read','write','writeBox','references','permission','globals','trace']
let fixture
for(const [index,name] of names.entries()) {
  test('guest Java reflection matches JDK for '+name,sdkTest,t=>{
    fixture ??= javaFixture({imports:'import java.lang.reflect.Field;',checks,names})
    const {draw,guest}=runtime(fixture.dex,'Check'+name)
    t.after(guest.close)
    const expected=fixture.expected[index]
    assert.ok(!expected.includes('!'),expected)
    assert.deepEqual(draw(),[expected])
  })
}
test('portable code can catch the absent Android module API while unrelated SDK reflection stays closed',sdkTest,t=>{
  const program=compileJava(`
    import android.app.Activity;
    import android.os.Bundle;
    import android.widget.TextView;
    class Probe extends Activity {
      public void onCreate(Bundle b){
        TextView title=new TextView(this);
        try { Class.class.getDeclaredMethod("getModule"); }
        catch(NoSuchMethodException expected) { title.setText("no JPMS"); }
        setContentView(title);
      }
    }
    class Closed extends Activity {
      public void onCreate(Bundle b){
        try { String.class.getMethod("length"); }
        catch(NoSuchMethodException e) {}
      }
    }
  `)
  const {draw,guest}=runtime(program)
  t.after(guest.close)
  assert.deepEqual(draw(),['no JPMS'])
  assert.throws(()=>runtime(program,'Closed'),/Unsupported Android reflective method java.lang.String.length/)
})
