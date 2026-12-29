// Drawing a shape by hand on a face or on the ground: where it lies, what is
// drawn, and the commands that make a body of it. It is ordinary sketch,
// extrude and boolean steps, so it can be edited like anything else.

import type { FaceInfo } from '../engine/kernel/types'
import { type V3, add3, cross3, dot3, mul3, norm3, round, sub3 } from '../engine/vec3'

export type P2 = [number, number]

export interface DrawFrame {
  origin: V3
  normal: V3
  u: V3
  v: V3
  /** The face drawn on; none = the ground (XY). */
  on?: { body: string; at: V3 }
}

export type HandShape = { kind: 'rect'; a: P2; b: P2 } | { kind: 'circle'; c: P2; r: number } | { kind: 'polygon'; points: P2[] }

export const GROUND: DrawFrame = { origin: [0, 0, 0], normal: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] }

/** The frame a sketch on this face gets (the same rule as the kernel's faceFrame). */
export function frameOfFace(body: string, face: Pick<FaceInfo, 'center' | 'normal'>, clicked: V3): DrawFrame {
  const n = norm3(face.normal!)
  const x: V3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
  const u = norm3(sub3(x, mul3(n, dot3(x, n))))
  return { origin: face.center, normal: n, u, v: cross3(n, u), on: { body, at: sub3(clicked, mul3(n, dot3(sub3(clicked, face.center), n))) } }
}

export const toPlane = (f: DrawFrame, p: V3): P2 => [dot3(sub3(p, f.origin), f.u), dot3(sub3(p, f.origin), f.v)]
export const toWorld = (f: DrawFrame, p: P2, up = 0): V3 => add3(f.origin, add3(add3(mul3(f.u, p[0]), mul3(f.v, p[1])), mul3(f.normal, up)))
export const snapTo = (p: P2, step: number): P2 => [round(Math.round(p[0] / step) * step), round(Math.round(p[1] / step) * step)]

/** The outline as points, for the preview. */
export function outlineOf(s: HandShape): P2[] {
  if (s.kind === 'polygon') return s.points
  if (s.kind === 'rect') return [s.a, [s.b[0], s.a[1]], s.b, [s.a[0], s.b[1]]]
  return Array.from({ length: 48 }, (_, i) => [s.c[0] + s.r * Math.cos((i * Math.PI) / 24), s.c[1] + s.r * Math.sin((i * Math.PI) / 24)] as P2)
}

export function drawable(s: HandShape | undefined): s is HandShape {
  if (!s) return false
  if (s.kind === 'rect') return Math.abs(s.a[0] - s.b[0]) > 1e-6 && Math.abs(s.a[1] - s.b[1]) > 1e-6
  return s.kind === 'circle' ? s.r > 1e-6 : s.points.length >= 3
}

/** How far a cutting tool starts outside the face, so the two faces do not coincide. */
const CLEAR = 0.5

/**
 * The steps for a batch: body makes a body of its own, add joins it to the
 * body drawn on, cut takes it out of that body. taken are the names in use;
 * prefix goes in front of new names (the module being built).
 */
export function handSteps(f: DrawFrame, s: HandShape, op: 'body' | 'add' | 'cut', height: number, taken: Set<string>, prefix = ''): { cmd: string; args: Record<string, unknown> }[] {
  if (!drawable(s)) throw new Error('draw a shape first')
  if (!(height > 0)) throw new Error('the height must be more than 0')
  if (op !== 'body' && !f.on) throw new Error('draw on a face of a body to add to it or cut it')
  const used = new Set(taken)
  const free = (base: string) => {
    let name = base
    for (let i = 2; used.has(name); i++) name = `${base}_${i}`
    used.add(name)
    return name
  }
  const base = f.on ? f.on.body : `${prefix}drawn`
  const solid = free(op === 'body' ? `${prefix}drawn` : `${base}_${op === 'cut' ? 'pocket' : 'boss'}`)
  const sketch = free(`${solid}_sketch`)
  const p = 'd'
  const shape =
    s.kind === 'rect'
      ? { kind: 'rect', prefix: p, w: round(Math.abs(s.b[0] - s.a[0])), h: round(Math.abs(s.b[1] - s.a[1])), center: [round((s.a[0] + s.b[0]) / 2), round((s.a[1] + s.b[1]) / 2)] }
      : s.kind === 'circle'
        ? { kind: 'circle', prefix: p, r: round(s.r), center: s.c.map((v) => round(v)) }
        : { kind: 'polygon', prefix: p, points: s.points.map((q) => q.map((v) => round(v))), fix: true }
  const place = f.on ? { on: { feature: f.on.body, face: { type: 'plane', near: f.on.at.map((v) => round(v, 5)) } }, ...(op === 'cut' ? { offset: CLEAR } : {}) } : { plane: 'XY' }
  return [
    { cmd: 'sketch', args: { name: sketch, ...place } },
    { cmd: 'add_to_sketch', args: { sketch, shapes: [shape] } },
    { cmd: 'extrude', args: { name: solid, sketch, distance: op === 'cut' ? -round(height + CLEAR) : height } },
    ...(op === 'body' ? [] : [{ cmd: 'boolean', args: { name: free(`${base}_${op}`), op: op === 'cut' ? 'cut' : 'union', target: f.on!.body, tools: [solid] } }]),
  ]
}
