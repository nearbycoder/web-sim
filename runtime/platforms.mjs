// Targets describe build artifacts (e.g. "web", "arm64", "compose"). Which
// operating systems a build can run on is a separate property of its runtime.
const ios = Object.freeze(['ios']);
const android = Object.freeze(['android']);
const both = Object.freeze(['ios', 'android']);
const none = Object.freeze([]);
const engines = new Map([
  ['IPA', ios], ['Swift', ios], ['Compose', android], ['APK', android],
  ['Unity', both],
]);

export function supportedPlatforms(app) {
  const allowed = engines.get(app?.engine) ?? none;
  // A publisher may narrow a portable build, never widen a native one.
  if (Array.isArray(app?.platforms)) return allowed.filter(os => app.platforms.includes(os));
  return allowed;
}

export function supportsPlatform(app, platform) {
  return supportedPlatforms(app).includes(platform);
}

export function defaultDeviceId(app) {
  const first = supportedPlatforms(app)[0];
  if (!first) throw new Error('No compatible device for this build.');
  return first === 'ios' ? 'iphone-18-pro' : 'pixel-7';
}

export function assertCompatible(app, device) {
  if (supportsPlatform(app, device?.os)) return;
  const names = supportedPlatforms(app).map(os => os === 'ios' ? 'iOS' : 'Android');
  const title = app?.title || app?.id || 'This app';
  if (!names.length) throw new Error(title + ' has no supported simulator runtime.');
  throw new Error(title + ' requires ' + names.join(' or ') + '. Choose a compatible device.');
}
