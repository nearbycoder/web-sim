// Dimensions are in the device's natural orientation. Points/dp, app render pixels,
// and panel pixels are deliberately separate. See docs/displays.md for sources.
const profiles = [];

function ios(names, width, height, scale, shell, top, radius, panel) {
  for (const name of names) {
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-$/, '');
    profiles.push({
      id, name, os: 'ios', family: name.startsWith('iPad') ? 'iPad' : 'iPhone',
      width, height, scale, shell, top, radius, panel,
    });
  }
}
ios(['iPhone 18 Pro', 'iPhone 17 Pro', 'iPhone 17', 'iPhone 16 Pro'], 402,874,3,'island',62,62);
ios(['iPhone 18 Pro Max','iPhone 17 Pro Max','iPhone 16 Pro Max'], 440,956,3,'island',62,62);
ios(['iPhone Duo'],466,678,3,'duo',0,47);
profiles.at(-1).inner = { width:951, height:669, panel:[2670,1878], radius:36 };
ios(['iPhone Air'],420,912,3,'island',62,62);
ios(['iPhone 16','iPhone 15 Pro','iPhone 15','iPhone 14 Pro'],393,852,3,'island',59,55);
ios(['iPhone 16 Plus','iPhone 15 Pro Max','iPhone 15 Plus','iPhone 14 Pro Max'],430,932,3,'island',59,55);
ios(['iPhone 17e','iPhone 16e','iPhone 14','iPhone 13 Pro','iPhone 13','iPhone 12 Pro','iPhone 12'],390,844,3,'notch',47,47);
ios(['iPhone 14 Plus','iPhone 13 Pro Max','iPhone 12 Pro Max'],428,926,3,'notch',47,47);
ios(['iPhone 13 mini','iPhone 12 mini'],375,812,3,'notch',50,44,[1080,2340]);
ios(['iPhone 11 Pro Max','iPhone XS Max'],414,896,3,'notch',44,41);
ios(['iPhone 11','iPhone XR'],414,896,2,'notch',48,41);
ios(['iPhone 11 Pro','iPhone XS','iPhone X'],375,812,3,'notch',44,40);
ios(['iPhone SE 3','iPhone SE 2','iPhone 8','iPhone 7','iPhone 6s','iPhone 6'],375,667,2,'home',20,0);
ios(['iPhone 8 Plus','iPhone 7 Plus','iPhone 6s Plus','iPhone 6 Plus'],414,736,3,'home',20,0,[1080,1920]);
ios(['iPhone SE 1','iPhone 5s','iPhone 5c','iPhone 5'],320,568,2,'home',20,0);
ios(['iPhone 4s','iPhone 4'],320,480,2,'home',20,0);
ios(['iPhone 3GS','iPhone 3G','iPhone 1'],320,480,1,'home',20,0);

ios(['iPad Pro 13″ (M5)','iPad Pro 13″ (M4)'],1032,1376,2,'pad',24,20);
ios(['iPad Pro 11″ (M5)','iPad Pro 11″ (M4)'],834,1210,2,'pad',24,20);
ios(['iPad Air 13″','iPad Pro 12.9″'],1024,1366,2,'pad',24,18);
ios(['iPad Air 11″','iPad (A16)','iPad 10'],820,1180,2,'pad',24,18);
ios(['iPad Pro 11″ (M2)'],834,1194,2,'pad',24,18);
ios(['iPad mini (A20 Pro)'],756,1158,2,'pad',24,20);
ios(['iPad mini (A17 Pro)','iPad mini 6'],744,1133,2,'pad',24,18);
ios(['iPad 9','iPad 8','iPad 7'],810,1080,2,'home',20,0);
ios(['iPad Pro 10.5″','iPad Air 3'],834,1112,2,'home',20,0);
ios(['iPad Pro 9.7″','iPad mini 5','iPad Air 2','iPad 6'],768,1024,2,'home',20,0);
ios(['iPad 2','iPad mini 1'],768,1024,1,'home',20,0);

function android(names, px, py, dpi, radius = 37, tablet = false) {
  for (const name of names) {
    const scale = dpi / 160;
    profiles.push({
      id: name.toLowerCase().replaceAll(' ', '-'), name, os: 'android', family: tablet ? 'Tablets' : 'Phones',
      width: px/scale, height: py/scale, dpi, scale, radius,
      shell: tablet ? 'pad' : 'punch', top: tablet ? 24 : 32,
    });
  }
}
android(['Pixel 10 Pro XL','Pixel 9 Pro XL','Pixel 8 Pro'],1344,2992,480,46);
android(['Pixel 10 Pro','Pixel 9 Pro'],1280,2856,480,46);
android(['Pixel 10','Pixel 10a','Pixel 9','Pixel 9a'],1080,2424,420,44);
android(['Pixel 8','Pixel 8a','Pixel 7','Pixel 7a','Pixel 6','Pixel 6a'],1080,2400,420,32);
android(['Pixel 7 Pro','Pixel 6 Pro'],1440,3120,560,30);
android(['Pixel 5','Pixel 4a'],1080,2340,440,25);
android(['Pixel 4 XL'],1440,3040,560,24);
android(['Pixel 4'],1080,2280,440,24);
android(['Pixel 3a XL'],1080,2160,400,18);
android(['Pixel 3a'],1080,2220,440,18);
android(['Pixel 3 XL'],1440,2960,560,18);
android(['Pixel 3'],1080,2160,440,18);
android(['Pixel 2 XL'],1440,2880,560,16);
android(['Pixel 2','Pixel'],1080,1920,420,0);
android(['Pixel XL'],1440,2560,560,0);
android(['Galaxy S24'],1080,2340,480,31);
android(['Galaxy S24 Ultra'],1440,3120,600,8);
for (const [name, outerHeight, innerW, innerH, dpi] of [
  ['Pixel 10 Pro Fold',2364,2076,2152,390],
  ['Pixel 9 Pro Fold',2424,2076,2152,390],
  ['Pixel Fold',2092,2208,1840,420],
]) {
  android([name],1080,outerHeight,dpi,39);
  const phone = profiles.at(-1);
  phone.inner = { width: innerW/phone.scale, height:innerH/phone.scale, radius:26 };
}
android(['Pixel Tablet'],2560,1600,320,18,true);
android(['Pixel C'],2560,1800,320,0,true);
android(['Medium Tablet'],2560,1600,320,18,true);
android(['Small Tablet'],1920,1200,320,14,true);

export const devices = profiles;
export const byId = new Map(profiles.map(d => [d.id,d]));

export function metrics(device, open = false, rotated = false) {
  const d = open && device.inner ? { ...device, ...device.inner } : device;
  const [width,height] = rotated ? [d.height,d.width] : [d.width,d.height];
  const [px,py] = [Math.round(width * d.scale), Math.round(height * d.scale)];
  const [panelWidth,panelHeight] = d.panel ? (rotated ? [...d.panel].reverse() : d.panel) : [px,py];
  const pad = d.family === 'iPad' || d.family === 'Tablets';
  const landscape = width > height;
  const home = d.shell === 'home';
  const duo = d.shell === 'duo';
  let top = d.top, right = 0, bottom = home ? 0 : pad ? 20 : 34, left = 0;
  if (duo) {
    right = 84;
    bottom = 34;
  } else if (d.os === 'android') {
    bottom = pad ? 32 : 24;
    if (landscape && !pad) { left = d.top; top = 24; }
  } else if (landscape && !pad) {
    left = right = home ? 0 : d.top;
    top = 0;
    bottom = home ? 0 : 21;
  }
  return {
    width: Math.round(width), height: Math.round(height), px, py, panelWidth, panelHeight,
    scale: d.scale, dpi: d.dpi, top, right, bottom, left, radius: d.radius, pad, landscape,
    open: Boolean(d.inner && open), rotated,
  };
}
