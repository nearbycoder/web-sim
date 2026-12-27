#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { basename, dirname, extname, resolve } from 'node:path';
import { cliConfig, cliHelp, cliArguments, cliInvocation, commands } from './protocol.mjs';
import { deliver } from './client.mjs';
import { comparePng } from './compare.mjs';
import { agent } from './rules.mjs';

const {flags, options} = cliConfig();
const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.csv': 'text/csv',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};
const LOCATION_PRESETS = new Set(['walk', 'drive', 'run', 'city-loop']);
const SHELLS = new Set(['bash', 'zsh', 'fish']);
function inferMimeType(filePath) {
  return MIME_BY_EXT[extname(filePath).toLowerCase()] || 'application/octet-stream';
}
async function prepareInput(name, input) {
  if (name === 'picker_respond' && input.file && !input.dataBase64) {
    const filePath = resolve(input.file);
    const bytes = await readFile(filePath);
    if (bytes.byteLength > 10 * 1024) {
      throw new Error('picker_respond --file exceeds the 10 KiB inline control channel limit; use --sample for built-in photos.');
    }
    return {
      ...input,
      file: filePath,
      fileName: input.fileName || basename(filePath),
      mimeType: input.mimeType || inferMimeType(filePath),
      dataBase64: bytes.toString('base64'),
    };
  }
  if (name === 'location' && typeof input.route === 'string' && !input.stop && !input.gpx) {
    const route = input.route.trim();
    if (!LOCATION_PRESETS.has(route) && !route.startsWith('<')) {
      try {
        const filePath = resolve(route);
        const gpx = await readFile(filePath, 'utf8');
        return { ...input, gpx };
      } catch (error) {
        if (error?.code === 'ENOENT') {
          throw new Error(`Location GPX route file not found: ${input.route}`);
        }
        throw error;
      }
    }
  }
  if (name === 'screenshot' && input.compare !== undefined) {
    return {
      ...input,
      compare: resolve(input.compare),
      ...(input.diffOut !== undefined ? { diffOut: resolve(input.diffOut) } : {}),
    };
  }
  return input;
}
function failureCode(message) {
  return /Wait timed out|Assertion (?:failed|timed out)/i.test(String(message || '')) ? 2 : 1;
}
function exitCodeForResult(name, result) {
  if (!result || typeof result !== 'object') return 0;
  if (name === 'assert' && result.ok === false) return 2;
  if (name === 'batch' && result.ok === false) {
    const errors = (Array.isArray(result.steps) ? result.steps : []).filter(step => !step.ok);
    if (errors.some(step => step.command === 'assert' || failureCode(step.error) === 2)) return 2;
    return 1;
  }
  return 0;
}
async function compareOutput(prepared, image, result) {
  if (!prepared.compare || !image) return;
  const baselinePath = resolve(prepared.compare);
  let baseline;
  try {
    baseline = await readFile(baselinePath);
  } catch (error) {
    if (error?.code === 'ENOENT') throw new Error(`Baseline screenshot not found: ${prepared.compare}`);
    throw error;
  }
  const actual = Buffer.from(image.data, 'base64');
  const diffPath = prepared.diffOut !== undefined ? resolve(prepared.diffOut) : undefined;
  const comparison = comparePng(actual, baseline, { diff: Boolean(diffPath) });
  const diffPng = comparison.diffPng;
  delete comparison.diffPng;
  if (diffPath && diffPng) {
    await mkdir(dirname(diffPath), { recursive: true });
    await writeFile(diffPath, Buffer.from(diffPng));
    comparison.diffPath = diffPath;
  }
  comparison.baseline = baselinePath;
  result.compare = comparison;
  result.diffPixels = comparison.diffPixels;
  result.diffPercentage = comparison.diffPercentage;
  result.changedBBox = comparison.changedBBox;
  if (diffPath) result.diffPath = diffPath;
}
async function execute(name, {out,...input}) {
  const prepared = await prepareInput(name, input);
  const {result,image} = await deliver(name,prepared,{file:name !== 'record' && out!==undefined});
  if (image) {
    const path = resolve(out ?? agent.default_output().replace('%1',Date.now()));
    await mkdir(dirname(path),{recursive:true});
    await writeFile(path,Buffer.from(image.data,'base64'));
    result.path = path;
  }
  if (name === 'screenshot') await compareOutput(prepared, image, result);
  if (name === 'record' && result && typeof result.dataBase64 === 'string') {
    const {dataBase64, ...meta} = result;
    if (out !== undefined && dataBase64.length > 0) {
      const path = resolve(out);
      await mkdir(dirname(path),{recursive:true});
      await writeFile(path,Buffer.from(dataBase64,'base64'));
      meta.path = path;
    }
    return meta;
  }
  return result;
}
function describeText(value) {
  return String(value || '').replace(/[\r\n\t]+/g, ' ').replace(/["\\$`]/g, "'").trim();
}
function completionScript(shell) {
  const commandNames = [...new Set([...Object.keys(commands), 'completion', 'run', 'help'])];
  const descriptions = new Map(Object.entries(commands).map(([name, def]) => [name, describeText(def.description)]));
  const optionMap = options || {};
  const flagNames = [...new Set([
    ...Object.keys(optionMap).map(name => '--' + name),
    '--json', '--help',
  ])].sort();
  const shortFlags = [];
  for (const [name, config] of Object.entries(optionMap)) {
    if (config?.short) shortFlags.push(`--${name}`, `-${config.short}`);
  }
  const allFlags = [...new Set([...flagNames, ...shortFlags])].sort();
  if (shell === 'bash') {
    return `# bash completion for web-sim
_web_sim_completions() {
  local cur prev
  cur="\${COMP_WORDS[COMP_CWORD]}"
  prev="\${COMP_WORDS[COMP_CWORD-1]}"
  local commands="${commandNames.join(' ')}"
  local flags="${allFlags.join(' ')}"
  if [[ \${COMP_CWORD} -eq 1 ]]; then
    COMPREPLY=( $(compgen -W "$commands $flags" -- "$cur") )
  elif [[ "\${COMP_WORDS[1]}" == "completion" ]]; then
    COMPREPLY=( $(compgen -W "bash zsh fish" -- "$cur") )
  elif [[ "$prev" == "--session" || "$prev" == "-s" ]]; then
    COMPREPLY=()
  elif [[ "$cur" == -* ]]; then
    COMPREPLY=( $(compgen -W "$flags" -- "$cur") )
  fi
}
complete -F _web_sim_completions web-sim`;
  }
  if (shell === 'zsh') {
    return `#compdef web-sim
_web_sim() {
  local -a commands flags
  commands=(${commandNames.map(name => `'${name}'`).join(' ')})
  flags=(${allFlags.map(flag => `'${flag}'`).join(' ')})
  if (( CURRENT == 2 )); then
    compadd -a commands
    compadd -a flags
  elif [[ "\${words[2]}" == "completion" ]]; then
    compadd bash zsh fish
  else
    compadd -a flags
  fi
}
_web_sim "$@"`;
  }
  const lines = ['# fish completion for web-sim', 'complete -c web-sim -f'];
  for (const name of commandNames) {
    const description = descriptions.get(name) || (name === 'completion' ? 'Print shell completion script' : name === 'run' ? 'Run a checked command sequence from a JSON file' : name === 'help' ? 'Show help' : 'Web Sim command');
    lines.push(`complete -c web-sim -n "__fish_use_subcommand" -a "${name}" -d "${description}"`);
  }
  lines.push('complete -c web-sim -n "__fish_seen_subcommand_from completion" -a "bash zsh fish" -d "Shell"');
  for (const [name, config] of Object.entries(optionMap)) {
    if (config?.type === 'boolean') {
      const short = config.short ? ` -s ${config.short}` : '';
      lines.push(`complete -c web-sim${short} -l ${name} -d "Enable --${name}"`);
    } else {
      const short = config.short ? ` -s ${config.short}` : '';
      lines.push(`complete -c web-sim${short} -l ${name} -r -d "Option --${name}"`);
    }
  }
  return lines.join('\n');
}
async function main() {
  const {values,positionals} = parseArgs({options,allowPositionals:true});
  const [name,...args] = positionals;
  if (name === 'completion' && !values.help) {
    if (args.length !== 1) throw new Error('Usage: web-sim completion <bash|zsh|fish>');
    if (!SHELLS.has(args[0])) throw new Error('Unsupported shell: ' + args[0] + '. Expected bash, zsh or fish.');
    return console.log(completionScript(args[0]));
  }
  const mode = cliInvocation(name||'',!!values.help,args.length);
  if (mode === 'help') return console.log(cliHelp(name === 'help' ? args[0] : name));
  if (mode === 'unexpected') throw new Error(agent.cli_error('unexpected') + name);
  const data = cliArguments(name,args,values,flags,process.env.WEB_SIM_SESSION);
  const print = x => console.log(JSON.stringify(x,null,agent.json_indent(!!values.json)));
  if (mode === 'command') {
    const result = await execute(name,data);
    print(result);
    const code = exitCodeForResult(name, result);
    if (code) process.exitCode = code;
    return;
  }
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
      if (command === 'assert' && result && result.ok === false) {
        const failure = new Error(agent.cli_error('step_failed').replace('%1',i + 1).replace('%2',command).replace('%3','Assertion failed.'));
        failure.exitCode = 2;
        failure.result = result;
        throw failure;
      }
      session = agent.next_session(command,session||'',rest.session||'',result?.session||'');
      print({step:i + 1,command,result});
    } catch (e) {
      if (e?.exitCode) throw e;
      const failure = new Error(agent.cli_error('step_failed').replace('%1',i + 1).replace('%2',command).replace('%3',e.message));
      failure.exitCode = failureCode(e.message);
      throw failure;
    }
  }
}
main().catch(error => {
  console.error(error.message);
  process.exitCode = error.exitCode || failureCode(error.message);
});
