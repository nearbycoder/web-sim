import { z } from 'zod';
import { agent } from './rules.mjs';
import makeProtocol from '../runtime/wasm/protocol.mjs';
import makeAgentProtocolCore from '../runtime/wasm/agent-protocol-core.mjs';
import { oilRefs } from '../runtime/oil-refs.mjs';

const core = makeAgentProtocolCore({});
const asText = value => typeof value === 'string' ? value : String(value);
const requireValid = issue => { if (issue) throw new Error(issue); };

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
const {refs, pin, access, value} = oilRefs({preserveNull:true});
const protocol = makeProtocol({
  ...agent, ...access,
  kebab: i => pin(core.kebab(asText(refs[i]))),
  padded: (i, width) => pin(core.padded(asText(refs[i]), width)),
  flag_alias: i => pin(core.flag_alias(asText(refs[i]))),
  flag_type: i => pin(core.flag_type(asText(refs[i]))),
  syntax: i => pin(core.syntax(asText(refs[i]))),
  positionals: i => pin(core.positionals(asText(refs[i])).split(' ')),
  option_use: (i, set) => pin(core.option_use(asText(refs[i]), !!set)),
  field_type: i => pin(core.field_type(asText(refs[i]))),
  inherit_session: (i, explicit, fallback) =>
    core.inherit_session(asText(refs[i]), !!explicit, !!fallback),
  number_value: i => pin(core.number_value(asText(refs[i]))),
  cli_angle: i => pin(core.cli_angle(asText(refs[i]))),
  parse_json: i => pin(JSON.parse(refs[i])),
  cli_error: i => { throw new Error(refs[i]); },
  builtin: name => pin(builtins[name]),
  optional: field => pin(refs[field].optional()),
  describe: (field, help) => pin(refs[field].describe(help)),
  strict: fields => pin(z.strictObject(refs[fields])),
  choices: names => pin(z.enum(names.split('|'))),
  string_field: (low, high) => pin((low ? z.string().min(low) : z.string()).max(high)
    .refine(s => core.string_length_valid(s.length, low, high))),
  integer_field: (low, high) => pin(z.number().int().min(low).max(high)
    .refine(n => core.integer_in_range(n, low, high))),
  decimal_field: (low, high, unit) => pin(z.number().min(low / unit).max(high / unit)
    .refine(n => core.decimal_in_range(n, low, high, unit))),
  number_default: (i, n) => pin(refs[i].default(n)),
  bool_default: (i, b) => pin(refs[i].default(b)),
  choice_default: (i, v) => pin(refs[i].default(v)),
  unit_default: i => pin(refs[i].default(agent.default_units())),
  action: (list, name, description, fields, read) => {
    refs[list][name] = {description, schema:z.strictObject(refs[fields]), read};
  },
});
const commands = value(protocol.declarations);
export const cliConfig = () => value(protocol.cli_config, commands);
export const cliHelp = name => value(protocol.help, commands, name);
export const cliArguments = (name, args, values, flags, fallback) =>
  value(protocol.arguments, name, args, values, flags, fallback);
export { commands };
export function cliInvocation(name, help, positionals) {
  return core.invocation(asText(name ?? ''), !!help, positionals ?? 0);
}

export function parseCommand(name, args) {
  if (typeof name !== 'string' || !core.command_known(name) || !Object.hasOwn(commands, name)) {
    throw new Error('Unknown Web Sim command: ' + name);
  }
  const parsed = commands[name].schema.parse(args);
  const error = agent.argument_error(name,parsed.action||'',parsed.x!==undefined,parsed.y!==undefined,!!parsed.label);
  if (error) throw new Error(error);
  if (name === 'clipboard') {
    requireValid(core.clipboard_error(parsed.action || '', parsed.text !== undefined));
  }
  if (name === 'open_url') {
    requireValid(core.open_url_error(String(parsed.url ?? ''), URL.canParse(parsed.url)));
  }
  if (name === 'biometrics') {
    requireValid(core.biometrics_error(parsed.match !== undefined, parsed.fail === true, parsed.cancel === true));
  }
  if (name === 'pinch') {
    requireValid(core.pinch_error(parsed.cx !== undefined, parsed.cy !== undefined));
  }
  if (name === 'picker_respond') {
    requireValid(core.picker_respond_error(
      parsed.sample !== undefined,
      parsed.file !== undefined || parsed.dataBase64 !== undefined,
      parsed.cancel === true,
    ));
  }
  if (name === 'screenshot') {
    requireValid(core.screenshot_error(parsed.diffOut !== undefined, parsed.compare !== undefined));
  }
  if (name === 'assert') {
    const conditions = [parsed.text, parsed.label, parsed.absent, parsed.count, parsed.runtime, parsed.orientation]
      .filter(value => value !== undefined).length;
    requireValid(core.assert_error(conditions));
  }
  if (name === 'batch') {
    const steps = Array.isArray(parsed.steps) ? parsed.steps : [];
    requireValid(core.batch_error(Array.isArray(parsed.steps), steps.length));
    for (const [index, step] of steps.entries()) {
      const position = index + 1;
      const objectOk = !!step && typeof step === 'object' && !Array.isArray(step);
      const command = objectOk && typeof step.command === 'string' ? step.command : '';
      const hasCommand = objectOk && typeof step.command === 'string';
      const hasArgs = objectOk && step.args !== undefined;
      const argsOk = !!step?.args && typeof step.args === 'object' && !Array.isArray(step.args);
      requireValid(core.batch_step_issue(position, objectOk, hasCommand, command, hasArgs, argsOk));
    }
  }
  if (name === 'network_mock') {
    requireValid(core.network_mock_error(
      parsed.action || '',
      parsed.url || '',
      parsed.matchMode || '',
      parsed.regex === true,
    ));
  }
  if (name === 'location') {
    requireValid(core.location_error(
      parsed.stop === true,
      typeof parsed.route === 'string' ? parsed.route : '',
      typeof parsed.gpx === 'string' ? parsed.gpx : '',
    ));
  }
  return parsed;
}
