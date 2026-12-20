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
  key: z.string().regex(/^(?:Enter|Escape|Space|Tab|Backspace|Back|Home|Recents|Lock|Notifications|Launch|Arrow(?:Up|Down|Right|Left)|Key[A-Z]|Digit[0-9])$/),
  boolean: z.boolean(),
  coordinate: z.number().nonnegative(),
  dimension: z.number().int().positive(),
  index: z.number().int().nonnegative(),
  payload: z.record(z.string(),z.unknown()),
};
const {refs, pin, access, value} = oilRefs({preserveNull:true});
const protocol = makeProtocol({
  ...agent, ...access,
  kebab: i => pin(refs[i].replace(/[A-Z]/g, m => '-' + m.toLowerCase())),
  padded: (i, width) => pin(refs[i].padEnd(width)),
  flag_alias: i => pin(agent.flag_alias(refs[i])),
  flag_type: i => pin(agent.flag_type(refs[i])),
  syntax: i => pin(agent.syntax(refs[i])),
  positionals: i => pin(agent.syntax(refs[i]).split(' ')),
  option_use: (i, set) => pin(agent.option_use(refs[i], set)),
  field_type: i => pin(agent.field_type(refs[i])),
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

export function parseCommand(name, args) {
  if (typeof name !== 'string' || !Object.hasOwn(commands, name)) throw new Error('Unknown Web Sim command: ' + name);
  const parsed = commands[name].schema.parse(args);
  const error = agent.argument_error(name,parsed.action||'',parsed.x!==undefined,parsed.y!==undefined,!!parsed.label);
  if (error) throw new Error(error);
  return parsed;
}
