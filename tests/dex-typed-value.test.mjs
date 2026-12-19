import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

const source = `
import android.app.Activity;
import android.content.res.Resources;
import android.os.Bundle;
import android.util.DisplayMetrics;
import android.util.TypedValue;
import android.widget.TextView;
import static android.util.TypedValue.*;

public abstract class Probe extends Activity {
    static final int ALIAS=0x7f010001, SECOND=ALIAS+1, ANSWER=ALIAS+2, DIST=ALIAS+3,
        FRACTION=ALIAS+4, TINT=ALIAS+5, SCALE=ALIAS+6, LABEL=ALIAS+7, TITLE=ALIAS+8;
    abstract String run(Resources r, TypedValue v);
    public void onCreate(Bundle state) {
        super.onCreate(state);
        TextView t = new TextView(this);
        t.setText(run(getResources(),new TypedValue()));
        setContentView(t);
    }
}
class Units extends Probe {
    String run(Resources r, TypedValue v) {
        DisplayMetrics metrics = r.getDisplayMetrics();
        v.type = TYPE_DIMENSION;
        v.data = 0xc01;
        if (v.getDimension(metrics)!=31.5f || v.getComplexUnit()!=COMPLEX_UNIT_DIP ||
            complexToFloat(v.data)!=12f || complexToDimension(v.data,metrics)!=31.5f ||
            complexToDimensionPixelSize(v.data,metrics)!=32 || complexToDimensionPixelOffset(v.data,metrics)!=31 ||
            !"12.0dip".equals(v.coerceToString())) return "dip";
        int small = 0xf0000031;
        if (complexToDimensionPixelOffset(small,metrics)!=0 || complexToDimensionPixelSize(small,metrics)!=-1 ||
            complexToDimensionPixelSize(0,metrics)!=0) return "rounding";
        v.type=TYPE_FRACTION;
        v.data=0x40000031;
        if (v.getFraction(10,20)!=10 || complexToFraction(v.data-1,10,20)!=5 ||
            !"50.0%p".equals(v.coerceToString())) return "fraction";
        DisplayMetrics d = new DisplayMetrics();
        d.density=2; d.scaledDensity=3; d.xdpi=144;
        if (applyDimension(COMPLEX_UNIT_PT,8,d)!=16 || applyDimension(COMPLEX_UNIT_IN,1,d)!=144 ||
            applyDimension(COMPLEX_UNIT_SP,5,d)!=15 || applyDimension(COMPLEX_UNIT_PX,5,d)!=5 ||
            deriveDimension(COMPLEX_UNIT_IN,288,d)!=2 || deriveDimension(COMPLEX_UNIT_PT,16,d)!=8 ||
            convertDimensionToPixels(COMPLEX_UNIT_DIP,2,d)!=4 ||
            convertPixelsToDimension(COMPLEX_UNIT_SP,6,d)!=2) return "scale";
        d.density=0;
        if (deriveDimension(COMPLEX_UNIT_DIP,4,d)!=0 || applyDimension(23,4,d)!=0) return "invalid units";
        try { deriveDimension(23,4,d); return "invalid inverse"; } catch (IllegalArgumentException expected) {}
        return "ok";
    }
}
class Coerce extends Probe {
    String run(Resources r, TypedValue v) {
        v.type=TYPE_STRING; v.string="🧭"; v.data=11; v.resourceId=LABEL; v.density=480; v.assetCookie=7;
        v.sourceResourceId=SECOND; v.changingConfigurations=12;
        TypedValue copy = new TypedValue();
        copy.sourceResourceId=ALIAS; copy.changingConfigurations=42;
        copy.setTo(v);
        v.string="edited";
        if (!"🧭".equals(copy.coerceToString()) || copy.data!=11 || copy.resourceId!=LABEL ||
            copy.density!=480 || copy.assetCookie!=7 || copy.sourceResourceId!=ALIAS ||
            copy.changingConfigurations!=42 || coerceToString(TYPE_STRING,1)!=null) return "copy";
        try { copy.setTo(null); return "copy null"; } catch (NullPointerException expected) {}
        v.type=TYPE_INT_COLOR_ARGB8; v.data=0xff3366aa;
        if (!v.isColorType() || !"#ff3366aa".equals(v.coerceToString()) ||
            !"0xffffffff".equals(coerceToString(TYPE_INT_HEX,-1)) || !"-19".equals(coerceToString(TYPE_INT_DEC,-19)) ||
            !"false".equals(coerceToString(TYPE_INT_BOOLEAN,0)) || !"true".equals(coerceToString(TYPE_INT_BOOLEAN,-1)) ||
            !"@42".equals(coerceToString(TYPE_REFERENCE,42)) || !"?5".equals(coerceToString(TYPE_ATTRIBUTE,5)) ||
            coerceToString(TYPE_NULL,0)!=null) return "integer";
        v.type=TYPE_FLOAT; v.data=Float.floatToRawIntBits(1994964.75f);
        if (v.isColorType() || v.getFloat()!=1994964.75f || !"1994964.8".equals(v.coerceToString()) ||
            !"1.2621775E-29".equals(coerceToString(TYPE_FLOAT,260046848)) ||
            !"-0.0".equals(coerceToString(TYPE_FLOAT,0x80000000)) ||
            !"NaN".equals(coerceToString(TYPE_FLOAT,0x7fc00001))) return "float";
        return "ok";
    }
}
class Named extends Probe {
    String run(Resources r, TypedValue v) {
        String pkg = "example.probe";
        if (r.getIdentifier("example.probe:integer/alias",null,null)!=ALIAS ||
            r.getIdentifier("integer/value","string",pkg)!=ANSWER || r.getIdentifier("value","integer",pkg)!=ANSWER ||
            r.getIdentifier("other:integer/value","integer",pkg)!=0 || r.getIdentifier("value","integer",null)!=0 ||
            r.getIdentifier("bad","integer",pkg)!=0 || r.getIdentifier("android:id/content",null,pkg)!=android.R.id.content ||
            r.getIdentifier("123",null,"other")!=123 || r.getIdentifier("2147483648",null,pkg)!=0 ||
            !"example.probe:integer/alias".equals(r.getResourceName(ALIAS))) return "identifier";
        try { r.getIdentifier(null,"integer",pkg); return "null identifier"; } catch (NullPointerException expected) {}
        r.getValue(ALIAS,v,false);
        if (v.type!=TYPE_REFERENCE || v.data!=SECOND || v.resourceId!=ALIAS) return "unresolved";
        r.getValue("example.probe:integer/alias",v,true);
        if (v.type!=TYPE_INT_DEC || v.data!=42 || v.resourceId!=ANSWER || v.string!=null ||
            r.getInteger(ALIAS)!=42 || !r.getBoolean(ALIAS)) return "resolved";
        r.getValueForDensity(LABEL,480,v,true);
        if (!"Label".equals(v.string) || v.type!=TYPE_STRING || v.resourceId!=LABEL || v.density!=480) return "label";
        r.getValue(TITLE,v,true);
        if (!"Title".equals(v.string) || v.resourceId!=TITLE || v.density!=0) return "strings";
        if (r.getDimension(DIST)!=31.5f || r.getDimensionPixelOffset(DIST)!=31 || r.getDimensionPixelSize(DIST)!=32 ||
            r.getFraction(FRACTION,6,8)!=4 || r.getFloat(SCALE)!=.5f || r.getColor(TINT,getTheme())!=0xff00aa99 ||
            r.getColorStateList(TINT,getTheme()).getDefaultColor()!=0xff00aa99) return "scalar";
        return "ok";
    }
}
class Missing extends Probe {
    String run(Resources r, TypedValue v) {
        v.data=123;
        try { r.getValue(ALIAS,v,true); return "cycle"; } catch (Resources.NotFoundException expected) {}
        try { r.getValue("example.probe:string/absent",v,true); return "missing"; } catch (Resources.NotFoundException expected) {}
        try { r.getValue(ANSWER,null,true); return "null out"; } catch (NullPointerException expected) {}
        try { r.getInteger(LABEL); return "wrong type"; } catch (Resources.NotFoundException expected) {}
        try { r.getValue(500,v,true); return "long chain"; } catch (Resources.NotFoundException expected) {}
        if (v.data!=123) return "modified";
        r.getValue(502,v,true);
        return v.data==99 ? "ok" : "short chain";
    }
}
class Selected extends Probe {
    String run(Resources r, TypedValue v) {
        r.getValue(ALIAS,v,true);
        return v.coerceToString().toString();
    }
}
`

const id = 0x7f010001
const resourceNames = new Map([[id,['integer','alias']],[id+2,['integer','value']]])
const base = [
  {type:1,data:id+1},{type:7,data:id+2},{type:16,data:42},{type:5,data:0xc01},
  {type:6,data:0x40000031},{type:28,data:0xff00aa99},{type:4,data:0x3f000000},
  {type:3,data:3,string:'Label',density:480},
].map((value,i)=>[id+i,value])
let dex
function open(t,activity,resourceValues=new Map(base)) {
  const app = runtime(dex??=compileJava(source,34),activity,{
    resourceNames,resourceValues,strings:new Map([[id+8,'Title'],[id,'must not escape a cycle']]),
  })
  t.after(()=>app.guest.close())
  return app
}
test('Android TypedValue converts signed dimensions, fractions, scale and inverse units',sdkTest,t=>{
  assert.deepEqual(open(t,'Units').draw(),['ok'])
})
test('Android TypedValue snapshots and primitive text preserve data and float precision',sdkTest,t=>{
  assert.deepEqual(open(t,'Coerce').draw(),['ok'])
})
test('Resources resolves package-local names, raw and chained references and typed scalars',sdkTest,t=>{
  assert.deepEqual(open(t,'Named').draw(),['ok'])
})
test('Resources rejects invalid types, missing entries, cycles and deep chains before writing output',sdkTest,t=>{
  const entries = new Map(base)
  entries.set(id+1,{type:1,data:id})
  for(let i=500;i<533;i++) entries.set(i,{type:1,data:i+1})
  entries.set(533,{type:16,data:99})
  assert.deepEqual(open(t,'Missing',entries).draw(),['ok'])
})
test('Selected value tables are task-scoped and refreshed on a configuration change',sdkTest,t=>{
  const entries = new Map(base)
  const a = open(t,'Selected',entries)
  entries.set(id+2,{type:16,data:96})
  const b = open(t,'Selected')
  a.guest.configure(phone,true)
  assert.deepEqual(a.draw(),['96'])
  assert.deepEqual(b.draw(),['42'])
})
