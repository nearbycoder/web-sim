// Cross-build with the same Node release as the executable being injected.
// https://nodejs.org/dist/v26.15.1/SHASUMS256.txt
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, open, rename, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

export const nodeVersion = 'v26.15.1';
const cache = resolve(import.meta.dirname, '../../.work/release/node');

function fallbackReleaseOptions() {
  const list = ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'win-x64', 'win-arm64'];
  const valid = target => list.includes(target);
  const os = target => !valid(target) ? '' : target.startsWith('win-') ? 'win'
    : target.startsWith('darwin-') ? 'darwin' : 'linux';
  const arch = target => !valid(target) ? '' : target.endsWith('-arm64') ? 'arm64' : 'x64';
  const validMatrix = (all, requested, host) =>
    !(all && requested) && valid(host) && (all || !requested || valid(requested));
  return {
    release_targets: () => list.join(','),
    target_valid: valid,
    target_os: os,
    target_arch: arch,
    target_is_windows: target => os(target) === 'win',
    target_is_darwin: target => os(target) === 'darwin',
    target_is_linux: target => os(target) === 'linux',
    target_is_arm64: target => arch(target) === 'arm64',
    host_target: (platform, machine) => {
      const target = (platform === 'win32' ? 'win' : platform) + '-' + machine;
      return valid(target) ? target : '';
    },
    matrix_valid: validMatrix,
    matrix_selection: (all, requested, host) => {
      if (!validMatrix(all, requested, host)) return '';
      return all ? list.join(',') : requested || host;
    },
  };
}

async function loadReleaseOptions() {
  const candidates = [new URL('../../runtime/wasm/release-options.mjs', import.meta.url)];
  let directory = dirname(import.meta.dirname);
  while (true) {
    candidates.push(join(directory, 'runtime/wasm/release-options.mjs'));
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    const url = typeof candidate === 'string' ? pathToFileURL(candidate).href : candidate.href;
    return (await import(url)).default({});
  }
  return fallbackReleaseOptions();
}

const releaseOptions = await loadReleaseOptions();
const execute = promisify(execFile);
const identifier = 'io.github.nearbycoder.web-sim';

// Pin both the upstream archive and the prepared SEA input. In particular,
// an executable left behind in a build cache never bypasses verification.
const hashes = {
  'linux-x64': [
    '1866b4e5a0116e006cdffd40c32980429760613406df18fa5e8900efd0a662cd',
    '6ed25b3b5f44fc7cc4802bd4e71535b0a55a0b693f4d60c7f134b0ee06042a33',
  ],
  'linux-arm64': [
    '445cbe20f8dd106dabd470c81bcb0f7758684dac81dc2b68dffcb8af6de927b5',
    '62ef2e996f2243b00e542354359321a1fad6325906847ae49f6df1db3c2b5f5b',
  ],
  'darwin-x64': [
    'e03baed9ebdf74d98987bff133984d3546458ace517fe6669c6e995ff0c61a32',
    'e1c662e6fbcaa462bebf5aad30346e71c77ee18fb4b82cce2acdef5613985bda',
  ],
  'darwin-arm64': [
    '61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515',
    '7bc30ef77e903a8c55b5a37593066215598f18069d0f054d4b90db5011749470',
  ],
  'win-x64': [
    'd2547f11d5f9b9d227c73ae32ce7c47ea9acfdf1fe77421268909c5e0c37de1e',
    '53398a92c267071d4cf547bdca5af329d6b0165625feb65cb4a9832fd7a30c0a',
  ],
  'win-arm64': [
    '41319cc1ed09ff2ec785fcc23343867d03e9479c5ebed3546a7fa50fb220729a',
    '0c69325e0f20f454aef9eb2bd3ad5c51b9fa66a6d35c6cdbbcf17e8a649d85d1',
  ],
};
export const targets = Object.freeze(releaseOptions.release_targets().split(','));

const targetOs = target => releaseOptions.target_os(typeof target === 'string' ? target : '');
const targetArch = target => releaseOptions.target_arch(typeof target === 'string' ? target : '');

export const hostTarget = (platform = process.platform, arch = process.arch) =>
  releaseOptions.host_target(String(platform), String(arch));

export function selectTargets({ all = false, target = '', host = hostTarget() } = {}) {
  if (!releaseOptions.matrix_valid(!!all, target || '', host || ''))
    throw new Error('Choose one supported --target or --all. See npm run package -- --help.');
  const selected = releaseOptions.matrix_selection(!!all, target || '', host || '');
  return selected ? selected.split(',') : [];
}

function requireTarget(target) {
  if (typeof target !== 'string' || !releaseOptions.target_valid(target))
    throw new Error('Unsupported release target: ' + target);
}

async function verify(file, expected) {
  const info = await lstat(file);
  if (!info.isFile()) throw new Error('Expected a regular file at ' + file);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if (hash.digest('hex') !== expected) throw new Error('SHA-256 mismatch for ' + file);
}

async function cached(file, expected, create) {
  try {
    await verify(file, expected);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await mkdir(dirname(file), {recursive:true});
    const folder = await mkdtemp(join(dirname(file), '.prepare-'));
    const temporary = join(folder, basename(file));
    try {
      await create(temporary);
      await verify(temporary, expected);
      await rename(temporary, file);
    } finally {
      await rm(folder, {recursive:true, force:true});
    }
  }
  return file;
}

async function unpack(url, entry, output, [archiveHash, executableHash], offline, prepare) {
  const archive = await cached(join(cache, basename(url)), archiveHash, file => {
    if (offline || process.env.WEB_SIM_OFFLINE === '1')
      throw new Error('Offline release needs the cached archive ' + basename(url));
    return execute('curl', ['--disable','--fail','--silent','--show-error','--location',
      '--proto','=https','--proto-redir','=https','--retry','3','--connect-timeout','20',
      '--max-time','240','--output',file,url]);
  });
  const file = await cached(join(cache, output), executableHash, async temp => {
    // Read just this member to our own file. Never unpack the archive tree
    // or install the distribution's npm, symlinks, launchers, etc.
    const unzip = archive.endsWith('.zip') && process.platform !== 'win32';
    const child = spawn(unzip ? 'unzip' : 'tar', [unzip ? '-p' : '-xOf',archive,entry], {
      stdio:['ignore','pipe','inherit'], env:{...process.env,TAR_OPTIONS:'',UNZIP:'',UNZIPOPT:''},
    });
    const [[status]] = await Promise.all([
      once(child, 'close'),
      pipeline(child.stdout, createWriteStream(temp, {flags:'wx', mode:0o600})),
    ]);
    if (status !== 0) throw new Error('Could not extract ' + entry);
    if (prepare) await prepare(temp);
  });
  await chmod(file, 0o755);
  return file;
}

async function readHeader(file, target) {
  const header = Buffer.alloc(4096);
  const handle = await open(file, 'r');
  try {
    const {bytesRead} = await handle.read(header);
    if (bytesRead !== header.length) throw new Error('Truncated executable for ' + target);
    return header;
  } finally { await handle.close(); }
}

// PE32+ offsets from Microsoft's PE Format specification. The certificate
// directory contains a file offset, unlike the other data directories.
function peOffsets(header, target) {
  const pe = header.readUInt32LE(0x3c);
  const optional = pe + 24;
  if (header.readUInt16LE() !== 0x5a4d || optional + 240 > header.length ||
      header.readUInt32LE(pe) !== 0x4550 ||
      header.readUInt16LE(pe+4) !== (targetArch(target) === 'arm64' ? 0xaa64 : 0x8664) ||
      header.readUInt16LE(pe+20) !== 240 || header.readUInt16LE(optional) !== 0x20b ||
      header.readUInt32LE(optional+108) < 5) throw new Error('Expected PE32+ for ' + target);
  return {checksum:optional+64, certificate:optional+112+4*8};
}

// Like signtool remove /s in Node's SEA guide, prepare an unsigned copy.
// Node 26.15.1 otherwise keeps the old Authenticode directory pointing
// into the newly injected resource. The official ZIP stays untouched.
async function prepareWindows(file, target) {
  const header = await readHeader(file, target);
  const {checksum,certificate} = peOffsets(header, target);
  const start = header.readUInt32LE(certificate);
  const size = header.readUInt32LE(certificate+4);
  const handle = await open(file, 'r+');
  try {
    if (start < 4096 || start % 8 || !size || start + size !== (await handle.stat()).size)
      throw new Error('Unexpected Node certificate table for ' + target);
    await handle.write(Buffer.alloc(8), 0, 8, certificate);
    await handle.write(Buffer.alloc(4), 0, 4, checksum);
    await handle.truncate(start);
  } finally { await handle.close(); }
}

export async function prepareNode(target, {offline = false} = {}) {
  requireTarget(target);
  const name = 'node-' + nodeVersion + '-' + target;
  const windows = targetOs(target) === 'win';
  return unpack('https://nodejs.org/dist/' + nodeVersion + '/' + name + (windows ? '.zip' : '.tar.gz'),
    name + (windows ? '/node.exe' : '/bin/node'), name + (windows ? '/sea-node.exe' : '/bin/node'),
    hashes[target], offline, windows ? file => prepareWindows(file, target) : undefined);
}

// https://github.com/indygreg/apple-platform-rs/releases/tag/apple-codesign/0.29.0
const signers = {
  x64: [
    'dbe85cedd8ee4217b64e9a0e4c2aef92ab8bcaaa41f20bde99781ff02e600002',
    'dab9a7465f96aba3c81e793775510f745b91a46b6418e89f7317b5d8fc7bcea2',
  ],
  arm64: [
    '4af92c87ddf52f5f2d1258a3b4e56c7dcb8f1b2468df744976c5f139e031961f',
    '79e9d9a5e36df464f42d23da5ccb97f041b0ad3207e57c9dc0053198193441f5',
  ],
};

async function signMac(file, offline) {
  if (process.platform === 'darwin') {
    await execute('/usr/bin/codesign', ['--force','--sign','-','--identifier',identifier,'--timestamp=none',file]);
    await execute('/usr/bin/codesign', ['--verify','--strict',file]);
    return;
  }
  if (process.platform !== 'linux' || !signers[process.arch])
    throw new Error('Cross-signing macOS executables requires Linux x64 or arm64.');
  const name = 'apple-codesign-0.29.0-' + (process.arch === 'arm64' ? 'aarch64' : 'x86_64') + '-unknown-linux-musl';
  const member = name + '/rcodesign';
  const tool = await unpack('https://github.com/indygreg/apple-platform-rs/releases/download/apple-codesign/0.29.0/' +
    name + '.tar.gz', member, member, signers[process.arch], offline);
  // Never use personal identities, config files or online timestamping.
  await execute(tool, ['--config-file','/dev/null','sign','--timestamp-url','none',
    '--binary-identifier',identifier,file], {env:{}});
}

export async function finishExecutable(target, path, {offline = false} = {}) {
  requireTarget(target);
  const file = resolve(path);
  if (!(await lstat(file)).isFile()) throw new Error('Expected a regular executable: ' + file);
  const header = await readHeader(file, target);
  const os = targetOs(target);
  const arm = targetArch(target) === 'arm64';
  if (os === 'win') {
    const {checksum,certificate} = peOffsets(header, target);
    if (header.readBigUInt64LE(certificate) || header.readUInt32LE(checksum))
      throw new Error('Expected a freshly built unsigned Windows SEA.');
  } else if (os === 'darwin') {
    if (header.readUInt32LE() !== 0xfeedfacf || header.readUInt32LE(4) !== (arm ? 0x100000c : 0x1000007))
      throw new Error('Expected a Mach-O executable for ' + target);
    await signMac(file, offline);
  } else if (os === 'linux') {
    if (header.readUInt32LE() !== 0x464c457f || header[4] !== 2 ||
        header.readUInt16LE(18) !== (arm ? 183 : 62)) throw new Error('Expected an ELF executable for ' + target);
  } else {
    throw new Error('Unsupported release target: ' + target);
  }
  await chmod(file, 0o755);
}
