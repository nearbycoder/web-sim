import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, javaFixture, runtime, sdkTest } from './dex-helpers.mjs'

const names = ['finite','limits','ties','rounding','exact','errors','valueOf','shifts','compare','compact','negativeScales','wideInteger',
  'readNumbers','invalidNumbers','product','longValues','binaryValues','binaryBounds','binaryTies']
const checks = `
class Checks {
    static String finite() {
        double[] samples={0.,-0.,1.,1.1,-1.4,12.25,0.001,0.0001,9999999,1e7,
          9007199254740991.0,9007199254740992.0,1.2345678901234567,0.1+0.2,1e23};
        StringBuilder out=new StringBuilder();
        for(double d:samples)out.append(String.valueOf(d)).append('/');
        return out.append(String.valueOf(0.3f)).toString();
    }
    static String limits() {
        return String.valueOf(Double.MIN_VALUE)+"/"+String.valueOf(Double.MIN_NORMAL)+"/"+
          String.valueOf(Double.MAX_VALUE)+"/"+String.valueOf(-Double.MAX_VALUE)+"/"+
          String.valueOf(Double.NaN)+"/"+String.valueOf(Double.POSITIVE_INFINITY)+"/"+
          String.valueOf(Double.NEGATIVE_INFINITY);
    }
    static String ties() {
        StringBuilder out=new StringBuilder();
        for(double x:new double[]{1.25,1.75,-1.25,-1.75,9.99,0.05,-0.00001}) {
            BigDecimal v=new BigDecimal(x);
            out.append(v.setScale(1,RoundingMode.HALF_EVEN).toPlainString()).append('/');
            out.append(v.setScale(1,RoundingMode.HALF_DOWN).toPlainString()).append('/');
            out.append(v.setScale(1,RoundingMode.HALF_UP).toPlainString()).append('/');
        }
        return out.toString();
    }
    static String rounding() {
        StringBuilder out=new StringBuilder();
        for(double x:new double[]{1.98,-2.05,0.03,-0.03}) {
            BigDecimal v=new BigDecimal(x);
            out.append(v.setScale(0,RoundingMode.DOWN).toPlainString()).append('/');
            out.append(v.setScale(0,RoundingMode.UP).toPlainString()).append('/');
            out.append(v.setScale(0,RoundingMode.CEILING).toPlainString()).append('/');
            out.append(v.setScale(0,RoundingMode.FLOOR).toPlainString()).append('/');
        }
        return out.toString();
    }
    static String exact() {
        return new BigDecimal(0.1).toPlainString()+"/"+
          new BigDecimal(-0.).setScale(3,RoundingMode.UNNECESSARY).toPlainString()+"/"+
          new BigDecimal(Integer.MIN_VALUE).setScale(1,RoundingMode.DOWN).toPlainString()+"/"+
          new BigDecimal(1e100).toPlainString()+"/"+new BigDecimal(Double.MIN_VALUE).scale();
    }
    static String errors() {
        String out="";
        try { new BigDecimal(Double.NaN); } catch(NumberFormatException e) {out+="nan";}
        try { new BigDecimal(Double.POSITIVE_INFINITY); } catch(NumberFormatException e) {out+="/inf";}
        try { BigDecimal.valueOf(Double.NEGATIVE_INFINITY); } catch(NumberFormatException e) {out+="/negative";}
        try { BigDecimal.valueOf(Double.NaN); } catch(NumberFormatException e) {out+="/nan";}
        try { new BigDecimal(1.5).setScale(0,RoundingMode.UNNECESSARY); } catch(ArithmeticException e) {out+="/round";}
        try { new BigDecimal(1).setScale(0,null); } catch(NullPointerException e) {out+="/null";}
        try { new BigDecimal(1).compareTo(null); } catch(NullPointerException e) {out+="/compare";}
        return out;
    }
    static String valueOf() {
        StringBuilder out=new StringBuilder();
        for (double d:new double[]{0.,-0.,1.,0.1,1.1,1000.,-0.0001,1e-3,1e7,1e23,-7.125e17,Double.MIN_VALUE,Double.MAX_VALUE}) {
            BigDecimal v=BigDecimal.valueOf(d);
            out.append(v.scale()).append(':').append(v.toPlainString()).append('/');
        }
        return out.toString();
    }
    static String shifts() {
        StringBuilder out=new StringBuilder();
        for (double d:new double[]{0.,1.25,1230.,-4567.,1e8,1.2345e-8}) {
            BigDecimal v=BigDecimal.valueOf(d);
            BigDecimal trim=v.stripTrailingZeros();
            out.append(trim.toPlainString()).append(':').append(trim.scale()).append('/');
            out.append(v.movePointLeft(3).toPlainString()).append(':').append(v.movePointLeft(-3).toPlainString()).append('/');
            out.append(v.movePointRight(2).toPlainString()).append(':').append(trim.movePointLeft(0).scale()).append('/');
        }
        return out.toString();
    }
    static String compare() {
        StringBuilder out=new StringBuilder();
        for (double d:new double[]{0.,-0.,-101.,-99.9,-100.,-0.1,0.01,99.999,100.,100.1,101.,1e23,1e-23}) {
            BigDecimal v=BigDecimal.valueOf(d);
            out.append(v.signum()).append(':').append(v.compareTo(new BigDecimal(-100))).append(':');
            out.append(v.abs().compareTo(new BigDecimal(100))).append(':').append(v.compareTo(v.stripTrailingZeros())).append('/');
        }
        return out.toString();
    }
    static String compact() {
        StringBuilder out=new StringBuilder();
        for (double d:new double[]{1000.,1050.,1234.,999949.,999950.,-999950.}) {
            BigDecimal v=BigDecimal.valueOf(d).movePointLeft(3).setScale(1,RoundingMode.HALF_UP);
            out.append(v.stripTrailingZeros().toPlainString()).append(':').append(v.abs().compareTo(new BigDecimal(1000))).append('/');
        }
        return out.toString();
    }
    static String wideInteger() {
        StringBuilder out=new StringBuilder();
        BigInteger large=BigInteger.ONE.shiftLeft(512).add(BigInteger.TEN);
        for (BigInteger n:new BigInteger[]{BigInteger.ZERO,BigInteger.TEN,BigInteger.valueOf(Long.MIN_VALUE),
             BigInteger.valueOf(Long.MAX_VALUE),large,large.negate()}) {
            out.append(new BigDecimal(n).toPlainString()).append(':');
            out.append(new BigDecimal(n,3).toPlainString()).append('/');
        }
        return out.toString();
    }
    static String readNumbers() {
        StringBuilder out=new StringBuilder();
        for(String input:new String[]{"-0","0.00","+00000","3.",".12","-.123","000123.04500",
          "١٢.٣٤E-٢","００９９.０","0E3","-001.23000e+5","5.E-7","-4.12e13"}) {
            BigDecimal d=new BigDecimal(input);
            out.append(d.toPlainString()).append(':').append(d.scale()).append(':');
            out.append(d.unscaledValue().toString()).append('/');
        }
        return out.toString();
    }
    static String invalidNumbers() {
        String out="";
        for(String input:new String[]{"","+","--1","++1","+",".",".e1","e","E+4","1..0","1E","1e+","1e9f",
          "1e-","1.2f","-23.1 "," 0","1e2147483649","1e-2147483649","1.0e-2147483647","NaN","Infinity"}){
            try { new BigDecimal(input); out+="x"; } catch(NumberFormatException e){out+="n";}
        }
        try { new BigDecimal((String)null); } catch(NullPointerException e){out+="r";}
        try { new BigDecimal(1).multiply(null); } catch(NullPointerException e){out+="m";}
        return out;
    }
    static String product() {
        StringBuilder out=new StringBuilder();
        BigDecimal x=new BigDecimal("-123456789000987654321010101010.012000000");
        for(String input:new String[]{"0","-0.0","1","3e-5","2e30","-99999999999999999999.999999999999999999"}){
            BigDecimal d=x.multiply(new BigDecimal(input));
            out.append(d.toPlainString()).append(':').append(d.scale()).append(':');
            out.append(d.unscaledValue().toString()).append(':').append(d.unscaledValue().abs().toString()).append('/');
        }
        return out.toString();
    }
    static String longValues() {
        StringBuilder out=new StringBuilder();
        for(long n:new long[]{0L,1L,-1L,Integer.MIN_VALUE,4294967295L,-4294967296L,Long.MAX_VALUE,Long.MIN_VALUE}) {
            out.append(new BigDecimal(n).unscaledValue().toString()).append(':');
            out.append(BigDecimal.valueOf(n).toPlainString()).append(':');
            out.append(BigDecimal.valueOf(n,-3).toPlainString()).append('/');
        }
        return out.toString();
    }
    static String binaryBits(String[] samples) {
        StringBuilder out=new StringBuilder();
        for(String input:samples) {
            double d=new BigDecimal(input).doubleValue();
            out.append(Double.doubleToRawLongBits(d)).append('/');
        }
        return out.toString();
    }
    static String binaryValues() {
        return binaryBits(new String[]{"0","-0.0","0.1","-1.25","-0.0000000000000000000001","1e23","-1e23",
          "9007199254740993","9007199254740995","123456789012345678901234567890.00123456789"});
    }
    static String binaryBounds() {
        return binaryBits(new String[]{"1e+4096","-1e-4096","1e307","1.7976931348623157E308","1.7976931348623159E308",
          "2.2250738585072014e-308","-1e-323","4.9e-324","2.47e-324","-2.47e-324","2.48e-324","-2.48e-324"});
    }
    static String binaryTies() {
        return binaryBits(new String[]{
          "1.00000000000000011102230246251565404236316680908203124",
          "1.00000000000000011102230246251565404236316680908203125",
          "1.00000000000000011102230246251565404236316680908203126",
          "-1.00000000000000033306690738754696212708950042724609375"});
    }
    static String negativeScales() {
        StringBuilder out=new StringBuilder();
        for (double d:new double[]{0.,1.25,2350.,-2450.,1e7,1.01e8}) {
            BigDecimal v=BigDecimal.valueOf(d).setScale(-2,RoundingMode.HALF_EVEN);
            out.append(v.toPlainString()).append(':').append(v.scale()).append(':').append(v.setScale(2,RoundingMode.DOWN).toPlainString()).append('/');
        }
        return out.toString();
    }
}
`
let fixture
for (const [index,name] of names.entries()) test('Decimal conversion matches the JDK for '+name,sdkTest,t=>{
  fixture ??= javaFixture({imports:'import java.math.*;',checks,names})
  const {guest,draw}=runtime(fixture.dex,'Check'+name)
  t.after(()=>guest.close())
  assert.deepEqual(draw(),[fixture.expected[index]])
})

test('Decimal shifts and large coefficients are checked before expanding storage',sdkTest,()=>{
  const rejected=[
    ['Shift','new BigDecimal(1).movePointRight(Integer.MAX_VALUE)',/Unsupported Java decimal shift/],
    ['Scale','new BigDecimal(1).setScale(Integer.MIN_VALUE,RoundingMode.DOWN)',/Unsupported Java decimal scale/],
    ['Padding','new BigDecimal(1).movePointRight(4096)',/Java decimal exceeds precision limit/],
    ['Text',`new BigDecimal("${'9'.repeat(4097)}")`,/Java decimal input length limit/],
    ['Product',`new BigDecimal("${'9'.repeat(2050)}").multiply(new BigDecimal("${'8'.repeat(2050)}"))`,/Java decimal product limit/],
    ['Exponent','new BigDecimal("1e5000")',/Java decimal exceeds precision limit/],
    ['WideExponent','new BigDecimal("1.0e2147483649")',/Java decimal exceeds precision limit/],
    ['IntegerWords','new BigDecimal(BigInteger.ONE.shiftLeft(14000),0)',/Java decimal exceeds precision limit/],
  ]
  const dex=compileJava(`
    import android.app.Activity;
    import android.os.Bundle;
    import java.math.*;
    ${rejected.map(([name,expression])=>`
      class Reject${name} extends Activity {
        public void onCreate(Bundle b){ super.onCreate(b); ${expression}; }
      }
    `).join('\n')}
  `)
  for(const [name,,expected] of rejected)assert.throws(()=>runtime(dex,'Reject'+name),expected,name)
})
