// Where a sketch's dimensions are in the world: each length, distance and
// radius constraint (and each circle's radius) as two world points and the
// way the dimension line sits off them, so the viewport and renders can draw
// sketch dimensions on the model like the feature sizes.

import type { Plane, Sketch } from './doc'
import type { SketchFrame, V3 } from './kernel/types'
import type { P2, SolvedSketch } from './sketch'

export interface SketchAnchor {
  kind: 'linear' | 'radius'
  a: V3
  b: V3
  /** Linear: which way the line sits off the measured points (in the sketch plane). Radius: the plane's normal. */
  dir: V3
}

/** Plane (u, v) → world, on a fixed plane at offset or on a face frame. */
export function sketchToWorld(plane: Plane, offset: number, frame?: SketchFrame): (u: number, v: number) => V3 {
  if (frame) {
    const { origin: o, u: U, v: W } = frame
    return (u, v) => [o[0] + U[0] * u + W[0] * v, o[1] + U[1] * u + W[1] * v, o[2] + U[2] * u + W[2] * v]
  }
  if (plane === 'XY') return (u, v) => [u, v, offset]
  if (plane === 'XZ') return (u, v) => [u, offset, v]
  return (u, v) => [offset, u, v]
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const len = (a: V3) => Math.hypot(a[0], a[1], a[2])
const norm = (a: V3): V3 => {
  const l = len(a) || 1
  return [a[0] / l, a[1] / l, a[2] / l]
}

/** Anchors by field ("constraints.3.value", "entities.2.r") for the dimensions a sketch has. */
export function sketchDimensionAnchors(s: Sketch, sk: SolvedSketch, to3: (u: number, v: number) => V3): Record<string, SketchAnchor> {
  const out: Record<string, SketchAnchor> = {}
  const pts = sk.points
  const ents = new Map(sk.entities.map((e) => [e.id, e]))
  const w = (p: P2) => to3(p[0], p[1])
  const origin = to3(0, 0)
  const uDir = norm(sub(to3(1, 0), origin))
  const vDir = norm(sub(to3(0, 1), origin))
  const normal = norm([uDir[1] * vDir[2] - uDir[2] * vDir[1], uDir[2] * vDir[0] - uDir[0] * vDir[2], uDir[0] * vDir[1] - uDir[1] * vDir[0]])
  // The sketch's center: a line's dimension sits on the side away from it (outside the outline).
  const all = Object.values(pts)
  const c: P2 = all.length ? [all.reduce((s, p) => s + p[0], 0) / all.length, all.reduce((s, p) => s + p[1], 0) / all.length] : [0, 0]

  /**
   * A dimension between two plane points, its line off them on the side away
   * from the sketch center. along "u" / "v" (distance_x / distance_y): only
   * that coordinate is measured, on a line through the point farther out.
   */
  const linear = (a: P2, b: P2, along?: 'u' | 'v'): SketchAnchor | undefined => {
    let p = a
    let q = b
    if (along) {
      // Across the measured axis: the farther-out of the two points' other coordinate, so the line is outside.
      const k = along === 'u' ? 1 : 0
      const out = Math.abs(a[k] - c[k]) >= Math.abs(b[k] - c[k]) ? a[k] : b[k]
      p = along === 'u' ? [a[0], out] : [out, a[1]]
      q = along === 'u' ? [b[0], out] : [out, b[1]]
    }
    const d: P2 = [q[0] - p[0], q[1] - p[1]]
    const l = Math.hypot(d[0], d[1])
    if (l < 1e-9) return undefined
    let n: P2 = [-d[1] / l, d[0] / l]
    const mid: P2 = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]
    if ((mid[0] - c[0]) * n[0] + (mid[1] - c[1]) * n[1] < 0) n = [-n[0], -n[1]]
    const dir = norm(sub(to3(n[0], n[1]), origin))
    return { kind: 'linear', a: w(p), b: w(q), dir }
  }
  const radius = (center: P2, r: number, start?: P2): SketchAnchor => {
    // Out from the center at 45° (or toward an arc's middle) so it does not lie on a construction line.
    let ang = Math.PI / 4
    if (start) ang = Math.atan2(start[1] - center[1], start[0] - center[0])
    return { kind: 'radius', a: w(center), b: w([center[0] + r * Math.cos(ang), center[1] + r * Math.sin(ang)]), dir: normal }
  }

  s.constraints.forEach((con, i) => {
    const key = `constraints.${i}.value`
    let anchor: SketchAnchor | undefined
    if (con.kind === 'length') {
      const e = ents.get(con.line)
      if (e?.kind === 'line') anchor = linear(e.a, e.b)
    } else if (con.kind === 'distance' && pts[con.a] && pts[con.b]) anchor = linear(pts[con.a], pts[con.b])
    else if (con.kind === 'distance_x' && pts[con.a] && pts[con.b]) anchor = linear(pts[con.a], pts[con.b], 'u')
    else if (con.kind === 'distance_y' && pts[con.a] && pts[con.b]) anchor = linear(pts[con.a], pts[con.b], 'v')
    else if (con.kind === 'radius') {
      const e = ents.get(con.of)
      if (e?.kind === 'circle') anchor = radius(e.c, e.r)
      else if (e?.kind === 'arc') {
        const a0 = Math.atan2(e.start[1] - e.c[1], e.start[0] - e.c[0])
        let a1 = Math.atan2(e.end[1] - e.c[1], e.end[0] - e.c[0])
        if (a1 <= a0) a1 += 2 * Math.PI
        const m = (a0 + a1) / 2
        anchor = radius(e.c, e.r, [e.c[0] + Math.cos(m), e.c[1] + Math.sin(m)])
      }
    }
    if (anchor) out[key] = anchor
  })
  s.entities.forEach((e, i) => {
    if (e.kind !== 'circle') return
    const solved = ents.get(e.id)
    if (solved?.kind === 'circle') out[`entities.${i}.r`] = radius(solved.c, solved.r)
  })
  return out
}
