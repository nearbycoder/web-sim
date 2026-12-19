import assert from 'node:assert/strict'
import test from 'node:test'
import { compileJava, phone, runtime, sdkTest } from './dex-helpers.mjs'

const source = `
import android.app.Activity;
import android.content.res.Resources;
import android.content.res.XmlResourceParser;
import android.os.Bundle;
import android.util.AttributeSet;
import android.util.Xml;
import android.widget.TextView;
import org.xmlpull.v1.XmlPullParser;
import org.xmlpull.v1.XmlPullParserException;
import static org.xmlpull.v1.XmlPullParser.*;

public abstract class Probe extends Activity {
    static final int XML=0x7f030001, ALIAS=XML+1, SIZE=XML+2;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        TextView t = new TextView(this);
        try { t.setText(run(getResources())); }
        catch (Exception unexpected) { t.setText("unexpected error"); }
        setContentView(t);
    }
    abstract String run(Resources r) throws Exception;
    XmlResourceParser open(Resources r) throws Exception {
        XmlResourceParser x = r.getXml(XML);
        if (x.next()!=START_DOCUMENT || x.next()!=START_TAG) throw new IllegalStateException();
        return x;
    }
}
class Tree extends Probe {
    String run(Resources r) throws Exception {
        XmlResourceParser p = r.getLayout(ALIAS);
        XmlResourceParser q = r.getAnimation(XML);
        if (p.getEventType()!=START_DOCUMENT || p.getDepth()!=0 || p.getAttributeCount()!=-1 ||
            p.getName()!=null || p.getText()!=null || !p.getFeature(FEATURE_PROCESS_NAMESPACES) ||
            p.next()!=START_DOCUMENT || p.nextTag()!=START_TAG) return "start";
        p.require(START_TAG,"urn:root","panel");
        if (p.getDepth()!=1 || !"urn:root".equals(p.getNamespace()) || p.getLineNumber()!=3 ||
            p.getColumnNumber()!=-1 || !"Binary XML file line #3".equals(p.getPositionDescription()) ||
            p.getTextCharacters(null)!=null || q.getDepth()!=0) return "root";
        if (p.nextToken()!=START_TAG || !"caption".equals(p.getName()) || !"".equals(p.getNamespace()) ||
            p.getDepth()!=2 || p.next()!=TEXT || p.getDepth()!=2 || p.getLineNumber()!=6 ||
            p.getName()!=null || p.getAttributeCount()!=-1 || !"Hi 🌙".equals(p.getText())) return "text";
        int[] offsets = {-1,-1};
        char[] chars = p.getTextCharacters(offsets);
        if (offsets[0]!=0 || offsets[1]!=5 || !"Hi 🌙".equals(new String(chars,offsets[0],offsets[1]))) return "utf16";
        if (p.nextTag()!=END_TAG || p.getDepth()!=2 || !"caption".equals(p.getName()) ||
            p.nextTag()!=START_TAG || !"empty".equals(p.getName()) || !"".equals(p.nextText()) ||
            p.nextTag()!=END_TAG || p.getDepth()!=1 || !"panel".equals(p.getName()) ||
            p.next()!=END_DOCUMENT || p.getDepth()!=0 || p.next()!=END_DOCUMENT) return "end";
        if (q.next()!=START_DOCUMENT || q.nextTag()!=START_TAG || q.nextTag()!=START_TAG ||
            !"Hi 🌙".equals(q.nextText()) || q.getEventType()!=END_TAG) return "independent";
        p.close(); q.close(); q.close();
        if (q.next()!=END_DOCUMENT) return "closed";
        return "ok";
    }
}
class Attributes extends Probe {
    String run(Resources r) throws Exception {
        XmlResourceParser p = open(r);
        AttributeSet a = Xml.asAttributeSet(p);
        if (a!=p || a.getAttributeCount()!=11 || !"mode".equals(a.getAttributeName(1)) ||
            !"urn:a".equals(p.getAttributeNamespace(1)) || !"".equals(p.getAttributeNamespace(0)) ||
            a.getAttributeNameResource(1)!=android.R.attr.name || !"CDATA".equals(p.getAttributeType(0)) ||
            p.isAttributeDefault(1) || !"strict".equals(a.getAttributeValue(1)) ||
            !"local".equals(a.getAttributeValue(null,"mode")) || !"strict".equals(a.getAttributeValue("urn:a","mode")) ||
            a.getAttributeValue("urn:b","mode")!=null) return "namespace";
        if (!"12.0dip".equals(a.getAttributeValue(2)) || !"raw-source".equals(a.getAttributeValue(3)) ||
            !"0.75".equals(a.getAttributeValue(null,"scale")) || !"@42".equals(a.getAttributeValue(5)) ||
            !"#ff112233".equals(a.getAttributeValue(6)) || !"true".equals(a.getAttributeValue(7))) return "typed text";
        String[] modes = {"other","strict","strict"};
        if (a.getAttributeListValue("urn:a","mode",modes,-1)!=1 || a.getAttributeListValue(0,modes,5)!=5 ||
            a.getAttributeListValue(3,modes,-1)!=10 || a.getAttributeIntValue(3,-1)!=10 ||
            a.getAttributeUnsignedIntValue(null,"count",7)!=10 || !a.getAttributeBooleanValue(7,false) ||
            a.getAttributeResourceValue(5,0)!=42 || a.getAttributeFloatValue(4,0)!=.75f) return "conversion";
        if (a.getAttributeFloatValue(null,"unknown",.25f)!=.25f || a.getAttributeIntValue(null,"size",60)!=60 ||
            a.getAttributeResourceValue(null,"scale",9)!=9 || a.getAttributeBooleanValue(null,"mode",false) ||
            a.getAttributeListValue(null,"missing",modes,8)!=8) return "defaults";
        if (a.getIdAttributeResourceValue(-1)!=15 || !"@15".equals(a.getIdAttribute()) ||
            !"card".equals(a.getClassAttribute()) || a.getStyleAttribute()!=17) return "specials";
        p.close();
        return "ok";
    }
}
class Errors extends Probe {
    String run(Resources r) throws Exception {
        try { r.getXml(SIZE); return "not XML"; } catch (Resources.NotFoundException expected) {}
        try { r.getXml(91); return "missing"; } catch (Resources.NotFoundException expected) {}
        XmlResourceParser p = open(r);
        try { p.getAttributeValue(-1); return "negative"; } catch (IndexOutOfBoundsException expected) {}
        try { p.getAttributeNameResource(11); return "too large"; } catch (IndexOutOfBoundsException expected) {}
        try { p.getAttributeFloatValue(3,2); return "float"; } catch (RuntimeException expected) {}
        try { p.setFeature("unsupported",true); return "feature"; } catch (XmlPullParserException expected) {}
        try { p.require(START_TAG,"urn:other","panel"); return "namespace"; } catch (XmlPullParserException expected) {}
        try { p.nextText(); return "nested"; } catch (XmlPullParserException expected) {}
        try { p.nextTag(); return "expected tag"; } catch (XmlPullParserException expected) {}
        if (p.getEventType()!=TEXT) return "event";
        try { p.getTextCharacters(new int[1]); return "short"; } catch (ArrayIndexOutOfBoundsException expected) {}
        p.close();
        return "ok";
    }
}
class RetainXml extends Probe {
    static XmlResourceParser parser;
    String run(Resources r) throws Exception {
        if (parser==null) parser=open(r);
        Object[] pressure=new Object[550];
        for(int i=0;i<pressure.length;i++) pressure[i]=new Object();
        if (pressure[0]==pressure[549] || parser.getDepth()!=1 || !"panel".equals(parser.getName()) ||
            !"card".equals(parser.getClassAttribute()) || !"strict".equals(parser.getAttributeValue("urn:a","mode")) ||
            !"raw-source".equals(parser.getAttributeValue(3))) return "stale";
        return "ok";
    }
}
class Boundary extends Probe {
    String run(Resources r) throws Exception {
        XmlResourceParser p = open(r);
        String value = p.getAttributeValue(null,"field255");
        p.close();
        return value;
    }
}
`
const id = 0x7f030001
const resourceValues = new Map([
  [id,{type:3,data:5,string:'res/xml/panel.xml'}],
  [id+1,{type:1,data:id}],[id+2,{type:5,data:0xc01}],
])
const root = {
  name:'panel',namespace:'urn:root',line:3,
  attributeList:[
    {name:'mode',type:3,data:1,string:'local'},
    {name:'mode',namespace:'urn:a',resourceId:16842755,type:3,data:2,string:'strict'},
    {name:'size',type:5,data:0xc01},{name:'count',type:16,data:10,raw:'raw-source'},
    {name:'scale',type:4,data:0x3f400000},{name:'target',type:1,data:42},
    {name:'color',type:28,data:0xff112233},{name:'enabled',type:18,data:0xffffffff},
    {name:'id',type:1,data:15},{name:'class',type:3,data:3,string:'card'},
    {name:'style',type:2,data:17},
  ],
  children:[{name:'caption',line:5,children:[{name:'#text',line:6,text:'Hi 🌙'}]},{name:'empty',line:7}],
}
let dex
function open(t,activity,tree=root) {
  const app = runtime(dex??=compileJava(source,31),activity,{resourceValues,resourceXML:key=>key===id ? tree : undefined})
  t.after(()=>app.guest.close())
  return app
}
test('XmlResourceParser keeps independent alias and direct cursors, depth, lines and UTF-16 text',sdkTest,t=>{
  assert.deepEqual(open(t,'Tree').draw(),['ok'])
})
test('AttributeSet distinguishes namespaces, raw and typed values and named defaults',sdkTest,t=>{
  assert.deepEqual(open(t,'Attributes').draw(),['ok'])
})
test('Binary XML reports missing resources, invalid ranges and unexpected events to guest catches',sdkTest,t=>{
  assert.deepEqual(open(t,'Errors').draw(),['ok'])
})
test('Live XML nodes and attribute links survive Android heap collection',sdkTest,t=>{
  const app = open(t,'RetainXml')
  for(let i=0;i<5;i++) {
    app.guest.configure(phone,i%2===0)
    assert.deepEqual(app.draw(),['ok'])
  }
})
test('XML import checks structural depth, node and attribute limits before use',sdkTest,t=>{
  const attributeList = Array.from({length:256},(_,i)=>({name:'field'+i,type:16,data:i}))
  assert.deepEqual(open(t,'Boundary',{name:'root',attributeList}).draw(),['255'])
  assert.throws(()=>open(t,'Boundary',{name:'root',attributeList:[...attributeList,attributeList[0]]}),/Invalid XML attribute/)
  assert.throws(()=>open(t,'Boundary',{name:'#text',text:'bad'}),/Invalid XML element/)
  let nested = {name:'leaf'}
  for(let i=0;i<64;i++) nested={name:'branch',children:[nested]}
  assert.throws(()=>open(t,'Boundary',nested),/Android XML tree limit exceeded/)
  assert.throws(()=>open(t,'Boundary',{name:'root',children:Array(2048).fill({name:'leaf'})}),/Android XML tree limit exceeded/)
})
