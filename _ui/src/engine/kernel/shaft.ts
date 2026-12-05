// Shaft and bore details on a cylindrical face: parallel keyways (DIN 6885
// / ISO 773), retaining ring grooves (DIN 471 on shafts, DIN 472 in bores),
// D-flats and cross holes for set screws and pins. The cylinder comes from
// the face (selector), so the details follow the shaft when it changes.

import * as R from 'replicad'
import type { Shape3D } from 'replicad'

import type { Feature } from '../doc'
import { num } from '../expr'
import { SCREWS } from '../fasteners'
import type { Kernel } from '../kernel'
import { crossRef, pickCylinder } from './cylinders'
import { volumeOf } from './shapes'
import type { V3 } from './types'

type F = Extract<Feature, { type: 'shaft_feature' }>

/** Parallel keys by shaft diameter (up to and including d_max): key width b, height h, keyway depth in the shaft t1 and in the hub t2, mm. */
export const KEYS: { d_max: number; b: number; h: number; t1: number; t2: number }[] = [
  { d_max: 8, b: 2, h: 2, t1: 1.2, t2: 1.0 },
  { d_max: 10, b: 3, h: 3, t1: 1.8, t2: 1.4 },
  { d_max: 12, b: 4, h: 4, t1: 2.5, t2: 1.8 },
  { d_max: 17, b: 5, h: 5, t1: 3.0, t2: 2.3 },
  { d_max: 22, b: 6, h: 6, t1: 3.5, t2: 2.8 },
  { d_max: 30, b: 8, h: 7, t1: 4.0, t2: 3.3 },
  { d_max: 38, b: 10, h: 8, t1: 5.0, t2: 3.3 },
  { d_max: 44, b: 12, h: 8, t1: 5.0, t2: 3.3 },
  { d_max: 50, b: 14, h: 9, t1: 5.5, t2: 3.8 },
  { d_max: 58, b: 16, h: 10, t1: 6.0, t2: 4.3 },
  { d_max: 65, b: 18, h: 11, t1: 7.0, t2: 4.4 },
  { d_max: 75, b: 20, h: 12, t1: 7.5, t2: 4.9 },
  { d_max: 85, b: 22, h: 14, t1: 9.0, t2: 5.4 },
]

/** DIN 471 shaft grooves: nominal shaft d → groove diameter d2 and width m. */
export const CIRCLIP_SHAFT: Record<number, [number, number]> = {
  3: [2.8, 0.5], 4: [3.8, 0.5], 5: [4.8, 0.7], 6: [5.7, 0.8], 7: [6.7, 0.9], 8: [7.6, 0.9], 9: [8.6, 1.1], 10: [9.6, 1.1],
  12: [11.5, 1.1], 14: [13.4, 1.1], 15: [14.3, 1.1], 16: [15.2, 1.1], 17: [16.2, 1.1], 18: [17, 1.3], 20: [19, 1.3], 22: [21, 1.3],
  25: [23.9, 1.3], 28: [26.6, 1.6], 30: [28.6, 1.6], 32: [30.3, 1.6], 35: [33, 1.6], 40: [37.5, 1.85], 45: [42.5, 1.85], 50: [47, 2.15],
}

/** DIN 472 bore grooves: nominal bore d → groove diameter d2 and width m. */
export const CIRCLIP_BORE: Record<number, [number, number]> = {
  8: [8.4, 0.9], 9: [9.4, 0.9], 10: [10.4, 1.1], 12: [12.5, 1.1], 13: [13.6, 1.1], 14: [14.6, 1.1], 15: [15.7, 1.1], 16: [16.8, 1.1],
  17: [17.8, 1.1], 18: [19, 1.1], 19: [20, 1.1], 20: [21, 1.1], 22: [23, 1.1], 24: [25.2, 1.3], 25: [26.2, 1.3], 26: [27.2, 1.3],
  28: [29.4, 1.3], 30: [31.4, 1.3], 32: [33.7, 1.3], 35: [37, 1.6], 37: [39, 1.6], 40: [42.5, 1.85], 42: [44.5, 1.85], 47: [49.5, 1.85], 52: [55, 2.15],
}

const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s]

/** A box spanning [a0, a1] along dir, [r0, r1] along out and ±w/2 across. */
function boxTool(start: V3, dir: V3, out: V3, a0: number, a1: number, r0: number, r1: number, w: number, roundEnds: boolean): Shape3D {
  const len = a1 - a0
  // Drawn in the (dir, side) plane at radial height r0, extruded outward to r1.
  const origin = add(add(start, mul(dir, a0 + len / 2)), mul(out, r0))
  const plane = new R.Plane(origin, dir, out)
  const d = roundEnds && len > w ? R.drawRoundedRectangle(len, w, w / 2 - 1e-4) : R.drawRectangle(len, w)
  return d.sketchOnPlane(plane).extrude(r1 - r0) as Shape3D
}

/** A ring (annulus) between radii, from a to a + width along the axis. */
function ringTool(start: V3, dir: V3, a: number, width: number, rIn: number, rOut: number): Shape3D {
  const base = add(start, mul(dir, a))
  const outer = R.makeCylinder(rOut, width, base, dir)
  return rIn > 0 ? (outer.cut(R.makeCylinder(rIn, width, base, dir)) as Shape3D) : outer
}

export function makeShaftFeature(k: Kernel, f: F, warnings: string[]): Shape3D {
  const p = k.parameters
  const n = (e: Parameters<typeof num>[0], field: string, fb?: number) => num(e, p, `${f.name}.${field}`, fb)
  const body = k.shape(f.target)
  const probe = k.shape(f.target)
  let cyl
  try {
    cyl = pickCylinder(probe, f.face, p, f.name, f.target).cyl
  } finally {
    probe.delete()
  }
  const { start, dir, length: L, radius: r, hole } = cyl
  const d = 2 * r
  const out = crossRef(dir, n(f.angle, 'angle', 0))
  // Position along the axis: at ≥ 0 from the low end, at < 0 from the high end.
  const span = (len: number, what: string): [number, number] => {
    const at = n(f.at, 'at', 0)
    if (len <= 0) throw new Error(`${what} must be > 0`)
    return at >= 0 ? [at, at + len] : [L + at - len, L + at]
  }
  const reachEnds = (a0: number, a1: number, extra: number): [number, number] => [a0 <= 1e-6 ? a0 - extra : a0, a1 >= L - 1e-6 ? a1 + extra : a1]
  let tool: Shape3D
  switch (f.kind) {
    case 'keyway': {
      const key = KEYS.find((x) => d <= x.d_max + 1e-6)
      if (!key && (f.width === undefined || f.depth === undefined)) throw new Error(`no DIN 6885 key for Ø${d} (table goes to Ø85); give width and depth`)
      if (d < 6 && f.width === undefined) throw new Error(`Ø${d} is below the DIN 6885 table (from Ø6); use a D-flat (kind flat) or give width and depth`)
      const w = n(f.width, 'width', key?.b)
      const depth = n(f.depth, 'depth', hole ? key?.t2 : key?.t1)
      const len = n(f.length, 'length', L - Math.abs(n(f.at, 'at', 0)))
      const [a0, a1] = span(len, 'length')
      const [b0, b1] = reachEnds(a0, a1, 1)
      // Round ends where the keyway stops inside the shaft (end-milled), straight where it runs out.
      const closed = b0 === a0 && b1 === a1
      tool = hole ? boxTool(start, dir, out, b0, b1, r - 0.5, r + depth, w, false) : boxTool(start, dir, out, b0, b1, r - depth, r + 1, w, closed)
      if (!hole && depth > r / 2) warnings.push(`the keyway (${depth} mm deep) takes more than half the shaft radius; check the shaft strength`)
      break
    }
    case 'circlip_groove': {
      const table = hole ? CIRCLIP_BORE : CIRCLIP_SHAFT
      const nominal = Math.round(d * 10) / 10
      const std = table[nominal]
      if (!std && (f.width === undefined || f.depth === undefined))
        throw new Error(`no DIN ${hole ? 472 : 471} groove for Ø${nominal}; sizes are ${Object.keys(table).join(', ')}. Use a standard diameter or give width and depth`)
      const w = n(f.width, 'width', std?.[1])
      const depth = f.depth !== undefined ? n(f.depth, 'depth') : Math.abs(std![0] - nominal) / 2
      const [a0] = span(w, 'width')
      if (a0 < 0 || a0 + w > L + 1e-6) throw new Error(`the groove (at ${n(f.at, 'at', 0)}, ${w} wide) is off the ${L} mm long face; at is from the low end (negative: from the high end)`)
      tool = hole ? ringTool(start, dir, a0, w, r - 0.5, r + depth) : ringTool(start, dir, a0, w, r - depth, r + 1)
      if (a0 < 1.5 * w || L - (a0 + w) < 1.5 * w) warnings.push('the groove is close to the end of the face: leave about 1.5 × its width of material to the end so the ring holds')
      break
    }
    case 'flat': {
      if (hole) throw new Error('a flat goes on a shaft; for a D-shaped bore cut a flat-sided tool (a D-flat shaft with clearance) from the part with boolean')
      const depth = n(f.depth, 'depth', Math.round(d * 0.1 * 100) / 100)
      if (!(depth > 0 && depth < r)) throw new Error(`depth must be between 0 and the radius ${r}`)
      const len = n(f.length, 'length', L - Math.abs(n(f.at, 'at', 0)))
      const [a0, a1] = reachEnds(...span(len, 'length'), 1)
      tool = boxTool(start, dir, out, a0, a1, r - depth, r + 1, d + 2, false)
      break
    }
    case 'cross_hole': {
      const s = f.size ? SCREWS[f.size] : undefined
      if (f.size && !s) throw new Error(`unknown size "${f.size}"; use ${Object.keys(SCREWS).join(', ')} or give d`)
      // A set screw is threaded into the hub: tap drill; a pin goes through: give d.
      const hd = f.d !== undefined ? n(f.d, 'd') : s ? (hole ? s.tap : s.normal) : undefined
      if (!hd) throw new Error('give d (hole diameter) or size (M2..M6: tap drill in a hub, clearance through a shaft)')
      const at = n(f.at, 'at', L / 2)
      const a = at >= 0 ? at : L + at
      if (a < hd / 2 || a > L - hd / 2) throw new Error(`the hole (Ø${hd} at ${a} mm) is off the ${L} mm long face`)
      const c = add(start, mul(dir, a))
      // Through the shaft, or from the bore outward through the hub wall.
      const reach = f.depth !== undefined ? n(f.depth, 'depth') : hole ? 1000 : d + 2
      tool = hole ? R.makeCylinder(hd / 2, reach + r, c, out) : R.makeCylinder(hd / 2, reach, add(c, mul(out, r + 1)), mul(out, -1))
      break
    }
    default:
      throw new Error(`unknown kind; use keyway, circlip_groove, flat or cross_hole`)
  }
  const before = volumeOf(body)
  const res = body.cut(tool) as Shape3D
  if (Math.abs(volumeOf(res) - before) < 1e-6) warnings.push(`the ${f.kind} removed no material from "${f.target}": check face, at and angle`)
  return res
}
