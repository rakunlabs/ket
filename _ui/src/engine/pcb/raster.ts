// Polygons to pixels, without a canvas: fabrication layers as images, and
// 1-bit bitmaps at exact scale. Rings must not overlap (a finished layer).

import type { Ring } from './poly'

export interface Frame {
  /** World position of the image's top-left corner, mm (y up). */
  x: number
  y: number
  /** Pixels per mm. */
  scale: number
  w: number
  h: number
  /** Seen from below: x runs to the left. */
  mirror?: boolean
}

/** Calls span(row, from, to) with the filled stretches (pixels, fractional) of each scan line; lines per pixel row. */
function scan(rings: Ring[], f: Frame, lines: number, span: (row: number, a: number, b: number) => void) {
  const n = f.h * lines
  const buckets: number[][] = Array.from({ length: n }, () => [])
  const px = (x: number) => (f.mirror ? f.w - (x - f.x) * f.scale : (x - f.x) * f.scale)
  const py = (y: number) => (f.y - y) * f.scale * lines
  for (const r of rings) {
    for (let i = 0; i < r.length; i++) {
      const p = r[i]
      const q = r[(i + 1) % r.length]
      let [x0, y0, x1, y1] = [px(p.x), py(p.y), px(q.x), py(q.y)]
      if (y0 > y1) [x0, y0, x1, y1] = [x1, y1, x0, y0]
      // A line is crossed at its middle, half-open so a shared corner counts once.
      for (let l = Math.max(0, Math.ceil(y0 - 0.5)); l < n && l + 0.5 < y1; l++) buckets[l].push(x0 + ((l + 0.5 - y0) / (y1 - y0)) * (x1 - x0))
    }
  }
  buckets.forEach((xs, l) => {
    xs.sort((a, b) => a - b)
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const a = Math.max(0, xs[i])
      const b = Math.min(f.w, xs[i + 1])
      if (b > a) span(Math.floor(l / lines), a, b)
    }
  })
}

const LINES = 4

/** How much of each pixel is covered, 0 to 255. */
export function coverage(rings: Ring[], f: Frame): Uint8Array {
  const sum = new Float32Array(f.w * f.h)
  scan(rings, f, LINES, (row, a, b) => {
    const o = row * f.w
    const first = Math.floor(a)
    const last = Math.min(f.w - 1, Math.floor(b))
    if (first === last) sum[o + first] += b - a
    else {
      sum[o + first] += first + 1 - a
      for (let x = first + 1; x < last; x++) sum[o + x] += 1
      sum[o + last] += b - last
    }
  })
  return Uint8Array.from(sum, (v) => Math.min(255, Math.round((v / LINES) * 255)))
}

/** One bit per pixel, rows padded to bytes, set where the pixel's centre is covered. */
export function bits(rings: Ring[], f: Frame): Uint8Array {
  const stride = Math.ceil(f.w / 8)
  const out = new Uint8Array(stride * f.h)
  scan(rings, f, 1, (row, a, b) => {
    for (let x = Math.max(0, Math.ceil(a - 0.5)); x < f.w && x + 0.5 < b; x++) out[row * stride + (x >> 3)] |= 0x80 >> (x & 7)
  })
  return out
}

export type Colour = [number, number, number]

/** An RGBA picture to paint layers on. */
export class Picture {
  readonly rgba: Uint8Array

  constructor(readonly frame: Frame, background: Colour) {
    this.rgba = new Uint8Array(frame.w * frame.h * 4)
    for (let i = 0; i < this.rgba.length; i += 4) this.rgba.set([...background, 255], i)
  }

  paint(rings: Ring[], colour: Colour, opacity = 1) {
    if (!rings.length) return
    const c = coverage(rings, this.frame)
    for (let i = 0; i < c.length; i++) {
      if (!c[i]) continue
      const a = (c[i] / 255) * opacity
      for (let k = 0; k < 3; k++) this.rgba[i * 4 + k] = Math.round(this.rgba[i * 4 + k] * (1 - a) + colour[k] * a)
    }
  }
}
