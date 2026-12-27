import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const packageJson = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));

// Packages whose native Blood test suites are pure Wasm engines with no host
// imports and lazy workspaces (including zip-deflate's 64 MiB workspace).
const PURE_WASM_ENGINES = [
  'arm64-disasm',
  'audio-dsp',
  'crypto-core',
  'devices-catalog',
  'ios-codecs',
  'plist-resources',
  'runtime-helpers',
  'sim-ui-core',
  'site-studio-core',
  'state-codec',
  'svg-path',
  'unicode-core',
  'ws-http-codec',
  'zip-deflate',
];

const NATIVE_BINARIES = [
  'builder',
  'cli',
  'docs-checker',
  'installer',
  'mcp',
  'packager',
  'server',
  'site-validator',
];

const PROBE = `
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const names = JSON.parse(process.env.BLOOD_ENGINES);
if (typeof globalThis.gc === 'function') globalThis.gc();
const baseRss = process.memoryUsage().rss;
const results = [];
let totalWorkspaceBytes = 0;

for (const name of names) {
  const abi = JSON.parse(readFileSync(resolve('blood', name, 'abi.json'), 'utf8'));
  if ((abi.imports ?? []).length !== 0) {
    throw new Error(name + ': abi declares host imports');
  }
  const source = readFileSync(resolve('runtime/wasm', name + '.mjs'), 'utf8');
  if (!source.includes('// Generated from blood/' + name + '/')) {
    throw new Error(name + ': runtime module is not generated from Blood');
  }
  if (!source.includes('bloodModule(')) {
    throw new Error(name + ': runtime module is missing bloodModule()');
  }
  const encoded = source.match(/bloodModule\\('([^']+)'/);
  if (!encoded) throw new Error(name + ': missing encoded Wasm bytes');
  const wasmModule = new WebAssembly.Module(Buffer.from(encoded[1], 'base64'));
  const hostImports = WebAssembly.Module.imports(wasmModule);
  if (hostImports.length !== 0) {
    throw new Error(name + ': compiled Wasm has ' + hostImports.length + ' host imports');
  }

  const factory = (await import(pathToFileURL(resolve('runtime/wasm', name + '.mjs')).href)).default;
  const api = factory();
  if (api.blood !== true) throw new Error(name + ': .blood is not true');
  if (!api.raw || typeof api.raw !== 'object') throw new Error(name + ': raw exports are missing');
  const missing = (abi.exports ?? [])
    .filter(spec => typeof api[spec.name] !== 'function')
    .map(spec => spec.name);
  if (missing.length !== 0) {
    throw new Error(name + ': missing exports ' + missing.join(', '));
  }

  const wsBytes = abi.ws ? (abi.ws.kind === 'cells' ? abi.ws.count * 8 : abi.ws.count) : 0;
  totalWorkspaceBytes += wsBytes;
  if (wsBytes > 0) {
    if (!(api.bytes instanceof Uint8Array) || api.bytes.byteLength !== wsBytes) {
      throw new Error(name + ': invalid workspace byte view');
    }
    if (!(api.cells instanceof BigUint64Array) || api.cells.length !== wsBytes / 8) {
      throw new Error(name + ': invalid workspace cell view');
    }
  }
  results.push({ name, exports: (abi.exports ?? []).length, workspaceBytes: wsBytes });
}

if (typeof globalThis.gc === 'function') globalThis.gc();
const afterRss = process.memoryUsage().rss;
process.stdout.write(JSON.stringify({
  results,
  totalWorkspaceBytes,
  rssDelta: afterRss - baseRss,
}));
`;

test('package.json wires Blood build, size, native and test workflows without removing legacy scripts', () => {
  const scripts = packageJson.scripts ?? {};
  const expected = {
    'blood:build': 'node scripts/compile-blood.mjs',
    'blood:check': 'node scripts/compile-blood.mjs --check',
    'blood:size': 'node scripts/compile-blood.mjs --size-report',
    'blood:native': 'node scripts/compile-blood.mjs --native',
    'cli:native': './dist/blood/cli',
    'mcp:native': './dist/blood/mcp',
    'server:native': './dist/blood/server',
  };
  for (const [name, command] of Object.entries(expected)) {
    assert.equal(scripts[name], command, `npm script ${name}`);
  }
  assert.equal(typeof scripts['blood:test'], 'string');
  assert.match(scripts['blood:test'], /lib_tests\.blood/);
  assert.match(scripts['blood:test'], /\[\"test\"\]/);
  assert.match(scripts['blood:test'], /\.blood\/bin\/blood/);

  for (const legacy of ['build:blood', 'check:blood', 'blood:builder', 'blood:docs', 'blood:validate-site', 'blood:cli', 'blood:mcp', 'blood:server', 'blood:packager', 'blood:installer']) {
    assert.equal(typeof scripts[legacy], 'string', `legacy script ${legacy} must remain`);
  }
});

test('all 14 pure-Blood Wasm engines load cleanly with zero host imports, valid exports and lazy workspace RSS', () => {
  assert.equal(PURE_WASM_ENGINES.length, 14);
  for (const name of PURE_WASM_ENGINES) {
    assert.ok(existsSync(resolve(root, 'blood', name, 'src', 'lib_tests.blood')), `${name} should own a lib_tests.blood suite`);
    assert.ok(existsSync(resolve(root, 'runtime/wasm', name + '.mjs')), `${name} should have a compiled Wasm module`);
  }

  const probe = spawnSync(
    process.execPath,
    ['--expose-gc', '--input-type=module', '-e', PROBE],
    {
      cwd: root,
      encoding: 'utf8',
      timeout: 60000,
      env: { ...process.env, BLOOD_ENGINES: JSON.stringify(PURE_WASM_ENGINES) },
    },
  );
  assert.equal(probe.status, 0, `Wasm engine probe failed:\n${probe.stderr || probe.stdout}`);
  assert.equal(probe.stderr, '');
  const report = JSON.parse(probe.stdout);
  assert.deepEqual(
    report.results.map(result => result.name).sort(),
    [...PURE_WASM_ENGINES].sort(),
  );
  for (const result of report.results) {
    assert.ok(result.exports > 0, `${result.name} should expose functions`);
  }
  // The combined declared workspaces exceed 120 MiB, but untouched WebAssembly
  // pages stay virtual so loading all 14 modules does not commit that RSS.
  assert.ok(report.totalWorkspaceBytes >= 120 * 1024 * 1024, `declared workspaces: ${report.totalWorkspaceBytes}`);
  assert.ok(report.rssDelta >= 0, `RSS delta should not be negative: ${report.rssDelta}`);
  assert.ok(
    report.rssDelta < 80 * 1024 * 1024,
    `loading all 14 engines committed ${(report.rssDelta / 1048576).toFixed(1)} MiB RSS; workspaces should remain lazy`,
  );
});

test('all 8 native Blood binaries exist and pass their smoke checks', () => {
  const actual = NATIVE_BINARIES.map(name => resolve(root, 'dist/blood', name));
  for (const binary of actual) {
    assert.ok(existsSync(binary), `${binary} must exist (run npm run blood:native)`);
    const info = statSync(binary);
    assert.ok(info.isFile(), `${binary} must be a file`);
    assert.ok(info.size > 0, `${binary} must be non-empty`);
  }

  const run = (name, args, options = {}) => spawnSync(
    resolve(root, 'dist/blood', name),
    args,
    { cwd: root, encoding: 'utf8', timeout: 30000, ...options },
  );

  const builder = run('builder', ['--list']);
  assert.equal(builder.status, 0, builder.stderr || builder.stdout);
  assert.match(builder.stdout, /^wasm agent \d+ lines$/m);
  assert.match(builder.stdout, /^native builder \d+ lines$/m);

  const cli = run('cli', ['--help']);
  assert.equal(cli.status, 0, cli.stderr || cli.stdout);
  assert.match(cli.stdout, /web-sim/);

  const docs = run('docs-checker', []);
  assert.equal(docs.status, 0, docs.stderr || docs.stdout);
  assert.equal(docs.stderr, '');
  assert.match(docs.stdout, /Checked \d+ Markdown files and \d+ relative links\./);
  assert.match(docs.stdout, /Verified \d+ agent\/protocol\.mjs commands in docs\/agent-reference\.md\./);

  const installer = run('installer', ['--help']);
  assert.equal(installer.status, 0, installer.stderr || installer.stdout);
  assert.match(installer.stdout, /usage: installer/);

  const mcp = run('mcp', [], {
    input: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'blood-wiring-parity', version: '1.0.0' },
      },
    }) + '\n',
  });
  assert.equal(mcp.status, 0, mcp.stderr || mcp.stdout);
  assert.equal(mcp.stderr, '');
  const hello = JSON.parse(mcp.stdout.trim().split('\n')[0]);
  assert.equal(hello.jsonrpc, '2.0');
  assert.equal(hello.id, 1);
  assert.equal(hello.result?.serverInfo?.name, 'web-sim');

  const packager = run('packager', ['--help']);
  assert.equal(packager.status, 0, packager.stderr || packager.stdout);
  assert.match(packager.stdout, /Usage: packager/);

  const server = run('server', ['--help']);
  assert.equal(server.status, 0, server.stderr || server.stdout);
  assert.match(server.stdout, /Usage: server/);

  const siteDir = mkdtempSync(join(tmpdir(), 'blood-site-validator-'));
  try {
    writeFileSync(join(siteDir, 'index.html'), '<!doctype html><title>ok</title>');
    const validator = run('site-validator', [siteDir]);
    assert.equal(validator.status, 0, validator.stderr || validator.stdout);
    assert.match(validator.stdout, /Static build size summary:/);
    assert.match(validator.stdout, /HTML/);
  } finally {
    rmSync(siteDir, { recursive: true, force: true });
  }
});
