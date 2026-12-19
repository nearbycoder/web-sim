#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { cliConfig, cliHelp, cliArguments } from './protocol.mjs';
import { deliver } from './client.mjs';
import { agent } from './rules.mjs';

const {flags, options} = cliConfig();

async function execute(name, {out,...input}) {
  const {result,image} = await deliver(name,input,{file:out!==undefined});
  if (image) {
    const path = resolve(out ?? agent.default_output().replace('%1',Date.now()));
    await mkdir(dirname(path),{recursive:true});
    await writeFile(path,Buffer.from(image.data,'base64'));
    result.path = path;
  }
  return result;
}

async function main() {
  const {values,positionals:[name,...args]} = parseArgs({options,allowPositionals:true});
  const mode = agent.invocation(name||'',!!values.help,args.length);
  if (mode === 'help') return console.log(cliHelp(name === 'help' ? args[0] : name));
  if (mode === 'unexpected') throw new Error(agent.cli_error('unexpected') + name);
  const data = cliArguments(name,args,values,flags,process.env.WEB_SIM_SESSION);
  const print = x => console.log(JSON.stringify(x,null,agent.json_indent(!!values.json)));
  if (mode === 'command') return print(await execute(name,data));
  const steps = data.file && JSON.parse(await readFile(data.file,'utf8'));
  const error = agent.batch_issue(!!data.file,Array.isArray(steps),Array.isArray(steps)?steps.length:0);
  if (error) throw new Error(error);
  let session = data.session;
  for (const [i,step] of steps.entries()) {
    if (!step || typeof step.command !== 'string') throw new Error(agent.cli_error('missing_step').replace('%1',i + 1));
    const {command,...rest} = step;
    try {
      if (agent.inherit_session(command,rest.session!=null,!!session)) rest.session = session;
      const result = await execute(command,rest);
      session = agent.next_session(command,session||'',rest.session||'',result?.session||'');
      print({step:i + 1,command,result});
    } catch (e) { throw new Error(agent.cli_error('step_failed').replace('%1',i + 1).replace('%2',command).replace('%3',e.message)); }
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
