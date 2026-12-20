import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { request } from 'node:http';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { isSea } from 'node:sea';
import { parseCommand } from './protocol.mjs';
import { agent } from './rules.mjs';

// The launcher sets the same absolute data root in both SEA entrypoints.
// An ordinary checkout remains tied to its module location. In either case
// the caller's working directory still owns install and screenshot paths.
function packagedRoot(home) {
  if (!home || !isAbsolute(home) || process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(home))
    throw new Error('WEB_SIM_HOME must be an absolute local directory.');
  return resolve(home);
}
export const project = isSea() ? packagedRoot(process.env.WEB_SIM_HOME) : resolve(import.meta.dirname, '..');

function digest(value) {
  return createHash('sha256').update(value).digest('hex').slice(0,32);
}

export function controlLocation(port=Number(process.env.PORT||agent.default_port()), root=project, packaged=isSea()) {
  if (!Number.isSafeInteger(port) || port < 0) throw new Error('Invalid Web Sim port.');
  if (process.platform === 'win32') {
    const user = homedir();
    const data = packaged ? join(root,'.work') :
      join(packagedRoot(process.env.LOCALAPPDATA || join(user,'AppData','Local')),'Web Sim');
    const directory = join(data,'control');
    const scope = digest([user,root,port].join('\0').toLowerCase());
    return {directory,scope,credentials:join(directory,scope+'.key')};
  }

  const file = agent.socket_file().replace('%1',port);
  const regular = join(root,'.work',file);
  // sockaddr_un limits are measured in bytes. Keep room for the NUL even
  // on macOS. A short path must still be inside a directory we own.
  const work = lstatSync(join(root,'.work'),{throwIfNoEntry:false});
  const short = Buffer.byteLength(regular) > (process.platform === 'linux' ? 107 : 103)
    || Boolean(work && (!work.isDirectory() || work.uid !== process.getuid() || work.mode & 0o022));
  const directory = short ? join('/tmp','web-sim-'+process.getuid()+'-'+digest(root+'\0'+port)) : join(root,'.work');
  return {directory,short,path:short ? join(directory,'control.sock') : regular,
    credentials:packaged ? join(directory,file+'.key') : undefined};
}

export function checkControlDirectory({directory,short}) {
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || process.platform !== 'win32' &&
      (stat.uid !== process.getuid() || (stat.mode & (short ? 0o077 : 0o022))))
    throw new Error('Web Sim needs a private control directory owned by the current user.');
}

// The launch secret never appears in a pipe name, URL, or command payload.
export function localEndpoint(location, secret) {
  if (location.path) return location.path;
  if (!secret || !location.scope) throw new Error('Missing Web Sim credentials.');
  return '\\\\.\\pipe\\web-sim-'+location.scope+'-'+digest(secret);
}

function connection(location) {
  checkControlDirectory(location);
  let secret;
  if (location.credentials) {
    const stat = lstatSync(location.credentials);
    if (!stat.isFile() || stat.size !== 64 || process.platform !== 'win32' &&
        (stat.uid !== process.getuid() || stat.mode & 0o077))
      throw new Error('Invalid Web Sim credentials.');
    secret = readFileSync(location.credentials,'utf8');
    if (!/^[0-9a-f]{64}$/.test(secret)) throw new Error('Invalid Web Sim credentials.');
  }
  if (location.path) {
    const stat = lstatSync(location.path);
    if (!stat.isSocket() || stat.uid !== process.getuid() || stat.mode & 0o022)
      throw new Error('Unsafe Web Sim socket.');
  }
  return {socketPath:localEndpoint(location,secret), headers:secret ? {Authorization:'Bearer '+secret} : {}};
}

export function socketPath(port) {
  const location = controlLocation(port);
  return location.path || connection(location).socketPath;
}

function connectionError(error) {
  if (!agent.socket_offline(error.code||'')) return error;
  return new Error(agent.client_error(isSea()?'offline_package':'offline').replace('%1',project));
}

export function run(name, input = {}, { signal } = {}) {
  const args = parseCommand(name, input);
  if (agent.install_path(name)) args.path = resolve(args.path);
  return new Promise((done, fail) => {
    let endpoint;
    try { endpoint = connection(controlLocation()); }
    catch (error) { return fail(connectionError(error)); }
    const req = request({...endpoint, path:agent.command_endpoint(), method:'POST', signal, agent:false}, res => {
      res.setEncoding('utf8');
      let raw = '';
      res.on('data', chunk => { raw += chunk; });
      res.on('error', fail);
      res.on('end', () => {
        try {
          const {result, error} = JSON.parse(raw);
          error ? fail(new Error(error)) : done(result);
        } catch { fail(new Error(agent.client_error('invalid_response'))); }
      });
    });
    req.on('error', e => fail(connectionError(e)));
    req.setTimeout(agent.request_timeout(), () => req.destroy(new Error(agent.client_error('timeout'))));
    req.end(JSON.stringify({name,args}));
  });
}

// Keep base64 out of command metadata. The consumer only copies the image to
// a file or an MCP image block, never through the fixed-size Wasm ABI.
export async function deliver(name, input, {mcp=false, file=false, signal}={}) {
  const mode = agent.delivery(name,mcp,file);
  if (!agent.delivery_valid(mode)) throw new Error(mode);
  const response = await run(name,input,{signal});
  if (mode === 'text') return {result:response};
  const {png,...result} = response;
  if (!agent.valid_image(typeof png==='string',png?.length||0,result.width||0,result.height||0))
    throw new Error(agent.client_error('invalid_screenshot'));
  return {result,image:{type:mode,data:png,mimeType:agent.image_mime()}};
}
