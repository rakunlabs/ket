// Route quality in numbers, so an agent (and the tests) can judge a route
// instead of looking at it: total length, vias, corners by angle, tiny
// segments between corners, dangling stubs and the detour of each net
// (its track length over the shortest tree joining its pads).

import { type Track, type Via, viaLayers, type LayerCount } from '../doc'
import type { WorldPad } from './geometry'
import { type XY, distPS, distPolyXY } from './geom2d'

export interface RouteQuality {
  /** Track length, mm. */
  length: number
  vias: number
  /** Points where a track turns. */
  corners: number
  /** 90° corners (a 45° chamfer looks better and etches cleaner). */
  right: number
  /** Corners sharper than 90°: acid traps, never wanted. */
  acute: number
  /** Segments between two corners shorter than the track width. */
  short: number
  /** Track ends that touch no pad, via or other track of the net. */
  stubs: number
  /** Largest routed length / straight (spanning tree) length over the nets. */
  detour_max: number
  detour_net?: string
}

const seglen = (a: XY, b: XY) => Math.hypot(b[0] - a[0], b[1] - a[1])
export const trackLength = (t: Track) => t.points.slice(1).reduce((s, p, i) => s + seglen(t.points[i], p), 0)

/** Turn at b going a → b → c, degrees (0 straight on, 180 straight back). */
export function turnAt(a: XY, b: XY, c: XY): number {
  const u = [b[0] - a[0], b[1] - a[1]]
  const v = [c[0] - b[0], c[1] - b[1]]
  return Math.abs(Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1])) * (180 / Math.PI)
}

/** Shortest tree over points (Prim), as a straight-line lower bound for a net. */
function mstLength(pts: XY[]): number {
  if (pts.length < 2) return 0
  const inTree = [true, ...pts.slice(1).map(() => false)]
  const best = pts.map((p) => seglen(p, pts[0]))
  let total = 0
  for (let k = 1; k < pts.length; k++) {
    let j = -1
    for (let i = 0; i < pts.length; i++) if (!inTree[i] && (j < 0 || best[i] < best[j])) j = i
    inTree[j] = true
    total += best[j]
    for (let i = 0; i < pts.length; i++) if (!inTree[i]) best[i] = Math.min(best[i], seglen(pts[i], pts[j]))
  }
  return total
}

/** Whether a point at the end of a track of net on layer touches other copper of the net. */
export function endTouches(p: XY, t: Track, tracks: Track[], vias: Via[], pads: WorldPad[], layers: LayerCount): boolean {
  const eps = 0.01
  for (const pd of pads) if (pd.net === t.net && pd.layers.includes(t.layer) && distPolyXY(p[0], p[1], pd.outline) <= eps) return true
  for (const v of vias) if (v.net === t.net && viaLayers(v, layers).includes(t.layer) && seglen(p, v.at) <= v.diameter / 2 + eps) return true
  for (const o of tracks) {
    if (o === t || o.net !== t.net || o.layer !== t.layer) continue
    for (let i = 1; i < o.points.length; i++) if (distPS(p, o.points[i - 1], o.points[i]) <= (o.width + t.width) / 2 + eps) return true
  }
  return false
}

/**
 * Quality of a set of tracks and vias. pads: the board's pads (for stubs and
 * detour); nets: limit to these nets (default all in tracks).
 */
export function routeQuality(tracks: Track[], vias: Via[], pads: WorldPad[], layers: LayerCount, opts: { nets?: Set<string>; zoneNets?: Set<string> } = {}): RouteQuality {
  const mine = opts.nets ? tracks.filter((t) => opts.nets!.has(t.net)) : tracks
  const myVias = vias.filter((v) => !v.stitch && (!opts.nets || opts.nets.has(v.net)))
  const q: RouteQuality = { length: 0, vias: myVias.length, corners: 0, right: 0, acute: 0, short: 0, stubs: 0, detour_max: 0 }
  for (const t of mine) {
    q.length += trackLength(t)
    const p = t.points
    for (let i = 1; i + 1 < p.length; i++) {
      const turn = turnAt(p[i - 1], p[i], p[i + 1])
      if (turn < 1) continue
      q.corners++
      if (Math.abs(turn - 90) <= 1) q.right++
      else if (turn > 91) q.acute++
    }
    for (let i = 2; i + 1 < p.length; i++) if (seglen(p[i - 1], p[i]) < t.width - 1e-6) q.short++
    // A net with a pour may end tracks in it: those ends are not stubs.
    if (!opts.zoneNets?.has(t.net)) for (const e of [p[0], p[p.length - 1]]) if (!endTouches(e, t, tracks, vias, pads, layers)) q.stubs++
  }
  const nets = new Set(mine.map((t) => t.net))
  for (const n of nets) {
    const centres = pads.filter((pd) => pd.net === n).map((pd) => [pd.center.x, pd.center.y] as XY)
    const straight = mstLength(centres)
    if (straight < 0.5) continue
    const len = mine.filter((t) => t.net === n).reduce((s, t) => s + trackLength(t), 0)
    const d = len / straight
    if (d > q.detour_max) {
      q.detour_max = d
      q.detour_net = n
    }
  }
  q.length = Math.round(q.length * 10) / 10
  q.detour_max = Math.round(q.detour_max * 100) / 100
  return q
}
