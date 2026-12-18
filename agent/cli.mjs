#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { commands } from './protocol.mjs';
import { run } from './client.mjs';

const positional = {
  install:['path'],touch:['action','x','y'],devices:['search'],open:['app','device'],launch:['app','device'],close:['session'],
  tap:['x','y'],swipe:['x','y','toX','toY'],key:['code'],text:['value'],screenshot:['out'],
  rotate:['orientation'],fold:['angle'],wait:['delay'],quality:['mode'],performance:['duration'],run:['file'],
  system:['screen'],permission:['app','permission','decision'],push:['app','payload'],
  open_notification:['id'],configure:['settings'],
};
const numbers = ['x','y','toX','toY','angle','width','height','maxWidth','delay','timeout','duration','hold','after','limit'];
const fields = new Set(Object.values(commands).flatMap(c => Object.keys(c.schema.shape)));
const kebab = s => s.replace(/[A-Z]/g, m => '-' + m.toLowerCase());
const options = Object.fromEntries([...fields,'out'].map(k => [kebab(k),{type:'string'}]));
options.help = {type:'boolean',short:'h'};
options.json = {type:'boolean'};
options.launch = {type:'boolean'};
options.session.short = 's';

function help(name) {
  const lines = ['web-sim <command> [args] [--session ID] [--json]', ''];
  for (const [key, command] of Object.entries(commands)) {
    if (name && name !== key) continue;
    lines.push('  ' + (key + ' ' + (positional[key] || []).join(' ')).padEnd(28) + command.description);
    if (name) lines.push('  Options: ' + Object.keys(command.schema.shape).map(k => '--' + kebab(k)).join(' '));
  }
  if (!name || name === 'run') lines.push('  run file.json               Run a checked sequence of commands. Stops on first failure.');
  lines.push('', 'Coordinates use full app pixels by default. --units normalized uses 0–1. Durations use milliseconds.',
    'Examples: web-sim sessions | web-sim devices --app thumb | web-sim install Example.ipa --launch | web-sim open traffic iphone-duo --fold open | web-sim tap 0.5 0.92 --units normalized | web-sim screenshot screen.png');
  console.log(lines.join('\n'));
}

async function execute(name, {out,...input}) {
  if (out !== undefined && name !== 'screenshot') throw new Error('Only screenshot accepts an output file.');
  const result = await run(name,input);
  if (name === 'screenshot') {
    const path = resolve(out ?? 'web-sim-' + Date.now() + '.png');
    await mkdir(dirname(path),{recursive:true});
    await writeFile(path,Buffer.from(result.png,'base64'));
    delete result.png;
    result.path = path;
  }
  return result;
}

async function main() {
  const {values,positionals:[name,...args]} = parseArgs({options,allowPositionals:true});
  if (!name || values.help || name === 'help') return help(name === 'help' ? args[0] : name);
  const allowed = positional[name] ?? [];
  if (args.length > allowed.length) throw new Error('Unexpected argument. Try web-sim help ' + name);
  const data = Object.fromEntries(args.map((arg,i) => [allowed[i],arg]));
  for (const [k,v] of Object.entries(values)) {
    if (k === 'json') continue;
    const key = k.replace(/-([a-z])/g, (_,letter) => letter.toUpperCase());
    if (key in data) throw new Error('Provided twice: ' + key);
    data[key] = v;
  }
  if (!data.session && process.env.WEB_SIM_SESSION && (name === 'run' || commands[name]?.schema.shape.session)) data.session = process.env.WEB_SIM_SESSION;
  if (name === 'fold') data.angle = ({open:180,closed:0})[data.angle] ?? data.angle;
  for (const key of numbers) if (key in data) data[key] = Number(data[key]);
  for (const key of ['payload','settings']) if (key in data) data[key] = JSON.parse(data[key]);
  const print = x => console.log(JSON.stringify(x,null, values.json ? 0 : 2));
  if (name !== 'run') return print(await execute(name,data));
  const steps = JSON.parse(await readFile(data.file,'utf8'));
  if (!Array.isArray(steps) || !steps.length) throw new Error('Expected a nonempty JSON array of commands.');
  let session = data.session;
  for (const [i,step] of steps.entries()) {
    const {command,...args} = step;
    try {
      if (session && commands[command]?.schema.shape.session) args.session ??= session;
      const result = await execute(command,args);
      if (command === 'open') session = result.session;
      if (command === 'close' && session === args.session) session = undefined;
      print({step:i + 1,command,result});
    } catch (error) { throw new Error('Step ' + (i + 1) + ' (' + command + '): ' + error.message); }
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
