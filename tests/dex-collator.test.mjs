import assert from 'node:assert/strict'
import test from 'node:test'
import {compileJava, javaFixture, runtime, sdkTest} from './dex-helpers.mjs'

const names=['strengths','order','independent','errors']
const checks=`
class Checks {
    static String strengths(){
        Collator c=Collator.getInstance(Locale.ENGLISH);
        String s="";
        for(int i=0;i<=2;i++){
            c.setStrength(i);
            s+=c.getStrength()+":"+c.compare("cafe","café")+":"+c.compare("cafe","CAFE")+":"
              +c.compare("z","Apple")+":"+c.equals("café","cafe\\u0301")+"/"+c.equals("a","A")+";";
        }
        return s;
    }
    static String order(){
        Collator c=Collator.getInstance(new Locale("en","US"));
        Comparator<Object> cmp=c;
        String[] parts={"Zoo","éclair","Apple","apple","bear","Æther"};
        Arrays.sort(parts,cmp);
        String result="";
        for(String value:parts)result+=value+"/";
        return result+cmp.compare("book","bowl")+"/"+cmp.compare("bat","bar");
    }
    static String independent(){
        Collator first=Collator.getInstance(Locale.US);
        Collator other=(Collator)first.clone();
        Collator fresh=Collator.getInstance();
        first.setStrength(Collator.PRIMARY);
        return first.getStrength()+"/"+other.getStrength()+"/"+fresh.getStrength()+"/"
            +first.equals("z","Z")+"/"+other.equals("z","Z")+"/"+fresh.equals("z","Z");
    }
    static String errors(){
        Collator c=Collator.getInstance(Locale.ENGLISH);
        String result="";
        try {Collator.getInstance(null);}catch(NullPointerException e){result+="locale";}
        try {c.compare(null,"a");}catch(NullPointerException e){result+="/null";}
        try {c.compare(Integer.valueOf(1),"a");}catch(ClassCastException e){result+="/type";}
        try {c.setStrength(-1);}catch(IllegalArgumentException e){result+="/strength";}
        return result+"/"+c.getStrength();
    }
}`
let fixture
for(const [index,name] of names.entries())test('English collation agrees with the JDK for '+name,sdkTest,t=>{
  fixture??=javaFixture({imports:'import java.text.Collator; import java.util.*;',checks,names,minApi:26})
  const app=runtime(fixture.dex,'Check'+name)
  t.after(()=>app.guest.destroy())
  assert.deepEqual(app.draw(),[fixture.expected[index]])
})
test('Collation rejects unsupported locales, modes and oversize comparisons',sdkTest,()=>{
  const rejected=[
    ['Language','Collator.getInstance(new Locale("fr","FR"))',/Unsupported Java collation locale/],
    ['Region','Collator.getInstance(Locale.forLanguageTag("en-AU"))',/Unsupported Java collation locale/],
    ['Mode','Collator.getInstance().setStrength(Collator.IDENTICAL)',/Unsupported Java Collator strength/],
    ['Decomposition','Collator.getInstance().setDecomposition(Collator.FULL_DECOMPOSITION)',/Unsupported Android method/],
    ['Length','Collator.getInstance().compare(new String(new byte[66000]),"short")',/Java collation length limit/],
  ]
  const dex=compileJava(`
    import android.app.Activity;
    import android.os.Bundle;
    import java.text.Collator;
    import java.util.Locale;
    ${rejected.map(([name,expression])=>`
      class Reject${name} extends Activity {
        public void onCreate(Bundle b){ super.onCreate(b); ${expression}; }
      }
    `).join('\n')}
  `)
  for(const [name,,expected] of rejected)assert.throws(()=>runtime(dex,'Reject'+name),expected,name)
})
