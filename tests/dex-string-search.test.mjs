import assert from 'node:assert/strict'
import test from 'node:test'
import { javaFixture, runtime, sdkTest } from './dex-helpers.mjs'

// The desktop JDK and D8 guest execute the same methods. Hash only the
// integer offsets so unpaired surrogate units never cross the text bridge.
const names = ['lanes','slices','scalars','identity','nulls','prefixes','classes','regions','reset','entities']
const checks = String.raw`
class Checks {
    static final String text="a\000b\u7fffa\u8000c\uffff📝a·a\u8000cb📝aaaaaa";
    static int pair(int h, int first, int last) { return (31*h+first)*31+last; }
    static String lanes() {
        int h=0;
        for(int i=0;i<text.length();i++){
            char c=text.charAt(i);
            for(int s=-1;s<=text.length()+1;s++) h=pair(h,text.indexOf(c,s),text.lastIndexOf(c,s));
        }
        return Integer.toString(h);
    }
    static String slices() {
        String[] queries={"","z","a","aaaa","a\u8000c","a\u8000cb","c\uffff📝","📝a","📝aaaaaa","aaaaaab",
                          "b\u7fffa\u8000c\uffff📝","📝a·a\u8000cb📝aa",text,text+"x"};
        int h=17;
        for(String q:queries){
            for(int s=-1;s<=text.length()+1;s++) h=pair(h,text.indexOf(q,s),text.lastIndexOf(q,s));
            h=pair(h,text.startsWith(q)?1:0,text.endsWith(q)?1:0);
        }
        return Integer.toString(h);
    }
    static String scalars(){
        int h=0;
        int[] values={0,-1,0x1f4dd,0x8000,0xd83d,0xdCDD,0xffff,0x10ffff,0x110000};
        int[] starts={Integer.MIN_VALUE,-1,0,8,9,10,13,14,15,Integer.MAX_VALUE};
        for (int value:values) {
            h=pair(h,text.indexOf(value),text.lastIndexOf(value));
            for (int s:starts) h=pair(h,text.indexOf(value,s),text.lastIndexOf(value,s));
        }
        return Integer.toString(h);
    }
    static String identity(){
        String s="a·b·aa·";
        return (s.replace('x','a')==s)+"/"+(s.replace('a','a')==s)+"/"+s.replace('·','!')+"/"
            +s.replace('a','界')+"/"+s.replace('a','!').replace('!','a').equals(s);
    }
    static String nulls(){
        int seen=0;
        try{text.indexOf((String)null);}catch(NullPointerException expected){seen+=1;}
        try{text.lastIndexOf((String)null,3);}catch(NullPointerException expected){seen+=2;}
        try{text.startsWith(null,1);}catch(NullPointerException expected){seen+=4;}
        try{text.endsWith(null);}catch(NullPointerException expected){seen+=8;}
        try{text.contains(null);}catch(NullPointerException expected){seen+=16;}
        return Integer.toString(seen);
    }
    static String prefixes(){
        String[] patterns={"ab","a?b","a*b","a+b","a{0,2}b","a|b","a|","(?:a|b)c","(?=a)a","(?!a)b",
                           "(a(b))","(?i)ab","(?:ab)?c","📝a","[a]b","[a]?b","((a)?b)+","[b]|ac"};
        String s="xx📝abcbcABaaabzab";
        int h=0;
        for(String p:patterns) {
            Matcher m=Pattern.compile(p).matcher(s);
            while(m.find()) h=pair(h,m.start(),m.end());
            h=pair(h,m.replaceAll("#").hashCode(),m.replaceFirst("@").hashCode());
        }
        return Integer.toString(h);
    }
    static String classes(){
        String s="aaAa][~x📝a^a";
        String[] patterns={"[a]+","[^a]+","(?i)[^a]+","[]]+","[^]]+","[^^]+","[a-]+","[\\]]+","[\\u005d]+"};
        int h=0;
        for(String p:patterns) h=31*h+Pattern.compile(p).matcher(s).replaceAll("*").hashCode();
        return Integer.toString(h);
    }
    static String regions(){
        Matcher m=Pattern.compile("([a]b)").matcher("ab📝xabxab").region(2,9);
        String result=m.lookingAt()+"/"+m.find()+"/"+m.start(1)+"/"+m.end(1)+"/"+m.group(1);
        return result+"/"+m.find()+"/"+m.region(2,6).find()+"/"+m.region(2,7).find();
    }
    static String reset(){
        Matcher m=Pattern.compile("x").matcher("x..x..x").region(1,4);
        String result=m.find(5)+"/"+m.start()+"/"+m.regionStart()+"/"+m.regionEnd();
        try{m.find(-1);}catch(IndexOutOfBoundsException e){result+="/negative";}
        try{m.find(8);}catch(IndexOutOfBoundsException e){result+="/past";}
        return result+"/"+m.start();
    }
    static String entities(){
        String s="<p>` + 'a'.repeat(32000) + String.raw` &#39;</p><p>📝</p>";
        String plain=Pattern.compile("<[^>]+>").matcher(s).replaceAll("");
        return plain.length()+"/"+plain.indexOf("&amp;")+"/"+plain.indexOf("&quot;")+"/"
            +plain.indexOf("&#39;")+"/"+plain.indexOf("&nbsp;")+"/"+plain.lastIndexOf("📝");
    }
}`
const android = `
class Excessive extends Activity {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        String source="`+'a'.repeat(4096)+`";
        int value=0;
        for(int i=0;i<7000;i++) value+=source.indexOf(127+(i&7));
        setTitle(Integer.toString(value));
    }
}
class ManyReplacements extends Activity {
    public void onCreate(Bundle state) {
        super.onCreate(state);
        Pattern.compile("[a]").matcher("`+'a'.repeat(4097)+`").replaceAll("");
    }
}`

let fixture
function cases() {
  return fixture ??= javaFixture({imports:'import java.util.regex.*;',checks,names,android})
}
for (const [index,name] of names.entries()) {
  test('UTF-16 search and replacement agree with the JDK · '+name,sdkTest,()=>{
    const {dex,expected}=cases()
    const {draw,guest}=runtime(dex,'Check'+name)
    try {assert.deepEqual(draw(),[expected[index]])} finally {guest.destroy()}
  })
}
test('packed search still charges repeated scans and bounds replacement count',sdkTest,()=>{
  const {dex}=cases()
  assert.throws(()=>runtime(dex,'Excessive'),/DEX work limit exceeded/)
  assert.throws(()=>runtime(dex,'ManyReplacements'),/Java pattern replacement limit exceeded/)
})
