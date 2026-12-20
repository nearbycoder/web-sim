import { Paper, gradient, rgb } from './Paper.mjs'

const white = rgb(0xffffff)

function icon() {
  const p = new Paper(180, 180, 1)
  const sky = gradient([[0, 0x4054bb], [51, 0x9483db], [109, 0xff9d89], [154, 0xffda77]])
  p.shape([[0, 0], [180, 0], [180, 180], [0, 180]], sky)
  p.disc(108, 86, 92, rgb(0xffdfb1), 0.92, true)
  p.disc(108, 86, 43, rgb(0xfffbdf))
  p.shape([[0, 103], [37, 85], [110, 131], [161, 93], [180, 96], [180, 180], [0, 180]], rgb(0xa15793))
  p.shape([[0, 126], [59, 88], [115, 132], [180, 144], [180, 180], [0, 180]], rgb(0x543e99))
  p.shape([[0, 139], [45, 126], [80, 139], [180, 108], [180, 180], [0, 180]], rgb(0x242662))
  return p.png()
}

// A soft scrim over the left edge keeps text legible when the landscape
// crop places it over snow, stars or the brightest part of the sky.
function shade() {
  const p = new Paper(180, 100, 1)
  const blue = rgb(0x181740)
  for (let x = 0; x < p.width; x++) for (let y = 0; y < p.height; y++) {
    const edge = Math.min(1, Math.max(0, (120 - x) / 78))
    p.paint(4 * (p.width * y + x), blue, 0.58 * edge * Math.min(1, y / 19))
  }
  return p.png()
}

function symbol(name) {
  const p = new Paper(96, 96, 3)
  const gold = rgb(0xffd272), ice = rgb(0xcdefff)
  const angled = (points, thickness, color = white) => {
    for (let i = 1; i < points.length; i++) p.line(...points[i - 1], ...points[i], thickness, color)
  }
  function rays(x, y, r, half = false) {
    const color = half ? rgb(0xffad7b) : gold
    p.disc(x, y, r, color)
    for (let i = 0; i < (half ? 5 : 8); i++) {
      const angle = -i * Math.PI / 4, dx = Math.cos(angle), dy = Math.sin(angle)
      p.line(x + dx * (r + 2.9), y + dy * (r + 2.9), x + dx * (r + 5.6), y + dy * (r + 5.6), 2.1, color)
    }
  }
  function cloud() {
    p.disc(9, 21, 5.5, white)
    p.disc(16, 18.6, 8, white)
    p.disc(23.5, 20.9, 5.6, white)
    p.shape([[9, 20], [24, 20], [24, 26.5], [9, 26.5]], white)
  }
  function moon() {
    // The two circular arcs meet at both tips of the crescent.
    const path = []
    for (let i = 0; i <= 60; i++) {
      const a = (0.01 + 1.48 * i / 60) * Math.PI
      path.push([16 + 12 * Math.cos(a), 16 + 12 * Math.sin(a)])
    }
    for (let i = 0; i <= 42; i++) {
      const a = (1.13 - 0.76 * i / 42) * Math.PI
      path.push([24 + 9.18 * Math.cos(a), 8 + 9.18 * Math.sin(a)])
    }
    p.shape(path, white)
    p.shape([[24, 3], [25, 6.5], [28, 7.5], [25, 8.5], [24, 12], [23, 8.5], [20, 7.5], [23, 6.5]], gold)
  }
  switch (name) {
    case 'Sun': rays(16, 16, 7.5); break
    case 'Fair': rays(20.5, 12.2, 4.7); cloud(); break
    case 'Cloud': cloud(); break
    case 'Snow':
      for (let i = 0; i < 6; i++) {
        const a = i * Math.PI / 3
        const point = (x, y) => [16 + x * Math.cos(a) - y * Math.sin(a), 16 + x * Math.sin(a) + y * Math.cos(a)]
        p.line(16, 16, ...point(0, 13), 1.9, ice)
        angled([point(-3.4, 10.2), point(0, 7.1), point(3.4, 10.2)], 1.8, ice)
      }
      break
    case 'Dusk':
      rays(16, 16, 6.1, true)
      p.data.fill(0, 4 * 96 * 18 * 3)
      p.line(3.5, 20, 28.5, 20, 1.9, white)
      p.line(8, 24, 24, 24, 1.9, white)
      p.line(12, 28, 20, 28, 1.9, white)
      break
    case 'Moon': moon(); break
    case 'Clock':
      p.disc(16, 16, 14.3, white)
      for (let j = 0; j < 96; j++) for (let i = 0; i < 96; i++) {
        if (Math.hypot(i - 47.5, j - 47.5) < 36) p.data[4 * (j * 96 + i) + 3] = 0
      }
      angled([[16, 8.4], [16, 16.4], [21.4, 19.6]], 2.7)
      break
    case 'Locate':
      p.shape([[2, 14.1], [30.4, 1.6], [18, 30.1], [14.3, 17.7]], white)
      break
    case 'High':
    case 'Low': {
      const high = name === 'High'
      p.line(16, 4.4, 16, 27.6, 3.1, white)
      angled(high ? [[6, 14.4], [16, 4.4], [26, 14.4]] : [[6, 17.6], [16, 27.6], [26, 17.6]], 3.1)
      break
    }
  }
  return p.png()
}

export function icons() {
  const files = { 'AppIcon.png': icon(), 'Shade.png': shade() }
  for (const name of ['Sun', 'Fair', 'Cloud', 'Snow', 'Dusk', 'Moon', 'Clock', 'Locate', 'High', 'Low']) {
    files[name + '.png'] = symbol(name)
  }
  return files
}
