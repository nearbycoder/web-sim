import assert from 'node:assert/strict'
import {test} from 'node:test'
import {compileJava,javaFixture,runtime,sdkTest} from './dex-helpers.mjs'

const cases = {
  Shifts:`
    long hash=1;
    for (long v: new long[]{0,1,-1,2147483648L,-2147483649L,Long.MIN_VALUE,Long.MAX_VALUE}) {
      BigInteger original = BigInteger.valueOf(v);
      for(int amount:new int[]{-65,-33,-32,-1,0,1,31,32,33,63,64,129,256}) {
        BigInteger moved=original.shiftLeft(amount);
        hash = hash*31 + moved.longValue();
        hash = hash*31 + moved.bitLength();
        hash = hash*31 + moved.signum() + moved.shiftRight(amount).compareTo(original);
      }
    }
    return Long.toString(hash);`,
  Bitwise:`
    BigInteger a=BigInteger.valueOf(Long.MIN_VALUE).shiftLeft(81).or(BigInteger.TEN);
    BigInteger b=BigInteger.ONE.shiftLeft(143).xor(a);
    BigInteger c=b.and(BigInteger.valueOf(-7));
    String result="";
    for(BigInteger x:new BigInteger[]{a,b,c,BigInteger.ZERO,BigInteger.valueOf(-1),BigInteger.valueOf(2147483648L)}) {
      result += x.intValue()+"/"+x.longValue()+"/"+x.bitLength()+"/"+x.compareTo(c)+"/"+x.equals(a);
      for(int i:new int[]{0,1,2,31,32,63,127,143,144,500}) result+=x.testBit(i)?"Y":"N";
    }
    return result;`,
  Comparisons:`
    BigInteger a=BigInteger.ONE.shiftLeft(192).or(BigInteger.TEN);
    BigInteger b=BigInteger.ONE.shiftLeft(192).or(BigInteger.valueOf(5));
    BigInteger c=BigInteger.valueOf(-1).shiftLeft(257);
    return a.compareTo(b)+"/"+c.compareTo(b)+"/"+a.shiftLeft(Integer.MIN_VALUE).signum()
        +"/"+c.shiftRight(9999).equals(BigInteger.valueOf(-1))+"/"+a.or(c).shiftRight(192).longValue();`,
  Exceptions:`
    int count=0;
    try { BigInteger.ONE.testBit(-1); } catch (ArithmeticException expected) { count++; }
    try { BigInteger.TEN.or(null); } catch (NullPointerException expected) { count++; }
    try { BigInteger.ZERO.compareTo(null); } catch (NullPointerException expected) { count++; }
    return Integer.toString(count);`,
}
const names = Object.keys(cases)
let fixture
for(let i=0;i<names.length;i++)test('BigInteger '+names[i]+' agrees with the JDK',sdkTest,t=>{
  fixture??=javaFixture({
    imports:'import java.math.BigInteger;', names, minApi:33,
    checks:'class Checks {'+names.map(name=>'static String '+name+'(){'+cases[name]+'}').join('\n')+'}',
  })
  const {guest,draw}=runtime(fixture.dex,'Check'+names[i])
  t.after(()=>guest.close())
  assert.deepEqual(draw(),[fixture.expected[i]])
})

test('BigInteger backing survives compaction and large shifts fail within the guest budget',sdkTest,t=>{
  const dex=compileJava(`
    import android.app.Activity;
    import android.os.Bundle;
    import android.widget.Button;
    import java.math.BigInteger;
    class Probe extends Activity {
      BigInteger kept = BigInteger.ONE.shiftLeft(96).or(BigInteger.TEN);
      public void onCreate(Bundle b) {
        Button action = new Button(this);
        action.setText("next");
        action.setOnClickListener(v->{
          for(int i=0;i<300;i++) BigInteger.valueOf(i+33).shiftLeft(64);
          action.setText(kept.shiftRight(96).intValue()+"/"+kept.intValue()+"/"+(BigInteger.valueOf(1)==BigInteger.ONE));
        });
        setContentView(action);
      }
    }
    class TooLarge extends Activity {
      public void onCreate(Bundle b) { BigInteger.ONE.shiftLeft(Integer.MAX_VALUE); }
    }`,33)
  const {guest,draw,click}=runtime(dex)
  t.after(()=>guest.close())
  draw()
  for(let i=0;i<6;i++)assert.deepEqual(click(),['1/10/TRUE'])
  assert.throws(()=>runtime(dex,'TooLarge'),/BigInteger exceeds the word limit/)
})
