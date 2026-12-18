import { execFile, spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { keyPacket, packets, touchPacket } from './stream.mjs';
import { byId, metrics } from './devices.mjs';

const run = promisify(execFile);
const adb = resolve('.work/android-sdk/platform-tools/adb');
const server = resolve('.work/downloads/scrcpy-server');
const target = ['-s', 'emulator-5580'];
const packages = new Map([
  ['traffic', 'com.nearbycoder.therewastraffic'],
  ['mitts', 'com.nearbycoder.hotmitts'],
]);
const command = (...args) => run(adb, [...target, ...args], { timeout: 8000 });

export async function deviceInfo() {
  if (!existsSync(adb) || !existsSync(server)) return null;
  try {
    const { stdout } = await command('emu', 'avd', 'name');
    if (stdout.split(/\r?\n/)[0] !== 'WebSim') return null;
    const { stdout: installed } = await command('shell', 'pm', 'list', 'packages', '-3');
    const games = [...packages].filter(([, id]) => installed.includes('package:' + id + '\n')).map(([game]) => game);
    return { games, label: 'Pixel 7', os: 'Android 15', serial: target[1] };
  } catch { return null; }
}

let current;
let resizing = Promise.resolve();
// WindowManager receives actual display pixels and Android density. Interactions
// continue in the same activity so apps see configuration changes and rotations.
async function changeDisplay(device, open, rotated) {
  const m = metrics(device, open, rotated);
  const size = Math.min(m.px, m.py) + 'x' + Math.max(m.px, m.py);
  await command('shell', 'wm', 'size', size);
  await command('shell', 'wm', 'density', String(m.dpi));
  await command('shell', 'wm', 'user-rotation', 'lock', m.landscape ? '1' : '0');
  return m;
}
export async function androidSession(client, game) {
  const info = await deviceInfo();
  const pkg = packages.get(game);
  if (!pkg || !info?.games.includes(game)) {
    return client.close(1011, 'Start the WebSim emulator and install this game first.');
  }
  if (client.readyState !== 1) return;
  current?.end(4001, 'This device was opened in another tab.');
  const scid = randomInt(0x7fffffff).toString(16).padStart(8, '0');
  const name = 'localabstract:scrcpy_' + scid;
  const jar = '/data/local/tmp/web-sim-5.1.jar';
  const sockets = [];
  let process, ended = false, width = 0, height = 0, muted = true, dropped = false;
  const tell = data => { if (client.readyState === 1) client.send(JSON.stringify(data)); };
  const listener = createServer();
  const timer = setTimeout(() => end(1011, 'Android did not start the video stream.'), 18000);

  function end(code = 1000, reason = '') {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    listener.close();
    for (const socket of sockets) socket.destroy();
    process?.kill();
    command('reverse', '--remove', name).catch(() => {});
    if (current?.end === end) current = undefined;
    if (client.readyState === 1) client.close(code, reason);
  }

  current = { end };
  client.on('close', () => end());
  client.on('error', () => end());
  const fault = (error) => {
    if (!ended) console.warn('Android stream:', error.message);
    end(1011, 'Android video stopped. Reconnect to the emulator.');
  };
  listener.on('error', fault);

  async function launch(restart) {
    if (restart) await command('shell', 'am', 'force-stop', pkg);
    if (ended) return;
    await command('shell', 'am', 'start', '-n', pkg + '/com.unity3d.player.UnityPlayerGameActivity');
    tell({ type: 'app', pkg });
  }
  function resize(msg) {
    const device = byId.get(msg.id);
    if (device?.os !== 'android') return;
    resizing = resizing.then(async () => {
      if (ended) return;
      const screen = await changeDisplay(device, !!msg.open, !!msg.rotated);
      tell({ type: 'profile', width: screen.px, height: screen.py, dpi: screen.dpi });
    }).catch(fault);
  }

  client.on('message', data => {
    const control = sockets[2];
    if (ended) return;
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'sound') {
      muted = !msg.enabled;
      return;
    }
    if (msg.type === 'profile') return resize(msg);
    if (!control) return;
    switch (msg.type) {
      case 'tap': {
        const bytes = touchPacket(msg, width, height);
        if (bytes) control.write(bytes);
        break;
      }
      case 'key': {
        const bytes = keyPacket(msg.code, msg.up);
        if (bytes) control.write(bytes);
        break;
      }
      case 'launch': launch(!!msg.restart).catch(fault); break;
      case 'rotate': control.write(Buffer.from([11])); break;
      case 'refresh': control.write(Buffer.from([17])); break;
    }
  });
  tell({ type:'connected' });

  listener.on('connection', socket => {
    if (ended || sockets.length >= 3) return socket.destroy();
    socket.setNoDelay(true);
    const index = sockets.push(socket) - 1;
    socket.on('error', index === 1 ? () => tell({ type: 'silent' }) : fault);
    if (index !== 1) socket.on('close', () => end(1011, 'Emulator disconnected.'));
    if (index === 2) {
      listener.close();
      socket.resume();
      return;
    }
    const receive = index === 0 ? packets(0x68323634, (w, h) => {
      width = w;
      height = h;
      tell({ type: 'size', width, height });
    }, frame => {
      clearTimeout(timer);
      if (client.readyState !== 1) return;
      if (client.bufferedAmount > 1_500_000 && !(frame[0] & 0x40)) {
        dropped = true;
        return;
      }
      if (dropped && !(frame[0] & 0x60)) return;
      if (frame[0] & 0x20) dropped = false;
      client.send(frame);
    }) : packets(0x00726177, () => {}, packet => {
      if (muted || client.readyState !== 1 || client.bufferedAmount > 500000) return;
      packet[0] = 0x80;
      client.send(packet);
    });
    socket.on('data', chunk => {
      try { receive(chunk); } catch (error) {
        if (index === 1) { tell({ type: 'silent' }); socket.destroy(); } else fault(error);
      }
    });
  });
  try {
    await new Promise((ok, fail) => {
      listener.once('error', fail);
      listener.listen(0, '127.0.0.1', ok);
    });
    if (ended) return;
    const port = listener.address().port;
    await command('push', server, jar);
    if (ended) return;
    await command('reverse', name, 'tcp:' + port);
    if (ended) { await command('reverse', '--remove', name); return; }
    await resizing;
    await launch(false);
    if (ended) return;
    process = spawn(adb, [...target, 'shell', 'CLASSPATH=' + jar, 'app_process', '/',
      'com.genymobile.scrcpy.Server', '5.1', 'scid=' + scid, 'log_level=warn',
      'send_device_meta=false', 'clipboard_autosync=false', 'cleanup=false',
      'video_codec=h264', 'video_bit_rate=7500000', 'max_fps=45', 'audio_codec=raw',
      'video_codec_options=i-frame-interval=1'], { stdio: ['ignore', 'inherit', 'inherit'] });
    process.once('error', fault);
    process.once('exit', () => end(1011, 'Screen capture ended.'));
  } catch (error) { fault(error); }
}

export function closeDevice() { current?.end(); }
