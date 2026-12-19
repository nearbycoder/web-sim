import assert from 'node:assert/strict'
import test from 'node:test'
import {javaFixture,phone,runtime,sdkTest} from './dex-helpers.mjs'

// Use the stable common subset of Java's text boundary behavior. The SDK
// fixture additionally exercises guest callbacks, exception unwinding and GC.
const imports = `
import java.text.BreakIterator;
import java.text.CharacterIterator;
import java.text.StringCharacterIterator;
import java.util.Locale;
`
const names = ['Characters','Words','Lines','Sentences','Movement','Empty','Ranges','Clones','Strings','Equality','Errors']
const checks = String.raw`
class Checks {
    static String positions(BreakIterator it) {
        String s = ""+it.first();
        for (int i=it.next(); i!=BreakIterator.DONE; i=it.next()) s+=","+i;
        s+="/"+it.last();
        for (int i=it.previous(); i!=BreakIterator.DONE; i=it.previous()) s+=","+i;
        return s;
    }
    static String Characters() {
        BreakIterator b=BreakIterator.getCharacterInstance(Locale.US);
        b.setText("a\u0301🎨\r\n漢");
        return positions(b);
    }
    static String Words() {
        BreakIterator b=BreakIterator.getWordInstance(Locale.ENGLISH);
        b.setText("Small words, 42.");
        return positions(b);
    }
    static String Lines() {
        BreakIterator b=BreakIterator.getLineInstance(Locale.US);
        b.setText("a b  c\r\nd-e x\u00a0y");
        return positions(b);
    }
    static String Sentences() {
        BreakIterator b=BreakIterator.getSentenceInstance(Locale.US);
        b.setText("One. Two? Three!");
        return positions(b);
    }
    static String Movement() {
        BreakIterator b=BreakIterator.getWordInstance();
        b.setText("one two three");
        return b.first()+"/"+b.next(0)+"/"+b.next(3)+"/"+b.previous()+"/"+b.next(-2)+"/"+b.current()+
            "/"+b.following(2)+"/"+b.preceding(7)+"/"+b.isBoundary(3)+"/"+b.current()+
            "/"+b.isBoundary(5)+"/"+b.current()+"/"+b.last()+"/"+b.next()+"/"+b.current();
    }
    static String Empty() {
        BreakIterator b=BreakIterator.getLineInstance();
        b.setText("");
        String s=positions(b)+"/"+b.isBoundary(0)+"/"+b.following(0)+"/"+b.preceding(0);
        StringCharacterIterator c = new StringCharacterIterator("x",1,1,1);
        return s+"/"+(int)c.current()+"/"+(int)c.first()+"/"+(int)c.last()+"/"+(int)c.previous()+"/"+c.getIndex();
    }
    static String Ranges() {
        BreakIterator b=BreakIterator.getWordInstance(Locale.US);
        b.setText(new StringCharacterIterator("_one two!",1,8,3));
        CharacterIterator c=b.getText();
        String s=c.getBeginIndex()+"/"+c.getEndIndex()+"/"+(int)c.first()+"/"+(int)c.last();
        return s+"/"+positions(b)+"/"+b.following(3)+"/"+b.preceding(8);
    }
    static String Clones() {
        BreakIterator b=BreakIterator.getWordInstance();
        b.setText("abc def");
        b.next();
        BreakIterator copy=(BreakIterator)b.clone();
        int at=copy.current();
        b.setText("replaced");
        return (b!=copy)+"/"+at+"/"+copy.current()+"/"+copy.next()+"/"+copy.last()+"/"+b.first()+"/"+b.next();
    }
    static String Strings() {
        StringCharacterIterator it=new StringCharacterIterator("_Az!",1,3,2);
        String s=it.getBeginIndex()+"/"+it.getEndIndex()+"/"+it.getIndex()+"/"+(int)it.current()+
            "/"+(int)it.first()+"/"+(int)it.previous()+"/"+(int)it.next()+"/"+(int)it.next()+
            "/"+it.getIndex()+"/"+(int)it.setIndex(3)+"/"+(int)it.previous()+"/"+(int)it.last();
        it.setText("ab");
        StringCharacterIterator another=new StringCharacterIterator("xy",1);
        return s+"/"+it.getIndex()+"/"+(int)it.current()+"/"+(int)another.current();
    }
    static String Equality() {
        StringCharacterIterator a=new StringCharacterIterator("_Az!",1,3,2);
        StringCharacterIterator b=(StringCharacterIterator)a.clone();
        String result=(a!=b)+"/"+a.equals(b)+"/"+(a.hashCode()==b.hashCode())+"/"+a.equals(null)+"/"+a.equals("other");
        b.previous();
        return result+"/"+a.equals(b)+"/"+(int)a.current()+"/"+(int)b.current()+
            "/"+a.equals(new StringCharacterIterator("_Az!",1,3,2))+"/"+a.equals(new StringCharacterIterator("_Az?",1,3,2));
    }
    static String Errors() {
        BreakIterator b=BreakIterator.getCharacterInstance();
        b.setText("ab");
        int caught=0;
        try { b.following(-1); } catch (IllegalArgumentException expected) { caught++; }
        try { b.preceding(3); } catch (IllegalArgumentException expected) { caught++; }
        try { b.isBoundary(3); } catch (IllegalArgumentException expected) { caught++; }
        try { b.setText((String)null); } catch (NullPointerException expected) { caught++; }
        try { new StringCharacterIterator("a",2); } catch (IllegalArgumentException expected) { caught++; }
        try { new StringCharacterIterator("a",0,2,0); } catch (IllegalArgumentException expected) { caught++; }
        try { new StringCharacterIterator("abc").setIndex(-1); } catch (IllegalArgumentException expected) { caught++; }
        return "caught="+caught;
    }
}
`
const android = String.raw`
class CustomText implements CharacterIterator {
    final String value;
    final int begin;
    int pos, reads, failAt=-1;
    boolean nested;
    CustomText(String value,int start) { this.value=value; begin=pos=start; }
    public int getBeginIndex(){ return begin; }
    public int getEndIndex(){ return begin+value.length(); }
    public int getIndex(){ return pos; }
    public char current(){ return pos==getEndIndex()?DONE:value.charAt(pos-begin); }
    public char setIndex(int i){
        if (i<begin || i>getEndIndex()) throw new IllegalArgumentException();
        if (i==failAt) throw new IllegalStateException();
        if (nested && i==begin) {
            BreakIterator inner=BreakIterator.getCharacterInstance();
            inner.setText(new CustomText("ab",5));
            if (inner.first()!=5 || inner.next()!=6 || inner.last()!=7) throw new IllegalArgumentException();
        }
        reads++;
        pos=i;
        return current();
    }
    public char first(){ return setIndex(begin); }
    public char last(){ return setIndex(getEndIndex()==begin?begin:getEndIndex()-1); }
    public char next(){ return pos==getEndIndex()?DONE:setIndex(pos+1); }
    public char previous(){ return pos==begin?DONE:setIndex(pos-1); }
    public Object clone(){ CustomText copy=new CustomText(value,begin); copy.pos=pos; return copy; }
}
abstract class GuestText extends Activity {
    abstract String run();
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        TextView t=new TextView(this);
        t.setText(run());
        setContentView(t);
    }
}
class Callback extends GuestText {
    String run() {
        CustomText text=new CustomText("a\u0301🎨z",3);
        text.nested=true;
        BreakIterator b=BreakIterator.getCharacterInstance();
        b.setText(text);
        if (text.reads<5 || text.getIndex()!=3 || !"3,5,7,8/8,7,5,3".equals(Checks.positions(b)) ||
            !b.isBoundary(3) || b.isBoundary(4) || b.current()!=5) return "nested";
        CharacterIterator c=b.getText();
        if (c.getBeginIndex()!=3 || c.getEndIndex()!=8 || c.getIndex()!=5 ||
            c.first()!='a' || c.last()!='z' || c.next()!=CharacterIterator.DONE) return "snapshot";
        BreakIterator copy=BreakIterator.getCharacterInstance();
        copy.setText(b.getText());
        if (!Checks.positions(b).equals(Checks.positions(copy))) return "copy";
        b.setText(new CustomText("",4));
        if (b.first()!=4 || b.last()!=4 || b.next()!=BreakIterator.DONE || !b.isBoundary(4)) return "empty";
        return "ok";
    }
}
class FailedRead extends GuestText {
    String run() {
        BreakIterator b=BreakIterator.getWordInstance();
        b.setText("aa bb");
        if (b.next()!=2) return "initial";
        CustomText text=new CustomText("copy",5);
        text.failAt=7;
        try { b.setText(text); return "failure not delivered"; } catch (IllegalStateException expected) {}
        if (b.current()!=2 || b.last()!=5 || b.first()!=0) return "replaced";
        text.failAt=-1;
        b.setText(text);
        if (b.current()!=5 || b.next()!=9 || b.next()!=BreakIterator.DONE) return "retry";
        try { b.setText((CharacterIterator)null); return "null"; } catch (NullPointerException expected) {}
        try { b.following(4); return "before"; } catch (IllegalArgumentException expected) {}
        try { b.preceding(10); return "after"; } catch (IllegalArgumentException expected) {}
        return "ok";
    }
}
class RetainedBreak extends GuestText {
    static BreakIterator it,copy;
    static CharacterIterator chars;
    String run() {
        if (it==null) {
            it=BreakIterator.getCharacterInstance();
            it.setText(new CustomText("🇺🇸e\u0301👨‍👦",6));
            copy=(BreakIterator)it.clone();
            chars=copy.getText();
        }
        Object[] pressure=new Object[560];
        for(int i=0;i<pressure.length;i++) pressure[i]=new Object();
        if (pressure[0]==pressure[559] || !"6,10,12,17/17,12,10,6".equals(Checks.positions(it)) ||
            copy.first()!=6 || copy.next(2)!=12 || copy.next(-1)!=10 ||
            chars.getBeginIndex()!=6 || chars.getEndIndex()!=17 || chars.setIndex(10)!='e') return "stale";
        return "ok";
    }
}
`
let fixture
function open(t,name) {
  fixture??=javaFixture({imports,names,checks,android,minApi:31})
  const app=runtime(fixture.dex,name)
  t.after(()=>app.guest.close())
  return app
}
for(const [i,name] of names.entries()) {
  test('Java text iterators match desktop Java for '+name,sdkTest,t=>{
    const app=open(t,'Check'+name)
    assert.deepEqual(app.draw(),[fixture.expected[i]])
  })
}
test('BreakIterator reads guest CharacterIterator ranges and nested callbacks with absolute offsets',sdkTest,t=>{
  assert.deepEqual(open(t,'Callback').draw(),['ok'])
})
test('A throwing CharacterIterator preserves prior text and allows retry',sdkTest,t=>{
  assert.deepEqual(open(t,'FailedRead').draw(),['ok'])
})
test('Break and character iterators retain boundaries, clones and Unicode across Android GC',sdkTest,t=>{
  const {guest,draw}=open(t,'RetainedBreak')
  for(let i=0;i<6;i++){
    guest.configure(phone,i%2===0)
    assert.deepEqual(draw(),['ok'])
  }
})
