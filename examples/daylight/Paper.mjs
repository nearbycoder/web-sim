// The artwork is painted at build time. All measurements below are in
// design points, including the paths for the small transparent icons.
import { encode } from 'fast-png'

export const rgb = color => [color >> 16, (color >> 8) & 255, color & 255]
export const clamp = t => Math.max(0, Math.min(t, 1))
export const mix = (a, b, t) => a.map((v, i) => v + t * (b[i] - v))

export function gradient(stops) {
  const colors = stops.map(([, color]) => rgb(color))
  return y => {
    let i = 1
    while (i < stops.length - 1 && y > stops[i][0]) i++
    return mix(colors[i - 1], colors[i], clamp((y - stops[i - 1][0]) / (stops[i][0] - stops[i - 1][0])))
  }
}

export class Paper {
  constructor(width, height, scale, seed = 79) {
    this.width = width
    this.height = height
    this.scale = scale
    this.data = new Uint8ClampedArray(4 * width * height)
    this.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296)
  }

  png() {
    const { width, height, data } = this
    return encode({ width, height, data, channels: 4 })
  }

  // All scenery is opaque after the first pass. The small icons also use
  // this operation against transparent pixels, with unpremultiplied alpha.
  paint(i, color, opacity) {
    const d = this.data
    const a = opacity + (1 - opacity) * d[i + 3] / 255
    if (a === 0) return
    const u = opacity / a
    for (let c = 0; c < 3; c++) d[i + c] += (color[c] - d[i + c]) * u
    d[i + 3] = a * 255
  }

  disc(x, y, radius, color, opacity = 1, glow = false) {
    const { scale: s, width, height } = this
    x *= s
    y *= s
    radius *= s
    for (let j = Math.max(0, Math.floor(y - radius)); j < Math.min(height, y + radius); j++) {
      for (let i = Math.max(0, Math.floor(x - radius)); i < Math.min(width, x + radius); i++) {
        const distance = Math.hypot(i + 0.5 - x, j + 0.5 - y)
        const coverage = glow ? clamp(1 - distance / radius) ** 2 : clamp(radius + 0.5 - distance)
        if (coverage) this.paint(4 * (j * width + i), color, opacity * coverage)
      }
    }
  }

  // Fill the spans between pairs of intersections on each scanline.
  shape(path, color, opacity = 1) {
    const { width, height, scale: s } = this
    const ys = path.map(p => p[1] * s)
    const start = Math.max(0, Math.floor(Math.min(...ys)))
    const end = Math.min(height, Math.ceil(Math.max(...ys)))
    for (let j = start; j < end; j++) {
      const y = (j + 0.5) / s, hits = []
      let [a, b] = path.at(-1)
      for (const [x, v] of path) {
        if ((v > y) !== (b > y)) hits.push((a + (y - b) * (x - a) / (v - b)) * s)
        a = x
        b = v
      }
      hits.sort((a, b) => a - b)
      const ink = typeof color === 'function' ? color(y) : color
      for (let k = 0; k < hits.length; k += 2) {
        const left = Math.max(0, hits[k]), right = Math.min(width, hits[k + 1])
        for (let i = Math.floor(left); i < right; i++) {
          const coverage = Math.min(i + 1, right) - Math.max(i, left)
          this.paint(4 * (j * width + i), ink, coverage * opacity)
        }
      }
    }
  }

  line(x, y, a, b, thickness, color, opacity = 1) {
    const r = thickness / 2
    const length = Math.hypot(a - x, b - y)
    const u = (b - y) * r / length, v = (x - a) * r / length
    this.shape([[x + u, y + v], [a + u, b + v], [a - u, b - v], [x - u, y - v]], color, opacity)
    this.disc(x, y, r, color, opacity)
    this.disc(a, b, r, color, opacity)
  }
}
