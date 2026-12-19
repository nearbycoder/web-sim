import { request } from 'node:http';
import { resolve } from 'node:path';
import { parseCommand } from './protocol.mjs';
import { agent } from './rules.mjs';

// MCP clients often start outside the checkout. Always locate this project's
// private control socket relative to the executable, never to the caller.
export const project = resolve(import.meta.dirname, '..');
export function socketPath(port = Number(process.env.PORT || agent.default_port())) {
  return resolve(project, '.work', agent.socket_file().replace('%1', port));
}

export function run(name, input = {}, { signal } = {}) {
  const args = parseCommand(name, input);
  if (agent.install_path(name)) args.path = resolve(args.path);
  return new Promise((done, fail) => {
    const req = request({socketPath:socketPath(), path:agent.command_endpoint(), method:'POST', signal, agent:false}, res => {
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
    req.on('error', e => fail(agent.socket_offline(e.code||'') ? new Error(agent.client_error('offline').replace('%1',project)) : e));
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
