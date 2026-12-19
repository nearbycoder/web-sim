import assert from 'node:assert/strict'
import test from 'node:test'
import {openDex} from '../runtime/android/dex.mjs'
import {compileJava,phone,runtime,sdkTest} from './dex-helpers.mjs'

const source=`
import android.app.Activity;
import android.graphics.*;
import android.graphics.Path.Direction;
import android.graphics.Path.Op;
import android.graphics.Path.FillType;
import android.os.Bundle;
import android.view.View;
import android.widget.Button;

public abstract class Probe extends Activity {
    String errors="";
    Button button;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        button=new Button(this);
        button.setAllCaps(false);
        setContentView(button);
        check();
        button.setText(errors.isEmpty() ? "pass" : errors);
    }
    abstract void check();
    void expect(boolean b,String what) { if(!b) errors+=what+" "; }
    void bounds(Path p,float l,float t,float r,float b) {
        RectF actual=new RectF();
        p.computeBounds(actual,true);
        expect(actual.left==l && actual.top==t && actual.right==r && actual.bottom==b,"bounds");
    }
    Path rect(float l,float t,float r,float b) {
        Path p=new Path();
        p.addRect(l,t,r,b,Direction.CW);
        return p;
    }
    void lengths(Path p,float... lengths) {
        PathMeasure m=new PathMeasure(p,false);
        for(int i=0;i<lengths.length;i++) {
            if(i>0) expect(m.nextContour(),"missing contour");
            expect(m.isClosed() && Math.abs(m.getLength()-lengths[i])<0.01f,"open or wrong length");
        }
        expect(!m.nextContour(),"extra contour");
    }
}
class Nested extends Probe {
    void check() {
        Path a=rect(0,0,16,16), b=rect(2,3,12,7), out=new Path();
        expect(out.op(a,b,Op.DIFFERENCE),"hole");
        bounds(out,0,0,16,16);
        lengths(out,64,28);
        expect(out.getFillType()==FillType.EVEN_ODD,"even odd");
        expect(out.op(a,b,Op.UNION),"union");
        lengths(out,64);
        expect(out.op(a,b,Op.INTERSECT),"intersect");
        bounds(out,2,3,12,7);
        lengths(out,28);
        expect(out.op(a,b,Op.REVERSE_DIFFERENCE) && out.isEmpty(),"reverse");
        expect(b.op(a,b,Op.XOR),"aliases second");
        lengths(b,64,28);
        expect(a.op(a,Op.INTERSECT),"self hit");
        lengths(a,64);
        expect(a.op(a,Op.DIFFERENCE) && a.isEmpty(),"self cancel");
    }
}
class Disjoint extends Probe {
    void check() {
        Path a=rect(3,-4,9,7), b=rect(-100,0,-80,20), out=new Path();
        expect(out.op(a,b,Op.INTERSECT) && out.isEmpty(),"intersect");
        expect(out.op(a,b,Op.UNION),"union");
        lengths(out,34,80);
        expect(out.op(a,b,Op.REVERSE_DIFFERENCE),"reverse");
        bounds(out,-100,0,-80,20);
        expect(a.op(b,Op.DIFFERENCE),"in-place");
        bounds(a,3,-4,9,7);
        Path empty=new Path();
        expect(out.op(a,empty,Op.UNION),"empty union");
        lengths(out,34);
        expect(out.op(empty,empty,Op.DIFFERENCE) && out.isEmpty(),"empty result");
        a.toggleInverseFillType();
        expect(out.op(a,b,Op.INTERSECT) && !out.isInverseFillType(),"inverse intersection");
        lengths(out,80);
        expect(out.op(a,b,Op.DIFFERENCE) && out.isInverseFillType(),"inverse difference");
        lengths(out,34,80);
        try { a.op(null,Op.UNION); errors+="null operand"; } catch(NullPointerException expected) {}
        try { a.op(b,null); errors+="null mode"; } catch(NullPointerException expected) {}
        try { a.op(null,b,Op.XOR); errors+="null first"; } catch(NullPointerException expected) {}
    }
}
class CurvedRing extends Activity {
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        Path a=new Path(), b=new Path();
        a.addRoundRect(1,2,288.5f,98,new float[]{0,0,48,48,48,48,0,0},Direction.CCW);
        b.addRoundRect(4,5,285.5f,95,new float[]{0,0,45,45,45,45,0,0},Direction.CCW);
        if (!a.op(new Path(a),Op.INTERSECT)) throw new IllegalStateException("copy");
        if (!b.op(a,b,Op.DIFFERENCE)) throw new IllegalStateException("nested curves");
        a.reset();
        setContentView(new View(this) {
            public void onDraw(Canvas canvas) { canvas.drawPath(b,new Paint()); }
        });
    }
}
class Rectangles extends Probe {
    void check() {
        Path a=rect(0,0,8,8), b=rect(4,0,12,8);
        Path out=new Path();
        expect(out.op(a,b,Op.XOR),"xor");
        lengths(out,24,24);
        expect(out.op(a,b,Op.UNION) && out.isRect(null),"union");
        bounds(out,0,0,12,8);
        lengths(out,40);
        expect(out.op(a,b,Op.INTERSECT) && out.isRect(null),"intersection");
        bounds(out,4,0,8,8);
        lengths(out,24);
        expect(b.op(a,b,Op.REVERSE_DIFFERENCE),"in place second");
        bounds(b,8,0,12,8);
        expect(a.op(b,Op.UNION) && a.isRect(null),"shared edge");
        lengths(a,40);
        Path open=new Path();
        open.moveTo(1,1); open.lineTo(2,1); open.lineTo(2,5); open.lineTo(1,5);
        expect(open.op(a,Op.INTERSECT),"implicit close");
        lengths(open,10);
        Path moved=rect(12,8,16,12);
        expect(out.op(a,moved,Op.INTERSECT) && out.isEmpty(),"touching");
        expect(out.op(a,moved,Op.UNION),"corner union");
        lengths(out,40,16);
        Path opposite=new Path();
        opposite.addRect(0,0,12,8,Direction.CCW);
        expect(a.op(opposite,Op.DIFFERENCE) && a.isEmpty(),"opposite cancel");
    }
}
class Limited extends Probe {
    void check() {
        Path a=rect(0,1,2,3), large=new Path(), out=rect(3,4,5,6);
        out.toggleInverseFillType();
        large.moveTo(0,0);
        for(int i=1;i<700;i++) large.lineTo(i,i%7);
        expect(!out.op(large,a,Op.INTERSECT) && out.isInverseFillType(),"too many segments");
        bounds(out,3,4,5,6);
        expect(!large.op(a,Op.UNION),"large alias");
        bounds(large,0,0,699,6);
        Path vertical=new Path(), horizontal=new Path();
        for(int i=0;i<12;i++) {
            vertical.addRect(i*2,0,i*2+1,26,Direction.CW);
            horizontal.addRect(-1,1+i*2,25,2+i*2,Direction.CW);
        }
        expect(!out.op(vertical,horizontal,Op.XOR) && out.isInverseFillType(),"too many cuts");
        bounds(out,3,4,5,6);
        Path bad=new Path();
        bad.moveTo(0,0); bad.lineTo(Float.NaN,6); bad.lineTo(4,3);
        expect(!out.op(bad,a,Op.XOR),"nan");
        bounds(out,3,4,5,6);
        bad.reset(); bad.moveTo(0,0); bad.cubicTo(-2,3,Float.POSITIVE_INFINITY,4,2,8);
        expect(!out.op(bad,a,Op.DIFFERENCE),"infinity");
        bounds(out,3,4,5,6);
        expect(out.op(a,Op.INTERSECT) && !out.isInverseFillType(),"recover");
        bounds(out,0,1,2,3);
    }
}
class Reused extends Probe {
    Path a=rect(0,0,12,12), b=rect(4,4,16,16), result=new Path();
    int count;
    void check(){
        expect(result.op(a,b,Op.UNION),"first");
        button.setOnClickListener(v->{
            int[] churn=new int[31000];
            churn[0]=++count;
            bounds(result,0,0,16,16);
            lengths(result,64);
            expect(result.op(a,b,Op.INTERSECT),"refresh");
            lengths(result,32);
            expect(result.op(result,a,Op.UNION) && result.isRect(null),"reuse");
            expect(result.op(b,Op.UNION),"in place");
            button.setText(errors.isEmpty() ? "frame "+churn[0] : errors);
        });
    }
}

abstract class Artwork extends Activity {
    abstract void build(Path a,Path b);
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        Path a=new Path(), b=new Path();
        build(a,b);
        setContentView(new View(this) {
            public void onDraw(Canvas canvas) {
                Paint paint=new Paint();
                canvas.drawPath(a,paint);
                canvas.drawPath(b,paint);
                Path out=new Path();
                for(Op mode:new Op[]{Op.DIFFERENCE,Op.INTERSECT,Op.UNION,Op.XOR,Op.REVERSE_DIFFERENCE}) {
                    if(!out.op(a,b,mode)) throw new IllegalStateException("path op");
                    canvas.drawPath(out,paint);
                }
            }
        });
    }
}
class Hollow extends Artwork {
    void build(Path a,Path b) {
        a.addRect(0,0,21,19,Direction.CW);
        a.addRect(5,4,16,16,Direction.CCW);
        b.addRect(7,-1,11,18,Direction.CCW);
    }
}
class Doubled extends Artwork {
    void build(Path a,Path b) {
        a.addRect(0,0,21,19,Direction.CW);
        a.addRect(5,4,16,16,Direction.CW);
        b.addRect(7,3,22,11,Direction.CCW);
        b.addRect(11,1,19,18,Direction.CW);
        b.setFillType(FillType.EVEN_ODD);
    }
}
class Inverted extends Doubled {
    void build(Path a,Path b) {
        super.build(a,b);
        a.toggleInverseFillType();
        b.toggleInverseFillType();
    }
}
class Triangles extends Artwork {
    void build(Path a,Path b) {
        a.moveTo(1,1); a.lineTo(18,20); a.lineTo(20,2);
        b.moveTo(4,16); b.lineTo(8,-1); b.lineTo(19,15);
    }
}
class Crossing extends Artwork {
    void build(Path a,Path b) {
        a.moveTo(0,0); a.lineTo(20,20); a.lineTo(20,0); a.lineTo(0,20); a.close();
        b.addRect(7,1,14,11,Direction.CW);
    }
}
class Lenses extends Artwork {
    void build(Path a,Path b) {
        a.addCircle(8,8,7,Direction.CW);
        b.addCircle(14,9,7,Direction.CCW);
    }
}
class Arches extends Artwork {
    void build(Path a,Path b) {
        a.moveTo(0,18); a.quadTo(9,-12,18,18); a.close();
        b.moveTo(-1,10); b.cubicTo(4,1,13,19,22,8); b.lineTo(22,21); b.lineTo(-1,21);
    }
}
`
let image
function dex() { return image??=compileJava(source,31) }
function launch(t,activity) {
  const app=runtime(dex(),activity)
  t.after(()=>app.guest.close())
  return app
}
function check(name) {
  return t=>assert.deepEqual(launch(t,name).draw(),['pass'])
}

function artwork(t,activity) {
  const groups=[]
  const guest=openDex(dex(),{android:{activity,target:35},bundle:'example.probe',title:'Paths'},{
    measure:()=>0,box(){},label(){},control(){},
    operation(code,w,f) {
      if(code===21) groups.push({fill:w[0],commands:[]})
      if(code===22) groups.at(-1).commands.push([w[0],...f.slice(1,[0,3,3,5,7,1][w[0]])])
    }
  })
  t.after(()=>guest.close())
  guest.configure(phone,false)
  guest.render()
  return groups
}

test('Path.op selects nested boundaries for all five operations, aliases and self operations',sdkTest,check('Nested'))
test('Path.op respects inverse fills, disjoint contours, empty operands and null checks',sdkTest,check('Disjoint'))
test('Nested rounded contours keep their original cubic verbs and an even-odd hole',sdkTest,t=>{
  const [{fill,commands}]=artwork(t,'CurvedRing')
  assert.equal(fill,1)
  assert.deepEqual(commands.filter(c=>c[0]===1),[[1,1,2],[1,4,5]])
  assert.equal(commands.filter(c=>c[0]===4).length,4)
  assert.equal(commands.filter(c=>c[0]===5).length,2)
})
test('Path.op splits shared edges, corner contact and opposite traversal without residual seams',sdkTest,check('Rectangles'))
test('Path.op rejects non-finite and oversized input without changing either destination',sdkTest,check('Limited'))
test('Path.op output survives heap relocation and subsequent in-place writes',sdkTest,t=>{
  const {draw,click}=launch(t,'Reused')
  assert.deepEqual(draw(),['pass'])
  for(let i=1;i<=5;i++) assert.deepEqual(click(),['frame '+i])
})

// Compare Canvas geometry to pointwise Boolean operations on the two
// untouched inputs. Independently sample curves at high resolution. Omit
// points within a quarter pixel of an input curve's approximated boundary.
function polygon({fill,commands}) {
  const edges=[]
  let start,p
  function line(q) {
    if(p && (p[0]!==q[0] || p[1]!==q[1])) edges.push([...p,...q])
    p=q
  }
  for(const [op,...v] of commands) {
    if(op===1) {
      if(start) line(start)
      start=p=v
    } else if(op===2) line(v)
    else if(op===5) line(start)
    else {
      const a=p
      for(let i=1;i<=96;i++) {
        const t=i/96,u=1-t
        line([0,1].map(j=>op===3
          ? u*u*a[j]+2*t*u*v[j]+t*t*v[j+2]
          : u*u*u*a[j]+3*t*u*u*v[j]+3*t*t*u*v[j+2]+t*t*t*v[j+4]))
      }
    }
  }
  if(start) line(start)
  return (x,y,margin=0)=>{
    let winding=0
    for(const [l,t,r,b] of edges) {
      const dx=r-l,dy=b-t
      if(margin) {
        const k=Math.max(0,Math.min(1,((x-l)*dx+(y-t)*dy)/(dx*dx+dy*dy)))
        if((x-l-k*dx)**2+(y-t-k*dy)**2<margin**2) return null
      }
      if((t>y)!==(b>y) && x<l+(y-t)*dx/dy) winding+=t<b ? 1 : -1
    }
    return Boolean((fill&1) ? winding%2 : winding)!==Boolean(fill&2)
  }
}

for(const activity of ['Hollow','Doubled','Inverted','Triangles','Crossing','Lenses','Arches']) {
  test('Path.op Canvas coverage agrees with both source shapes for '+activity,sdkTest,t=>{
    const [left,right,...results]=artwork(t,activity).map(polygon)
    assert.equal(results.length,5)
    const margin=activity==='Lenses'||activity==='Arches' ? .25 : 1e-5
    let count=0
    for(let y=-2.32;y<23;y+=.79) for(let x=-2.21;x<24;x+=.77) {
      const a=left(x,y,margin), b=right(x,y,margin)
      if(a===null || b===null) continue
      assert.deepEqual(results.map(fn=>fn(x,y)),[a&&!b,a&&b,a||b,a!==b,b&&!a],activity+' at '+x+','+y)
      count++
    }
    assert.ok(count>850)
  })
}
