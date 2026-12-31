// Drawing a shape by hand on a face or on the ground: where it lies, what is
// drawn, and the commands that make a body of it. It is ordinary sketch,
// extrude and boolean steps, so it can be edited like anything else.

import type { FaceInfo } from '../engine/kernel/types'
import { type PenSeg, crossesItself, pathOf, pointsOf, tightest } from './pen'
import { type V3, add3, cross3, dot3, mul3, norm3, round, sub3 } from '../engine/vec3'

export type P2 = [number, number]

export interface DrawFrame {
  origin: V3
  normal: V3
  u: V3
  v: V3
  /** The face drawn on; none = the ground (XY). */
  on?: { body: string; at: V3 }
  /** An upright plane at offset instead (the pen, for what stands up from the model). */
  upright?: { plane: 'XZ' | 'YZ'; offset: number }
}

export type HandShape = { kind: 'rect'; a: P2; b: P2 } | { kind: 'circle'; c: P2; r: number } | { kind: 'polygon'; points: P2[] } | { kind: 'path'; segs: PenSeg[]; closed: boolean }

export const GROUND: DrawFrame = { origin: [0, 0, 0], normal: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] }

/** The frame a sketch on this face gets (the same rule as the kernel's faceFrame). */
export function frameOfFace(body: string, face: Pick<FaceInfo, 'center' | 'normal'>, clicked: V3): DrawFrame {
  const n = norm3(face.normal!)
  const x: V3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
  const u = norm3(sub3(x, mul3(n, dot3(x, n))))
  return { origin: face.center, normal: n, u, v: cross3(n, u), on: { body, at: sub3(clicked, mul3(n, dot3(sub3(clicked, face.center), n))) } }
}

/** The upright plane through a point that faces the camera most. */
export function uprightAt(at: V3, look: V3): DrawFrame {
  const p = at.map((v) => round(v)) as V3
  return Math.abs(look[1]) >= Math.abs(look[0])
    ? { origin: p, normal: [0, 1, 0], u: [1, 0, 0], v: [0, 0, 1], upright: { plane: 'XZ', offset: p[1] } }
    : { origin: p, normal: [1, 0, 0], u: [0, 1, 0], v: [0, 0, 1], upright: { plane: 'YZ', offset: p[0] } }
}

export const toPlane = (f: DrawFrame, p: V3): P2 => [dot3(sub3(p, f.origin), f.u), dot3(sub3(p, f.origin), f.v)]
export const toWorld = (f: DrawFrame, p: P2, up = 0): V3 => add3(f.origin, add3(add3(mul3(f.u, p[0]), mul3(f.v, p[1])), mul3(f.normal, up)))
export const snapTo = (p: P2, step: number): P2 => [round(Math.round(p[0] / step) * step), round(Math.round(p[1] / step) * step)]

/** The outline as points, for the preview. */
export function outlineOf(s: HandShape): P2[] {
  if (s.kind === 'polygon') return s.points
  if (s.kind === 'path') return pointsOf(s.segs)
  if (s.kind === 'rect') return [s.a, [s.b[0], s.a[1]], s.b, [s.a[0], s.b[1]]]
  return Array.from({ length: 48 }, (_, i) => [s.c[0] + s.r * Math.cos((i * Math.PI) / 24), s.c[1] + s.r * Math.sin((i * Math.PI) / 24)] as P2)
}

export function drawable(s: HandShape | undefined): s is HandShape {
  if (!s) return false
  if (s.kind === 'rect') return Math.abs(s.a[0] - s.b[0]) > 1e-6 && Math.abs(s.a[1] - s.b[1]) > 1e-6
  if (s.kind === 'path') return s.segs.length > 0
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
  if (s.kind === 'path' && !s.closed) throw new Error('the stroke is open: close it for a body, or make a tube along it')
  if (s.kind === 'path' && crossesItself(s.segs)) throw new Error('the outline crosses itself; draw it again without a crossing')
  if (op !== 'body' && !f.on) throw new Error('draw on a face of a body to add to it or cut it')
  const free = namer(taken)
  const base = f.on ? f.on.body : `${prefix}drawn`
  const solid = free(op === 'body' ? `${prefix}drawn` : `${base}_${op === 'cut' ? 'pocket' : 'boss'}`)
  const sketch = free(`${solid}_sketch`)
  const p = 'd'
  const content = (s: Exclude<HandShape, { kind: 'path' }>) =>
    s.kind === 'rect'
      ? { kind: 'rect', prefix: p, w: round(Math.abs(s.b[0] - s.a[0])), h: round(Math.abs(s.b[1] - s.a[1])), center: [round((s.a[0] + s.b[0]) / 2), round((s.a[1] + s.b[1]) / 2)] }
      : s.kind === 'circle'
        ? { kind: 'circle', prefix: p, r: round(s.r), center: s.c.map((v) => round(v)) }
        : { kind: 'polygon', prefix: p, points: s.points.map((q) => q.map((v) => round(v))), fix: true }
  // An upright drawing starts from the world's axes, not from where the pen came down.
  const at = f.upright ? (['XZ', 'YZ'].indexOf(f.upright.plane) ? ([f.origin[1], f.origin[2]] as P2) : ([f.origin[0], f.origin[2]] as P2)) : ([0, 0] as P2)
  const place = f.upright ? { plane: f.upright.plane, offset: f.upright.offset } : f.on ? { on: { feature: f.on.body, face: { type: 'plane', near: f.on.at.map((v) => round(v, 5)) } }, ...(op === 'cut' ? { offset: CLEAR } : {}) } : { plane: 'XY' }
  return [
    { cmd: 'sketch', args: { name: sketch, ...place } },
    { cmd: 'add_to_sketch', args: { sketch, ...(s.kind === 'path' ? outline(s.segs, at) : { shapes: [content(s)] }) } },
    { cmd: 'extrude', args: { name: solid, sketch, distance: op === 'cut' ? -round(height + CLEAR) : height, ...(f.upright ? { symmetric: true } : {}) } },
    ...(op === 'body' ? [] : [{ cmd: 'boolean', args: { name: free(`${base}_${op}`), op: op === 'cut' ? 'cut' : 'union', target: f.on!.body, tools: [solid] } }]),
  ]
}

function namer(taken: Set<string>) {
  const used = new Set(taken)
  return (base: string) => {
    let name = base
    for (let i = 2; used.has(name); i++) name = `${base}_${i}`
    used.add(name)
    return name
  }
}

/** A closed pen outline as sketch points, lines and arcs, moved by at. */
function outline(segs: PenSeg[], at: P2) {
  const pt = (id: string, p: P2) => ({ id, x: round(p[0] + at[0], 6), y: round(p[1] + at[1], 6), fixed: true })
  const corner = (i: number) => `d_p${(i % segs.length) + 1}`
  return {
    points: segs.flatMap((s, i) => [pt(corner(i), s.a), ...(s.kind === 'arc' ? [pt(`d_c${i + 1}`, s.c)] : [])]),
    entities: segs.map((s, i) => {
      const [a, b] = [corner(i), corner(i + 1)]
      return s.kind === 'line' ? { id: `d_l${i + 1}`, kind: 'line', a, b } : { id: `d_a${i + 1}`, kind: 'arc', center: `d_c${i + 1}`, start: s.ccw ? a : b, end: s.ccw ? b : a }
    }),
  }
}

/**
 * The steps for a round bar of diameter d along an open pen stroke. into
 * joins it to that body; ends says which ends lie on it, and those go on a
 * little into the body so that nothing gapes.
 */
export function tubeSteps(f: DrawFrame, segs: PenSeg[], d: number, taken: Set<string>, prefix = '', into?: { body: string; ends: [boolean, boolean] }): { cmd: string; args: Record<string, unknown> }[] {
  if (!segs.length) throw new Error('draw a line first')
  if (!(d > 0)) throw new Error('the diameter must be more than 0')
  const bend = tightest(segs)
  if (bend < d * 0.55) throw new Error(`the stroke bends too tightly for a ${round(d, 2)} mm tube: make it at most ${round(Math.floor(bend * 18) / 10, 1)} mm thick, or draw wider bends`)
  const path = pathOf(segs).map((p) => toWorld(f, p))
  if (into) {
    const grow = (end: V3, next: V3) => add3(end, mul3(norm3(sub3(end, next)), d / 2))
    const [first, last] = [grow(path[0], path[1]), grow(path[path.length - 1], path[path.length - 2])]
    if (into.ends[0]) path.unshift(first)
    if (into.ends[1]) path.push(last)
  }
  const free = namer(taken)
  const name = free(into ? `${into.body}_bar` : `${prefix}drawn_tube`)
  return [
    { cmd: 'sweep', args: { name, profile: { kind: 'circle', r: round(d / 2) }, path: path.map((p) => p.map((v) => round(v))), ...(path.length > 2 ? { smooth: true } : {}) } },
    ...(into ? [{ cmd: 'boolean', args: { name: free(`${into.body}_add`), op: 'union', target: into.body, tools: [name] } }] : []),
  ]
}
