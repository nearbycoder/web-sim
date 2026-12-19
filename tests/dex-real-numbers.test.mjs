import assert from 'node:assert/strict'
import test from 'node:test'
import { javaFixture, runtime, sdkTest } from './dex-helpers.mjs'

const samples = [
  'sqrt(123.5)', 'cbrt(-43.75)', 'sin(0.45)', 'cos(-2.25)', 'tan(-0.75)',
  'asin(0.4)', 'acos(-0.6)', 'atan(2.5)', 'atan2(-5.25,-8.5)', 'pow(2.5,3.25)',
  'hypot(0x1p1010,0x1p1011)', 'exp(1.75)', 'log(781.5)', 'log10(3.25)',
  'expm1(1e-9)', 'log1p(-1e-9)', 'sinh(0.3)', 'cosh(0.7)', 'tanh(-0.4)',
  'toDegrees(1.5)', 'toRadians(135.0)',
]

// Both targets run the same Java methods. Emit integer bit patterns to
// preserve signed zero, subnormals and NaN payloads through the text view.
const cases = {
  FloatBits: `
    String s = "";
    for (int n : new int[]{0,0x80000000,1,0x80000001,0x00800000,0x7f7fffff,
        0x7f800000,0xff800000,0x7fc04567,0xffc12345}) {
      float v = Float.intBitsToFloat(n);
      Float box = Float.valueOf(v);
      s += Float.floatToRawIntBits(v) + "/" + Float.floatToRawIntBits(box.floatValue()) + "/"
        + Float.floatToIntBits(v) + "/" + Float.hashCode(v) + "/" + box.hashCode() + "/"
        + classify(Float.isNaN(v),Float.isInfinite(v),Float.isFinite(v),box.isNaN(),box.isInfinite()) + ";";
    }
    return s;`,
  DoubleBits: `
    String s = "";
    for (long n : new long[]{0,Long.MIN_VALUE,1,0x8000000000000001L,0x0010000000000000L,
        0x7fefffffffffffffL,0x7ff0000000000000L,0xfff0000000000000L,0x7ff8fedcba987654L,0xfff8abcd01234567L}) {
      double v = Double.longBitsToDouble(n);
      Double box = Double.valueOf(v);
      s += Double.doubleToRawLongBits(v) + "/" + Double.doubleToRawLongBits(box.doubleValue()) + "/"
        + Double.doubleToLongBits(v) + "/" + Double.hashCode(v) + "/" + box.hashCode() + "/"
        + classify(Double.isNaN(v),Double.isInfinite(v),Double.isFinite(v),box.isNaN(),box.isInfinite()) + ";";
    }
    return s;`,
  FloatTotalOrder: `
    float[] xs = {Float.NEGATIVE_INFINITY,-3.5f,-Float.MIN_VALUE,-0.0f,0f,Float.MIN_VALUE,
      3.5f,Float.POSITIVE_INFINITY,Float.NaN,Float.intBitsToFloat(0xffc01234)};
    String s = "";
    for (float x : xs) {
      Float a = new Float(x);
      for (float y : xs) {
        Float b = Float.valueOf(y);
        s += order(Float.compare(x,y),a.compareTo(b),a.equals(b));
      }
    }
    return s;`,
  DoubleTotalOrder: `
    double[] xs = {Double.NEGATIVE_INFINITY,-3.5,-Double.MIN_VALUE,-0.0,0.0,Double.MIN_VALUE,
      3.5,Double.POSITIVE_INFINITY,Double.NaN,Double.longBitsToDouble(0xfff9000000001234L)};
    String s = "";
    for (double x : xs) {
      Double a = new Double(x);
      for (double y : xs) {
        Double b = Double.valueOf(y);
        s += order(Double.compare(x,y),a.compareTo(b),a.equals(b));
      }
    }
    return s;`,
  BoxedMembership: `
    Set<Number> set = new HashSet<>();
    for (double x : new double[]{-0.0,0.0,Double.NaN,Double.longBitsToDouble(0xfff8f00000000000L)}) {
      set.add(Double.valueOf(x));
      set.add(Float.valueOf((float)x));
    }
    String s = set.size() + "/" + set.contains(new Float(-0f)) + "/" + set.contains(new Double(Double.NaN));
    set.remove(Double.valueOf(-0.0));
    s += "/" + set.contains(Double.valueOf(0.0)) + "/" + set.contains(Double.valueOf(-0.0)) +
      "/" + set.contains(Float.valueOf(-0f)) + "/" + Float.valueOf(1).equals(Double.valueOf(1));
    try { Float.valueOf(1).compareTo(null); } catch (NullPointerException e) { s += "/float"; }
    try { Double.valueOf(1).compareTo(null); } catch (NullPointerException e) { s += "/double"; }
    return s;`,
  BoxedConversions: `
    String s = "";
    for (Number n : new Number[]{Float.valueOf(-129.75f),Double.valueOf(65535.75),
        Float.valueOf(Float.NaN),Double.valueOf(Double.POSITIVE_INFINITY),
        Float.valueOf(Float.NEGATIVE_INFINITY),Double.valueOf(-0.0),Double.valueOf(Double.MAX_VALUE),
        Double.valueOf(0x1.fffffffffffffp62),Float.valueOf(Float.MIN_VALUE)}) {
      s += n.byteValue() + "/" + n.shortValue() + "/" + n.intValue() + "/" + n.longValue() + "/"
        + Float.floatToIntBits(n.floatValue()) + "/" + Double.doubleToLongBits(n.doubleValue()) + ";";
    }
    return s;`,
  FloatAfterBoxedCall: `
    // The preceding two-argument invocation includes an object reference.
    // A unary binary32 operation must consume exactly one register.
    Float x = Float.valueOf(1), y = Float.valueOf(1);
    if (!x.equals(y)) return "unequal";
    return floats(Math.signum(-1.25f));`,
  LongToFloat: `
    // Neighbors of a binary32 midpoint above 2^53 expose a double-round
    // through binary64 on implementations without a direct i64 -> f32 cast.
    String s = "";
    for (long x : new long[]{0,1,-1,16777217L,16777219L,9007199791611903L,9007199791611904L,
        9007199791611905L,-9007199791611905L,0x4000003fffffffffL,0x4000004000000001L,
        0x7fffffbfffffffffL,0x7fffffc000000001L,Long.MAX_VALUE,Long.MIN_VALUE}) {
      Number n = Long.valueOf(x);
      s += Float.floatToIntBits(n.floatValue()) + "/" + Float.floatToIntBits((float)x) + ";";
    }
    return s;`,
  SignedZeroAndSign: `
    return floats(Math.abs(-0f),Math.copySign(-3.25f,0f),Math.copySign(0f,-1f),Math.signum(-0f),
        Math.signum(Float.MIN_VALUE),Math.signum(Float.NEGATIVE_INFINITY),Math.signum(Float.NaN),
        Math.min(0f,-0f),Math.max(-0f,0f),Math.min(7f,Float.NaN)) + "/" +
      doubles(Math.abs(-0.0),Math.copySign(-3.25,0.0),Math.copySign(0.0,-1.0),Math.signum(-0.0),
        Math.signum(-Double.MIN_VALUE),Math.signum(Double.POSITIVE_INFINITY),Math.signum(Double.NaN),
        Math.min(-0.0,0.0),Math.max(0.0,-0.0),Math.max(Double.NaN,7.0));`,
  FloatRounding: `
    String s = "";
    for (float x : new float[]{Float.NEGATIVE_INFINITY,-Float.MAX_VALUE,-0x1.0p31f,-2.5f,-1.5f,
        -0.50000006f,-0.5f,-0.49999997f,-0f,0f,0.49999997f,0.5f,0.50000006f,1.5f,2.5f,
        0x1.fffffep30f,0x1.0p31f,Float.MAX_VALUE,Float.POSITIVE_INFINITY,Float.NaN}) s += Math.round(x) + ";";
    return s;`,
  DoubleRounding: `
    String s = "";
    for (double x : new double[]{Double.NEGATIVE_INFINITY,-Double.MAX_VALUE,-0x1p63,
        -2.5,-1.5,-0.5000000000000001,-0.5,-0.49999999999999994,-0.0,0.0,
        0.49999999999999994,0.5,0.5000000000000001,1.5,2.5,0x1.fffffffffffffp62,
        0x1p63,Double.MAX_VALUE,Double.POSITIVE_INFINITY,Double.NaN}) s += Math.round(x) + ";";
    return s;`,
  TiesToEven: `
    String s = "";
    for (double x : new double[]{-3.5,-2.5,-1.5,-0.5000000000000001,-0.5,-Double.MIN_VALUE,-0.0,0.0,
        Double.MIN_VALUE,0.5,0.5000000000000001,1.5,2.5,3.5,0x1.fffffffffffffp51,0x1p52,
        Double.MAX_VALUE,Double.POSITIVE_INFINITY,Double.NEGATIVE_INFINITY,Double.NaN}) {
      s += Double.doubleToLongBits(Math.rint(x)) + ";";
    }
    return s + doubles(Math.ceil(-0.25),Math.floor(-0.25),Math.ceil(-0.0),Math.floor(-0.0));`,
  FloatScaling: `
    return floats(Math.scalb(-0f,Integer.MAX_VALUE),Math.scalb(-1f,Integer.MIN_VALUE),
      Math.scalb(Float.MIN_VALUE,149),Math.scalb(Float.MIN_NORMAL,-23),Math.scalb(1f,-150),
      Math.scalb(-1.5f,-149),Math.scalb(Float.MAX_VALUE,-276),Math.scalb(Float.MAX_VALUE,1),
      Math.scalb(Float.POSITIVE_INFINITY,-500),Math.scalb(Float.NaN,15));`,
  DoubleScaling: `
    return doubles(Math.scalb(-0.0,Integer.MAX_VALUE),Math.scalb(-1.0,Integer.MIN_VALUE),
      Math.scalb(Double.MIN_VALUE,1074),Math.scalb(Double.MIN_NORMAL,-52),Math.scalb(1.0,-1075),
      Math.scalb(-1.5,-1074),Math.scalb(Double.MAX_VALUE,-2097),Math.scalb(Double.MAX_VALUE,1),
      Math.scalb(Double.POSITIVE_INFINITY,-10000),Math.scalb(Double.NaN,15));`,
  ScaleBoundaries: `
    String s = "";
    for (int exponent : new int[]{-2099,-2098,-2097,-2048,-1536,-1075,-1074,-1024,-1023,-1022,
        -512,-1,0,1,512,1022,1023,1024,1074,1536,2048,2097,2098,2099}) {
      double x = exponent < 0 ? -Double.MAX_VALUE : Double.MIN_VALUE;
      s += Double.doubleToLongBits(Math.scalb(x,exponent)) + ";";
    }
    return s;`,
  SubnormalRounding: `
    // The result is subnormal. Round once at the requested exponent.
    return doubles(Math.scalb(0x1.0000000000001p-1,-1074),Math.scalb(0x1.0000000000003p-1,-1023),
      Math.scalb(0x1.0000000000005p-1,-1023),Math.scalb(-0x1.0000000000001p-1,-1074),
      Math.scalb(0x1.fffffffffffffp-2,-1074),Math.scalb(0x1.7ffffffffffffp-1,-1073),
      Math.scalb(0x1.fffffffffffffp500,-1576),Math.scalb(0x1.0000000000001p500,-1575));`,
  ExceptionalValues: `
    return doubles(Math.sqrt(-0.0),Math.sqrt(-1.0),Math.atan2(-0.0,-0.0),Math.atan2(0.0,-0.0),
      Math.atan2(-0.0,1.0),Math.pow(Double.NaN,0.0),Math.pow(1.0,Double.POSITIVE_INFINITY),
      Math.pow(-0.0,-3.0),Math.hypot(Double.NaN,Double.NEGATIVE_INFINITY),Math.exp(1000.0),
      Math.log(0.0),Math.log1p(-1.0),Math.sin(Double.POSITIVE_INFINITY),Math.cbrt(-0.0),
      Math.atan(-0.0),Math.tanh(-0.0),Math.expm1(-0.0),Math.toDegrees(-0.0),Math.toRadians(-0.0));`,
  Transcendentals: `return doubles(${samples.map(sample=>'Math.'+sample).join(',')});`,
}
const names = Object.keys(cases)
const checks = `
@SuppressWarnings({"deprecation","removal"})
class Checks {
    static String floats(float... xs) {
        String s = "";
        for (float x : xs) s += Float.floatToIntBits(x) + ";";
        return s;
    }
    static String doubles(double... xs) {
        String s = "";
        for (double x : xs) s += Double.doubleToLongBits(x) + ";";
        return s;
    }
    static int classify(boolean nan,boolean inf,boolean finite,boolean boxNan,boolean boxInf) {
        return (nan?1:0) | (inf?2:0) | (finite?4:0) | (boxNan?8:0) | (boxInf?16:0);
    }
    static char order(int direct,int boxed,boolean equal) {
        return (char)('a' + (direct+1)*6 + (boxed+1)*2 + (equal?1:0));
    }
    ${names.map(name=>'static String '+name+'() { '+cases[name]+' }').join('\n')}
}`

let fixture
test.before(()=>{
  if (!sdkTest.skip) fixture = javaFixture({imports:'import java.util.*;',checks,names})
})

for (const [i,name] of names.entries()) {
  const label = name.replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase()
  test('DEX agrees with the JDK on '+label,sdkTest,()=>{
    const {guest,draw} = runtime(fixture.dex,'Check'+name)
    try {
      const expected = fixture.expected[i]
      if (name !== 'Transcendentals') return assert.deepEqual(draw(),[expected])
      // Independent libm implementations can differ by a few representable
      // doubles. Everything else in this file compares exact bit patterns.
      const bits = s=>s.split(';').filter(Boolean).map(BigInt)
      const actual = bits(draw()[0]), reference = bits(expected)
      assert.equal(actual.length,reference.length)
      reference.forEach((word,j)=>{
        const delta = actual[j]-word
        assert.ok(delta>=-3n && delta<=3n,`Math.${samples[j]} differs by ${delta} ULP`)
      })
    } finally { guest.close() }
  })
}
