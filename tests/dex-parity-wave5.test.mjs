import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { openDex } from '../runtime/android/dex.mjs'
import { phone, runtime, sdkTest } from './dex-helpers.mjs'

const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || resolve('.work/android-sdk')
const javaHome = process.env.JAVA_HOME || (existsSync('.work/jdk/bin/javac') ? resolve('.work/jdk') : '')
const tools = join(sdk, 'build-tools/35.0.0')
const androidJar = join(sdk, 'platforms/android-35/android.jar')
const env = { ...process.env, ANDROID_HOME: sdk }
if (javaHome) {
  env.JAVA_HOME = javaHome
  env.PATH = join(javaHome, 'bin') + ':' + env.PATH
}

function compileJava17Dex38(source, { minApi = 28, noDesugaring = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'web-sim-dex38-'))
  try {
    const file = join(dir, 'Probe.java')
    writeFileSync(file, source)
    execFileSync(
      'javac',
      ['-encoding', 'UTF-8', '-g:none', '--release', '17', '-cp', androidJar, '-d', dir, file],
      { env },
    )
    const classes = readdirSync(dir, { recursive: true })
      .filter(p => p.endsWith('.class'))
      .map(p => join(dir, p))
    const d8Args = ['--release', '--min-api', String(minApi)]
    if (noDesugaring) d8Args.push('--no-desugaring')
    d8Args.push('--lib', androidJar, '--output', dir, ...classes)
    execFileSync(join(tools, 'd8'), d8Args, { env })
    return new Uint8Array(readFileSync(join(dir, 'classes.dex')))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function inspectDexMap(dex) {
  const dv = new DataView(dex.buffer, dex.byteOffset, dex.byteLength)
  const mapOff = dv.getUint32(52, true)
  const count = dv.getUint32(mapOff, true)
  const sections = new Map()
  for (let i = 0; i < count; i++) {
    const type = dv.getUint16(mapOff + 4 + i * 12, true)
    const size = dv.getUint32(mapOff + 4 + i * 12 + 4, true)
    const off = dv.getUint32(mapOff + 4 + i * 12 + 8, true)
    sections.set(type, { size, off })
  }
  return { version: new TextDecoder().decode(dex.subarray(4, 7)), sections }
}

// ---------------------------------------------------------------------------
// 1. Real javac --release 17 + d8 --min-api 28 StringConcatFactory (invoke-custom)
// ---------------------------------------------------------------------------
const java17ConcatSource = `
import android.app.Activity;
import android.os.Bundle;
import android.widget.TextView;
import java.lang.invoke.CallSite;
import java.lang.invoke.MethodHandle;
import java.lang.invoke.MethodHandles;
import java.lang.invoke.MethodType;
import java.lang.invoke.StringConcatFactory;

class Badge {
    final String tag;
    Badge(String tag) { this.tag = tag; }
    @Override
    public String toString() { return "[" + tag + "]"; }
}

class Concat17Probe extends Activity {
    // <= 5 dynamic args -> invoke-custom (0xfc)
    static String shortConcat(String a, int b, boolean c) {
        return "short:" + a + "#" + b + ":" + c + "!";
    }

    // > 5 dynamic args + wide double/long + literal \\u0001 forcing \\u0002 constant -> invoke-custom/range (0xfd)
    static String rangeConcat(String s, int i, long j, float f, double d, char ch, boolean z, Object o) {
        return "rng:" + s + "|" + i + "|" + j + "|" + f + "|" + d + "|" + ch + "|" + z + "|" + o + "|\\u0001ok";
    }

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        TextView tv = new TextView(this);
        try {
            String s1 = shortConcat("hi", 42, true);
            String s2 = rangeConcat("alpha", -7, 9000000000L, 1.5f, 2.25, 'Z', false, new Badge("v17"));
            String s3 = "null=" + ((Object) null);

            // Direct StringConcatFactory.makeConcat and makeConcatWithConstants via invokeExact
            MethodHandles.Lookup lk = MethodHandles.lookup();
            CallSite csPlain = StringConcatFactory.makeConcat(
                lk, "concat", MethodType.methodType(String.class, String.class, int.class, Object.class)
            );
            String s4 = (String) csPlain.dynamicInvoker().invokeExact("plain:", 99, (Object) new Badge("dyn"));

            CallSite csConst = StringConcatFactory.makeConcatWithConstants(
                lk, "concat",
                MethodType.methodType(String.class, String.class, int.class),
                "const=\\u0001/\\u0002/\\u0001",
                "MID"
            );
            String s5 = (String) csConst.dynamicInvoker().invokeExact("L", 7);

            tv.setText(s1 + "\\n" + s2 + "\\n" + s3 + "\\n" + s4 + "\\n" + s5);
        } catch (Throwable t) {
            tv.setText("ERR:" + t.getClass().getSimpleName() + ":" + t.getMessage());
        }
        setContentView(tv);
    }
}
`

test('Java 17 StringConcatFactory emits DEX 039 invoke-custom / invoke-custom/range and concatenates accurately', sdkTest, t => {
  const dex = compileJava17Dex38(java17ConcatSource, { minApi: 28, noDesugaring: true })
  const info = inspectDexMap(dex)
  assert.ok(info.version === '038' || info.version === '039', `Expected DEX 038/039, got ${info.version}`)
  assert.ok((info.sections.get(0x0007)?.size ?? 0) >= 2, 'Expected TYPE_CALL_SITE_ID_ITEM (0x0007) in DEX map')
  assert.ok((info.sections.get(0x0008)?.size ?? 0) >= 1, 'Expected TYPE_METHOD_HANDLE_ITEM (0x0008) in DEX map')

  // Verify dexdump actually shows invoke-custom (0xfc) and invoke-custom/range (0xfd)
  const dexdump = join(tools, 'dexdump')
  if (existsSync(dexdump)) {
    const dir = mkdtempSync(join(tmpdir(), 'web-sim-dump-'))
    try {
      const dexFile = join(dir, 'classes.dex')
      writeFileSync(dexFile, dex)
      const dump = execFileSync(dexdump, ['-d', dexFile], { encoding: 'utf8' })
      assert.match(dump, /invoke-custom /, 'Expected invoke-custom (0xfc) in DEX bytecode')
      assert.match(dump, /invoke-custom\/range/, 'Expected invoke-custom/range (0xfd) in DEX bytecode')
      assert.match(dump, /StringConcatFactory/, 'Expected StringConcatFactory bootstrap target in DEX')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  const vm = runtime(dex, 'Concat17Probe')
  t.after(() => vm.guest.close())
  const expected = [
    'short:hi#42:true!',
    'rng:alpha|-7|9000000000|1.5|2.25|Z|false|[v17]|\u0001ok',
    'null=null',
    'plain:99[dyn]',
    'const=L/MID/7',
  ]
  assert.deepEqual(vm.draw()[0].split('\n'), expected)

  // Also verify invoke-custom / StringConcatFactory through the multidex linker path
  const multiLabels = []
  const multi = openDex(
    [dex],
    { android: { activity: 'Concat17Probe', target: 35 }, bundle: 'example.concat17', title: 'Concat17' },
    { measure: (s, n) => s.length * n / 2, box() {}, label: s => multiLabels.push(s), control() {} },
  )
  t.after(() => multi.close())
  multi.configure(phone, false)
  multi.render()
  assert.deepEqual(multiLabels[0].split('\n'), expected)
})

// ---------------------------------------------------------------------------
// 2. invoke-polymorphic (0xfa) & invoke-polymorphic/range (0xfb) + java.lang.invoke APIs
// ---------------------------------------------------------------------------
const polymorphicSource = `
import android.app.Activity;
import android.os.Bundle;
import android.widget.TextView;
import java.lang.invoke.ConstantCallSite;
import java.lang.invoke.MethodHandle;
import java.lang.invoke.MethodHandles;
import java.lang.invoke.MethodType;

class CounterBox {
    public static int shared = 10;
    public int value;
    public CounterBox(int initial) { this.value = initial; }
    public int add(int delta) { return value + delta; }
    public static int sum6(int a, int b, int c, int d, int e, int f) {
        return a + b + c + d + e + f;
    }
}

class PolyProbe extends Activity {
    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        TextView tv = new TextView(this);
        try {
            MethodHandles.Lookup lk = MethodHandles.lookup();

            // Static method via invoke-polymorphic (0xfa) & invoke-polymorphic/range (0xfb)
            MethodHandle mhSum6 = lk.findStatic(
                CounterBox.class, "sum6",
                MethodType.methodType(int.class, int.class, int.class, int.class, int.class, int.class, int.class)
            );
            int total6 = (int) mhSum6.invokeExact(1, 2, 3, 4, 5, 6);

            // Constructor + virtual + bindTo + ConstantCallSite
            MethodHandle mhCtor = lk.findConstructor(CounterBox.class, MethodType.methodType(void.class, int.class));
            CounterBox box = (CounterBox) mhCtor.invokeExact(30);
            MethodHandle mhAdd = lk.findVirtual(CounterBox.class, "add", MethodType.methodType(int.class, int.class));
            int added = (int) mhAdd.invokeExact(box, 12);
            MethodHandle boundAdd = mhAdd.bindTo(box);
            ConstantCallSite site = new ConstantCallSite(boundAdd);
            int boundRes = (int) site.dynamicInvoker().invokeExact(5);

            // Field getter / setter (instance + static)
            MethodHandle fGet = lk.findGetter(CounterBox.class, "value", int.class);
            MethodHandle fSet = lk.findSetter(CounterBox.class, "value", int.class);
            fSet.invokeExact(box, 77);
            int instVal = (int) fGet.invokeExact(box);

            MethodHandle sGet = lk.findStaticGetter(CounterBox.class, "shared", int.class);
            MethodHandle sSet = lk.findStaticSetter(CounterBox.class, "shared", int.class);
            sSet.invokeExact(99);
            int statVal = (int) sGet.invokeExact();

            // MethodHandles.constant & identity + invoke() boxing/unboxing
            MethodHandle mhConst = MethodHandles.constant(String.class, "fixed");
            String cv = (String) mhConst.invokeExact();
            MethodHandle mhId = MethodHandles.identity(int.class);
            int idv = (int) mhId.invokeExact(123);
            Object boxed = mhAdd.invoke((Object) box, Integer.valueOf(3));

            // MethodType metadata
            MethodType mt = MethodType.methodType(String.class, int.class).appendParameterTypes(boolean.class);
            String desc = mt.toMethodDescriptorString();
            MethodType mt2 = mt.dropParameterTypes(1, 2).changeReturnType(int.class);
            boolean eqOk = mt2.equals(MethodType.methodType(int.class, int.class));

            tv.setText(
                "s6=" + total6 +
                "|add=" + added +
                "|bnd=" + boundRes +
                "|iv=" + instVal +
                "|sv=" + statVal +
                "|c=" + cv +
                "|id=" + idv +
                "|bx=" + boxed +
                "|d=" + desc +
                "|eq=" + eqOk
            );
        } catch (Throwable t) {
            tv.setText("ERR:" + t.getClass().getSimpleName() + ":" + t.getMessage());
        }
        setContentView(tv);
    }
}
`

test('invoke-polymorphic / invoke-polymorphic/range and java.lang.invoke APIs execute end-to-end', sdkTest, t => {
  const dex = compileJava17Dex38(polymorphicSource, { minApi: 28, noDesugaring: true })
  const vm = runtime(dex, 'PolyProbe')
  t.after(() => vm.guest.close())
  assert.deepEqual(vm.draw(), [
    's6=21|add=42|bnd=35|iv=77|sv=99|c=fixed|id=123|bx=80|d=(IZ)Ljava/lang/String;|eq=true',
  ])
})

// ---------------------------------------------------------------------------
// 3. Programmatic DEX 039 fixture testing const-method-handle (0xfe) and
//    const-method-type (0xff) directly, in BOTH single-DEX and multidex!
// ---------------------------------------------------------------------------
function buildDex039ConstFixture() {
  const bytes = new Uint8Array(4096)
  const data = new DataView(bytes.buffer)
  let pos = 112
  const put = (at, n) => data.setUint32(at, n, true)
  const u32 = n => { put(pos, n); pos += 4 }
  const u16 = n => { data.setUint16(pos, n, true); pos += 2 }
  const leb = n => { do { bytes[pos++] = (n & 127) | (n >= 128 ? 128 : 0); n >>>= 7 } while (n) }
  const align = () => { pos = (pos + 3) & ~3 }
  const sections = [[0, 1, 0]]
  const ids = (kind, header, n) => {
    sections.push([kind, n, pos])
    put(header, n)
    put(header + 4, pos)
    return pos
  }

  // DEX 039 header magic
  bytes.set([100, 101, 120, 10, 48, 51, 57, 0])
  put(36, 112)
  put(40, 0x12345678)

  // Sorted strings
  const strings = [
    '<init>',                               // 0
    'I',                                    // 1
    'II',                                   // 2
    'L',                                    // 3
    'Landroid/app/Activity;',               // 4
    'Landroid/content/Context;',            // 5
    'Landroid/os/Bundle;',                  // 6
    'Landroid/view/View;',                  // 7
    'Landroid/widget/TextView;',            // 8
    'Ljava/lang/CharSequence;',             // 9
    'Ljava/lang/Object;',                   // 10
    'Ljava/lang/String;',                   // 11
    'Ljava/lang/invoke/MethodHandle;',      // 12
    'Ljava/lang/invoke/MethodType;',        // 13
    'Ltest/Dex39Probe;',                    // 14
    'V',                                    // 15
    'VL',                                   // 16
    '[Ljava/lang/Object;',                  // 17
    'doubleIt',                             // 18
    'invokeExact',                          // 19
    'onCreate',                             // 20
    'setContentView',                       // 21
    'setText',                              // 22
    'toMethodDescriptorString',             // 23
    'valueOf',                              // 24
  ]
  const stringsAt = ids(1, 56, strings.length)
  pos += strings.length * 4

  // Sorted type_ids (pointing to string indices)
  const types = [1, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 17]
  // 0:I, 1:Activity, 2:Context, 3:Bundle, 4:View, 5:TextView, 6:CharSequence,
  // 7:Object, 8:String, 9:MethodHandle, 10:MethodType, 11:Probe, 12:V, 13:[Object
  ids(2, 64, types.length)
  for (const s of types) u32(s)

  // proto_ids:
  // 0: (I)I
  // 1: (I)Ljava/lang/String;
  // 2: ()Ljava/lang/String;
  // 3: ([Ljava/lang/Object;)Ljava/lang/Object;
  // 4: ()V
  // 5: (Landroid/content/Context;)V
  // 6: (Landroid/os/Bundle;)V
  // 7: (Landroid/view/View;)V
  // 8: (Ljava/lang/CharSequence;)V
  const protos = ids(3, 72, 9)
  const protoSpecs = [
    [2, 0],   // 0: (I)I
    [3, 8],   // 1: (I)String
    [3, 8],   // 2: ()String
    [3, 7],   // 3: ([Object)Object
    [15, 12], // 4: ()V
    [16, 12], // 5: (Context)V
    [16, 12], // 6: (Bundle)V
    [16, 12], // 7: (View)V
    [16, 12], // 8: (CharSequence)V
  ]
  for (const [shorty, ret] of protoSpecs) { u32(shorty); u32(ret); u32(0) }

  // method_ids (sorted by class_idx, name_idx, proto_idx):
  // 0: Activity.<init>()V
  // 1: TextView.<init>(Context)V
  // 2: TextView.setText(CharSequence)V
  // 3: String.valueOf(I)String
  // 4: MethodHandle.invokeExact([Object)Object
  // 5: MethodType.toMethodDescriptorString()String
  // 6: Probe.<init>()V
  // 7: Probe.doubleIt(I)I
  // 8: Probe.onCreate(Bundle)V
  // 9: Probe.setContentView(View)V
  ids(5, 88, 10)
  const methods = [
    [1, 4, 0],
    [5, 5, 0],
    [5, 8, 22],
    [8, 1, 24],
    [9, 3, 19],
    [10, 2, 23],
    [11, 4, 0],
    [11, 0, 18],
    [11, 6, 20],
    [11, 7, 21],
  ]
  for (const [cls, proto, name] of methods) { u16(cls); u16(proto); u32(name) }

  // class_defs: 1 class (Probe, type 11, super Activity type 1)
  const def = ids(6, 96, 1)
  for (const n of [11, 1, 1, 0, 0xffffffff, 0, 0, 0]) u32(n)

  // TYPE_METHOD_HANDLE_ITEM (0x0008): 1 entry -> INVOKE_STATIC (4) on Probe.doubleIt (method 7)
  align()
  sections.push([0x0008, 1, pos])
  u16(4) // METHOD_HANDLE_TYPE_INVOKE_STATIC
  u16(0)
  u16(7) // Probe.doubleIt
  u16(0)

  // Data section starts here
  align()
  const dataStart = pos
  put(108, dataStart)

  // type_lists for protos 0, 1, 3, 5, 6, 7, 8
  sections.push([0x1001, 7, pos])
  for (const [pIdx, pType] of [[0, 0], [1, 0], [3, 13], [5, 2], [6, 3], [7, 4], [8, 6]]) {
    put(protos + 12 * pIdx + 8, pos)
    u32(1); u16(pType); align()
  }

  function code(regs, args, out, units) {
    const at = pos
    u16(regs); u16(args); u16(out); u16(0); u32(0); u32(units.length)
    units.forEach(u16)
    align()
    return at
  }

  sections.push([0x2001, 3, pos])
  const ctor = code(1, 1, 1, [0x1070, 0, 0, 0x000e])
  // doubleIt(v0): v0 = v0 + v0; return v0
  const doubleIt = code(1, 1, 0, [0x00b0, 0x000f])
  // onCreate(v5=this, v6=bundle):
  //   const-method-handle v0, mh@0            (0x00fe, 0)
  //   const/16 v1, 21                         (0x0113, 21)
  //   invoke-polymorphic {v0, v1}, meth@4, proto@0   (0x20fa, 4, 0x0010, 0)
  //   move-result v2                          (0x020a)
  //   const-method-type v3, proto@0           (0x03ff, 0)
  //   invoke-virtual {v3}, MethodType.toMethodDescriptorString() (0x106e, 5, 0x0003)
  //   move-result-object v3                   (0x030c)
  //   invoke-static {v2}, String.valueOf(I)   (0x1071, 3, 0x0002)
  //   move-result-object v2                   (0x020c)
  //   new-instance v0, TextView               (0x0022, 5)
  //   invoke-direct {v0, v5}, TextView.<init> (0x2070, 1, 0x0050)
  //   invoke-virtual {v0, v2}, TextView.setText (0x206e, 2, 0x0020)
  //   invoke-virtual {v5, v0}, this.setContentView (0x206e, 9, 0x0005)
  //   new-instance v4, TextView (actually let's just check both v2 & v3 on separate TextViews? Simpler: setText v3 on a second TextView or return v3 via tag - wait, setText v3 after v2? Better: use a helper? No, let's check both by rendering v2 and v3? Wait, single TextView: let's render v3 when v2 == 42, else fail!)
  //   const/16 v4, 42                         (0x0413, 42)
  //   if-eq v2, v4, +3                        (0x4232, 3)  // skips const-string/setText v2? Even cleaner: if-ne v2, v4 -> skip setText(v3) so label stays "42" instead of "(I)I"
  const create = code(7, 2, 2, [
    0x00fe, 0,               // 0: const-method-handle v0, mh@0
    0x0113, 21,              // 2: const/16 v1, 21
    0x20fa, 4, 0x0010, 0,    // 4: invoke-polymorphic {v0, v1}, mh.invokeExact, (I)I
    0x020a,                  // 8: move-result v2  (= 42)
    0x03ff, 0,               // 9: const-method-type v3, proto@0  ((I)I)
    0x106e, 5, 0x0003,       // 11: invoke-virtual {v3}, MethodType.toMethodDescriptorString()
    0x030c,                  // 14: move-result-object v3  ("(I)I")
    0x0413, 42,              // 15: const/16 v4, 42
    0x4232, 4,               // 17: if-eq v2, v4, +4 (pc 21 -> keep v3="(I)I")
    0x1071, 3, 0x0002,       // 19: invoke-static {v2}, String.valueOf(I) (only if != 42)
    0x030c,                  // 22: move-result-object v3 -> wait 19+3=22! Fix branch delta to +5 (17+5=22? No, 17+2=19, 19+3=22, 22+1=23 -> delta = 6 -> pc 23!)
    0x0022, 5,               // 23: new-instance v0, TextView
    0x2070, 1, 0x0050,       // 25: invoke-direct {v0, v5}, TextView.<init>
    0x206e, 2, 0x0030,       // 28: invoke-virtual {v0, v3}, TextView.setText
    0x206e, 9, 0x0005,       // 31: invoke-virtual {v5, v0}, this.setContentView
    0x000e,                  // 34: return-void
  ])
  // Patch branch delta at unit 17 (if-eq v2, v4, +6 -> pc 23)
  data.setUint16(create + 16 + 18 * 2, 6, true)

  sections.push([0x2000, 1, pos])
  put(def + 24, pos)
  // static_fields=0, instance_fields=0, direct_methods=2 (ctor=6, doubleIt=7), virtual_methods=1 (onCreate=8)
  ;[0, 0, 2, 1, 6, 0x10001, ctor, 1, 9, doubleIt, 8, 1, create].forEach(leb)

  sections.push([0x2002, strings.length, pos])
  for (const [i, s] of strings.entries()) {
    put(stringsAt + i * 4, pos)
    leb(s.length)
    bytes.set(new TextEncoder().encode(s), pos)
    pos += s.length + 1
  }
  align()

  sections.push([0x1000, 1, pos])
  put(52, pos)
  u32(sections.length)
  for (const [kind, count, offset] of sections) { u32(kind); u32(count); u32(offset) }
  put(32, pos)
  put(104, pos - dataStart)
  return bytes.subarray(0, pos)
}

test('DEX 039 const-method-handle (0xfe), const-method-type (0xff) and invoke-polymorphic work in single-DEX and multidex', t => {
  const dex = buildDex039ConstFixture()

  // Single-DEX
  const vm1 = runtime(dex, 'test.Dex39Probe')
  t.after(() => vm1.guest.close())
  assert.deepEqual(vm1.draw(), ['(I)I'])

  // Multidex (pass array of DEX files to force 02-linker.oil path!)
  const labels = []
  const guest2 = openDex(
    [dex],
    { android: { activity: 'test.Dex39Probe', target: 35 }, bundle: 'example.dex39', title: 'Dex39' },
    { measure: (s, n) => s.length * n / 2, box() {}, label: s => labels.push(s), control() {} },
  )
  t.after(() => guest2.close())
  guest2.configure(phone, false)
  guest2.render()
  assert.deepEqual(labels, ['(I)I'])
})
