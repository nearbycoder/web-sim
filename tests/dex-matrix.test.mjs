import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, runtime, sdkTest } from './dex-helpers.mjs'

// Exercise Android SDK calls in actual D8 output. The expected coordinates
// below are independent of the browser's Canvas transform implementation.
const cases = [
  ['Edges','RectF fields, sorted bounds, movement and half-open hit testing',`
    RectF r = new RectF(12, 8, 2, -2);
    if (!r.isEmpty() || r.width() != -10) return "inverted";
    r.sort();
    if (!box(r,2,-2,12,8) || r.centerX() != 7 || r.centerY() != 3) return "centers";
    r.left = 0; r.top = 1; r.right = 14; r.bottom = 9;
    if (!r.contains(0,1) || r.contains(14,1) || r.contains(0,9) || !r.contains(1,2,14,9)) return "edges";
    RectF copy = new RectF(r);
    if (!r.equals(copy) || r.hashCode() != copy.hashCode()) return "copy";
    r.offsetTo(10,20); r.inset(2,1); r.offset(-1,-1);
    if (!box(r,11,20,21,26) || r.width() != 10 || r.height() != 6) return "move";
    if (!box(copy,0,1,14,9) || copy.contains(r) || copy.equals(r)) return "independent";
    r.setEmpty();
    if (!box(r,0,0,0,0) || !r.isEmpty()) return "clear";
  `],
  ['Clipping','RectF intersections, union, integer Rect conversion and outward rounding',`
    RectF a = new RectF(1,2,5,6), b = new RectF(5,3,8,7);
    if (RectF.intersects(a,b) || a.intersects(5,3,8,7) || a.intersect(b) || !box(a,1,2,5,6)) return "touch";
    b.left = 4;
    if (!RectF.intersects(a,b) || !a.setIntersect(a,b) || !box(a,4,3,5,6)) return "clip";
    if (a.setIntersect(b,new RectF(8,7,9,9)) || !box(a,4,3,5,6)) return "preserve";
    a.union(b); a.union(1,-2); a.union(7,9,1,0);
    if (!box(a,1,-2,8,7) || !a.intersect(0,-1,4,5) || !box(a,1,-1,4,5)) return "union";
    Rect r = new Rect();
    a.set(-2.3f,1.75f,8.2f,10.8f);
    a.round(r);
    if (!box(new RectF(r),-2,2,8,11)) return "round";
    a.roundOut(r); b.set(r);
    if (!box(b,-3,1,9,11)) return "outward";
  `],
  ['Values','Matrix stores nine row-major values, with independent copies and reset',`
    Matrix m = new Matrix();
    if (!m.isIdentity() || !m.isAffine() || !m.rectStaysRect()) return "identity";
    float[] v = {1,2,3,4,5,6,7,8,9,10};
    m.setValues(v);
    v[Matrix.MSKEW_X] = 0;
    Matrix copy = new Matrix(m);
    if (!copy.equals(m)) return "equals";
    m.reset(); copy.getValues(v);
    if (!m.isIdentity() || copy.equals(m) || !same(v,1,2,3,4,5,6,7,8,9,10)) return "values";
    m.set(copy); copy.set(null);
    if (!copy.isIdentity() || m.isIdentity() || m.isAffine() || m.rectStaysRect()) return "set";
  `],
  ['RoundedPair','Matrix multiplication rounds each binary32 product before adding',`
    Matrix a = new Matrix(), b = new Matrix(), c = new Matrix();
    // (1 + 2^-23) * (1 - 2^-23) rounds to 1 before subtracting 1.
    a.setValues(new float[]{0x1.000002p0f,-1,0, -0f,-0f,0, 0,0,1});
    b.setValues(new float[]{0x1.fffffcp-1f,Float.POSITIVE_INFINITY,0, 1,1,0, 0,0,1});
    if (!c.setConcat(a,b)) return "concat";
    float[] out = new float[9];
    c.getValues(out);
    if (Float.floatToRawIntBits(out[0]) != 0) return "rounding";
    if (Float.floatToRawIntBits(out[3]) != 0x80000000) return "negative zero";
    if (out[1] != Float.POSITIVE_INFINITY || !Float.isNaN(out[4])) return "nonfinite";
  `],
  ['Order','Matrix concatenation order, vectors, radii and aliased destinations',`
    Matrix shift = new Matrix(), scale = new Matrix();
    shift.setTranslate(10,20); scale.setScale(2,3);
    Matrix pre = new Matrix(shift), post = new Matrix(shift);
    if (!pre.preScale(2,3) || !post.postScale(2,3)) return "scale";
    float[] a = {1,2}, b = new float[2];
    post.mapPoints(b,a); pre.mapPoints(a);
    if (!same(a,12,26) || !same(b,22,66)) return "order";
    Matrix m = new Matrix(shift);
    if (!m.preConcat(scale) || !m.equals(pre)) return "preConcat";
    m.set(shift);
    if (!m.postConcat(scale) || !m.equals(post)) return "postConcat";
    if (!m.setConcat(shift,scale) || !m.equals(pre)) return "setConcat";
    if (!shift.setConcat(scale,shift) || !shift.equals(post)) return "alias";
    a[0] = 1; a[1] = 2;
    m.mapVectors(b,a);
    if (!same(b,2,6) || !same(a,1,2)) return "vectors";
    m.setScale(2,8); m.postTranslate(40,50);
    if (!near(m.mapRadius(3),12)) return "radius";
  `],
  ['Angles','Matrix rotations, pivots, shears and bounds of all four transformed corners',`
    Matrix m = new Matrix();
    m.setRotate(90,10,20);
    float[] p = {12,20,10,20};
    m.mapPoints(p);
    if (!same(p,10,22,10,20)) return "pivot";
    RectF r = new RectF(10,20,14,26);
    if (!m.mapRect(r) || !box(r,4,20,10,24)) return "quarter turn";
    if (!m.postRotate(-90,10,20) || !m.isIdentity()) return "undo";
    m.setRotate(30);
    float[] v = {2,0};
    m.mapVectors(v);
    if (!same(v,1.73205f,1) || m.rectStaysRect()) return "angle";
    m.setSinCos(1,0); m.preTranslate(3,4);
    float[] q = {0,0};
    m.mapPoints(q);
    if (!same(q,-4,3)) return "sin cos";
    m.setSkew(1,-0.5f,1,2);
    RectF src = new RectF(1,2,5,8);
    if (m.mapRect(r,src) || !box(r,1,0,11,8) || !box(src,1,2,5,8)) return "skew";
    m.setScale(-2,3,1,2);
    if (!m.mapRect(src) || !box(src,-7,2,1,20)) return "negative scale";
  `],
  ['Inverse','Matrix affine and projective inverse, with singular outputs preserved',`
    Matrix m = new Matrix(), inv = new Matrix();
    m.setSkew(0.25f,0.5f); m.postTranslate(-3,20); m.preRotate(20);
    float[] a = {1,3,-4,10};
    m.mapPoints(a);
    if (!m.invert(inv)) return "invert";
    inv.mapPoints(a);
    if (!same(a,1,3,-4,10)) return "roundtrip";
    Matrix copy = new Matrix(inv);
    m.setScale(0,3);
    if (m.invert(inv) || !inv.equals(copy) || m.invert(m)) return "singular";
    m.setValues(new float[]{2,0,3,0,4,5,0.5f,0,1});
    float[] p = {2,1}, v = {2,1};
    m.mapPoints(p); m.mapVectors(v);
    if (m.isAffine() || !same(p,3.5f,4.5f) || !same(v,0.5f,-0.5f)) return "perspective";
    if (!m.invert(m)) return "in place";
    m.mapPoints(p);
    if (!same(p,2,1)) return "in place result";
    m.setScale(1e25f,-1e25f);
    if (!m.invert(inv)) return "large scale";
    m.mapPoints(p); inv.mapPoints(p);
    if (!same(p,2,1)) return "reciprocal";
    m.setScale(1e-25f,1e-25f);
    if (!m.invert(inv)) return "small scale";
  `],
  ['Ranges','Matrix indexed arrays preserve overlaps and throw before invalid writes',`
    Matrix m = new Matrix();
    m.setTranslate(10,20);
    float[] a = {1,2,3,4,5,6};
    m.mapPoints(a,2,a,0,2);
    if (!same(a,1,2,11,22,13,24)) return "overlap right";
    m.mapVectors(a,0,a,2,2);
    if (!same(a,11,22,13,24,13,24)) return "overlap left";
    try { m.mapPoints(a,1,a,0,3); return "overflow"; } catch (ArrayIndexOutOfBoundsException ok) {}
    try { m.mapPoints(a,0,a,-1,1); return "negative"; } catch (IndexOutOfBoundsException ok) {}
    try { m.mapPoints(a,new float[2]); return "mismatch"; } catch (IndexOutOfBoundsException ok) {}
    try { m.getValues(a); return "short read"; } catch (IndexOutOfBoundsException ok) {}
    try { m.setValues(a); return "short write"; } catch (IndexOutOfBoundsException ok) {}
    try { m.mapVectors(null); return "null"; } catch (NullPointerException ok) {}
    if (!same(a,11,22,13,24,13,24)) return "mutated";
  `],
  ['Fit','Matrix.ScaleToFit aligns aspect-fitted bounds and handles empty rectangles',`
    RectF s = new RectF(2,4,12,9), d = new RectF(10,20,110,120), out = new RectF();
    Matrix m = new Matrix();
    if (!m.setRectToRect(s,d,Matrix.ScaleToFit.FILL) || !m.mapRect(out,s) || !out.equals(d)) return "fill";
    if (!m.setRectToRect(s,d,Matrix.ScaleToFit.START) || !m.mapRect(out,s) || !box(out,10,20,110,70)) return "start";
    if (!m.setRectToRect(s,d,Matrix.ScaleToFit.CENTER) || !m.mapRect(out,s) || !box(out,10,45,110,95)) return "center";
    if (!m.setRectToRect(s,d,Matrix.ScaleToFit.END) || !m.mapRect(out,s) || !box(out,10,70,110,120)) return "end";
    d.setEmpty();
    if (!m.setRectToRect(s,d,Matrix.ScaleToFit.FILL)) return "empty destination";
    m.mapRect(out,s);
    if (!out.isEmpty() || m.setRectToRect(d,s,Matrix.ScaleToFit.FILL) || !m.isIdentity()) return "empty source";
  `],
]

let dex
const source = `
import android.app.Activity;
import android.graphics.Matrix;
import android.graphics.Rect;
import android.graphics.RectF;
import android.os.Bundle;
import android.widget.TextView;
abstract class Screen extends Activity {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        TextView output = new TextView(this);
        output.setText(probe());
        setContentView(output);
    }
    abstract String probe();
    boolean near(float a, float b) { return Math.abs(a-b) < 0.0002f; }
    boolean same(float[] values, float... expected) {
        if (values.length != expected.length) return false;
        for (int i=0; i<values.length; i++) if (!near(values[i],expected[i])) return false;
        return true;
    }
    boolean box(RectF r,float l,float t,float x,float y) {
        return near(r.left,l) && near(r.top,t) && near(r.right,x) && near(r.bottom,y);
    }
}
${cases.map(([name,,body])=>`class ${name} extends Screen { String probe() { ${body} return "ok"; } }`).join('\n')}
class Unsupported extends Screen { String probe() { return new Matrix().toShortString(); } }
`
for (const [activity,title] of cases) test(title,sdkTest,t=>{
  const app = runtime(dex ??= compileJava(source),activity)
  t.after(()=>app.guest.destroy())
  assert.deepEqual(app.draw(),['ok'])
})

test('unsupported Matrix methods identify the SDK call',sdkTest,()=>{
  assert.throws(()=>runtime(dex ??= compileJava(source),'Unsupported'),/Matrix.*toShortString/)
})
