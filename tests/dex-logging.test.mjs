import assert from 'node:assert/strict'
import test from 'node:test'
import { openDex } from '../runtime/android/dex.mjs'
import { byId, metrics } from '../runtime/devices.mjs'
import { javaFixture, phone, runtime, sdkTest } from './dex-helpers.mjs'

const imports = 'import java.util.logging.*;'
const checks = `
class Checks {
    static String seen="";
    static Throwable expected;
    static class Sink extends Handler {
        String tag;
        Sink(String name){ tag=name; }
        public void publish(LogRecord record) {
            seen+=tag;
            if(!isLoggable(record)){ seen+="-"; return; }
            if(record.getLoggerName().equals("sample.transport")) seen+="N";
            if(record.getThrown()!=null && record.getThrown()==expected) seen+="T";
            if(record.getLevel()==Level.FINE) seen+="F";
            if(record.getLevel().intValue()==900) seen+="W";
            if("check".equals(record.getMessage())) seen+="M";
        }
        public void flush(){}
        public void close(){}
    }
    static class Nested extends Sink {
        Nested(String tag){super(tag);}
    }
    static String Basic(){
        seen="";
        Logger logger=Logger.getLogger("sample.transport");
        logger.setUseParentHandlers(false);
        Sink a=new Nested("a"), b=new Sink("b");
        if(a.getLevel()==Level.ALL && logger.getLevel()==null &&
                logger==Logger.getLogger(new String("sample.transport"))) seen+="I";
        logger.setLevel(Level.INFO);
        b.setLevel(Level.WARNING);
        logger.addHandler(a); logger.addHandler(b);
        logger.fine("check");
        logger.log(Level.INFO,"check");
        expected=new IllegalArgumentException();
        logger.log(Level.WARNING,"check",expected);
        logger.setLevel(Level.FINE);
        logger.fine("check");
        logger.removeHandler(a);
        logger.warning("check");
        logger.removeHandler(b);
        logger.setLevel(Level.OFF);
        if(!logger.isLoggable(Level.OFF)) seen+="O";
        return seen;
    }
    static class Gate implements Filter {
        String token;
        int calls;
        Gate(String token){this.token=token;}
        public boolean isLoggable(LogRecord value) {
            seen+=token; calls++;
            return !"quiet".equals(value.getMessage()) && value.getLevel()!=Level.FINEST;
        }
    }
    static String Filters(){
        seen="";
        Logger logger=Logger.getLogger("sample.filters");
        logger.setUseParentHandlers(false);
        logger.setLevel(Level.INFO);
        Gate first=new Gate("F"), second=new Gate("G");
        Sink a=new Sink("a"), b=new Sink("b");
        logger.setFilter(first); a.setFilter(second); a.setLevel(Level.INFO);
        logger.addHandler(a); logger.addHandler(b);
        logger.fine("check"); logger.info("quiet"); logger.info("check");
        logger.setFilter(null); logger.info("quiet");
        logger.setLevel(Level.ALL); logger.finest("check");
        if(first.calls==2 && second.calls==2 && logger.getFilter()==null && a.getFilter()==second) seen+="C";
        return seen;
    }
    static String Hierarchy(){
        seen="";
        Logger leaf=Logger.getLogger("tree.branch.leaf");
        Logger outer=Logger.getLogger("tree");
        Logger similar=Logger.getLogger("tree.bran");
        if(leaf.getParent()==outer && similar.getParent()==outer && outer.getParent()==Logger.getLogger("")) seen+="P";
        outer.setUseParentHandlers(false);
        outer.setLevel(Level.FINE); outer.addHandler(new Sink("o"));
        outer.setFilter(new Gate("unused"));
        leaf.addHandler(new Sink("l")); leaf.fine("check");
        Logger middle=Logger.getLogger("tree.branch");
        if(leaf.getParent()==middle && middle.getParent()==outer && middle.getUseParentHandlers()) seen+="M";
        middle.setLevel(Level.WARNING); middle.addHandler(new Sink("m"));
        leaf.info("check"); leaf.warning("check");
        leaf.setLevel(Level.FINEST); leaf.fine("check");
        leaf.setLevel(null); middle.setUseParentHandlers(false);
        leaf.warning("check"); middle.setLevel(Level.OFF); leaf.severe("check");
        return seen;
    }
    static class Editing extends Handler {
        Logger logger;
        boolean nested;
        Sink next;
        Editing(Logger owner,Sink sink){logger=owner;next=sink;}
        public void publish(LogRecord r) {
            seen+="A";
            if(!nested) {
                nested=true;
                logger.removeHandler(next); logger.addHandler(new Sink("c"));
                logger.info("check");
                r.setMessage("check");
            }
        }
        public void flush(){}
        public void close(){}
    }
    static String Mutation(){
        seen="";
        Logger logger=Logger.getLogger("sample.changes"); logger.setUseParentHandlers(false);
        Sink sink=new Sink("b");
        Handler first=new Editing(logger,sink);
        logger.addHandler(first); logger.addHandler(sink); logger.addHandler(sink);
        Handler[] before=logger.getHandlers();
        if(before.length==3 && before[0]==first && before[1]==sink && before[2]==sink) seen+="S";
        before[0]=null;
        logger.info("start");
        logger.removeHandler(first); logger.removeHandler(null); logger.info("check");
        if(logger.getHandlers().length==2 && logger.getHandlers()[0]==sink) seen+="E";
        return seen;
    }
    static class Faulty extends Handler implements Filter {
        public boolean isLoggable(LogRecord r){throw new IllegalArgumentException();}
        public void publish(LogRecord r){throw new ArithmeticException();}
        public void flush(){}
        public void close(){}
    }
    static String Errors(){
        seen="";
        Logger logger=Logger.getLogger("sample.errors"); logger.setUseParentHandlers(false);
        Handler a=new Sink("a");
        Faulty x=new Faulty();
        logger.addHandler(a); logger.addHandler(x); logger.addHandler(new Sink("b"));
        logger.setFilter(x);
        try {logger.warning("check");} catch(IllegalArgumentException expected){seen+="F";}
        logger.setFilter(null);
        try {logger.info("check");} catch(ArithmeticException expected){seen+="P";}
        logger.removeHandler(x);
        a.setFilter(x);
        try {logger.info("check");} catch(IllegalArgumentException expected){seen+="H";}
        a.setFilter(null);
        logger.info("check");
        try {a.setLevel(null);}catch(NullPointerException expected){seen+="L";}
        try {logger.addHandler(null);}catch(NullPointerException expected){seen+="A";}
        try {logger.log((LogRecord)null);}catch(NullPointerException expected){seen+="R";}
        try {Logger.getLogger(null);}catch(NullPointerException expected){seen+="N";}
        return seen;
    }
    static String Records(){
        seen="";
        Logger logger=Logger.getLogger("sample.records"); logger.setUseParentHandlers(false);
        logger.addHandler(new Sink("h"));
        LogRecord record=new LogRecord(Level.INFO,"first");
        if(record.getLevel()==Level.INFO && record.getMessage().equals("first") && record.getLoggerName()==null &&
                record.getThrown()==null && record.getParameters()==null) seen+="B";
        expected=new ArithmeticException();
        record.setLevel(Level.WARNING); record.setThrown(expected); record.setLoggerName("sample.transport");
        Object[] parameters={"value"};
        record.setParameters(parameters);
        if(record.getParameters()==parameters) seen+="P";
        record.setMessage("check");
        logger.log(record);
        try {new LogRecord(null,"no");}catch(NullPointerException expected){seen+="N";}
        try {record.setLevel(null);}catch(NullPointerException expected){seen+="L";}
        return seen;
    }
    static String Persist(){
        seen="";
        Logger owner=Logger.getLogger("persist"); owner.setUseParentHandlers(false);
        Logger logger=Logger.getLogger("persist.leaf");
        if(owner.getHandlers().length==0) {
            owner.addHandler(new Sink("s")); owner.setLevel(Level.FINE); logger.setFilter(new Gate("g"));
        }
        logger.fine("check");
        return seen;
    }
}`

const cases = {
  Basic:'multiple inherited handlers receive the original level, logger, throwable and message',
  Filters:'logger and handler filters run at their own level boundaries',
  Hierarchy:'late parents inherit levels and receive records without reapplying their filters',
  Mutation:'duplicate registrations and edits during reentrant publication use ordered snapshots',
  Errors:'guest exceptions unwind to the logging call and cancel the remaining handlers',
  Records:'guest-created records preserve identity, edits and parameters',
  Persist:'the guest logger directory keeps handlers and filters across collection and recreation',
}
const names = Object.keys(cases)
let fixture
for(const [name,title] of Object.entries(cases)) test('Java logging matches the JDK when '+title,sdkTest,t=>{
  fixture ??=javaFixture({imports,checks,names,android,minApi:26})
  const {guest,draw}=runtime(fixture.dex,'Check'+name)
  t.after(()=>guest.close())
  const expected=fixture.expected[names.indexOf(name)]
  assert.deepEqual(draw(),[expected])
  if(name==='Persist'){
    const wide=metrics(byId.get('galaxy-z-fold8'),true,false)
    for(let i=0;i<32;i++){
      assert.equal(guest.configure(i%2?phone:wide,false),true)
      assert.deepEqual(draw(),[expected])
    }
  }
})

const android = `
class Capture extends Handler {
    static java.lang.ref.WeakReference<LogRecord> weak;
    static java.lang.ref.WeakReference<Throwable> error;
    public void publish(LogRecord record) {
        weak=new java.lang.ref.WeakReference<>(record);
        error=new java.lang.ref.WeakReference<>(record.getThrown());
    }
    public void flush(){}
    public void close(){}
}
class Privacy extends Activity {
    Object churn;
    public void onCreate(Bundle state) {
        super.onCreate(state);
        String result="retained";
        Logger logger=Logger.getLogger("fixture.isolated");
        logger.setUseParentHandlers(false);
        if(Capture.weak==null && logger.getHandlers().length==0) {
            for(int i=0;i<350;i++) logger.info("private");
            logger.addHandler(new Capture());
            result="fresh";
        } else if(Capture.weak!=null && Capture.weak.get()==null && Capture.error.get()==null &&
                  logger.getHandlers().length==1) result="released";
        logger.log(Level.INFO,"private",new IllegalArgumentException("guest"));
        for(int i=0;i<750;i++) churn=new Object();
        TextView label=new TextView(this);
        label.setText(result); setContentView(label);
    }
}
`
test('Logging keeps handlers scoped to a VM, releases records and writes nothing to host log or storage',sdkTest,t=>{
  fixture ??=javaFixture({imports,checks,names,android,minApi:26})
  let writes=0
  const unexpected=()=>writes++
  for(const key of ['log','info','warn','error','debug','trace']) t.mock.method(console,key,unexpected)
  const wide=metrics(byId.get('galaxy-z-fold8'),true,false)
  for(let attempt=0;attempt<2;attempt++){
    const output=[]
    const guest=openDex(fixture.dex,{android:{activity:'Privacy',target:35},bundle:'example.logging',title:'Test'},{
      measure:(text,size)=>text.length*size/2, box(){}, control(){}, label:text=>output.push(text),
    },undefined,undefined,{save:unexpected,invalid:unexpected})
    t.after(()=>guest.close())
    guest.configure(phone,false)
    guest.render()
    assert.deepEqual(output,['fresh'])
    output.length=0
    guest.configure(wide,false)
    guest.render()
    assert.deepEqual(output,['released'])
  }
  assert.equal(writes,0)
})
