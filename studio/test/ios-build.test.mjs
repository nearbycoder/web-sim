import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { runInNewContext } from 'node:vm'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { buildSync } from 'esbuild'
import { IDBFactory } from 'fake-indexeddb'
import { byId, metrics } from '../../runtime/devices.mjs'
import { loadOil } from '../../runtime/ios/oil.mjs'
import { unpackIPA } from '../../runtime/ios/package.mjs'
import { Views } from '../../runtime/ios/views.mjs'
import { buildIOS, iosTools } from '../build/ios.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const app = { id: 'dev.websim.daymark', name: 'Daymark' }
const tools = await iosTools()
const exec = promisify(execFile)

// Only checked-in, known inputs are used with this test adapter. The server
// runs browser submissions in its isolated compiler process.
async function build(files, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'websim-apple-'))
  const run = (command, args, { cwd, env, signal, timeoutMs }) => {
    assert.equal(cwd, dir)
    return exec(command, args, { cwd, env: { PATH: '/usr/bin:/bin', HOME: dir, ...env }, signal, timeout: timeoutMs })
  }
  try {
    return await buildIOS({ dir, files, app, run, ...options })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('iOS source validation and cancellation stop before tool execution', async () => {
  const run = () => assert.fail('unexpected compiler invocation')
  for (const path of ['../App.m', 'folder//Hi.m', '/etc/hosts', '-help.m', '@args.m', 'bad\\file.swift', 'App.sh']) {
    await assert.rejects(build({ [path]: 'test' }, { run }), /Invalid iOS source/)
  }
  await assert.rejects(build({ 'A.m': '', 'B.swift': '' }, { run }), /separately/)
  await assert.rejects(build({ 'A.m': '', 'a.m': '' }, { run }), /Duplicate/)
  await assert.rejects(build({ 'A.m': '', 'a.m/child.h': '' }, { run }), /folder/)
  await assert.rejects(build({ 'App.m': 'a'.repeat(2 * 1024 * 1024 + 1) }, { run }), /exceeds/)
  await assert.rejects(build({ 'A.m': '' }, { run, app: { ...app, id: '../evil' } }), /bundle identifier/)
  await assert.rejects(build({ 'A.m': '' }, { run, signal: AbortSignal.abort() }), { name: 'AbortError' })
})

test('Clang builds edited, multi-file ARM64 IPA previews with working UIKit events', { skip: !tools.available }, async () => {
  const source = await readFile(join(root, 'examples/uikit/Tally.m'), 'utf8')
  const files = {
    'Daymark/main.m': '#import "Model/Title.h"\n' + source.replace('heading.text = @"Tally";', 'heading.text = headingText();'),
    'Model/Title.h': '#import <UIKit/UIKit.h>\nextern NSString *headingText(void);',
    'Model/Title.m': '#import "Title.h"\nNSString *headingText(void) { return @"First"; }',
  }
  const first = await build(files)
  assert.equal(first.format, 'ipa')
  assert.equal(first.filename, 'Daymark.ipa')
  assert.deepEqual(first.warnings, [])
  const revised = await build({ ...files, 'Model/Title.m': files['Model/Title.m'].replace('First', 'Edited') },
    { app: { ...app, name: 'Day & Night' } })
  assert.equal(revised.filename, 'DayNight.ipa')
  const oil = await loadOil(await readFile(join(root, 'public/ios.wasm')))
  const cpu = await MUnicorn()
  for (const [build, expected, name] of [[first, 'First', 'Daymark'], [revised, 'Edited', 'Day & Night']]) {
    const { app: info, binary, icon } = await unpackIPA(build.bytes)
    assert.equal(info.title, name)
    assert.equal(info.bundle, app.id)
    assert.ok(icon?.length)
    const guest = new Views(cpu, binary, { oil, bundle: info.bundle, display: metrics(byId.get('iphone-15-pro')) })
    try {
      guest.launch(info.bundle)
      guest.advance()
      const controls = () => guest.tree[0].elements
      assert.equal(controls()[0].text, expected)
      guest.activate(controls().find(n => n.identifier === 'increment').action)
      assert.equal(controls().find(n => n.identifier === 'count').text, '1')
    } finally {
      guest.close()
    }
  }
})

test('UIKit declarations link standard controls and dispatch a native value-change action', { skip: !tools.available }, async () => {
  const source = `#import <UIKit/UIKit.h>
    @interface Home : UIViewController { UILabel *status; } @end
    @implementation Home
    - (void)viewDidLoad {
        status = [UILabel new];
        status.text = @"Waiting";
        status.textColor = UIColor.systemBlueColor;
        UISwitch *toggle = [UISwitch new];
        [toggle addTarget:self action:@selector(update:) forControlEvents:UIControlEventValueChanged];
        UISlider *slider = [UISlider new];
        slider.value = 0.25;
        UISegmentedControl *picker = [[UISegmentedControl alloc] initWithItems:@[@"First", @"Second"]];
        picker.selectedSegmentIndex = 1;
        UIProgressView *progress = [[UIProgressView alloc] initWithProgressViewStyle:UIProgressViewStyleDefault];
        [progress setProgress:0.75 animated:NO];
        UIStackView *stack = [[UIStackView alloc] initWithArrangedSubviews:@[status, toggle, slider, picker, progress]];
        stack.axis = UILayoutConstraintAxisVertical;
        stack.distribution = UIStackViewDistributionFillEqually;
        stack.frame = CGRectMake(20, 100, 200, 300);
        [self.view addSubview:stack];
    }
    - (void)update:(UISwitch *)sender {
        status.text = sender.isOn ? @"On" : @"Off";
        [[NSUserDefaults standardUserDefaults] setBool:sender.isOn forKey:@"active"];
    }
    @end
    @interface Entry : UIResponder <UIApplicationDelegate> { UIWindow *window; } @end
    @implementation Entry
    - (void)applicationDidFinishLaunching:(UIApplication *)app {
        window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
        window.rootViewController = [Home new];
        [window makeKeyAndVisible];
    }
    @end
    int main(int argc, char **argv) { return UIApplicationMain(argc, argv, nil, @"Entry"); }`
  const { bytes, warnings } = await build({ 'Screen.m': source })
  assert.deepEqual(warnings, [])
  const { binary } = await unpackIPA(bytes)
  const oil = await loadOil(await readFile(join(root, 'public/ios.wasm')))
  const guest = new Views(await MUnicorn(), binary, { oil, bundle: app.id, display: metrics(byId.get('iphone-15-pro')) })
  try {
    guest.launch(app.id)
    guest.advance()
    const [status, toggle, slider, picker, progress] = guest.tree[0].elements
    assert.equal(status.color, '#007aff')
    assert.equal(toggle.bounds.height, 60)
    assert.equal(slider.value, 0.25)
    assert.equal(picker.selectedSegment, 1)
    assert.equal(progress.progress, 0.75)
    guest.activate(toggle.action)
    assert.equal(guest.tree[0].elements[0].text, 'On')
    assert.equal(guest.prefs.get('active'), 1)
  } finally {
    guest.close()
  }
})

test('iOS compiler diagnostics retain project-relative file, line and column', async t => {
  if (!tools.available && !tools.swift) return t.skip('iOS compilers are unavailable')
  if (tools.available) {
    await assert.rejects(build({ 'Card.m': '#import <UIKit/UIKit.h>\n@interface Card: UILabel @end' }),
      /main function that calls UIApplicationMain/)
    await assert.rejects(build({ 'Source/Screen.m': '#import <UIKit/UIKit.h>\nint main() { return missingSymbol; }' }),
      error => /Source\/Screen.m:2:\d+: error:.*missingSymbol/.test(error.stderr))
  }
  if (tools.swift) {
    await assert.rejects(build({ 'ContentView.swift': 'import SwiftUI\nstruct ContentView: View { var body: some View { Text(badName) } }' }),
      error => /ContentView.swift:2:\d+: error:.*badName/.test(error.stderr))
  }
})

// Use the real bundle loader, WASI filesystem, renderer and input bridge.
// A small canvas double keeps this test independent of a running browser.
function swiftPreview({ manifest, bytes }) {
  const noop = () => {}
  const context = new Proxy({ measureText: text => ({ width: text.length * 9 }), globalAlpha: 1 },
    { get: (obj, key) => obj[key] ?? noop })
  const code = buildSync({
    entryPoints: [join(root, 'web/swiftsource.ts')], bundle: true, format: 'iife', globalName: 'host', write: false,
  }).outputFiles[0].text
  const realm = {
    TextEncoder, TextDecoder, Uint8Array, WebAssembly, ArrayBuffer, DataView, AbortController, crypto,
    sessionStorage: { getItem: () => 'apple-preview' }, indexedDB: new IDBFactory(),
    document: { createElement: () => ({ getContext: () => context, setAttribute: noop, remove: noop }) },
    window: { setTimeout, clearTimeout },
    async fetch(path) {
      assert.equal(path, '/builds/' + manifest.id + '/app.wasm')
      return { ok: true, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) }
    },
  }
  runInNewContext(code, realm)
  const device = byId.get('iphone-15-pro')
  return async () => {
    const ready = Promise.withResolvers()
    const session = realm.host.swiftsource({
      app: manifest, device, display: metrics(device), mount: { append: noop },
      ready: ready.resolve, error: message => ready.reject(new Error(message)), source: noop, frame: noop, log: noop,
      notice: message => assert.fail(message),
    })
    await ready.promise
    return session
  }
}

test('SwiftUI editor output loads, responds to input and reflects further edits', { skip: !tools.swift }, async () => {
  const source = `import SwiftUI
struct ContentView: View {
    @AppStorage("checklist/day") private var count = 0
    @State private var clicked = false
    var body: some View {
        VStack(spacing: 16) {
            Text(title).font(.headline).foregroundStyle(.blue)
            Text("Total \\(count)")
            Button(clicked ? "Again" : "Record") { count += 1; clicked = true }
        }.padding()
    }
}`
  let previous
  for (const title of ['First build', 'Next build']) {
    const result = await build({ 'ContentView.swift': source, 'Model/Preview.swift': 'let title = "' + title + '"' })
    assert.equal(result.format, 'wasm')
    assert.equal(result.filename, 'Daymark.wasm')
    assert.equal(result.manifest.bundle, app.id)
    assert.equal(result.manifest.revision, createHash('sha256').update(result.bytes).digest('hex'))
    assert.notEqual(result.manifest.revision, previous)
    previous = result.manifest.revision
    const open = swiftPreview(result)
    const session = await open()
    try {
      const { controls, text } = session.inspect()
      assert.ok(text.includes(title), text)
      assert.ok(text.includes('Total 0'), text)
      const button = controls.find(control => control.label === 'Record')
      assert.ok(button)
      const point = { x: button.x + button.width / 2, y: button.y + button.height / 2 }
      session.touch('down', point)
      session.touch('up', point)
      assert.ok(session.inspect().text.includes('Total 1'))
      assert.ok(session.inspect().controls.some(control => control.label === 'Again'))
    } finally {
      session.dispose()
    }
    const reopened = await open()
    try {
      assert.ok(reopened.inspect().text.includes('Total 1'), 'AppStorage must survive a fresh guest')
      assert.ok(reopened.inspect().controls.some(control => control.label === 'Record'), 'State must reset')
    } finally {
      reopened.dispose()
    }
  }
})
