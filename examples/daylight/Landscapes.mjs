import { Paper, clamp, gradient, mix, rgb } from './Paper.mjs'

const white = rgb(0xffffff)
const leftPeak = [[-5, 417], [19, 429], [36, 414], [57, 419], [82, 385], [87, 388],
  [103, 369], [115, 393], [123, 395], [133, 419], [147, 423], [171, 449], [206, 468],
  [217, 463], [230, 478], [282, 506], [296, 530]]
const rightPeak = [[152, 526], [233, 486], [266, 479], [292, 461], [316, 454],
  [330, 436], [338, 438], [360, 414], [380, 424], [406, 386]]

const scenes = {
  Alpine: {
    sky: [[0, 0x687ec7], [135, 0x475ebb], [225, 0x646dcb], [286, 0x8c78c8],
      [330, 0xc786b7], [378, 0xffab96], [426, 0xffce94], [484, 0xffedae], [540, 0xff9870]],
    light: [277, 371, 31], glow: 0xffe4a8, cloud: 0xffefd9,
    peaks: [0xff9278, 0xe57786, 0xb05d8c, 0x814d8c, 0xffb179, 0x513d80, 0x302f66, 0x231e49, 0x130f31],
    lake: [[550, 0xffab82], [619, 0xf597a4], [683, 0x8060a1], [801, 0x383668], [875, 0x1a1b3a]],
  },
  Harbor: {
    sky: [[0, 0x687cb9], [33, 0x576fa9], [130, 0x131e55], [178, 0x182d75],
      [295, 0x30459e], [380, 0x5469c2],
      [438, 0x877ac7], [495, 0xe495b6], [550, 0xffba89]],
    light: [279, 313, 26], glow: 0xb9dbff, cloud: 0xcbceff,
    peaks: [0xd783a3, 0xa66ba6, 0x7954a0, 0x474188, 0xd69aba, 0x323476, 0x1e2858, 0x161a43, 0x0b0e2b],
    lake: [[545, 0xf4aec8], [595, 0xa986da], [684, 0x516ac1], [834, 0x243973], [875, 0x101735]],
  },
  Summit: {
    sky: [[0, 0x5e83a8], [188, 0x44749f], [310, 0x739ebc], [390, 0xb3d6e5],
      [449, 0xffdbc6], [550, 0xeec7e7]],
    light: [307, 338, 22], glow: 0xfff1dd, cloud: 0xe8faff,
    peaks: [0xc0b5cd, 0x9ba7c6, 0x8196c0, 0x506d9a, 0xfff1e8, 0x354f83, 0x274375, 0x163350, 0x10213c],
    lake: [[550, 0xffdbc6], [627, 0x90bad5], [727, 0x5088ae], [875, 0x2e4166]],
  },
}

// Subdivide the edge of each ridge with smaller and smaller displacements.
// The artist-drawn vertices control the skyline at every level of detail.
function ridge(p, path, roughness) {
  const points = [path[0]]
  function segment(a, b) {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1])
    if (length < 1.7) return points.push(b)
    const [x, y] = mix(a, b, 0.41 + p.random() * 0.18)
    const m = [x, y + length * roughness * (p.random() - 0.5)]
    segment(a, m)
    segment(m, b)
  }
  for (let i = 1; i < path.length; i++) segment(path[i - 1], path[i])
  return points
}

function cirrus(p, x, y, width, rise, height, color, opacity) {
  for (let j = 0; j < 13; j++) {
    const path = []
    const a = p.random() * 0.42, b = 0.72 + p.random() * 0.28
    const offset = (p.random() - 0.5) * height
    const size = height * (0.04 + p.random() * 0.31)
    for (let k = 0; k <= 28; k++) {
      const u = k / 28, t = a + (b - a) * u
      const v = y + rise * t + (offset + 4 * Math.sin(5 * t)) * Math.sin(t * Math.PI)
      const point = x + width * t, h = size * Math.sin(u * Math.PI) * (0.65 + p.random() * 0.55)
      path.splice(k, 0, [point, v - h], [point, v + h * 0.5])
    }
    p.shape(path, color, opacity * (0.04 + p.random() * 0.24))
  }
}

function sky(p, scene) {
  const tint = gradient(scene.sky), [x, y, size] = scene.light
  const glow = rgb(scene.glow), cloud = rgb(scene.cloud)
  const night = scene === scenes.Harbor
  for (let j = 0; j < p.height; j++) {
    const color = tint(j / p.scale)
    for (let i = 0; i < p.width; i++) {
      const at = 4 * (p.width * j + i)
      p.data.set(color, at)
      p.data[at + 3] = 255
    }
  }
  if (night) {
    for (let i = 0; i < 270; i++) {
      const a = p.random() * 402, b = p.random() * 440, r = p.random() ** 3
      p.disc(a, b, r + 0.18, white, 0.72 * r + 0.13)
      if (r > 0.88) p.disc(a, b, 5, white, 0.5, true)
    }
  }
  p.disc(x, y, 306, glow, night ? 0.27 : 0.75, true)
  p.disc(x, y, 112, glow, 0.73, true)
  p.disc(x, y, 2.4 * size, white, 0.54, true)
  // The bright disc is a separate round UIView so it survives rotation.
  const shade = rgb(0x22235e)
  p.disc(33, 285, 227, shade, 0.33, true)
  const opacity = night ? 0.33 : 0.76
  cirrus(p, 436, 147, -215, 140, 15, cloud, opacity * 0.36)
  cirrus(p, 478, 213, -238, 93, 26, cloud, opacity * 0.76)
  cirrus(p, 469, 270, -181, 51, 18, cloud, opacity * 0.77)
  cirrus(p, 441, 332, -168, 28, 9, cloud, opacity)
  cirrus(p, -60, 334, 243, 46, 11, cloud, opacity)
  cirrus(p, -101, 316, 201, 44, 9, cloud, opacity * 0.64)
  cirrus(p, 51, 374, 238, 23, 7, cloud, opacity * 0.84)
  cirrus(p, 484, 396, -290, 21, 11, cloud, opacity)
  if (!night) {
    // Paired, tapered wings of a small flock crossing the pass.
    for (const [a, b, s] of [[192, 382, 0.95], [210, 373, 0.63], [182, 394, 0.55], [218, 387, 0.47]]) {
      const wing = [[-7, -1], [-4, -1.5], [0, 0], [3, -3.5], [7, -4.5], [3, -2.6], [0, 2], [-4, -0.7]]
      p.shape(wing.map(([u, v]) => [a + s * u, b + s * v]), rgb(0x422649), 0.84)
    }
  }
}

function mountains(p, scene) {
  const colors = scene.peaks.map(rgb), [sunX] = scene.light
  const harbor = scene === scenes.Harbor, snowy = scene === scenes.Summit
  function range(path, color, rough = 0.23) {
    const edge = ridge(p, path, rough)
    p.shape([...edge, [path.at(-1)[0], 583], [path[0][0], 583]], color)
    return edge
  }
  range([[-1, 453], [141, 432], [182, 447], [209, 424], [240, 446], [265, 437],
    [289, 456], [321, 425], [404, 398]], colors[0], 0.34)
  range([[-1, 431], [83, 425], [160, 463], [199, 445], [226, 460], [269, 482],
    [306, 461], [350, 450], [404, 433]], colors[1])

  // Start with shaded rock, then continue individual faces down from the
  // very same ridgeline in progressively warmer bands of reflected light.
  function peak(path, facing) {
    const base = y => mix(colors[3], colors[2], 0.87 * clamp((y - 387) / 100))
    const edge = range(path, base, 0.22)
    for (let i = 1; i < edge.length; i++) {
      const [x, y] = edge[i], last = edge[i - 1]
      const light = facing * (y - last[1]) > 0
      const depth = clamp((487 - y) / 88) * (snowy ? 1.55 : 1)
      if (p.random() < 0.23 || depth === 0) continue
      const h = (10 + p.random() * 47) * depth
      const lean = (x - sunX) * 0.0018 + Math.sin(x * 0.097) * 0.26
      const tip = [x + lean * h, y + h]
      const width = (0.5 + p.random()) * 0.12 * h
      const face = [last, [x, y], [x + lean * h / 2 + width, y + h * 0.54], tip,
        [last[0] + lean * h / 3 - width, y + h * 0.37]]
      p.shape(face, light ? colors[4] : colors[2], (light ? 0.37 : 0.25) * p.random() + 0.06)
      if (light || snowy) {
        const piece = mix([x, y], tip, (snowy ? 0.5 : 0.12) * p.random() + 0.11)
        p.shape([last, [x, y], [piece[0] + width * 0.5, piece[1]], piece], colors[4], 0.68)
      }
    }
  }
  const shift = ([x, y]) => [x, y + (harbor ? 43 : snowy ? -21 : 0)]
  peak(rightPeak.map(shift), -1)
  peak(leftPeak.map(shift), 1)
  range([[-1, 446], [44, 465], [95, 457], [156, 488], [190, 492], [249, 513],
    [300, 496], [361, 455], [404, 451]], colors[5], 0.18)
  p.disc(sunX, 481, 176, colors[0], 0.74, true)
  range([[-1, 465], [39, 486], [70, 486], [143, 519], [218, 534], [283, 525],
    [311, 504], [360, 483], [404, 460]], colors[6], 0.16)
  p.disc(sunX - 16, 534, 149, colors[1], 0.7, true)
}

function pine(p, x, y, height, color) {
  const lean = 0.06 * (p.random() - 0.5)
  const top = [x + lean * height, y - height]
  p.shape([top, [x + 0.018 * height, y], [x - 0.018 * height, y]], color)
  const tiers = Math.ceil(3 + 0.16 * height)
  for (let side of [-1, 1]) {
    const path = [top]
    for (let j = 0; j < tiers; j++) {
      const t = (j + 1) / tiers * 0.95
      const dx = height * side * (0.024 + 0.15 * t) * (0.55 + p.random() * 0.54)
      const dy = height * (0.95 + p.random() * 0.53) / tiers
      const a = x + lean * height * (1 - t), b = y - (1 - t) * height
      path.push([a + dx * 0.63, b - dy * 0.7], [a + dx * 0.55, b - dy * 0.8],
        [a + dx * 0.87, b - dy * 0.24], [a + dx * 0.8, b - dy * 0.42],
        [a + dx, b], [a + dx * (0.2 + p.random() * 0.36), b - dy * 0.21])
    }
    p.shape([...path, [x, y]], color)
  }
}

function shore(p, edge, color, height) {
  p.shape([...edge, [edge.at(-1)[0], edge.at(-1)[1] + 3], [edge[0][0], edge.at(-1)[1] + 3]], color)
  for (let i = 1; i < edge.length; i++) {
    const a = edge[i - 1], b = edge[i]
    const count = Math.ceil(Math.abs(b[0] - a[0]) * 0.7)
    for (let j = 0; j < count; j++) {
      const [x, y] = mix(a, b, (j + p.random()) / count)
      pine(p, x, y + 1, 2 + height * p.random() * (1 - i / edge.length), color)
    }
  }
}

function lake(p, scene) {
  const tint = gradient(scene.lake), [x] = scene.light
  const [forest, ink] = scene.peaks.slice(-2).map(rgb)
  shore(p, [[-1, 491], [48, 507], [92, 529], [138, 538], [172, 549], [249, 554]], forest, 29)
  shore(p, [[403, 489], [355, 515], [316, 535], [267, 554]], forest, 23)
  const horizon = Math.round(555 * p.scale)
  for (let j = horizon; j < p.height; j++) {
    const y = j / p.scale, water = tint(y), depth = y - 555
    // Horizontal ripples spread the reflection of the sky and rock.
    const wave = p.random() * Math.min(21, 1 + 0.31 * depth)
    for (let i = 0; i < p.width; i++) {
      const dx = 0.5 + 0.5 * Math.cos(0.043 * i + 0.6 * y)
      const sy = horizon - 1 - Math.max(0, Math.round((j - horizon) * 1.52 + wave * dx))
      const sx = Math.max(0, Math.min(p.width - 1, i + Math.round((dx - 0.5) * wave)))
      const sample = 4 * (sy * p.width + sx)
      const at = 4 * (j * p.width + i)
      const fade = 0.71 * clamp(1 - depth / 189)
      for (let k = 0; k < 3; k++) p.data[at + k] = water[k] + (p.data[sample + k] - water[k]) * fade
    }
  }
  p.disc(x, 594, 125, rgb(scene.glow), 0.58, true)
  for (let i = 0; i < 950; i++) {
    const y = 555 + p.random() ** 1.5 * 273
    const w = 0.4 + p.random() * 14 * (y - 535) / 100
    const reflection = i < 263
    const a = reflection ? x + (p.random() - p.random()) * (y - 529) * 0.73 : p.random() * 402
    const color = reflection || p.random() > 0.34 ? white : forest
    const alpha = reflection ? 0.92 * clamp(1 - (y - 569) / 146) : 0.26
    p.line(a - w / 2, y, a + w / 2, y, 0.43 + p.random() * 0.91, color, alpha * p.random())
  }
  shore(p, [[-1, 533], [21, 546], [77, 573], [111, 576], [142, 588]], ink, 56)
  shore(p, [[403, 524], [371, 561], [328, 583]], ink, 43)
  const land = ridge(p, [[-2, 568], [45, 620], [113, 660], [147, 738], [209, 772],
    [295, 674], [312, 643], [353, 634], [403, 584]], 0.26)
  p.shape([...land, [404, 877], [-2, 877]], y => mix(ink, forest, clamp((y - 610) / 210)))
  for (const [a, b, h] of [[-2, 616, 186], [16, 613, 142], [36, 630, 153], [48, 631, 106],
    [61, 635, 84], [75, 647, 37], [88, 661, 79], [104, 668, 50], [111, 670, 35],
    [311, 669, 73], [320, 653, 28], [331, 652, 56], [346, 648, 76],
    [354, 645, 112], [370, 616, 99], [389, 614, 155], [405, 615, 118]]) pine(p, a, b, h, ink)
}

export function landscape(name) {
  const p = new Paper(670, 1457, 5 / 3)
  const scene = scenes[name]
  sky(p, scene)
  mountains(p, scene)
  lake(p, scene)
  if (scene === scenes.Summit) {
    for (let i = 0; i < 680; i++) {
      const size = p.random() ** 3
      p.disc(p.random() * 402, p.random() * 820, size * 1.9 + 0.36, white, 0.12 + size * 0.68)
    }
  }
  // A hint of fine grain keeps the wide gradients from visibly banding.
  for (let i = 0; i < p.data.length; i += 4) {
    const noise = (p.random() + p.random() - 1) * 3.5
    for (let c = 0; c < 3; c++) p.data[i + c] += noise
  }
  return p.png()
}
