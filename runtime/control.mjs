import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { access, chmod, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, dirname } from 'node:path';
import { WebSocketServer } from 'ws';
import { parseCommand } from '../agent/protocol.mjs';
import { socketPath } from '../agent/client.mjs';
import { byId, devices, metrics } from './devices.mjs';

const uid = () => randomBytes(6).toString('hex');

async function chrome() {
  if (process.env.WEB_SIM_CHROME) return process.env.WEB_SIM_CHROME;
  const paths = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
  for (const folder of process.env.PATH.split(delimiter)) {
    for (const name of ['google-chrome-stable','google-chrome','chromium','chromium-browser']) paths.push(join(folder,name));
  }
  for (const path of paths) {
    try { await access(path,1); return path; } catch {}
  }
  throw new Error('Install Chrome/Chromium or set WEB_SIM_CHROME before starting Web Sim. Manual tabs also work.');
}

function catalog({os,search = ''}) {
  const q = search.toLowerCase();
  const dimensions = ({px,py,width,height}) => ({pixels:[px,py],layout:[width,height]});
  return devices.filter(d => (!os || d.os === os) && [d.name,d.id,d.family].some(s => s.toLowerCase().includes(q))).map(d => ({
    id:d.id,name:d.name,os:d.os,scale:d.scale,...dimensions(metrics(d)),inner:d.inner ? dimensions(metrics(d,true)) : undefined,
  }));
}

// Only the owner of this Unix socket may issue commands. The same-origin browser
// channel can announce its own state and answer a pending request for its own tab.
export function control(port, manifest) {
  const sessions = new Map();
  const children = new Map();
  const waiting = new Map();
  const web = new WebSocketServer({noServer:true,perMessageDeflate:false,maxPayload:40*1024*1024});
  let stopping = false;

  function connect(client) {
    const session = uid();
    let owner;
    const pending = new Map();
    let tail = Promise.resolve();
    function request(name,args) {
      return new Promise((resolve,reject) => {
        if (client.readyState !== 1) return reject(new Error('Tab closed.'));
        const id = uid();
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error('Tab timed out. Check that the app is responsive.'));
        }, Math.max(18000,(args.timeout || args.duration || 0) + (args.delay || 0) + (args.hold || 0) + 5000));
        pending.set(id,{resolve,reject,timer});
        client.send(JSON.stringify({id,name,args}));
      });
    }
    const tab = {
      session,
      send(name,args) {
        const result = tail.then(() => request(name,args));
        tail = result.catch(() => {});
        return result;
      },
    };
    client.on('error', () => client.terminate());
    client.on('close', () => {
      sessions.delete(session);
      for (const p of pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error('The tab disconnected.'));
      }
      pending.clear();
    });
    client.on('message', data => {
      let message;
      try { message = JSON.parse(data); } catch { return; }
      if (!message || typeof message !== 'object') return;
      if (message.type === 'status') {
        if (!sessions.has(session)) {
          owner = children.get(message.token);
          if (owner) owner.session = session;
          sessions.set(session,tab);
          client.send(JSON.stringify({type:'connected',session}));
        }
        const {app,device,state,runtime} = message;
        tab.status = {session,app,device,state,runtime,managed:!!owner};
        if (owner && waiting.has(owner.token)) waiting.get(owner.token).resolve(tab.status);
        return;
      }
      const item = pending.get(message.id);
      if (!item) return;
      clearTimeout(item.timer);
      pending.delete(message.id);
      if (message.error) item.reject(new Error(message.error));
      else item.resolve({...message.result,session});
    });
  }

  async function open(args) {
    const app = (await manifest()).builds.find(a => args.app ? a.id === args.app : true);
    const device = byId.get(args.device || 'iphone-18-pro');
    if (!app || !device) throw new Error('Unknown build or device. See apps and devices.');
    if (args.fold && !device.inner) throw new Error('Choose a foldable device.');
    if (app.landscapeOnly && args.orientation === 'portrait') throw new Error('This app requires landscape.');
    const binary = await chrome();
    const profile = await mkdtemp(join(tmpdir(),'web-sim-'));
    const token = randomBytes(16).toString('hex');
    const query = new URLSearchParams({app:app.id,device:device.id});
    if (args.fold === 'open') query.set('fold','open');
    if (args.orientation && (args.orientation === 'landscape') !== metrics(device,args.fold === 'open').landscape) query.set('rotate','1');
    const gpu = process.env.WEB_SIM_GPU || (process.platform === 'linux' && existsSync('/dev/dri/renderD128') ? 'vulkan' : 'auto');
    const child = spawn(binary,[
      '--headless','--no-first-run','--no-default-browser-check','--disable-background-networking',
      ...(gpu === 'vulkan' ? ['--enable-gpu','--use-angle=vulkan','--use-gl=angle','--enable-features=Vulkan','--disable-vulkan-surface'] : []),
      ...(process.env.WEB_SIM_BENCHMARK === '1' ? ['--disable-gpu-vsync','--disable-frame-rate-limit'] : []),
      '--disable-background-timer-throttling','--disable-renderer-backgrounding','--window-size=1280,900',
      '--user-data-dir=' + profile,'http://127.0.0.1:' + port + '/?' + query + '#agent=' + token,
    ],{stdio:'ignore'});
    const owner = {token,child};
    children.set(token,owner);
    const done = new Promise((resolve,reject) => waiting.set(token,{resolve,reject}));
    const timer = setTimeout(() => {
      waiting.get(token)?.reject(new Error('Chrome did not connect. Check WEB_SIM_CHROME or open a tab manually.'));
      child.kill();
    },25000);
    child.once('error', error => waiting.get(token)?.reject(error));
    child.once('close', () => {
      children.delete(token);
      waiting.get(token)?.reject(new Error('Headless Chrome exited before connecting.'));
      rm(profile,{recursive:true,force:true,maxRetries:4}).catch(console.warn);
    });
    try { return await done; }
    finally { clearTimeout(timer); waiting.delete(token); }
  }

  async function dispatch(name,input) {
    const args = parseCommand(name,input);
    switch (name) {
      case 'sessions': return Array.from(sessions.values(),tab => tab.status);
      case 'devices': return catalog(args);
      case 'apps': {
        const {device,builds} = await manifest();
        return {android:device,builds:builds.map(({id,title,version,engine,targets}) => ({id,title,version,engine,targets}))};
      }
      case 'open': return open(args);
    }
    if (!sessions.size) throw new Error('No connected tabs. Open http://localhost:' + port + ' or use open.');
    const tab = args.session ? sessions.get(args.session) : sessions.size === 1 && sessions.values().next().value;
    if (!tab) throw new Error('Specify one of the session IDs from sessions.');
    if (name === 'close') {
      const owner = Array.from(children.values()).find(c => c.session === tab.session);
      if (!owner) throw new Error('Only headless sessions created by open can be closed.');
      owner.child.kill();
      return {closed:tab.session};
    }
    return tab.send(name,args);
  }

  const local = createServer(async (req,res) => {
    res.setHeader('Content-Type','application/json');
    if (req.method !== 'POST' || req.url !== '/command') return res.writeHead(404).end();
    try {
      let raw = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 16384) throw new Error('Command too large.');
      }
      const {name,args} = JSON.parse(raw);
      const result = await dispatch(name,args);
      res.end(JSON.stringify({result}));
    } catch (error) { res.writeHead(400).end(JSON.stringify({error:error.message})); }
  });

  return {
    async listen() {
      const path = socketPath(port);
      await mkdir(dirname(path),{recursive:true,mode:0o700});
      // Called only after successfully binding the unique corresponding TCP port.
      await rm(path,{force:true});
      local.listen(path);
      await once(local,'listening');
      await chmod(path,0o600);
    },
    upgrade(req,socket,head) {
      if (stopping) return socket.destroy();
      web.handleUpgrade(req,socket,head,connect);
    },
    close() {
      stopping = true;
      for (const child of children.values()) child.child.kill();
      for (const client of web.clients) client.terminate();
      web.close();
      local.close();
      local.closeAllConnections();
    },
  };
}
