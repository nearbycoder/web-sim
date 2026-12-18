import { request } from 'node:http';
import { resolve } from 'node:path';
import { parseCommand } from './protocol.mjs';

// MCP clients often start outside the checkout. Always locate this project's
// private control socket relative to the executable, never to the caller.
export const project = resolve(import.meta.dirname, '..');
export function socketPath(port = Number(process.env.PORT || 4173)) {
  return resolve(project, '.work', 'web-sim-' + port + '.sock');
}

export function run(name, input = {}, { signal } = {}) {
  const args = parseCommand(name, input);
  // Relative IPA paths belong to the CLI or MCP process, even if the server
  // was started from another working directory.
  if (name === 'install') args.path = resolve(args.path);
  return new Promise((done, fail) => {
    const req = request({socketPath:socketPath(), path:'/command', method:'POST', signal, agent:false}, response => {
      response.setEncoding('utf8');
      let raw = '';
      response.on('data', chunk => { raw += chunk; });
      response.on('error',fail);
      response.on('end', () => {
        try {
          const {result, error} = JSON.parse(raw);
          if (error) fail(new Error(error));
          else done(result);
        } catch { fail(new Error('Invalid Web Sim response')); }
      });
    });
    req.on('error', error => {
      if (['ENOENT','ECONNREFUSED'].includes(error.code)) {
        fail(new Error('Web Sim is offline. Start it with npm run dev in ' + project + ' and use the same PORT.'));
      } else fail(error);
    });
    req.setTimeout(95000, () => req.destroy(new Error('Web Sim timed out.')));
    req.end(JSON.stringify({name,args}));
  });
}
