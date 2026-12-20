import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const SCRIPT = resolve('scripts/prepare-games.py')

function runPy(code, payload = {}) {
  const runner = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("prepare_games", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
payload = json.loads(sys.argv[2])
${code}
`
  const out = execFileSync('python3', ['-c', runner, SCRIPT, JSON.stringify(payload)], {
    encoding: 'utf8',
  })
  return out.trim() ? JSON.parse(out) : null
}

function makeHostSandbox(adaptedJs, { hasProbe = true, search = '?scale=1.5&w=640&h=360&muted=1' } = {}) {
  const calls = { createArgs: null, glAttrs: null, insetsCount: 0, saveCount: 0, suspended: 0, resumed: 0, frames: 0 }
  const probe = hasProbe ? { style: { padding: '' } } : null
  const gl = { kind: 'webgl2' }
  const canvas = {
    width: 0,
    height: 0,
    focus() {},
    addEventListener() {},
    getContext(type, attrs) {
      if (type === 'webgl2') {
        calls.glAttrs = attrs
        return gl
      }
      return {
        clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
        save() {}, restore() {}, translate() {}, arc() {}, fill() {}, clip() {},
        rotate() {}, ellipse() {},
      }
    },
  }
  const noopEl = {
    hidden: false,
    textContent: '',
    style: { setProperty() {} },
    classList: { add() {}, remove() {} },
    setAttribute() {},
    addEventListener() {},
    getContext: canvas.getContext,
    width: 1200,
    height: 360,
  }
  const elements = {
    canvas,
    probe,
    boot: noopEl,
    road: noopEl,
    ball: noopEl,
    message: noopEl,
    retry: noopEl,
  }
  class FakeAudioContext {
    constructor() { this.state = 'running' }
    suspend() { this.state = 'suspended'; calls.suspended++; return Promise.resolve() }
    resume() { this.state = 'running'; calls.resumed++; return Promise.resolve() }
  }
  const win = {
    AudioContext: FakeAudioContext,
    WebAssembly: {},
    WebGL2RenderingContext: function WebGL2RenderingContext() {},
    DecompressionStream: function DecompressionStream() {},
    fetch: async () => ({ ok: true }),
    simFrame: () => { calls.frames++ },
  }
  const ctx = {
    window: win,
    location: { protocol: 'http:', search },
    URLSearchParams,
    Headers,
    Response,
    devicePixelRatio: 2,
    innerWidth: 1280,
    innerHeight: 720,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    getComputedStyle: () => ({ paddingLeft: '10px', paddingTop: '20px', paddingRight: '10px', paddingBottom: '0px' }),
    requestAnimationFrame() {},
    setTimeout() {},
    addEventListener() {},
    console: { info() {}, warn() {}, error(e) { throw e instanceof Error ? e : new Error(String(e)) } },
    Element: { prototype: {} },
    navigator: {},
    build: {
      loader: 'Build/web.loader.js',
      size: 100,
      packed: 100,
      config: { dataUrl: 'Build/web.data', frameworkUrl: 'Build/web.framework.js', codeUrl: 'Build/web.wasm' },
    },
    document: {
      activeElement: null,
      hidden: false,
      fullscreenElement: null,
      pointerLockElement: null,
      getElementById: id => elements[id] ?? null,
      createElement: () => ({}),
      body: {
        append(script) {
          queueMicrotask(() => script.onload?.())
        },
      },
      addEventListener() {},
    },
    createUnityInstance: async (targetCanvas, config) => {
      calls.createArgs = config
      if (!win.simGL) targetCanvas.getContext('webgl2', config.webglContextAttributes)
      const instance = {
        Module: { devicePixelRatio: config.devicePixelRatio },
        SendMessage(obj, method) {
          if (method === 'Insets') calls.insetsCount++
          if (method === 'Write') calls.saveCount++
        },
      }
      return instance
    },
  }
  runInNewContext(adaptedJs, ctx)
  return { win, canvas, probe, gl, calls }
}

test('prepare-games.py declares valid pinned GitHub Unity game entries including IPA-backed Big Tangle', () => {
  const games = runPy(`
rows = []
for key, repo, prefix, tag, hashes in mod.GAMES:
    rows.append({
        "key": key,
        "repo": repo,
        "prefix": prefix,
        "tag": tag,
        "hashes": hashes,
        "iosAsset": mod.find_ios_asset(hashes),
    })
print(json.dumps(rows))
`)
  assert.ok(games.length >= 3)
  const byKey = new Map(games.map(g => [g.key, g]))
  for (const key of ['traffic', 'mitts', 'tangle']) {
    assert.ok(byKey.has(key), `missing expected game entry ${key}`)
  }
  for (const g of games) {
    assert.match(g.key, /^[a-z0-9-]+$/)
    assert.match(g.tag, /^v\d+\.\d+\.\d+$/)
    assert.ok(g.hashes['Android.apk'], `${g.key} must pin Android.apk`)
    assert.ok(g.hashes['Web.zip'], `${g.key} must pin Web.zip`)
    assert.ok(g.iosAsset === 'iOS-Simulator.zip' || g.iosAsset.endsWith('.ipa'))
    for (const [asset, digest] of Object.entries(g.hashes)) {
      assert.match(digest, /^[0-9a-f]{64}$/, `${g.key} ${asset} digest must be 64-hex SHA-256`)
    }
  }
  assert.equal(byKey.get('traffic').repo, 'there-was-traffic')
  assert.equal(byKey.get('traffic').iosAsset, 'iOS-Simulator.zip')
  assert.equal(byKey.get('mitts').repo, 'hot-mitts')
  assert.equal(byKey.get('mitts').iosAsset, 'iOS-Simulator.zip')
  assert.equal(byKey.get('tangle').repo, 'big-tangle')
  assert.equal(byKey.get('tangle').tag, 'v1.1.0')
  assert.equal(byKey.get('tangle').iosAsset, 'iOS-unsigned.ipa')
})

test('read_ios_metadata extracts Info.plist from both iOS-Simulator.zip and unsigned .ipa archives', async t => {
  const work = await mkdtemp(join(tmpdir(), 'web-sim-ios-meta-'))
  t.after(() => rm(work, { recursive: true, force: true }))

  const results = runPy(`
import plistlib, struct
from pathlib import Path
from zipfile import ZipFile

work = Path(payload["work"])
macho = struct.pack("<II", 0xFEEDFACF, 0x0100000C) + b"\\x00" * 16

sim_zip = work / "SampleSim-iOS-Simulator.zip"
with ZipFile(sim_zip, "w") as z:
    z.writestr("SampleSim.app/Info.plist", plistlib.dumps({
        "CFBundleDisplayName": "Sample Sim",
        "CFBundleIdentifier": "com.nearbycoder.samplesim",
        "CFBundleShortVersionString": "1.2.3",
        "CFBundleExecutable": "SampleSim",
        "DTPlatformName": "iphonesimulator",
        "MinimumOSVersion": "16.0",
        "UISupportedInterfaceOrientations": [
            "UIInterfaceOrientationPortrait",
            "UIInterfaceOrientationLandscapeLeft",
        ],
    }))
    z.writestr("SampleSim.app/SampleSim", macho)

ipa_path = work / "BigTangle-iOS-unsigned.ipa"
with ZipFile(ipa_path, "w") as z:
    z.writestr("Payload/BigTangle.app/Info.plist", plistlib.dumps({
        "CFBundleDisplayName": "Big Tangle",
        "CFBundleIdentifier": "com.nearbycoder.bigtangle",
        "CFBundleShortVersionString": "1.1.0",
        "CFBundleExecutable": "BigTangle",
        "DTPlatformName": "iphoneos",
        "MinimumOSVersion": "16.0",
        "UISupportedInterfaceOrientations": [
            "UIInterfaceOrientationLandscapeLeft",
            "UIInterfaceOrientationLandscapeRight",
        ],
    }))
    z.writestr("Payload/BigTangle.app/BigTangle", macho)

alt_ipa = work / "AltPrefix-iOS-unsigned.ipa"
with ZipFile(alt_ipa, "w") as z:
    z.writestr("Payload/InnerGame.app/Info.plist", plistlib.dumps({
        "CFBundleName": "Inner Game",
        "CFBundleIdentifier": "com.nearbycoder.inner",
        "CFBundleShortVersionString": "2.0.0",
        "CFBundleExecutable": "InnerGame",
        "DTPlatformName": "iphoneos",
        "MinimumOSVersion": "17.0",
        "UISupportedInterfaceOrientations": ["UIInterfaceOrientationLandscapeRight"],
    }))
    z.writestr("Payload/InnerGame.app/InnerGame", macho)

print(json.dumps({
    "sim": mod.read_ios_metadata(sim_zip, "SampleSim", "v1.2.3"),
    "ipa": mod.read_ios_metadata(ipa_path, "BigTangle", "v1.1.0"),
    "alt": mod.read_ios_metadata(alt_ipa, "DifferentPrefix", "v2.0.0"),
}))
`, { work })

  assert.equal(results.sim.title, 'Sample Sim')
  assert.equal(results.sim.bundle, 'com.nearbycoder.samplesim')
  assert.equal(results.sim.version, '1.2.3')
  assert.equal(results.sim.iosMin, '16.0')
  assert.equal(results.sim.landscapeOnly, false)
  assert.equal(results.sim.platform, 'iphonesimulator')

  assert.equal(results.ipa.title, 'Big Tangle')
  assert.equal(results.ipa.bundle, 'com.nearbycoder.bigtangle')
  assert.equal(results.ipa.version, '1.1.0')
  assert.equal(results.ipa.iosMin, '16.0')
  assert.equal(results.ipa.landscapeOnly, true)
  assert.equal(results.ipa.platform, 'iphoneos')

  assert.equal(results.alt.title, 'Inner Game')
  assert.equal(results.alt.bundle, 'com.nearbycoder.inner')
  assert.equal(results.alt.iosMin, '17.0')
  assert.equal(results.alt.landscapeOnly, true)
})

test('read_ios_metadata rejects wrong platform, bad Mach-O, version mismatch, traversal, and symlinks', async t => {
  const work = await mkdtemp(join(tmpdir(), 'web-sim-ios-reject-'))
  t.after(() => rm(work, { recursive: true, force: true }))

  const outcomes = runPy(`
import plistlib, stat, struct
from pathlib import Path
from zipfile import ZipFile, ZipInfo

work = Path(payload["work"])
good_macho = struct.pack("<II", 0xFEEDFACF, 0x0100000C) + b"\\x00" * 8
bad_macho = struct.pack("<II", 0xFEEDFACF, 0x01000007) + b"\\x00" * 8

def make_archive(name, entries, symlink=None):
    p = work / name
    with ZipFile(p, "w") as z:
        for k, v in entries.items():
            z.writestr(k, v)
        if symlink:
            zi = ZipInfo(symlink)
            zi.create_system = 3
            zi.external_attr = (stat.S_IFLNK | 0o777) << 16
            z.writestr(zi, "/etc/passwd")
    return p

base_plist = lambda **over: plistlib.dumps({
    "CFBundleDisplayName": "Test",
    "CFBundleIdentifier": "com.nearbycoder.test",
    "CFBundleShortVersionString": "1.0.0",
    "CFBundleExecutable": "Test",
    "DTPlatformName": "iphoneos",
    "MinimumOSVersion": "16.0",
    "UISupportedInterfaceOrientations": ["UIInterfaceOrientationLandscapeLeft"],
    **over,
})

cases = {
    "ipa_with_sim_platform": make_archive("bad-plat.ipa", {
        "Payload/Test.app/Info.plist": base_plist(DTPlatformName="iphonesimulator"),
        "Payload/Test.app/Test": good_macho,
    }),
    "sim_with_ios_platform": make_archive("bad-sim-plat.zip", {
        "Test.app/Info.plist": base_plist(DTPlatformName="iphoneos"),
        "Test.app/Test": good_macho,
    }),
    "bad_macho_cpu": make_archive("bad-cpu.ipa", {
        "Payload/Test.app/Info.plist": base_plist(),
        "Payload/Test.app/Test": bad_macho,
    }),
    "version_mismatch": make_archive("bad-ver.ipa", {
        "Payload/Test.app/Info.plist": base_plist(CFBundleShortVersionString="9.9.9"),
        "Payload/Test.app/Test": good_macho,
    }),
    "exe_traversal": make_archive("bad-exe.ipa", {
        "Payload/Test.app/Info.plist": base_plist(CFBundleExecutable="../evil"),
        "Payload/Test.app/Test": good_macho,
    }),
    "member_traversal": make_archive("bad-member.ipa", {
        "Payload/Test.app/Info.plist": base_plist(),
        "Payload/Test.app/Test": good_macho,
        "Payload/../escape.txt": b"nope",
    }),
    "symlink_entry": make_archive("bad-symlink.ipa", {
        "Payload/Test.app/Info.plist": base_plist(),
        "Payload/Test.app/Test": good_macho,
    }, symlink="Payload/Test.app/link"),
}

out = {}
for name, path in cases.items():
    try:
        mod.read_ios_metadata(path, "Test", "v1.0.0")
        out[name] = "ACCEPTED"
    except ValueError as err:
        out[name] = str(err)
print(json.dumps(out))
`, { work })

  for (const [name, msg] of Object.entries(outcomes)) {
    assert.notEqual(msg, 'ACCEPTED', `case ${name} should have been rejected`)
  }
  assert.match(outcomes.ipa_with_sim_platform, /DTPlatformName/)
  assert.match(outcomes.sim_with_ios_platform, /DTPlatformName/)
  assert.match(outcomes.bad_macho_cpu, /Mach-O/)
  assert.match(outcomes.version_mismatch, /version/)
  assert.match(outcomes.exe_traversal, /CFBundleExecutable/)
  assert.match(outcomes.member_traversal, /Unsafe path/)
  assert.match(outcomes.symlink_entry, /Symlink/)
})

test('extract_web_bundle strips prefix safely and rejects path traversal and symlinks', async t => {
  const work = await mkdtemp(join(tmpdir(), 'web-sim-web-zip-'))
  t.after(() => rm(work, { recursive: true, force: true }))

  const res = runPy(`
import stat
from pathlib import Path
from zipfile import ZipFile, ZipInfo

work = Path(payload["work"])
good_zip = work / "Good-Web.zip"
with ZipFile(good_zip, "w") as z:
    z.writestr("Good-Web/index.html", "<!doctype html>")
    z.writestr("Good-Web/Build/web.loader.js", "console.log(1)")

good_out = work / "out-good"
web_root = mod.extract_web_bundle(good_zip, "Good", good_out)
good_files = sorted(str(p.relative_to(web_root)) for p in web_root.rglob("*") if p.is_file())

bad_members = {
    "escape_parent": "../manifest.json",
    "escape_prefixed": "Good-Web/../manifest.json",
    "escape_deep": "../../etc/passwd",
    "absolute_path": "/tmp/evil.txt",
    "backslash_path": "Good-Web/sub\\\\..\\\\evil.txt",
}
rejected = {}
for name, member in bad_members.items():
    zp = work / f"{name}.zip"
    with ZipFile(zp, "w") as z:
        z.writestr(member, "evil")
    out = work / f"out-{name}"
    try:
        mod.extract_web_bundle(zp, "Good", out)
        rejected[name] = "ACCEPTED"
    except ValueError as err:
        rejected[name] = str(err)

sym_zip = work / "symlink.zip"
with ZipFile(sym_zip, "w") as z:
    zi = ZipInfo("Good-Web/link.js")
    zi.create_system = 3
    zi.external_attr = (stat.S_IFLNK | 0o777) << 16
    z.writestr(zi, "/etc/passwd")
try:
    mod.extract_web_bundle(sym_zip, "Good", work / "out-symlink")
    rejected["symlink"] = "ACCEPTED"
except ValueError as err:
    rejected["symlink"] = str(err)

print(json.dumps({"good_files": good_files, "rejected": rejected}))
`, { work })

  assert.deepEqual(res.good_files, ['Build/web.loader.js', 'index.html'])
  for (const [name, msg] of Object.entries(res.rejected)) {
    assert.notEqual(msg, 'ACCEPTED', `malicious zip case ${name} should be rejected`)
  }
  await assert.rejects(stat(join(work, 'out-escape_prefixed', 'manifest.json')))
  await assert.rejects(stat(join(work, 'out-escape_parent', 'manifest.json')))
})

test('verify_web_build validates Unity loader, framework, WASM magic, and packed/raw data files', async t => {
  const work = await mkdtemp(join(tmpdir(), 'web-sim-verify-'))
  t.after(() => rm(work, { recursive: true, force: true }))

  const res = runPy(`
import gzip
from pathlib import Path

work = Path(payload["work"])

def build_fixture(name, *, wasm=b"\\x00asm\\x01\\x00\\x00\\x00", packed=True, pack_bytes=None, code_url="Build/web.wasm", include_icon=True):
    root = work / name
    (root / "Build").mkdir(parents=True, exist_ok=True)
    if include_icon:
        (root / "icons").mkdir(parents=True, exist_ok=True)
        (root / "icons/icon-192.png").write_bytes(b"\\x89PNG\\r\\n\\x1a\\n")
    (root / "page.js").write_text("console.log('ok')")
    (root / "Build/web.loader.js").write_text("// loader")
    (root / "Build/web.framework.js").write_text("// framework")
    (root / "Build/web.wasm").write_bytes(wasm)
    if packed:
        (root / "Build/web.data.pack").write_bytes(gzip.compress(b"data") if pack_bytes is None else pack_bytes)
    else:
        (root / "Build/web.data").write_bytes(b"raw-data")
    (root / "index.html").write_text(f'''
      <script>
        window.build = {{
          loader: "Build/web.loader.js",
          config: {{
            dataUrl: "Build/web.data",
            frameworkUrl: "Build/web.framework.js",
            codeUrl: "{code_url}"
          }}
        }}
      </script>
    ''')
    return root

ok_packed = mod.verify_web_build(build_fixture("ok-packed", packed=True))
ok_raw = mod.verify_web_build(build_fixture("ok-raw", packed=False))

errors = {}
for name, kwargs in [
    ("bad_wasm", {"wasm": b"NOTWASM"}),
    ("bad_gzip", {"packed": True, "pack_bytes": b"not-gzip"}),
    ("missing_icon", {"include_icon": False}),
    ("traversal_code_url", {"code_url": "../secret.wasm"}),
]:
    try:
        mod.verify_web_build(build_fixture(name, **kwargs))
        errors[name] = "ACCEPTED"
    except ValueError as err:
        errors[name] = str(err)

print(json.dumps({"ok_packed": ok_packed, "ok_raw": ok_raw, "errors": errors}))
`, { work })

  assert.equal(res.ok_packed.codeUrl, 'Build/web.wasm')
  assert.equal(res.ok_raw.dataUrl, 'Build/web.data')
  assert.match(res.errors.bad_wasm, /WebAssembly magic/)
  assert.match(res.errors.bad_gzip, /gzip magic/)
  assert.match(res.errors.missing_icon, /icon-192\.png/)
  assert.match(res.errors.traversal_code_url, /Unsafe WebGL asset/)
})

test('adapt_web_host adapts both classic WebGL2 and modern webglContextAttributes hosts cleanly', async () => {
  const classicSource = `
'use strict'
const $ = id => document.getElementById(id)
const canvas = $('canvas')
let game = null
const sharp = () => 1
function insets() { if (game) game.SendMessage('App', 'Insets', $('probe').style.padding) }
const save = () => { if (game) game.SendMessage('App', 'Write') }
function failed(e) { throw e }
async function start() {
  const gl = canvas.getContext('webgl2', { alpha: true })
  game = await createUnityInstance(canvas, { ...build.config, devicePixelRatio: sharp() })
  window.game = game
  insets()
}
start().catch(failed)
`

  const modernSource = `
'use strict'
const $ = id => document.getElementById(id)
const canvas = $('canvas')
const sharp = () => 1
function failed(e) { throw e }
async function start() {
  const game = await createUnityInstance(canvas, { ...build.config, devicePixelRatio: sharp(), webglContextAttributes: { alpha: false, antialias: false } })
  window.game = game
}
start().catch(failed)
`

  const adapted = runPy(`
bad = None
try:
    mod.adapt_web_host("const sharp = () => 1; createUnityInstance(canvas, { ...build.config, }); start().catch(failed)")
except ValueError as err:
    bad = str(err)
print(json.dumps({
    "classic": mod.adapt_web_host(payload["classic"]),
    "modern": mod.adapt_web_host(payload["modern"]),
    "bad": bad,
}))
`, { classic: classicSource, modern: modernSource })

  assert.match(adapted.bad, /missing WebGL2 context hook/)

  // Verify classic host execution (ThereWasTraffic / HotMitts style)
  const classic = makeHostSandbox(adapted.classic, { hasProbe: true })
  await new Promise(r => setTimeout(r, 10))
  assert.equal(classic.canvas.width, 640)
  assert.equal(classic.canvas.height, 360)
  assert.equal(classic.win.simScale, 1.5)
  assert.equal(classic.win.simGL, classic.gl)
  assert.equal(classic.calls.glAttrs.preserveDrawingBuffer, true)
  assert.equal(classic.calls.createArgs.matchWebGLToCanvasSize, false)
  classic.calls.createArgs.postMainLoop()
  assert.equal(classic.calls.frames, 1)
  classic.win.simResize(2, '12px 0px 0px 0px', 800, 600)
  assert.equal(classic.probe.style.padding, '12px 0px 0px 0px')
  assert.equal(classic.canvas.width, 800)
  assert.equal(classic.canvas.height, 600)
  assert.ok(classic.calls.insetsCount >= 2)
  classic.win.simSave()
  assert.equal(classic.calls.saveCount, 1)
  const audio = new classic.win.AudioContext()
  assert.equal(audio.state, 'suspended')
  classic.win.simSound(false)
  assert.equal(audio.state, 'running')
  classic.win.simSound(true)
  assert.equal(audio.state, 'suspended')

  // Verify modern host execution (BigTangle style: no #probe, no insets(), no save, webglContextAttributes)
  const modern = makeHostSandbox(adapted.modern, { hasProbe: false })
  await new Promise(r => setTimeout(r, 10))
  assert.equal(modern.canvas.width, 640)
  assert.equal(modern.canvas.height, 360)
  assert.equal(modern.win.simSave, undefined)
  assert.equal(modern.win.simGL, modern.gl)
  assert.equal(modern.calls.glAttrs.preserveDrawingBuffer, true)
  assert.equal(modern.calls.createArgs.webglContextAttributes.preserveDrawingBuffer, true)
  assert.equal(modern.calls.createArgs.matchWebGLToCanvasSize, false)
  modern.calls.createArgs.postMainLoop()
  assert.equal(modern.calls.frames, 1)
  modern.win.simResize(2.25, '10px', 1024, 576)
  assert.equal(modern.canvas.width, 1024)
  assert.equal(modern.canvas.height, 576)
  assert.equal(modern.win.game.Module.devicePixelRatio, 2.25)
})
