import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

test('Class.asSubclass checks the guest hierarchy without initialization and returns the original Class',sdkTest,t=>{
  const dex=compileJava(`
    import android.os.Bundle;
    import android.app.Activity;
    import android.widget.TextView;
    interface Marker {}
    class Base implements Marker {}
    class Child extends Base { static { Probe.loaded=true; } }
    class Probe extends Activity {
      static boolean loaded;
      // Ensure D8 includes the int descriptor for the int.class checks.
      static int declaredPrimitive;
      public void onCreate(Bundle state){
        super.onCreate(state);
        String ok="";
        Class<?> c=Child.class;
        if(c.asSubclass(Base.class)==c && c.asSubclass(Marker.class)==c && c.asSubclass(Child.class)==c &&
           !loaded && Base.class.isAssignableFrom(c)) ok+="G";
        if(TextView.class.asSubclass(android.view.View.class)==TextView.class) ok+="S";
        if(Child[].class.asSubclass(Base[].class)==Child[].class && int[].class.asSubclass(Object.class)==int[].class) ok+="A";
        if(int.class.asSubclass(int.class)==int.class) ok+="P";
        try { c.asSubclass(String.class); } catch(ClassCastException expected){ok+="X";}
        try { Base.class.asSubclass(Child.class); } catch(ClassCastException expected){ok+="D";}
        try { int.class.asSubclass(Object.class); } catch(ClassCastException expected){ok+="I";}
        try { c.asSubclass(null); } catch(NullPointerException expected){ok+="N";}
        try { c.isAssignableFrom(null); } catch(NullPointerException expected){ok+="Z";}
        TextView label=new TextView(this); label.setText(ok); setContentView(label);
      }
    }
  `)
  const {guest,draw}=runtime(dex)
  t.after(()=>guest.close())
  assert.deepEqual(draw(),['GSAPXDINZ'])
})
