import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

// A stock SDK Activity reads attributes from the simulated package. The
// position in the styleable array and the XML attribute order differ.
const source = `
import android.app.Activity;
import android.content.res.ColorStateList;
import android.content.res.Resources;
import android.content.res.TypedArray;
import android.content.res.XmlResourceParser;
import android.os.Bundle;
import android.util.AttributeSet;
import android.util.TypedValue;
import android.util.Xml;
import android.widget.TextView;
import org.xmlpull.v1.XmlPullParser;
import static android.R.attr.*;

public abstract class Probe extends Activity {
    static final int DRAWABLE = 0x7f080009, TINT = 0x7f060010, COLOR = 0xff3366aa;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        TextView t = new TextView(this);
        try { t.setText(runCase()); } catch (Exception e) { t.setText("unexpected exception"); }
        setContentView(t);
    }
    abstract String runCase() throws Exception;
    XmlResourceParser parser() throws Exception {
        XmlResourceParser p = getResources().getXml(DRAWABLE);
        if (p.next() != XmlPullParser.START_DOCUMENT || p.next() != XmlPullParser.START_TAG) throw new IllegalStateException();
        return p;
    }
}
class Defaults extends Probe {
    String runCase() {
        Resources.Theme theme = getTheme();
        Resources.Theme empty = getResources().newTheme();
        if (theme != getTheme() || empty == theme || theme.getResources() != getResources() ||
            theme.hashCode() != getTheme().hashCode()) return "theme identity";
        empty.setTo(theme);
        TypedValue out = new TypedValue();
        out.data = 123;
        if (empty.resolveAttribute(tint,out,true)) return "absent theme";
        int[] attrs = {name, height, width};
        TypedArray a = theme.obtainStyledAttributes(attrs);
        if (a.length()!=3 || a.getIndexCount()!=0 || a.getResources()!=getResources() ||
            a.hasValue(0) || a.hasValueOrEmpty(1) || a.getType(2)!=0 || a.getValue(2,out) ||
            out.data!=123 || a.peekValue(1)!=null || a.getText(2)!=null || a.getString(1)!=null ||
            a.getResourceId(2,12)!=12 || a.getSourceResourceId(1,43)!=43 ||
            a.getBoolean(0,false) || !a.getBoolean(1,true) ||
            a.getInteger(2,-4)!=-4 || a.getColor(1,11)!=11 || a.getColorStateList(2)!=null ||
            a.getFraction(1,10,10,-4.5f)!=-4.5f || a.getFloat(0,-1.25f)!=-1.25f ||
            a.getDimension(2,5.5f)!=5.5f || a.getLayoutDimension(0,-3)!=-3 ||
            a.getChangingConfigurations()!=0) return "defaults";
        try { a.getLayoutDimension(1, "height"); return "required"; }
        catch (UnsupportedOperationException expected) {}
        a.close();
        try { a.length(); return "use after close"; } catch (RuntimeException expected) {}
        try { a.recycle(); return "double recycle"; } catch (RuntimeException expected) {}
        TypedArray next = obtainStyledAttributes((AttributeSet)null,attrs);
        next.recycle();
        try { next.getInt(1,0); return "use after recycle"; } catch (RuntimeException expected) {}
        try { obtainStyledAttributes((int[])null); return "null"; } catch (NullPointerException expected) {}
        return "ok";
    }
}
class Vector extends Probe {
    String runCase() throws Exception {
        XmlResourceParser p = parser();
        int[] attrs = {name, id, tint, height, width, alpha, autoMirrored, viewportWidth, viewportHeight};
        TypedArray a = getTheme().obtainStyledAttributes(Xml.asAttributeSet(p),attrs,0,0);
        attrs[0]=id;
        if (a.length()!=9 || a.getIndexCount()!=8 || a.getIndex(0)!=0 || a.getIndex(1)!=2 ||
            a.getIndex(7)!=8 || a.hasValue(1) || a.hasValueOrEmpty(1)) return "sparse";
        if (!"Badge".equals(a.getString(0)) || !"Badge".equals(a.getText(0)) ||
            !"Badge".equals(a.getNonResourceString(0))) return "inline";
        if (a.getDimension(4,0)!=31.5f || a.getDimensionPixelOffset(4,0)!=31 ||
            a.getDimensionPixelSize(4,0)!=32 || a.getLayoutDimension(4,"width")!=32 ||
            a.getDimensionPixelOffset(3,-1)!=0 || a.getDimensionPixelSize(3,0)!=1) return "dimension";
        if (a.getFloat(5,0)!=.75f || !a.getBoolean(6,false) || a.getFloat(7,0)!=24 ||
            a.getFloat(8,0)!=16 || a.getInteger(8,0)!=16) return "numeric";
        TypedValue copy = new TypedValue();
        if (!a.getValue(2,copy) || copy.resourceId!=TINT || copy.type!=TypedValue.TYPE_INT_COLOR_ARGB8 ||
            copy.data!=COLOR || a.getResourceId(2,0)!=TINT || a.getColor(2,0)!=COLOR ||
            a.getResourceId(4,19)!=19 || a.getType(2)!=copy.type || a.getSourceResourceId(4,0)!=DRAWABLE ||
            a.getSourceResourceId(2,0)!=DRAWABLE || !p.getPositionDescription().equals(a.getPositionDescription()))
            return "reference";
        TypedValue temp = a.peekValue(4);
        if (temp.type!=TypedValue.TYPE_DIMENSION) return "peek";
        temp.data=0;
        if (a.getDimensionPixelSize(4,-1)!=32 || temp!=a.peekValue(0) ||
            !"Badge".equals(temp.string) || copy.data!=COLOR) return "shared";
        ColorStateList colors = a.getColorStateList(2);
        if (colors.isStateful() || !colors.isOpaque() || colors.getDefaultColor()!=COLOR ||
            colors.getColorForState(new int[]{enabled},1)!=COLOR ||
            colors.withAlpha(0x80).getDefaultColor()!=0x803366aa ||
            ColorStateList.valueOf(0x40332211).isOpaque()) return "colors";
        if (p.next()!=XmlPullParser.START_TAG) return "child";
        TypedArray child = getResources().obtainAttributes(p,new int[]{name, fillColor,pathData});
        p.close();
        if (!"Badge".equals(a.getString(0)) || !"Face".equals(child.getString(0)) ||
            child.getColor(1,0)!=0xff123456 || !"M0,0 L4,8".equals(child.getString(2))) return "snapshot";
        child.recycle();
        a.recycle();
        return "ok";
    }
}
class Retain extends Probe {
    static TypedArray values;
    static TypedValue peek;
    static ColorStateList colors;
    String runCase() throws Exception {
        if (values == null) {
            XmlResourceParser p = parser();
            values = obtainStyledAttributes(p,new int[]{name,tint,width});
            p.close();
            peek = values.peekValue(0);
            colors = values.getColorStateList(1);
        }
        Object[] pressure = new Object[550];
        for (int i=0;i<pressure.length;i++) pressure[i] = new Object();
        if (pressure[0]==pressure[549] || !"Badge".equals(values.getText(0)) ||
            values.getDimensionPixelSize(2,-1)!=32 || values.getColor(1,0)!=COLOR ||
            values.peekValue(0)!=peek || !"Badge".equals(peek.string) || colors.getDefaultColor()!=COLOR)
            return "stale";
        return "ok";
    }
}
class Convert extends Probe {
    String runCase() throws Exception {
        XmlResourceParser p = parser();
        TypedArray a = obtainStyledAttributes(p,new int[]{enabled,gravity,layout_width,tint,
            width,alpha,scaleX,scaleY,autoMirrored,viewportWidth,strokeWidth,fraction},0,0);
        if (!a.getBoolean(0,false) || a.getInt(1,0)!=42 || a.getLayoutDimension(2,0)!=-2 ||
            a.getFloat(10,0)!=-12.5f || a.getFraction(11,10,20,0)!=10f) return "coercion";
        if (!"#ff3366aa".equals(a.getString(3)) || !"12.0dip".equals(a.getString(4)) ||
            !"0.75".equals(a.getString(5)) || !"true".equals(a.getString(8)) ||
            !"24.0".equals(a.getString(9)) || !"50.0%p".equals(a.getString(11))) return "text";
        if (a.hasValue(6) || !a.hasValueOrEmpty(6) || a.getType(6)!=0 || a.hasValueOrEmpty(7) || a.getResourceId(7,99)!=99 || a.getIndexCount()!=11)
            return "empty";
        try { a.getInteger(1,0); return "strict integer"; } catch (UnsupportedOperationException expected) {}
        try { a.getDimension(5,0); return "strict dimension"; } catch (UnsupportedOperationException expected) {}
        try { a.getFloat(0,0); return "bad float"; } catch (NumberFormatException expected) {}
        try { a.getValue(1,null); return "null out"; } catch (NullPointerException expected) {}
        try { a.getInt(-1,0); return "negative"; } catch (IndexOutOfBoundsException expected) {}
        p.close();
        a.recycle();
        return "ok";
    }
}
`

const namespace = 'http://schemas.android.com/apk/res/android'
const attribute = (resourceId,type,data,string) => ({namespace,resourceId,type,data,string})
const vector = {
  name:'vector',line:2,
  attributes:{
    viewportWidth:attribute(16843778,4,0x41c00000),viewportHeight:attribute(16843779,16,16),
    width:attribute(16843097,5,0xc01),height:attribute(16843093,5,0x10000031),
    tint:attribute(16843041,1,0x7f060010),alpha:attribute(16843551,4,0x3f400000),
    autoMirrored:attribute(16843754,18,0xffffffff),name:attribute(16842755,3,0,'Badge'),
    enabled:attribute(16842766,3,0,'TRUE'),gravity:attribute(16842927,3,0,'0x2a'),
    layout_width:attribute(16842996,16,0xfffffffe),strokeWidth:attribute(16843783,3,0,' -1.25e1 '),
    fraction:attribute(16843992,6,0x40000031),scaleX:attribute(16843556,0,1),scaleY:attribute(16843557,1,0),
  },
  children:[{name:'path',line:3,attributes:{
    pathData:attribute(16843781,3,0,'M0,0 L4,8'),fillColor:attribute(16843780,28,0xff123456),
    name:attribute(16842755,3,0,'Face'),
  },children:[]}],
}
let dex
function check(t,activity) {
  const {guest,draw}=runtime(dex??=compileJava(source,31),activity,{
    resourceXML:id=>id===0x7f080009 ? vector : undefined,
    resourceValues:new Map([[0x7f060010,{type:28,data:0xff3366aa}]]),
  })
  t.after(()=>guest.close())
  assert.deepEqual(draw(),['ok'])
  return {guest,draw}
}

test('Android empty themes and arrays provide defaults and enforce recycling',sdkTest,t=>check(t,'Defaults'))
test('Android vector styleables use XML resource IDs, linked colors, dimensions and independent snapshots',sdkTest,t=>check(t,'Vector'))
test('Android typed attributes distinguish coerced, incompatible, missing and empty values',sdkTest,t=>check(t,'Convert'))

test('Android typed snapshots retain values through collection after their XML cursor closes',sdkTest,t=>{
  const {guest,draw}=check(t,'Retain')
  for(let i=0;i<5;i++) {
    guest.configure(phone,i%2===0)
    assert.deepEqual(draw(),['ok'])
  }
})
