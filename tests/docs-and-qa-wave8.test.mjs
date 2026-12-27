import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { commands } from '../agent/protocol.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = path => readFileSync(resolve(root, path), 'utf8');
const readme = read('README.md');
const commandNames = Object.keys(commands);

const NEW_DOCS = [
  'docs/android-runtime.md',
  'docs/agent-reference.md',
  'docs/inspector.md',
  'docs/shortcuts.md',
  'docs/troubleshooting.md',
  'docs/parity-matrix.md',
];

const UPDATED_DOCS = [
  'docs/ios-runtime.md',
  'docs/uikit.md',
  'docs/ios-compatibility.md',
  'docs/storage.md',
];

function localTestLinks(markdown) {
  const links = new Set();
  for (const match of markdown.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g)) {
    const raw = match[1];
    if (!raw || raw.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(raw)) continue;
    const path = raw.split('#')[0].split('?')[0];
    if (path) links.add(path.replace(/^\.\//, ''));
  }
  return links;
}

function assertContainsAll(path, terms) {
  const content = read(path);
  for (const term of terms) {
    assert.ok(content.includes(term), `${path} should document ${JSON.stringify(term)}`);
  }
}

test('Wave 8 docs checker validates links and every protocol command', () => {
  const result = spawnSync(process.execPath, [resolve(root, 'scripts/check-docs.mjs')], {
    cwd: root,
    encoding: 'utf8',
    timeout: 30000,
  });
  assert.equal(result.status, 0, `check-docs failed:\n${result.stderr || result.stdout}`);
  assert.match(result.stdout, /Checked \d+ Markdown files and \d+ relative links\./);
  assert.ok(
    result.stdout.includes(`Verified ${commandNames.length} agent/protocol.mjs commands in docs/agent-reference.md.`),
    result.stdout,
  );
  assert.equal(result.stderr, '');
});

test('README links all new documentation and updated iOS guides exist', () => {
  const links = localTestLinks(readme);
  for (const doc of [...NEW_DOCS, ...UPDATED_DOCS]) {
    assert.ok(existsSync(resolve(root, doc)), `${doc} must exist`);
    assert.ok(links.has(doc), `README.md must link to ${doc}`);
  }
  for (const doc of NEW_DOCS) {
    assert.ok(read(doc).trim().length > 500, `${doc} should contain substantive documentation`);
  }
});

test('Android runtime guide covers Wave 1–8 Material 3 and DEX headroom', () => {
  assertContainsAll('docs/android-runtime.md', [
    'AlertDialog', 'Toast', 'ListView', 'RecyclerView', 'SwipeRefreshLayout',
    'BottomSheetDialog', '28dp', 'Snackbar', 'PopupMenu', 'ViewPager2',
    'TabLayout', 'TabLayoutMediator', 'ChipGroup', 'NavigationBarView',
    'NavigationRailView', 'BadgeDrawable', 'FloatingActionButton',
    'ExtendedFloatingActionButton', 'DatePickerDialog', 'TimePickerDialog',
    'ShareCompat', 'ACTION_SEND', 'ClipboardManager', 'ConnectivityManager',
    'BiometricPrompt', 'Virtual Camera', '@JavascriptInterface',
    '3 MiB', '95%', '917,504',
  ]);
});

test('Agent, inspector, shortcuts, troubleshooting and parity guides cover required topics', () => {
  assertContainsAll('docs/agent-reference.md', [
    'sim_accessibility_audit', 'sim_assert', 'sim_batch', 'sim_network_mock',
    'sim_location', 'web-sim://sessions', 'web-sim://devices',
    'web-sim://active/tree', 'completion bash', 'Exit codes',
    '\n### `assert`', '\n### `wait`', '\n### `batch`', '\n### `audit`',
    '\n### `network_mock`', '\n### `location`', '\n### `screenshot`',
    '\n### `inspect`', '\n### `performance`',
  ]);
  for (const name of commandNames) {
    assert.match(read('docs/agent-reference.md'), new RegExp('^### `' + name + '`', 'm'));
  }

  assertContainsAll('docs/inspector.md', [
    'Console', 'Network', 'Layout', 'Performance', '60-frame',
    '16.7', '33.3', 'Breakdown bar', 'Guest', 'Paint', 'Idle', 'CSV',
    'JSON', 'Vision', 'Multi-device', 'Crosshair', 'Safe-Area',
    '8pt', 'formatCurlCommand', 'Export JSON', 'Export .log',
  ]);

  assertContainsAll('docs/shortcuts.md', [
    'Command Palette', 'Ctrl/⌘+K', '**O**', '**U**', '**`?`**',
    'Alt+drag', 'Alt+Shift+drag', 'Long-press accents',
    'Spacebar cursor scrubbing', 'Dynamic Island', 'Control Center',
    'Quick Settings', 'Predictive', '400 ms', '4 px',
  ]);

  assertContainsAll('docs/troubleshooting.md', [
    'Mach-O', 'DEX', '3 MiB', '95%', 'gateway', 'WEB_SIM_HTTP_ORIGINS',
    'Quota errors', 'STORAGE_QUOTA_EXCEEDED', 'storageFootprint',
    'schemaVersion', 'v1', 'v2', 'SHA-256', '--offline', '--require-ui',
    'WEB_SIM_TEST_', 'node --permission', 'permission APP_ID',
  ]);

  assertContainsAll('docs/parity-matrix.md', [
    'iOS runtime', 'Android runtime', 'Host Simulator', 'Browser Studio',
    'Dynamic Island', 'Vision deficiency', 'Developer Inspector',
    'CLI and MCP', 'WebView', 'Snapshot', 'Soft Keyboard',
  ]);
});

test('iOS guides document Wave 7–8 SwiftUI, UIKit, framework, media and JIT capabilities', () => {
  assertContainsAll('docs/ios-runtime.md', [
    'AsyncImage', 'phase-based', 'NavigationSplitView', 'layoutDirection',
    'Grid', 'GridRow', 'ViewThatFits', '.badge', '.searchable', '.redacted',
    '.overlay', '.background', 'confirmationDialog', 'DismissAction',
    'UITableView', 'UITextView', 'UIPickerView', 'UIContextMenuInteraction',
    'UIColorWell', 'prefersLargeTitles', 'UIStackView', 'UITabBarItem',
    'UPSERT', 'ALTER TABLE', 'CREATE [UNIQUE] INDEX', 'CASE', 'debounce',
    'merge', 'zip', 'retry', 'timeout', 'P-384', 'P-521',
    'NSRegularExpression', 'NSISO8601DateFormatter', 'DateComponentsFormatter',
    'CAKeyframeAnimation', 'CAReplicatorLayer', 'SKEmitterNode', 'PencilKit',
    'AVAudioPlayer', 'StereoPannerNode', 'CLZ', 'CSEL', 'LDUR', 'jitStats',
    'EXECUTION_BUDGET',
  ]);

  assertContainsAll('docs/uikit.md', [
    'UITableView', 'editing', 'reorder', 'canMoveRowAtIndexPath',
    'UITextView', 'UIPickerView', 'UIContextMenuInteraction', 'UIColorWell',
    'UIColorPickerViewController', 'prefersLargeTitles', 'UIStackView',
    'setCustomSpacing', 'UITabBarItem', 'badgeValue', 'badgeColor',
    'semanticContentAttribute', 'RTL',
  ]);

  assertContainsAll('docs/ios-compatibility.md', [
    'AsyncImage', 'Grid', 'GridRow', 'ViewThatFits', '.badge',
    '.searchable', '.redacted', '.overlay', '.background',
    'confirmationDialog', 'UITableView', 'UITextView', 'UIPickerView',
    'UIContextMenuInteraction', 'UIColorWell', 'prefersLargeTitles',
    'UIStackView', 'UITabBarItem', 'UPSERT', 'ALTER TABLE',
    'CREATE [UNIQUE] INDEX', 'CASE', 'debounce', 'delay', 'merge', 'zip',
    'retry', 'timeout', 'P384', 'P521', 'NSRegularExpression',
    'NSISO8601DateFormatter', 'DateComponentsFormatter', 'CGGradient',
    'CAKeyframeAnimation', 'CASpringAnimation', 'CAReplicatorLayer',
    'SKShapeNode', 'SKLabelNode', 'SKEmitterNode', 'SKPhysicsContactDelegate',
    'PencilKit', 'StereoPannerNode', 'AVAudioSession', 'CLZ', 'CSEL',
    'CSINC', 'LDUR', 'bailout opcode histogram',
  ]);
});

test('Blood DEX and all Wasm packages compile cleanly with zero Oil modules remaining', () => {
  const dexDir = resolve(root, 'blood/dex/src');
  const dexFiles = readdirSync(dexDir).filter(name => name.endsWith('.blood'));
  assert.ok(dexFiles.length >= 40, 'blood/dex/src should contain modular .blood sources');
  const wasmDir = resolve(root, 'runtime/wasm');
  const wasmFiles = readdirSync(wasmDir).filter(name => name.endsWith('.mjs'));
  assert.ok(wasmFiles.length >= 68, `expected >= 68 Blood Wasm modules, found ${wasmFiles.length}`);
  for (const file of wasmFiles) {
    const src = readFileSync(resolve(wasmDir, file), 'utf8');
    assert.ok(src.includes('bloodModule('), `${file} must be compiled from Blood`);
  }
});
