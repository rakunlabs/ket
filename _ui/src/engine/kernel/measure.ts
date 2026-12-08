// Measuring built features: distance and overlap between two (B-rep or
// mesh), a feature's size and mass properties, and distance to a point.

import * as R from 'replicad'
import type { Edge, Face, Shape3D } from 'replicad'

import type { Kernel } from '../kernel'
import { meshCube } from '../mesh-body'
import { bboxOf, bodyBox, overlapRegions, r3, round, safeDistance, volumeOf } from './shapes'
import { historyOf, posesToBody } from '../dimensions'
import { type Pose, applyPose, rotate } from '../mates'
import { matePoseOf } from './assembly'
import type { V3 } from './types'
import { cylinderOf } from './cylinders'
import { centerOf, friendlyType } from './selectors'

/** Distance between two built features: OpenCascade for two B-rep solids, meshes when either is a mesh. */
export function distanceOf(k: Kernel, a: string, b: string): number {
  if (k.isMeshBody(a) || k.isMeshBody(b)) {
    const [ma, mb] = [k.meshOf(a), k.meshOf(b)]
    try {
      return ma.distance(mb)
    } finally {
      ma.delete()
      mb.delete()
    }
  }
  const [sa, sb] = [k.shape(a), k.shape(b)]
  try {
    return safeDistance(sa, sb)
  } finally {
    sa.delete()
    sb.delete()
  }
}

/** Overlap volume of two built features and a box per separate piece of it. */
export function overlapOf(k: Kernel, a: string, b: string): { volume: number; regions: { box: [V3, V3]; volume: number }[] } {
  if (k.isMeshBody(a) || k.isMeshBody(b)) {
    const [ma, mb] = [k.meshOf(a), k.meshOf(b)]
    try {
      const o = ma.overlap(mb)
      return { volume: o.volume, regions: o.regions.map((r) => ({ box: [r3(r.box[0]), r3(r.box[1])] as [V3, V3], volume: round(r.volume, 4) })) }
    } finally {
      ma.delete()
      mb.delete()
    }
  }
  const [sa, sb] = [k.shape(a), k.shape(b)]
  try {
    return overlapRegions(sa, sb)
  } finally {
    sa.delete()
    sb.delete()
  }
}

/** Size, volume, area and center of mass of a feature; with b, also distance and overlap to it. */
export function measure(k: Kernel, a: string, b?: string): Record<string, unknown> {
  if (k.isMeshBody(a)) {
    const m = k.meshOf(a)
    try {
      const [lo, hi] = bodyBox(m)
      const out: Record<string, unknown> = {
        name: a,
        bbox: [lo, hi],
        size: r3([hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]]),
        volume: round(m.volume(), 3),
        area: round(m.area(), 3),
        center_of_mass: r3(m.centerOfMass()),
        triangles: m.triangles,
      }
      if (b) {
        out.other = b
        out.distance = round(distanceOf(k, a, b), 4)
        out.overlap_volume = round(overlapOf(k, a, b).volume, 4)
      }
      return out
    } finally {
      m.delete()
    }
  }
  const sa = k.shape(a)
  try {
    const out: Record<string, unknown> = {
      name: a,
      bbox: bboxOf(sa),
      size: (() => {
        const [lo, hi] = bboxOf(sa)
        return r3([hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]])
      })(),
      volume: round(volumeOf(sa), 3),
      area: round(R.measureArea(sa), 3),
    }
    try {
      const props = R.measureShapeVolumeProperties(sa)
      out.center_of_mass = r3(props.centerOfMass as V3)
    } catch {
      // not a solid
    }
    if (b) {
      out.other = b
      out.distance = round(distanceOf(k, a, b), 4)
      out.overlap_volume = round(overlapOf(k, a, b).volume, 4)
    }
    return out
  } finally {
    sa.delete()
  }
}

/**
 * One face or edge of a body by its index (list_faces / list_edges, the
 * viewport's pick): the sizes a person reads off it. Faces: plane (box size,
 * area, the nearest parallel face facing the other way = wall or slot
 * thickness), cylinder (diameter, axis, length, hole or shaft), sphere.
 * Edges: length; circles and arcs: radius, diameter, center, arc angle.
 */
export function elementFacts(k: Kernel, name: string, kind: 'face' | 'edge', index: number): Record<string, unknown> {
  if (k.isMeshBody(name)) throw new Error(`"${name}" is a triangle mesh (imported STL/3MF): it has no faces or edges to measure by index; give point (a point on its surface) for the flat face there and its wall`)
  const s = k.shape(name)
  try {
    const all = kind === 'face' ? s.faces : s.edges
    if (!Number.isInteger(index) || index < 0 || index >= all.length) throw new Error(`"${name}" has ${all.length} ${kind}s (0..${all.length - 1}); ${kind} ${index} does not exist (list_${kind}s shows them)`)
    const out = kind === 'face' ? faceFacts(all as Face[], index) : edgeFacts(all[index] as Edge, index)
    if (kind === 'face') {
      const by = madeBy(k, name, all[index] as Face)
      if (by) out.made_by = by
    }
    return out
  } finally {
    s.delete()
  }
}

/**
 * The feature that made a face of a body: the first feature in the body's
 * history whose own shape has a face on the same surface there (a box's top,
 * the cylinder a hole was cut with, the fillet that rounded an edge). The
 * face's point goes back through the moves on the way to the body
 * (transform, mate, instance, mirror) into each feature's own place, so a
 * moved part still names the feature that made the face.
 */
function madeBy(k: Kernel, body: string, face: Face): string | undefined {
  const doc = k.doc
  const built = k.lastBuild
  if (!doc || !built) return undefined
  const world = face.pointOnSurface(0.5, 0.5).toTuple() as V3
  const type = face.geomType
  const worldN = safeNormal(face, world)
  const history = historyOf(doc, body)
  const mated: Record<string, Pose> = {}
  for (const f of history) {
    const mp = 'mate' in f && f.mate ? matePoseOf(k, f.name) : undefined
    if (mp) mated[f.name] = mp
  }
  const poses = posesToBody(doc, built, body, mated)
  for (const f of history) {
    // Moves and copies carry faces made earlier; they make none of their own.
    if (CARRIES.has(f.type)) continue
    const P = poses.get(f.name)
    if (!P || !k.has(f.name) || k.isMeshBody(f.name)) continue
    // Into the feature's own coordinates: the inverse of its move to the body.
    const inv = invertPose(P)
    const p = applyPose(inv, world)
    const n = worldN ? rotate(inv.r, worldN) : undefined
    let s: Shape3D
    try {
      s = k.shape(f.name)
    } catch {
      continue
    }
    const probe = R.makeVertex(p)
    try {
      const [lo, hi] = bboxOf(s)
      if ([0, 1, 2].some((i) => p[i] < lo[i] - 1e-3 || p[i] > hi[i] + 1e-3)) continue
      for (const g of s.faces) {
        if (g.geomType !== type) continue
        const [glo, ghi] = g.boundingBox.bounds as [V3, V3]
        if ([0, 1, 2].some((i) => p[i] < glo[i] - 1e-3 || p[i] > ghi[i] + 1e-3)) continue
        if (n) {
          const m = safeNormal(g, p)
          // The same surface, either side (a cutting tool's face points the other way).
          if (m && Math.abs(dot(n, m)) < 0.999) continue
        }
        if (safeDistance(probe as unknown as Shape3D, g as unknown as Shape3D) < 1e-4) return f.name
      }
    } finally {
      s.delete()
      probe.delete()
    }
  }
  return undefined
}

/** Features that only place, copy or pick earlier geometry: never the maker of a face. */
const CARRIES = new Set(['instance', 'transform', 'mirror', 'pattern', 'solids'])

/** The inverse of a rigid move (a rotation or a reflection, then a shift). */
function invertPose(p: Pose): Pose {
  // Orthonormal: the inverse is the transpose (for a reflection too).
  const r = [p.r[0], p.r[3], p.r[6], p.r[1], p.r[4], p.r[7], p.r[2], p.r[5], p.r[8]]
  const t = rotate(r, p.t)
  return { r, t: [-t[0], -t[1], -t[2]] }
}

function safeNormal(f: Face, p: V3): V3 | undefined {
  try {
    return f.normalAt(p).toTuple() as V3
  } catch {
    return undefined
  }
}

function faceFacts(faces: Face[], index: number): Record<string, unknown> {
  const f = faces[index]
  const [lo, hi] = f.boundingBox.bounds as [V3, V3]
  const out: Record<string, unknown> = { kind: 'face', index, type: friendlyType(f.geomType), center: r3(centerOf(f)), area: round(R.measureArea(f), 3), size: r3([hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]]), bbox: [r3(lo), r3(hi)] }
  if (f.geomType === 'PLANE') {
    const n = f.normalAt().toTuple() as V3
    out.normal = r3(n)
    const onPlane = f.pointOnSurface(0.5, 0.5).toTuple() as V3
    // The nearest face on a parallel plane that faces the other way: the wall (or slot) thickness here.
    let best: { index: number; distance: number; across: 'material' | 'gap' } | undefined
    faces.forEach((g, j) => {
      if (j === index || g.geomType !== 'PLANE') return
      const m = g.normalAt().toTuple() as V3
      if (dot(n, m) > -0.9999) return
      const q = g.pointOnSurface(0.5, 0.5).toTuple() as V3
      const d = Math.abs(dot([q[0] - onPlane[0], q[1] - onPlane[1], q[2] - onPlane[2]], n))
      if (d < 1e-6) return
      // Only faces that lie across from this one (their boxes overlap when seen along the normal).
      const [glo, ghi] = g.boundingBox.bounds as [V3, V3]
      const across = [0, 1, 2].every((i) => Math.abs(n[i]) > 0.999 || (glo[i] <= hi[i] + 1e-6 && ghi[i] >= lo[i] - 1e-6))
      if (!across) return
      // Behind the face is material (a wall); in front of it is air (a slot or a gap).
      const along = dot([q[0] - onPlane[0], q[1] - onPlane[1], q[2] - onPlane[2]], n)
      if (!best || d < best.distance) best = { index: j, distance: d, across: along < 0 ? 'material' : 'gap' }
    })
    if (best) out.opposite = { face: best.index, distance: round(best.distance, 4), across: best.across }
  } else if (f.geomType === 'CYLINDRE') {
    const c = cylinderOf(f)
    Object.assign(out, { radius: c.radius, diameter: round(2 * c.radius, 6), axis: c.dir, start: c.start, length: c.length, hole: c.hole })
  } else if (f.geomType === 'SPHERE') {
    const oc = R.getOC()
    const ad = new oc.BRepAdaptor_Surface(f.wrapped, true)
    try {
      const sp = ad.Sphere()
      const l = sp.Location()
      Object.assign(out, { radius: round(sp.Radius(), 6), diameter: round(2 * sp.Radius(), 6), center: r3([l.X(), l.Y(), l.Z()]) })
      l.delete()
      sp.delete()
    } finally {
      ad.delete()
    }
  }
  return out
}

function edgeFacts(e: Edge, index: number): Record<string, unknown> {
  const out: Record<string, unknown> = { kind: 'edge', index, type: friendlyType(e.geomType), length: round(e.length, 4), start: r3(e.startPoint.toTuple() as V3), end: r3(e.endPoint.toTuple() as V3) }
  if (e.geomType === 'LINE') {
    const t = e.tangentAt(0.5).toTuple() as V3
    out.direction = r3(t)
  } else if (e.geomType === 'CIRCLE') {
    const oc = R.getOC()
    const ad = new oc.BRepAdaptor_Curve(e.wrapped)
    try {
      const c = ad.Circle()
      const l = c.Location()
      const ax = c.Axis()
      const d = ax.Direction()
      const r = c.Radius()
      const angle = (e.length / r) * (180 / Math.PI)
      Object.assign(out, { radius: round(r, 6), diameter: round(2 * r, 6), center: r3([l.X(), l.Y(), l.Z()]), axis: r3([d.X(), d.Y(), d.Z()]), arc_angle: round(Math.min(angle, 360), 3), closed: e.isClosed })
      for (const x of [d, ax, l, c]) x.delete()
    } finally {
      ad.delete()
    }
  }
  return out
}

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

export interface ElementRef {
  name: string
  face?: number
  edge?: number
}

/** The axis of a cylinder face or a circle edge, else undefined. */
function axisOf(el: Face | Edge, isFace: boolean): { origin: V3; dir: V3; radius: number } | undefined {
  const oc = R.getOC()
  if (isFace) {
    if ((el as Face).geomType !== 'CYLINDRE') return undefined
    const c = cylinderOf(el as Face)
    return { origin: c.start, dir: c.dir, radius: c.radius }
  }
  if ((el as Edge).geomType !== 'CIRCLE') return undefined
  const ad = new oc.BRepAdaptor_Curve((el as Edge).wrapped)
  try {
    const c = ad.Circle()
    const l = c.Location()
    const ax = c.Axis()
    const d = ax.Direction()
    const out = { origin: [l.X(), l.Y(), l.Z()] as V3, dir: [d.X(), d.Y(), d.Z()] as V3, radius: c.Radius() }
    for (const x of [d, ax, l, c]) x.delete()
    return out
  } finally {
    ad.delete()
  }
}

/** The direction of a plane face (its normal) or a straight edge, else undefined. */
function directionOfEl(el: Face | Edge, isFace: boolean): V3 | undefined {
  if (isFace) return (el as Face).geomType === 'PLANE' ? ((el as Face).normalAt().toTuple() as V3) : undefined
  return (el as Edge).geomType === 'LINE' ? ((el as Edge).tangentAt(0.5).toTuple() as V3) : undefined
}

const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const len = (a: V3) => Math.hypot(a[0], a[1], a[2])
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]

/**
 * Two picked faces or edges (of one body or two): the shortest distance
 * between them and its end points, the angle between their directions
 * (plane normals, straight edges, cylinder and circle axes), the gap between
 * two parallel planes, and the distance between two parallel axes (hole to
 * hole, center to center).
 */
export function elementsBetween(k: Kernel, a: ElementRef, b: ElementRef): Record<string, unknown> {
  const pick = (r: ElementRef) => {
    if ((r.face === undefined) === (r.edge === undefined)) throw new Error(`give exactly one of face or edge for "${r.name}" (an index from list_faces / list_edges)`)
    if (k.isMeshBody(r.name)) throw new Error(`"${r.name}" is a triangle mesh (imported STL/3MF): it has no faces or edges; use measure_between with points`)
    const s = k.shape(r.name)
    const isFace = r.face !== undefined
    const all = isFace ? s.faces : s.edges
    const i = (r.face ?? r.edge)!
    if (!Number.isInteger(i) || i < 0 || i >= all.length) {
      s.delete()
      throw new Error(`"${r.name}" has ${all.length} ${isFace ? 'faces' : 'edges'}; ${isFace ? 'face' : 'edge'} ${i} does not exist`)
    }
    return { s, el: all[i] as Face | Edge, isFace }
  }
  const A = pick(a)
  let B: ReturnType<typeof pick>
  try {
    B = pick(b)
  } catch (e) {
    A.s.delete()
    throw e
  }
  try {
    const out: Record<string, unknown> = {}
    // The shortest distance and where it is.
    const oc = R.getOC()
    const ext = new oc.BRepExtrema_DistShapeShape(A.el.wrapped, B.el.wrapped)
    try {
      if (ext.IsDone() && ext.NbSolution() > 0) {
        const p = ext.PointOnShape1(1)
        const q = ext.PointOnShape2(1)
        out.distance = round(ext.Value(), 4)
        out.from = r3([p.X(), p.Y(), p.Z()])
        out.to = r3([q.X(), q.Y(), q.Z()])
        p.delete()
        q.delete()
      }
    } finally {
      ext.delete()
    }
    const axA = axisOf(A.el, A.isFace)
    const axB = axisOf(B.el, B.isFace)
    const dA = axA?.dir ?? directionOfEl(A.el, A.isFace)
    const dB = axB?.dir ?? directionOfEl(B.el, B.isFace)
    if (dA && dB) {
      const c = Math.min(1, Math.abs(dot(dA, dB)) / (len(dA) * len(dB) || 1))
      const deg = (Math.acos(c) * 180) / Math.PI
      out.angle = round(deg, 3)
      const parallel = deg < 0.01
      out.parallel = parallel
      // Two parallel planes: the gap between them along the normal (a wall or a slot, even where they do not face each other).
      if (parallel && A.isFace && B.isFace && !axA && !axB) {
        const pa = (A.el as Face).pointOnSurface(0.5, 0.5).toTuple() as V3
        const pb = (B.el as Face).pointOnSurface(0.5, 0.5).toTuple() as V3
        out.plane_gap = round(Math.abs(dot(sub(pb, pa), dA) / len(dA)), 4)
      }
      // A plane and an axis (a hole to an edge, to a face): the distance from the axis to the plane.
      const axis = axA ?? axB
      const plane = !axA && A.isFace ? A : !axB && B.isFace ? B : undefined
      if (axis && plane && (axA ? !axB : true)) {
        const n = directionOfEl(plane.el, true)
        if (n && Math.abs(dot(n, axis.dir)) < 1e-6) {
          const pp = (plane.el as Face).pointOnSurface(0.5, 0.5).toTuple() as V3
          out.axis_to_plane = round(Math.abs(dot(sub(axis.origin, pp), n) / len(n)), 4)
        }
      }
    }
    // Two parallel axes: center to center (bolt spacing, gear centers).
    if (axA && axB) {
      const w = sub(axB.origin, axA.origin)
      const cr = cross(w, axA.dir)
      const parallel = len(cross(axA.dir, axB.dir)) < 1e-6
      if (parallel) out.axis_distance = round(len(cr) / (len(axA.dir) || 1), 4)
      out.radii = [round(axA.radius, 4), round(axB.radius, 4)]
    }
    return out
  } finally {
    A.s.delete()
    B.s.delete()
  }
}

/**
 * Distance between two things, each a feature name or a point [x, y, z]:
 * the minimum distance, and for two points the vector between them.
 */
export function between(k: Kernel, a: string | V3, b: string | V3): Record<string, unknown> {
  const isPt = (v: string | V3): v is V3 => Array.isArray(v)
  if (isPt(a) && isPt(b)) {
    const d: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
    return { distance: round(Math.hypot(...d), 4), delta: r3(d), from: a, to: b }
  }
  const meshy = (!isPt(a) && k.isMeshBody(a)) || (!isPt(b) && k.isMeshBody(b))
  if (meshy) {
    if (!isPt(a) && !isPt(b)) {
      const ov = overlapOf(k, a, b)
      const out: Record<string, unknown> = { a, b, distance: round(distanceOf(k, a, b), 4), overlap_volume: round(ov.volume, 4) }
      if (ov.volume > 1e-6) out.overlap = ov.regions.slice(0, 8)
      return out
    }
    const pt = (isPt(a) ? a : b) as V3
    const name = (isPt(a) ? b : a) as string
    const probe = meshCube([pt[0] - 1e-4, pt[1] - 1e-4, pt[2] - 1e-4], [pt[0] + 1e-4, pt[1] + 1e-4, pt[2] + 1e-4])
    const m = k.meshOf(name)
    try {
      const inside = m.overlap(probe).volume > 0
      const out: Record<string, unknown> = { a, b, distance: inside ? 0 : round(Math.max(0, m.distance(probe) - 1e-4), 4) }
      if (out.distance === 0) out.note = 'the point is on or inside the feature'
      return out
    } finally {
      m.delete()
      probe.delete()
    }
  }
  const shape = (v: string | V3) => (isPt(v) ? (R.makeSphere(1e-4).translate(v[0], v[1], v[2]) as Shape3D) : k.shape(v))
  const sa = shape(a)
  const sb = shape(b)
  try {
    const out: Record<string, unknown> = { a, b, distance: round(Math.max(0, safeDistance(sa, sb) - (isPt(a) || isPt(b) ? 1e-4 : 0)), 4) }
    if (!isPt(a) && !isPt(b)) {
      const ov = overlapRegions(sa, sb)
      out.overlap_volume = round(ov.volume, 4)
      // Where they clash: one box per separate piece of the overlap (largest first).
      if (ov.volume > 1e-6) out.overlap = ov.regions.slice(0, 8)
    }
    if (out.distance === 0 && (isPt(a) || isPt(b))) out.note = 'the point is on or inside the feature'
    return out
  } finally {
    sa.delete()
    sb.delete()
  }
}
