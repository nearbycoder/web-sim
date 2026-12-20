import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { attachCompanion } from '../runtime/library.mjs'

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
  const listeners = new Map()
  const probe = hasProbe ? { style: { padding: '' } } : null
  const gl = { kind: 'webgl2' }
  const canvas = {
    width: 0,
    height: 0,
    style: {},
    parentElement: { style: {} },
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
    'unity-canvas': canvas,
    claim: canvas,
    probe,
    boot: noopEl,
    road: noopEl,
    ball: noopEl,
    message: noopEl,
    retry: noopEl,
    go: { hidden: false, textContent: 'Set sail', click() { calls.started = true } },
  }
  class FakeAudioContext {
    constructor() { this.state = 'running' }
    suspend() { this.state = 'suspended'; calls.suspended++; return Promise.resolve() }
    resume() { this.state = 'running'; calls.resumed++; return Promise.resolve() }
  }
  const win = {
    matchMedia: query => ({ matches: query === 'all' }),
    Touch: class { constructor(init) { Object.assign(this, init) } },
    TouchEvent: class { constructor(type, init) { Object.assign(this, init, { type }) } },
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
    navigator: { maxTouchPoints: 0 },
    build: {
      loader: 'Build/web.loader.js',
      size: 100,
      packed: 100,
      config: { dataUrl: 'Build/web.data', frameworkUrl: 'Build/web.framework.js', codeUrl: 'Build/web.wasm' },
    },
    document: {
      documentElement: { requestFullscreen() {} },
      activeElement: null,
      hidden: false,
      fullscreenElement: null,
      pointerLockElement: null,
      getElementById: id => elements[id] ?? null,
      querySelector: selector => selector === 'canvas' ? canvas : null,
      querySelectorAll: () => [],
      createElement: () => ({}),
      body: {
        append(script) {
          queueMicrotask(() => script.onload?.())
        },
      },
      addEventListener(name, listener) { listeners.set(name, listener) },
      removeEventListener(name, listener) { if (listeners.get(name) === listener) listeners.delete(name) },
    },
    createUnityInstance: async (targetCanvas, config) => {
      calls.createArgs = config
      if (!win.simGL) targetCanvas.getContext('webgl2', config.webglContextAttributes)
      const instance = {
        Module: { devicePixelRatio: config.devicePixelRatio, SystemInfo: { mobile: false } },
        SendMessage(obj, method) {
          if (method === 'Insets') calls.insetsCount++
          if (method === 'Write' || (obj === 'Thawline' && method === 'Save')) calls.saveCount++
        },
      }
      for (const hook of config.preRun ?? []) hook(instance.Module)
      return instance
    },
  }
  runInNewContext(adaptedJs, ctx)
  return { win, canvas, probe, gl, calls, listeners, ctx }
}

test('prepare-games.py pins the Unity releases and their mobile companion versions', () => {
  const { games, commit, files, pages } = runPy(`
rows = []
for key, repo, prefix, tag, hashes in mod.GAMES:
    rows.append({
        "key": key,
        "repo": repo,
        "prefix": prefix,
        "tag": tag,
        "product": mod.PRODUCT_TAGS.get((repo, tag), tag),
        "hashes": hashes,
        "iosAsset": mod.find_ios_asset(hashes),
    })
print(json.dumps(dict(games=rows, commit=mod.SILT_COMMIT, files=mod.SILT_FILES, pages=mod.PAGES_COMMITS)))
`)
  const byKey = new Map(games.map(g => [g.key, g]))
  assert.equal(byKey.size, games.length)
  for (const key of ['traffic', 'mitts', 'tangle', 'bumbershooter', 'tabby', 'tokens', 'silt', 'ebbfall', 'hills']) {
    assert.ok(byKey.has(key), `missing expected game entry ${key}`)
  }
  for (const g of games) {
    assert.match(g.key, /^[a-z0-9-]+$/)
    assert.match(g.tag, /^v\d+\.\d+\.\d+$/)
    assert.ok(g.hashes['Android.apk'], `${g.key} must pin Android.apk`)
    if (g.key !== 'silt') assert.ok(g.hashes['Web.zip'], `${g.key} must pin Web.zip`)
    if (['tokens', 'silt', 'thawline'].includes(g.key)) assert.equal(g.iosAsset, null)
    else if (['windwick', 'fizzlift'].includes(g.key)) assert.equal(g.iosAsset, 'iOS-unsigned.zip')
    else assert.ok(g.iosAsset === 'iOS-Simulator.zip' || g.iosAsset.endsWith('.ipa'))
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
  for (const [key, prefix, tag] of [
    ['bumbershooter', 'Bumbershooter', 'v1.0.0'],
    ['tabby', 'GizmosNightShift', 'v1.0.1'],
  ]) {
    const game = byKey.get(key)
    assert.equal(game.repo, key)
    assert.equal(game.prefix, prefix)
    assert.equal(game.tag, tag)
    assert.equal(game.product, 'v1.0.0')
    assert.equal(game.iosAsset, 'iOS-unsigned.ipa')
  }
  const tokens = byKey.get('tokens'), silt = byKey.get('silt')
  assert.equal(tokens.repo, 'one-billion-tokens')
  assert.equal(tokens.tag, 'v0.1.0')
  assert.equal(tokens.product, 'v1.0')
  assert.equal(tokens.hashes['Web.zip'], 'd16f7c7422179f0282fa095ed86e0c876e218d6dd7d3576843cbfd4db4801691')
  assert.equal(tokens.hashes['Android.apk'], '5eafe30dea96fcacba2f528f6ebaff8adda219895aa7849e5084294a290201a1')
  assert.equal(silt.repo, 'silt-and-steel')
  assert.equal(silt.tag, 'v0.9.0')
  assert.equal(silt.hashes['Android.apk'], 'db10f31d53df429ffab1880d4f50138abc5a0811875ebe80b2309d3b69c85b12')
  assert.equal(pages.ebbfall, '38bc65a240273f6abdd84d779b7fa94cabbdc920')
  assert.equal(pages.hills, '18d132e3c6a2e371501f04ff68113d57115302ba')
  assert.equal(pages.claw, '22cbd2bac1d3d0e18c76fdca880ab91271dc439f')
  assert.equal(byKey.get('claw').repo, 'claw-and-effect')
  assert.equal(byKey.get('claw').iosAsset, 'iOS-unsigned.ipa')
  for (const [id, prefix, tag, apk, web, ios] of [
    ['claw', 'Claw-And-Effect', 'v1.1.1',
      '911c114eff5185bd3d8346b8990da69a2c4700b201a2103adf79331cf2fdf55f',
      '7dad516737b42b71d72f5c4ecd7076094996945fce589bc395631c97070915f2',
      '49c063864bd7d109cb1dd0da79dafe4e926b1e74a46f95abfe7268c1ff637824'],
    ['windwick', 'Windwick', 'v0.5.1',
      '9d24b2dea541cbe0def1045f04ac963cdbe400b2ae7f2d5e7910a56add7c85c6',
      '6b668d2a8f887a53b157f01a82bde9580c20f87b720a2f1868134c0b463f68e7',
      '6bb43d096ff0faeff9112262ef97992667e12c102805835177ba5de79cc03236'],
    ['fizzlift', 'Fizzlift', 'v1.4.0',
      '0cdd24dbbc9df0b4d3290c8e99dc9ae532e954c5ca83a6d0cf7dfe18bc9003f7',
      'a48072a5bd7a344e25b3057de1feded32e7443cb6715b02e372c507061f05b4b',
      'fd78df4bdcee17bfc292f074e7b9cc276f6d5b12f671d5e48d690f1c24bc4462'],
    ['thawline', 'Thawline', 'v1.0.2',
      '21c97c056a2671e2df716dbb23b93db735f142a6556d5a0652a7d1fb7d28c303',
      '322192722f5955b78659b98984062a7e82d5dc517e193cbcc1d1e5d4123d2776'],
  ]) {
    const game = byKey.get(id)
    assert.equal(game.prefix, prefix)
    assert.equal(game.tag, tag)
    assert.equal(game.product, tag)
    assert.equal(game.hashes['Android.apk'], apk)
    assert.equal(game.hashes['Web.zip'], web)
    if (ios) assert.equal(game.hashes[game.iosAsset], ios)
  }
  for (const [key, repo] of [['ebbfall', 'ebbfall'], ['hills', 'the-hills-are-snoring']]) {
    assert.equal(byKey.get(key).repo, repo)
    assert.equal(byKey.get(key).tag, 'v1.0.1')
    assert.equal(byKey.get(key).iosAsset, 'iOS-unsigned.ipa')
  }
  assert.match(commit, /^[0-9a-f]{40}$/)
  for (const file of [
    'Game/Assets/Icon.png', 'docs/play/index.html', 'docs/play/start.js', 'docs/play/yard.css',
    'docs/play/Build/Web.loader.js', 'docs/play/Build/Web.framework.js.unityweb',
    'docs/play/Build/Web.data.unityweb', 'docs/play/Build/Web.wasm.unityweb', 'docs/play/StreamingAssets/Notices.txt',
    'docs/media/mark.svg', 'docs/media/Wordmark.webp', 'docs/media/Machine.webp', 'docs/media/Ochre.webp',
    'docs/media/Contours.webp', 'docs/fonts/Anton-Regular.ttf', 'docs/fonts/IBMPlexMono-Medium.ttf',
    'docs/fonts/IBMPlexSansCondensed-Medium.ttf', 'docs/fonts/anton-OFL.txt',
    'docs/fonts/ibmplexmono-OFL.txt', 'docs/fonts/ibmplexsanscondensed-OFL.txt',
  ]) assert.match(files[file], /^[0-9a-f]{64}$/, file)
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
    "device_zip_with_sim_platform": make_archive("Test-iOS-unsigned.zip", {
        "Test.app/Info.plist": base_plist(DTPlatformName="iphonesimulator"),
        "Test.app/Test": good_macho,
    }),
    "ambiguous_device_zip": make_archive("Multiple-iOS-unsigned.zip", {
        "Test.app/Info.plist": base_plist(),
        "Test.app/Test": good_macho,
        "Payload/Test.app/Info.plist": base_plist(),
        "Payload/Test.app/Test": good_macho,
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
  assert.match(outcomes.device_zip_with_sim_platform, /DTPlatformName/)
  assert.match(outcomes.ambiguous_device_zip, /single iOS/)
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

test('compressed Unity archives validate both host layouts, phone textures and gzip contents', async t => {
  const work = await mkdtemp(join(tmpdir(), 'web-sim-unityweb-'))
  t.after(() => rm(work, { recursive: true, force: true }))
  const result = runPy(`
from pathlib import Path
import gzip
root = Path(payload['work'])
assets = root / 'Build'
assets.mkdir()
(assets / 'Web.loader.js').write_text('// loader')
wasm = assets / 'Web.wasm.unityweb'
wasm.write_bytes(gzip.compress(b'\\x00asm\\x01\\x00\\x00\\x00'))
(assets / 'Web.framework.js.unityweb').write_bytes(gzip.compress(b'\\nvar unityFramework = () => {}'))
data = gzip.compress(b'UnityWebData1.0\\x00data')
(assets / 'Web.data.unityweb').write_bytes(data)
index = root / 'index.html'
index.write_text('''<script>
  const build = 'Build/', v = '?v=1.0.0', config = {
    productVersion: '1.0.0',
    dataUrl: build + 'Web.data.unityweb' + v,
    frameworkUrl: build + 'Web.framework.js.unityweb' + v,
    codeUrl: build + 'Web.wasm.unityweb' + v,
  }
  config.dataUrl = config.dataUrl.replace('.data', '.phone.data')
  s.src = build + 'Web.loader.js' + v;
  createUnityInstance(canvas, config)
</script>''')
def check_error(version=None):
    try:
        mod.verify_web_build(root, version)
    except ValueError as err:
        return str(err)
    return 'ACCEPTED'
errors = {'missing_phone': check_error()}
(assets / 'Web.phone.data.unityweb').write_bytes(data)
inline = mod.verify_web_build(root, '1.0.0')
index.write_text('<script src="./runtime.js" defer></script>')
runtime = root / 'runtime.js'
host = """loader.src = './Build/Web.loader.js'
createUnityInstance(canvas, {
    productVersion:'1.0.0',
    dataUrl:'./Build/Web.data.unityweb',
    frameworkUrl:'./Build/Web.framework.js.unityweb',
    codeUrl:'./Build/Web.wasm.unityweb',
})"""
runtime.write_text(host)
external = mod.verify_web_build(root, '1.0.0')
errors['mismatch'] = check_error('1.0.1')
runtime.write_text(host.replace('./Build/', '../Build/'))
errors['escape'] = check_error()
runtime.write_text(host.replace("'./Build/Web.loader.js'", "dynamicLoader()"))
errors['dynamic'] = check_error()
runtime.write_text(host)
wasm.write_bytes(gzip.compress(b'\\x00asm' + b'x' * 65536)[:-1])
errors['truncated'] = check_error()
wasm.write_bytes(gzip.compress(b'not a WebAssembly module'))
errors['bad_wasm'] = check_error()
print(json.dumps(dict(inline=inline, external=external, errors=errors)))
`, { work })

  assert.equal(result.inline.loader, 'Build/Web.loader.js')
  assert.equal(result.inline.phoneDataUrl, 'Build/Web.phone.data.unityweb')
  assert.equal(result.external.codeUrl, './Build/Web.wasm.unityweb')
  assert.match(result.errors.missing_phone, /Missing WebGL artifact.*phone/)
  assert.match(result.errors.mismatch, /Expected Unity product version/)
  assert.match(result.errors.escape, /Unsafe WebGL asset/)
  assert.match(result.errors.dynamic, /Missing Unity WebGL reference/)
  assert.match(result.errors.truncated, /gzip/)
  assert.match(result.errors.bad_wasm, /codeUrl/)
})

test('Tokens and Silt prepare verified Web companions with touch and mouse input', async t => {
  const work = await mkdtemp(join(tmpdir(), 'web-sim-companions-'))
  t.after(() => rm(work, { recursive: true, force: true }))
  const { tokens, silt, errors } = runPy(String.raw`
from contextlib import redirect_stdout
from hashlib import sha256
from io import BytesIO, StringIO
from pathlib import Path
from zipfile import ZipFile
import gzip

mod.CACHE = Path(payload["work"]) / "cache"
mod.BUILDS = Path(payload["work"]) / "builds"
def digest(data):
    return sha256(data).hexdigest()
def archive(entries):
    buf = BytesIO()
    with ZipFile(buf, "w") as out:
        for path, data in entries.items():
            out.writestr(path, data)
    return buf.getvalue()

engine = {
    "Build/Web.loader.js": b"// loader",
    "Build/Web.data.unityweb": gzip.compress(b"UnityWebData1.0\x00data"),
    "Build/Web.framework.js.unityweb": gzip.compress(b"var unityFramework = () => {}"),
    "Build/Web.wasm.unityweb": gzip.compress(b"\x00asm\x01\x00\x00\x00"),
}
config = """{
  dataUrl:'Build/Web.data.unityweb', frameworkUrl:'Build/Web.framework.js.unityweb',
  codeUrl:'Build/Web.wasm.unityweb', productName:'NAME', productVersion:'VERSION',
  preRun:[module => { module.started = true }], autoSyncPersistentDataPath:true
}"""
token_page = """<script src="Build/Web.loader.js"></script><script>
createUnityInstance(document.getElementById('unity-canvas'), CONFIG)
</script>""".replace("CONFIG", config.replace("NAME", "One Billion Tokens").replace("VERSION", "1.0"))
silt_script = """const canvas = document.getElementById('claim')
const script = document.createElement('script')
script.src='Build/Web.loader.js';
script.onload = async () => { await createUnityInstance(canvas, CONFIG) }
document.body.append(script)
""".replace("CONFIG", config.replace("NAME", "Silt & Steel").replace("VERSION", "0.9.0"))
icon = b"\x89PNG\r\n\x1a\n"
tree = {
    "Game/Assets/Icon.png": icon,
    "docs/play/index.html": b'<script defer src="start.js"></script>',
    "docs/play/start.js": silt_script.encode(),
    "docs/play/yard.css": b'body{background:url(../media/Machine.webp)}',
    "docs/play/StreamingAssets/Notices.txt": b'Notices',
    "docs/media/Machine.webp": b'art',
    "docs/fonts/Anton-Regular.ttf": b'font',
    **{f"docs/play/{path}": data for path, data in engine.items()},
}
mod.SILT_FILES = {path: digest(data) for path, data in tree.items()}
base = "https://raw.githubusercontent.com/nearbycoder/silt-and-steel/" + mod.SILT_COMMIT
downloads = {f"{base}/{path}": data for path, data in tree.items()}
apk = archive({"lib/arm64-v8a/libil2cpp.so": b"fixture"})
web = archive({**engine, "TemplateData/icon.png": icon, "index.html": token_page})
release = "https://github.com/nearbycoder/one-billion-tokens/releases/download/v0.1.0"
downloads[release + "/web.zip"] = web
downloads[release + "/OneBillionTokens-Android.apk"] = apk
downloads["https://github.com/nearbycoder/silt-and-steel/releases/download/v0.9.0/Silt-and-Steel-Android-arm64.apk"] = apk
mod.urlopen = lambda url, timeout: BytesIO(downloads[url])

def describe(cmd, cwd):
    assert cmd[:3] == ["node", "scripts/prepare-apk.mjs", "--describe"]
    assert cmd[3].read_bytes() == apk
    tokens = cmd[3].name.startswith("OneBillionTokens")
    return json.dumps(dict(title="One Billion Tokens" if tokens else "Silt & Steel",
        version="1.0" if tokens else "0.9.0", revision=digest(apk), landscapeOnly=True,
        bundle="com.nearbycoder." + ("onebilliontokens" if tokens else "siltandsteel"), android={"unity": True}))
mod.subprocess.check_output = describe
result = {}
specs = {}
for key, repo, prefix, tag, _ in mod.GAMES:
    if key not in ("tokens", "silt"):
        continue
    hashes = {"Android.apk": digest(apk)}
    if key == "tokens":
        hashes["Web.zip"] = digest(web)
    specs[key] = (key, repo, prefix, tag, hashes)
    with redirect_stdout(StringIO()):
        mod.prepare(*specs[key])
    build = mod.BUILDS / key
    assert (build / "icon.png").read_bytes() == icon
    for name, data in engine.items():
        assert (build / "web" / name).read_bytes() == data
    host = mod.web_host(build / "web").read_text()
    result[key] = dict(manifest=json.loads((build / "manifest.json").read_text()), host=host)

assert (mod.CACHE / "one-billion-tokens/web.zip").read_bytes() == web
build = mod.BUILDS / "silt"
cached = mod.CACHE / "silt-and-steel" / mod.SILT_COMMIT
assert (cached / "docs/play/start.js").read_text() == silt_script
for path in ("media/Machine.webp", "fonts/Anton-Regular.ttf", "play/StreamingAssets/Notices.txt"):
    assert (build / path.replace("play/", "web/")).read_bytes() == tree["docs/" + path]
(cached / "docs/media/Machine.webp").write_bytes(b"wrong art")
mod.subprocess.check_output = lambda cmd, cwd: describe(cmd, cwd).replace("com.nearbycoder.", "com.other.")
errors = {}
for name, check in [
    ("bundle", lambda: mod.prepare(*specs["tokens"])),
    ("tampered", lambda: mod.fetch_silt_web(mod.CACHE / "silt-and-steel", build)),
    ("name", lambda: mod.verify_web_build(build / "web", "0.9.0", "Other")),
    ("escape", lambda: mod.verify_unityweb(build / "web", token_page.replace('src="Build/', 'src="../'))),
    ("duplicate", lambda: mod.adapt_unityweb_host(token_page + token_page, inline=True)),
]:
    try:
        check()
        errors[name] = "ACCEPTED"
    except (ValueError, RuntimeError) as err:
        errors[name] = str(err)
assert (build / "web/start.js").read_text() == result["silt"]["host"]
assert (build / "media/Machine.webp").read_bytes() == b"art"
print(json.dumps(dict(**result, errors=errors)))
`, { work })

  assert.equal(tokens.manifest.title, '1 Billion Tokens')
  assert.equal(tokens.manifest.source, 'https://github.com/nearbycoder/one-billion-tokens/releases/tag/v0.1.0')
  assert.equal(tokens.manifest.version, '1.0')
  assert.equal(tokens.manifest.releaseVersion, '0.1.0')
  assert.equal(silt.manifest.title, 'Silt & Steel')
  assert.equal(silt.manifest.version, '0.9.0')
  assert.ok(silt.manifest.source.endsWith('/tree/' + silt.manifest.revision + '/docs/play'))
  assert.match(silt.manifest.hashes['docs/play/start.js'], /^[a-f0-9]{64}$/)
  assert.match(errors.bundle, /web and Android builds do not match/)
  assert.match(errors.tampered, /Unexpected cached file.*Machine\.webp/)
  assert.match(errors.name, /product name/)
  assert.match(errors.escape, /Unsafe WebGL asset/)
  assert.match(errors.duplicate, /Expected one Unity WebGL launcher/)
  for (const { manifest, host } of [tokens, silt]) {
    assert.equal(manifest.landscapeOnly, true)
    assert.equal(manifest.android.unity, true)
    assert.equal(manifest.iosMin, undefined)
    const source = manifest.id === 'tokens' ? host.split('<script>')[1].split('</script>')[0] : host
    for (const touch of [0, 1]) {
      const { win, canvas, calls } = makeHostSandbox(source, { search: '?w=800&h=360&scale=2&touch=' + touch })
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(!!win.simTouch, !!touch)
      assert.equal(win.game.Module.SystemInfo.mobile, !!touch)
      assert.equal(win.game.Module.started, true)
      assert.equal(calls.createArgs.autoSyncPersistentDataPath, true)
      assert.equal(calls.createArgs.matchWebGLToCanvasSize, false)
      assert.equal(calls.glAttrs.preserveDrawingBuffer, true)
      assert.equal(canvas.width, 800)
      assert.equal(canvas.height, 360)
      calls.createArgs.postMainLoop()
      assert.equal(calls.frames, 1)
    }
  }
})

test('compressed hosts expose the Unity instance and retain the game’s rendering choices', async () => {
  const direct = `
const canvas = document.querySelector('canvas')
const nav = {}, ready = true
nav.hidden = !ready
if (!nav.hidden) throw new Error('embedded player displayed site navigation')
const gl = canvas.getContext('webgl2', { depth: false, stencil: false })
async function launch() {
  await createUnityInstance(canvas, {
    dataUrl: './Build/Web.data.unityweb', devicePixelRatio: 1, autoSyncPersistentDataPath: true
  })
}
launch()
`
  const inline = `<canvas id="unity-canvas"></canvas><script>
const canvas = document.querySelector('canvas')
const config = { dataUrl: 'Build/Web.phone.data.unityweb?v=1.0.0', arguments: ['-quality', '0'] }
createUnityInstance(canvas, config, () => {}).then(u => { window.game = u })
</script>`
  const hosts = runPy(`
print(json.dumps([
    mod.adapt_unityweb_host(payload["direct"]),
    mod.adapt_unityweb_host(payload["inline"], inline=True),
]))
`, { direct, inline })
  assert.ok(hosts[1].startsWith('<canvas id="unity-canvas"></canvas><script>'))
  for (const [i, source] of hosts.entries()) {
    const player = makeHostSandbox(i ? source.split('<script>')[1].split('</script>')[0] : source, { hasProbe: false })
    const { canvas, win, gl, calls } = player
    assert.equal(canvas.width, 640)
    assert.equal(canvas.height, 360)
    win.simResize(1.75, '0', 1050, 600)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(win.game.Module.devicePixelRatio, 1.75)
    assert.equal(win.simGL, gl)
    assert.equal(calls.glAttrs.preserveDrawingBuffer, true)
    assert.equal(calls.createArgs.matchWebGLToCanvasSize, false)
    assert.equal(calls.createArgs.devicePixelRatio, 1.5)
    if (i === 0) {
      assert.equal(calls.glAttrs.depth, false)
      assert.equal(calls.glAttrs.stencil, false)
      assert.equal(calls.createArgs.autoSyncPersistentDataPath, true)
    } else {
      assert.equal(calls.createArgs.dataUrl, 'Build/Web.phone.data.unityweb?v=1.0.0')
      assert.deepEqual([...calls.createArgs.arguments], ['-quality', '0'])
    }
    assert.equal(canvas.width, 1050)
    assert.equal(canvas.height, 600)
    calls.createArgs.postMainLoop()
    assert.equal(calls.frames, 1)
    win.simResize(2, '0', 720, 1280)
    assert.equal(canvas.width, 720)
    assert.equal(canvas.height, 1280)
    assert.equal(win.game.Module.devicePixelRatio, 2)
    const audio = new win.AudioContext()
    assert.equal(audio.state, 'suspended')
    win.simSound(false)
    assert.equal(audio.state, 'running')
  }
})

test('Unity touch detection is opt-in, frame-local and requires working event constructors', () => {
  const preamble = runPy('print(json.dumps(mod.SIM_PREAMBLE))')
  const document = { documentElement: {} }
  class Touch {
    constructor(init) {
      assert.equal(init.target, document.documentElement)
      Object.assign(this, init)
    }
  }
  class TouchEvent {
    constructor(name, init) {
      assert.equal(name, 'touchstart')
      assert.ok(init.touches[0] instanceof Touch)
      assert.equal(init.touches[0], init.targetTouches[0])
      assert.equal(init.touches[0], init.changedTouches[0])
      Object.assign(this, init)
    }
  }
  const hardware = { maxTouchPoints: 0, userAgent: 'Browser' }
  function probe({ search = '?touch=1', frame = true, navigator = Object.create(hardware), overrides } = {}) {
    const window = { navigator, Touch, TouchEvent, ...overrides }
    window.top = frame ? { navigator: hardware } : window
    runInNewContext(preamble, { window, document, navigator, location: { search }, URLSearchParams })
    assert.equal(navigator.userAgent, 'Browser')
    assert.equal(hardware.maxTouchPoints, 0)
    return [window.simTouch, navigator.maxTouchPoints]
  }
  assert.deepEqual(probe(), [true, 2])
  assert.deepEqual(probe({ navigator: { ...hardware, maxTouchPoints: 1 } }), [true, 2])
  assert.deepEqual(probe({ navigator: { ...hardware, maxTouchPoints: 5 } }), [true, 5])
  assert.deepEqual(probe({ frame: false }), [undefined, 0])
  assert.deepEqual(probe({ search: '?touch=0' }), [undefined, 0])
  assert.deepEqual(probe({ search: '' }), [undefined, 0])
  assert.deepEqual(probe({ navigator: Object.freeze({ ...hardware }) }), [undefined, 0])
  for (const overrides of [
    { Touch: undefined }, { TouchEvent: undefined },
    { Touch: class { constructor() { throw new Error('Unavailable') } } },
    { TouchEvent: class { constructor() { throw new Error('Unavailable') } } },
    { TouchEvent: class { touches = []; changedTouches = [] } },
  ]) assert.deepEqual(probe({ overrides }), [undefined, 0])
})

test('GitHub Pages players retain both texture sets and reject invalid archives or missing chunks', async t => {
  const work = await mkdtemp(join(tmpdir(), 'web-sim-pages-'))
  t.after(() => rm(work, { recursive: true, force: true }))
  const result = runPy(String.raw`
import gzip
from hashlib import sha256
from pathlib import Path
from zipfile import ZipFile

work = Path(payload['work'])
commit = "a" * 40
prefix = "game-" + commit + "/"
data = b"UnityWebData1.0\x00"
code = b"\x00asm\x01\x00\x00\x00"
def chunk(raw):
    blob = gzip.compress(raw, mtime=0)
    name = sha256(blob).hexdigest()[:16] + ".gzp"
    z.writestr(prefix + "play/Build/" + name, blob)
    return [name, len(blob), len(raw)]
with ZipFile(work / "source.zip", "w") as z:
    z.comment = commit.encode()
    z.writestr(prefix + "index.html", "unrelated site")
    table = dict(data=[chunk(data + b"desktop"), chunk(b"part two")],
                 phone=[chunk(data + b"phone")], code=[chunk(code)])
    scripts = []
    for name in ("framework", "loader"):
        content = name.encode()
        path = "Build/web." + name + ".js"
        z.writestr(prefix + "play/" + path, content)
        scripts.append('"' + path + "?" + sha256(content).hexdigest()[:8] + '"')
    page = '<canvas></canvas><script>var PACK = ' + json.dumps(table) + ';\n'
    page += ','.join(scripts) + ';createUnityInstance(canvas, {productVersion: "1.0.1", productName: "Game"})</script>'
    z.writestr(prefix + "play/index.html", page)
def rejected(action):
    try:
        action()
    except ValueError as error:
        return str(error)
    return "ACCEPTED"
errors = {}
errors['commit'] = rejected(lambda: mod.extract_web_bundle(work / "source.zip", "game", work / "bad", "b" * 40))
root = mod.extract_web_bundle(work / "source.zip", "game", work / "ok", commit)
assert mod.verify_web_build(root, "1.0.1", "Game") == table
assert (root / "index.html").read_text() == page
assert not (root / prefix).exists()
part = root / "Build" / table["phone"][0][0]
part.write_bytes(b"!" * part.stat().st_size)
errors['hash'] = rejected(lambda: mod.verify_web_build(root))
table["data"][1][2] += 1
errors['raw'] = rejected(lambda: mod.verify_page_assets(root, "var PACK = " + json.dumps(table) + ";", None))

(root / "index.html").write_text('<canvas></canvas><script src="boot.js?a123"></script>')
(root / "boot.js").write_text("createUnityInstance(canvas, {productName: 'Game', productVersion: all.version})")
(root / "audio").mkdir()
(root / "audio/index.json").write_text("{}")
catalog = dict(version="1.0.1", audio="audio/", builds={})
for variant in ("phone", "desktop"):
    (root / variant).mkdir()
    files = catalog["builds"][variant] = {}
    for name, blob in dict(code=code, data=data, framework=b"var unityFramework = 1", loader=b"loader").items():
        rel = variant + "/" + name
        packed = blob if name == "loader" else gzip.compress(blob)
        (root / rel).write_bytes(packed)
        files[name] = [rel, len(packed)]
(root / "builds.json").write_text(json.dumps(catalog))
assert mod.verify_web_build(root, "1.0.1", "Game") == catalog["builds"]
errors['version'] = rejected(lambda: mod.verify_web_build(root, "2.0.0"))
(root / "phone/code").unlink()
errors['missing'] = rejected(lambda: mod.verify_web_build(root))
catalog["builds"]["phone"]["code"][0] = "../code"
(root / "builds.json").write_text(json.dumps(catalog))
errors['unsafe'] = rejected(lambda: mod.verify_web_build(root))
print(json.dumps(errors))
`, { work })
  assert.match(result.commit, /Unexpected commit/)
  assert.match(result.hash, /chunk hash/)
  assert.match(result.raw, /unpacked size/)
  assert.match(result.version, /product version/)
  assert.match(result.missing, /Missing WebGL artifact/)
  assert.match(result.unsafe, /Unsafe WebGL asset/)
})

test('Windwick and Fizzlift pair both unsigned device ZIP layouts with versioned, raw WebGL players', async t => {
  const work = await mkdtemp(join(tmpdir(), 'web-sim-device-zips-'))
  t.after(() => rm(work, { recursive: true, force: true }))
  const { builds, errors } = runPy(String.raw`
from contextlib import redirect_stdout
from hashlib import sha256
from io import BytesIO, StringIO
from pathlib import Path
from zipfile import ZipFile
import plistlib, struct

root = Path(payload["work"])
mod.CACHE, mod.BUILDS = root / "cache", root / "builds"
def archive(files):
    data = BytesIO()
    with ZipFile(data, "w") as out:
        for path, blob in files.items():
            out.writestr(path, blob)
    return data.getvalue()

engine = {"Build/Web.loader.js": b"function createUnityInstance() {}",
          "Build/Web.wasm": b"\x00asm\x01\x00\x00\x00",
          "Build/Web.framework.js": b"\nvar unityFramework = () => {}",
          "Build/Web.data": b"UnityWebData1.0\x00data"}
page = """<canvas id="game"></canvas><script src="Build/Web.loader.js?v=VERSION"></script>
<script>
const canvas = document.querySelector('canvas')
createUnityInstance(canvas, {
  dataUrl:'Build/Web.data?v=VERSION',frameworkUrl:'Build/Web.framework.js?v=VERSION',
  codeUrl:'Build/Web.wasm?v=VERSION',productName:'TITLE',productVersion:'VERSION',
  autoSyncPersistentDataPath:true
})
</script>"""
icon = b"\x89PNG\r\n\x1a\n"
builds, errors = [], {}
def reject(name, action):
    try:
        action()
    except ValueError as error:
        errors[name] = str(error)
    else:
        raise AssertionError("Accepted " + name)

for key, repo, title, tag, _ in mod.GAMES:
    if key not in ("windwick", "fizzlift"):
        continue
    version = tag[1:]
    bundle = "org.windwick.game" if key == "windwick" else "com.nearbycoder.fizzlift"
    app = ("Payload/" if key == "windwick" else "") + title + ".app/"
    plist = plistlib.dumps(dict(CFBundleDisplayName=title, CFBundleIdentifier=bundle,
        CFBundleShortVersionString=version, CFBundleExecutable=title, DTPlatformName="iphoneos",
        MinimumOSVersion="15.0", UISupportedInterfaceOrientations=["UIInterfaceOrientationLandscapeRight"]))
    ios = archive({app+"Info.plist": plist, app+title: struct.pack("<II", *mod.MACHO_ARM64),
                   app+"AppIcon60x60@2x.png": icon})
    apk = archive({"lib/arm64-v8a/libil2cpp.so": title.encode()})
    html = page.replace("TITLE", title).replace("VERSION", version)
    files = {**engine, "index.html": html.encode()}
    if key == "fizzlift":
        files["icon.png"] = icon
    web = archive(files)
    hashes = {name: sha256(data).hexdigest() for name, data in
              (("Android.apk", apk), ("Web.zip", web), ("iOS-unsigned.zip", ios))}
    url = f"https://github.com/nearbycoder/{repo}/releases/download/{tag}/{title}-"
    downloads = {url+"Android-arm64.apk": apk, url+"WebGL.zip": web, url+"iOS-unsigned.zip": ios}
    mod.urlopen = lambda path, timeout: BytesIO(downloads[path])
    package = dict(title=title, bundle=bundle, version=version, revision=hashes["Android.apk"],
                   landscapeOnly=True, android={"unity": True})
    def describe(cmd, cwd, input=None):
        if input is not None:
            assert input == icon and key == "windwick"
            return input
        assert cmd[3].read_bytes() == apk
        return json.dumps(package)
    mod.subprocess.check_output = describe
    args = key, repo, title, tag, hashes
    with redirect_stdout(StringIO()):
        mod.prepare(*args)
    build = mod.BUILDS / key
    assert (build / "icon.png").read_bytes() == icon
    for path, blob in engine.items():
        assert (build / "web" / path).read_bytes() == blob
    builds.append(dict(manifest=json.loads((build / "manifest.json").read_text()),
                       html=(build / "web/index.html").read_text(), apk=package.copy()))

for field, value in [("title", "Unknown"), ("landscapeOnly", False), ("android", {"unity": False}),
                     ("revision", "0" * 64), ("version", "9.0.0")]:
    saved = package[field]
    package[field] = value
    reject("apk_" + field, lambda: mod.prepare(*args))
    package[field] = saved
package["android"] = dict(unity=True, requiresSplits=True)
reject("apk_split", lambda: mod.prepare(*args))
for name, bad in [("version", html.replace("?v="+version, "?v=9.0.0", 1)),
                  ("path", html.replace("Build/Web.wasm", "../Web.wasm")),
                  ("query", html.replace("Web.data?v=", "Web.data?other="))]:
    reject(name, lambda: mod.verify_unityweb(build / "web", bad, version))
for path in engine:
    file = build / "web" / path
    file.write_bytes(b"not a Unity artifact")
    reject(path, lambda: mod.verify_unityweb(build / "web", html, version))
    file.write_bytes(engine[path])
print(json.dumps(dict(builds=builds, errors=errors)))
`, { work })

  assert.equal(builds.length, 2)
  for (const { manifest, html, apk } of builds) {
    assert.equal(manifest.iosMin, '15.0')
    assert.equal(manifest.landscapeOnly, true)
    const app = { ...apk, engine: 'APK' }
    const catalog = builds.map(b => b.manifest)
    assert.equal(attachCompanion(app, catalog).companion.id, manifest.id)
    assert.equal(attachCompanion({ ...app, revision: '0'.repeat(64) }, catalog).companion, undefined)
    for (const touch of [0, 1]) {
      const { win, canvas, calls } = makeHostSandbox(html.split('<script>')[1].split('</script>')[0],
        { search: '?w=960&h=450&touch=' + touch })
      assert.equal(win.game, null)
      assert.equal(canvas.parentElement.style.position, 'fixed')
      assert.equal(canvas.style.width, '100%')
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(win.game.Module.SystemInfo.mobile, !!touch)
      assert.equal(calls.createArgs.dataUrl, 'Build/Web.data?v=' + manifest.version)
      assert.equal(calls.createArgs.autoSyncPersistentDataPath, true)
      assert.equal(calls.createArgs.matchWebGLToCanvasSize, false)
      assert.equal(calls.glAttrs.preserveDrawingBuffer, true)
    }
  }
  for (const field of ['title', 'landscapeOnly', 'android', 'revision', 'version', 'split'])
    assert.match(errors['apk_' + field], /do not match/)
  assert.match(errors.version, /asset version/)
  assert.match(errors.query, /asset version/)
  assert.match(errors.path, /Unsafe WebGL asset/)
  for (const suffix of ['loader.js', 'data', 'framework.js', 'wasm'])
    assert.match(errors['Build/Web.' + suffix], /header/)
})

test('Claw verifies its root Pages release, including hashed paths, without evaluating the release table', async t => {
  const work = await mkdtemp(join(tmpdir(), 'web-sim-claw-'))
  t.after(() => rm(work, { recursive: true, force: true }))
  const { errors, adapted, table } = runPy(String.raw`
import gzip
from hashlib import sha256
from pathlib import Path
from zipfile import ZipFile

work = Path(payload["work"])
commit = mod.PAGES_COMMITS["claw"]
prefix = f"claw-and-effect-{commit}/"
index = '<script src="release.js" defer></script><script src="arcade.js" defer></script><canvas id="game"></canvas>'
host = """const canvas = document.querySelector('canvas')
const loader = {}
const release = window.clawRelease;
loader.src = release.loaderUrl;
function offlineOption() { throw new Error('Unexpected offline setup inside iframe') }
offlineOption().catch(() => {})
createUnityInstance(canvas, {
  dataUrl: release.dataUrl, frameworkUrl: release.frameworkUrl, codeUrl: release.codeUrl,
  productName:"Claw _ Effect", productVersion:release.version, autoSyncPersistentDataPath:true
})"""
table = {"version": "1.1.1"}
files = {"index.html": index, "arcade.js": host}
for field, suffix, raw in [
    ("loaderUrl", "loader.js", b"function createUnityInstance() {}"),
    ("codeUrl", "wasm.unityweb", b"\x00asm\x01\x00\x00\x00"),
    ("dataUrl", "data.unityweb", b"UnityWebData1.0\x00data"),
    ("frameworkUrl", "framework.js.unityweb", b"var unityFramework = () => {}"),
]:
    blob = raw if field == "loaderUrl" else gzip.compress(raw, mtime=0)
    path = "Build/" + sha256(blob).hexdigest()[:14] + "/Web." + suffix
    files[path] = blob
    table[field] = path
release = files["release.js"] = "window.clawRelease = " + json.dumps(table) + ";"
with ZipFile(work / "source.zip", "w") as out:
    out.comment = commit.encode("ascii")
    for path, data in files.items():
        out.writestr(prefix + path, data)
root = mod.extract_web_bundle(work / "source.zip", "claw-and-effect", work / "build", commit, "")
refs = mod.verify_web_build(root, "1.1.1", "Claw & Effect")
assert refs["loader"] == table["loaderUrl"]
for path in refs.values():
    assert (root / path).read_bytes() == files[path]
adapted = mod.adapt_unityweb_host((root / "arcade.js").read_text(), game="claw")
errors = {}
for case, path, change in [
    ("order", "index.html", index.replace("release.js", "other.js")),
    ("name", "arcade.js", host.replace("Claw _ Effect", "Other")),
    ("version", "release.js", release.replace("1.1.1", "1.1.2")),
    ("code", "release.js", release + "launch();"),
    ("binding", "arcade.js", host.replace("release.dataUrl", "getDataUrl()")),
    ("escape", "release.js", release.replace(table["codeUrl"], "../Web.wasm.unityweb")),
    ("hash", table["dataUrl"], b"bad data"),
]:
    target = root / path
    original = target.read_bytes()
    target.write_bytes(change if isinstance(change, bytes) else change.encode())
    try:
        mod.verify_web_build(root, "1.1.1", "Claw & Effect")
    except ValueError as error:
        errors[case] = str(error)
    target.write_bytes(original)
print(json.dumps(dict(errors=errors, adapted=adapted, table=table)))
`, { work })
  assert.match(errors.order, /scripts/)
  assert.match(errors.name, /product name/)
  assert.match(errors.version, /product version/)
  assert.match(errors.code, /release table/)
  assert.match(errors.binding, /reference for dataUrl/)
  assert.match(errors.escape, /reference for codeUrl/)
  assert.match(errors.hash, /asset hash/)
  const { win, canvas, calls } = makeHostSandbox('window.clawRelease = ' + JSON.stringify(table) + '\n' + adapted,
    { search: '?w=390&h=844&touch=1' })
  assert.equal(win.game, null)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(win.game.Module.SystemInfo.mobile, true)
  assert.equal(calls.createArgs.dataUrl, table.dataUrl)
  assert.equal(calls.createArgs.autoSyncPersistentDataPath, true)
  assert.deepEqual([canvas.width, canvas.height], [390, 844])
  win.simResize(2, '0', 844, 390)
  assert.deepEqual([canvas.width, canvas.height], [844, 390])
})

test('Thawline exposes its original save callback and preserves touch and persistent storage', async () => {
  const source = `<canvas id="unity-canvas"></canvas><script>
  (function () {
    const canvas = document.getElementById("unity-canvas")
    function saveNow() { window.unityInstance.SendMessage('Thawline', 'Save') }
    createUnityInstance(canvas, { autoSyncPersistentDataPath:true, matchWebGLToCanvasSize:true })
      .then(instance => { window.unityInstance = instance })
  })()
  </script>`
  const html = runPy('print(json.dumps(mod.adapt_unityweb_host(payload["source"], inline=True, game="thawline")))', { source })
  const { win, calls } = makeHostSandbox(html.split('<script>')[1].split('</script>')[0], { search: '?touch=1' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(win.game, win.unityInstance)
  assert.equal(win.game.Module.SystemInfo.mobile, true)
  assert.equal(calls.createArgs.matchWebGLToCanvasSize, false)
  assert.equal(calls.createArgs.autoSyncPersistentDataPath, true)
  win.simSave()
  assert.equal(calls.saveCount, 1)
})

test('each mobile launcher reports a rejected Unity startup through its own error message', async () => {
  const fixture = `
const canvas = document.querySelector('canvas')
const status = { classList: { add(name) { window.reported = name } } }
const err = status, loading = { querySelector: () => status }
document.querySelector = () => status
function createUnityInstance() { return Promise.reject('Missing game files') }
`
  const cases = {
    claw: 'createUnityInstance(canvas, {}).catch(info => { status.textContent = info; })',
    windwick: 'createUnityInstance(canvas, {}).then(()=>{}).catch(error=>{ status.textContent = error })',
    fizzlift: 'function error(){ loading.querySelector("span").textContent = "Error" } createUnityInstance(canvas, {}).catch(error)',
    thawline: 'function fail(text) { err.textContent = text } createUnityInstance(canvas, {}).catch(fail)',
  }
  const hosts = runPy(`
print(json.dumps({key: mod.adapt_unityweb_host(payload["fixture"] + script, game=key)
                  for key, script in payload["cases"].items()}))
`, { fixture, cases })
  for (const [key, host] of Object.entries(hosts)) {
    const { win } = makeHostSandbox(host)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(win.reported, 'failed', key)
    assert.ok(!win.game)
  }
})

test('large release downloads are verified in bounded chunks before entering the local cache', async t => {
  const work = await mkdtemp(join(tmpdir(), 'web-sim-release-cache-'))
  t.after(() => rm(work, { recursive: true, force: true }))
  const result = runPy(`
from pathlib import Path
from io import BytesIO
from hashlib import sha256
root = Path(payload["work"])
archive = b"z" * 2200000
class Download(BytesIO):
    def read(self, n=-1):
        assert 0 < n <= 1024 * 1024
        return super().read(n)
mod.urlopen = lambda url, timeout: Download(archive)
try:
    mod.fetch(root, "https://example.org/codeload/rev", "0" * 64, "rev.zip")
    raise AssertionError("Bad digest accepted")
except RuntimeError:
    assert not list(root.iterdir())
digest = sha256(archive).hexdigest()
file = mod.fetch(root, "https://example.org/codeload/rev", digest, "rev.zip")
mod.urlopen = None
assert mod.fetch(root, "https://example.org/codeload/rev", digest, "rev.zip") == file
print(json.dumps([file.name, file.stat().st_size]))
`, { work })
  assert.deepEqual(result, ['rev.zip', 2200000])
})

test('the iframe bridge preserves publisher scripts, dynamic loader timing and pointer detection', async () => {
  const source = '<canvas id="game"></canvas><script src="boot.js"></script><script>launch()</script>'
  const html = runPy('print(json.dumps(mod.embed_page_player(payload["source"])))', { source })
  const injected = html.match(/<script>([^]*?)<\/script>\n/)
  assert.equal(html.replace(injected[0], ''), source)
  for (const touch of [false, true]) {
    const { win, ctx, canvas, calls, listeners } = makeHostSandbox(injected[1], {
      search: '?w=900&h=390&scale=2&touch=' + Number(touch),
    })
    assert.equal(win.game, null)
    assert.equal(win.matchMedia('(pointer: coarse)').matches, touch)
    assert.equal(win.matchMedia('(any-hover: hover)').matches, false)
    assert.equal(ctx.document.documentElement.requestFullscreen, undefined)
    listeners.get('DOMContentLoaded')()
    assert.equal(calls.started, true)
    assert.equal(win.matchMedia('(pointer: coarse)').matches, false)
    listeners.get('load')({ target: { tagName: 'IMG' } })
    assert.equal(win.createUnityInstance, undefined)
    win.createUnityInstance = ctx.createUnityInstance
    listeners.get('load')({ target: { tagName: 'SCRIPT' } })
    assert.equal(listeners.has('load'), false)
    const config = { dataUrl: 'blob:chosen-by-player', preRun: [module => { module.started = true }] }
    const game = await win.createUnityInstance(canvas, config)
    assert.equal(win.game, game)
    assert.equal(game.Module.SystemInfo.mobile, touch)
    assert.equal(game.Module.started, true)
    assert.equal(calls.createArgs.dataUrl, config.dataUrl)
    assert.equal(config.preRun.length, 1)
    assert.equal(canvas.width, 900)
    assert.equal(canvas.height, 390)
    assert.equal(calls.glAttrs.preserveDrawingBuffer, true)
    calls.createArgs.postMainLoop()
    assert.equal(calls.frames, 1)
  }
})

test('a second tab holding the save or a failed pack download surfaces the publisher error', () => {
  const source = '<canvas></canvas><script>launch()</script>'
  const html = runPy('print(json.dumps(mod.embed_page_player(payload["source"])))', { source })
  const bridge = html.match(/<script>([^]*?)<\/script>\n/)[1]
  for (const kind of ['lock', 'download']) {
    const { ctx, listeners } = makeHostSandbox(bridge, { search: '?touch=1' })
    let error, check, stopped
    const message = { textContent: '', classList: { add: name => { error = name } } }
    const start = { textContent: 'Set sail', hidden: false, click() { this.onclick() },
      onclick() { this.hidden = true; message.textContent = '36 MB to come' } }
    const elements = kind === 'lock' ? { oopsText: message } : { go: start, more: message }
    ctx.document.getElementById = id => elements[id]
    ctx.MutationObserver = class {
      constructor(fn) { check = fn }
      observe(node) { assert.equal(node, kind === 'lock' ? message : start) }
      disconnect() { stopped = true }
    }
    listeners.get('DOMContentLoaded')()
    assert.equal(error, undefined)
    if (kind === 'download') { start.hidden = false; start.textContent = 'Try again' }
    message.textContent = kind === 'lock' ? 'Already open' : 'Download failed'
    check()
    assert.equal(error, 'failed')
    assert.equal(stopped, true)
  }
})
