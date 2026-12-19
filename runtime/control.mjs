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
import { agent } from '../agent/rules.mjs';
import { socketPath } from '../agent/client.mjs';
import { observations } from './agent.mjs';

const uid = () => randomBytes(6).toString('hex');

async function chrome() {
  if (process.env.WEB_SIM_CHROME) return process.env.WEB_SIM_CHROME;
  for (const path of observations.command('chrome_paths', process.env.PATH.split(delimiter), {join}))
    try { await access(path,1); return path; } catch {}
  throw new Error(agent.control_error('chrome_missing'));
}

// Only the owner of this Unix socket may issue commands. The same-origin browser
// channel can announce its own state and answer a pending request for its own tab.
export function control(port, manifest, installBuild) {
  const sessions = new Map(), children = new Map(), waiting = new Map();
  const web = new WebSocketServer({noServer:true,perMessageDeflate:false,maxPayload:agent.response_bytes()});
  let stopping = false, installing = Promise.resolve();

  function connect(client) {
    const session = uid(), pending = new Map();
    let tail = Promise.resolve(), inputs = tail;
    const request = (name,args) => new Promise((resolve,reject) => {
      if (client.readyState !== 1) return reject(new Error(agent.control_error('tab_closed')));
      const id = uid();
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(agent.control_error('tab_timeout')));
      }, agent.command_timeout(args.timeout||0,args.duration||0,args.delay||0,args.hold||0));
      pending.set(id,{resolve,reject,timer});
      client.send(JSON.stringify({id,name,args}));
    });
    const tab = {
      session,
      send(name,args) {
        // A sample may observe concurrent input. A pending install, launch,
        // capture or other command still forms an ordering barrier.
        const lane = agent.command_lane(name);
        const ready = lane === 'input' ? inputs : Promise.all([tail,inputs]).then(() => {});
        const result = ready.then(() => request(name,args));
        const settled = result.then(() => {},() => {});
        if (lane !== 'input') tail = settled;
        inputs = lane === 'observe' ? ready : settled;
        return result;
      },
    };
    const ctx = {sessions,children,waiting,pending,tab,session,clear:clearTimeout,
      send:m => client.send(JSON.stringify(m)),reject:(p,e) => p.reject(new Error(e))};
    client.on('error', () => client.terminate());
    client.on('close', () => observations.command('ws_close',ctx));
    client.on('message', data => {
      try { const m = JSON.parse(data); if (m && typeof m === 'object') observations.command('ws_message',ctx,m); } catch {}
    });
  }

  async function selection(name,args) {
    const builds = agent.needs_build(name,!!args.app) ? (await manifest()).builds : undefined;
    return observations.selection(name,args,builds);
  }

  async function open(args) {
    const {app,device,query} = await selection('open',args);
    const binary = await chrome(), profile = await mkdtemp(join(tmpdir(),'web-sim-'));
    const token = randomBytes(16).toString('hex');
    const vulkan = agent.headless_vulkan(process.env.WEB_SIM_GPU||'',process.platform==='linux',existsSync('/dev/dri/renderD128'));
    const child = spawn(binary,observations.command('chrome_args',{
      vulkan,benchmark:process.env.WEB_SIM_BENCHMARK === '1',profile,port,query:'' + new URLSearchParams(query),token,
    }),{stdio:'ignore'});
    children.set(token,{token,child});
    const done = new Promise((resolve,reject) => waiting.set(token,{resolve,reject}));
    const timer = setTimeout(() => {
      waiting.get(token)?.reject(new Error(agent.control_error('connect_timeout')));
      child.kill();
    },agent.connect_timeout());
    child.once('error', error => waiting.get(token)?.reject(error));
    child.once('close', () => {
      children.delete(token);
      waiting.get(token)?.reject(new Error(agent.control_error('chrome_exited')));
      rm(profile,{recursive:true,force:true,maxRetries:4}).catch(console.warn);
    });
    try { return observations.command('verify_open',child,app,device,await done); }
    finally { clearTimeout(timer); waiting.delete(token); }
  }

  async function dispatch(name,input) {
    const args = parseCommand(name,input);
    const {route,tab,value} = observations.command('server_route',{sessions,children,port},args,name);
    if (value !== undefined) return value;
    if (route === 'devices') return observations.devices(args,(await selection(name,args)).app);
    if (route === 'apps') return observations.apps(await manifest());
    if (route === 'open') return open(args);
    if (route === 'publish' || route === 'install') {
      // Only a request on the private Unix socket may read local files.
      // The live tab receives a catalog ID and never sees a host file path.
      const target = route === 'publish' ? tab : undefined;
      const operation = installing.then(async () => {
        const app = await installBuild(args.path);
        let launched = false;
        if (target) {
          try { launched = observations.confirm(app,args,await target.send('install',{app:app.id,launch:args.launch})); }
          catch (error) { throw new Error(agent.control_error('install_tab').replace('%1',app.id) + error.message); }
        }
        return observations.receipt(app,launched,target?.session);
      });
      installing = operation.catch(() => {});
      return operation;
    }
    if (route === 'launch') {
      const {app} = await selection(name,args);
      return observations.command('verify_launch',app,args,await tab.send(name,args));
    }
    return tab.send(name,args);
  }

  const local = createServer(async (req,res) => {
    res.setHeader('Content-Type','application/json');
    if (!agent.accepts_command(req.method,req.url)) return res.writeHead(404).end();
    try {
      let raw = '', bytes = 0;
      req.setEncoding('utf8');
      for await (const chunk of req) {
        if ((bytes += Buffer.byteLength(chunk)) > agent.command_bytes()) throw new Error(agent.control_error('too_large'));
        raw += chunk;
      }
      const {name,args} = JSON.parse(raw);
      res.end(JSON.stringify({result:await dispatch(name,args)}));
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
    upgrade(req,socket,head) { if (stopping) socket.destroy(); else web.handleUpgrade(req,socket,head,connect); },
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
