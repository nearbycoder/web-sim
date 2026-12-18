import { z } from 'zod';

const id = z.string().regex(/^[a-z0-9-]{1,64}$/);
const session = id.optional().describe('Tab ID from sessions. Required if multiple tabs are open.');
const launch = {
  app: id.optional().describe('Build ID from apps.'),
  device: id.optional().describe('Device ID from devices.'),
  fold: z.enum(['open', 'closed']).optional(),
  orientation: z.enum(['portrait', 'landscape']).optional(),
};
const position = { x: z.number().nonnegative(), y: z.number().nonnegative() };
const units = z.enum(['px','points','normalized']).default('px').describe('Origin at the top left of the app. px uses full screenshot pixels. normalized uses 0–1.');
const duration = z.number().int().min(0).max(10000);
const focused = { session };
const action = (description, fields, read = false) => ({ description, schema:z.strictObject(fields), read });
export const commands = {
  sessions: action('List Web Sim tabs, their session IDs, apps and device profiles.', {}, true),
  apps: action('List library builds, supported device platforms, and Android reference availability.', {}, true),
  install: action('Add a local ARM64 development IPA to the iOS library. Refresh the selected tab without changing its foreground app, or request launch to switch to a compatible device.', {
    ...focused,
    path: z.string().min(1).max(4096).regex(/^[^\0]+\.ipa$/i, 'Supply a local .ipa file path.').describe('Path on this machine. An absolute path works from any working directory.'),
    launch: z.boolean().default(false).describe('Launch on the selected tab after installation. Use wait before interacting.'),
  }),
  devices: action('Find display profiles by build, name, ID or family. Returns app pixels and logical dimensions.', {
    app: id.optional().describe('Filter to devices compatible with this build ID from apps.'),
    search: z.string().max(120).optional(), os:z.enum(['ios','android']).optional(),
  }, true),
  open: action('Start an isolated Chrome tab. Omit device to select a compatible model for the app. Use launch for an existing tab.', launch),
  close: action('Close a headless tab created by open and discard its temporary profile. Cannot close a manually opened tab.', {session:id}),
  status: action('Get the live runtime, frame dimensions, scale, safe insets, performance and readiness of the current app.', focused, true),
  launch: action('Select an app and/or device in an existing tab. An app-only launch switches models when required. Explicit pairs must be compatible.', {...focused,...launch}),
  rotate: action('Rotate 90° or set the orientation. Respects landscape-only builds.', {...focused, orientation:launch.orientation}),
  fold: action('Set the hinge angle (0–180°) on a foldable. 0 is closed and 180 is open.', {...focused, angle:z.number().int().min(0).max(180)}),
  restart: action('Relaunch the current app without erasing its saved data.', focused),
  inspect: action('Read accessible text, button labels and bounds from the live app. Use screenshot with canvas-only games.', focused, true),
  screenshot: action('Read the current app framebuffer as PNG without a device bezel. Full size by default. Use normalized coordinates with a reduced image.', {
    ...focused, maxWidth:z.number().int().min(64).max(4096).optional(),
  }, true),
  tap: action('Tap or long-press at x,y or on one accessible label. Pass coordinates OR label.', {
    ...focused,x:position.x.optional(),y:position.y.optional(),label:z.string().min(1).max(256).optional(),
    units,duration:duration.default(65),
  }),
  touch: action('Hold a finger across calls. Start with down, send one or more move actions and finish with up or cancel. Coordinates are required for down/move.', {
    ...focused,action:z.enum(['down','move','up','cancel']),x:position.x.optional(),y:position.y.optional(),units,
  }),
  swipe: action('Drag from x,y to toX,toY over duration milliseconds. Optional hold in ms before lifting, e.g. 320 for recent apps.', {
    ...focused,...position,toX:position.x,toY:position.y,units,duration:duration.default(330),hold:duration.default(0),
  }),
  key: action('Send a physical key by KeyboardEvent.code (e.g. Enter, Digit1, ArrowLeft, Space), Android Home/Back/Recents or Launch.', {
    ...focused,code:z.string().regex(/^(?:Enter|Escape|Space|Tab|Backspace|Back|Home|Recents|Lock|Notifications|Launch|Arrow(?:Up|Down|Right|Left)|Key[A-Z]|Digit[0-9])$/),
    duration:duration.default(55),
  }),
  text: action('Enter text via the app input adapter. Reading accepts a simulated spoken answer.', {
    ...focused,value:z.string().min(1).max(1000),
  }),
  system: action('Show a simulated device surface or unlock the screen.', {
    ...focused,screen:z.enum(['home','recents','lock','unlock','notifications','quick','settings','library','clock']),
  }),
  events: action('Read the tab’s recent lifecycle, permission, input, device and push events. Pass after to poll incrementally.', {
    ...focused,app:id.optional(),after:z.number().int().nonnegative().default(0),limit:z.number().int().min(1).max(250).default(30),
  },true),
  permission: action('Get or set a simulated permission. A decision of request opens a device prompt.', {
    ...focused,app:id,permission:z.enum(['notifications','location','camera','microphone','contacts']),
    decision:z.enum(['granted','denied','ask','request']).optional(),
  }),
  push: action('Inject a local APNs, FCM or simple {title,body,data} payload to an installed app. Honors simulated notification permissions.', {
    ...focused,app:id,payload:z.record(z.string(),z.unknown()),
  }),
  notifications: action('Get simulated notifications and badge counts for this device.',focused,true),
  open_notification: action('Tap a specific notification or the newest one. Opens its app and delivers the attached data.',{
    ...focused,id:id.optional(),
  }),
  configure: action('Change virtual device conditions and broadcast them to compatible apps.', {
    ...focused,settings:z.strictObject({
      battery:z.number().int().min(0).max(100).optional(),charging:z.boolean().optional(),online:z.boolean().optional(),
      wifi:z.boolean().optional(),airplane:z.boolean().optional(),dark:z.boolean().optional(),quiet:z.boolean().optional(),
      reduceMotion:z.boolean().optional(),latitude:z.number().min(-90).max(90).optional(),longitude:z.number().min(-180).max(180).optional(),
      fontScale:z.number().min(.75).max(2).optional(),
    }),
  }),
  wait: action('Wait for a live framebuffer and for optional assertions to pass. Fails on timeout. Use text for accessible content.', {
    ...focused,...launch,text:z.string().min(1).max(256).optional(),runtime:z.enum(['android','unity','swift','compose','ios','system','web']).optional(),
    screen:z.enum(['app','home','recents','lock','settings','notifications','quick','library','clock','permission']).optional(),
    width:z.number().int().positive().optional(),height:z.number().int().positive().optional(),
    delay:duration.default(0),timeout:z.number().int().min(100).max(60000).default(15000),
  },true),
  quality: action('Set interactive Unity rendering. Screenshots always request native resolution.',{...focused,mode:z.enum(['auto','native','fast'])}),
  performance: action('Measure the active app over a real sample window. Reports frame rates and long frames, with no artificial frame duplication.', {
    ...focused,duration:z.number().int().min(500).max(30000).default(3000),
  },true),
};

export function parseCommand(name, args) {
  if (!Object.hasOwn(commands, name)) throw new Error('Unknown Web Sim command: ' + name);
  const parsed = commands[name].schema.parse(args);
  if (name === 'touch' && ((parsed.x===undefined)!==(parsed.y===undefined) ||
      ['down','move'].includes(parsed.action) && parsed.x===undefined)) throw new Error('Touch down/move requires both x and y.');
  if (name === 'tap' && (parsed.label
    ? parsed.x !== undefined || parsed.y !== undefined
    : parsed.x === undefined || parsed.y === undefined)) {
    throw new Error('tap requires x and y, or one label.');
  }
  return parsed;
}
