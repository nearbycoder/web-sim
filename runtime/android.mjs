import { execFile, spawn } from 'node:child_process';
import { createHash, randomInt } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { copyFile, lstat, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import * as library from './install.mjs';
import { packets, streamCall, streamRules, streamValue } from './stream.mjs';
import { metrics } from './devices.mjs';
import makeAndroidRuntimeCore from './wasm/android-runtime-core.mjs';

const androidCore = makeAndroidRuntimeCore({});

const run = promisify(execFile);
const adb = resolve('.work/android-sdk/platform-tools/adb');
const server = resolve('.work/downloads/scrcpy-server');
const target = ['-s', 'emulator-5580'];
const command = (...args) => run(adb, [...target, ...args], {
  timeout: streamCall(streamRules().adb_timeout, args[0], args[1]),
});

const isWebSim = async execute => streamCall(streamRules().is_websim_avd, (await execute('emu', 'avd', 'name')).stdout);
async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
// The importer publishes by rename. Avoid rehashing a large unchanged local
// archive every time a new reference session lists the same build.
const localDigests = new Map();
async function localDigest(path) {
  const file = await lstat(path, { bigint: true });
  if (!file.isFile()) return;
  const o = streamRules(), key = streamValue(o.digest_key, file);
  return streamValue(o.cached_digest, localDigests, path, key) ??
    streamValue(o.save_digest, localDigests, path, key, await sha256(path));
}

async function registered(root, id) {
  const o = streamRules();
  if (!streamCall(o.valid_registered_id, root, id)) return;
  const dir = join(root, id), manifest = join(dir, 'manifest.json');
  if (!(await lstat(dir)).isDirectory() || !(await lstat(manifest)).isFile() ||
      !(await lstat(join(dir, 'program'))).isFile()) return;
  return streamValue(o.apk_record, id, JSON.parse(await readFile(manifest, 'utf8')));
}

async function candidates(root, only, webBuilds) {
  const o = streamRules(), records = new Map(), mode = streamCall(o.candidate_mode, root, only);
  if (mode & 1) streamCall(o.collect_web_candidates, records, await webBuilds(), only);
  if (!(mode & 6)) return records;
  const ids = mode & 2 ? [only] : await readdir(root, { withFileTypes: true })
    .then(entries => streamValue(o.filter_apk_dirs, entries))
    .catch(error => { if (error.code !== 'ENOENT') throw error; return []; });
  for (const id of ids) {
    try {
      const record = await registered(root, id);
      if (record) records.set(id, record);
    } catch {}
  }
  return records;
}

export async function referenceRoute(url, root = library.androidRoot, webBuilds = library.webBuilds) {
  const id = streamValue(streamRules().route_id, url);
  if (id && (await candidates(root, id, webBuilds)).has(id)) return id;
}

async function installedDigest(execute, bundle) {
  const o = streamRules();
  const base = streamValue(o.parse_pm_path, (await execute('shell', 'pm', 'path', bundle)).stdout);
  if (base) return streamValue(o.parse_sha256sum, (await execute('shell', 'sha256sum', base)).stdout);
}

async function resolveLauncher(execute, bundle) {
  const o = streamRules();
  const { stdout } = await execute(...streamValue(o.resolve_launcher_args, bundle));
  return streamValue(o.parse_resolved_launcher, bundle, stdout);
}

export async function referenceApps(execute = command, root = library.androidRoot, only, webBuilds = library.webBuilds) {
  const o = streamRules(), matches = new Map(), available = await candidates(root, only, webBuilds);
  if (!available.size || !await isWebSim(execute)) return matches;
  const { stdout } = await execute('shell', 'pm', 'list', 'packages', '-3');
  const digests = new Map(), launchers = new Map();
  for (const app of streamValue(o.installed_candidates, available, stdout)) {
    try {
      const { id, bundle, hash } = app;
      if (streamCall(o.is_imported_id, id) && await localDigest(join(root, id, 'program')) !== hash) continue;
      if (!digests.has(bundle)) digests.set(bundle, await installedDigest(execute, bundle));
      if (digests.get(bundle) !== hash) continue;
      if (!app.activity && !launchers.has(bundle)) launchers.set(bundle, await resolveLauncher(execute, bundle));
      streamCall(o.record_match, matches, app, launchers);
    } catch {}
  }
  return matches;
}

export async function deviceInfo() {
  if (!existsSync(adb) || !existsSync(server)) return null;
  try {
    return await isWebSim(command) ? streamValue(streamRules().device_info, await referenceApps(), target[1]) : null;
  } catch { return null; }
}

export async function installReference(path, execute = command, source = library) {
  const o = streamRules();
  streamCall(o.check_apk_path, path);
  streamCall(o.check_websim, await isWebSim(execute));
  streamCall(o.check_boot_completed, (await execute('shell', 'getprop', 'sys.boot_completed')).stdout);
  const app = await source.installBuild(path), root = source.androidRoot;
  const record = streamValue(o.require_install_record, app);
  streamCall(o.verify_catalog_record, await registered(root, app.id), record);
  const temp = await mkdtemp(join(root, '.reference-'));
  try {
    const copy = join(temp, 'package.apk');
    await copyFile(join(root, app.id, 'program'), copy);
    streamCall(o.verify_copy_digest, await sha256(copy), record);
    streamCall(o.check_websim, await isWebSim(execute));
    try {
      const result = await execute('install', '-r', copy);
      if (!streamCall(o.install_succeeded, result.stdout)) throw result;
    } catch (error) { streamCall(o.install_failed, error); }
    streamCall(o.verify_installed_app, await referenceApps(execute, root, app.id), app.id);
    return record;
  } finally { await rm(temp, { recursive: true, force: true }); }
}

let current, resizing = Promise.resolve();
const coordinate = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
export const referenceDisplay = m => JSON.parse(androidCore.display_profile(
  coordinate(m?.px), coordinate(m?.py), coordinate(m?.dpi)));
async function changeDisplay(device, open, rotated) {
  const m = metrics(device, open, rotated);
  for (const args of JSON.parse(androidCore.wm_commands(
    coordinate(m.px), coordinate(m.py), coordinate(m.dpi)))) await command(...args);
  return m;
}
export async function androidSession(client, id) {
  const o = streamRules(), lease = o.claim_reference();
  if (!lease) return client.close(4001, o.reference_busy_message());
  const release = () => o.release_reference(lease);
  client.once('close', release);
  let app;
  try { app = (await referenceApps(command, library.androidRoot, id)).get(id); }
  catch (error) { release(); throw error; }
  if (!streamCall(o.accept_session, app, client, lease)) return;

  const state = streamValue(o.init_session, app, randomInt(0x7fffffff), target, lease);
  const listener = createServer();
  const timer = setTimeout(() => end(1011, o.session_reason('timeout')), 18000);
  const end = (code = 1000, reason = '') => streamCall(o.end_session, state, client, listener, code, reason, ops);
  const fault = error => streamCall(o.fault_session, state, client, listener, error, ops);
  const queue = (fn, fail) => { resizing = resizing.then(() => state.ended ? undefined : fn()).catch(fail); };
  async function launch(restart) {
    if (!streamCall(o.same_reference, (await referenceApps(command, library.androidRoot, id)).get(id), app))
      return end(1011, o.session_reason('changed'));
    for (const args of streamValue(o.launch_commands, state, restart)) {
      if (state.ended) return;
      await command(...args);
    }
    streamCall(o.tell_app, client, state.pkg);
  }
  const ops = {
    fault,
    clearTimer: () => clearTimeout(timer),
    cleanup: () => { clearTimeout(timer); if (current === end) current = undefined; },
    unreverse: name => command('reverse', '--remove', name).catch(() => {}),
    warn: code => console.warn('Android reference transport failed', code),
    silent: () => streamCall(o.tell_silent, client),
    disconnected: () => end(1011, o.session_reason('disconnected')),
    launch: restart => launch(restart).catch(fault),
    resize: (device, open, rotated) => queue(async () =>
      streamCall(o.tell_profile, client, await changeDisplay(device, open, rotated)), fault),
    appearance: night => queue(() => command('shell', 'cmd', 'uimode', 'night', night),
      () => streamCall(o.tell_appearance_unavailable, client)),
    stream: (socket, index, codec) => {
      const receive = packets(codec,
        (w, h) => streamCall(o.stream_size, index, state, client, w, h),
        frame => streamCall(o.deliver_frame, index, state, client, frame, ops));
      socket.on('data', chunk => {
        try { receive(chunk); } catch (error) { streamCall(o.stream_error, index, socket, error, state, client, listener, ops); }
      });
    },
  };
  current = end;
  client.on('close', () => end());
  client.on('error', () => end());
  listener.on('error', fault);
  client.on('message', data => streamCall(o.client_message, data, state, ops));
  streamCall(o.tell_connected, client);
  listener.on('connection', socket => streamCall(o.route_socket, state, socket, listener, ops));
  try {
    await new Promise((ok, fail) => { listener.once('error', fail); listener.listen(0, '127.0.0.1', ok); });
    if (state.ended) return;
    await command('push', server, state.jar);
    if (state.ended) return;
    await command('reverse', state.name, 'tcp:' + listener.address().port);
    if (state.ended) { await command('reverse', '--remove', state.name); return; }
    await resizing;
    await launch(false);
    if (state.ended) return;
    state.proc = spawn(adb, state.args, { stdio: ['ignore', 'inherit', 'inherit'] });
    state.proc.once('error', fault);
    state.proc.once('exit', () => end(1011, o.session_reason('exited')));
  } catch (error) { fault(error); }
}

export function closeDevice() { current?.(); }
