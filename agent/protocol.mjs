import { z } from 'zod';
import { agent } from './rules.mjs';
import makeProtocol from '../runtime/wasm/protocol.mjs';
import { oilRefs } from '../runtime/oil-refs.mjs';

// Keep the concrete Zod types available to the CLI and to MCP schema
// discovery. The Oil declaration is shared with server-side validation.
const builtins = {
  id: z.string().regex(/^[a-z0-9-]{1,64}$/),
  archive: z.string().min(1).max(4096).regex(/^[^\0]+(?:\.(?:ipa|apk)|(?:\.app|-ios-unsigned)\.zip)$/i,
    'Supply a local .ipa, .app.zip, -iOS-unsigned.zip or .apk path.'),
  key: z.string().regex(/^(?:Enter|Escape|Space|Tab|Backspace|Back|Home|Recents|Lock|Notifications|Launch|VolumeUp|VolumeDown|Mute|Arrow(?:Up|Down|Right|Left)|Key[A-Z]|Digit[0-9])$/),
  boolean: z.boolean(),
  nullable_boolean: z.boolean().nullable(),
  nullable_epoch: z.number().int().nonnegative().nullable(),
  coordinate: z.number().nonnegative(),
  dimension: z.number().int().positive(),
  index: z.number().int().nonnegative(),
  payload: z.record(z.string(),z.unknown()),
  steps: z.array(z.record(z.string(),z.unknown())).min(1).max(200),
};
const extraSyntax = {
  open_url: 'url',
  clipboard: 'action text',
  clear_data: 'app',
  pinch: 'scale cx cy',
  motion: 'preset',
  logs: 'kind',
  picker_respond: 'sample',
  record: 'action',
  batch: 'steps',
  network_mock: 'action',
};
const extraBoolFlags = new Set(['enrolled', 'match', 'fail', 'cancel', 'framed', 'detailed', 'tree', 'bounds', 'stop', 'regex']);
const extraNumberFields = new Set([
  'scale', 'cx', 'cy', 'rotation',
  'ax', 'ay', 'az', 'gx', 'gy', 'gz', 'roll', 'pitch', 'yaw',
  'count', 'status', 'delayMs', 'speed',
]);
const {refs, pin, access, value} = oilRefs({preserveNull:true});
const protocol = makeProtocol({
  ...agent, ...access,
  kebab: i => pin(refs[i].replace(/[A-Z]/g, m => '-' + m.toLowerCase())),
  padded: (i, width) => pin(refs[i].padEnd(width)),
  flag_alias: i => pin(agent.flag_alias(refs[i])),
  flag_type: i => pin(extraBoolFlags.has(refs[i]) ? 'boolean' : agent.flag_type(refs[i])),
  syntax: i => pin(extraSyntax[refs[i]] ?? agent.syntax(refs[i])),
  positionals: i => pin((extraSyntax[refs[i]] ?? agent.syntax(refs[i])).split(' ')),
  option_use: (i, set) => pin(agent.option_use(refs[i], set)),
  field_type: i => pin(extraNumberFields.has(refs[i]) ? 'number' : agent.field_type(refs[i])),
  inherit_session: (i, explicit, fallback) => agent.inherit_session(refs[i], explicit, fallback),
  number_value: i => pin(Number(refs[i])),
  cli_angle: i => pin(agent.cli_angle(refs[i])),
  parse_json: i => pin(JSON.parse(refs[i])),
  cli_error: i => { throw new Error(refs[i]); },
  builtin: name => pin(builtins[name]),
  optional: field => pin(refs[field].optional()),
  describe: (field, help) => pin(refs[field].describe(help)),
  strict: fields => pin(z.strictObject(refs[fields])),
  choices: names => pin(z.enum(names.split('|'))),
  string_field: (low, high) => pin((low ? z.string().min(low) : z.string()).max(high)),
  integer_field: (low, high) => pin(z.number().int().min(low).max(high)),
  decimal_field: (low, high, unit) => pin(z.number().min(low/unit).max(high/unit)),
  number_default: (i, n) => pin(refs[i].default(n)),
  bool_default: (i, b) => pin(refs[i].default(b)),
  choice_default: (i, v) => pin(refs[i].default(v)),
  unit_default: i => pin(refs[i].default(agent.default_units())),
  action: (list, name, description, fields, read) => {
    refs[list][name] = {description, schema:z.strictObject(refs[fields]), read};
  },
});
export const commands = value(protocol.declarations);
export const cliConfig = () => value(protocol.cli_config, commands);
export const cliHelp = name => value(protocol.help, commands, name);
export const cliArguments = (name, args, values, flags, fallback) =>
  value(protocol.arguments, name, args, values, flags, fallback);
export function cliInvocation(name, help, positionals) {
  if (!name || help || name === 'help') return 'help';
  if (Object.hasOwn(extraSyntax, name)) {
    const max = extraSyntax[name].split(' ').filter(Boolean).length;
    return positionals > max ? 'unexpected' : 'command';
  }
  return agent.invocation(name, help, positionals);
}

export function parseCommand(name, args) {
  if (typeof name !== 'string' || !Object.hasOwn(commands, name)) throw new Error('Unknown Web Sim command: ' + name);
  const parsed = commands[name].schema.parse(args);
  const error = agent.argument_error(name,parsed.action||'',parsed.x!==undefined,parsed.y!==undefined,!!parsed.label);
  if (error) throw new Error(error);
  if (name === 'clipboard' && parsed.action === 'set' && parsed.text === undefined) {
    throw new Error('clipboard set requires text.');
  }
  if (name === 'open_url' && !URL.canParse(parsed.url) && !/^[a-z][a-z0-9+.-]*:/i.test(parsed.url)) {
    throw new Error('Invalid URL for open_url.');
  }
  if (name === 'biometrics') {
    const outcomes = [parsed.match !== undefined, parsed.fail === true, parsed.cancel === true].filter(Boolean).length;
    if (outcomes > 1) throw new Error('Specify at most one biometric action (match, fail, or cancel).');
  }
  if (name === 'pinch' && (parsed.cx !== undefined) !== (parsed.cy !== undefined)) {
    throw new Error('pinch requires both cx and cy when specifying a center.');
  }
  if (name === 'picker_respond') {
    const hasSample = parsed.sample !== undefined;
    const hasFile = parsed.file !== undefined || parsed.dataBase64 !== undefined;
    const hasCancel = parsed.cancel === true;
    if ([hasSample, hasFile, hasCancel].filter(Boolean).length !== 1) {
      throw new Error('picker_respond requires exactly one of sample, file, or cancel.');
    }
  }
  if (name === 'screenshot') {
    if (parsed.diffOut !== undefined && parsed.compare === undefined) {
      throw new Error('screenshot diffOut requires compare.');
    }
  }
  if (name === 'assert') {
    const conditions = [parsed.text, parsed.label, parsed.absent, parsed.count, parsed.runtime, parsed.orientation]
      .filter(value => value !== undefined).length;
    if (conditions === 0) {
      throw new Error('assert requires at least one condition: text, label, absent, count, runtime, or orientation.');
    }
  }
  if (name === 'batch') {
    if (!Array.isArray(parsed.steps) || parsed.steps.length === 0) {
      throw new Error('batch requires a nonempty steps array.');
    }
    for (const [index, step] of parsed.steps.entries()) {
      const position = index + 1;
      if (!step || typeof step !== 'object' || Array.isArray(step)) {
        throw new Error(`batch step ${position} must be an object with a command.`);
      }
      if (typeof step.command !== 'string' || step.command.trim() === '') {
        throw new Error(`batch step ${position} is missing a command.`);
      }
      if (!Object.hasOwn(commands, step.command)) {
        throw new Error(`batch step ${position} has unknown command: ${step.command}`);
      }
      if (step.command === 'batch') {
        throw new Error(`batch step ${position} cannot nest another batch.`);
      }
      if (step.args !== undefined && (!step.args || typeof step.args !== 'object' || Array.isArray(step.args))) {
        throw new Error(`batch step ${position} args must be an object.`);
      }
    }
  }
  if (name === 'audit') {
    // No extra arguments beyond session; validated by the strict schema.
  }
  if (name === 'network_mock') {
    if (parsed.action === 'add' || parsed.action === 'register') {
      if (!parsed.url || parsed.url.trim() === '') throw new Error('network_mock add requires url.');
      if (parsed.matchMode === 'regex' || parsed.regex === true) {
        try { new RegExp(parsed.url); }
        catch { throw new Error('network_mock url is not a valid regular expression.'); }
      }
    }
  }
  if (name === 'location') {
    if (!parsed.stop) {
      const route = typeof parsed.route === 'string' ? parsed.route.trim() : '';
      const gpx = typeof parsed.gpx === 'string' ? parsed.gpx.trim() : '';
      if (!route && !gpx) throw new Error('location requires route or stop.');
    }
  }
  return parsed;
}
