import assert from 'node:assert/strict'
import test from 'node:test'
import {compileJava, runtime, sdkTest} from './dex-helpers.mjs'

// Reference the same method names in different classes, so the test grows
// the canonical method table without running into the string limits. Load
// one more class per event using the original D8 declaration tables.
test('multidex calls retain canonical IDs above 65535 and reject an exhausted table',sdkTest,t=>{
  const methods=Array.from({length:8192},(_,i)=>`void m${i}();`).join('\n')
  const group=first=>Array.from({length:5},(_,i)=>`interface Block${first+i} {${methods}}`).join('\n')
  const first=compileJava(`
    import android.app.Activity;
    import android.os.Bundle;
    import android.widget.Button;
    import java.lang.reflect.Method;
    ${group(0)}
    class Probe extends Activity {
      int count;
      Button result;
      public void onCreate(Bundle saved) {
        super.onCreate(saved);
        result=new Button(this);
        result.setAllCaps(false);
        result.setText("ready");
        result.setOnClickListener(view -> load());
        setContentView(result);
      }
      void load() {
        try {
          Class.forName("Block"+count);
          count++;
          if (count<8) { result.setText("loaded "+count); return; }
          result.setText(High.run());
        } catch (ReflectiveOperationException e) { result.setText("lookup failed"); }
      }
    }
    interface ViewName { String title(); }
    class Parent {
      static String caption="high";
      static int twice(int x) { return x*2; }
      public String title(){ return "parent"; }
    }
    class High extends Parent implements ViewName {
      int number=4;
      String title=caption;
      public String title(){ return title.substring(0,4)+number; }
      static String run() throws ReflectiveOperationException {
        High h=new High();
        ViewName view=h;
        Parent base=h;
        Method method=High.class.getDeclaredMethod("title");
        String text="";
        for (int i=0;i<3;i++) {
          text+=view.title()+"/"+base.title()+"/"+method.invoke(h)+"/"+High.twice(h.number)+";";
          h.number++;
        }
        return text;
      }
    }
  `,26)
  const second=compileJava(group(5),26)
  const app=runtime([first,second])
  t.after(()=>app.guest.destroy())
  assert.deepEqual(app.draw(),['ready'])
  for(let i=1;i<8;i++) assert.deepEqual(app.click(),['loaded '+i])
  const expected=['high4/high4/high4/8;high5/high5/high5/10;high6/high6/high6/12;']
  assert.deepEqual(app.click(),expected)
  assert.deepEqual(app.click(),expected)
  assert.throws(()=>app.click(),/Active DEX member limit exceeded \(81920\)/)
})
