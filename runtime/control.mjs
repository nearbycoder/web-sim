import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { access, chmod, lstat, mkdir, mkdtemp, open, rename, rm, stat, unlink } from 'node:fs/promises';
import { constants, existsSync, lstatSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { WebSocketServer } from 'ws';
import { parseCommand } from '../agent/protocol.mjs';
import { agent } from '../agent/rules.mjs';
import { checkControlDirectory, controlLocation, localEndpoint } from '../agent/client.mjs';
import { observations } from './agent.mjs';
import makeControlCore from './wasm/control-core.mjs';

const controlCore = makeControlCore({});
const uid = () => randomBytes(6).toString('hex');
const pathList = text => text ? text.split('\0') : [];

export function chromePaths(platform=process.platform, env=process.env, home=homedir()) {
  const windows = platform === 'win32', path = windows ? win32 : posix;
  // Empty or relative PATH entries would let the current directory pick
  // an executable. An explicit WEB_SIM_CHROME remains the user's choice.
  const folders = pathList(controlCore.chrome_path_folders(
    env.PATH || env.Path || '', windows, platform === 'linux', !!env.PATH));
  const rootValues = windows ?
    [env.ProgramW6432,env.ProgramFiles,env['ProgramFiles(x86)'],env.LOCALAPPDATA || path.join(home,'AppData','Local')] :
    ['/Applications',path.join(home,'Applications')];
  const roots = pathList(controlCore.chrome_absolute_paths(
    rootValues.map(value => value || '').join('\0'), windows));
  return observations.command('chrome_paths',folders,{join:path.join,platform,installations:roots});
}

async function chrome() {
  if (process.env.WEB_SIM_CHROME) return process.env.WEB_SIM_CHROME;
  for (const path of chromePaths()) {
    try {
      await access(path,constants.X_OK);
      if ((await stat(path)).isFile()) return path;
    } catch {}
  }
  throw new Error(agent.control_error('chrome_missing'));
}

// fs.open's mode does not set a Windows ACL. Restrict the staging directory
// before creating the file, then protect its own ACL across the rename.
// No shell, account display names, or PATH searches are involved.
function privateWindowsDirectory(directory) {
  const root = process.env.SystemRoot || 'C:\\Windows';
  if (!/^[a-z]:[\\/]/i.test(root)) throw new Error('Invalid Windows system directory.');
  const system = join(root,'System32');
  const opts = {windowsHide:true,timeout:10000,encoding:'utf8'};
  const account = execFileSync(join(system,'whoami.exe'),['/user','/fo','csv','/nh'],opts);
  const sid = account.match(/"(S-1-\d+(?:-\d+)+)"\s*$/)?.[1];
  if (!sid) throw new Error('Cannot identify the current Windows user.');
  const protect = (path,flags) => execFileSync(join(system,'icacls.exe'),
    [path,'/inheritance:r','/grant:r','*'+sid+':'+flags+'F'],opts);
  protect(directory,'(OI)(CI)');
  return path => protect(path,'');
}

async function publishSecret(path, secret) {
  const stage = await mkdtemp(path+'.');
  const temp = join(stage,'key');
  try {
    const protect = process.platform === 'win32' && privateWindowsDirectory(stage);
    const file = await open(temp,'wx',0o600);
    try {
      if (protect) protect(temp);
      await file.writeFile(secret);
    } finally { await file.close(); }
    await rename(temp,path);
  } finally { await rm(stage,{recursive:true,force:true,maxRetries:3}); }
}

function authorized(req, expected) {
  const headers = req.headersDistinct.authorization;
  return controlCore.authorize(!!expected, headers?.length ?? 0, headers?.[0] ?? '', expected || '');
}

// A freshly bound local endpoint is published only after its permissions
// are in place. No HTTP request on the web server enters this handler.
export async function listenControl(port, handler, location=controlLocation(port)) {
  const {directory,short,credentials,path} = location;
  await mkdir(directory,{recursive:true,mode:0o700});
  checkControlDirectory(location);
  if (path) {
    // The unique matching web port is already owned by this process.
    const old = await lstat(path).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (old) {
      if (!old.isSocket() || old.uid !== process.getuid()) throw new Error('Unsafe existing Web Sim socket.');
      await unlink(path);
    }
  }

  const secret = credentials && randomBytes(32).toString('hex');
  const expected = secret && Buffer.from('Bearer '+secret);
  const server = createServer((req,res) => {
    if (!authorized(req,expected)) {
      res.writeHead(403,{'Content-Type':'application/json',Connection:'close'});
      return res.end(controlCore.auth_error_json());
    }
    return handler(req,res);
  });
  let ready = false;
  server.on('connection', socket => { if (!ready) socket.destroy(); });
  server.once('close', () => {
    try {
      // A subsequent launch might already have replaced our credentials.
      const key = ready && credentials && lstatSync(credentials,{throwIfNoEntry:false});
      if (key && key.isFile() && key.size === 64 && readFileSync(credentials,'utf8') === secret) unlinkSync(credentials);
      if (short) rmdirSync(directory);
    } catch (error) {
      if (!['ENOENT','ENOTEMPTY','EEXIST'].includes(error.code)) console.warn(error.message);
    }
  });
  try {
    server.listen({path:localEndpoint(location,secret),exclusive:true});
    await once(server,'listening');
    if (path) await chmod(path,0o600);
    if (credentials) await publishSecret(credentials,secret);
    ready = true;
    return server;
  } catch (error) {
    server.close();
    throw error;
  }
}

// Only the private local endpoint may issue commands. The same-origin browser
// channel can announce its own state and answer a pending request for its own tab.
export function control(port, manifest, installBuild) {
  const sessions = new Map(), children = new Map(), waiting = new Map();
  const networkMocks = new Map();
  let mockCounter = 0;
  const web = new WebSocketServer({noServer:true,perMessageDeflate:false,maxPayload:agent.response_bytes()});
  let stopping = false, installing = Promise.resolve();

  const copyRule = rule => ({...rule, headers: {...(rule.headers || {})}});
  const sendMocks = (target, rules) => target.send('network_mock', {action:'replace', rules: rules.map(copyRule)});

  async function networkMock(args) {
    const {tab} = observations.command('server_route', {sessions,children,port}, args, 'network_mock');
    const session = tab.session;
    let rules = networkMocks.get(session);
    if (!rules) { rules = []; networkMocks.set(session, rules); }
    const actionKind = controlCore.mock_action_kind(typeof args.action === 'string' ? args.action : '');
    if (actionKind === 1) {
      const id = args.id || controlCore.mock_id(++mockCounter);
      const match = controlCore.mock_match_mode(
        typeof args.matchMode === 'string' ? args.matchMode : '', args.regex === true);
      const rule = {
        id,
        url: args.url,
        match,
        status: controlCore.mock_status(
          args.status !== undefined && args.status !== null, Number(args.status ?? 0)),
        headers: {...(args.headers || {})},
        body: args.body ?? '',
        delayMs: controlCore.mock_delay_ms(
          args.delayMs !== undefined && args.delayMs !== null, Number(args.delayMs ?? 0)),
        createdAt: Date.now(),
      };
      if (rule.match === 'regex') {
        try { new RegExp(rule.url); }
        catch { throw new Error(controlCore.error_text('invalid_regex')); }
      }
      const existing = rules.findIndex(item => item.id === id);
      if (existing >= 0) rules.splice(existing, 1, rule);
      else rules.push(rule);
      await sendMocks(tab, rules);
      return {ok:true, action:args.action, session, rule:copyRule(rule), rules:rules.map(copyRule), count:rules.length};
    }
    if (actionKind === 2) {
      const before = rules.length;
      if (args.id) {
        const kept = rules.filter(item => item.id !== args.id);
        rules.length = 0;
        rules.push(...kept);
      } else {
        rules.length = 0;
      }
      networkMocks.set(session, rules);
      await sendMocks(tab, rules);
      return {ok:true, action:'clear', session, removed:before - rules.length, rules:rules.map(copyRule), count:rules.length};
    }
    return {ok:true, action:'list', session, rules:rules.map(copyRule), count:rules.length};
  }

  async function runBatch(args) {
    const stopOnError = controlCore.batch_stop_on_error(
      args.stopOnError !== undefined, args.stopOnError !== false);
    const started = performance.now();
    const results = [];
    let session = args.session || '';
    let failed = 0;
    for (const [index, step] of args.steps.entries()) {
      const command = step.command;
      const nested = step.args && typeof step.args === 'object' && !Array.isArray(step.args) ? step.args : null;
      const rest = nested ? {...step, ...nested} : {...step};
      delete rest.command;
      delete rest.args;
      if (controlCore.inherit_session(!!rest.session, !!session, controlCore.uses_session(command))) {
        rest.session = session;
      }
      const requested = rest.session || '';
      const stepStarted = performance.now();
      let ok = true, result, error;
      try {
        if (controlCore.is_batch_command(command)) {
          throw new Error(controlCore.error_text('nested_batch'));
        }
        result = await dispatch(command, rest);
        if (command === 'assert' && result && typeof result === 'object' && result.ok === false) {
          ok = false;
          error = result.error || controlCore.error_text('assertion_failed');
        }
      } catch (caught) {
        ok = false;
        error = caught?.message || String(caught);
      }
      const latencyMs = Math.round((performance.now() - stepStarted) * 100) / 100;
      const row = {step:index + 1, command, ok, latencyMs};
      if (ok) row.result = result;
      else {
        row.error = error;
        if (result !== undefined) row.result = result;
      }
      results.push(row);
      if (!ok) {
        failed++;
        if (controlCore.batch_stopped(failed, stopOnError)) break;
      } else {
        session = controlCore.next_session(command, session, requested, result?.session || '');
      }
    }
    return {
      ok: controlCore.batch_ok(failed),
      stopOnError,
      completed: results.length,
      total: args.steps.length,
      failed,
      stopped: controlCore.batch_stopped(failed, stopOnError),
      totalMs: Math.round((performance.now() - started) * 100) / 100,
      steps: results,
    };
  }

  function connect(client) {
    const session = uid(), pending = new Map();
    let tail = Promise.resolve(), inputs = tail;
    const request = (name,args) => new Promise((resolve,reject) => {
      if (client.readyState !== 1) return reject(new Error(agent.control_error('tab_closed')));
      const id = uid();
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(agent.control_error('tab_timeout')));
      }, controlCore.command_timeout(args.timeout||0,args.duration||0,args.delay||0,args.hold||0));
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
      vulkan,benchmark:process.env.WEB_SIM_BENCHMARK === '1',platform:process.platform,
      profile,port,query:'' + new URLSearchParams(query),token,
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
    if (name === 'batch') return runBatch(args);
    if (name === 'network_mock') return networkMock(args);
    const {route,tab,value} = observations.command('server_route',{sessions,children,port},args,name);
    if (value !== undefined) return value;
    if (route === 'devices') return observations.devices(args,(await selection(name,args)).app);
    if (route === 'apps') return observations.apps(await manifest());
    if (route === 'open') return open(args);
    if (route === 'publish' || route === 'install') {
      // Only a request on the private endpoint may read local files.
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

  let local;
  async function handle(req,res) {
    res.setHeader('Content-Type','application/json');
    if (!controlCore.accepts_command(req.method,req.url)) return res.writeHead(404).end();
    try {
      let raw = '', bytes = 0;
      req.setEncoding('utf8');
      for await (const chunk of req) {
        if ((bytes += Buffer.byteLength(chunk)) > agent.command_bytes()) throw new Error(agent.control_error('too_large'));
        raw += chunk;
      }
      const {name,args} = JSON.parse(raw);
      res.end(JSON.stringify({result:await dispatch(name,args)}));
    } catch (error) {
      const message = error?.message;
      const body = typeof message === 'string' && typeof message.isWellFormed === 'function' && message.isWellFormed()
        ? controlCore.error_json(message)
        : JSON.stringify({error:message});
      res.writeHead(400).end(body);
    }
  }

  return {
    async listen() {
      local = await listenControl(port,handle);
      if (stopping) local.close();
    },
    upgrade(req,socket,head) { if (stopping) socket.destroy(); else web.handleUpgrade(req,socket,head,connect); },
    close() {
      stopping = true;
      for (const child of children.values()) child.child.kill();
      for (const client of web.clients) client.terminate();
      web.close();
      local?.close();
      local?.closeAllConnections();
    },
  };
}
